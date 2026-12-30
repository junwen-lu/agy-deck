#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STATS_VIEW_ALIASES = Object.freeze({
  daily: "daily",
  day: "daily",
  days: "daily",
  "按天": "daily",
  "每日": "daily",
  "日报": "daily",
  today: "today",
  "1d": "today",
  "今日": "today",
  "今天": "today",
  weekly: "weekly",
  week: "weekly",
  weeks: "weekly",
  "按周": "weekly",
  "每周": "weekly",
  "周报": "weekly",
  monthly: "monthly",
  month: "monthly",
  months: "monthly",
  "按月": "monthly",
  "每月": "monthly",
  "月报": "monthly",
  models: "models",
  model: "models",
  "模型": "models",
  projects: "projects",
  project: "projects",
  "项目": "projects",
  sessions: "sessions",
  session: "sessions",
  "会话": "sessions",
});

const STATS_VALID_SOURCES = new Set(["cli", "app", "ide", "all"]);

function parseShorthandRange(token) {
  const lower = token.toLowerCase();
  if (lower === "all" || lower === "全部" || lower === "全部历史") {
    return { all: true };
  }
  const dm = lower.match(/^(\d{1,4})d$/);
  if (dm) {
    const n = Number.parseInt(dm[1], 10);
    if (n === 1) return { today: true };
    if (n >= 2 && n <= 3650) return { days: n };
  }
  const wm = lower.match(/^(\d{1,3})w$/);
  if (wm) {
    const n = Number.parseInt(wm[1], 10);
    if (n >= 1 && n <= 520) return { days: n * 7 };
  }
  return null;
}

function splitArgs(raw) {
  const tokens = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

/**
 * Parse a pure slash command intended for zero-token local execution in `agy`.
 * Returns null for normal chat or when extra natural-language prompt text is present
 * so the LLM can still handle analytical prompts like "/stats 帮我分析为什么昨天最贵".
 */
export function parseLocalSlashCommand(rawInput) {
  if (typeof rawInput !== "string") return null;
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith("/")) return null;

  const tokens = splitArgs(trimmed);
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
    const opts = {
      view: "daily",
      days: null,
      since: null,
      until: null,
      all: false,
      today: false,
      source: "cli",
      sourceExplicit: false,
      brainDir: null,
      projectFilter: null,
      modelFilter: null,
      limit: 15,
      noCache: false,
      json: false,
      csv: false,
      lang: null,
    };
    let sawView = false;
    let sawRange = false;

    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (!arg.startsWith("-")) {
        const lower = arg.toLowerCase();
        // Interactive menu triggers fall through to the LLM + SKILL.md (ask_question workflow)
        if (lower === "switch" || lower === "menu" || lower === "tui" || arg === "切换") {
          return null;
        }
        // Ergonomic source=all / src=app shorthand
        if (lower.startsWith("source=") || lower.startsWith("src=")) {
          const val = lower.slice(lower.indexOf("=") + 1);
          if (!STATS_VALID_SOURCES.has(val)) return null;
          opts.source = val;
          opts.sourceExplicit = true;
          continue;
        }
        // View shorthand (English + Chinese)
        const mapped = Object.hasOwn(STATS_VIEW_ALIASES, lower)
          ? STATS_VIEW_ALIASES[lower]
          : Object.hasOwn(STATS_VIEW_ALIASES, arg)
            ? STATS_VIEW_ALIASES[arg]
            : null;
        if (mapped) {
          if (sawView) return null;
          opts.view = mapped;
          sawView = true;
          continue;
        }
        // Range shorthand (7d, 14d, 30d, 2w, all, 全部)
        const range = parseShorthandRange(arg);
        if (range) {
          if (sawRange) return null;
          if (range.all) opts.all = true;
          else if (range.today) opts.today = true;
          else if (range.days) opts.days = range.days;
          sawRange = true;
          continue;
        }
        // Contains non-view freeform prose (e.g. "/stats why is cost high?") -> hand to LLM
        return null;
      }

      if (arg === "-i" || arg === "--interactive" || arg === "--tui" || arg === "--menu") {
        // Let the LLM handle interactive chat switching via ask_question
        return null;
      }
      if (arg === "--all") opts.all = true;
      else if (arg === "--today") opts.today = true;
      else if (arg === "--no-cache") opts.noCache = true;
      else if (arg === "--json") opts.json = true;
      else if (arg === "--csv") opts.csv = true;
      else if (arg === "--en") opts.lang = "en";
      else if (arg === "--zh") opts.lang = "zh";
      else if (arg.startsWith("--days=")) {
        const d = Number.parseInt(arg.slice("--days=".length), 10);
        if (!Number.isFinite(d) || d <= 0) return null;
        opts.days = d;
      } else if (arg === "--days" && rest[i + 1]) {
        const d = Number.parseInt(rest[++i], 10);
        if (!Number.isFinite(d) || d <= 0) return null;
        opts.days = d;
      } else if (arg.startsWith("--since=")) opts.since = arg.slice("--since=".length);
      else if (arg === "--since" && rest[i + 1]) opts.since = rest[++i];
      else if (arg.startsWith("--until=")) opts.until = arg.slice("--until=".length);
      else if (arg === "--until" && rest[i + 1]) opts.until = rest[++i];
      else if (arg.startsWith("--source=")) {
        opts.source = arg.slice("--source=".length);
        opts.sourceExplicit = true;
      } else if (arg === "--source" && rest[i + 1]) {
        opts.source = rest[++i];
        opts.sourceExplicit = true;
      }
      else if (arg.startsWith("--brain-dir=")) opts.brainDir = arg.slice("--brain-dir=".length);
      else if (arg === "--brain-dir" && rest[i + 1]) opts.brainDir = rest[++i];
      else if (arg.startsWith("--project=")) opts.projectFilter = arg.slice("--project=".length);
      else if (arg === "--project" && rest[i + 1]) opts.projectFilter = rest[++i];
      else if (arg.startsWith("--model=")) opts.modelFilter = arg.slice("--model=".length);
      else if (arg === "--model" && rest[i + 1]) opts.modelFilter = rest[++i];
      else if (arg.startsWith("--limit=")) {
        const lim = Number.parseInt(arg.slice("--limit=".length), 10);
        if (!Number.isFinite(lim) || lim <= 0) return null;
        opts.limit = lim;
      } else if (arg === "--limit" && rest[i + 1]) {
        const lim = Number.parseInt(rest[++i], 10);
        if (!Number.isFinite(lim) || lim <= 0) return null;
        opts.limit = lim;
      } else {
        return null;
      }
    }

    if (opts.today) opts.view = "today";
    return { command: "stats", opts };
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
 * Antigravity uses product-specific directories:
 * - CLI: `antigravity-cli/`
 * - IDE: `antigravity-ide/`
 * - Desktop App (Antigravity 2.0): `antigravity/`
 */
