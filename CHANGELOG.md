# Changelog

All notable changes to `agy-deck` (formerly `agy-solbar`) are documented in this file.

## [v0.4.1] - 2026-12-31

### Fixed
- **App SQLite project attribution (`src/stats-core.js`)**: Replaced hardcoded `SELECT` columns with `PRAGMA table_info(conversation_summaries)` dynamic column probing plus `conversation_parents` lookup and `nesting_depth` support, recovering project attribution and titles on Antigravity Desktop App databases that omit `spawner_conversation_id` / `non_top_level`.
- **CLI hook context-budget protection & `projects` overflow (`src/hook.js`, `src/stats-render.js`)**: Applied `--limit` with an aggregated `… N more projects` overflow row in `projects` tables/Markdown, trimmed `/stats --json` to the active view in CLI `inject` mode, and enforced a 12 KB character ceiling (`MAX_INJECT_CHARS`) with clean fenced-block closure to prevent massive context injections.
- **Stats terminal colors & narrow-width layout (`src/stats-render.js`, `src/stats-tui.js`)**: Fixed 10 references to nonexistent `resolvedTheme.value` (now `resolvedTheme.text`), added dynamic column widths and terminal-width-aware degradation for 80-column terminals, widened `sessions` labels, stripped trailing zeros like `1.40B` → `1.4B`, wrapped TUI rendering/input loops in crash-safe `try/catch` terminal cleanup, and cleared initial `--since`/`--until` bounds when cycling TUI ranges.
- **Strict plugin validation (`agy plugin validate . --strict`)**: Moved repository-only developer rules from root `AGENTS.md` to `.agents/rules/dev-guidelines.md` (keeping user-facing plugin rules exclusively in `rules/AGENTS.md`) and enforced this plus `plugin.json` logo & `hooks.json` script validation in `scripts/check.js`.
- **Pricing, net cache savings & exact official cost (`src/pricing.js`, `src/parse-core.js`, `src/render.js`)**: Fixed `customPricing.default` overriding built-in models, guarded dynamic pricing lookups with `Object.hasOwn()`, added `gemini-flash` / `gemini-pro` tiers (preventing 6–10x overestimation on Flash models), refreshed Hydrogen/Argon/Haiku/GPT-5 list rates, corrected `cacheSavedUsd` to deduct `cacheWrite` premiums, and honored exact `data.cost.total_usd` (`estimated: false`) without a `~` prefix.
- **Totals consistency, `CHECKPOINT` usage & path deduplication (`src/stats-core.js`, `src/transcript.js`)**: Excluded 0-call abandoned sessions from `totals` so `monthly`/`daily` row sums match totals, counted token-bearing `CHECKPOINT`/`CONTEXT_COMPACTION` calls, walked up existing ancestors for symlink-safe deleted workspace normalization, disambiguated colliding project basenames, and formatted `gemini-4-hydrogen-tiered-*` / `gemini-3.8-flash-*` / `claude-*` / `MODEL_PLACEHOLDER_*` names cleanly.
- **CLI/Hook argument parsing, cache pruning, Windows entry & quotas (`src/stats-args.js`, `src/commands.js`, `src/hook.js`, `src/quota.js`)**: Unified `stats` option parsing & strict `--source`/`--since`/`--until` validation across CLI and hook (fixing `stats --model <val>` collision and value-flag swallowing), anchored surface detection on `.gemini/`, fixed `isMainEntry` case sensitivity on Windows, fixed `--source=all` cache pruning and isolated `--brain-dir` from global `stats-cache.json`, fixed `quotaMode: "all"` dropping secondary 5h buckets, and short-circuited runtime `ps` probing when `yoloBadge` is disabled.

### Refactored & Packaging
- **Modularized `src/stats.js` & lazy CLI routing**: Split the 1,726-line `src/stats.js` monolith into `src/stats-args.js` (L0), `src/stats-core.js` (L2), `src/stats-render.js` (L2), and `src/stats-tui.js` (L3) while keeping `src/stats.js` (L4) as a 100% backward-compatible barrel; converted `src/commands.js` to lazy per-subcommand imports and guarded `src/hook.js` static imports in `scripts/check.js`.
- **npm release readiness**: Added `publishConfig.access`, `prepublishOnly`, and `.github/workflows/release.yml` for tag-driven verification, GitHub Releases, and optional npm provenance publishing.

## [v0.4.0] - 2026-12-30

### Changed
- **Rebranded to `agy-deck`**: Renamed package, plugin manifest, CLI primary bin (`agy-deck`, keeping `agy-solbar` as a compatibility alias), skill (`skills/agy-deck/SKILL.md`), config/cache defaults (`~/.config/agy-deck/config.json`, `~/.cache/agy-deck/state.json`), `LICENSE` copyright holder, and `AGY_DECK_*` env vars while preserving automatic read fallback for legacy `~/.config/agy-solbar/config.json`, `~/.cache/agy-solbar/state.json`, and `AGY_SOLBAR_*` variables.

