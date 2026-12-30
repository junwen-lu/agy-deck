#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";

const STATS_VIEW_ALIASES = Object.freeze({
  daily: "daily",
  day: "daily",
  days: "daily",
  today: "today",
  weekly: "weekly",
  week: "weekly",
  weeks: "weekly",
  monthly: "monthly",
  month: "monthly",
  months: "monthly",
  models: "models",
  model: "models",
  projects: "projects",
  project: "projects",
  sessions: "sessions",
  session: "sessions",
});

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
  } else if (head === "/agy-deck") {
    if (tokens.length < 2) return null;
    const sub = tokens[1].toLowerCase();
    if (sub === "stats" || sub === "doctor" || sub === "config" || sub === "set" || sub === "unset") {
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

    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (!arg.startsWith("-")) {
        const mapped = Object.hasOwn(STATS_VIEW_ALIASES, arg.toLowerCase())
          ? STATS_VIEW_ALIASES[arg.toLowerCase()]
          : null;
        if (!mapped || sawView) {
          // Contains non-view freeform prose (e.g. "/stats why is cost high?") -> hand to LLM
          return null;
        }
        opts.view = mapped;
        sawView = true;
        continue;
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
      else if (arg.startsWith("--source=")) opts.source = arg.slice("--source=".length);
      else if (arg === "--source" && rest[i + 1]) opts.source = rest[++i];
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

  if (parsed.command === "stats") {
    const { collectUsageStats, formatStatsCsv, renderStatsMarkdown } = await import("./stats.js");
    const report = collectUsageStats({
      view: parsed.opts.view,
      days: parsed.opts.days,
      since: parsed.opts.since,
      until: parsed.opts.until,
      all: parsed.opts.all,
      source: parsed.opts.source,
      brainDir: parsed.opts.brainDir,
      projectFilter: parsed.opts.projectFilter,
      modelFilter: parsed.opts.modelFilter,
      useCache: !parsed.opts.noCache,
      env,
      config,
      nowMs,
    });

    if (parsed.opts.json) {
      return makeMarkdownTerminateResult(`\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\``);
    }
    if (parsed.opts.csv) {
      return makeMarkdownTerminateResult(`\`\`\`csv\n${formatStatsCsv(report, { limit: parsed.opts.limit }).trimEnd()}\n\`\`\``);
    }
    return makeMarkdownTerminateResult(
      renderStatsMarkdown(report, { config, limit: parsed.opts.limit })
    );
  }

  if (parsed.command === "config") {
    const printable = { ...config };
    delete printable.configPath;
    delete printable.configLoaded;
    return makeMarkdownTerminateResult(`\`\`\`json\n${JSON.stringify(printable, null, 2)}\n\`\`\``);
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
      `- **${isEn ? "Config" : "配置"}**: \`${config.configPath}\` (${config.configLoaded ? "loaded" : "default"})`,
      `- **${isEn ? "State" : "状态缓存"}**: \`${statePath}\``,
    ].join("\n");
    return makeMarkdownTerminateResult(md);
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
      return makeMarkdownTerminateResult(`**agy-deck ${parsed.command}**: ${res.error}`);
    }
    if (res.reset) {
      const msg = res.dryRun
        ? isEn
          ? `[dry-run] Would remove \`${res.configPath}\`.`
          : `[dry-run] 将删除配置文件 \`${res.configPath}\`。`
        : isEn
          ? `Reset configuration (\`${res.configPath}\`).`
          : `已重置为默认配置（\`${res.configPath}\`）。`;
      return makeMarkdownTerminateResult(`✦ ${msg}`);
    }
    const summary = res.unset
      ? isEn
        ? `Removed \`${res.keyPath}\` from \`${res.configPath}\`.`
        : `已从 \`${res.configPath}\` 移除 \`${res.keyPath}\`。`
      : isEn
        ? `Updated \`${res.keyPath} = ${JSON.stringify(res.value)}\` in \`${res.configPath}\`.`
        : `已更新 \`${res.keyPath} = ${JSON.stringify(res.value)}\` 至 \`${res.configPath}\`。`;
    return makeMarkdownTerminateResult(`✦ ${res.dryRun ? "[dry-run] " : ""}${summary}`);
  }

  return {};
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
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
