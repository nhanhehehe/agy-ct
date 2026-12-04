# Security Policy

## Supported Versions

Only the latest commit on `main` and the latest tagged release are actively maintained with security updates.

## Local Data Scope

Context Meter runs locally on your machine:
- Reads conversation telemetry (`transcript.jsonl`) and annotation metadata (`*.pbtxt`) under `~/.gemini/`.
- Optionally communicates over localhost with the running Antigravity Language Server (`ANTIGRAVITY_LS_ADDRESS`) using `ANTIGRAVITY_CSRF_TOKEN`.
- Makes no external network calls; the MCP App UI runs inside an isolated iframe with `default-src 'none'`.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue. Instead, report it privately via GitHub Security Advisories on this repository (`Security` -> `Advisories` -> `Report a vulnerability`) or contact the maintainer directly.

Please include:
- A description of the vulnerability and potential impact
- Steps to reproduce or a minimal proof of concept
- Affected version / commit hash
