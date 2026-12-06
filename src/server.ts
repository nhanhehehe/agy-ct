import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { scanConversations, type SurfaceSource } from "./core/scanner.ts";
import {
  parseTranscript,
  summarizeConversationFast,
  type ConversationSnapshot,
  type ConversationSummaryItem,
} from "./core/parser.ts";
import { fetchConversationTitlesFromApi, resolveConversationTitle } from "./core/titles.ts";
import {
  readThresholdSettings,
  writeThresholdSettings,
  type ThresholdSettings,
} from "./core/settings.ts";

const APP_URI = "ui://context-meter/app.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";
const MAX_TURNS_IN_PAYLOAD = 300;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveHtmlPath(): string {
  const fromEnv = process.env.CONTEXT_METER_APP_HTML?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  const siblingDist = path.join(__dirname, "app.html");
  if (fs.existsSync(siblingDist)) {
    return siblingDist;
  }
  return path.resolve(__dirname, "..", "dist", "app.html");
}

function readAppHtml(): string {
  const htmlPath = resolveHtmlPath();
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Context Meter UI HTML not found at ${htmlPath}`);
  }
  const html = fs.readFileSync(htmlPath, "utf8");
  if (!html.trim()) {
    throw new Error(`Context Meter UI HTML is empty at ${htmlPath}`);
  }
  return html;
}

function parseSourceArg(raw: unknown): SurfaceSource {
  if (
    raw === "antigravity" ||
    raw === "antigravity-ide" ||
    raw === "antigravity-cli" ||
    raw === "all"
  ) {
    return raw;
  }
  return "all";
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2)}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`;
  }
  return String(tokens);
}

export interface ContextMeterPayload {
  sourceFilter: SurfaceSource;
  envConversationId: string | null;
  generatedAt: string;
  active: ConversationSnapshot | null;
  turnsTruncated: boolean;
  totalTurnsBeforeTruncation: number;
  conversations: ConversationSummaryItem[];
  settings: ThresholdSettings;
}

async function buildSnapshotPayload(args: Record<string, unknown> | undefined): Promise<{
  payload: ContextMeterPayload;
  summaryText: string;
}> {
  const sourceFilter = parseSourceArg(args?.source);
  const requestedId =
    typeof args?.conversationId === "string" && args.conversationId.trim()
      ? args.conversationId.trim()
      : null;
  const envConversationId = process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() || null;

  const [records, apiTitles] = await Promise.all([
    Promise.resolve(scanConversations({ source: sourceFilter, limit: 30 })),
    fetchConversationTitlesFromApi(),
  ]);
  const conversations = records.map((rec) =>
    summarizeConversationFast(rec, resolveConversationTitle(rec, apiTitles))
  );

  let targetRecord = requestedId
    ? records.find((rec) => rec.id === requestedId)
    : undefined;

  if (!targetRecord && envConversationId) {
    targetRecord = records.find((rec) => rec.id === envConversationId);
  }

  if (!targetRecord && records.length > 0) {
    targetRecord = records[0];
  }

  const settings = readThresholdSettings();

  if (!targetRecord) {
    const payload: ContextMeterPayload = {
      sourceFilter,
      envConversationId,
      generatedAt: new Date().toISOString(),
      active: null,
      turnsTruncated: false,
      totalTurnsBeforeTruncation: 0,
      conversations,
      settings,
    };
    return {
      payload,
      summaryText:
        "No Antigravity conversation transcripts found yet. Start a conversation to inspect live context metrics.",
    };
  }

  const parsed = parseTranscript(targetRecord.transcriptPath, {
    id: targetRecord.id,
    surface: targetRecord.surface,
    surfaceLabel: targetRecord.surfaceLabel,
    updatedAt: targetRecord.updatedAt,
    titleOverride: resolveConversationTitle(targetRecord, apiTitles),
  });

  const totalTurnsBeforeTruncation = parsed.turns.length;
  const turnsTruncated = totalTurnsBeforeTruncation > MAX_TURNS_IN_PAYLOAD;
  const active: ConversationSnapshot = turnsTruncated
    ? {
        ...parsed,
        turns: parsed.turns.slice(-MAX_TURNS_IN_PAYLOAD),
      }
    : parsed;

  const summaryText =
    active.turnCount > 0
      ? `[Context Meter] "${active.title}" (${active.surfaceLabel}, ${active.latestModel}): ${formatCompactTokens(active.currentContextTokens)} / ${formatCompactTokens(active.contextLimit)} tokens (${active.usagePercent}% used, ${Math.round(active.latestCacheHitRatio * 100)}% cache hit, ${active.turnCount} turns).`
      : `[Context Meter] "${active.title}" (${active.surfaceLabel}): 0 model turns recorded yet.`;

  return {
    payload: {
      sourceFilter,
      envConversationId,
      generatedAt: new Date().toISOString(),
      active,
      turnsTruncated,
      totalTurnsBeforeTruncation,
      conversations,
      settings,
    },
    summaryText,
  };
}

