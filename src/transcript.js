import fs from "node:fs";
import { computeUsageCost } from "./pricing.js";

export const PARSED_SCHEMA_VERSION = 5;
const MAX_CACHED_TURNS = 3;
const CREATED_AT_RE = /"(?:created_at|timestamp)"\s*:\s*"([^"]+)"/;
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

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

function cloneUsageTotals(usage) {
  if (!usage || typeof usage !== "object") return emptyUsageTotals();
  const byModel = {};
  if (usage.byModel && typeof usage.byModel === "object") {
    for (const [k, v] of Object.entries(usage.byModel)) {
      if (!v || typeof v !== "object") continue;
      byModel[k] = {
        inputTokens: v.inputTokens || 0,
        cacheReadTokens: v.cacheReadTokens || 0,
        cacheCreateTokens: v.cacheCreateTokens || 0,
        outputTokens: v.outputTokens || 0,
      };
    }
  }
  return {
    inputTokens: usage.inputTokens || 0,
    cacheReadTokens: usage.cacheReadTokens || 0,
    cacheCreateTokens: usage.cacheCreateTokens || 0,
    outputTokens: usage.outputTokens || 0,
    byModel,
  };
}

function cloneTurn(turn) {
  return {
    index: turn.index,
    startMs: turn.startMs ?? null,
    endMs: turn.endMs ?? null,
    firstPromptTokens: turn.firstPromptTokens ?? null,
    endContextTokens: turn.endContextTokens ?? null,
    compacted: Boolean(turn.compacted),
    postCompactStartTokens: turn.postCompactStartTokens ?? null,
    measuredOutputTokens: turn.measuredOutputTokens || 0,
    measuredModelMs: turn.measuredModelMs || 0,
    finalCallStartMs: turn.finalCallStartMs ?? null,
    finalCallOutputTokens: turn.finalCallOutputTokens || 0,
    lastPlannerStepIndex: turn.lastPlannerStepIndex ?? null,
    usage: cloneUsageTotals(turn.usage),
    isComplete: Boolean(turn.isComplete),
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

function findTurnByIndex(turns, turnIndex) {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].index === turnIndex) return turns[i];
  }
  return null;
}

function applyPendingToolPlanner(acc, nextTs) {
  const pending = acc.pendingToolPlanner;
  if (!pending) return;
  if (nextTs !== null && nextTs > pending.startMs) {
    const dtMs = nextTs - pending.startMs;
    if (dtMs <= 600_000 && pending.outputTokens > 0) {
      const targetTurn = findTurnByIndex(acc.turns, pending.turnIndex);
      if (targetTurn) {
        targetTurn.measuredOutputTokens += pending.outputTokens;
        targetTurn.measuredModelMs += dtMs;
      }
    }
  }
  acc.pendingToolPlanner = null;
}

/**
 * Create a mutable rolling transcript accumulator, optionally seeded from a prior
 * finalized transcript state (deep-cloned so cached objects are never mutated).
 */
export function createTranscriptState(seed = null) {
  if (seed && typeof seed === "object") {
    const turns = Array.isArray(seed.turns) ? seed.turns.map(cloneTurn) : [];
    const turnCount =
      typeof seed.turnCount === "number" && Number.isFinite(seed.turnCount)
        ? seed.turnCount
        : turns.length;
    const pending =
      seed.pendingToolPlanner &&
      typeof seed.pendingToolPlanner.startMs === "number" &&
      typeof seed.pendingToolPlanner.outputTokens === "number" &&
      typeof seed.pendingToolPlanner.turnIndex === "number"
        ? {
            startMs: seed.pendingToolPlanner.startMs,
            outputTokens: seed.pendingToolPlanner.outputTokens,
            turnIndex: seed.pendingToolPlanner.turnIndex,
          }
        : null;
    return {
      sessionStartMs: seed.sessionStartMs ?? null,
      lastCacheActivityMs: seed.lastCacheActivityMs ?? null,
      totalInput: typeof seed.totalInput === "number" ? seed.totalInput : 0,
      totalCacheRead: typeof seed.totalCacheRead === "number" ? seed.totalCacheRead : 0,
      turnCount,
      sessionUsage: cloneUsageTotals(seed.sessionUsage),
      lastSeenModel: typeof seed.lastSeenModel === "string" ? seed.lastSeenModel : null,
      turns,
      pendingToolPlanner: pending,
      compactedSincePrevTurn: Boolean(seed.compactedSincePrevTurn),
    };
  }

  return {
    sessionStartMs: null,
    lastCacheActivityMs: null,
    totalInput: 0,
    totalCacheRead: 0,
    turnCount: 0,
    sessionUsage: emptyUsageTotals(),
    lastSeenModel: null,
    turns: [],
    pendingToolPlanner: null,
    compactedSincePrevTurn: false,
  };
}

