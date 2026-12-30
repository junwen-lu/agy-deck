import fs from "node:fs";
import path from "node:path";
import { normalizeColorLevel, resolveColorLevel, style, visibleWidth } from "./ansi.js";
import { loadConfig, VALID_BAR_STYLES, writeConfigSetting } from "./config.js";
import { samplePayload } from "./demo.js";
import { renderLiveWatchFrame, resolveCacheTtlStatus } from "./live.js";
import { parsePayload } from "./parse-core.js";
import { BAR_STYLES, renderBar, renderStatusline } from "./render.js";
import { getStateFilePath, loadState } from "./state.js";
import { listThemeNames, resolveTheme } from "./theme.js";

function parseCommandFlags(args) {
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
    csv: false,
    all: false,
    today: false,
    noCache: false,
    days: null,
    since: null,
    until: null,
    source: "cli",
    brainDir: null,
    projectFilter: null,
    modelFilter: null,
    limit: 15,
    interactive: false,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--demo") {
      flags.demoVariant = "default";
    } else if (arg.startsWith("--demo=")) {
      flags.demoVariant = arg.slice("--demo=".length) || "default";
    } else if (arg === "--compact") {
      overrides.compact = true;
    } else if (arg === "--ascii") {
      overrides.ascii = true;
    } else if (arg === "--no-color") {
      overrides.noColor = true;
    } else if (arg.startsWith("--color-level=")) {
      const cl = normalizeColorLevel(arg.slice("--color-level=".length));
      if (cl) overrides.colorLevel = cl;
    } else if (arg === "--color-level" && args[i + 1]) {
      const cl = normalizeColorLevel(args[++i]);
      if (cl) overrides.colorLevel = cl;
    } else if (arg === "--en") {
      overrides.lang = "en";
    } else if (arg === "--zh") {
      overrides.lang = "zh";
    } else if (arg === "--workspace") {
      overrides.fields = { ...(overrides.fields || {}), workspace: true, agentStatus: true };
    } else if (arg === "--no-model") {
      overrides.fields = { ...(overrides.fields || {}), model: false };
    } else if (arg === "--model") {
      overrides.fields = { ...(overrides.fields || {}), model: true };
    } else if (arg.startsWith("--model=")) {
      flags.modelFilter = arg.slice("--model=".length);
    } else if (arg.startsWith("--model-filter=")) {
      flags.modelFilter = arg.slice("--model-filter=".length);
    } else if (arg === "--model-filter" && args[i + 1]) {
      flags.modelFilter = args[++i];
    } else if (arg === "--csv") {
      flags.csv = true;
    } else if (arg === "--all") {
      flags.all = true;
    } else if (arg === "--today") {
      flags.today = true;
    } else if (arg === "--no-cache") {
      flags.noCache = true;
    } else if (arg === "-i" || arg === "--interactive" || arg === "--tui") {
      flags.interactive = true;
    } else if (arg.startsWith("--days=")) {
      const d = Number.parseInt(arg.slice("--days=".length), 10);
      if (Number.isFinite(d) && d > 0) flags.days = d;
    } else if (arg === "--days" && args[i + 1]) {
      const d = Number.parseInt(args[++i], 10);
      if (Number.isFinite(d) && d > 0) flags.days = d;
    } else if (arg.startsWith("--since=")) {
      flags.since = arg.slice("--since=".length);
    } else if (arg === "--since" && args[i + 1]) {
      flags.since = args[++i];
    } else if (arg.startsWith("--until=")) {
      flags.until = arg.slice("--until=".length);
    } else if (arg === "--until" && args[i + 1]) {
      flags.until = args[++i];
    } else if (arg.startsWith("--source=")) {
      flags.source = arg.slice("--source=".length);
    } else if (arg === "--source" && args[i + 1]) {
      flags.source = args[++i];
    } else if (arg.startsWith("--brain-dir=")) {
      flags.brainDir = arg.slice("--brain-dir=".length);
    } else if (arg === "--brain-dir" && args[i + 1]) {
      flags.brainDir = args[++i];
    } else if (arg.startsWith("--project=")) {
      flags.projectFilter = arg.slice("--project=".length);
    } else if (arg === "--project" && args[i + 1]) {
      flags.projectFilter = args[++i];
    } else if (arg.startsWith("--limit=")) {
      const lim = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(lim) && lim > 0) flags.limit = lim;
    } else if (arg === "--limit" && args[i + 1]) {
      const lim = Number.parseInt(args[++i], 10);
      if (Number.isFinite(lim) && lim > 0) flags.limit = lim;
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
    } else if (arg.startsWith("--config=")) {
      flags.configPath = arg.slice("--config=".length);
    } else if (arg === "--config" && args[i + 1]) {
      flags.configPath = args[++i];
    } else if (arg.startsWith("--settings=")) {
      flags.settingsPath = arg.slice("--settings=".length);
    } else if (arg === "--settings" && args[i + 1]) {
      flags.settingsPath = args[++i];
    } else if (arg.startsWith("--command=")) {
      flags.customCommand = arg.slice("--command=".length);
    } else if (arg === "--command" && args[i + 1]) {
      flags.customCommand = args[++i];
    } else if (arg.startsWith("--padding=")) {
      const p = Number.parseInt(arg.slice("--padding=".length), 10);
      if (Number.isFinite(p) && p >= 0 && p <= 10) flags.padding = p;
    } else if (arg.startsWith("--cwd=")) {
      flags.cwd = arg.slice("--cwd=".length);
    } else if (arg === "--cwd" && args[i + 1]) {
      flags.cwd = args[++i];
    } else if (arg.startsWith("--interval=")) {
      const iv = Number.parseFloat(arg.slice("--interval=".length));
      if (Number.isFinite(iv) && iv >= 1 && iv <= 3600) flags.intervalSec = iv;
    } else if (arg === "--interval" && args[i + 1]) {
      const iv = Number.parseFloat(args[++i]);
      if (Number.isFinite(iv) && iv >= 1 && iv <= 3600) flags.intervalSec = iv;
    } else if (arg.startsWith("--theme=")) {
      overrides.theme = arg.slice("--theme=".length);
    } else if (arg === "--theme" && args[i + 1]) {
      overrides.theme = args[++i];
    } else if (arg.startsWith("--bar-style=")) {
      overrides.barStyle = arg.slice("--bar-style=".length);
    } else if (arg === "--bar-style" && args[i + 1]) {
      overrides.barStyle = args[++i];
    } else if (arg.startsWith("--width=")) {
      const w = Number.parseInt(arg.slice("--width=".length), 10);
      if (Number.isFinite(w) && w > 20) flags.width = w;
    } else if (arg.startsWith("--quota-mode=")) {
      overrides.quotaMode = arg.slice("--quota-mode=".length);
    }
  }
  return { flags, overrides };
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
  console.log("  --model / --no-model    Show or hide model name on row 1");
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

