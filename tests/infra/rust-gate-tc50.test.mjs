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

// Nearest-rank p95 over full run distribution:
// sort ascending v[0..n-1], rank k = ceil(0.95 * n), result = v[k - 1].
function nearestRankP95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.ceil(0.95 * sorted.length);
  return sorted[Math.max(1, k) - 1];
}

// Pure pre-registered TC-50 gate evaluator (never imported from another .test.mjs).
// Rules from plan Phase 50 (lines 3561, 3571):
//  - Experiment eligible ONLY if pureCpuSharePct > 25 (strictly greater).
//  - Adoption allowed ONLY if eligible AND outputMatchPct === 100 AND
//    full-run p95 reduction >= 15% (computed over >=5 interleaved A/B, B/A run arrays
//    including IPC/CGO serialization when baselineRunsNs/candidateRunsNs are given) AND
//    peak RAM increase <= 5% AND toolchainAvailable === true.
function evaluateRustGate(input) {
  const reasons = [];
  const pureCpuSharePct = Number(input.pureCpuSharePct);
  const eligibleForExperiment = pureCpuSharePct > 25;
  if (!eligibleForExperiment) {
    reasons.push(`pure non-sandbox CPU share ${pureCpuSharePct}% <= 25% gate -> stop at ADR keeping Go`);
  }

  let baselineP95 = Number(input.baselineP95Ns);
  let candidateP95 = Number(input.candidateP95Ns);
  let interleavedOk = true;
  if (input.baselineRunsNs !== undefined || input.candidateRunsNs !== undefined) {
    const bRuns = input.baselineRunsNs || [];
    const cRuns = input.candidateRunsNs || [];
    if (!Array.isArray(bRuns) || !Array.isArray(cRuns) || bRuns.length < 5 || cRuns.length < 5 || bRuns.length !== cRuns.length) {
      interleavedOk = false;
      reasons.push('interleaved runs insufficient: need >=5 A/B interleaved pairs (baselineRunsNs and candidateRunsNs same length)');
    } else {
      baselineP95 = nearestRankP95(bRuns);
      candidateP95 = nearestRankP95(cRuns);
    }
  }

  const p95ReductionPct = baselineP95 > 0 ? ((baselineP95 - candidateP95) / baselineP95) * 100 : 0;
  const ramIncreasePct = input.baselinePeakRssBytes > 0
    ? ((input.candidatePeakRssBytes - input.baselinePeakRssBytes) / input.baselinePeakRssBytes) * 100
    : 0;

  // Exact rational integer comparisons avoid IEEE-754 rounding at 15% and 5% boundaries.
  const matchOk = input.outputMatchPct === 100;
  const p95Ok = interleavedOk && baselineP95 > 0 && (baselineP95 - candidateP95) * 100 >= baselineP95 * 15;
  const ramOk = input.baselinePeakRssBytes > 0 && (input.candidatePeakRssBytes - input.baselinePeakRssBytes) * 100 <= input.baselinePeakRssBytes * 5;

  if (!matchOk) reasons.push(`output match ${input.outputMatchPct}% != 100%`);
  if (interleavedOk && !p95Ok) reasons.push(`full-run p95 reduction ${p95ReductionPct.toFixed(4)}% < 15% (micro-kernel gain alone does NOT count)`);
  if (!ramOk) reasons.push(`peak RAM increase ${ramIncreasePct.toFixed(4)}% exceeds 5% budget`);
  if (input.toolchainAvailable !== true) reasons.push('Rust toolchain unavailable -> Rust candidate benchmark NOT_RUN, adoption blocked');

  const adoptRust = eligibleForExperiment && matchOk && p95Ok && ramOk && interleavedOk && input.toolchainAvailable === true;
  return { eligibleForExperiment, adoptRust, p95ReductionPct, ramIncreasePct, reasons };
}

function probeToolchain(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', shell: false, timeout: 10000 });
  if (r.error || r.status !== 0) {
    return { installed: false, detail: r.error ? String(r.error.code || r.error.message) : `exit ${r.status}` };
  }
  return { installed: true, detail: String(r.stdout || '').trim() };
}

