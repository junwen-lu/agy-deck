import { estimateBurnEtaSeconds, recordQuotaSample } from "./state.js";

const FIVE_HOURS_SEC = 5 * 3600;
const SEVEN_DAYS_SEC = 7 * 24 * 3600;
const ONE_DAY_SEC = 24 * 3600;

export function clampPct(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, value));
}

export function inferBucketMeta(id) {
  const lower = String(id || "").toLowerCase();

  let window = "weekly";
  let windowSeconds = SEVEN_DAYS_SEC;
  if (lower.includes("5h") || lower.includes("five-hour") || lower.includes("five_hour")) {
    window = "5h";
    windowSeconds = FIVE_HOURS_SEC;
  } else if (lower.includes("daily") || lower.includes("24h") || lower.includes("1d")) {
    window = "daily";
    windowSeconds = ONE_DAY_SEC;
  }

  let group = "other";
  if (lower.startsWith("gemini")) {
    group = "gemini";
  } else if (
    lower.startsWith("3p") ||
    lower.includes("claude") ||
    lower.includes("anthropic") ||
    lower.includes("gpt") ||
    lower.includes("openai")
  ) {
    group = "3p";
  } else {
    const prefix = lower.split(/[-_]/)[0];
    if (prefix) group = prefix;
  }

  return { group, window, windowSeconds };
}

export function detectActiveQuotaGroup(modelObj) {
  if (!modelObj) return "gemini";
  if (typeof modelObj === "object" && typeof modelObj.quota_bucket === "string") {
    return inferBucketMeta(modelObj.quota_bucket).group;
  }
  const text =
    typeof modelObj === "string"
      ? modelObj
      : `${modelObj.id || ""} ${modelObj.display_name || ""}`;
  if (/claude|opus|sonnet|haiku|gpt|codex|\bo[134]\b/i.test(text)) {
    return "3p";
  }
  return "gemini";
}

function parseSingleBucket(id, raw, nowMs) {
  if (!raw || typeof raw !== "object" || raw.disabled) return null;

  let remainingPct = null;
  let usedPct = null;

  if (typeof raw.remaining_fraction === "number" && Number.isFinite(raw.remaining_fraction)) {
    remainingPct = clampPct(raw.remaining_fraction * 100);
    usedPct = clampPct(100 - remainingPct);
  } else if (typeof raw.remaining_pct === "number" && Number.isFinite(raw.remaining_pct)) {
    remainingPct = clampPct(raw.remaining_pct);
    usedPct = clampPct(100 - remainingPct);
  } else if (typeof raw.used_percentage === "number" && Number.isFinite(raw.used_percentage)) {
    usedPct = clampPct(raw.used_percentage);
    remainingPct = clampPct(100 - usedPct);
  } else if (typeof raw.used_pct === "number" && Number.isFinite(raw.used_pct)) {
    usedPct = clampPct(raw.used_pct);
    remainingPct = clampPct(100 - usedPct);
  }

  if (usedPct === null || remainingPct === null) return null;

  let resetSeconds = null;
  if (typeof raw.reset_in_seconds === "number" && Number.isFinite(raw.reset_in_seconds)) {
    resetSeconds = Math.max(0, Math.round(raw.reset_in_seconds));
  } else if (typeof raw.reset_time === "string") {
    const targetMs = Date.parse(raw.reset_time);
    if (Number.isFinite(targetMs)) {
      resetSeconds = Math.max(0, Math.round((targetMs - nowMs) / 1000));
    }
  }

  const meta = inferBucketMeta(id);
  const expectedPct =
    resetSeconds !== null && meta.windowSeconds > 0
      ? clampPct(((meta.windowSeconds - resetSeconds) / meta.windowSeconds) * 100)
      : null;
  const explicitEta =
    typeof raw.burn_eta_seconds === "number" &&
    Number.isFinite(raw.burn_eta_seconds) &&
    raw.burn_eta_seconds >= 0
      ? Math.round(raw.burn_eta_seconds)
      : null;

  return {
    id,
    group: meta.group,
    window: meta.window,
    windowSeconds: meta.windowSeconds,
    usedPct,
    remainingPct,
    expectedPct,
    resetSeconds,
    resetTime: typeof raw.reset_time === "string" ? raw.reset_time : null,
    explicitBurnEtaSeconds: explicitEta,
    burnEtaSeconds: null,
    label: typeof raw.label === "string" ? raw.label : null,
  };
}

function resolveGroupPrefix(group, { isPrimaryGroup = false, activeProvider = null } = {}) {
  if (group === "gemini") return "Gemini";
  if (group === "3p") {
    if (isPrimaryGroup && activeProvider === "openai") return "GPT";
    return "Claude";
  }
  return group.charAt(0).toUpperCase() + group.slice(1);
}

