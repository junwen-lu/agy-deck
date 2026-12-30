import { detectColorLevel, normalizeColorLevel, stripAnsi, style, visibleWidth } from "./ansi.js";
import { DEFAULT_CONFIG } from "./config.js";
import { formatUsd } from "./pricing.js";
import { resolveTheme, SOLARIZED_DARK } from "./theme.js";

export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs >= 999_500 && abs <= 1_050_000) return "1M";
  if (abs >= 1_000_000) {
    return `${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (abs >= 10_000) {
    return `${Math.round(abs / 1000)}k`;
  }
  if (abs >= 1_000) {
    return `${(abs / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(abs));
}

export function formatSignedTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const sign = n >= 0 ? "+" : "-";
  return `${sign}${formatTokens(Math.abs(n))}`;
}

export function formatQuotaPct(pct) {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "";
  if (pct >= 80 || (pct > 0 && pct < 1)) {
    return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  }
  return `${Math.round(pct)}%`;
}

export function formatTps(tps) {
  if (typeof tps !== "number" || !Number.isFinite(tps) || tps <= 0) return "";
  if (tps >= 10) return String(Math.round(tps));
  return tps.toFixed(1).replace(/\.0$/, "");
}

export function formatDuration(seconds, lang = "zh") {
  return formatCountdown(seconds, lang);
}

export function formatCountdown(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 60) {
    return isEn ? "<1m" : "1分钟";
  }
  if (seconds < 3600) {
    const mins = Math.max(1, Math.round(seconds / 60));
    return isEn ? `${mins}m` : `${mins}分钟`;
  }
  if (seconds < 48 * 3600) {
    if (seconds < 10 * 3600) {
      let hours = Math.floor(seconds / 3600);
      let mins = Math.round((seconds % 3600) / 60);
      if (mins === 60) {
        hours += 1;
        mins = 0;
      }
      if (mins > 0) {
        return isEn ? `${hours}h ${mins}m` : `${hours}小时${mins}分`;
      }
      return isEn ? `${hours}h` : `${hours}小时`;
    }
    const hours = Math.round(seconds / 3600);
    return isEn ? `${hours}h` : `${hours}小时`;
  }

  let days = Math.floor(seconds / 86400);
  let hours = Math.round((seconds % 86400) / 3600);
  if (hours === 24) {
    days += 1;
    hours = 0;
  }
  if (hours > 0) {
    return isEn ? `${days}d ${hours}h` : `${days}天${hours}小时`;
  }
  return isEn ? `${days}d` : `${days}天`;
}

export function formatEtaCountdown(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds >= 3600 && seconds < 48 * 3600) {
    const hours = Math.max(1, Math.round(seconds / 3600));
    return lang === "en" ? `${hours}h` : `${hours}小时`;
  }
  return formatCountdown(seconds, lang);
}

export function formatSessionDuration(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 60) {
    const secs = Math.max(1, Math.round(seconds));
    return isEn ? `${secs}s` : `${secs}秒`;
  }
  const totalMin = Math.floor(seconds / 60);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;

  if (days > 0) {
    if (hours > 0) return isEn ? `${days}d ${hours}h` : `${days}天${hours}小时`;
    return isEn ? `${days}d` : `${days}天`;
  }
  if (hours > 0) {
    if (mins > 0) return isEn ? `${hours}h ${mins}m` : `${hours}小时${mins}分`;
    return isEn ? `${hours}h` : `${hours}小时`;
  }
  return isEn ? `${mins}m` : `${mins}分`;
}

export function formatTurnDuration(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 1) {
    return isEn ? "<1s" : "<1秒";
  }
  if (seconds < 60) {
    return isEn ? `${Math.round(seconds)}s` : `${Math.round(seconds)}秒`;
  }
  if (seconds < 3600) {
    let mins = Math.floor(seconds / 60);
    let secs = Math.round(seconds % 60);
    if (secs === 60) {
      mins += 1;
      secs = 0;
    }
    if (secs > 0) {
      return isEn ? `${mins}m ${secs}s` : `${mins}分${secs}秒`;
    }
    return isEn ? `${mins}m` : `${mins}分`;
  }
  return formatSessionDuration(seconds, lang);
}

export function formatWallClock(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatCacheTtl(
  seconds,
  lang = "zh",
  expiresAtMs = null,
  { mode = "countdown" } = {}
) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";
  if (seconds === 0) {
    return isEn ? "(expired)" : "(已过期)";
  }
  const clock =
    typeof expiresAtMs === "number" && Number.isFinite(expiresAtMs)
      ? formatWallClock(expiresAtMs)
      : "";

  if (mode === "clock" && clock) {
    return isEn ? `(exp ${clock})` : `(${clock}过期)`;
  }

  const clockSuffix = clock ? `·${clock}` : "";

  if (seconds < 60) {
    const secs = Math.max(1, Math.round(seconds));
    return isEn
      ? clock
        ? `(~${secs}s${clockSuffix})`
        : `(~${secs}s left)`
      : `(约剩${secs}秒${clockSuffix})`;
  }
  if (seconds < 3600) {
    const mins = Math.max(1, Math.round(seconds / 60));
    return isEn
      ? clock
        ? `(~${mins}m${clockSuffix})`
        : `(~${mins}m left)`
      : `(约剩${mins}分${clockSuffix})`;
  }
  const cd = formatCountdown(seconds, lang);
  return isEn
    ? clock
      ? `(~${cd}${clockSuffix})`
      : `(~${cd} left)`
    : `(约剩${cd}${clockSuffix})`;
}

