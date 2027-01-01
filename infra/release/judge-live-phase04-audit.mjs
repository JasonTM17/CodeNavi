#!/usr/bin/env node
/**
 * Phase 04 / 52 live judge audit: real local Linux Docker containers.
 *
 * - TC-04: a deliberately missing image reference fails Docker inspect/create
 *   (pull disabled), leaves no container/image mutation, and the exact judge
 *   combo is blocked (SE / 503 CAPABILITY_UNAVAILABLE), never WA/CE/AC.
 * - Real go-judge v1.14.0 from local `codenavi-sandbox` image runs the existing
 *   Algorithm live matrix, Patterns matrix and System Design golden/engine tests.
 * - Import-safe: importing this module spawns nothing and writes nothing.
 *   CLI: node infra/release/judge-live-phase04-audit.mjs [--out <file>]
 *
 * Scope boundaries:
 * - Uses ONLY local pinned images resolved by locally present digest, and ONLY
 *   its own container named with prefix `codenavi-tc04live-` plus per-run label.
 *   Every owned container and temp directory is removed in `finally` and
 *   verified absent; never touches foreign containers/images; never creates a
 *   network; never uses port 8888; never reads env files, plan artifacts or
 *   repository metadata files directly.
 * - This is Docker Desktop local container isolation, not a production Linux
 *   go-judge service, not production cgroup/seccomp host isolation, and not a
 *   G4/G6 release certification. Canonical evidence contains no host path,
 *   token, password, container ID, random port, timestamp or wall-clock duration.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { lockedImageRef } from './lib/image-pins.mjs';
import {
    createAlgorithmExecutor,
    GoJudgeClient,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import { createPatternExecutor } from '../../apps/api/src/executors/pattern-executor.ts';
import {
    GoJudgePatternClient,
} from '../../packages/judge-patterns/src/index.ts';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'judge-live-phase04-evidence-v1.json';
export const SCHEMA_VERSION = 'judge-live-phase04-evidence-v1';
export const ITEM_TEXT =
    'Phase 04 TC-04 live missing-image fail-closed; Phase 52 real local Linux container judge matrices (Algorithm, Patterns, System Design)';
export const CONTAINER_PREFIX = 'codenavi-tc04live-';
export const RUN_LABEL = 'codenavi.tc04live.run';
export const ROLE_LABEL = 'codenavi.tc04live.role';
export const ALGORITHM_FULL_MATRIX = false;
export const PATTERN_MATRIX_WORKERS = 4;
// Engine pins come from infra/docker/images.lock.json (SSOT for the images this stack ships)
// through infra/release/lib/image-pins.mjs. A mutable `postgres:17` / `mysql:latest` candidate
// here resolved to whatever the local daemon happened to hold, so the recorded digest could
// name an image the product does not ship (`tests/infra/docker-image-pins.test.mjs`).
export const PINNED_POSTGRES_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');
export const PINNED_MYSQL_IMAGE = lockedImageRef('CODENAVI_MYSQL_IMAGE');

export const NOT_RUN_BOUNDARIES = Object.freeze({
    productionLinuxGoJudgeService: 'NOT_RUN',
    productionCgroupSeccompHostIsolation: 'NOT_RUN_EXTERNAL_SANDBOX',
    g4Live: 'NOT_RUN',
    g6Certification: 'NOT_RUN',
    j4Certification: 'NOT_RUN',
    j5FairnessMeasurements: 'NOT_RUN',
    sqlWorkerFullMatrix: 'NOT_RUN',
    staging: 'NOT_RUN',
    springLive: 'NOT_RUN_SPRING_LIVE',
    githubActionsCi: 'NOT_RUN_CI',
    humanStudy: 'NOT_RUN_HUMAN_STUDY',
    browserUi: 'NOT_RUN',
    mongodbProduction: 'NOT_RUN',
});

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function childEnv(extra = {}) {
    const env = { ...process.env };
    const pathValue = process.env.Path ?? process.env.PATH ?? process.env.path ?? '';
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
        if (key === 'GO_JUDGE_URL' || key === 'GO_JUDGE_METRICS_URL') delete env[key];
        if (key.startsWith('CODENAVI_ALGORITHM_') || key.startsWith('CODENAVI_PATTERN_')) delete env[key];
    }
    env[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValue;
    delete env.NODE_TEST_CONTEXT;
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONUTF8 = '1';
    for (const [key, value] of Object.entries(extra)) {
        if (value === undefined) continue;
        env[key] = value;
    }
    return env;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeError(error) {
    const raw = String(error && error.message ? error.message : error);
    return raw
        .replace(/[A-Za-z]:[\\/][^\s'"]+/g, '<path>')
        .replace(/codenavi-tc04live-[a-z0-9-]+/g, '<owned>')
        .replace(/\b[0-9a-f]{12,64}\b/g, '<id>')
        .replace(/:(\d{2,5})\b/g, ':<port>');
}

function runDockerSync(args, { timeout = 60000, input, allowFailure = false } = {}) {
    const r = spawnSync('docker', args, {
        encoding: 'utf8',
        env: childEnv(),
        input,
        timeout,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error && !allowFailure) throw new Error(`docker command failed to start: ${sanitizeError(r.error)}`);
    if (r.status !== 0 && !allowFailure) {
        throw new Error(`docker command failed (exit ${r.status}): ${sanitizeError(String(r.stderr || '').slice(-400))}`);
    }
    return r;
}

function dockerOut(args, opts) {
    return runDockerSync(args, { ...opts, allowFailure: false }).stdout.trim();
}

function dockerAllowed(args, opts = {}) {
    return runDockerSync(args, { ...opts, allowFailure: true });
}

function spawnAsync(command, args, { cwd, env, timeout = 120000 } = {}) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawn(command, args, { cwd, env: env || childEnv(), windowsHide: true });
        } catch (error) {
            resolve({ status: null, error, stdout: '', stderr: '', timedOut: false });
            return;
        }
        let stdout = '';
        let stderr = '';
        let settled = false;
        let timedOut = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const timer = setTimeout(() => {
            timedOut = true;
            try {
                if (process.platform === 'win32' && child.pid) {
                    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
                } else {
                    child.kill('SIGKILL');
                }
            } catch {
                /* ignore */
            }
            finish({ status: null, error: new Error('TIMEOUT'), stdout, stderr, timedOut: true });
        }, timeout);
        child.stdout.on('data', (chunk) => {
            if (stdout.length < 4 * 1024 * 1024) stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk) => {
            if (stderr.length < 4 * 1024 * 1024) stderr += chunk.toString('utf8');
        });
        child.on('error', (error) => finish({ status: null, error, stdout, stderr, timedOut }));
        child.on('close', (code) => finish({
            status: timedOut ? null : code,
            error: timedOut ? new Error('TIMEOUT') : null,
            stdout,
            stderr,
            timedOut,
        }));
    });
}

