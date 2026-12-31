// Shared pure argument, date-key, and view/source validation helpers for `stats`
// across both CLI (`commands.js`) and PreInvocation hook (`hook.js`).
// L0 module: zero local or Node built-in dependencies for ultra-fast hook startup.

export const VALID_STATS_VIEWS = Object.freeze([
  "daily",
  "today",
  "weekly",
  "monthly",
  "models",
  "projects",
  "sessions",
]);

export const STATS_VIEW_ALIASES = Object.freeze({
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

export const STATS_VALID_SOURCES = Object.freeze(["cli", "app", "ide", "all"]);

const VALID_SOURCES_SET = new Set(STATS_VALID_SOURCES);

const GLOBAL_VALUE_FLAGS = new Set([
  "--config",
  "--theme",
  "--bar-style",
  "--color-level",
  "--width",
  "--quota-mode",
]);

const GLOBAL_BOOL_FLAGS = new Set([
  "--no-color",
  "--ascii",
  "--compact",
  "--workspace",
  "--no-model",
]);

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function formatLocalDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseLocalDateKeyStartMs(dateStr) {
  if (typeof dateStr !== "string") return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number.parseInt(m[1], 10);
  const mo = Number.parseInt(m[2], 10);
  const d = Number.parseInt(m[3], 10);
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt.getTime();
}

export function toIsoWeekKey(dateKey) {
  const startMs = parseLocalDateKeyStartMs(dateKey);
  if (startMs === null) return dateKey;
  const d = new Date(startMs);
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc - yearStart) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${pad2(weekNo)}`;
}

export function toMonthKey(dateKey) {
  return typeof dateKey === "string" && dateKey.length >= 7 ? dateKey.slice(0, 7) : dateKey;
}

export function normalizeStatsSource(raw) {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  return VALID_SOURCES_SET.has(lower) ? lower : null;
}

export function parseShorthandRange(token) {
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "all" || trimmed === "全部" || trimmed === "全部历史") {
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

export function splitCommandArgs(raw) {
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

function readFlagValue(tokens, index, flagName, inlineValue) {
  if (inlineValue !== null) {
    if (!inlineValue) {
      return { ok: false, error: `missing value for ${flagName}`, nextIndex: index };
    }
    return { ok: true, value: inlineValue, nextIndex: index };
  }
  const next = tokens[index + 1];
  if (!next || next.startsWith("-")) {
    return { ok: false, error: `missing value for ${flagName}`, nextIndex: index };
  }
  return { ok: true, value: next, nextIndex: index + 1 };
}

/**
 * Unified parser and validator for `stats` command tokens.
 * - `allowGlobalFlags`: true for CLI (`commands.js`) to skip shared global flags like `--theme` / `--no-color`.
 * - `rejectInteractive`: true for `hook.js` so `-i` / `switch` / `menu` fall through to the LLM.
 * - `rejectDuplicateViewOrRange`: true for `hook.js` so natural-language prose never gets mis-intercepted.
 */
export function parseStatsArgs(
  tokens,
  {
    allowGlobalFlags = false,
    rejectInteractive = false,
    rejectDuplicateViewOrRange = false,
    defaultLimit = 15,
  } = {}
) {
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
    limit: defaultLimit,
    limitExplicit: false,
    noCache: false,
    json: false,
    csv: false,
    interactive: false,
    lang: null,
  };

  let sawView = false;
  let sawRange = false;

  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i];
    if (!arg) continue;

    if (!arg.startsWith("-")) {
      const trimmed = arg.trim();
      const lower = trimmed.toLowerCase();

      if (lower === "switch" || lower === "menu" || lower === "tui" || trimmed === "切换") {
        if (rejectInteractive) {
          return { ok: false, isInteractiveTrigger: true, error: `interactive trigger "${arg}"` };
        }
        opts.interactive = true;
        continue;
      }

      if (lower.startsWith("source=") || lower.startsWith("src=")) {
        const rawSrc = trimmed.slice(trimmed.indexOf("=") + 1);
        const normSrc = normalizeStatsSource(rawSrc);
        if (!normSrc) {
          return {
            ok: false,
            error: `invalid source "${rawSrc}". Valid sources: ${STATS_VALID_SOURCES.join(", ")}.`,
          };
        }
        opts.source = normSrc;
        opts.sourceExplicit = true;
        continue;
      }

      const mapped = Object.hasOwn(STATS_VIEW_ALIASES, lower)
        ? STATS_VIEW_ALIASES[lower]
        : Object.hasOwn(STATS_VIEW_ALIASES, trimmed)
          ? STATS_VIEW_ALIASES[trimmed]
          : null;
      if (mapped) {
        if (rejectDuplicateViewOrRange && sawView) {
          return { ok: false, error: `duplicate view "${arg}"` };
        }
        opts.view = mapped;
        sawView = true;
        continue;
      }

      const range = parseShorthandRange(trimmed);
      if (range) {
        if (rejectDuplicateViewOrRange && sawRange) {
          return { ok: false, error: `duplicate range "${arg}"` };
        }
        if (range.all) opts.all = true;
        else if (range.today) opts.today = true;
        else if (range.days) opts.days = range.days;
        sawRange = true;
        continue;
      }

      return {
        ok: false,
        error: `unknown view "${arg}". Valid views: ${VALID_STATS_VIEWS.join(", ")}.`,
      };
    }

    if (arg === "-i" || arg === "--interactive" || arg === "--tui" || arg === "--menu") {
      if (rejectInteractive) {
        return { ok: false, isInteractiveTrigger: true, error: `interactive flag "${arg}"` };
      }
      opts.interactive = true;
      continue;
    }

    if (arg === "--all") {
      opts.all = true;
      continue;
    }
    if (arg === "--today") {
      opts.today = true;
      continue;
    }
    if (arg === "--no-cache") {
      opts.noCache = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    if (arg === "--csv") {
      opts.csv = true;
      continue;
    }
    if (arg === "--en") {
      opts.lang = "en";
      continue;
    }
    if (arg === "--zh") {
      opts.lang = "zh";
      continue;
    }

    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const inlineVal = eq > 0 ? arg.slice(eq + 1) : null;

    if (allowGlobalFlags) {
      if (GLOBAL_BOOL_FLAGS.has(arg)) continue;
      if (GLOBAL_VALUE_FLAGS.has(flag)) {
        if (inlineVal === null && tokens[i + 1] && !tokens[i + 1].startsWith("-")) {
          i++;
        }
        continue;
      }
    }

    if (flag === "--days") {
      const res = readFlagValue(tokens, i, "--days", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      if (!/^\d+$/.test(res.value)) {
        return { ok: false, error: `invalid --days value "${res.value}" (expected positive integer)` };
      }
      const d = Number.parseInt(res.value, 10);
      if (!Number.isFinite(d) || d <= 0 || d > 3650) {
        return { ok: false, error: `invalid --days value "${res.value}" (expected 1..3650)` };
      }
      opts.days = d;
      continue;
    }

    if (flag === "--since") {
      const res = readFlagValue(tokens, i, "--since", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      if (parseLocalDateKeyStartMs(res.value) === null) {
        return { ok: false, error: `invalid --since date "${res.value}" (expected YYYY-MM-DD)` };
      }
      opts.since = res.value.trim();
      continue;
    }

    if (flag === "--until") {
      const res = readFlagValue(tokens, i, "--until", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      if (parseLocalDateKeyStartMs(res.value) === null) {
        return { ok: false, error: `invalid --until date "${res.value}" (expected YYYY-MM-DD)` };
      }
      opts.until = res.value.trim();
      continue;
    }

    if (flag === "--source") {
      const res = readFlagValue(tokens, i, "--source", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      const normSrc = normalizeStatsSource(res.value);
      if (!normSrc) {
        return {
          ok: false,
          error: `invalid --source "${res.value}". Valid sources: ${STATS_VALID_SOURCES.join(", ")}.`,
        };
      }
      opts.source = normSrc;
      opts.sourceExplicit = true;
      continue;
    }

    if (flag === "--brain-dir") {
      const res = readFlagValue(tokens, i, "--brain-dir", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      opts.brainDir = res.value;
      continue;
    }

    if (flag === "--project") {
      const res = readFlagValue(tokens, i, "--project", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      opts.projectFilter = res.value;
      continue;
    }

    if (flag === "--model" || flag === "--model-filter") {
      const res = readFlagValue(tokens, i, flag, inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      opts.modelFilter = res.value;
      continue;
    }

    if (flag === "--limit") {
      const res = readFlagValue(tokens, i, "--limit", inlineVal);
      if (!res.ok) return { ok: false, error: res.error };
      i = res.nextIndex;
      if (!/^\d+$/.test(res.value)) {
        return { ok: false, error: `invalid --limit value "${res.value}" (expected positive integer)` };
      }
      const lim = Number.parseInt(res.value, 10);
      if (!Number.isFinite(lim) || lim <= 0) {
        return { ok: false, error: `invalid --limit value "${res.value}" (expected positive integer)` };
      }
      opts.limit = lim;
      opts.limitExplicit = true;
      continue;
    }

    return { ok: false, error: `unknown option "${arg}"` };
  }

  if (opts.today) opts.view = "today";
  return { ok: true, opts };
}
