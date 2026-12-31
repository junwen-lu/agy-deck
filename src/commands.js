import fs from "node:fs";
import path from "node:path";
import { normalizeColorLevel, resolveColorLevel, style, visibleWidth } from "./ansi.js";
import { loadConfig, VALID_BAR_STYLES, writeConfigSetting } from "./config.js";
import { parseStatsArgs } from "./stats-args.js";
import { listThemeNames, resolveTheme } from "./theme.js";

const GLOBAL_VALUE_FLAGS = new Set([
  "--config",
  "--settings",
  "--theme",
  "--bar-style",
  "--color-level",
  "--width",
  "--quota-mode",
]);

function readNextFlagVal(args, index, inlineVal) {
  if (inlineVal !== null) return { val: inlineVal, nextIndex: index };
  const next = args[index + 1];
  if (next && !next.startsWith("-")) return { val: next, nextIndex: index + 1 };
  return { val: null, nextIndex: index };
}

function parseCommandFlags(args, cmd) {
  const overrides = {};
  const flags = {
    demoVariant: null,
    width: null,
    yolo: false,
    json: false,
    once: false,
    cacheOnly: false,
    dryRun: false,
    unset: false,
    reset: false,
    yes: false,
    stack: false,
    globalBin: false,
    configPath: null,
    settingsPath: null,
    customCommand: null,
    padding: null,
    cwd: null,
    intervalSec: 30,
  };

  const isStatsCmd = cmd === "stats";

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineVal = eq > 0 ? arg.slice(eq + 1) : null;

    if (arg === "--demo") {
      flags.demoVariant = "default";
    } else if (flag === "--demo") {
      flags.demoVariant = inlineVal || "default";
    } else if (arg === "--compact") {
      overrides.compact = true;
    } else if (arg === "--ascii") {
      overrides.ascii = true;
    } else if (arg === "--no-color") {
      overrides.noColor = true;
    } else if (flag === "--color-level") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      const cl = normalizeColorLevel(r.val);
      if (cl) overrides.colorLevel = cl;
    } else if (arg === "--en") {
      overrides.lang = "en";
    } else if (arg === "--zh") {
      overrides.lang = "zh";
    } else if (arg === "--workspace") {
      overrides.fields = { ...(overrides.fields || {}), workspace: true, agentStatus: true };
    } else if (arg === "--no-model") {
      overrides.fields = { ...(overrides.fields || {}), model: false };
    } else if (!isStatsCmd && arg === "--model") {
      // Statusline boolean toggle; for `stats`, `--model <query>` is parsed by parseStatsArgs
      overrides.fields = { ...(overrides.fields || {}), model: true };
    } else if (arg === "--yolo") {
      flags.yolo = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--once") {
      flags.once = true;
    } else if (arg === "--cache-only") {
      flags.cacheOnly = true;
    } else if (arg === "--dry-run") {
      flags.dryRun = true;
    } else if (arg === "--unset") {
      flags.unset = true;
    } else if (arg === "--reset") {
      flags.reset = true;
    } else if (arg === "--yes" || arg === "-y") {
      flags.yes = true;
    } else if (arg === "--stack") {
      flags.stack = true;
    } else if (arg === "--global") {
      flags.globalBin = true;
    } else if (flag === "--config") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) flags.configPath = r.val;
    } else if (flag === "--settings") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) flags.settingsPath = r.val;
    } else if (flag === "--command") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) flags.customCommand = r.val;
    } else if (flag === "--padding") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      const p = Number.parseInt(r.val || "", 10);
      if (Number.isFinite(p) && p >= 0 && p <= 10) flags.padding = p;
    } else if (flag === "--cwd") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) flags.cwd = r.val;
    } else if (flag === "--interval") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      const iv = Number.parseFloat(r.val || "");
      if (Number.isFinite(iv) && iv >= 1 && iv <= 3600) flags.intervalSec = iv;
    } else if (flag === "--theme") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) overrides.theme = r.val;
    } else if (flag === "--bar-style") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) overrides.barStyle = r.val;
    } else if (flag === "--width") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      const w = Number.parseInt(r.val || "", 10);
      if (Number.isFinite(w) && w > 20) flags.width = w;
    } else if (flag === "--quota-mode") {
      const r = readNextFlagVal(args, i, inlineVal);
      i = r.nextIndex;
      if (r.val) overrides.quotaMode = r.val;
    }
  }
  return { flags, overrides };
}

