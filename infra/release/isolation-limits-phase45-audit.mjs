#!/usr/bin/env node
/**
 * Phase 45 TC-45 audit: real CPU, RAM, wall-time and output-size limits on
 * local Docker Desktop Linux containers (cgroup v2) with an unaffected control
 * job.
 *
 * Every container is created with a unique name under the `codenavi-tc45lim-`
 * prefix, started WITHOUT `--rm`, awaited, inspected, then removed by exact ID
 * in `finally`; leftover containers/networks for the run are asserted zero.
 * Canonical evidence records deterministic config numbers, exit codes, exact
 * bytes and booleans only: no wall ms, host paths, ports, timestamps or image
 * token values from the run.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/isolation-limits-phase45-audit.mjs
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { lockedImageDigest, lockedImageRef } from './lib/image-pins.mjs';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'isolation-limits-phase45-evidence-v1.json';
export const EVIDENCE_REL = `infra/release/${EVIDENCE_FILENAME}`;
export const SCHEMA_VERSION = 'isolation-limits-phase45-evidence-v1';
export const SCOPE_LABEL = 'LOCAL_DOCKER_DESKTOP_LINUX_CONTAINER_CGROUP_LIMITS';
export const CONTAINER_PREFIX = 'codenavi-tc45lim-';
export const IMAGE_REF = lockedImageRef('PYTHON_IMAGE');
export const IMAGE_DIGEST = lockedImageDigest('PYTHON_IMAGE');

export const LIMITS = Object.freeze({
    cpu: Object.freeze({
        limitedCpus: 1,
        controlCpus: 2,
        memoryBytes: 128 * 1024 * 1024,
        pidsLimit: 64,
        cpuMaxQuotaMicros: 100000,
        cpuMaxPeriodMicros: 100000,
        controlCpuMaxQuotaMicros: 200000,
        singleThreadCpuWorkMs: 1200,
        twoProcessWindowMs: 2000,
        limitedTwoProcessDeltaUpperBoundUsec: 2400000,
        controlTwoProcessDeltaLowerBoundUsec: 2800000,
    }),
    memory: Object.freeze({
        limitBytes: 64 * 1024 * 1024,
        limitedAllocationBytes: 96 * 1024 * 1024,
        controlAllocationBytes: 32 * 1024 * 1024,
        pidsLimit: 64,
    }),
    time: Object.freeze({
        limitedDeadlineMs: 1000,
        controlDeadlineMs: 5000,
        limitedWorkload: 'sleep 30',
        controlWorkload: 'sleep 0.2',
        killSignal: 'SIGKILL',
        killMechanism: 'docker-kill-sigkill-after-fixed-orchestrator-deadline',
    }),
    output: Object.freeze({
        fsizeBlocks: 16,
        blockSizeBytes: 512,
        fsizeLimitBytes: 8192,
        limitedAttemptBytes: 65536,
        controlAttemptBytes: 4096,
        pidsLimit: 64,
        mechanism: 'in-container-ulimit-f-16-posix-blocks-rlimit-fsize-sigxfsz',
    }),
    controlJob: Object.freeze({
        cpus: 2,
        memoryBytes: 128 * 1024 * 1024,
        memorySwapBytes: 128 * 1024 * 1024,
        pidsLimit: 64,
        initialSleepMs: 2000,
        computeRange: 200000,
        expectedComputedSumSquares: 2666646666700000,
        expectedOutputBytes: 4096,
        expectedByteSum: 511917,
        expectedOutputSha256: '5ab775379b00e0ca28b6ee8c0b71b2e54307875de77c156356740d946a181be6',
    }),
});

export const BOUNDARIES = Object.freeze({
    externalSandboxLinuxGoJudge: 'NOT_RUN_EXTERNAL_SANDBOX',
    productionLinuxHost: 'NOT_RUN_EXTERNAL_SANDBOX',
    vmStartupRamCost: 'NOT_RUN',
    kataFirecrackerMicrovm: 'NOT_RUN',
    springLive: 'NOT_RUN_SPRING_LIVE',
    githubActionsCi: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    productionMongo: 'NOT_RUN',
    forbiddenPort8888Used: false,
    untrackedAppsServerTouched: false,
});

const TMPFS_FLAG = '/tmp:rw,size=16m';
const PYTHON_IMAGE_PLATFORM = 'linux/amd64';

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function pythonArg(script) {
    const b64 = Buffer.from(script, 'utf8').toString('base64');
    return ['python3', '-c', `import base64; exec(base64.b64decode('${b64}'))`];
}

function hardeningFlags({ cpus, memoryBytes, memorySwapBytes, pidsLimit }) {
    return [
        '--cpus', String(cpus),
        '--memory', String(memoryBytes),
        '--memory-swap', String(memorySwapBytes),
        '--pids-limit', String(pidsLimit),
        '--network', 'none',
        '--cap-drop', 'ALL',
        '--read-only',
        '--tmpfs', `/tmp:rw,size=16m`,
    ];
}

const CPU_SCRIPT = `import os, time


def read_stats():
    out = {}
    with open('/sys/fs/cgroup/cpu.stat') as fh:
        for line in fh:
            parts = line.split()
            if len(parts) == 2:
                out[parts[0]] = int(parts[1])
    return out


with open('/sys/fs/cgroup/cpu.max') as fh:
    q, p = fh.read().split()
print('CPU_MAX', q, p)
end = time.process_time() + 1.2
x = 1
while time.process_time() < end:
    x = (x * 1103515245 + 12345) & 0x7fffffff
s1 = read_stats()
print('CPU_THROTTLE', s1.get('nr_throttled', -1), s1.get('throttled_usec', -1))
base = read_stats().get('usage_usec', -1)
pids = []
for _ in range(2):
    pid = os.fork()
    if pid == 0:
        deadline = time.monotonic() + 2.0
        y = 1
        while time.monotonic() < deadline:
            y = (y * 1103515245 + 12345) & 0x7fffffff
        os._exit(0)
    pids.append(pid)
for pid in pids:
    os.waitpid(pid, 0)
after = read_stats().get('usage_usec', -1)
print('CPU_TWO_PROC_DELTA', after - base)
print('CPU_DONE', x > 0)
`;

const RAM_LIMIT_SCRIPT = `b = bytearray(96 * 1024 * 1024)
for i in range(0, len(b), 4096):
    b[i] = 1
print('RAM_LIMIT_SURVIVED', len(b))
`;

const RAM_CONTROL_SCRIPT = `b = bytearray(32 * 1024 * 1024)
for i in range(0, len(b), 4096):
    b[i] = 1
print('RAM_CONTROL_OK', len(b))
`;

const CONTROL_JOB_SCRIPT = `import hashlib, time

time.sleep(2.0)
total = sum(i * i for i in range(200000))
payload = bytes(((i * 31 + 7) % 251) for i in range(4096))
with open('/tmp/control.bin', 'wb') as fh:
    fh.write(payload)
with open('/tmp/control.bin', 'rb') as fh:
    back = fh.read()
print('CONTROL_OK', len(back), sum(back), total, hashlib.sha256(back).hexdigest())
`;

const OUTPUT_LIMIT_COMMAND = [
    'sh', '-c',
    'ulimit -f 16; (head -c 65536 /dev/zero > /tmp/out.bin); rc=$?; wc -c < /tmp/out.bin; exit $rc',
];
const OUTPUT_CONTROL_COMMAND = [
    'sh', '-c',
    'ulimit -f 16; head -c 4096 /dev/zero > /tmp/out.bin; wc -c < /tmp/out.bin',
];

function spawnDocker(args) {
    return new Promise((resolvePromise, reject) => {
        const child = spawn('docker', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
    });
}

async function dockerOk(args) {
    const res = await spawnDocker(args);
    if (res.code !== 0) {
        throw new Error(`docker ${args.slice(0, 2).join(' ')} failed (code ${res.code}): ${res.stderr.trim()}`);
    }
    return res;
}

const IMAGE_PROBE = ['image', 'inspect', IMAGE_REF, '--format', '{{.Id}}|{{.Os}}|{{.Architecture}}'];

/** Fail closed on the lock-pinned ref: pull the digest only when it is not already local, then re-inspect. */
async function inspectPinnedImage() {
    const probe = await spawnDocker(IMAGE_PROBE);
    if (probe.code === 0) return probe;
    await dockerOk(['pull', IMAGE_REF]);
    return dockerOk(IMAGE_PROBE);
}