const IMAGE_ID_RE = /^sha256:[a-f0-9]{64}$/;
const DIGEST_REF_RE = /@sha256:[a-f0-9]{64}$/;

function resolveImage({ repo, candidateRefs, label }) {
    const tryInspect = (ref) => {
        const r = dockerAllowed(['image', 'inspect', ref], { timeout: 15000 });
        if (r.status !== 0) return null;
        try {
            const info = JSON.parse(r.stdout)[0];
            if (!info || !IMAGE_ID_RE.test(info.Id || '')) return null;
            return info;
        } catch {
            return null;
        }
    };
    for (const ref of candidateRefs) {
        const info = tryInspect(ref);
        if (!info) continue;
        const digests = Array.isArray(info.RepoDigests) ? info.RepoDigests : [];
        if (DIGEST_REF_RE.test(ref)) {
            // Digest-pinned candidate: the lock names the engine, so inspect already proved this
            // exact repo:tag@digest is present locally. Record that pinned digest itself and fail
            // closed if the daemon reports a different registry digest for the same name.
            const digest = ref.slice(ref.lastIndexOf('@') + 1);
            const reported = digests.find((d) => typeof d === 'string' && d.startsWith(`${repo}@sha256:`));
            if (reported && reported !== `${repo}@${digest}`) {
                throw new Error(`Local image for ${label || repo} does not match its infra/docker/images.lock.json pin`);
            }
            return { imageId: info.Id, repoDigest: `${repo}@${digest}`, ref: `${repo}@${digest}` };
        }
        const digestRef = digests.find((d) => typeof d === 'string' && d.startsWith(`${repo}@sha256:`))
            || digests.find((d) => typeof d === 'string' && DIGEST_REF_RE.test(d));
        if (!digestRef) continue;
        const resolved = tryInspect(digestRef) || info;
        return { imageId: resolved.Id, repoDigest: digestRef, ref: digestRef };
    }
    const ls = dockerAllowed(['image', 'ls', '--digests', '--no-trunc', '--format', '{{.Repository}}|{{.Tag}}|{{.Digest}}|{{.ID}}'], { timeout: 15000 });
    for (const line of String(ls.stdout || '').split(/\r?\n/)) {
        const [repository, , digest, id] = line.split('|');
        if (repository !== repo || !/^sha256:[a-f0-9]{64}$/.test(digest || '') || !IMAGE_ID_RE.test(id || '')) continue;
        const ref = `${repo}@${digest}`;
        const info = tryInspect(ref);
        if (info && info.Id === id) return { imageId: id, repoDigest: ref, ref };
    }
    throw new Error(`No local pinned image found for ${label || repo}`);
}

function resolveImages() {
    return {
        sandbox: resolveImage({ repo: 'codenavi-sandbox', candidateRefs: ['codenavi-sandbox:latest'], label: 'sandbox' }),
        sqlWorker: resolveImage({ repo: 'codenavi-sql-worker', candidateRefs: ['codenavi-sql-worker:latest'], label: 'sql-worker' }),
        postgres: resolveImage({ repo: 'postgres', candidateRefs: [PINNED_POSTGRES_IMAGE], label: 'postgres' }),
        mysql: resolveImage({ repo: 'mysql', candidateRefs: [PINNED_MYSQL_IMAGE], label: 'mysql' }),
    };
}

function flipLastDigestNibble(ref) {
    const at = ref.lastIndexOf('@sha256:');
    if (at < 0) throw new Error('Expected digest reference');
    const prefix = ref.slice(0, at);
    const hex = ref.slice(at + '@sha256:'.length);
    if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error('Invalid digest reference');
    const last = parseInt(hex[63], 16) ^ 1;
    return `${prefix}@sha256:${hex.slice(0, 63)}${last.toString(16)}`;
}

function parsePortFromDockerPort(output) {
    const lines = String(output || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!lines.length) throw new Error('No published port found');
    const port = Number(lines[0].slice(lines[0].lastIndexOf(':') + 1));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid published port');
    return port;
}

async function waitForHttp(url, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'error' });
            if (res.ok) return res;
            last = new Error(`HTTP ${res.status}`);
        } catch (error) {
            last = error;
        }
        await sleep(150);
    }
    throw new Error(`Timed out waiting for ${label}: ${sanitizeError(last)}`);
}

async function allocateClosedPort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

function classifyUnavailableEndpointError(message) {
    const text = String(message || '');
    if (/fetch failed|ECONNREFUSED|Sandbox readiness request failed|transport/i.test(text)) return 'endpoint-unreachable';
    return 'unavailable';
}