function extractPositionals(args, extraValueFlags = null) {
  const positionals = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (GLOBAL_VALUE_FLAGS.has(a) || extraValueFlags?.has(a)) {
      if (args[i + 1] && !args[i + 1].startsWith("-")) i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    positionals.push(a);
  }
  return positionals;
}

function checkStateWritable(statePath) {
  try {
    const dir = path.dirname(statePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function printHelp() {
  console.log("Usage: agy-deck [command] [flags]");
  console.log("");
  console.log("Commands:");
  console.log("  (stdin)                 Render statusline from Antigravity JSON payload");
  console.log("  init                    Interactively wire agy-deck into agy settings.json");
  console.log("  uninstall               Remove statusLine from agy settings.json (with backup)");
  console.log("  render --demo[=variant] Preview demo (default | fresh | chill | crit | claude)");
  console.log("  cache-ttl               Print live prompt-cache expiry status (--cwd, --json)");
  console.log("  watch                   Auto-refreshing live status panel (--interval=30, --cwd, --cache-only, --once)");
  console.log("  stats [view] [range]    Local token, cache-savings & cost analytics (today|daily|weekly|monthly|models|projects|sessions; 7d|30d|all; -i TUI)");
  console.log("  hook [mode]             Show or switch PreInvocation slash hook mode (auto | inline | inject | passthrough)");
  console.log("  themes                  Preview all built-in themes");
  console.log("  styles                  Preview pacing states and all 8 built-in bar styles");
  console.log("  set <key> <value>       Persist a setting into config.json (--dry-run, --reset)");
  console.log("  unset <key>             Remove a setting override from config.json");
  console.log("  config                  Print effective merged JSON configuration");
  console.log("  doctor                  Check runtime, config, state cache, and latency");
  console.log("");
  console.log("Flags:");
  console.log("  --theme=<name>          solarized-dark | solarized-light | nord | catppuccin | tokyo-night | dracula | gruvbox | one-dark | mono");
  console.log("  --bar-style=<name>      gauge | shade | square | parallelogram | line | capsule | block | dot");
  console.log("  --config=<path>         Override config.json path (for render / set / unset / config / doctor)");
  console.log("  --compact               Hide secondary detail fields");
  console.log("  --model / --no-model    Show or hide model name on row 1 (or filter model in stats)");
  console.log("  --yolo                  Simulate YOLO (--dangerously-skip-permissions) badge");
  console.log("  --dry-run / --yes       Preview or confirm changes without prompt (init / uninstall)");
  console.log("  --stack / --global      Keep built-in top bar / use global `agy-deck` command (init)");
  console.log("  --settings=<path>       Override target agy settings.json path (init / uninstall)");
  console.log("  --command=<cmd>         Use a custom statusLine command (init)");
  console.log("  --cwd=<dir>             Match a specific workspace session (for cache-ttl / watch)");
  console.log("  --interval=<sec>        Refresh interval in seconds for watch (default 30)");
  console.log("  --cache-only / --once   Show only cache-ttl line or render one frame in watch");
  console.log("  --json                  Output JSON (for cache-ttl / stats)");
  console.log("  --csv                   Output CSV (for stats)");
  console.log("  --days=<n> / --all      Date window for stats (--since=YYYY-MM-DD, --until=YYYY-MM-DD, --today, or shorthand 7d/30d/all)");
  console.log("  -i / --tui              Launch interactive keyboard-driven stats dashboard");
  console.log("  --source=<src>          Transcript source for stats (cli | app | ide | all)");
  console.log("  --project=<q>           Filter stats by workspace/project name (--model=<q>, --limit=<n>, --no-cache)");
  console.log("  --workspace             Include directory, git branch, and agent status");
  console.log("  --en / --zh             Switch labels between English and Chinese");
  console.log("  --ascii                 Use pure ASCII symbols (fallback for limited fonts)");
  console.log("  --color-level=<level>   auto | truecolor | 256 | none");
  console.log("  --width=<cols>          Simulate terminal width");
  console.log("  --no-color              Disable ANSI escape codes");
}

export async function runDoctor({ config, theme, demoVariant = null, width = null }) {
  const [{ samplePayload }, { parsePayload }, { renderStatusline }, { getStateFilePath, loadState }] =
    await Promise.all([
      import("./demo.js"),
      import("./parse-core.js"),
      import("./render.js"),
      import("./state.js"),
    ]);

  const statePath = getStateFilePath();
  const stateWritable = checkStateWritable(statePath);
  const savedState = loadState(statePath);
  const sample = samplePayload(demoVariant || "default");
  if (width) sample.terminal_width = width;

  const start = performance.now();
  const vm = parsePayload(sample, { config, persistState: false });
  const output = renderStatusline(vm, { config, theme });
  const elapsed = (performance.now() - start).toFixed(1);

  const effectiveColor = resolveColorLevel(config, theme, process.env);

  console.log("agy-deck doctor");
  console.log(`  node     ${process.version} (${process.execPath})`);
  console.log(`  platform ${process.platform}/${process.arch}`);
  console.log(
    `  theme    ${theme.name}${config.noColor ? " (no-color)" : ""} · color=${effectiveColor}${config.ascii ? " · ascii" : ""}`
  );
  console.log(`  bar      style=${config.barStyle} · width=${config.barWidth} · lang=${config.lang}`);
  console.log(`  hook     mode=${config.hookMode}`);
  console.log(`  config   ${config.configPath} (${config.configLoaded ? "loaded" : "default"})`);
  console.log(`  state    ${statePath} (${stateWritable ? "writable" : "read-only"})`);
  if (savedState.lastContext) {
    const lc = savedState.lastContext;
    const pctDisplay =
      typeof lc.used_percentage === "number" && Number.isFinite(lc.used_percentage)
        ? `${Number(lc.used_percentage.toFixed(1))}%`
        : "?%";
    console.log(
      `  context  raw=${lc.context_window_size ?? "?"} used_pct=${pctDisplay} ceiling=${lc.inferred_compact_ceiling ?? "?"}`
    );
  }
  console.log(`  render   ok (${elapsed}ms)`);
  console.log("");
  console.log(output);
}

export function runSet({ cmd, args, config, flags }) {
  const positionals = extractPositionals(args);

  const isUnset = cmd === "unset" || flags.unset;
  if (!flags.reset && positionals.length === 0) {
    const isEn = config.lang === "en";
    console.log(
      isEn
        ? "Usage: agy-deck set <key> <value> [--dry-run] [--config=<path>]"
        : "用法: agy-deck set <key> <value> [--dry-run] [--config=<path>]"
    );
    console.log(
      isEn
        ? "       agy-deck unset <key> | agy-deck set --reset"
        : "      agy-deck unset <key> | agy-deck set --reset"
    );
    console.log("");
    console.log(isEn ? "Examples:" : "示例:");
    console.log("  agy-deck set theme dracula");
    console.log("  agy-deck set bar-style shade");
    console.log("  agy-deck set bar-width 10");
    console.log("  agy-deck set lang en");
    console.log("  agy-deck set workspace true");
    console.log("  agy-deck unset bar-style");
    return;
  }

  const [keyArg, valArg] = positionals;
  const res = writeConfigSetting({
    configPath: flags.configPath,
    key: keyArg,
    value: valArg,
    unset: isUnset,
    reset: flags.reset,
    dryRun: flags.dryRun,
  });
  if (!res.ok) {
    process.stderr.write(`agy-deck ${cmd}: ${res.error}\n`);
    process.exitCode = 1;
    return;
  }
  const isEn = config.lang === "en";
  if (res.reset) {
    if (res.dryRun) {
      console.log(
        isEn
          ? `[dry-run] Would remove ${res.configPath} (${res.existed ? "exists" : "already default"}).`
          : `[dry-run] 将删除配置文件 ${res.configPath}（${res.existed ? "当前存在" : "已是默认状态"}）。`
      );
    } else {
      console.log(
        isEn
          ? `Reset configuration (${res.existed ? `removed ${res.configPath}` : "already using defaults"}).`
          : `已重置为默认配置（${res.existed ? `已删除 ${res.configPath}` : "原本已是默认状态"}）。`
      );
    }
    return;
  }
  if (res.dryRun) {
    console.log(
      isEn
        ? `[dry-run] ${res.unset ? `Unset ${res.keyPath}` : `Set ${res.keyPath} = ${JSON.stringify(res.value)}`} -> ${res.configPath}`
        : `[dry-run] ${res.unset ? `移除 ${res.keyPath}` : `设置 ${res.keyPath} = ${JSON.stringify(res.value)}`} -> ${res.configPath}`
    );
    console.log(JSON.stringify(res.config, null, 2));
    return;
  }
  console.log(
    isEn
      ? `${res.unset ? `Unset ${res.keyPath}` : `Updated ${res.keyPath} = ${JSON.stringify(res.value)}`} in ${res.configPath}`
      : `已${res.unset ? `移除 ${res.keyPath}` : `设置 ${res.keyPath} = ${JSON.stringify(res.value)}`} -> ${res.configPath}`
  );
}

export async function runStyles({ config, theme }) {
  const { BAR_STYLES, renderBar } = await import("./render.js");
  const isEn = config.lang === "en";
  const effectiveColor = resolveColorLevel(config, theme, process.env);
  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel: effectiveColor });
  const w = config.barWidth;
  const gaugeGlyphs = { ...BAR_STYLES.gauge, trackBg: theme.barTrackBg };

  console.log(
    paint(
      isEn
        ? `Pacing States (theme: ${theme.name}, width: ${w})`
        : `三色时间进度语义（主题: ${theme.name}，格数: ${w}）`,
      { color: theme.modelGemini ?? theme.accent, isBold: true }
    )
  );
  const padRight = (text, cols) => {
    const wCol = visibleWidth(text);
    return wCol >= cols ? text : `${text}${" ".repeat(cols - wCol)}`;
  };
  const pacingRows = [
    {
      label: isEn ? "Under pace" : "用得慢",
      pct: 13,
      color: theme.ok,
      expected: 50,
      note: isEn ? "green spent · dark-green headroom · gray future" : "亮绿已用 · 暗绿富余 · 深灰剩余",
    },
    {
      label: isEn ? "Near pace" : "接近匀速",
      pct: 75,
      color: theme.ok,
      expected: 87.5,
      note: isEn ? "nearly on linear pace · small headroom" : "接近周期匀速 · 留少量富余",
    },
    {
      label: isEn ? "Over pace" : "超速过线",
      pct: 74,
      color: theme.ok,
      expected: 50,
      note: isEn ? "red highlights consumption ahead of pace" : "超出匀速线的部分直接标红",
    },
    {
      label: isEn ? "Warning" : "高水位",
      pct: 89.5,
      color: theme.warn,
      expected: 87.5,
      note: isEn ? "high usage (>=75%) shifts to amber" : "高水位 (>=75%) 整体切琥珀黄",
    },
  ];
  for (const r of pacingRows) {
    const bar = renderBar(r.pct, w, r.color, theme.track, gaugeGlyphs, effectiveColor, {
      expectedPct: r.expected,
      elapsedColor: theme.paceTrack,
      overColor: theme.crit,
    });
    const pctText = paint(`${String(r.pct).padStart(4)}%`, {
      color: r.color === theme.warn ? theme.warn : theme.text,
      isBold: r.color === theme.warn,
    });
    console.log(
      `  ${paint(padRight(r.label, isEn ? 11 : 9), { color: theme.label })} ${bar}  ${pctText}  ${paint(r.note, { color: theme.secondary ?? theme.label })}`
    );
  }

  console.log("");
  console.log(
    paint(
      isEn
        ? "Built-in Bar Styles (agy-deck set bar-style <name>)"
        : "内置进度条风格（agy-deck set bar-style <风格名>）",
      { color: theme.modelGemini ?? theme.accent, isBold: true }
    )
  );
  for (const name of VALID_BAR_STYLES) {
    const preset = BAR_STYLES[name];
    const glyphs = { ...preset, trackBg: theme.barTrackBg };
    const isDefault = name === "gauge";
    const isActive = name === config.barStyle;
    const under = renderBar(13, w, theme.ok, theme.track, glyphs, effectiveColor, {
      expectedPct: 50,
      elapsedColor: preset.elapsedMatchesFill ? theme.ok : theme.paceTrack,
      overColor: preset.mode === "gauge" ? theme.crit : theme.warn,
    });
    const over = renderBar(74, w, theme.ok, theme.track, glyphs, effectiveColor, {
      expectedPct: 50,
      elapsedColor: preset.elapsedMatchesFill ? theme.ok : theme.paceTrack,
      overColor: preset.mode === "gauge" ? theme.crit : theme.warn,
    });
    const tag = isActive
      ? isEn
        ? " (active)"
        : " (当前)"
      : isDefault
        ? isEn
          ? " (default)"
          : " (默认)"
        : "";
    const nameCol = padRight(`${name}${tag}`, 22);
    console.log(
      `  ${paint(nameCol, { color: isActive ? theme.text : theme.label, isBold: isActive })}  ${under}  13%   ${over}  74%`
    );
  }
  const asciiGlyphs = { mode: "glyph", filled: "#", elapsed: "=", empty: "-", left: "[", right: "]" };
  const asciiUnder = renderBar(13, w, theme.ok, theme.track, asciiGlyphs, effectiveColor, {
    expectedPct: 50,
    elapsedColor: theme.paceTrack,
    overColor: theme.warn,
  });
  const asciiOver = renderBar(74, w, theme.ok, theme.track, asciiGlyphs, effectiveColor, {
    expectedPct: 50,
    elapsedColor: theme.paceTrack,
    overColor: theme.warn,
  });
  console.log(
    `  ${paint(padRight("--ascii", 22), { color: theme.label })}  ${asciiUnder}  13%   ${asciiOver}  74%`
  );
}

export async function runThemes({ config, demoVariant = null, width = null }) {
  const [{ samplePayload }, { parsePayload }, { renderStatusline }] = await Promise.all([
    import("./demo.js"),
    import("./parse-core.js"),
    import("./render.js"),
  ]);
  const sample = samplePayload(demoVariant || "default");
  if (width) sample.terminal_width = width;
  for (const name of listThemeNames()) {
    const t = resolveTheme(name);
    const tCfg = { ...config, theme: name, noColor: name === "mono" };
    const vm = parsePayload(sample, { config: tCfg, persistState: false });
    console.log(`[${name}]`);
    console.log(renderStatusline(vm, { config: tCfg, theme: t }));
    console.log("");
  }
}

export async function runCacheTtl({ config, theme, cwd = null, json = false }) {
  const { resolveCacheTtlStatus } = await import("./live.js");
  const info = resolveCacheTtlStatus({ cwd, config, theme });
  if (json) {
    const { formatted: _ignored, ...jsonOut } = info;
    console.log(JSON.stringify(jsonOut));
  } else if (info.formatted) {
    console.log(info.formatted);
  }
}

export async function runWatch({
  config,
  theme,
  cwd = null,
  width = null,
  cacheOnly = false,
  once = false,
  intervalSec = 30,
}) {
  const { renderLiveWatchFrame } = await import("./live.js");
  const draw = () => {
    const frame = renderLiveWatchFrame({ cwd, config, theme, width, cacheOnly });
    if (process.stdout.isTTY && !once) {
      process.stdout.write(`\x1b[2J\x1b[H${frame}\n`);
    } else {
      process.stdout.write(`${frame}\n`);
    }
  };

  draw();
  if (once) return;

  const timer = setInterval(draw, Math.round(intervalSec * 1000));
  const cleanup = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
}

export async function runDemo({ config, theme, demoVariant = "default", width = null, yolo = false }) {
  const [{ samplePayload }, { parsePayload }, { renderStatusline }] = await Promise.all([
    import("./demo.js"),
    import("./parse-core.js"),
    import("./render.js"),
  ]);
  const sample = samplePayload(demoVariant);
  if (width) sample.terminal_width = width;
  if (yolo) sample.dangerously_skip_permissions = true;
  const vm = parsePayload(sample, { config, persistState: false });
  console.log(renderStatusline(vm, { config, theme }));
}

export async function runCommand(args) {
  const cmd = args[0];
  if (cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }

  const { flags, overrides } = parseCommandFlags(args, cmd);
  const config = loadConfig({ configPath: flags.configPath, overrides });
  const theme = resolveTheme(config.theme, config.colors, config.noColor);

  if (cmd === "init") {
    const { getDefaultAgySettingsPath, runInitCli } = await import("./setup.js");
    const code = await runInitCli({
      settingsPath: flags.settingsPath || getDefaultAgySettingsPath(),
      globalBin: flags.globalBin,
      customCommand: flags.customCommand,
      stack: flags.stack,
      padding: flags.padding,
      dryRun: flags.dryRun,
      yes: flags.yes,
      lang: config.lang,
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (cmd === "uninstall") {
    const { getDefaultAgySettingsPath, runUninstallCli } = await import("./setup.js");
    const code = await runUninstallCli({
      settingsPath: flags.settingsPath || getDefaultAgySettingsPath(),
      dryRun: flags.dryRun,
      yes: flags.yes,
      lang: config.lang,
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (cmd === "doctor") {
    await runDoctor({ config, theme, demoVariant: flags.demoVariant, width: flags.width });
    return;
  }

  if (cmd === "config") {
    const printable = { ...config };
    delete printable.configPath;
    delete printable.configLoaded;
    console.log(JSON.stringify(printable, null, 2));
    return;
  }

  if (cmd === "set" || cmd === "unset") {
    runSet({ cmd, args, config, flags });
    return;
  }

  if (cmd === "styles") {
    await runStyles({ config, theme });
    return;
  }

  if (cmd === "themes") {
    await runThemes({ config, demoVariant: flags.demoVariant, width: flags.width });
    return;
  }

  if (cmd === "cache-ttl") {
    await runCacheTtl({ config, theme, cwd: flags.cwd, json: flags.json });
    return;
  }

  if (cmd === "watch") {
    await runWatch({
      config,
      theme,
      cwd: flags.cwd,
      width: flags.width,
      cacheOnly: flags.cacheOnly,
      once: flags.once,
      intervalSec: flags.intervalSec,
    });
    return;
  }

  if (cmd === "hook") {
    const positionals = extractPositionals(args);
    const isEn = config.lang === "en";
    if (positionals.length === 0) {
      console.log(
        isEn
          ? `hookMode: ${config.hookMode} (config: ${config.configPath})`
          : `当前 hookMode: ${config.hookMode}（配置文件: ${config.configPath}）`
      );
      console.log(
        isEn
          ? "Switch with: agy-deck hook auto | inline | inject | passthrough"
          : "切换方式: agy-deck hook auto | inline | inject | passthrough"
      );
      return;
    }
    const res = writeConfigSetting({
      configPath: flags.configPath,
      key: "hookMode",
      value: positionals[0],
      dryRun: flags.dryRun,
    });
    if (!res.ok) {
      process.stderr.write(`agy-deck hook: ${res.error}\n`);
      process.exitCode = 1;
      return;
    }
    console.log(
      isEn
        ? `${res.dryRun ? "[dry-run] " : ""}Updated hookMode = "${res.value}" in ${res.configPath}`
        : `${res.dryRun ? "[dry-run] " : ""}已切换 hookMode = "${res.value}" -> ${res.configPath}`
    );
    return;
  }

  if (cmd === "stats") {
    const parsed = parseStatsArgs(args.slice(1), {
      allowGlobalFlags: true,
      rejectInteractive: false,
      rejectDuplicateViewOrRange: false,
    });
    if (!parsed.ok) {
      process.stderr.write(`agy-deck stats: ${parsed.error}\n`);
      process.exitCode = 1;
      return;
    }

    const opts = parsed.opts;
    const statsConfig = opts.lang ? { ...config, lang: opts.lang } : config;

    if (opts.interactive && !opts.json && !opts.csv) {
      const [{ collectUsageStats }, { STATS_TUI_RANGES, createStatsTuiState, runStatsTui }] =
        await Promise.all([import("./stats-core.js"), import("./stats-tui.js")]);

      const initialState = createStatsTuiState({
        view: opts.view,
        days: opts.days,
        all: opts.all,
        since: opts.since,
        until: opts.until,
        source: opts.source,
        lang: statsConfig.lang,
      });
      const reportCache = new Map();
      const loadReport = (state, { forceRefresh = false } = {}) => {
        const rangeSpec =
          STATS_TUI_RANGES.find((r) => r.id === state.rangeId) || STATS_TUI_RANGES[0];
        const isToday = state.view === "today";
        const effectiveDays = isToday ? null : state.customDays ?? rangeSpec.days;
        const effectiveAll = isToday ? false : rangeSpec.all;
        const cacheKey = `${state.source}|${isToday ? "today" : state.rangeId}|${effectiveDays || ""}|${state.since || ""}|${state.until || ""}|${state.lang}`;
        if (forceRefresh) reportCache.clear();
        if (!forceRefresh && reportCache.has(cacheKey)) {
          const cached = reportCache.get(cacheKey);
          return { ...cached, meta: { ...cached.meta, view: state.view } };
        }
        const rep = collectUsageStats({
          view: state.view,
          days: effectiveDays,
          since: state.since,
          until: state.until,
          all: effectiveAll,
          source: state.source,
          brainDir: opts.brainDir,
          projectFilter: opts.projectFilter,
          modelFilter: opts.modelFilter,
          useCache: !forceRefresh && !opts.noCache,
          config: { ...statsConfig, lang: state.lang },
        });
        reportCache.set(cacheKey, rep);
        return rep;
      };

      await runStatsTui({
        initialState,
        loadReport,
        config: statsConfig,
        theme,
        limit: opts.limit,
        width: flags.width,
      });
      return;
    }

    const { collectUsageStats, formatStatsCsv } = await import("./stats-core.js");
    const report = collectUsageStats({
      view: opts.view,
      days: opts.days,
      since: opts.since,
      until: opts.until,
      all: opts.all,
      source: opts.source,
      brainDir: opts.brainDir,
      projectFilter: opts.projectFilter,
      modelFilter: opts.modelFilter,
      useCache: !opts.noCache,
      config: statsConfig,
    });
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (opts.csv) {
      const csvLimit = opts.limitExplicit ? opts.limit : null;
      process.stdout.write(formatStatsCsv(report, { limit: csvLimit }));
      return;
    }
    const { renderStatsTable } = await import("./stats-render.js");
    console.log(
      renderStatsTable(report, {
        config: statsConfig,
        theme,
        limit: opts.limit,
        width: flags.width,
      })
    );
    return;
  }

  if (flags.demoVariant) {
    await runDemo({
      config,
      theme,
      demoVariant: flags.demoVariant,
      width: flags.width,
      yolo: flags.yolo,
    });
  }
}
