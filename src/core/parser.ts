import fs from "node:fs";
import { resolveModelContextLimit } from "./models.ts";
import type { ConversationRecord } from "./scanner.ts";

export type ContextHealth = "healthy" | "warning" | "critical";

export interface TurnToolCallSummary {
  name: string;
  count: number;
}

export interface ContextTurn {
  turn: number;
  stepIndex: number;
  createdAt: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  totalContextTokens: number;
  outputTokens: number;
  deltaTokens: number;
  cacheHitRatio: number;
  isCompaction: boolean;
  toolCalls: TurnToolCallSummary[];
}

export interface ConversationSnapshot {
  id: string;
  title: string;
  surface: string;
  surfaceLabel: string;
  transcriptPath: string;
  latestModel: string;
  contextLimit: number;
  isEstimatedLimit: boolean;
  currentContextTokens: number;
  currentUncachedTokens: number;
  currentCacheReadTokens: number;
  usagePercent: number;
  remainingTokens: number;
  peakContextTokens: number;
  latestCacheHitRatio: number;
  avgCacheHitRatio: number;
  totalOutputTokens: number;
  turnCount: number;
  compactionCount: number;
  health: ContextHealth;
  lastUpdatedAt: string;
  turns: ContextTurn[];
}

export interface ConversationSummaryItem {
  id: string;
  title: string;
  surface: string;
  surfaceLabel: string;
  model: string;
  currentContextTokens: number;
  contextLimit: number;
  usagePercent: number;
  turnCount: number;
  updatedAt: string;
}

interface RawTranscriptLine {
  step_index?: number;
  type?: string;
  created_at?: string;
  content?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: Array<{ name?: string }>;
}

