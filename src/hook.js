#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseStatsArgs, splitCommandArgs } from "./stats-args.js";

export const MAX_INJECT_CHARS = 12_000;
const MAX_INLINE_JSON_CHARS = 24_000;

/**
 * Parse a pure slash command intended for zero-token local execution in `agy`.
 * Returns null for normal chat or when extra natural-language prompt text / invalid args are present
 * so the LLM can still handle analytical prompts like "/stats 帮我分析为什么昨天最贵".
 */
export function parseLocalSlashCommand(rawInput) {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("/")) return null;

  const tokens = splitCommandArgs(trimmed);
  if (tokens.length === 0) return null;

  const head = tokens[0].toLowerCase();
  let command = null;
  let rest = [];

  if (head === "/stats" || head === "/agy-deck:stats") {
    command = "stats";
    rest = tokens.slice(1);
  } else if (head === "/agy-deck" || head === "/agy-deck:agy-deck") {
    if (tokens.length < 2) return null;
    const sub = tokens[1].toLowerCase();
    if (
      sub === "stats" ||
      sub === "doctor" ||
      sub === "config" ||
      sub === "set" ||
      sub === "unset" ||
      sub === "hook"
    ) {
      command = sub;
      rest = tokens.slice(2);
    } else {
      return null;
    }
  } else {
    return null;
  }

  if (command === "stats") {
    const parsed = parseStatsArgs(rest, {
      allowGlobalFlags: false,
      rejectInteractive: true,
      rejectDuplicateViewOrRange: true,
    });
    if (!parsed.ok) return null;
    return { command: "stats", opts: parsed.opts };
  }

  if (command === "doctor" || command === "config") {
    let lang = null;
    for (const arg of rest) {
      if (arg === "--en") lang = "en";
      else if (arg === "--zh") lang = "zh";
      else return null;
    }
    return { command, opts: { lang } };
  }

  if (command === "hook") {
    const positionals = [];
    let dryRun = false;
    let lang = null;
    for (const arg of rest) {
      if (arg === "--dry-run") dryRun = true;
      else if (arg === "--en") lang = "en";
      else if (arg === "--zh") lang = "zh";
      else if (arg.startsWith("-")) return null;
      else positionals.push(arg);
    }
    if (positionals.length > 1) return null;
    return {
      command: "hook",
      opts: { mode: positionals[0] || null, dryRun, lang },
    };
  }

  if (command === "set" || command === "unset") {
    const positionals = [];
    let dryRun = false;
    let reset = false;
    let lang = null;
    for (const arg of rest) {
      if (arg === "--dry-run") dryRun = true;
      else if (arg === "--reset") reset = true;
      else if (arg === "--en") lang = "en";
      else if (arg === "--zh") lang = "zh";
      else if (arg.startsWith("-")) return null;
      else positionals.push(arg);
    }
    if (command === "set" && !reset && positionals.length !== 2) return null;
    if (command === "unset" && positionals.length !== 1) return null;
    return {
      command,
      opts: { key: positionals[0] || null, value: positionals[1] || null, dryRun, reset, lang },
    };
  }

  return null;
}

/**
 * Identify the active Antigravity host surface from PreInvocation payload paths.
 * Anchored on `.gemini/` (or `<product>/brain`) so unrelated workspace names like
 * `/Users/dev/antigravity-cli-demo` are never misclassified.
 */
export function detectAntigravitySurface(payload) {
  if (!payload || typeof payload !== "object") return "unknown";
  const candidates = [payload.transcriptPath, payload.artifactDirectoryPath];
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw) continue;
    if (/(?:^|[\\/])\.gemini[\\/]antigravity-cli(?:[\\/]|$)/i.test(raw)) return "cli";
    if (/(?:^|[\\/])\.gemini[\\/]antigravity-ide(?:[\\/]|$)/i.test(raw)) return "ide";
    if (/(?:^|[\\/])\.gemini[\\/]antigravity(?:[\\/]|$)/i.test(raw)) return "app";
    if (/(?:^|[\\/])antigravity-cli[\\/](?:brain|\.system_generated)(?:[\\/]|$)/i.test(raw)) {
      return "cli";
    }
    if (/(?:^|[\\/])antigravity-ide[\\/](?:brain|\.system_generated)(?:[\\/]|$)/i.test(raw)) {
      return "ide";
    }
    if (/(?:^|[\\/])antigravity[\\/](?:brain|\.system_generated)(?:[\\/]|$)/i.test(raw)) {
      return "app";
    }
  }
  return "unknown";
}

