---
name: agy-deck
description: Preview, customize, and diagnose the agy-deck cockpit & enhancement suite (statusline, live watch, themes, and workflow rules) for Google Antigravity CLI.
---

# agy-deck

Zero-dependency cross-platform cockpit & enhancement suite for Google Antigravity CLI (`agy`), bundling a 4-line adaptive statusline (dynamic mode + cumulative tokens + TPS row, 8-cell seamless 3-tone solid bar / configurable & ASCII meters, compaction-aware context deltas, multi-bucket quota burn-rate predictions, session transcript stats, 256-color auto-downgrade), live `watch` / `cache-ttl` tools, and language-adaptive `/swarm` board rules.

> If a `[agy-deck pre-computed output]` `PreInvocation` system message is present for the current turn (e.g., `/agy-deck doctor`, `/agy-deck config`, `/agy-deck hook`, `/agy-deck set`, `/agy-deck unset`, or `/agy-deck stats`), reply directly with its Markdown output verbatim without calling any tools.

## Commands

- Interactive setup / uninstall: `node src/index.js init [--dry-run] [--stack] [--global]` / `node src/index.js uninstall [--dry-run]`
- Preview default demo: `node src/index.js render --demo` (`--demo=fresh`, `--demo=chill`, `--demo=crit`, `--width=140`, `--bar-style=gauge`, `--ascii`, `--color-level=256`, `--en`)
- Live cache TTL status: `node src/index.js cache-ttl [--cwd=.] [--json]`
- Auto-refreshing watch panel (30s default): `node src/index.js watch [--interval=30] [--cwd=.] [--cache-only] [--once]`
- Local usage & cost analytics: `node src/index.js stats [today|daily|weekly|monthly|models|projects|sessions] [7d|30d|all] [-i|--tui] [--source=cli|all] [--project=<q>] [--json|--csv]`
- Switch slash hook mode: `node src/index.js hook [auto|inline|inject|passthrough]`
- Preview all built-in themes / bar styles: `node src/index.js themes` / `node src/index.js styles`
- Persist settings into config.json: `node src/index.js set <key> <value>` / `node src/index.js unset <key>` / `node src/index.js set --reset`
- Dump effective JSON config: `node src/index.js config`
- Run health & timing check: `node src/index.js doctor`
- Run standards check & unit tests: `npm run verify`

## Customization

- Config file: `~/.config/agy-deck/config.json` (or `AGY_DECK_CONFIG`; seamlessly falls back to legacy `~/.config/agy-solbar/config.json` and `AGY_SOLBAR_*`)
- Env overrides: `AGY_DECK_THEME`, `AGY_DECK_BAR_STYLE`, `AGY_DECK_BAR_WIDTH`, `AGY_DECK_COLOR_LEVEL`, `AGY_DECK_ASCII`, `AGY_DECK_COMPACT`, `AGY_DECK_QUOTA_MODE`, `AGY_DECK_STABLE_HEIGHT`, `AGY_DECK_YOLO`, `AGY_DECK_CACHE_TTL_SECONDS`, `AGY_DECK_CACHE_TTL_MODE`, `AGY_DECK_HOOK_MODE`, `AGY_DECK_HIDE`, `AGY_DECK_SHOW_WORKSPACE`, `AGY_DECK_SHOW_AGENT_STATUS`, `AGY_DECK_LANG`

## Wiring into Antigravity

Never overwrite `~/.gemini/antigravity-cli/settings.json` without explicit user confirmation.
When confirmed, set `statusLine.command` to `agy-deck` (when installed globally) or `node <repo>/src/index.js` (cross-platform), or `<repo>/bin/statusline.sh` on Unix.
