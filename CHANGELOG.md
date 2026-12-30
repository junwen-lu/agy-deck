# Changelog

All notable changes to `agy-solbar` are documented in this file.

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