/**
 * Resolve how the PreInvocation hook delivers rendered Markdown for the active host:
 * - "inline": zero-token `metadata.user_markdown` + `terminationBehavior: "terminate"`
 *   (rendered inline in Antigravity Desktop App / IDE / Web UI).
 * - "inject": pre-computed local Markdown injected into `systemMessage` without terminating
 *   so Antigravity CLI (which does not render `SYSTEM_MESSAGE` / `user_markdown`) displays
 *   the exact output in a single fast turn with zero tool calls or permission prompts.
 * - "passthrough": return `{}` and let the skill / model handle the turn normally.
 */
export function resolveHookMode(payload, config) {
  const configured = typeof config?.hookMode === "string" ? config.hookMode.toLowerCase() : "auto";
  if (configured === "inline" || configured === "inject" || configured === "passthrough") {
    return configured;
  }
  return detectAntigravitySurface(payload) === "cli" ? "inject" : "inline";
}

/**
 * Build a compact view-focused JSON payload for hook output so `/stats --json`
 * never dumps multi-megabyte full-history session tables into the LLM context window.
 */
function buildCompactHookJson(report, limit) {
  const view = report.meta?.view || "daily";
  const safeLimit = Math.max(1, limit);
  const compact = {
    meta: report.meta,
    totals: report.totals,
  };
  const key = view === "today" ? "daily" : view;
  const fullList = Array.isArray(report[key]) ? report[key] : report.daily;
  if (key === "projects" || key === "sessions" || fullList.length > safeLimit * 3) {
    const cap = key === "projects" || key === "sessions" ? safeLimit : safeLimit * 3;
    compact[key] = fullList.slice(0, cap);
    if (fullList.length > cap) {
      compact.truncated = true;
      compact.totalItems = fullList.length;
    }
  } else {
    compact[key] = fullList;
  }
  return compact;
}

/**
 * Enforce a hard character cap on injected hook content so unexpectedly large tables
 * or raw JSON/CSV exports can never bloat or compact the active CLI conversation.
 */
function clampHookContent(content, maxChars, { isEn = false } = {}) {
  if (typeof content !== "string" || content.length <= maxChars) return content;
  const notice = isEn
    ? "\n\n> _(Output truncated to stay within context budget; run `agy-deck stats` directly in your terminal for the full export.)_"
    : "\n\n> _（输出已截断以保护上下文预算；如需完整数据请在终端直接运行 `agy-deck stats`。）_";
  const budget = Math.max(200, maxChars - notice.length - 10);
  let slice = content.slice(0, budget);
  const lastNl = slice.lastIndexOf("\n");
  if (lastNl > budget * 0.5) {
    slice = slice.slice(0, lastNl);
  }
  // Close any open fenced code block cleanly
  const fences = (slice.match(/^```/gm) || []).length;
  if (fences % 2 === 1) {
    slice += "\n```";
  }
  return `${slice}${notice}`;
}

function makeMarkdownTerminateResult(markdown) {
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: "",
          metadata: {
            user_markdown: markdown,
          },
        },
      },
    ],
    terminationBehavior: "terminate",
  };
}

function makeInjectedSystemResult(markdown, rawInput = "", { isEn = false } = {}) {
  const safeMarkdown = clampHookContent(markdown, MAX_INJECT_CHARS, { isEn });
  const cmdLabel = typeof rawInput === "string" ? rawInput.trim() : "";
  const header = cmdLabel
    ? `[agy-deck pre-computed output for \`${cmdLabel}\`]`
    : "[agy-deck pre-computed output]";
  const systemMessage = [
    header,
    "The local agy-deck PreInvocation hook has already computed the exact output for the current user slash command below.",
    "Reply immediately with the Markdown below verbatim. Do NOT run any tools, shell commands, or add extra preamble.",
    "(Applies only to this turn; ignore this message on subsequent turns.)",
    "",
    safeMarkdown,
  ].join("\n");
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage,
        },
      },
    ],
  };
}

function makeHookResult(markdown, { deliveryMode, rawInput, isEn = false }) {
  if (deliveryMode === "inject") {
    return makeInjectedSystemResult(markdown, rawInput, { isEn });
  }
  return makeMarkdownTerminateResult(markdown);
}

