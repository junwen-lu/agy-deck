import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripAnsi, visibleWidth } from "../src/ansi.js";
import {
  MAX_INJECT_CHARS,
  detectAntigravitySurface,
  handlePreInvocationHook,
  parseLocalSlashCommand,
  pathsReferToSameFile,
  resolveHookMode,
} from "../src/hook.js";
import { computeUsageCostDetails } from "../src/pricing.js";
import {
  STATS_TUI_RANGES,
  STATS_TUI_SOURCES,
  STATS_TUI_VIEWS,
  applyStatsTuiKey,
  collectUsageStats,
  createStatsTuiState,
  formatLocalDateKey,
  formatModelDisplayName,
  formatStatsCsv,
  formatStatsTokens,
  parseFileUriToPath,
  renderStatsMarkdown,
  renderStatsTable,
  renderStatsTuiFrame,
  runStatsTui,
  scanTranscriptForStats,
  toIsoWeekKey,
} from "../src/stats.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_ENTRY = path.resolve(__dirname, "../src/index.js");
const HOOK_ENTRY = path.resolve(__dirname, "../src/hook.js");

function makeTempDir() {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, "agy-deck-stats."));
}

function localIso(year, month, day, hour = 12, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

function writeTranscript(brainDir, convId, entries, mtimeDate = null) {
  const trPath = path.join(brainDir, convId, ".system_generated", "logs", "transcript.jsonl");
  fs.mkdirSync(path.dirname(trPath), { recursive: true });
  const body = `${entries.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n")}\n`;
  fs.writeFileSync(trPath, body, "utf8");
  if (mtimeDate) {
    fs.utimesSync(trPath, mtimeDate, mtimeDate);
  }
  return trPath;
}

test("pricing computeUsageCostDetails computes actual spend, uncached spend, and prompt-cache savings", () => {
  const res = computeUsageCostDetails({
    "gemini-4-neon-xhigh": {
      inputTokens: 1_000_000,
      cacheReadTokens: 10_000_000,
      cacheCreateTokens: 0,
      outputTokens: 500_000,
    },
  });
  // gemini-neon: input $3, cacheRead $0.15, output $15 per 1M
  // actual = 3 + 1.5 + 7.5 = 12.0; uncached = 11*3 + 7.5 = 40.5; saved = 28.5
  assert.ok(Math.abs(res.totalUsd - 12.0) < 1e-9);
  assert.ok(Math.abs(res.uncachedUsd - 40.5) < 1e-9);
  assert.ok(Math.abs(res.cacheSavedUsd - 28.5) < 1e-9);

  assert.deepEqual(computeUsageCostDetails({}), {
    totalUsd: null,
    uncachedUsd: null,
    cacheSavedUsd: null,
  });

  // Net cache savings deducts Claude 1.25x cacheWrite premium instead of inflating savings
  const claudeCacheCreate = computeUsageCostDetails({
    "claude-opus-5-5-high": {
      inputTokens: 0,
      cacheReadTokens: 1_000_000,
      cacheCreateTokens: 1_000_000,
      outputTokens: 0,
    },
  });
  // claude-opus: input $4, cacheRead $0.2, cacheWrite $5
  // actual = 0.2 + 5.0 = 5.2; uncached = (1M + 1M) * 4.0 = 8.0; net saved = 2.8 (not 3.8)
  assert.ok(Math.abs(claudeCacheCreate.totalUsd - 5.2) < 1e-9);
  assert.ok(Math.abs(claudeCacheCreate.uncachedUsd - 8.0) < 1e-9);
  assert.ok(Math.abs(claudeCacheCreate.cacheSavedUsd - 2.8) < 1e-9);
});

test("scanTranscriptForStats skips zero-token stubs, inherits model on legacy lines, and tags subagents", () => {
  const tmpDir = makeTempDir();
  try {
    const brainDir = path.join(tmpDir, "brain");
    const trMain = writeTranscript(brainDir, "conv-main", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: localIso(2026, 12, 30, 10, 0) },
      // Zero-token stub should be ignored
      { type: "PLANNER_RESPONSE", status: "DONE", created_at: localIso(2026, 12, 30, 10, 1), input_tokens: 0, output_tokens: 0 },
      // Real response with model
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: localIso(2026, 12, 30, 10, 2),
        input_tokens: 5000,
        cache_read_tokens: 95000,
        output_tokens: 1000,
      },
      // Subsequent legacy/missing-model response inherits lastSeenModel
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: localIso(2026, 12, 30, 10, 3),
        input_tokens: 2000,
        cache_read_tokens: 98000,
        output_tokens: 500,
      },
      // Malformed line is ignored cleanly
      "{broken json line",
      { type: "GENERIC", created_at: localIso(2026, 12, 30, 10, 4), content: "ignored tool output" },
    ]);

    const mainScanned = scanTranscriptForStats(trMain);
    assert.equal(mainScanned.turns, 1);
    assert.equal(mainScanned.calls, 2);
    assert.equal(mainScanned.isSubagent, false);
    assert.deepEqual(mainScanned.days["2026-12-30"]["gemini-4-neon-xhigh"], [7000, 193000, 0, 1500, 2, 0]);
    assert.deepEqual(mainScanned.days["2026-12-30"].__turns__, [0, 0, 0, 0, 0, 1]);

    // Subagent transcript (no USER_INPUT, only PLANNER_RESPONSE)
    const trSub = writeTranscript(brainDir, "conv-sub", [
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "claude-opus-5-5-high",
        created_at: localIso(2026, 12, 30, 11, 0),
        input_tokens: 3000,
        cache_read_tokens: 27000,
        output_tokens: 800,
      },
    ]);
    const subScanned = scanTranscriptForStats(trSub);
    assert.equal(subScanned.turns, 0);
    assert.equal(subScanned.calls, 1);
    assert.equal(subScanned.isSubagent, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("collectUsageStats aggregates daily/weekly/monthly/models/projects/sessions with caching, mtime pruning, and multi-source merge", () => {
  const tmpDir = makeTempDir();
  try {
    const geminiHome = path.join(tmpDir, "gemini");
    const cliRoot = path.join(geminiHome, "antigravity-cli");
    const appRoot = path.join(geminiHome, "antigravity");
    const cliBrain = path.join(cliRoot, "brain");
    const appBrain = path.join(appRoot, "brain");
    const cacheDir = path.join(tmpDir, "cache");
    const cachePath = path.join(cacheDir, "stats-cache.json");

    const nowDate = new Date(2026, 11, 30, 20, 0, 0, 0);
    const nowMs = nowDate.getTime();

    // Workspace history mapping for CLI conversations
    fs.mkdirSync(cliRoot, { recursive: true });
    fs.writeFileSync(
      path.join(cliRoot, "history.jsonl"),
      `${[
        JSON.stringify({ conversationId: "conv-today", workspace: "/Users/dev/agy-deck", timestamp: nowMs }),
        JSON.stringify({ conversationId: "conv-yday", workspace: "/Users/dev/web,app", timestamp: nowMs - 86_400_000 }),
        JSON.stringify({ conversationId: "conv-old", workspace: "/Users/dev/legacy", timestamp: nowMs - 40 * 86_400_000 }),
      ].join("\n")}\n`,
      "utf8"
    );

    // Conv 1: Today (2026-12-30), Gemini Neon
    const trToday = writeTranscript(
      cliBrain,
      "conv-today",
      [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: localIso(2026, 12, 30, 9, 0) },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-neon-xhigh",
          created_at: localIso(2026, 12, 30, 9, 5),
          input_tokens: 100_000,
          cache_read_tokens: 900_000,
          output_tokens: 20_000,
        },
      ],
      new Date(2026, 11, 30, 9, 10, 0, 0)
    );

    // Conv 2: Yesterday (2026-12-29), Claude Opus
    writeTranscript(
      cliBrain,
      "conv-yday",
      [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: localIso(2026, 12, 29, 14, 0) },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "claude-opus-5-5-high",
          created_at: localIso(2026, 12, 29, 14, 5),
          input_tokens: 50_000,
          cache_read_tokens: 450_000,
          output_tokens: 10_000,
        },
      ],
      new Date(2026, 11, 29, 14, 10, 0, 0)
    );

    // Conv 3: Old (2026-11-15) — should be mtime-pruned on default 7-day scan, included on --all
    writeTranscript(
      cliBrain,
      "conv-old",
      [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: localIso(2026, 11, 15, 11, 0) },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-helium-tiered-xhigh",
          created_at: localIso(2026, 11, 15, 11, 5),
          input_tokens: 200_000,
          cache_read_tokens: 0,
          output_tokens: 50_000,
        },
      ],
      new Date(2026, 10, 15, 11, 10, 0, 0)
    );

    // App source conv (2026-12-30) — excluded on source=cli, included on source=all
    writeTranscript(
      appBrain,
      "conv-app",
      [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: localIso(2026, 12, 30, 16, 0) },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-carbon-high",
          created_at: localIso(2026, 12, 30, 16, 5),
          input_tokens: 40_000,
          cache_read_tokens: 160_000,
          output_tokens: 5_000,
        },
      ],
      new Date(2026, 11, 30, 16, 10, 0, 0)
    );

    const env = { AGY_GEMINI_HOME: geminiHome, XDG_CACHE_HOME: cacheDir };

    // 1. Cold 7-day CLI scan: parses 2 recent files, mtime-prunes 1 old file
    const r1 = collectUsageStats({ view: "daily", days: 7, source: "cli", env, cachePath, nowMs });
    assert.equal(r1.meta.filesTotal, 3);
    assert.equal(r1.meta.filesParsed, 2);
    assert.equal(r1.meta.filesSkippedByMtime, 1);
    assert.equal(r1.meta.filesCacheHit, 0);
    assert.equal(r1.daily.length, 2);
    assert.equal(r1.daily[0].key, "2026-12-30");
    assert.equal(r1.daily[1].key, "2026-12-29");
    assert.equal(r1.totals.sessions, 2);
    assert.equal(r1.totals.turns, 2);
    assert.equal(r1.totals.calls, 2);
    assert.equal(r1.totals.inputTokens, 150_000);
    assert.equal(r1.totals.cacheReadTokens, 1_350_000);
    assert.equal(r1.totals.outputTokens, 30_000);
    assert.ok(r1.totals.cacheSavedUsd > 4.0);
    assert.equal(r1.models.length, 2);
    assert.equal(r1.projects.length, 2);
    assert.equal(fs.existsSync(cachePath), true);

    // 2. Warm repeat scan hits cache cleanly (0 files parsed!)
    const r2 = collectUsageStats({ view: "daily", days: 7, source: "cli", env, cachePath, nowMs });
    assert.equal(r2.meta.filesParsed, 0);
    assert.equal(r2.meta.filesCacheHit, 2);
    assert.equal(r2.totals.costUsd, r1.totals.costUsd);

    // 3. Appending a new response to conv-today invalidates only conv-today
    fs.appendFileSync(
      trToday,
      `${JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: localIso(2026, 12, 30, 10, 0),
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 5_000,
      })}\n`,
      "utf8"
    );
    const r3 = collectUsageStats({ view: "daily", days: 7, source: "cli", env, cachePath, nowMs });
    assert.equal(r3.meta.filesParsed, 1);
    assert.equal(r3.meta.filesCacheHit, 1);
    assert.equal(r3.totals.calls, 3);
    assert.equal(r3.totals.outputTokens, 35_000);

    // 4. --all includes the November file too -> 2 months
    const rAll = collectUsageStats({ view: "monthly", all: true, source: "cli", env, cachePath, nowMs });
    assert.equal(rAll.monthly.length, 2);
    assert.equal(rAll.monthly[0].key, "2026-12");
    assert.equal(rAll.monthly[1].key, "2026-11");

    // 5. Filters (--project and --model)
    const rProj = collectUsageStats({
      view: "projects",
      days: 7,
      projectFilter: "agy-deck",
      source: "cli",
      env,
      cachePath,
      nowMs,
    });
    assert.equal(rProj.projects.length, 1);
    assert.equal(rProj.projects[0].label, "agy-deck");

    const rMod = collectUsageStats({
      view: "models",
      days: 7,
      modelFilter: "claude",
      source: "cli",
      env,
      cachePath,
      nowMs,
    });
    assert.equal(rMod.models.length, 1);
    assert.equal(rMod.models[0].label, "Claude Opus 5.5 (High)");

    // 6. Multi-source (--source=all) includes App transcript
    const rMulti = collectUsageStats({
      view: "today",
      source: "all",
      env,
      cachePath,
      nowMs,
    });
    assert.equal(rMulti.totals.sessions, 2);
    assert.ok(rMulti.models.some((m) => m.label === "Gemini Carbon (High)"));

    // 7. Table renderer (zh, en, ascii) & CJK column alignment & CSV escaping
    const zhTable = stripAnsi(renderStatsTable(r3, { config: { lang: "zh", noColor: true }, env }));
    assert.match(zhTable, /agy-deck 用量与账单统计/);
    assert.match(zhTable, /缓存省下/);
    assert.match(zhTable, /主力模型:/);
    assert.match(zhTable, /主力项目:/);
    // In no-color mode, unfilled share-bar cells render as □ rather than solid ■
    assert.match(zhTable, /■+□+/);

    // Every table data row & header must have identical visible width (CJK-exact alignment!)
    const zhLines = zhTable.split("\n");
    const ruleIdx = zhLines.findIndex((l) => /^─+$/.test(l));
    assert.ok(ruleIdx > 0);
    const headerW = visibleWidth(zhLines[ruleIdx - 1]);
    const ruleW = visibleWidth(zhLines[ruleIdx]);
    assert.equal(headerW, ruleW);
    assert.equal(visibleWidth(zhLines[ruleIdx + 1]), headerW);

    const enAscii = stripAnsi(
      renderStatsTable(r3, { config: { lang: "en", ascii: true, noColor: true }, env })
    );
    assert.match(enAscii, /\* agy-deck Usage Stats/);
    assert.match(enAscii, /Cache Saved/);
    assert.doesNotMatch(enAscii, /■|─|✦/);

    // CSV properly quotes project name containing comma ("web,app")
    const csvProj = formatStatsCsv({ ...r3, meta: { ...r3.meta, view: "projects" } });
    assert.match(csvProj, /^project,sessions,turns,calls,/);
    assert.match(csvProj, /"web,app",/);

    // Helper checks
    assert.equal(formatLocalDateKey(nowMs), "2026-12-30");
    assert.equal(toIsoWeekKey("2026-12-30"), "2026-W53");
    assert.equal(formatModelDisplayName("gemini-4-neon-xhigh"), "Gemini Neon (XHigh)");
    assert.equal(formatModelDisplayName("claude-opus-5-5-high"), "Claude Opus 5.5 (High)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI end-to-end smoke tests for agy-deck stats subcommands, JSON/CSV export, and error handling", () => {
  const tmpDir = makeTempDir();
  try {
    const brainDir = path.join(tmpDir, "brain");
    const todayKey = formatLocalDateKey(Date.now());
    writeTranscript(brainDir, "conv-cli-1", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date().toISOString() },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: new Date().toISOString(),
        input_tokens: 20_000,
        cache_read_tokens: 180_000,
        output_tokens: 4_000,
      },
    ]);

    const env = {
      ...process.env,
      XDG_CONFIG_HOME: path.join(tmpDir, "cfg"),
      XDG_CACHE_HOME: path.join(tmpDir, "cache"),
    };

    const jsonOut = execFileSync(
      process.execPath,
      [CLI_ENTRY, "stats", "today", `--brain-dir=${brainDir}`, "--json"],
      { encoding: "utf8", env }
    );
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.meta.view, "today");
    assert.equal(parsed.daily[0].key, todayKey);
    assert.equal(parsed.totals.calls, 1);

    const csvOut = execFileSync(
      process.execPath,
      [CLI_ENTRY, "stats", "models", `--brain-dir=${brainDir}`, "--csv"],
      { encoding: "utf8", env }
    );
    assert.match(csvOut, /^model,sessions,turns,calls,/);
    assert.match(csvOut, /Gemini Neon \(XHigh\),/);

    const tableOut = stripAnsi(
      execFileSync(
        process.execPath,
        [CLI_ENTRY, "stats", "sessions", `--brain-dir=${brainDir}`, "--en", "--no-color"],
        { encoding: "utf8", env }
      )
    );
    assert.match(tableOut, /agy-deck Usage Stats/);
    assert.match(tableOut, /conv-cli/);

    // Unknown stats view exits with code 1 and clean error message
    let failed = false;
    try {
      execFileSync(process.execPath, [CLI_ENTRY, "stats", "bogus-view"], {
        encoding: "utf8",
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      failed = true;
      assert.equal(err.status, 1);
      assert.match(String(err.stderr), /unknown view "bogus-view"/);
    }
    assert.equal(failed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("PreInvocation slash hook intercepts pure /stats & /agy-deck commands with zero LLM tokens and passes prose through", async () => {
  // Parser checks
  assert.deepEqual(parseLocalSlashCommand("/stats")?.command, "stats");
  assert.equal(parseLocalSlashCommand("/stats today")?.opts.view, "today");
  assert.equal(parseLocalSlashCommand("/agy-deck:stats models --days=30")?.opts.view, "models");
  assert.equal(parseLocalSlashCommand("/agy-deck stats projects --all")?.opts.all, true);
  assert.equal(parseLocalSlashCommand("/agy-deck doctor")?.command, "doctor");
  assert.equal(parseLocalSlashCommand("/agy-deck:agy-deck doctor")?.command, "doctor");
  assert.equal(parseLocalSlashCommand("/agy-deck set theme dracula")?.opts.value, "dracula");
  assert.equal(parseLocalSlashCommand("/stats --source=all")?.opts.sourceExplicit, true);
  assert.equal(parseLocalSlashCommand("/stats")?.opts.sourceExplicit, false);

  // Shorthand ranges, Chinese views, source= shorthand, and /agy-deck hook switcher
  assert.equal(parseLocalSlashCommand("/stats 30d")?.opts.days, 30);
  assert.equal(parseLocalSlashCommand("/stats 2w")?.opts.days, 14);
  assert.equal(parseLocalSlashCommand("/stats 1d")?.opts.view, "today");
  assert.equal(parseLocalSlashCommand("/stats all")?.opts.all, true);
  assert.deepEqual(
    {
      view: parseLocalSlashCommand("/stats models 30d")?.opts.view,
      days: parseLocalSlashCommand("/stats models 30d")?.opts.days,
    },
    { view: "models", days: 30 }
  );
  assert.deepEqual(
    {
      view: parseLocalSlashCommand("/stats 30d projects")?.opts.view,
      days: parseLocalSlashCommand("/stats 30d projects")?.opts.days,
    },
    { view: "projects", days: 30 }
  );
  assert.equal(parseLocalSlashCommand("/stats 今日")?.opts.view, "today");
  assert.equal(parseLocalSlashCommand("/stats 模型 全部")?.opts.view, "models");
  assert.equal(parseLocalSlashCommand("/stats 模型 全部")?.opts.all, true);
  assert.equal(parseLocalSlashCommand("/stats source=all")?.opts.source, "all");
  assert.equal(parseLocalSlashCommand("/stats source=all")?.opts.sourceExplicit, true);
  assert.equal(parseLocalSlashCommand("/agy-deck hook")?.command, "hook");
  assert.equal(parseLocalSlashCommand("/agy-deck hook")?.opts.mode, null);
  assert.equal(parseLocalSlashCommand("/agy-deck hook inline")?.opts.mode, "inline");

  // Interactive switching triggers MUST fall through to the LLM (ask_question workflow)
  assert.equal(parseLocalSlashCommand("/stats -i"), null);
  assert.equal(parseLocalSlashCommand("/stats --interactive"), null);
  assert.equal(parseLocalSlashCommand("/stats --tui"), null);
  assert.equal(parseLocalSlashCommand("/stats switch"), null);
  assert.equal(parseLocalSlashCommand("/stats 切换"), null);

  // Surface detection across macOS/Linux/Windows paths
  assert.equal(
    detectAntigravitySurface({
      transcriptPath: "/Users/me/.gemini/antigravity-cli/brain/c1/.system_generated/logs/transcript_full.jsonl",
    }),
    "cli"
  );
  assert.equal(
    detectAntigravitySurface({
      artifactDirectoryPath: "C:\\Users\\me\\.gemini\\antigravity-cli\\brain\\c1",
    }),
    "cli"
  );
  assert.equal(
    detectAntigravitySurface({
      transcriptPath: "/Users/me/.gemini/antigravity/brain/c1/transcript.jsonl",
    }),
    "app"
  );
  assert.equal(
    detectAntigravitySurface({
      artifactDirectoryPath: "C:\\Users\\me\\.gemini\\antigravity-ide\\brain\\c1",
    }),
    "ide"
  );
  assert.equal(detectAntigravitySurface({}), "unknown");

  // Delivery mode resolution: CLI auto-selects inject, App/IDE/unknown auto-select inline
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity-cli/brain/c1/t.jsonl" }, { hookMode: "auto" }),
    "inject"
  );
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity/brain/c1/t.jsonl" }, { hookMode: "auto" }),
    "inline"
  );
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity-ide/brain/c1/t.jsonl" }, { hookMode: "auto" }),
    "inline"
  );
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity-cli/brain/c1/t.jsonl" }, { hookMode: "inline" }),
    "inline"
  );
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity/brain/c1/t.jsonl" }, { hookMode: "inject" }),
    "inject"
  );
  assert.equal(
    resolveHookMode({ transcriptPath: "/home/u/.gemini/antigravity-cli/brain/c1/t.jsonl" }, { hookMode: "passthrough" }),
    "passthrough"
  );

  // Natural language prompts and unknown commands MUST return null so the LLM handles them
  assert.equal(parseLocalSlashCommand("hello world"), null);
  assert.equal(parseLocalSlashCommand("/stats 帮我分析为什么昨天那么贵"), null);
  assert.equal(parseLocalSlashCommand("/stats why was yesterday expensive"), null);
  assert.equal(parseLocalSlashCommand("/compact"), null);

  // Follow-up invocations inside a turn (invocationNum > 0) always exit immediately with {}
  assert.deepEqual(
    await handlePreInvocationHook({ invocationNum: 1, lastUserInput: "/stats" }),
    {}
  );

  const tmpDir = makeTempDir();
  try {
    const brainDir = path.join(tmpDir, "brain");
    const cfgDir = path.join(tmpDir, "cfg");
    const cacheDir = path.join(tmpDir, "cache");
    const env = { ...process.env, XDG_CONFIG_HOME: cfgDir, XDG_CACHE_HOME: cacheDir };
    delete env.AGY_DECK_HOOK_MODE;
    delete env.AGY_SOLBAR_HOOK_MODE;

    writeTranscript(brainDir, "conv-hook-1", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date().toISOString() },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: new Date().toISOString(),
        input_tokens: 50_000,
        cache_read_tokens: 450_000,
        output_tokens: 5_000,
      },
    ]);

    // Pure /stats invocation returns strict PreInvocationHookResult with inline user_markdown & terminate
    const hookRes = await handlePreInvocationHook(
      { invocationNum: 0, lastUserInput: `/stats today --brain-dir=${brainDir} --en` },
      { env }
    );
    assert.equal(hookRes.terminationBehavior, "terminate");
    assert.equal(hookRes.injectSteps.length, 1);
    assert.equal(hookRes.injectSteps[0].systemMessage.systemMessage, "");
    const md = hookRes.injectSteps[0].systemMessage.metadata.user_markdown;
    assert.match(md, /### ✦ agy-deck Usage Stats/);
    assert.match(md, /\| Date \| Sess \| Turns \|/);
    assert.match(md, /\*\*Cache Saved\*\*/);

    // Pure /stats on Antigravity CLI auto-switches to zero-tool pre-computed systemMessage injection
    // (no terminationBehavior and no metadata.user_markdown so CLI never renders a blank turn)
    const cliHookRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: `/agy-deck:stats today --brain-dir=${brainDir} --en`,
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript_full.jsonl",
      },
      { env }
    );
    assert.equal("terminationBehavior" in cliHookRes, false);
    assert.equal(cliHookRes.injectSteps.length, 1);
    assert.equal("metadata" in cliHookRes.injectSteps[0].systemMessage, false);
    const cliSysText = cliHookRes.injectSteps[0].systemMessage.systemMessage;
    assert.match(cliSysText, /\[agy-deck pre-computed output for `\/agy-deck:stats/);
    assert.match(cliSysText, /### ✦ agy-deck Usage Stats/);
    assert.match(cliSysText, /\| Date \| Sess \| Turns \|/);

    // Explicit AGY_DECK_HOOK_MODE overrides auto detection on CLI
    const cliInlineRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: `/agy-deck:stats today --brain-dir=${brainDir} --en`,
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/transcript.jsonl",
      },
      { env: { ...env, AGY_DECK_HOOK_MODE: "inline" } }
    );
    assert.equal(cliInlineRes.terminationBehavior, "terminate");
    assert.match(cliInlineRes.injectSteps[0].systemMessage.metadata.user_markdown, /### ✦ agy-deck Usage Stats/);

    const passthroughRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: `/agy-deck:stats today --brain-dir=${brainDir} --en`,
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/transcript.jsonl",
      },
      { env: { ...env, AGY_DECK_HOOK_MODE: "passthrough" } }
    );
    assert.deepEqual(passthroughRes, {});

    // Surface-aware default --source: App defaults to "app", IDE defaults to "ide", explicit --source wins
    const isolatedGeminiHome = path.join(tmpDir, ".gemini");
    writeTranscript(path.join(isolatedGeminiHome, "antigravity", "brain"), "conv-app-1", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: new Date().toISOString() },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: new Date().toISOString(),
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 1_000,
      },
    ]);
    const isolatedHomeEnv = { ...env, AGY_GEMINI_HOME: isolatedGeminiHome };

    const appJsonRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/stats --json --no-cache",
        transcriptPath: "/Users/dev/.gemini/antigravity/brain/conv-app/transcript.jsonl",
      },
      { env: isolatedHomeEnv }
    );
    assert.equal(appJsonRes.terminationBehavior, "terminate");
    assert.match(appJsonRes.injectSteps[0].systemMessage.metadata.user_markdown, /"source": "app"/);
    assert.match(appJsonRes.injectSteps[0].systemMessage.metadata.user_markdown, /"sessions": 1/);

    const ideJsonRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/stats --json --no-cache",
        artifactDirectoryPath: "C:\\Users\\dev\\.gemini\\antigravity-ide\\brain\\conv-ide",
      },
      { env: isolatedHomeEnv }
    );
    assert.equal(ideJsonRes.terminationBehavior, "terminate");
    assert.match(ideJsonRes.injectSteps[0].systemMessage.metadata.user_markdown, /"source": "ide"/);

    const explicitSourceRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/stats --source=all --json --no-cache",
        transcriptPath: "/Users/dev/.gemini/antigravity/brain/conv-app/transcript.jsonl",
      },
      { env: isolatedHomeEnv }
    );
    assert.match(explicitSourceRes.injectSteps[0].systemMessage.metadata.user_markdown, /"source": "all"/);

    // Namespaced /agy-deck:agy-deck doctor reports hook mode & active surface
    const doctorRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/agy-deck:agy-deck doctor --en",
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/transcript.jsonl",
      },
      { env }
    );
    assert.equal("terminationBehavior" in doctorRes, false);
    assert.match(
      doctorRes.injectSteps[0].systemMessage.systemMessage,
      /mode=`auto` → `inject` · surface=`cli`/
    );

    // /agy-deck hook inspection and mode switching
    const hookInfoRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/agy-deck hook --en",
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/transcript.jsonl",
      },
      { env }
    );
    assert.match(
      hookInfoRes.injectSteps[0].systemMessage.systemMessage,
      /Configured\*\*: `auto` → \*\*Effective\*\*: `inject`/
    );

    const hookSwitchRes = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/agy-deck hook inline --en",
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/conv-1/transcript.jsonl",
      },
      { env }
    );
    // Uses prior delivery mode (inject) so confirmation is visible even when switching to inline on CLI
    assert.equal("terminationBehavior" in hookSwitchRes, false);
    assert.match(
      hookSwitchRes.injectSteps[0].systemMessage.systemMessage,
      /Updated `hookMode = "inline"`/
    );
    // Reset back to auto for subsequent assertions sharing cfgDir
    await handlePreInvocationHook(
      { invocationNum: 0, lastUserInput: "/agy-deck hook auto --en" },
      { env }
    );

    // Pure /agy-deck set works cleanly via hook
    const setRes = await handlePreInvocationHook(
      { invocationNum: 0, lastUserInput: "/agy-deck set theme dracula --en" },
      { env }
    );
    assert.equal(setRes.terminationBehavior, "terminate");
    assert.match(setRes.injectSteps[0].systemMessage.metadata.user_markdown, /theme = "dracula"/);

    // renderStatsMarkdown direct check
    const report = collectUsageStats({ view: "models", brainDir, env, useCache: false });
    const mdModels = renderStatsMarkdown(report, { config: { lang: "zh" } });
    assert.match(mdModels, /\| 模型 \| 调用 \|/);

    // End-to-end subprocess check for node src/hook.js (strict JSON stdin -> stdout)
    const rawOut = execFileSync(process.execPath, [HOOK_ENTRY], {
      input: JSON.stringify({
        invocationNum: 0,
        lastUserInput: `/agy-deck stats today --brain-dir=${brainDir}`,
      }),
      encoding: "utf8",
      env,
    });
    const parsedOut = JSON.parse(rawOut);
    assert.equal(parsedOut.terminationBehavior, "terminate");
    assert.match(parsedOut.injectSteps[0].systemMessage.metadata.user_markdown, /agy-deck 用量与账单统计/);

    // Non-matching prompt passes through cleanly with {}
    const passOut = execFileSync(process.execPath, [HOOK_ENTRY], {
      input: JSON.stringify({ invocationNum: 0, lastUserInput: "explain this function" }),
      encoding: "utf8",
      env,
    });
    assert.deepEqual(JSON.parse(passOut), {});

    // Malformed stdin fails open with {}
    const badOut = execFileSync(process.execPath, [HOOK_ENTRY], {
      input: "{invalid",
      encoding: "utf8",
      env,
    });
    assert.deepEqual(JSON.parse(badOut), {});

    // Symlinked invocation (e.g. ~/.gemini/config/plugins/agy-deck -> ~/code/agy-deck)
    // must still detect itself as the main entry via realpathSync and output valid JSON
    const linkDir = path.join(tmpDir, "symlink-plugin");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(path.resolve(__dirname, ".."), linkDir, "dir");
      symlinkCreated = true;
    } catch {
      // Skip on platforms without symlink permissions (e.g. unprivileged Windows)
    }
    if (symlinkCreated) {
      const linkedHook = path.join(linkDir, "src", "hook.js");
      const symOut = execFileSync(process.execPath, [linkedHook], {
        input: JSON.stringify({
          invocationNum: 0,
          lastUserInput: `/agy-deck:stats today --brain-dir=${brainDir} --en`,
          transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/c1/transcript.jsonl",
        }),
        encoding: "utf8",
        env,
      });
      const symParsed = JSON.parse(symOut);
      assert.equal("terminationBehavior" in symParsed, false);
      assert.match(
        symParsed.injectSteps[0].systemMessage.systemMessage,
        /### ✦ agy-deck Usage Stats/
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("SQLite conversation_summaries attribution, symlink project merging, GFM-safe Markdown, and TUI state engine", () => {
  // parseFileUriToPath cross-platform checks
  assert.equal(parseFileUriToPath("file:///Users/dev/my%20repo"), "/Users/dev/my repo");
  assert.equal(parseFileUriToPath("file:///C:/Users/dev/proj").replace(/\\/g, "/"), "C:/Users/dev/proj");
  assert.equal(parseFileUriToPath("/plain/path"), "/plain/path");
  assert.equal(parseFileUriToPath(""), null);

  const tmpDir = makeTempDir();
  try {
    const geminiHome = path.join(tmpDir, ".gemini");
    const cliRoot = path.join(geminiHome, "antigravity-cli");
    const brainDir = path.join(cliRoot, "brain");
    const realRepo = path.join(tmpDir, "real-workspace");
    const tildeRepo = path.join(tmpDir, "demo~tilde~proj");
    fs.mkdirSync(realRepo, { recursive: true });
    fs.mkdirSync(tildeRepo, { recursive: true });
    fs.mkdirSync(brainDir, { recursive: true });

    const linkRepo = path.join(tmpDir, "link-workspace");
    let hasSymlink = false;
    try {
      fs.symlinkSync(realRepo, linkRepo, "dir");
      hasSymlink = true;
    } catch {
      // Skip symlink merge check on restricted Windows environments
    }

    const nowIso = new Date().toISOString();
    writeTranscript(brainDir, "conv-main", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: nowIso,
        input_tokens: 40_000,
        cache_read_tokens: 360_000,
        output_tokens: 4_000,
      },
    ]);
    writeTranscript(brainDir, "conv-link", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-low",
        created_at: nowIso,
        input_tokens: 20_000,
        cache_read_tokens: 180_000,
        output_tokens: 2_000,
      },
    ]);
    writeTranscript(brainDir, "conv-child", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-helium-xhigh",
        created_at: nowIso,
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 1_000,
      },
    ]);
    writeTranscript(brainDir, "conv-tilde", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "claude-opus-5-5-high",
        created_at: nowIso,
        input_tokens: 10_000,
        cache_read_tokens: 50_000,
        output_tokens: 1_000,
      },
    ]);
    writeTranscript(brainDir, "conv-orphan-sub", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-low",
        created_at: nowIso,
        input_tokens: 5_000,
        cache_read_tokens: 20_000,
        output_tokens: 500,
      },
    ]);

    const sqlite =
      typeof process.getBuiltinModule === "function" ? process.getBuiltinModule("node:sqlite") : null;
    if (sqlite?.DatabaseSync) {
      const dbPath = path.join(cliRoot, "conversation_summaries.db");
      const db = new sqlite.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          workspace_uris TEXT NOT NULL DEFAULT '[]',
          parent_conversation_id TEXT NOT NULL DEFAULT '',
          spawner_conversation_id TEXT NOT NULL DEFAULT '',
          non_top_level NUMERIC NOT NULL DEFAULT 0,
          title TEXT NOT NULL DEFAULT ''
        );
      `);
      const ins = db.prepare(
        "INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id, spawner_conversation_id, non_top_level, title) VALUES (?, ?, ?, ?, ?, ?)"
      );
      const toUri = (p) => `file://${p.startsWith("/") ? "" : "/"}${p.replace(/\\/g, "/")}`;
      ins.run("conv-main", JSON.stringify([toUri(realRepo)]), "", "", 0, "Main feature");
      ins.run("conv-link", JSON.stringify([toUri(hasSymlink ? linkRepo : realRepo)]), "", "", 0, "Via symlink");
      ins.run("conv-child", "[]", "conv-main", "", 1, "Child worker");
      ins.run("conv-tilde", JSON.stringify([toUri(tildeRepo)]), "", "", 0, "Tilde~test");
      ins.run("conv-orphan-sub", "[]", "", "", 1, "");
      db.close();

      const env = {
        ...process.env,
        AGY_GEMINI_HOME: geminiHome,
        XDG_CONFIG_HOME: path.join(tmpDir, "cfg"),
        XDG_CACHE_HOME: path.join(tmpDir, "cache"),
      };
      const report = collectUsageStats({ view: "daily", env, useCache: false });

      // conv-main + conv-link (symlink) + conv-child (inherited parent) MUST merge into one project!
      const mergedProj = report.projects.find((p) => p.label === "real-workspace");
      assert.ok(mergedProj, "Expected real-workspace project from SQLite");
      assert.equal(mergedProj.sessions, 3);

      // Orphan non_top_level session is classified as subagent/swarm rather than unknown
      assert.ok(report.projects.some((p) => p.label === "(子代理 / Swarm)"));
      assert.equal(report.projects.some((p) => p.label === "(未知项目)"), false);

      // Session title populated from SQLite
      const mainSess = report.sessions.find((s) => s.conversationId === "conv-main");
      assert.equal(mainSess?.title, "Main feature");

      // App-style SQLite schema (missing spawner_conversation_id & non_top_level, using
      // nesting_depth + conversation_parents) must still recover workspace, parent inheritance & titles!
      const appRoot = path.join(geminiHome, "antigravity");
      const appBrain = path.join(appRoot, "brain");
      writeTranscript(appBrain, "app-parent", [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-hydrogen-tiered-high",
          created_at: nowIso,
          input_tokens: 10_000,
          cache_read_tokens: 90_000,
          output_tokens: 1_000,
        },
      ]);
      writeTranscript(appBrain, "app-child", [
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-3.8-flash-medium",
          created_at: nowIso,
          input_tokens: 5_000,
          cache_read_tokens: 45_000,
          output_tokens: 500,
        },
      ]);
      const appDbPath = path.join(appRoot, "conversation_summaries.db");
      const appDb = new sqlite.DatabaseSync(appDbPath);
      appDb.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          workspace_uris TEXT NOT NULL DEFAULT '[]',
          parent_conversation_id TEXT NOT NULL DEFAULT '',
          nesting_depth INTEGER NOT NULL DEFAULT 0,
          title TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE conversation_parents (
          conversation_id TEXT PRIMARY KEY,
          parent_id TEXT NOT NULL
        );
      `);
      appDb
        .prepare(
          "INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id, nesting_depth, title) VALUES (?, ?, ?, ?, ?)"
        )
        .run("app-parent", JSON.stringify([toUri(realRepo)]), "", 0, "App Desktop Task");
      appDb
        .prepare(
          "INSERT INTO conversation_summaries (conversation_id, workspace_uris, parent_conversation_id, nesting_depth, title) VALUES (?, ?, ?, ?, ?)"
        )
        .run("app-child", "[]", "", 1, "");
      appDb
        .prepare("INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)")
        .run("app-child", "app-parent");
      appDb.close();

      const appReport = collectUsageStats({ view: "projects", source: "app", env, useCache: false });
      const appProj = appReport.projects.find((p) => p.label === "real-workspace");
      assert.ok(appProj, "Expected App SQLite schema without spawner_conversation_id to attribute real-workspace");
      assert.equal(appProj.sessions, 2);
      const appParentSess = appReport.sessions.find((s) => s.conversationId === "app-parent");
      assert.equal(appParentSess?.title, "App Desktop Task");
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Node-20-safe GFM strikethrough guard, CLI shorthand, hook subcommand, and TUI state engine run unconditionally", async () => {
  const tmpDir = makeTempDir();
  try {
    const geminiHome = path.join(tmpDir, "gemini");
    const cliRoot = path.join(geminiHome, "antigravity-cli");
    const brainDir = path.join(cliRoot, "brain");
    const nowIso = new Date().toISOString();

    fs.mkdirSync(cliRoot, { recursive: true });
    fs.writeFileSync(
      path.join(cliRoot, "history.jsonl"),
      `${JSON.stringify({ conversationId: "conv-tilde", workspace: "/Users/dev/tilde~repo~1", timestamp: Date.now() })}\n`,
      "utf8"
    );
    writeTranscript(brainDir, "conv-tilde", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: nowIso,
        input_tokens: 20_000,
        cache_read_tokens: 180_000,
        output_tokens: 2_000,
      },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "claude-opus-5-5-high",
        created_at: nowIso,
        input_tokens: 10_000,
        cache_read_tokens: 50_000,
        output_tokens: 1_000,
      },
    ]);

    const env = {
      ...process.env,
      AGY_GEMINI_HOME: geminiHome,
      XDG_CONFIG_HOME: path.join(tmpDir, "cfg"),
      XDG_CACHE_HOME: path.join(tmpDir, "cache"),
    };
    delete env.NO_COLOR;

    const report = collectUsageStats({ view: "daily", env, useCache: false });

    // GFM strikethrough guard: NO unescaped ~...~ outside backticks on any line of renderStatsMarkdown
    const md = renderStatsMarkdown(report, { config: { lang: "zh" } });
    for (const line of md.split("\n")) {
      const outsideCode = line.replace(/`[^`]*`/g, "").replace(/\\~/g, "");
      assert.equal(
        /~[^~]+~/.test(outsideCode),
        false,
        `GFM strikethrough hazard found on line: ${line}`
      );
    }
    assert.match(md, /快捷切换：/);
    assert.match(md, /agy-deck stats -i/);

    // CLI shorthand, --model <val> space syntax, hook subcommand & non-TTY TUI fallback
    const shOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "stats", "models", "30d", "--no-color"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(shOut, /Gemini Neon \(XHigh\)/);

    const modelFilterOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "stats", "models", "--model", "claude", "--no-color"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(modelFilterOut, /Claude Opus 5\.5 \(High\)/);
    assert.doesNotMatch(modelFilterOut, /Gemini Neon/);

    const tuiOut = stripAnsi(
      execFileSync(process.execPath, [CLI_ENTRY, "stats", "-i", "--no-color", "--en"], {
        encoding: "utf8",
        env,
      })
    );
    assert.match(tuiOut, /\[2 Daily\]/);
    assert.match(tuiOut, /Range: 7d/);
    assert.match(tuiOut, /Keys: ←\/→ or 1-7 View/);

    const hookCliOut = execFileSync(process.execPath, [CLI_ENTRY, "hook", "inject", "--en"], {
      encoding: "utf8",
      env,
    });
    assert.match(hookCliOut, /Updated hookMode = "inject"/);

    // Pure TUI state transitions + clearing initial --since/--until when switching range or today
    let st = createStatsTuiState({
      view: "daily",
      days: 7,
      since: "2026-12-01",
      until: "2026-12-15",
      source: "cli",
      lang: "zh",
    });
    assert.equal(st.view, "daily");
    assert.equal(st.since, "2026-12-01");

    st = applyStatsTuiKey(st, "5").state;
    assert.equal(st.view, "models");
    st = applyStatsTuiKey(st, "\x1b[C").state;
    assert.equal(st.view, "projects");
    st = applyStatsTuiKey(st, "\x1bOD").state;
    assert.equal(st.view, "models");
    st = applyStatsTuiKey(st, "1").state;
    assert.equal(st.view, "today");
    assert.equal(st.since, null);
    assert.equal(st.until, null);
    st = applyStatsTuiKey(st, "t").state;
    assert.equal(st.view, "daily");
    assert.equal(st.rangeId, "14d");
    st = applyStatsTuiKey(st, "s").state;
    assert.equal(st.source, "all");
    st = applyStatsTuiKey(st, "l").state;
    assert.equal(st.lang, "en");
    assert.equal(applyStatsTuiKey(st, "r").action, "refresh");
    assert.equal(applyStatsTuiKey(st, "q").action, "quit");
    assert.equal(applyStatsTuiKey(st, "\x03").action, "quit");
    assert.equal(STATS_TUI_VIEWS.length, 7);
    assert.ok(STATS_TUI_RANGES.some((r) => r.id === "all"));
    assert.ok(STATS_TUI_SOURCES.includes("all"));

    // Color rendering assertion: custom colors.text MUST emit ANSI truecolor sequence (regression for resolvedTheme.value bug)
    const coloredTable = renderStatsTable(report, {
      config: { lang: "en", noColor: false, colorLevel: "truecolor", colors: { text: "#123456" } },
      env,
    });
    assert.match(coloredTable, /\x1b\[38;2;18;52;86m/);
    const coloredTui = renderStatsTuiFrame(report, st, {
      config: { lang: "en", noColor: false, colorLevel: "truecolor", colors: { text: "#123456" } },
      env,
    });
    assert.match(coloredTui, /\x1b\[38;2;18;52;86mEN\x1b\[0m/);

    // Narrow 80-col table stays within 80 columns on every line
    const narrowTable = stripAnsi(
      renderStatsTable(report, { config: { lang: "en", noColor: true }, width: 80, env })
    );
    for (const line of narrowTable.split("\n")) {
      if (line.startsWith("✦") || line.startsWith("Est. Cost") || line.startsWith("↑Input") || line.startsWith("Top ")) {
        continue;
      }
      assert.ok(
        visibleWidth(line) <= 80,
        `Expected table line width <= 80, got ${visibleWidth(line)}: ${line}`
      );
    }

    // Crash-safe TUI cleanup restores cursor, exits alt screen, and disables raw mode on draw failure
    const writes = [];
    let rawModeCalls = [];
    const fakeStdin = {
      isTTY: true,
      setRawMode: (v) => rawModeCalls.push(v),
      resume: () => {},
      pause: () => {},
      on: () => {},
      removeListener: () => {},
    };
    const fakeStdout = {
      isTTY: true,
      write: (s) => writes.push(s),
      on: () => {},
      removeListener: () => {},
    };
    await assert.rejects(
      runStatsTui({
        initialState: st,
        loadReport: () => {
          throw new Error("boom");
        },
        stdin: fakeStdin,
        stdout: fakeStdout,
      }),
      /boom/
    );
    assert.deepEqual(rawModeCalls, [true, false]);
    assert.ok(writes.some((w) => w.includes("\x1b[?25h\x1b[?1049l")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("v0.4.1 hardening: totals consistency, CHECKPOINT tokens, project overflow/disambiguation, cache pruning, hook clamping & validation", async () => {
  const tmpDir = makeTempDir();
  try {
    const geminiHome = path.join(tmpDir, "gemini");
    const cliRoot = path.join(geminiHome, "antigravity-cli");
    const appRoot = path.join(geminiHome, "antigravity");
    const cliBrain = path.join(cliRoot, "brain");
    const appBrain = path.join(appRoot, "brain");
    const cacheDir = path.join(tmpDir, "cache");
    const cachePath = path.join(cacheDir, "stats-cache.json");
    const nowIso = new Date().toISOString();

    fs.mkdirSync(cliRoot, { recursive: true });
    const historyLines = [];

    // 1. 0-token abandoned session must NOT inflate totals.sessions or totals.turns
    writeTranscript(cliBrain, "conv-abandoned", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
    ]);

    // 2. CHECKPOINT compaction call with real tokens must be counted
    writeTranscript(cliBrain, "conv-checkpoint", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-hydrogen-tiered-high",
        created_at: nowIso,
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 1_000,
      },
      {
        type: "CHECKPOINT",
        created_at: nowIso,
        input_tokens: 5_000,
        cache_read_tokens: 50_000,
        output_tokens: 500,
      },
    ]);
    historyLines.push(JSON.stringify({ conversationId: "conv-checkpoint", workspace: "/work/alpha/demo-kit" }));

    // 3. Colliding project basename + 20 extra projects to test disambiguation, overflow row & hook inject clamping
    writeTranscript(cliBrain, "conv-dup", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-3.8-flash-medium",
        created_at: nowIso,
        input_tokens: 8_000,
        cache_read_tokens: 32_000,
        output_tokens: 800,
      },
    ]);
    historyLines.push(JSON.stringify({ conversationId: "conv-dup", workspace: "/work/beta/demo-kit" }));

    for (let i = 1; i <= 18; i++) {
      const id = `conv-p-${String(i).padStart(2, "0")}`;
      writeTranscript(cliBrain, id, [
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-neon-xhigh",
          created_at: nowIso,
          input_tokens: 1000 * i,
          cache_read_tokens: 5000 * i,
          output_tokens: 200 * i,
        },
      ]);
      historyLines.push(JSON.stringify({ conversationId: id, workspace: `/work/proj/app-${i}` }));
    }
    fs.writeFileSync(path.join(cliRoot, "history.jsonl"), `${historyLines.join("\n")}\n`, "utf8");

    // Also write one App transcript so --source=all pruning is tested
    const appConvPath = writeTranscript(appBrain, "conv-app-prune", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "MODEL_PLACEHOLDER_M535",
        created_at: nowIso,
        input_tokens: 2_000,
        cache_read_tokens: 8_000,
        output_tokens: 300,
      },
    ]);

    const env = { ...process.env, AGY_GEMINI_HOME: geminiHome, XDG_CACHE_HOME: cacheDir };
    const rep = collectUsageStats({ view: "monthly", all: true, source: "cli", env, cachePath });

    // Totals match sum of monthly rows (0-token abandoned session excluded!)
    const monthlySessSum = rep.monthly.reduce((s, r) => s + r.sessions, 0);
    const monthlyTurnsSum = rep.monthly.reduce((s, r) => s + r.turns, 0);
    assert.equal(rep.totals.sessions, 20);
    assert.equal(rep.totals.sessions, monthlySessSum);
    assert.equal(rep.totals.turns, 20);
    assert.equal(rep.totals.turns, monthlyTurnsSum);
    // CHECKPOINT call counted on conv-checkpoint (2 calls total: 1 planner + 1 checkpoint)
    const cpSess = rep.sessions.find((s) => s.conversationId === "conv-checkpoint");
    assert.equal(cpSess.calls, 2);
    assert.equal(cpSess.inputTokens, 15_000);
    assert.equal(cpSess.cacheReadTokens, 140_000);

    // Colliding basenames disambiguated as alpha/demo-kit & beta/demo-kit
    assert.ok(rep.projects.some((p) => p.label === "alpha/demo-kit"));
    assert.ok(rep.projects.some((p) => p.label === "beta/demo-kit"));

    // Projects overflow row in both terminal table & Markdown when > limit
    const projRep = { ...rep, meta: { ...rep.meta, view: "projects" } };
    const projTableZh = stripAnsi(renderStatsTable(projRep, { config: { lang: "zh", noColor: true }, limit: 5 }));
    assert.match(projTableZh, /… 其他 15 个项目/);
    const projMdEn = renderStatsMarkdown(projRep, { config: { lang: "en" }, limit: 5 });
    assert.match(projMdEn, /… 15 more projects/);

    // Model display formatting & token formatting trailing zero strip
    assert.equal(formatModelDisplayName("gemini-4-hydrogen-tiered-high"), "Gemini Hydrogen (High)");
    assert.equal(formatModelDisplayName("gemini-3.8-flash-medium"), "Gemini 3.8 Flash (Medium)");
    assert.equal(formatModelDisplayName("claude-opus-4-6-high"), "Claude Opus 4.6 (High)");
    assert.equal(formatModelDisplayName("MODEL_PLACEHOLDER_M535"), "Placeholder (M535)");
    assert.equal(formatStatsTokens(1_400_000_000), "1.4B");
    assert.equal(formatStatsTokens(1_000_000_000), "1B");

    // Cache pruning works for --source=all AND --brain-dir does not pollute global stats-cache.json
    collectUsageStats({ view: "monthly", all: true, source: "all", env, cachePath });
    let cacheObj = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    assert.ok(Object.hasOwn(cacheObj.files, "app:conv-app-prune"));
    fs.rmSync(path.dirname(path.dirname(path.dirname(appConvPath))), { recursive: true, force: true });
    collectUsageStats({ view: "monthly", all: true, source: "all", env, cachePath });
    cacheObj = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    assert.equal(Object.hasOwn(cacheObj.files, "app:conv-app-prune"), false);

    // Ad-hoc --brain-dir must NOT write custom:* entries into global cache
    const customBrain = path.join(tmpDir, "adhoc-brain");
    writeTranscript(customBrain, "conv-adhoc", [
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: nowIso },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: nowIso,
        input_tokens: 1_000,
        output_tokens: 100,
      },
    ]);
    collectUsageStats({ view: "daily", brainDir: customBrain, env });
    const globalCache = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    assert.equal(Object.keys(globalCache.files).some((k) => k.startsWith("custom:")), false);

    // Strict hook argument validation: invalid --since / --source / swallowed flag return null (pass to LLM)
    assert.equal(parseLocalSlashCommand("/stats --since=yesterday"), null);
    assert.equal(parseLocalSlashCommand("/stats --source=bogus"), null);
    assert.equal(parseLocalSlashCommand("/stats --project --json"), null);
    assert.equal(parseLocalSlashCommand("/stats --model --json"), null);

    // Anchored surface detection: workspace folder named antigravity-cli-demo is NOT classified as CLI
    assert.equal(
      detectAntigravitySurface({ transcriptPath: "/Users/dev/code/antigravity-cli-demo/notes.md" }),
      "unknown"
    );

    // Windows case-insensitive main entry detection
    assert.equal(
      pathsReferToSameFile("C:\\Users\\Dev\\src\\hook.js", "c:\\users\\dev\\src\\hook.js", {
        platform: "win32",
      }),
      true
    );

    // CLI hook inject mode trims --json to active view & enforces MAX_INJECT_CHARS cap
    const cliInjectJson = await handlePreInvocationHook(
      {
        invocationNum: 0,
        lastUserInput: "/stats projects --json --limit=5",
        transcriptPath: "/Users/dev/.gemini/antigravity-cli/brain/c1/transcript.jsonl",
      },
      { env }
    );
    const sysMsg = cliInjectJson.injectSteps[0].systemMessage.systemMessage;
    assert.ok(sysMsg.length <= MAX_INJECT_CHARS + 600);
    assert.match(sysMsg, /"truncated": true/);
    assert.doesNotMatch(sysMsg, /"sessions": \[/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
