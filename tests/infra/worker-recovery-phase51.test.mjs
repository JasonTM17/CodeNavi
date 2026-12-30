import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit } from '../../infra/release/worker-recovery-phase51-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 51 real-process cold/warm fairness and worker OS kill audit reproduce canonical evidence on clean tree', { timeout: 150000 }, () => {
    const committed = JSON.parse(fs.readFileSync(path.join(rootDir, 'infra/release/worker-recovery-phase51-evidence-v1.json'), 'utf8'));
    const live = runAudit({ rootDir });
    assert.match(live.goToolchain, /^1\.26\.\d+$/, 'live Go toolchain must be in the 1.26.x series');
    assert.match(committed.goToolchain, /^1\.26\.\d+$/, 'committed Go toolchain must be in the 1.26.x series');
    assert.deepEqual(
        { ...live, goToolchain: '<normalized>' },
        { ...committed, goToolchain: '<normalized>' },
    );
    assert.equal(live.packageRaceTests.exitCode, 0);
    assert.equal(live.packageRaceTests.topLevelFailCount, 0);
    assert.equal(live.packageRaceTests.topLevelSkippedCount, 0);
    assert.equal(live.packageRaceTests.existingTc51TopLevelTestsVerifiedPresentAndPassed, true);
    assert.equal(live.dataRaceDetected, false);

    const s = live.summary;
    // Item 0: fixed config/seed, compile/run/check + cold/warm split, reversed runtime order, equal problem ratios.
    assert.equal(s.seed, 20261228);
    assert.equal(s.runtimeOrderMatchesForwardAndReverse, true);
    assert.equal(s.timingGroups.length, 6);
    for (const g of s.timingGroups) {
        assert.equal(g.sampleCount, 30);
        assert.deepEqual(g.problemCounts, { max_subarray: 15, sum_mod: 15 });
        assert.equal(g.compileExitZeroCount, 30);
        assert.equal(g.runExitZeroCount, 30);
        assert.equal(g.checkPassCount, 30);
    }
    assert.equal(s.meanColdTotalMsExceedsWarmMeanPerRuntime, true);
    assert.equal(s.allMeasuredTimingsPositive, true);

    // Item 1: no score change due to worker loss, separate infra / learner / missing samples per language.
    assert.equal(s.totalWorkerOSProcessesKilled, 18);
    assert.deepEqual(s.perLanguageLoss.map((r) => r.language), ['cpp', 'python', 'javascript']);
    for (const r of s.perLanguageLoss) {
        assert.equal(r.expectedSamples, 17);
        assert.equal(r.settledSamples + r.missingSampleCount, r.expectedSamples);
        assert.equal(r.okACCount, 10);
        assert.equal(r.learnerErrorCount, 4); // 2 WA + 2 real compiler-error CE
        assert.equal(r.waCount, 2);
        assert.equal(r.ceCount, 2);
        assert.equal(r.infraErrorCount, 1);
        assert.equal(r.missingSampleCount, 2);
        assert.equal(r.missingSampleJobIds.length, 2);
        assert.equal(r.workerOSProcessesKilled, 6);
        assert.equal(r.slotsReclaimedFromDeadWorkers, 6);
        assert.equal(r.staleOldGenerationRejected, 6);
        assert.equal(r.victimJobsSettledOnceByNewGeneration, 6);
        assert.equal(r.scoreDiffVsNoKillControlCount, 0);
        assert.equal(r.learnerScoreTotalFault, r.learnerScoreTotalControl);
    }
    assert.deepEqual(s.orchFinalStats, {
        duplicateSettles: 0,
        idempotentHits: 3,
        lostJobs: 0,
        requeueCount: 18,
        scoreAwards: 45,
        settledCount: 45,
        staleRejected: 18,
    });
    assert.equal(s.postExpiryHeartbeatAccepted, 0);
    assert.equal(s.idempotentReplayExtraScoreAwards, 0);
    assert.equal(s.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
});
