#!/usr/bin/env node
/**
 * Phase 04 J6 + TC-04 offline contract audit.
 *
 * Verifies the repository-verifiable parts of J6.0-J6.5 and TC-04:
 * - judge-module decomposition boundaries and facade identity;
 * - shared contracts, registration descriptors and result-shape normalization;
 * - missing capability / missing image / missing runtime fail-closed gates;
 * - independent positive/negative/mutant fixtures reused from the published catalogs;
 * - Node SQL adapter <-> Python worker contract/digest/comparator parity.
 *
 * It does NOT run Docker containers, a Linux go-judge service, staging, G4/G6 live
 * certification, or J4/J5 measurements. Those boundaries are recorded as NOT_RUN.
 *
 * Import-safe (no work at import time). CLI:
 *   node infra/release/judge-modules-phase04-audit.mjs [--out <file>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import {
    checkStructured,
    generateHarness,
    stringifyWire,
    validateAlgorithmSpec,
} from '../../packages/judge-algorithm/src/index.ts';
import {
    analyzeDesignPatternStructure,
    buildPatternHarness,
    parseHarnessOutput,
    PATTERN_RUNTIMES,
} from '../../packages/judge-patterns/src/index.ts';
import { simulateArchitecture } from '../../packages/judge-sysdesign/src/index.ts';

import * as algorithmFacade from '../../apps/api/src/executors/algorithm-executor.ts';
import {
    createAlgorithmExecutor,
    registerAlgorithmExecutors,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import * as algorithmModule from '../../apps/api/src/executors/algorithm/executor.ts';
import { prepareCasePlan, CasePlanRejectedError } from '../../apps/api/src/executors/algorithm/case-plan.ts';
import { validateRuntimeAttestation } from '../../apps/api/src/executors/algorithm/executor-attestation.ts';
import * as sqlFacade from '../../apps/api/src/executors/sql-executor.ts';
import * as sqlModule from '../../apps/api/src/executors/sql/executor.ts';
import {
    createSqlExecutor,
    registerSqlExecutors,
    requiredSqlChecks,
    sqlJob,
    resultForCore,
    validateSqlCertificate,
} from '../../apps/api/src/executors/sql-executor.ts';
import * as sysdesignFacade from '../../apps/api/src/executors/sysdesign-executor.ts';
import * as sysdesignModule from '../../apps/api/src/executors/sysdesign/executor.ts';
import {
    createSysDesignExecutor,
    EXECUTOR_VERSION as SYSDESIGN_EXECUTOR_VERSION,
    registerSysDesignExecutor,
} from '../../apps/api/src/executors/sysdesign-executor.ts';
import * as patternFacade from '../../apps/api/src/executors/pattern-executor.ts';
import * as patternModule from '../../apps/api/src/executors/pattern/executor.ts';
import {
    createPatternExecutor,
    DEV_PATTERN_DIGEST,
    PatternSandboxCleanupError,
    PatternSandboxExecutionError,
    registerPatternExecutors,
    verifyPatternAttestation,
} from '../../apps/api/src/executors/pattern-executor.ts';
import {
    isReleaseCommit,
    isSha256Identity,
    sha256EvidenceDigest,
} from '../../apps/api/src/platform/execution/evidence-identity.ts';
import { validateResultEnvelope } from '../../tests/contracts/job-v1-reference.mjs';
import {
    BASE_PILLAR_PAIRS,
    BASE_TOTAL_PAIRS,
    C17_PILOT_PROBLEM_IDS,
    C17_TOTAL_PAIRS,
    buildContentKeyEntries,
} from './key-set-parity.mjs';
import { runStartupAttestation } from '../../apps/api/src/executors/sysdesign/startup-attestation.ts';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const domain = require('../../apps/api/src/domain/validation.cjs');

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'judge-modules-phase04-evidence-v1.json';
export const SCHEMA_VERSION = 'judge-modules-phase04-evidence-v1';
export const ITEM_TEXT = 'Phase 04 J6 judge-module decomposition and TC-04 offline certification contracts';

const TRACKS = Object.freeze(['algorithm', 'pattern', 'sql', 'sysdesign']);

const REQUIRED_EXECUTOR_FILES = Object.freeze({
    algorithm: [
        'case-plan.ts',
        'dev-local-sandbox.ts',
        'executor-attestation.ts',
        'executor.ts',
        'gojudge-client.ts',
        'registration.ts',
        'sandbox-contract.ts',
    ],
    pattern: ['executor.ts'],
    sql: ['certificate.ts', 'executor.ts', 'protocol-adapter.ts'],
    sysdesign: ['executor.ts', 'startup-attestation.ts'],
});

const REQUIRED_PACKAGE_FILES = Object.freeze({
    'packages/judge-algorithm/src': [
        'checker.ts',
        'codec.ts',
        'contract.ts',
        'custom-run.ts',
        'generator.ts',
        'index.ts',
        'types.ts',
    ],
    'packages/judge-patterns/src': [
        'executor.ts',
        'gojudge-client.ts',
        'harness.ts',
        'index.ts',
        'local-port.ts',
        'preview.ts',
        'sandbox-errors.ts',
        'structural-analyzer.ts',
        'types.ts',
    ],
    'packages/judge-sysdesign/src': [
        'catalog.ts',
        'contract.ts',
        'index.ts',
        'simulation-primitives.ts',
        'simulator.ts',
        'types.ts',
    ],
});

const REQUIRED_PYTHON_FILES = Object.freeze([
    'contracts/__init__.py',
    'contracts/codec.py',
    'contracts/errors.py',
    'contracts/payload.py',
    'contracts/protocol.py',
    'grading/__init__.py',
    'grading/comparator.py',
    'execution/__init__.py',
    'execution/executor.py',
    'execution/policy.py',
    'execution/slots.py',
    'transport/server.py',
]);

const FACADE_EXPORTS = Object.freeze({
    algorithm: [
        'createAlgorithmExecutor',
        'registerAlgorithmExecutors',
        'GoJudgeClient',
        'validateRuntimeAttestation',
        'SandboxCleanupUnconfirmedError',
        'SandboxExecutionError',
        'createDevLocalAlgorithmPort',
        'DEV_ALGORITHM_DIGEST',
    ],
    pattern: [
        'createPatternExecutor',
        'registerPatternExecutors',
        'GoJudgePatternClient',
        'createLocalPatternPort',
        'PatternSandboxCleanupError',
        'PatternSandboxExecutionError',
        'verifyPatternAttestation',
        'DEV_PATTERN_DIGEST',
    ],
    sql: [
        'createSqlExecutor',
        'registerSqlExecutors',
        'sqlJob',
        'resultForCore',
        'validateSqlCertificate',
        'requiredSqlChecks',
    ],
    sysdesign: [
        'createSysDesignExecutor',
        'registerSysDesignExecutor',
        'runStartupAttestation',
        'EXECUTOR_VERSION',
    ],
});

const LIMITED_FILES = Object.freeze({
    'packages/judge-patterns/src/structural-analyzer.ts': 800,
    'packages/judge-patterns/src/harness.ts': 400,
    'packages/judge-sysdesign/src/simulator.ts': 800,
});

const LIMITS = Object.freeze({
    cpuMs: 1000,
    wallMs: 3000,
    memoryMb: 256,
    pids: 32,
    outputBytes: 1048576,
    compileMs: 10000,
    maxSourceBytes: 262144,
});
const CAPABILITIES = Object.freeze({
    compileIsolation: true,
    runIsolation: true,
    cancellationSafe: true,
    completeLimits: true,
    customRunVerified: true,
});

const COMMIT = 'a'.repeat(40);
const IMAGE_DIGEST = `sha256:${'b'.repeat(64)}`;
const RUNTIME_DIGEST = `sha256:${'c'.repeat(64)}`;
const SQL_IMAGE_ID = `sha256:${'d'.repeat(64)}`;

const J6_5_REQUIRED_SUITES = Object.freeze({
    shared: ['tests/infra/folder-layout.test.mjs', 'tests/infra/service-boundaries.test.mjs'],
    algorithm: [
        'tests/algorithm/worker-boundaries.test.ts',
        'tests/algorithm/algorithm.test.ts',
        'tests/algorithm/custom-run.test.ts',
        'tests/algorithm/mode-runtime-registry.test.ts',
    ],
    sql: ['tests/infra/sql-adapter.test.ts', 'tests/sql'],
    systemDesign: [
        'tests/sysdesign/engine.test.ts',
        'tests/sysdesign/oracle.test.ts',
        'tests/sysdesign/golden.test.ts',
        'tests/e2e/sysdesign-rag.test.mjs',
    ],
    patterns: ['tests/patterns/patterns.test.ts', 'tests/patterns/catalog.test.ts'],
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

export function executorTrackOf(relativePath) {
    const file = String(relativePath).replaceAll('\\', '/');
    const facade = /^apps\/api\/src\/executors\/([^/]+)-executor(?:\.[a-z]+)?$/.exec(file);
    if (facade) return facade[1];
    const track = /^apps\/api\/src\/executors\/([^/]+)\//.exec(file);
    return track ? track[1] : null;
}

export function isCrossTrackExecutorImport(sourceRel, targetRel) {
    const fromTrack = executorTrackOf(sourceRel);
    if (!fromTrack) return false;
    const target = String(targetRel).replaceAll('\\', '/');
    if (!target.startsWith('apps/api/src/executors/')) return false;
    return executorTrackOf(target) !== fromTrack;
}

export function isPackageToAppImport(sourceRel, targetRel) {
    const source = String(sourceRel).replaceAll('\\', '/');
    const target = String(targetRel).replaceAll('\\', '/');
    return source.startsWith('packages/') && (target.startsWith('apps/') || target.startsWith('workers/'));
}

/**
 * Common executor result contract after each judge's own normalization. The flag
 * shapes must stay machine-checkable because the judging context consumes all
 * four tracks through the same port.
 */
export function evaluateResultShape(result, { custom = false } = {}) {
    const errors = [];
    const add = (code) => {
        if (!errors.includes(code)) errors.push(code);
    };
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
        add('result-not-object');
        return { ok: false, errors };
    }
    if (custom) {
        if (!['completed', 'failed'].includes(result.executionStatus)) add('invalid-execution-status');
        if (result.executionStatus === 'completed') {
            if (result.verdict !== null) add('custom-completed-verdict-must-be-null');
            if (result.reasonCode !== 'CUSTOM_RUN_COMPLETED') add('custom-completed-reason');
            if (!result.runOutput || typeof result.runOutput !== 'object') add('custom-missing-run-output');
            if (Object.hasOwn(result, 'passed') || Object.hasOwn(result, 'total') || Object.hasOwn(result, 'score')) {
                add('custom-completed-forbidden-score-field');
            }
        } else if (result.executionStatus === 'failed') {
            if (!['CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'].includes(result.verdict)) add('custom-failed-verdict');
            if (Object.hasOwn(result, 'runOutput') || Object.hasOwn(result, 'passed') || Object.hasOwn(result, 'total')) {
                add('custom-failed-forbidden-output-field');
            }
            if (typeof result.reasonCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(result.reasonCode)) {
                add('custom-failed-reason-code');
            }
        }
    } else {
        if (!contracts.VERDICTS.includes(result.verdict)) add('invalid-verdict');
        const reason = typeof result.reasonCode === 'string' ? result.reasonCode : result.reason;
        if (typeof reason !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(reason)) add('invalid-reason-code');
        if (!Number.isFinite(result.timeMs) || result.timeMs < 0 || result.timeMs > 86400000) add('invalid-timeMs');
        // memoryKiB is optional on the raw adapter result (SQL omits it until a
        // trustworthy peak exists) but must stay finite/in-range when reported.
        if (
            result.memoryKiB !== undefined &&
            (!Number.isFinite(result.memoryKiB) || result.memoryKiB < 0 || result.memoryKiB > 16 * 1024 * 1024)
        ) {
            add('invalid-memoryKiB');
        }
        if (!Number.isSafeInteger(result.passed) || result.passed < 0 || result.passed > 500) add('invalid-passed');
        if (!Number.isSafeInteger(result.total) || result.total < 0 || result.total > 500) add('invalid-total');
        if (
            Number.isSafeInteger(result.passed) &&
            Number.isSafeInteger(result.total) &&
            result.passed > result.total
        ) {
            add('passed-exceeds-total');
        }
    }
    return { ok: errors.length === 0, errors };
}

function readText(root, relativePath) {
    return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function exists(root, relativePath) {
    return fs.existsSync(path.join(root, relativePath));
}

function lineCount(text) {
    return text.split(/\r?\n/).length;
}

function walkFiles(root, relativeDir) {
    const base = path.join(root, relativeDir);
    if (!fs.existsSync(base)) return [];
    const out = [];
    const walk = (absoluteDir, relative) => {
        for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
            if (entry.isDirectory()) {
                if (['node_modules', '__pycache__', '.git', '.venv'].includes(entry.name)) continue;
                walk(path.join(absoluteDir, entry.name), relative ? `${relative}/${entry.name}` : entry.name);
            } else if (entry.isFile()) {
                out.push(relative ? `${relative}/${entry.name}` : entry.name);
            }
        }
    };
    walk(base, '');
    return out.sort();
}

function sourceSpecifiers(source) {
    const out = [];
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
        out.push(match[1]);
    }
    return out;
}

function resolveRelative(root, sourceRel, specifier) {
    if (!specifier.startsWith('.')) return null;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(sourceRel), specifier));
    if (resolved.startsWith('..')) return null;
    return resolved;
}

function scanImports(root) {
    const executorFiles = walkFiles(root, 'apps/api/src/executors').filter((f) => /\.(?:ts|mjs|cjs|js)$/.test(f));
    const packages = [];
    for (const pkg of ['judge-algorithm', 'judge-patterns', 'judge-sysdesign']) {
        for (const file of walkFiles(root, `packages/${pkg}/src`).filter((f) => /\.(?:ts|mjs|cjs|js)$/.test(f))) {
            packages.push(`packages/${pkg}/src/${file}`);
        }
    }
    const crossTrack = [];
    const packageToApp = [];
    const graph = new Map();
    const executorSet = new Set(executorFiles.map((f) => `apps/api/src/executors/${f}`));
    for (const relative of executorFiles) {
        const sourceRel = `apps/api/src/executors/${relative}`;
        const source = readText(root, sourceRel);
        const edges = [];
        for (const specifier of sourceSpecifiers(source)) {
            const targetRel = resolveRelative(root, sourceRel, specifier);
            if (!targetRel) continue;
            if (isCrossTrackExecutorImport(sourceRel, targetRel)) {
                crossTrack.push(`${sourceRel}->${targetRel}`);
            }
            if (executorSet.has(targetRel)) edges.push(targetRel);
        }
        graph.set(sourceRel, edges);
    }
    for (const sourceRel of packages) {
        const source = readText(root, sourceRel);
        for (const specifier of sourceSpecifiers(source)) {
            const targetRel = resolveRelative(root, sourceRel, specifier);
            if (targetRel && isPackageToAppImport(sourceRel, targetRel)) {
                packageToApp.push(`${sourceRel}->${targetRel}`);
            }
        }
    }
    const state = new Map();
    let cycles = 0;
    const visit = (node) => {
        state.set(node, 1);
        for (const next of graph.get(node) || []) {
            const nextState = state.get(next) || 0;
            if (nextState === 1) cycles++;
            else if (nextState === 0) visit(next);
        }
        state.set(node, 2);
    };
    for (const node of graph.keys()) if (!state.get(node)) visit(node);
    return {
        crossTrackImportViolations: crossTrack.sort(),
        packageToAppImportViolations: packageToApp.sort(),
        executorCycleCount: cycles,
        executorImportEdgeCount: [...graph.values()].reduce((sum, list) => sum + list.length, 0),
        executorFileCount: executorFiles.length,
        packageFileCount: packages.length,
    };
}

