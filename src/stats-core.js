import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "./config.js";
import { expandHome, readJsonObject, writeJsonAtomic } from "./fs-utils.js";
import { computeUsageCostDetails } from "./pricing.js";
import { getLegacyStateFilePath, getStateFilePath, loadState } from "./state.js";
import {
  formatLocalDateKey,
  parseLocalDateKeyStartMs,
  toIsoWeekKey,
  toMonthKey,
} from "./stats-args.js";

const STATS_CACHE_VERSION = 2;
const SOURCE_DIR_NAMES = Object.freeze({
  cli: "antigravity-cli",
  app: "antigravity",
  ide: "antigravity-ide",
});

export function getStatsCachePath(env = process.env) {
  const statePath = getStateFilePath(env);
  return path.join(path.dirname(statePath), "stats-cache.json");
}

export function resolveStatsRoots({ source = "cli", brainDir = null, env = process.env } = {}) {
  if (typeof brainDir === "string" && brainDir.trim()) {
    const resolvedBrain = expandHome(brainDir.trim());
    return [
      {
        source: "custom",
        rootDir: path.dirname(resolvedBrain),
        brainDir: resolvedBrain,
      },
    ];
  }

  const geminiHome = env?.AGY_GEMINI_HOME
    ? expandHome(env.AGY_GEMINI_HOME)
    : path.join(os.homedir(), ".gemini");

  const normSource = String(source || "cli").trim().toLowerCase();
  const keys =
    normSource === "all"
      ? ["cli", "app", "ide"]
      : Object.hasOwn(SOURCE_DIR_NAMES, normSource)
        ? [normSource]
        : ["cli"];

  return keys.map((key) => {
    const rootDir = path.join(geminiHome, SOURCE_DIR_NAMES[key]);
    return {
      source: key,
      rootDir,
      brainDir: path.join(rootDir, "brain"),
    };
  });
}

