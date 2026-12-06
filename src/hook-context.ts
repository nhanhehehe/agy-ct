import fs from "node:fs";
import path from "node:path";
import { resolveModelContextLimit } from "./core/models.ts";
import { parseTranscript, type ConversationSnapshot } from "./core/parser.ts";
import { scanConversations } from "./core/scanner.ts";
import { evaluateThresholdAlert, readThresholdSettings } from "./core/settings.ts";

export interface PreInvocationInput {
  conversationId?: string;
  transcriptPath?: string;
  modelName?: string;
  lastUserInput?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  hookEventName?: string;
}

export interface PreInvocationOutput {
  injectSteps?: Array<{
    systemMessage?: {
      systemMessage: string;
      metadata?: {
        user_markdown?: string;
      };
    };
  }>;
  terminationBehavior?: "" | "terminate";
}

const CONTEXT_SLASH_RE = /^\/(?:context-meter[:/])?context$/i;

function extractCoreUserInput(raw: string): string {
  const userReqMatch = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (userReqMatch) {
    return userReqMatch[1].trim();
  }
  const stripped = raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*$/i, "")
    .replace(/<SKILL>[\s\S]*$/i, "")
    .replace(/\/context\s+is\s+a\s+\[Slash Command\][\s\S]*$/i, "");
  return stripped.trim();
}

export function isContextSlashInput(input: string | undefined | null): boolean {
  if (typeof input !== "string") {
    return false;
  }
  const core = extractCoreUserInput(input);
  return CONTEXT_SLASH_RE.test(core);
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(2)}M`;
  }
  if (n >= 1_000) {
    return `${(n / 1_000).toFixed(1)}K`;
  }
  return n.toLocaleString("en-US");
}

function buildProgressBar(usagePercent: number, width = 20): string {
  const clamped = Math.max(0, Math.min(100, usagePercent));
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function inferSurface(transcriptPath: string): { surface: string; surfaceLabel: string } {
  const norm = transcriptPath.toLowerCase();
  if (norm.includes("antigravity-ide")) {
    return { surface: "antigravity-ide", surfaceLabel: "IDE" };
  }
  if (norm.includes("antigravity-cli")) {
    return { surface: "antigravity-cli", surfaceLabel: "CLI" };
  }
  return { surface: "antigravity", surfaceLabel: "App" };
}

export function formatContextMarkdown(
  snapshot: ConversationSnapshot | null,
  fallbackModel?: string,
  thresholdPercent = 80
): string {
  if (!snapshot || snapshot.turnCount === 0) {
    const modelInfo = resolveModelContextLimit(
      snapshot?.latestModel && snapshot.latestModel !== "unknown"
        ? snapshot.latestModel
        : fallbackModel
    );
    const bar = buildProgressBar(0);
    return `\`Context Window\` \`[${bar}]\` **0 / ${formatTokens(modelInfo.limit)}** (**0.0%**) · \`0\` turns · \`${modelInfo.label}\``;
  }

  const bar = buildProgressBar(snapshot.usagePercent);
  const cachePct = Math.round(snapshot.latestCacheHitRatio * 100);
  const modelLabel =
    snapshot.latestModel && snapshot.latestModel !== "unknown"
      ? snapshot.latestModel
      : resolveModelContextLimit(fallbackModel).label;
  const warnSuffix = snapshot.usagePercent >= thresholdPercent ? " · ⚠️ /compact" : "";

  return `\`Context Window\` \`[${bar}]\` **${formatTokens(snapshot.currentContextTokens)} / ${formatTokens(snapshot.contextLimit)}** (**${snapshot.usagePercent.toFixed(1)}%**) · Cache \`${cachePct}%\` · \`${snapshot.turnCount}\` turns · \`${modelLabel}\`${warnSuffix}`;
}

/**
 * Format a compact single-line inline warning banner when context usage crosses the configured threshold.
 */
export function formatThresholdAlertMarkdown(
  snapshot: ConversationSnapshot,
  thresholdPercent: number,
  fallbackModel?: string
): string {
  const bar = buildProgressBar(snapshot.usagePercent);
  const modelLabel =
    snapshot.latestModel && snapshot.latestModel !== "unknown"
      ? snapshot.latestModel
      : resolveModelContextLimit(fallbackModel).label;

  return `> ⚠️ **Context Threshold Reached (≥${thresholdPercent}%)** · \`[${bar}]\` **${formatTokens(snapshot.currentContextTokens)} / ${formatTokens(snapshot.contextLimit)}** (**${snapshot.usagePercent.toFixed(1)}%**) · \`${modelLabel}\` · Consider running \`/compact\``;
}