export const BAR_STYLES = {
  gauge: {
    mode: "gauge",
    filled: "█",
    elapsed: "░",
    empty: "░",
    left: "[",
    right: "]",
    elapsedMatchesFill: false,
  },
  shade: {
    mode: "glyph",
    filled: "█",
    elapsed: "▒",
    empty: "░",
    left: "[",
    right: "]",
    elapsedMatchesFill: true,
  },
  square: { mode: "glyph", filled: "▪", elapsed: "▪", empty: "▫", left: "", right: "", elapsedMatchesFill: false },
  parallelogram: { mode: "glyph", filled: "▰", elapsed: "▰", empty: "▱", left: "", right: "", elapsedMatchesFill: false },
  line: { mode: "glyph", filled: "━", elapsed: "━", empty: "─", left: "", right: "", elapsedMatchesFill: false },
  capsule: { mode: "glyph", filled: "▄", elapsed: "▄", empty: "▄", left: "", right: "", elapsedMatchesFill: false },
  block: { mode: "glyph", filled: "■", elapsed: "■", empty: "□", left: "", right: "", elapsedMatchesFill: false },
  dot: { mode: "glyph", filled: "●", elapsed: "●", empty: "·", left: "", right: "", elapsedMatchesFill: false },
};

const PARTIAL_BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];

function renderGaugeBar(pct, width, fillColor, trackColor, glyphs, colorLevel, pacing) {
  const clamped = Math.max(0, Math.min(100, pct));
  const fillPos = (clamped / 100) * width;
  const leftBracket = glyphs.left ? style(glyphs.left, { color: trackColor, colorLevel }) : "";
  const rightBracket = glyphs.right ? style(glyphs.right, { color: trackColor, colorLevel }) : "";

  const hasPacing = Boolean(
    pacing &&
      typeof pacing.expectedPct === "number" &&
      Number.isFinite(pacing.expectedPct) &&
      pacing.expectedPct > 0 &&
      pacing.expectedPct < 100
  );
  const pacePos = hasPacing ? (pacing.expectedPct / 100) * width : -1;
  const paceCell = hasPacing ? Math.min(width - 1, Math.max(0, Math.floor(pacePos))) : -1;
  const isOverPace = hasPacing && clamped > pacing.expectedPct + 2;

  if (colorLevel === "none") {
    let body = "";
    for (let i = 0; i < width; i++) {
      if (i === paceCell) {
        body += "│";
        continue;
      }
      const cellFill = Math.max(0, Math.min(1, fillPos - i));
      const eighths = Math.round(cellFill * 8);
      if (eighths >= 8) body += "█";
      else if (eighths <= 0) body += "░";
      else body += PARTIAL_BLOCKS[eighths];
    }
    return `${leftBracket}${body}${rightBracket}`;
  }

  const trackBg = glyphs.trackBg || trackColor;
  const overFillColor = pacing?.overFillColor || pacing?.overColor || fillColor;
  const needleColor = isOverPace
    ? pacing?.overNeedleColor || pacing?.overColor || fillColor
    : pacing?.needleColor || fillColor;
  const needleGlyph = isOverPace ? "┃" : "│";

  const runs = [];
  const pushCell = (text, color, background) => {
    const prev = runs[runs.length - 1];
    if (prev && prev.color === color && prev.background === background) {
      prev.text += text;
    } else {
      runs.push({ text, color, background });
    }
  };

  for (let i = 0; i < width; i++) {
    if (i === paceCell) {
      const cellBg = isOverPace
        ? fillPos >= paceCell + 0.5
          ? overFillColor
          : trackBg
        : fillPos >= paceCell + 0.75
          ? fillColor
          : trackBg;
      pushCell(needleGlyph, needleColor, cellBg);
      continue;
    }

    const cellColor = isOverPace && i > paceCell ? overFillColor : fillColor;
    const cellFill = Math.max(0, Math.min(1, fillPos - i));
    const eighths = Math.round(cellFill * 8);
    if (eighths >= 8) {
      pushCell(" ", null, cellColor);
    } else if (eighths <= 0) {
      pushCell(" ", null, trackBg);
    } else {
      pushCell(PARTIAL_BLOCKS[eighths], cellColor, trackBg);
    }
  }

  const body = runs
    .map((run) =>
      style(run.text, {
        color: run.color,
        background: run.background,
        colorLevel,
      })
    )
    .join("");

  return `${leftBracket}${body}${rightBracket}`;
}