export function detectAntigravitySurface(payload) {
  if (!payload || typeof payload !== "object") return "unknown";
  const candidates = [payload.transcriptPath, payload.artifactDirectoryPath];
  for (const raw of candidates) {
    if (typeof raw !== "string" || !raw) continue;
    if (/(?:^|[\\/])antigravity-cli(?:[\\/]|$)/i.test(raw)) return "cli";
    if (/(?:^|[\\/])antigravity-ide(?:[\\/]|$)/i.test(raw)) return "ide";
    if (/(?:^|[\\/])antigravity(?:[\\/]|$)/i.test(raw)) return "app";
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

function makeInjectedSystemResult(markdown, rawInput = "") {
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
    markdown,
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

function makeHookResult(markdown, { deliveryMode, rawInput }) {
  if (deliveryMode === "inject") {
    return makeInjectedSystemResult(markdown, rawInput);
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

  const deliveryCtx = { deliveryMode, rawInput: payload.lastUserInput };

  if (parsed.command === "stats") {
    const { collectUsageStats, formatStatsCsv, renderStatsMarkdown } = await import("./stats.js");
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
      return makeHookResult(`\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``, deliveryCtx);
    }
    if (parsed.opts.csv) {
      return makeHookResult(
        `\`\`\`csv\n${formatStatsCsv(report, { limit: parsed.opts.limit }).trimEnd()}\n\`\`\``,
        deliveryCtx
      );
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
    const { resolveColorLevel } = await import("./ansi.js");
    const { getStateFilePath } = await import("./state.js");
    const { resolveTheme } = await import("./theme.js");
    const theme = resolveTheme(config.theme, config.colors, config.noColor);
    const effectiveColor = resolveColorLevel(config, theme, env);
    const statePath = getStateFilePath(env);
    const isEn = config.lang === "en";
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
    const isEn = config.lang === "en";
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
    const isEn = config.lang === "en";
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

function isMainEntry(metaUrl) {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(metaUrl);
  const argvPath = path.resolve(process.argv[1]);
  if (argvPath === selfPath) return true;
  try {
    return fs.realpathSync(argvPath) === fs.realpathSync(selfPath);
  } catch {
    return false;
  }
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