export function parseFileUriToPath(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  let parsed = null;
  try {
    parsed = fileURLToPath(trimmed);
  } catch {
    // Fallback for cross-OS file:// URIs
    parsed = trimmed.replace(/^file:\/\//i, "");
    try {
      parsed = decodeURIComponent(parsed);
    } catch {
      // Keep raw string if percent-encoding is malformed
    }
  }
  if (typeof parsed === "string" && /^\/[A-Za-z]:[\\/]/.test(parsed)) {
    parsed = parsed.slice(1);
  }
  return parsed || null;
}

/**
 * Resolve symlinked paths even when leaf directories have since been deleted by walking
 * up to the nearest existing ancestor and calling realpathSync before re-attaching tail segments.
 */
function resolveRealpathAncestor(cleanedPath) {
  let probe = cleanedPath;
  const tail = [];
  for (let depth = 0; depth < 32; depth++) {
    try {
      if (fs.existsSync(probe)) {
        const real = fs.realpathSync(probe);
        if (tail.length === 0) return real;
        const sep = real.includes("\\") && !real.includes("/") ? "\\" : "/";
        return `${real.replace(/[\\/]+$/, "")}${sep}${tail.reverse().join(sep)}`;
      }
    } catch {
      break;
    }
    const lastSep = Math.max(probe.lastIndexOf("/"), probe.lastIndexOf("\\"));
    if (lastSep <= 0) break;
    // Preserve Windows drive root like C:\
    if (lastSep === 2 && /^[A-Za-z]:/.test(probe)) break;
    const seg = probe.slice(lastSep + 1);
    if (seg) tail.push(seg);
    probe = probe.slice(0, lastSep);
  }
  return cleanedPath;
}

function normalizeWorkspaceKey(workspacePath, realpathCache) {
  if (!workspacePath || typeof workspacePath !== "string") return null;
  const cleaned = workspacePath.trim().replace(/[\\/]+$/, "") || workspacePath.trim();
  if (!cleaned) return null;
  if (realpathCache.has(cleaned)) return realpathCache.get(cleaned);
  const normalized = resolveRealpathAncestor(cleaned);
  const finalKey =
    process.platform === "win32" || process.platform === "darwin"
      ? normalized.toLowerCase()
      : normalized;
  realpathCache.set(cleaned, finalKey);
  return finalKey;
}

function splitPathSegments(p) {
  if (!p || typeof p !== "string") return [];
  return p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .filter(Boolean);
}

function basenameCrossPlatform(p) {
  if (!p || typeof p !== "string") return "";
  const segs = splitPathSegments(p);
  return segs.length > 0 ? segs[segs.length - 1] : p;
}

function loadSqliteConversationMeta(roots, metaMap) {
  const sqlite =
    typeof process.getBuiltinModule === "function" ? process.getBuiltinModule("node:sqlite") : null;
  if (!sqlite || typeof sqlite.DatabaseSync !== "function") return;

  for (const root of roots) {
    const dbPath = path.join(root.rootDir, "conversation_summaries.db");
    if (!fs.existsSync(dbPath)) continue;
    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });

      // Dynamically inspect schema so older/App DBs without spawner_conversation_id / non_top_level
      // never fail the entire query.
      const colRows = db.prepare("PRAGMA table_info(conversation_summaries)").all();
      const availCols = new Set(colRows.map((c) => c?.name).filter(Boolean));
      if (!availCols.has("conversation_id")) continue;

      const wantedCols = [
        "conversation_id",
        "workspace_uris",
        "parent_conversation_id",
        "spawner_conversation_id",
        "non_top_level",
        "nesting_depth",
        "title",
      ];
      const selectCols = wantedCols.filter((c) => availCols.has(c));
      const rows = db.prepare(`SELECT ${selectCols.join(", ")} FROM conversation_summaries`).all();

      for (const row of rows) {
        const id = typeof row.conversation_id === "string" ? row.conversation_id.trim() : "";
        if (!id) continue;
        let workspace = null;
        if (typeof row.workspace_uris === "string" && row.workspace_uris.trim()) {
          try {
            const uris = JSON.parse(row.workspace_uris);
            if (Array.isArray(uris)) {
              for (const uri of uris) {
                const parsed = parseFileUriToPath(uri);
                if (parsed) {
                  workspace = parsed;
                  break;
                }
              }
            }
          } catch {
            // Ignore malformed workspace_uris JSON
          }
        }
        const parentId =
          (typeof row.parent_conversation_id === "string" && row.parent_conversation_id.trim()) ||
          (typeof row.spawner_conversation_id === "string" && row.spawner_conversation_id.trim()) ||
          null;
        const title = typeof row.title === "string" ? row.title.trim() : "";
        const nestingDepth =
          typeof row.nesting_depth === "number" && Number.isFinite(row.nesting_depth)
            ? row.nesting_depth
            : 0;
        const nonTopLevel = Boolean(row.non_top_level) || nestingDepth > 0;
        const existing = metaMap.get(id);
        metaMap.set(id, {
          workspace: workspace || existing?.workspace || null,
          parentId: parentId || existing?.parentId || null,
          nonTopLevel: nonTopLevel || Boolean(existing?.nonTopLevel),
          title: title || existing?.title || "",
        });
      }

      // Also read conversation_parents mapping table when present (recovers App/CLI parent links)
      const hasParentsTable = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='conversation_parents'")
        .get();
      if (hasParentsTable) {
        const parentRows = db
          .prepare("SELECT conversation_id, parent_id FROM conversation_parents")
          .all();
        for (const pRow of parentRows) {
          const cid = typeof pRow.conversation_id === "string" ? pRow.conversation_id.trim() : "";
          const pid = typeof pRow.parent_id === "string" ? pRow.parent_id.trim() : "";
          if (!cid || !pid) continue;
          const existing = metaMap.get(cid);
          metaMap.set(cid, {
            workspace: existing?.workspace || null,
            parentId: existing?.parentId || pid,
            nonTopLevel: true,
            title: existing?.title || "",
          });
        }
      }
    } catch {
      // Fail open if DB is locked, unsupported, or schema differs
    } finally {
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
      }
    }
  }
}

