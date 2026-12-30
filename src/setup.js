import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { expandHome } from "./config.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function getDefaultAgySettingsPath(env = process.env) {
  if (env.AGY_SETTINGS_PATH) {
    return expandHome(env.AGY_SETTINGS_PATH);
  }
  return path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
}

function quoteIfNeeded(value) {
  if (!value) return value;
  return /\s/.test(value) ? `"${value}"` : value;
}

/**
 * Determine a cross-platform statusLine command for agy settings.json.
 * Uses `agy-solbar` when explicitly requested (--global), or `node <entry>` otherwise
 * so macOS, Linux, and Windows work identically without shell script wrappers.
 */
export function resolveRecommendedCommand({
  globalBin = false,
  customCommand = null,
  entryPath = null,
} = {}) {
  if (typeof customCommand === "string" && customCommand.trim()) {
    return customCommand.trim();
  }
  if (globalBin) {
    return "agy-solbar";
  }
  const resolvedEntry = path.resolve(entryPath || path.join(__dirname, "index.js"));
  return `node ${quoteIfNeeded(resolvedEntry)}`;
}

export function buildStatusLineSetting({
  command,
  stack = false,
  padding = null,
} = {}) {
  const setting = {
    type: "command",
    command,
    enabled: true,
  };
  if (stack) {
    setting.stack_with_default = true;
    setting.padding = typeof padding === "number" && padding >= 0 ? padding : 1;
  } else if (typeof padding === "number" && padding > 0) {
    setting.padding = padding;
  }
  return setting;
}

export function readAgySettings(settingsPath) {
  if (!fs.existsSync(settingsPath)) {
    return { exists: false, data: {}, error: null };
  }
  try {
    const raw = fs.readFileSync(settingsPath, "utf8");
    const trimmed = raw.trim();
    if (!trimmed) {
      return { exists: true, data: {}, error: null };
    }
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        exists: true,
        data: null,
        error: `Expected a JSON object in ${settingsPath}`,
      };
    }
    return { exists: true, data: parsed, error: null };
  } catch (err) {
    return {
      exists: true,
      data: null,
      error: `Failed to parse ${settingsPath}: ${err.message}`,
    };
  }
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch (renameErr) {
      if (process.platform === "win32") {
        fs.writeFileSync(filePath, serialized, "utf8");
      } else {
        throw renameErr;
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function applyInitSettings({
  settingsPath = getDefaultAgySettingsPath(),
  command = resolveRecommendedCommand(),
  stack = false,
  padding = null,
  dryRun = false,
} = {}) {
  const resolvedPath = expandHome(settingsPath);
  const current = readAgySettings(resolvedPath);
  if (current.error) {
    return { ok: false, error: current.error, settingsPath: resolvedPath };
  }

  const nextStatusLine = buildStatusLineSetting({ command, stack, padding });
  const prevStatusLine = current.data.statusLine ?? null;
  const nextData = {
    ...current.data,
    statusLine: nextStatusLine,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      changed: JSON.stringify(prevStatusLine) !== JSON.stringify(nextStatusLine),
      settingsPath: resolvedPath,
      backupPath: null,
      previousStatusLine: prevStatusLine,
      statusLine: nextStatusLine,
    };
  }

  let backupPath = null;
  if (current.exists) {
    backupPath = `${resolvedPath}.agy-solbar.bak`;
    fs.copyFileSync(resolvedPath, backupPath);
  }

  writeJsonAtomic(resolvedPath, nextData);
  return {
    ok: true,
    dryRun: false,
    changed: true,
    settingsPath: resolvedPath,
    backupPath,
    previousStatusLine: prevStatusLine,
    statusLine: nextStatusLine,
  };
}

export function applyUninstallSettings({
  settingsPath = getDefaultAgySettingsPath(),
  dryRun = false,
} = {}) {
  const resolvedPath = expandHome(settingsPath);
  const current = readAgySettings(resolvedPath);
  if (current.error) {
    return { ok: false, error: current.error, settingsPath: resolvedPath };
  }

  if (!current.exists || !("statusLine" in current.data)) {
    return {
      ok: true,
      dryRun,
      changed: false,
      settingsPath: resolvedPath,
      backupPath: null,
      removedStatusLine: null,
    };
  }

  const removedStatusLine = current.data.statusLine;
  const nextData = { ...current.data };
  delete nextData.statusLine;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      changed: true,
      settingsPath: resolvedPath,
      backupPath: null,
      removedStatusLine,
    };
  }

  const backupPath = `${resolvedPath}.agy-solbar.bak`;
  fs.copyFileSync(resolvedPath, backupPath);
  writeJsonAtomic(resolvedPath, nextData);

  return {
    ok: true,
    dryRun: false,
    changed: true,
    settingsPath: resolvedPath,
    backupPath,
    removedStatusLine,
  };
}

async function promptConfirm(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) {
    return { confirmed: false, reason: "non-tty" };
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return { confirmed: answer === "y" || answer === "yes", reason: "prompt" };
  } finally {
    rl.close();
  }
}

