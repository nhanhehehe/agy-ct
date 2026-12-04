export interface ModelContextInfo {
  limit: number;
  label: string;
  isEstimated: boolean;
}

/**
 * Resolves the nominal context window token limit for a model identifier.
 */
export function resolveModelContextLimit(modelName: string | undefined | null): ModelContextInfo {
  const raw = (modelName ?? "").trim();
  const lower = raw.toLowerCase();

  if (!lower) {
    return { limit: 1_000_000, label: "Unknown Model", isEstimated: true };
  }

  if (lower.includes("gemini-1.5-pro")) {
    return { limit: 2_000_000, label: raw, isEstimated: false };
  }

  if (
    lower.includes("gemini-4") ||
    lower.includes("gemini-3") ||
    lower.includes("gemini-2.5") ||
    lower.includes("gemini-2.0") ||
    lower.includes("gemini-1.5") ||
    lower.includes("gemini")
  ) {
    return { limit: 1_000_000, label: raw, isEstimated: false };
  }

  if (lower.includes("claude")) {
    return { limit: 200_000, label: raw, isEstimated: false };
  }

  if (lower.includes("gpt-4.1")) {
    return { limit: 1_000_000, label: raw, isEstimated: false };
  }

  if (
    lower.includes("gpt-5") ||
    /\bo1\b/.test(lower) ||
    /\bo3\b/.test(lower) ||
    /\bo4\b/.test(lower) ||
    lower.startsWith("o1-") ||
    lower.startsWith("o3-") ||
    lower.startsWith("o4-")
  ) {
    return { limit: 200_000, label: raw, isEstimated: false };
  }

  if (lower.includes("gpt-4o")) {
    return { limit: 128_000, label: raw, isEstimated: false };
  }

  return { limit: 1_000_000, label: raw, isEstimated: true };
}
