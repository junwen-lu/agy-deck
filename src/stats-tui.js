import { resolveColorLevel, style } from "./ansi.js";
import { DEFAULT_CONFIG } from "./config.js";
import { renderStatsTable } from "./stats-render.js";
import { resolveTheme } from "./theme.js";

export const STATS_TUI_VIEWS = Object.freeze([
  { id: "today", zh: "今日", en: "Today" },
  { id: "daily", zh: "按天", en: "Daily" },
  { id: "weekly", zh: "按周", en: "Weekly" },
  { id: "monthly", zh: "按月", en: "Monthly" },
  { id: "models", zh: "模型", en: "Models" },
  { id: "projects", zh: "项目", en: "Projects" },
  { id: "sessions", zh: "会话", en: "Sessions" },
]);

export const STATS_TUI_RANGES = Object.freeze([
  { id: "7d", days: 7, all: false, zh: "近7天", en: "7d" },
  { id: "14d", days: 14, all: false, zh: "近14天", en: "14d" },
  { id: "30d", days: 30, all: false, zh: "近30天", en: "30d" },
  { id: "90d", days: 90, all: false, zh: "近90天", en: "90d" },
  { id: "all", days: null, all: true, zh: "全部历史", en: "All" },
]);

export const STATS_TUI_SOURCES = Object.freeze(["cli", "all", "app", "ide"]);

export function createStatsTuiState({
  view = "daily",
  days = null,
  all = false,
  since = null,
  until = null,
  source = "cli",
  lang = "zh",
} = {}) {
  const validView = STATS_TUI_VIEWS.some((v) => v.id === view) ? view : "daily";
  let rangeId = "7d";
  if (all) {
    rangeId = "all";
  } else if (typeof days === "number" && Number.isFinite(days)) {
    const exact = STATS_TUI_RANGES.find((r) => r.days === days);
    rangeId = exact ? exact.id : "7d";
  } else if (validView === "monthly") {
    rangeId = "all";
  } else if (validView === "weekly") {
    rangeId = "90d";
  }
  const validSource = STATS_TUI_SOURCES.includes(source) ? source : "cli";
  return {
    view: validView,
    rangeId,
    customDays:
      !all &&
      typeof days === "number" &&
      Number.isFinite(days) &&
      !STATS_TUI_RANGES.some((r) => r.days === days)
        ? days
        : null,
    since: typeof since === "string" && since.trim() ? since.trim() : null,
    until: typeof until === "string" && until.trim() ? until.trim() : null,
    source: validSource,
    lang: lang === "en" ? "en" : "zh",
  };
}

export function applyStatsTuiKey(state, key) {
  if (!key || typeof key !== "string") return { state, action: "noop" };

  if (key === "q" || key === "Q" || key === "\x03" || key === "\x1b") {
    return { state, action: "quit" };
  }
  if (key === "r" || key === "R") {
    return { state, action: "refresh" };
  }
  if (key >= "1" && key <= "7") {
    const idx = Number.parseInt(key, 10) - 1;
    const nextView = STATS_TUI_VIEWS[idx]?.id || state.view;
    // Switching explicitly to Today clears any initial --since/--until lock
    const clearBounds = nextView === "today";
    return {
      state: {
        ...state,
        view: nextView,
        ...(clearBounds ? { since: null, until: null } : {}),
      },
      action: "render",
    };
  }
  if (key === "\x1b[C" || key === "\x1bOC" || key === "\t" || key === "n" || key === "N") {
    const curIdx = STATS_TUI_VIEWS.findIndex((v) => v.id === state.view);
    const nextIdx = (curIdx + 1) % STATS_TUI_VIEWS.length;
    return { state: { ...state, view: STATS_TUI_VIEWS[nextIdx].id }, action: "render" };
  }
  if (
    key === "\x1b[D" ||
    key === "\x1bOD" ||
    key === "\x1b[Z" ||
    key === "h" ||
    key === "H" ||
    key === "p" ||
    key === "P"
  ) {
    const curIdx = STATS_TUI_VIEWS.findIndex((v) => v.id === state.view);
    const prevIdx = (curIdx - 1 + STATS_TUI_VIEWS.length) % STATS_TUI_VIEWS.length;
    return { state: { ...state, view: STATS_TUI_VIEWS[prevIdx].id }, action: "render" };
  }
  if (key === "t" || key === "T" || key === "d" || key === "D") {
    const curIdx = STATS_TUI_RANGES.findIndex((r) => r.id === state.rangeId);
    const nextRange = STATS_TUI_RANGES[(curIdx + 1) % STATS_TUI_RANGES.length];
    const nextView = state.view === "today" ? "daily" : state.view;
    return {
      state: {
        ...state,
        view: nextView,
        rangeId: nextRange.id,
        customDays: null,
        since: null,
        until: null,
      },
      action: "render",
    };
  }
  if (key === "s" || key === "S") {
    const curIdx = STATS_TUI_SOURCES.indexOf(state.source);
    const nextSource = STATS_TUI_SOURCES[(curIdx + 1) % STATS_TUI_SOURCES.length];
    return { state: { ...state, source: nextSource }, action: "render" };
  }
  if (key === "l" || key === "L") {
    return {
      state: { ...state, lang: state.lang === "en" ? "zh" : "en" },
      action: "render",
    };
  }
  return { state, action: "noop" };
}

