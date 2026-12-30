# agy-solbar

Bespoke Antigravity CLI (`agy`) statusline plugin designed for complete visual and layout control.

## Contract with `agy`

- `agy` invokes the configured `statusLine.command` with a JSON payload on `stdin` and displays `stdout` (ANSI truecolor / 256-color supported).
- Refresh cadence is event-driven and throttled to at most once every 300ms; commands exceeding 5s are terminated, and 30 consecutive failures disable the bar for the session.
- Keep startup fast (zero runtime dependencies, pure Node.js ESM, cross-platform macOS/Linux/Windows) and always fail open with clean output even when optional payload fields, transcript files, or cache directories are absent.

## Project Layout

- `LICENSE` — MIT license
- `CHANGELOG.md` — release notes
- `assets/` — Retina preview, pacing semantics, and theme comparison screenshots
- `plugin.json` — Antigravity plugin manifest
- `skills/agy-solbar/SKILL.md` — bundled plugin skill
- `bin/statusline.sh` — optional POSIX `sh` launcher for Unix environments
- `src/ansi.js` — truecolor / 256-color auto-downgrade ANSI helpers and visible display-width calculation
- `src/config.js` — config file (`~/.config/agy-solbar/config.json`) & `AGY_SOLBAR_*` env loader
- `src/pricing.js` — per-model API list-price table and equivalent USD cost estimation
- `src/theme.js` — built-in theme palettes (default tuned for Solarized Dark `#002b36`)
- `src/transcript.js` — fast mtime-cached `transcript.jsonl` analyzer (turns, cache hit, cumulative tokens, delta, duration)
- `src/state.js` — fail-open local cache for quota burn-rate sampling & turn completion timing
- `src/quota.js` — active quota group detection, dynamic multi-bucket selection, burn-rate ETA
- `src/parse.js` — normalizes `agy` stdin JSON payload + demo sample payloads
- `src/render.js` — 4-line visual layout (dynamic mode + tokens + TPS row, context, quota, session), 8-cell seamless 3-tone solid bar / configurable & ASCII meters, width-aware degradation
- `src/live.js` — universal read-only live session resolver for `cache-ttl` and `watch` subcommands
- `src/setup.js` — interactive `init` / `uninstall` wizard for `agy` `settings.json` (with confirmation, backup, and `--dry-run`)
- `src/index.js` — cross-platform CLI entrypoint (`init`, `uninstall`, `set`, `unset`, `styles`, `render --demo`, `cache-ttl`, `watch`, `themes`, `config`, `doctor`, stdin pipe)
- `tests/statusline.test.js` — `node:test` verification suite

## Rules

- Keep every edit backed by tests (`npm test`).
- Do not modify `~/.gemini/antigravity-cli/settings.json` without explicit user confirmation.