### Added
- **Native cross-surface `/stats` & `/agy-deck` slash commands (`skills/stats/SKILL.md` + `hooks.json` + `src/hook.js`)**: Registers `/stats` directly in Antigravity's `/` autocomplete menu and adapts automatically per host surface (`hookMode: "auto"` / `AGY_DECK_HOOK_MODE=auto|inline|inject|passthrough`, switchable via `/agy-deck hook <mode>` or `agy-deck hook <mode>`):
  - **Antigravity App / IDE**: intercepts pure local invocations (`/stats`, `/stats today`, `/stats models 30d`, `/stats projects all`, `/agy-deck doctor`, `/agy-deck hook ...`, `/agy-deck set ...`) in `PreInvocation` to render inline Markdown tables via `metadata.user_markdown` with `terminationBehavior: "terminate"` (**0 LLM tokens**) and automatically defaults `--source` to the active surface (`app` / `ide`).
  - **Antigravity CLI (`agy`)**: automatically switches to zero-tool pre-computed `systemMessage` injection (`inject`) so `agy` CLI (which hides `SYSTEM_MESSAGE` steps in TUI and `-p` mode) renders the exact Markdown output cleanly with zero `run_command` roundtrips or permission prompts, while still passing natural-language follow-ups and interactive `/stats -i` / `/stats switch` menus through to the model.
  - Hardened CLI entry detection in `src/hook.js` and `scripts/check.js` with `fs.realpathSync` so symlinked plugin installs work reliably across macOS, Linux, and Windows.
- **Local usage & cost analytics + interactive TUI (`agy-deck stats` & `agy-deck stats -i`)**: Scans local Antigravity `transcript.jsonl` logs, zero-dependency read-only `conversation_summaries.db` (`node:sqlite` on Node 22.5+, auto-fallback on Node 20), and `history.jsonl` workspace mappings (with symlink `realpathSync` project merging and parent-session inheritance) with `mtime` window pruning and persistent incremental caching (`stats-cache.json`) to render CJK-aligned terminal tables, GFM-safe Markdown (avoiding `~...~` strikethrough collisions), and an interactive keyboard-driven TUI (`←/→` or `1–7` views, `t` range, `s` source, `l` language, `r` refresh) across `today`, `daily`, `weekly`, `monthly`, `models`, `projects`, and `sessions` views—plus shorthand ranges (`7d`/`30d`/`all`), `--source=cli|app|ide|all`, `--project`, `--model`, `--json`, and `--csv` exports.
- **Bundled plugin experience rules (`rules/AGENTS.md`) & SVG logo (`assets/logo.svg`)**: Automatically keeps `/swarm` titles, briefs, board posts, and Overview plans aligned with the user's conversation language, leads posts with concise outcomes, and ships a vector plugin icon referenced by `plugin.json` plus Retina `/stats` TUI showcases (`assets/stats-en.png`, `assets/stats-zh.png`).

### Fixed
- **Cross-platform CI compatibility**: Switched `npm test` from `node --test tests/` to `node --test` (fixing `MODULE_NOT_FOUND` on Node 22 across Linux/macOS/Windows), normalized Windows path separators in `parseFileUriToPath` tests, and updated GitHub Actions workflows to `actions/checkout@v7` and `actions/setup-node@v7`.

## [v0.3.0] - 2026-12-30

### Performance
- **Byte-offset incremental `transcript.jsonl` parsing**: Tracks `byteOffset` + `ino` and reads only newly appended complete UTF-8 lines instead of re-reading and re-parsing the entire transcript on every turn (~75x faster on real 1.5MB–15MB transcripts), with automatic fallback on file truncation, inode rotation, or schema upgrade (`schemaVersion = 5`).
- **3-turn rolling transcript cache**: Bounds per-conversation cached `turns` to the most recent 3 turns while preserving exact cumulative `turnCount`, token totals, cache hit rate, compaction deltas, and USD costs (~12x–125x smaller per-conversation cache in `state.json`).
- **Hot-path lazy CLI loading**: Slimmed `src/index.js` from 561 lines to ~100 lines and split subcommands into `src/commands.js` and demo fixtures into `src/demo.js`, keeping `commands.js`, `setup.js`, `live.js`, `demo.js`, and `node:readline` completely out of the `stdin` hot-path ESM import graph.
- **Idle disk-write suppression & single-pass turn resolution**: Replaced unconditional 15s idle `lastSnapshot` rewrites with field/quota diffing (plus 60s refresh only when relative-only quotas lack `reset_time`) and eliminated duplicate `resolveTurnMetrics` calls via `peekTurnCursor`.
- **Zero-allocation CSI skipping in `visibleWidth`**: Single-pass scanner skips SGR escape codes without intermediate regex string allocation.