export async function handlePreInvocationHook(payload, { env = process.env, nowMs = Date.now() } = {}) {
  if (!payload || typeof payload !== "object") return {};
  // Gate strictly on invocationNum === 0 so follow-up model calls inside a turn exit immediately.
  if (typeof payload.invocationNum === "number" && payload.invocationNum !== 0) {
    return {};
  }

  const parsed = parseLocalSlashCommand(payload.lastUserInput);
  if (!parsed) return {};

  const { loadConfig, writeConfigSetting } = await import("./config.js");
  const overrides = parsed.opts?.lang ? { lang: parsed.opts.lang } : {};
  const config = loadConfig({ env, overrides });
  const surface = detectAntigravitySurface(payload);
  const deliveryMode = resolveHookMode(payload, config);
  if (deliveryMode === "passthrough") return {};

  const isEn = config.lang === "en";
  const deliveryCtx = { deliveryMode, rawInput: payload.lastUserInput, isEn };

  if (parsed.command === "stats") {
    const [{ collectUsageStats, formatStatsCsv }, { renderStatsMarkdown }] = await Promise.all([
      import("./stats-core.js"),
      import("./stats-render.js"),
    ]);
    const effectiveSource =
      parsed.opts.sourceExplicit || parsed.opts.brainDir
        ? parsed.opts.source
        : surface === "app"
          ? "app"
          : surface === "ide"
            ? "ide"
            : parsed.opts.source;
    const report = collectUsageStats({
      view: parsed.opts.view,
      days: parsed.opts.days,
      since: parsed.opts.since,
      until: parsed.opts.until,
      all: parsed.opts.all,
      source: effectiveSource,
      brainDir: parsed.opts.brainDir,
      projectFilter: parsed.opts.projectFilter,
      modelFilter: parsed.opts.modelFilter,
      useCache: !parsed.opts.noCache,
      env,
      config,
      nowMs,
    });

    if (parsed.opts.json) {
      const jsonObj =
        deliveryMode === "inject"
          ? buildCompactHookJson(report, parsed.opts.limit)
          : report;
      let body = `\`\`\`json\n${JSON.stringify(jsonObj, null, 2)}\n\`\`\``;
      if (deliveryMode !== "inject" && body.length > MAX_INLINE_JSON_CHARS) {
        const compact = buildCompactHookJson(report, parsed.opts.limit);
        body = clampHookContent(
          `\`\`\`json\n${JSON.stringify(compact, null, 2)}\n\`\`\``,
          MAX_INLINE_JSON_CHARS,
          { isEn }
        );
      }
      return makeHookResult(body, deliveryCtx);
    }
    if (parsed.opts.csv) {
      const csvText = formatStatsCsv(report, { limit: parsed.opts.limit }).trimEnd();
      return makeHookResult(`\`\`\`csv\n${csvText}\n\`\`\``, deliveryCtx);
    }
    return makeHookResult(
      renderStatsMarkdown(report, { config, limit: parsed.opts.limit }),
      deliveryCtx
    );
  }

  if (parsed.command === "config") {
    const printable = { ...config };
    delete printable.configPath;
    delete printable.configLoaded;
    return makeHookResult(`\`\`\`json\n${JSON.stringify(printable, null, 2)}\n\`\`\``, deliveryCtx);
  }

  if (parsed.command === "doctor") {
    const [{ resolveColorLevel }, { getStateFilePath }, { resolveTheme }] = await Promise.all([
      import("./ansi.js"),
      import("./state.js"),
      import("./theme.js"),
    ]);
    const theme = resolveTheme(config.theme, config.colors, config.noColor);
    const effectiveColor = resolveColorLevel(config, theme, env);
    const statePath = getStateFilePath(env);
    const md = [
      `### ✦ agy-deck doctor`,
      "",
      `- **Node**: \`${process.version}\` (${process.platform}/${process.arch})`,
      `- **${isEn ? "Theme" : "主题"}**: \`${theme.name}\` · color=\`${effectiveColor}\` · style=\`${config.barStyle}\` (${config.barWidth}) · lang=\`${config.lang}\``,
      `- **${isEn ? "Hook" : "钩子"}**: mode=\`${config.hookMode}\` → \`${deliveryMode}\` · surface=\`${surface}\``,
      `- **${isEn ? "Config" : "配置"}**: \`${config.configPath}\` (${config.configLoaded ? "loaded" : "default"})`,
      `- **${isEn ? "State" : "状态缓存"}**: \`${statePath}\``,
    ].join("\n");
    return makeHookResult(md, deliveryCtx);
  }

  if (parsed.command === "hook") {
    if (!parsed.opts.mode) {
      const md = [
        `### ✦ agy-deck hook`,
        "",
        `- **${isEn ? "Configured" : "当前配置"}**: \`${config.hookMode}\` → **${isEn ? "Effective" : "实际生效"}**: \`${deliveryMode}\` (${isEn ? "surface" : "运行端"}: \`${surface}\`)`,
        `- **${isEn ? "Switch" : "快捷切换"}**: \`/agy-deck hook auto\` · \`inline\` · \`inject\` · \`passthrough\``,
        `- **${isEn ? "Modes" : "模式说明"}**: \`auto\` (${isEn ? "App/IDE zero-token inline, CLI zero-tool inject" : "App/IDE 零 Token 内联，CLI 零工具预注入"}) · \`inline\` · \`inject\` · \`passthrough\``,
      ].join("\n");
      return makeHookResult(md, deliveryCtx);
    }
    const res = writeConfigSetting({
      env,
      key: "hookMode",
      value: parsed.opts.mode,
      dryRun: parsed.opts.dryRun,
    });
    if (!res.ok) {
      return makeHookResult(`**agy-deck hook**: ${res.error}`, deliveryCtx);
    }
    const nextEffective = resolveHookMode(payload, { ...config, hookMode: res.value });
    const summary = isEn
      ? `Updated \`hookMode = "${res.value}"\` (effective on \`${surface}\`: \`${nextEffective}\`) in \`${res.configPath}\`.`
      : `已切换 \`hookMode = "${res.value}"\`（当前 \`${surface}\` 端将按 \`${nextEffective}\` 生效，已写入 \`${res.configPath}\`）。`;
    return makeHookResult(`✦ ${res.dryRun ? "[dry-run] " : ""}${summary}`, deliveryCtx);
  }

  if (parsed.command === "set" || parsed.command === "unset") {
    const res = writeConfigSetting({
      env,
      key: parsed.opts.key,
      value: parsed.opts.value,
      unset: parsed.command === "unset",
      reset: parsed.opts.reset,
      dryRun: parsed.opts.dryRun,
    });
    if (!res.ok) {
      return makeHookResult(`**agy-deck ${parsed.command}**: ${res.error}`, deliveryCtx);
    }
    if (res.reset) {
      const msg = res.dryRun
        ? isEn
          ? `[dry-run] Would remove \`${res.configPath}\`.`
          : `[dry-run] 将删除配置文件 \`${res.configPath}\`。`
        : isEn
          ? `Reset configuration (\`${res.configPath}\`).`
          : `已重置为默认配置（\`${res.configPath}\`）。`;
      return makeHookResult(`✦ ${msg}`, deliveryCtx);
    }
    const summary = res.unset
      ? isEn
        ? `Removed \`${res.keyPath}\` from \`${res.configPath}\`.`
        : `已从 \`${res.configPath}\` 移除 \`${res.keyPath}\`。`
      : isEn
        ? `Updated \`${res.keyPath} = ${JSON.stringify(res.value)}\` in \`${res.configPath}\`.`
        : `已更新 \`${res.keyPath} = ${JSON.stringify(res.value)}\` 至 \`${res.configPath}\`。`;
    return makeHookResult(`✦ ${res.dryRun ? "[dry-run] " : ""}${summary}`, deliveryCtx);
  }

  return {};
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

export function pathsReferToSameFile(argvPath, selfPath, { platform = process.platform } = {}) {
  if (!argvPath || !selfPath) return false;
  const norm = (p) => (platform === "win32" ? p.toLowerCase() : p);
  const resolvedArgv = path.resolve(argvPath);
  const resolvedSelf = path.resolve(selfPath);
  if (norm(resolvedArgv) === norm(resolvedSelf)) return true;
  try {
    return norm(fs.realpathSync(resolvedArgv)) === norm(fs.realpathSync(resolvedSelf));
  } catch {
    return false;
  }
}

function isMainEntry(metaUrl) {
  if (!process.argv[1]) return false;
  return pathsReferToSameFile(process.argv[1], fileURLToPath(metaUrl));
}

if (isMainEntry(import.meta.url)) {
  readStdin()
    .then(async (raw) => {
      if (!raw) {
        process.stdout.write("{}\n");
        return;
      }
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        process.stdout.write("{}\n");
        return;
      }
      const result = await handlePreInvocationHook(payload);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch(() => {
      // Fail open: never disrupt the agy execution loop
      process.stdout.write("{}\n");
    });
}