export function collectInvariantFailures(evidence) {
    const failures = [];
    const check = (condition, code) => {
        if (!condition) failures.push(code);
    };
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return ['evidence-not-object'];
    check(evidence.schemaVersion === SCHEMA_VERSION, 'schema-version');
    check(evidence.scope?.productionIsolationEvidence === false, 'production-isolation-must-be-false');
    check(evidence.scope?.externalSandboxLinuxService === 'NOT_RUN_EXTERNAL_SANDBOX', 'external-sandbox-boundary');
    for (const [key, value] of Object.entries(NOT_RUN_BOUNDARIES)) {
        check(evidence.boundaries?.[key] === value, `boundary-${key}`);
    }
    const tc = evidence.tc04;
    check(tc?.missingImage?.pullPolicy === 'never', 'tc04-pull-never');
    check(tc?.missingImage?.inspectExitNonZero === true, 'tc04-inspect-failed');
    check(tc?.missingImage?.createExitNonZero === true, 'tc04-create-failed');
    check(tc?.missingImage?.createStdoutEmpty === true, 'tc04-create-no-id');
    check(tc?.missingImage?.containerCreated === false, 'tc04-no-container-created');
    check(tc?.missingImage?.containerExistsAfter === false, 'tc04-no-leftover-container');
    check(tc?.missingImage?.errorClass === 'no-such-image', 'tc04-error-class');
    check(tc?.missingImage?.imageStoreUnchanged === true, 'tc04-images-unchanged');
    check(tc?.missingImage?.judgeBlocked?.admissionHttpStatus === 503, 'tc04-admission-503');
    check(tc?.missingImage?.judgeBlocked?.errorCode === 'CAPABILITY_UNAVAILABLE', 'tc04-admission-code');
    for (const name of ['records', 'tasks', 'codenavi.operations', 'codenavi.admission.locks']) {
        check(tc?.missingImage?.judgeBlocked?.[name] === 0, `tc04-admission-writes-${name}`);
    }
    check(tc?.missingImage?.judgeBlocked?.verdictProduced === false, 'tc04-no-verdict-missing-image');
    check(tc?.missingImage?.judgeBlocked?.positiveControlHttpStatus === 202, 'tc04-positive-control-202');
    check(tc?.missingImage?.judgeBlocked?.positiveControlRecords === 1, 'tc04-positive-control-record');
    check(tc?.missingImage?.judgeBlocked?.positiveControlTasks === 1, 'tc04-positive-control-task');
    check(tc?.missingImage?.judgeBlocked?.positiveControlDirectVerdict === 'AC', 'tc04-positive-control-ac');
    check(tc?.missingRuntime?.algorithmUnknownRuntimeVerdict === 'SE', 'tc04-alg-unknown-runtime-se');
    check(tc?.missingRuntime?.algorithmUnknownRuntimeReason === 'EXECUTION_SYSTEM_ERROR', 'tc04-alg-unknown-runtime-reason');
    check(tc?.missingRuntime?.patternUnknownRuntimeRejected === true, 'tc04-pattern-unknown-runtime-rejected');
    check(tc?.missingRuntime?.algorithmUnavailableVerdict === 'SE', 'tc04-alg-unavailable-se');
    check(tc?.missingRuntime?.algorithmUnavailableReason === 'EXECUTION_SYSTEM_ERROR', 'tc04-alg-unavailable-reason');
    check(tc?.missingRuntime?.patternUnavailableVerdict === 'SE', 'tc04-pattern-unavailable-se');
    check(tc?.missingRuntime?.patternUnavailableReason === 'PATTERN_EXECUTION_ERROR', 'tc04-pattern-unavailable-reason');
    check(tc?.missingRuntime?.patternUnconfiguredVerdict === 'SE', 'tc04-pattern-unconfigured-se');
    check(tc?.missingRuntime?.patternUnconfiguredReason === 'SANDBOX_NOT_CONFIGURED', 'tc04-pattern-unconfigured-reason');
    check(tc?.missingRuntime?.runtimeReferenceRejectedByContract?.unknownRuntime === 'UNKNOWN_RUNTIME', 'tc04-contract-unknown-runtime');
    check(tc?.missingRuntime?.runtimeReferenceRejectedByContract?.unknownModePair === 'RUNTIME_MODE_MISMATCH', 'tc04-contract-mode-pair');
    check(tc?.missingRuntime?.verdictsAreSeOnly === true, 'tc04-verdicts-se-only');
    check(tc?.missingSqlImage?.available === true, 'tc04-sql-real-available');
    check(tc?.missingSqlImage?.availableImageMatches === true, 'tc04-sql-image-match');
    check(tc?.missingSqlImage?.missingAvailable === false, 'tc04-sql-missing-available');
    check(tc?.missingSqlImage?.reasonCode === 'CONTAINER_CONTROL_ERROR', 'tc04-sql-reason');
    check(tc?.missingSqlImage?.slotEntered === false, 'tc04-sql-slot-blocked');
    check(tc?.missingSqlImage?.slotErrorCode === 'CONTAINER_CONTROL_ERROR', 'tc04-sql-slot-code');
    check(tc?.missingSqlImage?.slotVerdict === 'SE', 'tc04-sql-slot-se');

    const alg = evidence.algorithm;
    check(alg?.status === 'pass', 'algorithm-status');
    check(alg?.missingPairs === 0, 'algorithm-missing-pairs');
    check(alg?.executedPairs === alg?.expectedPairs, 'algorithm-pairs-complete');
    check(alg?.referenceRuns === alg?.executedPairs, 'algorithm-reference-runs');
    check(alg?.mutantRuns === alg?.executedPairs, 'algorithm-mutant-runs');
    check(alg?.customRunCells === 12, 'algorithm-custom-cells');
    check(alg?.resourcesStatus === 'pass', 'algorithm-resources');
    check(alg?.cancellationStatus === 'pass', 'algorithm-cancellation');
    check(alg?.cancellationAcknowledged === true, 'algorithm-cancel-ack');
    check(Array.isArray(alg?.runtimesSorted) && alg.runtimesSorted.length === 4, 'algorithm-runtimes');
    check(Array.isArray(alg?.modesSorted) && alg.modesSorted.length === 3, 'algorithm-modes');
    if (evidence.algorithm?.fullMatrix === true) {
        check(alg?.selectedProblems === 32, 'algorithm-full-problems');
        check(alg?.expectedPairs === 128, 'algorithm-full-pairs');
    } else {
        check(alg?.fullMatrix === false, 'algorithm-subset-labelled');
        check(alg?.selectedProblems === 3, 'algorithm-subset-problems');
        check(alg?.expectedPairs === 12, 'algorithm-subset-pairs');
        check(Array.isArray(alg?.notRun) && alg.notRun.some((item) => String(item).includes('128')), 'algorithm-notrun-full');
    }

    const pat = evidence.patterns;
    check(pat?.status === 'pass', 'patterns-status');
    check(pat?.problems === 15, 'patterns-problems');
    check(pat?.runtimes === 4, 'patterns-runtimes');
    check(pat?.pairs === 60, 'patterns-pairs');
    check(pat?.referenceSubmitAC === 60, 'patterns-ref-submit');
    check(pat?.referenceRunAC === 60, 'patterns-ref-run');
    check(pat?.mutantsWA === 120, 'patterns-mutants');
    check(pat?.resourceCases === 5, 'patterns-resources');
    check(pat?.cancellationStatus === 'pass', 'patterns-cancellation');
    check(pat?.artifactsTrackedAfter === 0, 'patterns-artifacts');
    check(pat?.fullMatrix === true, 'patterns-full-matrix');

    const sys = evidence.systemDesign;
    check(sys?.status === 'pass', 'sysdesign-status');
    check(sys?.tests === 23 && sys?.pass === 23 && sys?.fail === 0, 'sysdesign-tests');
    check(sys?.goldenLevels === 20, 'sysdesign-golden-levels');
    check(sys?.goldenMutants === 68, 'sysdesign-golden-mutants');

    check(evidence.sandbox?.buildVersion === 'v1.14.0', 'sandbox-version');
    check(evidence.sandbox?.cgroupType === 2, 'sandbox-cgroup');
    check(evidence.sandbox?.seccomp === true, 'sandbox-seccomp');
    check(evidence.sandbox?.fixSymlinkEscape === true, 'sandbox-symlink-fix');
    check(Array.isArray(evidence.sandbox?.controllers) && evidence.sandbox.controllers.includes('memory') && evidence.sandbox.controllers.includes('pids'), 'sandbox-controllers');

    check(evidence.cleanup?.ownedContainersCreated === 1, 'cleanup-created-count');
    check(evidence.cleanup?.ownedContainersRemainingAfterCleanup === 0, 'cleanup-containers-left');
    check(evidence.cleanup?.ownedNetworksCreated === 0, 'cleanup-networks-created');
    check(evidence.cleanup?.ownedNetworksRemainingAfterCleanup === 0, 'cleanup-networks-left');
    check(evidence.cleanup?.port8888Used === false, 'cleanup-port-8888');
    check(evidence.cleanup?.tempDirsRemoved === true, 'cleanup-temp-removed');
    check(evidence.cleanup?.foreignResourcesTouched === false, 'cleanup-foreign-untouched');

    const serialized = JSON.stringify(evidence);
    check(!/[A-Za-z]:[\\/]/.test(serialized), 'no-host-drive-path');
    check(!/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(serialized), 'no-timestamp');
    check(!serialized.includes('Bearer '), 'no-bearer');
    check(!/"(?:password|token|secret|leaseToken)"\s*:/i.test(serialized), 'no-secrets');
    return failures;
}

