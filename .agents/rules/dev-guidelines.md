# agy-deck Development Guidelines

Bespoke Antigravity CLI (`agy`) cockpit & enhancement suite designed for complete visual, layout, and terminal workflow control (formerly `agy-solbar`).

> Note: Project development rules live under `.agents/rules/` instead of root `AGENTS.md` so the repository root remains a clean, strict-valid Antigravity plugin (`agy plugin validate . --strict`) whose user-facing plugin rules live exclusively in `rules/AGENTS.md`.

## Contract with `agy`

- `agy` invokes the configured `statusLine.command` with a JSON payload on `stdin` and displays `stdout` (ANSI truecolor / 256-color supported).
- Refresh cadence is event-driven and throttled to at most once every 300ms; commands exceeding 5s are terminated, and 30 consecutive failures disable the bar for the session.
- Keep startup fast (zero runtime dependencies, pure Node.js ESM, cross-platform macOS/Linux/Windows) and always fail open with clean output even when optional payload fields, transcript files, or cache directories are absent.

## Project Layout

- `LICENSE` — MIT license
- `CHANGELOG.md` — release notes
- `CONTRIBUTING.md` — human contributor guide & coding standards
- `.agents/rules/dev-guidelines.md` — repository development guidelines for agents
- `.editorconfig` / `.gitattributes` — cross-platform UTF-8 / LF / 2-space formatting guardrails
- `scripts/check.js` — zero-dependency syntax, hygiene, layering DAG, plugin manifest, and hot-path verifier (`npm run check`)
- `assets/` — plugin SVG logo, Retina previews, pacing semantics, theme comparison, and stats TUI showcases
- `plugin.json` — Antigravity plugin manifest
- `hooks.json` — Antigravity lifecycle hooks (`PreInvocation` cross-surface local `/stats` & `/agy-deck` slash commands)
- `rules/AGENTS.md` — bundled plugin experience rules (language-adaptive & banner-friendly `/swarm` board output)
- `skills/agy-deck/SKILL.md` & `skills/stats/SKILL.md` — bundled plugin skills & `/` slash commands
- `bin/statusline.sh` — optional POSIX `sh` launcher for Unix environments
- `src/ansi.js` — truecolor / 256-color auto-downgrade ANSI helpers, unified `resolveColorLevel`, and zero-allocation CSI-skipping display-width calculation
- `src/fs-utils.js` — shared `expandHome`, `readJsonObject`, and atomic JSON persistence (`writeJsonAtomic`)
- `src/format.js` — pure token, quota, duration, wall-clock, TPS, and effort label formatters
- `src/pricing.js` — per-model API list-price table and equivalent USD cost / net cache-savings estimation
- `src/theme.js` — built-in theme palettes (default tuned for Solarized Dark `#002b36`) with prototype-safe lookup and override merging
- `src/demo.js` — demo sample payloads for `--demo` / `doctor` / `styles` (excluded from stdin hot path)
- `src/stats-args.js` — L0 zero-dependency shared argument, date-key, and view/source validator for `stats` (used by `commands.js` and `hook.js`)
- `src/config.js` — declarative `CONFIG_SCHEMA` powering `~/.config/agy-deck/config.json`, `AGY_DECK_*` env loading (with legacy `AGY_SOLBAR_*` fallback), and `set` / `unset` validation
- `src/state.js` — fail-open local cache for quota burn-rate sampling, incremental transcript cursor, & turn completion timing
- `src/transcript.js` — byte-offset incremental `transcript.jsonl` analyzer with 3-turn rolling cache (turns, cache hit, cumulative tokens, delta, duration, TPS)
- `src/setup.js` — interactive `init` / `uninstall` wizard for `agy` `settings.json` (with confirmation, backup, and `--dry-run`)
- `src/quota.js` — active quota group detection, dynamic multi-bucket selection, burn-rate ETA, and shared `clampPct`
- `src/render.js` — 4-line visual layout (dynamic mode + tokens + TPS row, context, quota, session), 8-cell seamless 3-tone solid bar / configurable & ASCII meters, width-aware degradation
- `src/stats-core.js` — local transcript & dynamic SQLite attribution scanner, incremental `stats-cache.json` engine, aggregator, and CSV exporter
- `src/stats-render.js` — width-adaptive terminal table renderer and GFM-safe Markdown renderer for usage analytics
- `src/parse-core.js` — hot-path `agy` stdin JSON normalizer with single-pass turn resolution & diff-based snapshot persistence
- `src/stats-tui.js` — interactive keyboard-driven terminal dashboard state machine, frame renderer, and crash-safe raw-mode runner
- `src/live.js` — universal read-only live session resolver for `cache-ttl` and `watch` subcommands
- `src/parse.js` — backward-compatible barrel re-exporting `parse-core.js` + `demo.js`
- `src/stats.js` — backward-compatible barrel re-exporting `stats-args.js`, `stats-core.js`, `stats-render.js`, and `stats-tui.js`
- `src/commands.js` — lazy-loaded subcommand router (`init`, `uninstall`, `set`, `unset`, `styles`, `render --demo`, `cache-ttl`, `watch`, `stats`, `hook`, `themes`, `config`, `doctor`)
- `src/hook.js` — ultra-thin `PreInvocation` hook entrypoint handling pure `/stats` & `/agy-deck` slash commands adaptively across App/IDE (`inline`, 0 tokens) and CLI (`inject`, 0 tool calls) with context-budget clamping
- `src/index.js` — lightweight hot-path CLI entrypoint (loads only 5 hot-path modules on `stdin`, dynamically imports `commands.js` for subcommands)
- `tests/` — `node:test` verification suite (`statusline.test.js`, `perf-engine.test.js`, `config-schema.test.js`, `cli-hotpath.test.js`, `stats.test.js`)

