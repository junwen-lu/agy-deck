import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STATE_VERSION = 1;
const MAX_CONVERSATIONS = 16;
const MAX_SAMPLES_PER_BUCKET = 180;
const MIN_SAMPLE_INTERVAL_MS = 60_000;
const MIN_CHANGE_INTERVAL_MS = 15_000;
const MIN_CHANGE_PCT = 0.1;

function emptyState() {
  return {
    version: STATE_VERSION,
    quotaHistory: {},
    conversations: {},
    modelCeilings: {},
    lastContext: null,
  };
}

function expandHome(filePath) {
  if (typeof filePath !== "string" || !filePath) return filePath;
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function getStateFilePath(env = process.env) {
  const dir = env.AGY_SOLBAR_STATE_DIR
    ? expandHome(env.AGY_SOLBAR_STATE_DIR)
    : path.join(
        env.XDG_CACHE_HOME ? expandHome(env.XDG_CACHE_HOME) : path.join(os.homedir(), ".cache"),
        "agy-solbar"
      );
  return path.join(dir, "state.json");
}

export function loadState(stateFilePath) {
  try {
    if (!stateFilePath || !fs.existsSync(stateFilePath)) return emptyState();
    const raw = fs.readFileSync(stateFilePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      version: STATE_VERSION,
      quotaHistory:
        parsed.quotaHistory && typeof parsed.quotaHistory === "object" ? parsed.quotaHistory : {},
      conversations:
        parsed.conversations && typeof parsed.conversations === "object"
          ? parsed.conversations
          : {},
      modelCeilings:
        parsed.modelCeilings && typeof parsed.modelCeilings === "object"
          ? parsed.modelCeilings
          : {},
      lastContext:
        parsed.lastContext && typeof parsed.lastContext === "object" ? parsed.lastContext : null,
    };
  } catch {
    return emptyState();
  }
}

export function saveState(stateFilePath, state) {
  if (!stateFilePath) return false;
  const tmpPath = `${stateFilePath}.${process.pid}.${Date.now()}.tmp`;
  const serialized = JSON.stringify(state);
  try {
    const dir = path.dirname(stateFilePath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.renameSync(tmpPath, stateFilePath);
    } catch (renameErr) {
      // On Windows, concurrent readers/writers can briefly lock the target during rename.
      if (process.platform === "win32") {
        fs.writeFileSync(stateFilePath, serialized, "utf8");
      } else {
        throw renameErr;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore best-effort cleanup failure
    }
  }
}

export function recordQuotaSample(state, bucket, nowMs = Date.now()) {
  if (!bucket || !bucket.id || typeof bucket.usedPct !== "number") {
    return { samples: [], dirty: false };
  }

  const windowMs = (bucket.windowSeconds || 7 * 24 * 3600) * 1000;
  const resetTimeMs =
    typeof bucket.resetTime === "string" && Number.isFinite(Date.parse(bucket.resetTime))
      ? Date.parse(bucket.resetTime)
      : bucket.resetSeconds !== null
        ? nowMs + bucket.resetSeconds * 1000
        : null;

  let samples = Array.isArray(state.quotaHistory[bucket.id])
    ? state.quotaHistory[bucket.id].filter(
        (s) => s && typeof s.ts === "number" && typeof s.usedPct === "number"
      )
    : [];

  let dirty = false;
  const last = samples[samples.length - 1];

  // Detect quota window reset (usage dropped notably or reset timestamp moved forward)
  if (last) {
    const usageReset = last.usedPct - bucket.usedPct > 2;
    const resetMoved =
      resetTimeMs !== null &&
      typeof last.resetTimeMs === "number" &&
      resetTimeMs - last.resetTimeMs > 120_000;
    if (usageReset || resetMoved) {
      samples = [];
      dirty = true;
    }
  }

  // Prune samples older than the bucket window
  const cutoff = nowMs - windowMs;
  const pruned = samples.filter((s) => s.ts >= cutoff);
  if (pruned.length !== samples.length) {
    samples = pruned;
    dirty = true;
  }

  const latest = samples[samples.length - 1];
  const shouldAppend =
    !latest ||
    nowMs - latest.ts >= MIN_SAMPLE_INTERVAL_MS ||
    (Math.abs(bucket.usedPct - latest.usedPct) >= MIN_CHANGE_PCT &&
      nowMs - latest.ts >= MIN_CHANGE_INTERVAL_MS);

  if (shouldAppend) {
    samples.push({
      ts: nowMs,
      usedPct: Number(bucket.usedPct.toFixed(3)),
      resetTimeMs,
    });
    if (samples.length > MAX_SAMPLES_PER_BUCKET) {
      samples = samples.slice(samples.length - MAX_SAMPLES_PER_BUCKET);
    }
    dirty = true;
  }

  state.quotaHistory[bucket.id] = samples;
  return { samples, dirty };
}

/**
 * Estimate seconds until quota exhaustion.
 * Prefers recent observed consumption slope (when enough samples exist),
 * falling back to average consumption across the elapsed portion of the current window.
 * Returns null if quota is not projected to run out before reset.
 */
export function estimateBurnEtaSeconds(bucket, samples = [], nowMs = Date.now()) {
  if (!bucket || typeof bucket.usedPct !== "number" || typeof bucket.remainingPct !== "number") {
    return null;
  }
  if (bucket.remainingPct <= 0) return 0;
  if (bucket.resetSeconds === null || bucket.resetSeconds <= 0) return null;

  const isFiveHour = bucket.window === "5h";
  const windowSec = bucket.windowSeconds || (isFiveHour ? 5 * 3600 : 7 * 24 * 3600);

  // 1) Recent observed slope from local sample history
  let recentEtaSec = null;
  const lookbackMs = isFiveHour ? 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
  const minSpanSec = isFiveHour ? 10 * 60 : 15 * 60;
  const minDeltaPct = 0.5;

  if (Array.isArray(samples) && samples.length >= 2) {
    const targetStart = nowMs - lookbackMs;
    let baseline = null;
    for (const s of samples) {
      if (s.ts >= targetStart) {
        baseline = s;
        break;
      }
    }
    if (!baseline) baseline = samples[0];

    const spanSec = (nowMs - baseline.ts) / 1000;
    const deltaUsed = bucket.usedPct - baseline.usedPct;
    if (spanSec >= minSpanSec && deltaUsed >= minDeltaPct) {
      const ratePerSec = deltaUsed / spanSec;
      recentEtaSec = Math.round(bucket.remainingPct / ratePerSec);
    }
  }

  // 2) Window-average rate fallback (works immediately without warm-up)
  let avgEtaSec = null;
  const elapsedSec = windowSec - bucket.resetSeconds;
  const minElapsedSec = isFiveHour ? 15 * 60 : 2 * 3600;
  const minAvgUsedPct = isFiveHour ? 10 : 5;

  if (elapsedSec >= minElapsedSec && bucket.usedPct >= minAvgUsedPct) {
    const avgRatePerSec = bucket.usedPct / elapsedSec;
    avgEtaSec = Math.round(bucket.remainingPct / avgRatePerSec);
  }

  const candidate = recentEtaSec !== null ? recentEtaSec : avgEtaSec;
  if (candidate === null || !Number.isFinite(candidate) || candidate <= 0) return null;

  // Only warn when projected to run out BEFORE the quota resets
  if (candidate >= bucket.resetSeconds) return null;
  return candidate;
}

function isWorkingState(agentState) {
  return agentState === "working" || agentState === "tool_use" || agentState === "reviewing";
}

function pruneConversations(conversations) {
  const keys = Object.keys(conversations);
  if (keys.length <= MAX_CONVERSATIONS) return false;
  keys.sort((a, b) => (conversations[b]?.updatedAt || 0) - (conversations[a]?.updatedAt || 0));
  for (const oldKey of keys.slice(MAX_CONVERSATIONS)) {
    delete conversations[oldKey];
  }
  return true;
}

/**
 * Track per-conversation turn start/end timing and cache transcript parse results.
 */
export function updateConversationTiming(
  state,
  {
    conversationId,
    cwd = null,
    agentState,
    completedTurnIndex,
    currentTurnStartMs,
    transcriptCache,
    totalOutputTokens = null,
  },
  nowMs = Date.now()
) {
  if (!conversationId) {
    return {
      observedTurnDurationSec: null,
      observedTurnEndMs: null,
      observedFallbackTps: null,
      dirty: false,
    };
  }

  let dirty = false;
  let conv = state.conversations[conversationId];
  if (!conv || typeof conv !== "object") {
    conv = {
      updatedAt: nowMs,
      cwd: cwd || null,
      lastAgentState: null,
      activeTurnStartMs: null,
      activeTurnStartOutputTokens: null,
      completedTurnIndex: 0,
      lastCompletedTurnDurationSec: null,
      lastCompletedTurnEndMs: null,
      lastCompletedTurnFallbackTps: null,
      transcriptCache: null,
      lastSnapshot: null,
    };
    state.conversations[conversationId] = conv;
    dirty = true;
  }

  if (cwd && conv.cwd !== cwd) {
    conv.cwd = cwd;
    dirty = true;
  }

  const prevWorking = isWorkingState(conv.lastAgentState);
  const nowWorking = isWorkingState(agentState);

  if (nowWorking && !prevWorking) {
    conv.activeTurnStartMs = currentTurnStartMs || nowMs;
    conv.activeTurnStartOutputTokens =
      typeof totalOutputTokens === "number" && Number.isFinite(totalOutputTokens)
        ? totalOutputTokens
        : null;
    dirty = true;
  } else if (!nowWorking && prevWorking && agentState === "idle") {
    const startMs = currentTurnStartMs || conv.activeTurnStartMs;
    if (typeof startMs === "number" && nowMs >= startMs) {
      conv.lastCompletedTurnDurationSec = Math.max(1, Math.round((nowMs - startMs) / 1000));
      conv.completedTurnIndex = completedTurnIndex || conv.completedTurnIndex + 1;
      if (
        typeof totalOutputTokens === "number" &&
        typeof conv.activeTurnStartOutputTokens === "number"
      ) {
        const deltaOut = totalOutputTokens - conv.activeTurnStartOutputTokens;
        const durMs = nowMs - startMs;
        if (deltaOut >= 5 && durMs >= 500) {
          conv.lastCompletedTurnFallbackTps = deltaOut / (durMs / 1000);
        } else {
          conv.lastCompletedTurnFallbackTps = null;
        }
      }
    }
    conv.lastCompletedTurnEndMs = nowMs;
    conv.activeTurnStartMs = null;
    conv.activeTurnStartOutputTokens = null;
    dirty = true;
  }

  if (agentState && conv.lastAgentState !== agentState) {
    conv.lastAgentState = agentState;
    dirty = true;
  }

  if (
    transcriptCache &&
    (!conv.transcriptCache ||
      conv.transcriptCache.mtimeMs !== transcriptCache.mtimeMs ||
      conv.transcriptCache.size !== transcriptCache.size ||
      conv.transcriptCache.path !== transcriptCache.path)
  ) {
    conv.transcriptCache = transcriptCache;
    dirty = true;
  }

  if (dirty) {
    conv.updatedAt = nowMs;
    pruneConversations(state.conversations);
  }

  // Only apply observed duration/fallback TPS if it matches the latest completed turn (or transcript has none)
  const matchesTurn = !completedTurnIndex || conv.completedTurnIndex === completedTurnIndex;
  const observedTurnDurationSec =
    typeof conv.lastCompletedTurnDurationSec === "number" && matchesTurn
      ? conv.lastCompletedTurnDurationSec
      : null;
  const observedTurnEndMs =
    typeof conv.lastCompletedTurnEndMs === "number" ? conv.lastCompletedTurnEndMs : null;
  const observedFallbackTps =
    typeof conv.lastCompletedTurnFallbackTps === "number" && matchesTurn
      ? conv.lastCompletedTurnFallbackTps
      : null;

  return { observedTurnDurationSec, observedTurnEndMs, observedFallbackTps, dirty };
}
