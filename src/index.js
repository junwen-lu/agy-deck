#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { detectColorLevel, normalizeColorLevel } from "./ansi.js";
import { loadConfig } from "./config.js";
import { renderLiveWatchFrame, resolveCacheTtlStatus } from "./live.js";
import { parsePayload, samplePayload } from "./parse.js";
import { renderStatusline } from "./render.js";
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
    } else if (arg === "--yes" || arg === "-y") {
      overrides._yes = true;
    } else if (arg === "--stack") {
      overrides._stack = true;
    } else if (arg === "--global") {
      overrides._globalBin = true;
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
  const yesFlag = Boolean(overrides._yes);
  const stackFlag = Boolean(overrides._stack);
  const globalBinFlag = Boolean(overrides._globalBin);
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
  delete overrides._yes;
  delete overrides._stack;
  delete overrides._globalBin;
  delete overrides._settingsPath;
  delete overrides._customCommand;
  delete overrides._padding;
  delete overrides._cwd;
  delete overrides._interval;

  const config = loadConfig({ overrides });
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
    console.log("  config                  Print effective merged JSON configuration");
    console.log("  doctor                  Check runtime, config, state cache, and latency");
    console.log("");
    console.log("Flags:");
    console.log("  --theme=<name>          solarized-dark | solarized-light | nord | catppuccin | tokyo-night | mono");
    console.log("  --bar-style=<name>      gauge | shade | square | parallelogram | line | capsule | block | dot");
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