export function renderStatsTuiFrame(
  report,
  tuiState,
  { config = DEFAULT_CONFIG, theme = null, env = process.env, limit = 15, width = null } = {}
) {
  const effectiveCfg = { ...config, lang: tuiState.lang };
  const resolvedTheme =
    theme || resolveTheme(effectiveCfg.theme, effectiveCfg.colors, effectiveCfg.noColor);
  const colorLevel = resolveColorLevel(effectiveCfg, resolvedTheme, env);
  const isEn = tuiState.lang === "en";
  const ascii = Boolean(effectiveCfg.ascii);

  const tabs = STATS_TUI_VIEWS.map((v, idx) => {
    const label = `${idx + 1} ${isEn ? v.en : v.zh}`;
    const active = v.id === tuiState.view;
    if (active) {
      return style(`[${label}]`, { color: resolvedTheme.model, isBold: true, colorLevel });
    }
    return style(` ${label} `, { color: resolvedTheme.muted, colorLevel });
  }).join(" ");

  const rangeSpec =
    STATS_TUI_RANGES.find((r) => r.id === tuiState.rangeId) || STATS_TUI_RANGES[0];
  const rangeLabel =
    tuiState.view === "today"
      ? isEn
        ? "Today"
        : "今日"
      : tuiState.since || tuiState.until
        ? `${tuiState.since || "..."}–${tuiState.until || "..."}`
        : tuiState.customDays
          ? `${tuiState.customDays}d`
          : isEn
            ? rangeSpec.en
            : rangeSpec.zh;
  const sourceLabels = isEn
    ? { cli: "CLI", app: "App", ide: "IDE", all: "All" }
    : { cli: "CLI", app: "App", ide: "IDE", all: "全部端" };
  const metaBar = [
    `${style(isEn ? "Range: " : "范围: ", { color: resolvedTheme.label, colorLevel })}${style(rangeLabel, { color: resolvedTheme.warn, isBold: true, colorLevel })}`,
    `${style(isEn ? "Source: " : "来源: ", { color: resolvedTheme.label, colorLevel })}${style(sourceLabels[tuiState.source] || tuiState.source, { color: resolvedTheme.ok, isBold: true, colorLevel })}`,
    `${style(isEn ? "Lang: " : "语言: ", { color: resolvedTheme.label, colorLevel })}${style(isEn ? "EN" : "中文", { color: resolvedTheme.text, colorLevel })}`,
  ].join(style(ascii ? " | " : " · ", { color: resolvedTheme.sep, colorLevel }));

  const table = renderStatsTable(report, {
    config: effectiveCfg,
    theme: resolvedTheme,
    env,
    limit,
    width,
  });

  const footer = style(
    isEn
      ? "Keys: ←/→ or 1-7 View · t Range · s Source · l Lang · r Refresh · q Quit"
      : "快捷键：←/→ 或 1-7 切视图 · t 切范围 · s 切来源 · l 切中英文 · r 刷新 · q 退出",
    { color: resolvedTheme.muted, colorLevel }
  );

  return [tabs, metaBar, "", table, "", footer].join("\n");
}

/**
 * Run interactive keyboard-driven stats TUI with guaranteed terminal cleanup on errors/signals.
 */
export async function runStatsTui({
  initialState,
  loadReport,
  config = DEFAULT_CONFIG,
  theme = null,
  limit = 15,
  width = null,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  let tuiState = initialState;

  if (!stdin?.isTTY || !stdout?.isTTY) {
    const rep = loadReport(tuiState, { forceRefresh: false });
    const frame = renderStatsTuiFrame(rep, tuiState, { config, theme, limit, width });
    stdout.write(`${frame}\n`);
    return;
  }

  await new Promise((resolve, reject) => {
    let cleaned = false;
    const cleanup = (err = null) => {
      if (cleaned) return;
      cleaned = true;
      stdin.removeListener("data", onData);
      stdout.removeListener("resize", onResize);
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      if (typeof stdin.setRawMode === "function") {
        try {
          stdin.setRawMode(false);
        } catch {
          // Ignore raw-mode restore errors
        }
      }
      try {
        stdin.pause();
      } catch {
        // Ignore pause errors
      }
      try {
        stdout.write("\x1b[?25h\x1b[?1049l");
      } catch {
        // Ignore terminal restore errors
      }
      if (err) reject(err);
      else resolve();
    };

    const draw = ({ forceRefresh = false } = {}) => {
      try {
        const rep = loadReport(tuiState, { forceRefresh });
        const frame = renderStatsTuiFrame(rep, tuiState, { config, theme, limit, width });
        stdout.write(`\x1b[2J\x1b[H${frame}\n`);
      } catch (err) {
        cleanup(err);
      }
    };

    const onSignal = () => cleanup();
    const onResize = () => draw();
    const onData = (buf) => {
      try {
        const key = buf.toString("utf8");
        const { state: nextState, action } = applyStatsTuiKey(tuiState, key);
        if (action === "quit") {
          cleanup();
          return;
        }
        if (action === "refresh") {
          draw({ forceRefresh: true });
          return;
        }
        if (action === "render") {
          tuiState = nextState;
          draw();
        }
      } catch (err) {
        cleanup(err);
      }
    };

    stdout.write("\x1b[?1049h\x1b[?25l");
    if (typeof stdin.setRawMode === "function") {
      try {
        stdin.setRawMode(true);
      } catch {
        // Continue gracefully if raw mode is unavailable
      }
    }
    stdin.resume();
    stdin.on("data", onData);
    stdout.on("resize", onResize);
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    draw();
  });
}