export function runDoctor({ config, theme, demoVariant = null, width = null }) {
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
    console.log(
      `  context  raw=${lc.context_window_size ?? "?"} used_pct=${lc.used_percentage ?? "?"}% ceiling=${lc.inferred_compact_ceiling ?? "?"}`
    );
  }
  console.log(`  render   ok (${elapsed}ms)`);
  console.log("");
  console.log(output);
}

export function runSet({ cmd, args, config, flags }) {
  const positionals = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (
      a === "--config" ||
      a === "--settings" ||
      a === "--theme" ||
      a === "--bar-style" ||
      a === "--color-level"
    ) {
      i += 1;
      continue;
    }
    if (a.startsWith("-")) continue;
    positionals.push(a);
  }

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

export function runStyles({ config, theme }) {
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

export function runThemes({ config, demoVariant = null, width = null }) {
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

export function runCacheTtl({ config, theme, cwd = null, json = false }) {
  const info = resolveCacheTtlStatus({ cwd, config, theme });
  if (json) {
    const { formatted: _ignored, ...jsonOut } = info;
    console.log(JSON.stringify(jsonOut));
  } else if (info.formatted) {
    console.log(info.formatted);
  }
}

export function runWatch({
  config,
  theme,
  cwd = null,
  width = null,
  cacheOnly = false,
  once = false,
  intervalSec = 30,
}) {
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

export function runDemo({ config, theme, demoVariant = "default", width = null, yolo = false }) {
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

  const { flags, overrides } = parseCommandFlags(args);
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
    runDoctor({ config, theme, demoVariant: flags.demoVariant, width: flags.width });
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
    runStyles({ config, theme });
    return;
  }

  if (cmd === "themes") {
    runThemes({ config, demoVariant: flags.demoVariant, width: flags.width });
    return;
  }

  if (cmd === "cache-ttl") {
    runCacheTtl({ config, theme, cwd: flags.cwd, json: flags.json });
    return;
  }

  if (cmd === "watch") {
    runWatch({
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
    const positionals = [];
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--config") {
        i += 1;
        continue;
      }
      if (a.startsWith("-")) continue;
      positionals.push(a);
    }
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
    const {
      STATS_TUI_RANGES,
      VALID_STATS_VIEWS,
      applyStatsTuiKey,
      collectUsageStats,
      createStatsTuiState,
      formatStatsCsv,
      renderStatsTable,
      renderStatsTuiFrame,
    } = await import("./stats.js");
    const viewAliases = {
      day: "daily",
      days: "daily",
      "按天": "daily",
      "每日": "daily",
      "日报": "daily",
      "1d": "today",
      "今日": "today",
      "今天": "today",
      week: "weekly",
      weeks: "weekly",
      "按周": "weekly",
      "每周": "weekly",
      "周报": "weekly",
      month: "monthly",
      months: "monthly",
      "按月": "monthly",
      "每月": "monthly",
      "月报": "monthly",
      model: "models",
      "模型": "models",
      project: "projects",
      "项目": "projects",
      session: "sessions",
      "会话": "sessions",
    };
    const valueTakingFlags = new Set([
      "--config",
      "--theme",
      "--bar-style",
      "--color-level",
      "--days",
      "--since",
      "--until",
      "--source",
      "--brain-dir",
      "--project",
      "--model-filter",
      "--limit",
    ]);
    const positionals = [];
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (valueTakingFlags.has(a)) {
        i += 1;
        continue;
      }
      if (a.startsWith("-")) continue;
      positionals.push(a);
    }

    let chosenView = null;
    let extraDays = flags.days;
    let extraAll = flags.all;
    let extraToday = flags.today;
    let extraSource = flags.source;

    for (const rawTok of positionals) {
      const lower = rawTok.trim().toLowerCase();
      if (lower === "all" || rawTok === "全部" || rawTok === "全部历史") {
        extraAll = true;
        continue;
      }
      if (lower.startsWith("source=") || lower.startsWith("src=")) {
        extraSource = lower.slice(lower.indexOf("=") + 1);
        continue;
      }
      const dm = lower.match(/^(\d{1,4})d$/);
      if (dm) {
        const n = Number.parseInt(dm[1], 10);
        if (n === 1) extraToday = true;
        else if (n >= 2 && n <= 3650) extraDays = n;
        continue;
      }
      const wm = lower.match(/^(\d{1,3})w$/);
      if (wm) {
        const n = Number.parseInt(wm[1], 10);
        if (n >= 1 && n <= 520) extraDays = n * 7;
        continue;
      }
      const mapped = Object.hasOwn(viewAliases, lower)
        ? viewAliases[lower]
        : Object.hasOwn(viewAliases, rawTok)
          ? viewAliases[rawTok]
          : lower;
      if (VALID_STATS_VIEWS.includes(mapped)) {
        chosenView = mapped;
        continue;
      }
      process.stderr.write(
        `agy-deck stats: unknown view "${rawTok}". Valid views: ${VALID_STATS_VIEWS.join(", ")}.\n`
      );
      process.exitCode = 1;
      return;
    }

    const view = extraToday ? "today" : chosenView || "daily";

    if (flags.interactive && !flags.json && !flags.csv) {
      let tuiState = createStatsTuiState({
        view,
        days: extraDays,
        all: extraAll,
        source: extraSource,
        lang: config.lang,
      });
      const reportCache = new Map();
      const loadTuiReport = (state, { forceRefresh = false } = {}) => {
        const rangeSpec =
          STATS_TUI_RANGES.find((r) => r.id === state.rangeId) || STATS_TUI_RANGES[0];
        const isToday = state.view === "today";
        const effectiveDays = isToday ? null : state.customDays ?? rangeSpec.days;
        const effectiveAll = isToday ? false : rangeSpec.all;
        const cacheKey = `${state.source}|${isToday ? "today" : state.rangeId}|${effectiveDays || ""}|${state.lang}`;
        if (!forceRefresh && reportCache.has(cacheKey)) {
          const cached = reportCache.get(cacheKey);
          return { ...cached, meta: { ...cached.meta, view: state.view } };
        }
        const rep = collectUsageStats({
          view: state.view,
          days: effectiveDays,
          since: flags.since,
          until: flags.until,
          all: effectiveAll,
          source: state.source,
          brainDir: flags.brainDir,
          projectFilter: flags.projectFilter,
          modelFilter: flags.modelFilter,
          useCache: !forceRefresh && !flags.noCache,
          config: { ...config, lang: state.lang },
        });
        reportCache.set(cacheKey, rep);
        return rep;
      };

      // Non-TTY fallback: emit a single TUI frame cleanly and exit
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        const rep = loadTuiReport(tuiState);
        console.log(renderStatsTuiFrame(rep, tuiState, { config, theme, limit: flags.limit }));
        return;
      }

      await new Promise((resolve) => {
        let cleaned = false;
        const draw = ({ forceRefresh = false } = {}) => {
          const rep = loadTuiReport(tuiState, { forceRefresh });
          const frame = renderStatsTuiFrame(rep, tuiState, { config, theme, limit: flags.limit });
          process.stdout.write(`\x1b[2J\x1b[H${frame}\n`);
        };
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          process.stdin.removeListener("data", onData);
          process.stdout.removeListener("resize", onResize);
          process.removeListener("SIGINT", cleanup);
          process.removeListener("SIGTERM", cleanup);
          if (typeof process.stdin.setRawMode === "function") {
            try {
              process.stdin.setRawMode(false);
            } catch {
              // Ignore raw-mode restore errors
            }
          }
          process.stdin.pause();
          process.stdout.write("\x1b[?25h\x1b[?1049l");
          resolve();
        };
        const onResize = () => draw();
        const onData = (buf) => {
          const key = buf.toString("utf8");
          const { state: nextState, action } = applyStatsTuiKey(tuiState, key);
          if (action === "quit") {
            cleanup();
            return;
          }
          if (action === "refresh") {
            reportCache.clear();
            draw({ forceRefresh: true });
            return;
          }
          if (action === "render") {
            tuiState = nextState;
            draw();
          }
        };

        process.stdout.write("\x1b[?1049h\x1b[?25l");
        if (typeof process.stdin.setRawMode === "function") {
          process.stdin.setRawMode(true);
        }
        process.stdin.resume();
        process.stdin.on("data", onData);
        process.stdout.on("resize", onResize);
        process.on("SIGINT", cleanup);
        process.on("SIGTERM", cleanup);
        draw();
      });
      return;
    }

    const report = collectUsageStats({
      view,
      days: extraDays,
      since: flags.since,
      until: flags.until,
      all: extraAll,
      source: extraSource,
      brainDir: flags.brainDir,
      projectFilter: flags.projectFilter,
      modelFilter: flags.modelFilter,
      useCache: !flags.noCache,
      config,
    });
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (flags.csv) {
      process.stdout.write(formatStatsCsv(report, { limit: flags.limit }));
      return;
    }
    console.log(renderStatsTable(report, { config, theme, limit: flags.limit }));
    return;
  }

  if (flags.demoVariant) {
    runDemo({
      config,
      theme,
      demoVariant: flags.demoVariant,
      width: flags.width,
      yolo: flags.yolo,
    });
  }
}
