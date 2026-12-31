import { resolveColorLevel, style, visibleWidth } from "./ansi.js";
import { DEFAULT_CONFIG } from "./config.js";
import { formatTokens } from "./format.js";
import { formatUsd } from "./pricing.js";
import { resolveTheme } from "./theme.js";

function padRightVisible(str, width) {
  const w = visibleWidth(str);
  return w >= width ? str : `${str}${" ".repeat(width - w)}`;
}

function padLeftVisible(str, width) {
  const w = visibleWidth(str);
  return w >= width ? str : `${" ".repeat(width - w)}${str}`;
}

function truncateVisible(str, maxWidth) {
  if (visibleWidth(str) <= maxWidth) return str;
  if (maxWidth <= 1) return "…";
  let out = "";
  let w = 0;
  for (const ch of str) {
    const cw = visibleWidth(ch);
    if (w + cw > maxWidth - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

export function formatStatsTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "0";
  if (n >= 1_000_000_000) {
    const b = n / 1_000_000_000;
    const s = b >= 100 ? b.toFixed(0) : b >= 10 ? b.toFixed(1) : b.toFixed(2);
    return `${s.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "")}B`;
  }
  return formatTokens(n);
}

function renderShareBar(ratio, width, { theme, colorLevel, ascii, isPeak = false }) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * width)) : 0;
  const empty = Math.max(0, width - filled);
  const fillChar = ascii ? "#" : "■";
  const emptyChar = ascii ? "-" : colorLevel === "none" ? "□" : "■";
  const fillColor = isPeak ? theme.warn : theme.ok;
  const fillPart = filled > 0 ? style(fillChar.repeat(filled), { color: fillColor, colorLevel }) : "";
  const emptyPart =
    empty > 0
      ? style(emptyChar.repeat(empty), {
          color: ascii ? theme.muted : theme.barTrackBg ?? theme.muted,
          colorLevel,
        })
      : "";
  return `${fillPart}${emptyPart}`;
}

function formatPctCell(pct) {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "-";
  return `${pct.toFixed(1)}%`;
}

function formatRangeTitle(meta, isEn, ascii = false) {
  if (meta.view === "today") {
    return isEn ? `Today (${meta.since})` : `今日 (${meta.since})`;
  }
  if (!meta.since && !meta.until) {
    return isEn ? "All Time" : "全部历史";
  }
  if (meta.since && meta.until) {
    return `${meta.since}${ascii ? " - " : " – "}${meta.until}`;
  }
  if (meta.since) {
    return isEn ? `Since ${meta.since}` : `${meta.since} 至今`;
  }
  return isEn ? `Until ${meta.until}` : `截至 ${meta.until}`;
}

/**
 * Truncate large project lists to `limit` rows and fold remaining projects into a single
 * summary row so tables stay readable and totals remain internally consistent.
 */
function sliceProjectsWithOverflow(projects, limit, isEn) {
  const safeLimit = Math.max(1, limit);
  if (projects.length <= safeLimit) {
    return { rows: projects, overflowRow: null };
  }
  const visible = projects.slice(0, safeLimit);
  const rest = projects.slice(safeLimit);
  let sessions = 0;
  let turns = 0;
  let calls = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreateTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  for (const r of rest) {
    sessions += r.sessions;
    turns += r.turns;
    calls += r.calls;
    inputTokens += r.inputTokens;
    cacheReadTokens += r.cacheReadTokens;
    cacheCreateTokens += r.cacheCreateTokens;
    outputTokens += r.outputTokens;
    costUsd += r.costUsd;
  }
  const promptTokens = inputTokens + cacheReadTokens + cacheCreateTokens;
  const overflowRow = {
    key: "__other__",
    label: isEn ? `… ${rest.length} more projects` : `… 其他 ${rest.length} 个项目`,
    sessions,
    turns,
    calls,
    inputTokens,
    cacheReadTokens,
    cacheCreateTokens,
    outputTokens,
    promptTokens,
    totalTokens: promptTokens + outputTokens,
    cacheHitPct: promptTokens > 0 ? (cacheReadTokens / promptTokens) * 100 : null,
    costUsd,
    isOverflow: true,
  };
  return { rows: visible, overflowRow };
}

