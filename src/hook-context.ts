import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveModelContextLimit } from "./core/models.ts";
import { parseTranscript, type ConversationSnapshot } from "./core/parser.ts";
import { scanConversations } from "./core/scanner.ts";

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

const CONTEXT_SLASH_RE = /^\/(?:context-meter[:/])?context\s*$/i;

export function isContextSlashInput(input: string | undefined | null): boolean {
  if (typeof input !== "string") {
    return false;
  }
  return CONTEXT_SLASH_RE.test(input.trim());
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

function resolveHealthLabel(usagePercent: number): string {
  if (usagePercent >= 80) return "Near Limit";
  if (usagePercent >= 60) return "Warning";
  return "Healthy";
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
  fallbackModel?: string
): string {
  if (!snapshot || snapshot.turnCount === 0) {
    const modelInfo = resolveModelContextLimit(
      snapshot?.latestModel && snapshot.latestModel !== "unknown"
        ? snapshot.latestModel
        : fallbackModel
    );
    const bar = buildProgressBar(0);
    return [
      `**Context Window** \`[${bar}]\` **0 / ${formatTokens(modelInfo.limit)}** (**0.0%** · Healthy)`,
      `- **Model:** \`${modelInfo.label}\` · **Turns:** 0 (chưa có lượt gọi model nào được ghi nhận)`,
    ].join("\n");
  }

  const bar = buildProgressBar(snapshot.usagePercent);
  const healthLabel = resolveHealthLabel(snapshot.usagePercent);
  const cachePct = Math.round(snapshot.latestCacheHitRatio * 100);
  const modelLabel =
    snapshot.latestModel && snapshot.latestModel !== "unknown"
      ? snapshot.latestModel
      : resolveModelContextLimit(fallbackModel).label;

  const lines = [
    `**Context Window** \`[${bar}]\` **${formatTokens(snapshot.currentContextTokens)} / ${formatTokens(snapshot.contextLimit)}** (**${snapshot.usagePercent.toFixed(1)}%** · ${healthLabel})`,
    `- **Cache Hit:** ${cachePct}% (${formatTokens(snapshot.currentCacheReadTokens)} cached + ${formatTokens(snapshot.currentUncachedTokens)} new) · **Peak:** ${formatTokens(snapshot.peakContextTokens)} · **Turns:** ${snapshot.turnCount} · **Model:** \`${modelLabel}\``,
  ];

  if (snapshot.usagePercent >= 75) {
    lines.push(`- **Tip:** Context đã đạt ${snapshot.usagePercent.toFixed(1)}%, bạn có thể chạy \`/compact\` để nén hội thoại.`);
  }

  return lines.join("\n");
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

export function handlePreInvocationHook(rawStdin: string): PreInvocationOutput {
  if (!rawStdin.trim()) {
    return {};
  }

  let input: PreInvocationInput;
  try {
    input = JSON.parse(rawStdin) as PreInvocationInput;
  } catch (err) {
    console.error("context-meter hook invalid stdin JSON:", err);
    return {};
  }

  if (!isContextSlashInput(input.lastUserInput)) {
    return {};
  }

  const snapshot = resolveTranscriptSnapshot(input);
  const markdown = formatContextMarkdown(snapshot, input.modelName);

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

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function readAllStdinSync(): string {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

if (isExecutedDirectly()) {
  try {
    const raw = readAllStdinSync();
    const out = handlePreInvocationHook(raw);
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } catch (err) {
    console.error("context-meter hook unexpected error:", err);
    process.stdout.write("{}\n");
  }
}
