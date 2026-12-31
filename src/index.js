#!/usr/bin/env node
import { normalizeColorLevel } from "./ansi.js";
import { loadConfig } from "./config.js";
import { parsePayload } from "./parse-core.js";
import { renderStatusline } from "./render.js";
import { resolveTheme } from "./theme.js";

const SUBCOMMANDS = new Set([
  "init", "uninstall", "doctor", "config", "set", "unset",
  "styles", "themes", "cache-ttl", "watch", "stats", "hook", "--help", "-h",
]);

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseHotPathFlags(args) {
  const overrides = {};
  let width = null;
  let yolo = false;
  let configPath = null;
  let hasDemo = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineVal = eq > 0 ? arg.slice(eq + 1) : null;
    const nextVal = () =>
      inlineVal !== null ? inlineVal : args[i + 1] && !args[i + 1].startsWith("-") ? args[++i] : null;

    if (flag === "--demo") hasDemo = true;
    else if (arg === "--compact") overrides.compact = true;
    else if (arg === "--ascii") overrides.ascii = true;
    else if (arg === "--no-color") overrides.noColor = true;
    else if (arg === "--en") overrides.lang = "en";
    else if (arg === "--zh") overrides.lang = "zh";
    else if (arg === "--yolo") yolo = true;
    else if (arg === "--workspace") overrides.fields = { ...(overrides.fields || {}), workspace: true, agentStatus: true };
    else if (arg === "--no-model") overrides.fields = { ...(overrides.fields || {}), model: false };
    else if (arg === "--model") overrides.fields = { ...(overrides.fields || {}), model: true };
    else if (flag === "--color-level") {
      const cl = normalizeColorLevel(nextVal());
      if (cl) overrides.colorLevel = cl;
    } else if (flag === "--config") {
      const v = nextVal();
      if (v) configPath = v;
    } else if (flag === "--theme") {
      const v = nextVal();
      if (v) overrides.theme = v;
    } else if (flag === "--bar-style") {
      const v = nextVal();
      if (v) overrides.barStyle = v;
    } else if (flag === "--width") {
      const w = Number.parseInt(nextVal() || "", 10);
      if (Number.isFinite(w) && w > 20) width = w;
    } else if (flag === "--quota-mode") {
      const v = nextVal();
      if (v) overrides.quotaMode = v;
    }
  }
  return { overrides, width, yolo, configPath, hasDemo };
}

async function main() {
  const args = process.argv.slice(2);
  if (SUBCOMMANDS.has(args[0])) {
    const { runCommand } = await import("./commands.js");
    await runCommand(args);
    return;
  }

  const parsed = args.length > 0 ? parseHotPathFlags(args) : null;
  if (parsed?.hasDemo) {
    const { runCommand } = await import("./commands.js");
    await runCommand(args);
    return;
  }

  const config = loadConfig({ configPath: parsed?.configPath || null, overrides: parsed?.overrides || {} });
  const theme = resolveTheme(config.theme, config.colors, config.noColor);
  const rawText = await readStdin();
  let payload = {};
  if (rawText) {
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = {};
    }
  }
  if (parsed?.width) payload.terminal_width = parsed.width;
  if (parsed?.yolo) payload.dangerously_skip_permissions = true;

  const vm = parsePayload(payload, { config, persistState: true, detectRuntimeYolo: true });
  process.stdout.write(`${renderStatusline(vm, { config, theme })}\n`);
}

main().catch((err) => {
  process.stderr.write(`agy-deck error: ${err.message}\n`);
  process.exitCode = 1;
});
