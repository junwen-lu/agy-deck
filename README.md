# agy-deck

English | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/junwen-lu/agy-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/junwen-lu/agy-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/junwen-lu/agy-deck)](https://github.com/junwen-lu/agy-deck/releases)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

A zero-dependency, cross-platform **cockpit & enhancement suite** for **Google Antigravity CLI (`agy`)** *(formerly `agy-solbar`)*. Built in pure Node.js ESM for macOS, Linux, and Windows — bundling a compact 4-line adaptive statusline, live `watch` / `cache-ttl` HUD tools, 9 curated terminal themes, and Antigravity plugin experience rules (including language-adaptive `/swarm` board output).

## Preview

![agy-deck preview](./assets/preview-en.png)

<details>
<summary>Plain-text output</summary>

```text
⏵⏵ bypass permissions on (shift+tab to cycle) · ↑1.2M ↓25k · 128 tok/s
Context ■■■■■□□□ 58% · Used 231k / 400k · To compact 136k · Last +13k · ✦ Gemini Neon (XHigh)
Gemini 5h ■▒▒□□□□□ 9%   Gemini weekly ■■■■■■▒□ 73% ~12h left · resets 24h   Claude weekly ■■■■■■■□ 89.5% ~17h left · resets 24h
Session 1h 22m · 22 turns · Cache 99% (exp 15:05) · Last turn 1m 20s · ~$1.45
```

</details>

Chinese labels (`lang: "zh"`, default) and English labels (`lang: "en"` / `--en`) are both built in. See [简体中文 README](./README.zh-CN.md) for the Chinese preview.

## Pacing Meter & Bar Styles

The default `gauge` meter uses 8 seamless foreground `■` cells (12.5% per cell) strictly centered at font height—never overflowing vertically across terminals with custom line spacing—and communicates quota pacing at a glance:

![agy-deck pacing states and bar styles](./assets/pacing-bars.png)

| Color | Meaning |
| :--- | :--- |
| Vivid green | Actual quota spent (normal level) |
| Dark emerald | Elapsed cycle headroom (under pace) |
| Neutral gray | Remaining cycle time |
| Vivid red | Consumption ahead of linear cycle pace |
| Warm amber | High-usage warning (`>= 75%`) |

## Built-in Themes

9 curated palettes (`solarized-dark`, `tokyo-night`, `catppuccin`, `nord`, `dracula`, `gruvbox`, `one-dark`, `solarized-light`, plus `mono` for colorless terminals):

![agy-deck built-in themes](./assets/themes.png)

## Usage Analytics, Interactive TUI & Native `/stats` Plugin

Track token consumption, prompt-cache savings, cache hit rates, and equivalent API spend across local Antigravity transcripts (with zero-dependency read-only `conversation_summaries.db` attribution on Node 22.5+, symlink project deduplication, and incremental `stats-cache.json` caching):

![agy-deck interactive usage & cost dashboard](./assets/stats-en.png)

### Install as an Antigravity Plugin (unlocks `/stats`, hooks & `/swarm` rules)

```bash
# Install directly from GitHub
agy plugin install https://github.com/junwen-lu/agy-deck

# Or link a local clone for development
ln -s /path/to/agy-deck ~/.gemini/config/plugins/agy-deck
```

Once enabled, `agy-deck` registers `/stats` and `/agy-deck` in Antigravity's `/` menu, bundles language-adaptive `/swarm` rules, and adapts automatically across host surfaces (`hookMode: "auto"`):
- **Antigravity App / IDE**: intercepts pure local commands (`/stats`, `/stats today`, `/stats models 30d`, `/stats projects all`, `/agy-deck doctor`, `/agy-deck hook`, `/agy-deck set ...`) in `PreInvocation` to render inline Markdown with **0 LLM tokens** (`inline`).
- **Antigravity CLI (`agy`)**: automatically switches to zero-tool pre-computed `systemMessage` injection (`inject`) with zero permission prompts, while natural-language questions and `/stats -i` / `/stats switch` open the interactive in-chat view/range/source switcher.
- **Interactive Terminal TUI**: run `agy-deck stats -i` (`npm run stats:tui`) for instant keyboard navigation (`←/→` or `1–7` views, `t` range, `s` source, `l` lang, `r` refresh, `q` quit).
- **Switch hook mode anytime**: `/agy-deck hook auto|inline|inject|passthrough` or `agy-deck hook <mode>`.

## Highlights

- **Top Mode Row (Shift+Tab, YOLO, Cumulative Tokens & TPS)**: Reflects live `cycle_mode` (`auto` / `plan` / `accept-edits` / `default`) and `--dangerously-skip-permissions` / `always-proceed` status, followed by cumulative session input/output tokens (`↑in ↓out`) and last-turn generation throughput (`tok/s`, excluding tool execution and human wait time). Gracefully degrades on narrow terminals and falls back to Row 3 when `modeRow` is hidden.
- **Context & Model Row**: 8-cell seamless solid bar (`■` cells strictly centered at font height with zero brackets and zero vertical overflow across any terminal line spacing, configurable width & 8 built-in styles), used/limit tokens, smart auto-compaction remaining budget (automatically suppresses redundant countdown when `agy` v1.5.30+ already aligns the denominator to the compaction ceiling and re-surfaces it as a warning once `>= 75%`), compaction-aware last-turn delta (`Compacted +71k` after `CHECKPOINT` instead of negative cross-compaction jumps), and provider-tinted model badges (`✦` Gemini / `✻` Claude / `◎` OpenAI + tiered effort highlighting).
- **Multi-Bucket Quota & Burn-Rate ETA Row**: Displays used percentages across active 5h/weekly quota pools with 8-cell seamless 3-tone solid pacing bars (vivid green spent, dark emerald elapsed headroom, neutral charcoal future track, and vivid red over-pace excess — zero split gaps or ticks; plus 8 built-in `barStyle` presets: `gauge`, `shade`, `square`, `parallelogram`, `line`, `capsule`, `block`, `dot`), dynamically appends secondary provider pools once consumed, and predicts exhaustion time via local consumption slope.
- **Session Metrics Row**: Tracks session duration, turn count, prompt-cache hit rate with **wall-clock expiry time** (`(exp 15:05)` — never goes stale while idle; highlights `(expired)` on refresh after expiry), last-turn duration, and equivalent USD spend (prefers `agy`'s `cost.total_usd` with local list-price fallback).
- **Universal Terminal & OS Compatibility**:
  - Works natively on **macOS, Linux, and Windows** (Node.js >= 20, zero runtime dependencies);
  - Auto-detects `COLORTERM` / `TERM_PROGRAM` / `TERM` and downgrades smoothly to **256-color** in terminals without 24-bit color (such as macOS `Terminal.app` or unconfigured SSH/`tmux`);
  - Supports `--ascii` / `AGY_DECK_ASCII=1` for pure ASCII glyphs on limited fonts;
  - Width-aware priority degradation prevents line wrapping on narrow terminals.
- **Built-in Live Watch, Setup Wizard & Plugin Rules**: Includes `init` / `uninstall` (safe backup + confirmation) for wiring into `~/.gemini/antigravity-cli/settings.json`, `watch` and `cache-ttl` for live ticking countdowns in any split pane or external status bar, and bundled `rules/AGENTS.md` that keeps `/swarm` titles, briefs, and board posts aligned with your conversation language.

## Quick Start

Requires **Node.js >= 20**.

### Option 1: Clone & run the interactive setup wizard (Recommended)

```bash
git clone https://github.com/junwen-lu/agy-deck.git
cd agy-deck
node src/index.js init --en
```

The wizard previews the exact `statusLine` block, backs up your existing `~/.gemini/antigravity-cli/settings.json` to `settings.json.agy-deck.bak`, and writes a cross-platform `node <path>/src/index.js` entry only after confirmation.

Useful flags:
- `node src/index.js init --dry-run --en` — preview without modifying files
- `node src/index.js init --stack --en` — keep `agy`'s built-in top bar (`stack_with_default: true`, `padding: 1`)
- `node src/index.js uninstall --en` — cleanly remove `statusLine` (with backup)

### Option 2: Global install (direct from GitHub)

```bash
npm install -g github:junwen-lu/agy-deck
agy-deck init --global --en
```

### Option 3: Manual configuration

Add `statusLine` to `~/.gemini/antigravity-cli/settings.json`:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node /path/to/agy-deck/src/index.js",
    "enabled": true
  }
}
```

> On Unix (macOS / Linux), you can also point `command` to `"/path/to/agy-deck/bin/statusline.sh"` (a POSIX `sh` wrapper that respects `PATH` first and falls back to common Node install paths).

## CLI Commands

```bash
npm run demo                           # Rich 4-line showcase
npm run demo:fresh                     # Cold-start turn 0 showcase
npm run demo:chill                     # Low usage showcase
npm run demo:crit                      # High-watermark warning showcase
npm run themes                         # Preview all 9 built-in themes
npm run styles                         # Preview pacing states & all 8 bar styles live in your terminal
npm run doctor                         # Inspect runtime, color level, config, state cache & render time
npm run verify                         # Run standards check & node:test suite