export function renderBar(
  pct,
  width,
  fillColor,
  trackColor,
  glyphs = { mode: "gauge", filled: "█", elapsed: "▒", empty: "░", left: "[", right: "]" },
  colorLevel = "truecolor",
  pacing = null
) {
  if (glyphs?.mode === "gauge") {
    return renderGaugeBar(pct, width, fillColor, trackColor, glyphs, colorLevel, pacing);
  }

  const clamped = Math.max(0, Math.min(100, pct));
  const filledCount = Math.round((clamped / 100) * width);
  const emptyCount = Math.max(0, width - filledCount);
  const elapsedGlyph = glyphs.elapsed || glyphs.filled;
  const leftBracket = glyphs.left ? style(glyphs.left, { color: trackColor, colorLevel }) : "";
  const rightBracket = glyphs.right ? style(glyphs.right, { color: trackColor, colorLevel }) : "";
  const distinctElapsedGlyph =
    elapsedGlyph !== glyphs.filled && elapsedGlyph !== glyphs.empty;

  if (
    pacing &&
    typeof pacing.expectedPct === "number" &&
    Number.isFinite(pacing.expectedPct) &&
    (colorLevel !== "none" || distinctElapsedGlyph)
  ) {
    const clampedExpected = Math.max(0, Math.min(100, pacing.expectedPct));
    const expectedCount = Math.max(0, Math.min(width, Math.round((clampedExpected / 100) * width)));
    const overColor = pacing.overColor || fillColor;
    const elapsedColor = pacing.elapsedColor || fillColor;

    let body = "";
    if (filledCount <= expectedCount) {
      const elapsedUnused = expectedCount - filledCount;
      const futureEmpty = width - expectedCount;
      if (filledCount > 0) {
        body += style(glyphs.filled.repeat(filledCount), { color: fillColor, colorLevel });
      }
      if (elapsedUnused > 0) {
        body += style(elapsedGlyph.repeat(elapsedUnused), {
          color: elapsedColor,
          colorLevel,
        });
      }
      if (futureEmpty > 0) {
        body += style(glyphs.empty.repeat(futureEmpty), { color: trackColor, colorLevel });
      }
    } else {
      const aheadCount = filledCount - expectedCount;
      if (expectedCount > 0) {
        body += style(glyphs.filled.repeat(expectedCount), { color: fillColor, colorLevel });
      }
      if (aheadCount > 0) {
        body += style(glyphs.filled.repeat(aheadCount), { color: overColor, colorLevel });
      }
      if (emptyCount > 0) {
        body += style(glyphs.empty.repeat(emptyCount), { color: trackColor, colorLevel });
      }
    }
    return `${leftBracket}${body}${rightBracket}`;
  }

  const filledStr = glyphs.filled.repeat(filledCount);
  const emptyStr = glyphs.empty.repeat(emptyCount);
  return (
    leftBracket +
    style(filledStr, { color: fillColor, colorLevel }) +
    style(emptyStr, { color: trackColor, colorLevel }) +
    rightBracket
  );
}

function resolveVisualSymbols(config) {
  const ascii = Boolean(config.ascii);
  const stylePreset = BAR_STYLES[config.barStyle] || BAR_STYLES.gauge;
  const hasCustomFilled = config.barFilled !== DEFAULT_CONFIG.barFilled;
  const hasCustomEmpty = config.barEmpty !== DEFAULT_CONFIG.barEmpty;
  const barMode = ascii || hasCustomFilled || hasCustomEmpty ? "glyph" : stylePreset.mode || "glyph";

  const barFilled = hasCustomFilled
    ? config.barFilled
    : ascii
      ? "#"
      : stylePreset.filled;
  const barEmpty = hasCustomEmpty
    ? config.barEmpty
    : ascii
      ? "-"
      : stylePreset.empty;
  const barElapsed = hasCustomFilled
    ? config.barFilled
    : ascii
      ? "="
      : stylePreset.elapsed;
  const barLeft = hasCustomFilled || hasCustomEmpty ? "" : ascii ? "[" : stylePreset.left || "";
  const barRight = hasCustomFilled || hasCustomEmpty ? "" : ascii ? "]" : stylePreset.right || "";

  return {
    ascii,
    barMode,
    barFilled,
    barElapsed,
    barEmpty,
    barLeft,
    barRight,
    barElapsedMatchesFill: Boolean(stylePreset.elapsedMatchesFill),
    separator: ascii && config.separator === DEFAULT_CONFIG.separator ? " | " : config.separator,
    modeForward: ascii ? ">>" : "⏵⏵",
    modePause: ascii ? "||" : "⏸",
    modeDefault: ascii ? ">" : "▸",
    subagentArrow: ascii ? "<-" : "←",
  };
}

function resolveEffectiveColorLevel(config, theme, env) {
  if (config.noColor || theme.name === "mono") return "none";
  const explicit = normalizeColorLevel(config.colorLevel);
  if (explicit && explicit !== "auto") return explicit;
  return detectColorLevel(env);
}

/**
 * Join prioritized segments left-aligned, dropping highest-dropPriority segments
 * first if the line exceeds terminalWidth.
 */
function fitParts(items, sep, maxWidth) {
  let active = items.filter((item) => item && item.text);
  if (active.length === 0) return "";

  const renderJoined = (list) => list.map((x) => x.text).join(sep);
  let line = renderJoined(active);
  if (!maxWidth || visibleWidth(line) <= maxWidth) return line;

  while (active.length > 1 && visibleWidth(line) > maxWidth) {
    let dropIdx = -1;
    let highestDropPriority = -1;
    for (let i = 0; i < active.length; i++) {
      const p = active[i].dropPriority ?? 0;
      if (p > highestDropPriority) {
        highestDropPriority = p;
        dropIdx = i;
      }
    }
    if (dropIdx < 0 || highestDropPriority <= 0) break;
    active = active.filter((_, i) => i !== dropIdx);
    line = renderJoined(active);
  }
  return line;
}

