import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeColorLevel } from "./ansi.js";
import { listThemeNames, normalizeThemeName } from "./theme.js";

export const VALID_BAR_STYLES = [
  "gauge",
  "shade",
  "square",
  "parallelogram",
  "line",
  "capsule",
  "block",
  "dot",
];

export const DEFAULT_FIELDS = {
  // Top mode row (Shift+Tab cycle_mode + YOLO status + session tokens + TPS)
  modeRow: true,
  // Line 1 (Context & model)
  contextBar: true,
  contextUsage: true,
  compactRemaining: true,
  lastDelta: true,
  model: true,
  modelBadge: true,
  yoloBadge: true,
  // Line 2
  quota: true,
  quotaPrefix: true,
  quotaPacing: true,
  burnEta: true,
  resetTime: true,
  // Line 3
  session: true,
  sessionDuration: true,
  turns: true,
  cacheHit: true,
  cacheTtl: true,
  lastDuration: true,
  sessionTokens: true,
  tps: true,
  cost: true,
  // Optional extras (useful when stack_with_default is false)
  workspace: false,
  agentStatus: false,
};

export const DEFAULT_CONFIG = {
  theme: "solarized-dark",
  lang: "zh",
  ascii: false,
  colorLevel: "auto", // "auto" | "truecolor" | "256" | "none"
  barStyle: "gauge", // "gauge" | "shade" | "square" | "parallelogram" | "line" | "capsule" | "block" | "dot"
  barWidth: 8,
  barFilled: "█",
  barEmpty: "░",
  separator: " · ",
  quotaGap: "   ",
  quotaMode: "dynamic", // "dynamic" | "active" | "all"
  alwaysShow5hReset: false,
  stableHeight: true,
  compact: false,
  noColor: false,
  warnPct: 75,
  critPct: 92,
  contextWarnPct: 75,
  contextCritPct: 90,
  autoCompactRatio: 0.85,
  cacheTtlSeconds: 300,
  cacheTtlMode: "clock", // "clock" | "countdown"
  colors: null,
  pricing: null,
  fields: { ...DEFAULT_FIELDS },
};

const HIDE_ALIAS_MAP = {
  mode: "modeRow",
  mode_row: "modeRow",
  line0: "modeRow",
  context_bar: "contextBar",
  context_usage: "contextUsage",
  compact_remaining: "compactRemaining",
  compact: "compactRemaining",
  last_delta: "lastDelta",
  delta: "lastDelta",
  model: "model",
  model_badge: "modelBadge",
  badge: "modelBadge",
  yolo: "yoloBadge",
  yolo_badge: "yoloBadge",
  quota: "quota",
  quota_prefix: "quotaPrefix",
  quota_pacing: "quotaPacing",
  pacing: "quotaPacing",
  pace: "quotaPacing",
  line2: "quota",
  burn_eta: "burnEta",
  eta: "burnEta",
  reset: "resetTime",
  reset_time: "resetTime",
  session: "session",
  line3: "session",
  session_duration: "sessionDuration",
  turns: "turns",
  cache_hit: "cacheHit",
  cache: "cacheHit",
  cache_ttl: "cacheTtl",
  cache_expiry: "cacheTtl",
  last_duration: "lastDuration",
  tokens: "sessionTokens",
  token: "sessionTokens",
  session_tokens: "sessionTokens",
  usage_tokens: "sessionTokens",
  tps: "tps",
  speed: "tps",
  tok_s: "tps",
  cost: "cost",
  usd: "cost",
  price: "cost",
  workspace: "workspace",
  agent_status: "agentStatus",
};

function parseBool(value) {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes" || v === "on") return true;
  if (v === "0" || v === "false" || v === "no" || v === "off") return false;
  return null;
}

function parseIntInRange(value, min, max) {
  const n = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return null;
  const i = Math.floor(n);
  if (i < min || i > max) return null;
  return i;
}

