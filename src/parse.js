import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectActiveQuotaGroup, resolveQuotas } from "./quota.js";
import {
  getStateFilePath,
  loadState,
  saveState,
  updateConversationTiming,
} from "./state.js";
import { analyzeTranscriptFile, resolveTurnMetrics } from "./transcript.js";

function clampPct(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

function parseAutoCompactOverride(env, rawLimit) {
  const raw = env?.AGY_CLI_AUTO_COMPACT_OVERRIDE;
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(%|k|m)?$/i);
  if (!match) return null;
  const num = Number.parseFloat(match[1]);
  const unit = (match[2] || "").toLowerCase();
  if (!Number.isFinite(num) || num <= 0) return null;
  if (unit === "%") {
    return rawLimit ? Math.round((rawLimit * Math.min(100, num)) / 100) : null;
  }
  if (unit === "k") {
    return Math.round(num * 1_000);
  }
  if (unit === "m") {
    return Math.round(num * 1_000_000);
  }
  if (num > 0 && num <= 1 && rawLimit) {
    return Math.round(rawLimit * num);
  }
  return Math.round(num);
}

function resolveContextMetrics(
  cw,
  { autoCompactRatio = 0.85, env = process.env, cachedCeiling = null } = {}
) {
  const data = cw && typeof cw === "object" ? cw : {};
  const usage = data.current_usage && typeof data.current_usage === "object" ? data.current_usage : null;

  const limitTokens =
    typeof data.context_window_size === "number" && data.context_window_size > 0
      ? data.context_window_size
      : null;

  let currentUsageTokens = null;
  let usageCacheHitPct = null;

  if (usage && typeof usage.input_tokens === "number") {
    const input = Math.max(0, usage.input_tokens);
    const cacheCreate =
      typeof usage.cache_creation_input_tokens === "number"
        ? Math.max(0, usage.cache_creation_input_tokens)
        : 0;
    const cacheRead =
      typeof usage.cache_read_input_tokens === "number"
        ? Math.max(0, usage.cache_read_input_tokens)
        : 0;
    currentUsageTokens = input + cacheCreate + cacheRead;
    if (currentUsageTokens > 0 && typeof usage.cache_read_input_tokens === "number") {
      usageCacheHitPct = clampPct((cacheRead / currentUsageTokens) * 100);
    }
  }

  const totalInputTokens =
    typeof data.total_input_tokens === "number" && data.total_input_tokens > 0
      ? data.total_input_tokens
      : null;

  const reportedPct = clampPct(data.used_percentage);

  // In agy CLI v1.5.30+, context_window.total_input_tokens is the live context token count
  // whose ratio against the active auto-compaction ceiling produces exact used_percentage
  // (e.g. 246,932 / 512,000 = 48.22890625%). Prefer it when consistent with used_percentage
  // and context_window_size; otherwise fall back to current_usage.
  let usedTokens = currentUsageTokens;
  let exactImpliedCeiling = null;

  if (totalInputTokens !== null && reportedPct !== null && reportedPct > 0.5) {
    const impliedFromTotal = totalInputTokens / (reportedPct / 100);
    const withinWindow = !limitTokens || impliedFromTotal <= limitTokens * 1.02;
    const aboveMin = !limitTokens || impliedFromTotal >= limitTokens * 0.1;
    const alignsWithCurrent =
      currentUsageTokens === null || totalInputTokens >= currentUsageTokens * 0.9;
    if (withinWindow && aboveMin && alignsWithCurrent) {
      usedTokens = totalInputTokens;
      exactImpliedCeiling = Math.round(impliedFromTotal);
    }
  } else if (usedTokens === null && data.current_usage === undefined && totalInputTokens !== null) {
    usedTokens = totalInputTokens;
  }

  if (usedTokens === null && limitTokens !== null && reportedPct === 0) {
    usedTokens = 0;
  }

  const rawPct =
    usedTokens !== null && limitTokens ? clampPct((usedTokens / limitTokens) * 100) : null;
  const usedPct = reportedPct !== null ? reportedPct : rawPct;

  // Determine auto-compaction ceiling:
  // 1) Explicit field in payload (e.g. demo or future agy field)
  // 2) AGY_CLI_AUTO_COMPACT_OVERRIDE env var
  // 3) Live ceiling implied by agy v1.5.30+ aligned used_percentage
  // 4) Cached observed ceiling for this model (keeps Turn 0 accurate before first response)
  // 5) Fallback configurable ratio of context_window_size
  let compactCeiling = null;
  let hasExplicitCompactCeiling = false;
  let observedCeiling = null;
  let percentageAlignedToCeiling = false;

  if (typeof data.auto_compact_limit === "number" && data.auto_compact_limit > 0) {
    compactCeiling = Math.round(data.auto_compact_limit);
    hasExplicitCompactCeiling = true;
  } else if (typeof data.auto_compact_ceiling === "number" && data.auto_compact_ceiling > 0) {
    compactCeiling = Math.round(data.auto_compact_ceiling);
    hasExplicitCompactCeiling = true;
  } else {
    const override = parseAutoCompactOverride(env, limitTokens);
    if (override !== null) {
      compactCeiling = limitTokens ? Math.min(limitTokens, override) : override;
      hasExplicitCompactCeiling = true;
      percentageAlignedToCeiling = true;
    } else if (exactImpliedCeiling !== null) {
      compactCeiling = exactImpliedCeiling;
      if (!limitTokens || exactImpliedCeiling < limitTokens * 0.99) {
        observedCeiling = exactImpliedCeiling;
        percentageAlignedToCeiling = true;
      }
    } else if (
      usedTokens !== null &&
      usedTokens > 0 &&
      reportedPct !== null &&
      reportedPct > 0.5 &&
      limitTokens &&
      rawPct !== null &&
      reportedPct > rawPct * 1.03
    ) {
      const implied = Math.round(usedTokens / (reportedPct / 100));
      if (implied > limitTokens * 0.1 && implied < limitTokens * 0.99) {
        compactCeiling = implied;
        observedCeiling = implied;
        percentageAlignedToCeiling = true;
      }
    } else if (
      typeof cachedCeiling === "number" &&
      cachedCeiling > 0 &&
      (!limitTokens || cachedCeiling < limitTokens * 0.99)
    ) {
      compactCeiling = Math.round(cachedCeiling);
      percentageAlignedToCeiling = true;
    }

    if (compactCeiling === null && limitTokens) {
      compactCeiling = Math.round(limitTokens * autoCompactRatio);
    }
  }

  const displayLimitTokens =
    percentageAlignedToCeiling && compactCeiling !== null ? compactCeiling : limitTokens;
  const limitIsCompactCeiling = Boolean(
    percentageAlignedToCeiling && compactCeiling !== null && displayLimitTokens === compactCeiling
  );

  const remainingToCompact =
    compactCeiling !== null &&
    usedTokens !== null &&
    (usedTokens > 0 || hasExplicitCompactCeiling)
      ? Math.max(0, compactCeiling - usedTokens)
      : null;

  return {
    usedTokens,
    limitTokens,
    displayLimitTokens,
    limitIsCompactCeiling,
    usedPct,
    compactCeiling,
    observedCeiling,
    remainingToCompact,
    usageCacheHitPct,
  };
}

