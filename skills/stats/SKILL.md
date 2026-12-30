---
name: stats
description: View local Antigravity CLI token usage, prompt-cache savings, and estimated API cost analytics (/stats [today|daily|weekly|monthly|models|projects|sessions]).
---

# /stats — agy-deck Usage & Cost Analytics

Displays local token consumption, prompt-cache savings, cache hit rates, and estimated equivalent API spend across Antigravity transcripts.

> When the `agy-deck` plugin's `PreInvocation` hook is active, pure `/stats` invocations (e.g., `/stats`, `/stats today`, `/stats models --days=30`, `/stats projects --all`) render instantaneously with **zero LLM tokens**.

## Fallback / Analytical Procedure

When invoked with natural-language questions (for example, `/stats why was Tuesday so expensive?`) or when hooks are disabled:

1. Run `node ../../src/index.js stats <args> --no-color` (relative to this skill directory, or `agy-deck stats <args> --no-color` if globally installed).
   - Views: `daily` (default 7d), `today`, `weekly`, `monthly`, `models`, `projects`, `sessions`
   - Flags: `--days=<N>`, `--since=YYYY-MM-DD`, `--until=YYYY-MM-DD`, `--all`, `--source=cli|app|ide|all`, `--project=<q>`, `--model=<q>`, `--limit=<N>`, `--json`, `--csv`, `--en`, `--zh`
2. Present the table cleanly and answer any follow-up analysis requested by the user.
