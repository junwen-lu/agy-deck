import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveColorLevel, stripAnsi, style, visibleWidth } from "../src/ansi.js";
import * as formatMod from "../src/format.js";
import { renderLiveWatchFrame, resolveCacheTtlStatus } from "../src/live.js";
import * as renderMod from "../src/render.js";
import { resolveTheme } from "../src/theme.js";
import { extractImportSpecifiers, runAllChecks } from "../scripts/check.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.resolve(__dirname, "../src");
const CLI_ENTRY = path.join(SRC_DIR, "index.js");

function makeTempDir() {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, "agy-deck-hotpath."));
}

function makeIsolatedEnv(tmpDir, extra = {}) {
  const env = { ...process.env };
  delete env.NO_COLOR;
  for (const prefix of ["AGY_DECK_", "AGY_SOLBAR_"]) {
    for (const suffix of [
      "NO_COLOR",
      "COLOR_LEVEL",
      "THEME",
      "LANG",
      "ASCII",
      "COMPACT",
      "HIDE",
      "SHOW",
      "CONFIG",
      "STATE",
      "STATE_DIR",
      "YOLO",
    ]) {
      delete env[`${prefix}${suffix}`];
    }
  }
  env.XDG_CONFIG_HOME = path.join(tmpDir, "xdg-config");
  env.XDG_CACHE_HOME = path.join(tmpDir, "xdg-cache");
  return { ...env, ...extra };
}

test("visibleWidth zero-alloc CSI skip handles ASCII, CJK, emoji, combining marks, SGR, and malformed ESC", () => {
  // Plain ASCII & empty
  assert.equal(visibleWidth(""), 0);
  assert.equal(visibleWidth("hello world"), 11);
  assert.equal(visibleWidth("Context 58% | 128 tok/s"), 23);

  // CJK double-width characters & mixed strings
  assert.equal(visibleWidth("上下文"), 6);
  assert.equal(visibleWidth("上下文 58%"), 10);
  assert.equal(visibleWidth("会话 1小时22分"), 14);
  assert.equal(visibleWidth("中文日本語한국어"), 16);

  // Emoji & variation selectors / ZWJ
  assert.equal(visibleWidth("🚀"), 2);
  assert.equal(visibleWidth("🚀🔥"), 4);
  assert.equal(visibleWidth("🚀a"), 3);
  assert.equal(visibleWidth("\u26a0\ufe0f"), 1); // ⚠️ (U+26A0 width 1 + U+FE0F zero-width)
  assert.equal(visibleWidth("\u200d\ufe0f"), 0);

  // Combining marks count as zero width
  assert.equal(visibleWidth("e\u0301"), 1);
  assert.equal(visibleWidth("cafe\u0301"), 4);
  assert.equal(visibleWidth("a\u0300\u0301b"), 2);

  // Multi-code truecolor & 256-color SGR sequences are skipped without altering visible width
  const truecolorMixed =
    "\x1b[1;38;2;0;200;83m上下文\x1b[0m \x1b[38;2;205;216;212;48;2;0;43;54m58%\x1b[0m";
  assert.equal(visibleWidth(truecolorMixed), 10);
  assert.equal(visibleWidth(style("Gemini Neon", { color: "#4ea8ff", isBold: true, colorLevel: "truecolor" })), 11);

  const ansi256 = "\x1b[1;2;38;5;196;48;5;235m警告!\x1b[0m";
  assert.equal(visibleWidth(ansi256), 5);
  assert.equal(visibleWidth(style("🚀 256", { color: "#00c853", colorLevel: "256" })), 6);

  // Empty SGR reset \x1b[m
  assert.equal(visibleWidth("\x1b[mabc\x1b[0m"), 3);

  // Malformed / unterminated / non-SGR ESC sequences never loop or throw and match stripAnsi width
  assert.equal(visibleWidth("\x1b"), 1);
  assert.equal(visibleWidth("a\x1b"), 2);
  assert.equal(visibleWidth("\x1b["), 2);
  assert.equal(visibleWidth("\x1b[38;2;0"), 8); // unterminated CSI
  assert.equal(visibleWidth("\x1b[38;2;0;200;83"), 15);
  assert.equal(visibleWidth("\x1b[2Jabc"), 7); // non-'m' CSI terminator
  assert.equal(visibleWidth("\x1b[31xhello"), 10); // unexpected byte mid-CSI
  assert.equal(visibleWidth("\x1b[38;2;0;200;83m\x1b[38;2;"), 7); // valid SGR followed by truncated CSI
});

