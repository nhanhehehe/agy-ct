# Context Meter (`agy-ct`)

Live context window observer plugin & MCP App for **Antigravity IDE**, **Antigravity 2.0**, and **Antigravity CLI**.

## Overview

Antigravity logs per-step token telemetry (`input_tokens`, `cache_read_tokens`, `output_tokens`, `model`, `tool_calls`) in local `transcript.jsonl` files under `~/.gemini/{antigravity,antigravity-ide,antigravity-cli}/brain/<conversation-id>/.system_generated/logs/`.

**Context Meter** packages:
- A zero-dependency bundled MCP server (`dist/server.mjs`) exposing `open_context_meter` (Side Pane + Global Sidebar entrypoints) and app-only `get_context_snapshot` for live polling.
- A `/context` slash command (`skills/context/SKILL.md`) paired with a zero-token `PreInvocation` hook (`hooks.json` -> `dist/hook-context.mjs`) that renders your current context usage inline in chat without calling the model.
- A single-file CSP-compliant MCP App UI (`dist/app.html`) rendering:
  - Live token usage meter & model limit percentage
  - Cache read vs uncached input segmentation + cache hit rate
  - Interactive turn-by-turn growth SVG chart with compaction detection
  - Per-turn ledger with tool-call breakdown

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## Deploy to Antigravity

```bash
npm run build
npm run install:plugin
```

This copies the plugin manifest, MCP config, logo, and `dist/` bundles to `~/.gemini/config/plugins/context-meter/`.