function resolveTableWidth(width, env) {
  if (typeof width === "number" && Number.isFinite(width) && width > 20) {
    return Math.floor(width);
  }
  const envCols = Number.parseInt(env?.COLUMNS || "", 10);
  if (Number.isFinite(envCols) && envCols > 20) return envCols;
  if (typeof process.stdout?.columns === "number" && process.stdout.columns > 20) {
    return process.stdout.columns;
  }
  return 110;
}

function fitColumnsToWidth(allCols, maxWidth) {
  const totalWidth = (cols) =>
    cols.reduce((sum, c) => sum + c.width, 0) + Math.max(0, cols.length - 1) * 2;

  let active = allCols.map((c) => ({ ...c }));

  // Step 1: shrink flexible first column down to its minWidth
  if (totalWidth(active) > maxWidth && active[0]?.minWidth) {
    const excess = totalWidth(active) - maxWidth;
    const shrink = Math.min(excess, Math.max(0, active[0].width - active[0].minWidth));
    active[0].width -= shrink;
  }

  // Step 2: drop optional columns in ascending dropPriority order until the table fits
  while (totalWidth(active) > maxWidth) {
    let victimIdx = -1;
    let lowestPriority = Infinity;
    for (let i = 0; i < active.length; i++) {
      const p = active[i].dropPriority;
      if (typeof p === "number" && p < lowestPriority) {
        lowestPriority = p;
        victimIdx = i;
      }
    }
    if (victimIdx < 0) break;
    active.splice(victimIdx, 1);
  }

  // Step 3: reclaim any slack freed by dropping optional columns back into the primary label column
  if (active[0] && allCols[0] && active[0].width < allCols[0].width) {
    const slack = maxWidth - totalWidth(active);
    if (slack > 0) {
      active[0].width = Math.min(allCols[0].width, active[0].width + slack);
    }
  }

  return active;
}

