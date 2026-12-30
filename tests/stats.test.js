import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripAnsi, visibleWidth } from "../src/ansi.js";
import { handlePreInvocationHook, parseLocalSlashCommand } from "../src/hook.js";
import { computeUsageCostDetails } from "../src/pricing.js";
import {
  collectUsageStats,
  formatLocalDateKey,
  formatModelDisplayName,
  formatStatsCsv,
  renderStatsMarkdown,
  renderStatsTable,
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
  assert.equal(parseLocalSlashCommand("/agy-deck set theme dracula")?.opts.value, "dracula");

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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