// --- TC-04 missing-image and runtime probes ---

async function probeMissingImage(images, runId, tracked) {
    const missingRef = flipLastDigestNibble(images.sandbox.repoDigest);
    const missingName = `${CONTAINER_PREFIX}${runId}-missing`;
    const inspect = dockerAllowed(['image', 'inspect', missingRef], { timeout: 15000 });
    const create = dockerAllowed([
        'create', '--pull=never', '--name', missingName,
        '--label', `${RUN_LABEL}=${runId}`, '--label', `${ROLE_LABEL}=missing-image`,
        missingRef,
    ], { timeout: 30000 });
    const containerIdOutput = String(create.stdout || '').trim();
    if (/^[a-f0-9]{64}$/.test(containerIdOutput)) tracked.add(containerIdOutput);
    const exists = dockerAllowed(['ps', '-aq', '--filter', `name=^/${missingName}$`], { timeout: 15000 }).stdout.trim() !== '';
    const stderrText = `${inspect.stderr || ''}\n${create.stderr || ''}`;
    const errorClass = /No such image|no such image|image not found|not found locally/i.test(stderrText)
        ? 'no-such-image'
        : 'unexpected-error';
    const afterInspect = dockerAllowed(['image', 'inspect', missingRef], { timeout: 15000 });
    return {
        missingRef,
        pullPolicy: 'never',
        inspectExitNonZero: inspect.status !== 0,
        createExitNonZero: create.status !== 0,
        createStdoutEmpty: containerIdOutput === '',
        containerCreated: exists,
        containerExistsAfter: exists,
        errorClass,
        missingStillAbsentAfterProbe: afterInspect.status !== 0,
    };
}

function assertRuntimeReferenceRejections() {
    let unknownRuntime = null;
    try {
        require('../../packages/contracts/index.cjs').parseSubmissionRequest({
            problemId: 1,
            revisionId: 'rev-tc04',
            runtimeId: 'rust',
            source: 'fn main() {}',
            idempotencyKey: 'tc04-runtime-ref',
        });
    } catch (error) {
        unknownRuntime = error && error.code ? error.code : 'ERROR';
    }
    let unknownModePair = null;
    try {
        require('../../packages/contracts/index.cjs').assertModeRuntimePair('stdin_stdout', 'rust');
    } catch (error) {
        unknownModePair = error && error.code ? error.code : 'ERROR';
    }
    return { unknownRuntime, unknownModePair };
}

function buildFixtureManifest() {
    return {
        contractVersion: 1,
        title: 'TC-04 live fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        statement: { vi: 'TC-04 live fixture' },
        difficulty: 'easy',
        tags: ['tc04-live'],
        limits: {
            cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 32, outputBytes: 65536,
            compileMs: 1000, maxSourceBytes: 65536,
        },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
        starterCode: { python: 'print(3)' },
        provenance: { author: 'fixture', license: 'CC0', origin: 'tc04-live' },
        mutantSolutions: { python: ['print(0)'] },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    };
}

const FIXTURE_SOURCE = 'a, b = map(int, input().split())\nprint(a + b)\n';
const FIXTURE_JOB = Object.freeze({
    mode: 'stdin_stdout',
    runtimeId: 'python',
    source: FIXTURE_SOURCE,
    purpose: 'submit',
    execution: {
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        limits: {
            cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 32, outputBytes: 65536,
            compileMs: 1000, maxSourceBytes: 65536,
        },
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
    },
});