export function renderStatsTable(
  report,
  { config = DEFAULT_CONFIG, theme = null, env = process.env, limit = 15, width = null } = {}
) {
  const resolvedTheme = theme || resolveTheme(config.theme, config.colors, config.noColor);
  const colorLevel = resolveColorLevel(config, resolvedTheme, env);
  const isEn = (config.lang || "zh") === "en";
  const ascii = Boolean(config.ascii);
  const dot = style(ascii ? " | " : " · ", { color: resolvedTheme.sep, colorLevel });
  const termWidth = resolveTableWidth(width, env);

  const { meta, totals } = report;
  const lines = [];

  // Header
  const icon = ascii ? "*" : "✦";
  const titlePrefix = style(`${icon} agy-deck`, {
    color: resolvedTheme.model,
    isBold: true,
    colorLevel,
  });
  const titleLabel = style(
    isEn
      ? ` Usage Stats (${formatRangeTitle(meta, true, ascii)})`
      : ` 用量与账单统计（${formatRangeTitle(meta, false, ascii)}）`,
    { color: resolvedTheme.text, isBold: true, colorLevel }
  );
  const filterTags = [];
  if (meta.source && meta.source !== "cli") filterTags.push(`source=${meta.source}`);
  if (meta.projectFilter) filterTags.push(`project=${meta.projectFilter}`);
  if (meta.modelFilter) filterTags.push(`model=${meta.modelFilter}`);
  const filterSuffix =
    filterTags.length > 0
      ? ` ${style(`[${filterTags.join(", ")}]`, { color: resolvedTheme.muted, colorLevel })}`
      : "";
  lines.push(`${titlePrefix}${titleLabel}${filterSuffix}`);

  if (totals.calls === 0) {
    lines.push(
      style(
        isEn
          ? "No usage records found for this filter/time range."
          : "当前筛选条件下未找到用量记录。",
        { color: resolvedTheme.muted, colorLevel }
      )
    );
    return lines.join("\n");
  }

  // Hero KPI summary lines
  const costText = style(formatUsd(totals.costUsd), {
    color: resolvedTheme.warn,
    isBold: true,
    colorLevel,
  });
  const savedText = style(formatUsd(totals.cacheSavedUsd), {
    color: resolvedTheme.ok,
    isBold: true,
    colorLevel,
  });
  const hitText = style(formatPctCell(totals.cacheHitPct), {
    color: resolvedTheme.text,
    isBold: true,
    colorLevel,
  });

  const kpi1 = [
    `${style(isEn ? "Est. Cost " : "等值费用 ", { color: resolvedTheme.label, colorLevel })}${costText}`,
    `${style(isEn ? "Cache Saved " : "缓存省下 ", { color: resolvedTheme.label, colorLevel })}${savedText}`,
    `${style(isEn ? "Cache Hit " : "缓存命中 ", { color: resolvedTheme.label, colorLevel })}${hitText}`,
    style(
      isEn
        ? `${totals.sessions} sessions · ${totals.turns} turns · ${totals.calls} calls`
        : `${totals.sessions} 会话 · ${totals.turns} 轮 · ${totals.calls} 次调用`,
      { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel }
    ),
  ].join(dot);

  const upSym = ascii ? "in:" : "↑";
  const cacheSym = ascii ? "cache:" : "⚡";
  const downSym = ascii ? "out:" : "↓";
  const kpi2 = [
    `${style(isEn ? `${upSym}Input ` : `${upSym}输入 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.inputTokens), { color: resolvedTheme.text, isBold: true, colorLevel })}`,
    `${style(isEn ? `${cacheSym}Cache Read ` : `${cacheSym}缓存读 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.cacheReadTokens), { color: resolvedTheme.text, isBold: true, colorLevel })}`,
    `${style(isEn ? `${downSym}Output ` : `${downSym}输出 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.outputTokens), { color: resolvedTheme.text, isBold: true, colorLevel })}`,
    `${style(isEn ? "Total " : "总计 ", { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.totalTokens), { color: resolvedTheme.model, isBold: true, colorLevel })}`,
  ].join(dot);

  lines.push(kpi1);
  lines.push(kpi2);
  lines.push("");

  // Select primary rows based on view
  const view = meta.view || "daily";
  let rows = report.daily;
  let overflowRow = null;
  let firstColHeader = isEn ? "Date" : "日期";
  let firstColWidth = 12;
  let firstColMin = 10;

  if (view === "weekly") {
    rows = report.weekly;
    firstColHeader = isEn ? "Week" : "周期";
    firstColWidth = 10;
    firstColMin = 8;
  } else if (view === "monthly") {
    rows = report.monthly;
    firstColHeader = isEn ? "Month" : "月份";
    firstColWidth = 10;
    firstColMin = 8;
  } else if (view === "models") {
    rows = report.models;
    firstColHeader = isEn ? "Model" : "模型";
    firstColWidth = 26;
    firstColMin = 16;
  } else if (view === "projects") {
    const sliced = sliceProjectsWithOverflow(report.projects, limit, isEn);
    rows = sliced.rows;
    overflowRow = sliced.overflowRow;
    firstColHeader = isEn ? "Project" : "项目";
    firstColWidth = 24;
    firstColMin = 14;
  } else if (view === "sessions") {
    rows = report.sessions.slice(0, Math.max(1, limit));
    firstColHeader = isEn ? "Session" : "会话 (项目)";
    firstColWidth = termWidth >= 100 ? 36 : 28;
    firstColMin = 20;
  }

  const maxCost = rows.reduce((m, r) => Math.max(m, r.costUsd), 0);
  const barWidth = 8;

  const colDefs =
    view === "models"
      ? [
          { key: "label", header: firstColHeader, width: firstColWidth, minWidth: firstColMin, align: "left" },
          { key: "calls", header: isEn ? "Calls" : "调用", width: 6, align: "right", dropPriority: 20 },
          { key: "input", header: isEn ? "Input" : "输入", width: 7, align: "right", dropPriority: 30 },
          { key: "cache", header: isEn ? "Cache" : "缓存读", width: 8, align: "right", dropPriority: 40 },
          { key: "output", header: isEn ? "Output" : "输出", width: 7, align: "right", dropPriority: 35 },
          { key: "hit", header: isEn ? "Hit" : "命中率", width: 7, align: "right", dropPriority: 25 },
          { key: "cost", header: isEn ? "Cost" : "费用", width: 9, align: "right" },
          { key: "bar", header: isEn ? "Share" : "占比", width: barWidth, align: "left", dropPriority: 10 },
        ]
      : view === "sessions"
        ? [
            { key: "label", header: firstColHeader, width: firstColWidth, minWidth: firstColMin, align: "left" },
            { key: "date", header: isEn ? "Date" : "日期", width: 10, align: "left", dropPriority: 20 },
            { key: "turns", header: isEn ? "Turns" : "轮次", width: 5, align: "right", dropPriority: 15 },
            { key: "tokens", header: isEn ? "Tokens" : "总Token", width: 8, align: "right", dropPriority: 30 },
            { key: "hit", header: isEn ? "Hit" : "命中率", width: 7, align: "right", dropPriority: 25 },
            { key: "cost", header: isEn ? "Cost" : "费用", width: 9, align: "right" },
            { key: "bar", header: isEn ? "Share" : "占比", width: barWidth, align: "left", dropPriority: 10 },
          ]
        : [
            { key: "label", header: firstColHeader, width: firstColWidth, minWidth: firstColMin, align: "left" },
            { key: "sess", header: isEn ? "Sess" : "会话", width: 5, align: "right", dropPriority: 25 },
            { key: "turns", header: isEn ? "Turns" : "轮次", width: 6, align: "right", dropPriority: 20 },
            { key: "input", header: isEn ? "Input" : "输入", width: 7, align: "right", dropPriority: 30 },
            { key: "cache", header: isEn ? "Cache" : "缓存读", width: 8, align: "right", dropPriority: 40 },
            { key: "output", header: isEn ? "Output" : "输出", width: 7, align: "right", dropPriority: 35 },
            { key: "hit", header: isEn ? "Hit" : "命中率", width: 7, align: "right", dropPriority: 15 },
            { key: "cost", header: isEn ? "Cost" : "费用", width: 9, align: "right" },
            { key: "bar", header: isEn ? "Dist" : "分布", width: barWidth, align: "left", dropPriority: 10 },
          ];

  const cols = fitColumnsToWidth(colDefs, termWidth);

  const rowToCellMap = (row, { isTotal = false } = {}) => {
    if (view === "models") {
      return {
        label: row.label,
        calls: row.calls,
        input: formatStatsTokens(row.inputTokens),
        cache: formatStatsTokens(row.cacheReadTokens),
        output: formatStatsTokens(row.outputTokens),
        hit: formatPctCell(row.cacheHitPct),
        cost: formatUsd(row.costUsd),
        bar: isTotal ? "" : row._bar || "",
      };
    }
    if (view === "sessions") {
      const sessLabel = row.title
        ? `${row.label} ${row.project} · ${row.title}`
        : `${row.label} ${row.project}`;
      return {
        label: sessLabel,
        date: row.lastDay || "-",
        turns: row.turns,
        tokens: formatStatsTokens(row.totalTokens),
        hit: formatPctCell(row.cacheHitPct),
        cost: formatUsd(row.costUsd),
        bar: row._bar || "",
      };
    }
    return {
      label: row.label,
      sess: row.sessions,
      turns: row.turns,
      input: formatStatsTokens(row.inputTokens),
      cache: formatStatsTokens(row.cacheReadTokens),
      output: formatStatsTokens(row.outputTokens),
      hit: formatPctCell(row.cacheHitPct),
      cost: formatUsd(row.costUsd),
      bar: isTotal ? "" : row._bar || "",
    };
  };

  // Expand numeric column widths dynamically when large values exceed baseline width so rows stay flush
  const displayRows = overflowRow ? [...rows, overflowRow] : rows;
  const sampleMaps = displayRows.map((r) => rowToCellMap(r));
  if (view !== "sessions" && rows.length > 0) {
    sampleMaps.push(rowToCellMap({ ...totals, label: isEn ? "Total" : "合计" }, { isTotal: true }));
  }
  for (const col of cols) {
    if (col.align !== "right") continue;
    let widest = Math.max(col.width, visibleWidth(col.header));
    for (const m of sampleMaps) {
      const w = visibleWidth(String(m[col.key] ?? ""));
      if (w > widest) widest = w;
    }
    col.width = widest;
  }

  const formatRowCells = (cellMap, stylerMap = {}) =>
    cols
      .map((col) => {
        const rawVal = String(cellMap[col.key] ?? "");
        const trimmed =
          col.key === "bar"
            ? rawVal
            : col.align === "left"
              ? truncateVisible(rawVal, col.width)
              : rawVal;
        const styler = stylerMap[col.key];
        const styled = styler ? styler(trimmed) : trimmed;
        return col.align === "right"
          ? padLeftVisible(styled, col.width)
          : padRightVisible(styled, col.width);
      })
      .join("  ");

  const headerMap = {};
  const headerStylers = {};
  for (const c of cols) {
    headerMap[c.key] = c.header;
    headerStylers[c.key] = (s) => style(s, { color: resolvedTheme.label, isBold: true, colorLevel });
  }
  const headerLine = formatRowCells(headerMap, headerStylers);
  const ruleChar = ascii ? "-" : "─";
  const ruleWidth = visibleWidth(headerLine);
  const ruleLine = style(ruleChar.repeat(ruleWidth), { color: resolvedTheme.sep, colorLevel });

  lines.push(headerLine);
  lines.push(ruleLine);

  const valStyler = (s) => style(s, { color: resolvedTheme.text, colorLevel });
  const dimStyler = (s) =>
    style(s, { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel });
  const mutedStyler = (s) => style(s, { color: resolvedTheme.muted, colorLevel });

  for (const row of displayRows) {
    const isOverflow = Boolean(row.isOverflow);
    const ratio = maxCost > 0 && !isOverflow ? row.costUsd / maxCost : 0;
    const isPeak = !isOverflow && rows.length > 1 && row.costUsd === maxCost && maxCost > 0;
    const bar = isOverflow
      ? ""
      : renderShareBar(ratio, barWidth, {
          theme: resolvedTheme,
          colorLevel,
          ascii,
          isPeak,
        });
    const costStyler = (s) =>
      style(s, {
        color: isOverflow ? resolvedTheme.muted : isPeak ? resolvedTheme.warn : resolvedTheme.text,
        isBold: isPeak,
        colorLevel,
      });

    const cellMap = rowToCellMap({ ...row, _bar: bar });
    const stylerMap = isOverflow
      ? {
          label: mutedStyler,
          sess: mutedStyler,
          turns: mutedStyler,
          input: mutedStyler,
          cache: mutedStyler,
          output: mutedStyler,
          hit: mutedStyler,
          cost: costStyler,
        }
      : view === "models"
        ? {
            label: (s) => style(s, { color: resolvedTheme.model, isBold: true, colorLevel }),
            calls: dimStyler,
            input: valStyler,
            cache: valStyler,
            output: valStyler,
            hit: dimStyler,
            cost: costStyler,
          }
        : view === "sessions"
          ? {
              label: valStyler,
              date: dimStyler,
              turns: dimStyler,
              tokens: valStyler,
              hit: dimStyler,
              cost: costStyler,
            }
          : {
              label: valStyler,
              sess: dimStyler,
              turns: dimStyler,
              input: valStyler,
              cache: valStyler,
              output: valStyler,
              hit: dimStyler,
              cost: costStyler,
            };

    lines.push(formatRowCells(cellMap, stylerMap));
  }

  // Footer totals row (for time / model / project views)
  if (view !== "sessions" && rows.length > 0) {
    lines.push(ruleLine);
    const totalLabel = isEn ? "Total" : "合计";
    const boldVal = (s) => style(s, { color: resolvedTheme.text, isBold: true, colorLevel });
    const boldCost = (s) => style(s, { color: resolvedTheme.warn, isBold: true, colorLevel });
    const totalMap = rowToCellMap({ ...totals, label: totalLabel }, { isTotal: true });
    const totalStylers = {};
    for (const c of cols) {
      if (c.key === "bar") continue;
      totalStylers[c.key] = c.key === "cost" ? boldCost : boldVal;
    }
    lines.push(formatRowCells(totalMap, totalStylers));
  }

  // Digest footer: top models & top projects on date-based views
  if (view === "daily" || view === "today" || view === "weekly" || view === "monthly") {
    lines.push("");
    if (report.models.length > 0) {
      const topModels = report.models
        .slice(0, 3)
        .map((m) => {
          const share = totals.costUsd > 0 ? Math.round((m.costUsd / totals.costUsd) * 100) : 0;
          return `${style(m.label, { color: resolvedTheme.model, colorLevel })} ${style(`${share}% (${formatUsd(m.costUsd)})`, { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel })}`;
        })
        .join(dot);
      lines.push(
        `${style(isEn ? "Top Models: " : "主力模型: ", { color: resolvedTheme.label, colorLevel })}${topModels}`
      );
    }
    if (report.projects.length > 0) {
      const topProjects = report.projects
        .slice(0, 3)
        .map((p) => {
          const share = totals.costUsd > 0 ? Math.round((p.costUsd / totals.costUsd) * 100) : 0;
          return `${style(p.label, { color: resolvedTheme.text, colorLevel })} ${style(`${share}% (${formatUsd(p.costUsd)})`, { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel })}`;
        })
        .join(dot);
      lines.push(
        `${style(isEn ? "Top Projects: " : "主力项目: ", { color: resolvedTheme.label, colorLevel })}${topProjects}`
      );
    }
  }

  return lines.join("\n");
}

function escapeMdCell(val) {
  return String(val ?? "")
    .replace(/\|/g, "\\|")
    .replace(/~/g, "\\~")
    .replace(/\r?\n/g, " ");
}

function renderMdBar(ratio, width = 8) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = clamped > 0 ? Math.max(1, Math.round(clamped * width)) : 0;
  const empty = Math.max(0, width - filled);
  return `\`${"■".repeat(filled)}${"□".repeat(empty)}\``;
}

