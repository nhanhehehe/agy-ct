import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type SurfaceSource = "all" | "antigravity" | "antigravity-ide" | "antigravity-cli";

interface TurnToolCallSummary {
  name: string;
  count: number;
}

interface ContextTurn {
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

interface ConversationSnapshot {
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
  health: "healthy" | "warning" | "critical";
  lastUpdatedAt: string;
  turns: ContextTurn[];
}

interface ConversationSummaryItem {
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

interface ThresholdSettings {
  enabled: boolean;
  thresholdPercent: number;
}

interface ContextMeterPayload {
  sourceFilter: SurfaceSource;
  envConversationId: string | null;
  generatedAt: string;
  active: ConversationSnapshot | null;
  turnsTruncated: boolean;
  totalTurnsBeforeTruncation: number;
  conversations: ConversationSummaryItem[];
  settings?: ThresholdSettings;
}

const POLL_INTERVAL_MS = 2500;
const THRESHOLD_PRESETS = [60, 70, 75, 80, 90];

const state: {
  payload: ContextMeterPayload | null;
  sourceFilter: SurfaceSource;
  selectedConversationId: string | null;
  limitOverride: number | null;
  showLimitLine: boolean;
  selectedTurn: number | null;
  livePolling: boolean;
  inFlight: boolean;
  canCallTools: boolean;
  lastError: string | null;
  renderedConversationId: string | null;
  lastMainSignature: string;
  lastSelectSignature: string;
  settings: ThresholdSettings;
  savingSettings: boolean;
} = {
  payload: null,
  sourceFilter: "all",
  selectedConversationId: null,
  limitOverride: null,
  showLimitLine: false,
  selectedTurn: null,
  livePolling: true,
  inFlight: false,
  canCallTools: true,
  lastError: null,
  renderedConversationId: null,
  lastMainSignature: "",
  lastSelectSignature: "",
  settings: { enabled: true, thresholdPercent: 75 },
  savingSettings: false,
};

let pollTimer: number | null = null;

const app = new App({ name: "Context Meter", version: "0.1.0" }, {});

const mainEl = document.getElementById("main-content") as HTMLElement;
const convSelect = document.getElementById("conv-select") as HTMLSelectElement;
const liveToggleBtn = document.getElementById("live-toggle") as HTMLButtonElement;
const refreshBtn = document.getElementById("refresh-btn") as HTMLButtonElement;
const liveDotEl = document.getElementById("live-dot") as HTMLElement;
const lastSyncEl = document.getElementById("last-sync") as HTMLElement;
const statusBannerEl = document.getElementById("status-banner") as HTMLElement;
const filterButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>("[data-source]")
);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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

function formatSignedTokens(n: number): string {
  const prefix = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${prefix}${formatTokens(Math.abs(n))}`;
}

function formatRelativeTime(iso: string): string {
  if (!iso) {
    return "";
  }
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) {
    return "";
  }
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 10) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.round(diffHr / 24)}d ago`;
}

function clampThreshold(value: number): number {
  if (!Number.isFinite(value)) {
    return state.settings.thresholdPercent;
  }
  return Math.min(99, Math.max(10, Math.round(value)));
}

function syncSettingsFromPayload(payload: ContextMeterPayload | null): void {
  if (!payload?.settings || state.savingSettings) {
    return;
  }
  state.settings = {
    enabled: Boolean(payload.settings.enabled),
    thresholdPercent: clampThreshold(payload.settings.thresholdPercent),
  };
}

function setBanner(message: string | null): void {
  state.lastError = message;
  if (!message) {
    statusBannerEl.classList.add("is-hidden");
    statusBannerEl.textContent = "";
  } else {
    statusBannerEl.classList.remove("is-hidden");
    statusBannerEl.textContent = message;
  }
}

function applyHostContext(ctx: ReturnType<App["getHostContext"]>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute("data-theme", ctx.theme);
    document.body.setAttribute("data-theme", ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function updateTopBarControls(): void {
  for (const btn of filterButtons) {
    const src = btn.dataset.source as SurfaceSource;
    btn.classList.toggle("is-active", src === state.sourceFilter);
  }
  liveToggleBtn.classList.toggle("is-active", state.livePolling);
  liveToggleBtn.textContent = state.livePolling ? "Live" : "Paused";
  liveDotEl.classList.toggle("is-live", state.livePolling);

  if (state.payload?.generatedAt) {
    lastSyncEl.textContent = `Updated ${formatRelativeTime(state.payload.generatedAt)}`;
  }

  const list = state.payload?.conversations ?? [];
  if (list.length === 0) {
    if (state.lastSelectSignature !== "empty" && document.activeElement !== convSelect) {
      convSelect.innerHTML = `<option value="">No conversations found</option>`;
      state.lastSelectSignature = "empty";
    }
    return;
  }

  const activeId = state.selectedConversationId ?? state.payload?.active?.id ?? list[0].id;
  const selectRows = list.map((item) => {
    const rel = formatRelativeTime(item.updatedAt);
    return {
      id: item.id,
      selected: item.id === activeId,
      label: `[${item.surfaceLabel}] ${item.title} (${formatTokens(item.currentContextTokens)} · ${rel})`,
    };
  });
  const selectSignature = `${activeId}|${selectRows.map((r) => `${r.id}:${r.label}`).join(";")}`;

  if (selectSignature !== state.lastSelectSignature && document.activeElement !== convSelect) {
    convSelect.innerHTML = selectRows
      .map(
        (row) =>
          `<option value="${escapeHtml(row.id)}" ${row.selected ? "selected" : ""}>${escapeHtml(row.label)}</option>`
      )
      .join("");
    state.lastSelectSignature = selectSignature;
  }
}

function getEffectiveLimit(snap: ConversationSnapshot): number {
  return state.limitOverride ?? snap.contextLimit;
}

function getHealth(usagePct: number): { cls: string; label: string } {
  if (usagePct >= 80) return { cls: "cm-health-critical", label: "Near Limit" };
  if (usagePct >= 60) return { cls: "cm-health-warning", label: "Warning" };
  return { cls: "cm-health-healthy", label: "Healthy" };
}

function renderChartSvg(snap: ConversationSnapshot, limit: number): string {
  const turns = snap.turns;
  if (turns.length === 0) {
    return `<div class="cm-empty-sub">No model turns recorded in this conversation yet.</div>`;
  }

  const width = 680;
  const height = 185;
  const padL = 48;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxTurnTotal = Math.max(...turns.map((t) => t.totalContextTokens), 1);
  const yMax = state.showLimitLine ? Math.max(maxTurnTotal * 1.08, limit) : maxTurnTotal * 1.12;

  const xForIdx = (idx: number): number => {
    if (turns.length === 1) return padL + plotW / 2;
    return padL + (idx / (turns.length - 1)) * plotW;
  };
  const yForVal = (val: number): number => {
    return padT + plotH - Math.min(1, Math.max(0, val / yMax)) * plotH;
  };

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => {
    const val = Math.round(yMax * frac);
    const y = yForVal(val);
    return `
      <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 3" />
      <text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-size="10" fill="currentColor" opacity="0.65">${formatTokens(val)}</text>
    `;
  });

  const barWidth = Math.max(6, Math.min(26, (plotW / Math.max(turns.length, 1)) * 0.56));
  const bars = turns.map((t, idx) => {
    const cx = xForIdx(idx);
    const x = cx - barWidth / 2;
    const totalY = yForVal(t.totalContextTokens);
    const cacheY = yForVal(t.cacheReadTokens);
    const baseY = yForVal(0);
    const cacheH = Math.max(0, baseY - cacheY);
    const uncachedH = Math.max(0, cacheY - totalY);
    const isSelected = state.selectedTurn === t.turn;
    const strokeAttr = isSelected ? `stroke="#f8fafc" stroke-width="1.5"` : "";

    return `
      <g class="cm-turn-bar" data-turn="${t.turn}" style="cursor:pointer">
        <rect x="${x}" y="${cacheY}" width="${barWidth}" height="${cacheH}" rx="2" fill="var(--cm-cache)" opacity="${isSelected ? 1 : 0.86}" ${strokeAttr} />
        <rect x="${x}" y="${totalY}" width="${barWidth}" height="${uncachedH}" rx="2" fill="var(--cm-uncached)" opacity="${isSelected ? 1 : 0.9}" />
        ${
          t.isCompaction
            ? `<text x="${cx}" y="${Math.max(10, totalY - 6)}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--cm-cache)">↓ Compact</text>`
            : ""
        }
      </g>
    `;
  });

  const totalLinePts = turns
    .map((t, idx) => `${xForIdx(idx).toFixed(1)},${yForVal(t.totalContextTokens).toFixed(1)}`)
    .join(" ");

  const limitLine = state.showLimitLine
    ? `<line x1="${padL}" y1="${yForVal(limit)}" x2="${width - padR}" y2="${yForVal(limit)}" stroke="var(--cm-danger)" stroke-width="1.5" stroke-dasharray="5 4" />
       <text x="${width - padR}" y="${Math.max(12, yForVal(limit) - 4)}" text-anchor="end" font-size="10" fill="var(--cm-danger)">Limit ${formatTokens(limit)}</text>`
    : "";

  const stepLabelEvery = Math.max(1, Math.ceil(turns.length / 8));
  const xLabels = turns
    .filter((_, idx) => idx === 0 || idx === turns.length - 1 || idx % stepLabelEvery === 0)
    .map((t) => {
      const idx = turns.indexOf(t);
      return `<text x="${xForIdx(idx)}" y="${height - 5}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.65">T${t.turn}</text>`;
    });

  return `
    <svg class="cm-chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
      ${gridTicks.join("")}
      ${limitLine}
      ${bars.join("")}
      <polyline fill="none" stroke="var(--cm-text)" stroke-opacity="0.45" stroke-width="1.5" points="${totalLinePts}" />
      ${xLabels.join("")}
    </svg>
  `;
}

function renderTurnInspector(snap: ConversationSnapshot): string {
  if (snap.turns.length === 0) return "";
  const target =
    snap.turns.find((t) => t.turn === state.selectedTurn) ?? snap.turns[snap.turns.length - 1];
  const toolsHtml =
    target.toolCalls.length > 0
      ? target.toolCalls
          .map(
            (tc) =>
              `<span class="cm-tool-tag">${escapeHtml(tc.name)}${tc.count > 1 ? ` ×${tc.count}` : ""}</span>`
          )
          .join("")
      : `<span class="cm-empty-sub">No tool calls</span>`;

  return `
    <div class="cm-tooltip">
      <div>
        <strong>Turn ${target.turn}</strong> (step ${target.stepIndex}) ·
        Total <strong>${formatTokens(target.totalContextTokens)}</strong>
        (Cache ${formatTokens(target.cacheReadTokens)} + New ${formatTokens(target.inputTokens)}) ·
        Output ${formatTokens(target.outputTokens)} ·
        Δ <span class="${target.deltaTokens >= 0 ? "cm-delta-pos" : "cm-delta-neg"}">${formatSignedTokens(target.deltaTokens)}</span>
      </div>
      <div class="cm-tool-tags">${toolsHtml}</div>
    </div>
  `;
}

function render(): void {
  updateTopBarControls();

  const payload = state.payload;
  if (!payload) {
    return;
  }

  const snap = payload.active;
  if (!snap) {
    if (state.lastMainSignature !== "empty") {
      mainEl.innerHTML = `
      <section class="cm-empty-card">
        <div class="cm-empty-title">No conversations found for this filter</div>
        <div class="cm-empty-sub">Try switching the surface filter to <strong>All</strong> or start a chat in Antigravity IDE.</div>
      </section>
    `;
      state.renderedConversationId = null;
      state.lastMainSignature = "empty";
    }
    return;
  }

  if (document.activeElement?.id === "alert-threshold-input") {
    return;
  }

  const mainSignature = [
    snap.id,
    snap.title,
    snap.latestModel,
    snap.turnCount,
    snap.currentContextTokens,
    snap.currentCacheReadTokens,
    snap.currentUncachedTokens,
    snap.totalOutputTokens,
    snap.compactionCount,
    snap.lastUpdatedAt,
    snap.turns.length,
    state.limitOverride ?? "auto",
    state.showLimitLine ? 1 : 0,
    state.selectedTurn ?? "none",
    payload.turnsTruncated ? 1 : 0,
    state.settings.enabled ? 1 : 0,
    state.settings.thresholdPercent,
  ].join("|");

  if (mainSignature === state.lastMainSignature) {
    return;
  }

  const sameConversation = state.renderedConversationId === snap.id;
  const prevLedger = mainEl.querySelector<HTMLElement>(".cm-ledger-wrap");
  const savedLedgerTop = sameConversation && prevLedger ? prevLedger.scrollTop : 0;
  const savedLedgerLeft = sameConversation && prevLedger ? prevLedger.scrollLeft : 0;
  const savedWindowScrollY = sameConversation ? window.scrollY : 0;

  const limit = getEffectiveLimit(snap);
  const usagePct = limit > 0 ? Math.min(999, Math.round((snap.currentContextTokens / limit) * 1000) / 10) : 0;
  const cachePctOfBar = limit > 0 ? Math.min(100, (snap.currentCacheReadTokens / limit) * 100) : 0;
  const uncachedPctOfBar =
    limit > 0 ? Math.min(100 - cachePctOfBar, (snap.currentUncachedTokens / limit) * 100) : 0;
  const remainingTokens = Math.max(0, limit - snap.currentContextTokens);
  const health = getHealth(usagePct);
  const lastTurn = snap.turns.length > 0 ? snap.turns[snap.turns.length - 1] : null;
  const lastDelta = lastTurn ? lastTurn.deltaTokens : 0;

  const limitOptions: Array<{ label: string; value: number | null }> = [
    { label: "Auto", value: null },
    { label: "200K", value: 200_000 },
    { label: "1M", value: 1_000_000 },
    { label: "2M", value: 2_000_000 },
  ];

  const ledgerRows = [...snap.turns]
    .reverse()
    .map((t) => {
      const selected = state.selectedTurn === t.turn ? "is-selected" : "";
      const deltaClass = t.deltaTokens >= 0 ? "cm-delta-pos" : "cm-delta-neg";
      const tools =
        t.toolCalls.length > 0
          ? t.toolCalls
              .map(
                (tc) =>
                  `<span class="cm-tool-tag">${escapeHtml(tc.name)}${tc.count > 1 ? ` ×${tc.count}` : ""}</span>`
              )
              .join("")
          : `<span class="cm-sync-time">—</span>`;
      return `
        <tr data-row-turn="${t.turn}" class="${selected}" style="cursor:pointer">
          <td>T${t.turn}${t.isCompaction ? ' <span class="cm-tool-tag">↓</span>' : ""}</td>
          <td><strong>${formatTokens(t.totalContextTokens)}</strong></td>
          <td class="${deltaClass}">${formatSignedTokens(t.deltaTokens)}</td>
          <td>${Math.round(t.cacheHitRatio * 100)}%</td>
          <td>${formatTokens(t.outputTokens)}</td>
          <td><div class="cm-tool-tags">${tools}</div></td>
        </tr>
      `;
    })
    .join("");

  mainEl.innerHTML = `
    <section class="cm-card">
      <div class="cm-hero-head">
        <div class="cm-conv-meta">
          <div class="cm-conv-title" title="${escapeHtml(snap.title)}">${escapeHtml(snap.title)}</div>
          <div class="cm-badges">
            <span class="cm-badge">${escapeHtml(snap.surfaceLabel)}</span>
            <span class="cm-badge">${escapeHtml(snap.latestModel)}</span>
            <span class="cm-badge ${health.cls}">${health.label}</span>
            ${snap.compactionCount > 0 ? `<span class="cm-badge">${snap.compactionCount} compaction</span>` : ""}
            ${snap.isEstimatedLimit && state.limitOverride === null ? `<span class="cm-badge">Est. limit</span>` : ""}
          </div>
        </div>

        <div class="cm-limit-row">
          <span class="cm-limit-label">Limit:</span>
          <div class="cm-pill-group">
            ${limitOptions
              .map(
                (opt) =>
                  `<button class="cm-pill ${state.limitOverride === opt.value ? "is-active" : ""}" data-limit="${opt.value ?? "auto"}" type="button">${opt.label}</button>`
              )
              .join("")}
          </div>
        </div>
      </div>

      <div class="cm-hero-numbers">
        <div>
          <span class="cm-token-big">${formatTokens(snap.currentContextTokens)}</span>
          <span class="cm-token-limit">/ ${formatTokens(limit)} tokens</span>
        </div>
        <div class="cm-pct-big ${health.cls}" style="background:none;border:none;padding:0">${usagePct.toFixed(1)}%</div>
      </div>

      <div class="cm-bar-wrap" aria-label="Context window usage">
        <div class="cm-bar-seg cm-bar-cache" style="width:${cachePctOfBar.toFixed(2)}%" title="Cache read: ${formatTokens(snap.currentCacheReadTokens)}"></div>
        <div class="cm-bar-seg cm-bar-uncached" style="width:${uncachedPctOfBar.toFixed(2)}%" title="Uncached input: ${formatTokens(snap.currentUncachedTokens)}"></div>
        ${
          state.settings.enabled
            ? `<div class="cm-bar-tick cm-bar-tick-alert" style="left:${state.settings.thresholdPercent}%" title="Inline alert threshold: ${state.settings.thresholdPercent}%"></div>`
            : `<div class="cm-bar-tick" style="left:75%" title="75% threshold"></div>`
        }
        ${
          !state.settings.enabled || state.settings.thresholdPercent !== 90
            ? `<div class="cm-bar-tick" style="left:90%" title="90% threshold"></div>`
            : ""
        }
      </div>

      <div class="cm-bar-legend">
        <div class="cm-legend-items">
          <span class="cm-legend-item"><span class="cm-swatch" style="background:var(--cm-cache)"></span>Cache Read ${formatTokens(snap.currentCacheReadTokens)}</span>
          <span class="cm-legend-item"><span class="cm-swatch" style="background:var(--cm-uncached)"></span>New Input ${formatTokens(snap.currentUncachedTokens)}</span>
        </div>
        <span>Remaining ${formatTokens(remainingTokens)}</span>
      </div>

      <div class="cm-alert-row">
        <span class="cm-limit-label">Inline Alert:</span>
        <button
          id="alert-enabled-toggle"
          class="cm-btn cm-btn-toggle ${state.settings.enabled ? "is-active" : ""}"
          type="button"
          aria-pressed="${state.settings.enabled ? "true" : "false"}"
          title="Toggle inline chat banner when threshold is reached"
        >
          ${state.settings.enabled ? "On" : "Off"}
        </button>
        <div class="cm-pill-group" role="group" aria-label="Threshold presets">
          ${THRESHOLD_PRESETS.map(
            (pct) =>
              `<button class="cm-pill ${state.settings.thresholdPercent === pct ? "is-active" : ""}" data-threshold="${pct}" type="button" ${state.settings.enabled ? "" : "disabled"}>${pct}%</button>`
          ).join("")}
        </div>
        <label class="cm-threshold-input-wrap" title="Custom threshold (10–99%)">
          <input
            id="alert-threshold-input"
            class="cm-threshold-input"
            type="number"
            min="10"
            max="99"
            value="${state.settings.thresholdPercent}"
            ${state.settings.enabled ? "" : "disabled"}
            aria-label="Custom alert threshold percentage"
          />
          <span class="cm-limit-label">%</span>
        </label>
      </div>

      ${
        state.settings.enabled && usagePct >= state.settings.thresholdPercent
          ? `<div class="cm-threshold-callout">⚠️ Threshold <strong>${state.settings.thresholdPercent}%</strong> reached (${usagePct.toFixed(1)}%) — consider running <code>/compact</code>.</div>`
          : ""
      }

      <div class="cm-kpi-grid">
        <div class="cm-kpi">
          <span class="cm-kpi-label">Cache Hit (Latest)</span>
          <span class="cm-kpi-val">${Math.round(snap.latestCacheHitRatio * 100)}%</span>
        </div>
        <div class="cm-kpi">
          <span class="cm-kpi-label">Last Turn Δ</span>
          <span class="cm-kpi-val ${lastDelta >= 0 ? "cm-delta-pos" : "cm-delta-neg"}">${formatSignedTokens(lastDelta)}</span>
        </div>
        <div class="cm-kpi">
          <span class="cm-kpi-label">Peak Context</span>
          <span class="cm-kpi-val">${formatTokens(snap.peakContextTokens)}</span>
        </div>
        <div class="cm-kpi">
          <span class="cm-kpi-label">Total Output (${snap.turnCount}T)</span>
          <span class="cm-kpi-val">${formatTokens(snap.totalOutputTokens)}</span>
        </div>
      </div>
    </section>

    <section class="cm-card">
      <div class="cm-section-head">
        <h2 class="cm-section-title">Turn-by-Turn Context Growth</h2>
        <button id="toggle-limit-line" class="cm-btn ${state.showLimitLine ? "is-active" : ""}" type="button">
          ${state.showLimitLine ? "Hide Limit Line" : "Show Limit Line"}
        </button>
      </div>
      <div class="cm-chart-box">
        ${renderChartSvg(snap, limit)}
      </div>
      ${renderTurnInspector(snap)}
    </section>

    <section class="cm-card">
      <div class="cm-section-head">
        <h2 class="cm-section-title">Per-Turn Ledger</h2>
        <span class="cm-sync-time">${payload.turnsTruncated ? `Showing latest ${snap.turns.length} of ${payload.totalTurnsBeforeTruncation} turns` : `${snap.turns.length} turns`}</span>
      </div>
      <div class="cm-ledger-wrap">
        <table class="cm-table">
          <thead>
            <tr>
              <th>Turn</th>
              <th>Context</th>
              <th>Δ</th>
              <th>Cache</th>
              <th>Out</th>
              <th>Tools</th>
            </tr>
          </thead>
          <tbody>
            ${ledgerRows || `<tr><td colspan="6" class="cm-empty-sub">No turns yet</td></tr>`}
          </tbody>
        </table>
      </div>
    </section>
  `;

  wireDynamicHandlers();

  const nextLedger = mainEl.querySelector<HTMLElement>(".cm-ledger-wrap");
  if (nextLedger) {
    nextLedger.scrollTop = savedLedgerTop;
    nextLedger.scrollLeft = savedLedgerLeft;
  }
  if (sameConversation && window.scrollY !== savedWindowScrollY) {
    window.scrollTo(window.scrollX, savedWindowScrollY);
  }
  state.renderedConversationId = snap.id;
  state.lastMainSignature = mainSignature;
}

function wireDynamicHandlers(): void {
  const alertToggleBtn = document.getElementById("alert-enabled-toggle");
  alertToggleBtn?.addEventListener("click", () => {
    void saveSettings({ enabled: !state.settings.enabled });
  });

  const thresholdBtns = mainEl.querySelectorAll<HTMLButtonElement>("[data-threshold]");
  for (const btn of thresholdBtns) {
    btn.addEventListener("click", () => {
      const pct = clampThreshold(Number(btn.dataset.threshold));
      void saveSettings({ thresholdPercent: pct });
    });
  }

  const thresholdInput = document.getElementById("alert-threshold-input") as HTMLInputElement | null;
  const commitThresholdInput = () => {
    if (!thresholdInput) return;
    const pct = clampThreshold(Number(thresholdInput.value));
    thresholdInput.value = String(pct);
    if (pct !== state.settings.thresholdPercent) {
      void saveSettings({ thresholdPercent: pct });
    } else {
      render();
    }
  };
  thresholdInput?.addEventListener("change", commitThresholdInput);
  thresholdInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      thresholdInput.blur();
      commitThresholdInput();
    }
  });

  const limitBtns = mainEl.querySelectorAll<HTMLButtonElement>("[data-limit]");
  for (const btn of limitBtns) {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.limit;
      state.limitOverride = raw === "auto" || !raw ? null : Number(raw);
      render();
    });
  }

  const toggleLimitBtn = document.getElementById("toggle-limit-line");
  toggleLimitBtn?.addEventListener("click", () => {
    state.showLimitLine = !state.showLimitLine;
    render();
  });

  const turnBars = mainEl.querySelectorAll<SVGGElement>("[data-turn]");
  for (const bar of turnBars) {
    bar.addEventListener("click", () => {
      const turn = Number(bar.dataset.turn);
      state.selectedTurn = state.selectedTurn === turn ? null : turn;
      render();
    });
  }

  const rows = mainEl.querySelectorAll<HTMLTableRowElement>("[data-row-turn]");
  for (const row of rows) {
    row.addEventListener("click", () => {
      const turn = Number(row.dataset.rowTurn);
      state.selectedTurn = state.selectedTurn === turn ? null : turn;
      render();
    });
  }
}

