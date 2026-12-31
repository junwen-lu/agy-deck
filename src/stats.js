// Backward-compatible barrel re-exporting modular stats components
// (stats-args -> L0, stats-core & stats-render -> L2, stats-tui -> L3).

export {
  STATS_VALID_SOURCES,
  STATS_VIEW_ALIASES,
  VALID_STATS_VIEWS,
  formatLocalDateKey,
  normalizeStatsSource,
  parseLocalDateKeyStartMs,
  parseShorthandRange,
  parseStatsArgs,
  splitCommandArgs,
  toIsoWeekKey,
  toMonthKey,
} from "./stats-args.js";

export {
  collectUsageStats,
  formatModelDisplayName,
  formatStatsCsv,
  getStatsCachePath,
  parseFileUriToPath,
  resolveDateRange,
  resolveStatsRoots,
  scanTranscriptForStats,
} from "./stats-core.js";

export {
  formatStatsTokens,
  renderStatsMarkdown,
  renderStatsTable,
} from "./stats-render.js";

export {
  STATS_TUI_RANGES,
  STATS_TUI_SOURCES,
  STATS_TUI_VIEWS,
  applyStatsTuiKey,
  createStatsTuiState,
  renderStatsTuiFrame,
  runStatsTui,
} from "./stats-tui.js";
