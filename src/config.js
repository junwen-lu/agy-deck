import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeColorLevel } from "./ansi.js";
import { expandHome, readJsonObject, writeJsonAtomic } from "./fs-utils.js";
import { listThemeNames, normalizeThemeName } from "./theme.js";

export { expandHome };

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
  hookMode: "auto", // "auto" | "inline" | "inject" | "passthrough"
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

function parseEnum(value, allowed) {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return allowed.includes(v) ? v : null;
}

function parseIntInRange(value, min, max) {
  let n;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return null;
    n = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) return null;
    n = Number(trimmed);
    if (!Number.isSafeInteger(n)) return null;
  } else {
    return null;
  }
  if (n < min || n > max) return null;
  return n;
}

function parseFloatInRange(value, min, max) {
  let n;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return null;
    n = Number(trimmed);
  } else {
    return null;
  }
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

function parseColorLevel(value) {
  if (value === 256) return "256";
  if (typeof value !== "string") return null;
  return normalizeColorLevel(value);
}

function boolSpec(key, env, aliases) {
  return {
    type: "bool",
    env,
    aliases,
    parse: parseBool,
    formatError: (raw) => `Invalid value "${raw}" for ${key}. Expected true|false|1|0.`,
  };
}

function enumSpec(key, env, aliases, values, expectedDesc = null) {
  const desc = expectedDesc || values.join(", ");
  return {
    type: "enum",
    env,
    aliases,
    values,
    parse: (raw) => parseEnum(raw, values),
    formatError: (raw) => `Invalid ${key} "${raw}". Expected ${desc}.`,
  };
}

function intSpec(key, env, aliases, min, max) {
  return {
    type: "int",
    env,
    aliases,
    min,
    max,
    parse: (raw) => parseIntInRange(raw, min, max),
    formatError: (raw) => `Invalid ${key} "${raw}". Expected integer ${min}–${max}.`,
  };
}

function floatSpec(key, env, aliases, min, max) {
  return {
    type: "float",
    env,
    aliases,
    min,
    max,
    parse: (raw) => parseFloatInRange(raw, min, max),
    formatError: (raw) => `Invalid ${key} "${raw}". Expected ${min}–${max}.`,
  };
}

function readEnvVar(env, primary, legacy = null) {
  if (!env || typeof env !== "object") return undefined;
  if (env[primary] !== undefined) return env[primary];
  if (legacy && env[legacy] !== undefined) return env[legacy];
  return undefined;
}

/**
 * Single declarative schema table for all validated configuration keys.
 * Shared by loadConfig (config file + AGY_DECK_* / legacy AGY_SOLBAR_* env) and applyConfigSetting (set/unset CLI)
 * so ranges, enums, aliases, and boolean rules never drift.
 */
