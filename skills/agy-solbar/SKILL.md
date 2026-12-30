---
name: agy-solbar
description: Preview, customize, and diagnose the custom agy-solbar statusline plugin for Google Antigravity CLI.
---

# agy-solbar

Zero-dependency cross-platform 4-line statusline plugin for Google Antigravity CLI (`agy`) featuring dynamic mode + cumulative tokens + TPS row, 8-cell seamless 3-tone solid bar / configurable & ASCII meters, compaction-aware context deltas, multi-bucket quota burn-rate predictions, session transcript stats, 256-color auto-downgrade, and theme/field customization.

## Commands

- Interactive setup / uninstall: `node src/index.js init [--dry-run] [--stack] [--global]` / `node src/index.js uninstall [--dry-run]`
- Preview default demo: `node src/index.js render --demo` (`--demo=fresh`, `--demo=chill`, `--demo=crit`, `--width=140`, `--bar-style=gauge`, `--ascii`, `--color-level=256`, `--en`)
- Live cache TTL status: `node src/index.js cache-ttl [--cwd=.] [--json]`
- Auto-refreshing watch panel (30s default): `node src/index.js watch [--interval=30] [--cwd=.] [--cache-only] [--once]`
- Preview all built-in themes / bar styles: `node src/index.js themes` / `node src/index.js styles`
- Persist settings into config.json: `node src/index.js set <key> <value>` / `node src/index.js unset <key>` / `node src/index.js set --reset`
- Dump effective JSON config: `node src/index.js config`
- Run health & timing check: `node src/index.js doctor`
- Run unit tests: `npm test`

## Customization

- Config file: `~/.config/agy-solbar/config.json` (or `AGY_SOLBAR_CONFIG`)
- Env overrides: `AGY_SOLBAR_THEME`, `AGY_SOLBAR_BAR_STYLE`, `AGY_SOLBAR_BAR_WIDTH`, `AGY_SOLBAR_COLOR_LEVEL`, `AGY_SOLBAR_ASCII`, `AGY_SOLBAR_COMPACT`, `AGY_SOLBAR_QUOTA_MODE`, `AGY_SOLBAR_STABLE_HEIGHT`, `AGY_SOLBAR_YOLO`, `AGY_SOLBAR_CACHE_TTL_SECONDS`, `AGY_SOLBAR_CACHE_TTL_MODE`, `AGY_SOLBAR_HIDE`, `AGY_SOLBAR_SHOW_WORKSPACE`, `AGY_SOLBAR_SHOW_AGENT_STATUS`, `AGY_SOLBAR_LANG`

## Wiring into Antigravity

Never overwrite `~/.gemini/antigravity-cli/settings.json` without explicit user confirmation.
When confirmed, set `statusLine.command` to `agy-solbar` (when installed globally) or `node <repo>/src/index.js` (cross-platform), or `<repo>/bin/statusline.sh` on Unix.
