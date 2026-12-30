import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeColorLevel } from "./ansi.js";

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
  barWidth: 10,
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
      ["gauge", "square", "parallelogram", "line", "capsule", "block", "shade", "dot"].includes(
        fileCfg.barStyle.trim().toLowerCase()
      )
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
    ["gauge", "square", "parallelogram", "line", "capsule", "block", "shade", "dot"].includes(
      env.AGY_SOLBAR_BAR_STYLE.trim().toLowerCase()
    )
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