function renderQuotaBucket(bucket, { theme, config, symbols, colorLevel, compactReset = false }) {
  const isEn = config.lang === "en";
  const glyphs = {
    mode: symbols.barMode,
    filled: symbols.barFilled,
    elapsed: symbols.barElapsed,
    empty: symbols.barEmpty,
    left: symbols.barLeft,
    right: symbols.barRight,
    trackBg: theme.barTrackBg,
  };
  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const sep = paint(symbols.separator, { color: theme.sep });

  const isCrit = bucket.usedPct >= config.critPct;
  const isWarn = !isCrit && bucket.usedPct >= config.warnPct;
  const severityColor = isCrit ? theme.crit : isWarn ? theme.warn : null;
  const barColor = severityColor || theme.ok;

  const label = paint(bucket.displayLabel, { color: theme.label });
  const overColor = isCrit ? theme.crit : isWarn ? theme.crit : theme.warn;
  const overFillColor = isCrit ? theme.crit : theme.warn;
  const elapsedColor = symbols.barElapsedMatchesFill ? barColor : theme.paceTrack;
  const needleColor = theme.paceNeedle ?? theme.text;
  const overNeedleColor = isCrit ? needleColor : theme.paceOverNeedle ?? theme.crit;
  const pacing =
    config.fields.quotaPacing !== false &&
    (symbols.barMode === "gauge" || elapsedColor || symbols.barElapsed !== symbols.barEmpty) &&
    typeof bucket.expectedPct === "number" &&
    Number.isFinite(bucket.expectedPct)
      ? {
          expectedPct: bucket.expectedPct,
          elapsedColor,
          overColor,
          overFillColor,
          needleColor,
          overNeedleColor,
        }
      : null;
  const bar = renderBar(
    bucket.usedPct,
    config.barWidth,
    barColor,
    theme.track,
    glyphs,
    colorLevel,
    pacing
  );
  const pctStr = formatQuotaPct(bucket.usedPct);
  const pctStyled = severityColor
    ? paint(pctStr, { color: severityColor, isBold: true })
    : paint(pctStr, { color: theme.text });

  const chunks = [`${label} ${bar} ${pctStyled}`];

  // Burn-rate exhaustion warning (only present when predicted to exhaust before reset)
  const showEta = config.fields.burnEta && bucket.burnEtaSeconds !== null;
  if (showEta) {
    const etaText =
      bucket.burnEtaSeconds === 0
        ? isEn
          ? "depleted"
          : "已用尽"
        : isEn
          ? `~${formatEtaCountdown(bucket.burnEtaSeconds, "en")} left`
          : `约${formatEtaCountdown(bucket.burnEtaSeconds, "zh")}后用完`;
    const etaColor = isCrit || bucket.burnEtaSeconds < 1800 ? theme.crit : theme.warn;
    chunks[0] += ` ${paint(etaText, { color: etaColor, isBold: true })}`;
  }

  // Reset countdown: always shown for weekly/daily buckets; for 5h shown when usage >= 15%,
  // when burn-rate ETA is active, or when alwaysShow5hReset is enabled.
  const shouldShowReset =
    !compactReset &&
    config.fields.resetTime &&
    bucket.resetSeconds !== null &&
    (bucket.window !== "5h" ||
      config.alwaysShow5hReset ||
      bucket.usedPct >= 15 ||
      showEta);

  if (shouldShowReset) {
    const resetDuration = formatCountdown(bucket.resetSeconds, config.lang);
    const resetLabel = isEn ? `resets ${resetDuration}` : `${resetDuration}后重置`;
    const resetColor = theme.secondary ?? theme.label;
    const resetStyled = severityColor
      ? paint(resetLabel, { color: severityColor, isBold: true })
      : paint(resetLabel, { color: resetColor });
    chunks.push(resetStyled);
  }

  return chunks.join(sep);
}

function renderTokensSegment(vm, theme, config, { symbols, colorLevel }) {
  if (!config.fields.sessionTokens) return "";
  const inTok = vm.session?.totalInputTokens;
  const outTok = vm.session?.totalOutputTokens;
  const hasIn = typeof inTok === "number" && Number.isFinite(inTok) && inTok > 0;
  const hasOut = typeof outTok === "number" && Number.isFinite(outTok) && outTok > 0;
  if (!hasIn && !hasOut) return "";

  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const parts = [];
  if (hasIn) {
    const prefix = symbols.ascii ? "in " : "↑";
    parts.push(`${paint(prefix, { color: theme.label })}${paint(formatTokens(inTok), { color: theme.text })}`);
  }
  if (hasOut) {
    const prefix = symbols.ascii ? "out " : "↓";
    parts.push(`${paint(prefix, { color: theme.label })}${paint(formatTokens(outTok), { color: theme.text })}`);
  }
  return parts.join(" ");
}

