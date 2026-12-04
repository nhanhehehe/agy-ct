---
name: context
description: Show current conversation context window token usage, model limit percentage, and cache hit rate right in chat.
---

# Context Usage Quick Check

When invoked via `/context`, the plugin's `PreInvocation` hook normally intercepts the command and renders your live context window stats inline with zero model tokens.

If the hook did not intercept this turn (for example, if you asked `/context detail` or disabled hooks):

1. Call `open_context_meter` (or read the current conversation's `transcript.jsonl`) to get the latest context metrics.
2. Reply concisely in 1–2 lines with:
   - Current context tokens / model limit and usage percentage
   - Cache hit rate and turn count
   - A short note if usage is >= 75% suggesting `/compact`
