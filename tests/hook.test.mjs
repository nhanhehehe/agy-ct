import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const hookScriptPath = path.join(repoRoot, "dist", "hook-context.mjs");

function runHook(stdinText, extraEnv = {}) {
  const res = spawnSync(process.execPath, [hookScriptPath], {
    cwd: repoRoot,
    input: stdinText,
    encoding: "utf8",
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  assert.equal(res.status, 0, `hook exited with ${res.status}, stderr: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

test("PreInvocation hook ignores normal prompts", () => {
  const out = runHook(
    JSON.stringify({
      conversationId: "conv-1",
      lastUserInput: "Fix the failing test",
      hookEventName: "PreInvocation",
      invocationNum: 1,
    })
  );
  assert.deepEqual(out, {});
});

test("PreInvocation hook ignores invocationNum > 1", () => {
  const out = runHook(
    JSON.stringify({
      conversationId: "conv-1",
      lastUserInput: "/context",
      hookEventName: "PreInvocation",
      invocationNum: 2,
    })
  );
  assert.deepEqual(out, {});
});

test("PreInvocation hook renders single-line context bar for /context and terminates", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-hook-"));
  const transcriptPath = path.join(tmpDir, "transcript.jsonl");
  fs.writeFileSync(
    transcriptPath,
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        content: "<USER_REQUEST>Test</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        model: "gemini-4-neon-high",
        input_tokens: 15_000,
        cache_read_tokens: 85_000,
        output_tokens: 400,
      }),
    ].join("\n"),
    "utf8"
  );

  try {
    for (const invNum of [undefined, 0, 1]) {
      const payload = {
        conversationId: "conv-test",
        transcriptPath,
        modelName: "gemini-4-neon-high",
        lastUserInput: "/context",
        hookEventName: "PreInvocation",
      };
      if (invNum !== undefined) {
        payload.invocationNum = invNum;
      }
      const out = runHook(JSON.stringify(payload));
      assert.equal(out.terminationBehavior, "terminate");
      assert.equal(out.injectSteps?.length, 1);
      assert.equal(out.injectSteps[0].systemMessage.systemMessage, "");
      const md = out.injectSteps[0].systemMessage.metadata.user_markdown;
      assert.equal(md.includes("\n"), false, "output should be a single compact line");
      assert.match(md, /100\.0K \/ 1\.00M/);
      assert.match(md, /10\.0%/);
      assert.match(md, /Cache `85%`/);
      assert.match(md, /gemini-4-neon-high/);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PreInvocation hook handles wrapped <USER_REQUEST> and <ADDITIONAL_METADATA> slash payload", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-hook-wrap-"));
  const transcriptPath = path.join(tmpDir, "transcript.jsonl");
  fs.writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      model: "gemini-4-neon-high",
      input_tokens: 50_000,
      cache_read_tokens: 150_000,
      output_tokens: 300,
    }),
    "utf8"
  );

  try {
    const wrappedInput = [
      "<USER_REQUEST>",
      "/context ",
      "</USER_REQUEST>",
      "<ADDITIONAL_METADATA>",
      "/context is a [Slash Command]:",
      "<SKILL>...</SKILL>",
      "</ADDITIONAL_METADATA>",
    ].join("\n");

    const out = runHook(
      JSON.stringify({
        conversationId: "conv-wrap",
        transcriptPath,
        lastUserInput: wrappedInput,
        invocationNum: 1,
      })
    );
    assert.equal(out.terminationBehavior, "terminate");
    const md = out.injectSteps[0].systemMessage.metadata.user_markdown;
    assert.equal(md.includes("\n"), false);
    assert.match(md, /200\.0K \/ 1\.00M/);
    assert.match(md, /20\.0%/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PreInvocation hook also matches /context-meter:context and writes diagnostics when PLUGIN_DATA is set", () => {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-data-"));
  try {
    const out = runHook(
      JSON.stringify({
        conversationId: "missing-conv-id",
        transcriptPath: "Z:\\non-existent-dir\\transcript.jsonl",
        modelName: "claude-sonnet-4-5",
        lastUserInput: "  /context-meter:context  ",
      }),
      { PLUGIN_DATA: tmpData }
    );
    assert.equal(out.terminationBehavior, "terminate");
    const md = out.injectSteps[0].systemMessage.metadata.user_markdown;
    assert.equal(md.includes("\n"), false);
    assert.match(md, /0 \/ 200\.0K/);
    assert.match(md, /0\.0%/);

    const diag = JSON.parse(fs.readFileSync(path.join(tmpData, "hook-last.json"), "utf8"));
    assert.equal(diag.matched, true);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test("PreInvocation hook fails open on invalid stdin JSON", () => {
  const out = runHook("{not-valid-json");
  assert.deepEqual(out, {});
});