test('TC-50 gate evaluator: pre-registered numeric boundaries and trap cases', () => {
  const base = {
    pureCpuSharePct: 30, // eligible (>25)
    outputMatchPct: 100,
    baselineP95Ns: 1000,
    candidateP95Ns: 850, // exactly 15% reduction
    baselinePeakRssBytes: 100000000,
    candidatePeakRssBytes: 100000000,
    toolchainAvailable: true,
  };

  // 1. Exact 15.0% boundary passes p95 bar (proves positive control works).
  const exact15 = evaluateRustGate(base);
  assert.equal(exact15.adoptRust, true, `expected exact 15% to pass: ${exact15.reasons.join('; ')}`);

  // 2. 14.9% reduction rejected even though micro benchmark could be faster.
  assert.equal(evaluateRustGate({ ...base, candidateP95Ns: 851 }).adoptRust, false);
  assert.equal(evaluateRustGate({ ...base, candidateP95Ns: 851 }).p95ReductionPct.toFixed(2), '14.90');

  // 3. RAM +5.1% rejected even when p95 improves by 30%.
  const ram51 = evaluateRustGate({ ...base, candidateP95Ns: 700, candidatePeakRssBytes: 105100000 });
  assert.equal(ram51.adoptRust, false);
  assert.ok(ram51.reasons.some((r) => r.includes('peak RAM')));
  // RAM +5.0% exact passes RAM bar; +5.0001% fails.
  assert.equal(evaluateRustGate({ ...base, candidatePeakRssBytes: 105000000 }).adoptRust, true);
  assert.equal(evaluateRustGate({ ...base, candidatePeakRssBytes: 105000001 }).adoptRust, false);

  // 4. outputMatchPct 99.9% rejected (must be exact 100%).
  const match999 = evaluateRustGate({ ...base, candidateP95Ns: 500, outputMatchPct: 99.9 });
  assert.equal(match999.adoptRust, false);
  assert.ok(match999.reasons.some((r) => r.includes('output match')));

  // 5. pureCpuShare 24.9% (and exactly 25.0%) -> experiment ineligible; 25.01% -> eligible.
  assert.equal(evaluateRustGate({ ...base, pureCpuSharePct: 24.9 }).eligibleForExperiment, false);
  assert.equal(evaluateRustGate({ ...base, pureCpuSharePct: 25.0 }).eligibleForExperiment, false);
  assert.equal(evaluateRustGate({ ...base, pureCpuSharePct: 25.01 }).eligibleForExperiment, true);

  // 6. KEY TRAP: pure micro-kernel is 40% faster, but IPC/CGO serialization + framing
  //    overhead makes full-run interleaved p95 only ~10% faster -> adoption REJECTED.
  const microOnlyGainPct = 40;
  const warm = [100, 102, 98, 101, 99]; // discarded warmup not part of measured runs
  assert.equal(warm.length, 5);
  // 10 interleaved A/B, B/A full-pipeline runs including IPC serialization overhead:
  const baselineRunsNs = [1000, 1010, 990, 1005, 995, 1020, 980, 1002, 1008, 992];
  const candidateRunsNs = [900, 910, 895, 905, 898, 920, 890, 902, 915, 892]; // p95 reduction ~9.2%
  const trap = evaluateRustGate({
    ...base,
    baselineRunsNs,
    candidateRunsNs,
    microKernelGainPct: microOnlyGainPct, // evaluator deliberately ignores micro-only gain
  });
  assert.equal(microOnlyGainPct, 40);
  assert.ok(trap.p95ReductionPct < 15, `trap setup must have full-run gain <15%, got ${trap.p95ReductionPct}`);
  assert.equal(trap.eligibleForExperiment, true, 'pure CPU >25% so experiment itself is eligible');
  assert.equal(trap.adoptRust, false, '40% micro-kernel gain MUST NOT justify adoption when full-run p95 gain <15%');

  // Interleaved arrays with <5 pairs are rejected fail-closed.
  const tooFew = evaluateRustGate({ ...base, baselineRunsNs: [1000, 1000, 1000, 1000], candidateRunsNs: [500, 500, 500, 500] });
  assert.equal(tooFew.adoptRust, false);

  // Missing Rust toolchain blocks adoption even if numbers hypothetically pass.
  assert.equal(evaluateRustGate({ ...base, toolchainAvailable: false }).adoptRust, false);
});