function loadConversationMetaMap(roots, env) {
  const metaMap = new Map();

  // 1. conversation_summaries.db (zero-dep node:sqlite on Node 22.5+, covers CLI/App/subagents/swarm/titles)
  loadSqliteConversationMeta(roots, metaMap);

  // 2. history.jsonl in each Antigravity root maps conversationId -> workspace
  for (const root of roots) {
    const histPath = path.join(root.rootDir, "history.jsonl");
    if (!fs.existsSync(histPath)) continue;
    let raw;
    try {
      raw = fs.readFileSync(histPath, "utf8");
    } catch {
      continue;
    }
    let pos = 0;
    while (pos < raw.length) {
      let nl = raw.indexOf("\n", pos);
      if (nl === -1) nl = raw.length;
      const line = raw.slice(pos, nl).trim();
      pos = nl + 1;
      if (!line || !line.includes("conversationId")) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        typeof obj.conversationId === "string" &&
        obj.conversationId &&
        typeof obj.workspace === "string" &&
        obj.workspace.trim()
      ) {
        const prev = metaMap.get(obj.conversationId);
        metaMap.set(obj.conversationId, {
          workspace: prev?.workspace || obj.workspace.trim(),
          parentId: prev?.parentId || null,
          nonTopLevel: Boolean(prev?.nonTopLevel),
          title: prev?.title || "",
        });
      }
    }
  }

  // 3. Fallback to agy-deck / legacy agy-solbar state.json conversation cwd entries
  for (const statePath of [getStateFilePath(env), getLegacyStateFilePath(env)]) {
    const st = loadState(statePath);
    if (!st?.conversations) continue;
    for (const [id, conv] of Object.entries(st.conversations)) {
      const prev = metaMap.get(id);
      if (prev?.workspace) continue;
      const cwd = conv?.cwd || conv?.lastSnapshot?.cwd;
      if (typeof cwd === "string" && cwd.trim()) {
        metaMap.set(id, {
          workspace: cwd.trim(),
          parentId: prev?.parentId || null,
          nonTopLevel: Boolean(prev?.nonTopLevel),
          title: prev?.title || "",
        });
      }
    }
  }

  // 4. Parent workspace inheritance for subagents / swarm workers lacking their own workspace
  for (const [id, info] of metaMap.entries()) {
    if (info.workspace || !info.parentId) continue;
    let cur = info.parentId;
    const seen = new Set([id]);
    for (let depth = 0; depth < 6 && cur && !seen.has(cur); depth++) {
      seen.add(cur);
      const parent = metaMap.get(cur);
      if (!parent) break;
      if (parent.workspace) {
        info.workspace = parent.workspace;
        break;
      }
      cur = parent.parentId;
    }
  }

  return metaMap;
}

function getNum(obj, ...keys) {
  for (const k of keys) {
    if (typeof obj[k] === "number" && Number.isFinite(obj[k]) && obj[k] > 0) {
      return obj[k];
    }
  }
  return 0;
}

function parseTimestampMs(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Fast, line-prefiltered scan of a single transcript.jsonl file for aggregate stats.
 * Counts PLANNER_RESPONSE plus token-bearing CHECKPOINT / CONTEXT_COMPACTION events.
 * Returns compact per-local-day, per-model 6-tuples:
 *   [inputTokens, cacheReadTokens, cacheCreateTokens, outputTokens, calls, turns]
 */
export function scanTranscriptForStats(filePath, fallbackMtimeMs = Date.now()) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const days = Object.create(null);
  let turns = 0;
  let calls = 0;
  let firstMs = null;
  let lastMs = null;
  let lastSeenModel = null;

  const ensureDayModel = (dayKey, modelKey) => {
    if (!Object.hasOwn(days, dayKey)) {
      days[dayKey] = Object.create(null);
    }
    const dayObj = days[dayKey];
    if (!Object.hasOwn(dayObj, modelKey)) {
      dayObj[modelKey] = [0, 0, 0, 0, 0, 0];
    }
    return dayObj[modelKey];
  };

  let pos = 0;
  const len = raw.length;
  while (pos < len) {
    let nl = raw.indexOf("\n", pos);
    if (nl === -1) nl = len;
    const line = raw.slice(pos, nl);
    pos = nl + 1;

    const isPlanner = line.includes('"PLANNER_RESPONSE"');
    const isCheckpoint =
      !isPlanner && (line.includes('"CHECKPOINT"') || line.includes('"CONTEXT_COMPACTION"'));
    const isUser = !isPlanner && !isCheckpoint && line.includes('"USER_INPUT"');
    if (!isPlanner && !isCheckpoint && !isUser) continue;

    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== "object") continue;

    const tsMs = parseTimestampMs(obj.created_at ?? obj.timestamp) ?? fallbackMtimeMs;
    if (firstMs === null || tsMs < firstMs) firstMs = tsMs;
    if (lastMs === null || tsMs > lastMs) lastMs = tsMs;

    if (obj.type === "USER_INPUT") {
      if (obj.source === "USER_EXPLICIT" || !obj.source) {
        turns++;
        const dayKey = formatLocalDateKey(tsMs);
        const tuple = ensureDayModel(dayKey, "__turns__");
        tuple[5] += 1;
      }
      continue;
    }

    if (
      obj.type !== "PLANNER_RESPONSE" &&
      obj.type !== "CHECKPOINT" &&
      obj.type !== "CONTEXT_COMPACTION"
    ) {
      continue;
    }

    const inputTokens = getNum(obj, "input_tokens", "prompt_tokens");
    const cacheReadTokens = getNum(obj, "cache_read_tokens", "cache_read_input_tokens");
    const cacheCreateTokens = getNum(obj, "cache_creation_tokens", "cache_creation_input_tokens");
    const outputTokens = getNum(obj, "output_tokens", "completion_tokens");
    if (inputTokens + cacheReadTokens + cacheCreateTokens + outputTokens <= 0) {
      continue;
    }

    const rawModel = typeof obj.model === "string" ? obj.model.trim() : "";
    const modelKey = rawModel || lastSeenModel || "unknown";
    if (rawModel) lastSeenModel = rawModel;

    const dayKey = formatLocalDateKey(tsMs);
    const tuple = ensureDayModel(dayKey, modelKey);
    tuple[0] += inputTokens;
    tuple[1] += cacheReadTokens;
    tuple[2] += cacheCreateTokens;
    tuple[3] += outputTokens;
    tuple[4] += 1;
    calls++;
  }

  // Convert null-prototype maps to plain objects for clean JSON serialization
  const plainDays = {};
  for (const [dayKey, modelsObj] of Object.entries(days)) {
    const plainModels = {};
    for (const [mKey, tuple] of Object.entries(modelsObj)) {
      plainModels[mKey] = tuple;
    }
    plainDays[dayKey] = plainModels;
  }

  return {
    turns,
    calls,
    isSubagent: turns === 0 && calls > 0,
    firstMs,
    lastMs,
    days: plainDays,
  };
}