function collapseWhitespace(text: string, maxLen: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractTitleFromUserInput(content: unknown, fallbackId: string): string {
  if (typeof content !== "string" || !content.trim()) {
    return fallbackId.slice(0, 8);
  }
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const raw = match ? match[1] : content;
  const cleaned = collapseWhitespace(raw, 80);
  return cleaned || fallbackId.slice(0, 8);
}

function summarizeToolCalls(toolCalls: RawTranscriptLine["tool_calls"]): TurnToolCallSummary[] {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return [];
  }
  const counts = new Map<string, number>();
  for (const call of toolCalls) {
    const name = typeof call?.name === "string" && call.name.trim() ? call.name.trim() : "unknown";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
}

function resolveHealth(usagePercent: number): ContextHealth {
  if (usagePercent >= 80) {
    return "critical";
  }
  if (usagePercent >= 60) {
    return "warning";
  }
  return "healthy";
}

function toSafeNumber(val: unknown): number {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : 0;
}

export function parseTranscript(
  filePath: string,
  meta: {
    id: string;
    surface: string;
    surfaceLabel: string;
    updatedAt?: string;
    titleOverride?: string;
  }
): ConversationSnapshot {
  let rawText = "";
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    rawText = "";
  }

  const trimmedOverride = meta.titleOverride?.trim();
  let title = trimmedOverride ? collapseWhitespace(trimmedOverride, 80) : meta.id.slice(0, 8);
  let titleResolved = Boolean(trimmedOverride);
  const turns: ContextTurn[] = [];
  let prevTotal = 0;
  let peakContextTokens = 0;
  let totalOutputTokens = 0;
  let totalCacheReadAcrossTurns = 0;
  let totalContextAcrossTurns = 0;
  let compactionCount = 0;
  let lastCreatedAt = meta.updatedAt ?? "";

  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    let entry: RawTranscriptLine;
    try {
      entry = JSON.parse(trimmed) as RawTranscriptLine;
    } catch {
      // Tolerate malformed or actively-being-written trailing JSONL line.
      continue;
    }

    if (!titleResolved && entry.type === "USER_INPUT") {
      title = extractTitleFromUserInput(entry.content, meta.id);
      titleResolved = true;
    }

    if (typeof entry.created_at === "string" && entry.created_at) {
      lastCreatedAt = entry.created_at;
    }

    const hasTokenFields =
      typeof entry.input_tokens === "number" || typeof entry.cache_read_tokens === "number";
    const isModelTurn = entry.type === "PLANNER_RESPONSE" || hasTokenFields;

    if (!isModelTurn) {
      continue;
    }

    const turnNumber = turns.length + 1;
    const inputTokens = toSafeNumber(entry.input_tokens);
    const cacheReadTokens = toSafeNumber(entry.cache_read_tokens);
    const outputTokens = toSafeNumber(entry.output_tokens);
    const totalContextTokens = inputTokens + cacheReadTokens;
    const deltaTokens = turnNumber === 1 ? totalContextTokens : totalContextTokens - prevTotal;
    const cacheHitRatio = totalContextTokens > 0 ? cacheReadTokens / totalContextTokens : 0;
    const isCompaction =
      turnNumber > 1 &&
      totalContextTokens < prevTotal * 0.75 &&
      prevTotal - totalContextTokens > 5000;

    if (isCompaction) {
      compactionCount += 1;
    }
    if (totalContextTokens > peakContextTokens) {
      peakContextTokens = totalContextTokens;
    }

    totalOutputTokens += outputTokens;
    totalCacheReadAcrossTurns += cacheReadTokens;
    totalContextAcrossTurns += totalContextTokens;

    turns.push({
      turn: turnNumber,
      stepIndex: typeof entry.step_index === "number" ? entry.step_index : turnNumber - 1,
      createdAt: typeof entry.created_at === "string" ? entry.created_at : "",
      model: typeof entry.model === "string" && entry.model ? entry.model : "unknown",
      inputTokens,
      cacheReadTokens,
      totalContextTokens,
      outputTokens,
      deltaTokens,
      cacheHitRatio,
      isCompaction,
      toolCalls: summarizeToolCalls(entry.tool_calls),
    });

    prevTotal = totalContextTokens;
  }

  const latestTurn = turns.length > 0 ? turns[turns.length - 1] : null;
  const latestModel = latestTurn?.model ?? "unknown";
  const modelInfo = resolveModelContextLimit(latestModel === "unknown" ? "" : latestModel);
  const currentContextTokens = latestTurn?.totalContextTokens ?? 0;
  const currentUncachedTokens = latestTurn?.inputTokens ?? 0;
  const currentCacheReadTokens = latestTurn?.cacheReadTokens ?? 0;
  const usagePercent =
    modelInfo.limit > 0
      ? Math.round((currentContextTokens / modelInfo.limit) * 1000) / 10
      : 0;
  const remainingTokens = Math.max(0, modelInfo.limit - currentContextTokens);
  const latestCacheHitRatio = latestTurn?.cacheHitRatio ?? 0;
  const avgCacheHitRatio =
    totalContextAcrossTurns > 0 ? totalCacheReadAcrossTurns / totalContextAcrossTurns : 0;

  return {
    id: meta.id,
    title,
    surface: meta.surface,
    surfaceLabel: meta.surfaceLabel,
    transcriptPath: filePath,
    latestModel,
    contextLimit: modelInfo.limit,
    isEstimatedLimit: modelInfo.isEstimated,
    currentContextTokens,
    currentUncachedTokens,
    currentCacheReadTokens,
    usagePercent,
    remainingTokens,
    peakContextTokens,
    latestCacheHitRatio,
    avgCacheHitRatio,
    totalOutputTokens,
    turnCount: turns.length,
    compactionCount,
    health: resolveHealth(usagePercent),
    lastUpdatedAt: lastCreatedAt,
    turns,
  };
}

export function summarizeConversationFast(
  record: ConversationRecord,
  titleOverride?: string
): ConversationSummaryItem {
  const snap = parseTranscript(record.transcriptPath, {
    id: record.id,
    surface: record.surface,
    surfaceLabel: record.surfaceLabel,
    updatedAt: record.updatedAt,
    titleOverride,
  });

  return {
    id: snap.id,
    title: snap.title,
    surface: snap.surface,
    surfaceLabel: snap.surfaceLabel,
    model: snap.latestModel,
    currentContextTokens: snap.currentContextTokens,
    contextLimit: snap.contextLimit,
    usagePercent: snap.usagePercent,
    turnCount: snap.turnCount,
    updatedAt: record.updatedAt,
  };
}