const server = new Server(
  {
    name: "context-meter",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: "Context Meter UI",
        description: "Interactive Live Context Meter MCP App",
        mimeType: APP_MIME_TYPE,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = readAppHtml();
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME_TYPE,
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const inputSchema = {
    type: "object",
    properties: {
      conversationId: {
        type: "string",
        description:
          "Optional conversation UUID to inspect. Defaults to the current or most recently updated conversation.",
      },
      source: {
        type: "string",
        enum: ["all", "antigravity", "antigravity-ide", "antigravity-cli"],
        description: "Filter conversations by Antigravity surface.",
      },
    },
    additionalProperties: false,
  };

  return {
    tools: [
      {
        name: "open_context_meter",
        title: "Context Meter",
        description:
          "Open the Live Context Meter to observe Antigravity context window token usage, model limit percentage, cache hit rate, and turn-by-turn growth.",
        inputSchema,
        _meta: {
          ui: {
            resourceUri: APP_URI,
          },
          "com.google.antigravity/ui": {
            entrypoints: [
              { type: "aux_pane", title: "Context Meter" },
              { type: "global", title: "Context Meter" },
            ],
          },
        },
      },
      {
        name: "get_context_snapshot",
        title: "Get Context Snapshot",
        description: "App-only polling tool to fetch live context window snapshots.",
        inputSchema,
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
      {
        name: "save_threshold_settings",
        title: "Save Threshold Settings",
        description: "App-only tool to persist inline context alert threshold settings.",
        inputSchema: {
          type: "object",
          properties: {
            enabled: {
              type: "boolean",
              description: "Enable or disable inline context threshold alerts.",
            },
            thresholdPercent: {
              type: "number",
              minimum: 10,
              maximum: 99,
              description: "Context usage percentage threshold (10-99) to trigger inline alert.",
            },
          },
          additionalProperties: false,
        },
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const toolName = request.params.name;
  if (toolName === "save_threshold_settings") {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const update: Partial<ThresholdSettings> = {};
    if (typeof args.enabled === "boolean") {
      update.enabled = args.enabled;
    }
    if (typeof args.thresholdPercent === "number" && Number.isFinite(args.thresholdPercent)) {
      update.thresholdPercent = args.thresholdPercent;
    }
    const settings = writeThresholdSettings(update);
    return {
      content: [
        {
          type: "text",
          text: `Saved inline context alert settings: ${settings.enabled ? "enabled" : "disabled"} at ${settings.thresholdPercent}%.`,
        },
      ],
      structuredContent: { settings },
    };
  }

  if (toolName !== "open_context_meter" && toolName !== "get_context_snapshot") {
    throw new Error(`Unknown tool: ${toolName}`);
  }

  const { payload, summaryText } = await buildSnapshotPayload(
    request.params.arguments as Record<string, unknown> | undefined
  );

  return {
    content: [
      {
        type: "text",
        text: summaryText,
      },
    ],
    structuredContent: payload as unknown as Record<string, unknown>,
  };
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("context-meter MCP server listening on stdio");
}

main().catch((err) => {
  console.error("context-meter fatal error:", err);
  process.exit(1);
});