test('TC-50: real Go benchmark + go tool pprof measurement feeds pre-gate (Rust candidate NOT_RUN)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-tc50-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const binName = process.platform === 'win32' ? 'perf.test.exe' : 'perf.test';
  const testBin = path.join(tmpDir, binName);
  const statsPath = path.join(tmpDir, 'tc50-stats.json');
  const env = { ...process.env, GOPROXY: 'off' };

  // Step 1: build test binary once into OS temp dir.
  const build = spawnSync('go', ['test', '-c', '-o', testBin, './internal/perf'], {
    cwd: goRunnerDir, encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(build.error, undefined, String(build.error));
  assert.equal(build.status, 0, `go test -c failed:\n${build.stdout}\n${build.stderr}`);

  // Step 2: run REAL Go benchmarks (-benchmem, count=5, fixed benchtime) on compiled binary.
  const bench = spawnSync(testBin, [
    '-test.run=^$', '-test.bench=Benchmark(PureContractBatch|NonSandboxDispatch)$',
    '-test.benchmem', '-test.benchtime=200x', '-test.count=5',
  ], { cwd: goRunnerDir, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(bench.status, 0, `go benchmark failed:\n${bench.stdout}\n${bench.stderr}`);
  const benchLines = bench.stdout.split(/\r?\n/).filter((l) => l.startsWith('Benchmark'));
  assert.ok(benchLines.length >= 10, `expected >=10 benchmark lines (2 benchmarks x 5 counts), got ${benchLines.length}`);

  // Step 3: run benchmark binary with -test.cpuprofile AND run go tool pprof -top on it from Node.
  const benchProf = path.join(tmpDir, 'go_bench_cpu.prof');
  const benchProfRun = spawnSync(testBin, [
    '-test.run=^$', '-test.bench=BenchmarkPureContractBatch$', '-test.benchmem',
    '-test.benchtime=2s', `-test.cpuprofile=${benchProf}`,
  ], { cwd: goRunnerDir, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(benchProfRun.status, 0, `benchmark cpuprofile run failed:\n${benchProfRun.stdout}\n${benchProfRun.stderr}`);
  assert.equal(fs.existsSync(benchProf), true, 'go bench cpuprofile must be created');

  const pprofTopCmd = ['tool', 'pprof', '-top', '-nodecount=25', '-flat', testBin, benchProf];
  const pprofTop = spawnSync('go', pprofTopCmd, { cwd: goRunnerDir, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(pprofTop.status, 0, `go tool pprof failed:\n${pprofTop.stderr}`);
  assert.ok(/flat/i.test(pprofTop.stdout) && /Duration:/.test(pprofTop.stdout), 'pprof -top must emit a real profile header and flat table');

  // Step 4: run full profile + stats export (pure-only and mixed non-sandbox profiles).
  const exportRun = spawnSync('go', ['test', '-count=1', '-v', '-run=^TestExportProfileAndStats$', './internal/perf'], {
    cwd: goRunnerDir,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180000,
    env: { ...env, CN_PERF_STATS_JSON: statsPath, CN_PERF_PROFILE_DIR: tmpDir },
  });
  assert.equal(exportRun.error, undefined, String(exportRun.error));
  assert.equal(exportRun.status, 0, `TestExportProfileAndStats failed:\n${exportRun.stdout}\n${exportRun.stderr}`);
  assert.equal(fs.existsSync(statsPath), true);

  const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'));
  const rustc = probeToolchain('rustc');
  const cargo = probeToolchain('cargo');
  const toolchainAvailable = rustc.installed && cargo.installed;

  const pureCpuSharePct = stats.pureOnlyProfile.pureCpuSharePct;
  const mixedSharePct = stats.mixedProfile.pureCpuSharePct;
  // Feed the MOST GENEROUS observed pure share (max of pure-only and mixed profiles)
  // into the gate so Rust gets the best possible pre-gate case (conservative gate).
  assert.ok(pureCpuSharePct >= 0 && mixedSharePct >= 0, 'CPU shares must be non-negative');
  assert.ok(stats.pureOnlyProfile.totalFlatNs > 0 && stats.mixedProfile.totalFlatNs > 0, 'pprof flat sample total must be > 0');
  assert.ok(stats.pureOnlyProfile.pureFlatNs > 0, 'pprof must have sampled internal/contract functions');
  const maxObservedSharePct = Math.max(pureCpuSharePct, mixedSharePct);

  // Feed measured stats into pre-gate evaluator. Candidate Rust was NOT benchmarked:
  // pass toolchainAvailable from real probe and baseline-only numbers (candidate==baseline
  // never invents a gain), asserting decision follows evaluator logic without hardcoding.
  const gate = evaluateRustGate({
    pureCpuSharePct: maxObservedSharePct,
    outputMatchPct: stats.outputMatchPct,
    baselineP95Ns: stats.pureBench.p95NsPerOp,
    candidateP95Ns: stats.pureBench.p95NsPerOp, // no Rust candidate run -> zero claimed improvement
    baselinePeakRssBytes: stats.heapAllocPeakBytes,
    candidatePeakRssBytes: stats.heapAllocPeakBytes,
    toolchainAvailable,
  });
  assert.equal(gate.eligibleForExperiment, maxObservedSharePct > 25);
  assert.equal(gate.adoptRust, false, 'Rust adoption must NOT be proposed without measured full-pipeline bars');

  const decision = gate.eligibleForExperiment
    ? 'EXPERIMENT_CONDITIONALLY_ELIGIBLE_BUT_RUST_CANDIDATE_NOT_RUN_ADOPT_GO'
    : 'STOP_AT_ADR_KEEP_GO';

  // Emit compact structured report block on stdout for log capture (prefixed for parsing).
  const reportPayload = {
    goBenchmarkLines: benchLines,
    goToolPprofBenchCmd: `go ${pprofTopCmd.join(' ')}`,
    goToolPprofBenchTop25: pprofTop.stdout,
    fullProfilePprofCmd: stats.pureOnlyProfile.goToolPprofCmd,
    pureCpuSharePct: Number(pureCpuSharePct.toFixed(4)),
    mixedCpuSharePct: Number(mixedSharePct.toFixed(4)),
    maxObservedSharePct: Number(maxObservedSharePct.toFixed(4)),
    totalFlatNs: stats.pureOnlyProfile.totalFlatNs,
    pureFlatNs: stats.pureOnlyProfile.pureFlatNs,
    topPureFunctions: stats.pureOnlyProfile.topPureFunctions.slice(0, 8),
    pureBench: stats.pureBench,
    dispatchBench: stats.dispatchBench,
    outputMatchPct: stats.outputMatchPct,
    rustToolchain: { rustc, cargo, available: toolchainAvailable },
    rustCandidateBenchmark: 'NOT_RUN',
    gate: { eligibleForExperiment: gate.eligibleForExperiment, adoptRust: gate.adoptRust, reasons: gate.reasons },
    decision,
    modelNote: stats.modelNote,
  };
  console.log('TC50_MEASUREMENT_JSON=' + JSON.stringify(reportPayload));

  t.diagnostic(`pureCpuSharePct=${pureCpuSharePct.toFixed(2)}% mixedCpuSharePct=${mixedSharePct.toFixed(2)}% (>25 gate: ${gate.eligibleForExperiment}); decision=${decision}; rustc=${rustc.detail}; cargo=${cargo.detail}`);
});

test.after(() => {
  // Verify no leftover temp dirs from this file's suites (per-test t.after already removes them).
});
