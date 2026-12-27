import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const goRunnerDir = path.join(repoRoot, 'workers', 'go-runner');

// Pure invariant evaluator for the machine-readable TC-51 summary emitted by
// internal/recovery TestMain (unit-tested separately with passing & failing fixtures).
function evaluateRecoverySummary(summary) {
  const errors = [];
  if (!summary || !Array.isArray(summary.scenarios) || summary.scenarios.length === 0) {
    errors.push('missing or empty scenarios array');
    return { ok: false, errors };
  }
  for (const s of summary.scenarios) {
    const tag = s.name || '<unnamed>';
    if (s.lostJobs !== 0) errors.push(`${tag}: lostJobs=${s.lostJobs} (want 0)`);
    if (s.duplicateSettles !== 0) errors.push(`${tag}: duplicateSettles=${s.duplicateSettles} (want 0)`);
    if (s.slotsReturned + s.slotsQuarantined !== s.totalSlots) {
      errors.push(`${tag}: slotsReturned(${s.slotsReturned}) + slotsQuarantined(${s.slotsQuarantined}) != totalSlots(${s.totalSlots})`);
    }
    if (s.settledCount !== s.scoreAwardCount) {
      errors.push(`${tag}: settledCount(${s.settledCount}) != scoreAwardCount(${s.scoreAwardCount})`);
    }
  }
  const sum = (k) => summary.scenarios.reduce((acc, s) => acc + s[k], 0);
  if (sum('lostJobs') !== 0) errors.push('aggregate lostJobs != 0');
  if (sum('duplicateSettles') !== 0) errors.push('aggregate duplicateSettles != 0');
  if (sum('slotsReturned') + sum('slotsQuarantined') !== sum('totalSlots')) {
    errors.push('aggregate slot conservation violated');
  }
  return { ok: errors.length === 0, errors };
}

const EXPECTED_TOP_TESTS = [
  'TestTC51SigkillAfterClaim',
  'TestTC51NetworkDropDuringResultPost',
  'TestTC51CleanupHangPastDeadline',
  'TestTC51ClockSkewPlusMinus30s',
  'TestTC51StaleResultReplayAfterWorkerBSettled',
  'TestTC51ThreeStopPointsAndLateReplay',
  'TestTC51FairnessSimulatedCostModelReversedOrder',
];

const EXPECTED_SUBTESTS = [
  'TestTC51NetworkDropDuringResultPost/drop_before_commit',
  'TestTC51NetworkDropDuringResultPost/drop_ack_after_commit',
  'TestTC51NetworkDropDuringResultPost/persistent_network_failure_bounded_retry',
  'TestTC51CleanupHangPastDeadline/cleanup_hang_before_result_emit_infra_se',
  'TestTC51CleanupHangPastDeadline/cleanup_hang_after_result_sent',
  'TestTC51ClockSkewPlusMinus30s/clock_skew_minus_30s',
  'TestTC51ClockSkewPlusMinus30s/clock_skew_plus_30s',
  'TestTC51ThreeStopPointsAndLateReplay/stop1_after_claim_before_result',
  'TestTC51ThreeStopPointsAndLateReplay/stop2_after_execution_before_result_send',
  'TestTC51ThreeStopPointsAndLateReplay/stop3_after_result_send_before_cleanup_ack',
];