function renderTpsSegment(vm, theme, config, { colorLevel }) {
  if (
    !config.fields.tps ||
    typeof vm.session?.lastTurnTps !== "number" ||
    !Number.isFinite(vm.session.lastTurnTps) ||
    vm.session.lastTurnTps <= 0
  ) {
    return "";
  }
  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const numStyled = paint(formatTps(vm.session.lastTurnTps), { color: theme.text });
  const unitStyled = paint(" tok/s", { color: theme.label });
  return `${numStyled}${unitStyled}`;
}

function renderModeRow(vm, theme, config, { symbols, colorLevel }) {
  const f = config.fields;
  if (!f.modeRow) return "";

  const isYolo = Boolean(f.yoloBadge && vm.yolo);
  const rawMode = typeof vm.cycleMode === "string" ? vm.cycleMode.trim().toLowerCase() : "";
  const hasLiveSessionSignals =
    vm.context?.usedPct !== null ||
    (Array.isArray(vm.quota?.buckets) && vm.quota.buckets.length > 0);

  if (!isYolo && !rawMode && !hasLiveSessionSignals) return "";

  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const sep = paint(symbols.separator, { color: theme.sep });
  const hint = paint(" (shift+tab to cycle)", { color: theme.secondary ?? theme.label });
  const bypassTag = sep + paint("bypass", { color: theme.crit, isBold: true });
  const tokensSeg = renderTokensSegment(vm, theme, config, { symbols, colorLevel });
  const tpsSeg = renderTpsSegment(vm, theme, config, { colorLevel });

  let main;
  let shortText;

  if (rawMode === "plan") {
    main = paint(`${symbols.modePause} plan mode on`, { color: theme.accent, isBold: true });
    shortText = paint(`${symbols.modePause} plan on`, { color: theme.accent, isBold: true });
  } else if (rawMode === "accept-edits") {
    const base = paint(`${symbols.modeForward} accept edits on`, { color: theme.badge, isBold: true });
    main = isYolo ? `${base}${bypassTag}` : base;
    shortText = isYolo
      ? `${paint(`${symbols.modeForward} edits`, { color: theme.badge, isBold: true })}${bypassTag}`
      : paint(`${symbols.modeForward} edits on`, { color: theme.badge, isBold: true });
  } else if (rawMode === "auto") {
    if (isYolo) {
      main = paint(`${symbols.modeForward} bypass permissions on`, { color: theme.crit, isBold: true });
      shortText = paint(`${symbols.modeForward} bypass on`, { color: theme.crit, isBold: true });
    } else {
      main = paint(`${symbols.modeForward} auto mode on`, { color: theme.warn, isBold: true });
      shortText = paint(`${symbols.modeForward} auto on`, { color: theme.warn, isBold: true });
    }
  } else if (isYolo) {
    if (rawMode === "" && vm.cycleMode === null && hasLiveSessionSignals) {
      // Explicit default mode (cycle_mode omitted by agy) while --dangerously-skip-permissions is active
      main = `${paint(`${symbols.modeDefault} default mode`, { color: theme.text })}${bypassTag}`;
      shortText = `${paint(`${symbols.modeDefault} default`, { color: theme.text })}${bypassTag}`;
    } else {
      main = paint(`${symbols.modeForward} bypass permissions on`, { color: theme.crit, isBold: true });
      shortText = paint(`${symbols.modeForward} bypass on`, { color: theme.crit, isBold: true });
    }
  } else {
    main = paint(`${symbols.modeDefault} default mode`, { color: theme.secondary ?? theme.label });
    shortText = paint(`${symbols.modeDefault} default`, { color: theme.secondary ?? theme.label });
  }

  const maxWidth = vm.terminalWidth;
  const fullWithHint = `${main}${hint}`;
  const extras = [tokensSeg, tpsSeg].filter(Boolean);
  const extrasStr = extras.join(sep);

  const candidates = [];
  if (extrasStr) {
    candidates.push(`${fullWithHint}${sep}${extrasStr}`);
    candidates.push(`${main}${sep}${extrasStr}`);
    if (tokensSeg && tpsSeg) {
      candidates.push(`${main}${sep}${tpsSeg}`);
      candidates.push(`${main}${sep}${tokensSeg}`);
    }
  }
  candidates.push(fullWithHint);
  candidates.push(main);

  for (const candidate of candidates) {
    if (!maxWidth || visibleWidth(candidate) <= maxWidth) return candidate;
  }
  return shortText;
}

const EFFORT_ZH_MAP = {
  xhigh: "极高",
  max: "最高",
  ultra: "超高",
  high: "高",
  medium: "中",
  med: "中",
  low: "低",
  min: "极低",
  minimal: "极低",
};

export function formatEffortLabel(effort, lang = "zh") {
  if (typeof effort !== "string" || !effort.trim()) return "";
  const trimmed = effort.trim();
  if (lang === "en") return trimmed;
  return EFFORT_ZH_MAP[trimmed.toLowerCase()] || trimmed;
}

const PROVIDER_ICONS = {
  gemini: "✦",
  claude: "✻",
  openai: "◎",
};

