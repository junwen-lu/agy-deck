import fs from "node:fs";
import { computeUsageCost } from "./pricing.js";

const PARSED_SCHEMA_VERSION = 4;
const CREATED_AT_RE = /"(?:created_at|timestamp)"\s*:\s*"([^"]+)"/;

function parseIsoMs(value) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function extractLineTimestampMs(line) {
  const m = line.match(CREATED_AT_RE);
  if (!m) return null;
  return parseIsoMs(m[1]);
}

function getNumber(obj, ...keys) {
  for (const k of keys) {
    if (typeof obj[k] === "number" && Number.isFinite(obj[k])) return obj[k];
  }
  return 0;
}

function emptyUsageTotals() {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
    outputTokens: 0,
    byModel: {},
  };
}

function addUsage(bucket, modelName, { inputTokens, cacheReadTokens, cacheCreateTokens, outputTokens }) {
  bucket.inputTokens += inputTokens;
  bucket.cacheReadTokens += cacheReadTokens;
  bucket.cacheCreateTokens += cacheCreateTokens;
  bucket.outputTokens += outputTokens;

  const key = typeof modelName === "string" && modelName.trim() ? modelName.trim() : "unknown";
  if (!bucket.byModel[key]) {
    bucket.byModel[key] = {
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheCreateTokens: 0,
      outputTokens: 0,
    };
  }
  bucket.byModel[key].inputTokens += inputTokens;
  bucket.byModel[key].cacheReadTokens += cacheReadTokens;
  bucket.byModel[key].cacheCreateTokens += cacheCreateTokens;
  bucket.byModel[key].outputTokens += outputTokens;
}

/**
 * Parse raw JSONL transcript text into turn, cache, usage, and model-call timing statistics.
 * Designed to skip large GENERIC tool-output lines before JSON.parse for speed.
 */
