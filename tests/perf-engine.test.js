import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parsePayload, samplePayload } from "../src/parse.js";
import { clampPct } from "../src/quota.js";
import { loadState } from "../src/state.js";
import {
  PARSED_SCHEMA_VERSION,
  analyzeTranscriptFile,
  createTranscriptState,
  feedTranscriptLines,
  finalizeTranscriptState,
  parseTranscriptText,
  peekTurnCursor,
  resolveTurnMetrics,
} from "../src/transcript.js";

function makeTempDir() {
  const base = process.env.TMPDIR || os.tmpdir();
  return fs.mkdtempSync(path.join(base, "agy-solbar-perf."));
}

function isoAt(baseMs, offsetSec) {
  return new Date(baseMs + offsetSec * 1000).toISOString();
}

function jsonl(entries) {
  return `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
}

function assertMetricsEqual(actual, expected, label = "") {
  const prefix = label ? `${label}: ` : "";
  assert.equal(actual.sessionDurationSec, expected.sessionDurationSec, `${prefix}sessionDurationSec`);
  assert.equal(actual.turnCount, expected.turnCount, `${prefix}turnCount`);
  assert.equal(actual.cacheRemainingSec, expected.cacheRemainingSec, `${prefix}cacheRemainingSec`);
  assert.equal(actual.cacheExpiresAtMs, expected.cacheExpiresAtMs, `${prefix}cacheExpiresAtMs`);
  assert.equal(actual.lastTurnTokenDelta, expected.lastTurnTokenDelta, `${prefix}lastTurnTokenDelta`);
  assert.equal(actual.lastTurnCompacted, expected.lastTurnCompacted, `${prefix}lastTurnCompacted`);
  assert.equal(actual.lastTurnDurationSec, expected.lastTurnDurationSec, `${prefix}lastTurnDurationSec`);
  assert.equal(actual.completedTurnIndex, expected.completedTurnIndex, `${prefix}completedTurnIndex`);
  assert.equal(actual.currentTurnStartMs, expected.currentTurnStartMs, `${prefix}currentTurnStartMs`);
  assert.deepEqual(actual.sessionUsage, expected.sessionUsage, `${prefix}sessionUsage`);
  assert.deepEqual(actual.lastTurnUsage, expected.lastTurnUsage, `${prefix}lastTurnUsage`);

  if (expected.cacheHitPct === null) {
    assert.equal(actual.cacheHitPct, null, `${prefix}cacheHitPct`);
  } else {
    assert.ok(Math.abs(actual.cacheHitPct - expected.cacheHitPct) < 1e-6, `${prefix}cacheHitPct`);
  }
  if (expected.lastTurnTps === null) {
    assert.equal(actual.lastTurnTps, null, `${prefix}lastTurnTps`);
  } else {
    assert.ok(Math.abs(actual.lastTurnTps - expected.lastTurnTps) < 1e-6, `${prefix}lastTurnTps`);
  }
  if (expected.sessionCostUsd === null) {
    assert.equal(actual.sessionCostUsd, null, `${prefix}sessionCostUsd`);
  } else {
    assert.ok(
      Math.abs(actual.sessionCostUsd - expected.sessionCostUsd) < 1e-9,
      `${prefix}sessionCostUsd`
    );
  }
  if (expected.lastTurnCostUsd === null) {
    assert.equal(actual.lastTurnCostUsd, null, `${prefix}lastTurnCostUsd`);
  } else {
    assert.ok(
      Math.abs(actual.lastTurnCostUsd - expected.lastTurnCostUsd) < 1e-9,
      `${prefix}lastTurnCostUsd`
    );
  }
}

test("incremental byte-offset parsing matches full parse across appends, pending tool calls, Chinese UTF-8, and partial lines", (t) => {
  const tmpDir = makeTempDir();
  try {
    const file = path.join(tmpDir, "transcript.jsonl");
    const t0 = Date.parse("2026-12-30T08:00:00Z");

    // Chunk 1: Turn 1 complete + Turn 2 started with a tool-calling PLANNER_RESPONSE left pending across the append boundary
    const chunk1 = jsonl([
      {
        step_index: 0,
        type: "USER_INPUT",
        source: "USER_EXPLICIT",
        created_at: isoAt(t0, 0),
        text: "你好，请分析性能瓶颈 🚀",
      },
      {
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: isoAt(t0, 2),
        input_tokens: 4000,
        cache_read_tokens: 16000,
        output_tokens: 800,
        tool_calls: [{ name: "read_file" }],
      },
      {
        step_index: 2,
        type: "GENERIC",
        status: "DONE",
        created_at: isoAt(t0, 10),
        content: "中文工具输出内容：".repeat(200),
      },
      {
        step_index: 3,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "gemini-4-neon-xhigh",
        created_at: isoAt(t0, 20),
        input_tokens: 2000,
        cache_read_tokens: 22000,
        output_tokens: 600,
      },
      {
        step_index: 4,
        type: "USER_INPUT",
        source: "USER_EXPLICIT",
        created_at: isoAt(t0, 40),
        text: "第二轮：继续排查中文多字节边界问题",
      },
      {
        step_index: 5,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        model: "claude-opus-5-5-high",
        created_at: isoAt(t0, 42),
        input_tokens: 3000,
        cache_read_tokens: 30000,
        output_tokens: 1200,
        tool_calls: [{ name: "run_command" }],
      },
    ]);

    fs.writeFileSync(file, chunk1);
    const r1 = analyzeTranscriptFile(file, null);
    assert.equal(r1.changed, true);
    assert.equal(r1.parsed.schemaVersion, PARSED_SCHEMA_VERSION);
    assert.equal(r1.cache.byteOffset, Buffer.byteLength(chunk1, "utf8"));
    assert.ok(r1.parsed.pendingToolPlanner);
    assert.deepEqual(r1.parsed.pendingToolPlanner, {
      startMs: t0 + 42_000,
      outputTokens: 1200,
      turnIndex: 2,
    });

    // Simulate JSON round-trip persistence through state.json (proves zero object-reference reliance)
    let persistedCache = JSON.parse(JSON.stringify(r1.cache));

    // Fast path 1: unchanged file must not invoke fs.readSync at all
    let bytesReadCalls = [];
    const origReadSync = fs.readSync;
    const readTracker = t.mock.method(fs, "readSync", function (fd, buf, offset, len, pos) {
      bytesReadCalls.push({ len, pos });
      return origReadSync.call(fs, fd, buf, offset, len, pos);
    });

    const rUnchanged = analyzeTranscriptFile(file, persistedCache);
    assert.equal(rUnchanged.changed, false);
    assert.equal(bytesReadCalls.length, 0);

    // Chunk 2: append GENERIC tool result + partial UTF-8 line split right in the middle of a 3-byte Chinese character ("中" = 0xe4 0xb8 0xad)
    const toolLine = `${JSON.stringify({
      step_index: 6,
      type: "GENERIC",
      status: "DONE",
      created_at: isoAt(t0, 50),
      content: "增量工具返回：处理完成",
    })}\n`;
    const finalLineStr = `${JSON.stringify({
      step_index: 7,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      model: "claude-opus-5-5-high",
      created_at: isoAt(t0, 60),
      input_tokens: 1500,
      cache_read_tokens: 40500,
      output_tokens: 900,
      note: "中文总结与增量校验",
    })}\n`;
    const finalLineBuf = Buffer.from(finalLineStr, "utf8");
    const zhBytePos = finalLineBuf.indexOf(Buffer.from("中", "utf8"));
    assert.ok(zhBytePos > 0);
    // Split right after the first 2 bytes of the 3-byte UTF-8 character "中"
    const partialHead = finalLineBuf.subarray(0, zhBytePos + 2);
    const partialTail = finalLineBuf.subarray(zhBytePos + 2);

    const chunk2Buf = Buffer.concat([Buffer.from(toolLine, "utf8"), partialHead]);
    fs.appendFileSync(file, chunk2Buf);

    bytesReadCalls = [];
    const r2 = analyzeTranscriptFile(file, persistedCache);
    assert.equal(r2.changed, true);
    // Must only read the newly appended bytes, starting at persistedCache.byteOffset
    assert.equal(bytesReadCalls.length, 1);
    assert.equal(bytesReadCalls[0].pos, persistedCache.byteOffset);
    assert.equal(bytesReadCalls[0].len, chunk2Buf.length);
    // byteOffset must advance ONLY past toolLine, NOT into partialHead
    const expectedOffsetAfterTool = persistedCache.byteOffset + Buffer.byteLength(toolLine, "utf8");
    assert.equal(r2.cache.byteOffset, expectedOffsetAfterTool);
    assert.equal(r2.cache.size, persistedCache.size + chunk2Buf.length);
    // Pending tool planner from Chunk 1 must have been resolved by toolLine in Chunk 2
    assert.equal(r2.parsed.pendingToolPlanner, null);
    assert.equal(r2.parsed.turns[1].measuredOutputTokens, 1200);
    assert.equal(r2.parsed.turns[1].measuredModelMs, 8000);

    // Unchanged call while partial trailing line sits on disk still hits Fast path 1
    persistedCache = JSON.parse(JSON.stringify(r2.cache));
    bytesReadCalls = [];
    const r2Idle = analyzeTranscriptFile(file, persistedCache);
    assert.equal(r2Idle.changed, false);
    assert.equal(bytesReadCalls.length, 0);

    // Chunk 3: complete the split UTF-8 line + newline
    fs.appendFileSync(file, partialTail);
    bytesReadCalls = [];
    const r3 = analyzeTranscriptFile(file, persistedCache);
    assert.equal(r3.changed, true);
    // Must read from expectedOffsetAfterTool (start of finalLineBuf), covering the entire completed line
    assert.equal(bytesReadCalls.length, 1);
    assert.equal(bytesReadCalls[0].pos, expectedOffsetAfterTool);
    assert.equal(bytesReadCalls[0].len, finalLineBuf.length);
    assert.equal(r3.cache.byteOffset, expectedOffsetAfterTool + finalLineBuf.length);

    readTracker.mock.restore();

    // Verify 100% parity with full parseTranscriptText for both idle and working states
    const fullText = fs.readFileSync(file, "utf8");
    const fullParsed = parseTranscriptText(fullText);
    const nowMs = t0 + 120_000;
    const observedTurnEndMs = t0 + 66_000;

    for (const agentState of ["idle", "working"]) {
      assertMetricsEqual(
        resolveTurnMetrics(r3.parsed, { agentState, nowMs, observedTurnEndMs }),
        resolveTurnMetrics(fullParsed, { agentState, nowMs, observedTurnEndMs }),
        `append parity (${agentState})`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("incremental append handles CHECKPOINT compaction, truncation, inode rotation, and schema upgrade fallbacks", () => {
  const tmpDir = makeTempDir();
  try {
    const file = path.join(tmpDir, "compact.jsonl");
    const t0 = Date.parse("2026-12-30T09:00:00Z");

    const part1 = jsonl([
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, 0) },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, 10),
        input_tokens: 10000,
        cache_read_tokens: 490000,
        output_tokens: 4000,
      },
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, 30) },
    ]);
    fs.writeFileSync(file, part1);
    const res1 = analyzeTranscriptFile(file, null);

    // Append CHECKPOINT + post-compact planner calls
    const part2 = jsonl([
      {
        type: "CHECKPOINT",
        source: "SYSTEM",
        status: "DONE",
        created_at: isoAt(t0, 35),
      },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, 40),
        input_tokens: 25000,
        cache_read_tokens: 0,
        output_tokens: 500,
        tool_calls: [{ name: "read_file" }],
      },
      {
        type: "GENERIC",
        status: "DONE",
        created_at: isoAt(t0, 44),
        content: "tool result",
      },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, 55),
        input_tokens: 3000,
        cache_read_tokens: 87000,
        output_tokens: 1000,
      },
    ]);
    fs.appendFileSync(file, part2);
    const res2 = analyzeTranscriptFile(file, JSON.parse(JSON.stringify(res1.cache)));

    const fullParsed = parseTranscriptText(part1 + part2);
    const nowMs = t0 + 90_000;
    const incMetrics = resolveTurnMetrics(res2.parsed, { agentState: "idle", nowMs });
    const fullMetrics = resolveTurnMetrics(fullParsed, { agentState: "idle", nowMs });
    assert.equal(incMetrics.lastTurnCompacted, true);
    assert.equal(incMetrics.lastTurnTokenDelta, 66000);
    assertMetricsEqual(incMetrics, fullMetrics, "checkpoint append");

    // Truncation fallback: overwrite with smaller 1-turn transcript -> must full re-parse cleanly
    const shorter = jsonl([
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, 200) },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, 210),
        input_tokens: 2000,
        cache_read_tokens: 8000,
        output_tokens: 500,
      },
    ]);
    fs.writeFileSync(file, shorter);
    const resTrunc = analyzeTranscriptFile(file, res2.cache);
    assert.equal(resTrunc.changed, true);
    assert.equal(resTrunc.parsed.turnCount, 1);
    assert.equal(resTrunc.cache.byteOffset, Buffer.byteLength(shorter, "utf8"));
    assertMetricsEqual(
      resolveTurnMetrics(resTrunc.parsed, { agentState: "idle", nowMs: t0 + 250_000 }),
      resolveTurnMetrics(parseTranscriptText(shorter), { agentState: "idle", nowMs: t0 + 250_000 }),
      "truncation fallback"
    );

    // Rotation fallback: replace with a brand new file (new inode) that is larger than previous size
    const rotatedTmp = path.join(tmpDir, "rotated.jsonl");
    const rotatedContent = jsonl([
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, 300) },
      {
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, 315),
        input_tokens: 5000,
        cache_read_tokens: 25000,
        output_tokens: 1000,
        note: "brand new inode file longer than shorter",
      },
    ]);
    fs.writeFileSync(rotatedTmp, rotatedContent);
    fs.renameSync(rotatedTmp, file);
    const resRotated = analyzeTranscriptFile(file, resTrunc.cache);
    assert.equal(resRotated.changed, true);
    assert.equal(resRotated.parsed.turnCount, 1);
    assert.equal(resRotated.parsed.sessionStartMs, t0 + 300_000);
    assertMetricsEqual(
      resolveTurnMetrics(resRotated.parsed, { agentState: "idle", nowMs: t0 + 350_000 }),
      resolveTurnMetrics(parseTranscriptText(rotatedContent), {
        agentState: "idle",
        nowMs: t0 + 350_000,
      }),
      "inode rotation fallback"
    );

    // Old schema (v4) cache forces clean full re-parse and upgrades to v5
    const staleV4Cache = {
      path: file,
      mtimeMs: resRotated.cache.mtimeMs,
      size: resRotated.cache.size,
      parsed: { schemaVersion: 4, turnCount: 999, turns: [] },
    };
    const resUpgraded = analyzeTranscriptFile(file, staleV4Cache);
    assert.equal(resUpgraded.changed, true);
    assert.equal(resUpgraded.parsed.schemaVersion, PARSED_SCHEMA_VERSION);
    assert.equal(resUpgraded.parsed.turnCount, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("3-turn rolling cache caps stored turns while keeping turnCount and metrics exact over 12 turns", () => {
  const tmpDir = makeTempDir();
  try {
    const file = path.join(tmpDir, "rolling.jsonl");
    const t0 = Date.parse("2026-12-30T10:00:00Z");

    let fullText = "";
    let cache = null;

    for (let turn = 1; turn <= 12; turn++) {
      const startSec = (turn - 1) * 60;
      const chunk = jsonl([
        {
          type: "USER_INPUT",
          source: "USER_EXPLICIT",
          created_at: isoAt(t0, startSec),
        },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: turn % 2 === 0 ? "claude-opus-5-5-high" : "gemini-4-neon-xhigh",
          created_at: isoAt(t0, startSec + 5),
          input_tokens: 1000 + turn * 100,
          cache_read_tokens: turn * 10_000,
          output_tokens: 400,
          tool_calls: [{ name: "read_file" }],
        },
        {
          type: "GENERIC",
          status: "DONE",
          created_at: isoAt(t0, startSec + 9),
          content: `tool output for turn ${turn}`,
        },
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: turn % 2 === 0 ? "claude-opus-5-5-high" : "gemini-4-neon-xhigh",
          created_at: isoAt(t0, startSec + 20),
          input_tokens: 500 + turn * 50,
          cache_read_tokens: turn * 10_000 + 2000,
          output_tokens: 600,
        },
      ]);

      fs.appendFileSync(file, chunk);
      fullText += chunk;

      const res = analyzeTranscriptFile(file, cache ? JSON.parse(JSON.stringify(cache)) : null);
      cache = res.cache;

      assert.equal(res.parsed.turnCount, turn);
      assert.ok(res.parsed.turns.length <= 3, `turn ${turn} stored ${res.parsed.turns.length} turns`);
      if (turn >= 3) {
        assert.deepEqual(
          res.parsed.turns.map((x) => x.index),
          [turn - 2, turn - 1, turn]
        );
      }

      const fullParsed = parseTranscriptText(fullText);
      // Direct parseTranscriptText keeps all turns for backward compatibility
      assert.equal(fullParsed.turns.length, turn);

      const nowMs = t0 + (startSec + 45) * 1000;
      for (const agentState of ["idle", "working"]) {
        assertMetricsEqual(
          resolveTurnMetrics(res.parsed, { agentState, nowMs }),
          resolveTurnMetrics(fullParsed, { agentState, nowMs }),
          `turn ${turn} (${agentState})`
        );
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("reusable accumulator helpers, clampPct export, samplePayload re-export, and peekTurnCursor work cleanly", () => {
  assert.equal(clampPct(-5), 0);
  assert.equal(clampPct(42.5), 42.5);
  assert.equal(clampPct(150), 100);
  assert.equal(clampPct(Number.NaN), null);
  assert.equal(clampPct("50"), null);

  assert.equal(samplePayload("fresh").context_window.used_percentage, 0);
  assert.equal(samplePayload("claude").model.quota_bucket, "3p-weekly");

  assert.deepEqual(peekTurnCursor(null, "idle"), {
    completedTurnIndex: 0,
    currentTurnStartMs: null,
  });

  const t0 = Date.parse("2026-12-30T11:00:00Z");
  const acc = createTranscriptState();
  for (let i = 1; i <= 5; i++) {
    const start = (i - 1) * 30;
    const isLastIncomplete = i === 5;
    const batch = [
      JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, start) }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: isoAt(t0, start + 10),
        input_tokens: 1000,
        cache_read_tokens: i * 5000,
        output_tokens: 300,
        ...(isLastIncomplete ? { tool_calls: [{ name: "read_file" }] } : {}),
      }),
    ];
    feedTranscriptLines(acc, batch, i === 1);
  }

  const compact = finalizeTranscriptState(acc, { maxRecentTurns: 3 });
  assert.equal(compact.turnCount, 5);
  assert.equal(compact.turns.length, 3);
  assert.deepEqual(
    compact.turns.map((x) => x.index),
    [3, 4, 5]
  );

  // Turn 5 has tool_calls so isComplete === false -> completedTurnIndex is 4 even when idle
  assert.deepEqual(peekTurnCursor(compact, "idle"), {
    completedTurnIndex: 4,
    currentTurnStartMs: t0 + 120_000,
  });
  assert.deepEqual(peekTurnCursor(compact, "working"), {
    completedTurnIndex: 4,
    currentTurnStartMs: t0 + 120_000,
  });

  // Matches resolveTurnMetrics cursor fields identically
  const metrics = resolveTurnMetrics(compact, { agentState: "idle", nowMs: t0 + 150_000 });
  assert.equal(metrics.completedTurnIndex, 4);
  assert.equal(metrics.currentTurnStartMs, t0 + 120_000);
});

test("parsePayload single-pass turn resolution and idle state.json write suppression work cleanly", () => {
  const tmpDir = makeTempDir();
  try {
    const statePath = path.join(tmpDir, "state.json");
    const transcriptFile = path.join(tmpDir, "transcript.jsonl");
    const t0 = Date.parse("2026-12-30T12:00:00Z");

    // Initial turn in transcript
    fs.writeFileSync(
      transcriptFile,
      jsonl([
        { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: isoAt(t0, 0) },
      ])
    );

    const basePayload = {
      conversation_id: "conv-idle-opt",
      cwd: tmpDir,
      transcript_path: transcriptFile,
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "working",
      cycle_mode: "auto",
      dangerously_skip_permissions: false,
      context_window: {
        context_window_size: 1_048_576,
        total_input_tokens: 100_000,
        total_output_tokens: 500,
        used_percentage: 20,
      },
      quota: {
        "gemini-5h": {
          remaining_fraction: 0.9,
          reset_time: "2026-12-30T17:00:00Z",
        },
      },
    };

    // Tick 1 (working)
    parsePayload(basePayload, { persistState: true, stateFilePath: statePath, nowMs: t0 });

    // Complete turn in transcript (incremental append)
    fs.appendFileSync(
      transcriptFile,
      jsonl([
        {
          type: "PLANNER_RESPONSE",
          status: "DONE",
          model: "gemini-4-neon-xhigh",
          created_at: isoAt(t0, 0),
          input_tokens: 2000,
          cache_read_tokens: 98000,
          output_tokens: 1200,
        },
      ])
    );

    // Tick 2 (idle at +10s): single-pass resolveTurnMetrics still receives observedTurnEndMs for TPS (1200 / 10s = 120 tok/s)
    const idlePayload = {
      ...basePayload,
      agent_state: "idle",
      context_window: {
        ...basePayload.context_window,
        total_input_tokens: 101_200,
        total_output_tokens: 1700,
        used_percentage: 20.2,
      },
    };
    const tIdle = t0 + 10_000;
    const vmIdle = parsePayload(idlePayload, {
      persistState: true,
      stateFilePath: statePath,
      nowMs: tIdle,
    });
    assert.ok(Math.abs(vmIdle.session.lastTurnTps - 120) < 0.01);
    assert.equal(vmIdle.session.turns, 1);

    const savedAfterIdle = loadState(statePath);
    assert.equal(
      savedAfterIdle.conversations["conv-idle-opt"].transcriptCache.byteOffset,
      fs.statSync(transcriptFile).size
    );
    assert.equal(savedAfterIdle.conversations["conv-idle-opt"].lastSnapshot.savedAtMs, tIdle);

    // Set file mtime explicitly in the past so any rewrite is unmistakable
    const sentinelTime = new Date(t0 - 60_000);
    fs.utimesSync(statePath, sentinelTime, sentinelTime);
    const mtimeBefore = fs.statSync(statePath).mtimeMs;

    // Tick 3: identical idle payload at +20s -> must NOT rewrite state.json!
    const vmUnchanged20s = parsePayload(idlePayload, {
      persistState: true,
      stateFilePath: statePath,
      nowMs: tIdle + 20_000,
    });
    assert.ok(Math.abs(vmUnchanged20s.session.lastTurnTps - 120) < 0.01);
    assert.equal(fs.statSync(statePath).mtimeMs, mtimeBefore);

    // Tick 4: identical idle payload at +65s when quota has absolute reset_time ->
    // lastSnapshot.savedAtMs must NOT be refreshed by any timer!
    parsePayload(idlePayload, {
      persistState: true,
      stateFilePath: statePath,
      nowMs: tIdle + 65_000,
    });
    assert.equal(
      loadState(statePath).conversations["conv-idle-opt"].lastSnapshot.savedAtMs,
      tIdle
    );

    // Tick 5: real change in quota remaining_fraction DOES trigger immediate snapshot update
    const tQuotaChange = tIdle + 75_000;
    parsePayload(
      {
        ...idlePayload,
        quota: {
          "gemini-5h": {
            remaining_fraction: 0.85,
            reset_time: "2026-12-30T17:00:00Z",
          },
        },
      },
      { persistState: true, stateFilePath: statePath, nowMs: tQuotaChange }
    );
    assert.equal(
      loadState(statePath).conversations["conv-idle-opt"].lastSnapshot.savedAtMs,
      tQuotaChange
    );

    // Separate conversation with relative-only quota (no reset_time string):
    // suppressed at +20s, refreshed at +60s
    const relConvPayload = {
      conversation_id: "conv-rel-quota",
      cwd: tmpDir,
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_048_576,
        total_input_tokens: 50_000,
        used_percentage: 10,
      },
      quota: {
        "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 10_000 },
      },
    };
    const tRel0 = t0 + 200_000;
    parsePayload(relConvPayload, { persistState: true, stateFilePath: statePath, nowMs: tRel0 });
    fs.utimesSync(statePath, sentinelTime, sentinelTime);
    const relMtime0 = fs.statSync(statePath).mtimeMs;

    // +20s with only ticking reset_in_seconds -> NO write!
    parsePayload(
      {
        ...relConvPayload,
        quota: {
          "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 9_980 },
        },
      },
      { persistState: true, stateFilePath: statePath, nowMs: tRel0 + 20_000 }
    );
    assert.equal(fs.statSync(statePath).mtimeMs, relMtime0);

    // +60s -> relative quota lacks reset_time, so 60s refresh triggers
    parsePayload(
      {
        ...relConvPayload,
        quota: {
          "gemini-5h": { remaining_fraction: 0.9, reset_in_seconds: 9_940 },
        },
      },
      { persistState: true, stateFilePath: statePath, nowMs: tRel0 + 60_000 }
    );
    assert.equal(
      loadState(statePath).conversations["conv-rel-quota"].lastSnapshot.savedAtMs,
      tRel0 + 60_000
    );

    // Conversation without quota at all: unchanged at +20s AND +120s -> ZERO writes!
    const noQuotaPayload = {
      conversation_id: "conv-no-quota",
      cwd: tmpDir,
      model: { id: "gemini-4-neon-xhigh", display_name: "Gemini Neon (XHigh)" },
      agent_state: "idle",
      cycle_mode: "auto",
      context_window: {
        context_window_size: 1_048_576,
        total_input_tokens: 50_000,
        used_percentage: 10,
      },
    };
    const tNq0 = t0 + 400_000;
    parsePayload(noQuotaPayload, { persistState: true, stateFilePath: statePath, nowMs: tNq0 });
    fs.utimesSync(statePath, sentinelTime, sentinelTime);
    const nqMtime0 = fs.statSync(statePath).mtimeMs;

    parsePayload(noQuotaPayload, { persistState: true, stateFilePath: statePath, nowMs: tNq0 + 20_000 });
    assert.equal(fs.statSync(statePath).mtimeMs, nqMtime0);
    parsePayload(noQuotaPayload, { persistState: true, stateFilePath: statePath, nowMs: tNq0 + 120_000 });
    assert.equal(fs.statSync(statePath).mtimeMs, nqMtime0);

    // Real field changes (cycle_mode, yolo, model.id) DO trigger snapshot rewrites immediately
    const tCycle = tNq0 + 130_000;
    parsePayload(
      { ...noQuotaPayload, cycle_mode: "plan" },
      { persistState: true, stateFilePath: statePath, nowMs: tCycle }
    );
    assert.equal(
      loadState(statePath).conversations["conv-no-quota"].lastSnapshot.savedAtMs,
      tCycle
    );

    const tYolo = tNq0 + 135_000;
    parsePayload(
      { ...noQuotaPayload, cycle_mode: "plan", dangerously_skip_permissions: true },
      { persistState: true, stateFilePath: statePath, nowMs: tYolo }
    );
    assert.equal(
      loadState(statePath).conversations["conv-no-quota"].lastSnapshot.savedAtMs,
      tYolo
    );

    const tModel = tNq0 + 140_000;
    parsePayload(
      {
        ...noQuotaPayload,
        cycle_mode: "plan",
        dangerously_skip_permissions: true,
        model: { id: "claude-opus-5-5-high", display_name: "Claude Opus 5.5 (High)" },
      },
      { persistState: true, stateFilePath: statePath, nowMs: tModel }
    );
    assert.equal(
      loadState(statePath).conversations["conv-no-quota"].lastSnapshot.savedAtMs,
      tModel
    );

    // Watch-visible fields (transcript_path, vcs branch/dirty, task_count, tool_confirmation_pending,
    // subagents, quota.disabled) all trigger immediate snapshot updates
    const watchBase = {
      ...noQuotaPayload,
      cycle_mode: "plan",
      dangerously_skip_permissions: true,
      model: { id: "claude-opus-5-5-high", display_name: "Claude Opus 5.5 (High)" },
    };
    const watchTransitions = [
      { label: "transcript_path", patch: { transcript_path: transcriptFile } },
      { label: "vcs.branch", patch: { vcs: { branch: "feat/perf", dirty: false } } },
      { label: "vcs.dirty", patch: { vcs: { branch: "feat/perf", dirty: true } } },
      { label: "task_count", patch: { task_count: 2 } },
      { label: "tool_confirmation_pending", patch: { tool_confirmation_pending: true } },
      { label: "subagents", patch: { subagents: [{ id: "s1", status: "running" }] } },
      { label: "subagents.status", patch: { subagents: [{ id: "s1", status: "done" }] } },
      {
        label: "quota.disabled",
        patch: {
          quota: {
            "gemini-5h": {
              remaining_fraction: 0.9,
              reset_time: "2026-12-30T17:00:00Z",
              disabled: false,
            },
          },
        },
      },
      {
        label: "quota.disabled=true",
        patch: {
          quota: {
            "gemini-5h": {
              remaining_fraction: 0.9,
              reset_time: "2026-12-30T17:00:00Z",
              disabled: true,
            },
          },
        },
      },
    ];
    let curWatch = watchBase;
    let curTime = tModel;
    for (const step of watchTransitions) {
      curWatch = { ...curWatch, ...step.patch };
      curTime += 5_000;
      parsePayload(curWatch, { persistState: true, stateFilePath: statePath, nowMs: curTime });
      assert.equal(
        loadState(statePath).conversations["conv-no-quota"].lastSnapshot.savedAtMs,
        curTime,
        `expected immediate snapshot update on ${step.label}`
      );
    }

    // Subsequent identical payload still suppresses disk writes
    fs.utimesSync(statePath, sentinelTime, sentinelTime);
    const quietMtime = fs.statSync(statePath).mtimeMs;
    parsePayload(curWatch, { persistState: true, stateFilePath: statePath, nowMs: curTime + 20_000 });
    assert.equal(fs.statSync(statePath).mtimeMs, quietMtime);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