function emptyBucket(key, label = key, extra = null) {
  return {
    key,
    label,
    workspace: extra?.workspace || null,
    sessions: new Set(),
    turns: 0,
    calls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreateTokens: 0,
    outputTokens: 0,
    byModel: Object.create(null),
  };
}

function addToBucket(
  bucket,
  { sessionKey, modelKey, input, cacheRead, cacheCreate, output, calls, turns }
) {
  if (sessionKey) bucket.sessions.add(sessionKey);
  bucket.turns += turns;
  bucket.calls += calls;
  bucket.inputTokens += input;
  bucket.cacheReadTokens += cacheRead;
  bucket.cacheCreateTokens += cacheCreate;
  bucket.outputTokens += output;

  if (modelKey && modelKey !== "__turns__") {
    if (!Object.hasOwn(bucket.byModel, modelKey)) {
      bucket.byModel[modelKey] = {
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheCreateTokens: 0,
        outputTokens: 0,
      };
    }
    const m = bucket.byModel[modelKey];
    m.inputTokens += input;
    m.cacheReadTokens += cacheRead;
    m.cacheCreateTokens += cacheCreate;
    m.outputTokens += output;
  }
}

function finalizeBucket(bucket, customPricing) {
  const promptTokens = bucket.inputTokens + bucket.cacheReadTokens + bucket.cacheCreateTokens;
  const totalTokens = promptTokens + bucket.outputTokens;
  const cacheHitPct = promptTokens > 0 ? (bucket.cacheReadTokens / promptTokens) * 100 : null;
  const costs = computeUsageCostDetails(bucket.byModel, { customPricing });
  const out = {
    key: bucket.key,
    label: bucket.label,
    sessions: bucket.sessions.size,
    turns: bucket.turns,
    calls: bucket.calls,
    inputTokens: bucket.inputTokens,
    cacheReadTokens: bucket.cacheReadTokens,
    cacheCreateTokens: bucket.cacheCreateTokens,
    outputTokens: bucket.outputTokens,
    promptTokens,
    totalTokens,
    cacheHitPct,
    costUsd: costs.totalUsd ?? 0,
    uncachedUsd: costs.uncachedUsd ?? 0,
    cacheSavedUsd: costs.cacheSavedUsd ?? 0,
  };
  if (bucket.workspace) {
    out.workspace = bucket.workspace;
  }
  return out;
}

export function formatModelDisplayName(rawModel) {
  if (!rawModel || rawModel === "unknown") return "unknown";
  const s = String(rawModel).trim();
  if (/^MODEL_PLACEHOLDER_/i.test(s)) {
    return `Placeholder (${s.slice("MODEL_PLACEHOLDER_".length)})`;
  }
  const effortMap = {
    xhigh: "XHigh",
    extra: "XHigh",
    max: "Max",
    ultra: "Ultra",
    high: "High",
    medium: "Medium",
    med: "Med",
    low: "Low",
    minimal: "Min",
    min: "Min",
  };
  const m = s.match(/^(.+?)-(xhigh|extra|max|ultra|high|medium|med|low|minimal|min)$/i);
  const base = m ? m[1] : s;
  const effort = m ? effortMap[m[2].toLowerCase()] || m[2] : null;

  let friendly = base;
  if (/^gemini-4-neon(?:-tiered)?$/i.test(base)) friendly = "Gemini Neon";
  else if (/^gemini-4-carbon(?:-tiered)?$/i.test(base)) friendly = "Gemini Carbon";
  else if (/^gemini-4-argon(?:-tiered)?$/i.test(base)) friendly = "Gemini Argon";
  else if (/^gemini-4-hydrogen(?:-tiered)?$/i.test(base)) friendly = "Gemini Hydrogen";
  else if (/^gemini-(?:4-)?helium(?:-tiered)?$/i.test(base)) friendly = "Gemini Helium";
  else {
    const gemFlash = base.match(/^gemini-(\d+(?:\.\d+)?)-flash(?:-lite)?(?:-preview)?$/i);
    const gemPro = base.match(/^gemini-(\d+(?:\.\d+)?)-pro(?:-preview)?$/i);
    const claudeVer = base.match(/^claude-(opus|sonnet|haiku)-(\d+)[-.](\d+)(?:-\d{8})?$/i);
    if (gemFlash) {
      const isLite = /lite/i.test(base);
      friendly = `Gemini ${gemFlash[1]} Flash${isLite ? " Lite" : ""}`;
    } else if (gemPro) {
      friendly = `Gemini ${gemPro[1]} Pro`;
    } else if (claudeVer) {
      const fam = claudeVer[1].charAt(0).toUpperCase() + claudeVer[1].slice(1).toLowerCase();
      friendly = `Claude ${fam} ${claudeVer[2]}.${claudeVer[3]}`;
    }
  }

  return effort ? `${friendly} (${effort})` : friendly;
}