export function parseTranscriptText(text) {
  if (!text || typeof text !== "string") return null;

  const lines = text.split("\n");
  let sessionStartMs = null;
  let lastCacheActivityMs = null;
  let totalInput = 0;
  let totalCacheRead = 0;
  const sessionUsage = emptyUsageTotals();
  const turns = [];
  let currentTurn = null;
  let pendingToolPlanner = null;
  let compactedSincePrevTurn = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Fast pre-filter: only JSON.parse USER_INPUT, PLANNER_RESPONSE, CHECKPOINT, or very first line.
    const maybeRelevant =
      i === 0 ||
      line.includes('"USER_INPUT"') ||
      line.includes('"PLANNER_RESPONSE"') ||
      line.includes('"CHECKPOINT"') ||
      line.includes('"CONTEXT_COMPACTION"');
    if (!maybeRelevant) {
      // Capture completion timestamp of a preceding tool-calling PLANNER_RESPONSE from
      // the first subsequent tool step without JSON.parse-ing large tool outputs.
      if (pendingToolPlanner) {
        const nextTs = extractLineTimestampMs(line);
        if (nextTs !== null && nextTs > pendingToolPlanner.startMs) {
          const dtMs = nextTs - pendingToolPlanner.startMs;
          if (dtMs <= 600_000 && pendingToolPlanner.outputTokens > 0) {
            pendingToolPlanner.turn.measuredOutputTokens += pendingToolPlanner.outputTokens;
            pendingToolPlanner.turn.measuredModelMs += dtMs;
          }
        }
        pendingToolPlanner = null;
      }
      continue;
    }

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // Tolerate truncated trailing line while agy is actively writing.
      continue;
    }
    if (!entry || typeof entry !== "object") continue;

    const ts = parseIsoMs(entry.created_at ?? entry.timestamp);
    if (ts !== null && (sessionStartMs === null || ts < sessionStartMs)) {
      sessionStartMs = ts;
    }

    if (entry.type === "CHECKPOINT" || entry.type === "CONTEXT_COMPACTION") {
      pendingToolPlanner = null;
      if (currentTurn) {
        currentTurn.compacted = true;
        currentTurn.postCompactStartTokens = null;
      } else {
        compactedSincePrevTurn = true;
      }
      continue;
    }

    if (entry.type === "USER_INPUT") {
      if (entry.source === "SYSTEM") continue;
      pendingToolPlanner = null;
      // Previous turn is definitely completed once a new user turn starts.
      if (currentTurn) {
        currentTurn.isComplete = true;
      }
      currentTurn = {
        index: turns.length + 1,
        startMs: ts,
        endMs: ts,
        firstPromptTokens: null,
        endContextTokens: null,
        compacted: compactedSincePrevTurn,
        postCompactStartTokens: null,
        measuredOutputTokens: 0,
        measuredModelMs: 0,
        finalCallStartMs: null,
        finalCallOutputTokens: 0,
        lastPlannerStepIndex: null,
        usage: emptyUsageTotals(),
        isComplete: false,
      };
      compactedSincePrevTurn = false;
      turns.push(currentTurn);
      continue;
    }

    if (entry.type === "PLANNER_RESPONSE") {
      pendingToolPlanner = null;
      const inputTokens = getNumber(entry, "input_tokens");
      const cacheReadTokens = getNumber(entry, "cache_read_tokens", "cache_read_input_tokens");
      const cacheCreateTokens = getNumber(
        entry,
        "cache_creation_tokens",
        "cache_creation_input_tokens"
      );
      const outputTokens = getNumber(entry, "output_tokens");
      const modelName = typeof entry.model === "string" ? entry.model : null;

      const promptTotal = inputTokens + cacheReadTokens + cacheCreateTokens;
      if (promptTotal > 0 || outputTokens > 0) {
        addUsage(sessionUsage, modelName, {
          inputTokens,
          cacheReadTokens,
          cacheCreateTokens,
          outputTokens,
        });
      }
      if (promptTotal > 0) {
        totalInput += promptTotal;
        totalCacheRead += cacheReadTokens;
        if (ts !== null && (lastCacheActivityMs === null || ts >= lastCacheActivityMs)) {
          lastCacheActivityMs = ts;
        }
      }

      if (currentTurn) {
        if (ts !== null && (currentTurn.endMs === null || ts >= currentTurn.endMs)) {
          currentTurn.endMs = ts;
        }
        if (typeof entry.step_index === "number") {
          currentTurn.lastPlannerStepIndex = entry.step_index;
        }
        if (promptTotal > 0 || outputTokens > 0) {
          if (promptTotal > 0) {
            if (currentTurn.firstPromptTokens === null) {
              currentTurn.firstPromptTokens = promptTotal;
            }
            if (currentTurn.compacted && currentTurn.postCompactStartTokens === null) {
              currentTurn.postCompactStartTokens = promptTotal;
            }
          }
          currentTurn.endContextTokens = promptTotal + outputTokens;
          addUsage(currentTurn.usage, modelName, {
            inputTokens,
            cacheReadTokens,
            cacheCreateTokens,
            outputTokens,
          });
        }
        const hasToolCalls = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
        if (hasToolCalls && ts !== null && outputTokens > 0) {
          pendingToolPlanner = {
            startMs: ts,
            outputTokens,
            turn: currentTurn,
          };
        }
        if (!hasToolCalls && entry.status === "DONE") {
          currentTurn.isComplete = true;
          currentTurn.finalCallStartMs = ts;
          currentTurn.finalCallOutputTokens = outputTokens;
        } else {
          currentTurn.isComplete = false;
          currentTurn.finalCallStartMs = null;
          currentTurn.finalCallOutputTokens = 0;
        }
      }
      continue;
    }

    if (pendingToolPlanner && ts !== null) {
      if (ts > pendingToolPlanner.startMs) {
        const dtMs = ts - pendingToolPlanner.startMs;
        if (dtMs <= 600_000 && pendingToolPlanner.outputTokens > 0) {
          pendingToolPlanner.turn.measuredOutputTokens += pendingToolPlanner.outputTokens;
          pendingToolPlanner.turn.measuredModelMs += dtMs;
        }
      }
      pendingToolPlanner = null;
    }
  }

  const cacheHitPct =
    totalInput > 0 ? Math.max(0, Math.min(100, (totalCacheRead / totalInput) * 100)) : null;

  return {
    schemaVersion: PARSED_SCHEMA_VERSION,
    sessionStartMs,
    lastCacheActivityMs,
    turnCount: turns.length,
    cacheHitPct,
    sessionUsage,
    turns,
  };
}

/**
 * Derive last-completed-turn token delta, duration, output TPS, and cost metrics given live agent_state.
 */