function renderModelSegment(vm, theme, config, { symbols, colorLevel }) {
  const info = vm.modelInfo || {
    fullName: vm.model,
    baseName: vm.model,
    effort: null,
    effortTier: null,
    provider: "other",
  };
  if (!info.fullName) return "";

  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const allowBold = colorLevel !== "none";
  const effortLabel = formatEffortLabel(info.effort, config.lang);
  const useBadge = config.fields.modelBadge !== false;
  if (!useBadge) {
    const plainName = effortLabel ? `${info.baseName} (${effortLabel})` : info.fullName;
    return paint(plainName, { color: theme.model });
  }

  const providerColorMap = {
    gemini: theme.modelGemini ?? theme.badge ?? theme.model,
    claude: theme.modelClaude ?? theme.warn ?? theme.model,
    openai: theme.modelOpenai ?? theme.accent ?? theme.model,
  };
  const color = providerColorMap[info.provider] ?? theme.model;
  const icon = symbols.ascii ? null : PROVIDER_ICONS[info.provider] || null;

  const nameStyled = icon
    ? `${paint(icon, { color, isBold: allowBold })} ${paint(info.baseName, { color })}`
    : paint(info.baseName, { color });

  if (!effortLabel) {
    return nameStyled;
  }

  const tier = info.effortTier || "medium";
  const effortFgMap = {
    xhigh: theme.effortXHigh ?? color,
    high: theme.effortHigh ?? color,
    medium: theme.effortMedium ?? theme.secondary ?? theme.model,
    low: theme.effortLow ?? theme.label ?? theme.model,
  };

  const badgeFg = effortFgMap[tier] ?? theme.model;
  const badgeBold = allowBold && (tier === "xhigh" || tier === "high");
  const effortStyled = paint(`(${effortLabel})`, { color: badgeFg, isBold: badgeBold });
  return `${nameStyled} ${effortStyled}`;
}

function renderRow1(vm, theme, config, { symbols, colorLevel }) {
  const isEn = config.lang === "en";
  const f = config.fields;
  const glyphs = {
    mode: symbols.barMode,
    filled: symbols.barFilled,
    empty: symbols.barEmpty,
    left: symbols.barLeft,
    right: symbols.barRight,
    trackBg: theme.barTrackBg,
  };
  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const sep = paint(symbols.separator, { color: theme.sep });
  const parts = [];

  if (vm.context.usedPct !== null && f.contextBar) {
    const pct = vm.context.usedPct;
    const isCrit = pct >= config.contextCritPct;
    const isWarn = !isCrit && pct >= config.contextWarnPct;
    const barColor = isCrit ? theme.crit : isWarn ? theme.warn : theme.contextOk;
    const pctColor = isCrit ? theme.crit : isWarn ? theme.warn : theme.text;

    const label = paint(isEn ? "Context" : "上下文", { color: theme.label });
    const bar = renderBar(pct, config.barWidth, barColor, theme.track, glyphs, colorLevel);
    const pctText = paint(`${Math.round(pct)}%`, {
      color: pctColor,
      isBold: isWarn || isCrit,
    });
    parts.push({ text: `${label} ${bar} ${pctText}`, dropPriority: 0 });
  }

  if (f.contextUsage && vm.context.usedTokens !== null) {
    const usedStr = formatTokens(vm.context.usedTokens);
    const effectiveLimit = vm.context.displayLimitTokens ?? vm.context.limitTokens;
    const limitStr = effectiveLimit ? ` / ${formatTokens(effectiveLimit)}` : "";
    const prefix = paint(isEn ? "Used " : "已用 ", { color: theme.label });
    const usedStyled = paint(usedStr, { color: theme.text });
    const limitStyled = limitStr
      ? paint(limitStr, { color: theme.secondary ?? theme.label })
      : "";
    parts.push({ text: `${prefix}${usedStyled}${limitStyled}`, dropPriority: 30 });
  }

  const hideRedundantCompact =
    Boolean(vm.context.limitIsCompactCeiling) &&
    f.contextUsage &&
    vm.context.usedTokens !== null &&
    (vm.context.usedPct === null || vm.context.usedPct < config.contextWarnPct);

  if (f.compactRemaining && vm.context.remainingToCompact !== null && !hideRedundantCompact) {
    const isTight = vm.context.usedPct !== null && vm.context.usedPct >= config.contextWarnPct;
    const isCrit = vm.context.usedPct !== null && vm.context.usedPct >= config.contextCritPct;
    const valColor = isCrit ? theme.crit : isTight ? theme.warn : theme.text;
    const prefix = paint(isEn ? "To compact " : "距自动压缩 ", { color: theme.label });
    const value = paint(formatTokens(vm.context.remainingToCompact), {
      color: valColor,
      isBold: isTight || isCrit,
    });
    parts.push({ text: `${prefix}${value}`, dropPriority: 40 });
  }

  if (f.lastDelta && (vm.context.lastTurnTokenDelta !== null || vm.context.lastTurnCompacted)) {
    if (vm.context.lastTurnCompacted) {
      const hasPositiveDelta =
        typeof vm.context.lastTurnTokenDelta === "number" && vm.context.lastTurnTokenDelta > 0;
      const labelText = isEn
        ? "Compacted"
        : hasPositiveDelta
          ? "压缩后"
          : "已压缩";
      const labelStyled = paint(labelText, { color: theme.accent ?? theme.label });
      const valueStyled = hasPositiveDelta
        ? ` ${paint(formatSignedTokens(vm.context.lastTurnTokenDelta), { color: theme.text })}`
        : "";
      parts.push({ text: `${labelStyled}${valueStyled}`, dropPriority: 50 });
    } else {
      const prefix = paint(isEn ? "Last " : "上一轮 ", { color: theme.label });
      const value = paint(formatSignedTokens(vm.context.lastTurnTokenDelta), { color: theme.text });
      parts.push({ text: `${prefix}${value}`, dropPriority: 50 });
    }
  }

  if (f.model && vm.model) {
    parts.push({ text: renderModelSegment(vm, theme, config, { symbols, colorLevel }), dropPriority: 10 });
  }

  if (f.workspace && (vm.workspace.dirName || vm.workspace.branch)) {
    const pieces = [];
    if (vm.workspace.dirName) pieces.push(paint(vm.workspace.dirName, { color: theme.muted }));
    if (vm.workspace.branch) {
      const bColor = vm.workspace.dirty ? theme.gitDirty : theme.git;
      pieces.push(paint(`${vm.workspace.branch}${vm.workspace.dirty ? "*" : ""}`, { color: bColor }));
    }
    parts.push({ text: pieces.join(" "), dropPriority: 60 });
  }

  if (f.agentStatus) {
    const flags = [];
    if (vm.toolConfirmationPending) {
      flags.push(paint(isEn ? "confirm" : "待确认", { color: theme.warn, isBold: true }));
    }
    if (vm.cycleMode && !f.modeRow) {
      flags.push(paint(vm.cycleMode, { color: theme.badge }));
    }
    if (vm.runningSubagents > 0) {
      flags.push(
        paint(
          isEn
            ? `${symbols.subagentArrow} ${vm.runningSubagents} agent`
            : `${symbols.subagentArrow} ${vm.runningSubagents} 子代理`,
          { color: theme.accent }
        )
      );
    }
    if (vm.taskCount > 0) {
      flags.push(
        paint(isEn ? `${vm.taskCount} task` : `${vm.taskCount} 任务`, { color: theme.muted })
      );
    }
    if (flags.length > 0) {
      parts.push({ text: flags.join(" "), dropPriority: 55 });
    }
  }

  return fitParts(parts, sep, vm.terminalWidth);
}

