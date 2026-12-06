import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface ThresholdSettings {
  enabled: boolean;
  thresholdPercent: number;
}

export const DEFAULT_THRESHOLD_SETTINGS: ThresholdSettings = {
  enabled: true,
  thresholdPercent: 75,
};

interface AlertEntry {
  lastAlertedThreshold: number | null;
  lastAlertedAt: string;
}

type AlertStateMap = Record<string, AlertEntry>;

const MAX_ALERT_STATE_ENTRIES = 100;

/**
 * Resolve persistent plugin data directory used by both hooks and the MCP server.
 */
export function resolveDataDir(overrideDir?: string): string {
  const override = overrideDir?.trim();
  if (override) {
    return override;
  }

  const fromEnv = process.env.CONTEXT_METER_DATA_DIR?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const fromPluginData = process.env.PLUGIN_DATA?.trim();
  if (fromPluginData && !fromPluginData.startsWith("${")) {
    return fromPluginData;
  }

  return path.join(os.homedir(), ".gemini", "config", "context-meter-data");
}

/**
 * Clamp threshold percentage to an integer in [10, 99].
 */
export function clampThresholdPercent(
  value: unknown,
  fallback = DEFAULT_THRESHOLD_SETTINGS.thresholdPercent
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(99, Math.max(10, Math.round(num)));
}

function sanitizeSettings(
  raw: unknown,
  base: ThresholdSettings = DEFAULT_THRESHOLD_SETTINGS
): ThresholdSettings {
  if (!raw || typeof raw !== "object") {
    return { ...base };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = typeof obj.enabled === "boolean" ? obj.enabled : base.enabled;
  const thresholdPercent =
    obj.thresholdPercent !== undefined
      ? clampThresholdPercent(obj.thresholdPercent, base.thresholdPercent)
      : base.thresholdPercent;
  return { enabled, thresholdPercent };
}

function settingsFilePath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), "settings.json");
}

function alertStateFilePath(dataDir?: string): string {
  return path.join(resolveDataDir(dataDir), "alert-state.json");
}

/**
 * Read threshold alert settings from disk, failing open to defaults.
 */
export function readThresholdSettings(dataDir?: string): ThresholdSettings {
  const filePath = settingsFilePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_THRESHOLD_SETTINGS };
    }
    const raw = fs.readFileSync(filePath, "utf8");
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_THRESHOLD_SETTINGS };
  }
}

/**
 * Merge and persist threshold alert settings to disk.
 */
export function writeThresholdSettings(
  update: Partial<ThresholdSettings>,
  dataDir?: string
): ThresholdSettings {
  const current = readThresholdSettings(dataDir);
  const next = sanitizeSettings(update, current);
  const filePath = settingsFilePath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

function readAlertState(filePath: string): AlertStateMap {
  try {
    if (!fs.existsSync(filePath)) {
      return {};
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {};
    }
    const out: AlertStateMap = {};
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const entry = val as Record<string, unknown>;
      const lastAlertedThreshold =
        typeof entry.lastAlertedThreshold === "number" && Number.isFinite(entry.lastAlertedThreshold)
          ? entry.lastAlertedThreshold
          : null;
      const lastAlertedAt = typeof entry.lastAlertedAt === "string" ? entry.lastAlertedAt : "";
      out[key] = { lastAlertedThreshold, lastAlertedAt };
    }
    return out;
  } catch {
    return {};
  }
}

function writeAlertState(filePath: string, state: AlertStateMap): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // Best-effort persistence only.
  }
}

function trimAlertState(state: AlertStateMap): AlertStateMap {
  const entries = Object.entries(state);
  if (entries.length <= MAX_ALERT_STATE_ENTRIES) {
    return state;
  }
  entries.sort((a, b) => {
    const ta = Date.parse(a[1].lastAlertedAt) || 0;
    const tb = Date.parse(b[1].lastAlertedAt) || 0;
    return tb - ta;
  });
  return Object.fromEntries(entries.slice(0, MAX_ALERT_STATE_ENTRIES));
}

/**
 * Evaluate whether an inline threshold alert should fire for the given conversation.
 * Fires once per threshold crossing and resets if usage drops below threshold (e.g. after /compact).
 */
export function evaluateThresholdAlert(
  conversationId: string,
  usagePercent: number,
  settings: ThresholdSettings,
  dataDir?: string
): { shouldAlert: boolean; thresholdPercent: number } {
  if (!settings.enabled) {
    return { shouldAlert: false, thresholdPercent: settings.thresholdPercent };
  }

  const filePath = alertStateFilePath(dataDir);
  const state = readAlertState(filePath);
  const existing = state[conversationId];

  if (usagePercent < settings.thresholdPercent) {
    if (existing !== undefined && existing.lastAlertedThreshold !== null) {
      delete state[conversationId];
      writeAlertState(filePath, state);
    }
    return { shouldAlert: false, thresholdPercent: settings.thresholdPercent };
  }

  if (existing?.lastAlertedThreshold === settings.thresholdPercent) {
    return { shouldAlert: false, thresholdPercent: settings.thresholdPercent };
  }

  state[conversationId] = {
    lastAlertedThreshold: settings.thresholdPercent,
    lastAlertedAt: new Date().toISOString(),
  };
  writeAlertState(filePath, trimAlertState(state));
  return { shouldAlert: true, thresholdPercent: settings.thresholdPercent };
}
