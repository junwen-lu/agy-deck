import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectColorLevel, rgbToAnsi256, stripAnsi, visibleWidth } from "../src/ansi.js";
import { applyConfigSetting, expandHome, loadConfig, writeConfigSetting } from "../src/config.js";
import { renderLiveWatchFrame, resolveCacheTtlStatus } from "../src/live.js";
import { computeUsageCost, formatUsd, resolveModelPricing } from "../src/pricing.js";
import {
  detectYoloMode,
  isAgyYoloArgs,
  parseModelInfo,
  parsePayload,
  samplePayload,
} from "../src/parse.js";
import { detectActiveQuotaGroup, resolveQuotas } from "../src/quota.js";
import {
  formatCacheTtl,
  formatCountdown,
  formatEffortLabel,
  formatQuotaPct,
  formatSessionDuration,
  formatSignedTokens,
  formatTokens,
  formatTps,
  formatTurnDuration,
  formatWallClock,
  renderBar,
  renderStatusline,
} from "../src/render.js";
import {
  applyInitSettings,
  applyUninstallSettings,
  resolveRecommendedCommand,
  runInitCli,
} from "../src/setup.js";
import { estimateBurnEtaSeconds, loadState, recordQuotaSample, saveState } from "../src/state.js";
import { listThemeNames, normalizeThemeName, resolveTheme } from "../src/theme.js";
import { parseTranscriptText, resolveTurnMetrics } from "../src/transcript.js";

function makeTempDir() {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, "agy-deck-test."));
}

test("formatters match concise Chinese and token conventions", () => {
  assert.equal(formatTokens(231000), "231k");
  assert.equal(formatTokens(400000), "400k");
  assert.equal(formatTokens(136000), "136k");
  assert.equal(formatTokens(13000), "13k");
  assert.equal(formatTokens(6500), "6.5k");
  assert.equal(formatTokens(1_048_576), "1M");
  assert.equal(formatSignedTokens(13000), "+13k");
  assert.equal(formatSignedTokens(-85000), "-85k");

  assert.equal(formatQuotaPct(9), "9%");
  assert.equal(formatQuotaPct(73), "73%");
  assert.equal(formatQuotaPct(89.5), "89.5%");
  assert.equal(formatQuotaPct(90.0), "90%");
  assert.equal(formatTps(128.4), "128");
  assert.equal(formatTps(8.46), "8.5");
  assert.equal(formatTps(0), "");

  assert.equal(formatCountdown(24 * 3600), "24小时");
  assert.equal(formatCountdown(2 * 3600 + 56 * 60), "2小时56分");
  assert.equal(formatCountdown((3 * 24 + 21) * 3600), "3天21小时");
  assert.equal(formatSessionDuration(82 * 60), "1小时22分");
  assert.equal(formatTurnDuration(80), "1分20秒");
  assert.equal(formatTurnDuration(45), "45秒");
});