function parseFloatInRange(value, min, max) {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

export function expandHome(filePath) {
  if (typeof filePath !== "string" || !filePath) return filePath;
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function getDefaultConfigPath(env = process.env) {
  if (env.AGY_SOLBAR_CONFIG) {
    return expandHome(env.AGY_SOLBAR_CONFIG);
  }
  const base = env.XDG_CONFIG_HOME
    ? expandHome(env.XDG_CONFIG_HOME)
    : path.join(os.homedir(), ".config");
  return path.join(base, "agy-solbar", "config.json");
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function loadConfig({ env = process.env, configPath = null, overrides = null } = {}) {
  const resolvedPath = configPath || getDefaultConfigPath(env);
  const fileCfg = readJsonSafe(resolvedPath);

  const cfg = {
    ...DEFAULT_CONFIG,
    fields: { ...DEFAULT_FIELDS },
    configPath: resolvedPath,
    configLoaded: Boolean(fileCfg),
  };

  if (fileCfg) {
    if (typeof fileCfg.theme === "string" && fileCfg.theme.trim()) cfg.theme = fileCfg.theme.trim();
    if (fileCfg.lang === "zh" || fileCfg.lang === "en") cfg.lang = fileCfg.lang;
    if (typeof fileCfg.ascii === "boolean") cfg.ascii = fileCfg.ascii;
    const fileColorLevel = normalizeColorLevel(fileCfg.colorLevel);
    if (fileColorLevel) cfg.colorLevel = fileColorLevel;
    if (
      typeof fileCfg.barStyle === "string" &&
      VALID_BAR_STYLES.includes(fileCfg.barStyle.trim().toLowerCase())
    ) {
      cfg.barStyle = fileCfg.barStyle.trim().toLowerCase();
    }
    const bw = parseIntInRange(fileCfg.barWidth, 3, 20);
    if (bw !== null) cfg.barWidth = bw;
    if (typeof fileCfg.barFilled === "string" && fileCfg.barFilled.length > 0) {
      cfg.barFilled = fileCfg.barFilled;
    }
    if (typeof fileCfg.barEmpty === "string" && fileCfg.barEmpty.length > 0) {
      cfg.barEmpty = fileCfg.barEmpty;
    }
    if (typeof fileCfg.separator === "string") cfg.separator = fileCfg.separator;
    if (typeof fileCfg.quotaGap === "string") cfg.quotaGap = fileCfg.quotaGap;
    if (["dynamic", "active", "all"].includes(fileCfg.quotaMode)) cfg.quotaMode = fileCfg.quotaMode;
    if (typeof fileCfg.alwaysShow5hReset === "boolean") {
      cfg.alwaysShow5hReset = fileCfg.alwaysShow5hReset;
    }
    if (typeof fileCfg.stableHeight === "boolean") {
      cfg.stableHeight = fileCfg.stableHeight;
    }
    if (typeof fileCfg.compact === "boolean") cfg.compact = fileCfg.compact;
    if (typeof fileCfg.noColor === "boolean") cfg.noColor = fileCfg.noColor;
    const wp = parseFloatInRange(fileCfg.warnPct, 1, 99);
    if (wp !== null) cfg.warnPct = wp;
    const cp = parseFloatInRange(fileCfg.critPct, 1, 100);
    if (cp !== null) cfg.critPct = cp;
    const cwp = parseFloatInRange(fileCfg.contextWarnPct, 1, 99);
    if (cwp !== null) cfg.contextWarnPct = cwp;
    const ccp = parseFloatInRange(fileCfg.contextCritPct, 1, 100);
    if (ccp !== null) cfg.contextCritPct = ccp;
    const acr = parseFloatInRange(fileCfg.autoCompactRatio, 0.3, 0.99);
    if (acr !== null) cfg.autoCompactRatio = acr;
    const ttl = parseIntInRange(fileCfg.cacheTtlSeconds, 30, 86400);
    if (ttl !== null) cfg.cacheTtlSeconds = ttl;
    if (fileCfg.cacheTtlMode === "clock" || fileCfg.cacheTtlMode === "countdown") {
      cfg.cacheTtlMode = fileCfg.cacheTtlMode;
    }
    if (fileCfg.colors && typeof fileCfg.colors === "object") {
      cfg.colors = { ...fileCfg.colors };
    }
    if (fileCfg.pricing && typeof fileCfg.pricing === "object") {
      cfg.pricing = { ...fileCfg.pricing };
    }
    if (fileCfg.fields && typeof fileCfg.fields === "object") {
      for (const [k, v] of Object.entries(fileCfg.fields)) {
        if (k in cfg.fields && typeof v === "boolean") {
          cfg.fields[k] = v;
        }
      }
    }
  }

  // Environment variable overrides
  if (env.AGY_SOLBAR_THEME) cfg.theme = env.AGY_SOLBAR_THEME.trim();
  if (env.AGY_SOLBAR_LANG === "zh" || env.AGY_SOLBAR_LANG === "en") {
    cfg.lang = env.AGY_SOLBAR_LANG;
  }
  const envAscii = parseBool(env.AGY_SOLBAR_ASCII);
  if (envAscii !== null) cfg.ascii = envAscii;
  const envColorLevel = normalizeColorLevel(env.AGY_SOLBAR_COLOR_LEVEL);
  if (envColorLevel) cfg.colorLevel = envColorLevel;
  if (
    typeof env.AGY_SOLBAR_BAR_STYLE === "string" &&
    VALID_BAR_STYLES.includes(env.AGY_SOLBAR_BAR_STYLE.trim().toLowerCase())
  ) {
    cfg.barStyle = env.AGY_SOLBAR_BAR_STYLE.trim().toLowerCase();
  }
  const envBw = parseIntInRange(env.AGY_SOLBAR_BAR_WIDTH, 3, 20);
  if (envBw !== null) cfg.barWidth = envBw;
  if (["dynamic", "active", "all"].includes(env.AGY_SOLBAR_QUOTA_MODE)) {
    cfg.quotaMode = env.AGY_SOLBAR_QUOTA_MODE;
  }
  const envReset = parseBool(env.AGY_SOLBAR_ALWAYS_SHOW_5H_RESET);
  if (envReset !== null) cfg.alwaysShow5hReset = envReset;

  const envStableHeight = parseBool(env.AGY_SOLBAR_STABLE_HEIGHT);
  if (envStableHeight !== null) cfg.stableHeight = envStableHeight;

  const envCacheTtl = parseIntInRange(env.AGY_SOLBAR_CACHE_TTL_SECONDS, 30, 86400);
  if (envCacheTtl !== null) cfg.cacheTtlSeconds = envCacheTtl;
  if (env.AGY_SOLBAR_CACHE_TTL_MODE === "clock" || env.AGY_SOLBAR_CACHE_TTL_MODE === "countdown") {
    cfg.cacheTtlMode = env.AGY_SOLBAR_CACHE_TTL_MODE;
  }

  const envCompact = parseBool(env.AGY_SOLBAR_COMPACT);
  if (envCompact !== null) cfg.compact = envCompact;

  const envWorkspace = parseBool(env.AGY_SOLBAR_SHOW_WORKSPACE);
  if (envWorkspace !== null) cfg.fields.workspace = envWorkspace;

  const envAgentStatus = parseBool(env.AGY_SOLBAR_SHOW_AGENT_STATUS);
  if (envAgentStatus !== null) cfg.fields.agentStatus = envAgentStatus;

  const envNoColor = parseBool(env.AGY_SOLBAR_NO_COLOR);
  if (envNoColor !== null) {
    cfg.noColor = envNoColor;
  } else if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    cfg.noColor = true;
  }

  if (typeof env.AGY_SOLBAR_HIDE === "string" && env.AGY_SOLBAR_HIDE.trim()) {
    for (const token of env.AGY_SOLBAR_HIDE.split(",")) {
      const normalized = token.trim().toLowerCase();
      const key = HIDE_ALIAS_MAP[normalized] || token.trim();
      if (key in cfg.fields) {
        cfg.fields[key] = false;
      }
    }
  }

  if (typeof env.AGY_SOLBAR_SHOW === "string" && env.AGY_SOLBAR_SHOW.trim()) {
    for (const token of env.AGY_SOLBAR_SHOW.split(",")) {
      const normalized = token.trim().toLowerCase();
      const key = HIDE_ALIAS_MAP[normalized] || token.trim();
      if (key in cfg.fields) {
        cfg.fields[key] = true;
      }
    }
  }

  // Programmatic overrides (CLI flags / tests) before applying compact preset
  const overrideFields =
    overrides && typeof overrides === "object" && overrides.fields && typeof overrides.fields === "object"
      ? overrides.fields
      : null;

  if (overrides && typeof overrides === "object") {
    const { fields: _ignored, ...rest } = overrides;
    Object.assign(cfg, rest);
  }

  // Apply compact preset
  if (cfg.compact) {
    cfg.fields.compactRemaining = false;
    cfg.fields.lastDelta = false;
    cfg.fields.cacheHit = false;
    cfg.fields.cacheTtl = false;
    cfg.fields.lastDuration = false;
    cfg.fields.sessionTokens = false;
    cfg.fields.tps = false;
    cfg.fields.cost = false;
  }

  // Explicit field overrides win over compact preset
  if (overrideFields) {
    Object.assign(cfg.fields, overrideFields);
  }

  return cfg;
}

const TOP_LEVEL_KEY_MAP = {
  theme: "theme",
  lang: "lang",
  language: "lang",
  ascii: "ascii",
  colorlevel: "colorLevel",
  "color-level": "colorLevel",
  color_level: "colorLevel",
  barstyle: "barStyle",
  "bar-style": "barStyle",
  bar_style: "barStyle",
  style: "barStyle",
  barwidth: "barWidth",
  "bar-width": "barWidth",
  bar_width: "barWidth",
  quotamode: "quotaMode",
  "quota-mode": "quotaMode",
  quota_mode: "quotaMode",
  alwaysshow5hreset: "alwaysShow5hReset",
  "always-show-5h-reset": "alwaysShow5hReset",
  always_show_5h_reset: "alwaysShow5hReset",
  stableheight: "stableHeight",
  "stable-height": "stableHeight",
  stable_height: "stableHeight",
  compact: "compact",
  nocolor: "noColor",
  "no-color": "noColor",
  no_color: "noColor",
  warnpct: "warnPct",
  "warn-pct": "warnPct",
  warn_pct: "warnPct",
  critpct: "critPct",
  "crit-pct": "critPct",
  crit_pct: "critPct",
  contextwarnpct: "contextWarnPct",
  "context-warn-pct": "contextWarnPct",
  context_warn_pct: "contextWarnPct",
  contextcritpct: "contextCritPct",
  "context-crit-pct": "contextCritPct",
  context_crit_pct: "contextCritPct",
  cachettlseconds: "cacheTtlSeconds",
  "cache-ttl-seconds": "cacheTtlSeconds",
  cache_ttl_seconds: "cacheTtlSeconds",
  cachettlmode: "cacheTtlMode",
  "cache-ttl-mode": "cacheTtlMode",
  cache_ttl_mode: "cacheTtlMode",
};

function resolveFieldKey(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return null;
  if (trimmed in DEFAULT_FIELDS) return trimmed;
  const lower = trimmed.toLowerCase();
  const normalizedSnake = lower.replace(/-/g, "_");
  if (normalizedSnake in HIDE_ALIAS_MAP) return HIDE_ALIAS_MAP[normalizedSnake];
  for (const canonical of Object.keys(DEFAULT_FIELDS)) {
    if (canonical.toLowerCase() === lower) return canonical;
  }
  return null;
}

export function applyConfigSetting(baseConfig, rawKey, rawValue, { unset = false } = {}) {
  const keyStr = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!keyStr) {
    return { ok: false, error: "Missing configuration key." };
  }

  const next =
    baseConfig && typeof baseConfig === "object" && !Array.isArray(baseConfig)
      ? {
          ...baseConfig,
          ...(baseConfig.fields && typeof baseConfig.fields === "object"
            ? { fields: { ...baseConfig.fields } }
            : {}),
        }
      : {};

  // Handle fields.<name> or direct field toggle aliases (except "compact" which is top-level preset)
  const lowerKey = keyStr.toLowerCase();
  let targetField = null;
  if (lowerKey.startsWith("fields.")) {
    targetField = resolveFieldKey(keyStr.slice("fields.".length));
    if (!targetField) {
      return {
        ok: false,
        error: `Unknown field "${keyStr}". Valid fields: ${Object.keys(DEFAULT_FIELDS).join(", ")}`,
      };
    }
  } else if (!(lowerKey in TOP_LEVEL_KEY_MAP)) {
    const maybeField = resolveFieldKey(keyStr);
    if (maybeField) {
      targetField = maybeField;
    }
  }

  if (targetField) {
    if (unset) {
      if (next.fields && targetField in next.fields) {
        delete next.fields[targetField];
        if (Object.keys(next.fields).length === 0) delete next.fields;
      }
      return { ok: true, config: next, keyPath: `fields.${targetField}`, unset: true };
    }
    const parsedBool = parseBool(rawValue);
    if (parsedBool === null) {
      return {
        ok: false,
        error: `Invalid value "${rawValue}" for fields.${targetField}. Expected true|false|1|0.`,
      };
    }
    if (!next.fields || typeof next.fields !== "object") next.fields = {};
    next.fields[targetField] = parsedBool;
    return {
      ok: true,
      config: next,
      keyPath: `fields.${targetField}`,
      value: parsedBool,
      unset: false,
    };
  }

  const canonicalKey = TOP_LEVEL_KEY_MAP[lowerKey];
  if (!canonicalKey) {
    return {
      ok: false,
      error: `Unknown setting "${keyStr}". Try: theme, lang, bar-style, bar-width, color-level, ascii, compact, quota-mode, cache-ttl-mode, cache-ttl-seconds, or fields.<name>.`,
    };
  }

  if (unset) {
    delete next[canonicalKey];
    return { ok: true, config: next, keyPath: canonicalKey, unset: true };
  }

  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return { ok: false, error: `Missing value for "${canonicalKey}".` };
  }

  let parsed;
  switch (canonicalKey) {
    case "theme": {
      const normalized = normalizeThemeName(String(rawValue));
      if (!normalized) {
        return {
          ok: false,
          error: `Unknown theme "${rawValue}". Available themes: ${listThemeNames().join(", ")}.`,
        };
      }
      parsed = normalized;
      break;
    }
    case "lang": {
      const v = String(rawValue).trim().toLowerCase();
      if (v !== "zh" && v !== "en") {
        return { ok: false, error: `Invalid lang "${rawValue}". Expected zh or en.` };
      }
      parsed = v;
      break;
    }
    case "barStyle": {
      const v = String(rawValue).trim().toLowerCase();
      if (!VALID_BAR_STYLES.includes(v)) {
        return {
          ok: false,
          error: `Invalid barStyle "${rawValue}". Valid styles: ${VALID_BAR_STYLES.join(", ")}.`,
        };
      }
      parsed = v;
      break;
    }
    case "barWidth": {
      parsed = parseIntInRange(rawValue, 3, 20);
      if (parsed === null) {
        return { ok: false, error: `Invalid barWidth "${rawValue}". Expected integer 3–20.` };
      }
      break;
    }
    case "colorLevel": {
      parsed = normalizeColorLevel(String(rawValue));
      if (!parsed) {
        return {
          ok: false,
          error: `Invalid colorLevel "${rawValue}". Expected auto, truecolor, 256, or none.`,
        };
      }
      break;
    }
    case "quotaMode": {
      const v = String(rawValue).trim().toLowerCase();
      if (!["dynamic", "active", "all"].includes(v)) {
        return {
          ok: false,
          error: `Invalid quotaMode "${rawValue}". Expected dynamic, active, or all.`,
        };
      }
      parsed = v;
      break;
    }
    case "cacheTtlMode": {
      const v = String(rawValue).trim().toLowerCase();
      if (v !== "clock" && v !== "countdown") {
        return {
          ok: false,
          error: `Invalid cacheTtlMode "${rawValue}". Expected clock or countdown.`,
        };
      }
      parsed = v;
      break;
    }
    case "cacheTtlSeconds": {
      parsed = parseIntInRange(rawValue, 30, 86400);
      if (parsed === null) {
        return {
          ok: false,
          error: `Invalid cacheTtlSeconds "${rawValue}". Expected integer 30–86400.`,
        };
      }
      break;
    }
    case "warnPct":
    case "contextWarnPct": {
      parsed = parseFloatInRange(rawValue, 1, 99);
      if (parsed === null) {
        return { ok: false, error: `Invalid ${canonicalKey} "${rawValue}". Expected 1–99.` };
      }
      break;
    }
    case "critPct":
    case "contextCritPct": {
      parsed = parseFloatInRange(rawValue, 1, 100);
      if (parsed === null) {
        return { ok: false, error: `Invalid ${canonicalKey} "${rawValue}". Expected 1–100.` };
      }
      break;
    }
    case "ascii":
    case "compact":
    case "noColor":
    case "stableHeight":
    case "alwaysShow5hReset": {
      parsed = parseBool(rawValue);
      if (parsed === null) {
        return {
          ok: false,
          error: `Invalid value "${rawValue}" for ${canonicalKey}. Expected true|false|1|0.`,
        };
      }
      break;
    }
    default:
      return { ok: false, error: `Unsupported key "${canonicalKey}".` };
  }

  next[canonicalKey] = parsed;
  return { ok: true, config: next, keyPath: canonicalKey, value: parsed, unset: false };
}