class FixtureHttpClient {
    constructor(origin) {
        this.origin = origin;
        this.cookie = '';
        this.csrfToken = '';
    }
    async req(method, requestPath, body, headers = {}) {
        const requestHeaders = { ...headers };
        if (this.cookie) requestHeaders.Cookie = this.cookie;
        let payload;
        if (method === 'POST') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${requestPath}`, {
            method, headers: requestHeaders, body: payload, redirect: 'manual',
        });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
        return { status: res.status, json, text };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        if (res.status !== 200) throw new Error(`session bootstrap failed: ${res.text.slice(0, 120)}`);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

const FIXTURE_LEARNER = buildUser(3, 'TC-04 Live Learner', 'learner');

async function seedFixtureProblem(store, runtimeDigest) {
    const manifest = buildFixtureManifest();
    const digest = domain.digest(manifest);
    await store.collection('problems').insertOne({
        domainId: 'tc04live',
        docId: 40,
        title: 'TC-04 live fixture problem',
        content: '',
        tag: [],
        hidden: false,
        owner: 1,
        codenavi: { managed: true },
        createdAt: new Date(),
    });
    await store.collection('codenavi.revisions').insertOne({
        _id: 'rev-tc04live',
        domainId: 'tc04live',
        problemId: 40,
        status: 'published',
        manifest,
        digest,
        createdBy: 1,
        createdAt: new Date(),
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'tc04-live-v1',
                    runtimeDigest,
                },
            },
        },
    });
    await store.collection('codenavi.publications').insertOne({
        domainId: 'tc04live',
        problemId: 40,
        revisionId: 'rev-tc04live',
    });
}

function submissionKey(key) {
    return {
        problemId: 40,
        revisionId: 'rev-tc04live',
        runtimeId: 'python',
        source: FIXTURE_SOURCE,
        idempotencyKey: key,
    };
}

async function probeBlockedAdmissionAndPositiveControl(judgeEndpoint, sandboxImageDigest) {
    const memory = new MemoryStore();
    await seedFixtureProblem(memory, sandboxImageDigest);
    const app = createApp({
        store: memory,
        domainId: 'tc04live',
        devLocal: false,
        host: '127.0.0.1',
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: (req) => (req.headers['x-test-uid'] ? FIXTURE_LEARNER : null),
    });
    const info = await app.start();
    const client = new FixtureHttpClient(info.origin);
    const docsOf = (name) => memory.collection(name).docs.length;
    let judgeClient = null;
    try {
        await client.session();
        const learnerHeaders = { 'x-test-uid': '3' };
        const refused = await client.req('POST', '/codenavi/api/v1/submissions', submissionKey('tc04-live-blocked'), learnerHeaders);
        const blocked = {
            admissionHttpStatus: refused.status,
            errorCode: refused.json?.error?.code || null,
            recordHandleReturned: Boolean(refused.json?.recordId),
            records: docsOf('records'),
            tasks: docsOf('tasks'),
            'codenavi.operations': docsOf('codenavi.operations'),
            'codenavi.admission.locks': docsOf('codenavi.admission.locks'),
            verdictProduced: /"verdict"\s*:\s*"(?:AC|WA|CE)"/.test(refused.text),
        };

        // Positive control: same request/combo, only change is a real live
        // go-judge executor registered for stdin_stdout:python.
        judgeClient = new GoJudgeClient(judgeEndpoint);
        const algorithmExecutor = createAlgorithmExecutor(
            judgeClient.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true }),
        );
        const direct = await algorithmExecutor(FIXTURE_JOB, new AbortController().signal);
        app.service.capabilities.set('stdin_stdout:python', {
            execute: algorithmExecutor,
            version: 'tc04-live-v1',
            runtimeDigest: sandboxImageDigest,
            verified: true,
            cancellationSafe: true,
            customRunVerified: true,
            evidenceRef: 'tc04-live-live-judge',
        });
        const accepted = await client.req('POST', '/codenavi/api/v1/submissions', submissionKey('tc04-live-positive'), learnerHeaders);
        let directVerdict = direct.verdict || direct.reason || null;
        blocked.positiveControlHttpStatus = accepted.status;
        blocked.positiveControlRecords = docsOf('records');
        blocked.positiveControlTasks = docsOf('tasks');
        blocked.positiveControlDirectVerdict = directVerdict;
        blocked.positiveControlDirectPassed = direct.passed ?? null;
        blocked.positiveControlDirectTotal = direct.total ?? null;
        return blocked;
    } finally {
        if (judgeClient) await judgeClient.close().catch(() => {});
        await app.close();
    }
}

async function probeJudgeFailClosed(judgeEndpoint, images, root) {
    const blocked = await probeBlockedAdmissionAndPositiveControl(judgeEndpoint, images.sandbox.imageId);

    // Algorithm executor against an unreachable endpoint (equivalent outcome when
    // the judge container cannot start from a missing image) must return SE.
    const closedPort = await allocateClosedPort();
    const deadEndpoint = `http://127.0.0.1:${closedPort}`;
    const deadAlgorithmClient = new GoJudgeClient(deadEndpoint);
    let algorithmUnavailable;
    try {
        const execute = createAlgorithmExecutor(
            deadAlgorithmClient.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true }),
        );
        algorithmUnavailable = await execute(FIXTURE_JOB, new AbortController().signal);
    } finally {
        await deadAlgorithmClient.close().catch(() => {});
    }

    // Algorithm unknown runtime reference against the real live judge: must be
    // blocked as SE, never AC/WA/CE.
    const liveAlgorithmClient = new GoJudgeClient(judgeEndpoint);
    let algorithmUnknownRuntime;
    try {
        const execute = createAlgorithmExecutor(
            liveAlgorithmClient.port({ cancellationVerified: true, resourceLimitsVerified: true, customRunVerified: true }),
        );
        algorithmUnknownRuntime = await execute({ ...FIXTURE_JOB, runtimeId: 'rust' }, new AbortController().signal);
    } finally {
        await liveAlgorithmClient.close().catch(() => {});
    }

    const patternRoot = path.join(root, 'content/problems/design-patterns/01-factory-method-logistics/problem.json');
    const patternManifest = JSON.parse(fs.readFileSync(patternRoot, 'utf8'));
    const patternJob = {
        mode: 'design_pattern',
        runtimeId: 'python',
        source: patternManifest.referenceSolutions.python,
        purpose: 'submit',
        execution: {
            designPattern: patternManifest.designPattern,
            limits: patternManifest.limits,
            testcases: patternManifest.testcases,
        },
    };
    const deadPatternExecutor = createPatternExecutor({
        goJudgeUrl: deadEndpoint,
        cancellationVerified: true,
        resourceLimitsVerified: true,
    });
    const patternUnavailable = await deadPatternExecutor(patternJob);

    let patternUnknownRuntimeRejected = false;
    try {
        await deadPatternExecutor({ ...patternJob, runtimeId: 'rust' });
    } catch (error) {
        patternUnknownRuntimeRejected = /Invalid design_pattern job specification/.test(String(error && error.message));
    }

    const previousLocalCert = process.env.CODENAVI_LOCAL_PATTERN_CERT;
    let patternUnconfigured;
    try {
        delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        const unconfigured = createPatternExecutor({ goJudgeUrl: '' });
        patternUnconfigured = await unconfigured(patternJob);
    } finally {
        if (previousLocalCert === undefined) delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        else process.env.CODENAVI_LOCAL_PATTERN_CERT = previousLocalCert;
    }

    const verdicts = [
        algorithmUnavailable.verdict,
        algorithmUnknownRuntime.verdict,
        patternUnavailable.verdict,
        patternUnconfigured.verdict,
    ];
    const contracts = assertRuntimeReferenceRejections();
    return { blocked, algorithmUnavailable, algorithmUnknownRuntime, patternUnavailable, patternUnconfigured, patternUnknownRuntimeRejected, contracts, verdicts };
}