## Coding Standards & Rules

- **Verify before finishing**: Run `npm run verify` (`npm run check && npm test`) and keep every behavioral edit backed by tests in `tests/`.
- **Zero dependencies & ESM**: Never add runtime dependencies; use explicit `node:` prefixes for Node built-ins and explicit `.js` extensions for relative imports.
- **Formatting**: UTF-8 (no BOM), LF line endings, 2-space indent, double quotes, semicolons, single trailing newline, zero trailing whitespace.
- **Strict downward layering (`src/`)**: Respect L0 (`ansi`, `format`, `fs-utils`, `pricing`, `theme`, `demo`, `stats-args`) -> L1 (`config`, `state`, `transcript`, `setup`) -> L2 (`quota`, `render`, `stats-core`, `stats-render`) -> L3 (`parse-core`, `stats-tui`) -> L4 (`live`, `parse`, `stats`) -> L5 (`commands`, `hook`, `index`). Any new `src/*.js` module must be registered in `scripts/check.js` (`MODULE_LAYERS`).
- **Hot-path isolation**: `src/index.js` must never statically (directly or transitively) import `commands.js`, `hook.js`, `setup.js`, `live.js`, `demo.js`, `parse.js`, `stats*.js`, or `node:readline*`; `src/hook.js` may only statically import pure L0 `stats-args.js`; `src/commands.js` must keep `setup.js` dynamically imported.
- **Config & safety**: Define config options declaratively in `CONFIG_SCHEMA` (`src/config.js`), use `Object.hasOwn()` for dynamic key checks (never `in` or `hasOwnProperty`), use `writeJsonAtomic` (`src/fs-utils.js`) for persistence, keep `package.json` & `plugin.json` versions synchronized, and keep `agy plugin validate . --strict` clean.
- **Commits & user config**: Follow Conventional Commits (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `test:`, `chore:`). Do not modify `~/.gemini/antigravity-cli/settings.json` without explicit user confirmation.