# Quick persistent customization (writes ~/.config/agy-deck/config.json)
node src/index.js set theme dracula
node src/index.js set bar-style shade
node src/index.js set bar-width 10
node src/index.js set lang en
node src/index.js set workspace true
node src/index.js unset bar-style
node src/index.js set --reset          # Restore default config

# Preview flags
node src/index.js render --demo --en --width=140
node src/index.js render --demo --theme=tokyo-night
node src/index.js render --demo --bar-style=shade --en
node src/index.js render --demo --bar-style=parallelogram --en
node src/index.js render --demo --ascii --en
node src/index.js render --demo --color-level=256
node src/index.js render --demo --yolo
node src/index.js render --demo --compact
node src/index.js render --demo --workspace

# Local usage, cache-savings & cost analytics (ccusage-style for agy)
npm run stats                          # Last 7 days daily breakdown + top models/projects
npm run stats:today                    # Today's usage summary
npm run stats:tui                      # Interactive keyboard TUI (←/→ or 1-7 views, t range, s source, l lang)
node src/index.js stats weekly         # Weekly rollup (~12 weeks)
node src/index.js stats monthly        # Monthly rollup (all time)
node src/index.js stats models 30d     # Shorthand view + range (supports 7d/14d/30d/2w/all)
node src/index.js stats projects all
node src/index.js stats sessions --limit=15
node src/index.js stats --source=all --json   # Combine CLI + App + IDE transcripts as JSON
node src/index.js stats daily 30d --csv       # Export CSV for spreadsheets
node src/index.js hook [auto|inline|inject|passthrough] # Inspect or switch slash hook delivery mode