function parseOptionalBool(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (v === "0" || v === "false" || v === "no" || v === "off") return false;
  return null;
}

export function isAgyYoloArgs(args) {
  if (typeof args !== "string" || !args) return false;
  return (
    /(?:^|[\s/])agy(?:\s|$)/.test(args) &&
    /(?:^|\s)--dangerously-skip-permissions(?:\s|$)/.test(args)
  );
}

function detectYoloFromAncestorProcess(startPid = process.ppid) {
  if (process.platform === "win32") return false;
  let pid = startPid;
  for (let hop = 0; hop < 6 && typeof pid === "number" && pid > 1; hop++) {
    let out;
    try {
      out = execFileSync("ps", ["-o", "ppid=,args=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 250,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      return false;
    }
    const m = out.match(/^(\d+)\s+(.*)$/);
    if (!m) return false;
    const ppid = Number.parseInt(m[1], 10);
    const args = m[2];
    if (/(?:^|[\s/])agy(?:\s|$)/.test(args)) {
      return isAgyYoloArgs(args);
    }
    if (!Number.isFinite(ppid) || ppid === pid) break;
    pid = ppid;
  }
  return false;
}

function detectYoloFromAgySettings(settingsPath) {
  try {
    if (!settingsPath || !fs.existsSync(settingsPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    return parsed?.toolPermission === "always-proceed";
  } catch {
    return false;
  }
}

export function detectYoloMode(
  data,
  {
    env = process.env,
    detectRuntimeYolo = false,
    agySettingsPath = null,
    ancestorArgs = null,
  } = {}
) {
  const envOverride = parseOptionalBool(env?.AGY_SOLBAR_YOLO);
  if (envOverride !== null) return envOverride;

  if (data && typeof data === "object") {
    if (typeof data.dangerously_skip_permissions === "boolean") {
      return data.dangerously_skip_permissions;
    }
    if (typeof data.yolo === "boolean") {
      return data.yolo;
    }
    if (typeof data.bypass_permissions === "boolean") {
      return data.bypass_permissions;
    }
    const perm = String(data.tool_permission ?? data.permission_mode ?? "").toLowerCase();
    if (perm === "always-proceed" || perm === "bypasspermissions" || perm === "yolo") {
      return true;
    }
    if (typeof data.cycle_mode === "string" && data.cycle_mode.trim().toLowerCase() === "yolo") {
      return true;
    }
  }

  if (!detectRuntimeYolo) return false;

  if (Array.isArray(ancestorArgs)) {
    for (const args of ancestorArgs) {
      if (/(?:^|[\s/])agy(?:\s|$)/.test(args)) {
        if (isAgyYoloArgs(args)) return true;
        break;
      }
    }
  } else if (detectYoloFromAncestorProcess()) {
    return true;
  }

  const resolvedSettingsPath =
    agySettingsPath || path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json");
  return detectYoloFromAgySettings(resolvedSettingsPath);
}

const EFFORT_NORMALIZE = {
  xhigh: { label: "XHigh", tier: "xhigh" },
  max: { label: "Max", tier: "xhigh" },
  ultra: { label: "Ultra", tier: "xhigh" },
  high: { label: "High", tier: "high" },
  medium: { label: "Medium", tier: "medium" },
  med: { label: "Med", tier: "medium" },
  low: { label: "Low", tier: "low" },
  minimal: { label: "Min", tier: "low" },
  min: { label: "Min", tier: "low" },
};

const TRAILING_EFFORT_RE = /\s*\((xhigh|max|ultra|high|medium|med|low|minimal|min)\)\s*$/i;

export function parseModelInfo(modelObj) {
  if (!modelObj) {
    return {
      fullName: "Antigravity",
      baseName: "Antigravity",
      effort: null,
      effortTier: null,
      provider: "other",
    };
  }

  const rawDisplay =
    (typeof modelObj === "object" && (modelObj.display_name || modelObj.id)) ||
    (typeof modelObj === "string" ? modelObj : "") ||
    "Antigravity";
  const rawId = typeof modelObj === "object" && typeof modelObj.id === "string" ? modelObj.id : "";
  const quotaBucket =
    typeof modelObj === "object" && typeof modelObj.quota_bucket === "string"
      ? modelObj.quota_bucket.toLowerCase()
      : "";

  const combined = `${rawId} ${rawDisplay}`;

  let provider = "other";
  if (/claude|opus|sonnet|haiku|anthropic/i.test(combined)) {
    provider = "claude";
  } else if (/\bgpt\b|gpt-|codex|\bo[134]\b|openai/i.test(combined)) {
    provider = "openai";
  } else if (
    /gemini|\b(neon|helium|carbon|hydrogen|argon)\b/i.test(combined) ||
    quotaBucket.startsWith("gemini")
  ) {
    provider = "gemini";
  } else if (quotaBucket.startsWith("3p")) {
    provider = "claude";
  }

  const fullName = rawDisplay.trim() || "Antigravity";
  let baseName = fullName;
  let effort = null;
  let effortTier = null;

  const parenMatch = baseName.match(TRAILING_EFFORT_RE);
  if (parenMatch) {
    const info = EFFORT_NORMALIZE[parenMatch[1].toLowerCase()];
    if (info) {
      effort = info.label;
      effortTier = info.tier;
      baseName = baseName.slice(0, parenMatch.index).trim() || baseName;
    }
  }

  if (!effort && typeof modelObj === "object" && typeof modelObj.effort === "string") {
    const info = EFFORT_NORMALIZE[modelObj.effort.trim().toLowerCase()];
    if (info) {
      effort = info.label;
      effortTier = info.tier;
    }
  }

  return {
    fullName,
    baseName,
    effort,
    effortTier,
    provider,
  };
}

export function parsePayload(raw, options = {}) {
  const data = raw && typeof raw === "object" ? raw : {};
  const {
    config = {},
    env = process.env,
    nowMs = Date.now(),
    persistState = false,
    stateFilePath = null,
    initialState = null,
    detectRuntimeYolo = false,
    agySettingsPath = null,
    ancestorArgs = null,
  } = options;

  const modelInfo = parseModelInfo(data.model);
  const model = modelInfo.fullName;
  const modelKey =
    (typeof data.model === "object" && data.model?.id) ||
    (typeof data.model === "string" ? data.model : null) ||
    model;

  const activeGroup = detectActiveQuotaGroup(data.model);

  const conversationId = data.conversation_id || data.session_id || "";
  const agentState = typeof data.agent_state === "string" ? data.agent_state : "idle";

  const resolvedStatePath = persistState ? stateFilePath || getStateFilePath(env) : null;
  const state = persistState ? loadState(resolvedStatePath) : initialState;
  let stateDirty = false;

  const cachedCeiling =
    modelKey && state?.modelCeilings && typeof state.modelCeilings[modelKey] === "number"
      ? state.modelCeilings[modelKey]
      : null;

  const context = resolveContextMetrics(data.context_window, {
    autoCompactRatio: config.autoCompactRatio ?? 0.85,
    env,
    cachedCeiling,
  });

  if (state && modelKey && typeof context.observedCeiling === "number") {
    if (!state.modelCeilings || typeof state.modelCeilings !== "object") {
      state.modelCeilings = {};
    }
    if (state.modelCeilings[modelKey] !== context.observedCeiling) {
      state.modelCeilings[modelKey] = context.observedCeiling;
      stateDirty = true;
    }
  }

  // Transcript analysis (cached by mtime + size when state persistence is enabled)
  const existingTranscriptCache =
    conversationId && state?.conversations?.[conversationId]?.transcriptCache
      ? state.conversations[conversationId].transcriptCache
      : null;

  let transcriptParsed = null;
  let nextTranscriptCache = existingTranscriptCache;
  if (typeof data.transcript_path === "string" && data.transcript_path) {
    const res = analyzeTranscriptFile(data.transcript_path, existingTranscriptCache);
    transcriptParsed = res.parsed;
    nextTranscriptCache = res.cache;
  }

  let turnMetrics = resolveTurnMetrics(transcriptParsed, {
    agentState,
    nowMs,
    cacheTtlSeconds: config.cacheTtlSeconds ?? 300,
    customPricing: config.pricing || null,
    fallbackModel: modelKey,
  });

  const cwd = data.workspace?.current_dir || data.cwd || null;
  const dirName = cwd ? path.basename(cwd) : null;
  const branch = data.vcs?.branch || data.workspace?.git_branch || null;
  const dirty = Boolean(data.vcs?.dirty);

  const totalOutputTokens =
    typeof data.context_window?.total_output_tokens === "number" &&
    Number.isFinite(data.context_window.total_output_tokens)
      ? data.context_window.total_output_tokens
      : null;

  let observedTurnDurationSec = null;
  let observedTurnEndMs = null;
  let observedFallbackTps = null;
  if (state && conversationId) {
    const timing = updateConversationTiming(
      state,
      {
        conversationId,
        cwd,
        agentState,
        completedTurnIndex: turnMetrics.completedTurnIndex,
        currentTurnStartMs: turnMetrics.currentTurnStartMs,
        transcriptCache: nextTranscriptCache,
        totalOutputTokens,
      },
      nowMs
    );
    observedTurnDurationSec = timing.observedTurnDurationSec;
    observedTurnEndMs = timing.observedTurnEndMs;
    observedFallbackTps = timing.observedFallbackTps;
    if (timing.dirty) stateDirty = true;
  }

  if (observedTurnEndMs !== null && transcriptParsed) {
    turnMetrics = resolveTurnMetrics(transcriptParsed, {
      agentState,
      nowMs,
      cacheTtlSeconds: config.cacheTtlSeconds ?? 300,
      observedTurnEndMs,
      customPricing: config.pricing || null,
      fallbackModel: modelKey,
    });
  }

  // Allow explicit session stats in payload (for --demo and tests), otherwise use transcript + state
  const rawSession = data.session_stats && typeof data.session_stats === "object" ? data.session_stats : {};

  const sessionDurationSec =
    typeof rawSession.duration_seconds === "number"
      ? rawSession.duration_seconds
      : turnMetrics.sessionDurationSec;

  const turnCount =
    typeof rawSession.turns === "number" ? rawSession.turns : turnMetrics.turnCount;

  const cacheHitPct =
    typeof rawSession.cache_hit_percentage === "number"
      ? clampPct(rawSession.cache_hit_percentage)
      : turnMetrics.cacheHitPct !== null
        ? turnMetrics.cacheHitPct
        : context.usageCacheHitPct;

  const cacheRemainingSec =
    typeof rawSession.cache_ttl_remaining_seconds === "number" &&
    Number.isFinite(rawSession.cache_ttl_remaining_seconds)
      ? Math.max(0, Math.round(rawSession.cache_ttl_remaining_seconds))
      : turnMetrics.cacheRemainingSec;

  const cacheExpiresAtMs =
    typeof rawSession.cache_expires_at === "number" && Number.isFinite(rawSession.cache_expires_at)
      ? rawSession.cache_expires_at
      : typeof rawSession.cache_expires_at === "string" && Number.isFinite(Date.parse(rawSession.cache_expires_at))
        ? Date.parse(rawSession.cache_expires_at)
        : typeof rawSession.cache_ttl_remaining_seconds === "number" &&
            Number.isFinite(rawSession.cache_ttl_remaining_seconds)
          ? nowMs + Math.max(0, Math.round(rawSession.cache_ttl_remaining_seconds)) * 1000
          : turnMetrics.cacheExpiresAtMs;

  const lastTurnTokenDelta =
    typeof rawSession.last_turn_token_delta === "number"
      ? rawSession.last_turn_token_delta
      : turnMetrics.lastTurnTokenDelta;

  const lastTurnCompacted =
    typeof rawSession.last_turn_compacted === "boolean"
      ? rawSession.last_turn_compacted
      : Boolean(turnMetrics.lastTurnCompacted);

  const lastTurnDurationSec =
    typeof rawSession.last_turn_duration_seconds === "number"
      ? rawSession.last_turn_duration_seconds
      : observedTurnDurationSec !== null
        ? observedTurnDurationSec
        : turnMetrics.lastTurnDurationSec;

  const rawTps =
    typeof rawSession.last_turn_tps === "number"
      ? rawSession.last_turn_tps
      : typeof rawSession.tps === "number"
        ? rawSession.tps
        : null;

  const lastTurnTps =
    rawTps !== null && Number.isFinite(rawTps) && rawTps > 0
      ? rawTps
      : turnMetrics.lastTurnTps !== null
        ? turnMetrics.lastTurnTps
        : observedFallbackTps;

  const rawSessionIn =
    typeof rawSession.session_input_tokens === "number"
      ? rawSession.session_input_tokens
      : typeof rawSession.total_input_tokens === "number"
        ? rawSession.total_input_tokens
        : null;

  const rawSessionOut =
    typeof rawSession.session_output_tokens === "number"
      ? rawSession.session_output_tokens
      : typeof rawSession.total_output_tokens === "number"
        ? rawSession.total_output_tokens
        : null;

  const totalInputTokens =
    rawSessionIn !== null && Number.isFinite(rawSessionIn) && rawSessionIn > 0
      ? Math.round(rawSessionIn)
      : turnMetrics.sessionUsage && turnMetrics.sessionUsage.promptTokens > 0
        ? turnMetrics.sessionUsage.promptTokens
        : !transcriptParsed &&
            typeof data.context_window?.total_input_tokens === "number" &&
            Number.isFinite(data.context_window.total_input_tokens) &&
            data.context_window.total_input_tokens > 0
          ? Math.round(data.context_window.total_input_tokens)
          : null;

  const sessionTotalOutputTokens =
    rawSessionOut !== null && Number.isFinite(rawSessionOut) && rawSessionOut > 0
      ? Math.round(rawSessionOut)
      : turnMetrics.sessionUsage && turnMetrics.sessionUsage.outputTokens > 0
        ? turnMetrics.sessionUsage.outputTokens
        : !transcriptParsed && totalOutputTokens !== null && totalOutputTokens > 0
          ? Math.round(totalOutputTokens)
          : null;

  const rawSessionCost =
    typeof rawSession.session_cost_usd === "number"
      ? rawSession.session_cost_usd
      : typeof rawSession.cost_usd === "number"
        ? rawSession.cost_usd
        : null;

  const payloadEstimatedCost =
    typeof data.cost?.total_usd === "number" &&
    Number.isFinite(data.cost.total_usd) &&
    data.cost.total_usd >= 0
      ? data.cost.total_usd
      : typeof data.cost?.estimated === "number" &&
          Number.isFinite(data.cost.estimated) &&
          data.cost.estimated >= 0
        ? data.cost.estimated
        : null;

  const sessionCostUsd =
    rawSessionCost !== null && Number.isFinite(rawSessionCost) && rawSessionCost >= 0
      ? rawSessionCost
      : turnMetrics.sessionCostUsd !== null
        ? turnMetrics.sessionCostUsd
        : payloadEstimatedCost;

  const lastTurnCostUsd =
    typeof rawSession.last_turn_cost_usd === "number" &&
    Number.isFinite(rawSession.last_turn_cost_usd) &&
    rawSession.last_turn_cost_usd >= 0
      ? rawSession.last_turn_cost_usd
      : turnMetrics.lastTurnCostUsd;

  // Quotas (normalized to usedPct + burn-rate ETA + dynamic bucket selection)
  const quotaRes = resolveQuotas(data.quota, {
    activeGroup,
    activeProvider: modelInfo.provider,
    quotaMode: config.quotaMode || "dynamic",
    prefixPrimary: config.fields?.quotaPrefix !== false,
    lang: config.lang || "zh",
    state,
    nowMs,
  });
  if (quotaRes.dirty) stateDirty = true;

  if (state && data.context_window && typeof data.context_window === "object") {
    const cw = data.context_window;
    const snap = {
      ts: nowMs,
      model: model,
      context_window_size: typeof cw.context_window_size === "number" ? cw.context_window_size : null,
      used_percentage: typeof cw.used_percentage === "number" ? cw.used_percentage : null,
      remaining_percentage: typeof cw.remaining_percentage === "number" ? cw.remaining_percentage : null,
      total_input_tokens: typeof cw.total_input_tokens === "number" ? cw.total_input_tokens : null,
      total_output_tokens: typeof cw.total_output_tokens === "number" ? cw.total_output_tokens : null,
      current_usage:
        cw.current_usage && typeof cw.current_usage === "object"
          ? {
              input_tokens: cw.current_usage.input_tokens ?? null,
              output_tokens: cw.current_usage.output_tokens ?? null,
              cache_read_input_tokens: cw.current_usage.cache_read_input_tokens ?? null,
              cache_creation_input_tokens: cw.current_usage.cache_creation_input_tokens ?? null,
            }
          : null,
      inferred_compact_ceiling: context.compactCeiling,
    };
    const prev = state.lastContext;
    if (
      !prev ||
      prev.context_window_size !== snap.context_window_size ||
      prev.used_percentage !== snap.used_percentage ||
      prev.current_usage?.input_tokens !== snap.current_usage?.input_tokens ||
      prev.current_usage?.cache_read_input_tokens !== snap.current_usage?.cache_read_input_tokens
    ) {
      state.lastContext = snap;
      stateDirty = true;
    }
  }

  const yolo = detectYoloMode(data, {
    env,
    detectRuntimeYolo,
    agySettingsPath,
    ancestorArgs,
  });

  if (state && conversationId && state.conversations[conversationId]) {
    const conv = state.conversations[conversationId];
    const nextSnap = {
      savedAtMs: nowMs,
      conversation_id: conversationId,
      cwd,
      transcript_path: typeof data.transcript_path === "string" ? data.transcript_path : null,
      model: data.model ?? null,
      agent_state: agentState,
      cycle_mode: typeof data.cycle_mode === "string" ? data.cycle_mode : null,
      dangerously_skip_permissions: yolo,
      context_window: data.context_window ?? null,
      cost: data.cost ?? null,
      quota: data.quota ?? null,
      vcs: data.vcs ?? null,
      subagents: Array.isArray(data.subagents) ? data.subagents : [],
      task_count: typeof data.task_count === "number" ? data.task_count : 0,
      tool_confirmation_pending: Boolean(data.tool_confirmation_pending),
    };
    const prevSnap = conv.lastSnapshot;
    const snapshotChanged =
      !prevSnap ||
      nowMs - (prevSnap.savedAtMs || 0) >= 15_000 ||
      prevSnap.agent_state !== nextSnap.agent_state ||
      prevSnap.cycle_mode !== nextSnap.cycle_mode ||
      prevSnap.dangerously_skip_permissions !== nextSnap.dangerously_skip_permissions ||
      prevSnap.context_window?.used_percentage !== nextSnap.context_window?.used_percentage ||
      prevSnap.context_window?.total_input_tokens !== nextSnap.context_window?.total_input_tokens ||
      prevSnap.model?.id !== nextSnap.model?.id;
    if (snapshotChanged) {
      conv.lastSnapshot = nextSnap;
      conv.updatedAt = nowMs;
      stateDirty = true;
    }
  }

  if (persistState && stateDirty && state) {
    saveState(resolvedStatePath, state);
  }

  const subagents = Array.isArray(data.subagents) ? data.subagents : [];
  const runningSubagents = subagents.filter(
    (s) => s && (s.status === "running" || s.status === "waiting")
  ).length;

  const terminalWidth =
    typeof data.terminal_width === "number" && data.terminal_width > 20
      ? Math.floor(data.terminal_width)
      : Number.parseInt(env?.COLUMNS || "", 10) || process.stdout.columns || 140;

  return {
    model,
    modelInfo,
    activeGroup,
    agentState,
    yolo,
    cycleMode: typeof data.cycle_mode === "string" ? data.cycle_mode : null,
    toolConfirmationPending: Boolean(data.tool_confirmation_pending),
    runningSubagents,
    taskCount: typeof data.task_count === "number" ? data.task_count : 0,
    artifactCount: typeof data.artifact_count === "number" ? data.artifact_count : 0,
    sandboxEnabled: Boolean(data.sandbox?.enabled),
    context: {
      usedTokens: context.usedTokens,
      limitTokens: context.limitTokens,
      displayLimitTokens: context.displayLimitTokens,
      limitIsCompactCeiling: context.limitIsCompactCeiling,
      usedPct: context.usedPct,
      compactCeiling: context.compactCeiling,
      remainingToCompact: context.remainingToCompact,
      lastTurnTokenDelta,
      lastTurnCompacted,
    },
    workspace: {
      dirName,
      branch,
      dirty,
    },
    quota: {
      buckets: quotaRes.buckets,
      // Backward-compatible direct references
      fiveHour: quotaRes.allBuckets.find((b) => b.window === "5h") || null,
      weekly: quotaRes.allBuckets.find((b) => b.window === "weekly") || null,
    },
    session: {
      durationSec: sessionDurationSec,
      turns: turnCount,
      cacheHitPct,
      cacheRemainingSec,
      cacheExpiresAtMs,
      lastTurnDurationSec,
      lastTurnTps,
      totalInputTokens,
      totalOutputTokens: sessionTotalOutputTokens,
      costUsd: sessionCostUsd,
      lastTurnCostUsd,
      lastTurnUsage: turnMetrics.lastTurnUsage,
    },
    terminalWidth,
  };
}

export function samplePayload(variant = "default") {
  const width = process.stdout.columns || 140;

  if (variant === "fresh") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_048_576,
        used_percentage: 0,
        current_usage: null,
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "gemini-5h": { remaining_fraction: 0.978, reset_in_seconds: 2 * 3600 + 20 * 60 },
        "gemini-weekly": { remaining_fraction: 0.887, reset_in_seconds: (3 * 24 + 21) * 3600 },
        "3p-weekly": { remaining_fraction: 1.0 },
      },
      terminal_width: width,
    };
  }

  if (variant === "chill") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 512000,
        used_percentage: 12.4,
        current_usage: {
          input_tokens: 4500,
          cache_read_input_tokens: 59000,
          cache_creation_input_tokens: 0,
          output_tokens: 420,
        },
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "gemini-5h": { remaining_fraction: 0.986, reset_in_seconds: 2 * 3600 + 56 * 60 },
        "gemini-weekly": { remaining_fraction: 0.888, reset_in_seconds: (3 * 24 + 21) * 3600 },
        "3p-weekly": { remaining_fraction: 1.0 },
      },
      session_stats: {
        duration_seconds: 18 * 60,
        turns: 5,
        cache_hit_percentage: 93,
        cache_ttl_remaining_seconds: 240,
        last_turn_token_delta: 8400,
        last_turn_duration_seconds: 24,
        last_turn_tps: 118,
        session_input_tokens: 186_000,
        session_output_tokens: 4_200,
        session_cost_usd: 0.24,
      },
      terminal_width: width,
    };
  }

  if (variant === "crit") {
    return {
      cwd: "/workspace/my-project",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 400000,
        used_percentage: 93,
        auto_compact_limit: 368000,
        current_usage: {
          input_tokens: 18000,
          cache_read_input_tokens: 342000,
          cache_creation_input_tokens: 0,
          output_tokens: 900,
        },
      },
      vcs: { type: "git", branch: "feat/solbar-v2", dirty: true },
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.04,
          reset_in_seconds: 95 * 60,
          burn_eta_seconds: 14 * 60,
        },
        "gemini-weekly": {
          remaining_fraction: 0.07,
          reset_in_seconds: 18 * 3600,
          burn_eta_seconds: 3 * 3600,
        },
      },
      session_stats: {
        duration_seconds: 3 * 3600 + 14 * 60,
        turns: 47,
        cache_hit_percentage: 98,
        cache_ttl_remaining_seconds: 42,
        last_turn_token_delta: 26000,
        last_turn_duration_seconds: 95,
        last_turn_tps: 94,
        session_input_tokens: 4_850_000,
        session_output_tokens: 92_000,
        session_cost_usd: 4.82,
      },
      terminal_width: width,
    };
  }

  if (variant === "claude") {
    return {
      cwd: "/workspace/my-project",
      model: {
        id: "claude-opus-5-5-high",
        display_name: "Claude Opus 5.5 (High)",
        effort: "high",
        quota_bucket: "3p-weekly",
      },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 24,
        auto_compact_limit: 512_000,
        current_usage: {
          input_tokens: 6_200,
          cache_read_input_tokens: 116_800,
          cache_creation_input_tokens: 0,
          output_tokens: 850,
        },
      },
      vcs: { type: "git", branch: "main", dirty: false },
      quota: {
        "3p-5h": { remaining_fraction: 0.94, reset_in_seconds: 4 * 3600 + 12 * 60 },
        "3p-weekly": { remaining_fraction: 0.86, reset_in_seconds: (5 * 24 + 8) * 3600 },
        "gemini-weekly": { remaining_fraction: 0.88, reset_in_seconds: (3 * 24 + 20) * 3600 },
      },
      session_stats: {
        duration_seconds: 26 * 60,
        turns: 7,
        cache_hit_percentage: 95,
        cache_ttl_remaining_seconds: 210,
        last_turn_token_delta: 14_000,
        last_turn_duration_seconds: 18,
        last_turn_tps: 76,
        session_input_tokens: 420_000,
        session_output_tokens: 11_400,
        session_cost_usd: 0.68,
      },
      terminal_width: width,
    };
  }

  // Default: mirrors the rich 3-line Solarized Dark reference showcase
  return {
    cwd: "/workspace/my-project",
    model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
    agent_state: "idle",
    cycle_mode: "auto",
    subagents: [{ name: "research", role: "Codebase Researcher", status: "running" }],
    context_window: {
      context_window_size: 400000,
      used_percentage: 58,
      auto_compact_limit: 367000,
      current_usage: {
        input_tokens: 2300,
        cache_read_input_tokens: 228700,
        cache_creation_input_tokens: 0,
        output_tokens: 680,
      },
    },
    vcs: { type: "git", branch: "main", dirty: false },
    quota: {
      "gemini-5h": {
        remaining_fraction: 0.91,
        reset_in_seconds: 3 * 3600 + 20 * 60,
      },
      "gemini-weekly": {
        remaining_fraction: 0.27,
        reset_in_seconds: 24 * 3600,
        burn_eta_seconds: 12 * 3600,
      },
      "3p-weekly": {
        remaining_fraction: 0.105,
        reset_in_seconds: 24 * 3600,
        burn_eta_seconds: 17 * 3600,
      },
    },
    session_stats: {
      duration_seconds: 82 * 60,
      turns: 22,
      cache_hit_percentage: 99,
      last_turn_token_delta: 13000,
      last_turn_duration_seconds: 80,
      last_turn_tps: 128,
      session_input_tokens: 1_240_000,
      session_output_tokens: 24_500,
      session_cost_usd: 1.45,
    },
    terminal_width: width,
  };
}