export function resolveDateRange({
  view = "daily",
  days = null,
  since = null,
  until = null,
  all = false,
  nowMs = Date.now(),
} = {}) {
  const todayKey = formatLocalDateKey(nowMs);
  const todayStartMs = parseLocalDateKeyStartMs(todayKey);

  if (all) {
    return { sinceKey: null, untilKey: until || null, sinceMs: null, untilMs: null };
  }

  let effectiveSinceKey = since ? since.trim() : null;
  let effectiveUntilKey = until ? until.trim() : null;

  if (!effectiveSinceKey) {
    if (view === "today") {
      effectiveSinceKey = todayKey;
      effectiveUntilKey = effectiveUntilKey || todayKey;
    } else if (typeof days === "number" && Number.isFinite(days) && days > 0) {
      const startMs = todayStartMs - (Math.floor(days) - 1) * 86_400_000;
      effectiveSinceKey = formatLocalDateKey(startMs);
    } else if (view === "monthly") {
      // Monthly defaults to all available history
      effectiveSinceKey = null;
    } else if (view === "weekly") {
      const startMs = todayStartMs - 83 * 86_400_000; // ~12 weeks
      effectiveSinceKey = formatLocalDateKey(startMs);
    } else {
      // daily, models, projects, sessions default to last 7 days
      const startMs = todayStartMs - 6 * 86_400_000;
      effectiveSinceKey = formatLocalDateKey(startMs);
    }
  }

  const sinceMs = effectiveSinceKey ? parseLocalDateKeyStartMs(effectiveSinceKey) : null;
  const untilStartMs = effectiveUntilKey ? parseLocalDateKeyStartMs(effectiveUntilKey) : null;
  const untilMs = untilStartMs !== null ? untilStartMs + 86_400_000 - 1 : null;

  return {
    sinceKey: effectiveSinceKey,
    untilKey: effectiveUntilKey,
    sinceMs,
    untilMs,
  };
}

/**
 * Disambiguate colliding project basenames (e.g., multiple `demo-kit` repos in different folders)
 * by prefixing with parent path segments while keeping unique basenames concise.
 */
function disambiguateProjectLabels(projects) {
  const counts = new Map();
  for (const p of projects) {
    if (!p.workspace) continue;
    counts.set(p.label, (counts.get(p.label) || 0) + 1);
  }
  const colliding = projects.filter((p) => p.workspace && (counts.get(p.label) || 0) > 1);
  if (colliding.length === 0) return;

  const byLabel = new Map();
  for (const p of colliding) {
    if (!byLabel.has(p.label)) byLabel.set(p.label, []);
    byLabel.get(p.label).push(p);
  }

  for (const group of byLabel.values()) {
    for (let depth = 2; depth <= 4; depth++) {
      const proposed = group.map((p) => {
        const segs = splitPathSegments(p.workspace);
        return segs.slice(-depth).join("/") || p.label;
      });
      const uniqueCount = new Set(proposed).size;
      if (uniqueCount === group.length || depth === 4) {
        for (let i = 0; i < group.length; i++) {
          group[i].label = proposed[i];
        }
        break;
      }
    }
  }
}