test("resolveColorLevel handles noColor, mono theme, explicit levels, aliases, and auto env detection", () => {
  const darkTheme = resolveTheme("solarized-dark");
  const monoTheme = resolveTheme("mono");

  // noColor & mono theme always resolve to "none" regardless of explicit level or env
  assert.equal(
    resolveColorLevel({ noColor: true, colorLevel: "truecolor" }, darkTheme, { COLORTERM: "truecolor" }),
    "none"
  );
  assert.equal(
    resolveColorLevel({ noColor: false, colorLevel: "truecolor" }, monoTheme, { COLORTERM: "truecolor" }),
    "none"
  );

  // Explicit levels (including aliases) override env detection
  assert.equal(
    resolveColorLevel({ colorLevel: "256" }, darkTheme, { COLORTERM: "truecolor" }),
    "256"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "ansi256" }, darkTheme, { COLORTERM: "truecolor" }),
    "256"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "truecolor" }, darkTheme, { TERM: "dumb", NO_COLOR: "1" }),
    "truecolor"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "24bit" }, darkTheme, { TERM_PROGRAM: "Apple_Terminal" }),
    "truecolor"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "none" }, darkTheme, { COLORTERM: "truecolor" }),
    "none"
  );

  // Auto (or unset) falls back to env detection
  assert.equal(
    resolveColorLevel({ colorLevel: "auto" }, darkTheme, { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }),
    "256"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "auto" }, darkTheme, { TERM: "xterm-256color" }),
    "256"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "auto" }, darkTheme, { TERM: "xterm-256color", COLORTERM: "truecolor" }),
    "truecolor"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "auto" }, darkTheme, { NO_COLOR: "1", COLORTERM: "truecolor" }),
    "none"
  );
  assert.equal(
    resolveColorLevel({ colorLevel: "auto" }, darkTheme, { TERM: "dumb" }),
    "none"
  );
  assert.equal(
    resolveColorLevel({}, darkTheme, { TERM_PROGRAM: "ghostty" }),
    "truecolor"
  );
});

test("src/render.js re-exports every pure formatter identically to src/format.js", () => {
  const expectedFormatters = [
    "formatTokens",
    "formatSignedTokens",
    "formatQuotaPct",
    "formatTps",
    "formatDuration",
    "formatCountdown",
    "formatEtaCountdown",
    "formatSessionDuration",
    "formatTurnDuration",
    "formatWallClock",
    "formatCacheTtl",
    "formatEffortLabel",
  ];

  for (const name of expectedFormatters) {
    assert.equal(typeof formatMod[name], "function", `format.js missing ${name}`);
    assert.equal(typeof renderMod[name], "function", `render.js missing re-export ${name}`);
    assert.strictEqual(
      renderMod[name],
      formatMod[name],
      `render.js.${name} must be the exact same function reference as format.js.${name}`
    );
  }
});

