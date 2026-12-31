# Contributing to agy-deck

Thanks for helping improve `agy-deck`! This repository is intentionally **zero-dependency** (zero runtime dependencies and zero `devDependencies`) — you only need Node.js `>= 20.0.0` to develop, verify, and test.

## Quick Start

```bash
git clone https://github.com/junwen-lu/agy-deck.git
cd agy-deck

# Run standards, architecture & syntax checks + full unit test suite
npm run verify

# Preview locally in your terminal
npm run demo
npm run styles
npm run themes
npm run doctor
```

## Coding Standards

### 1. Style & File Hygiene
- **Runtime**: Pure Node.js ESM (`"type": "module"`), targeting Node `>= 20`, macOS, Linux, and Windows.
- **Zero dependencies**: Never add runtime `dependencies`. Always import Node.js built-ins with the explicit `node:` prefix (e.g. `node:fs`, `node:path`, `node:test`).
- **Relative imports**: Always include explicit `.js` extensions (`./format.js`, not `./format`).
- **Formatting**: UTF-8 without BOM, LF (`\n`) line endings, 2-space indentation, double quotes, semicolons, single trailing newline, no trailing whitespace (enforced by `.editorconfig`, `.gitattributes`, and `npm run check`).

### 2. Architecture Layering (Strict Acyclic DAG)
`src/` follows a strict downward dependency hierarchy enforced automatically by `npm run check` (`scripts/check.js`):

| Layer | Modules | May Statically Import |
| :--- | :--- | :--- |
| **L0 — Primitives** | `ansi.js`, `format.js`, `fs-utils.js`, `pricing.js`, `theme.js`, `demo.js`, `stats-args.js` | Node built-ins only (0 local `src/` deps) |
| **L1 — Core Services** | `config.js`, `state.js`, `transcript.js`, `setup.js` | L0 |
| **L2 — Domain & Render** | `quota.js`, `render.js`, `stats-core.js`, `stats-render.js` | L0 – L1 |
| **L3 — Pipelines & TUI** | `parse-core.js`, `stats-tui.js` | L0 – L2 |
| **L4 — Adapters & Compat** | `live.js`, `parse.js`, `stats.js` | L0 – L3 |
| **L5 — CLI Entrypoints** | `commands.js`, `hook.js`, `index.js` | L0 – L4 (dynamic imports for lazy subcommands) |

- When adding a new module in `src/`, register its layer in `scripts/check.js` and document it in `.agents/rules/dev-guidelines.md` and both READMEs.
- Keep public exports backward compatible (`src/parse.js` re-exports `parse-core.js` + `demo.js`; `src/stats.js` re-exports `stats-args.js` + `stats-core.js` + `stats-render.js` + `stats-tui.js`; `src/render.js` re-exports `format.js` formatters).

### 3. `stdin` Hot-Path & Fail-Open Contract
- `agy` invokes `src/index.js` on every statusline refresh (up to ~3Hz, 5s hard kill).
- **Hot-path isolation**: `src/index.js` MUST NEVER statically (directly or transitively) pull in `commands.js`, `hook.js`, `setup.js`, `live.js`, `demo.js`, `parse.js`, `stats*.js`, or `node:readline*`. `src/hook.js` may only statically import pure L0 `stats-args.js`.
- **Fail-open**: Missing fields, malformed JSON, absent transcript files, or unwritable cache directories must never crash the statusline — always emit clean fallback output.
- **Idle I/O restraint**: Avoid unnecessary disk writes or subprocess spawns when state has not changed.

### 4. Safety & Cross-Platform Rules
- **Prototype-key safety**: Use `Object.hasOwn(obj, key)` instead of `key in obj` or `hasOwnProperty` when looking up dynamic keys from JSON/CLI/env input.
- **Single source of truth for config**: Add new config options via `CONFIG_SCHEMA` in `src/config.js` so file loading, `AGY_DECK_*` env vars (plus legacy `AGY_SOLBAR_*` fallback), and `set` / `unset` stay in sync automatically.
- **Atomic writes**: Persist JSON files via `writeJsonAtomic` in `src/fs-utils.js`.
- **Cross-platform paths & tests**: Never assume POSIX-only paths, shell globs, or `ps` availability on Windows; test with `NO_COLOR=1` as well.

### 5. Testing & Commits
- Back every behavioral change or bug fix with tests in `tests/` (`node:test`) and pass `npm run verify` (`npm run check && npm test`).
- Keep `package.json` and `plugin.json` version numbers synchronized when releasing.
- Use **Conventional Commits** for commit messages: `feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `test:`, `chore:`.
