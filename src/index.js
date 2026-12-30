#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { detectColorLevel, normalizeColorLevel, style, visibleWidth } from "./ansi.js";
import { loadConfig, VALID_BAR_STYLES, writeConfigSetting } from "./config.js";
import { renderLiveWatchFrame, resolveCacheTtlStatus } from "./live.js";
import { parsePayload, samplePayload } from "./parse.js";
import { BAR_STYLES, renderBar, renderStatusline } from "./render.js";
import { getDefaultAgySettingsPath, runInitCli, runUninstallCli } from "./setup.js";
import { getStateFilePath, loadState } from "./state.js";
import { listThemeNames, resolveTheme } from "./theme.js";

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseCliFlags(args) {
  const overrides = {};
  let demoVariant = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--demo") {
      demoVariant = "default";
    } else if (arg.startsWith("--demo=")) {
      demoVariant = arg.slice("--demo=".length) || "default";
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
    } else if (arg === "--yolo") {
      overrides._yolo = true;
    } else if (arg === "--json") {
      overrides._json = true;
    } else if (arg === "--once") {
      overrides._once = true;
    } else if (arg === "--cache-only") {
      overrides._cacheOnly = true;
    } else if (arg === "--dry-run") {
      overrides._dryRun = true;
    } else if (arg === "--unset") {
      overrides._unset = true;
    } else if (arg === "--reset") {
      overrides._reset = true;
    } else if (arg === "--yes" || arg === "-y") {
      overrides._yes = true;
    } else if (arg === "--stack") {
      overrides._stack = true;
    } else if (arg === "--global") {
      overrides._globalBin = true;
    } else if (arg.startsWith("--config=")) {
      overrides._configPath = arg.slice("--config=".length);
    } else if (arg === "--config" && args[i + 1]) {
      overrides._configPath = args[++i];
    } else if (arg.startsWith("--settings=")) {
      overrides._settingsPath = arg.slice("--settings=".length);
    } else if (arg === "--settings" && args[i + 1]) {
      overrides._settingsPath = args[++i];
    } else if (arg.startsWith("--command=")) {
      overrides._customCommand = arg.slice("--command=".length);
    } else if (arg === "--command" && args[i + 1]) {
      overrides._customCommand = args[++i];
    } else if (arg.startsWith("--padding=")) {
      const p = Number.parseInt(arg.slice("--padding=".length), 10);
      if (Number.isFinite(p) && p >= 0 && p <= 10) overrides._padding = p;
    } else if (arg.startsWith("--cwd=")) {
      overrides._cwd = arg.slice("--cwd=".length);
    } else if (arg === "--cwd" && args[i + 1]) {
      overrides._cwd = args[++i];
    } else if (arg.startsWith("--interval=")) {
      const iv = Number.parseFloat(arg.slice("--interval=".length));
      if (Number.isFinite(iv) && iv >= 1 && iv <= 3600) overrides._interval = iv;
    } else if (arg === "--interval" && args[i + 1]) {
      const iv = Number.parseFloat(args[++i]);
      if (Number.isFinite(iv) && iv >= 1 && iv <= 3600) overrides._interval = iv;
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
      if (Number.isFinite(w) && w > 20) overrides._width = w;
    } else if (arg.startsWith("--quota-mode=")) {
      overrides.quotaMode = arg.slice("--quota-mode=".length);
    }
  }
  return { demoVariant, overrides };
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

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const { demoVariant, overrides } = parseCliFlags(args);
  const widthOverride = overrides._width;
  const yoloOverride = Boolean(overrides._yolo);
  const jsonFlag = Boolean(overrides._json);
  const onceFlag = Boolean(overrides._once);
  const cacheOnlyFlag = Boolean(overrides._cacheOnly);
  const dryRunFlag = Boolean(overrides._dryRun);
  const unsetFlag = Boolean(overrides._unset);
  const resetFlag = Boolean(overrides._reset);
  const yesFlag = Boolean(overrides._yes);
  const stackFlag = Boolean(overrides._stack);
  const globalBinFlag = Boolean(overrides._globalBin);
  const configPathFlag = overrides._configPath || null;
  const settingsPathFlag = overrides._settingsPath || getDefaultAgySettingsPath();
  const customCommandFlag = overrides._customCommand || null;
  const paddingFlag = typeof overrides._padding === "number" ? overrides._padding : null;
  const cwdFlag = overrides._cwd || null;
  const intervalSec = overrides._interval || 30;
  delete overrides._width;
  delete overrides._yolo;
  delete overrides._json;
  delete overrides._once;
  delete overrides._cacheOnly;
  delete overrides._dryRun;
  delete overrides._unset;
  delete overrides._reset;
  delete overrides._yes;
  delete overrides._stack;
  delete overrides._globalBin;
  delete overrides._configPath;
  delete overrides._settingsPath;
  delete overrides._customCommand;
  delete overrides._padding;
  delete overrides._cwd;
  delete overrides._interval;

  const config = loadConfig({ configPath: configPathFlag, overrides });
  const theme = resolveTheme(config.theme, config.colors, config.noColor);

  if (cmd === "init") {
    const code = await runInitCli({
      settingsPath: settingsPathFlag,
      globalBin: globalBinFlag,
      customCommand: customCommandFlag,
      stack: stackFlag,
      padding: paddingFlag,
      dryRun: dryRunFlag,
      yes: yesFlag,
      lang: config.lang,
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (cmd === "uninstall") {
    const code = await runUninstallCli({
      settingsPath: settingsPathFlag,
      dryRun: dryRunFlag,
      yes: yesFlag,
      lang: config.lang,
    });
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (cmd === "doctor") {
    const statePath = getStateFilePath();
    const stateWritable = checkStateWritable(statePath);
    const savedState = loadState(statePath);
    const sample = samplePayload(demoVariant || "default");
    if (widthOverride) sample.terminal_width = widthOverride;

    const start = performance.now();
    const vm = parsePayload(sample, { config, persistState: false });
    const output = renderStatusline(vm, { config, theme });
    const elapsed = (performance.now() - start).toFixed(1);

    const effectiveColor =
      config.noColor || theme.name === "mono"
        ? "none"
        : config.colorLevel !== "auto"
          ? config.colorLevel
          : detectColorLevel(process.env);

    console.log("agy-solbar doctor");
    console.log(`  node     ${process.version} (${process.execPath})`);
    console.log(`  platform ${process.platform}/${process.arch}`);
    console.log(`  theme    ${theme.name}${config.noColor ? " (no-color)" : ""} · color=${effectiveColor}${config.ascii ? " · ascii" : ""}`);
    console.log(`  bar      style=${config.barStyle} · width=${config.barWidth} · lang=${config.lang}`);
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
    const positionals = [];
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--config" || a === "--settings" || a === "--theme" || a === "--bar-style" || a === "--color-level") {
        i += 1;
        continue;
      }
      if (a.startsWith("-")) continue;
      positionals.push(a);
    }

    const isUnset = cmd === "unset" || unsetFlag;
    if (!resetFlag && positionals.length === 0) {
      const isEn = config.lang === "en";
      console.log(isEn ? "Usage: agy-solbar set <key> <value> [--dry-run] [--config=<path>]" : "用法: agy-solbar set <key> <value> [--dry-run] [--config=<path>]");
      console.log(isEn ? "       agy-solbar unset <key> | agy-solbar set --reset" : "      agy-solbar unset <key> | agy-solbar set --reset");
      console.log("");
      console.log(isEn ? "Examples:" : "示例:");
      console.log("  agy-solbar set theme dracula");
      console.log("  agy-solbar set bar-style shade");
      console.log("  agy-solbar set bar-width 10");
      console.log("  agy-solbar set lang en");
      console.log("  agy-solbar set workspace true");
      console.log("  agy-solbar unset bar-style");
      return;
    }

    const [keyArg, valArg] = positionals;
    const res = writeConfigSetting({
      configPath: configPathFlag,
      key: keyArg,
      value: valArg,
      unset: isUnset,
      reset: resetFlag,
      dryRun: dryRunFlag,
    });
    if (!res.ok) {
      process.stderr.write(`agy-solbar ${cmd}: ${res.error}\n`);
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
    return;
  }

  if (cmd === "styles") {
    const isEn = config.lang === "en";
    const effectiveColor =
      config.noColor || theme.name === "mono"
        ? "none"
        : config.colorLevel !== "auto"
          ? config.colorLevel
          : detectColorLevel(process.env);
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
          ? "Built-in Bar Styles (agy-solbar set bar-style <name>)"
          : "内置进度条风格（agy-solbar set bar-style <风格名>）",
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
      const tag = isActive ? (isEn ? " (active)" : " (当前)") : isDefault ? (isEn ? " (default)" : " (默认)") : "";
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
    return;
  }

  if (cmd === "themes") {
    const sample = samplePayload(demoVariant || "default");
    if (widthOverride) sample.terminal_width = widthOverride;
    for (const name of listThemeNames()) {
      const t = resolveTheme(name);
      const tCfg = { ...config, theme: name, noColor: name === "mono" };
      const vm = parsePayload(sample, { config: tCfg, persistState: false });
      console.log(`[${name}]`);
      console.log(renderStatusline(vm, { config: tCfg, theme: t }));
      console.log("");
    }
    return;
  }

  if (cmd === "cache-ttl") {
    const info = resolveCacheTtlStatus({
      cwd: cwdFlag,
      config,
      theme,
    });
    if (jsonFlag) {
      const { formatted: _ignored, ...jsonOut } = info;
      console.log(JSON.stringify(jsonOut));
    } else if (info.formatted) {
      console.log(info.formatted);
    }
    return;
  }

  if (cmd === "watch") {
    const draw = () => {
      const frame = renderLiveWatchFrame({
        cwd: cwdFlag,
        config,
        theme,
        width: widthOverride,
        cacheOnly: cacheOnlyFlag,
      });
      if (process.stdout.isTTY && !onceFlag) {
        process.stdout.write(`\x1b[2J\x1b[H${frame}\n`);
      } else {
        process.stdout.write(`${frame}\n`);
      }
    };

    draw();
    if (onceFlag) return;

    const timer = setInterval(draw, Math.round(intervalSec * 1000));
    const cleanup = () => {
      clearInterval(timer);
      process.exit(0);
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
    return;
  }

  if ((cmd === "render" && demoVariant) || (!cmd?.startsWith("cache") && !cmd?.startsWith("watch") && demoVariant)) {
    const sample = samplePayload(demoVariant);
    if (widthOverride) sample.terminal_width = widthOverride;
    if (yoloOverride) sample.dangerously_skip_permissions = true;
    const vm = parsePayload(sample, { config, persistState: false });
    console.log(renderStatusline(vm, { config, theme }));
    return;
  }

  if (cmd === "--help" || cmd === "-h") {
    console.log("Usage: agy-solbar [command] [flags]");
    console.log("");
    console.log("Commands:");
    console.log("  (stdin)                 Render statusline from Antigravity JSON payload");
    console.log("  init                    Interactively wire agy-solbar into agy settings.json");
    console.log("  uninstall               Remove statusLine from agy settings.json (with backup)");
    console.log("  render --demo[=variant] Preview demo (default | fresh | chill | crit | claude)");
    console.log("  cache-ttl               Print live prompt-cache expiry status (--cwd, --json)");
    console.log("  watch                   Auto-refreshing live status panel (--interval=30, --cwd, --cache-only, --once)");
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
    console.log("  --stack / --global      Keep built-in top bar / use global `agy-solbar` command (init)");
    console.log("  --settings=<path>       Override target agy settings.json path (init / uninstall)");
    console.log("  --command=<cmd>         Use a custom statusLine command (init)");
    console.log("  --cwd=<dir>             Match a specific workspace session (for cache-ttl / watch)");
    console.log("  --interval=<sec>        Refresh interval in seconds for watch (default 30)");
    console.log("  --cache-only / --once   Show only cache-ttl line or render one frame in watch");
    console.log("  --json                  Output JSON (for cache-ttl)");
    console.log("  --workspace             Include directory, git branch, and agent status");
    console.log("  --en / --zh             Switch labels between English and Chinese");
    console.log("  --ascii                 Use pure ASCII symbols (fallback for limited fonts)");
    console.log("  --color-level=<level>   auto | truecolor | 256 | none");
    console.log("  --width=<cols>          Simulate terminal width");
    console.log("  --no-color              Disable ANSI escape codes");
    return;
  }

  const rawText = await readStdin();
  let payload = {};
  if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = {};
    }
  }
  if (widthOverride) payload.terminal_width = widthOverride;
  if (yoloOverride) payload.dangerously_skip_permissions = true;

  const vm = parsePayload(payload, { config, persistState: true, detectRuntimeYolo: true });
  process.stdout.write(`${renderStatusline(vm, { config, theme })}\n`);
}

main().catch((err) => {
  process.stderr.write(`agy-solbar error: ${err.message}\n`);
  process.exitCode = 1;
});