test('TC-51: go test -race -count=1 -json ./internal/recovery passes all expected tests with 0 fail and 0 skip', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-tc51-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  assert.equal(fs.existsSync(tmpDir), true, 'temp dir must exist before run');
  const statsPath = path.join(tmpDir, 'tc51-stats.json');

  const res = spawnSync('go', ['test', '-race', '-count=1', '-json', './internal/recovery'], {
    cwd: goRunnerDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GOPROXY: 'off', CGO_ENABLED: '1', CN_TC51_STATS_JSON: statsPath },
  });
  t.diagnostic(`go test -json exit code: ${res.status}`);
  assert.equal(res.error, undefined, `spawn error: ${res.error?.message || ''}`);
  assert.equal(res.status, 0, `go test failed (exit ${res.status}):\n${res.stdout}\n${res.stderr}`);

  const events = res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  const failEvents = events.filter((e) => e.Action === 'fail');
  const skipEvents = events.filter((e) => e.Action === 'skip');
  assert.equal(failEvents.length, 0, `unexpected fail events: ${JSON.stringify(failEvents.slice(0, 5))}`);
  assert.equal(skipEvents.length, 0, `unexpected skip events: ${JSON.stringify(skipEvents.slice(0, 5))}`);

  const passedTests = new Set(events.filter((e) => e.Action === 'pass' && e.Test).map((e) => e.Test));
  assert.ok(passedTests.size > 0, 'anti-zero-test guard: at least one test must pass');
  for (const name of [...EXPECTED_TOP_TESTS, ...EXPECTED_SUBTESTS]) {
    assert.ok(passedTests.has(name), `expected test ${name} must have a pass action (got: ${[...passedTests].join(', ')})`);
  }

  // Package-level pass action must also exist.
  const pkgPass = events.some((e) => e.Action === 'pass' && !e.Test);
  assert.equal(pkgPass, true, 'package pass action missing');

  assert.equal(fs.existsSync(statsPath), true, 'Go test must emit CN_TC51_STATS_JSON');
  const summary = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
  const evalRes = evaluateRecoverySummary(summary);
  assert.equal(evalRes.ok, true, `recovery summary invariants failed: ${evalRes.errors.join('; ')}`);

  const byName = new Map(summary.scenarios.map((s) => [s.name, s]));
  const requiredScenarios = [
    'sigkill_after_claim',
    'network_drop_before_commit',
    'network_drop_ack_after_commit',
    'network_persistent_failure_requeue',
    'cleanup_hang_emit_infra_se',
    'cleanup_hang_after_result_sent',
    'clock_skew_minus_30s',
    'clock_skew_plus_30s',
    'stale_result_replay_after_B_settled',
    'three_stop_stop1_after_claim_before_result',
    'three_stop_stop2_after_execution_before_result_send',
    'three_stop_stop3_after_result_send_before_cleanup_ack',
  ];
  for (const name of requiredScenarios) {
    assert.ok(byName.has(name), `missing required scenario outcome ${name}`);
    assert.equal(byName.get(name).settledCount, 1, `${name} must settle its recovered job exactly once`);
  }

  assert.equal(byName.get('sigkill_after_claim').slotsReturned, 4);
  assert.equal(byName.get('network_drop_ack_after_commit').settledCount, 1);
  assert.equal(byName.get('network_drop_ack_after_commit').scoreAwardCount, 1);
  assert.equal(byName.get('cleanup_hang_emit_infra_se').slotsQuarantined, 1);
  assert.equal(byName.get('cleanup_hang_emit_infra_se').slotsReturned, 3);
  assert.equal(byName.get('cleanup_hang_after_result_sent').slotsQuarantined, 1);
  assert.equal(byName.get('three_stop_stop3_after_result_send_before_cleanup_ack').slotsQuarantined, 1);
  assert.equal(byName.get('three_stop_stop1_after_claim_before_result').slotsQuarantined, 0);
  assert.equal(byName.get('three_stop_stop2_after_execution_before_result_send').slotsQuarantined, 0);

  t.diagnostic(`passed test entries (incl. subtests): ${passedTests.size}; scenario entries: ${summary.scenarios.length}`);
});

test('TC-51: pure summary evaluator rejects lost jobs, duplicate settles, and unaccounted slots (negative fixtures)', () => {
  const good = {
    scenarios: [
      { name: 'ok', lostJobs: 0, duplicateSettles: 0, slotsReturned: 3, slotsQuarantined: 1, totalSlots: 4, settledCount: 1, scoreAwardCount: 1 },
    ],
  };
  assert.equal(evaluateRecoverySummary(good).ok, true);

  const lost = structuredClone(good);
  lost.scenarios[0].lostJobs = 1;
  assert.equal(evaluateRecoverySummary(lost).ok, false);

  const dup = structuredClone(good);
  dup.scenarios[0].duplicateSettles = 1;
  assert.equal(evaluateRecoverySummary(dup).ok, false);

  const leak = structuredClone(good);
  leak.scenarios[0].slotsReturned = 2; // 2 + 1 != 4 -> leaked slot not quarantined
  assert.equal(evaluateRecoverySummary(leak).ok, false);

  const doubleAward = structuredClone(good);
  doubleAward.scenarios[0].scoreAwardCount = 2;
  assert.equal(evaluateRecoverySummary(doubleAward).ok, false);

  assert.equal(evaluateRecoverySummary({ scenarios: [] }).ok, false);
});
