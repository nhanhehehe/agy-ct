---
name: context
description: Show current conversation context window token usage, model limit percentage, and cache hit rate right in chat.
---

# Context Usage Quick Check

When invoked via `/context`, the plugin's `PreInvocation` hook normally intercepts the command and renders a single-line Context Window bar inline with zero model tokens.

If the hook did not intercept this turn (fallback only):

1. Read the current conversation's `transcript.jsonl` (or call `open_context_meter`).
2. Output **ONLY** this single line and nothing else (no greeting, no explanation, no extra lines):
   `` `Context Window` `[████░░░░░░░░░░░░░░░░]` **<used> / <limit>** (**<pct>%**) · Cache `<cache>%` · `<turns>` turns · `<model>` ``
