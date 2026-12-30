---
name: stats
description: View local Antigravity CLI token usage, prompt-cache savings, and estimated API cost analytics (/stats [today|daily|weekly|monthly|models|projects|sessions]).
---

# /stats — agy-deck Usage & Cost Analytics

Displays local token consumption, prompt-cache savings, cache hit rates, and estimated equivalent API spend across Antigravity transcripts.

## Pre-computed Hook Output (Zero Tool Calls)

- If a `[agy-deck pre-computed output]` `PreInvocation` system message is present for the current turn, reply directly with that Markdown output verbatim without calling any tools or running shell commands.
- Supported direct shorthands handled immediately by the hook:
  - Views: `today` (`1d` / `今日`), `daily` (`按天`), `weekly` (`按周`), `monthly` (`按月`), `models` (`模型`), `projects` (`项目`), `sessions` (`会话`)
  - Ranges (combinable in any order): `7d`, `14d`, `30d`, `90d`, `2w`, `all` (`全部`) — e.g. `/stats models 30d`, `/stats projects all`, `/stats 30d`
  - Sources: `source=cli|app|ide|all` (or `--source=...`)
  - Hook mode switching: `/agy-deck hook [auto|inline|inject|passthrough]` (or `AGY_DECK_HOOK_MODE`)
- Across surfaces (`hookMode: "auto"` by default):
  - **Antigravity App / IDE**: renders inline Markdown directly via `metadata.user_markdown` with **0 LLM tokens** (`inline`).
  - **Antigravity CLI (`agy`)**: pre-computes locally and injects into `systemMessage` (`inject`, 0 tool calls & 0 permission prompts). For instant 0-token terminal switching, run `agy-deck stats -i` (keyboard TUI).

## Interactive In-Chat Switching (`/stats -i` / `/stats switch` / `/stats 切换`)

When the user invokes `/stats -i`, `/stats --interactive`, `/stats switch`, `/stats menu`, `/stats 切换`, or asks in chat to switch views/ranges/sources:

1. Call `ask_question` (single-select questions for smooth ↑/↓ + Enter) in the user's language to pick:
   - **View**: `daily` (近7天/按天), `today` (今日), `weekly` (按周), `monthly` (按月), `models` (按模型), `projects` (按项目), `sessions` (会话排行)
   - **Time range**: `7d`, `14d`, `30d`, `90d`, `all`
   - **Source**: `cli`, `all` (CLI + App + IDE), `app`, `ide`
2. Run the selected command via `node <plugin_root>/src/index.js stats <view> <range> --source=<src> --no-color` (or `agy-deck stats ...` if globally installed) and render the Markdown table cleanly (always wrap `~$...` costs in inline code backticks so GFM never interprets `~...~` as strikethrough).

## Fallback / Analytical Procedure

When invoked with natural-language questions (for example, `/stats why was Tuesday so expensive?`) or when hooks are disabled / set to `passthrough`:

1. Run `agy-deck stats <args> --no-color` if globally installed, otherwise run `node <plugin_root>/src/index.js stats <args> --no-color` where `<plugin_root>` is two parent directories above this `SKILL.md` file path (do not assume the current workspace `cwd` is inside the plugin).
   - Views: `daily` (default 7d), `today`, `weekly`, `monthly`, `models`, `projects`, `sessions`
   - Shorthands & Flags: `7d` / `14d` / `30d` / `all`, `--days=<N>`, `--since=YYYY-MM-DD`, `--until=YYYY-MM-DD`, `--all`, `--source=cli|app|ide|all`, `--project=<q>`, `--model=<q>`, `--limit=<N>`, `--json`, `--csv`, `--en`, `--zh`, `-i` (terminal TUI)
2. Present the table cleanly (wrapping `~$...` in backticks on multi-cost lines) and answer any follow-up analysis requested by the user.