test("renderBar draws 8-cell seamless 3-tone solid bars (green spent, dark-green margin, red over-pace, gray track)", () => {
  const gaugeGlyphs = {
    mode: "gauge",
    filled: "■",
    empty: "□",
    left: "",
    right: "",
    trackBg: "#505658",
  };

  // Truecolor gauge uses pure foreground ■ (zero brackets, zero ANSI bg overflow, zero | splits)
  const pct58 = renderBar(58, 8, "#00c853", "#586e75", gaugeGlyphs, "truecolor");
  assert.equal(stripAnsi(pct58), "■■■■■■■■");
  assert.doesNotMatch(pct58, /48;/);
  assert.match(pct58, /\x1b\[38;2;0;200;83m■■■■■\x1b\[0m\x1b\[38;2;80;86;88m■■■\x1b\[0m/);

  // Colorless fallback uses ■ / ▒ / □ so progress stays readable without ANSI
  assert.equal(renderBar(58, 8, "#00c853", "#586e75", gaugeGlyphs, "none"), "■■■■■□□□");
  assert.equal(renderBar(100, 8, "#ff5555", "#586e75", gaugeGlyphs, "none"), "■■■■■■■■");
  assert.equal(renderBar(0, 8, "#00c853", "#586e75", gaugeGlyphs, "none"), "□□□□□□□□");

  // Under-pace: vivid green spent + dark emerald elapsed margin + neutral charcoal gray future
  const underPace = renderBar(75, 8, "#00c853", "#586e75", gaugeGlyphs, "truecolor", {
    expectedPct: 87.5,
    elapsedColor: "#08663d",
    overColor: "#ff5555",
  });
  assert.equal(stripAnsi(underPace), "■■■■■■■■");
  assert.match(
    underPace,
    /^\x1b\[38;2;0;200;83m■■■■■■\x1b\[0m\x1b\[38;2;8;102;61m■\x1b\[0m\x1b\[38;2;80;86;88m■\x1b\[0m$/
  );

  // Over-pace: vivid green up to elapsed pace + vivid red excess + neutral charcoal gray future
  const overPace = renderBar(74, 8, "#00c853", "#586e75", gaugeGlyphs, "truecolor", {
    expectedPct: 50,
    elapsedColor: "#08663d",
    overColor: "#ff5555",
  });
  assert.equal(stripAnsi(overPace), "■■■■■■■■");
  assert.match(
    overPace,
    /^\x1b\[38;2;0;200;83m■■■■\x1b\[0m\x1b\[38;2;255;85;85m■■\x1b\[0m\x1b\[38;2;80;86;88m■■\x1b\[0m$/
  );

  // Colorless mode with pacing distinguishes spent (■), elapsed margin (▒), and future (□)
  const monoPace = renderBar(13, 8, "#00c853", "#586e75", gaugeGlyphs, "none", {
    expectedPct: 50,
  });
  assert.equal(monoPace, "■▒▒▒□□□□");

  // Alternate shade preset remains available and preserves █/▒/░ texture
  const shadeGlyphs = { mode: "glyph", filled: "█", elapsed: "▒", empty: "░", left: "[", right: "]" };
  const shadeUnder = renderBar(13, 8, "#00c853", "#586e75", shadeGlyphs, "truecolor", {
    expectedPct: 46,
    elapsedColor: "#00c853",
    overColor: "#f5b800",
  });
  assert.equal(stripAnsi(shadeUnder), "[█▒▒▒░░░░]");
});

test("renderStatusline reproduces Solarized Dark layout with dynamic mode row and handles empty payloads", () => {
  const sample = samplePayload("default");
  sample.terminal_width = 140;
  const vm = parsePayload(sample);
  const output = renderStatusline(vm, { env: {} });
  const lines = output.split("\n");
  assert.equal(lines.length, 4);

  const plain0 = stripAnsi(lines[0]);
  const plain1 = stripAnsi(lines[1]);
  const plain2 = stripAnsi(lines[2]);
  const plain3 = stripAnsi(lines[3]);

  assert.equal(plain0, "⏵⏵ auto mode on (shift+tab to cycle) · ↑1.2M ↓25k · 128 tok/s");
  assert.equal(
    plain1,
    "上下文 ■■■■■■■■ 58% · 已用 231k / 400k · 距自动压缩 136k · 上一轮 +13k · ✦ Gemini Neon (极高)"
  );
  assert.equal(
    plain2,
    "Gemini 5小时 ■■■■■■■■ 9%   Gemini 本周 ■■■■■■■■ 73% 约12小时后用完 · 24小时后重置   Claude 本周 ■■■■■■■■ 89.5% 约17小时后用完 · 24小时后重置"
  );
  assert.equal(plain3, "会话 1小时22分 · 22轮对话 · 缓存命中 99% · 上一轮 1分20秒 · ~$1.45");

  // Empty payload must fail open cleanly with a single valid line
  const emptyOut = renderStatusline(parsePayload({}));
  assert.equal(stripAnsi(emptyOut), "Antigravity");
});

test("quota engine detects active group and dynamically adds secondary bucket only when used", () => {
  assert.equal(detectActiveQuotaGroup({ id: "gemini-4-neon-xhigh" }), "gemini");
  assert.equal(detectActiveQuotaGroup({ id: "claude-opus-5-5", display_name: "Opus 5.5" }), "3p");
  assert.equal(detectActiveQuotaGroup({ quota_bucket: "3p-weekly" }), "3p");

  const chillQuota = {
    "gemini-5h": { remaining_fraction: 0.99, reset_in_seconds: 3 * 3600 },
    "gemini-weekly": { remaining_fraction: 0.89, reset_in_seconds: 3 * 86400 },
    "3p-weekly": { remaining_fraction: 1.0 },
  };
  const dynChill = resolveQuotas(chillQuota, { activeGroup: "gemini", quotaMode: "dynamic" });
  assert.deepEqual(
    dynChill.buckets.map((b) => b.id),
    ["gemini-5h", "gemini-weekly"]
  );

  // When 3p-weekly has consumption, dynamic mode appends it as 3rd segment
  const mixedQuota = {
    ...chillQuota,
    "3p-weekly": { remaining_fraction: 0.105, reset_in_seconds: 24 * 3600 },
  };
  const dynMixed = resolveQuotas(mixedQuota, { activeGroup: "gemini", quotaMode: "dynamic" });
  assert.deepEqual(
    dynMixed.buckets.map((b) => [b.id, b.displayLabel]),
    [
      ["gemini-5h", "Gemini 5小时"],
      ["gemini-weekly", "Gemini 本周"],
      ["3p-weekly", "Claude 本周"],
    ]
  );

  // When active model is Claude, 3p becomes primary and used gemini-weekly becomes 3rd segment
  const dyn3p = resolveQuotas(mixedQuota, { activeGroup: "3p", quotaMode: "dynamic" });
  assert.deepEqual(
    dyn3p.buckets.map((b) => [b.id, b.displayLabel]),
    [
      ["3p-weekly", "Claude 本周"],
      ["gemini-weekly", "Gemini 本周"],
    ]
  );

  // OpenAI model uses GPT prefix for primary 3p buckets; prefixPrimary: false restores generic labels
  const dynGpt = resolveQuotas(
    {
      "3p-5h": { remaining_fraction: 0.9, reset_in_seconds: 3600 },
      "3p-weekly": { remaining_fraction: 0.8, reset_in_seconds: 86400 },
    },
    { activeGroup: "3p", activeProvider: "openai", quotaMode: "dynamic" }
  );
  assert.deepEqual(
    dynGpt.buckets.map((b) => [b.id, b.displayLabel]),
    [
      ["3p-5h", "GPT 5小时"],
      ["3p-weekly", "GPT 本周"],
    ]
  );

  const unprefixed = resolveQuotas(mixedQuota, {
    activeGroup: "gemini",
    quotaMode: "dynamic",
    prefixPrimary: false,
  });
  assert.deepEqual(
    unprefixed.buckets.map((b) => [b.id, b.displayLabel]),
    [
      ["gemini-5h", "5小时额度"],
      ["gemini-weekly", "本周额度"],
      ["3p-weekly", "Claude 本周"],
    ]
  );

  // quotaMode: "all" keeps BOTH secondary 5h and weekly buckets even when primary is Gemini
  const fullQuota = {
    ...mixedQuota,
    "3p-5h": { remaining_fraction: 0.85, reset_in_seconds: 10_000 },
  };
  const allBuckets = resolveQuotas(fullQuota, { activeGroup: "gemini", quotaMode: "all" });
  assert.deepEqual(
    allBuckets.buckets.map((b) => b.id),
    ["gemini-5h", "gemini-weekly", "3p-weekly", "3p-5h"]
  );
  // While quotaMode: "dynamic" keeps only secondary weekly when present
  const dynWithBoth3p = resolveQuotas(fullQuota, { activeGroup: "gemini", quotaMode: "dynamic" });
  assert.deepEqual(
    dynWithBoth3p.buckets.map((b) => b.id),
    ["gemini-5h", "gemini-weekly", "3p-weekly"]
  );

  // Active-only mode hides secondary buckets
  const activeOnly = resolveQuotas(mixedQuota, { activeGroup: "gemini", quotaMode: "active" });
  assert.deepEqual(
    activeOnly.buckets.map((b) => b.id),
    ["gemini-5h", "gemini-weekly"]
  );
});

test("burn-rate ETA uses window-average fallback and prefers recent local sample slope", () => {
  const now = Date.parse("2026-12-30T12:00:00Z");

  // Fable/3p weekly: 89.5% used, 24h left out of 168h => elapsed 144h => 144 * 10.5 / 89.5 = 16.89h
  const highBucket = {
    id: "3p-weekly",
    window: "weekly",
    windowSeconds: 7 * 86400,
    usedPct: 89.5,
    remainingPct: 10.5,
    resetSeconds: 24 * 3600,
  };
  const avgEta = estimateBurnEtaSeconds(highBucket, [], now);
  assert.ok(avgEta !== null);
  assert.equal(Math.round(avgEta / 3600), 17);

  // Moderate weekly (73% used, 24h left): window average alone (53h) won't exhaust before reset
  const modBucket = {
    id: "gemini-weekly",
    window: "weekly",
    windowSeconds: 7 * 86400,
    usedPct: 73,
    remainingPct: 27,
    resetSeconds: 24 * 3600,
  };
  assert.equal(estimateBurnEtaSeconds(modBucket, [], now), null);

  // With recent heavy burn samples (+4.5% in 2 hours => 2.25%/h => 27 / 2.25 = 12h < 24h)
  const samples = [
    { ts: now - 2 * 3600 * 1000, usedPct: 68.5 },
    { ts: now - 3600 * 1000, usedPct: 70.8 },
    { ts: now, usedPct: 73.0 },
  ];
  const recentEta = estimateBurnEtaSeconds(modBucket, samples, now);
  assert.ok(recentEta !== null);
  assert.equal(Math.round(recentEta / 3600), 12);
});

test("recordQuotaSample clears history when a quota window resets", () => {
  const state = { version: 1, quotaHistory: {}, conversations: {} };
  const t0 = Date.parse("2026-12-30T10:00:00Z");
  const t1 = t0 + 10 * 60 * 1000;
  const t2 = t1 + 10 * 60 * 1000;

  recordQuotaSample(
    state,
    { id: "gemini-5h", windowSeconds: 5 * 3600, usedPct: 40, resetSeconds: 1800 },
    t0
  );
  recordQuotaSample(
    state,
    { id: "gemini-5h", windowSeconds: 5 * 3600, usedPct: 48, resetSeconds: 1200 },
    t1
  );
  assert.equal(state.quotaHistory["gemini-5h"].length, 2);

  // Quota refreshed down to 2% used
  recordQuotaSample(
    state,
    { id: "gemini-5h", windowSeconds: 5 * 3600, usedPct: 2, resetSeconds: 5 * 3600 },
    t2
  );
  assert.equal(state.quotaHistory["gemini-5h"].length, 1);
  assert.equal(state.quotaHistory["gemini-5h"][0].usedPct, 2);
});

test("parseTranscriptText computes turns, cache hit rate, last-turn delta and duration", () => {
  const lines = [
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-30T04:00:00Z",
    }),
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T04:00:02Z",
      input_tokens: 10000,
      cache_read_tokens: 0,
      output_tokens: 500,
      tool_calls: [{ name: "read_file" }],
    }),
    JSON.stringify({
      step_index: 2,
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-30T04:00:05Z",
      content: "huge tool output ignored by fast prefilter",
    }),
    JSON.stringify({
      step_index: 3,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T04:00:35Z",
      input_tokens: 2000,
      cache_read_tokens: 18000,
      output_tokens: 1000,
    }),
    JSON.stringify({
      step_index: 4,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      status: "DONE",
      created_at: "2026-12-30T04:05:00Z",
    }),
    JSON.stringify({
      step_index: 5,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T04:06:20Z",
      input_tokens: 1000,
      cache_read_tokens: 32000,
      output_tokens: 1000,
    }),
  ].join("\n");

  const parsed = parseTranscriptText(lines);
  assert.equal(parsed.turnCount, 2);
  // Total input = 10k + 20k + 33k = 63k; cache read = 0 + 18k + 32k = 50k => ~79.37%
  assert.ok(Math.abs(parsed.cacheHitPct - (50000 / 63000) * 100) < 0.01);

  const nowMs = Date.parse("2026-12-30T05:22:00Z");
  const idleMetrics = resolveTurnMetrics(parsed, { agentState: "idle", nowMs });
  assert.equal(idleMetrics.sessionDurationSec, 82 * 60);
  assert.equal(idleMetrics.turnCount, 2);
  // Turn 1 ended at 21k (2k+18k+1k), Turn 2 ended at 34k (1k+32k+1k) => delta +13k
  assert.equal(idleMetrics.lastTurnTokenDelta, 13000);
  assert.equal(idleMetrics.lastTurnDurationSec, 80);

  // While Turn 2 is still working, metrics stay pinned to completed Turn 1
  const workingMetrics = resolveTurnMetrics(parsed, { agentState: "working", nowMs });
  assert.equal(workingMetrics.lastTurnTokenDelta, 21000);
  assert.equal(workingMetrics.lastTurnCompacted, false);
  assert.equal(workingMetrics.lastTurnDurationSec, 35);

  // Compaction (CHECKPOINT) computes positive post-compact growth instead of bogus negative delta
  const compactedText = [
    JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-12-30T09:15:40Z" }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T09:16:40Z",
      input_tokens: 8000,
      cache_read_tokens: 499000,
      output_tokens: 5000,
    }),
    JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-12-30T09:17:56Z" }),
    JSON.stringify({
      type: "CHECKPOINT",
      source: "SYSTEM",
      status: "DONE",
      created_at: "2026-12-30T09:17:56Z",
      input_tokens: 8653,
      cache_read_tokens: 507323,
      output_tokens: 5290,
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T09:18:40Z",
      input_tokens: 30000,
      cache_read_tokens: 0,
      output_tokens: 500,
      tool_calls: [{ name: "read_file" }],
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T09:23:02Z",
      input_tokens: 2500,
      cache_read_tokens: 97500,
      output_tokens: 1000,
    }),
  ].join("\n");

  const parsedCompacted = parseTranscriptText(compactedText);
  const compactMetrics = resolveTurnMetrics(parsedCompacted, {
    agentState: "idle",
    nowMs: Date.parse("2026-12-30T09:24:00Z"),
  });
  assert.equal(compactMetrics.lastTurnCompacted, true);
  assert.equal(compactMetrics.lastTurnTokenDelta, 71000);

  // Rendered statusline displays "压缩后 +71k" / "Compacted +71k" instead of "上一轮 -412k"
  const compactVm = parsePayload({
    model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
    context_window: {
      context_window_size: 1_048_576,
      total_input_tokens: 109_000,
      used_percentage: 21.2890625,
    },
    session_stats: {
      last_turn_token_delta: 71_000,
      last_turn_compacted: true,
    },
    terminal_width: 140,
  });
  const compactZhLine = stripAnsi(renderStatusline(compactVm, { env: {} }).split("\n")[1]);
  assert.equal(compactZhLine, "上下文 ■■■■■■■■ 21% · 已用 109k / 512k · 压缩后 +71k · ✦ Gemini Neon (极高)");

  const enCfg = loadConfig({ configPath: "/nonexistent/agy-solbar-test.json", env: {}, overrides: { lang: "en" } });
  const compactEnLine = stripAnsi(renderStatusline(compactVm, { config: enCfg, env: {} }).split("\n")[1]);
  assert.equal(compactEnLine, "Context ■■■■■■■■ 21% · Used 109k / 512k · Compacted +71k · ✦ Gemini Neon (XHigh)");
});

test("parsePayload infers exact auto-compaction ceiling from agy total_input_tokens and caches it for Turn 0", () => {
  // Real agy v1.5.30+ payload: raw window 1,048,576, live total_input_tokens 246,932,
  // used_percentage 48.22890625% => exact 512,000 (500 * 1024) ceiling
  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    const liveVm = parsePayload(
      {
        model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
        context_window: {
          context_window_size: 1_048_576,
          total_input_tokens: 246_932,
          used_percentage: 48.22890625,
          current_usage: {
            input_tokens: 3_142,
            cache_read_input_tokens: 231_485,
            cache_creation_input_tokens: 0,
            output_tokens: 1_614,
          },
        },
      },
      { persistState: true, stateFilePath: statePath }
    );
    assert.equal(liveVm.context.usedTokens, 246_932);
    assert.equal(liveVm.context.compactCeiling, 512_000);
    assert.equal(liveVm.context.displayLimitTokens, 512_000);
    assert.equal(liveVm.context.limitIsCompactCeiling, true);
    assert.equal(liveVm.context.remainingToCompact, 265_068);

    // Below contextWarnPct, omit redundant "距自动压缩" when denominator already equals the auto-compact ceiling
    const renderedLive = stripAnsi(renderStatusline(liveVm, { env: {} }).split("\n")[1]);
    assert.equal(
      renderedLive,
      "上下文 ■■■■■■■■ 48% · 已用 247k / 512k · ✦ Gemini Neon (极高)"
    );

    // Once approaching auto-compaction (>= contextWarnPct), surface "距自动压缩" as an actionable warning
    const warnVm = parsePayload({
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      context_window: {
        context_window_size: 1_048_576,
        total_input_tokens: 419_840,
        used_percentage: 82,
      },
      terminal_width: 140,
    });
    assert.equal(warnVm.context.limitIsCompactCeiling, true);
    assert.equal(
      stripAnsi(renderStatusline(warnVm, { env: {} }).split("\n")[1]),
      "上下文 ■■■■■■■■ 82% · 已用 420k / 512k · 距自动压缩 92k · ✦ Gemini Neon (极高)"
    );

    // Subsequent fresh Turn-0 session for the same model immediately displays / 512k from cache
    const turn0Vm = parsePayload(
      {
        model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
        context_window: {
          context_window_size: 1_048_576,
          total_input_tokens: 0,
          used_percentage: 0,
          current_usage: null,
        },
      },
      { persistState: true, stateFilePath: statePath }
    );
    assert.equal(turn0Vm.context.usedTokens, 0);
    assert.equal(turn0Vm.context.displayLimitTokens, 512_000);
    assert.equal(turn0Vm.context.remainingToCompact, null);
    assert.equal(
      stripAnsi(renderStatusline(turn0Vm, { env: {} }).split("\n")[1]),
      "上下文 ■■■■■■■■ 0% · 已用 0 / 512k · ✦ Gemini Neon (极高)"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Fallback when total_input_tokens is absent: infers from current_usage + aligned used_percentage
  const vm = parsePayload({
    model: { display_name: "Gemini Neon (High)" },
    context_window: {
      context_window_size: 1_000_000,
      used_percentage: 40,
      current_usage: {
        input_tokens: 20_000,
        cache_read_input_tokens: 180_000,
      },
    },
  });
  assert.equal(vm.context.usedTokens, 200_000);
  assert.equal(vm.context.compactCeiling, 500_000);
  assert.equal(vm.context.displayLimitTokens, 500_000);
  assert.equal(vm.context.remainingToCompact, 300_000);

  // AGY_CLI_AUTO_COMPACT_OVERRIDE supports K, M, and % suffixes
  const overrideK = parsePayload(
    {
      model: { display_name: "Gemini Neon (XHigh)" },
      context_window: { context_window_size: 1_048_576, used_percentage: 0 },
    },
    { env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "500K" } }
  );
  assert.equal(overrideK.context.compactCeiling, 500_000);
  assert.equal(overrideK.context.displayLimitTokens, 500_000);

  const overrideM = parsePayload(
    {
      model: { display_name: "Gemini Neon (XHigh)" },
      context_window: { context_window_size: 1_048_576, used_percentage: 0 },
    },
    { env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "0.8M" } }
  );
  assert.equal(overrideM.context.compactCeiling, 800_000);
  assert.equal(overrideM.context.displayLimitTokens, 800_000);
});

test("config file, env overrides, compact mode, themes, and narrow width degradation work cleanly", () => {
  const tmpDir = makeTempDir();
  try {
    const cfgFile = path.join(tmpDir, "config.json");
    fs.writeFileSync(
      cfgFile,
      JSON.stringify({
        theme: "nord",
        fields: { cacheHit: false },
      })
    );

    const cfg = loadConfig({
      configPath: cfgFile,
      env: {
        AGY_SOLBAR_THEME: "tokyo-night",
        AGY_SOLBAR_HIDE: "last_delta,last_duration",
      },
    });
    assert.equal(cfg.theme, "tokyo-night");
    assert.equal(cfg.fields.cacheHit, false);
    assert.equal(cfg.fields.lastDelta, false);
    assert.equal(cfg.fields.lastDuration, false);
    assert.equal(cfg.configLoaded, true);

    const theme = resolveTheme(cfg.theme, cfg.colors, cfg.noColor);
    assert.equal(theme.name, "tokyo-night");

    const sample = samplePayload("default");
    sample.terminal_width = 140;
    const out = stripAnsi(renderStatusline(parsePayload(sample, { config: cfg }), { config: cfg, theme }));
    assert.doesNotMatch(out, /上一轮/);
    assert.doesNotMatch(out, /缓存命中/);

    // Compact CLI override works
    const compactCfg = loadConfig({ configPath: path.join(tmpDir, "missing.json"), env: {}, overrides: { compact: true } });
    assert.equal(compactCfg.fields.compactRemaining, false);
    assert.equal(compactCfg.fields.lastDelta, false);
    assert.equal(compactCfg.fields.cacheHit, false);

    // Narrow width fits every line within terminalWidth
    const narrowSample = samplePayload("default");
    narrowSample.terminal_width = 68;
    const narrowOut = renderStatusline(parsePayload(narrowSample));
    for (const line of narrowOut.split("\n")) {
      assert.ok(visibleWidth(line) <= 68, `Line exceeded 68 cols (${visibleWidth(line)}): ${stripAnsi(line)}`);
    }

    // State persistence round-trip with transcript + state cache
    const transcriptFile = path.join(tmpDir, "transcript.jsonl");
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-12-30T11:00:00Z" }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-30T11:00:42Z",
          input_tokens: 5000,
          cache_read_tokens: 45000,
          output_tokens: 500,
        }),
      ].join("\n")
    );
    const statePath = path.join(tmpDir, "state.json");
    const vmPersisted = parsePayload(
      {
        conversation_id: "conv-1",
        transcript_path: transcriptFile,
        agent_state: "idle",
        model: { display_name: "Gemini Neon (XHigh)" },
        quota: { "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 10000 } },
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T11:30:00Z"),
      }
    );
    assert.equal(vmPersisted.session.turns, 1);
    assert.equal(vmPersisted.session.durationSec, 30 * 60);
    assert.equal(vmPersisted.session.cacheHitPct, 90);
    assert.equal(vmPersisted.session.lastTurnDurationSec, 42);
    assert.ok(fs.existsSync(statePath));
    const saved = loadState(statePath);
    assert.equal(saved.quotaHistory["gemini-5h"].length, 1);
    assert.ok(saveState(statePath, saved));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cold-start fresh session shows 0 / limit usage, stable 3rd row, and distinct tonal hierarchy", () => {
  const fresh = samplePayload("fresh");
  fresh.terminal_width = 140;

  const vm = parsePayload(fresh);
  assert.equal(vm.context.usedTokens, 0);
  assert.equal(vm.context.remainingToCompact, null);

  // Default stableHeight: 4 rows (mode row + 3 metric rows)
  const defaultOut = renderStatusline(vm, { env: {} });
  const lines = defaultOut.split("\n");
  assert.equal(lines.length, 4);
  assert.equal(stripAnsi(lines[0]), "⏵⏵ auto mode on (shift+tab to cycle)");
  assert.equal(stripAnsi(lines[1]), "上下文 ■■■■■■■■ 0% · 已用 0 / 1M · ✦ Gemini Neon (极高)");
  assert.equal(stripAnsi(lines[2]), "Gemini 5小时 ■■■■■■■■ 2%   Gemini 本周 ■■■■■■■■ 11% · 3天21小时后重置");
  assert.match(lines[2], /\x1b\[38;2;8;102;61m■■■■\x1b\[0m/); // dark emerald elapsed margin (#08663d)
  assert.equal(stripAnsi(lines[3]), "新会话 · 0轮对话");

  // Verify 3-tier Solarized Dark color separation (label vs secondary vs text)
  assert.match(lines[1], /\x1b\[38;2;114;135;142m已用 /); // label #72878e
  assert.match(lines[1], /\x1b\[38;2;205;216;212m0\x1b\[0m/); // text #cdd8d4
  assert.match(lines[1], /\x1b\[38;2;143;159;160m \/ 1M\x1b\[0m/); // secondary #8f9fa0
  assert.match(lines[2], /\x1b\[38;2;143;159;160m3天21小时后重置\x1b\[0m/);

  // With model hidden (stack_with_default setup) and English labels
  const stackedCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "model,mode" },
    overrides: { lang: "en" },
  });
  const stackedOut = renderStatusline(parsePayload(fresh, { config: stackedCfg }), {
    config: stackedCfg,
    env: {},
  });
  const enLines = stackedOut.split("\n").map(stripAnsi);
  assert.equal(enLines.length, 3);
  assert.equal(enLines[0], "Context ■■■■■■■■ 0% · Used 0 / 1M");
  assert.equal(enLines[2], "New session · 0 turns");

  // Disabling stableHeight collapses cold-start session row
  const noStableCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_STABLE_HEIGHT: "0", AGY_SOLBAR_HIDE: "mode" },
  });
  assert.equal(noStableCfg.stableHeight, false);
  const twoLineOut = renderStatusline(vm, { config: noStableCfg });
  assert.equal(twoLineOut.split("\n").length, 2);

  // Explicit auto_compact_limit is honored even at 0 used tokens
  const explicitVm = parsePayload({
    ...fresh,
    context_window: {
      ...fresh.context_window,
      auto_compact_limit: 512_000,
    },
  });
  assert.equal(explicitVm.context.remainingToCompact, 512_000);
});

test("YOLO mode detection and Row 1 trailing red badge work across payload, ancestor args, settings, and narrow screens", () => {
  assert.equal(isAgyYoloArgs("agy --dangerously-skip-permissions"), true);
  assert.equal(isAgyYoloArgs("/opt/homebrew/bin/agy --model x --dangerously-skip-permissions"), true);
  assert.equal(isAgyYoloArgs("agy --mode=auto"), false);
  assert.equal(isAgyYoloArgs("/Users/test/agy-solbar/bin/statusline.sh --dangerously-skip-permissions"), false);

  assert.equal(detectYoloMode({ dangerously_skip_permissions: true }, { env: {} }), true);
  assert.equal(detectYoloMode({ tool_permission: "always-proceed" }, { env: {} }), true);
  assert.equal(detectYoloMode({ cycle_mode: "yolo" }, { env: {} }), true);
  assert.equal(
    detectYoloMode({ dangerously_skip_permissions: true }, { env: { AGY_SOLBAR_YOLO: "0" } }),
    false
  );
  assert.equal(detectYoloMode({}, { env: { AGY_SOLBAR_YOLO: "1" } }), true);

  // Runtime detection via ancestor process args (ignores sh wrapper, matches agy)
  assert.equal(
    detectYoloMode(
      {},
      {
        env: {},
        detectRuntimeYolo: true,
        ancestorArgs: [
          "sh -c /opt/agy-solbar/bin/statusline.sh",
          "agy --dangerously-skip-permissions",
        ],
        agySettingsPath: "/nonexistent/settings.json",
      }
    ),
    true
  );

  // Runtime detection via settings.json toolPermission === "always-proceed"
  const tmpDir = makeTempDir();
  try {
    const settingsFile = path.join(tmpDir, "settings.json");
    fs.writeFileSync(settingsFile, JSON.stringify({ toolPermission: "always-proceed" }));
    assert.equal(
      detectYoloMode(
        {},
        {
          env: {},
          detectRuntimeYolo: true,
          ancestorArgs: ["agy --mode=auto"],
          agySettingsPath: settingsFile,
        }
      ),
      true
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Dedicated top line (row 1) dynamically reflects Shift+Tab cycle_mode + YOLO status
  const sample = samplePayload("fresh");
  sample.dangerously_skip_permissions = true;
  sample.terminal_width = 140;
  const defaultCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: {},
  });
  const out = renderStatusline(parsePayload(sample, { config: defaultCfg, env: {} }), {
    config: defaultCfg,
    env: {},
  });
  const outLines = out.split("\n");
  assert.equal(outLines.length, 4);
  assert.equal(stripAnsi(outLines[0]), "⏵⏵ bypass permissions on (shift+tab to cycle)");
  assert.match(outLines[0], /^\x1b\[1;38;2;255;85;85m⏵⏵ bypass permissions on\x1b\[0m/);
  assert.match(outLines[0], /\x1b\[38;2;143;159;160m \(shift\+tab to cycle\)\x1b\[0m$/);
  assert.equal(stripAnsi(outLines[1]), "上下文 ■■■■■■■■ 0% · 已用 0 / 1M · ✦ Gemini Neon (极高)");
  assert.equal(stripAnsi(outLines[2]), "Gemini 5小时 ■■■■■■■■ 2%   Gemini 本周 ■■■■■■■■ 11% · 3天21小时后重置");
  assert.equal(stripAnsi(outLines[3]), "新会话 · 0轮对话");

  // Shift+Tab to plan / default / accept-edits in YOLO session switches top row live
  const yoloPlan = renderStatusline(
    parsePayload({ ...sample, cycle_mode: "plan" }, { config: defaultCfg, env: {} }),
    { config: defaultCfg, env: {} }
  ).split("\n")[0];
  assert.equal(stripAnsi(yoloPlan), "⏸ plan mode on (shift+tab to cycle)");
  assert.match(yoloPlan, /\x1b\[1;38;2;42;161;152m⏸ plan mode on\x1b\[0m/);

  const yoloDefault = stripAnsi(
    renderStatusline(
      parsePayload({ ...sample, cycle_mode: undefined }, { config: defaultCfg, env: {} }),
      { config: defaultCfg }
    ).split("\n")[0]
  );
  assert.equal(yoloDefault, "▸ default mode · bypass (shift+tab to cycle)");

  const yoloAccept = stripAnsi(
    renderStatusline(
      parsePayload({ ...sample, cycle_mode: "accept-edits" }, { config: defaultCfg, env: {} }),
      { config: defaultCfg }
    ).split("\n")[0]
  );
  assert.equal(yoloAccept, "⏵⏵ accept edits on · bypass (shift+tab to cycle)");

  // Non-YOLO Shift+Tab modes render cleanly without bypass tag
  const normalAccept = stripAnsi(
    renderStatusline(
      parsePayload(
        { ...sample, dangerously_skip_permissions: false, cycle_mode: "accept-edits" },
        { config: defaultCfg, env: {} }
      ),
      { config: defaultCfg }
    ).split("\n")[0]
  );
  assert.equal(normalAccept, "⏵⏵ accept edits on (shift+tab to cycle)");

  const normalDefault = stripAnsi(
    renderStatusline(
      parsePayload(
        { ...sample, dangerously_skip_permissions: false, cycle_mode: undefined },
        { config: defaultCfg, env: {} }
      ),
      { config: defaultCfg }
    ).split("\n")[0]
  );
  assert.equal(normalDefault, "▸ default mode (shift+tab to cycle)");

  // YOLO session with session tokens & TPS shows both right after "(shift+tab to cycle)" on the mode row
  const yoloWithTps = samplePayload("default");
  yoloWithTps.dangerously_skip_permissions = true;
  yoloWithTps.terminal_width = 140;
  const yoloWithTpsLines = renderStatusline(parsePayload(yoloWithTps, { config: defaultCfg, env: {} }), {
    config: defaultCfg,
  })
    .split("\n")
    .map(stripAnsi);
  assert.equal(
    yoloWithTpsLines[0],
    "⏵⏵ bypass permissions on (shift+tab to cycle) · ↑1.2M ↓25k · 128 tok/s"
  );
  assert.doesNotMatch(yoloWithTpsLines[3], /tok\/s|↑|↓/);

  // Medium width (52 cols) drops "(shift+tab to cycle)" first while keeping both tokens & TPS
  const bothExtrasSample = samplePayload("default");
  bothExtrasSample.dangerously_skip_permissions = true;
  bothExtrasSample.terminal_width = 52;
  const bothExtrasTop = stripAnsi(
    renderStatusline(parsePayload(bothExtrasSample, { config: defaultCfg, env: {} }), {
      config: defaultCfg,
    }).split("\n")[0]
  );
  assert.equal(bothExtrasTop, "⏵⏵ bypass permissions on · ↑1.2M ↓25k · 128 tok/s");

  // Narrower width (44 cols) drops session tokens next while keeping TPS
  const tpsNarrowSample = samplePayload("default");
  tpsNarrowSample.dangerously_skip_permissions = true;
  tpsNarrowSample.terminal_width = 44;
  const tpsNarrowTop = stripAnsi(
    renderStatusline(parsePayload(tpsNarrowSample, { config: defaultCfg, env: {} }), {
      config: defaultCfg,
    }).split("\n")[0]
  );
  assert.equal(tpsNarrowTop, "⏵⏵ bypass permissions on · 128 tok/s");

  // Narrow width (32 cols) drops "(shift+tab to cycle)" hint, tokens, and TPS on top line
  const medSample = samplePayload("default");
  medSample.dangerously_skip_permissions = true;
  medSample.terminal_width = 32;
  const medTopLine = stripAnsi(
    renderStatusline(parsePayload(medSample, { config: defaultCfg, env: {} }), {
      config: defaultCfg,
    }).split("\n")[0]
  );
  assert.equal(medTopLine, "⏵⏵ bypass permissions on");

  // Very narrow width (22 cols) compacts top line to "⏵⏵ bypass on"
  const narrowSample = samplePayload("default");
  narrowSample.dangerously_skip_permissions = true;
  narrowSample.terminal_width = 22;
  const narrowTopLine = renderStatusline(parsePayload(narrowSample, { config: defaultCfg, env: {} }), {
    config: defaultCfg,
  }).split("\n")[0];
  assert.equal(stripAnsi(narrowTopLine), "⏵⏵ bypass on");
  assert.ok(visibleWidth(narrowTopLine) <= 22);

  // AGY_SOLBAR_HIDE=mode hides the top mode row completely (and falls back tokens & TPS to session row when present)
  const hideModeCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "mode" },
  });
  const hiddenLines = renderStatusline(parsePayload(sample, { config: hideModeCfg, env: {} }), {
    config: hideModeCfg,
    env: {},
  })
    .split("\n")
    .map(stripAnsi);
  assert.equal(hiddenLines.length, 3);
  assert.equal(hiddenLines[0], "上下文 ■■■■■■■■ 0% · 已用 0 / 1M · ✦ Gemini Neon (极高)");

  const hiddenModeWithTpsLines = renderStatusline(
    parsePayload(yoloWithTps, { config: hideModeCfg, env: {} }),
    { config: hideModeCfg }
  )
    .split("\n")
    .map(stripAnsi);
  assert.equal(hiddenModeWithTpsLines.length, 3);
  assert.match(hiddenModeWithTpsLines[2], /↑1\.2M ↓25k · 128 tok\/s · ~\$1\.45$/);

  // AGY_SOLBAR_HIDE=tokens suppresses token counts while keeping mode row & TPS
  const hideTokensCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "tokens" },
  });
  const noTokensTop = stripAnsi(
    renderStatusline(parsePayload(yoloWithTps, { config: hideTokensCfg, env: {} }), {
      config: hideTokensCfg,
    }).split("\n")[0]
  );
  assert.equal(noTokensTop, "⏵⏵ bypass permissions on (shift+tab to cycle) · 128 tok/s");

  // AGY_SOLBAR_HIDE=yolo keeps mode row but suppresses bypass indicator
  const hideYoloCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "yolo" },
  });
  const noYoloTop = stripAnsi(
    renderStatusline(parsePayload(sample, { config: hideYoloCfg, env: {} }), {
      config: hideYoloCfg,
    }).split("\n")[0]
  );
  assert.equal(noYoloTop, "⏵⏵ auto mode on (shift+tab to cycle)");

  // agentStatus does not duplicate cycle_mode on the context row when modeRow is enabled
  const agentCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_SHOW_AGENT_STATUS: "1" },
  });
  const cycleLines = renderStatusline(
    parsePayload(
      { ...sample, dangerously_skip_permissions: undefined, cycle_mode: "plan" },
      { config: agentCfg, env: {} }
    ),
    { config: agentCfg }
  )
    .split("\n")
    .map(stripAnsi);
  assert.equal(cycleLines[0], "⏸ plan mode on (shift+tab to cycle)");
  assert.doesNotMatch(cycleLines[1], /\bplan\b/i);
});

test("cache expiry shows static wall-clock expiry in main statusline and live countdown in cache-ttl and watch", () => {
  const sampleExpMs = Date.parse("2026-12-30T11:06:00Z");
  const expectedClock = formatWallClock(sampleExpMs);

  // Clock mode (default for event-driven main statusline)
  assert.equal(formatCacheTtl(240, "zh", sampleExpMs, { mode: "clock" }), `(${expectedClock}过期)`);
  assert.equal(formatCacheTtl(42, "zh", sampleExpMs, { mode: "clock" }), `(${expectedClock}过期)`);
  assert.equal(formatCacheTtl(0, "zh", sampleExpMs, { mode: "clock" }), "(已过期)");
  assert.equal(formatCacheTtl(240, "en", sampleExpMs, { mode: "clock" }), `(exp ${expectedClock})`);
  assert.equal(formatCacheTtl(0, "en", sampleExpMs, { mode: "clock" }), "(expired)");

  // Countdown mode (used by live cache-ttl and periodic watch)
  assert.equal(formatCacheTtl(240, "zh"), "(约剩4分)");
  assert.equal(formatCacheTtl(240, "zh", sampleExpMs), `(约剩4分·${expectedClock})`);
  assert.equal(formatCacheTtl(42, "zh", sampleExpMs), `(约剩42秒·${expectedClock})`);
  assert.equal(formatCacheTtl(0, "zh", sampleExpMs), "(已过期)");
  assert.equal(formatCacheTtl(240, "en"), "(~4m left)");
  assert.equal(formatCacheTtl(240, "en", sampleExpMs), `(~4m·${expectedClock})`);
  assert.equal(formatCacheTtl(42, "en", sampleExpMs), `(~42s·${expectedClock})`);
  assert.equal(formatCacheTtl(0, "en", sampleExpMs), "(expired)");

  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    const transcriptFile = path.join(tmpDir, "transcript.jsonl");
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          type: "USER_INPUT",
          source: "USER_EXPLICIT",
          created_at: "2026-12-30T11:00:00Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-30T11:01:00Z",
          input_tokens: 4000,
          cache_read_tokens: 96000,
          output_tokens: 500,
        }),
      ].join("\n")
    );

    const repoDir = path.join(tmpDir, "repo-a");
    fs.mkdirSync(repoDir, { recursive: true });
    const basePayload = {
      conversation_id: "conv-ttl",
      cwd: repoDir,
      transcript_path: transcriptFile,
      agent_state: "idle",
      cycle_mode: "auto",
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      context_window: {
        context_window_size: 1_048_576,
        total_input_tokens: 256_000,
        used_percentage: 50,
      },
      quota: {
        "gemini-5h": { remaining_fraction: 0.95, reset_in_seconds: 7200 },
        "gemini-weekly": { remaining_fraction: 0.88, reset_in_seconds: 300000 },
      },
      terminal_width: 140,
    };

    // 1 minute elapsed of 5m TTL => static wall-clock expiry in main statusline (never freezes stale)
    const tSafe = Date.parse("2026-12-30T11:02:00Z");
    const safeVm = parsePayload(basePayload, {
      nowMs: tSafe,
      persistState: true,
      stateFilePath: statePath,
    });
    assert.equal(safeVm.session.cacheRemainingSec, 240);
    assert.equal(safeVm.session.cacheExpiresAtMs, sampleExpMs);
    const safeRow = renderStatusline(safeVm, { env: {} }).split("\n").pop();
    assert.match(stripAnsi(safeRow), new RegExp(`缓存命中 96% \\(${expectedClock}过期\\)`));
    assert.match(safeRow, new RegExp(`\\x1b\\[38;2;143;159;160m\\(${expectedClock}过期\\)\\x1b\\[0m`));

    // Opt-in countdown mode via AGY_SOLBAR_CACHE_TTL_MODE=countdown
    const countdownCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: { AGY_SOLBAR_CACHE_TTL_MODE: "countdown" },
    });
    const countdownRow = stripAnsi(
      renderStatusline(safeVm, { config: countdownCfg, env: {} }).split("\n").pop()
    );
    assert.match(countdownRow, new RegExp(`缓存命中 96% \\(约剩4分·${expectedClock}\\)`));

    // 4m 18s elapsed => bold warn amber #f5b800 on wall-clock expiry
    const tWarn = Date.parse("2026-12-30T11:05:18Z");
    const warnVm = parsePayload(basePayload, { nowMs: tWarn });
    assert.equal(warnVm.session.cacheRemainingSec, 42);
    const warnRow = renderStatusline(warnVm, { env: {} }).split("\n").pop();
    assert.match(stripAnsi(warnRow), new RegExp(`缓存命中 96% \\(${expectedClock}过期\\)`));
    assert.match(warnRow, new RegExp(`\\x1b\\[1;38;2;245;184;0m\\(${expectedClock}过期\\)\\x1b\\[0m`));

    // 6 minutes elapsed => expired (warn amber #f5b800)
    const tExpired = Date.parse("2026-12-30T11:07:00Z");
    const expVm = parsePayload(basePayload, { nowMs: tExpired });
    assert.equal(expVm.session.cacheRemainingSec, 0);
    const expRow = renderStatusline(expVm, { env: {} }).split("\n").pop();
    assert.match(stripAnsi(expRow), /缓存命中 96% \(已过期\)/);
    assert.match(expRow, /\x1b\[38;2;245;184;0m\(已过期\)\x1b\[0m/);

    // Custom TTL via env (e.g. 1h = 3600s)
    const longCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: { AGY_SOLBAR_CACHE_TTL_SECONDS: "3600" },
    });
    assert.equal(longCfg.cacheTtlSeconds, 3600);
    const longVm = parsePayload(basePayload, {
      config: longCfg,
      nowMs: Date.parse("2026-12-30T11:11:00Z"),
    });
    const longClock = formatWallClock(Date.parse("2026-12-30T12:01:00Z"));
    assert.equal(longVm.session.cacheRemainingSec, 3000);
    const longRow = stripAnsi(renderStatusline(longVm, { config: longCfg, env: {} }).split("\n").pop());
    assert.match(longRow, new RegExp(`缓存命中 96% \\(${longClock}过期\\)`));

    // Hide cache_ttl while keeping cache hit %
    const hideTtlCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: { AGY_SOLBAR_HIDE: "cache_ttl" },
    });
    const hiddenTtlRow = stripAnsi(
      renderStatusline(safeVm, { config: hideTtlCfg, env: {} }).split("\n").pop()
    );
    assert.match(hiddenTtlRow, /缓存命中 96%/);
    assert.doesNotMatch(hiddenTtlRow, /过期|约剩/);

    // Symlinked workspace directory (including non-existent nested subdirs) resolves cleanly in live cache-ttl
    if (process.platform !== "win32") {
      const linkedRepo = path.join(tmpDir, "repo-a-link");
      fs.symlinkSync(repoDir, linkedRepo);
      const viaLink = resolveCacheTtlStatus({
        statePath,
        cwd: linkedRepo,
        nowMs: Date.parse("2026-12-30T11:03:30Z"),
      });
      assert.equal(viaLink.found, true);
      assert.equal(viaLink.conversationId, "conv-ttl");

      const viaLinkMissingSub = resolveCacheTtlStatus({
        statePath,
        cwd: path.join(linkedRepo, "nonexistent", "nested"),
        nowMs: Date.parse("2026-12-30T11:03:30Z"),
      });
      assert.equal(viaLinkMissingSub.found, true);
      assert.equal(viaLinkMissingSub.conversationId, "conv-ttl");
    }

    // Universal live cache-ttl status ticks forward independently of agy refreshes
    const liveHot = resolveCacheTtlStatus({
      statePath,
      cwd: path.join(repoDir, "sub"),
      nowMs: Date.parse("2026-12-30T11:03:30Z"),
    });
    assert.equal(liveHot.found, true);
    assert.equal(liveHot.conversationId, "conv-ttl");
    assert.equal(liveHot.remainingSeconds, 150);
    assert.equal(liveHot.status, "hot");
    assert.equal(liveHot.expiresAtLocal, expectedClock);
    assert.match(stripAnsi(liveHot.formatted), new RegExp(`缓存命中 96% \\(约剩3分·${expectedClock}\\)`));

    const liveWarn = resolveCacheTtlStatus({ statePath, cwd: repoDir, nowMs: tWarn });
    assert.equal(liveWarn.status, "expiring");
    assert.equal(liveWarn.remainingSeconds, 42);

    const liveExpired = resolveCacheTtlStatus({ statePath, cwd: repoDir, nowMs: tExpired });
    assert.equal(liveExpired.status, "expired");
    assert.equal(liveExpired.expired, true);

    const unrelated = resolveCacheTtlStatus({
      statePath,
      cwd: path.join(tmpDir, "other-repo"),
      nowMs: tSafe,
    });
    assert.equal(unrelated.found, false);
    assert.equal(unrelated.status, "unknown");

    // Universal watch frame re-renders full 4-line statusline with advancing clock
    const watchFrame = stripAnsi(
      renderLiveWatchFrame({
        statePath,
        cwd: repoDir,
        nowMs: tWarn,
        width: 140,
      })
    );
    const watchLines = watchFrame.split("\n");
    assert.equal(watchLines.length, 4);
    assert.match(watchLines[1], /上下文 [■□]{8} 50% · 已用 256k \/ 512k · 上一轮 \+101k/);
    assert.match(watchLines[3], new RegExp(`缓存命中 96% \\(约剩42秒·${expectedClock}\\)`));

    const cacheOnlyFrame = stripAnsi(
      renderLiveWatchFrame({
        statePath,
        cwd: repoDir,
        nowMs: tExpired,
        cacheOnly: true,
      })
    );
    assert.equal(cacheOnlyFrame, "缓存命中 96% (已过期)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("model brand icons, provider colors, effort corner badges, and prefixed primary quotas render cleanly", () => {
  // parseModelInfo extracts provider + effort cleanly without misreading non-effort parentheticals
  assert.deepEqual(
    parseModelInfo({
      id: "gemini-4-neon-xhigh",
      display_name: "Gemini Neon (XHigh)",
      effort: "xhigh",
      quota_bucket: "gemini-weekly",
    }),
    {
      fullName: "Gemini Neon (XHigh)",
      baseName: "Gemini Neon",
      effort: "XHigh",
      effortTier: "xhigh",
      provider: "gemini",
    }
  );
  assert.deepEqual(
    parseModelInfo({
      id: "claude-opus-5-5-high",
      display_name: "Claude Opus 5.5 (High)",
      effort: "high",
      quota_bucket: "3p-weekly",
    }),
    {
      fullName: "Claude Opus 5.5 (High)",
      baseName: "Claude Opus 5.5",
      effort: "High",
      effortTier: "high",
      provider: "claude",
    }
  );
  assert.deepEqual(
    parseModelInfo({
      id: "gpt-5-codex",
      display_name: "GPT-5 Codex",
      effort: "medium",
    }),
    {
      fullName: "GPT-5 Codex",
      baseName: "GPT-5 Codex",
      effort: "Medium",
      effortTier: "medium",
      provider: "openai",
    }
  );
  assert.deepEqual(
    parseModelInfo({
      id: "orchestrator-neon",
      display_name: "Orchestrator (Neon)",
    }),
    {
      fullName: "Orchestrator (Neon)",
      baseName: "Orchestrator (Neon)",
      effort: null,
      effortTier: null,
      provider: "gemini",
    }
  );
  assert.deepEqual(parseModelInfo(null), {
    fullName: "Antigravity",
    baseName: "Antigravity",
    effort: null,
    effortTier: null,
    provider: "other",
  });

  // Localized effort labels (Chinese vs English)
  assert.equal(formatEffortLabel("XHigh", "zh"), "极高");
  assert.equal(formatEffortLabel("Max", "zh"), "最高");
  assert.equal(formatEffortLabel("Ultra", "zh"), "超高");
  assert.equal(formatEffortLabel("High", "zh"), "高");
  assert.equal(formatEffortLabel("Medium", "zh"), "中");
  assert.equal(formatEffortLabel("Med", "zh"), "中");
  assert.equal(formatEffortLabel("Low", "zh"), "低");
  assert.equal(formatEffortLabel("Min", "zh"), "极低");
  assert.equal(formatEffortLabel("XHigh", "en"), "XHigh");
  assert.equal(formatEffortLabel("High", "en"), "High");
  assert.equal(formatEffortLabel("Medium", "en"), "Medium");

  // Solarized Dark ANSI styling: Gemini blue icon + bold lavender (极高)
  const geminiSample = samplePayload("fresh");
  geminiSample.terminal_width = 140;
  const geminiLine1 = renderStatusline(parsePayload(geminiSample), { env: {} }).split("\n")[1];
  assert.match(geminiLine1, /\x1b\[1;38;2;78;168;255m✦\x1b\[0m \x1b\[38;2;78;168;255mGemini Neon\x1b\[0m/);
  assert.match(geminiLine1, /\x1b\[1;38;2;208;179;255m\(极高\)\x1b\[0m/);

  // Claude demo renders terracotta starburst + bold teal (高) + Claude5小时/Claude本周/Gemini本周
  const claudeSample = samplePayload("claude");
  claudeSample.terminal_width = 140;
  const claudeOut = renderStatusline(parsePayload(claudeSample), { env: {} });
  const claudeLines = claudeOut.split("\n");
  assert.match(claudeLines[1], /\x1b\[1;38;2;224;130;86m✻\x1b\[0m \x1b\[38;2;224;130;86mClaude Opus 5\.5\x1b\[0m/);
  assert.match(claudeLines[1], /\x1b\[1;38;2;114;214;204m\(高\)\x1b\[0m/);
  assert.equal(
    stripAnsi(claudeLines[2]),
    "Claude 5小时 ■■■■■■■■ 6%   Claude 本周 ■■■■■■■■ 14% · 5天8小时后重置   Gemini 本周 ■■■■■■■■ 12% · 3天20小时后重置"
  );

  // OpenAI model renders teal bullseye + calm (中)
  const gptOut = renderStatusline(
    parsePayload({
      model: { id: "gpt-5-codex", display_name: "GPT-5 Codex (Medium)", quota_bucket: "3p-weekly" },
      context_window: { context_window_size: 400_000, used_percentage: 10 },
      quota: { "3p-5h": { remaining_fraction: 0.9 }, "3p-weekly": { remaining_fraction: 0.85 } },
      terminal_width: 140,
    }),
    { env: {} }
  );
  const gptLines = gptOut.split("\n");
  assert.match(gptLines[1], /\x1b\[1;38;2;46;196;182m◎\x1b\[0m \x1b\[38;2;46;196;182mGPT-5 Codex\x1b\[0m/);
  assert.match(gptLines[1], /\x1b\[38;2;168;189;194m\(中\)\x1b\[0m/);
  assert.match(stripAnsi(gptLines[2]), /^GPT 5小时 .*GPT 本周 /);

  // Mono / --no-color renders clean parenthesized effort with zero ANSI escape sequences
  const monoCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: {},
    overrides: { noColor: true },
  });
  const monoOut = renderStatusline(parsePayload(claudeSample, { config: monoCfg }), {
    config: monoCfg,
  });
  assert.equal(monoOut, stripAnsi(monoOut));
  assert.match(monoOut.split("\n")[1], /✻ Claude Opus 5\.5 \(高\)$/);

  // AGY_SOLBAR_HIDE=model_badge,quota_prefix restores plain model text and generic quota labels
  const plainCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "model_badge,quota_prefix" },
  });
  const plainLines = renderStatusline(parsePayload(geminiSample, { config: plainCfg }), {
    config: plainCfg,
    env: {},
  })
    .split("\n")
    .map(stripAnsi);
  assert.equal(plainLines[1], "上下文 ■■■■■■■■ 0% · 已用 0 / 1M · Gemini Neon (极高)");
  assert.equal(plainLines[2], "5小时额度 ■■■■■■■■ 2%   本周额度 ■■■■■■■■ 11% · 3天21小时后重置");

  // AGY_SOLBAR_HIDE=pacing disables elapsed dark-green margin on quota bars
  const noPacingCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_HIDE: "pacing" },
  });
  const noPacingRawRow2 = renderStatusline(parsePayload(geminiSample, { config: noPacingCfg }), {
    config: noPacingCfg,
    env: {},
  }).split("\n")[2];
  assert.doesNotMatch(noPacingRawRow2, /38;2;8;102;61m/);

  // Built-in barStyle presets (line / square / shade / parallelogram / dot)
  const lineCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_BAR_STYLE: "line" },
  });
  assert.match(
    stripAnsi(
      renderStatusline(parsePayload(geminiSample, { config: lineCfg }), {
        config: lineCfg,
        env: {},
      }).split("\n")[2]
    ),
    /Gemini 5小时 ━━━━──── 2%/
  );
  const squareCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_BAR_STYLE: "square" },
  });
  assert.match(
    stripAnsi(
      renderStatusline(parsePayload(geminiSample, { config: squareCfg }), {
        config: squareCfg,
        env: {},
      }).split("\n")[2]
    ),
    /Gemini 本周 ▪▪▪▪▫▫▫▫ 11%/
  );

  // English mode keeps English effort labels ("(High)") and prefixes primary quotas cleanly
  const enCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: {},
    overrides: { lang: "en" },
  });
  const enClaudeLines = renderStatusline(parsePayload(claudeSample, { config: enCfg }), {
    config: enCfg,
    env: {},
  })
    .split("\n")
    .map(stripAnsi);
  assert.match(enClaudeLines[1], /✻ Claude Opus 5\.5 \(High\)$/);
  const enClaudeRow2 = enClaudeLines[2];
  assert.equal(
    enClaudeRow2,
    "Claude 5h ■■■■■■■■ 6%   Claude weekly ■■■■■■■■ 14% · resets 5d 8h   Gemini weekly ■■■■■■■■ 12% · resets 3d 20h"
  );
});

test("TPS calculation excludes tool/human wait time, combines live idle observation, and supports fallback/hide", () => {
  // Multi-call turn with an 80s human wait inside a tool step:
  // Call 1: 06:34:26 -> 06:34:36 (10s, 2000 out)
  // Tool wait (80s): 06:34:36 -> 06:35:56 (excluded!)
  // Call 2: 06:35:56 -> 06:36:02 (6s, 600 out)
  // Tool exec (2s): 06:36:02 -> 06:36:04 (excluded!)
  // Final call 3: 06:36:04 -> idle observed at 06:36:08 (4s, 400 out)
  // Total = 3000 out / 20s = 150 tok/s
  const transcriptLines = [
    JSON.stringify({
      type: "USER_INPUT",
      source: "USER_EXPLICIT",
      created_at: "2026-12-30T06:34:26Z",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T06:34:26Z",
      input_tokens: 2000,
      cache_read_tokens: 50000,
      output_tokens: 2000,
      tool_calls: [{ name: "ask_question" }],
    }),
    JSON.stringify({
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-30T06:34:36Z",
      content: "human took 80s here",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T06:35:56Z",
      input_tokens: 2100,
      cache_read_tokens: 52000,
      output_tokens: 600,
      tool_calls: [{ name: "run_command" }],
    }),
    JSON.stringify({
      type: "GENERIC",
      status: "DONE",
      created_at: "2026-12-30T06:36:02Z",
      content: "command ran 2s",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-30T06:36:04Z",
      input_tokens: 2200,
      cache_read_tokens: 53000,
      output_tokens: 400,
    }),
  ].join("\n");

  const parsed = parseTranscriptText(transcriptLines);
  // Without observedTurnEndMs, still computes accurately from measured intermediate calls: (2000+600)/(10+6) = 162.5 tok/s
  const transcriptOnly = resolveTurnMetrics(parsed, {
    agentState: "idle",
    nowMs: Date.parse("2026-12-30T06:37:00Z"),
  });
  assert.ok(Math.abs(transcriptOnly.lastTurnTps - 162.5) < 0.01);

  // With observedTurnEndMs at 06:36:08Z, includes final call cleanly: 3000 / 20 = 150 tok/s
  const withObserved = resolveTurnMetrics(parsed, {
    agentState: "idle",
    nowMs: Date.parse("2026-12-30T06:37:00Z"),
    observedTurnEndMs: Date.parse("2026-12-30T06:36:08Z"),
  });
  assert.ok(Math.abs(withObserved.lastTurnTps - 150) < 0.01);

  // End-to-end live state.js working -> idle transition on a single-call turn (no tools)
  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    const transcriptFile = path.join(tmpDir, "transcript.jsonl");
    fs.writeFileSync(
      transcriptFile,
      JSON.stringify({
        type: "USER_INPUT",
        source: "USER_EXPLICIT",
        created_at: "2026-12-30T07:00:00Z",
      })
    );

    // Tick 1: working starts at 07:00:00Z
    parsePayload(
      {
        conversation_id: "conv-tps",
        transcript_path: transcriptFile,
        agent_state: "working",
        context_window: { total_output_tokens: 1000 },
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T07:00:00Z"),
      }
    );

    // Final PLANNER_RESPONSE written with created_at = start time, 960 output tokens
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          type: "USER_INPUT",
          source: "USER_EXPLICIT",
          created_at: "2026-12-30T07:00:00Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-30T07:00:00Z",
          input_tokens: 1000,
          cache_read_tokens: 9000,
          output_tokens: 960,
        }),
      ].join("\n")
    );

    // Tick 2: transitions to idle at 07:00:08Z => 960 / 8s = 120 tok/s
    const idleVm = parsePayload(
      {
        conversation_id: "conv-tps",
        transcript_path: transcriptFile,
        agent_state: "idle",
        context_window: { total_output_tokens: 1960 },
        terminal_width: 140,
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T07:00:08Z"),
      }
    );
    assert.ok(Math.abs(idleVm.session.lastTurnTps - 120) < 0.01);
    assert.equal(idleVm.session.totalInputTokens, 10000);
    assert.equal(idleVm.session.totalOutputTokens, 960);
    const row3 = stripAnsi(renderStatusline(idleVm).split("\n").pop());
    assert.match(row3, /↑10k ↓960 · 120 tok\/s · ~\$0\.02$/);

    // Tick 3: sitting idle 5 minutes later keeps TPS frozen at 120 tok/s (does not drift)
    const laterVm = parsePayload(
      {
        conversation_id: "conv-tps",
        transcript_path: transcriptFile,
        agent_state: "idle",
        context_window: { total_output_tokens: 1960 },
        terminal_width: 140,
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T07:05:08Z"),
      }
    );
    assert.ok(Math.abs(laterVm.session.lastTurnTps - 120) < 0.01);

    // Fallback when no transcript_path is present: uses total_output_tokens delta / turn duration
    parsePayload(
      {
        conversation_id: "conv-no-transcript",
        agent_state: "working",
        context_window: { total_output_tokens: 500 },
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T07:10:00Z"),
      }
    );
    const fallbackVm = parsePayload(
      {
        conversation_id: "conv-no-transcript",
        agent_state: "idle",
        context_window: { total_output_tokens: 1500 },
        terminal_width: 140,
      },
      {
        persistState: true,
        stateFilePath: statePath,
        nowMs: Date.parse("2026-12-30T07:10:10Z"),
      }
    );
    assert.ok(Math.abs(fallbackVm.session.lastTurnTps - 100) < 0.01);

    // AGY_SOLBAR_HIDE=tps and compact mode both suppress TPS cleanly
    const hideTpsCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: { AGY_SOLBAR_HIDE: "tps" },
    });
    assert.doesNotMatch(
      stripAnsi(renderStatusline(idleVm, { config: hideTpsCfg })),
      /tok\/s/
    );
    const compactCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: {},
      overrides: { compact: true },
    });
    assert.equal(compactCfg.fields.sessionTokens, false);
    assert.equal(compactCfg.fields.tps, false);
    assert.equal(compactCfg.fields.cost, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("pricing estimation and statusline cumulative cost (including agy cost.total_usd) work cleanly", () => {
  // Pricing resolution across Gemini / Claude / custom overrides
  assert.deepEqual(resolveModelPricing("gemini-4-neon-xhigh"), {
    input: 3.0,
    cacheRead: 0.15,
    cacheWrite: 3.0,
    output: 15.0,
  });
  assert.deepEqual(resolveModelPricing("claude-opus-5-5-high"), {
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 5.0,
    output: 20.0,
  });
  assert.equal(
    resolveModelPricing("gemini-4-neon-xhigh", { "gemini-neon": { input: 2.0, output: 10.0 } }).output,
    10.0
  );

  // customPricing.default must NOT override known built-in models, only unknown models,
  // and dynamic lookups must be prototype-safe (Object.hasOwn).
  const customWithDefault = { default: { input: 99, output: 199 } };
  assert.equal(resolveModelPricing("gemini-4-neon-xhigh", customWithDefault).input, 3.0);
  assert.equal(resolveModelPricing("unknown-custom-model", customWithDefault).input, 99);
  assert.equal(resolveModelPricing("toString", customWithDefault).input, 99);

  // Flash models resolve to gemini-flash tier rather than being overestimated as gemini-neon
  assert.equal(resolveModelPricing("gemini-3.8-flash-high").input, 0.3);
  assert.equal(resolveModelPricing("gemini-2.5-flash").output, 2.5);

  // Format USD across sub-cent, normal, and double-digit ranges
  assert.equal(formatUsd(0.0042), "~$0.004");
  assert.equal(formatUsd(0.072), "~$0.07");
  assert.equal(formatUsd(1.454), "~$1.45");
  assert.equal(formatUsd(12.34), "~$12.3");

  // Multi-model session cost math:
  // Turn 1 (Gemini Neon): 10k in ($0.03) + 0 cache + 2k out ($0.03) = $0.06
  // Turn 2 (Claude Opus 5.5): 5k in ($0.02) + 100k cache ($0.02) + 3k out ($0.06) = $0.10
  // Session total = $0.16
  const multiModelCost = computeUsageCost({
    "gemini-4-neon-xhigh": { inputTokens: 10_000, cacheReadTokens: 0, cacheCreateTokens: 0, outputTokens: 2_000 },
    "claude-opus-5-5-high": { inputTokens: 5_000, cacheReadTokens: 100_000, cacheCreateTokens: 0, outputTokens: 3_000 },
  });
  assert.ok(Math.abs(multiModelCost - 0.16) < 1e-6);

  // Official agy payload cost.total_usd (estimated: false renders exact "$0.42" without "~")
  const payloadCostVm = parsePayload({
    model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
    cost: { total_usd: 0.4213, subagent_usd: 0, estimated: false },
    terminal_width: 140,
  });
  assert.ok(Math.abs(payloadCostVm.session.costUsd - 0.4213) < 1e-6);
  assert.equal(payloadCostVm.session.costEstimated, false);
  assert.match(stripAnsi(renderStatusline(payloadCostVm).split("\n").pop()), /^\$0\.42$/);

  const estimatedPayloadVm = parsePayload({
    model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
    cost: { total_usd: 0.4213, subagent_usd: 0, estimated: true },
    terminal_width: 140,
  });
  assert.equal(estimatedPayloadVm.session.costEstimated, true);
  assert.match(stripAnsi(renderStatusline(estimatedPayloadVm).split("\n").pop()), /~\$0\.42$/);

  const tmpDir = makeTempDir();
  try {
    const transcriptFile = path.join(tmpDir, "transcript.jsonl");
    fs.writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          source: "USER_EXPLICIT",
          created_at: "2026-12-30T07:00:00Z",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-neon-xhigh",
          created_at: "2026-12-30T07:00:00Z",
          input_tokens: 10_000,
          cache_read_tokens: 0,
          output_tokens: 2_000,
        }),
        JSON.stringify({
          step_index: 2,
          type: "USER_INPUT",
          source: "USER_EXPLICIT",
          created_at: "2026-12-30T07:01:00Z",
        }),
        JSON.stringify({
          step_index: 3,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "claude-opus-5-5-high",
          created_at: "2026-12-30T07:01:00Z",
          input_tokens: 3_000,
          cache_read_tokens: 50_000,
          output_tokens: 1_500,
          tool_calls: [{ name: "read_file" }],
        }),
        JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "claude-opus-5-5-high",
          created_at: "2026-12-30T07:01:10Z",
          input_tokens: 2_000,
          cache_read_tokens: 50_000,
          output_tokens: 1_500,
        }),
      ].join("\n")
    );

    // Statusline Row 3 displays cumulative session cost (~$0.16) and supports AGY_SOLBAR_HIDE=cost
    const vm = parsePayload(
      {
        conversation_id: "conv-cost",
        transcript_path: transcriptFile,
        agent_state: "idle",
        model: { id: "claude-opus-5-5-high", display_name: "Claude Opus 5.5 (High)" },
        terminal_width: 140,
      },
      { persistState: false, nowMs: Date.parse("2026-12-30T07:02:00Z") }
    );
    assert.ok(Math.abs(vm.session.costUsd - 0.16) < 1e-6);
    assert.equal(vm.session.totalInputTokens, 115_000);
    assert.equal(vm.session.totalOutputTokens, 5_000);
    assert.match(stripAnsi(renderStatusline(vm).split("\n").pop()), /~\$0\.16$/);

    const hideCostCfg = loadConfig({
      configPath: "/nonexistent/agy-solbar-test.json",
      env: { AGY_SOLBAR_HIDE: "cost" },
    });
    assert.doesNotMatch(stripAnsi(renderStatusline(vm, { config: hideCostCfg })), /~\$/);

    // Exact official cost (estimated: false) takes precedence over local transcript estimate
    const exactOverrideVm = parsePayload(
      {
        conversation_id: "conv-cost-exact",
        transcript_path: transcriptFile,
        agent_state: "idle",
        model: { id: "claude-opus-5-5-high", display_name: "Claude Opus 5.5 (High)" },
        cost: { total_usd: 0.99, estimated: false },
        terminal_width: 140,
      },
      { persistState: false, nowMs: Date.parse("2026-12-30T07:02:00Z") }
    );
    assert.equal(exactOverrideVm.session.costUsd, 0.99);
    assert.equal(exactOverrideVm.session.costEstimated, false);
    assert.match(stripAnsi(renderStatusline(exactOverrideVm).split("\n").pop()), /(?<!~)\$0\.99$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("terminal compatibility: 256-color auto-downgrade, ASCII mode, home path expansion, and clean state persistence", () => {
  // Color capability detection
  assert.equal(detectColorLevel({ TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" }), "256");
  assert.equal(detectColorLevel({ TERM: "xterm-256color" }), "256");
  assert.equal(detectColorLevel({ TERM: "xterm-256color", COLORTERM: "truecolor" }), "truecolor");
  assert.equal(detectColorLevel({ WT_SESSION: "win-term-1" }), "truecolor");
  assert.equal(detectColorLevel({ TERM_PROGRAM: "ghostty" }), "truecolor");
  assert.equal(detectColorLevel({ TERM: "dumb" }), "none");
  assert.equal(
    detectColorLevel({ TERM: "dumb", COLORTERM: "truecolor", TERM_PROGRAM: "iTerm.app" }),
    "truecolor"
  );
  assert.equal(detectColorLevel({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(detectColorLevel({ AGY_SOLBAR_COLOR_LEVEL: "256", COLORTERM: "truecolor" }), "256");

  // Nearest 256-color quantization returns valid indices
  const greenIdx = rgbToAnsi256(0, 200, 83);
  assert.ok(greenIdx >= 16 && greenIdx <= 255);
  const grayIdx = rgbToAnsi256(128, 128, 128);
  assert.ok(grayIdx >= 232 && grayIdx <= 255);

  // Rendering under Apple_Terminal emits 38;5;... codes instead of 38;2;...
  const sample = samplePayload("default");
  sample.dangerously_skip_permissions = true;
  sample.terminal_width = 140;
  const vm = parsePayload(sample);
  const out256 = renderStatusline(vm, {
    env: { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" },
  });
  assert.match(out256, /\x1b\[[0-9;]*38;5;\d+m/);
  assert.doesNotMatch(out256, /38;2;/);
  assert.doesNotMatch(out256, /48;/);

  // ASCII mode removes special Unicode glyphs cleanly
  const asciiCfg = loadConfig({
    configPath: "/nonexistent/agy-solbar-test.json",
    env: { AGY_SOLBAR_ASCII: "1", AGY_SOLBAR_LANG: "en" },
  });
  const asciiOut = stripAnsi(renderStatusline(vm, { config: asciiCfg, env: {} }));
  const asciiLines = asciiOut.split("\n");
  assert.equal(
    asciiLines[0],
    ">> bypass permissions on (shift+tab to cycle) | in 1.2M out 25k | 128 tok/s"
  );
  assert.match(asciiLines[1], /^Context \[#####---\] 58% \| Used 231k \/ 400k/);
  assert.doesNotMatch(asciiOut, /[█▒░▪▫▰▱▏▎▍▌▋▊▉│┃⏵⏸▸✦✻◎↑↓·←]/);

  // Cross-platform home expansion (Unix ~/ and Windows ~\)
  assert.equal(expandHome("~/foo/bar"), path.join(os.homedir(), "foo/bar"));
  assert.equal(expandHome("~\\foo\\bar"), path.join(os.homedir(), "foo\\bar"));

  // Combining marks count as zero visible width
  assert.equal(visibleWidth("e\u0301"), 1);

  // State persistence leaves no leftover .tmp files
  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    assert.equal(saveState(statePath, { version: 1, quotaHistory: {}, conversations: {} }), true);
    const files = fs.readdirSync(tmpDir);
    assert.deepEqual(files, ["state.json"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("init and uninstall setup wizard safely previews, backs up, updates, and restores settings.json", async () => {
  // Command builder quotes paths containing spaces and honors --global
  assert.equal(resolveRecommendedCommand({ globalBin: true }), "agy-deck");
  assert.equal(
    resolveRecommendedCommand({ entryPath: "/tmp/path with spaces/src/index.js" }),
    `node "${path.resolve("/tmp/path with spaces/src/index.js")}"`
  );

  const tmpDir = makeTempDir();
  try {
    const settingsPath = path.join(tmpDir, "settings.json");
    const original = {
      model: "Gemini Neon (XHigh)",
      trustedWorkspaces: ["/workspace/demo"],
    };
    fs.writeFileSync(settingsPath, JSON.stringify(original, null, 2));

    // Dry run does not modify file or create backup
    const dryRes = applyInitSettings({
      settingsPath,
      command: "agy-deck",
      stack: true,
      dryRun: true,
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dryRun, true);
    assert.deepEqual(dryRes.statusLine, {
      type: "command",
      command: "agy-deck",
      enabled: true,
      stack_with_default: true,
      padding: 1,
    });
    assert.equal(fs.existsSync(`${settingsPath}.agy-deck.bak`), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")), original);

    // Non-TTY CLI without --yes refuses to write
    let outBuf = "";
    let errBuf = "";
    const deniedCode = await runInitCli({
      settingsPath,
      globalBin: true,
      yes: false,
      lang: "en",
      io: {
        stdin: { isTTY: false },
        stdout: { write: (s) => (outBuf += s) },
        stderr: { write: (s) => (errBuf += s) },
      },
    });
    assert.equal(deniedCode, 1);
    assert.match(errBuf, /Refusing to modify/);
    assert.match(outBuf, /Proposed statusLine/);

    // Confirmed init backs up original and preserves unrelated keys
    const applyRes = applyInitSettings({
      settingsPath,
      command: "agy-deck",
      stack: true,
      dryRun: false,
    });
    assert.equal(applyRes.ok, true);
    assert.equal(fs.existsSync(`${settingsPath}.agy-deck.bak`), true);
    const updated = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal(updated.model, "Gemini Neon (XHigh)");
    assert.deepEqual(updated.trustedWorkspaces, ["/workspace/demo"]);
    assert.deepEqual(updated.statusLine, {
      type: "command",
      command: "agy-deck",
      enabled: true,
      stack_with_default: true,
      padding: 1,
    });

    // Uninstall removes only statusLine and preserves remaining keys
    const unRes = applyUninstallSettings({ settingsPath, dryRun: false });
    assert.equal(unRes.ok, true);
    assert.equal(unRes.changed, true);
    const afterUninstall = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.equal("statusLine" in afterUninstall, false);
    assert.equal(afterUninstall.model, "Gemini Neon (XHigh)");

    // Second uninstall is a clean no-op
    const secondUn = applyUninstallSettings({ settingsPath, dryRun: false });
    assert.equal(secondUn.ok, true);
    assert.equal(secondUn.changed, false);

    // Invalid JSON settings file is never overwritten
    const badPath = path.join(tmpDir, "corrupt.json");
    fs.writeFileSync(badPath, "{ bad json");
    const badRes = applyInitSettings({ settingsPath: badPath, command: "agy-deck" });
    assert.equal(badRes.ok, false);
    assert.equal(fs.readFileSync(badPath, "utf8"), "{ bad json");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("set/unset config CLI, extended themes (dracula/gruvbox/one-dark), and styles preview work cleanly", () => {
  // Extended theme catalog & alias normalization
  const names = listThemeNames();
  assert.equal(names.length, 9);
  for (const expected of ["dracula", "gruvbox", "one-dark"]) {
    assert.ok(names.includes(expected), `missing theme ${expected}`);
    const t = resolveTheme(expected);
    assert.equal(t.name, expected);
    assert.ok(t.ok && t.paceTrack && t.barTrackBg && t.crit);
  }
  assert.equal(normalizeThemeName("onedark"), "one-dark");
  assert.equal(normalizeThemeName("gruvbox-dark"), "gruvbox");
  assert.equal(normalizeThemeName("tokyonight"), "tokyo-night");
  assert.equal(normalizeThemeName("nonexistent"), null);

  // Pure validation & alias handling in applyConfigSetting
  assert.equal(applyConfigSetting({}, "theme", "onedark").value, "one-dark");
  assert.equal(applyConfigSetting({}, "theme", "unknown-theme").ok, false);
  assert.equal(applyConfigSetting({}, "bar-style", "shade").value, "shade");
  assert.equal(applyConfigSetting({}, "bar-style", "invalid").ok, false);
  assert.equal(applyConfigSetting({}, "bar-width", "12").value, 12);
  assert.equal(applyConfigSetting({}, "bar-width", "99").ok, false);
  assert.equal(applyConfigSetting({}, "workspace", "true").keyPath, "fields.workspace");
  assert.equal(applyConfigSetting({}, "fields.pacing", "false").value, false);

  const tmpDir = makeTempDir();
  try {
    const cfgPath = path.join(tmpDir, "nested", "config.json");

    // Dry run does not create file
    const dry = writeConfigSetting({
      configPath: cfgPath,
      key: "theme",
      value: "dracula",
      dryRun: true,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.value, "dracula");
    assert.equal(fs.existsSync(cfgPath), false);

    // Persists multiple settings cleanly and reloads via loadConfig
    assert.equal(writeConfigSetting({ configPath: cfgPath, key: "theme", value: "gruvbox" }).ok, true);
    assert.equal(writeConfigSetting({ configPath: cfgPath, key: "bar-style", value: "shade" }).ok, true);
    assert.equal(writeConfigSetting({ configPath: cfgPath, key: "bar-width", value: "10" }).ok, true);
    assert.equal(writeConfigSetting({ configPath: cfgPath, key: "workspace", value: "true" }).ok, true);

    const loaded = loadConfig({ configPath: cfgPath, env: {} });
    assert.equal(loaded.theme, "gruvbox");
    assert.equal(loaded.barStyle, "shade");
    assert.equal(loaded.barWidth, 10);
    assert.equal(loaded.fields.workspace, true);

    // Unset removes field and prunes empty fields object
    const unField = writeConfigSetting({ configPath: cfgPath, key: "workspace", unset: true });
    assert.equal(unField.ok, true);
    assert.equal("fields" in JSON.parse(fs.readFileSync(cfgPath, "utf8")), false);

    // Reset removes config file cleanly
    const resetRes = writeConfigSetting({ configPath: cfgPath, reset: true });
    assert.equal(resetRes.ok, true);
    assert.equal(resetRes.existed, true);
    assert.equal(fs.existsSync(cfgPath), false);

    // Corrupt JSON file is never overwritten
    const badCfg = path.join(tmpDir, "corrupt.json");
    fs.writeFileSync(badCfg, "{ broken");
    const badWrite = writeConfigSetting({ configPath: badCfg, key: "theme", value: "dracula" });
    assert.equal(badWrite.ok, false);
    assert.equal(fs.readFileSync(badCfg, "utf8"), "{ broken");

    // CLI integration: styles and set/unset work end-to-end
    const cliEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/index.js");
    const stylesOut = stripAnsi(
      execFileSync(process.execPath, [cliEntry, "styles", "--en", "--no-color"], { encoding: "utf8" })
    );
    assert.match(stylesOut, /Pacing States/);
    assert.match(stylesOut, /Under pace/);
    assert.match(stylesOut, /Over pace/);
    assert.match(stylesOut, /parallelogram/);
    assert.match(stylesOut, /--ascii/);

    const cliCfg = path.join(tmpDir, "cli-config.json");
    execFileSync(process.execPath, [cliEntry, "set", "theme", "one-dark", `--config=${cliCfg}`], {
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(cliCfg, "utf8")), { theme: "one-dark" });
    execFileSync(process.execPath, [cliEntry, "unset", "theme", `--config=${cliCfg}`], {
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(cliCfg, "utf8")), {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
