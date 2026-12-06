import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverPath = path.join(repoRoot, "dist", "server.mjs");
const appHtmlPath = path.join(repoRoot, "dist", "app.html");

const FIXTURE_CONV_ID = "11111111-2222-3333-4444-555555555555";
const FIXTURE_TITLE = "Sample Context Meter Session";

class McpStdioClient {
  constructor(proc) {
    this.proc = proc;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg;
        try {
          msg = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) {
            reject(new Error(`RPC ${msg.id} error: ${JSON.stringify(msg.error)}`));
          } else {
            resolve(msg.result);
          }
        }
      }
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 10000);
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(payload);
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }
}

test("context-meter MCP server exposes tools, UI resource, and live conversation snapshots", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-smoke-"));
  const logDir = path.join(
    fakeHome,
    ".gemini",
    "antigravity",
    "brain",
    FIXTURE_CONV_ID,
    ".system_generated",
    "logs"
  );
  const annDir = path.join(fakeHome, ".gemini", "antigravity", "annotations");
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(annDir, { recursive: true });

  fs.writeFileSync(
    path.join(logDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-04T00:00:00Z",
        content: "<USER_REQUEST>Raw user prompt should not override pbtxt title</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-04T00:00:05Z",
        model: "gemini-4-neon-high",
        input_tokens: 18_000,
        cache_read_tokens: 0,
        output_tokens: 450,
        tool_calls: [{ name: "read_file" }],
      }),
      JSON.stringify({
        step_index: 2,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-04T00:00:12Z",
        model: "gemini-4-neon-high",
        input_tokens: 4_000,
        cache_read_tokens: 22_000,
        output_tokens: 600,
        tool_calls: [{ name: "write_file" }],
      }),
    ].join("\n"),
    "utf8"
  );

  fs.writeFileSync(
    path.join(annDir, `${FIXTURE_CONV_ID}.pbtxt`),
    `title:"${FIXTURE_TITLE}"  last_user_view_time:{seconds:1796362013  nanos:0}`,
    "utf8"
  );

  const proc = spawn(process.execPath, [serverPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      CONTEXT_METER_APP_HTML: appHtmlPath,
      CONTEXT_METER_DATA_DIR: path.join(fakeHome, "plugin-data"),
      ANTIGRAVITY_CONVERSATION_ID: FIXTURE_CONV_ID,
      ANTIGRAVITY_LS_ADDRESS: "",
      ANTIGRAVITY_CSRF_TOKEN: "",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderr = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (d) => {
    stderr += d;
  });

  const client = new McpStdioClient(proc);

  try {
    const initRes = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1.0.0" },
    });
    assert.equal(initRes.serverInfo.name, "context-meter");
    client.notify("notifications/initialized", {});

    const toolsRes = await client.request("tools/list", {});
    const openTool = toolsRes.tools.find((t) => t.name === "open_context_meter");
    const pollTool = toolsRes.tools.find((t) => t.name === "get_context_snapshot");
    const saveSettingsTool = toolsRes.tools.find((t) => t.name === "save_threshold_settings");
    assert.ok(openTool, "open_context_meter should be registered");
    assert.ok(pollTool, "get_context_snapshot should be registered");
    assert.ok(saveSettingsTool, "save_threshold_settings should be registered");

    assert.equal(openTool._meta?.ui?.resourceUri, "ui://context-meter/app.html");
    assert.deepEqual(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints, [
      { type: "aux_pane", title: "Context Meter" },
      { type: "global", title: "Context Meter" },
    ]);
    assert.deepEqual(pollTool._meta?.ui?.visibility, ["app"]);
    assert.deepEqual(saveSettingsTool._meta?.ui?.visibility, ["app"]);

    const resList = await client.request("resources/list", {});
    const appResource = resList.resources.find((r) => r.uri === "ui://context-meter/app.html");
    assert.ok(appResource, "ui://context-meter/app.html should be listed");
    assert.equal(appResource.mimeType, "text/html;profile=mcp-app");

    const resRead = await client.request("resources/read", {
      uri: "ui://context-meter/app.html",
    });
    assert.equal(resRead.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(resRead.contents[0].text.includes("Context Meter"));
    assert.ok(resRead.contents[0].text.length > 1000);

    const openCall = await client.request("tools/call", {
      name: "open_context_meter",
      arguments: {},
    });
    assert.ok(openCall.content?.[0]?.text);
    const sc = openCall.structuredContent;
    assert.ok(sc, "open_context_meter should return structuredContent");
    assert.ok(Array.isArray(sc.conversations) && sc.conversations.length === 1);
    const currentItem = sc.conversations.find((c) => c.id === FIXTURE_CONV_ID);
    assert.ok(currentItem, "fixture conversation should appear in scanned list");
    assert.equal(currentItem.title, FIXTURE_TITLE);
    assert.equal(sc.active?.id, FIXTURE_CONV_ID);
    assert.equal(sc.active?.title, FIXTURE_TITLE);
    assert.equal(sc.active?.turnCount, 2);
    assert.deepEqual(sc.settings, { enabled: true, thresholdPercent: 75 });

    const saveRes = await client.request("tools/call", {
      name: "save_threshold_settings",
      arguments: { enabled: true, thresholdPercent: 65 },
    });
    assert.deepEqual(saveRes.structuredContent?.settings, {
      enabled: true,
      thresholdPercent: 65,
    });

    const pollCall = await client.request("tools/call", {
      name: "get_context_snapshot",
      arguments: {},
    });
    assert.equal(pollCall.structuredContent?.active?.id, FIXTURE_CONV_ID);
    assert.equal(pollCall.structuredContent?.active?.title, FIXTURE_TITLE);
    assert.deepEqual(pollCall.structuredContent?.settings, {
      enabled: true,
      thresholdPercent: 65,
    });
  } finally {
    proc.kill();
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  assert.ok(stderr.includes("context-meter MCP server listening on stdio"));
});
