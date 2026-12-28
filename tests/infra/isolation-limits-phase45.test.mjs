/**
 * Phase 45 TC-45: real CPU, RAM, wall-time and output-size limits on local
 * Docker Desktop Linux containers (cgroup v2) with an unaffected concurrent
 * control job.
 *
 * Runs the live audit once in `before`, compares canonical evidence with the
 * committed JSON, asserts each of the four limit mechanisms and the control
 * job, and checks negative/tampered evidence plus zero leftover containers and
 * networks. Never reads plans/ or .git; 0 skipped tests.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    BOUNDARIES,
    EVIDENCE_REL,
    IMAGE_DIGEST,
    IMAGE_REF,
    LIMITS,
    SCHEMA_VERSION,
    SCOPE_LABEL,
    canonicalJson,
    evaluateLimitsEvidence,
    runAudit,
} from '../../infra/release/isolation-limits-phase45-audit.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidencePath = path.join(rootDir, EVIDENCE_REL);
let liveEvidence = null;

before(async () => {
    liveEvidence = await runAudit({ rootDir });
}, { timeout: 118000 });

test('TC-45 limits: canonical evidence matches live clean-tree audit and is sanitized', () => {
    const committedText = fs.readFileSync(evidencePath, 'utf8').replace(/\r\n/g, '\n');
    const committed = JSON.parse(committedText);
    assert.deepStrictEqual(liveEvidence, committed);
    assert.equal(canonicalJson(liveEvidence), committedText, 'canonical evidence matches live audit byte-for-byte');
    assert.equal(committedText.endsWith('\n'), true, 'canonical evidence ends with LF');
    assert.equal(committedText.includes('\r'), false, 'canonical evidence has no CRLF');

    assert.equal(liveEvidence.schemaVersion, SCHEMA_VERSION);
    assert.equal(liveEvidence.scope.label, SCOPE_LABEL);
    assert.deepStrictEqual(liveEvidence.scope.notClaimed, [
        'production-linux-host-go-judge',
        'virtual-machine',
        'kata-containers',
        'firecracker-microvm',
    ]);
    assert.equal(liveEvidence.image.ref, IMAGE_REF);
    assert.equal(liveEvidence.image.digest, IMAGE_DIGEST);
    assert.equal(liveEvidence.image.digestVerified, true);
    assert.equal(liveEvidence.image.platform, 'linux/amd64');
    assert.equal(liveEvidence.image.cgroupVersion, 2);
    assert.deepStrictEqual(liveEvidence.boundaries, BOUNDARIES);

    // Sanitization: no host drive path, loopback/port literal, forbidden port 8888, or ISO timestamp.
    assert.equal(/[A-Za-z]:\\/.test(committedText), false, 'no Windows host path');
    assert.equal(/(?:^|[^A-Za-z])Users[\\/]/.test(committedText), false, 'no home directory path');
    assert.equal(committedText.includes('127.0.0.1'), false, 'no loopback literal');
    assert.equal(/:8888\b/.test(committedText), false, 'no forbidden port 8888');
    assert.equal(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(committedText), false, 'no ISO timestamp');
    assert.equal(/"timeoutMs"/.test(committedText), false, 'no wall clock measurement field');
    assert.equal(liveEvidence.summary.publishedPortCount, 0);
    assert.equal(liveEvidence.summary.forbiddenPort8888Used, false);
});

test('TC-45 CPU limit: --cpus=1 throttles and caps two-process usage near one core; --cpus=2 control is not throttled and exceeds one core', () => {
    const lim = liveEvidence.cpuLimit;
    assert.equal(lim.cgroupController, 'cpu');
    assert.equal(lim.containerFlags.cpus, 1);
    assert.equal(lim.containerFlags.network, 'none');
    assert.equal(lim.containerFlags.capDrop, 'ALL');
    assert.equal(lim.containerFlags.readOnlyRootfs, true);
    assert.equal(lim.containerFlags.publishedPortCount, 0);
    assert.equal(lim.cpuMaxQuotaMicros, LIMITS.cpu.cpuMaxQuotaMicros);
    assert.equal(lim.cpuMaxPeriodMicros, LIMITS.cpu.cpuMaxPeriodMicros);
    assert.equal(lim.expectedCpuMaxQuotaMicros, 100000);
    assert.equal(lim.expectedCpuMaxPeriodMicros, 100000);
    assert.equal(lim.singleThreadCpuWorkMs, 1200);
    assert.equal(lim.singleThreadNrThrottledPositive, true, 'cpu.stat nr_throttled > 0');
    assert.equal(lim.singleThreadThrottledUsecPositive, true, 'cpu.stat throttled_usec > 0');
    assert.equal(lim.throttled, true);
    assert.equal(lim.twoProcessWindowMs, 2000);
    assert.equal(lim.twoProcessCpuUsageUpperBoundUsec, 2400000);
    assert.equal(lim.twoProcessCpuUsageWithinOneCoreBudget, true, 'aggregate CPU near one core over 2s window');
    assert.equal(lim.exitCode, 0);
    assert.equal(lim.oomKilled, false);
    assert.equal(lim.succeeded, true);
    assert.equal(lim.enforced, true);

    const ctrl = liveEvidence.cpuControl;
    assert.equal(ctrl.containerFlags.cpus, 2);
    assert.equal(ctrl.cpuMaxQuotaMicros, LIMITS.cpu.controlCpuMaxQuotaMicros);
    assert.equal(ctrl.cpuMaxPeriodMicros, LIMITS.cpu.cpuMaxPeriodMicros);
    assert.equal(ctrl.expectedCpuMaxQuotaMicros, 200000);
    assert.equal(ctrl.expectedCpuMaxPeriodMicros, 100000);
    assert.equal(ctrl.singleThreadNrThrottledZero, true, 'control single thread not throttled under 2-core quota');
    assert.equal(ctrl.singleThreadThrottledUsecZero, true);
    assert.equal(ctrl.throttled, false);
    assert.equal(ctrl.twoProcessCpuUsageLowerBoundUsec, 2800000);
    assert.equal(ctrl.twoProcessCpuUsageAboveOneCoreBudget, true, 'two-process control exceeds one-core bound');
    assert.equal(ctrl.exitCode, 0);
    assert.equal(ctrl.oomKilled, false);
    assert.equal(ctrl.succeeded, true);
    assert.equal(ctrl.multiCoreThroughputObserved, true);
    assert.ok(lim.twoProcessCpuUsageUpperBoundUsec < ctrl.twoProcessCpuUsageLowerBoundUsec, 'one-core and two-core bounds do not overlap');
});

test('TC-45 RAM limit: 64 MiB cgroup limit OOM-kills 96 MiB allocator (exit 137) while 32 MiB control exits 0', () => {
    const lim = liveEvidence.memoryLimit;
    assert.equal(lim.cgroupController, 'memory');
    assert.equal(lim.containerFlags.memoryBytes, 67108864);
    assert.equal(lim.containerFlags.memorySwapBytes, 67108864);
    assert.equal(lim.containerFlags.pidsLimit, 64);
    assert.equal(lim.containerFlags.network, 'none');
    assert.equal(lim.containerFlags.readOnlyRootfs, true);
    assert.equal(lim.memoryMaxBytes, LIMITS.memory.limitBytes);
    assert.equal(lim.requestedAllocationBytes, LIMITS.memory.limitedAllocationBytes);
    assert.ok(lim.requestedAllocationBytes > lim.memoryMaxBytes, 'limited allocation exceeds cgroup ceiling');
    assert.equal(lim.requestedAllocationBytes, 100663296);
    assert.equal(lim.oomKilled, true);
    assert.equal(lim.exitCode, 137);
    assert.equal(lim.survivedMarkerPresent, false);
    assert.equal(lim.oomKillObserved, true);
    assert.equal(lim.enforced, true);

    const ctrl = liveEvidence.memoryControl;
    assert.equal(ctrl.containerFlags.memoryBytes, 67108864);
    assert.equal(ctrl.containerFlags.memorySwapBytes, 67108864);
    assert.equal(ctrl.memoryMaxBytes, LIMITS.memory.limitBytes);
    assert.equal(ctrl.requestedAllocationBytes, LIMITS.memory.controlAllocationBytes);
    assert.ok(ctrl.requestedAllocationBytes < ctrl.memoryMaxBytes, 'control allocation stays under ceiling');
    assert.equal(ctrl.requestedAllocationBytes, 33554432);
    assert.equal(ctrl.oomKilled, false);
    assert.equal(ctrl.exitCode, 0);
    assert.equal(ctrl.controlOutputMatched, true);
    assert.equal(ctrl.succeeded, true);
});

test('TC-45 time limit: orchestrator SIGKILL kills 30s sleeper at 1000ms deadline (exit 137) while 0.2s control exits 0 before 5000ms deadline', () => {
    const lim = liveEvidence.timeLimit;
    assert.equal(lim.deadlineMs, LIMITS.time.limitedDeadlineMs);
    assert.equal(lim.deadlineMs, 1000);
    assert.equal(lim.workload, 'sleep 30');
    assert.equal(lim.killSignal, 'SIGKILL');
    assert.equal(lim.killMechanism, 'docker-kill-sigkill-after-fixed-orchestrator-deadline');
    assert.equal(lim.deadlineFired, true);
    assert.equal(lim.killSucceeded, true);
    assert.equal(lim.killedByDeadline, true);
    assert.equal(lim.exitCode, 137);
    assert.equal(lim.oomKilled, false);
    assert.equal(lim.runningAfterExit, false);
    assert.equal(lim.statusAfterExit, 'exited');
    assert.equal(lim.enforced, true);

    const ctrl = liveEvidence.timeControl;
    assert.equal(ctrl.deadlineMs, LIMITS.time.controlDeadlineMs);
    assert.equal(ctrl.deadlineMs, 5000);
    assert.equal(ctrl.workload, 'sleep 0.2');
    assert.equal(ctrl.deadlineFired, false);
    assert.equal(ctrl.killedByDeadline, false);
    assert.equal(ctrl.exitCode, 0);
    assert.equal(ctrl.oomKilled, false);
    assert.equal(ctrl.completedBeforeDeadline, true);
});

test('TC-45 output limit: ulimit -f 16 (8192 bytes RLIMIT_FSIZE) stops 65536-byte writer at 8192 bytes with exit 153 while 4096-byte control exits 0', () => {
    const lim = liveEvidence.outputLimit;
    assert.equal(lim.mechanism, 'in-container-ulimit-f-16-posix-blocks-rlimit-fsize-sigxfsz');
    assert.equal(lim.fsizeBlocks, LIMITS.output.fsizeBlocks);
    assert.equal(lim.blockSizeBytes, LIMITS.output.blockSizeBytes);
    assert.equal(lim.fsizeBlocks * lim.blockSizeBytes, lim.fsizeLimitBytes);
    assert.equal(lim.fsizeLimitBytes, 8192);
    assert.equal(lim.writeAttemptBytes, 65536);
    assert.ok(lim.writeAttemptBytes > lim.fsizeLimitBytes, 'write attempt exceeds fsize ceiling');
    assert.equal(lim.bytesWritten, 8192);
    assert.equal(lim.exitCode, 153);
    assert.equal(lim.terminatedBySigxfsz, true);
    assert.equal(lim.cappedAtLimit, true);
    assert.equal(lim.enforced, true);

    const ctrl = liveEvidence.outputControl;
    assert.equal(ctrl.fsizeLimitBytes, 8192);
    assert.equal(ctrl.writeAttemptBytes, 4096);
    assert.ok(ctrl.writeAttemptBytes < ctrl.fsizeLimitBytes, 'control write stays under fsize ceiling');
    assert.equal(ctrl.bytesWritten, 4096);
    assert.equal(ctrl.exitCode, 0);
    assert.equal(ctrl.succeeded, true);
    assert.equal(ctrl.exactBytes, true);
});

test('TC-45 control job runs concurrently within generous limits and its deterministic compute + 4096-byte output are unaffected', () => {
    const job = liveEvidence.controlJob;
    assert.equal(job.containerFlags.cpus, 2);
    assert.equal(job.containerFlags.memoryBytes, 134217728);
    assert.equal(job.containerFlags.memorySwapBytes, 134217728);
    assert.equal(job.containerFlags.network, 'none');
    assert.equal(job.containerFlags.capDrop, 'ALL');
    assert.equal(job.containerFlags.readOnlyRootfs, true);
    assert.equal(job.containerFlags.publishedPortCount, 0);
    assert.equal(job.containerFlags.sharedMountWithLimitContainers, false);
    assert.equal(job.initialSleepMs, 2000);
    assert.equal(job.computeRange, 200000);
    assert.equal(job.startedBeforeLimitContainers, true);
    assert.equal(job.runningWhenLimitPhaseStarted, true);
    assert.equal(job.waitedOnlyAfterLimitTestsCompleted, true);
    assert.equal(job.expectedOutputBytes, 4096);
    assert.equal(job.observedOutputBytes, 4096);
    assert.equal(job.outputBytesExact, true);
    assert.equal(job.expectedByteSum, 511917);
    assert.equal(job.byteSumMatched, true);
    assert.equal(job.expectedComputedSumSquares, 2666646666700000);
    assert.equal(job.computedSumSquaresMatched, true);
    assert.equal(job.expectedOutputSha256, '5ab775379b00e0ca28b6ee8c0b71b2e54307875de77c156356740d946a181be6');
    assert.equal(job.sha256Matched, true);
    assert.equal(job.stdoutExactMatch, true);
    assert.equal(job.exitCode, 0);
    assert.equal(job.oomKilled, false);
    assert.equal(job.unaffected, true);

    assert.equal(liveEvidence.summary.fourLimitsEnforced, true);
    assert.equal(liveEvidence.summary.limitedCasesCount, 4);
    assert.equal(liveEvidence.summary.limitedCasesEnforcedCount, 4);
    assert.equal(liveEvidence.summary.controlJobUnaffected, true);
    assert.equal(liveEvidence.summary.cpuControlMultiCoreObserved, true);
});

test('TC-45 limits: negative tampering is rejected, every control exit code is 0, and cleanup leaves 0 containers/networks', () => {
    const base = structuredClone(liveEvidence);
    assert.equal(evaluateLimitsEvidence(base).fourLimitsEnforced, true);
    assert.equal(evaluateLimitsEvidence(base).controlJobUnaffected, true);
    assert.equal(evaluateLimitsEvidence(base).cleanupConfirmed, true);

    // Tampering any one of the four limit outcomes must clear the aggregate flag and lower the count.
    for (const key of ['cpuLimit', 'memoryLimit', 'timeLimit', 'outputLimit']) {
        const tampered = structuredClone(base);
        tampered[key].enforced = false;
        const verdict = evaluateLimitsEvidence(tampered);
        assert.equal(verdict.fourLimitsEnforced, false, `${key} tampering must not pass`);
        assert.equal(verdict.limitedCasesEnforcedCount, 3);
    }

    // Tampering the concurrent control job or cleanup leftovers must fail the corresponding aggregate.
    const weakControl = structuredClone(base);
    weakControl.controlJob.unaffected = false;
    assert.equal(evaluateLimitsEvidence(weakControl).controlJobUnaffected, false);
    const leaked = structuredClone(base);
    leaked.cleanup.leftoverContainerCount = 1;
    assert.equal(evaluateLimitsEvidence(leaked).cleanupConfirmed, false);
    const missingRemoval = structuredClone(base);
    missingRemoval.cleanup.containersRemovedCount = 8;
    assert.equal(evaluateLimitsEvidence(missingRemoval).cleanupConfirmed, false);
    const leakedNetwork = structuredClone(base);
    leakedNetwork.cleanup.leftoverNetworkCount = 1;
    assert.equal(evaluateLimitsEvidence(leakedNetwork).cleanupConfirmed, false);

    // Negative/positive exit-code contrast: all four limited workloads were actually stopped, all controls exited 0.
    assert.notEqual(liveEvidence.memoryLimit.exitCode, 0);
    assert.notEqual(liveEvidence.timeLimit.exitCode, 0);
    assert.notEqual(liveEvidence.outputLimit.exitCode, 0);
    assert.equal(liveEvidence.cpuLimit.throttled, true);
    assert.equal(liveEvidence.memoryControl.exitCode, 0);
    assert.equal(liveEvidence.timeControl.exitCode, 0);
    assert.equal(liveEvidence.outputControl.exitCode, 0);
    assert.equal(liveEvidence.cpuControl.exitCode, 0);

    // Cleanup: 9 own containers created and removed by exact ID; 0 leftovers; no networks created.
    assert.equal(liveEvidence.cleanup.containersCreatedCount, 9);
    assert.equal(liveEvidence.cleanup.containersRemovedCount, 9);
    assert.equal(liveEvidence.cleanup.leftoverContainerCount, 0);
    assert.equal(liveEvidence.cleanup.leftoverNetworkCount, 0);
    assert.equal(liveEvidence.summary.cleanupConfirmed, true);
    for (const section of ['cpuLimit', 'cpuControl', 'memoryLimit', 'memoryControl', 'timeLimit', 'timeControl', 'outputLimit', 'outputControl', 'controlJob']) {
        assert.equal(liveEvidence[section].containerFlags.publishedPortCount, 0, `${section} publishes no ports`);
    }
});
