# Contributing to Context Meter (`agy-ct`)

Thank you for your interest in contributing to **Context Meter**!

## Prerequisites

- **Node.js** `>= 22.0.0`
- **npm** (included with Node.js)
- Antigravity IDE / App / CLI (for live manual testing)

## Local Setup

```bash
git clone https://github.com/nhanhehehe/agy-ct.git
cd agy-ct
npm ci
```

## Development Commands

```bash
npm run typecheck   # Run TypeScript type checks
npm run build       # Build dist/server.mjs, dist/hook-context.mjs, and dist/app.html
npm test            # Run all unit and MCP stdio smoke tests
npm run install:plugin   # Deploy built bundle to ~/.gemini/config/plugins/context-meter/
```

## Guidelines

- **Keep `dist/` out of git**: `dist/` is generated at build time and git-ignored.
- **Keep tests hermetic**: Tests must not depend on personal files in `~/.gemini/`; use temporary fixture directories (`os.tmpdir()`).
- **Respect MCP App CSP**: `src/ui/` is bundled into a single HTML file (`dist/app.html`) and runs under `default-src 'none'`. Do not add external CDN scripts, stylesheets, or fonts.
- **Conventional Commits**: Use scoped commit messages such as `feat(ui): ...`, `fix(core): ...`, `test: ...`, `docs: ...`.

## Submitting a Pull Request

1. Fork the repository and create a branch from `main`.
2. Ensure `npm run typecheck`, `npm run build`, and `npm test` all pass.
3. Open a pull request describing what changed and how it was verified.