export async function runInitCli({
  settingsPath = getDefaultAgySettingsPath(),
  globalBin = false,
  customCommand = null,
  stack = false,
  padding = null,
  dryRun = false,
  yes = false,
  lang = "zh",
  io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr },
} = {}) {
  const isEn = lang === "en";
  const resolvedPath = expandHome(settingsPath);
  const command = resolveRecommendedCommand({ globalBin, customCommand });
  const plan = applyInitSettings({
    settingsPath: resolvedPath,
    command,
    stack,
    padding,
    dryRun: true,
  });

  if (!plan.ok) {
    io.stderr.write(`agy-solbar init error: ${plan.error}\n`);
    return 1;
  }

  io.stdout.write(
    `${isEn ? "Target settings file" : "目标配置文件"}: ${plan.settingsPath}\n`
  );
  if (plan.previousStatusLine) {
    io.stdout.write(
      `${isEn ? "Existing statusLine" : "当前 statusLine"}:\n${JSON.stringify(plan.previousStatusLine, null, 2)}\n`
    );
  }
  io.stdout.write(
    `${isEn ? "Proposed statusLine" : "将写入的 statusLine"}:\n${JSON.stringify(plan.statusLine, null, 2)}\n`
  );

  if (dryRun) {
    io.stdout.write(`${isEn ? "Dry run complete (no files modified)." : "预览完成（未修改任何文件）。"}\n`);
    return 0;
  }

  if (!yes) {
    const res = await promptConfirm(
      isEn
        ? "Write this configuration to settings.json? [y/N] "
        : "确认写入到 settings.json？（写入前会自动备份原文件）[y/N] ",
      { input: io.stdin, output: io.stdout }
    );
    if (!res.confirmed) {
      if (res.reason === "non-tty") {
        io.stderr.write(
          `${
            isEn
              ? "Refusing to modify settings.json without interactive confirmation. Pass --yes to confirm or --dry-run to preview."
              : "非交互终端下不会自动修改 settings.json；请传 --yes 确认写入，或传 --dry-run 预览。"
          }\n`
        );
        return 1;
      }
      io.stdout.write(`${isEn ? "Cancelled." : "已取消。"}\n`);
      return 0;
    }
  }

  const applied = applyInitSettings({
    settingsPath: resolvedPath,
    command,
    stack,
    padding,
    dryRun: false,
  });
  if (!applied.ok) {
    io.stderr.write(`agy-solbar init error: ${applied.error}\n`);
    return 1;
  }

  if (applied.backupPath) {
    io.stdout.write(`${isEn ? "Backup saved" : "已备份原文件"}: ${applied.backupPath}\n`);
  }
  io.stdout.write(
    `${
      isEn
        ? "Updated agy statusLine successfully. Restart or run `/statusline enable` in agy if needed."
        : "已成功写入 agy statusLine 配置。如正在运行 agy，可执行 `/statusline enable` 或重启生效。"
    }\n`
  );
  return 0;
}

export async function runUninstallCli({
  settingsPath = getDefaultAgySettingsPath(),
  dryRun = false,
  yes = false,
  lang = "zh",
  io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr },
} = {}) {
  const isEn = lang === "en";
  const resolvedPath = expandHome(settingsPath);
  const plan = applyUninstallSettings({ settingsPath: resolvedPath, dryRun: true });
  if (!plan.ok) {
    io.stderr.write(`agy-solbar uninstall error: ${plan.error}\n`);
    return 1;
  }

  if (!plan.changed) {
    io.stdout.write(
      `${isEn ? "No statusLine entry found in" : "未在以下文件中找到 statusLine 配置"}: ${plan.settingsPath}\n`
    );
    return 0;
  }

  io.stdout.write(
    `${isEn ? "Target settings file" : "目标配置文件"}: ${plan.settingsPath}\n`
  );
  io.stdout.write(
    `${isEn ? "Removing statusLine" : "将移除的 statusLine"}:\n${JSON.stringify(plan.removedStatusLine, null, 2)}\n`
  );

  if (dryRun) {
    io.stdout.write(`${isEn ? "Dry run complete (no files modified)." : "预览完成（未修改任何文件）。"}\n`);
    return 0;
  }

  if (!yes) {
    const res = await promptConfirm(
      isEn
        ? "Remove statusLine from settings.json? [y/N] "
        : "确认从 settings.json 移除 statusLine 配置？[y/N] ",
      { input: io.stdin, output: io.stdout }
    );
    if (!res.confirmed) {
      if (res.reason === "non-tty") {
        io.stderr.write(
          `${
            isEn
              ? "Refusing to modify settings.json without interactive confirmation. Pass --yes to confirm or --dry-run to preview."
              : "非交互终端下不会自动修改 settings.json；请传 --yes 确认移除，或传 --dry-run 预览。"
          }\n`
        );
        return 1;
      }
      io.stdout.write(`${isEn ? "Cancelled." : "已取消。"}\n`);
      return 0;
    }
  }

  const applied = applyUninstallSettings({ settingsPath: resolvedPath, dryRun: false });
  if (!applied.ok) {
    io.stderr.write(`agy-solbar uninstall error: ${applied.error}\n`);
    return 1;
  }

  if (applied.backupPath) {
    io.stdout.write(`${isEn ? "Backup saved" : "已备份原文件"}: ${applied.backupPath}\n`);
  }
  io.stdout.write(
    `${isEn ? "Removed statusLine from agy settings." : "已从 agy 配置中移除 statusLine。"}\n`
  );
  return 0;
}