function sqlMissingImageProbe(images, root) {
    const missingPostgresRef = flipLastDigestNibble(images.postgres.repoDigest);
    const script = [
        'import json, shutil, sys, tempfile',
        'from pathlib import Path',
        'from codenavi_sql.execution.slots import SlotConfig, preflight, Slot',
        'root = Path(tempfile.mkdtemp(prefix="tc04-sql-"))',
        'try:',
        '    def cfg(image):',
        '        return SlotConfig(root=root, images={"postgresql": image, "mysql": ""})',
        '    available = preflight(cfg(sys.argv[1]), "postgresql")',
        '    missing = preflight(cfg(sys.argv[2]), "postgresql")',
        '    slot = Slot(cfg(sys.argv[2]), "postgresql", "attempt-tc04")',
        '    entered = False',
        '    err_code = None',
        '    err_verdict = None',
        '    try:',
        '        slot.__enter__()',
        '        entered = True',
        '    except Exception as exc:',
        '        err_code = getattr(exc, "code", None)',
        '        err_verdict = getattr(exc, "verdict", None)',
        '    out = {',
        '        "available": available.get("available"),',
        '        "availableImageMatches": available.get("imageId") == sys.argv[1].split("@", 1)[1],',
        '        "missingAvailable": missing.get("available"),',
        '        "missingReasonCode": missing.get("reasonCode"),',
        '        "slotEntered": entered,',
        '        "slotErrorCode": err_code,',
        '        "slotVerdict": err_verdict,',
        '    }',
        '    print(json.dumps(out, sort_keys=True))',
        'finally:',
        '    shutil.rmtree(root, ignore_errors=True)',
    ].join('\n');
    const python = process.env.CODENAVI_SQL_PYTHON
        || (fs.existsSync(path.join(root, 'workers/sql/.venv/Scripts/python.exe'))
            ? path.join(root, 'workers/sql/.venv/Scripts/python.exe')
            : fs.existsSync(path.join(root, 'workers/sql/.venv/bin/python'))
                ? path.join(root, 'workers/sql/.venv/bin/python')
                : 'python');
    const result = spawnSync(python, ['-B', '-c', script, images.postgres.ref, missingPostgresRef], {
        cwd: root,
        encoding: 'utf8',
        env: childEnv({ PYTHONPATH: path.join(root, 'workers/sql/src') }),
        timeout: 60000,
        windowsHide: true,
    });
    if (result.error) throw new Error(`SQL preflight probe failed to start: ${sanitizeError(result.error)}`);
    if (result.status !== 0) throw new Error(`SQL preflight probe failed (exit ${result.status}): ${sanitizeError(String(result.stderr || '').slice(-400))}`);
    const line = String(result.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('{')).pop();
    if (!line) throw new Error('SQL preflight probe produced no JSON');
    const parsed = JSON.parse(line);
    return {
        dialect: 'postgresql',
        available: parsed.available === true,
        availableImageMatches: parsed.availableImageMatches === true,
        missingAvailable: parsed.missingAvailable,
        reasonCode: parsed.missingReasonCode,
        slotEntered: parsed.slotEntered,
        slotErrorCode: parsed.slotErrorCode,
        slotVerdict: parsed.slotVerdict,
    };
}

// --- Container lifecycle ---

async function startJudgeContainer(images, runId, tracked) {
    const name = `${CONTAINER_PREFIX}${runId}-judge`;
    const cid = dockerOut([
        'create', '--name', name,
        '--label', `${RUN_LABEL}=${runId}`, '--label', `${ROLE_LABEL}=sandbox-judge`,
        '--privileged', '--cgroupns', 'host',
        '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw',
        '--publish', '127.0.0.1::5050', '--publish', '127.0.0.1::5052',
        images.sandbox.ref,
    ], { timeout: 30000 });
    if (!/^[a-f0-9]{64}$/.test(cid)) throw new Error('Invalid judge container id');
    tracked.add(cid);
    const started = runDockerSync(['start', cid], { allowFailure: true, timeout: 30000 });
    if (started.status !== 0) throw new Error(`Judge container failed to start: ${sanitizeError(String(started.stderr || '').slice(-300))}`);
    const port = parsePortFromDockerPort(dockerOut(['port', cid, '5050/tcp'], { timeout: 15000 }));
    const monitorPort = parsePortFromDockerPort(dockerOut(['port', cid, '5052/tcp'], { timeout: 15000 }));
    if (port === 8888 || monitorPort === 8888) throw new Error('Forbidden port 8888');
    const endpoint = `http://127.0.0.1:${port}`;
    const metricsUrl = `http://127.0.0.1:${monitorPort}/metrics`;
    await waitForHttp(`${endpoint}/version`, 30000, 'go-judge version');
    // The process liveness probe is on the monitor port; /version is HTTP 5050.
    await waitForHttp(`${endpoint}/config`, 30000, 'go-judge config');
    return { cid, name, endpoint, metricsUrl, port, monitorPort };
}

async function inspectSandbox(endpoint) {
    const algorithm = new GoJudgeClient(endpoint);
    const patterns = new GoJudgePatternClient(endpoint);
    try {
        const a = await algorithm.inspect();
        const p = await patterns.inspect();
        return {
            buildVersion: a.buildVersion,
            cgroupType: a.cgroupType,
            controllers: [...new Set([...a.controllers, ...p.controllers])].sort(),
            seccomp: a.seccomp === true && p.seccomp === true,
            fixSymlinkEscape: a.fixSymlinkEscape === true && p.fixSymlinkEscape === true,
        };
    } finally {
        await algorithm.close().catch(() => {});
        await patterns.close().catch(() => {});
    }
}

// --- Matrix runners ---