function renderRow2(vm, theme, config, { symbols, colorLevel }) {
  if (!config.fields.quota) return "";
  const buckets = Array.isArray(vm.quota?.buckets) ? vm.quota.buckets : [];
  if (buckets.length === 0) return "";

  const gap = config.quotaGap;
  const maxWidth = vm.terminalWidth;

  const fullItems = buckets.map((bucket, idx) => ({
    text: renderQuotaBucket(bucket, { theme, config, symbols, colorLevel, compactReset: false }),
    // Secondary / extra buckets drop first on narrow screens
    dropPriority: bucket.isPrimaryGroup ? idx * 5 : 40 + idx * 5,
  }));

  const fullLine = fullItems.map((x) => x.text).join(gap);
  if (!maxWidth || visibleWidth(fullLine) <= maxWidth) {
    return fullLine;
  }

  // First try dropping reset text on narrow screens before dropping entire buckets
  const compactItems = buckets.map((bucket, idx) => ({
    text: renderQuotaBucket(bucket, { theme, config, symbols, colorLevel, compactReset: true }),
    dropPriority: bucket.isPrimaryGroup ? idx * 5 : 40 + idx * 5,
  }));
  const compactLine = compactItems.map((x) => x.text).join(gap);
  if (visibleWidth(compactLine) <= maxWidth) {
    return compactLine;
  }

  // Next try dropping lower-priority buckets while keeping resets
  const trimmedFull = fitParts(fullItems, gap, maxWidth);
  if (visibleWidth(trimmedFull) <= maxWidth) {
    return trimmedFull;
  }

  return fitParts(compactItems, gap, maxWidth);
}

