import fs from "node:fs";
import path from "node:path";
import { detectColorLevel, style } from "./ansi.js";
import { DEFAULT_CONFIG } from "./config.js";
import { parsePayload } from "./parse.js";
import { formatCacheTtl, formatWallClock, renderStatusline } from "./render.js";
import { getStateFilePath, loadState } from "./state.js";
import { resolveTheme } from "./theme.js";
import { analyzeTranscriptFile } from "./transcript.js";

function normalizeDir(dir) {
  if (!dir || typeof dir !== "string") return null;
  try {
    let cur = path.resolve(dir);
    const tail = [];
    while (true) {
      try {
        const real = fs.realpathSync(cur);
        return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      } catch {
        const parent = path.dirname(cur);
        if (parent === cur) {
          return path.resolve(dir);
        }
        tail.push(path.basename(cur));
        cur = parent;
      }
    }
  } catch {
    return null;
  }
}

function pathCompareKey(dir) {
  if (!dir) return null;
  return process.platform === "darwin" || process.platform === "win32"
    ? dir.toLowerCase()
    : dir;
}

export function selectActiveConversation(state, { cwd = null } = {}) {
  const conversations = state?.conversations && typeof state.conversations === "object"
    ? state.conversations
    : {};
  const entries = Object.entries(conversations)
    .filter(([, conv]) => conv && typeof conv === "object")
    .map(([id, conv]) => {
      const normCwd = normalizeDir(conv.cwd || conv.lastSnapshot?.cwd || null);
      return {
        id,
        conv,
        cwd: normCwd,
        cwdKey: pathCompareKey(normCwd),
        updatedAt: typeof conv.updatedAt === "number" ? conv.updatedAt : 0,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (entries.length === 0) return null;

  const targetCwd = normalizeDir(cwd);
  if (!targetCwd) {
    return entries[0];
  }
  const targetKey = pathCompareKey(targetCwd);

  const exact = entries.find((e) => e.cwdKey === targetKey);
  if (exact) return exact;

  const related = entries.find(
    (e) =>
      e.cwdKey &&
      (targetKey.startsWith(`${e.cwdKey}${path.sep}`) ||
        e.cwdKey.startsWith(`${targetKey}${path.sep}`))
  );
  return related || null;
}

export function resolveCacheTtlStatus({
  statePath = null,
  env = process.env,
  cwd = null,
  config = DEFAULT_CONFIG,
  theme = null,
  nowMs = Date.now(),
} = {}) {
  const resolvedPath = statePath || getStateFilePath(env);
  const state = loadState(resolvedPath);
  const selected = selectActiveConversation(state, { cwd });
  const ttlSeconds = config.cacheTtlSeconds ?? DEFAULT_CONFIG.cacheTtlSeconds;
  const lang = config.lang || "zh";
  const resolvedTheme = theme || resolveTheme(config.theme, config.colors, config.noColor);

  if (!selected) {
    return {
      found: false,
      conversationId: null,
      cwd: null,
      cacheHitPct: null,
      lastCacheActivityMs: null,
      ttlSeconds,
      remainingSeconds: null,
      expiresAt: null,
      expiresAtLocal: null,
      expired: false,
      status: "unknown",
      formatted: "",
    };
  }

  const { id, conv } = selected;
  const transcriptPath = conv.transcriptCache?.path || conv.lastSnapshot?.transcript_path || null;
  let parsed = conv.transcriptCache?.parsed || null;
  if (transcriptPath) {
    const res = analyzeTranscriptFile(transcriptPath, conv.transcriptCache || null);
    if (res.parsed) parsed = res.parsed;
  }

  const cacheHitPct =
    typeof parsed?.cacheHitPct === "number" ? Math.round(parsed.cacheHitPct * 10) / 10 : null;
  const lastCacheActivityMs =
    typeof parsed?.lastCacheActivityMs === "number" ? parsed.lastCacheActivityMs : null;

  let remainingSeconds = null;
  let expiresAtMs = null;
  if (lastCacheActivityMs !== null && ttlSeconds > 0) {
    expiresAtMs = lastCacheActivityMs + ttlSeconds * 1000;
    const elapsedSec = Math.max(0, (nowMs - lastCacheActivityMs) / 1000);
    remainingSeconds = Math.max(0, Math.round(ttlSeconds - elapsedSec));
  }

  const expired = remainingSeconds === 0;
  const status =
    remainingSeconds === null
      ? "unknown"
      : remainingSeconds === 0
        ? "expired"
        : remainingSeconds < 60
          ? "expiring"
          : "hot";

  const colorLevel =
    config.noColor || resolvedTheme.name === "mono"
      ? "none"
      : config.colorLevel && config.colorLevel !== "auto"
        ? config.colorLevel
        : detectColorLevel(env);

  let formatted = "";
  if (cacheHitPct !== null || remainingSeconds !== null) {
    const isEn = lang === "en";
    const parts = [];
    if (cacheHitPct !== null) {
      const prefix = style(isEn ? "Cache " : "缓存命中 ", {
        color: resolvedTheme.label,
        colorLevel,
      });
      const val = style(`${Math.round(cacheHitPct)}%`, {
        color: resolvedTheme.text,
        colorLevel,
      });
      parts.push(`${prefix}${val}`);
    }
    if (remainingSeconds !== null) {
      const ttlLabel = formatCacheTtl(remainingSeconds, lang, expiresAtMs, {
        mode: "countdown",
      });
      const ttlStyled =
        remainingSeconds === 0
          ? style(ttlLabel, { color: resolvedTheme.warn, colorLevel })
          : remainingSeconds < 60
            ? style(ttlLabel, { color: resolvedTheme.warn, isBold: true, colorLevel })
            : style(ttlLabel, {
                color: resolvedTheme.secondary ?? resolvedTheme.label,
                colorLevel,
              });
      parts.push(ttlStyled);
    }
    formatted = parts.join(" ");
  }

  return {
    found: true,
    conversationId: id,
    cwd: selected.cwd,
    cacheHitPct,
    lastCacheActivityMs,
    ttlSeconds,
    remainingSeconds,
    expiresAt: expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null,
    expiresAtLocal: expiresAtMs !== null ? formatWallClock(expiresAtMs) : null,
    expired,
    status,
    formatted,
  };
}

function adjustQuotaForElapsed(rawQuota, elapsedSec) {
  if (!rawQuota || typeof rawQuota !== "object" || elapsedSec <= 0) return rawQuota;
  const adjusted = {};
  for (const [key, bucket] of Object.entries(rawQuota)) {
    if (!bucket || typeof bucket !== "object") continue;
    if (typeof bucket.reset_time === "string") {
      adjusted[key] = { ...bucket };
    } else if (typeof bucket.reset_in_seconds === "number") {
      adjusted[key] = {
        ...bucket,
        reset_in_seconds: Math.max(0, Math.round(bucket.reset_in_seconds - elapsedSec)),
      };
    } else {
      adjusted[key] = { ...bucket };
    }
  }
  return adjusted;
}

export function renderLiveWatchFrame({
  statePath = null,
  env = process.env,
  cwd = null,
  config = DEFAULT_CONFIG,
  theme = null,
  nowMs = Date.now(),
  width = null,
  cacheOnly = false,
} = {}) {
  const resolvedPath = statePath || getStateFilePath(env);
  const resolvedTheme = theme || resolveTheme(config.theme, config.colors, config.noColor);
  const isEn = config.lang === "en";

  const watchColorLevel =
    config.noColor || resolvedTheme.name === "mono"
      ? "none"
      : config.colorLevel && config.colorLevel !== "auto"
        ? config.colorLevel
        : detectColorLevel(env);

  if (cacheOnly) {
    const ttl = resolveCacheTtlStatus({
      statePath: resolvedPath,
      env,
      cwd,
      config,
      theme: resolvedTheme,
      nowMs,
    });
    if (ttl.formatted) return ttl.formatted;
    return style(isEn ? "Waiting for agy session..." : "等待 agy 会话数据...", {
      color: resolvedTheme.label,
      colorLevel: watchColorLevel,
    });
  }

  const state = loadState(resolvedPath);
  const selected = selectActiveConversation(state, { cwd });
  if (!selected || !selected.conv.lastSnapshot) {
    const ttl = resolveCacheTtlStatus({
      statePath: resolvedPath,
      env,
      cwd,
      config,
      theme: resolvedTheme,
      nowMs,
    });
    if (ttl.formatted) return ttl.formatted;
    return style(isEn ? "Waiting for agy session..." : "等待 agy 会话数据...", {
      color: resolvedTheme.label,
      colorLevel: watchColorLevel,
    });
  }

  const snap = selected.conv.lastSnapshot;
  const elapsedSec =
    typeof snap.savedAtMs === "number" ? Math.max(0, (nowMs - snap.savedAtMs) / 1000) : 0;

  const livePayload = {
    ...snap,
    quota: adjustQuotaForElapsed(snap.quota, elapsedSec),
    terminal_width: width || process.stdout.columns || 140,
  };

  // Clone state shallowly so parsePayload stays strictly read-only without mutating caller's cache
  const readOnlyState = {
    version: state.version,
    quotaHistory: { ...(state.quotaHistory || {}) },
    conversations: { ...(state.conversations || {}) },
    modelCeilings: { ...(state.modelCeilings || {}) },
    lastContext: state.lastContext || null,
  };

  const vm = parsePayload(livePayload, {
    config,
    env,
    nowMs,
    persistState: false,
    initialState: readOnlyState,
  });

  // watch refreshes on an explicit timer, so live countdown mode is always accurate here.
  const watchConfig = {
    ...config,
    cacheTtlMode: "countdown",
  };

  return renderStatusline(vm, { config: watchConfig, theme: resolvedTheme, env });
}