# Live cache TTL & periodic watch panel (works in any terminal)
node src/index.js watch --interval=30 --en
node src/index.js watch --interval=30 --cache-only --en
node src/index.js cache-ttl --cwd=. --en
node src/index.js cache-ttl --cwd=. --json
node src/index.js config               # Dump effective merged JSON config
```

### Why the main statusline shows wall-clock cache expiry

`agy`'s `statusLine.command` is strictly event-driven (triggered on state changes, keystrokes, or model responses) and currently has no native polling interval. Showing a relative countdown like `~5m left` in the main statusline freezes while idle and becomes misleading after a minute.

`agy-deck` solves this cleanly across all terminals without intrusive hacks:
1. **Inside `agy`'s statusline**: displays an immutable wall-clock timestamp `(exp 15:05)` / `(15:05过期)` so you can compare against your system clock with zero error even after sitting idle; when a later refresh occurs past expiry, it switches to `(expired)` in amber.
2. **When you want a live ticking countdown**: run `agy-deck watch --interval=30` in a side split, or plug `agy-deck cache-ttl --cwd=<dir> [--json]` into `tmux`, `Zellij`, `WezTerm`, `iTerm2`, `SketchyBar`, or `Waybar`.

<details>
<summary>Copy-paste snippets for tmux, WezTerm, SketchyBar, and Zellij</summary>

**tmux (`~/.tmux.conf`)**
```tmux
set -g status-interval 15
set -g status-right '#(agy-deck cache-ttl --cwd="#{pane_current_path}" --no-color --en) | %H:%M'
```

**WezTerm (`~/.wezterm.lua`)**
```lua
wezterm.on('update-right-status', function(window, pane)
  local cwd = pane:get_current_working_dir()
  if not cwd then return end
  local ok, stdout = wezterm.run_child_process({
    'agy-deck', 'cache-ttl', '--cwd=' .. cwd.file_path, '--no-color', '--en',
  })
  if ok and stdout ~= '' then
    window:set_right_status(stdout:gsub('%s+$', '') .. '  ')
  end
end)
```

**SketchyBar (`sketchybarrc`)**
```sh
sketchybar --add item agy_cache right \
           --set agy_cache update_freq=15 \
                 script='sketchybar --set "$NAME" label="$(agy-deck cache-ttl --no-color --en)"'