### Refactored
- **Declarative `CONFIG_SCHEMA` (`src/config.js`)**: Unified JSON file, `AGY_SOLBAR_*` env, and `set` / `unset` validation/coercion across all 18 canonical keys (including `autoCompactRatio`) with prototype-key safety (`Object.hasOwn`).
- **Shared foundational utilities**: Extracted `src/fs-utils.js` (`expandHome`, `readJsonObject`, `writeJsonAtomic`), `src/format.js` (12 pure formatters, re-exported by `src/render.js`), `src/parse-core.js` (re-exported by `src/parse.js`), and unified `resolveColorLevel` in `src/ansi.js` + `clampPct` in `src/quota.js`.
- **Theme cleanup & hardening (`src/theme.js`)**: Removed unused `paceNeedle` / `paceOverNeedle` fields across all 9 themes and hardened theme lookup/override merging with `Object.hasOwn`.
- **Expanded test suite (`tests/`)**: Added dedicated `perf-engine.test.js`, `config-schema.test.js`, and `cli-hotpath.test.js` suites while keeping 100% public export compatibility.
- **Zero-dependency coding standards & architecture gatekeeper (`npm run check`)**: Added `.editorconfig`, `.gitattributes`, `CONTRIBUTING.md`, and `scripts/check.js` (wired into CI) to enforce syntax, LF/whitespace hygiene, `node:` ESM imports, L0–L5 acyclic layering, manifest version sync, and `stdin` hot-path isolation with zero `devDependencies`.

## [v0.2.0] - 2026-12-30

### Added
- **One-line config CLI (`set` / `unset`)**: Run `agy-solbar set theme dracula`, `agy-solbar set bar-style shade`, `agy-solbar set workspace true`, `agy-solbar unset <key>`, or `agy-solbar set --reset` to safely update `~/.config/agy-solbar/config.json` with validation, `--dry-run`, atomic writes, and corrupt-JSON protection.
- **Live style gallery (`styles`)**: Run `agy-solbar styles` (`npm run styles`) to preview all 4 pacing states and all 8 built-in bar styles plus `--ascii` directly in your own terminal font.
- **3 new terminal themes**: Added `dracula`, `gruvbox`, and `one-dark` (9 built-in palettes total) with theme alias normalization (`onedark`, `tokyonight`, `gruvbox-dark`) and updated 8-theme Retina showcase (`assets/themes.png`).
- **External status bar recipes & community templates**: Added copy-paste `cache-ttl` integration snippets for `tmux`, `WezTerm`, `SketchyBar`, and `Zellij` in both READMEs, added `.github/ISSUE_TEMPLATE/bug_report.md` (prompting for `agy-solbar doctor` output), and hardened `.github/workflows/ci.yml` with `concurrency`, job timeouts, and docs-only `paths-ignore`.

## [v0.1.1] - 2026-12-30

### Added
- **8-cell seamless 3-tone solid pacing bar (`gauge`, new default)**: Pure foreground `■` cells with zero brackets, zero ANSI background height overflow across terminals, and clear pacing semantics (vivid green = spent, dark emerald = elapsed headroom, neutral gray = future cycle, vivid red = over-pace excess).
- **8 built-in `barStyle` presets & configurable width**: Choose `gauge` (default), `shade`, `square`, `parallelogram`, `line`, `capsule`, `block`, or `dot` via `AGY_SOLBAR_BAR_STYLE` / `--bar-style`, and `3`–`20` cells via `AGY_SOLBAR_BAR_WIDTH`.
- **Localized Chinese effort badges**: Renders `(极高)` / `(高)` / `(中)` / `(低)` / `(最高)` / `(超高)` / `(极低)` in Chinese mode while keeping `(XHigh)` / `(High)` / `(Medium)` / `(Low)` in English mode.
- **Direct GitHub global install docs**: Added `npm install -g github:junwen-lu/agy-solbar` instructions and pacing showcase image (`assets/pacing-bars.png`).

### Fixed
- **Compaction-aware turn delta (`CHECKPOINT`)**: Recognizes `agy` context compaction events and reports positive post-compaction growth (`压缩后 +xxk` / `Compacted +xxk`) instead of negative cross-compaction jumps (e.g. `-412k`).
- **Redundant auto-compaction countdown**: Automatically hides redundant `距自动压缩` / `To compact` when `agy` v1.5.30+ already aligns the denominator (`used / 512k`) to the compaction ceiling while `< 75%`, and highlights it again once `>= 75%`.
- **Symlinked workspace matching on macOS**: Walks up to the nearest existing ancestor before `fs.realpathSync` in `src/live.js` so `cache-ttl` and `watch` reliably resolve non-existent subdirectories under `/var -> /private/var` and symlinked roots.

## [v0.1.0] - 2026-12-30

### Added
- Initial open-source release of `agy-solbar`: zero-dependency Node.js ESM statusline plugin for Google Antigravity CLI (`agy`) on macOS, Linux, and Windows.
- 4-line layout: dynamic Shift+Tab / YOLO mode row with cumulative session tokens (`↑in ↓out`) & last-turn `tok/s`, context & provider-tinted model row, multi-bucket quota & burn-rate ETA row, and session metrics row with immutable wall-clock prompt-cache expiry (`(15:05过期)` / `(exp 15:05)`).
- 6 built-in themes (`solarized-dark`, `tokyo-night`, `catppuccin`, `nord`, `solarized-light`, `mono`), automatic 256-color downgrade, pure ASCII fallback, and narrow-width priority degradation.
- Interactive `init` / `uninstall` wizard with confirmation, `--dry-run`, and automatic `settings.json` backup, plus cross-terminal `watch` and `cache-ttl` live monitoring commands.