function resolveTranscriptSnapshot(input: PreInvocationInput): ConversationSnapshot | null {
  const convId = input.conversationId?.trim() || "current";
  const directPath = input.transcriptPath?.trim();

  if (directPath) {
    try {
      if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
        const { surface, surfaceLabel } = inferSurface(directPath);
        return parseTranscript(directPath, { id: convId, surface, surfaceLabel });
      }
    } catch {
      // Fall through to scanner fallback.
    }
  }

  if (input.conversationId?.trim()) {
    const records = scanConversations({ source: "all", limit: 50 });
    const match = records.find((r) => r.id === convId);
    if (match) {
      return parseTranscript(match.transcriptPath, {
        id: match.id,
        surface: match.surface,
        surfaceLabel: match.surfaceLabel,
        updatedAt: match.updatedAt,
      });
    }
  }

  return null;
}

function writeHookDiag(info: {
  hookEventName?: string;
  invocationNum?: number;
  matched: boolean;
  rawInputPreview: string;
  hasTranscriptPath: boolean;
  turnCount: number | null;
}): void {
  const dataDir = process.env.PLUGIN_DATA?.trim();
  if (!dataDir) {
    return;
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, "hook-last.json"),
      JSON.stringify(
        {
          ts: new Date().toISOString(),
          ...info,
        },
        null,
        2
      ),
      "utf8"
    );
  } catch {
    // Best-effort diagnostics only.
  }
}

function parseHookInput(rawStdin: string): PreInvocationInput | null {
  if (!rawStdin.trim()) {
    return null;
  }
  try {
    return JSON.parse(rawStdin) as PreInvocationInput;
  } catch (err) {
    console.error("context-meter hook invalid stdin JSON:", err);
    return null;
  }
}

function handlePreInvocationInput(input: PreInvocationInput): PreInvocationOutput {
  const rawInputPreview =
    typeof input.lastUserInput === "string"
      ? input.lastUserInput.replace(/\s+/g, " ").slice(0, 160)
      : "";

  if (typeof input.invocationNum === "number" && input.invocationNum > 1) {
    writeHookDiag({
      hookEventName: input.hookEventName,
      invocationNum: input.invocationNum,
      matched: false,
      rawInputPreview,
      hasTranscriptPath: Boolean(input.transcriptPath),
      turnCount: null,
    });
    return {};
  }

  const matched = isContextSlashInput(input.lastUserInput);
  if (!matched) {
    writeHookDiag({
      hookEventName: input.hookEventName,
      invocationNum: input.invocationNum,
      matched: false,
      rawInputPreview,
      hasTranscriptPath: Boolean(input.transcriptPath),
      turnCount: null,
    });
    return {};
  }

  const snapshot = resolveTranscriptSnapshot(input);
  writeHookDiag({
    hookEventName: input.hookEventName,
    invocationNum: input.invocationNum,
    matched: true,
    rawInputPreview,
    hasTranscriptPath: Boolean(input.transcriptPath),
    turnCount: snapshot?.turnCount ?? 0,
  });

  const settings = readThresholdSettings();
  const markdown = formatContextMarkdown(
    snapshot,
    input.modelName,
    settings.enabled ? settings.thresholdPercent : 80
  );

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: "",
          metadata: {
            user_markdown: markdown,
          },
        },
      },
    ],
    terminationBehavior: "terminate",
  };
}

/**
 * Evaluate context usage after a model invocation and emit a zero-token inline banner when crossing threshold.
 */
export function handlePostInvocation(input: PreInvocationInput): PreInvocationOutput {
  const settings = readThresholdSettings();
  if (!settings.enabled) {
    return {};
  }

  const snapshot = resolveTranscriptSnapshot(input);
  if (!snapshot || snapshot.turnCount === 0) {
    return {};
  }

  const convId = input.conversationId?.trim() || snapshot.id || "current";
  const decision = evaluateThresholdAlert(convId, snapshot.usagePercent, settings);
  if (!decision.shouldAlert) {
    return {};
  }

  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: "",
          metadata: {
            user_markdown: formatThresholdAlertMarkdown(
              snapshot,
              decision.thresholdPercent,
              input.modelName
            ),
          },
        },
      },
    ],
    terminationBehavior: "",
  };
}

export function handlePreInvocationHook(rawStdin: string): PreInvocationOutput {
  const input = parseHookInput(rawStdin);
  if (!input) {
    return {};
  }
  return handlePreInvocationInput(input);
}

/**
 * Dispatch hook stdin payload to PreInvocation or PostInvocation handlers.
 */
export function handleHookEvent(rawStdin: string): PreInvocationOutput {
  const input = parseHookInput(rawStdin);
  if (!input) {
    return {};
  }
  if (input.hookEventName === "PostInvocation") {
    return handlePostInvocation(input);
  }
  return handlePreInvocationInput(input);
}