```

**Zellij / any terminal split**
```sh
agy-deck watch --interval=15 --cache-only --en
```

</details>

## Configuration

Settings load from `~/.config/agy-deck/config.json` (or `AGY_DECK_CONFIG`, with automatic fallback to legacy `~/.config/agy-solbar/config.json` and `AGY_SOLBAR_*`) and can be overridden by environment variables.

Generate a starter config with `node src/index.js config > ~/.config/agy-deck/config.json`:

```json
{
  "theme": "solarized-dark",
  "lang": "en",
  "barStyle": "gauge",
  "barWidth": 8,
  "ascii": false,
  "colorLevel": "auto",
  "quotaMode": "dynamic",
  "cacheTtlMode": "clock",
  "stableHeight": true,
  "compact": false,
  "fields": {
    "model": true,
    "compactRemaining": true,
    "lastDelta": true,
    "cacheHit": true,
    "workspace": false,
    "agentStatus": false
  }
}
```

### Environment Variables

*(Legacy `AGY_SOLBAR_*` variables remain supported as automatic fallbacks.)*

| Variable | Values / Example | Purpose |
| :--- | :--- | :--- |
| `AGY_DECK_LANG` | `en` \| `zh` | Switch label language |
| `AGY_DECK_THEME` | `solarized-dark` \| `solarized-light` \| `nord` \| `catppuccin` \| `tokyo-night` \| `dracula` \| `gruvbox` \| `one-dark` \| `mono` | Built-in color theme |
| `AGY_DECK_BAR_STYLE` | `gauge` (default) \| `shade` \| `square` \| `parallelogram` \| `line` \| `capsule` \| `block` \| `dot` | Built-in progress bar style |
| `AGY_DECK_BAR_WIDTH` | `3`–`20` (default `8`) | Progress bar cell count |
| `AGY_DECK_COLOR_LEVEL` | `auto` \| `truecolor` \| `256` \| `none` | Override ANSI color capability |
| `AGY_DECK_ASCII` | `1` \| `0` | Pure ASCII symbols fallback |
| `AGY_DECK_COMPACT` | `1` \| `0` | Hide secondary detail fields |
| `AGY_DECK_QUOTA_MODE` | `dynamic` \| `active` \| `all` | Multi-bucket quota visibility strategy |
| `AGY_DECK_STABLE_HEIGHT` | `1` \| `0` | Keep steady row count on turn 0 |
| `AGY_DECK_YOLO` | `1` \| `0` | Force YOLO badge on/off |
| `AGY_DECK_CACHE_TTL_SECONDS` | `300` (default), `3600` | Sliding prompt-cache TTL in seconds |
| `AGY_DECK_CACHE_TTL_MODE` | `clock` \| `countdown` | Main statusline cache expiry style |
| `AGY_DECK_HOOK_MODE` | `auto` \| `inline` \| `inject` \| `passthrough` | Slash hook delivery mode (`auto`: zero-token `inline` on App/IDE, zero-tool `inject` on CLI) |
| `AGY_DECK_HIDE` | Comma-separated keys | Hide fields (`mode,model,model_badge,quota_prefix,pacing,yolo,compact_remaining,last_delta,cache_hit,cache_ttl,last_duration,tokens,tps,cost,line3`) |
| `AGY_DECK_SHOW_WORKSPACE` | `1` \| `0` | Show workspace directory & git branch |
| `AGY_DECK_SHOW_AGENT_STATUS` | `1` \| `0` | Show confirmation/subagent/task indicators |
| `AGY_DECK_CONFIG` / `AGY_DECK_STATE_DIR` | File / directory path | Custom config or cache location |
| `NO_COLOR` / `AGY_DECK_NO_COLOR` | `1` | Disable all ANSI escape codes |

## Project Structure

```text
agy-deck/
├── LICENSE                    # MIT license
├── CHANGELOG.md               # Release history
├── CONTRIBUTING.md            # Coding standards & architecture guide
├── plugin.json                # Antigravity plugin manifest
├── hooks.json                 # Adaptive PreInvocation hook for /stats & /agy-deck commands
├── package.json               # Zero-dependency Node ESM manifest
├── assets/                    # Retina preview, pacing & theme screenshots
├── bin/
│   └── statusline.sh          # Optional POSIX sh wrapper for Unix
├── rules/
│   └── AGENTS.md              # Bundled plugin rules (language-adaptive /swarm board UX)
├── skills/
│   ├── agy-deck/              # Bundled /agy-deck plugin skill
│   └── stats/                 # Bundled /stats slash command skill
├── scripts/
│   └── check.js               # Zero-dependency syntax, hygiene & layering verifier
├── src/
│   ├── index.js               # Thin stdin hot-path entrypoint (lazy-loads subcommands)
│   ├── commands.js            # Lazy-loaded CLI subcommands (init/set/styles/watch/stats/doctor)
│   ├── hook.js                # Ultra-thin adaptive PreInvocation hook for /stats & /agy-deck
│   ├── setup.js               # Safe interactive init / uninstall wizard
│   ├── fs-utils.js            # Shared expandHome, readJsonObject & atomic JSON writes
│   ├── ansi.js                # Truecolor / 256-color downgrade & zero-alloc CJK width math
│   ├── format.js              # Pure token, quota, duration, wall-clock & TPS formatters
│   ├── config.js              # Declarative CONFIG_SCHEMA for file, env & CLI config
│   ├── theme.js               # 9 curated terminal themes
│   ├── pricing.js             # List-price table & USD cost estimator
│   ├── transcript.js          # Byte-offset incremental transcript.jsonl analyzer
│   ├── state.js               # Local burn-rate, cursor & turn-timing cache
│   ├── quota.js               # Active quota group detection & ETA engine
│   ├── parse-core.js          # Hot-path agy stdin JSON normalizer
│   ├── demo.js                # Demo sample payloads (excluded from stdin hot path)
│   ├── parse.js               # Compatibility barrel re-exporting parse-core + demo
│   ├── render.js              # 4-line layout, meters & narrow-width degradation
│   ├── live.js                # Read-only session resolver for cache-ttl / watch
│   └── stats.js               # Cached local usage, cache-savings & cost analytics engine
└── tests/                     # node:test suite (statusline, perf-engine, config-schema, cli-hotpath, stats)
```

## Changelog & License

See [CHANGELOG.md](./CHANGELOG.md) for release notes. Licensed under [MIT](./LICENSE).