async function saveSettings(patch: Partial<ThresholdSettings>): Promise<void> {
  const prev = { ...state.settings };
  state.settings = {
    enabled: patch.enabled !== undefined ? patch.enabled : state.settings.enabled,
    thresholdPercent:
      patch.thresholdPercent !== undefined
        ? clampThreshold(patch.thresholdPercent)
        : state.settings.thresholdPercent,
  };
  render();

  if (!state.canCallTools) {
    return;
  }

  state.savingSettings = true;
  try {
    const result = await app.callServerTool({
      name: "save_threshold_settings",
      arguments: patch,
    });
    const saved = (result.structuredContent as { settings?: ThresholdSettings } | undefined)?.settings;
    if (saved) {
      state.settings = {
        enabled: Boolean(saved.enabled),
        thresholdPercent: clampThreshold(saved.thresholdPercent),
      };
      render();
    }
  } catch (err) {
    state.settings = prev;
    render();
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(`Failed to save threshold settings: ${msg}`);
  } finally {
    state.savingSettings = false;
  }
}

async function fetchSnapshot(manual = false): Promise<void> {
  if (!state.canCallTools || state.inFlight) {
    return;
  }
  state.inFlight = true;
  if (manual) {
    refreshBtn.disabled = true;
  }

  try {
    const args: Record<string, string> = { source: state.sourceFilter };
    if (state.selectedConversationId) {
      args.conversationId = state.selectedConversationId;
    }

    const result = await app.callServerTool({
      name: "get_context_snapshot",
      arguments: args,
    });

    if (result.structuredContent) {
      state.payload = result.structuredContent as unknown as ContextMeterPayload;
      syncSettingsFromPayload(state.payload);
      if (!state.selectedConversationId && state.payload.active?.id) {
        state.selectedConversationId = state.payload.active.id;
      }
      setBanner(null);
      render();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(`Live refresh paused: ${msg}`);
    state.livePolling = false;
    stopPolling();
    updateTopBarControls();
  } finally {
    state.inFlight = false;
    refreshBtn.disabled = false;
  }
}

function startPolling(): void {
  stopPolling();
  if (!state.livePolling || !state.canCallTools) {
    return;
  }
  pollTimer = window.setInterval(() => {
    void fetchSnapshot(false);
  }, POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

for (const btn of filterButtons) {
  btn.addEventListener("click", () => {
    const next = (btn.dataset.source as SurfaceSource) || "all";
    if (next === state.sourceFilter) return;
    state.sourceFilter = next;
    state.selectedConversationId = null;
    state.selectedTurn = null;
    updateTopBarControls();
    void fetchSnapshot(true);
  });
}

convSelect.addEventListener("change", () => {
  state.selectedConversationId = convSelect.value || null;
  state.selectedTurn = null;
  void fetchSnapshot(true);
});

liveToggleBtn.addEventListener("click", () => {
  state.livePolling = !state.livePolling;
  updateTopBarControls();
  if (state.livePolling) {
    setBanner(null);
    void fetchSnapshot(true);
    startPolling();
  } else {
    stopPolling();
  }
});

refreshBtn.addEventListener("click", () => {
  void fetchSnapshot(true);
});

window.addEventListener("beforeunload", () => {
  stopPolling();
});

// Register handlers BEFORE connect() so no initial notification is missed.
app.ontoolinput = () => {
  if (!state.payload) {
    lastSyncEl.textContent = "Loading…";
  }
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    state.payload = result.structuredContent as unknown as ContextMeterPayload;
    syncSettingsFromPayload(state.payload);
    if (!state.selectedConversationId && state.payload.active?.id) {
      state.selectedConversationId = state.payload.active.id;
    }
    setBanner(null);
    render();
  }
};

app.ontoolcancelled = () => {
  setBanner("Tool execution was cancelled.");
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

async function init(): Promise<void> {
  try {
    await app.connect();
    applyHostContext(app.getHostContext());
    const caps = app.getHostCapabilities();
    state.canCallTools = Boolean(caps?.serverTools);
    if (!state.canCallTools) {
      liveToggleBtn.disabled = true;
      refreshBtn.disabled = true;
      state.livePolling = false;
      updateTopBarControls();
    } else {
      startPolling();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setBanner(`Failed to connect to MCP host: ${msg}`);
  }
}

void init();
