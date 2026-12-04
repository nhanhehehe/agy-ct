# Changelog

All notable changes to **Context Meter** (`agy-ct`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-04

### Added
- Bundled MCP stdio server (`dist/server.mjs`) exposing `open_context_meter` (`aux_pane` + `global` entrypoints) and app-only `get_context_snapshot`.
- Single-file CSP-compliant Live Context Meter MCP App UI (`dist/app.html`) with segmented token meter, cache hit metrics, interactive SVG turn-by-turn growth chart, compaction markers, and per-turn ledger.
- Transcript scanner and parser across Antigravity IDE, App, and CLI (`src/core/`).
- `/context` slash skill (`skills/context/SKILL.md`) and zero-token `PreInvocation` hook (`hooks.json` -> `dist/hook-context.mjs`).
- Conversation title resolution via Antigravity `ConversationService` and `.pbtxt` annotations (`src/core/titles.ts`).
- Cross-platform install/uninstall scripts (`scripts/install-plugin.mjs`, `scripts/uninstall-plugin.mjs`), unit tests, and hermetic MCP stdio smoke tests.

### Fixed
- Preserved Per-Turn Ledger scroll position and dropdown focus during `2.5s` live polling refreshes.
- Handled Antigravity `<USER_REQUEST>`/`<ADDITIONAL_METADATA>` wrapped slash inputs and async Windows stdin in the `/context` hook.