/**
 * Feed an array of JSONL lines into a rolling transcript accumulator.
 * Skips large GENERIC tool-output lines before JSON.parse for speed.
 */
export function feedTranscriptLines(acc, lines, isFileStart = false) {
  if (!acc || !Array.isArray(lines) || lines.length === 0) return acc;

  let currentTurn = acc.turns.length > 0 ? acc.turns[acc.turns.length - 1] : null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (typeof rawLine !== "string") continue;
    const line = rawLine.trim();
    if (!line) continue;

    // Fast pre-filter: only JSON.parse USER_INPUT, PLANNER_RESPONSE, CHECKPOINT, or very first line of file.
    const maybeRelevant =
      (isFileStart && i === 0) ||
      line.includes('"USER_INPUT"') ||
      line.includes('"PLANNER_RESPONSE"') ||
      line.includes('"CHECKPOINT"') ||
      line.includes('"CONTEXT_COMPACTION"');
    if (!maybeRelevant) {
      // Capture completion timestamp of a preceding tool-calling PLANNER_RESPONSE from
      // the first subsequent tool step without JSON.parse-ing large tool outputs.
      if (acc.pendingToolPlanner) {
        applyPendingToolPlanner(acc, extractLineTimestampMs(line));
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
    if (ts !== null && (acc.sessionStartMs === null || ts < acc.sessionStartMs)) {
      acc.sessionStartMs = ts;
    }

    if (entry.type === "CHECKPOINT" || entry.type === "CONTEXT_COMPACTION") {
      acc.pendingToolPlanner = null;
      const cpIn = getNumber(entry, "input_tokens", "prompt_tokens");
      const cpCacheRead = getNumber(entry, "cache_read_tokens", "cache_read_input_tokens");
      const cpCacheCreate = getNumber(
        entry,
        "cache_creation_tokens",
        "cache_creation_input_tokens"
      );
      const cpOut = getNumber(entry, "output_tokens", "completion_tokens");
      const cpPrompt = cpIn + cpCacheRead + cpCacheCreate;
      if (cpPrompt > 0 || cpOut > 0) {
        const rawCpModel = typeof entry.model === "string" ? entry.model.trim() : "";
        const cpModel = rawCpModel || acc.lastSeenModel || null;
        if (rawCpModel) acc.lastSeenModel = rawCpModel;
        addUsage(acc.sessionUsage, cpModel, {
          inputTokens: cpIn,
          cacheReadTokens: cpCacheRead,
          cacheCreateTokens: cpCacheCreate,
          outputTokens: cpOut,
        });
        if (cpPrompt > 0) {
          acc.totalInput += cpPrompt;
          acc.totalCacheRead += cpCacheRead;
        }
      }
      if (currentTurn) {
        currentTurn.compacted = true;
        currentTurn.postCompactStartTokens = null;
      } else {
        acc.compactedSincePrevTurn = true;
      }
      continue;
    }

    if (entry.type === "USER_INPUT") {
      if (entry.source === "SYSTEM") continue;
      acc.pendingToolPlanner = null;
      // Previous turn is definitely completed once a new user turn starts.
      if (currentTurn) {
        currentTurn.isComplete = true;
      }
      acc.turnCount += 1;
      currentTurn = {
        index: acc.turnCount,
        startMs: ts,
        endMs: ts,
        firstPromptTokens: null,
        endContextTokens: null,
        compacted: acc.compactedSincePrevTurn,
        postCompactStartTokens: null,
        measuredOutputTokens: 0,
        measuredModelMs: 0,
        finalCallStartMs: null,
        finalCallOutputTokens: 0,
        lastPlannerStepIndex: null,
        usage: emptyUsageTotals(),
        isComplete: false,
      };
      acc.compactedSincePrevTurn = false;
      acc.turns.push(currentTurn);
      continue;
    }

    if (entry.type === "PLANNER_RESPONSE") {
      acc.pendingToolPlanner = null;
      const inputTokens = getNumber(entry, "input_tokens", "prompt_tokens");
      const cacheReadTokens = getNumber(entry, "cache_read_tokens", "cache_read_input_tokens");
      const cacheCreateTokens = getNumber(
        entry,
        "cache_creation_tokens",
        "cache_creation_input_tokens"
      );
      const outputTokens = getNumber(entry, "output_tokens", "completion_tokens");
      const rawModel = typeof entry.model === "string" ? entry.model.trim() : "";
      const modelName = rawModel || acc.lastSeenModel || null;
      if (rawModel) acc.lastSeenModel = rawModel;

      const promptTotal = inputTokens + cacheReadTokens + cacheCreateTokens;
      if (promptTotal > 0 || outputTokens > 0) {
        addUsage(acc.sessionUsage, modelName, {
          inputTokens,
          cacheReadTokens,
          cacheCreateTokens,
          outputTokens,
        });
      }
      if (promptTotal > 0) {
        acc.totalInput += promptTotal;
        acc.totalCacheRead += cacheReadTokens;
        if (ts !== null && (acc.lastCacheActivityMs === null || ts >= acc.lastCacheActivityMs)) {
          acc.lastCacheActivityMs = ts;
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
          acc.pendingToolPlanner = {
            startMs: ts,
            outputTokens,
            turnIndex: currentTurn.index,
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

    if (acc.pendingToolPlanner && ts !== null) {
      applyPendingToolPlanner(acc, ts);
    }
  }

  return acc;
}

/**
 * Produce a finalized transcript summary from an accumulator, optionally capping
 * retained `turns` to the most recent `maxRecentTurns` entries for compact caching.
 */
export function finalizeTranscriptState(acc, { maxRecentTurns = null } = {}) {
  const cacheHitPct =
    acc.totalInput > 0
      ? Math.max(0, Math.min(100, (acc.totalCacheRead / acc.totalInput) * 100))
      : null;

  const turns =
    typeof maxRecentTurns === "number" && maxRecentTurns > 0 && acc.turns.length > maxRecentTurns
      ? acc.turns.slice(acc.turns.length - maxRecentTurns)
      : acc.turns;

  let pendingToolPlanner = null;
  if (acc.pendingToolPlanner && findTurnByIndex(turns, acc.pendingToolPlanner.turnIndex)) {
    pendingToolPlanner = {
      startMs: acc.pendingToolPlanner.startMs,
      outputTokens: acc.pendingToolPlanner.outputTokens,
      turnIndex: acc.pendingToolPlanner.turnIndex,
    };
  }

  return {
    schemaVersion: PARSED_SCHEMA_VERSION,
    sessionStartMs: acc.sessionStartMs,
    lastCacheActivityMs: acc.lastCacheActivityMs,
    turnCount: acc.turnCount,
    cacheHitPct,
    totalInput: acc.totalInput,
    totalCacheRead: acc.totalCacheRead,
    sessionUsage: acc.sessionUsage,
    lastSeenModel: acc.lastSeenModel ?? null,
    turns,
    pendingToolPlanner,
    compactedSincePrevTurn: acc.compactedSincePrevTurn,
  };
}

/**
 * Parse raw JSONL transcript text into turn, cache, usage, and model-call timing statistics.
 * Returns the full `turns` array for direct callers.
 */
export function parseTranscriptText(text) {
  if (!text || typeof text !== "string") return null;
  const acc = createTranscriptState();
  feedTranscriptLines(acc, text.split("\n"), true);
  return finalizeTranscriptState(acc);
}

function selectCompletedTurnIndex(turns, agentState) {
  if (!Array.isArray(turns) || turns.length === 0) return -1;
  const isActive =
    agentState === "working" || agentState === "tool_use" || agentState === "reviewing";
  const lastIdx = turns.length - 1;
  if (!isActive && turns[lastIdx].isComplete) {
    return lastIdx;
  }
  if (lastIdx > 0) {
    return lastIdx - 1;
  }
  return -1;
}

/**
 * Lightweight cursor lookup returning only `{ completedTurnIndex, currentTurnStartMs }`
 * so callers can update turn timing before computing full turn metrics once.
 */
export function peekTurnCursor(parsed, agentState = "idle") {
  if (!parsed || !Array.isArray(parsed.turns) || parsed.turns.length === 0) {
    return { completedTurnIndex: 0, currentTurnStartMs: null };
  }
  const turns = parsed.turns;
  const completedIdx = selectCompletedTurnIndex(turns, agentState);
  const completedTurnIndex = completedIdx >= 0 ? turns[completedIdx].index : 0;
  const currentTurnStartMs = turns[turns.length - 1]?.startMs ?? null;
  return { completedTurnIndex, currentTurnStartMs };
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

  const turns = Array.isArray(parsed.turns) ? parsed.turns : [];
  const completedIdx = selectCompletedTurnIndex(turns, agentState);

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
            promptTotal > 0
              ? Math.max(0, Math.min(100, ((target.usage.cacheReadTokens || 0) / promptTotal) * 100))
              : null,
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

function readFileRangeSync(filePath, startOffset, endOffset) {
  const length = endOffset - startOffset;
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  const fd = fs.openSync(filePath, "r");
  try {
    let totalRead = 0;
    while (totalRead < length) {
      const n = fs.readSync(fd, buf, totalRead, length - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return totalRead === length ? buf : buf.subarray(0, totalRead);
  } finally {
    fs.closeSync(fd);
  }
}

function parseCompleteTrailingJsonLine(tailBuf) {
  let start = 0;
  let end = tailBuf.length;
  while (start < end && (tailBuf[start] === 0x20 || tailBuf[start] === 0x09 || tailBuf[start] === 0x0d)) {
    start++;
  }
  while (end > start && (tailBuf[end - 1] === 0x20 || tailBuf[end - 1] === 0x09 || tailBuf[end - 1] === 0x0d)) {
    end--;
  }
  if (end - start < 2) return null;
  if (tailBuf[start] !== 0x7b || tailBuf[end - 1] !== 0x7d) return null;
  try {
    const text = UTF8_FATAL_DECODER.decode(tailBuf.subarray(start, end));
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return text;
    }
  } catch {
    // Incomplete trailing JSON or split multi-byte UTF-8 sequence at EOF.
  }
  return null;
}

function extractCompleteLinesFromBuffer(buf) {
  if (!buf || buf.length === 0) {
    return { lines: [], consumedBytes: 0 };
  }
  // 0x0a ('\n') never appears inside any multi-byte UTF-8 sequence.
  const lastNl = buf.lastIndexOf(0x0a);
  let lines = [];
  let consumedBytes = 0;

  if (lastNl >= 0) {
    lines = buf.subarray(0, lastNl).toString("utf8").split("\n");
    consumedBytes = lastNl + 1;
  }

  const tailStart = lastNl >= 0 ? lastNl + 1 : 0;
  if (tailStart < buf.length) {
    const validTailLine = parseCompleteTrailingJsonLine(buf.subarray(tailStart));
    if (validTailLine !== null) {
      lines.push(validTailLine);
      consumedBytes = buf.length;
    }
  }

  return { lines, consumedBytes };
}

/**
 * Analyze a transcript JSONL file with mtime+size unchanged fast path,
 * true byte-offset incremental append parsing, and 3-turn rolling cache.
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

  const statIno = typeof stat.ino === "number" && stat.ino > 0 ? stat.ino : null;
  const cacheIno = typeof cacheEntry?.ino === "number" && cacheEntry.ino > 0 ? cacheEntry.ino : null;
  const inoMatches =
    (statIno === null && cacheIno === null) ||
    (statIno !== null && cacheIno !== null && statIno === cacheIno);

  const hasValidCache = Boolean(
    cacheEntry &&
      cacheEntry.path === transcriptPath &&
      inoMatches &&
      cacheEntry.parsed &&
      cacheEntry.parsed.schemaVersion === PARSED_SCHEMA_VERSION
  );

  // Fast path 1: unchanged file metadata (or touched mtime with identical size/offset) -> return cached immediately.
  if (
    hasValidCache &&
    cacheEntry.size === stat.size &&
    (cacheEntry.mtimeMs === stat.mtimeMs || cacheEntry.byteOffset === stat.size)
  ) {
    if (cacheEntry.mtimeMs === stat.mtimeMs) {
      return { parsed: cacheEntry.parsed, cache: cacheEntry, changed: false };
    }
    return {
      parsed: cacheEntry.parsed,
      cache: { ...cacheEntry, mtimeMs: stat.mtimeMs },
      changed: true,
    };
  }

  // Fast path 2: append-only growth on the same inode -> read only newly appended bytes.
  const canIncremental =
    hasValidCache &&
    typeof cacheEntry.byteOffset === "number" &&
    Number.isFinite(cacheEntry.byteOffset) &&
    cacheEntry.byteOffset >= 0 &&
    typeof cacheEntry.size === "number" &&
    stat.size >= cacheEntry.size &&
    stat.size > cacheEntry.byteOffset;

  if (canIncremental) {
    try {
      const expectedLen = stat.size - cacheEntry.byteOffset;
      const deltaBuf = readFileRangeSync(transcriptPath, cacheEntry.byteOffset, stat.size);
      // If file shrank concurrently during read, fall through to full re-parse.
      if (deltaBuf.length === expectedLen) {
        const { lines, consumedBytes } = extractCompleteLinesFromBuffer(deltaBuf);
        if (consumedBytes === 0) {
          const nextCache = {
            path: transcriptPath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            ino: statIno,
            byteOffset: cacheEntry.byteOffset,
            parsed: cacheEntry.parsed,
          };
          return { parsed: cacheEntry.parsed, cache: nextCache, changed: true };
        }
        const acc = createTranscriptState(cacheEntry.parsed);
        feedTranscriptLines(acc, lines, cacheEntry.byteOffset === 0);
        const parsed = finalizeTranscriptState(acc, { maxRecentTurns: MAX_CACHED_TURNS });
        const nextCache = {
          path: transcriptPath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          ino: statIno,
          byteOffset: cacheEntry.byteOffset + consumedBytes,
          parsed,
        };
        return { parsed, cache: nextCache, changed: true };
      }
    } catch {
      return { parsed: null, cache: cacheEntry, changed: false };
    }
  }

  // Fallback: full parse from byte 0 (initial read, truncation, rotation, or schema upgrade).
  try {
    if (stat.size === 0) {
      const nextCache = {
        path: transcriptPath,
        mtimeMs: stat.mtimeMs,
        size: 0,
        ino: statIno,
        byteOffset: 0,
        parsed: null,
      };
      return { parsed: null, cache: nextCache, changed: true };
    }
    const fullBuf = readFileRangeSync(transcriptPath, 0, stat.size);
    const { lines, consumedBytes } = extractCompleteLinesFromBuffer(fullBuf);
    const acc = createTranscriptState();
    feedTranscriptLines(acc, lines, true);
    const parsed = finalizeTranscriptState(acc, { maxRecentTurns: MAX_CACHED_TURNS });
    const nextCache = {
      path: transcriptPath,
      mtimeMs: stat.mtimeMs,
      size: fullBuf.length,
      ino: statIno,
      byteOffset: consumedBytes,
      parsed,
    };
    return { parsed, cache: nextCache, changed: true };
  } catch {
    return { parsed: null, cache: cacheEntry, changed: false };
  }
}