export function resolveTurnMetrics(
  parsed,
  {
    agentState = "idle",
    nowMs = Date.now(),
    cacheTtlSeconds = 300,
    observedTurnEndMs = null,
    customPricing = null,
    fallbackModel = null,
  } = {}
) {
  if (!parsed) {
    return {
      sessionDurationSec: null,
      turnCount: null,
      cacheHitPct: null,
      cacheRemainingSec: null,
      cacheExpiresAtMs: null,
      lastTurnTokenDelta: null,
      lastTurnCompacted: false,
      lastTurnDurationSec: null,
      lastTurnTps: null,
      lastTurnUsage: null,
      lastTurnCostUsd: null,
      sessionUsage: null,
      sessionCostUsd: null,
      completedTurnIndex: 0,
      currentTurnStartMs: null,
    };
  }

  const sessionDurationSec =
    parsed.sessionStartMs !== null
      ? Math.max(0, Math.floor((nowMs - parsed.sessionStartMs) / 1000))
      : null;

  let cacheRemainingSec = null;
  let cacheExpiresAtMs = null;
  if (
    typeof parsed.lastCacheActivityMs === "number" &&
    typeof cacheTtlSeconds === "number" &&
    cacheTtlSeconds > 0
  ) {
    cacheExpiresAtMs = parsed.lastCacheActivityMs + cacheTtlSeconds * 1000;
    const elapsedSec = Math.max(0, (nowMs - parsed.lastCacheActivityMs) / 1000);
    cacheRemainingSec = Math.max(0, Math.round(cacheTtlSeconds - elapsedSec));
  }

  const isActive =
    agentState === "working" || agentState === "tool_use" || agentState === "reviewing";
  const turns = Array.isArray(parsed.turns) ? parsed.turns : [];

  let completedIdx = -1;
  if (turns.length > 0) {
    const lastIdx = turns.length - 1;
    if (!isActive && turns[lastIdx].isComplete) {
      completedIdx = lastIdx;
    } else if (lastIdx > 0) {
      completedIdx = lastIdx - 1;
    }
  }

  let lastTurnTokenDelta = null;
  let lastTurnCompacted = false;
  let lastTurnDurationSec = null;
  let lastTurnTps = null;
  let lastTurnUsage = null;
  let lastTurnCostUsd = null;
  let completedTurnIndex = 0;

  if (completedIdx >= 0) {
    const target = turns[completedIdx];
    const nextTurn = completedIdx + 1 < turns.length ? turns[completedIdx + 1] : null;
    completedTurnIndex = target.index;
    if (typeof target.endContextTokens === "number") {
      const prev = completedIdx > 0 ? turns[completedIdx - 1] : null;
      const inferredCompaction =
        !target.compacted &&
        prev &&
        typeof prev.endContextTokens === "number" &&
        prev.endContextTokens > 0 &&
        typeof target.firstPromptTokens === "number" &&
        target.firstPromptTokens > 0 &&
        target.firstPromptTokens < prev.endContextTokens * 0.5 &&
        target.endContextTokens < prev.endContextTokens;

      if (target.compacted || inferredCompaction) {
        lastTurnCompacted = true;
        const baseline =
          typeof target.postCompactStartTokens === "number"
            ? target.postCompactStartTokens
            : typeof target.firstPromptTokens === "number"
              ? target.firstPromptTokens
              : null;
        lastTurnTokenDelta =
          baseline !== null ? Math.max(0, target.endContextTokens - baseline) : 0;
      } else if (prev && typeof prev.endContextTokens === "number") {
        lastTurnTokenDelta = target.endContextTokens - prev.endContextTokens;
      } else {
        lastTurnTokenDelta = target.endContextTokens;
      }
    }
    if (target.startMs !== null && target.endMs !== null && target.endMs >= target.startMs) {
      lastTurnDurationSec = Math.max(0, Math.round((target.endMs - target.startMs) / 1000));
    }

    if (target.usage && typeof target.usage === "object") {
      const promptTotal =
        (target.usage.inputTokens || 0) +
        (target.usage.cacheReadTokens || 0) +
        (target.usage.cacheCreateTokens || 0);
      const outputTokens = target.usage.outputTokens || 0;
      if (promptTotal > 0 || outputTokens > 0) {
        lastTurnUsage = {
          promptTokens: promptTotal,
          inputTokens: target.usage.inputTokens || 0,
          cacheReadTokens: target.usage.cacheReadTokens || 0,
          cacheCreateTokens: target.usage.cacheCreateTokens || 0,
          outputTokens,
          cacheHitPct:
            promptTotal > 0 ? Math.max(0, Math.min(100, ((target.usage.cacheReadTokens || 0) / promptTotal) * 100)) : null,
        };
        lastTurnCostUsd = computeUsageCost(target.usage.byModel, {
          customPricing,
          fallbackModel,
        });
      }
    }

    let totalOut = typeof target.measuredOutputTokens === "number" ? target.measuredOutputTokens : 0;
    let totalModelMs = typeof target.measuredModelMs === "number" ? target.measuredModelMs : 0;

    if (
      typeof observedTurnEndMs === "number" &&
      typeof target.finalCallStartMs === "number" &&
      typeof target.finalCallOutputTokens === "number" &&
      target.finalCallOutputTokens > 0 &&
      observedTurnEndMs > target.finalCallStartMs
    ) {
      const finalCallMs = observedTurnEndMs - target.finalCallStartMs;
      const beforeNextTurn =
        !nextTurn || typeof nextTurn.startMs !== "number" || observedTurnEndMs <= nextTurn.startMs + 2000;
      if (finalCallMs <= 600_000 && beforeNextTurn) {
        totalOut += target.finalCallOutputTokens;
        totalModelMs += finalCallMs;
      }
    }

    if (totalOut >= 5 && totalModelMs >= 500) {
      lastTurnTps = totalOut / (totalModelMs / 1000);
    }
  }

  let sessionUsage = null;
  if (parsed.sessionUsage && typeof parsed.sessionUsage === "object") {
    const promptTotal =
      (parsed.sessionUsage.inputTokens || 0) +
      (parsed.sessionUsage.cacheReadTokens || 0) +
      (parsed.sessionUsage.cacheCreateTokens || 0);
    const outputTokens = parsed.sessionUsage.outputTokens || 0;
    if (promptTotal > 0 || outputTokens > 0) {
      sessionUsage = {
        promptTokens: promptTotal,
        inputTokens: parsed.sessionUsage.inputTokens || 0,
        cacheReadTokens: parsed.sessionUsage.cacheReadTokens || 0,
        cacheCreateTokens: parsed.sessionUsage.cacheCreateTokens || 0,
        outputTokens,
      };
    }
  }

  const sessionCostUsd = parsed.sessionUsage
    ? computeUsageCost(parsed.sessionUsage.byModel, { customPricing, fallbackModel })
    : null;

  const activeTurn = turns.length > 0 ? turns[turns.length - 1] : null;

  return {
    sessionDurationSec,
    turnCount: parsed.turnCount > 0 ? parsed.turnCount : null,
    cacheHitPct: parsed.cacheHitPct,
    cacheRemainingSec,
    cacheExpiresAtMs,
    lastTurnTokenDelta,
    lastTurnCompacted,
    lastTurnDurationSec,
    lastTurnTps,
    lastTurnUsage,
    lastTurnCostUsd,
    sessionUsage,
    sessionCostUsd,
    completedTurnIndex,
    currentTurnStartMs: activeTurn?.startMs ?? null,
  };
}

/**
 * Analyze a transcript JSONL file with mtime+size cache support.
 */
export function analyzeTranscriptFile(transcriptPath, cacheEntry = null) {
  if (!transcriptPath || typeof transcriptPath !== "string") {
    return { parsed: null, cache: cacheEntry, changed: false };
  }

  let stat;
  try {
    stat = fs.statSync(transcriptPath);
  } catch {
    return { parsed: null, cache: cacheEntry, changed: false };
  }

  if (
    cacheEntry &&
    cacheEntry.path === transcriptPath &&
    cacheEntry.mtimeMs === stat.mtimeMs &&
    cacheEntry.size === stat.size &&
    cacheEntry.parsed &&
    cacheEntry.parsed.schemaVersion === PARSED_SCHEMA_VERSION
  ) {
    return { parsed: cacheEntry.parsed, cache: cacheEntry, changed: false };
  }

  try {
    const text = fs.readFileSync(transcriptPath, "utf8");
    const parsed = parseTranscriptText(text);
    const nextCache = {
      path: transcriptPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      parsed,
    };
    return { parsed, cache: nextCache, changed: true };
  } catch {
    return { parsed: null, cache: cacheEntry, changed: false };
  }
}
