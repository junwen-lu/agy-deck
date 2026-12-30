// Pure number, token, duration, clock, cache-TTL, and effort formatters.

export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs >= 999_500 && abs <= 1_050_000) return "1M";
  if (abs >= 1_000_000) {
    return `${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (abs >= 10_000) {
    return `${Math.round(abs / 1000)}k`;
  }
  if (abs >= 1_000) {
    return `${(abs / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(abs));
}

export function formatSignedTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "";
  const sign = n >= 0 ? "+" : "-";
  return `${sign}${formatTokens(Math.abs(n))}`;
}

export function formatQuotaPct(pct) {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "";
  if (pct >= 80 || (pct > 0 && pct < 1)) {
    return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  }
  return `${Math.round(pct)}%`;
}

export function formatTps(tps) {
  if (typeof tps !== "number" || !Number.isFinite(tps) || tps <= 0) return "";
  if (tps >= 10) return String(Math.round(tps));
  return tps.toFixed(1).replace(/\.0$/, "");
}

export function formatDuration(seconds, lang = "zh") {
  return formatCountdown(seconds, lang);
}

export function formatCountdown(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 60) {
    return isEn ? "<1m" : "1分钟";
  }
  if (seconds < 3600) {
    const mins = Math.max(1, Math.round(seconds / 60));
    return isEn ? `${mins}m` : `${mins}分钟`;
  }
  if (seconds < 48 * 3600) {
    if (seconds < 10 * 3600) {
      let hours = Math.floor(seconds / 3600);
      let mins = Math.round((seconds % 3600) / 60);
      if (mins === 60) {
        hours += 1;
        mins = 0;
      }
      if (mins > 0) {
        return isEn ? `${hours}h ${mins}m` : `${hours}小时${mins}分`;
      }
      return isEn ? `${hours}h` : `${hours}小时`;
    }
    const hours = Math.round(seconds / 3600);
    return isEn ? `${hours}h` : `${hours}小时`;
  }

  let days = Math.floor(seconds / 86400);
  let hours = Math.round((seconds % 86400) / 3600);
  if (hours === 24) {
    days += 1;
    hours = 0;
  }
  if (hours > 0) {
    return isEn ? `${days}d ${hours}h` : `${days}天${hours}小时`;
  }
  return isEn ? `${days}d` : `${days}天`;
}

export function formatEtaCountdown(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds >= 3600 && seconds < 48 * 3600) {
    const hours = Math.max(1, Math.round(seconds / 3600));
    return lang === "en" ? `${hours}h` : `${hours}小时`;
  }
  return formatCountdown(seconds, lang);
}

export function formatSessionDuration(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 60) {
    const secs = Math.max(1, Math.round(seconds));
    return isEn ? `${secs}s` : `${secs}秒`;
  }
  const totalMin = Math.floor(seconds / 60);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;

  if (days > 0) {
    if (hours > 0) return isEn ? `${days}d ${hours}h` : `${days}天${hours}小时`;
    return isEn ? `${days}d` : `${days}天`;
  }
  if (hours > 0) {
    if (mins > 0) return isEn ? `${hours}h ${mins}m` : `${hours}小时${mins}分`;
    return isEn ? `${hours}h` : `${hours}小时`;
  }
  return isEn ? `${mins}m` : `${mins}分`;
}

export function formatTurnDuration(seconds, lang = "zh") {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";

  if (seconds < 1) {
    return isEn ? "<1s" : "<1秒";
  }
  if (seconds < 60) {
    return isEn ? `${Math.round(seconds)}s` : `${Math.round(seconds)}秒`;
  }
  if (seconds < 3600) {
    let mins = Math.floor(seconds / 60);
    let secs = Math.round(seconds % 60);
    if (secs === 60) {
      mins += 1;
      secs = 0;
    }
    if (secs > 0) {
      return isEn ? `${mins}m ${secs}s` : `${mins}分${secs}秒`;
    }
    return isEn ? `${mins}m` : `${mins}分`;
  }
  return formatSessionDuration(seconds, lang);
}

export function formatWallClock(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatCacheTtl(
  seconds,
  lang = "zh",
  expiresAtMs = null,
  { mode = "countdown" } = {}
) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const isEn = lang === "en";
  if (seconds === 0) {
    return isEn ? "(expired)" : "(已过期)";
  }
  const clock =
    typeof expiresAtMs === "number" && Number.isFinite(expiresAtMs)
      ? formatWallClock(expiresAtMs)
      : "";

  if (mode === "clock" && clock) {
    return isEn ? `(exp ${clock})` : `(${clock}过期)`;
  }

  const clockSuffix = clock ? `·${clock}` : "";

  if (seconds < 60) {
    const secs = Math.max(1, Math.round(seconds));
    return isEn
      ? clock
        ? `(~${secs}s${clockSuffix})`
        : `(~${secs}s left)`
      : `(约剩${secs}秒${clockSuffix})`;
  }
  if (seconds < 3600) {
    const mins = Math.max(1, Math.round(seconds / 60));
    return isEn
      ? clock
        ? `(~${mins}m${clockSuffix})`
        : `(~${mins}m left)`
      : `(约剩${mins}分${clockSuffix})`;
  }
  const cd = formatCountdown(seconds, lang);
  return isEn
    ? clock
      ? `(~${cd}${clockSuffix})`
      : `(~${cd} left)`
    : `(约剩${cd}${clockSuffix})`;
}

const EFFORT_ZH_MAP = {
  xhigh: "极高",
  max: "最高",
  ultra: "超高",
  high: "高",
  medium: "中",
  med: "中",
  low: "低",
  min: "极低",
  minimal: "极低",
};

export function formatEffortLabel(effort, lang = "zh") {
  if (typeof effort !== "string" || !effort.trim()) return "";
  const trimmed = effort.trim();
  if (lang === "en") return trimmed;
  return EFFORT_ZH_MAP[trimmed.toLowerCase()] || trimmed;
}