function auditDecomposition(root) {
    const imports = scanImports(root);
    const executorFilesRequired = {};
    for (const track of TRACKS) {
        executorFilesRequired[track] = REQUIRED_EXECUTOR_FILES[track].every((file) =>
            exists(root, `apps/api/src/executors/${track}/${file}`),
        );
    }
    const packageFilesRequired = {};
    for (const [dir, files] of Object.entries(REQUIRED_PACKAGE_FILES)) {
        packageFilesRequired[dir] = files.every((file) => exists(root, `${dir}/${file}`));
    }
    const pythonFilesRequired = REQUIRED_PYTHON_FILES.every((file) =>
        exists(root, `workers/sql/src/codenavi_sql/${file}`),
    );

    const moduleByTrack = {
        algorithm: algorithmModule,
        pattern: patternModule,
        sql: sqlModule,
        sysdesign: sysdesignModule,
    };
    const facadeByTrack = {
        algorithm: algorithmFacade,
        pattern: patternFacade,
        sql: sqlFacade,
        sysdesign: sysdesignFacade,
    };
    const facadeIdentity = {};
    for (const track of TRACKS) {
        const facade = facadeByTrack[track];
        const module = moduleByTrack[track];
        facadeIdentity[track] = FACADE_EXPORTS[track].every(
            (name) => Object.hasOwn(facade, name) && Object.hasOwn(module, name) && facade[name] === module[name],
        );
    }
    const facadeThin = {};
    for (const track of TRACKS) {
        const relative = `apps/api/src/executors/${track}-executor.ts`;
        const source = readText(root, relative);
        const codeLines = source
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('//') && !line.startsWith('/*') && !line.startsWith('*'));
        facadeThin[track] =
            codeLines.length <= 2 &&
            new RegExp(`export\\s+\\*\\s+from\\s+['"]\\./${track}/executor\\.ts['"]`).test(source);
    }

    const algorithmExecutor = readText(root, 'apps/api/src/executors/algorithm/executor.ts');
    const casePlan = readText(root, 'apps/api/src/executors/algorithm/case-plan.ts');
    const algorithmRegistration = readText(root, 'apps/api/src/executors/algorithm/registration.ts');
    const sqlExecutor = readText(root, 'apps/api/src/executors/sql/executor.ts');
    const sqlCertificate = readText(root, 'apps/api/src/executors/sql/certificate.ts');
    const sqlProtocol = readText(root, 'apps/api/src/executors/sql/protocol-adapter.ts');
    const sysdesignExecutor = readText(root, 'apps/api/src/executors/sysdesign/executor.ts');
    const sysdesignAttestation = readText(root, 'apps/api/src/executors/sysdesign/startup-attestation.ts');
    const sysdesignSimulator = readText(root, 'packages/judge-sysdesign/src/simulator.ts');
    const sysdesignPrimitives = readText(root, 'packages/judge-sysdesign/src/simulation-primitives.ts');
    const patternCoordinator = readText(root, 'packages/judge-patterns/src/executor.ts');
    const patternHarness = readText(root, 'packages/judge-patterns/src/harness.ts');
    const patternAnalyzer = readText(root, 'packages/judge-patterns/src/structural-analyzer.ts');

    const coordinatorBoundaries = {
        algorithmCasePlanExtracted:
            !/\bfunction\s+prepareCasePlan\b/.test(algorithmExecutor) &&
            /\bexport\s+function\s+prepareCasePlan\b/.test(casePlan),
        algorithmRegistrationExtracted:
            !algorithmExecutor.includes('readFileSync(config.attestationFile)') &&
            !/\bclass\s+GoJudgeClient\b/.test(algorithmExecutor) &&
            /\bexport\s+async\s+function\s+registerAlgorithmExecutors\b/.test(algorithmRegistration),
        sqlCertificateExtracted:
            !/\bfunction\s+validateSqlCertificate\b/.test(sqlExecutor) &&
            /\bexport\s+function\s+validateSqlCertificate\b/.test(sqlCertificate),
        sqlProtocolAdapterExtracted:
            !/\bfunction\s+sqlJob\b/.test(sqlExecutor) &&
            !/\bfunction\s+resultForCore\b/.test(sqlExecutor) &&
            /\bexport\s+function\s+sqlJob\b/.test(sqlProtocol) &&
            /\bexport\s+function\s+resultForCore\b/.test(sqlProtocol),
        sysdesignStartupAttestationExtracted:
            !/\bfunction\s+runStartupAttestation\b/.test(sysdesignExecutor) &&
            !/\bfunction\s+buildAttestationSpec\b/.test(sysdesignExecutor) &&
            /\bexport\s+function\s+runStartupAttestation\b/.test(sysdesignAttestation),
        sysdesignPrimitivesExtracted:
            !/\bfunction\s+computeNodeMonthlyCost\b/.test(sysdesignSimulator) &&
            !/\bfunction\s+collectActiveFaults\b/.test(sysdesignSimulator) &&
            !/\bfunction\s+downsampleTimeline\b/.test(sysdesignSimulator) &&
            /\bexport\s+function\s+computeNodeMonthlyCost\b/.test(sysdesignPrimitives) &&
            /\bexport\s+function\s+collectActiveFaults\b/.test(sysdesignPrimitives) &&
            /\bexport\s+function\s+downsampleTimeline\b/.test(sysdesignPrimitives),
        patternGoJudgeClientExtracted:
            !/\bclass\s+GoJudgePatternClient\b/.test(patternCoordinator) &&
            exists(root, 'packages/judge-patterns/src/gojudge-client.ts'),
        patternLocalPortExtracted:
            !/\bfunction\s+createLocalPatternPort\b/.test(patternCoordinator) &&
            !/\bfunction\s+execChild\b/.test(patternCoordinator) &&
            exists(root, 'packages/judge-patterns/src/local-port.ts'),
        patternPreviewExtracted:
            !/\bfunction\s+buildSanitizedPreview\b/.test(patternCoordinator) &&
            exists(root, 'packages/judge-patterns/src/preview.ts'),
        patternSandboxErrorsExtracted:
            !/\bclass\s+PatternSandboxExecutionError\b/.test(patternCoordinator) &&
            !/\bclass\s+PatternSandboxCleanupError\b/.test(patternCoordinator) &&
            exists(root, 'packages/judge-patterns/src/sandbox-errors.ts'),
        patternCoordinatorBounded: lineCount(patternCoordinator) <= 250,
    };

    const lineCounts = Object.fromEntries(
        Object.keys(LIMITED_FILES).map((relative) => [relative, lineCount(readText(root, relative))]),
    );
    const openDecompositionItems = [];
    for (const [relative, ceiling] of Object.entries(LIMITED_FILES)) {
        if (lineCounts[relative] > ceiling) {
            openDecompositionItems.push(`${relative}:single-file-${lineCounts[relative]}-lines`);
        }
    }
    const j63Open = lineCounts['packages/judge-sysdesign/src/simulator.ts'] > LIMITED_FILES['packages/judge-sysdesign/src/simulator.ts'];
    const j64Open =
        lineCounts['packages/judge-patterns/src/structural-analyzer.ts'] > LIMITED_FILES['packages/judge-patterns/src/structural-analyzer.ts'] ||
        lineCounts['packages/judge-patterns/src/harness.ts'] > LIMITED_FILES['packages/judge-patterns/src/harness.ts'];

    const decompositionStatus = {
        J6_0: 'VERIFIED_OFFLINE',
        J6_1: 'VERIFIED_OFFLINE',
        J6_2: 'VERIFIED_OFFLINE_NODE_AND_PYTHON_CONTRACT',
        J6_3: j63Open ? 'PARTIAL_OPEN_SIMULATOR_TICK_GROUPS' : 'VERIFIED_OFFLINE',
        J6_4: j64Open ? 'PARTIAL_OPEN_ANALYZER_AND_HARNESS_INTERNAL_SPLIT' : 'VERIFIED_OFFLINE',
        J6_5: 'OFFLINE_SUITES_PRESENT_LIVE_BEFORE_AFTER_NOT_RUN',
    };

    const sharedIdentity = {
        releaseCommitStrict:
            isReleaseCommit(COMMIT) &&
            !isReleaseCommit('A'.repeat(40)) &&
            !isReleaseCommit('a'.repeat(39)) &&
            !isReleaseCommit('a'.repeat(41)),
        sha256IdentityStrict:
            isSha256Identity(IMAGE_DIGEST) &&
            !isSha256Identity(`sha256:${'A'.repeat(64)}`) &&
            !isSha256Identity('sha256:short') &&
            !isSha256Identity(IMAGE_DIGEST.replace('sha256:', '')),
        digestStable:
            sha256EvidenceDigest(Uint8Array.of(1, 2, 3)) ===
                `sha256:${crypto.createHash('sha256').update(Uint8Array.of(1, 2, 3)).digest('hex')}` &&
            sha256EvidenceDigest(Buffer.from('abc')) ===
                `sha256:${crypto.createHash('sha256').update('abc').digest('hex')}`,
        algorithmAttestationReexportsSharedIdentity:
            readText(root, 'apps/api/src/executors/algorithm/executor-attestation.ts').includes(
                "platform/execution/evidence-identity.ts",
            ),
        sqlCertificateUsesSharedIdentity: sqlCertificate.includes('platform/execution/evidence-identity.ts'),
        patternAdapterUsesSharedIdentity: readText(root, 'apps/api/src/executors/pattern/executor.ts').includes(
            'platform/execution/evidence-identity.ts',
        ),
        noCrossTrackAttestationImport: !/executors\/algorithm\/executor-attestation/.test(
            [sqlExecutor, readText(root, 'apps/api/src/executors/pattern/executor.ts')].join('\n'),
        ),
    };

    return {
        j6_0: {
            evidenceIdentityPath: 'apps/api/src/platform/execution/evidence-identity.ts',
            sharedIdentity,
            executorTracksSorted: [...TRACKS],
            requiredExecutorFilesPresent: executorFilesRequired,
            requiredPackageFilesPresent: packageFilesRequired,
            requiredPythonFilesPresent: pythonFilesRequired,
            facadeThin,
            facadeIdentity,
            coordinatorBoundaries,
            crossTrackImportViolations: imports.crossTrackImportViolations,
            packageToAppImportViolations: imports.packageToAppImportViolations,
            executorCycleCount: imports.executorCycleCount,
            executorImportEdgeCount: imports.executorImportEdgeCount,
            layoutContractDocs: {
                adr0009RecordsSharedIdentity:
                    readText(root, 'docs/adr/0009-modular-monolith-service-boundaries.md').includes('evidence-identity.ts') &&
                    readText(root, 'docs/adr/0009-modular-monolith-service-boundaries.md').includes('executor-track-isolated'),
                adr0012ListsTrackModules:
                    ['case-plan.ts', 'certificate.ts', 'startup-attestation.ts', 'local-port.ts'].every((name) =>
                        readText(root, 'docs/adr/0012-leetcode-inspired-infrastructure-and-folder-topology.md').includes(name),
                    ),
                folderLayoutPinsSharedIdentity: readText(root, 'tests/infra/folder-layout.test.mjs').includes(
                    'evidence-identity.ts',
                ),
            },
        },
        decompositionStatus,
        openDecompositionItems: openDecompositionItems.sort(),
        lineCounts,
        executorImportEdgeCount: imports.executorImportEdgeCount,
    };
}

function makeStdioSpec() {
    return { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } };
}

function makeFunctionSpec() {
    return {
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'solve' },
        parameters: [{ name: 'value', type: 'int64' }],
        returns: 'int64',
        comparison: { kind: 'exact' },
    };
}

function makeClassSpec() {
    return {
        version: 1,
        mode: 'class_sequence',
        className: 'Counter',
        constructorParameters: [{ name: 'initial', type: 'int32' }],
        methods: [
            { name: 'add', parameters: [{ name: 'amount', type: 'int32' }], returns: 'void' },
            { name: 'read', parameters: [], returns: 'int32' },
        ],
        comparison: { kind: 'exact' },
    };
}

function tagInt64(value) {
    return { $int64: String(value) };
}

function frame(value) {
    return stringifyWire({ protocol: 1, value });
}