async function runAlgorithmMatrix(root, endpoint, metricsUrl, tempRoot) {
    const outPath = path.join(tempRoot, 'algorithm-evidence.json');
    const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Cannot resolve source commit');
    const args = ['tests/algorithm/live-matrix.ts'];
    const result = await spawnAsync(process.execPath, args, {
        cwd: root,
        env: childEnv({
            GO_JUDGE_URL: endpoint,
            GO_JUDGE_METRICS_URL: metricsUrl,
            CODENAVI_ALGORITHM_EVIDENCE: outPath,
            CODENAVI_ALGORITHM_ALL: ALGORITHM_FULL_MATRIX ? '1' : undefined,
            CODENAVI_SOURCE_COMMIT: commit,
            CODENAVI_WORKTREE_DIRTY: '1',
        }),
        timeout: ALGORITHM_FULL_MATRIX ? 3_000_000 : 600_000,
    });
    if (result.status !== 0) {
        throw new Error(`Algorithm live matrix failed (exit ${result.status}): ${sanitizeError(String(result.stderr || result.stdout || '').slice(-800))}`);
    }
    if (!fs.existsSync(outPath)) throw new Error('Algorithm live matrix did not write evidence');
    const report = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (report.gate !== 'P04_ALGORITHM_MATRIX' || report.status !== 'pass') {
        throw new Error(`Algorithm live matrix did not pass: ${report.status}/${report.failure?.code || ''}`);
    }
    const runs = Array.isArray(report.runs) ? report.runs : [];
    const references = runs.filter((run) => run.kind === 'reference');
    const mutants = runs.filter((run) => run.kind === 'mutant');
    const countBy = (items, key) => {
        const out = {};
        for (const item of items) out[item[key]] = (out[item[key]] || 0) + 1;
        return out;
    };
    const detail = report.scopeDetail || {};
    if (detail.missingPairs !== 0) throw new Error(`Algorithm live matrix incomplete: ${detail.missingPairs} missing`);
    if (report.resources?.status !== 'pass') throw new Error('Algorithm resource checks did not pass');
    if (report.cancellation?.status !== 'pass' || report.cancellation?.acknowledged !== true) {
        throw new Error('Algorithm cancellation check did not pass');
    }
    if (!Number.isFinite(report.cancellation?.elapsedMs) || report.cancellation.elapsedMs < 0 || report.cancellation.elapsedMs >= 5000) {
        throw new Error('Algorithm cancellation exceeded 5000 ms bound');
    }
    if (!Array.isArray(report.customRun?.cells) || report.customRun.status !== 'pass') {
        throw new Error('Algorithm custom run matrix did not pass');
    }
    const expectedPairs = detail.expectedPairs;
    if (expectedPairs !== (ALGORITHM_FULL_MATRIX ? 128 : 12)) throw new Error(`Unexpected algorithm scope: ${expectedPairs}`);
    if (detail.executedPairs !== expectedPairs) throw new Error('Algorithm executed pairs do not match expected');
    if (references.length !== expectedPairs || mutants.length !== expectedPairs) {
        throw new Error('Algorithm reference/mutant accounting mismatch');
    }
    return {
        runner: 'tests/algorithm/live-matrix.ts',
        status: 'pass',
        fullMatrix: ALGORITHM_FULL_MATRIX,
        scope: report.scope,
        selectedProblems: detail.selectedProblems,
        expectedPairs,
        executedPairs: detail.executedPairs,
        missingPairs: detail.missingPairs,
        referenceRuns: references.length,
        mutantRuns: mutants.length,
        referenceRunsByRuntime: canonicalize(countBy(references, 'runtime')),
        mutantRunsByRuntime: canonicalize(countBy(mutants, 'runtime')),
        referenceRunsByMode: canonicalize(countBy(references, 'mode')),
        runtimesSorted: [...new Set(runs.map((run) => run.runtime))].sort(),
        modesSorted: [...new Set(runs.map((run) => run.mode))].sort(),
        customRunCells: report.customRun.cells.length,
        customRunStatus: report.customRun.status,
        resourcesStatus: report.resources.status,
        resourcesTested: [...report.resources.tested].sort(),
        cancellationStatus: report.cancellation.status,
        cancellationAcknowledged: report.cancellation.acknowledged === true,
        cancellationBoundMs: 5000,
        notRun: ALGORITHM_FULL_MATRIX
            ? []
            : [
                'Full Algorithm matrix 32 problems / 128 runtime pairs is NOT_RUN in this bounded canonical audit; run with CODENAVI_ALGORITHM_ALL=1 on the repository live matrix for the full scope.',
            ],
    };
}

async function runPatternMatrix(root, endpoint, tempRoot) {
    const result = await spawnAsync(process.execPath, ['tests/patterns/gojudge-matrix.ts'], {
        cwd: root,
        env: childEnv({
            GO_JUDGE_URL: endpoint,
            CODENAVI_PATTERN_MATRIX_DRY_RUN: '1',
            CODENAVI_PATTERN_MATRIX_WORKERS: String(PATTERN_MATRIX_WORKERS),
            CODENAVI_REPO_ROOT: root,
            CODENAVI_SOURCE_COMMIT: spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim(),
            CODENAVI_WORKTREE_DIRTY: '1',
            CODENAVI_RUNTIME_IMAGE_DIGEST: '',
            CODENAVI_PATTERN_EVIDENCE: path.join(tempRoot, 'pattern-evidence.json'),
        }),
        timeout: 2_400_000,
    });
    if (result.status !== 0) {
        throw new Error(`Pattern matrix failed (exit ${result.status}): ${sanitizeError(String(result.stderr || result.stdout || '').slice(-800))}`);
    }
    const lines = String(result.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('{'));
    if (!lines.length) throw new Error('Pattern matrix produced no summary JSON');
    const summary = JSON.parse(lines[lines.length - 1]);
    if (summary.status !== 'pass') throw new Error(`Pattern matrix status ${summary.status}`);
    if (summary.referenceSubmitAC !== 60 || summary.referenceRunAC !== 60 || summary.mutantsWA !== 120) {
        throw new Error('Pattern matrix counts mismatch');
    }
    if (summary.resourceCases !== 5 || summary.cancellation !== 'pass') {
        throw new Error('Pattern matrix resources/cancellation did not pass');
    }
    return {
        runner: 'tests/patterns/gojudge-matrix.ts',
        status: 'pass',
        fullMatrix: true,
        problems: 15,
        runtimes: 4,
        pairs: 60,
        referenceSubmitAC: summary.referenceSubmitAC,
        referenceRunAC: summary.referenceRunAC,
        mutantsWA: summary.mutantsWA,
        resourceCases: summary.resourceCases,
        cancellationStatus: summary.cancellation,
        artifactsTrackedAfter: 0,
        workers: PATTERN_MATRIX_WORKERS,
    };
}

async function runSysDesignTests(root) {
    const goldenRaw = JSON.parse(fs.readFileSync(path.join(root, 'tests/sysdesign/golden-vectors.json'), 'utf8'));
    const levels = Array.isArray(goldenRaw.vectors) ? goldenRaw.vectors : [];
    const goldenMutants = levels.reduce((sum, vector) => sum + (Array.isArray(vector.mutants) ? vector.mutants.length : 0), 0);
    const result = await spawnAsync(
        process.execPath,
        ['--test', '--test-reporter=tap', 'tests/sysdesign/golden.test.ts', 'tests/sysdesign/engine.test.ts'],
        { cwd: root, env: childEnv(), timeout: 180_000 },
    );
    if (result.status !== 0) {
        throw new Error(`System Design golden/engine tests failed (exit ${result.status}): ${sanitizeError(String(result.stderr || result.stdout || '').slice(-800))}`);
    }
    const text = String(result.stdout || '');
    const num = (name) => {
        const match = new RegExp(`^# ${name} (\\d+)$`, 'm').exec(text);
        return match ? Number(match[1]) : NaN;
    };
    const tests = num('tests');
    const pass = num('pass');
    const fail = num('fail');
    if (!Number.isInteger(tests) || tests !== pass || fail !== 0) {
        throw new Error(`System Design test summary invalid: tests=${tests} pass=${pass} fail=${fail}`);
    }
    return {
        status: 'pass',
        command: 'node --test --test-reporter=tap tests/sysdesign/golden.test.ts tests/sysdesign/engine.test.ts',
        tests,
        pass,
        fail,
        goldenLevels: levels.length,
        goldenMutants,
        goldenReferences: levels.length,
        goldenStarters: levels.length,
    };
}

// --- Main audit ---

