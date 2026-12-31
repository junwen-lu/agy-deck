// Estimated API list prices in USD per 1,000,000 tokens.
// Subscription plans (Pro/Ultra/Team) draw from quota pools rather than direct billing,
// so these values represent equivalent pay-as-you-go API spend and can be overridden in config.json.

export const DEFAULT_PRICING = {
  "gemini-neon": { input: 3.0, cacheRead: 0.15, cacheWrite: 3.0, output: 15.0 },
  "gemini-carbon": { input: 4.0, cacheRead: 0.2, cacheWrite: 4.0, output: 20.0 },
  "gemini-helium": { input: 1.5, cacheRead: 0.075, cacheWrite: 1.5, output: 7.5 },
  "gemini-hydrogen": { input: 1.5, cacheRead: 0.075, cacheWrite: 1.5, output: 7.5 },
  "gemini-argon": { input: 4.0, cacheRead: 0.2, cacheWrite: 4.0, output: 20.0 },
  "gemini-pro": { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10.0 },
  "gemini-flash": { input: 0.3, cacheRead: 0.03, cacheWrite: 0.3, output: 2.5 },
  "claude-opus": { input: 4.0, cacheRead: 0.2, cacheWrite: 5.0, output: 20.0 },
  "claude-sonnet": { input: 2.0, cacheRead: 0.1, cacheWrite: 2.5, output: 10.0 },
  "claude-haiku": { input: 1.0, cacheRead: 0.1, cacheWrite: 1.25, output: 5.0 },
  "gpt-5": { input: 2.5, cacheRead: 0.25, cacheWrite: 2.5, output: 15.0 },
  default: { input: 3.0, cacheRead: 0.15, cacheWrite: 3.0, output: 15.0 },
};

function normalizeRateEntry(entry, fallback) {
  if (!entry || typeof entry !== "object") return fallback;
  const input =
    typeof entry.input === "number" && Number.isFinite(entry.input) && entry.input >= 0
      ? entry.input
      : fallback.input;
  const output =
    typeof entry.output === "number" && Number.isFinite(entry.output) && entry.output >= 0
      ? entry.output
      : fallback.output;
  const cacheRead =
    typeof entry.cacheRead === "number" && Number.isFinite(entry.cacheRead) && entry.cacheRead >= 0
      ? entry.cacheRead
      : fallback.cacheRead;
  const cacheWrite =
    typeof entry.cacheWrite === "number" &&
    Number.isFinite(entry.cacheWrite) &&
    entry.cacheWrite >= 0
      ? entry.cacheWrite
      : input;
  return { input, cacheRead, cacheWrite, output };
}

export function resolveModelPricingKey(modelName) {
  const lower = String(modelName || "").toLowerCase();
  if (!lower) return "default";
  if (lower.includes("opus")) return "claude-opus";
  if (lower.includes("sonnet")) return "claude-sonnet";
  if (lower.includes("haiku")) return "claude-haiku";
  if (lower.includes("claude")) return "claude-sonnet";
  if (lower.includes("carbon")) return "gemini-carbon";
  if (lower.includes("neon")) return "gemini-neon";
  if (lower.includes("helium")) return "gemini-helium";
  if (lower.includes("hydrogen")) return "gemini-hydrogen";
  if (lower.includes("argon")) return "gemini-argon";
  if (lower.includes("gemini") && (lower.includes("flash") || lower.includes("lite"))) {
    return "gemini-flash";
  }
  if (lower.includes("gemini") && lower.includes("pro")) return "gemini-pro";
  if (lower.includes("gemini")) return "gemini-neon";
  if (/\bgpt\b|gpt-|codex|\bo[134]\b|openai/.test(lower)) return "gpt-5";
  return "default";
}

export function resolveModelPricing(modelName, customPricing = null) {
  const familyKey = resolveModelPricingKey(modelName);
  const baseDefault = Object.hasOwn(DEFAULT_PRICING, familyKey)
    ? DEFAULT_PRICING[familyKey]
    : DEFAULT_PRICING.default;

  if (!customPricing || typeof customPricing !== "object") {
    return baseDefault;
  }

  const rawKey = typeof modelName === "string" ? modelName.trim() : "";
  const lowerKey = rawKey.toLowerCase();

  // Check exact match (case-sensitive then lowercase), family key, then custom default (only for unknown models)
  if (rawKey && Object.hasOwn(customPricing, rawKey) && customPricing[rawKey]) {
    return normalizeRateEntry(customPricing[rawKey], baseDefault);
  }
  for (const [k, v] of Object.entries(customPricing)) {
    if (k.toLowerCase() === lowerKey && lowerKey) {
      return normalizeRateEntry(v, baseDefault);
    }
  }
  if (familyKey !== "default" && Object.hasOwn(customPricing, familyKey) && customPricing[familyKey]) {
    return normalizeRateEntry(customPricing[familyKey], baseDefault);
  }
  if (familyKey === "default" && Object.hasOwn(customPricing, "default") && customPricing.default) {
    return normalizeRateEntry(customPricing.default, DEFAULT_PRICING.default);
  }

  return baseDefault;
}

export function computeUsageCostDetails(byModel, { customPricing = null, fallbackModel = null } = {}) {
  if (!byModel || typeof byModel !== "object") {
    return { totalUsd: null, uncachedUsd: null, cacheSavedUsd: null };
  }
  let totalUsd = 0;
  let uncachedUsd = 0;
  let hasAnyTokens = false;

  for (const [modelKey, counts] of Object.entries(byModel)) {
    if (!counts || typeof counts !== "object") continue;
    const input = Math.max(0, Number(counts.inputTokens) || 0);
    const cacheRead = Math.max(0, Number(counts.cacheReadTokens) || 0);
    const cacheCreate = Math.max(0, Number(counts.cacheCreateTokens) || 0);
    const output = Math.max(0, Number(counts.outputTokens) || 0);
    if (input + cacheRead + cacheCreate + output <= 0) continue;

    hasAnyTokens = true;
    const effectiveModel = modelKey && modelKey !== "unknown" ? modelKey : fallbackModel;
    const rates = resolveModelPricing(effectiveModel, customPricing);
    totalUsd +=
      (input * rates.input +
        cacheRead * rates.cacheRead +
        cacheCreate * rates.cacheWrite +
        output * rates.output) /
      1_000_000;
    uncachedUsd +=
      ((input + cacheRead + cacheCreate) * rates.input + output * rates.output) /
      1_000_000;
  }

  if (!hasAnyTokens) {
    return { totalUsd: null, uncachedUsd: null, cacheSavedUsd: null };
  }
  return {
    totalUsd,
    uncachedUsd,
    cacheSavedUsd: Math.max(0, uncachedUsd - totalUsd),
  };
}

export function computeUsageCost(byModel, options = {}) {
  return computeUsageCostDetails(byModel, options).totalUsd;
}

export function formatUsd(usd, { approx = true } = {}) {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return "";
  const prefix = approx ? "~$" : "$";
  if (usd === 0) return `${prefix}0.00`;
  if (usd < 0.01) return `${prefix}${usd.toFixed(3)}`;
  if (usd < 10) return `${prefix}${usd.toFixed(2)}`;
  return `${prefix}${usd.toFixed(1)}`;
}