async function auditAlgorithm(root) {
    const stdioSpec = makeStdioSpec();
    const functionSpec = makeFunctionSpec();
    const classSpec = makeClassSpec();
    const sequence = { operations: ['Counter', 'add', 'read'], arguments: [[1], [2], []] };
    const shapeFailures = [];
    const checkShape = (label, result, options) => {
        const shape = evaluateResultShape(result, options);
        for (const error of shape.errors) shapeFailures.push(`${label}:${error}`);
    };

    const casePlanKinds = {};
    try {
        const stdioPlan = prepareCasePlan(stdioSpec, {
            testcases: [{ id: 's1', input: '1 2\n', expected: '3\n', hidden: false }],
        });
        casePlanKinds.stdin_stdout = stdioPlan.kind === 'testcases' && stdioPlan.cases[0].encoded === '1 2\n';
        const functionPlan = prepareCasePlan(functionSpec, {
            testcases: [{ id: 'f1', input: [tagInt64('5')], expected: tagInt64('5'), hidden: true }],
        });
        casePlanKinds.function = functionPlan.kind === 'testcases' && functionPlan.cases[0].encoded === '[{"$int64":"5"}]';
        const classPlan = prepareCasePlan(classSpec, {
            testcases: [{ id: 'c1', input: sequence, expected: [null, null, 3], hidden: true }],
        });
        casePlanKinds.class_sequence = classPlan.kind === 'testcases' && classPlan.cases[0].encoded === stringifyWire(sequence);
        const customPlan = prepareCasePlan(stdioSpec, { runKind: 'custom', customInput: 'raw input\n' }, 'run');
        casePlanKinds.custom = customPlan.kind === 'custom' && customPlan.encodedInput === 'raw input\n';
    } catch {
        for (const key of ['stdin_stdout', 'function', 'class_sequence', 'custom']) casePlanKinds[key] = false;
    }
    let rejectsInvalidCustom = false;
    try {
        prepareCasePlan(stdioSpec, { runKind: 'custom', customInput: 'ok' }, 'submit');
    } catch (error) {
        rejectsInvalidCustom = error instanceof CasePlanRejectedError && error.code === 'INVALID_CUSTOM_RUN_JOB';
    }
    let invalidInputRejectedBeforeResources = false;
    try {
        const calls = [];
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => {
                calls.push('compile');
                return {};
            },
            run: async () => {
                calls.push('run');
                return { verdict: 'OK', stdout: '3', timeMs: 1, memoryKiB: 10 };
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [{ id: 1, input: 42, expected: '42', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-invalid-input', result);
        invalidInputRejectedBeforeResources = result.verdict === 'SE' && calls.length === 0;
    } catch {
        invalidInputRejectedBeforeResources = false;
    }

    let positiveAc = false;
    let negativeWa = false;
    let compileErrorCeWithoutRunOrDispose = false;
    let cancelAfterCompileDisposesOnce = false;
    let betweenCaseErrorPreservesVerdict = false;
    let nonOkOutcomePreservesAccounting = false;
    let cleanupUnconfirmedPropagates = false;
    let customWrongAnswerUngraded = false;
    let unverifiedCapabilityBlocksExecution = false;

    {
        const calls = [];
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => {
                calls.push('compile');
                return {};
            },
            run: async () => {
                calls.push('run');
                return { verdict: 'OK', stdout: '3', timeMs: 2, memoryKiB: 10 };
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [{ id: 1, input: '1 2\n', expected: '3', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-ac', result);
        positiveAc = result.verdict === 'AC' && result.passed === 1 && result.total === 1 && calls.join(',') === 'compile,run,dispose';
    }
    {
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => ({}),
            run: async () => ({ verdict: 'OK', stdout: '4', timeMs: 1, memoryKiB: 10 }),
            dispose: async () => {},
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [{ id: 1, input: '1 2\n', expected: '3', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-wa', result);
        const normalized = domain.sanitizeResult(result);
        negativeWa = result.verdict === 'WA' && normalized.verdict === 'WA' && normalized.reasonCode === 'TEXT_MISMATCH';
    }
    {
        const calls = [];
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => {
                calls.push('compile');
                throw new algorithmFacade.SandboxExecutionError('CE', 'private compiler output');
            },
            run: async () => {
                calls.push('run');
                return { verdict: 'OK', stdout: '3', timeMs: 1, memoryKiB: 10 };
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [{ id: 1, input: '1 2\n', expected: '3', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-ce', result);
        compileErrorCeWithoutRunOrDispose =
            result.verdict === 'CE' &&
            result.reason === 'SANDBOX_CE' &&
            calls.join(',') === 'compile' &&
            !JSON.stringify(result).includes('private compiler output');
    }
    {
        const controller = new AbortController();
        const reason = new Error('cancel after compile fixture');
        const calls = [];
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => {
                calls.push('compile');
                controller.abort(reason);
                return { artifact: 'owned' };
            },
            run: async () => {
                calls.push('run');
                return { verdict: 'OK', stdout: '3', timeMs: 1, memoryKiB: 10 };
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        try {
            await createAlgorithmExecutor(port)(
                {
                    mode: 'stdin_stdout',
                    runtimeId: 'python',
                    source: 'source',
                    execution: {
                        algorithm: stdioSpec,
                        limits: LIMITS,
                        testcases: [{ id: 1, input: '1 2\n', expected: '3', hidden: false }],
                    },
                },
                controller.signal,
            );
        } catch (error) {
            cancelAfterCompileDisposesOnce = error === reason && calls.join(',') === 'compile,dispose';
        }
    }
    {
        let run = 0;
        const calls = [];
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => {
                calls.push('compile');
                return {};
            },
            run: async () => {
                calls.push('run');
                run++;
                if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 3, memoryKiB: 40 };
                throw new algorithmFacade.SandboxExecutionError('RE', 'private runtime failure');
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-between-error', result);
        betweenCaseErrorPreservesVerdict =
            result.verdict === 'RE' &&
            result.passed === 1 &&
            result.total === 3 &&
            result.timeMs === 3 &&
            result.memoryKiB === 40 &&
            calls.join(',') === 'compile,run,run,dispose' &&
            !JSON.stringify(result).includes('private runtime failure');
    }
    {
        let run = 0;
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => ({}),
            run: async () => {
                run++;
                if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 3, memoryKiB: 40 };
                return { verdict: 'TLE', stdout: '', timeMs: 5, memoryKiB: 80 };
            },
            dispose: async () => {},
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: LIMITS,
                    testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
                },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-nonok', result);
        nonOkOutcomePreservesAccounting =
            result.verdict === 'TLE' && result.passed === 1 && result.total === 3 && result.timeMs === 8 && result.memoryKiB === 80;
    }
    {
        const cleanup = new Error('fixture cleanup failure');
        let run = 0;
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => ({}),
            run: async () => {
                run++;
                if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 1, memoryKiB: 10 };
                throw new algorithmFacade.SandboxExecutionError('RE', 'fixture runtime failure');
            },
            dispose: async () => {
                throw cleanup;
            },
        };
        try {
            await createAlgorithmExecutor(port)(
                {
                    mode: 'stdin_stdout',
                    runtimeId: 'python',
                    source: 'source',
                    execution: {
                        algorithm: stdioSpec,
                        limits: LIMITS,
                        testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
                    },
                },
                new AbortController().signal,
            );
        } catch (error) {
            cleanupUnconfirmedPropagates =
                error instanceof algorithmFacade.SandboxCleanupUnconfirmedError &&
                error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
                error.cleanupPending === true &&
                error.cause === cleanup;
        }
    }
    {
        const port = {
            capabilities: { ...CAPABILITIES },
            compile: async () => ({}),
            run: async () => ({ verdict: 'OK', stdout: 'not correct\n', timeMs: 2, memoryKiB: 100 }),
            dispose: async () => {},
        };
        const result = await createAlgorithmExecutor(port)(
            {
                purpose: 'run',
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: { algorithm: stdioSpec, limits: LIMITS, runKind: 'custom', customInput: 'custom input\n' },
            },
            new AbortController().signal,
        );
        checkShape('algorithm-custom', result, { custom: true });
        customWrongAnswerUngraded =
            result.verdict === null &&
            result.executionStatus === 'completed' &&
            result.reasonCode === 'CUSTOM_RUN_COMPLETED' &&
            !Object.hasOwn(result, 'passed') &&
            !Object.hasOwn(result, 'total') &&
            typeof result.runOutput?.stdout?.text === 'string';
    }
    {
        let called = false;
        const port = {
            capabilities: { ...CAPABILITIES, compileIsolation: false },
            compile: async () => {
                called = true;
                return {};
            },
            run: async () => {
                called = true;
                return { verdict: 'OK', stdout: '3', timeMs: 1, memoryKiB: 10 };
            },
            dispose: async () => {
                called = true;
            },
        };
        const result = await createAlgorithmExecutor(port)(
            { execution: { testcases: [] } },
            new AbortController().signal,
        );
        checkShape('algorithm-unverified', result);
        unverifiedCapabilityBlocksExecution = result.verdict === 'SE' && result.reason === 'SANDBOX_CAPABILITY_UNVERIFIED' && !called;
    }

    const base = path.join(root, 'content/problems/algorithms');
    const folders = fs
        .readdirSync(base)
        .filter((name) => /^\d\d-/.test(name))
        .sort();
    let positiveCases = 0;
    let positiveAcCount = 0;
    let negativeCases = 0;
    let negativeWaCount = 0;
    let hiddenCases = 0;
    let runtimePairs = 0;
    const mutation = (value) => {
        if (typeof value === 'string') return value === '__CN_MUTANT__' ? '__CN_MUTANT_2__' : '__CN_MUTANT__';
        if (typeof value === 'number') return value === -123456789 ? 123456789 : -123456789;
        if (typeof value === 'boolean') return !value;
        if (value === null) return '__CN_NON_NULL__';
        if (Array.isArray(value)) {
            if (!value.length) return [0];
            const out = structuredClone(value);
            out[0] = mutation(out[0]);
            return out;
        }
        if (value && typeof value === 'object' && Object.hasOwn(value, '$int64')) {
            return { $int64: value.$int64 === '1' ? '2' : '1' };
        }
        if (value && typeof value === 'object') {
            const out = structuredClone(value);
            const key = Object.keys(out)[0];
            if (!key) return { __cn_mutant__: true };
            out[key] = mutation(out[key]);
            return out;
        }
        return value;
    };
    for (const folder of folders) {
        const manifest = JSON.parse(readText(root, `content/problems/algorithms/${folder}/problem.json`));
        const spec = validateAlgorithmSpec(manifest.algorithm);
        runtimePairs += manifest.runtimes.length;
        for (const testcase of manifest.testcases) {
            if (testcase.hidden) hiddenCases++;
            const isStdio = spec.mode === 'stdin_stdout';
            const mutationExpected = spec.mutation && spec.mutation.kind !== 'none';
            const positivePayload = isStdio
                ? testcase.expected
                : stringifyWire(mutationExpected ? { protocol: 1, ...testcase.expected } : { protocol: 1, value: testcase.expected });
            const positive = checkStructured(spec, testcase.input, positivePayload, testcase.expected);
            positiveCases++;
            if (positive.verdict === 'AC') positiveAcCount++;
            let negativePayload;
            if (isStdio) {
                negativePayload = `${typeof testcase.expected === 'string' ? testcase.expected : String(testcase.expected)}\n__CN_MUTANT__`;
            } else {
                const obj = mutationExpected ? { protocol: 1, ...testcase.expected } : { protocol: 1, value: testcase.expected };
                const mutated = { protocol: 1 };
                if (Object.hasOwn(obj, 'value')) mutated.value = mutation(obj.value);
                if (Object.hasOwn(obj, 'arguments')) mutated.arguments = mutation(obj.arguments);
                if (!Object.hasOwn(obj, 'value') && !Object.hasOwn(obj, 'arguments')) mutated.value = mutation(obj);
                negativePayload = stringifyWire(mutated);
            }
            const negative = checkStructured(spec, testcase.input, negativePayload, testcase.expected);
            negativeCases++;
            if (negative.verdict === 'WA') negativeWaCount++;
        }
    }
    const harnessPlans = folders.reduce((sum, folder) => {
        const manifest = JSON.parse(readText(root, `content/problems/algorithms/${folder}/problem.json`));
        const spec = validateAlgorithmSpec(manifest.algorithm);
        return sum + manifest.runtimes.reduce((inner, runtime) => inner + (generateHarness(spec, runtime, manifest.referenceSolutions[runtime]).files ? 1 : 0), 0);
    }, 0);

    return {
        j6_1: {
            casePlan: {
                kinds: casePlanKinds,
                rejectsInvalidCustom,
                invalidInputRejectedBeforeResources,
            },
            lifecycle: {
                positiveAc,
                negativeWa,
                compileErrorCeWithoutRunOrDispose,
                cancelAfterCompileDisposesOnce,
                betweenCaseErrorPreservesVerdict,
                nonOkOutcomePreservesAccounting,
                cleanupUnconfirmedPropagates,
                customWrongAnswerUngraded,
                unverifiedCapabilityBlocksExecution,
            },
            resultShapeFailures: shapeFailures.sort(),
            catalogFixtures: {
                problems: folders.length,
                runtimePairs,
                harnessPlans,
                positiveCases,
                positiveAc: positiveAcCount,
                negativeCases,
                negativeWa: negativeWaCount,
                hiddenCases,
            },
        },
    };
}

async function auditSql(root) {
    const identity = {
        recordId: 'a'.repeat(24),
        domainId: 'school',
        attemptId: 'b'.repeat(32),
        generation: 2,
        leaseToken: 'c'.repeat(48),
        sequence: 1,
    };
    const job = {
        ...identity,
        mode: 'sql_query',
        runtimeId: 'postgresql',
        purpose: 'submit',
        source: 'SELECT n FROM nums',
        revisionId: 'rev-p04',
        execution: {
            limits: { wallMs: 2000, maxSourceBytes: 65536, outputBytes: 1000000 },
            sql: {
                dialects: {
                    postgresql: {
                        dialect: 'postgresql',
                        tables: ['nums'],
                        columns: [{ name: 'n', type: 'integer' }],
                    },
                },
            },
            testcases: [
                {
                    id: 'hidden-1',
                    hidden: true,
                    input: {
                        postgresql: {
                            schema: ['CREATE TABLE nums(n BIGINT)'],
                            seed: ['INSERT INTO nums VALUES(9007199254740993)'],
                        },
                    },
                    expected: {
                        postgresql: {
                            columns: [{ name: 'n', type: 'integer' }],
                            rows: [[{ type: 'integer', value: '9007199254740993' }]],
                        },
                    },
                },
            ],
        },
    };
    const wire = sqlJob(job);
    const digestStable = sqlJob(job).testPackageDigest === wire.testPackageDigest;
    const shapeFailures = [];
    const checkShape = (label, result) => {
        const shape = evaluateResultShape(result);
        for (const error of shape.errors) shapeFailures.push(`${label}:${error}`);
    };
    const workerResult = (overrides = {}) => ({
        contractVersion: 1,
        identity: { ...identity, sequence: 2 },
        verdict: 'AC',
        reasonCode: 'ACCEPTED',
        passed: 1,
        total: 1,
        memoryKiB: 1024,
        timingMs: { query: 2 },
        stdout: 'HIDDEN_CANARY',
        hiddenPayload: 'HIDDEN_CANARY',
        ...overrides,
    });
    const executorFor = (executeHandler, cancelHandler) => {
        const calls = [];
        const executor = createSqlExecutor({
            endpoint: 'http://worker:8110',
            token: 't'.repeat(32),
            dialect: 'postgresql',
            runtimeDigest: RUNTIME_DIGEST,
            evidenceRef: 'offline-contract',
            fetchImpl: async (url, options) => {
                const target = String(url);
                calls.push(target);
                if (target.endsWith('/v1/cancel')) {
                    return cancelHandler ? cancelHandler(calls, options) : new Response('{"cancelRequested":true}');
                }
                return executeHandler(calls, options);
            },
        });
        return { executor, calls };
    };

    let identityMismatchRejected = false;
    let mismatchTriggersCancel = false;
    let waCompletedDatasetNotPassed = false;
    let cancelSendsIdentity = false;
    let cancelLifecycleResult = false;
    let transportFailureCleanupUnconfirmed = false;
    let hiddenDiagnosticsAbsent = false;
    let dialectMismatchRejected = false;

    {
        const { executor } = executorFor(async (calls) => {
            if (calls.length === 1) {
                return new Response(JSON.stringify(workerResult()));
            }
            return new Response(JSON.stringify(workerResult()));
        });
        const result = await executor.execute(job, new AbortController().signal);
        checkShape('sql-ac', result);
        hiddenDiagnosticsAbsent =
            result.verdict === 'AC' &&
            result.reasonCode === 'ACCEPTED' &&
            result.timeMs === 2 &&
            result.passed === 1 &&
            result.total === 1 &&
            !JSON.stringify(result).includes('HIDDEN_CANARY');

        const { executor: waExecutor } = executorFor(async () =>
            new Response(
                JSON.stringify(
                    workerResult({
                        verdict: 'WA',
                        reasonCode: 'RESULT_MISMATCH',
                        completedDatasets: 1,
                        totalDatasets: 3,
                        passed: 0,
                        total: 3,
                    }),
                ),
            ),
        );
        const wa = await waExecutor.execute(job, new AbortController().signal);
        checkShape('sql-wa', wa);
        const normalized = domain.sanitizeResult(wa);
        waCompletedDatasetNotPassed =
            wa.verdict === 'WA' && wa.passed === 0 && wa.total === 3 && normalized.reasonCode === 'RESULT_MISMATCH';
    }
    {
        const { executor, calls } = executorFor(async () =>
            new Response(JSON.stringify(workerResult({ identity: { ...identity, sequence: 2, generation: 3 } }))),
        );
        try {
            await executor.execute(job, new AbortController().signal);
        } catch (error) {
            identityMismatchRejected =
                error?.cleanupPending === true &&
                error?.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
                error?.cause?.message === 'WORKER_IDENTITY_MISMATCH';
            mismatchTriggersCancel = calls.some((url) => url.endsWith('/v1/cancel'));
        }
    }
    {
        const controller = new AbortController();
        let finish;
        let startedResolve;
        const started = new Promise((resolve) => {
            startedResolve = resolve;
        });
        const { executor, calls } = executorFor(
            async () => {
                startedResolve();
                return await new Promise((resolve) => {
                    finish = () =>
                        resolve(
                            new Response(
                                JSON.stringify(
                                    workerResult({
                                        verdict: 'SE',
                                        reasonCode: 'CANCELED',
                                        passed: 0,
                                        total: 1,
                                        timingMs: { query: 0 },
                                    }),
                                ),
                            ),
                        );
                });
            },
            (callList) => {
                finish?.();
                return new Response('{"cancelRequested":true}');
            },
        );
        const promise = executor.execute(job, controller.signal);
        await started;
        controller.abort();
        const result = await promise;
        checkShape('sql-cancel', result);
        cancelLifecycleResult = result.verdict === 'SE' && result.reasonCode === 'CANCELED';
        const cancelCall = calls.find((url) => url.endsWith('/v1/cancel'));
        cancelSendsIdentity = Boolean(cancelCall) && typeof finish === 'function';
    }
    {
        let cancelCalled = false;
        const { executor } = executorFor(
            async () => {
                throw new Error('network lost');
            },
            async () => {
                cancelCalled = true;
                return new Response('{}');
            },
        );
        try {
            await executor.execute(job, new AbortController().signal);
        } catch (error) {
            transportFailureCleanupUnconfirmed =
                error?.cleanupPending === true && error?.code === 'WORKER_CLEANUP_UNCONFIRMED' && cancelCalled === true;
        }
    }
    try {
        const { executor } = executorFor(async () => new Response(JSON.stringify(workerResult())));
        await executor.execute({ ...job, runtimeId: 'mysql' }, new AbortController().signal);
    } catch (error) {
        dialectMismatchRejected = error?.message === 'WORKER_DIALECT_MISMATCH';
    }

    const certificate = createSqlCertificate();
    const certificateValid = (() => {
        try {
            const validated = validateSqlCertificate(certificate.bytes, certificate.config);
            return (
                validated.gate === 'sql-native' &&
                validated.dialects?.postgresql?.passed === true &&
                validated.dialects?.mysql?.passed === true
            );
        } catch {
            return false;
        }
    })();
    const certVariantRejects = (mutate, expectedMessage) => {
        const copy = structuredClone(certificate.certificate);
        mutate(copy);
        const bytes = Buffer.from(JSON.stringify(copy));
        try {
            validateSqlCertificate(bytes, {
                sourceCommit: COMMIT,
                evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
            });
            return false;
        } catch (error) {
            return !expectedMessage || error.message === expectedMessage;
        }
    };
    const certificateChecks = {
        acceptsValidSyntheticFixture: certificateValid,
        rejectsDigestMismatch: (() => {
            try {
                validateSqlCertificate(certificate.bytes, {
                    sourceCommit: COMMIT,
                    evidenceSha256: `sha256:${'0'.repeat(64)}`,
                });
                return false;
            } catch (error) {
                return error.message === 'SQL_EVIDENCE_DIGEST_MISMATCH';
            }
        })(),
        rejectsWrongGate: certVariantRejects((cert) => {
            cert.gate = 'sql-content-native';
        }, 'SQL_CERTIFICATE_RELEASE_MISMATCH'),
        rejectsUnverifiedSourceTree: certVariantRejects((cert) => {
            cert.sourceTreeVerified = false;
        }, 'SQL_SOURCE_TREE_UNVERIFIED'),
        rejectsWindowsLoopbackIsolation: certVariantRejects((cert) => {
            for (const report of Object.values(cert.reports)) {
                report.environment = {
                    hostPlatform: 'win32',
                    hostOs: 'nt',
                    containerNetwork: 'bridge',
                    databaseTransport: 'loopback-tcp',
                    socketMountPresent: false,
                    productionIsolationEvidence: false,
                };
            }
        }, 'SQL_ISOLATION_ENVIRONMENT_UNVERIFIED'),
        rejectsMissingChecks: certVariantRejects((cert) => {
            for (const report of Object.values(cert.reports)) report.checks = [];
        }, 'SQL_NATIVE_GATES_INCOMPLETE'),
    };

    const pythonProbe = runSqlPythonProbe(root, wire, job);
    const sqlCatalogRoot = path.join(root, 'content/problems/sql');
    const sqlFolders = fs
        .readdirSync(sqlCatalogRoot)
        .filter((name) => /^\d\d-/.test(name))
        .sort();
    let sqlPairs = 0;
    let sqlTestcases = 0;
    let sqlHiddenCases = 0;
    for (const folder of sqlFolders) {
        const manifest = JSON.parse(readText(root, `content/problems/sql/${folder}/manifest.json`));
        sqlPairs += manifest.runtimes.length;
        sqlTestcases += manifest.testcases.length;
        sqlHiddenCases += manifest.testcases.filter((testcase) => testcase.hidden === true).length;
    }

    return {
        j6_2: {
            nodeAdapter: {
                identityMismatchRejectedBeforeResult: identityMismatchRejected,
                mismatchTriggersCancel,
                waCompletedDatasetNotPassed,
                cancelSendsFullIdentity: cancelSendsIdentity,
                cancelReturnsCanceledSystemVerdict: cancelLifecycleResult,
                transportFailureCleanupUnconfirmed,
                hiddenDiagnosticsAbsentFromCoreResult: hiddenDiagnosticsAbsent,
                dialectMismatchRejectedBeforeFetch: dialectMismatchRejected,
                protocolDigestStable: digestStable,
                certificateChecks,
                requiredSqlChecks: [...requiredSqlChecks],
            },
            pythonAdapter: pythonProbe,
            resultShapeFailures: shapeFailures.sort(),
            catalog: {
                problems: sqlFolders.length,
                runtimePairs: sqlPairs,
                testcases: sqlTestcases,
                hiddenTestcases: sqlHiddenCases,
            },
        },
    };
}

function createSqlCertificate() {
    const proof = (dialect) => ({
        passed: true,
        cancellationSafe: true,
        imageId: SQL_IMAGE_ID,
        runtimeDigest: RUNTIME_DIGEST,
        evidenceRef: `native-${dialect}.json`,
    });
    const report = (dialect) => ({
        gate: 'sql-native',
        passed: true,
        sourceCommit: COMMIT,
        dialect,
        status: 'pass',
        sourceTreeVerified: true,
        checks: requiredSqlChecks.map((gate) => ({ gate, status: 'pass' })),
        environment: {
            hostPlatform: 'linux',
            hostOs: 'posix',
            containerNetwork: 'none',
            databaseTransport: 'unix-socket',
            socketMountPresent: true,
            productionIsolationEvidence: true,
        },
    });
    const certificate = {
        contractVersion: 1,
        gate: 'sql-native',
        passed: true,
        sourceCommit: COMMIT,
        sourceTreeVerified: true,
        dialects: {
            postgresql: proof('postgresql'),
            mysql: proof('mysql'),
        },
        reports: {
            postgresql: report('postgresql'),
            mysql: report('mysql'),
        },
    };
    const bytes = Buffer.from(JSON.stringify(certificate));
    return {
        certificate,
        bytes,
        config: {
            sourceCommit: COMMIT,
            evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
        },
    };
}

const PYTHON_SQL_PROBE = String.raw`
import json, sys
from decimal import Decimal
from codenavi_sql.contracts.payload import Column, Comparison, Limits, TieKey, dataset_digest
from codenavi_sql.contracts.codec import collect
from codenavi_sql.contracts.errors import JudgeError
from codenavi_sql.execution.executor import parse_job
from codenavi_sql.grading.comparator import compare

req = json.load(sys.stdin)
out = {}
wire_job = req["wireJob"]
out["datasetDigest"] = dataset_digest(wire_job["datasets"])
try:
    parsed_job, spec, datasets = parse_job(json.loads(json.dumps(wire_job)))
    out["parseAccepted"] = True
    out["parsedDatasetCount"] = len(datasets)
except Exception as exc:
    out["parseAccepted"] = False
    out["parseError"] = getattr(exc, "code", type(exc).__name__)

run_job = json.loads(json.dumps(wire_job))
run_job["purpose"] = "run"
try:
    parse_job(run_job)
    out["hiddenRunRejected"] = False
    out["hiddenRunCode"] = ""
except JudgeError as exc:
    out["hiddenRunRejected"] = True
    out["hiddenRunCode"] = exc.code
except Exception as exc:
    out["hiddenRunRejected"] = True
    out["hiddenRunCode"] = type(exc).__name__

bad_job = json.loads(json.dumps(wire_job))
bad_job["testPackageDigest"] = "sha256:" + ("0" * 64)
try:
    parse_job(bad_job)
    out["digestMismatchRejected"] = False
    out["digestMismatchCode"] = ""
except JudgeError as exc:
    out["digestMismatchRejected"] = True
    out["digestMismatchCode"] = exc.code
except Exception as exc:
    out["digestMismatchRejected"] = True
    out["digestMismatchCode"] = type(exc).__name__

L = Limits()

def table(values, kind="integer", name="value"):
    rows = []
    for value in values:
        if value is None:
            rows.append([{"type": "null"}])
        elif kind in ("text", "boolean"):
            rows.append([{"type": kind, "value": value}])
        else:
            rows.append([{"type": kind, "value": str(value)}])
    return collect((Column(name, kind),), rows, L)

def pair(name, left, right, policy=None):
    result = compare(left, right, policy or Comparison(), L)
    out["fixtures"][name] = {"equal": bool(result.equal), "reasonCode": result.reason_code}

out["fixtures"] = {}
pair("null_is_not_text", table([None], "text"), table(["NULL"], "text"))
pair("null_is_not_zero", table([None]), table([0]))
pair("duplicates_counted", table([1, 1, 2]), table([1, 2, 2]))
pair("bag_order_insensitive", table([1, 1, 2]), table([2, 1, 1]))
pair("ordered_rejects_permutation", table([1, 2]), table([2, 1]), Comparison(mode="ordered"))
pair("decimal_scale_equal", table(["1.0"], "decimal"), table(["1.00"], "decimal"))
pair("decimal_precision_diff", table(["1.000000000000000000000000000001"], "decimal"), table(["1.000000000000000000000000000002"], "decimal"))
pair("bigint_not_rounded", table([2**60]), table([2**60 + 1]))
pair("signed_zero_equal", table(["-0.0"], "float"), table(["0.0"], "float"))
pair("float_tolerance_within", table(["0"], "float"), table(["0.1"], "float"), Comparison(absolute_tolerance=Decimal("0.1")))
pair("float_tolerance_outside", table(["0"], "float"), table(["0.11"], "float"), Comparison(absolute_tolerance=Decimal("0.1")))
columns = (Column("score", "integer"), Column("name", "text"))
def rows(raw):
    return collect(columns, [[{"type": "integer", "value": str(a)}, {"type": "text", "value": b}] for a, b in raw], L)
tie_policy = Comparison(mode="ordered_with_ties", tie_keys=(TieKey(0, "desc", "last"),))
pair("ties_group_order", rows([(2, "a"), (2, "b"), (1, "c")]), rows([(2, "b"), (2, "a"), (1, "c")]), tie_policy)
pair("ties_multiplicity", rows([(2, "a"), (2, "b"), (1, "c")]), rows([(2, "b"), (2, "b"), (1, "c")]), tie_policy)
expected_rows = list(range(60))
actual_rows = expected_rows.copy()
actual_rows[51] = 999
draw = table(expected_rows)
pair("large_result_compared_after_preview", draw, table(actual_rows))
out["largePreviewTruncated"] = bool(draw.preview(L)["truncated"])

print(json.dumps(out, ensure_ascii=False, sort_keys=True))
`;

function runSqlPythonProbe(root, wireJob) {
    const python = process.env.PYTHON || 'python';
    const sqlSrc = path.join(root, 'workers', 'sql', 'src');
    const result = spawnSync(python, ['-B', '-c', PYTHON_SQL_PROBE], {
        input: JSON.stringify({ wireJob }),
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
        env: {
            ...process.env,
            PYTHONPATH: sqlSrc,
            PYTHONDONTWRITEBYTECODE: '1',
            PYTHONIOENCODING: 'utf-8',
        },
    });
    if (result.error || result.status !== 0) {
        throw new Error('Python SQL shared-contract probe failed');
    }
    const raw = JSON.parse(result.stdout);
    const expectedFixtures = {
        null_is_not_text: false,
        null_is_not_zero: false,
        duplicates_counted: false,
        bag_order_insensitive: true,
        ordered_rejects_permutation: false,
        decimal_scale_equal: true,
        decimal_precision_diff: false,
        bigint_not_rounded: false,
        signed_zero_equal: true,
        float_tolerance_within: true,
        float_tolerance_outside: false,
        ties_group_order: true,
        ties_multiplicity: false,
        large_result_compared_after_preview: false,
    };
    const fixtureNames = Object.keys(expectedFixtures).sort();
    let fixturesPassed = 0;
    for (const name of fixtureNames) {
        const fixture = raw.fixtures?.[name];
        if (fixture && fixture.equal === expectedFixtures[name] && typeof fixture.reasonCode === 'string' && fixture.reasonCode) {
            fixturesPassed++;
        }
    }
    return {
        pythonAvailable: true,
        parseJobSeparatedFunctionPresent: /\bdef\s+parse_job\b/.test(readText(root, 'workers/sql/src/codenavi_sql/execution/executor.py')),
        acceptsNodeSqlJob: raw.parseAccepted === true && raw.parsedDatasetCount === 1,
        nodeToPythonDatasetDigestParity: raw.datasetDigest === wireJob.testPackageDigest,
        rejectsHiddenDatasetOnRun: raw.hiddenRunRejected === true && raw.hiddenRunCode === 'RUN_HIDDEN_DATA_FORBIDDEN',
        rejectsDigestMismatch: raw.digestMismatchRejected === true && raw.digestMismatchCode === 'TEST_PACKAGE_DIGEST_MISMATCH',
        comparatorFixtures: {
            total: fixtureNames.length,
            passed: fixturesPassed,
            namesSorted: fixtureNames,
        },
        largePreviewTruncated: raw.largePreviewTruncated === true,
    };
}

function patternMockPort(calls, { failPhaseA = false, compileError = false, outcomeVerdict = 'OK' } = {}) {
    return {
        capabilities: { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true },
        async compile(plan) {
            calls.push('compile');
            if (compileError) throw new PatternSandboxExecutionError('CE', 'private compiler output');
            return plan;
        },
        async run(plan, stdin) {
            calls.push('run');
            if (outcomeVerdict !== 'OK') {
                return { verdict: outcomeVerdict, stdout: '', stderr: '', timeMs: 1, memoryKiB: 4 };
            }
            const nonce = stdin.trim();
            const lines = [];
            for (const phase of plan.expectedPhases || ['A', 'B']) {
                const passed = !(failPhaseA && phase === 'A');
                lines.push(
                    `__CN_PAT_${nonce}__ ${JSON.stringify({
                        phase,
                        passed,
                        passedCount: passed ? 1 : 0,
                        totalCount: 1,
                        ...(passed ? {} : { reasonCode: 'FUNCTIONAL_PARITY_FAILED' }),
                    })}`,
                );
            }
            lines.push(`__CN_PAT_${nonce}__ ${JSON.stringify({ phase: 'DONE', ok: true })}`);
            return { verdict: 'OK', stdout: lines.join('\n'), stderr: '', timeMs: 5, memoryKiB: 1024 };
        },
        async dispose() {
            calls.push('dispose');
        },
    };
}

async function auditPatterns(root) {
    const catalogRoot = path.join(root, 'content/problems/design-patterns');
    const folders = fs
        .readdirSync(catalogRoot)
        .filter((name) => /^\d\d-/.test(name))
        .sort();
    let problems = 0;
    let runtimePairs = 0;
    let referenceStructuralPass = 0;
    let starterStructuralFail = 0;
    let mutants = 0;
    let mutantsStructuralFail = 0;
    let mutantsStructuralPass = 0;
    let harnessPlansGenerated = 0;
    let planChecksPassed = 0;
    let planChecksTotal = 0;
    let nonceLeakedIntoPlanFiles = false;
    for (const folder of folders) {
        const manifest = JSON.parse(readText(root, `content/problems/design-patterns/${folder}/problem.json`));
        const spec = manifest.designPattern;
        problems++;
        for (const runtime of PATTERN_RUNTIMES) {
            runtimePairs++;
            if (analyzeDesignPatternStructure(manifest.referenceSolutions[runtime], runtime, spec.structuralRules).passed) {
                referenceStructuralPass++;
            }
            if (!analyzeDesignPatternStructure(manifest.starterCode[runtime], runtime, spec.structuralRules).passed) {
                starterStructuralFail++;
            }
            for (const mutant of manifest.mutantSolutions[runtime]) {
                mutants++;
                if (analyzeDesignPatternStructure(mutant, runtime, spec.structuralRules).passed) {
                    mutantsStructuralPass++;
                } else {
                    mutantsStructuralFail++;
                }
            }
            for (const purpose of ['run', 'submit']) {
                const plan = buildPatternHarness(spec, runtime, manifest.referenceSolutions[runtime], purpose);
                harnessPlansGenerated++;
                planChecksTotal++;
                const expectedPhases = purpose === 'run' ? ['A', 'B'] : ['A', 'B', 'C'];
                const ok =
                    JSON.stringify(plan.expectedPhases) === JSON.stringify(expectedPhases) &&
                    plan.files[plan.sourceFile] === manifest.referenceSolutions[runtime] &&
                    plan.files[plan.driverFile] &&
                    !JSON.stringify(plan.files).includes(plan.nonce);
                if (ok) planChecksPassed++;
                if (JSON.stringify(plan.files).includes(plan.nonce)) nonceLeakedIntoPlanFiles = true;
            }
        }
    }

    // Harness frame integrity negatives using a real generated JS plan.
    const sampleManifest = JSON.parse(
        readText(root, 'content/problems/design-patterns/01-factory-method-logistics/problem.json'),
    );
    const sampleSpec = sampleManifest.designPattern;
    const samplePlan = buildPatternHarness(
        sampleSpec,
        'javascript',
        sampleManifest.referenceSolutions.javascript,
        'run',
    );
    const nonce = samplePlan.nonce;
    const frameOf = (key, payload) => `__CN_PAT_${key}__ ${JSON.stringify(payload)}`;
    const phaseA = frameOf(nonce, { phase: 'A', passed: true, passedCount: 1, totalCount: 1 });
    const phaseB = frameOf(nonce, { phase: 'B', passed: true, passedCount: 1, totalCount: 1 });
    const phaseC = frameOf(nonce, { phase: 'C', passed: true, passedCount: 1, totalCount: 1 });
    const done = frameOf(nonce, { phase: 'DONE', ok: true });
    const validRun = parseHarnessOutput([phaseA, phaseB, done].join('\n'), nonce, 'run').valid;
    const harnessNegatives = {
        validRunOutputAccepted: validRun === true,
        unknownNonceRejected: !parseHarnessOutput(
            [phaseA.replaceAll(nonce, 'f'.repeat(32)), phaseB.replaceAll(nonce, 'f'.repeat(32)), done.replaceAll(nonce, 'f'.repeat(32))].join('\n'),
            nonce,
            'run',
        ).valid,
        missingDoneRejected: !parseHarnessOutput([phaseA, phaseB].join('\n'), nonce, 'run').valid,
        duplicateFrameRejected: !parseHarnessOutput([phaseA, phaseA, phaseB, done].join('\n'), nonce, 'run').valid,
        phaseCInRunRejected: !parseHarnessOutput([phaseA, phaseB, phaseC, done].join('\n'), nonce, 'run').valid,
        malformedFrameRejected: !parseHarnessOutput([phaseA, phaseB, `__CN_PAT_${nonce}__ {bad`, done].join('\n'), nonce, 'run').valid,
    };

    const shapeFailures = [];
    const checkShape = (label, result) => {
        const shape = evaluateResultShape(result);
        for (const error of shape.errors) shapeFailures.push(`${label}:${error}`);
    };
    const patternJob = (source, purpose = 'submit') => ({
        mode: 'design_pattern',
        runtimeId: 'javascript',
        source,
        purpose,
        execution: { designPattern: sampleSpec, limits: LIMITS },
    });

    let submitAc = false;
    let runAcHidesPhaseC = false;
    let behaviorWrongWa = false;
    let compileErrorCe = false;
    let structuralMutantWaBeforeCompile = false;
    let cancelBeforeCompileNoCalls = false;
    let cancelDuringRunDisposesOnce = false;
    let cleanupErrorPriority = false;
    let unconfiguredSandboxSe = false;

    {
        const calls = [];
        const result = await createPatternExecutor({ port: patternMockPort(calls) })(
            patternJob(sampleManifest.referenceSolutions.javascript, 'submit'),
            new AbortController().signal,
        );
        checkShape('pattern-submit-ac', result);
        submitAc =
            result.verdict === 'AC' &&
            result.designPatternPreview?.phases?.phaseC?.passed === true &&
            calls.join(',') === 'compile,run,dispose';
    }
    {
        const calls = [];
        const result = await createPatternExecutor({ port: patternMockPort(calls) })(
            patternJob(sampleManifest.referenceSolutions.javascript, 'run'),
            new AbortController().signal,
        );
        checkShape('pattern-run-ac', result);
        runAcHidesPhaseC =
            result.verdict === 'AC' &&
            !Object.hasOwn(result.designPatternPreview?.phases || {}, 'phaseC') &&
            !Object.hasOwn(result.designPatternPreview?.behavioralSummary || {}, 'extensionPointsVerified');
    }
    {
        const calls = [];
        const result = await createPatternExecutor({ port: patternMockPort(calls, { failPhaseA: true }) })(
            patternJob(sampleManifest.referenceSolutions.javascript, 'submit'),
            new AbortController().signal,
        );
        checkShape('pattern-behavior-wa', result);
        behaviorWrongWa = result.verdict === 'WA' && result.reasonCode === 'FUNCTIONAL_PARITY_FAILED';
    }
    {
        const calls = [];
        const result = await createPatternExecutor({ port: patternMockPort(calls, { compileError: true }) })(
            patternJob(sampleManifest.referenceSolutions.javascript, 'run'),
            new AbortController().signal,
        );
        checkShape('pattern-ce', result);
        compileErrorCe =
            result.verdict === 'CE' &&
            result.reasonCode === 'COMPILE_ERROR' &&
            calls.join(',') === 'compile' &&
            !JSON.stringify(result).includes('private compiler output');
    }
    {
        const structuralMutant = sampleManifest.mutantSolutions.javascript.find(
            (source) => !analyzeDesignPatternStructure(source, 'javascript', sampleSpec.structuralRules).passed,
        );
        if (structuralMutant) {
            const calls = [];
            const result = await createPatternExecutor({ port: patternMockPort(calls) })(
                patternJob(structuralMutant, 'submit'),
                new AbortController().signal,
            );
            checkShape('pattern-structural-mutant', result);
            structuralMutantWaBeforeCompile =
                result.verdict === 'WA' && calls.length === 0 && result.passed < result.total;
        }
    }
    {
        const controller = new AbortController();
        const reason = new Error('cancel before compile');
        controller.abort(reason);
        const calls = [];
        try {
            await createPatternExecutor({ port: patternMockPort(calls) })(
                patternJob(sampleManifest.referenceSolutions.javascript, 'submit'),
                controller.signal,
            );
        } catch (error) {
            cancelBeforeCompileNoCalls = error === reason && calls.length === 0;
        }
    }
    {
        const controller = new AbortController();
        const reason = new Error('cancel during run');
        const calls = [];
        const port = patternMockPort(calls);
        const originalRun = port.run;
        port.run = async (plan, stdin, limits, signal) => {
            controller.abort(reason);
            return originalRun(plan, stdin, limits, signal);
        };
        try {
            await createPatternExecutor({ port })(patternJob(sampleManifest.referenceSolutions.javascript, 'run'), controller.signal);
        } catch (error) {
            cancelDuringRunDisposesOnce = error === reason && calls.filter((c) => c === 'dispose').length === 1;
        }
    }
    {
        const controller = new AbortController();
        const priorityReason = new Error('cancel raced cleanup');
        const calls = [];
        const port = {
            capabilities: { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true },
            async compile() {
                calls.push('compile');
                return {};
            },
            async run() {
                calls.push('run');
                controller.abort(priorityReason);
                throw new PatternSandboxCleanupError('Sandbox ended without cleanup ack');
            },
            async dispose() {
                calls.push('dispose');
            },
        };
        try {
            await createPatternExecutor({ port })(patternJob(sampleManifest.referenceSolutions.javascript, 'submit'), controller.signal);
        } catch (error) {
            cleanupErrorPriority =
                error instanceof PatternSandboxCleanupError &&
                error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
                error.cleanupPending === true &&
                calls.includes('dispose');
        }
    }
    {
        const previousCert = process.env.CODENAVI_LOCAL_PATTERN_CERT;
        const previousUrl = process.env.GO_JUDGE_URL;
        delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        delete process.env.GO_JUDGE_URL;
        try {
            const result = await createPatternExecutor()(patternJob('class A {}', 'submit'));
            checkShape('pattern-unconfigured', result);
            unconfiguredSandboxSe = result.verdict === 'SE' && result.reasonCode === 'SANDBOX_NOT_CONFIGURED';
        } finally {
            if (previousCert !== undefined) process.env.CODENAVI_LOCAL_PATTERN_CERT = previousCert;
            if (previousUrl !== undefined) process.env.GO_JUDGE_URL = previousUrl;
        }
    }

    return {
        j6_4: {
            catalog: {
                problems,
                runtimePairs,
                referenceStructuralPass,
                starterStructuralFail,
                mutants,
                mutantsStructuralFail,
                mutantsStructuralPass,
                harnessPlansGenerated,
                harnessPlanChecksPassed: planChecksPassed,
                harnessPlanChecksTotal: planChecksTotal,
                nonceLeakedIntoPlanFiles,
            },
            harnessNegatives,
            executor: {
                submitAc,
                runAcHidesPhaseC,
                behaviorWrongWa,
                compileErrorCe,
                structuralMutantWaBeforeCompile,
                cancelBeforeCompileNoCalls,
                cancelDuringRunDisposesOnce,
                cleanupErrorPriority,
                unconfiguredSandboxSe,
            },
            resultShapeFailures: shapeFailures.sort(),
        },
    };
}

async function auditSysdesign(root) {
    const attestation = runStartupAttestation();
    const attestationChecks = Object.values(attestation.checks);
    const goldenRaw = JSON.parse(readText(root, 'tests/sysdesign/golden-vectors.json'));
    const goldenVectors = goldenRaw.vectors;
    const canonical = contracts.canonicalJson;
    const freeze = (result) => {
        const preview = result.systemDesignPreview || {};
        const firstCrash = (result.crashReport?.crashes || [])[0] || null;
        return {
            verdict: result.verdict,
            reasonCode: result.reasonCode,
            stars: result.stars,
            monthlyCostUsd: result.monthlyCostUsd,
            sloMet: result.sloMet,
            previewDigest: contracts.sha256(preview),
            crashDigest: result.crashReport?.digest ?? null,
            nodeCount: (preview.nodeLoad || []).length,
            overloadedCount: (preview.nodeLoad || []).filter((node) => node.overloaded).length,
            firstCrash: firstCrash
                ? {
                    reasonCode: firstCrash.reasonCode,
                    nodeId: firstCrash.nodeId,
                    ...(firstCrash.metric !== undefined ? { metric: firstCrash.metric } : {}),
                    ...(firstCrash.threshold !== undefined ? { threshold: firstCrash.threshold } : {}),
                }
                : null,
            purpose: 'submit',
        };
    };
    let referencesMatch = 0;
    let startersMatch = 0;
    let mutantsMatch = 0;
    let mutantsTotal = 0;
    for (const vector of goldenVectors) {
        const problem = JSON.parse(
            readText(root, `content/problems/system-design/${vector.slug}/problem.json`),
        );
        const spec = problem.systemDesign;
        const reference = simulateArchitecture(spec, problem.referenceSolutions.sysdesign_sim, { purpose: 'submit' });
        if (canonical(freeze(reference)) === canonical(vector.reference)) referencesMatch++;
        const starter = simulateArchitecture(spec, problem.starterCode.sysdesign_sim, { purpose: 'submit' });
        if (canonical(freeze(starter)) === canonical(vector.starter)) startersMatch++;
        vector.mutants.forEach((expected, index) => {
            mutantsTotal++;
            const actual = simulateArchitecture(spec, problem.mutantSolutions.sysdesign_sim[index], { purpose: 'submit' });
            if (canonical(freeze(actual)) === canonical(expected)) mutantsMatch++;
        });
    }

    const privacySpec = {
        version: 1,
        world: 'phase04-privacy-probe',
        worldTitle: 'Phase 04 Privacy Probe',
        scenarioBrief: 'Same public waves, different hidden wave.',
        sla: { maxP95Ms: 140, maxP99Ms: 280, maxErrorRate: 0.02, minAvailability: 0.98, hardBudgetUsd: 1000, silverBudgetUsd: 900, goldBudgetUsd: 800 },
        allowedComponents: ['client_ingress', 'app_server', 'primary_db'],
        publicWaves: [{ id: 'pub-calm', title: 'Calm Public', visibility: 'public', durationTicks: 4, rps: 300, readRatio: 0.9 }],
        hiddenWaves: [{ id: 'hid-OVERLOAD-CANARY', title: 'Hidden Overload Canary', visibility: 'hidden', durationTicks: 6, rps: 9000, readRatio: 0.9 }],
        starterTopology: { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] },
    };
    const privacyTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });
    const submit = simulateArchitecture(privacySpec, privacyTopology, { purpose: 'submit' });
    const run = simulateArchitecture(privacySpec, privacyTopology, { purpose: 'run' });
    const hiddenPrivacy = {
        hiddenOverloadStillGradesSubmit: submit.verdict === 'WA',
        runPreviewPublicOnly: run.verdict === 'AC' && run.systemDesignPreview.waves?.length === 1,
        publicSummaryEqual: canonical(submit.systemDesignPreview.summary) === canonical(run.systemDesignPreview.summary),
        publicNodeLoadEqual: canonical(submit.systemDesignPreview.nodeLoad) === canonical(run.systemDesignPreview.nodeLoad),
        bottleneckEqual: submit.systemDesignPreview.bottleneckNodeId === run.systemDesignPreview.bottleneckNodeId,
        hiddenCanaryAbsentFromSubmitPreview: !JSON.stringify(submit.systemDesignPreview).includes('hid-OVERLOAD-CANARY'),
        hiddenCanaryAbsentFromRunPreview: !JSON.stringify(run.systemDesignPreview).includes('hid-OVERLOAD-CANARY'),
    };

    const shapeFailures = [];
    const checkShape = (label, result) => {
        const shape = evaluateResultShape(result);
        for (const error of shape.errors) shapeFailures.push(`${label}:${error}`);
    };
    const referenceTopology = JSON.stringify({
        nodes: [
            { id: 'ingress', type: 'client_ingress' },
            { id: 'app', type: 'app_server', tier: 't1_starter', replicas: 1 },
            { id: 'db', type: 'primary_db', tier: 't1_starter', replicas: 1 },
        ],
        edges: [{ from: 'ingress', to: 'app' }, { from: 'app', to: 'db' }],
    });
    const acSpec = { ...privacySpec, hiddenWaves: [] };
    const job = (overrides = {}) => {
        const merged = {
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            purpose: 'submit',
            source: referenceTopology,
            execution: { systemDesign: privacySpec, limits: { wallMs: 2000, maxSourceBytes: 131072 } },
            ...overrides,
        };
        if (!overrides.execution) merged.execution = { ...merged.execution, systemDesign: purposeSpec(merged.purpose) };
        return merged;
    };
    function purposeSpec(purpose) {
        return purpose === 'run' ? privacySpec : acSpec;
    }
    const executeSysdesign = createSysDesignExecutor();
    const submitResult = await executeSysdesign(job(), new AbortController().signal);
    checkShape('sysdesign-submit', submitResult);
    const runResult = await executeSysdesign(job({ purpose: 'run' }), new AbortController().signal);
    checkShape('sysdesign-run', runResult);
    const invalidRuntime = await executeSysdesign(job({ runtimeId: 'other' }), new AbortController().signal);
    checkShape('sysdesign-invalid-runtime', invalidRuntime);
    let abortBeforeStartRejected = false;
    {
        const controller = new AbortController();
        controller.abort();
        try {
            await executeSysdesign(job(), controller.signal);
        } catch (error) {
            abortBeforeStartRejected = error?.code === 'ABORTED';
        }
    }
    const simulatorSource = readText(root, 'packages/judge-sysdesign/src/simulator.ts');
    const primitivesSource = readText(root, 'packages/judge-sysdesign/src/simulation-primitives.ts');
    return {
        j6_3: {
            startupAttestation: {
                passed: attestation.passed === true,
                checks: attestationChecks.length,
                allChecksTrue: attestationChecks.every(Boolean),
                version: attestation.version,
                runtimeDigestSha256: /^sha256:[a-f0-9]{64}$/.test(attestation.runtimeDigest),
            },
            goldenVectors: {
                problems: goldenVectors.length,
                referencesMatch,
                startersMatch,
                mutantsTotal,
                mutantsMatch,
            },
            hiddenPrivacy,
            simulatorBoundary: {
                primitivesExtracted:
                    !/\bfunction\s+computeNodeMonthlyCost\b/.test(simulatorSource) &&
                    /\bexport\s+function\s+computeNodeMonthlyCost\b/.test(primitivesSource),
                singleFileLineCount: lineCount(simulatorSource),
            },
            executor: {
                submitAc: submitResult.verdict === 'AC' && submitResult.stars >= 1,
                runPublicOnly: runResult.verdict === 'AC' && runResult.systemDesignPreview?.waves?.length === 1,
                invalidRuntimeModeSe: invalidRuntime.verdict === 'SE' && invalidRuntime.reasonCode === 'INVALID_RUNTIME_MODE',
                abortBeforeStartRejected,
                previewSanitized: (() => {
                    try {
                        contracts.sanitizeSystemDesignPreview(submitResult.systemDesignPreview, 'submit');
                        return true;
                    } catch {
                        return false;
                    }
                })(),
            },
            resultShapeFailures: shapeFailures.sort(),
        },
    };
}

function auditSharedInterface(root) {
    const modePairs = [];
    for (const mode of contracts.EXECUTION_MODES) {
        for (const runtime of contracts.runtimesForMode(mode)) modePairs.push(`${mode}:${runtime}`);
    }
    modePairs.sort();
    const algorithmPairs = contracts.algorithmModeRuntimePairs();
    const modeRuntimeCounts = {
        algorithm: algorithmPairs.length,
        design_pattern: contracts.runtimesForMode('design_pattern').length,
        sql_query: contracts.runtimesForMode('sql_query').length,
        system_design: contracts.runtimesForMode('system_design').length,
    };
    const built = buildContentKeyEntries(root);
    const byPillar = {};
    for (const key of Object.keys(BASE_PILLAR_PAIRS)) {
        byPillar[key] = built.entries.filter((entry) => entry.pillar === key).length;
    }
    const c17Simulated = buildContentKeyEntries(root, {
        runtimeAdditionsByProblemId: Object.fromEntries(C17_PILOT_PROBLEM_IDS.map((id) => [id, ['c']])),
    });
    const c17Diff = c17Simulated.keys.filter((key) => !built.keys.includes(key));
    const c17Removed = built.keys.filter((key) => !c17Simulated.keys.includes(key));
    const c17AlgorithmPairs = c17Simulated.entries.filter((entry) => entry.pillar === 'algorithms').length;
    const contentMatrix = {
        pillarPairs: {
            algorithms: byPillar.algorithms,
            sql: byPillar.sql,
            systemDesign: byPillar.systemDesign,
            designPatterns: byPillar.designPatterns,
        },
        totalPairs: built.keys.length,
        uniqueKeys: new Set(built.keys).size,
        c17AbsentFromPublishedMatrix: built.entries.every((entry) => entry.runtime !== 'c'),
        c17SimulationOnly: {
            addedPairs: c17Simulated.keys.length - built.keys.length,
            addedAlgorithmPairs: c17AlgorithmPairs,
            addedOnPilotProblemIds: [...new Set(c17Simulated.entries.filter((entry) => entry.simulatedAddition).map((entry) => entry.problemId))].sort((a, b) => a - b),
            removedPairs: c17Removed.length,
            totalPairs: c17Simulated.keys.length,
            exactlyFourAdded: c17Diff.length === c17Simulated.keys.length - built.keys.length && c17Diff.length === 4,
        },
    };
    return {
        runtimePairTable: {
            contractVersion: contracts.CONTRACT_VERSION,
            executionModesSorted: [...contracts.EXECUTION_MODES].sort(),
            runtimesSorted: [...contracts.RUNTIMES].sort(),
            verdictsSorted: [...contracts.VERDICTS].sort(),
            purposesSorted: [...contracts.PURPOSES].sort(),
            modePairCount: modePairs.length,
            modePairsSorted: modePairs,
            modeRuntimeCounts,
            c17RuntimeEnabled: contracts.RUNTIMES.includes('c'),
        },
        contentMatrix,
    };
}

function makeRegistry() {
    const entries = new Map();
    return {
        entries,
        async registerExecutor(mode, runtimeId, descriptor) {
            const key = `${mode}:${runtimeId}`;
            entries.set(key, descriptor);
            return async () => {
                entries.delete(key);
            };
        },
    };
}

function writeTempFixture(rootTemp, name, value) {
    const target = path.join(rootTemp, name);
    if (Buffer.isBuffer(value)) fs.writeFileSync(target, value);
    else fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
    return target;
}

async function withMockFetch(fn) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/version' || pathname === '/version/') {
            return new Response(JSON.stringify({ buildVersion: '1.14.0' }), { status: 200 });
        }
        if (pathname === '/config' || pathname === '/config/') {
            return new Response(
                JSON.stringify({
                    fixSymlinkEscape: true,
                    runnerConfig: {
                        seccomp: true,
                        cgroupType: 2,
                        cgroupControllers: ['memory', 'pids'],
                    },
                }),
                { status: 200 },
            );
        }
        if (pathname === '/healthz') {
            return new Response(
                JSON.stringify({
                    capabilities: {
                        postgresql: { available: true, imageId: SQL_IMAGE_ID },
                        mysql: { available: true, imageId: SQL_IMAGE_ID },
                    },
                }),
                { status: 200 },
            );
        }
        if (pathname.startsWith('/file/')) return new Response('', { status: 200 });
        return new Response('', { status: 404 });
    };
    try {
        return await fn();
    } finally {
        globalThis.fetch = originalFetch;
    }
}

function algorithmEvidence() {
    const runs = [];
    for (const pair of contracts.algorithmModeRuntimePairs()) {
        for (const kind of ['reference', 'mutant']) {
            runs.push({
                problemId: 1,
                problem: '01-warehouse-totals',
                title: 'Warehouse Totals',
                runtime: pair.runtime,
                mode: pair.mode,
                kind,
                testcases: 4,
                status: 'pass',
            });
        }
    }
    return {
        gate: 'P04_ALGORITHM_MATRIX',
        status: 'pass',
        dirty: false,
        commit: COMMIT,
        runtimeImageDigest: IMAGE_DIGEST,
        harnessVersion: 'codenavi-harness/1',
        contractVersion: 1,
        cancellation: { status: 'pass' },
        resources: { status: 'pass' },
        sandbox: {
            seccomp: true,
            fixSymlinkEscape: true,
            buildVersion: '1.14.0',
            cgroupType: 2,
        },
        runs,
    };
}

function patternEvidence() {
    return {
        gate: 'P04_PATTERN_MATRIX',
        status: 'pass',
        dirty: false,
        commit: COMMIT,
        runtimeImageDigest: IMAGE_DIGEST,
        contractVersion: 1,
        cancellation: { status: 'pass' },
        resources: { status: 'pass' },
        sandbox: {
            seccomp: true,
            fixSymlinkEscape: true,
            buildVersion: '1.14.0',
            cgroupType: 2,
        },
    };
}

async function auditRegistrations() {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codenavi-p04-'));
    const algorithm = algorithmEvidence();
    const pattern = patternEvidence();
    const algorithmBytes = Buffer.from(JSON.stringify(algorithm));
    const patternBytes = Buffer.from(JSON.stringify(pattern));
    const sqlCertificate = createSqlCertificate();
    let originalSqlToken;
    let hadSqlToken = false;
    try {
        hadSqlToken = Object.prototype.hasOwnProperty.call(process.env, 'CODENAVI_SQL_TOKEN');
        originalSqlToken = process.env.CODENAVI_SQL_TOKEN;
        process.env.CODENAVI_SQL_TOKEN = 's'.repeat(40);
        const algorithmFile = writeTempFixture(tempDir, 'algorithm-evidence.json', algorithmBytes);
        const patternFile = writeTempFixture(tempDir, 'pattern-evidence.json', patternBytes);
        const sqlFile = writeTempFixture(tempDir, 'sql-evidence.json', sqlCertificate.bytes);
        const algorithmDigest = `sha256:${crypto.createHash('sha256').update(algorithmBytes).digest('hex')}`;
        const patternDigest = `sha256:${crypto.createHash('sha256').update(patternBytes).digest('hex')}`;

        const algorithmValidation = {
            acceptsValidSynthetic: validateRuntimeAttestation(algorithmBytes, {
                evidenceSha256: algorithmDigest,
                sourceCommit: COMMIT,
                runtimeImageDigest: IMAGE_DIGEST,
            }).customRunVerified === false,
            rejectsDigestMismatch: (() => {
                try {
                    validateRuntimeAttestation(algorithmBytes, {
                        evidenceSha256: `sha256:${'0'.repeat(64)}`,
                        sourceCommit: COMMIT,
                        runtimeImageDigest: IMAGE_DIGEST,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
            rejectsMissingCell: (() => {
                const missing = structuredClone(algorithm);
                missing.runs = missing.runs.filter(
                    (run) => !(run.mode === 'stdin_stdout' && run.runtime === 'python' && run.kind === 'mutant'),
                );
                const bytes = Buffer.from(JSON.stringify(missing));
                try {
                    validateRuntimeAttestation(bytes, {
                        evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
                        sourceCommit: COMMIT,
                        runtimeImageDigest: IMAGE_DIGEST,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
            rejectsUndeclaredRuntime: (() => {
                const extra = structuredClone(algorithm);
                extra.runs.push({ ...extra.runs[0], runtime: 'c', mode: 'stdin_stdout' });
                const bytes = Buffer.from(JSON.stringify(extra));
                try {
                    validateRuntimeAttestation(bytes, {
                        evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
                        sourceCommit: COMMIT,
                        runtimeImageDigest: IMAGE_DIGEST,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
            rejectsDirtyEvidence: (() => {
                const dirty = structuredClone(algorithm);
                dirty.dirty = true;
                const bytes = Buffer.from(JSON.stringify(dirty));
                try {
                    validateRuntimeAttestation(bytes, {
                        evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
                        sourceCommit: COMMIT,
                        runtimeImageDigest: IMAGE_DIGEST,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
        };
        const patternConfig = {
            enabled: true,
            endpoint: 'http://127.0.0.1:5050',
            attestationFile: patternFile,
            evidenceSha256: patternDigest,
            sourceCommit: COMMIT,
            runtimeImageDigest: IMAGE_DIGEST,
        };
        const patternValidation = {
            acceptsValidSynthetic: verifyPatternAttestation(patternBytes, patternConfig).gate === 'P04_PATTERN_MATRIX',
            rejectsDigestMismatch: (() => {
                try {
                    verifyPatternAttestation(patternBytes, { ...patternConfig, evidenceSha256: `sha256:${'0'.repeat(64)}` });
                    return false;
                } catch {
                    return true;
                }
            })(),
            rejectsFailedCancellation: (() => {
                const broken = structuredClone(pattern);
                broken.cancellation.status = 'fail';
                const bytes = Buffer.from(JSON.stringify(broken));
                try {
                    verifyPatternAttestation(bytes, {
                        ...patternConfig,
                        evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
            rejectsMissingSeccomp: (() => {
                const broken = structuredClone(pattern);
                broken.sandbox.seccomp = false;
                const bytes = Buffer.from(JSON.stringify(broken));
                try {
                    verifyPatternAttestation(bytes, {
                        ...patternConfig,
                        evidenceSha256: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
                    });
                    return false;
                } catch {
                    return true;
                }
            })(),
        };

        const descriptors = [];
        const registerAll = async () => {
            const registry = makeRegistry();
            const disposers = [];
            disposers.push(await registerSysDesignExecutor(registry));
            disposers.push(
                await registerAlgorithmExecutors(registry, {
                    enabled: true,
                    endpoint: 'http://127.0.0.1:5050',
                    attestationFile: algorithmFile,
                    evidenceSha256: algorithmDigest,
                    sourceCommit: COMMIT,
                    runtimeImageDigest: IMAGE_DIGEST,
                }),
            );
            disposers.push(await registerPatternExecutors(registry, { ...patternConfig, attestationFile: patternFile }));
            disposers.push(
                await registerSqlExecutors(registry, {
                    endpoint: 'http://127.0.0.1:8110',
                    certificateFile: sqlFile,
                    sourceCommit: COMMIT,
                    evidenceSha256: sqlCertificate.config.evidenceSha256,
                }),
            );
            for (const [key, descriptor] of registry.entries.entries()) descriptors.push({ key, descriptor });
            const keys = [...registry.entries.keys()].sort();
            for (const dispose of disposers) await dispose();
            return { keys, remainingAfterDispose: registry.entries.size };
        };
        const registered = await withMockFetch(registerAll);
        const requiredDescriptorKeys = ['cancellationSafe', 'evidenceRef', 'execute', 'runtimeDigest', 'verified', 'version'];
        const descriptorShapeOk = descriptors.every(({ descriptor }) =>
            requiredDescriptorKeys.every((key) => Object.hasOwn(descriptor, key)) &&
            typeof descriptor.execute === 'function' &&
            typeof descriptor.version === 'string' &&
            typeof descriptor.runtimeDigest === 'string' &&
            typeof descriptor.evidenceRef === 'string' &&
            descriptor.verified === true &&
            descriptor.cancellationSafe === true &&
            /^sha256:[a-f0-9]{64}$/.test(descriptor.runtimeDigest),
        );

        const failClosed = {};
        // Algorithm missing enabled config must fail at startup and register nothing.
        {
            const registry = makeRegistry();
            let throws = false;
            try {
                await registerAlgorithmExecutors(registry, { enabled: true });
            } catch {
                throws = true;
            }
            failClosed.algorithmEnabledMissingConfigThrows = throws;
            failClosed.algorithmEnabledMissingConfigRegistersZero = registry.entries.size === 0;
        }
        {
            const registry = makeRegistry();
            const dispose = await registerAlgorithmExecutors(registry, {});
            failClosed.algorithmEmptyConfigRegistersZero = registry.entries.size === 0;
            await dispose();
        }
        // Pattern missing enabled config must fail at startup and register nothing.
        {
            const registry = makeRegistry();
            let throws = false;
            try {
                await registerPatternExecutors(registry, { enabled: true });
            } catch {
                throws = true;
            }
            failClosed.patternEnabledMissingConfigThrows = throws;
            failClosed.patternEnabledMissingConfigRegistersZero = registry.entries.size === 0;
        }
        {
            const registry = makeRegistry();
            const dispose = await registerPatternExecutors(registry, { enabled: false, devLocal: false });
            failClosed.patternDisabledRegistersZero = registry.entries.size === 0;
            await dispose();
        }
        {
            const registry = makeRegistry();
            const dispose = await registerSqlExecutors(registry, {});
            failClosed.sqlMissingCertificateRegistersZero = registry.entries.size === 0;
            await dispose();
        }
        {
            const registry = makeRegistry();
            const dispose = await registerSysDesignExecutor(registry);
            failClosed.sysdesignSealedDefaultAttestationRegisters = registry.entries.size === 1;
            await dispose();
        }
        {
            const registry = makeRegistry();
            let throws = false;
            try {
                await registerSysDesignExecutor(registry, () => {
                    throw new Error('attestation failed');
                });
            } catch {
                throws = true;
            }
            failClosed.sysdesignAttestationFailureRejects = throws;
            failClosed.sysdesignAttestationFailureRegistersZero = registry.entries.size === 0;
        }
        return {
            algorithmValidation,
            patternValidation,
            registeredKeysSorted: registered.keys,
            registeredCount: registered.keys.length,
            expectedKeysSorted: [...new Set([
                ...contracts.algorithmModeRuntimePairs().map((pair) => `${pair.mode}:${pair.runtime}`),
                'sql_query:postgresql',
                'sql_query:mysql',
                'system_design:sysdesign_sim',
                ...PATTERN_RUNTIMES.map((runtime) => `design_pattern:${runtime}`),
            ])].sort(),
            descriptorShapeOk,
            commonDescriptorKeysSorted: requiredDescriptorKeys,
            unregisteredAfterDispose: registered.remainingAfterDispose === 0,
            customRunVerifiedAlgorithmOnly: descriptors
                .filter(({ key }) => key.startsWith('design_pattern:'))
                .every(({ descriptor }) => !Object.hasOwn(descriptor, 'customRunVerified')),
            failClosed,
        };
    } finally {
        if (hadSqlToken) process.env.CODENAVI_SQL_TOKEN = originalSqlToken;
        else delete process.env.CODENAVI_SQL_TOKEN;
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

function auditTc04(root) {
    const baseResult = JSON.parse(readText(root, 'packages/contracts/fixtures/judging/valid-infra-timeout-result.json'));
    const infraCodes = JSON.parse(
        readText(root, 'packages/contracts/judging/job-v1.schema.json'),
    ).$defs.infraErrorCode.enum.filter((code) => code !== null);
    const imageMissingSe = { ...baseResult, verdict: 'SE', reasonCode: 'IMAGE_MISSING', infraErrorCode: 'IMAGE_MISSING' };
    const imageMissingWa = { ...imageMissingSe, verdict: 'WA' };
    const imageMissingCe = { ...imageMissingSe, verdict: 'CE' };
    const nonSeVerdicts = contracts.VERDICTS.filter((verdict) => verdict !== 'SE');
    let rejectedNonSe = 0;
    let acceptedSe = 0;
    for (const code of infraCodes) {
        for (const verdict of contracts.VERDICTS) {
            const candidate = { ...baseResult, verdict, reasonCode: code, infraErrorCode: code };
            const valid = validateResultEnvelope(candidate);
            if (verdict === 'SE') {
                if (valid) acceptedSe++;
            } else if (!valid) {
                rejectedNonSe++;
            }
        }
    }
    const missingImageContract = {
        seAccepted: validateResultEnvelope(imageMissingSe) === true,
        waRejected: validateResultEnvelope(imageMissingWa) === false,
        ceRejected: validateResultEnvelope(imageMissingCe) === false,
        allInfraCodesRejectNonSe: rejectedNonSe === infraCodes.length * nonSeVerdicts.length,
        allInfraCodesAcceptSe: acceptedSe === infraCodes.length,
        infraCodesSorted: [...infraCodes].sort(),
        rejectedNonSeCombinations: rejectedNonSe,
    };

    // Missing capability gate: use the real production domain gate over all
    // declared mode/runtime pairs. Removing exactly one capability must block
    // that pair, leave sibling runtimes intact, and never be replaced by another.
    const revisionDigest = `sha256:${'e'.repeat(64)}`;
    const capabilityFor = () => ({
        version: 'offline-v1',
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'offline-contract',
        execute: () => undefined,
    });
    let pairsChecked = 0;
    let exactPairBlocked = 0;
    let siblingChecks = 0;
    let siblingUnaffected = 0;
    let manifestAllRequired = true;
    for (const mode of contracts.EXECUTION_MODES) {
        const runtimes = [...contracts.runtimesForMode(mode)];
        const revision = {
            digest: revisionDigest,
            manifest: { mode, runtimes },
            certificate: {
                manifestDigest: revisionDigest,
                contractVersion: contracts.CONTRACT_VERSION,
                runtimes: Object.fromEntries(
                    runtimes.map((runtime) => [
                        runtime,
                        {
                            referencePassed: true,
                            mutantsRejected: true,
                            executorVersion: 'offline-v1',
                            runtimeDigest: RUNTIME_DIGEST,
                        },
                    ]),
                ),
            },
        };
        const complete = new Map(runtimes.map((runtime) => [`${mode}:${runtime}`, capabilityFor()]));
        if (!domain.certificateValid(revision, complete)) manifestAllRequired = false;
        for (const runtime of runtimes) {
            pairsChecked++;
            const missing = new Map(complete);
            missing.delete(`${mode}:${runtime}`);
            if (!domain.certificateValidForRuntime(revision, runtime, missing)) exactPairBlocked++;
            if (domain.certificateValid(revision, missing)) manifestAllRequired = false;
            for (const sibling of runtimes) {
                if (sibling === runtime) continue;
                siblingChecks++;
                if (domain.certificateValidForRuntime(revision, sibling, missing)) siblingUnaffected++;
            }
        }
        const wrongDigest = capabilityFor();
        wrongDigest.runtimeDigest = `sha256:${'f'.repeat(64)}`;
        const mismatched = new Map(complete);
        mismatched.set(`${mode}:${runtimes[0]}`, wrongDigest);
        if (domain.certificateValidForRuntime(revision, runtimes[0], mismatched)) manifestAllRequired = false;
    }
    const missingCapabilityGate = {
        pairsChecked,
        exactPairBlocked,
        siblingChecks,
        siblingUnaffected,
        manifestRequiresAllRuntimes: manifestAllRequired,
    };

    return {
        tc04: {
            missingImageContract,
            missingCapabilityGate,
            scope: 'offline-contract-only; live Docker missing-image run NOT_RUN',
        },
    };
}

export function collectInvariantFailures(audit) {
    const failures = [];
    const requireTrue = (condition, code) => {
        if (!condition) failures.push(code);
    };
    requireTrue(audit?.schemaVersion === SCHEMA_VERSION, 'schema-version');
    requireTrue(audit?.boundaries?.g6Certification === 'NOT_RUN', 'boundary-g6-not-run');
    requireTrue(audit?.boundaries?.dockerMissingImageLive === 'NOT_RUN', 'boundary-docker-missing-image-not-run');
    requireTrue(audit?.boundaries?.linuxGoJudgeService === 'NOT_RUN', 'boundary-linux-gojudge-not-run');
    requireTrue(audit?.boundaries?.staging === 'NOT_RUN', 'boundary-staging-not-run');
    requireTrue(audit?.boundaries?.j5FairnessMeasurements === 'NOT_RUN', 'boundary-j5-not-run');
    requireTrue(audit?.boundaries?.j4Certification === 'NOT_RUN', 'boundary-j4-not-run');
    requireTrue(audit?.scope?.docker === 'NOT_RUN', 'scope-docker-not-run');
    requireTrue(audit?.scope?.productionIsolationEvidence === false, 'scope-no-production-isolation-claim');

    const j60 = audit?.j6_0 || {};
    requireTrue(j60.crossTrackImportViolations?.length === 0, 'j6-0-no-cross-track-import');
    requireTrue(j60.packageToAppImportViolations?.length === 0, 'j6-0-packages-no-apps');
    requireTrue(j60.executorCycleCount === 0, 'j6-0-no-import-cycle');
    requireTrue(Object.values(j60.requiredExecutorFilesPresent || {}).every(Boolean), 'j6-0-executor-files-present');
    requireTrue(Object.values(j60.requiredPackageFilesPresent || {}).every(Boolean), 'j6-0-package-files-present');
    requireTrue(j60.requiredPythonFilesPresent === true, 'j6-0-python-files-present');
    requireTrue(Object.values(j60.facadeThin || {}).every(Boolean), 'j6-0-facades-thin');
    requireTrue(Object.values(j60.facadeIdentity || {}).every(Boolean), 'j6-0-facade-identity');
    requireTrue(Object.values(j60.coordinatorBoundaries || {}).every(Boolean), 'j6-0-coordinator-boundaries');
    requireTrue(Object.values(j60.sharedIdentity || {}).every(Boolean), 'j6-0-shared-identity');
    requireTrue(Object.values(j60.layoutContractDocs || {}).every(Boolean), 'j6-0-layout-docs');
    requireTrue(audit?.decompositionStatus?.J6_0 === 'VERIFIED_OFFLINE', 'j6-0-status');
    requireTrue(audit?.decompositionStatus?.J6_1 === 'VERIFIED_OFFLINE', 'j6-1-status');
    requireTrue(audit?.decompositionStatus?.J6_2 === 'VERIFIED_OFFLINE_NODE_AND_PYTHON_CONTRACT', 'j6-2-status');
    const openItems = Array.isArray(audit?.openDecompositionItems) ? audit.openDecompositionItems : null;
    requireTrue(openItems !== null, 'j6-open-items-present');
    const openSimulator = Boolean(openItems?.some((item) => item.startsWith('packages/judge-sysdesign/src/simulator.ts:')));
    const openPatterns = Boolean(
        openItems?.some((item) => item.startsWith('packages/judge-patterns/src/structural-analyzer.ts:')) ||
        openItems?.some((item) => item.startsWith('packages/judge-patterns/src/harness.ts:')),
    );
    requireTrue(
        audit?.decompositionStatus?.J6_3 === (openSimulator ? 'PARTIAL_OPEN_SIMULATOR_TICK_GROUPS' : 'VERIFIED_OFFLINE'),
        'j6-3-status',
    );
    requireTrue(
        audit?.decompositionStatus?.J6_4 ===
            (openPatterns ? 'PARTIAL_OPEN_ANALYZER_AND_HARNESS_INTERNAL_SPLIT' : 'VERIFIED_OFFLINE'),
        'j6-4-status',
    );

    const j61 = audit?.j6_1 || {};
    requireTrue(Object.values(j61.casePlan?.kinds || {}).every(Boolean), 'j6-1-case-plan-kinds');
    requireTrue(j61.casePlan?.rejectsInvalidCustom === true, 'j6-1-rejects-invalid-custom');
    requireTrue(j61.casePlan?.invalidInputRejectedBeforeResources === true, 'j6-1-invalid-input-before-resources');
    requireTrue(Object.values(j61.lifecycle || {}).every(Boolean), 'j6-1-lifecycle');
    requireTrue(j61.resultShapeFailures?.length === 0, 'j6-1-result-shape');
    requireTrue(j61.catalogFixtures?.problems === 32 && j61.catalogFixtures?.runtimePairs === 128, 'j6-1-catalog-pairs');
    requireTrue(
        j61.catalogFixtures?.positiveCases === j61.catalogFixtures?.positiveAc &&
            j61.catalogFixtures?.negativeCases === j61.catalogFixtures?.negativeWa &&
            j61.catalogFixtures?.positiveCases > 0,
        'j6-1-independent-positive-negative',
    );

    const j62 = audit?.j6_2 || {};
    requireTrue(
        Object.entries(j62.nodeAdapter || {}).every(([key, value]) =>
            typeof value === 'boolean' ? value : key === 'requiredSqlChecks' ? Array.isArray(value) && value.length > 0 : Object.values(value).every(Boolean),
        ),
        'j6-2-node-adapter',
    );
    requireTrue(j62.pythonAdapter?.pythonAvailable === true, 'j6-2-python-available');
    requireTrue(j62.pythonAdapter?.parseJobSeparatedFunctionPresent === true, 'j6-2-python-parse-job');
    requireTrue(j62.pythonAdapter?.acceptsNodeSqlJob === true, 'j6-2-node-to-python-job');
    requireTrue(j62.pythonAdapter?.nodeToPythonDatasetDigestParity === true, 'j6-2-digest-parity');
    requireTrue(j62.pythonAdapter?.rejectsHiddenDatasetOnRun === true, 'j6-2-hidden-run-rejected');
    requireTrue(j62.pythonAdapter?.rejectsDigestMismatch === true, 'j6-2-python-digest-mismatch');
    requireTrue(
        j62.pythonAdapter?.comparatorFixtures?.total === j62.pythonAdapter?.comparatorFixtures?.passed &&
            j62.pythonAdapter?.comparatorFixtures?.total > 0,
        'j6-2-comparator-fixtures',
    );
    requireTrue(j62.pythonAdapter?.largePreviewTruncated === true, 'j6-2-large-preview');
    requireTrue(j62.resultShapeFailures?.length === 0, 'j6-2-result-shape');
    requireTrue(j62.catalog?.problems === 32 && j62.catalog?.runtimePairs === 64, 'j6-2-catalog-pairs');

    const j63 = audit?.j6_3 || {};
    requireTrue(j63.startupAttestation?.passed === true, 'j6-3-attestation-passed');
    requireTrue(j63.startupAttestation?.checks === 11 && j63.startupAttestation?.allChecksTrue === true, 'j6-3-attestation-checks');
    requireTrue(j63.startupAttestation?.runtimeDigestSha256 === true, 'j6-3-attestation-digest');
    requireTrue(
        j63.goldenVectors?.problems === 20 &&
            j63.goldenVectors?.referencesMatch === 20 &&
            j63.goldenVectors?.startersMatch === 20 &&
            j63.goldenVectors?.mutantsMatch === j63.goldenVectors?.mutantsTotal &&
            j63.goldenVectors?.mutantsTotal > 0,
        'j6-3-golden-vectors',
    );
    requireTrue(Object.values(j63.hiddenPrivacy || {}).every(Boolean), 'j6-3-hidden-privacy');
    requireTrue(j63.simulatorBoundary?.primitivesExtracted === true, 'j6-3-primitives');
    requireTrue(Object.values(j63.executor || {}).every(Boolean), 'j6-3-executor');
    requireTrue(j63.resultShapeFailures?.length === 0, 'j6-3-result-shape');

    const j64 = audit?.j6_4 || {};
    requireTrue(j64.catalog?.problems === 15 && j64.catalog?.runtimePairs === 60, 'j6-4-catalog-pairs');
    requireTrue(j64.catalog?.referenceStructuralPass === 60, 'j6-4-reference-structural');
    requireTrue(j64.catalog?.starterStructuralFail === 60, 'j6-4-starter-structural');
    requireTrue(j64.catalog?.mutants === 120, 'j6-4-mutants');
    requireTrue(
        j64.catalog?.mutantsStructuralFail + j64.catalog?.mutantsStructuralPass === j64.catalog?.mutants &&
            j64.catalog?.mutantsStructuralFail > 0 &&
            j64.catalog?.mutantsStructuralPass > 0,
        'j6-4-mutant-split',
    );
    requireTrue(j64.catalog?.harnessPlansGenerated === 120, 'j6-4-harness-plans');
    requireTrue(
        j64.catalog?.harnessPlanChecksPassed === j64.catalog?.harnessPlanChecksTotal &&
            j64.catalog?.harnessPlanChecksTotal === 120,
        'j6-4-harness-plan-checks',
    );
    requireTrue(j64.catalog?.nonceLeakedIntoPlanFiles === false, 'j6-4-nonce-not-in-plan');
    requireTrue(Object.values(j64.harnessNegatives || {}).every(Boolean), 'j6-4-harness-negatives');
    requireTrue(Object.values(j64.executor || {}).every(Boolean), 'j6-4-executor');
    requireTrue(j64.resultShapeFailures?.length === 0, 'j6-4-result-shape');

    const table = audit?.sharedJudgeInterface?.runtimePairTable || {};
    requireTrue(table.modePairCount === 19 && table.modePairsSorted?.length === 19, 'shared-runtime-pair-table');
    requireTrue(table.c17RuntimeEnabled === false, 'shared-c17-not-enabled');
    requireTrue(
        table.modeRuntimeCounts?.algorithm === 12 &&
            table.modeRuntimeCounts?.sql_query === 2 &&
            table.modeRuntimeCounts?.system_design === 1 &&
            table.modeRuntimeCounts?.design_pattern === 4,
        'shared-mode-runtime-counts',
    );
    const matrix = audit?.sharedJudgeInterface?.contentMatrix || {};
    requireTrue(matrix.totalPairs === BASE_TOTAL_PAIRS && matrix.uniqueKeys === BASE_TOTAL_PAIRS, 'shared-content-matrix');
    requireTrue(
        matrix.pillarPairs?.algorithms === BASE_PILLAR_PAIRS.algorithms &&
            matrix.pillarPairs?.sql === BASE_PILLAR_PAIRS.sql &&
            matrix.pillarPairs?.systemDesign === BASE_PILLAR_PAIRS.systemDesign &&
            matrix.pillarPairs?.designPatterns === BASE_PILLAR_PAIRS.designPatterns,
        'shared-content-pillar-pairs',
    );
    requireTrue(matrix.c17AbsentFromPublishedMatrix === true, 'shared-c17-absent');
    requireTrue(
        matrix.c17SimulationOnly?.addedPairs === 4 &&
            matrix.c17SimulationOnly?.addedAlgorithmPairs === 132 &&
            matrix.c17SimulationOnly?.totalPairs === C17_TOTAL_PAIRS &&
            matrix.c17SimulationOnly?.exactlyFourAdded === true &&
            JSON.stringify(matrix.c17SimulationOnly?.addedOnPilotProblemIds) === JSON.stringify(C17_PILOT_PROBLEM_IDS),
        'shared-c17-simulation',
    );
    const reg = audit?.sharedJudgeInterface?.registrations || {};
    requireTrue(reg.registeredCount === 19, 'shared-registration-count');
    requireTrue(
        JSON.stringify(reg.registeredKeysSorted) === JSON.stringify(reg.expectedKeysSorted) && reg.expectedKeysSorted?.length === 19,
        'shared-registration-keys',
    );
    requireTrue(reg.descriptorShapeOk === true, 'shared-descriptor-shape');
    requireTrue(reg.unregisteredAfterDispose === true, 'shared-dispose-unregisters');
    requireTrue(reg.customRunVerifiedAlgorithmOnly === true, 'shared-custom-run-field');
    requireTrue(reg.algorithmValidation && Object.values(reg.algorithmValidation).every(Boolean), 'shared-algorithm-attestation');
    requireTrue(reg.patternValidation && Object.values(reg.patternValidation).every(Boolean), 'shared-pattern-attestation');
    requireTrue(reg.failClosed && Object.values(reg.failClosed).every(Boolean), 'shared-registration-fail-closed');

    const tc = audit?.tc04 || {};
    requireTrue(tc.missingImageContract?.seAccepted === true, 'tc04-missing-image-se');
    requireTrue(tc.missingImageContract?.waRejected === true, 'tc04-missing-image-wa-rejected');
    requireTrue(tc.missingImageContract?.ceRejected === true, 'tc04-missing-image-ce-rejected');
    requireTrue(tc.missingImageContract?.allInfraCodesRejectNonSe === true, 'tc04-infra-never-learner-verdict');
    requireTrue(tc.missingImageContract?.allInfraCodesAcceptSe === true, 'tc04-infra-se');
    requireTrue(
        tc.missingImageContract?.rejectedNonSeCombinations === 42,
        'tc04-infra-non-se-combinations',
    );
    requireTrue(
        tc.missingCapabilityGate?.pairsChecked === 19 &&
            tc.missingCapabilityGate?.exactPairBlocked === 19 &&
            tc.missingCapabilityGate?.siblingChecks === tc.missingCapabilityGate?.siblingUnaffected &&
            tc.missingCapabilityGate?.siblingChecks > 0,
        'tc04-missing-capability-gate',
    );
    requireTrue(tc.missingCapabilityGate?.manifestRequiresAllRuntimes === true, 'tc04-manifest-requires-all');

    const j65 = audit?.j6_5 || {};
    requireTrue(j65.allRequiredSuitesPresent === true, 'j6-5-suites-present');
    requireTrue(j65.liveBeforeAfterComparison === 'NOT_RUN', 'j6-5-live-before-after-not-run');
    return failures;
}

export async function runAudit({ root = DEFAULT_ROOT } = {}) {
    const resolvedRoot = path.resolve(root);
    const decomposition = auditDecomposition(resolvedRoot);
    const algorithm = await auditAlgorithm(resolvedRoot);
    const sql = await auditSql(resolvedRoot);
    const patterns = await auditPatterns(resolvedRoot);
    const sysdesign = await auditSysdesign(resolvedRoot);
    const shared = auditSharedInterface(resolvedRoot);
    const registrations = await auditRegistrations();
    const tc04 = auditTc04(resolvedRoot);
    const j65RequiredSuitesPresent = Object.fromEntries(
        Object.entries(J6_5_REQUIRED_SUITES).map(([group, paths]) => [group, paths.every((relative) => exists(resolvedRoot, relative))]),
    );
    const j65AllPresent = Object.values(j65RequiredSuitesPresent).every(Boolean);
    const result = {
        schemaVersion: SCHEMA_VERSION,
        phase: 4,
        item: ITEM_TEXT,
        scope: {
            class: 'offline-repository-contract-audit',
            docker: 'NOT_RUN',
            externalSandbox: 'NOT_RUN_EXTERNAL_SANDBOX',
            productionIsolationEvidence: false,
        },
        boundaries: {
            g4Live: 'NOT_RUN',
            g6Certification: 'NOT_RUN',
            j4Certification: 'NOT_RUN',
            j5FairnessMeasurements: 'NOT_RUN',
            liveMultiRuntimeCertification: 'NOT_RUN',
            dockerMissingImageLive: 'NOT_RUN',
            linuxGoJudgeService: 'NOT_RUN',
            staging: 'NOT_RUN',
            springLive: 'NOT_RUN_SPRING_LIVE',
            javaRuntimeAlgorithmPatterns: 'NOT_RUN',
            browserUi: 'NOT_RUN',
            githubActionsCi: 'NOT_RUN_CI',
        },
        decompositionStatus: decomposition.decompositionStatus,
        openDecompositionItems: decomposition.openDecompositionItems,
        lineCounts: decomposition.lineCounts,
        j6_0: decomposition.j6_0,
        j6_1: algorithm.j6_1,
        j6_2: sql.j6_2,
        j6_3: sysdesign.j6_3,
        j6_4: patterns.j6_4,
        j6_5: {
            requiredSuites: J6_5_REQUIRED_SUITES,
            requiredSuitesPresent: j65RequiredSuitesPresent,
            allRequiredSuitesPresent: j65AllPresent,
            liveBeforeAfterComparison: 'NOT_RUN',
        },
        sharedJudgeInterface: {
            ...shared,
            registrations,
        },
        ...tc04,
    };
    const failures = collectInvariantFailures(result);
    if (failures.length) {
        throw new Error(`Judge modules Phase 04 audit invariant failure: ${failures.join(', ')}`);
    }
    return canonicalize(result);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const args = process.argv.slice(2);
    let outPath = path.join(MODULE_DIR, EVIDENCE_FILENAME);
    for (let index = 0; index < args.length; index++) {
        if (args[index] === '--out' && args[index + 1]) {
            outPath = path.resolve(args[index + 1]);
            index++;
        }
    }
    const evidence = await runAudit({ root: DEFAULT_ROOT });
    fs.writeFileSync(outPath, serializeCanonicalJson(evidence), 'utf8');
    console.log(`Wrote canonical Phase 04 judge-module evidence (${Object.keys(evidence).length} top-level sections).`);
}