function writeJsonAtomic(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

export function writeConfigSetting({
  configPath = null,
  env = process.env,
  key = null,
  value = null,
  unset = false,
  reset = false,
  dryRun = false,
} = {}) {
  const resolvedPath = configPath ? expandHome(configPath) : getDefaultConfigPath(env);

  if (reset) {
    const existed = fs.existsSync(resolvedPath);
    if (!dryRun && existed) {
      fs.rmSync(resolvedPath, { force: true });
    }
    return { ok: true, configPath: resolvedPath, reset: true, existed, dryRun };
  }

  let existing = {};
  if (fs.existsSync(resolvedPath)) {
    try {
      const raw = fs.readFileSync(resolvedPath, "utf8").trim();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return {
            ok: false,
            configPath: resolvedPath,
            error: `Config file ${resolvedPath} must contain a JSON object.`,
          };
        }
        existing = parsed;
      }
    } catch (err) {
      return {
        ok: false,
        configPath: resolvedPath,
        error: `Existing config file ${resolvedPath} is not valid JSON (${err.message}). Fix it manually before running set.`,
      };
    }
  }

  const applied = applyConfigSetting(existing, key, value, { unset });
  if (!applied.ok) {
    return { ...applied, configPath: resolvedPath };
  }

  if (!dryRun) {
    try {
      writeJsonAtomic(resolvedPath, applied.config);
    } catch (err) {
      return {
        ok: false,
        configPath: resolvedPath,
        error: `Failed to write ${resolvedPath}: ${err.message}`,
      };
    }
  }

  return {
    ok: true,
    configPath: resolvedPath,
    keyPath: applied.keyPath,
    value: applied.value,
    unset: applied.unset,
    config: applied.config,
    dryRun,
  };
}