test("src/live.js uses resolveColorLevel and keeps live watch state read-only on disk", () => {
  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    const repoDir = path.join(tmpDir, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    const savedAtMs = Date.parse("2026-12-30T11:00:00Z");
    const initialState = {
      version: 1,
      quotaHistory: {
        "gemini-5h": [{ ts: savedAtMs, usedPct: 10 }],
      },
      conversations: {
        "conv-live": {
          cwd: repoDir,
          updatedAt: savedAtMs,
          transcriptCache: {
            path: path.join(tmpDir, "missing-transcript.jsonl"),
            parsed: {
              cacheHitPct: 95,
              lastCacheActivityMs: savedAtMs,
            },
          },
          lastSnapshot: {
            savedAtMs,
            conversation_id: "conv-live",
            cwd: repoDir,
            model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
            agent_state: "idle",
            cycle_mode: "auto",
            context_window: {
              context_window_size: 400_000,
              used_percentage: 25,
              current_usage: { input_tokens: 10_000, cache_read_input_tokens: 90_000 },
            },
            quota: {
              "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 7200 },
            },
          },
        },
      },
      modelCeilings: {},
      lastContext: null,
    };
    const serialized = JSON.stringify(initialState);
    fs.writeFileSync(statePath, serialized, "utf8");

    // 256-color alias normalization via resolveColorLevel
    const ttl256 = resolveCacheTtlStatus({
      statePath,
      cwd: repoDir,
      env: { COLORTERM: "truecolor" },
      config: { lang: "en", theme: "solarized-dark", colorLevel: "ansi256", cacheTtlSeconds: 300 },
      nowMs: savedAtMs + 60_000,
    });
    assert.equal(ttl256.found, true);
    assert.match(ttl256.formatted, /\x1b\[[0-9;]*38;5;\d+m/);
    assert.doesNotMatch(ttl256.formatted, /38;2;/);

    // Watch frame renders and never modifies state file on disk
    const frame = renderLiveWatchFrame({
      statePath,
      cwd: repoDir,
      env: {},
      nowMs: savedAtMs + 120_000,
      width: 120,
    });
    assert.match(stripAnsi(frame), /Gemini Neon/);
    assert.equal(fs.readFileSync(statePath, "utf8"), serialized);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("src/index.js static import hygiene keeps non-hot-path modules out of the stdin path", () => {
  const indexSrc = fs.readFileSync(CLI_ENTRY, "utf8");
  const staticImports = [...indexSrc.matchAll(/^\s*import\b[^;\n]*?\bfrom\s+["']([^"']+)["']/gm)].map(
    (m) => m[1]
  );

  // Must NOT statically import non-hot-path modules or heavy built-ins
  const forbidden = [
    "./setup.js",
    "./live.js",
    "./demo.js",
    "./commands.js",
    "node:readline",
    "node:readline/promises",
    "readline",
    "node:fs",
    "node:path",
  ];
  for (const mod of forbidden) {
    assert.ok(
      !staticImports.includes(mod),
      `src/index.js must not statically import ${mod} (found: ${staticImports.join(", ")})`
    );
  }

  // Must ONLY statically import the 5 hot-path modules (parse-core avoids demo.js)
  assert.deepEqual(staticImports.slice().sort(), [
    "./ansi.js",
    "./config.js",
    "./parse-core.js",
    "./render.js",
    "./theme.js",
  ]);

  // Verify the ENTIRE transitive static ESM import/export graph from src/index.js
  // (including multi-line imports) excludes demo.js, commands.js, setup.js, live.js, and readline.
  const visited = new Set();
  const stack = [CLI_ENTRY];
  while (stack.length > 0) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const content = fs.readFileSync(file, "utf8");
    const { staticSpecifiers } = extractImportSpecifiers(content);
    for (const spec of staticSpecifiers) {
      assert.ok(
        !spec.includes("readline"),
        `Hot-path transitive graph must not import ${spec} (from ${path.basename(file)})`
      );
      if (spec.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), spec);
        if (!visited.has(resolved)) stack.push(resolved);
      }
    }
  }
  const reachableFiles = [...visited].map((p) => path.basename(p)).sort();
  for (const coldFile of [
    "demo.js",
    "commands.js",
    "setup.js",
    "live.js",
    "parse.js",
    "stats.js",
    "stats-args.js",
    "stats-core.js",
    "stats-render.js",
    "stats-tui.js",
  ]) {
    assert.ok(
      !reachableFiles.includes(coldFile),
      `Cold module ${coldFile} must not be statically reachable from src/index.js (got: ${reachableFiles.join(", ")})`
    );
  }

  // Must dynamically import ./commands.js on demand
  assert.match(indexSrc, /await\s+import\(\s*["']\.\/commands\.js["']\s*\)/);

  // src/commands.js should lazy-load heavy subcommand engines (setup, demo, live, parse-core, render, stats-*)
  const commandsSrc = fs.readFileSync(path.join(SRC_DIR, "commands.js"), "utf8");
  const { staticSpecifiers: commandsStaticImports } = extractImportSpecifiers(commandsSrc);
  for (const lazyMod of ["./setup.js", "./demo.js", "./live.js", "./parse-core.js", "./render.js", "./stats.js"]) {
    assert.ok(
      !commandsStaticImports.includes(lazyMod),
      `commands.js should lazy-import ${lazyMod}`
    );
  }
  assert.ok(
    !commandsStaticImports.some((m) => m.includes("readline")),
    "commands.js must not statically import readline"
  );
  assert.match(commandsSrc, /await\s+import\(\s*["']\.\/setup\.js["']\s*\)/);

  // src/hook.js static local imports stay strictly confined to pure L0 ./stats-args.js
  const hookSrc = fs.readFileSync(path.join(SRC_DIR, "hook.js"), "utf8");
  const { staticSpecifiers: hookStaticImports } = extractImportSpecifiers(hookSrc);
  const hookLocalStatic = hookStaticImports.filter((s) => s.startsWith("./"));
  assert.deepEqual(hookLocalStatic, ["./stats-args.js"]);
});

test("end-to-end CLI smoke tests cover stdin hot path and lazy-loaded subcommands", () => {
  const tmpDir = makeTempDir();
  try {
    const env = makeIsolatedEnv(tmpDir);

    // 1. stdin hot path with valid JSON payload (explicit dangerously_skip_permissions: false for determinism)
    const payload = JSON.stringify({
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      cycle_mode: "auto",
      dangerously_skip_permissions: false,
      context_window: {
        context_window_size: 400_000,
        used_percentage: 58,
        current_usage: { input_tokens: 2300, cache_read_input_tokens: 228700 },
      },
      quota: {
        "gemini-5h": { remaining_fraction: 0.91, reset_in_seconds: 12_000 },
      },
      terminal_width: 120,
    });
    const stdinOut = execFileSync(process.execPath, [CLI_ENTRY, "--en"], {
      input: payload,
      encoding: "utf8",
      env,
    });
    const stdinPlain = stripAnsi(stdinOut);
    assert.match(stdinPlain, /auto mode on/);
    assert.match(stdinPlain, /Context .* 58%/);
    assert.match(stdinPlain, /Gemini Neon \(XHigh\)/);
    assert.match(stdinPlain, /Gemini 5h .* 9%/);

    // 1b. stdin hot path with --yolo and --width overrides
    const yoloStdinOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "--en", "--yolo", "--width=120"], {
        input: payload,
        encoding: "utf8",
        env,
      })
    );
    assert.match(yoloStdinOut, /bypass permissions on/);

    // 2. stdin hot path with --no-color and malformed JSON fails open cleanly
    const badJsonOut = execFileSync(process.execPath, [CLI_ENTRY, "--no-color"], {
      input: "{not valid json",
      encoding: "utf8",
      env: { ...env, AGY_DECK_YOLO: "0" },
    });
    assert.equal(badJsonOut, stripAnsi(badJsonOut));
    assert.equal(badJsonOut.trim(), "Antigravity");

    // 3. --help & -h
    const helpOut = execFileSync(process.execPath, [CLI_ENTRY, "--help"], {
      encoding: "utf8",
      env,
    });
    assert.match(helpOut, /Usage: agy-deck \[command\] \[flags\]/);
    assert.match(helpOut, /render --demo/);
    assert.match(helpOut, /doctor/);
    const shortHelpOut = execFileSync(process.execPath, [CLI_ENTRY, "-h"], {
      encoding: "utf8",
      env,
    });
    assert.equal(shortHelpOut, helpOut);

    // 4. config subcommand outputs valid merged JSON without internal metadata
    const cfgOut = execFileSync(process.execPath, [CLI_ENTRY, "config", "--theme=nord", "--en"], {
      encoding: "utf8",
      env,
    });
    const parsedCfg = JSON.parse(cfgOut);
    assert.equal(parsedCfg.theme, "nord");
    assert.equal(parsedCfg.lang, "en");
    assert.equal("configPath" in parsedCfg, false);
    assert.equal("configLoaded" in parsedCfg, false);

    // 5. styles subcommand
    const stylesOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "styles", "--en", "--no-color"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(stylesOut, /Pacing States/);
    assert.match(stylesOut, /Built-in Bar Styles/);
    assert.match(stylesOut, /gauge/);
    assert.match(stylesOut, /--ascii/);

    // 6. doctor subcommand
    const doctorOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "doctor", "--no-color", "--width=120"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(doctorOut, /agy-deck doctor/);
    assert.match(doctorOut, /render\s+ok \(\d+\.\dms\)/);
    assert.match(doctorOut, /color=none/);

    // 7. render --demo and standalone --demo
    const demoOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "render", "--demo=claude", "--en", "--width=140"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(demoOut, /Claude Opus 5\.5 \(High\)/);
    const shortDemoOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "--demo=fresh", "--no-color", "--width=140"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(shortDemoOut, /新会话 · 0轮对话/);

    // 8. init --dry-run uses isolated temp settings path (lazy-imports setup.js cleanly)
    const tmpSettings = path.join(tmpDir, "settings.json");
    const initDryOut = execFileSync(
      process.execPath,
      [CLI_ENTRY, "init", "--dry-run", "--global", "--en", `--settings=${tmpSettings}`],
      { encoding: "utf8", env }
    );
    assert.match(initDryOut, /Proposed statusLine/);
    assert.match(initDryOut, /"command": "agy-deck"/);
    assert.equal(fs.existsSync(tmpSettings), false);

    // 9. cache-ttl --json and watch --once with isolated empty state
    const ttlOut = execFileSync(process.execPath, [CLI_ENTRY, "cache-ttl", "--json"], {
      encoding: "utf8",
      env,
    });
    const ttlJson = JSON.parse(ttlOut);
    assert.equal(ttlJson.found, false);
    assert.equal(ttlJson.status, "unknown");

    const watchOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "watch", "--once", "--en"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(watchOut, /Waiting for agy session/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scripts/check.js passes on this repo and catches hygiene, layering, manifest, and hot-path violations", () => {
  const realRes = runAllChecks();
  assert.equal(realRes.ok, true, `Expected clean repo check, got:\n${realRes.errors.join("\n")}`);
  assert.ok(realRes.stats.srcModules >= 17);

  // Synthetic broken repo fixture verifying every guardrail actually triggers
  const tmpDir = makeTempDir();
  try {
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      `${JSON.stringify({
        name: "fixture",
        version: "1.0.0",
        type: "module",
        dependencies: { leftpad: "1.0.0" },
        files: ["src/"],
      }, null, 2)}\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(tmpDir, "plugin.json"),
      `${JSON.stringify({ name: "fixture", version: "2.0.0" }, null, 2)}\n`,
      "utf8"
    );
    // Upward layer violation (L0 ansi.js -> L1 config.js) + bare builtin + hasOwnProperty + CRLF
    fs.writeFileSync(
      path.join(tmpDir, "src/ansi.js"),
      'import fs from "fs";\r\nimport "./config.js";\r\nexport const x = ({}).hasOwnProperty("a");\r\n',
      "utf8"
    );
    fs.writeFileSync(path.join(tmpDir, "src/config.js"), "export const cfg = 1;\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "src/demo.js"), "export const d = 1;\n", "utf8");
    // Missing shebang + hot-path cold module leak (index.js -> demo.js) + root AGENTS.md + broken hook.js static import
    fs.writeFileSync(
      path.join(tmpDir, "src/index.js"),
      'import "./demo.js";\nconsole.log("ok");\n',
      "utf8"
    );
    fs.writeFileSync(path.join(tmpDir, "src/hook.js"), 'import "./config.js";\n', "utf8");
    fs.writeFileSync(path.join(tmpDir, "AGENTS.md"), "# forbidden root rule\n", "utf8");
    fs.writeFileSync(
      path.join(tmpDir, "hooks.json"),
      `${JSON.stringify({ bad: { FakeEvent: [{ type: "command", command: "node ./src/missing.js" }] } }, null, 2)}\n`,
      "utf8"
    );

    const bad = runAllChecks({ rootDir: tmpDir });
    assert.equal(bad.ok, false);
    const joined = bad.errors.join("\n");
    assert.match(joined, /\[manifest\] version mismatch/);
    assert.match(joined, /\[zero-deps\]/);
    assert.match(joined, /\[hygiene\] src\/ansi\.js: contains CRLF/);
    assert.match(joined, /\[imports\] src\/ansi\.js: non-relative import "fs"/);
    assert.match(joined, /\[safety\] src\/ansi\.js: use Object\.hasOwn/);
    assert.match(joined, /\[layers\] src\/ansi\.js \(L0\) must not statically import src\/config\.js \(L1\)/);
    assert.match(joined, /\[shebang\] src\/index\.js/);
    assert.match(joined, /\[hot-path\] src\/index\.js transitively statically imports cold module src\/demo\.js/);
    assert.match(joined, /\[hot-path\] src\/hook\.js must not statically import src\/config\.js/);
    assert.match(joined, /\[plugin\] root AGENTS\.md triggers/);
    assert.match(joined, /\[manifest\] hooks\.json unknown event "FakeEvent"/);
    assert.match(joined, /\[manifest\] hooks\.json command script missing: "\.\/src\/missing\.js"/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