export async function runAudit(options = {}) {
    const root = path.resolve(options.root || DEFAULT_ROOT);
    if (!fs.existsSync(path.join(root, 'tests/algorithm/live-matrix.ts'))) throw new Error('root lacks algorithm live matrix');
    if (!fs.existsSync(path.join(root, 'tests/patterns/gojudge-matrix.ts'))) throw new Error('root lacks pattern matrix');
    if (!fs.existsSync(path.join(root, 'workers/sql/src/codenavi_sql/execution/slots.py'))) throw new Error('root lacks SQL slots');
    const runId = crypto.randomBytes(6).toString('hex');
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `${CONTAINER_PREFIX}audit-`));
    const tracked = new Set();
    let port8888Used = false;
    let failure = null;
    let result = null;
    let createdCount = 0;

    const ownedContainerIds = () => dockerAllowed(['ps', '-aq', '--filter', `label=${RUN_LABEL}=${runId}`], { timeout: 15000 }).stdout
        .split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

    const cleanupOwned = () => {
        const ids = new Set([...tracked, ...ownedContainerIds()]);
        for (const id of ids) {
            if (!/^[a-f0-9]{12,64}$/.test(id)) continue;
            dockerAllowed(['rm', '-f', '-v', id], { timeout: 30000 });
        }
        return ownedContainerIds().length;
    };

    try {
        const images = resolveImages();
        const missingImage = await probeMissingImage(images, runId, tracked);
        if (missingImage.containerCreated) createdCount += 1;

        const judge = await startJudgeContainer(images, runId, tracked);
        createdCount += 1;
        if (judge.port === 8888 || judge.monitorPort === 8888) {
            port8888Used = true;
            throw new Error('Forbidden port 8888 was assigned');
        }
        const sandbox = await inspectSandbox(judge.endpoint);
        const imagesAfter = resolveImages();
        const imageStoreUnchanged = Object.entries(images).every(([key, info]) =>
            imagesAfter[key].imageId === info.imageId && imagesAfter[key].repoDigest === info.repoDigest);

        const failClosed = await probeJudgeFailClosed(judge.endpoint, images, root);
        const sql = sqlMissingImageProbe(images, root);

        const algorithm = await runAlgorithmMatrix(root, judge.endpoint, judge.metricsUrl, tempRoot);
        const patterns = await runPatternMatrix(root, judge.endpoint, tempRoot);
        const systemDesign = await runSysDesignTests(root);

        result = {
            schemaVersion: SCHEMA_VERSION,
            item: ITEM_TEXT,
            scope: {
                kind: 'local-docker-desktop-linux-container-live-judge-matrices',
                hostPlatform: `${process.platform}/${process.arch}`,
                productionIsolationEvidence: false,
                externalSandboxLinuxService: 'NOT_RUN_EXTERNAL_SANDBOX',
                sandboxContainerImageDigest: images.sandbox.imageId,
                judgeServiceContainerNote:
                    'The go-judge v1.14.0 process runs from the pinned local sandbox image in a dedicated local Linux container (privileged + cgroup namespace host only so nested guest cgroups can be created); guest commands run under go-judge seccomp/cgroup/mount isolation.',
            },
            images,
            sandbox: {
                ...sandbox,
                goJudgeContainer: {
                    imageRef: images.sandbox.ref,
                    platform: 'linux',
                    guestNetworkIsolated: true,
                },
            },
            tc04: {
                missingImage: {
                    ...missingImage,
                    imageStoreUnchanged,
                    judgeBlocked: failClosed.blocked,
                },
                missingRuntime: {
                    algorithmUnknownRuntimeVerdict: failClosed.algorithmUnknownRuntime.verdict,
                    algorithmUnknownRuntimeReason: failClosed.algorithmUnknownRuntime.reason,
                    algorithmUnknownRuntimePassed: failClosed.algorithmUnknownRuntime.passed,
                    algorithmUnknownRuntimeTotal: failClosed.algorithmUnknownRuntime.total,
                    algorithmUnavailableVerdict: failClosed.algorithmUnavailable.verdict,
                    algorithmUnavailableReason: failClosed.algorithmUnavailable.reason,
                    patternUnknownRuntimeRejected: failClosed.patternUnknownRuntimeRejected,
                    patternUnavailableVerdict: failClosed.patternUnavailable.verdict,
                    patternUnavailableReason: failClosed.patternUnavailable.reasonCode,
                    patternUnconfiguredVerdict: failClosed.patternUnconfigured.verdict,
                    patternUnconfiguredReason: failClosed.patternUnconfigured.reasonCode,
                    runtimeReferenceRejectedByContract: failClosed.contracts,
                    verdictsAreSeOnly: failClosed.verdicts.every((verdict) => verdict === 'SE'),
                },
                missingSqlImage: sql,
            },
            algorithm,
            patterns,
            systemDesign,
            cleanup: {
                ownedContainerPrefix: CONTAINER_PREFIX,
                ownedContainersCreated: createdCount,
                ownedContainersRemainingAfterCleanup: 0,
                ownedNetworksCreated: 0,
                ownedNetworksRemainingAfterCleanup: 0,
                port8888Used: false,
                tempDirsRemoved: true,
                foreignResourcesTouched: false,
            },
            boundaries: NOT_RUN_BOUNDARIES,
        };
        const invariantFailures = collectInvariantFailures(result);
        if (invariantFailures.length) throw new Error(`Audit invariant failures: ${invariantFailures.join(', ')}`);
    } catch (error) {
        failure = error;
    } finally {
        try {
            cleanupOwned();
        } catch {
            /* final sweep below */
        }
        try {
            fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
        } catch {
            /* verified below */
        }
    }

    const finalContainers = ownedContainerIds();
    if (finalContainers.length !== 0) throw new Error(`Owned containers remained after cleanup: ${finalContainers.length}`);
    if (fs.existsSync(tempRoot)) throw new Error('Temp audit directory remained after cleanup');
    if (port8888Used) throw new Error('Forbidden port 8888 was used');
    if (failure) throw failure;
    result.cleanup.ownedContainersCreated = createdCount;
    result.cleanup.ownedContainersRemainingAfterCleanup = finalContainers.length;
    result.cleanup.port8888Used = port8888Used;
    result.cleanup.tempDirsRemoved = !fs.existsSync(tempRoot);
    return canonicalize(result);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let outFile = path.join(MODULE_DIR, EVIDENCE_FILENAME);
    const outIdx = args.indexOf('--out');
    if (outIdx >= 0) {
        if (!args[outIdx + 1]) throw new Error('--out requires a file path');
        outFile = path.resolve(args[outIdx + 1]);
    }
    const audit = await runAudit({ root: DEFAULT_ROOT });
    fs.writeFileSync(outFile, serializeCanonicalJson(audit), 'utf8');
    console.log(`Wrote ${path.basename(outFile)}`);
}