export function collectUsageStats({
  view = "daily",
  days = null,
  since = null,
  until = null,
  all = false,
  source = "cli",
  brainDir = null,
  projectFilter = null,
  modelFilter = null,
  useCache = true,
  cachePath = null,
  env = process.env,
  config = DEFAULT_CONFIG,
  nowMs = Date.now(),
} = {}) {
  const normalizedSource =
    typeof source === "string" && source.trim() ? source.trim().toLowerCase() : "cli";
  const roots = resolveStatsRoots({ source: normalizedSource, brainDir, env });
  const range = resolveDateRange({ view, days, since, until, all, nowMs });
  const conversationMetaMap = loadConversationMetaMap(roots, env);
  const realpathCache = new Map();

  const tzOffsetMin = new Date(nowMs).getTimezoneOffset();
  // Never pollute the global stats-cache.json when scanning an ad-hoc --brain-dir unless cachePath is explicit
  const resolvedCachePath =
    useCache && (!brainDir || cachePath) ? cachePath || getStatsCachePath(env) : null;

  let cacheFiles = {};
  let cacheDirty = false;
  if (resolvedCachePath) {
    const loaded = readJsonObject(resolvedCachePath);
    if (
      loaded.exists &&
      !loaded.error &&
      loaded.data.version === STATS_CACHE_VERSION &&
      loaded.data.tzOffsetMin === tzOffsetMin &&
      loaded.data.files &&
      typeof loaded.data.files === "object"
    ) {
      cacheFiles = loaded.data.files;
    }
  }

  const seenCacheKeys = new Set();
  let filesTotal = 0;
  let filesParsed = 0;
  let filesCacheHit = 0;
  let filesSkippedByMtime = 0;

  const totalBucket = emptyBucket("total", "total");
  const dailyMap = new Map();
  const weeklyMap = new Map();
  const monthlyMap = new Map();
  const modelMap = new Map();
  const projectMap = new Map();
  const sessionList = [];

  const projNeedle =
    typeof projectFilter === "string" && projectFilter.trim()
      ? projectFilter.trim().toLowerCase()
      : null;
  const modelNeedle =
    typeof modelFilter === "string" && modelFilter.trim()
      ? modelFilter.trim().toLowerCase()
      : null;

  const isEn = (config.lang || "zh") === "en";
  const customPricing = config.pricing || null;

  const getOrCreate = (map, key, label = key, extra = null) => {
    let entry = map.get(key);
    if (!entry) {
      entry = emptyBucket(key, label, extra);
      map.set(key, entry);
    }
    return entry;
  };

  for (const root of roots) {
    if (!fs.existsSync(root.brainDir)) continue;
    let convIds;
    try {
      convIds = fs.readdirSync(root.brainDir);
    } catch {
      continue;
    }

    for (const convId of convIds) {
      const trPath = path.join(root.brainDir, convId, ".system_generated", "logs", "transcript.jsonl");
      let st;
      try {
        st = fs.statSync(trPath);
      } catch {
        continue;
      }
      if (!st.isFile() || st.size === 0) continue;
      filesTotal++;

      const cacheKey = `${root.source}:${convId}`;
      seenCacheKeys.add(cacheKey);

      let entry = Object.hasOwn(cacheFiles, cacheKey) ? cacheFiles[cacheKey] : null;
      const cacheValid =
        entry &&
        entry.mtimeMs === st.mtimeMs &&
        entry.size === st.size &&
        entry.days &&
        typeof entry.days === "object";

      if (cacheValid) {
        filesCacheHit++;
      } else {
        // Fast mtime pruning: if file was last modified before our window starts,
        // it cannot contain any events inside [sinceMs, untilMs].
        if (range.sinceMs !== null && st.mtimeMs < range.sinceMs) {
          filesSkippedByMtime++;
          continue;
        }
        const scanned = scanTranscriptForStats(trPath, st.mtimeMs);
        if (!scanned) continue;
        entry = {
          mtimeMs: st.mtimeMs,
          size: st.size,
          ...scanned,
        };
        cacheFiles[cacheKey] = entry;
        cacheDirty = true;
        filesParsed++;
      }

      const convMeta = conversationMetaMap.get(convId) || null;
      const workspace = convMeta?.workspace || null;
      const isSubagent = Boolean(entry.isSubagent || convMeta?.nonTopLevel);
      const normalizedKey = workspace ? normalizeWorkspaceKey(workspace, realpathCache) : null;
      const projectKey = normalizedKey || (isSubagent ? "__subagent__" : "__unknown__");
      const projectLabel = workspace
        ? basenameCrossPlatform(workspace) || workspace
        : isSubagent
          ? isEn
            ? "(subagent / swarm)"
            : "(子代理 / Swarm)"
          : isEn
            ? "(unknown)"
            : "(未知项目)";

      if (projNeedle) {
        const hay = `${workspace || ""} ${projectLabel}`.toLowerCase();
        if (!hay.includes(projNeedle)) continue;
      }

      // First collect matching model calls & pending turns for this session so 0-call
      // abandoned sessions never inflate totals/monthly rows inconsistently.
      const pendingCalls = [];
      const pendingTurnsByDay = new Map();
      const activeSessionDays = new Set();
      let sessionLastDay = null;
      const sessionModels = new Set();

      for (const [dayKey, modelsObj] of Object.entries(entry.days)) {
        if (range.sinceKey && dayKey < range.sinceKey) continue;
        if (range.untilKey && dayKey > range.untilKey) continue;

        for (const [modelKey, tuple] of Object.entries(modelsObj)) {
          const [input, cacheRead, cacheCreate, output, calls, turns] = tuple;

          if (modelKey === "__turns__") {
            if (!modelNeedle && turns > 0) {
              pendingTurnsByDay.set(dayKey, (pendingTurnsByDay.get(dayKey) || 0) + turns);
            }
            continue;
          }

          if (calls <= 0) continue;

          if (modelNeedle) {
            const display = formatModelDisplayName(modelKey);
            if (
              !modelKey.toLowerCase().includes(modelNeedle) &&
              !display.toLowerCase().includes(modelNeedle)
            ) {
              continue;
            }
          }

          activeSessionDays.add(dayKey);
          if (!sessionLastDay || dayKey > sessionLastDay) sessionLastDay = dayKey;
          sessionModels.add(modelKey);
          pendingCalls.push({ dayKey, modelKey, input, cacheRead, cacheCreate, output, calls });
        }
      }

      if (pendingCalls.length === 0) continue;

      const sessionBucket = emptyBucket(convId, convId.slice(0, 8));
      const projectBucket = getOrCreate(projectMap, projectKey, projectLabel, { workspace });

      for (const item of pendingCalls) {
        const weekKey = toIsoWeekKey(item.dayKey);
        const monthKey = toMonthKey(item.dayKey);
        const inc = {
          sessionKey: cacheKey,
          modelKey: item.modelKey,
          input: item.input,
          cacheRead: item.cacheRead,
          cacheCreate: item.cacheCreate,
          output: item.output,
          calls: item.calls,
          turns: 0,
        };
        addToBucket(totalBucket, inc);
        addToBucket(getOrCreate(dailyMap, item.dayKey), inc);
        addToBucket(getOrCreate(weeklyMap, weekKey), inc);
        addToBucket(getOrCreate(monthlyMap, monthKey), inc);
        addToBucket(
          getOrCreate(modelMap, item.modelKey, formatModelDisplayName(item.modelKey)),
          inc
        );
        addToBucket(projectBucket, inc);
        addToBucket(sessionBucket, inc);
      }

      // Attribute session turns to active days (falling back to sessionLastDay for midnight-crossing turns)
      // so sum(daily.turns) === sum(monthly.turns) === totals.turns.
      for (const [turnDay, turnCount] of pendingTurnsByDay.entries()) {
        const effectiveDay = activeSessionDays.has(turnDay) ? turnDay : sessionLastDay;
        if (!effectiveDay) continue;
        const weekKey = toIsoWeekKey(effectiveDay);
        const monthKey = toMonthKey(effectiveDay);
        const inc = {
          sessionKey: cacheKey,
          modelKey: "__turns__",
          input: 0,
          cacheRead: 0,
          cacheCreate: 0,
          output: 0,
          calls: 0,
          turns: turnCount,
        };
        addToBucket(totalBucket, inc);
        addToBucket(getOrCreate(dailyMap, effectiveDay), inc);
        addToBucket(getOrCreate(weeklyMap, weekKey), inc);
        addToBucket(getOrCreate(monthlyMap, monthKey), inc);
        addToBucket(projectBucket, inc);
        addToBucket(sessionBucket, inc);
      }

      const finalizedSession = finalizeBucket(sessionBucket, customPricing);
      sessionList.push({
        ...finalizedSession,
        conversationId: convId,
        source: root.source,
        projectKey,
        project: projectLabel,
        workspace,
        title: convMeta?.title || "",
        isSubagent,
        lastDay: sessionLastDay,
        lastMs: entry.lastMs || st.mtimeMs,
        models: [...sessionModels].map(formatModelDisplayName),
      });
    }
  }

  // Prune deleted cache entries across all scanned root prefixes (fixes --source=all & uppercase sources)
  if (resolvedCachePath && range.sinceMs === null && !brainDir) {
    const scannedPrefixes = roots.map((r) => `${r.source}:`);
    for (const k of Object.keys(cacheFiles)) {
      if (scannedPrefixes.some((p) => k.startsWith(p)) && !seenCacheKeys.has(k)) {
        delete cacheFiles[k];
        cacheDirty = true;
      }
    }
  }

  if (resolvedCachePath && cacheDirty) {
    try {
      writeJsonAtomic(resolvedCachePath, {
        version: STATS_CACHE_VERSION,
        tzOffsetMin,
        files: cacheFiles,
      });
    } catch {
      // Fail open on read-only cache directories
    }
  }

  const daily = [...dailyMap.values()]
    .filter((b) => b.calls > 0)
    .map((b) => finalizeBucket(b, customPricing))
    .sort((a, b) => b.key.localeCompare(a.key));

  const weekly = [...weeklyMap.values()]
    .filter((b) => b.calls > 0)
    .map((b) => finalizeBucket(b, customPricing))
    .sort((a, b) => b.key.localeCompare(a.key));

  const monthly = [...monthlyMap.values()]
    .filter((b) => b.calls > 0)
    .map((b) => finalizeBucket(b, customPricing))
    .sort((a, b) => b.key.localeCompare(a.key));

  const models = [...modelMap.values()]
    .map((b) => finalizeBucket(b, customPricing))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const projects = [...projectMap.values()]
    .filter((b) => b.calls > 0)
    .map((b) => finalizeBucket(b, customPricing))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  disambiguateProjectLabels(projects);

  // Sync disambiguated project labels back onto sessions
  const projectLabelByKey = new Map(projects.map((p) => [p.key, p.label]));
  for (const s of sessionList) {
    if (projectLabelByKey.has(s.projectKey)) {
      s.project = projectLabelByKey.get(s.projectKey);
    }
    delete s.projectKey;
  }

  const sessions = sessionList.sort((a, b) => b.costUsd - a.costUsd || b.lastMs - a.lastMs);

  const totals = finalizeBucket(totalBucket, customPricing);

  return {
    meta: {
      view,
      source: normalizedSource,
      since: range.sinceKey,
      until: range.untilKey,
      projectFilter: projectFilter || null,
      modelFilter: modelFilter || null,
      filesTotal,
      filesParsed,
      filesCacheHit,
      filesSkippedByMtime,
      generatedAt: new Date(nowMs).toISOString(),
    },
    totals,
    daily,
    weekly,
    monthly,
    models,
    projects,
    sessions,
  };
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function formatStatsCsv(report, { limit = null } = {}) {
  const view = report.meta?.view || "daily";
  let rows = report.daily;
  let keyHeader = "date";
  if (view === "weekly") {
    rows = report.weekly;
    keyHeader = "week";
  } else if (view === "monthly") {
    rows = report.monthly;
    keyHeader = "month";
  } else if (view === "models") {
    rows = report.models;
    keyHeader = "model";
  } else if (view === "projects") {
    rows = typeof limit === "number" && limit > 0 ? report.projects.slice(0, limit) : report.projects;
    keyHeader = "project";
  } else if (view === "sessions") {
    const effLimit = typeof limit === "number" && limit > 0 ? limit : 50;
    rows = report.sessions.slice(0, effLimit);
    keyHeader = "conversation_id";
  }

  const header =
    view === "sessions"
      ? [
          keyHeader,
          "project",
          "last_date",
          "turns",
          "calls",
          "input_tokens",
          "cache_read_tokens",
          "output_tokens",
          "total_tokens",
          "cache_hit_pct",
          "cost_usd",
          "cache_saved_usd",
        ]
      : [
          keyHeader,
          "sessions",
          "turns",
          "calls",
          "input_tokens",
          "cache_read_tokens",
          "cache_create_tokens",
          "output_tokens",
          "total_tokens",
          "cache_hit_pct",
          "cost_usd",
          "cache_saved_usd",
        ];

  const out = [header.join(",")];
  for (const r of rows) {
    const cells =
      view === "sessions"
        ? [
            r.conversationId,
            r.project,
            r.lastDay || "",
            r.turns,
            r.calls,
            r.inputTokens,
            r.cacheReadTokens,
            r.outputTokens,
            r.totalTokens,
            r.cacheHitPct !== null ? r.cacheHitPct.toFixed(2) : "",
            r.costUsd.toFixed(4),
            r.cacheSavedUsd.toFixed(4),
          ]
        : [
            r.label,
            r.sessions,
            r.turns,
            r.calls,
            r.inputTokens,
            r.cacheReadTokens,
            r.cacheCreateTokens,
            r.outputTokens,
            r.totalTokens,
            r.cacheHitPct !== null ? r.cacheHitPct.toFixed(2) : "",
            r.costUsd.toFixed(4),
            r.cacheSavedUsd.toFixed(4),
          ];
    out.push(cells.map(escapeCsvCell).join(","));
  }
  return `${out.join("\n")}\n`;
}