function formatMdShare(costUsd, totalCostUsd) {
  const pct = totalCostUsd > 0 ? Math.round((costUsd / totalCostUsd) * 100) : 0;
  return `${pct}%`;
}

function renderMdSwitchHint(isEn) {
  return isEn
    ? "> Switch: `/stats today` · `daily` · `weekly` · `monthly` · `models` · `projects` · `sessions` | Range: `7d` `14d` `30d` `all` | Menu: `/stats -i` | TUI: `agy-deck stats -i`"
    : "> 快捷切换：`/stats today` · `daily` · `weekly` · `monthly` · `models` · `projects` · `sessions` ｜ 范围：`7d` `14d` `30d` `all` ｜ 菜单：`/stats -i` ｜ 看板：`agy-deck stats -i`";
}

/**
 * Render usage stats as clean GitHub-Flavored Markdown for inline UI display
 * (e.g., Antigravity PreInvocation hook `metadata.user_markdown` or CLI `inject` mode).
 */
export function renderStatsMarkdown(report, { config = DEFAULT_CONFIG, limit = 15 } = {}) {
  const isEn = (config.lang || "zh") === "en";
  const { meta, totals } = report;
  const lines = [];

  const filterTags = [];
  if (meta.source && meta.source !== "cli") filterTags.push(`source=${meta.source}`);
  if (meta.projectFilter) filterTags.push(`project=${meta.projectFilter}`);
  if (meta.modelFilter) filterTags.push(`model=${meta.modelFilter}`);
  const filterSuffix = filterTags.length > 0 ? ` \`[${filterTags.join(", ")}]\`` : "";

  lines.push(
    isEn
      ? `### ✦ agy-deck Usage Stats (${formatRangeTitle(meta, true)})${filterSuffix}`
      : `### ✦ agy-deck 用量与账单统计（${formatRangeTitle(meta, false)}）${filterSuffix}`
  );
  lines.push("");

  if (totals.calls === 0) {
    lines.push(
      isEn
        ? "_No usage records found for this filter/time range._"
        : "_当前筛选条件下未找到用量记录。_"
    );
    lines.push("");
    lines.push(renderMdSwitchHint(isEn));
    return lines.join("\n");
  }

  lines.push(
    isEn
      ? `**Est. Cost** \`${formatUsd(totals.costUsd)}\` · **Cache Saved** \`${formatUsd(totals.cacheSavedUsd)}\` · **Cache Hit** \`${formatPctCell(totals.cacheHitPct)}\` · \`${totals.sessions} sessions · ${totals.turns} turns · ${totals.calls} calls\``
      : `**等值费用** \`${formatUsd(totals.costUsd)}\` · **缓存省下** \`${formatUsd(totals.cacheSavedUsd)}\` · **缓存命中** \`${formatPctCell(totals.cacheHitPct)}\` · \`${totals.sessions} 会话 · ${totals.turns} 轮 · ${totals.calls} 次调用\``
  );
  lines.push(
    isEn
      ? `**Tokens**: \`↑In ${formatStatsTokens(totals.inputTokens)}\` · \`⚡Cache ${formatStatsTokens(totals.cacheReadTokens)}\` · \`↓Out ${formatStatsTokens(totals.outputTokens)}\` · \`Total ${formatStatsTokens(totals.totalTokens)}\``
      : `**Token**：\`↑输入 ${formatStatsTokens(totals.inputTokens)}\` · \`⚡缓存读 ${formatStatsTokens(totals.cacheReadTokens)}\` · \`↓输出 ${formatStatsTokens(totals.outputTokens)}\` · \`总计 ${formatStatsTokens(totals.totalTokens)}\``
  );
  lines.push("");

  const view = meta.view || "daily";
  let rows = report.daily;
  let overflowRow = null;
  let firstHeader = isEn ? "Date" : "日期";
  if (view === "weekly") {
    rows = report.weekly;
    firstHeader = isEn ? "Week" : "周期";
  } else if (view === "monthly") {
    rows = report.monthly;
    firstHeader = isEn ? "Month" : "月份";
  } else if (view === "models") {
    rows = report.models;
    firstHeader = isEn ? "Model" : "模型";
  } else if (view === "projects") {
    const sliced = sliceProjectsWithOverflow(report.projects, limit, isEn);
    rows = sliced.rows;
    overflowRow = sliced.overflowRow;
    firstHeader = isEn ? "Project" : "项目";
  } else if (view === "sessions") {
    rows = report.sessions.slice(0, Math.max(1, limit));
    firstHeader = isEn ? "Session" : "会话 (项目)";
  }

  const maxCost = rows.reduce((m, r) => Math.max(m, r.costUsd), 0);

  if (view === "models") {
    lines.push(
      isEn
        ? `| ${firstHeader} | Calls | Input | Cache | Output | Hit | Cost | Share |`
        : `| ${firstHeader} | 调用 | 输入 | 缓存读 | 输出 | 命中率 | 费用 | 占比 |`
    );
    lines.push("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |");
    for (const r of rows) {
      const ratio = maxCost > 0 ? r.costUsd / maxCost : 0;
      lines.push(
        `| ${escapeMdCell(r.label)} | ${r.calls} | ${formatStatsTokens(r.inputTokens)} | ${formatStatsTokens(r.cacheReadTokens)} | ${formatStatsTokens(r.outputTokens)} | ${formatPctCell(r.cacheHitPct)} | \`${formatUsd(r.costUsd)}\` | ${renderMdBar(ratio)} ${formatMdShare(r.costUsd, totals.costUsd)} |`
      );
    }
    lines.push(
      `| **${isEn ? "Total" : "合计"}** | **${totals.calls}** | **${formatStatsTokens(totals.inputTokens)}** | **${formatStatsTokens(totals.cacheReadTokens)}** | **${formatStatsTokens(totals.outputTokens)}** | **${formatPctCell(totals.cacheHitPct)}** | **\`${formatUsd(totals.costUsd)}\`** | |`
    );
  } else if (view === "sessions") {
    lines.push(
      isEn
        ? `| ${firstHeader} | Date | Turns | Tokens | Hit | Cost | Share |`
        : `| ${firstHeader} | 日期 | 轮次 | 总Token | 命中率 | 费用 | 占比 |`
    );
    lines.push("| :--- | :--- | ---: | ---: | ---: | ---: | :--- |");
    for (const r of rows) {
      const ratio = maxCost > 0 ? r.costUsd / maxCost : 0;
      const rawSess = r.title ? `${r.label} ${r.project} · ${r.title}` : `${r.label} ${r.project}`;
      const displaySess = truncateVisible(rawSess, 44);
      lines.push(
        `| ${escapeMdCell(displaySess)} | ${r.lastDay || "-"} | ${r.turns} | ${formatStatsTokens(r.totalTokens)} | ${formatPctCell(r.cacheHitPct)} | \`${formatUsd(r.costUsd)}\` | ${renderMdBar(ratio)} |`
      );
    }
  } else {
    const showPct = view === "projects";
    lines.push(
      isEn
        ? `| ${firstHeader} | Sess | Turns | Input | Cache | Output | Hit | Cost | ${showPct ? "Share" : "Dist"} |`
        : `| ${firstHeader} | 会话 | 轮次 | 输入 | 缓存读 | 输出 | 命中率 | 费用 | ${showPct ? "占比" : "分布"} |`
    );
    lines.push("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |");
    const displayRows = overflowRow ? [...rows, overflowRow] : rows;
    for (const r of displayRows) {
      const ratio = maxCost > 0 && !r.isOverflow ? r.costUsd / maxCost : 0;
      const barCell = r.isOverflow
        ? showPct
          ? formatMdShare(r.costUsd, totals.costUsd)
          : ""
        : showPct
          ? `${renderMdBar(ratio)} ${formatMdShare(r.costUsd, totals.costUsd)}`
          : renderMdBar(ratio);
      lines.push(
        `| ${escapeMdCell(r.label)} | ${r.sessions} | ${r.turns} | ${formatStatsTokens(r.inputTokens)} | ${formatStatsTokens(r.cacheReadTokens)} | ${formatStatsTokens(r.outputTokens)} | ${formatPctCell(r.cacheHitPct)} | \`${formatUsd(r.costUsd)}\` | ${barCell} |`
      );
    }
    lines.push(
      `| **${isEn ? "Total" : "合计"}** | **${totals.sessions}** | **${totals.turns}** | **${formatStatsTokens(totals.inputTokens)}** | **${formatStatsTokens(totals.cacheReadTokens)}** | **${formatStatsTokens(totals.outputTokens)}** | **${formatPctCell(totals.cacheHitPct)}** | **\`${formatUsd(totals.costUsd)}\`** | |`
    );
  }

  if (view === "daily" || view === "today" || view === "weekly" || view === "monthly") {
    lines.push("");
    if (report.models.length > 0) {
      const topModels = report.models
        .slice(0, 3)
        .map((m) => {
          const share = totals.costUsd > 0 ? Math.round((m.costUsd / totals.costUsd) * 100) : 0;
          return `${escapeMdCell(m.label)} ${share}% \`${formatUsd(m.costUsd)}\``;
        })
        .join(" · ");
      lines.push(isEn ? `**Top Models**: ${topModels}` : `**主力模型**：${topModels}`);
    }
    if (report.projects.length > 0) {
      const topProjects = report.projects
        .slice(0, 3)
        .map((p) => {
          const share = totals.costUsd > 0 ? Math.round((p.costUsd / totals.costUsd) * 100) : 0;
          return `${escapeMdCell(p.label)} ${share}% \`${formatUsd(p.costUsd)}\``;
        })
        .join(" · ");
      lines.push(isEn ? `**Top Projects**: ${topProjects}` : `**主力项目**：${topProjects}`);
    }
  }

  lines.push("");
  lines.push(renderMdSwitchHint(isEn));

  return lines.join("\n");
}
