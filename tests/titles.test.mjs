import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  parsePbtxtTitle,
  readAnnotationTitle,
  resolveConversationTitle,
} from "../src/core/titles.ts";
import { parseTranscript } from "../src/core/parser.ts";

test("parsePbtxtTitle handles UTF-8, escaped quotes/backslashes, octal UTF-8, and missing title", () => {
  assert.equal(
    parsePbtxtTitle('title:"Building Antigravity IDE Context Tool"  last_user_view_time:{seconds:1}'),
    "Building Antigravity IDE Context Tool"
  );
  assert.equal(parsePbtxtTitle('title:"nghịch"  last_user_view_time:{seconds:1}'), "nghịch");
  assert.equal(
    parsePbtxtTitle('title:"Fix \\"auth\\" \\\\ path"  plan_execute:true'),
    'Fix "auth" \\ path'
  );
  assert.equal(parsePbtxtTitle('title:"ngh\\341\\273\\213ch"'), "nghịch");
  assert.equal(parsePbtxtTitle("last_user_view_time:{seconds:1779170813  nanos:830000000}"), null);
  assert.equal(parsePbtxtTitle(""), null);
});

test("readAnnotationTitle and resolveConversationTitle resolve from API first then disk", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-titles-"));
  try {
    const annDir = path.join(fakeHome, ".gemini", "antigravity-ide", "annotations");
    fs.mkdirSync(annDir, { recursive: true });
    fs.writeFileSync(
      path.join(annDir, "conv-123.pbtxt"),
      'title:"Disk IDE Title"  last_user_view_time:{seconds:100}',
      "utf8"
    );

    assert.equal(readAnnotationTitle("antigravity-ide", "conv-123", fakeHome), "Disk IDE Title");
    assert.equal(readAnnotationTitle("antigravity", "conv-123", fakeHome), "Disk IDE Title");
    assert.equal(readAnnotationTitle("antigravity", "missing-conv", fakeHome), null);

    const apiMap = new Map([["conv-123", "API Title"]]);
    assert.equal(
      resolveConversationTitle({ id: "conv-123", surface: "antigravity-ide" }, apiMap, fakeHome),
      "API Title"
    );
    assert.equal(
      resolveConversationTitle(
        { id: "conv-123", surface: "antigravity-ide" },
        new Map(),
        fakeHome
      ),
      "Disk IDE Title"
    );
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("parseTranscript prefers titleOverride over <USER_REQUEST> text", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-ct-override-"));
  const transcriptFile = path.join(tmpDir, "transcript.jsonl");
  fs.writeFileSync(
    transcriptFile,
    JSON.stringify({
      step_index: 0,
      type: "USER_INPUT",
      content: "<USER_REQUEST>This long raw user message should not be used as title</USER_REQUEST>",
    }),
    "utf8"
  );

  try {
    const snap = parseTranscript(transcriptFile, {
      id: "conv-override",
      surface: "antigravity",
      surfaceLabel: "App",
      titleOverride: "Clean Conversation Name",
    });
    assert.equal(snap.title, "Clean Conversation Name");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
