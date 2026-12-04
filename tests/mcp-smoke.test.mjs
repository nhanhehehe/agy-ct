import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverPath = path.join(repoRoot, "dist", "server.mjs");
const appHtmlPath = path.join(repoRoot, "dist", "app.html");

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
  const proc = spawn(process.execPath, [serverPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      CONTEXT_METER_APP_HTML: appHtmlPath,
      ANTIGRAVITY_CONVERSATION_ID: "90a56b67-c0b1-4edc-b356-7c99b8d86866",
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
    assert.ok(openTool, "open_context_meter should be registered");
    assert.ok(pollTool, "get_context_snapshot should be registered");

    assert.equal(openTool._meta?.ui?.resourceUri, "ui://context-meter/app.html");
    assert.deepEqual(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints, [
      { type: "aux_pane", title: "Context Meter" },
      { type: "global", title: "Context Meter" },
    ]);
    assert.deepEqual(pollTool._meta?.ui?.visibility, ["app"]);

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
    assert.ok(Array.isArray(sc.conversations) && sc.conversations.length > 0);
    assert.ok(
      sc.conversations.some((c) => c.id === "90a56b67-c0b1-4edc-b356-7c99b8d86866"),
      "current conversation should appear in scanned list"
    );
    const currentItem = sc.conversations.find(
      (c) => c.id === "90a56b67-c0b1-4edc-b356-7c99b8d86866"
    );
    assert.equal(currentItem?.title, "Building Antigravity IDE Context Tool");
    assert.equal(sc.active?.id, "90a56b67-c0b1-4edc-b356-7c99b8d86866");
    assert.equal(sc.active?.title, "Building Antigravity IDE Context Tool");
    assert.ok(sc.active?.turnCount > 0);

    const pollCall = await client.request("tools/call", {
      name: "get_context_snapshot",
      arguments: {},
    });
    assert.equal(pollCall.structuredContent?.active?.id, "90a56b67-c0b1-4edc-b356-7c99b8d86866");
  } finally {
    proc.kill();
  }

  assert.ok(stderr.includes("context-meter MCP server listening on stdio"));
});