function parseKeyValueLines(text) {
    const map = new Map();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        map.set(parts[0], parts.slice(1));
    }
    return map;
}

function intOrNull(value) {
    if (value === undefined || value === null || !/^-?\d+$/.test(String(value))) return null;
    return Number.parseInt(String(value), 10);
}

export function evaluateLimitsEvidence(evidence) {
    const cpu = evidence.cpuLimit;
    const cpuControl = evidence.cpuControl;
    const memory = evidence.memoryLimit;
    const time = evidence.timeLimit;
    const output = evidence.outputLimit;
    const controlJob = evidence.controlJob;
    const enforcedFlags = [cpu.enforced, memory.enforced, time.enforced, output.enforced].map((v) => v === true);
    return {
        fourLimitsEnforced: enforcedFlags.every(Boolean),
        limitedCasesCount: 4,
        limitedCasesEnforcedCount: enforcedFlags.filter(Boolean).length,
        controlJobUnaffected: controlJob.unaffected === true,
        cpuControlMultiCoreObserved: cpuControl.multiCoreThroughputObserved === true,
        cleanupConfirmed: evidence.cleanup.leftoverContainerCount === 0
            && evidence.cleanup.leftoverNetworkCount === 0
            && evidence.cleanup.containersRemovedCount === evidence.cleanup.containersCreatedCount,
    };
}