function defaultLabelForBucket(
  bucket,
  { isPrimaryGroup, lang, prefixPrimary = true, activeProvider = null }
) {
  if (bucket.label) return bucket.label;
  const isEn = lang === "en";

  if (isPrimaryGroup && !prefixPrimary) {
    if (bucket.window === "5h") return isEn ? "5h" : "5小时额度";
    if (bucket.window === "daily") return isEn ? "Daily" : "今日额度";
    return isEn ? "Weekly" : "本周额度";
  }

  const groupPrefix = resolveGroupPrefix(bucket.group, { isPrimaryGroup, activeProvider });

  if (bucket.window === "5h") return isEn ? `${groupPrefix} 5h` : `${groupPrefix} 5小时`;
  if (bucket.window === "daily") return isEn ? `${groupPrefix} daily` : `${groupPrefix} 今日`;
  return isEn ? `${groupPrefix} weekly` : `${groupPrefix} 本周`;
}

/**
 * Parse, sample, compute burn-rate ETA, and select which quota buckets to display.
 */
export function resolveQuotas(
  rawQuota,
  {
    activeGroup = "gemini",
    activeProvider = null,
    quotaMode = "dynamic",
    prefixPrimary = true,
    lang = "zh",
    state = null,
    nowMs = Date.now(),
  } = {}
) {
  if (!rawQuota || typeof rawQuota !== "object") {
    return { buckets: [], allBuckets: [], dirty: false };
  }

  const allBuckets = [];
  let dirty = false;

  for (const [id, raw] of Object.entries(rawQuota)) {
    const parsed = parseSingleBucket(id, raw, nowMs);
    if (!parsed) continue;

    let samples = [];
    if (state) {
      const rec = recordQuotaSample(state, parsed, nowMs);
      samples = rec.samples;
      if (rec.dirty) dirty = true;
    }

    if (parsed.explicitBurnEtaSeconds !== null) {
      // Honor explicit ETA (demo/tests), still ensuring it is before reset when reset is known
      parsed.burnEtaSeconds =
        parsed.resetSeconds === null || parsed.explicitBurnEtaSeconds < parsed.resetSeconds
          ? parsed.explicitBurnEtaSeconds
          : null;
    } else {
      parsed.burnEtaSeconds = estimateBurnEtaSeconds(parsed, samples, nowMs);
    }

    allBuckets.push(parsed);
  }

  if (allBuckets.length === 0) {
    return { buckets: [], allBuckets: [], dirty };
  }

  // Determine effective primary group (fallback if activeGroup has no buckets in payload)
  const hasActiveGroup = allBuckets.some((b) => b.group === activeGroup);
  const primaryGroup = hasActiveGroup ? activeGroup : allBuckets[0].group;

  const primaryFiveHour = allBuckets.find((b) => b.group === primaryGroup && b.window === "5h");
  const primaryWeekly = allBuckets.find((b) => b.group === primaryGroup && b.window === "weekly");
  const primaryOthers = allBuckets.filter(
    (b) => b.group === primaryGroup && b !== primaryFiveHour && b !== primaryWeekly
  );

  const selected = [];
  if (primaryFiveHour) {
    selected.push({
      ...primaryFiveHour,
      isPrimaryGroup: true,
      displayLabel: defaultLabelForBucket(primaryFiveHour, {
        isPrimaryGroup: true,
        lang,
        prefixPrimary,
        activeProvider,
      }),
    });
  }
  if (primaryWeekly) {
    selected.push({
      ...primaryWeekly,
      isPrimaryGroup: true,
      displayLabel: defaultLabelForBucket(primaryWeekly, {
        isPrimaryGroup: true,
        lang,
        prefixPrimary,
        activeProvider,
      }),
    });
  }
  for (const extra of primaryOthers) {
    selected.push({
      ...extra,
      isPrimaryGroup: true,
      displayLabel: defaultLabelForBucket(extra, {
        isPrimaryGroup: true,
        lang,
        prefixPrimary,
        activeProvider,
      }),
    });
  }

  if (quotaMode !== "active") {
    const secondaryAll = allBuckets.filter((b) => b.group !== primaryGroup);
    const secondaryWeekly = secondaryAll.filter((b) => b.window === "weekly");
    const secondaryCandidates =
      quotaMode === "all"
        ? secondaryAll
        : secondaryWeekly.length > 0
          ? secondaryWeekly
          : secondaryAll;

    for (const sec of secondaryCandidates) {
      const shouldInclude =
        quotaMode === "all" || sec.usedPct >= 0.5 || sec.burnEtaSeconds !== null;
      if (!shouldInclude) continue;
      selected.push({
        ...sec,
        isPrimaryGroup: false,
        displayLabel: defaultLabelForBucket(sec, {
          isPrimaryGroup: false,
          lang,
          prefixPrimary,
          activeProvider,
        }),
      });
    }
  }

  return { buckets: selected, allBuckets, dirty };
}