function renderRow3(vm, theme, config, { symbols, colorLevel, includeModeExtras = true }) {
  if (!config.fields.session) return "";
  const isEn = config.lang === "en";
  const f = config.fields;
  const paint = (text, opts = {}) => style(text, { ...opts, colorLevel });
  const sep = paint(symbols.separator, { color: theme.sep });
  const parts = [];

  if (f.sessionDuration && vm.session?.durationSec !== null && vm.session?.durationSec !== undefined) {
    const prefix = paint(isEn ? "Session " : "会话 ", { color: theme.label });
    const value = paint(formatSessionDuration(vm.session.durationSec, config.lang), {
      color: theme.text,
    });
    parts.push({ text: `${prefix}${value}`, dropPriority: 10 });
  }

  if (f.turns && vm.session?.turns !== null && vm.session?.turns !== undefined) {
    const countStyled = paint(String(vm.session.turns), { color: theme.text });
    const unitStyled = paint(
      isEn ? (vm.session.turns === 1 ? " turn" : " turns") : "轮对话",
      { color: theme.label }
    );
    parts.push({ text: `${countStyled}${unitStyled}`, dropPriority: 20 });
  }

  if (f.cacheHit && vm.session?.cacheHitPct !== null && vm.session?.cacheHitPct !== undefined) {
    const prefix = paint(isEn ? "Cache " : "缓存命中 ", { color: theme.label });
    const value = paint(`${Math.round(vm.session.cacheHitPct)}%`, { color: theme.text });
    let ttlPart = "";
    if (
      f.cacheTtl &&
      typeof vm.session.cacheRemainingSec === "number" &&
      Number.isFinite(vm.session.cacheRemainingSec)
    ) {
      const rem = vm.session.cacheRemainingSec;
      const ttlLabel = formatCacheTtl(rem, config.lang, vm.session.cacheExpiresAtMs, {
        mode: config.cacheTtlMode || "clock",
      });
      if (rem === 0) {
        ttlPart = ` ${paint(ttlLabel, { color: theme.warn })}`;
      } else if (rem < 60) {
        ttlPart = ` ${paint(ttlLabel, { color: theme.warn, isBold: true })}`;
      } else {
        ttlPart = ` ${paint(ttlLabel, { color: theme.secondary ?? theme.label })}`;
      }
    }
    parts.push({ text: `${prefix}${value}${ttlPart}`, dropPriority: 30 });
  }

  if (
    f.lastDuration &&
    vm.session?.lastTurnDurationSec !== null &&
    vm.session?.lastTurnDurationSec !== undefined
  ) {
    const prefix = paint(isEn ? "Last turn " : "上一轮 ", { color: theme.label });
    const value = paint(formatTurnDuration(vm.session.lastTurnDurationSec, config.lang), {
      color: theme.text,
    });
    parts.push({ text: `${prefix}${value}`, dropPriority: 40 });
  }

  if (includeModeExtras) {
    const tokensSeg = renderTokensSegment(vm, theme, config, { symbols, colorLevel });
    if (tokensSeg) {
      parts.push({ text: tokensSeg, dropPriority: 42 });
    }
    const tpsSeg = renderTpsSegment(vm, theme, config, { colorLevel });
    if (tpsSeg) {
      parts.push({ text: tpsSeg, dropPriority: 45 });
    }
  }

  if (
    f.cost &&
    typeof vm.session?.costUsd === "number" &&
    Number.isFinite(vm.session.costUsd) &&
    vm.session.costUsd > 0
  ) {
    const formatted = formatUsd(vm.session.costUsd);
    if (formatted) {
      const prefixLen = formatted.startsWith("~$") ? 2 : formatted.startsWith("$") ? 1 : 0;
      const symStyled = prefixLen
        ? paint(formatted.slice(0, prefixLen), { color: theme.label })
        : "";
      const valStyled = paint(formatted.slice(prefixLen), { color: theme.text });
      parts.push({ text: `${symStyled}${valStyled}`, dropPriority: 48 });
    }
  }

  if (parts.length === 0 && config.stableHeight) {
    const hasLiveSessionSignals =
      vm.context?.usedPct !== null ||
      (Array.isArray(vm.quota?.buckets) && vm.quota.buckets.length > 0);
    if (hasLiveSessionSignals) {
      parts.push({
        text: paint(isEn ? "New session" : "新会话", { color: theme.label }),
        dropPriority: 0,
      });
      if (f.turns) {
        const zeroStyled = paint("0", { color: theme.secondary ?? theme.label });
        const unitStyled = paint(isEn ? " turns" : "轮对话", { color: theme.label });
        parts.push({ text: `${zeroStyled}${unitStyled}`, dropPriority: 20 });
      }
    }
  }

  return fitParts(parts, sep, vm.terminalWidth);
}

export function renderStatusline(vm, optionsOrTheme = null) {
  // Support both renderStatusline(vm, theme) and renderStatusline(vm, { theme, config, env })
  let config = { ...DEFAULT_CONFIG, fields: { ...DEFAULT_CONFIG.fields } };
  let theme = SOLARIZED_DARK;
  let env = process.env;

  if (optionsOrTheme && typeof optionsOrTheme === "object") {
    if ("config" in optionsOrTheme || "theme" in optionsOrTheme || "env" in optionsOrTheme) {
      if (optionsOrTheme.env && typeof optionsOrTheme.env === "object") {
        env = optionsOrTheme.env;
      }
      if (optionsOrTheme.config) {
        config = {
          ...DEFAULT_CONFIG,
          ...optionsOrTheme.config,
          fields: { ...DEFAULT_CONFIG.fields, ...(optionsOrTheme.config.fields || {}) },
        };
      }
      if (optionsOrTheme.theme) {
        theme =
          typeof optionsOrTheme.theme === "string"
            ? resolveTheme(optionsOrTheme.theme, config.colors, config.noColor)
            : optionsOrTheme.theme;
      } else {
        theme = resolveTheme(config.theme, config.colors, config.noColor);
      }
    } else {
      // Legacy signature: renderStatusline(vm, themeObject)
      theme = optionsOrTheme;
    }
  } else {
    theme = resolveTheme(config.theme, config.colors, config.noColor);
  }

  const symbols = resolveVisualSymbols(config);
  const colorLevel = resolveEffectiveColorLevel(config, theme, env);
  const ctx = { symbols, colorLevel };

  const modeRow = renderModeRow(vm, theme, config, ctx);
  const row1 = renderRow1(vm, theme, config, ctx);
  const row2 = renderRow2(vm, theme, config, ctx);
  const row3 = renderRow3(vm, theme, config, { ...ctx, includeModeExtras: !modeRow });

  const output = [modeRow, row1, row2, row3].filter(Boolean).join("\n");
  return colorLevel === "none" ? stripAnsi(output) : output;
}