async function inspectState(id) {
    const res = await dockerOk(['inspect', id]);
    const parsed = JSON.parse(res.stdout);
    const s = parsed[0].State;
    return {
        exitCode: s.ExitCode,
        oomKilled: s.OOMKilled === true,
        running: s.Running === true,
        status: s.Status,
    };
}

export async function runAudit(options = {}) {
    const runToken = randomBytes(4).toString('hex');
    const runNamePrefix = `${CONTAINER_PREFIX}${runToken}-`;
    const tracked = new Map();
    let createdCount = 0;

    async function createAndStart(role, flags, command) {
        const name = `${runNamePrefix}${role}`;
        tracked.set(role, { name, id: null });
        const create = await dockerOk(['create', '--name', name, ...flags, IMAGE_REF, ...command]);
        const id = create.stdout.trim();
        if (!/^[0-9a-f]{12,64}$/.test(id)) throw new Error(`unexpected container id for ${role}`);
        tracked.set(role, { name, id });
        createdCount += 1;
        await dockerOk(['start', id]);
        return { role, name, id };
    }

    async function waitExit(id, guardMs = 30000) {
        let timedOut = false;
        let killPromise = null;
        const waitPromise = spawnDocker(['wait', id]);
        const timer = setTimeout(() => {
            timedOut = true;
            killPromise = spawnDocker(['kill', '--signal', 'SIGKILL', id]);
        }, guardMs);
        const waited = await waitPromise;
        clearTimeout(timer);
        if (killPromise) await killPromise;
        if (timedOut) throw new Error(`container ${id} exceeded guard ${guardMs}ms`);
        if (waited.code !== 0) throw new Error(`docker wait failed for ${id}: ${waited.stderr.trim()}`);
        return intOrNull(waited.stdout.trim());
    }

    async function logs(id) {
        const res = await dockerOk(['logs', id]);
        return { stdout: res.stdout, stderr: res.stderr };
    }

    async function runToCompletion(role, flags, command) {
        const started = await createAndStart(role, flags, command);
        const exitCode = await waitExit(started.id);
        const state = await inspectState(started.id);
        const output = await logs(started.id);
        return { started, exitCode, state, output };
    }

    async function runWithDeadline(role, flags, command, deadlineMs) {
        const started = await createAndStart(role, flags, command);
        const waitPromise = spawnDocker(['wait', started.id]);
        let deadlineFired = false;
        let killPromise = null;
        const timer = setTimeout(() => {
            deadlineFired = true;
            killPromise = spawnDocker(['kill', '--signal', LIMITS.time.killSignal, started.id]);
        }, deadlineMs);
        const waited = await waitPromise;
        clearTimeout(timer);
        const killRes = killPromise ? await killPromise : null;
        if (waited.code !== 0) throw new Error(`docker wait failed for ${role}: ${waited.stderr.trim()}`);
        const exitCode = intOrNull(waited.stdout.trim());
        const state = await inspectState(started.id);
        return {
            started,
            exitCode,
            state,
            deadlineFired,
            killExitCode: killRes ? killRes.code : null,
        };
    }

    let partial = null;
    let cleanupResult = null;
    try {
        // Fail-closed environment checks: Linux containers, cgroup v2 and pinned local image digest.
        const info = await dockerOk(['info', '--format', '{{.OSType}}|{{.CgroupVersion}}']);
        const [osType, cgroupVersionRaw] = info.stdout.trim().split('|');
        const cgroupVersion = intOrNull(cgroupVersionRaw);
        if (osType !== 'linux' || cgroupVersion !== 2) {
            throw new Error(`docker must run linux containers on cgroup v2 (got ${osType}, cgroup v${cgroupVersionRaw})`);
        }
        const image = await inspectPinnedImage();
        const [imageId, imageOs, imageArch] = image.stdout.trim().split('|');
        if (imageId !== IMAGE_DIGEST) {
            throw new Error(`image digest mismatch for ${IMAGE_REF}: ${imageId}`);
        }
        const platform = `${imageOs}/${imageArch}`;
        if (platform !== PYTHON_IMAGE_PLATFORM) {
            throw new Error(`image platform mismatch: ${platform}`);
        }

        const cpuFlagsLimit = hardeningFlags({
            cpus: LIMITS.cpu.limitedCpus,
            memoryBytes: LIMITS.cpu.memoryBytes,
            memorySwapBytes: LIMITS.cpu.memoryBytes,
            pidsLimit: LIMITS.cpu.pidsLimit,
        });
        const cpuFlagsControl = hardeningFlags({
            cpus: LIMITS.cpu.controlCpus,
            memoryBytes: LIMITS.cpu.memoryBytes,
            memorySwapBytes: LIMITS.cpu.memoryBytes,
            pidsLimit: LIMITS.cpu.pidsLimit,
        });

        // Concurrent control job: started first, NOT awaited until the four limit tests finish.
        const controlFlags = hardeningFlags({
            cpus: LIMITS.controlJob.cpus,
            memoryBytes: LIMITS.controlJob.memoryBytes,
            memorySwapBytes: LIMITS.controlJob.memorySwapBytes,
            pidsLimit: LIMITS.controlJob.pidsLimit,
        });
        const controlJobStarted = await createAndStart('control-job', controlFlags, pythonArg(CONTROL_JOB_SCRIPT));
        const controlEarlyState = await inspectState(controlJobStarted.id);

        // 1. CPU limit: --cpus=1 throttles and caps aggregate usage near one core; --cpus=2 control does not.
        const cpuLimitRun = await runToCompletion('cpu-limit', cpuFlagsLimit, pythonArg(CPU_SCRIPT));
        const cpuLimitLines = parseKeyValueLines(cpuLimitRun.output.stdout);
        const cpuLimitMax = cpuLimitLines.get('CPU_MAX') || [];
        const cpuLimitThrottle = cpuLimitLines.get('CPU_THROTTLE') || [];
        const cpuLimitDelta = intOrNull((cpuLimitLines.get('CPU_TWO_PROC_DELTA') || [null])[0]);
        const cpuLimitNrThrottled = intOrNull(cpuLimitThrottle[0]);
        const cpuLimitThrottledUsec = intOrNull(cpuLimitThrottle[1]);
        const cpuLimitDone = (cpuLimitLines.get('CPU_DONE') || [null])[0] === 'True';
        const cpuLimitQuota = intOrNull(cpuLimitMax[0]);
        const cpuLimitPeriod = intOrNull(cpuLimitMax[1]);
        const cpuLimitThrottled = cpuLimitNrThrottled !== null && cpuLimitNrThrottled > 0
            && cpuLimitThrottledUsec !== null && cpuLimitThrottledUsec > 0;
        const cpuLimitWithinBudget = cpuLimitDelta !== null && cpuLimitDelta > 0
            && cpuLimitDelta <= LIMITS.cpu.limitedTwoProcessDeltaUpperBoundUsec;
        const cpuLimit = {
            containerFlags: {
                cpus: LIMITS.cpu.limitedCpus,
                memoryBytes: LIMITS.cpu.memoryBytes,
                memorySwapBytes: LIMITS.cpu.memoryBytes,
                pidsLimit: LIMITS.cpu.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            cgroupController: 'cpu',
            cpuMaxQuotaMicros: cpuLimitQuota,
            cpuMaxPeriodMicros: cpuLimitPeriod,
            expectedCpuMaxQuotaMicros: LIMITS.cpu.cpuMaxQuotaMicros,
            expectedCpuMaxPeriodMicros: LIMITS.cpu.cpuMaxPeriodMicros,
            singleThreadCpuWorkMs: LIMITS.cpu.singleThreadCpuWorkMs,
            singleThreadNrThrottledPositive: cpuLimitNrThrottled !== null && cpuLimitNrThrottled > 0,
            singleThreadThrottledUsecPositive: cpuLimitThrottledUsec !== null && cpuLimitThrottledUsec > 0,
            throttled: cpuLimitThrottled,
            twoProcessWindowMs: LIMITS.cpu.twoProcessWindowMs,
            twoProcessCpuUsageUpperBoundUsec: LIMITS.cpu.limitedTwoProcessDeltaUpperBoundUsec,
            twoProcessCpuUsageWithinOneCoreBudget: cpuLimitWithinBudget,
            exitCode: cpuLimitRun.exitCode,
            oomKilled: cpuLimitRun.state.oomKilled,
            succeeded: cpuLimitRun.exitCode === 0 && !cpuLimitRun.state.oomKilled && cpuLimitDone,
            enforced: cpuLimitThrottled && cpuLimitWithinBudget
                && cpuLimitQuota === LIMITS.cpu.cpuMaxQuotaMicros
                && cpuLimitPeriod === LIMITS.cpu.cpuMaxPeriodMicros
                && cpuLimitRun.exitCode === 0 && !cpuLimitRun.state.oomKilled && cpuLimitDone,
        };

        const cpuControlRun = await runToCompletion('cpu-control', cpuFlagsControl, pythonArg(CPU_SCRIPT));
        const cpuControlLines = parseKeyValueLines(cpuControlRun.output.stdout);
        const cpuControlMax = cpuControlLines.get('CPU_MAX') || [];
        const cpuControlThrottle = cpuControlLines.get('CPU_THROTTLE') || [];
        const cpuControlDelta = intOrNull((cpuControlLines.get('CPU_TWO_PROC_DELTA') || [null])[0]);
        const cpuControlNrThrottled = intOrNull(cpuControlThrottle[0]);
        const cpuControlThrottledUsec = intOrNull(cpuControlThrottle[1]);
        const cpuControlDone = (cpuControlLines.get('CPU_DONE') || [null])[0] === 'True';
        const cpuControlQuota = intOrNull(cpuControlMax[0]);
        const cpuControlPeriod = intOrNull(cpuControlMax[1]);
        const cpuControlNoThrottle = cpuControlNrThrottled === 0 && cpuControlThrottledUsec === 0;
        const cpuControlAboveOneCore = cpuControlDelta !== null
            && cpuControlDelta >= LIMITS.cpu.controlTwoProcessDeltaLowerBoundUsec;
        const cpuControl = {
            containerFlags: {
                cpus: LIMITS.cpu.controlCpus,
                memoryBytes: LIMITS.cpu.memoryBytes,
                memorySwapBytes: LIMITS.cpu.memoryBytes,
                pidsLimit: LIMITS.cpu.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            cgroupController: 'cpu',
            cpuMaxQuotaMicros: cpuControlQuota,
            cpuMaxPeriodMicros: cpuControlPeriod,
            expectedCpuMaxQuotaMicros: LIMITS.cpu.controlCpuMaxQuotaMicros,
            expectedCpuMaxPeriodMicros: LIMITS.cpu.cpuMaxPeriodMicros,
            singleThreadCpuWorkMs: LIMITS.cpu.singleThreadCpuWorkMs,
            singleThreadNrThrottledZero: cpuControlNrThrottled === 0,
            singleThreadThrottledUsecZero: cpuControlThrottledUsec === 0,
            throttled: !cpuControlNoThrottle,
            twoProcessWindowMs: LIMITS.cpu.twoProcessWindowMs,
            twoProcessCpuUsageLowerBoundUsec: LIMITS.cpu.controlTwoProcessDeltaLowerBoundUsec,
            twoProcessCpuUsageAboveOneCoreBudget: cpuControlAboveOneCore,
            exitCode: cpuControlRun.exitCode,
            oomKilled: cpuControlRun.state.oomKilled,
            succeeded: cpuControlRun.exitCode === 0 && !cpuControlRun.state.oomKilled && cpuControlDone,
            multiCoreThroughputObserved: cpuControlNoThrottle && cpuControlAboveOneCore
                && cpuControlQuota === LIMITS.cpu.controlCpuMaxQuotaMicros
                && cpuControlPeriod === LIMITS.cpu.cpuMaxPeriodMicros
                && cpuControlRun.exitCode === 0 && !cpuControlRun.state.oomKilled && cpuControlDone,
        };

        // 2. RAM limit: 64 MiB cgroup limit OOM-kills a 96 MiB allocator; 32 MiB control succeeds.
        const memoryFlags = hardeningFlags({
            cpus: 1,
            memoryBytes: LIMITS.memory.limitBytes,
            memorySwapBytes: LIMITS.memory.limitBytes,
            pidsLimit: LIMITS.memory.pidsLimit,
        });
        const memoryLimitRun = await runToCompletion('ram-limit', memoryFlags, pythonArg(RAM_LIMIT_SCRIPT));
        const memoryLimitSurvived = parseKeyValueLines(memoryLimitRun.output.stdout).has('RAM_LIMIT_SURVIVED');
        const memoryLimitOomObserved = memoryLimitRun.state.oomKilled === true && memoryLimitRun.exitCode === 137;
        const memoryLimit = {
            containerFlags: {
                cpus: 1,
                memoryBytes: LIMITS.memory.limitBytes,
                memorySwapBytes: LIMITS.memory.limitBytes,
                pidsLimit: LIMITS.memory.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            cgroupController: 'memory',
            memoryMaxBytes: LIMITS.memory.limitBytes,
            requestedAllocationBytes: LIMITS.memory.limitedAllocationBytes,
            oomKilled: memoryLimitRun.state.oomKilled,
            exitCode: memoryLimitRun.exitCode,
            survivedMarkerPresent: memoryLimitSurvived,
            oomKillObserved: memoryLimitOomObserved,
            enforced: memoryLimitOomObserved && !memoryLimitSurvived,
        };

        const memoryControlRun = await runToCompletion('ram-control', memoryFlags, pythonArg(RAM_CONTROL_SCRIPT));
        const memoryControlMatched = memoryControlRun.output.stdout.trim()
            === `RAM_CONTROL_OK ${LIMITS.memory.controlAllocationBytes}`;
        const memoryControl = {
            containerFlags: {
                cpus: 1,
                memoryBytes: LIMITS.memory.limitBytes,
                memorySwapBytes: LIMITS.memory.limitBytes,
                pidsLimit: LIMITS.memory.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            cgroupController: 'memory',
            memoryMaxBytes: LIMITS.memory.limitBytes,
            requestedAllocationBytes: LIMITS.memory.controlAllocationBytes,
            oomKilled: memoryControlRun.state.oomKilled,
            exitCode: memoryControlRun.exitCode,
            controlOutputMatched: memoryControlMatched,
            succeeded: memoryControlRun.exitCode === 0 && !memoryControlRun.state.oomKilled && memoryControlMatched,
        };

        // 3. Time limit: orchestrator kills a 30s sleeper with SIGKILL at a fixed 1000ms deadline.
        const timeFlags = hardeningFlags({
            cpus: 1,
            memoryBytes: 64 * 1024 * 1024,
            memorySwapBytes: 64 * 1024 * 1024,
            pidsLimit: 32,
        });
        const timeLimitRun = await runWithDeadline(
            'time-limit',
            timeFlags,
            ['sleep', '30'],
            LIMITS.time.limitedDeadlineMs,
        );
        const timeLimitKilledByDeadline = timeLimitRun.deadlineFired === true
            && timeLimitRun.killExitCode === 0
            && timeLimitRun.exitCode === 137;
        const timeLimit = {
            containerFlags: {
                cpus: 1,
                memoryBytes: 64 * 1024 * 1024,
                memorySwapBytes: 64 * 1024 * 1024,
                pidsLimit: 32,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            deadlineMs: LIMITS.time.limitedDeadlineMs,
            workload: LIMITS.time.limitedWorkload,
            killMechanism: LIMITS.time.killMechanism,
            killSignal: LIMITS.time.killSignal,
            deadlineFired: timeLimitRun.deadlineFired,
            killSucceeded: timeLimitRun.killExitCode === 0,
            killedByDeadline: timeLimitKilledByDeadline,
            exitCode: timeLimitRun.exitCode,
            oomKilled: timeLimitRun.state.oomKilled,
            runningAfterExit: timeLimitRun.state.running,
            statusAfterExit: timeLimitRun.state.status,
            enforced: timeLimitKilledByDeadline && timeLimitRun.state.oomKilled === false
                && timeLimitRun.state.running === false,
        };

        const timeControlRun = await runWithDeadline(
            'time-control',
            timeFlags,
            ['sleep', '0.2'],
            LIMITS.time.controlDeadlineMs,
        );
        const timeControl = {
            containerFlags: {
                cpus: 1,
                memoryBytes: 64 * 1024 * 1024,
                memorySwapBytes: 64 * 1024 * 1024,
                pidsLimit: 32,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            deadlineMs: LIMITS.time.controlDeadlineMs,
            workload: LIMITS.time.controlWorkload,
            deadlineFired: timeControlRun.deadlineFired,
            killedByDeadline: timeControlRun.deadlineFired === true,
            exitCode: timeControlRun.exitCode,
            oomKilled: timeControlRun.state.oomKilled,
            completedBeforeDeadline: timeControlRun.deadlineFired === false && timeControlRun.exitCode === 0,
        };

        // 4. Output-size limit: RLIMIT_FSIZE (ulimit -f 16 = 8192 bytes) stops a 64 KiB file writer with SIGXFSZ.
        const outputFlags = hardeningFlags({
            cpus: 1,
            memoryBytes: 64 * 1024 * 1024,
            memorySwapBytes: 64 * 1024 * 1024,
            pidsLimit: LIMITS.output.pidsLimit,
        });
        const outputLimitRun = await runToCompletion('output-limit', outputFlags, OUTPUT_LIMIT_COMMAND);
        const outputLimitBytes = intOrNull(outputLimitRun.output.stdout.trim().split(/\s+/).pop());
        const outputLimit = {
            containerFlags: {
                cpus: 1,
                memoryBytes: 64 * 1024 * 1024,
                memorySwapBytes: 64 * 1024 * 1024,
                pidsLimit: LIMITS.output.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            mechanism: LIMITS.output.mechanism,
            fsizeBlocks: LIMITS.output.fsizeBlocks,
            blockSizeBytes: LIMITS.output.blockSizeBytes,
            fsizeLimitBytes: LIMITS.output.fsizeLimitBytes,
            writeAttemptBytes: LIMITS.output.limitedAttemptBytes,
            bytesWritten: outputLimitBytes,
            exitCode: outputLimitRun.exitCode,
            terminatedBySigxfsz: outputLimitRun.exitCode === 153,
            cappedAtLimit: outputLimitBytes === LIMITS.output.fsizeLimitBytes
                && outputLimitBytes < LIMITS.output.limitedAttemptBytes,
            enforced: outputLimitRun.exitCode === 153
                && outputLimitBytes === LIMITS.output.fsizeLimitBytes,
        };

        const outputControlRun = await runToCompletion('output-control', outputFlags, OUTPUT_CONTROL_COMMAND);
        const outputControlBytes = intOrNull(outputControlRun.output.stdout.trim().split(/\s+/).pop());
        const outputControl = {
            containerFlags: {
                cpus: 1,
                memoryBytes: 64 * 1024 * 1024,
                memorySwapBytes: 64 * 1024 * 1024,
                pidsLimit: LIMITS.output.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
            },
            mechanism: LIMITS.output.mechanism,
            fsizeBlocks: LIMITS.output.fsizeBlocks,
            blockSizeBytes: LIMITS.output.blockSizeBytes,
            fsizeLimitBytes: LIMITS.output.fsizeLimitBytes,
            writeAttemptBytes: LIMITS.output.controlAttemptBytes,
            bytesWritten: outputControlBytes,
            exitCode: outputControlRun.exitCode,
            succeeded: outputControlRun.exitCode === 0,
            exactBytes: outputControlBytes === LIMITS.output.controlAttemptBytes,
        };

        // 5. Concurrent control job: await only now, after all four limit containers completed.
        const controlJobExitCode = await waitExit(controlJobStarted.id);
        const controlJobState = await inspectState(controlJobStarted.id);
        const controlJobOutput = await logs(controlJobStarted.id);
        const controlJobLine = controlJobOutput.stdout.trim();
        const controlJobParts = controlJobLine.split(/\s+/);
        const controlJobBytes = controlJobParts[0] === 'CONTROL_OK' ? intOrNull(controlJobParts[1]) : null;
        const controlJobByteSum = controlJobParts[0] === 'CONTROL_OK' ? intOrNull(controlJobParts[2]) : null;
        const controlJobSumSquares = controlJobParts[0] === 'CONTROL_OK' ? intOrNull(controlJobParts[3]) : null;
        const controlJobSha = controlJobParts[0] === 'CONTROL_OK' ? controlJobParts[4] : null;
        const controlJobExpectedLine = [
            'CONTROL_OK',
            LIMITS.controlJob.expectedOutputBytes,
            LIMITS.controlJob.expectedByteSum,
            LIMITS.controlJob.expectedComputedSumSquares,
            LIMITS.controlJob.expectedOutputSha256,
        ].join(' ');
        const controlJob = {
            containerFlags: {
                cpus: LIMITS.controlJob.cpus,
                memoryBytes: LIMITS.controlJob.memoryBytes,
                memorySwapBytes: LIMITS.controlJob.memorySwapBytes,
                pidsLimit: LIMITS.controlJob.pidsLimit,
                network: 'none',
                capDrop: 'ALL',
                readOnlyRootfs: true,
                tmpfs: TMPFS_FLAG,
                publishedPortCount: 0,
                sharedMountWithLimitContainers: false,
            },
            initialSleepMs: LIMITS.controlJob.initialSleepMs,
            computeRange: LIMITS.controlJob.computeRange,
            expectedComputedSumSquares: LIMITS.controlJob.expectedComputedSumSquares,
            computedSumSquaresMatched: controlJobSumSquares === LIMITS.controlJob.expectedComputedSumSquares,
            expectedOutputBytes: LIMITS.controlJob.expectedOutputBytes,
            observedOutputBytes: controlJobBytes,
            outputBytesExact: controlJobBytes === LIMITS.controlJob.expectedOutputBytes,
            expectedByteSum: LIMITS.controlJob.expectedByteSum,
            byteSumMatched: controlJobByteSum === LIMITS.controlJob.expectedByteSum,
            expectedOutputSha256: LIMITS.controlJob.expectedOutputSha256,
            sha256Matched: controlJobSha === LIMITS.controlJob.expectedOutputSha256,
            stdoutExactMatch: controlJobLine === controlJobExpectedLine,
            startedBeforeLimitContainers: true,
            runningWhenLimitPhaseStarted: controlEarlyState.running === true,
            waitedOnlyAfterLimitTestsCompleted: true,
            exitCode: controlJobExitCode,
            oomKilled: controlJobState.oomKilled,
            unaffected: controlJobExitCode === 0
                && controlJobState.oomKilled === false
                && controlEarlyState.running === true
                && controlJobSumSquares === LIMITS.controlJob.expectedComputedSumSquares
                && controlJobBytes === LIMITS.controlJob.expectedOutputBytes
                && controlJobByteSum === LIMITS.controlJob.expectedByteSum
                && controlJobSha === LIMITS.controlJob.expectedOutputSha256
                && controlJobLine === controlJobExpectedLine,
        };

        partial = {
            schemaVersion: SCHEMA_VERSION,
            scope: {
                label: SCOPE_LABEL,
                environment: 'docker-desktop-linux-containers-cgroup-v2',
                notClaimed: [
                    'production-linux-host-go-judge',
                    'virtual-machine',
                    'kata-containers',
                    'firecracker-microvm',
                ],
            },
            image: {
                ref: IMAGE_REF,
                digest: imageId,
                digestVerified: true,
                platform,
                cgroupVersion,
            },
            mechanisms: {
                cpu: 'docker --cpus cgroup v2 cpu.max quota/period; busy-loop throttle counters read from cpu.stat',
                memory: 'docker --memory/--memory-swap cgroup v2 memory.max; kernel OOM kill observed via docker inspect OOMKilled and exit 137',
                time: LIMITS.time.killMechanism,
                output: LIMITS.output.mechanism,
                controlJob: 'detached container started before the four limit containers and awaited only after all four finished',
            },
            cpuLimit,
            cpuControl,
            memoryLimit,
            memoryControl,
            timeLimit,
            timeControl,
            outputLimit,
            outputControl,
            controlJob,
            boundaries: { ...BOUNDARIES },
        };
    } finally {
        const removed = new Set();
        for (const [role, entry] of tracked) {
            const target = entry.id || entry.name;
            const res = await spawnDocker(['rm', '-f', target]);
            if (res.code === 0) removed.add(role);
        }
        // Safety sweep: remove only containers carrying this run's exact unique prefix.
        const ps = await spawnDocker(['ps', '-a', '--format', '{{.ID}}|{{.Names}}']);
        if (ps.code === 0) {
            for (const raw of ps.stdout.split(/\r?\n/)) {
                const line = raw.trim();
                if (!line) continue;
                const [id, name] = line.split('|');
                if (name && name.startsWith(runNamePrefix)) {
                    await spawnDocker(['rm', '-f', id]);
                }
            }
        }
        const leftoverContainers = await (async () => {
            const fresh = await spawnDocker(['ps', '-a', '--format', '{{.ID}}|{{.Names}}']);
            if (fresh.code !== 0) return [`docker-ps-failed-${fresh.code}`];
            return fresh.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => {
                const name = l.split('|')[1] || '';
                return name.startsWith(runNamePrefix);
            });
        })();
        const leftoverNetworks = await (async () => {
            const fresh = await spawnDocker(['network', 'ls', '--format', '{{.Name}}']);
            if (fresh.code !== 0) return [`docker-network-ls-failed-${fresh.code}`];
            return fresh.stdout.split(/\r?\n/).map((l) => l.trim()).filter((name) => name.startsWith(runNamePrefix));
        })();
        cleanupResult = {
            containersCreatedCount: createdCount,
            containersRemovedCount: removed.size,
            leftoverContainerCount: leftoverContainers.length,
            leftoverNetworkCount: leftoverNetworks.length,
        };
    }

    if (!partial || !cleanupResult) throw new Error('audit did not produce evidence');
    const evidence = {
        ...partial,
        cleanup: cleanupResult,
    };
    const summary = evaluateLimitsEvidence(evidence);
    evidence.summary = {
        fourLimitsEnforced: summary.fourLimitsEnforced,
        limitedCasesCount: summary.limitedCasesCount,
        limitedCasesEnforcedCount: summary.limitedCasesEnforcedCount,
        controlJobUnaffected: summary.controlJobUnaffected,
        cpuControlMultiCoreObserved: summary.cpuControlMultiCoreObserved,
        cleanupConfirmed: summary.cleanupConfirmed,
        containersCreatedCount: cleanupResult.containersCreatedCount,
        containersRemovedCount: cleanupResult.containersRemovedCount,
        leftoverContainerCount: cleanupResult.leftoverContainerCount,
        leftoverNetworkCount: cleanupResult.leftoverNetworkCount,
        publishedPortCount: 0,
        forbiddenPort8888Used: false,
    };
    return evidence;
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    runAudit()
        .then((evidence) => {
            const outPath = resolve(DEFAULT_ROOT, EVIDENCE_REL);
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileSync(outPath, canonicalJson(evidence), 'utf8');
            console.log(`Wrote ${EVIDENCE_REL}`);
            console.log(`fourLimitsEnforced=${evidence.summary.fourLimitsEnforced} controlJobUnaffected=${evidence.summary.controlJobUnaffected} leftoverContainers=${evidence.cleanup.leftoverContainerCount}`);
            if (!evidence.summary.fourLimitsEnforced || !evidence.summary.controlJobUnaffected) process.exitCode = 1;
        })
        .catch((err) => {
            console.error(err && err.stack ? err.stack : String(err));
            process.exitCode = 1;
        });
}