export const CONFIG_SCHEMA = {
  theme: {
    type: "theme",
    env: "AGY_DECK_THEME",
    aliases: ["theme"],
    parse: (raw) => (typeof raw === "string" ? normalizeThemeName(raw) : null),
    formatError: (raw) =>
      `Unknown theme "${raw}". Available themes: ${listThemeNames().join(", ")}.`,
  },
  lang: enumSpec("lang", "AGY_DECK_LANG", ["lang", "language"], ["zh", "en"], "zh or en"),
  barStyle: {
    type: "enum",
    env: "AGY_DECK_BAR_STYLE",
    aliases: ["barstyle", "bar-style", "bar_style", "style"],
    values: VALID_BAR_STYLES,
    parse: (raw) => parseEnum(raw, VALID_BAR_STYLES),
    formatError: (raw) =>
      `Invalid barStyle "${raw}". Valid styles: ${VALID_BAR_STYLES.join(", ")}.`,
  },
  barWidth: intSpec(
    "barWidth",
    "AGY_DECK_BAR_WIDTH",
    ["barwidth", "bar-width", "bar_width"],
    3,
    20
  ),
  colorLevel: {
    type: "enum",
    env: "AGY_DECK_COLOR_LEVEL",
    aliases: ["colorlevel", "color-level", "color_level"],
    values: ["auto", "truecolor", "256", "none"],
    parse: parseColorLevel,
    formatError: (raw) =>
      `Invalid colorLevel "${raw}". Expected auto, truecolor, 256, or none.`,
  },
  ascii: boolSpec("ascii", "AGY_DECK_ASCII", ["ascii"]),
  compact: boolSpec("compact", "AGY_DECK_COMPACT", ["compact"]),
  noColor: boolSpec("noColor", "AGY_DECK_NO_COLOR", ["nocolor", "no-color", "no_color"]),
  quotaMode: enumSpec(
    "quotaMode",
    "AGY_DECK_QUOTA_MODE",
    ["quotamode", "quota-mode", "quota_mode"],
    ["dynamic", "active", "all"],
    "dynamic, active, or all"
  ),
  alwaysShow5hReset: boolSpec(
    "alwaysShow5hReset",
    "AGY_DECK_ALWAYS_SHOW_5H_RESET",
    ["alwaysshow5hreset", "always-show-5h-reset", "always_show_5h_reset"]
  ),
  stableHeight: boolSpec(
    "stableHeight",
    "AGY_DECK_STABLE_HEIGHT",
    ["stableheight", "stable-height", "stable_height"]
  ),
  warnPct: floatSpec(
    "warnPct",
    "AGY_DECK_WARN_PCT",
    ["warnpct", "warn-pct", "warn_pct"],
    1,
    99
  ),
  critPct: floatSpec(
    "critPct",
    "AGY_DECK_CRIT_PCT",
    ["critpct", "crit-pct", "crit_pct"],
    1,
    100
  ),
  contextWarnPct: floatSpec(
    "contextWarnPct",
    "AGY_DECK_CONTEXT_WARN_PCT",
    ["contextwarnpct", "context-warn-pct", "context_warn_pct"],
    1,
    99
  ),
  contextCritPct: floatSpec(
    "contextCritPct",
    "AGY_DECK_CONTEXT_CRIT_PCT",
    ["contextcritpct", "context-crit-pct", "context_crit_pct"],
    1,
    100
  ),
  autoCompactRatio: floatSpec(
    "autoCompactRatio",
    "AGY_DECK_AUTO_COMPACT_RATIO",
    ["autocompactratio", "auto-compact-ratio", "auto_compact_ratio"],
    0.3,
    0.99
  ),
  cacheTtlSeconds: intSpec(
    "cacheTtlSeconds",
    "AGY_DECK_CACHE_TTL_SECONDS",
    ["cachettlseconds", "cache-ttl-seconds", "cache_ttl_seconds"],
    30,
    86400
  ),
  cacheTtlMode: enumSpec(
    "cacheTtlMode",
    "AGY_DECK_CACHE_TTL_MODE",
    ["cachettlmode", "cache-ttl-mode", "cache_ttl_mode"],
    ["clock", "countdown"],
    "clock or countdown"
  ),
  hookMode: enumSpec(
    "hookMode",
    "AGY_DECK_HOOK_MODE",
    ["hookmode", "hook-mode", "hook_mode"],
    ["auto", "inline", "inject", "passthrough"],
    "auto, inline, inject, or passthrough"
  ),
};

const TOP_LEVEL_KEY_MAP = Object.create(null);
for (const [canonicalKey, spec] of Object.entries(CONFIG_SCHEMA)) {
  if (spec.env && spec.env.startsWith("AGY_DECK_")) {
    spec.legacyEnv = spec.env.replace(/^AGY_DECK_/, "AGY_SOLBAR_");
  }
  TOP_LEVEL_KEY_MAP[canonicalKey.toLowerCase()] = canonicalKey;
  if (Array.isArray(spec.aliases)) {
    for (const alias of spec.aliases) {
      TOP_LEVEL_KEY_MAP[alias.toLowerCase()] = canonicalKey;
    }
  }
}

function getLegacyConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME
    ? expandHome(env.XDG_CONFIG_HOME)
    : path.join(os.homedir(), ".config");
  return path.join(base, "agy-solbar", "config.json");
}

export function getDefaultConfigPath(env = process.env) {
  const envOverride = env.AGY_DECK_CONFIG || env.AGY_SOLBAR_CONFIG;
  if (envOverride) {
    return expandHome(envOverride);
  }
  const base = env.XDG_CONFIG_HOME
    ? expandHome(env.XDG_CONFIG_HOME)
    : path.join(os.homedir(), ".config");
  return path.join(base, "agy-deck", "config.json");
}

export function loadConfig({ env = process.env, configPath = null, overrides = null } = {}) {
  let resolvedPath = configPath ? expandHome(configPath) : getDefaultConfigPath(env);
  let fileResult = readJsonObject(resolvedPath);
  if (!configPath && !env.AGY_DECK_CONFIG && !env.AGY_SOLBAR_CONFIG && !fileResult.exists) {
    const legacyPath = getLegacyConfigPath(env);
    const legacyResult = readJsonObject(legacyPath);
    if (legacyResult.exists) {
      resolvedPath = legacyPath;
      fileResult = legacyResult;
    }
  }
  const fileCfg = fileResult.exists && !fileResult.error ? fileResult.data : null;

  const cfg = {
    ...DEFAULT_CONFIG,
    fields: { ...DEFAULT_FIELDS },
    configPath: resolvedPath,
    configLoaded: Boolean(fileCfg),
  };

  if (fileCfg) {
    for (const [key, spec] of Object.entries(CONFIG_SCHEMA)) {
      if (Object.hasOwn(fileCfg, key)) {
        const parsed = spec.parse(fileCfg[key]);
        if (parsed !== null) cfg[key] = parsed;
      }
    }
    if (typeof fileCfg.barFilled === "string" && fileCfg.barFilled.length > 0) {
      cfg.barFilled = fileCfg.barFilled;
    }
    if (typeof fileCfg.barEmpty === "string" && fileCfg.barEmpty.length > 0) {
      cfg.barEmpty = fileCfg.barEmpty;
    }
    if (typeof fileCfg.separator === "string") cfg.separator = fileCfg.separator;
    if (typeof fileCfg.quotaGap === "string") cfg.quotaGap = fileCfg.quotaGap;
    if (fileCfg.colors && typeof fileCfg.colors === "object" && !Array.isArray(fileCfg.colors)) {
      cfg.colors = { ...fileCfg.colors };
    }
    if (fileCfg.pricing && typeof fileCfg.pricing === "object" && !Array.isArray(fileCfg.pricing)) {
      cfg.pricing = { ...fileCfg.pricing };
    }
    if (fileCfg.fields && typeof fileCfg.fields === "object" && !Array.isArray(fileCfg.fields)) {
      for (const [k, v] of Object.entries(fileCfg.fields)) {
        if (Object.hasOwn(cfg.fields, k)) {
          const parsedBool = parseBool(v);
          if (parsedBool !== null) {
            cfg.fields[k] = parsedBool;
          }
        }
      }
    }
  }

  // Environment variable overrides (validated through CONFIG_SCHEMA; AGY_DECK_* preferred, AGY_SOLBAR_* fallback)
  for (const [key, spec] of Object.entries(CONFIG_SCHEMA)) {
    const rawEnv = spec.env ? readEnvVar(env, spec.env, spec.legacyEnv) : undefined;
    if (rawEnv !== undefined) {
      const parsed = spec.parse(rawEnv);
      if (parsed !== null) cfg[key] = parsed;
    }
  }

  const envWorkspace = parseBool(
    readEnvVar(env, "AGY_DECK_SHOW_WORKSPACE", "AGY_SOLBAR_SHOW_WORKSPACE")
  );
  if (envWorkspace !== null) cfg.fields.workspace = envWorkspace;

  const envAgentStatus = parseBool(
    readEnvVar(env, "AGY_DECK_SHOW_AGENT_STATUS", "AGY_SOLBAR_SHOW_AGENT_STATUS")
  );
  if (envAgentStatus !== null) cfg.fields.agentStatus = envAgentStatus;

  if (
    parseBool(readEnvVar(env, "AGY_DECK_NO_COLOR", "AGY_SOLBAR_NO_COLOR")) === null &&
    env.NO_COLOR !== undefined &&
    env.NO_COLOR !== ""
  ) {
    cfg.noColor = true;
  }

  const envHide = readEnvVar(env, "AGY_DECK_HIDE", "AGY_SOLBAR_HIDE");
  if (typeof envHide === "string" && envHide.trim()) {
    for (const token of envHide.split(",")) {
      const normalized = token.trim().toLowerCase();
      const key = Object.hasOwn(HIDE_ALIAS_MAP, normalized)
        ? HIDE_ALIAS_MAP[normalized]
        : token.trim();
      if (Object.hasOwn(cfg.fields, key)) {
        cfg.fields[key] = false;
      }
    }
  }

  const envShow = readEnvVar(env, "AGY_DECK_SHOW", "AGY_SOLBAR_SHOW");
  if (typeof envShow === "string" && envShow.trim()) {
    for (const token of envShow.split(",")) {
      const normalized = token.trim().toLowerCase();
      const key = Object.hasOwn(HIDE_ALIAS_MAP, normalized)
        ? HIDE_ALIAS_MAP[normalized]
        : token.trim();
      if (Object.hasOwn(cfg.fields, key)) {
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

function resolveFieldKey(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return null;
  if (Object.hasOwn(DEFAULT_FIELDS, trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const normalizedSnake = lower.replace(/-/g, "_");
  if (Object.hasOwn(HIDE_ALIAS_MAP, normalizedSnake)) return HIDE_ALIAS_MAP[normalizedSnake];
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
          ...(baseConfig.fields &&
          typeof baseConfig.fields === "object" &&
          !Array.isArray(baseConfig.fields)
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
      if (next.fields && Object.hasOwn(next.fields, targetField)) {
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
    if (!next.fields || typeof next.fields !== "object" || Array.isArray(next.fields)) {
      next.fields = {};
    }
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
      error: `Unknown setting "${keyStr}". Try: theme, lang, bar-style, bar-width, color-level, ascii, compact, quota-mode, cache-ttl-mode, cache-ttl-seconds, hook-mode, or fields.<name>.`,
    };
  }

  if (unset) {
    delete next[canonicalKey];
    return { ok: true, config: next, keyPath: canonicalKey, unset: true };
  }

  if (
    rawValue === undefined ||
    rawValue === null ||
    (typeof rawValue === "string" && rawValue.trim() === "")
  ) {
    return { ok: false, error: `Missing value for "${canonicalKey}".` };
  }

  const spec = CONFIG_SCHEMA[canonicalKey];
  const parsed = spec.parse(rawValue);
  if (parsed === null) {
    return { ok: false, error: spec.formatError(rawValue) };
  }

  next[canonicalKey] = parsed;
  return { ok: true, config: next, keyPath: canonicalKey, value: parsed, unset: false };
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

  let current = readJsonObject(resolvedPath);
  if (current.error) {
    return {
      ok: false,
      configPath: resolvedPath,
      error: `${current.error}. Fix it manually before running set.`,
    };
  }
  if (!current.exists && !configPath && !env.AGY_DECK_CONFIG && !env.AGY_SOLBAR_CONFIG) {
    const legacy = readJsonObject(getLegacyConfigPath(env));
    if (legacy.exists && !legacy.error) {
      current = legacy;
    }
  }

  const applied = applyConfigSetting(current.data, key, value, { unset });
  if (!applied.ok) {
    return { ...applied, configPath: resolvedPath };
  }

  if (!dryRun) {
    try {
      writeJsonAtomic(resolvedPath, applied.config, { pretty: true });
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
