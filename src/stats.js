import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveColorLevel, style, visibleWidth } from "./ansi.js";
import { DEFAULT_CONFIG } from "./config.js";
import { formatTokens } from "./format.js";
import { expandHome, readJsonObject, writeJsonAtomic } from "./fs-utils.js";
import { computeUsageCostDetails, formatUsd } from "./pricing.js";
import { getLegacyStateFilePath, getStateFilePath, loadState } from "./state.js";
import { resolveTheme } from "./theme.js";

const STATS_CACHE_VERSION = 1;
const SOURCE_DIR_NAMES = Object.freeze({
  cli: "antigravity-cli",
  app: "antigravity",
  ide: "antigravity-ide",
});

export const VALID_STATS_VIEWS = Object.freeze([
  "daily",
  "today",
  "weekly",
  "monthly",
  "models",
  "projects",
  "sessions",
]);

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function formatLocalDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseLocalDateKeyStartMs(dateStr) {
  if (typeof dateStr !== "string") return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number.parseInt(m[1], 10);
  const mo = Number.parseInt(m[2], 10);
  const d = Number.parseInt(m[3], 10);
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) {
    return null;
  }
  return dt.getTime();
}

export function toIsoWeekKey(dateKey) {
  const startMs = parseLocalDateKeyStartMs(dateKey);
  if (startMs === null) return dateKey;
  const d = new Date(startMs);
  const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc - yearStart) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${pad2(weekNo)}`;
}

export function toMonthKey(dateKey) {
  return typeof dateKey === "string" && dateKey.length >= 7 ? dateKey.slice(0, 7) : dateKey;
}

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

function normalizeWorkspaceKey(workspacePath, realpathCache) {
  if (!workspacePath || typeof workspacePath !== "string") return null;
  const cleaned = workspacePath.trim().replace(/[\\/]+$/, "") || workspacePath.trim();
  if (!cleaned) return null;
  if (realpathCache.has(cleaned)) return realpathCache.get(cleaned);
  let normalized = cleaned;
  try {
    if (fs.existsSync(cleaned)) {
      normalized = fs.realpathSync(cleaned);
    }
  } catch {
    // Keep lexical path if realpath fails
  }
  const finalKey = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  realpathCache.set(cleaned, finalKey);
  return finalKey;
}

function basenameCrossPlatform(p) {
  if (!p || typeof p !== "string") return "";
  const cleaned = p.replace(/[\\/]+$/, "");
  if (!cleaned) return p;
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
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
      const rows = db
        .prepare(
          "SELECT conversation_id, workspace_uris, parent_conversation_id, spawner_conversation_id, non_top_level, title FROM conversation_summaries"
        )
        .all();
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
        const nonTopLevel = Boolean(row.non_top_level);
        const existing = metaMap.get(id);
        metaMap.set(id, {
          workspace: workspace || existing?.workspace || null,
          parentId: parentId || existing?.parentId || null,
          nonTopLevel: nonTopLevel || Boolean(existing?.nonTopLevel),
          title: title || existing?.title || "",
        });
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

  // 1. conversation_summaries.db (zero-dep node:sqlite on Node 22.5+, covers agy -p / subagents / swarm / titles)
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
    const isUser = !isPlanner && line.includes('"USER_INPUT"');
    if (!isPlanner && !isUser) continue;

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

    if (obj.type !== "PLANNER_RESPONSE") continue;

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

function emptyBucket(key, label = key) {
  return {
    key,
    label,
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

function addToBucket(bucket, { sessionKey, modelKey, input, cacheRead, cacheCreate, output, calls, turns }) {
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
  return {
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
}

export function formatModelDisplayName(rawModel) {
  if (!rawModel || rawModel === "unknown") return "unknown";
  const s = String(rawModel).trim();
  const effortMap = {
    xhigh: "XHigh",
    high: "High",
    medium: "Medium",
    med: "Med",
    low: "Low",
    min: "Min",
  };
  const m = s.match(/^(.+?)-(xhigh|high|medium|med|low|min)$/i);
  const base = m ? m[1] : s;
  const effort = m ? effortMap[m[2].toLowerCase()] || m[2] : null;

  let friendly = base;
  if (/^gemini-4-neon$/i.test(base)) friendly = "Gemini Neon";
  else if (/^gemini-4-carbon$/i.test(base)) friendly = "Gemini Carbon";
  else if (/^gemini-4-argon$/i.test(base)) friendly = "Gemini Argon";
  else if (/^gemini-4-hydrogen$/i.test(base)) friendly = "Gemini Hydrogen";
  else if (/^gemini-helium(?:-tiered)?$/i.test(base)) friendly = "Gemini Helium";
  else if (/^claude-opus-5-5$/i.test(base)) friendly = "Claude Opus 5.5";
  else if (/^claude-sonnet-5-5$/i.test(base)) friendly = "Claude Sonnet 5.5";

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
  const roots = resolveStatsRoots({ source, brainDir, env });
  const range = resolveDateRange({ view, days, since, until, all, nowMs });
  const conversationMetaMap = loadConversationMetaMap(roots, env);
  const realpathCache = new Map();

  const tzOffsetMin = new Date(nowMs).getTimezoneOffset();
  const resolvedCachePath = useCache ? cachePath || getStatsCachePath(env) : null;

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

  const getOrCreate = (map, key, label = key) => {
    let entry = map.get(key);
    if (!entry) {
      entry = emptyBucket(key, label);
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

      const sessionBucket = emptyBucket(convId, convId.slice(0, 8));
      let sessionMatched = false;
      let sessionLastDay = null;
      const sessionModels = new Set();

      for (const [dayKey, modelsObj] of Object.entries(entry.days)) {
        if (range.sinceKey && dayKey < range.sinceKey) continue;
        if (range.untilKey && dayKey > range.untilKey) continue;

        const weekKey = toIsoWeekKey(dayKey);
        const monthKey = toMonthKey(dayKey);

        for (const [modelKey, tuple] of Object.entries(modelsObj)) {
          const [input, cacheRead, cacheCreate, output, calls, turns] = tuple;

          if (modelKey === "__turns__") {
            if (modelNeedle) continue;
            if (turns > 0) {
              const inc = {
                sessionKey: cacheKey,
                modelKey: "__turns__",
                input: 0,
                cacheRead: 0,
                cacheCreate: 0,
                output: 0,
                calls: 0,
                turns,
              };
              addToBucket(totalBucket, inc);
              addToBucket(getOrCreate(dailyMap, dayKey), inc);
              addToBucket(getOrCreate(weeklyMap, weekKey), inc);
              addToBucket(getOrCreate(monthlyMap, monthKey), inc);
              addToBucket(getOrCreate(projectMap, projectKey, projectLabel), inc);
              addToBucket(sessionBucket, inc);
            }
            continue;
          }

          if (modelNeedle) {
            const display = formatModelDisplayName(modelKey);
            if (
              !modelKey.toLowerCase().includes(modelNeedle) &&
              !display.toLowerCase().includes(modelNeedle)
            ) {
              continue;
            }
          }

          sessionMatched = true;
          if (!sessionLastDay || dayKey > sessionLastDay) sessionLastDay = dayKey;
          sessionModels.add(modelKey);

          const inc = {
            sessionKey: cacheKey,
            modelKey,
            input,
            cacheRead,
            cacheCreate,
            output,
            calls,
            turns: 0,
          };
          addToBucket(totalBucket, inc);
          addToBucket(getOrCreate(dailyMap, dayKey), inc);
          addToBucket(getOrCreate(weeklyMap, weekKey), inc);
          addToBucket(getOrCreate(monthlyMap, monthKey), inc);
          addToBucket(getOrCreate(modelMap, modelKey, formatModelDisplayName(modelKey)), inc);
          addToBucket(getOrCreate(projectMap, projectKey, projectLabel), inc);
          addToBucket(sessionBucket, inc);
        }
      }

      if (sessionMatched) {
        const finalizedSession = finalizeBucket(sessionBucket, customPricing);
        sessionList.push({
          ...finalizedSession,
          conversationId: convId,
          source: root.source,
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
  }

  // Only prune deleted cache keys when scanning the full set without mtime-pruned skips
  if (resolvedCachePath && range.sinceMs === null && !brainDir) {
    for (const k of Object.keys(cacheFiles)) {
      if (k.startsWith(`${source}:`) && !seenCacheKeys.has(k)) {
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

  const sessions = sessionList.sort((a, b) => b.costUsd - a.costUsd || b.lastMs - a.lastMs);

  const totals = finalizeBucket(totalBucket, customPricing);

  return {
    meta: {
      view,
      source,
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

function formatStatsTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "0";
  if (n >= 1_000_000_000) {
    const b = n / 1_000_000_000;
    const s = b >= 100 ? b.toFixed(0) : b >= 10 ? b.toFixed(1) : b.toFixed(2);
    return `${s.replace(/\.0+$/, "")}B`;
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

export function renderStatsTable(report, { config = DEFAULT_CONFIG, theme = null, env = process.env, limit = 15 } = {}) {
  const resolvedTheme = theme || resolveTheme(config.theme, config.colors, config.noColor);
  const colorLevel = resolveColorLevel(config, resolvedTheme, env);
  const isEn = (config.lang || "zh") === "en";
  const ascii = Boolean(config.ascii);
  const dot = style(ascii ? " | " : " · ", { color: resolvedTheme.sep, colorLevel });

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
    { color: resolvedTheme.value, isBold: true, colorLevel }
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
    color: resolvedTheme.value,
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
    `${style(isEn ? `${upSym}Input ` : `${upSym}输入 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.inputTokens), { color: resolvedTheme.value, isBold: true, colorLevel })}`,
    `${style(isEn ? `${cacheSym}Cache Read ` : `${cacheSym}缓存读 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.cacheReadTokens), { color: resolvedTheme.value, isBold: true, colorLevel })}`,
    `${style(isEn ? `${downSym}Output ` : `${downSym}输出 `, { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.outputTokens), { color: resolvedTheme.value, isBold: true, colorLevel })}`,
    `${style(isEn ? "Total " : "总计 ", { color: resolvedTheme.label, colorLevel })}${style(formatStatsTokens(totals.totalTokens), { color: resolvedTheme.model, isBold: true, colorLevel })}`,
  ].join(dot);

  lines.push(kpi1);
  lines.push(kpi2);
  lines.push("");

  // Select primary rows based on view
  const view = meta.view || "daily";
  let rows = report.daily;
  let firstColHeader = isEn ? "Date" : "日期";
  let firstColWidth = 12;

  if (view === "weekly") {
    rows = report.weekly;
    firstColHeader = isEn ? "Week" : "周期";
    firstColWidth = 10;
  } else if (view === "monthly") {
    rows = report.monthly;
    firstColHeader = isEn ? "Month" : "月份";
    firstColWidth = 10;
  } else if (view === "models") {
    rows = report.models;
    firstColHeader = isEn ? "Model" : "模型";
    firstColWidth = 24;
  } else if (view === "projects") {
    rows = report.projects;
    firstColHeader = isEn ? "Project" : "项目";
    firstColWidth = 22;
  } else if (view === "sessions") {
    rows = report.sessions.slice(0, Math.max(1, limit));
    firstColHeader = isEn ? "Session" : "会话 (项目)";
    firstColWidth = 26;
  }

  const maxCost = rows.reduce((m, r) => Math.max(m, r.costUsd), 0);
  const barWidth = 8;

  const cols =
    view === "models"
      ? [
          { header: firstColHeader, width: firstColWidth, align: "left" },
          { header: isEn ? "Calls" : "调用", width: 6, align: "right" },
          { header: isEn ? "Input" : "输入", width: 7, align: "right" },
          { header: isEn ? "Cache" : "缓存读", width: 8, align: "right" },
          { header: isEn ? "Output" : "输出", width: 7, align: "right" },
          { header: isEn ? "Hit" : "命中率", width: 7, align: "right" },
          { header: isEn ? "Cost" : "费用", width: 9, align: "right" },
          { header: isEn ? "Share" : "占比", width: barWidth, align: "left" },
        ]
      : view === "sessions"
        ? [
            { header: firstColHeader, width: firstColWidth, align: "left" },
            { header: isEn ? "Date" : "日期", width: 10, align: "left" },
            { header: isEn ? "Turns" : "轮次", width: 5, align: "right" },
            { header: isEn ? "Tokens" : "总Token", width: 8, align: "right" },
            { header: isEn ? "Hit" : "命中率", width: 7, align: "right" },
            { header: isEn ? "Cost" : "费用", width: 9, align: "right" },
            { header: isEn ? "Share" : "占比", width: barWidth, align: "left" },
          ]
        : [
            { header: firstColHeader, width: firstColWidth, align: "left" },
            { header: isEn ? "Sess" : "会话", width: 5, align: "right" },
            { header: isEn ? "Turns" : "轮次", width: 6, align: "right" },
            { header: isEn ? "Input" : "输入", width: 7, align: "right" },
            { header: isEn ? "Cache" : "缓存读", width: 8, align: "right" },
            { header: isEn ? "Output" : "输出", width: 7, align: "right" },
            { header: isEn ? "Hit" : "命中率", width: 7, align: "right" },
            { header: isEn ? "Cost" : "费用", width: 9, align: "right" },
            { header: isEn ? "Dist" : "分布", width: barWidth, align: "left" },
          ];

  const formatRowCells = (values, stylers = []) =>
    cols
      .map((col, idx) => {
        const rawVal = String(values[idx] ?? "");
        const trimmed = col.align === "left" ? truncateVisible(rawVal, col.width) : rawVal;
        const styled = stylers[idx] ? stylers[idx](trimmed) : trimmed;
        return col.align === "right"
          ? padLeftVisible(styled, col.width)
          : padRightVisible(styled, col.width);
      })
      .join("  ");

  const headerLine = formatRowCells(
    cols.map((c) => c.header),
    cols.map(() => (s) => style(s, { color: resolvedTheme.label, isBold: true, colorLevel }))
  );
  const ruleChar = ascii ? "-" : "─";
  const ruleWidth = visibleWidth(headerLine);
  const ruleLine = style(ruleChar.repeat(ruleWidth), { color: resolvedTheme.sep, colorLevel });

  lines.push(headerLine);
  lines.push(ruleLine);

  for (const row of rows) {
    const ratio = maxCost > 0 ? row.costUsd / maxCost : 0;
    const isPeak = rows.length > 1 && row.costUsd === maxCost && maxCost > 0;
    const bar = renderShareBar(ratio, barWidth, {
      theme: resolvedTheme,
      colorLevel,
      ascii,
      isPeak,
    });
    const costStyler = (s) =>
      style(s, {
        color: isPeak ? resolvedTheme.warn : resolvedTheme.value,
        isBold: isPeak,
        colorLevel,
      });
    const valStyler = (s) => style(s, { color: resolvedTheme.value, colorLevel });
    const dimStyler = (s) =>
      style(s, { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel });

    if (view === "models") {
      lines.push(
        formatRowCells(
          [
            row.label,
            row.calls,
            formatStatsTokens(row.inputTokens),
            formatStatsTokens(row.cacheReadTokens),
            formatStatsTokens(row.outputTokens),
            formatPctCell(row.cacheHitPct),
            formatUsd(row.costUsd),
            bar,
          ],
          [
            (s) => style(s, { color: resolvedTheme.model, isBold: true, colorLevel }),
            dimStyler,
            valStyler,
            valStyler,
            valStyler,
            dimStyler,
            costStyler,
            null,
          ]
        )
      );
    } else if (view === "sessions") {
      const sessLabel = row.title
        ? `${row.label} ${row.project} · ${row.title}`
        : `${row.label} ${row.project}`;
      lines.push(
        formatRowCells(
          [
            sessLabel,
            row.lastDay || "-",
            row.turns,
            formatStatsTokens(row.totalTokens),
            formatPctCell(row.cacheHitPct),
            formatUsd(row.costUsd),
            bar,
          ],
          [valStyler, dimStyler, dimStyler, valStyler, dimStyler, costStyler, null]
        )
      );
    } else {
      lines.push(
        formatRowCells(
          [
            row.label,
            row.sessions,
            row.turns,
            formatStatsTokens(row.inputTokens),
            formatStatsTokens(row.cacheReadTokens),
            formatStatsTokens(row.outputTokens),
            formatPctCell(row.cacheHitPct),
            formatUsd(row.costUsd),
            bar,
          ],
          [valStyler, dimStyler, dimStyler, valStyler, valStyler, valStyler, dimStyler, costStyler, null]
        )
      );
    }
  }

  // Footer totals row (for time / model / project views)
  if (view !== "sessions" && rows.length > 0) {
    lines.push(ruleLine);
    const totalLabel = isEn ? "Total" : "合计";
    const boldVal = (s) => style(s, { color: resolvedTheme.value, isBold: true, colorLevel });
    const boldCost = (s) => style(s, { color: resolvedTheme.warn, isBold: true, colorLevel });
    if (view === "models") {
      lines.push(
        formatRowCells(
          [
            totalLabel,
            totals.calls,
            formatStatsTokens(totals.inputTokens),
            formatStatsTokens(totals.cacheReadTokens),
            formatStatsTokens(totals.outputTokens),
            formatPctCell(totals.cacheHitPct),
            formatUsd(totals.costUsd),
            "",
          ],
          [boldVal, boldVal, boldVal, boldVal, boldVal, boldVal, boldCost, null]
        )
      );
    } else {
      lines.push(
        formatRowCells(
          [
            totalLabel,
            totals.sessions,
            totals.turns,
            formatStatsTokens(totals.inputTokens),
            formatStatsTokens(totals.cacheReadTokens),
            formatStatsTokens(totals.outputTokens),
            formatPctCell(totals.cacheHitPct),
            formatUsd(totals.costUsd),
            "",
          ],
          [boldVal, boldVal, boldVal, boldVal, boldVal, boldVal, boldVal, boldCost, null]
        )
      );
    }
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
          return `${style(p.label, { color: resolvedTheme.value, colorLevel })} ${style(`${share}% (${formatUsd(p.costUsd)})`, { color: resolvedTheme.secondary ?? resolvedTheme.label, colorLevel })}`;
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
    rows = report.projects;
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
      const displaySess = truncateVisible(rawSess, 36);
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
    for (const r of rows) {
      const ratio = maxCost > 0 ? r.costUsd / maxCost : 0;
      const barCell = showPct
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
    return { state: { ...state, view: nextView }, action: "render" };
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
      state: { ...state, view: nextView, rangeId: nextRange.id, customDays: null },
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
  { config = DEFAULT_CONFIG, theme = null, env = process.env, limit = 15 } = {}
) {
  const effectiveCfg = { ...config, lang: tuiState.lang };
  const resolvedTheme = theme || resolveTheme(effectiveCfg.theme, effectiveCfg.colors, effectiveCfg.noColor);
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
    `${style(isEn ? "Lang: " : "语言: ", { color: resolvedTheme.label, colorLevel })}${style(isEn ? "EN" : "中文", { color: resolvedTheme.value, colorLevel })}`,
  ].join(style(ascii ? " | " : " · ", { color: resolvedTheme.sep, colorLevel }));

  const table = renderStatsTable(report, {
    config: effectiveCfg,
    theme: resolvedTheme,
    env,
    limit,
  });

  const footer = style(
    isEn
      ? "Keys: ←/→ or 1-7 View · t Range · s Source · l Lang · r Refresh · q Quit"
      : "快捷键：←/→ 或 1-7 切视图 · t 切范围 · s 切来源 · l 切中英文 · r 刷新 · q 退出",
    { color: resolvedTheme.muted, colorLevel }
  );

  return [tabs, metaBar, "", table, "", footer].join("\n");
}

function escapeCsvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function formatStatsCsv(report, { limit = 50 } = {}) {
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
    rows = report.projects;
    keyHeader = "project";
  } else if (view === "sessions") {
    rows = report.sessions.slice(0, Math.max(1, limit));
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
