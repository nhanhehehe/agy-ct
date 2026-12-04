import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveModelContextLimit } from "../src/core/models.ts";
import { parseTranscript, summarizeConversationFast } from "../src/core/parser.ts";
import { scanConversations } from "../src/core/scanner.ts";

test("resolveModelContextLimit maps Gemini, Claude, GPT, and fallback models", () => {
  assert.deepEqual(resolveModelContextLimit("gemini-1.5-pro-002"), {
    limit: 2_000_000,
    label: "gemini-1.5-pro-002",
    isEstimated: false,
  });
  assert.equal(resolveModelContextLimit("gemini-4-neon-high").limit, 1_000_000);
  assert.equal(resolveModelContextLimit("gemini-4-neon-high").isEstimated, false);
  assert.equal(resolveModelContextLimit("claude-sonnet-4-5").limit, 200_000);
  assert.equal(resolveModelContextLimit("gpt-4.1").limit, 1_000_000);
  assert.equal(resolveModelContextLimit("gpt-4o").limit, 128_000);
  assert.equal(resolveModelContextLimit("o3-mini").limit, 200_000);
  assert.equal(resolveModelContextLimit("custom-local-llm").isEstimated, true);
  assert.equal(resolveModelContextLimit("custom-local-llm").limit, 1_000_000);
});

test("parseTranscript computes context tokens, cache ratio, compaction, title, and tolerates truncated tail", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-parser-"));
  const transcriptFile = path.join(tmpDir, "transcript.jsonl");

  const lines = [
    JSON.stringify({
      step_index: 0,
      type: "USER_INPUT",
      created_at: "2026-12-04T00:00:00Z",
      content:
        "<USER_REQUEST>\n  Build a   context meter tool for Antigravity IDE  \n</USER_REQUEST>\n<METADATA>ignore</METADATA>",
    }),
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-04T00:00:05Z",
      model: "gemini-4-neon-high",
      input_tokens: 20_000,
      cache_read_tokens: 0,
      output_tokens: 500,
      tool_calls: [{ name: "read_file" }, { name: "read_file" }, { name: "run_command" }],
    }),
    JSON.stringify({
      step_index: 2,
      type: "GENERIC",
      created_at: "2026-12-04T00:00:06Z",
      content: "tool output",
    }),
    JSON.stringify({
      step_index: 3,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-04T00:00:10Z",
      model: "gemini-4-neon-high",
      input_tokens: 10_000,
      cache_read_tokens: 40_000,
      output_tokens: 750,
      tool_calls: [],
    }),
    JSON.stringify({
      step_index: 4,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-04T00:00:20Z",
      model: "gemini-4-neon-high",
      input_tokens: 8_000,
      cache_read_tokens: 12_000,
      output_tokens: 300,
      tool_calls: [{ name: "write_file" }],
    }),
    // Partial malformed trailing line while IDE is writing
    '{"step_index":5,"type":"PLANNER_RESPONSE","input_tokens":12',
  ];

  fs.writeFileSync(transcriptFile, lines.join("\n"), "utf8");

  try {
    const snap = parseTranscript(transcriptFile, {
      id: "12345678-abcd-ef00",
      surface: "antigravity-ide",
      surfaceLabel: "IDE",
    });

    assert.equal(snap.title, "Build a context meter tool for Antigravity IDE");
    assert.equal(snap.turnCount, 3);
    assert.equal(snap.latestModel, "gemini-4-neon-high");
    assert.equal(snap.contextLimit, 1_000_000);
    assert.equal(snap.currentContextTokens, 20_000);
    assert.equal(snap.peakContextTokens, 50_000);
    assert.equal(snap.totalOutputTokens, 1_550);
    assert.equal(snap.compactionCount, 1);
    assert.equal(snap.health, "healthy");

    assert.deepEqual(snap.turns[0].toolCalls, [
      { name: "read_file", count: 2 },
      { name: "run_command", count: 1 },
    ]);
    assert.equal(snap.turns[1].deltaTokens, 30_000);
    assert.equal(snap.turns[1].cacheHitRatio, 0.8);
    assert.equal(snap.turns[1].isCompaction, false);
    assert.equal(snap.turns[2].deltaTokens, -30_000);
    assert.equal(snap.turns[2].isCompaction, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scanConversations discovers transcripts across surfaces and sorts by mtime", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-home-"));
  try {
    const ideConv = path.join(
      fakeHome,
      ".gemini",
      "antigravity-ide",
      "brain",
      "conv-ide-1",
      ".system_generated",
      "logs"
    );
    const appConv = path.join(fakeHome, ".gemini", "antigravity", "brain", "conv-app-1");

    fs.mkdirSync(ideConv, { recursive: true });
    fs.mkdirSync(appConv, { recursive: true });

    const ideFile = path.join(ideConv, "transcript.jsonl");
    const appFile = path.join(appConv, "transcript.jsonl");

    fs.writeFileSync(
      ideFile,
      JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>IDE task</USER_REQUEST>" }) +
        "\n" +
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          model: "gemini-4-neon-high",
          input_tokens: 1500,
          cache_read_tokens: 500,
          output_tokens: 100,
        })
    );
    fs.writeFileSync(
      appFile,
      JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>App task</USER_REQUEST>" })
    );

    const now = Date.now() / 1000;
    fs.utimesSync(appFile, now - 60, now - 60);
    fs.utimesSync(ideFile, now, now);

    const all = scanConversations({ homeDir: fakeHome });
    assert.equal(all.length, 2);
    assert.equal(all[0].id, "conv-ide-1");
    assert.equal(all[0].surfaceLabel, "IDE");
    assert.equal(all[1].id, "conv-app-1");
    assert.equal(all[1].surfaceLabel, "App");

    const ideOnly = scanConversations({ homeDir: fakeHome, source: "antigravity-ide" });
    assert.equal(ideOnly.length, 1);
    assert.equal(ideOnly[0].id, "conv-ide-1");

    const summary = summarizeConversationFast(all[0]);
    assert.equal(summary.title, "IDE task");
    assert.equal(summary.currentContextTokens, 2000);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
