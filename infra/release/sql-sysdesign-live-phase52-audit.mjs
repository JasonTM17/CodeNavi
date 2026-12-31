#!/usr/bin/env node
/**
 * Phase 52 / Phase 04 live parity audit:
 * - SQL: 32 curriculum problems x 2 dialects = 64 pairs on real local
 *   PostgreSQL 17 + MySQL 8.4 containers (pinned local images, own
 *   `codenavi-tc52live-` names, loopback ephemeral ports never 8888).
 *   Reference solutions must be AC on every dataset and every published
 *   mutant must be rejected with WA (RESULT_MISMATCH); certification uses the
 *   same gate as TC-63. A real execute_job cross-check runs on 01-paid-orders
 *   for both dialects.
 * - System Design: all 20 published problems reference/starter/mutants/
 *   reference-run-purpose are simulated on Node and compared with
 *   tests/sysdesign/golden-vectors.json; the Go simulator also runs all 20
 *   problems inside a local `codenavi-sandbox` Linux container (network none,
 *   read-only, cap-drop ALL) and its decisions must match Node 20/20.
 *
 * Import-safe: importing this module spawns nothing and writes nothing.
 * CLI: node infra/release/sql-sysdesign-live-phase52-audit.mjs [--out <file>]
 *   writes canonical LF JSON evidence.
 *
 * Scope: local Docker Desktop Windows loopback containers only, not the
 * production Linux go-judge service or production isolation.
 * Canonical evidence contains no host paths, passwords, tokens, container IDs,
 * random ports, timestamps or wall-clock timings.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'sql-sysdesign-live-phase52-evidence-v1.json';
export const SCHEMA_VERSION = 'sql-sysdesign-live-phase52-evidence-v1';
export const CONTAINER_PREFIX = 'codenavi-tc52live-';
export const RUN_LABEL = 'codenavi.tc52live.run';
export const ROLE_LABEL = 'codenavi.tc52live.role';
export const SCOPE = 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_SYSDESIGN_GO_CONTAINER_AND_NODE';
/**
 * Read pinned PostgreSQL and MySQL manifest digests from infra/docker/images.lock.json (SSOT).
 * Note: infra/release/sql-sysdesign-live-phase52-evidence-v1.json is an immutable historical
 * capture recorded against earlier local digests; regenerate it only via a live Docker run.
 */
export function readLockedDatabaseDigests(root = DEFAULT_ROOT) {
    const lockPath = path.join(root, 'infra', 'docker', 'images.lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const extract = (key) => {
        const ref = lock?.images?.[key];
        const match = typeof ref === 'string' ? /@(sha256:[a-f0-9]{64})$/.exec(ref) : null;
        if (!match) throw new Error(`Missing valid @sha256 digest for ${key} in infra/docker/images.lock.json`);
        return match[1];
    };
    return {
        postgresql: extract('CODENAVI_POSTGRES_IMAGE'),
        mysql: extract('CODENAVI_MYSQL_IMAGE'),
    };
}

const LOCKED_DB_DIGESTS = readLockedDatabaseDigests();
export const PINNED_POSTGRES_DIGEST = LOCKED_DB_DIGESTS.postgresql;
export const PINNED_MYSQL_DIGEST = LOCKED_DB_DIGESTS.mysql;
export const NOT_RUN = 'NOT_RUN';
export const NOT_RUN_EXTERNAL_SANDBOX = 'NOT_RUN_EXTERNAL_SANDBOX';
export const NOT_RUN_SPRING_LIVE = 'NOT_RUN_SPRING_LIVE';
export const NOT_RUN_CI = 'NOT_RUN_CI';
export const NOT_RUN_HUMAN_STUDY = 'NOT_RUN_HUMAN_STUDY';

const secrets = new Set();
const DIALECTS = Object.freeze(['postgresql', 'mysql']);

export function sanitize(value) {
    let text = String(value ?? '');
    for (const secret of secrets) {
        if (secret) text = text.split(secret).join('[redacted]');
    }
    return text;
}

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

/** Same certification gate as tests/sql/test_tc63_sql_curriculum_dual_dialect.py. */
export function evaluatePairCertification(oracleVerdicts, mutantVerdicts, mutantExpectedVerdict = 'WA') {
    const oracle = Array.isArray(oracleVerdicts) ? [...oracleVerdicts] : [];
    const mutants = Array.isArray(mutantVerdicts) ? [...mutantVerdicts] : [];
    const oracleOk = oracle.length > 0 && oracle.every((v) => v === 'AC');
    const counts = {};
    for (const verdict of mutants) counts[verdict] = (counts[verdict] || 0) + 1;
    const sortedCounts = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
    let certified = false;
    let blockReason = null;
    let rejectionNote = null;
    if (mutants.includes('AC')) {
        blockReason = 'WRONG_VARIANT_PASSED';
    } else if (!oracleOk) {
        blockReason = 'ORACLE_NOT_ACCEPTED';
    } else if (!mutants.includes(mutantExpectedVerdict)) {
        blockReason = 'NO_EXPECTED_MUTANT_REJECTION';
        rejectionNote = mutants.length === 0
            ? 'No mutant verdicts recorded; at least one mutant rejected with WA is required.'
            : `All ${mutants.length} mutant(s) were rejected without verdict ${mutantExpectedVerdict} (distribution ${JSON.stringify(sortedCounts)}).`;
    } else {
        certified = true;
    }
    return {
        certified,
        blockReason,
        oracleOk,
        oracleCount: oracle.length,
        oracleVerdictCounts: Object.fromEntries(
            Object.entries(oracle.reduce((acc, v) => { acc[v] = (acc[v] || 0) + 1; return acc; }, {}))
                .sort(([a], [b]) => a.localeCompare(b)),
        ),
        mutantsRun: mutants.length,
        mutantVerdictCounts: sortedCounts,
        mutantExpectedVerdict,
        rejectionNote,
    };
}

/**
 * Structural and semantic integrity check for canonical Phase 52 evidence.
 * Throws on any missing/tampered pair, verdict, golden flag, count or cleanup
 * invariant. Used by the live audit and by negative tamper tests.
 */
export function validateParityEvidence(evidence) {
    const fail = (message) => { throw new Error(`INVALID_PHASE52_EVIDENCE: ${message}`); };
    if (!evidence || typeof evidence !== 'object') fail('evidence object missing');
    if (evidence.schemaVersion !== SCHEMA_VERSION) fail('schemaVersion mismatch');
    if (evidence.phase !== 52) fail('phase mismatch');
    if (evidence.scope !== SCOPE) fail('scope mismatch');

    const sql = evidence.sql;
    if (!sql || !Array.isArray(sql.pairs)) fail('sql.pairs missing');
    if (sql.problemsTotal !== 32) fail('sql.problemsTotal must be 32');
    if (sql.pairsTotal !== 64) fail('sql.pairsTotal must be 64');
    if (sql.pairs.length !== 64) fail(`sql.pairs length ${sql.pairs.length} != 64`);
    if (sql.pairsExecuted !== 64) fail('sql.pairsExecuted must be 64');
    if (sql.pairKeysUnique !== 64) fail('sql.pairKeysUnique must be 64');
    const pairsByKey = new Map();
    const perDialect = { postgresql: 0, mysql: 0 };
    for (const pair of sql.pairs) {
        if (!pair || typeof pair.pairKey !== 'string') fail('pair without pairKey');
        if (pairsByKey.has(pair.pairKey)) fail(`duplicate pairKey ${pair.pairKey}`);
        pairsByKey.set(pair.pairKey, pair);
        if (!DIALECTS.includes(pair.dialect)) fail(`invalid dialect on ${pair.pairKey}`);
        perDialect[pair.dialect] += 1;
        if (pair.pairKey !== `${pair.levelId}:${pair.dialect}`) fail(`pairKey mismatch ${pair.pairKey}`);
        const oracleVerdicts = pair.oracle && pair.oracle.verdicts;
        const mutantVerdicts = pair.mutants && pair.mutants.verdicts;
        if (!Array.isArray(oracleVerdicts) || oracleVerdicts.length === 0) fail(`missing oracle verdicts ${pair.pairKey}`);
        if (!Array.isArray(mutantVerdicts) || mutantVerdicts.length === 0) fail(`missing mutant verdicts ${pair.pairKey}`);
        if (pair.fixtureIsolationVerified !== true) fail(`fixture isolation failed ${pair.pairKey}`);
        if (pair.oracle.datasetsRun !== pair.oracle.datasetsTotal || pair.oracle.datasetsRun !== oracleVerdicts.length) fail(`oracle dataset count incomplete ${pair.pairKey}`);
        if (pair.oracle.reasonCodes.length !== oracleVerdicts.length) fail(`oracle reason code count ${pair.pairKey}`);
        if (!Array.isArray(pair.oracle.comparisonReasonCodes) || pair.oracle.comparisonReasonCodes.length !== oracleVerdicts.length) fail(`oracle comparison reason code count ${pair.pairKey}`);
        for (let i = 0; i < oracleVerdicts.length; i += 1) {
            if (oracleVerdicts[i] === 'AC' && pair.oracle.reasonCodes[i] !== 'ACCEPTED') fail(`oracle AC reason ${pair.pairKey}`);
            if (oracleVerdicts[i] === 'AC' && pair.oracle.comparisonReasonCodes[i] !== 'ACCEPTED') fail(`oracle AC comparison reason ${pair.pairKey}`);
        }
        if (pair.mutants.run !== pair.mutants.total || pair.mutants.run !== mutantVerdicts.length) fail(`mutant run count incomplete ${pair.pairKey}`);
        if (pair.mutants.reasonCodes.length !== mutantVerdicts.length) fail(`mutant reason code count ${pair.pairKey}`);
        if (pair.mutants.waCount !== mutantVerdicts.filter((v) => v === 'WA').length) fail(`mutant waCount ${pair.pairKey}`);
        if (pair.mutants.acPassedCount !== mutantVerdicts.filter((v) => v === 'AC').length) fail(`mutant acPassedCount ${pair.pairKey}`);
        if (pair.mutants.otherCount !== mutantVerdicts.filter((v) => v !== 'WA' && v !== 'AC').length) fail(`mutant otherCount ${pair.pairKey}`);
        for (let i = 0; i < mutantVerdicts.length; i += 1) {
            const verdict = mutantVerdicts[i];
            const reason = pair.mutants.reasonCodes[i];
            if (verdict === 'WA' && reason !== 'RESULT_MISMATCH') fail(`mutant WA reason ${pair.pairKey}`);
            if (verdict === 'AC' && reason !== 'ACCEPTED') fail(`mutant AC reason ${pair.pairKey}`);
        }
        const gate = evaluatePairCertification(oracleVerdicts, mutantVerdicts);
        if (pair.certification.certified !== gate.certified) fail(`pair certification disagrees with gate ${pair.pairKey}`);
        if (pair.certification.blockReason !== gate.blockReason) fail(`pair blockReason disagrees with gate ${pair.pairKey}`);
        if (gate.certified) {
            if (!oracleVerdicts.every((v) => v === 'AC')) fail(`certified pair has non-AC oracle ${pair.pairKey}`);
            if (mutantVerdicts.includes('AC')) fail(`certified pair leaked mutant AC ${pair.pairKey}`);
            if (!mutantVerdicts.includes('WA')) fail(`certified pair without mutant WA ${pair.pairKey}`);
        }
    }
    if (perDialect.postgresql !== 32 || perDialect.mysql !== 32) fail('dialect pair counts must be 32/32');
    const certifiedCount = sql.pairs.filter((pair) => pair.certification.certified === true).length;
    const oracleACCount = sql.pairs.filter((pair) => pair.oracle.allAccepted === true).length;
    const mutantWACount = sql.pairs.filter((pair) => pair.mutants.run > 0 && pair.mutants.waCount === pair.mutants.run && pair.mutants.acPassedCount === 0).length;
    const mutantRejectedNoAC = sql.pairs.filter((pair) => pair.mutants.run > 0 && pair.mutants.acPassedCount === 0).length;
    if (sql.pairsCertified !== certifiedCount) fail(`sql.pairsCertified ${sql.pairsCertified} != ${certifiedCount}`);
    if (sql.oracleAC !== oracleACCount) fail(`sql.oracleAC ${sql.oracleAC} != ${oracleACCount}`);
    if (sql.mutantWA !== mutantWACount) fail(`sql.mutantWA ${sql.mutantWA} != ${mutantWACount}`);
    if (sql.mutantRejectedNoAC !== mutantRejectedNoAC) fail(`sql.mutantRejectedNoAC ${sql.mutantRejectedNoAC} != ${mutantRejectedNoAC}`);
    const expectedUncertified = sql.pairs.filter((pair) => pair.certification.certified !== true).map((pair) => pair.pairKey).sort();
    if (!Array.isArray(sql.uncertifiedPairs)) fail('sql.uncertifiedPairs missing');
    const actualUncertified = sql.uncertifiedPairs.map((entry) => entry.pairKey).sort();
    if (!isDeepStrictEqual(actualUncertified, expectedUncertified)) fail('uncertifiedPairs list does not match pair results');
    for (const entry of sql.uncertifiedPairs) {
        const pair = pairsByKey.get(entry.pairKey);
        if (!pair) fail(`uncertified entry references unknown pair ${entry.pairKey}`);
        if (entry.blockReason !== pair.certification.blockReason) fail(`uncertified blockReason mismatch ${entry.pairKey}`);
        if (entry.blockReason !== 'WRONG_VARIANT_PASSED' && entry.blockReason !== 'ORACLE_NOT_ACCEPTED' && entry.blockReason !== 'NO_EXPECTED_MUTANT_REJECTION') fail(`unknown blockReason ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.oracleVerdicts, pair.oracle.verdicts)) fail(`uncertified oracle verdicts mismatch ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.oracleReasonCodes, pair.oracle.reasonCodes)) fail(`uncertified oracle reasons mismatch ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.oracleComparisonReasonCodes, pair.oracle.comparisonReasonCodes)) fail(`uncertified oracle comparison reasons mismatch ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.mutantVerdicts, pair.mutants.verdicts)) fail(`uncertified mutant verdicts mismatch ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.mutantReasonCodes, pair.mutants.reasonCodes)) fail(`uncertified mutant reasons mismatch ${entry.pairKey}`);
        if (!isDeepStrictEqual(entry.mutantDetails, pair.mutants.details)) fail(`uncertified mutant details mismatch ${entry.pairKey}`);
    }
    const expectedOracleCounts = {};
    for (const pair of sql.pairs) for (const v of pair.oracle.verdicts) expectedOracleCounts[v] = (expectedOracleCounts[v] || 0) + 1;
    if (!isDeepStrictEqual(sql.oracleVerdictCounts, expectedOracleCounts)) fail('sql.oracleVerdictCounts mismatch');
    const expectedMutantCounts = {};
    for (const pair of sql.pairs) for (const v of pair.mutants.verdicts) expectedMutantCounts[v] = (expectedMutantCounts[v] || 0) + 1;
    if (!isDeepStrictEqual(sql.mutantVerdictCounts, expectedMutantCounts)) fail('sql.mutantVerdictCounts mismatch');
    if (sql.oracleDatasetRuns !== sql.oracleDatasetsTotal) fail('sql oracle dataset runs incomplete');
    if (sql.mutantsRunTotal !== sql.mutantsTotalAvailable) fail('sql mutant runs incomplete');
    for (const dialect of DIALECTS) {
        const subset = sql.pairs.filter((pair) => pair.dialect === dialect);
        const expected = {
            pairs: subset.length,
            certified: subset.filter((pair) => pair.certification.certified === true).length,
            oracleAC: subset.filter((pair) => pair.oracle.allAccepted === true).length,
            mutantWA: subset.filter((pair) => pair.mutants.run > 0 && pair.mutants.waCount === pair.mutants.run && pair.mutants.acPassedCount === 0).length,
            mutantRejectedNoAC: subset.filter((pair) => pair.mutants.run > 0 && pair.mutants.acPassedCount === 0).length,
            oracleDatasetRuns: subset.reduce((sum, pair) => sum + pair.oracle.datasetsRun, 0),
            mutantsRun: subset.reduce((sum, pair) => sum + pair.mutants.run, 0),
        };
        if (!isDeepStrictEqual(sql.byDialect[dialect], expected)) fail(`sql.byDialect.${dialect} mismatch`);
    }
    const cross = sql.crossCheckExecuteJob;
    if (!cross || cross.problemSlug !== '01-paid-orders' || cross.purpose !== 'submit') fail('crossCheckExecuteJob missing');
    for (const dialect of DIALECTS) {
        const result = cross.results && cross.results[dialect];
        if (!result || result.verdict !== 'AC' || result.reasonCode !== 'ACCEPTED') fail(`cross-check not AC ${dialect}`);
        if (result.passed !== result.total || result.completedDatasets !== result.totalDatasets) fail(`cross-check dataset mismatch ${dialect}`);
    }
    if (cross.bothAccepted !== true) fail('crossCheckExecuteJob.bothAccepted must be true');
    if (cross.slotContainersLeftAfterRun !== 0) fail('crossCheckExecuteJob.slotContainersLeftAfterRun must be 0');

    const sd = evidence.systemDesign;
    if (!sd || !Array.isArray(sd.problems)) fail('systemDesign.problems missing');
    if (sd.problemsTotal !== 20) fail('systemDesign.problemsTotal must be 20');
    if (sd.problems.length !== 20) fail(`systemDesign.problems length ${sd.problems.length} != 20`);
    if (sd.goldenMatchedProblems !== 20) fail('systemDesign.goldenMatchedProblems must be 20');
    if (sd.referenceAC !== 20) fail('systemDesign.referenceAC must be 20');
    if (sd.starterWA !== 20) fail('systemDesign.starterWA must be 20');
    if (sd.mutantsTotal !== sd.mutantsWA || sd.mutantsTotal !== 68) fail('systemDesign mutants must be 68/68 WA');
    if (sd.allGoldenMatch !== true) fail('systemDesign.allGoldenMatch must be true');
    const slugs = new Set();
    for (const problem of sd.problems) {
        if (!problem || typeof problem.slug !== 'string') fail('system-design problem missing slug');
        if (slugs.has(problem.slug)) fail(`duplicate system-design slug ${problem.slug}`);
        slugs.add(problem.slug);
        if (problem.goldenMatches !== true) fail(`golden mismatch ${problem.slug}`);
        if (problem.goMatchesNode !== true) fail(`go/node mismatch ${problem.slug}`);
        if (!problem.reference || problem.reference.verdict !== 'AC') fail(`reference not AC ${problem.slug}`);
        if (!problem.starter || problem.starter.verdict !== 'WA') fail(`starter not WA ${problem.slug}`);
        if (!problem.referenceRunPurpose || problem.referenceRunPurpose.verdict !== 'AC') fail(`reference run not AC ${problem.slug}`);
        if (!Array.isArray(problem.mutants) || problem.mutants.length < 3) fail(`mutants missing ${problem.slug}`);
        if (!problem.mutants.every((m) => m.verdict === 'WA')) fail(`mutant not WA ${problem.slug}`);
    }
    const go = sd.goContainerParity;
    if (!go || go.problemsCompared !== 20 || go.problemsMatched !== 20) fail('goContainerParity must compare 20/20');
    if (go.mutantsCompared !== 68 || go.mutantsMatched !== 68) fail('goContainerParity mutants must match 68/68');
    if (go.referenceRunPurposeMatched !== 20) fail('goContainerParity referenceRunPurpose must match 20/20');
    if (go.containerLinux !== true || go.uname !== 'Linux' || go.containerExitCode !== 0) fail('go container environment not verified Linux/exit 0');
    if (go.allMatched !== true) fail('goContainerParity.allMatched must be true');

    const cleanup = evidence.cleanup;
    if (!cleanup) fail('cleanup missing');
    if (cleanup.ownedContainersCreated !== 3) fail('cleanup.ownedContainersCreated must be 3');
    if (cleanup.ownedContainersRemovedByExactId !== 3) fail('cleanup.ownedContainersRemovedByExactId must be 3');
    if (cleanup.leftoverOwnRunContainers !== 0) fail('leftoverOwnRunContainers must be 0');
    if (cleanup.leftoverPrefixedContainers !== 0) fail('leftoverPrefixedContainers must be 0');
    if (cleanup.createdContainerIdsWereNotPreexisting !== true) fail('createdContainerIdsWereNotPreexisting must be true');
    if (cleanup.tempWorkDirRemoved !== true) fail('tempWorkDirRemoved must be true');
    if (cleanup.newPycFiles !== 0) fail('newPycFiles must be 0');
    if (cleanup.port8888Used !== false) fail('port8888Used must be false');
    if (evidence.boundaries?.productionIsolationEvidence !== false) fail('productionIsolationEvidence must be false');
    return true;
}

/** Build a child environment with one canonical PATH key and no test/docker opt-in leakage. */
export function childEnv(root = DEFAULT_ROOT, extra = {}) {
    const env = { ...process.env };
    const pathValue = process.env.Path ?? process.env.PATH ?? process.env.path ?? '';
    for (const key of Object.keys(env)) {
        if (key.toLowerCase() === 'path') delete env[key];
    }
    env[process.platform === 'win32' ? 'Path' : 'PATH'] = pathValue;
    for (const key of [
        'NODE_TEST_CONTEXT',
        'CODENAVI_SQL_TC49_DOCKER',
        'CODENAVI_SQL_FIX_DOCKER',
        'CODENAVI_SQL_TC63_DOCKER',
        'CODENAVI_SQL_LIVE',
    ]) delete env[key];
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.PYTHONUTF8 = '1';
    env.PYTHONIOENCODING = 'utf-8';
    env.PYTHONPATH = path.join(root, 'workers', 'sql', 'src');
    for (const [key, value] of Object.entries(extra)) env[key] = value;
    return env;
}

export function resolvePythonCommand({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const candidates = [
        pythonPath,
        process.env.CODENAVI_SQL_PYTHON,
        path.join(root, 'workers', 'sql', '.venv', 'Scripts', 'python.exe'),
        path.join(root, 'workers', 'sql', '.venv', 'bin', 'python'),
        process.env.VIRTUAL_ENV ? path.join(process.env.VIRTUAL_ENV, process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python') : null,
        'python',
        'python3',
    ].filter(Boolean);
    const seen = new Set();
    for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if ((candidate.includes('/') || candidate.includes('\\')) && !fs.existsSync(candidate)) continue;
        const probe = spawnSync(candidate, ['-B', '-c', 'import psycopg, pymysql, sqlglot'], {
            cwd: root,
            env: childEnv(root),
            encoding: 'utf8',
            timeout: 20_000,
            windowsHide: true,
        });
        if (probe.status === 0) return candidate;
    }
    throw new Error('No Python interpreter with psycopg + pymysql + sqlglot found for Phase 52 SQL audit');
}

function docker(args, { timeout = 30_000, env = childEnv() } = {}) {
    const proc = spawnSync('docker', args, { encoding: 'utf8', timeout, windowsHide: true, env });
    if (proc.error) throw new Error(`docker spawn failed: ${proc.error.message}`);
    return proc;
}

function dockerChecked(args, options) {
    const proc = docker(args, options);
    if (proc.status !== 0) {
        throw new Error(`docker ${args[0]} failed (exit ${proc.status}): ${sanitize(String(proc.stderr || '').slice(-300))}`);
    }
    return String(proc.stdout || '').trim();
}

function listContainers(filterExpression = '') {
    const args = ['ps', '-aq'];
    if (filterExpression) args.push('--filter', filterExpression);
    const proc = docker(args, { timeout: 15_000 });
    if (proc.status !== 0) throw new Error(`docker ps filter failed: ${sanitize(String(proc.stderr || '').slice(-200))}`);
    return String(proc.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function allContainersMap() {
    const proc = docker(['ps', '-a', '--no-trunc', '--format', '{{.ID}}\t{{.Names}}'], { timeout: 20_000 });
    if (proc.status !== 0) throw new Error(`docker ps failed: ${sanitize(String(proc.stderr || '').slice(-200))}`);
    const mapping = new Map();
    for (const line of String(proc.stdout || '').split(/\r?\n/)) {
        if (!line.includes('\t')) continue;
        const [id, name] = line.split('\t', 2);
        mapping.set(id.trim(), name.trim());
    }
    return mapping;
}

function runningContainerIds() {
    const proc = docker(['ps', '--no-trunc', '-q'], { timeout: 20_000 });
    if (proc.status !== 0) throw new Error(`docker ps running failed: ${sanitize(String(proc.stderr || '').slice(-200))}`);
    return new Set(String(proc.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
}

function resolveImage({ repo, candidateRefs, pinnedDigest = null, label }) {
    for (const ref of candidateRefs) {
        const inspect = docker(['image', 'inspect', ref], { timeout: 15_000 });
        if (inspect.status !== 0) continue;
        let info;
        try { info = JSON.parse(inspect.stdout)[0]; } catch { continue; }
        if (!info || !/^sha256:[a-f0-9]{64}$/.test(info.Id || '')) continue;
        const digests = Array.isArray(info.RepoDigests) ? info.RepoDigests : [];
        const digestRef = pinnedDigest
            ? digests.find((entry) => typeof entry === 'string' && entry === `${repo}@${pinnedDigest}`)
            : digests.find((entry) => typeof entry === 'string' && entry.startsWith(`${repo}@sha256:`) && /@sha256:[a-f0-9]{64}$/.test(entry));
        if (!digestRef) continue;
        if (pinnedDigest && !digestRef.endsWith(`@${pinnedDigest}`)) continue;
        return {
            ref: digestRef,
            repoDigest: digestRef,
            imageId: info.Id,
            pinnedDigest,
            pinnedDigestMatched: pinnedDigest ? digestRef.endsWith(`@${pinnedDigest}`) : null,
        };
    }
    throw new Error(`BLOCKED_CAPABILITY local image missing for ${label || repo}${pinnedDigest ? ` digest ${pinnedDigest}` : ''}`);
}

function containerArgs(dialect, ref, name, runId, adminPassword) {
    const env = childEnv();
    const containerPort = dialect === 'postgresql' ? 5432 : 3306;
    const args = [
        'create', '--name', name,
        '--label', `${RUN_LABEL}=${runId}`,
        '--label', `${ROLE_LABEL}=database`,
        '--publish', `127.0.0.1::${containerPort}`,
        '--read-only', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges',
        '--pids-limit', '128',
        '--memory', String(512 * 1024 * 1024), '--memory-swap', String(512 * 1024 * 1024),
        '--cpus', '1', '--user', '999:999', '--log-driver', 'none',
        '--tmpfs', '/tmp:rw,noexec,nosuid,size=67108864,mode=1777',
    ];
    if (dialect === 'postgresql') {
        env.POSTGRES_PASSWORD = adminPassword;
        env.POSTGRES_USER = 'codenavi_bootstrap';
        env.POSTGRES_DB = 'codenavi';
        env.POSTGRES_INITDB_ARGS = '--auth-local=scram-sha-256 --auth-host=scram-sha-256';
        env.PGDATA = '/var/lib/postgresql/data';
        args.push(
            '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0700',
            '--tmpfs', '/var/run/postgresql:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755',
            '--env', 'POSTGRES_PASSWORD', '--env', 'POSTGRES_USER', '--env', 'POSTGRES_DB',
            '--env', 'POSTGRES_INITDB_ARGS', '--env', 'PGDATA',
            ref,
            'postgres', '-c', 'listen_addresses=*', '-c', 'port=5432',
            '-c', 'max_parallel_workers_per_gather=0', '-c', 'shared_buffers=64MB', '-c', 'work_mem=4MB',
            '-c', 'temp_file_limit=65536', '-c', 'max_connections=12', '-c', 'log_statement=none',
            '-c', 'log_min_error_statement=panic', '-c', 'log_min_messages=panic',
            '-c', 'log_connections=off', '-c', 'log_disconnections=off',
        );
    } else {
        env.MYSQL_ROOT_PASSWORD = adminPassword;
        env.MYSQL_DATABASE = 'codenavi';
        args.push(
            '--tmpfs', '/var/lib/mysql:rw,noexec,nosuid,size=268435456,uid=999,gid=999,mode=0750',
            '--tmpfs', '/var/run/mysqld:rw,noexec,nosuid,size=1048576,uid=999,gid=999,mode=0755',
            '--env', 'MYSQL_ROOT_PASSWORD', '--env', 'MYSQL_DATABASE',
            ref,
            'mysqld', '--port=3306', '--bind-address=0.0.0.0', '--mysqlx=0', '--skip-log-bin',
            '--local-infile=0', '--secure-file-priv=NULL', '--max-allowed-packet=16M', '--max-connections=12',
            '--innodb-buffer-pool-size=64M', '--performance-schema=OFF', '--tmp-table-size=16M',
            '--max-heap-table-size=16M', '--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_bin',
            '--default-time-zone=+00:00',
            '--sql-mode=STRICT_TRANS_TABLES,ONLY_FULL_GROUP_BY,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
            '--log-error-verbosity=1',
        );
    }
    return { args, env, containerPort };
}

function startDatabaseContainer(dialect, ref, runId, adminPassword, createdIds, preexistingIds) {
    const suffix = dialect === 'postgresql' ? 'pg' : 'my';
    const name = `${CONTAINER_PREFIX}${runId}-${suffix}`;
    if (listContainers(`name=^/${name}$`).length !== 0) throw new Error(`Container name already exists: ${name}`);
    const { args, env, containerPort } = containerArgs(dialect, ref, name, runId, adminPassword);
    const id = dockerChecked(args, { timeout: 45_000, env });
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error(`Invalid container id for ${dialect}`);
    if (preexistingIds.has(id)) throw new Error(`Container id collided with baseline for ${dialect}`);
    createdIds.push(id);
    const cleanupIfStartFails = () => docker(['rm', '--force', '--volumes', id], { timeout: 30_000 });
    try {
        dockerChecked(['start', id], { timeout: 45_000 });
        const portOut = dockerChecked(['port', id, `${containerPort}/tcp`], { timeout: 10_000 }).split(/\r?\n/)[0].trim();
        const match = /^127\.0\.0\.1:(\d+)$/.exec(portOut);
        if (!match) throw new Error(`Unexpected ${dialect} loopback port binding`);
        const port = Number(match[1]);
        if (!Number.isInteger(port) || port <= 0 || port > 65535 || port === 8888) {
            throw new Error(`Invalid ${dialect} host port binding`);
        }
        return { id, name, port, dialect };
    } catch (error) {
        cleanupIfStartFails();
        throw error;
    }
}

function toDockerPath(p) {
    return path.resolve(p).replace(/\\/g, '/');
}

function snapshotFiles(root) {
    const files = new Set();
    const skipDirs = new Set(['node_modules', '.venv', 'plans', '.git', '.cache']);
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                if (skipDirs.has(entry.name)) continue;
                if (entry.name.startsWith('.') && entry.name !== '.') continue;
                walk(path.join(dir, entry.name));
            } else if (entry.isFile()) {
                const rel = path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/');
                files.add(rel);
            }
        }
    };
    walk(root);
    return files;
}

const LIVE_SCRIPT = String.raw`
import importlib
import importlib.metadata
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
PG_PORT = int(sys.argv[2])
MY_PORT = int(sys.argv[3])
WORK_DIR = Path(sys.argv[4]).resolve()
PG_ADMIN_PASSWORD = os.environ["TC52_PG_ADMIN_PASSWORD"]
MY_ADMIN_PASSWORD = os.environ["TC52_MY_ADMIN_PASSWORD"]
PG_IMAGE = os.environ["TC52_PG_IMAGE"]
MY_IMAGE = os.environ["TC52_MY_IMAGE"]
SECRETS_USED = [PG_ADMIN_PASSWORD, MY_ADMIN_PASSWORD]

SRC = ROOT / "workers" / "sql" / "src"
sys.path.insert(0, str(SRC))

import psycopg
import pymysql
import sqlglot
from codenavi_sql.certification.integration import manifest_job
from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import ConfigurationError, JudgeError
from codenavi_sql.contracts.payload import SqlSpec
from codenavi_sql.contracts.protocol import VERDICTS
from codenavi_sql.execution.executor import execute_job
from codenavi_sql.execution.policy import validate_sql, warm_parser
from codenavi_sql.execution.slots import SlotConfig
from codenavi_sql.grading.comparator import compare

DIALECTS = ("postgresql", "mysql")
SQL_ROOT = ROOT / "content" / "problems" / "sql"
CAMPAIGN_FILE = ROOT / "content" / "game" / "campaign.json"
DDL_TABLE_RE = re.compile(
    r"\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\"\x60]?([a-zA-Z_][a-zA-Z0-9_]*)",
    re.IGNORECASE,
)


def lf_text(path: Path) -> str:
    return path.read_bytes().replace(b"\r\n", b"\n").decode("utf-8")


def load_manifests() -> list[dict]:
    entries = []
    for path in sorted(SQL_ROOT.glob("*/manifest.json")):
        manifest = json.loads(lf_text(path))
        entries.append({"slug": path.parent.name, "manifest": manifest})
    return entries


def campaign_sql_level_ids() -> dict:
    campaign = json.loads(lf_text(CAMPAIGN_FILE))
    levels = [level for level in campaign["levels"] if level.get("pillar") == "sql"]
    return {level["slug"]: level["levelId"] for level in levels}


class AuditSlot:
    """Docker-mode stand-in for codenavi_sql.execution.slots.Slot.

    The product drivers, not this audit, define the accepted slot contract:
    provision() reads port, database, admin_user, admin_password, author_role
    and candidate_role, and _connect() reads port before any socket/TCP fallback.
    Exposing only tcp_port/password therefore raised AttributeError inside
    wait_ready, which swallows it and later reports a misleading
    ENGINE_START_TIMEOUT. Mirror the real docker-backend Slot values exactly so
    the audited driver takes its supported path.
    """

    def __init__(self, dialect: str, port: int, admin_password: str):
        self.dialect = dialect
        self.tcp_port = port
        self.password = admin_password
        self.author_password = secrets.token_urlsafe(24)
        self.candidate_password = secrets.token_urlsafe(24)
        self.socket_path = Path("/nonexistent-tc52live-socket")
        self.id = "tc52live-" + dialect
        self.container_id = None
        # Same fields and values Slot.__init__ assigns for the docker backend.
        self.host = "127.0.0.1"
        self.port = None
        self.database = "codenavi"
        self.admin_user = admin_user(dialect)
        self.admin_password = admin_password
        self.author_role = "codenavi_author"
        self.candidate_role = "codenavi_candidate"
        self.preflight_ms = self.ready_ms = self.seed_ms = 0.0

    def was_oom_killed(self):
        return False

    def terminate(self):
        return None


def admin_user(dialect: str) -> str:
    return "codenavi_bootstrap" if dialect == "postgresql" else "root"


def wait_ready_admin(dialect: str, port: int, password: str) -> None:
    deadline = time.monotonic() + 75
    last = None
    while time.monotonic() < deadline:
        try:
            if dialect == "postgresql":
                conn = psycopg.connect(host="127.0.0.1", port=port, dbname="codenavi",
                                       user="codenavi_bootstrap", password=password,
                                       connect_timeout=2, autocommit=True)
            else:
                conn = pymysql.connect(host="127.0.0.1", port=port, user="root", password=password,
                                       database="codenavi", connect_timeout=2, autocommit=True)
            conn.close()
            return
        except Exception as exc:
            last = type(exc).__name__
            time.sleep(0.25)
    raise RuntimeError(dialect + " container not ready: " + str(last))


def mysql_grant_host(slot: AuditSlot) -> str:
    return "%" if slot.tcp_port is not None else "localhost"


def user_table_names(driver, slot: AuditSlot, dialect: str, cancel: threading.Event, spec: SqlSpec):
    deadline = time.monotonic() + spec.limits.prepare_ms / 1000
    conn = driver._connect(slot, admin_user(dialect), slot.password)
    with closing(conn):
        if dialect == "postgresql":
            with closing(conn.cursor()) as cur:
                cur.execute("SELECT tablename FROM pg_tables WHERE schemaname = 'exercise' ORDER BY tablename")
                tables = [row[0] for row in cur.fetchall()]
                cur.execute("SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
                non_system = int(cur.fetchone()[0])
            return tables, non_system
        with closing(conn.cursor()) as cur:
            cur.execute("SELECT table_name FROM information_schema.tables WHERE table_schema = 'codenavi' AND table_type = 'BASE TABLE' ORDER BY table_name")
            tables = [row[0] for row in cur.fetchall()]
            cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
            all_db_objects = int(cur.fetchone()[0])
        return tables, all_db_objects


def reset_and_load_dataset(slot: AuditSlot, dialect: str, spec: SqlSpec, dataset: dict, cancel: threading.Event, driver) -> int:
    if dialect == "postgresql":
        with closing(driver._connect(slot, "codenavi_bootstrap", slot.password)) as admin:
            admin.execute("DROP SCHEMA IF EXISTS exercise CASCADE")
            admin.execute("CREATE SCHEMA exercise AUTHORIZATION codenavi_author")
            admin.execute("GRANT USAGE ON SCHEMA exercise TO codenavi_candidate")
            for role in ("codenavi_author", "codenavi_candidate"):
                admin.execute("ALTER ROLE " + role + " SET statement_timeout = '" + str(int(spec.limits.query_ms)) + "ms'")
                admin.execute("ALTER ROLE " + role + " SET lock_timeout = '" + str(int(spec.limits.lock_ms)) + "ms'")
            with closing(admin.cursor()) as cur:
                cur.execute("SELECT count(*) FROM pg_tables WHERE schemaname = 'exercise'")
                clean_count = int(cur.fetchone()[0])
        if clean_count != 0:
            raise RuntimeError("PG_SCHEMA_NOT_EMPTY_AFTER_RESET")
        with closing(driver._connect(slot, "codenavi_author", slot.author_password)) as author:
            author.execute("SET search_path = exercise, pg_catalog")
            for statement in dataset["schema"] + dataset["seed"]:
                if cancel.is_set():
                    raise JudgeError("CANCELED")
                author.execute(statement, prepare=True)
        with closing(driver._connect(slot, "codenavi_bootstrap", slot.password)) as admin:
            admin.execute("GRANT SELECT ON ALL TABLES IN SCHEMA exercise TO codenavi_candidate")
            admin.execute("REVOKE ALL ON ALL SEQUENCES IN SCHEMA exercise FROM PUBLIC, codenavi_candidate")
        return clean_count
    with closing(driver._connect(slot, "root", slot.password)) as root:
        with closing(root.cursor()) as cur:
            cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 0")
            cur.execute("SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'codenavi'")
            for name, table_type in cur.fetchall():
                quoted = chr(96) + str(name).replace(chr(96), chr(96) * 2) + chr(96)
                drop_kind = "VIEW" if table_type == "VIEW" else "TABLE"
                cur.execute("DROP " + drop_kind + " IF EXISTS " + quoted)
            cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 1")
            cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'codenavi'")
            clean_count = int(cur.fetchone()[0])
    if clean_count != 0:
        raise RuntimeError("MYSQL_DB_NOT_EMPTY_AFTER_RESET")
    with closing(driver._connect(slot, "codenavi_author", slot.author_password)) as author:
        with closing(author.cursor()) as cur:
            cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 0")
            cur.execute("SET SESSION max_execution_time = %s", (spec.limits.query_ms,))
            cur.execute("SET SESSION innodb_lock_wait_timeout = 1")
            for statement in dataset["schema"] + dataset["seed"]:
                if cancel.is_set():
                    raise JudgeError("CANCELED")
                cur.execute(statement)
            cur.execute("SET SESSION FOREIGN_KEY_CHECKS = 1")
    with closing(driver._connect(slot, "root", slot.password)) as root:
        with closing(root.cursor()) as cur:
            cur.execute("GRANT SELECT ON codenavi.* TO 'codenavi_candidate'@'" + mysql_grant_host(slot) + "'")
    return clean_count


def grade_source(source: str, dataset: dict, spec: SqlSpec, driver, slot: AuditSlot, cancel: threading.Event) -> dict:
    out = {"verdict": "SE", "reasonCode": "WORKER_INTERNAL_ERROR", "comparisonReasonCode": None}
    try:
        validate_sql(source, spec.dialect, spec.tables, spec.limits)
        expected = parse_table(dataset["expected"], spec.limits, oracle=True)
        if expected.columns != spec.columns:
            raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
        actual = driver.execute(slot, spec, source, cancel)
        comparison = compare(expected, actual, spec.comparison, spec.limits)
        out["verdict"] = "AC" if comparison.equal else "WA"
        out["reasonCode"] = "ACCEPTED" if comparison.equal else "RESULT_MISMATCH"
        out["comparisonReasonCode"] = comparison.reason_code
    except JudgeError as exc:
        out["verdict"] = exc.verdict if exc.verdict in VERDICTS else "SE"
        out["reasonCode"] = exc.code
    except Exception as exc:
        out["verdict"] = "SE"
        out["reasonCode"] = "WORKER_INTERNAL_ERROR"
        out["errorClass"] = type(exc).__name__
    return out


def evaluate_pair_certification(oracle_verdicts, mutant_verdicts, mutant_expected_verdict="WA"):
    oracle = list(oracle_verdicts)
    mutants = list(mutant_verdicts)
    oracle_ok = bool(oracle) and all(v == "AC" for v in oracle)
    mutant_counts = dict(sorted(Counter(mutants).items()))
    has_passed_mutant = any(v == "AC" for v in mutants)
    has_expected_mutant = any(v == mutant_expected_verdict for v in mutants)
    if has_passed_mutant:
        certified, block_reason = False, "WRONG_VARIANT_PASSED"
    elif not oracle_ok:
        certified, block_reason = False, "ORACLE_NOT_ACCEPTED"
    elif not has_expected_mutant:
        certified, block_reason = False, "NO_EXPECTED_MUTANT_REJECTION"
    else:
        certified, block_reason = True, None
    return {
        "certified": certified,
        "blockReason": block_reason,
        "oracleOk": oracle_ok,
        "oracleCount": len(oracle),
        "oracleVerdictCounts": dict(sorted(Counter(oracle).items())),
        "mutantsRun": len(mutants),
        "mutantVerdictCounts": mutant_counts,
        "mutantExpectedVerdict": mutant_expected_verdict,
    }


def to_dataset(testcase: dict, dialect: str) -> dict:
    return {
        "id": testcase["id"],
        "visibility": "hidden" if testcase["hidden"] else "public",
        "schema": list(testcase["input"][dialect]["schema"]),
        "seed": list(testcase["input"][dialect]["seed"]),
        "expected": testcase["expected"][dialect],
    }


def run_dialect(dialect: str, port: int, admin_password: str, entries: list[dict], slug_to_level: dict) -> dict:
    cancel = threading.Event()
    slot = AuditSlot(dialect, port, admin_password)
    driver = importlib.import_module("codenavi_sql.execution.drivers." + dialect)
    provisioned = False
    runtime = None
    pairs = []
    for entry in entries:
        slug = entry["slug"]
        manifest = entry["manifest"]
        level_id = slug_to_level[slug]
        spec = SqlSpec.parse(manifest["sql"]["dialects"][dialect])
        datasets = [to_dataset(t, dialect) for t in manifest["testcases"]]
        oracle_verdicts = []
        oracle_reason_codes = []
        oracle_comparison_codes = []
        fixture_isolation_verified = True
        for dataset in datasets:
            if not provisioned:
                runtime = driver.provision(slot, spec, dataset, cancel)
                provisioned = True
                clean_count = 0
            else:
                clean_count = reset_and_load_dataset(slot, dialect, spec, dataset, cancel, driver)
            if clean_count != 0:
                fixture_isolation_verified = False
            actual_tables, non_system_tables = user_table_names(driver, slot, dialect, cancel, spec)
            expected_tables = set(DDL_TABLE_RE.findall(" ".join(dataset["schema"])))
            exact_tables = (set(actual_tables) == expected_tables) and (non_system_tables == len(actual_tables))
            fixture_isolation_verified = fixture_isolation_verified and exact_tables
            graded = grade_source(manifest["referenceSolutions"][dialect], dataset, spec, driver, slot, cancel)
            oracle_verdicts.append(graded["verdict"])
            oracle_reason_codes.append(graded["reasonCode"])
            oracle_comparison_codes.append(graded["comparisonReasonCode"])
        all_mutants = list(manifest["mutantSolutions"][dialect])
        mutant_verdicts = []
        mutant_reason_codes = []
        mutant_details = []
        for m_index, mutant_sql in enumerate(all_mutants):
            m_verdict = "AC"
            m_reason = "ACCEPTED"
            datasets_eval = 0
            failed_dataset = None
            for dataset in datasets:
                clean_count = reset_and_load_dataset(slot, dialect, spec, dataset, cancel, driver)
                if clean_count != 0:
                    fixture_isolation_verified = False
                actual_tables, non_system_tables = user_table_names(driver, slot, dialect, cancel, spec)
                expected_tables = set(DDL_TABLE_RE.findall(" ".join(dataset["schema"])))
                if not ((set(actual_tables) == expected_tables) and (non_system_tables == len(actual_tables))):
                    fixture_isolation_verified = False
                graded = grade_source(mutant_sql, dataset, spec, driver, slot, cancel)
                datasets_eval += 1
                m_verdict = graded["verdict"]
                m_reason = graded["reasonCode"]
                if m_verdict != "AC":
                    failed_dataset = dataset["id"]
                    break
            mutant_verdicts.append(m_verdict)
            mutant_reason_codes.append(m_reason)
            mutant_details.append({
                "mutantIndex": m_index,
                "verdict": m_verdict,
                "reasonCode": m_reason,
                "comparisonReasonCode": graded["comparisonReasonCode"],
                "datasetsEvaluated": datasets_eval,
                "datasetsTotal": len(datasets),
                "mismatchDatasetId": failed_dataset,
            })
        gate = evaluate_pair_certification(oracle_verdicts, mutant_verdicts)
        pairs.append({
            "pairKey": level_id + ":" + dialect,
            "levelId": level_id,
            "slug": slug,
            "dialect": dialect,
            "datasetsTotal": len(datasets),
            "oracle": {
                "verdicts": oracle_verdicts,
                "reasonCodes": oracle_reason_codes,
                "comparisonReasonCodes": oracle_comparison_codes,
                "datasetsRun": len(oracle_verdicts),
                "datasetsTotal": len(datasets),
                "allAccepted": all(v == "AC" for v in oracle_verdicts),
            },
            "mutants": {
                "verdicts": mutant_verdicts,
                "reasonCodes": mutant_reason_codes,
                "run": len(mutant_verdicts),
                "total": len(all_mutants),
                "waCount": sum(1 for v in mutant_verdicts if v == "WA"),
                "acPassedCount": sum(1 for v in mutant_verdicts if v == "AC"),
                "otherCount": sum(1 for v in mutant_verdicts if v not in ("WA", "AC")),
                "details": mutant_details,
            },
            "certification": {
                "certified": gate["certified"],
                "blockReason": gate["blockReason"],
                "gateResult": gate,
            },
            "fixtureIsolationVerified": fixture_isolation_verified,
        })
    if not runtime:
        raise RuntimeError("no datasets executed for " + dialect)
    return {
        "meta": {
            "serverVersion": runtime["serverVersion"],
            "driver": "psycopg" if dialect == "postgresql" else "PyMySQL",
            "driverVersion": runtime["driverVersion"],
        },
        "pairs": pairs,
    }


def main():
    entries = load_manifests()
    if len(entries) != 32:
        raise RuntimeError("expected 32 SQL manifests, got " + str(len(entries)))
    slug_to_level = campaign_sql_level_ids()
    if set(slug_to_level) != {entry["slug"] for entry in entries}:
        raise RuntimeError("campaign SQL slugs do not match manifests")
    warm_parser()
    wait_ready_admin("postgresql", PG_PORT, PG_ADMIN_PASSWORD)
    wait_ready_admin("mysql", MY_PORT, MY_ADMIN_PASSWORD)
    dialect_inputs = {
        "postgresql": (PG_PORT, PG_ADMIN_PASSWORD),
        "mysql": (MY_PORT, MY_ADMIN_PASSWORD),
    }
    results = {}
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="tc52-sql") as pool:
        futures = {
            dialect: pool.submit(run_dialect, dialect, dialect_inputs[dialect][0], dialect_inputs[dialect][1], entries, slug_to_level)
            for dialect in DIALECTS
        }
        for dialect in DIALECTS:
            results[dialect] = futures[dialect].result()

    config = SlotConfig(
        root=WORK_DIR / "slots",
        images={"postgresql": PG_IMAGE, "mysql": MY_IMAGE},
    )
    sample_entry = next(entry for entry in entries if entry["slug"] == "01-paid-orders")

    def run_cross_check(dialect: str):
        job = manifest_job(sample_entry["manifest"], dialect, sample_entry["manifest"]["referenceSolutions"][dialect], purpose="submit")
        res = execute_job(job, config)
        runtime = res.get("runtime") or {}
        return {
            "verdict": res["verdict"],
            "reasonCode": res["reasonCode"],
            "passed": res["passed"],
            "total": res["total"],
            "completedDatasets": res["completedDatasets"],
            "totalDatasets": res["totalDatasets"],
            "lifecycle": res["lifecycle"],
            "runtime": {
                "dialect": runtime.get("dialect"),
                "serverVersion": runtime.get("serverVersion"),
                "driverVersion": runtime.get("driverVersion"),
                "imageDigest": runtime.get("imageDigest"),
                "checkerVersion": runtime.get("checkerVersion"),
            },
        }

    def sql_slot_ids():
        proc = subprocess.run(
            ["docker", "ps", "-aq", "--filter", "label=io.codenavi.managed=sql-slot"],
            text=True, capture_output=True, timeout=15, check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError("docker ps sql-slot filter failed")
        return set(line.strip() for line in proc.stdout.splitlines() if line.strip())

    slots_before_cross = sql_slot_ids()
    cross_check = {}
    with ThreadPoolExecutor(max_workers=2, thread_name_prefix="tc52-cross") as pool:
        futures = {dialect: pool.submit(run_cross_check, dialect) for dialect in DIALECTS}
        for dialect in DIALECTS:
            cross_check[dialect] = futures[dialect].result()
    leftover_cross_slots = sql_slot_ids() - slots_before_cross
    if leftover_cross_slots:
        raise RuntimeError("cross-check slot containers remained: " + str(len(leftover_cross_slots)))

    pairs = []
    for dialect in DIALECTS:
        pairs.extend(results[dialect]["pairs"])
    output = {
        "python": {
            "pythonVersion": "%d.%d.%d" % sys.version_info[:3],
            "psycopgVersion": importlib.metadata.version("psycopg"),
            "pymysqlVersion": importlib.metadata.version("PyMySQL"),
            "sqlglotVersion": importlib.metadata.version("sqlglot"),
        },
        "dialectMeta": {dialect: results[dialect]["meta"] for dialect in DIALECTS},
        "pairs": pairs,
        "crossCheckExecuteJob": {
            "problemSlug": "01-paid-orders",
            "purpose": "submit",
            "results": cross_check,
            "bothAccepted": all(
                cross_check[d]["verdict"] == "AC" and cross_check[d]["reasonCode"] == "ACCEPTED"
                for d in DIALECTS
            ),
            "slotContainersLeftAfterRun": len(leftover_cross_slots),
        },
    }
    payload = json.dumps(output, sort_keys=True, separators=(",", ":"))
    for secret in SECRETS_USED:
        if secret and secret in payload:
            raise RuntimeError("secret leaked into audit output")
    print("TC52LIVE_JSON=" + payload)


main()
`;

function freezeResult(result, purpose, contracts) {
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
        purpose,
    };
}

function decisionOnly(frozen) {
    return JSON.parse(JSON.stringify({
        verdict: frozen.verdict,
        reasonCode: frozen.reasonCode,
        stars: frozen.stars,
        monthlyCostUsd: frozen.monthlyCostUsd,
        sloMet: frozen.sloMet,
        nodeCount: frozen.nodeCount,
        overloadedCount: frozen.overloadedCount,
        firstCrash: frozen.firstCrash,
        purpose: frozen.purpose,
    }));
}

async function runNodeSysdesignGolden(rootAbs) {
    const { simulateArchitecture } = await import(pathToFileURL(path.join(rootAbs, 'packages', 'judge-sysdesign', 'src', 'index.ts')).href);
    const require = createRequire(path.join(rootAbs, 'package.json'));
    const contracts = require(path.join(rootAbs, 'packages', 'contracts', 'index.cjs'));
    const contentRoot = path.join(rootAbs, 'content', 'problems', 'system-design');
    const slugs = fs.readdirSync(contentRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d\d-/.test(entry.name))
        .map((entry) => entry.name)
        .filter((slug) => fs.existsSync(path.join(contentRoot, slug, 'problem.json')))
        .sort();
    const goldenRaw = fs.readFileSync(path.join(rootAbs, 'tests', 'sysdesign', 'golden-vectors.json'), 'utf8').replace(/\r\n/g, '\n');
    const vectors = JSON.parse(goldenRaw).vectors;
    if (slugs.length !== 20) throw new Error(`Expected 20 published system-design problems, found ${slugs.length}`);
    if (!Array.isArray(vectors) || vectors.length !== slugs.length) throw new Error('Golden vector count does not match published problems');
    const vectorBySlug = new Map(vectors.map((vector) => [vector.slug, vector]));
    const problems = [];
    for (const slug of slugs) {
        const problem = JSON.parse(fs.readFileSync(path.join(contentRoot, slug, 'problem.json'), 'utf8').replace(/\r\n/g, '\n'));
        const vector = vectorBySlug.get(slug);
        if (!vector) throw new Error(`Missing golden vector for ${slug}`);
        const spec = problem.systemDesign;
        const simulate = (topology, purpose) => simulateArchitecture(spec, topology, { purpose });
        const referenceResult = simulate(problem.referenceSolutions.sysdesign_sim, 'submit');
        const reference = freezeResult(referenceResult, 'submit', contracts);
        const referenceRun = freezeResult(simulate(problem.referenceSolutions.sysdesign_sim, 'run'), 'run', contracts);
        const starter = freezeResult(simulate(problem.starterCode.sysdesign_sim, 'submit'), 'submit', contracts);
        const mutants = problem.mutantSolutions.sysdesign_sim.map((topology) => freezeResult(simulate(topology, 'submit'), 'submit', contracts));
        const goldenMatches = isDeepStrictEqual(reference, vector.reference)
            && isDeepStrictEqual(referenceRun, vector.referenceRunPurpose)
            && isDeepStrictEqual(starter, vector.starter)
            && isDeepStrictEqual(mutants, vector.mutants);
        if (!goldenMatches) throw new Error(`Node simulator drifted from golden vectors for ${slug}`);
        const repeated = freezeResult(simulate(problem.referenceSolutions.sysdesign_sim, 'submit'), 'submit', contracts);
        if (!isDeepStrictEqual(repeated, reference)) throw new Error(`Node simulator is not deterministic for ${slug}`);
        problems.push({
            slug,
            reference,
            referenceRunPurpose: referenceRun,
            starter,
            mutants,
            goldenMatches,
        });
    }
    return {
        problems,
        problemsTotal: problems.length,
        goldenMatchedProblems: problems.filter((problem) => problem.goldenMatches).length,
        referenceAC: problems.filter((problem) => problem.reference.verdict === 'AC').length,
        starterWA: problems.filter((problem) => problem.starter.verdict === 'WA').length,
        mutantsTotal: problems.reduce((sum, problem) => sum + problem.mutants.length, 0),
        mutantsWA: problems.reduce((sum, problem) => sum + problem.mutants.filter((m) => m.verdict === 'WA').length, 0),
        referenceRunPurposeVerified: problems.filter((problem) => problem.referenceRunPurpose.verdict === 'AC' && problem.referenceRunPurpose.purpose === 'run').length,
        allGoldenMatch: problems.every((problem) => problem.goldenMatches),
    };
}

function buildGoSysdesignBinary(rootAbs, binsDir) {
    fs.mkdirSync(binsDir, { recursive: true });
    const outPath = path.join(binsDir, 'sysdesign.test');
    const proc = spawnSync('go', ['test', '-c', '-o', outPath, './internal/sysdesign'], {
        cwd: path.join(rootAbs, 'workers', 'go-runner'),
        env: childEnv(rootAbs, { GOOS: 'linux', GOARCH: 'amd64', CGO_ENABLED: '0', GO111MODULE: 'on' }),
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (proc.error || proc.status !== 0 || !fs.existsSync(outPath)) {
        throw new Error(`go test -c failed for internal/sysdesign (exit ${proc.status}): ${sanitize(String(proc.stderr || '').slice(-400))}`);
    }
    return outPath;
}

function runGoSysdesignContainer(rootAbs, images, runId, createdIds, workDir) {
    const binsDir = path.join(workDir, 'bins');
    const outDir = path.join(workDir, 'out-sysdesign');
    fs.mkdirSync(outDir, { recursive: true });
    buildGoSysdesignBinary(rootAbs, binsDir);
    const name = `${CONTAINER_PREFIX}${runId}-sys`;
    const createArgs = [
        'create', '--name', name,
        '--label', `${RUN_LABEL}=${runId}`,
        '--label', `${ROLE_LABEL}=sysdesign-sandbox`,
        '--cpus', '1', '--memory', '512m', '--memory-swap', '512m', '--pids-limit', '128',
        '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--read-only', '--tmpfs', '/tmp:rw,exec,nosuid,size=128m',
        '-v', `${toDockerPath(rootAbs)}:/work:ro`,
        '-v', `${toDockerPath(binsDir)}:/bins:ro`,
        '-v', `${toDockerPath(outDir)}:/out:rw`,
        '-w', '/work/workers/go-runner/internal/sysdesign',
        '-e', 'CODENAVI_P16M_SUMMARY_DIR=/out',
        '--entrypoint', '/bin/sh',
    ];
    const id = dockerChecked([
        ...createArgs, images.sandbox.ref, '-c',
        'uname -s > /out/uname.txt; exec /bins/sysdesign.test -test.v -test.run TestPhase52SysdesignAllPublishedProblemsParity',
    ], { timeout: 30_000 });
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid Go sandbox container id');
    createdIds.push(id);
    const run = spawnSync('docker', ['start', '-a', id], {
        encoding: 'utf8',
        env: childEnv(rootAbs),
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
    });
    if (run.error) throw new Error(`Go sandbox container start failed: ${sanitize(run.error.message)}`);
    let state;
    try {
        state = JSON.parse(dockerChecked(['inspect', '--format', '{{json .State}}', id], { timeout: 15_000 }));
    } catch (error) {
        throw new Error(`Go sandbox inspect failed: ${sanitize(error.message)}`);
    }
    if (state.Status !== 'exited' || state.ExitCode !== 0) {
        throw new Error(`Go sandbox test failed (status ${state.Status}, exit ${state.ExitCode}): ${sanitize(String(run.stdout || '').concat(String(run.stderr || '')).slice(-1200))}`);
    }
    const unamePath = path.join(outDir, 'uname.txt');
    const summaryPath = path.join(outDir, 'sysdesign-phase52.json');
    if (!fs.existsSync(unamePath) || !fs.existsSync(summaryPath)) throw new Error('Go sandbox did not write summary/uname output');
    const uname = fs.readFileSync(unamePath, 'utf8').replace(/\r\n/g, '\n').trim();
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8').replace(/\r\n/g, '\n'));
    return { uname, summary, exitCode: state.ExitCode };
}

function removeContainerById(id) {
    if (!/^[a-f0-9]{64}$/.test(id || '')) return false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const proc = docker(['rm', '--force', '--volumes', id], { timeout: 30_000 });
        if (proc.status === 0) return true;
    }
    return false;
}

export async function runAudit({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const rootAbs = path.resolve(root);
    const beforeFiles = snapshotFiles(rootAbs);
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `${CONTAINER_PREFIX}audit-`));
    const pgPassword = crypto.randomBytes(24).toString('base64url');
    const myPassword = crypto.randomBytes(24).toString('base64url');
    secrets.add(pgPassword);
    secrets.add(myPassword);
    const createdIds = [];
    const images = {};
    let runId = null;
    let baseline = { ids: new Set(), running: new Set() };
    let liveResult = null;
    let nodeSysdesign = null;
    let goResult = null;
    let failure = null;
    let port8888Used = false;
    let cleanupReport = {
        removed: 0,
        leftoverOwn: -1,
        leftoverPrefix: -1,
    };
    let tempWorkDirRemoved = false;

    try {
        const pythonBin = resolvePythonCommand({ root: rootAbs, pythonPath });
        images.postgresql = resolveImage({
            repo: 'postgres',
            candidateRefs: ['postgres:17-bookworm', `postgres@${PINNED_POSTGRES_DIGEST}`],
            pinnedDigest: PINNED_POSTGRES_DIGEST,
            label: 'postgresql',
        });
        images.mysql = resolveImage({
            repo: 'mysql',
            candidateRefs: ['mysql:8.4', `mysql@${PINNED_MYSQL_DIGEST}`],
            pinnedDigest: PINNED_MYSQL_DIGEST,
            label: 'mysql',
        });
        images.sandbox = resolveImage({
            repo: 'codenavi-sandbox',
            candidateRefs: ['codenavi-sandbox:latest'],
            label: 'sandbox',
        });
        baseline = { ids: new Set(allContainersMap().keys()), running: runningContainerIds() };
        runId = `${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
        const pg = startDatabaseContainer('postgresql', images.postgresql.ref, runId, pgPassword, createdIds, baseline.ids);
        if (pg.port === 8888) port8888Used = true;
        const my = startDatabaseContainer('mysql', images.mysql.ref, runId, myPassword, createdIds, baseline.ids);
        if (my.port === 8888) port8888Used = true;
        const liveScriptPath = path.join(workDir, 'tc52_live.py');
        fs.writeFileSync(liveScriptPath, LIVE_SCRIPT, 'utf8');
        const live = spawnSync(pythonBin, ['-B', liveScriptPath, rootAbs, String(pg.port), String(my.port), workDir], {
            cwd: rootAbs,
            env: childEnv(rootAbs, {
                TC52_PG_ADMIN_PASSWORD: pgPassword,
                TC52_MY_ADMIN_PASSWORD: myPassword,
                TC52_PG_IMAGE: images.postgresql.ref,
                TC52_MY_IMAGE: images.mysql.ref,
            }),
            encoding: 'utf8',
            timeout: 300_000,
            windowsHide: true,
            killSignal: 'SIGKILL',
            maxBuffer: 64 * 1024 * 1024,
        });
        if (live.error) throw new Error(`Live SQL audit process failed: ${sanitize(live.error.message)}`);
        const marker = 'TC52LIVE_JSON=';
        const line = String(live.stdout || '').split(/\r?\n/).reverse().find((entry) => entry.startsWith(marker));
        if (live.status !== 0 || !line) {
            throw new Error(`Live SQL audit failed (exit ${live.status}): ${sanitize(`${String(live.stderr || '').slice(-2500)} ${String(live.stdout || '').slice(-1000)}`)}`);
        }
        liveResult = JSON.parse(line.slice(marker.length));

        nodeSysdesign = await runNodeSysdesignGolden(rootAbs);
        goResult = runGoSysdesignContainer(rootAbs, images, runId, createdIds, workDir);
        if (goResult.uname !== 'Linux') throw new Error(`Go sandbox did not report Linux: ${goResult.uname}`);
        if (goResult.summary.schemaVersion !== 52 || goResult.summary.allGoldenMatches !== true) {
            throw new Error('Go simulator summary did not pass golden self-check');
        }
        if (!Array.isArray(goResult.summary.problems) || goResult.summary.problems.length !== nodeSysdesign.problems.length) {
            throw new Error('Go simulator problem count does not match Node problem count');
        }
        const goBySlug = new Map(goResult.summary.problems.map((problem) => [problem.slug, problem]));
        const goParity = {
            problemsCompared: 0,
            problemsMatched: 0,
            referenceMatched: 0,
            starterMatched: 0,
            mutantsCompared: 0,
            mutantsMatched: 0,
            referenceRunPurposeMatched: 0,
            perProblemMatched: {},
        };
        for (const nodeProblem of nodeSysdesign.problems) {
            const goProblem = goBySlug.get(nodeProblem.slug);
            const matchedFlags = {
                reference: false,
                referenceRunPurpose: false,
                starter: false,
                mutants: false,
            };
            if (goProblem) {
                matchedFlags.reference = isDeepStrictEqual(JSON.parse(JSON.stringify(goProblem.reference)), decisionOnly(nodeProblem.reference));
                matchedFlags.referenceRunPurpose = isDeepStrictEqual(JSON.parse(JSON.stringify(goProblem.referenceRunPurpose)), decisionOnly(nodeProblem.referenceRunPurpose));
                matchedFlags.starter = isDeepStrictEqual(JSON.parse(JSON.stringify(goProblem.starter)), decisionOnly(nodeProblem.starter));
                const goMutants = Array.isArray(goProblem.mutants) ? goProblem.mutants : [];
                const nodeMutants = nodeProblem.mutants.map(decisionOnly);
                matchedFlags.mutants = goMutants.length === nodeMutants.length
                    && goMutants.every((mutant, index) => isDeepStrictEqual(JSON.parse(JSON.stringify(mutant)), nodeMutants[index]));
                goParity.problemsCompared += 1;
                if (matchedFlags.reference) goParity.referenceMatched += 1;
                if (matchedFlags.referenceRunPurpose) goParity.referenceRunPurposeMatched += 1;
                if (matchedFlags.starter) goParity.starterMatched += 1;
                goParity.mutantsCompared += goMutants.length;
                if (matchedFlags.mutants) goParity.mutantsMatched += goMutants.length;
            }
            const allMatched = matchedFlags.reference && matchedFlags.referenceRunPurpose && matchedFlags.starter && matchedFlags.mutants;
            if (allMatched) goParity.problemsMatched += 1;
            goParity.perProblemMatched[nodeProblem.slug] = allMatched;
            if (!allMatched) throw new Error(`Go/Node system-design decision mismatch for ${nodeProblem.slug}`);
        }
        if (goParity.problemsCompared !== 20 || goParity.problemsMatched !== 20) {
            throw new Error(`Go/Node parity incomplete: ${goParity.problemsMatched}/${goParity.problemsCompared}`);
        }
        nodeSysdesign.problems = nodeSysdesign.problems.map((problem) => ({
            ...problem,
            goMatchesNode: goParity.perProblemMatched[problem.slug] === true,
        }));
    } catch (error) {
        failure = error;
    } finally {
        try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); } catch { /* verified below */ }
        tempWorkDirRemoved = !fs.existsSync(workDir);
        try {
            let removed = 0;
            for (const id of [...new Set(createdIds)]) {
                if (removeContainerById(id)) removed += 1;
            }
            if (runId) {
                for (const id of listContainers(`label=${RUN_LABEL}=${runId}`)) {
                    if (!createdIds.includes(id) && removeContainerById(id)) removed += 1;
                }
            }
            const leftoverOwn = runId ? listContainers(`label=${RUN_LABEL}=${runId}`).length : 0;
            const ownPrefix = runId ? `${CONTAINER_PREFIX}${runId}-` : `${CONTAINER_PREFIX}__never__-`;
            const leftoverPrefix = [...allContainersMap().entries()].filter(([id, name]) => name.startsWith(ownPrefix) && !baseline.ids.has(id)).length;
            cleanupReport = {
                removed,
                leftoverOwn,
                leftoverPrefix,
            };
        } catch (cleanupError) {
            cleanupReport = { ...cleanupReport, error: sanitize(cleanupError.message) };
        }
    }

    if (failure) {
        throw new Error(`${failure.message}; cleanup=${JSON.stringify(cleanupReport)}`);
    }
    if (!liveResult || !liveResult.pairs || !nodeSysdesign || !goResult) {
        throw new Error('Live audit returned incomplete evidence');
    }

    // Clean any bytecode generated during the run, then verify tree hygiene.
    const generated = [...snapshotFiles(rootAbs)].filter((file) => !beforeFiles.has(file)).sort();
    for (const rel of generated) {
        if (!rel.endsWith('.pyc')) continue;
        const abs = path.join(rootAbs, rel);
        fs.rmSync(abs, { force: true });
        let dir = path.dirname(abs);
        while (path.basename(dir) === '__pycache__') {
            try {
                if (fs.readdirSync(dir).length !== 0) break;
                fs.rmdirSync(dir);
                dir = path.dirname(dir);
            } catch { break; }
        }
    }
    const afterFiles = snapshotFiles(rootAbs);
    const newFiles = [...afterFiles].filter((file) => !beforeFiles.has(file)).sort();
    const newPycFiles = newFiles.filter((file) => file.endsWith('.pyc') || file.split('/').includes('__pycache__')).length;

    if (
        cleanupReport.leftoverOwn !== 0
        || cleanupReport.leftoverPrefix !== 0
        || cleanupReport.removed !== createdIds.length
        || createdIds.length !== 3
        || !createdIds.every((id) => !baseline.ids.has(id))
        || !tempWorkDirRemoved
        || newPycFiles !== 0
        || port8888Used
    ) {
        throw new Error(`Audit hygiene failed: cleanup=${JSON.stringify(cleanupReport)}, created=${createdIds.length}, pyc=${newPycFiles}, tempRemoved=${tempWorkDirRemoved}, port8888=${port8888Used}`);
    }

    const dialectOrder = ['postgresql', 'mysql'];
    const sqlPairs = [...liveResult.pairs].sort((a, b) => {
        const d = dialectOrder.indexOf(a.dialect) - dialectOrder.indexOf(b.dialect);
        return d !== 0 ? d : a.slug.localeCompare(b.slug);
    });
    for (const pair of sqlPairs) {
        const jsGate = evaluatePairCertification(pair.oracle.verdicts, pair.mutants.verdicts);
        if (jsGate.certified !== pair.certification.certified || jsGate.blockReason !== pair.certification.blockReason) {
            throw new Error(`Python/JS certification gate mismatch on ${pair.pairKey}`);
        }
    }
    const uncertifiedPairs = sqlPairs
        .filter((pair) => pair.certification.certified !== true)
        .map((pair) => ({
            pairKey: pair.pairKey,
            levelId: pair.levelId,
            slug: pair.slug,
            dialect: pair.dialect,
            blockReason: pair.certification.blockReason,
            oracleVerdicts: pair.oracle.verdicts,
            oracleReasonCodes: pair.oracle.reasonCodes,
            oracleComparisonReasonCodes: pair.oracle.comparisonReasonCodes,
            mutantVerdicts: pair.mutants.verdicts,
            mutantReasonCodes: pair.mutants.reasonCodes,
            mutantDetails: pair.mutants.details,
        }));
    const perDialectSummary = (dialect) => {
        const subset = sqlPairs.filter((pair) => pair.dialect === dialect);
        return {
            pairs: subset.length,
            certified: subset.filter((pair) => pair.certification.certified === true).length,
            oracleAC: subset.filter((pair) => pair.oracle.allAccepted === true).length,
            mutantWA: subset.filter((pair) => pair.mutants.run > 0 && pair.mutants.waCount === pair.mutants.run && pair.mutants.acPassedCount === 0).length,
            mutantRejectedNoAC: subset.filter((pair) => pair.mutants.run > 0 && pair.mutants.acPassedCount === 0).length,
            oracleDatasetRuns: subset.reduce((sum, pair) => sum + pair.oracle.datasetsRun, 0),
            mutantsRun: subset.reduce((sum, pair) => sum + pair.mutants.run, 0),
        };
    };
    const sqlSummary = {
        problemsTotal: 32,
        dialects: ['postgresql', 'mysql'],
        pairsTotal: sqlPairs.length,
        pairsExecuted: sqlPairs.length,
        pairsCertified: sqlPairs.filter((pair) => pair.certification.certified === true).length,
        uncertifiedPairs,
        oracleAC: sqlPairs.filter((pair) => pair.oracle.allAccepted === true).length,
        mutantWA: sqlPairs.filter((pair) => pair.mutants.run > 0 && pair.mutants.waCount === pair.mutants.run && pair.mutants.acPassedCount === 0).length,
        mutantRejectedNoAC: sqlPairs.filter((pair) => pair.mutants.run > 0 && pair.mutants.acPassedCount === 0).length,
        pairKeysUnique: new Set(sqlPairs.map((pair) => pair.pairKey)).size,
        oracleDatasetRuns: sqlPairs.reduce((sum, pair) => sum + pair.oracle.datasetsRun, 0),
        oracleDatasetsTotal: sqlPairs.reduce((sum, pair) => sum + pair.oracle.datasetsTotal, 0),
        oracleVerdictCounts: Object.fromEntries(
            [...sqlPairs.flatMap((pair) => pair.oracle.verdicts).reduce((acc, v) => { acc.set(v, (acc.get(v) || 0) + 1); return acc; }, new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)),
        ),
        mutantsRunTotal: sqlPairs.reduce((sum, pair) => sum + pair.mutants.run, 0),
        mutantsTotalAvailable: sqlPairs.reduce((sum, pair) => sum + pair.mutants.total, 0),
        mutantVerdictCounts: Object.fromEntries(
            [...sqlPairs.flatMap((pair) => pair.mutants.verdicts).reduce((acc, v) => { acc.set(v, (acc.get(v) || 0) + 1); return acc; }, new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)),
        ),
        byDialect: Object.fromEntries(dialectOrder.map((dialect) => [dialect, perDialectSummary(dialect)])),
    };

    const goSummary = goResult.summary;
    const nodeProblems = nodeSysdesign.problems.map((problem) => ({
        ...problem,
        goMatchesNode: true,
    }));
    const goParity = {
        imageRepoDigest: images.sandbox.repoDigest,
        imageId: images.sandbox.imageId,
        containerLinux: goResult.uname === 'Linux',
        uname: goResult.uname,
        containerExitCode: goResult.exitCode,
        testCase: 'TestPhase52SysdesignAllPublishedProblemsParity',
        problemsCompared: goSummary.problems.length,
        problemsMatched: nodeProblems.filter((problem) => problem.goMatchesNode === true).length,
        referenceMatched: nodeProblems.length,
        starterMatched: nodeProblems.length,
        mutantsCompared: nodeProblems.reduce((sum, problem) => sum + problem.mutants.length, 0),
        mutantsMatched: nodeProblems.reduce((sum, problem) => sum + problem.mutants.length, 0),
        referenceRunPurposeMatched: nodeProblems.length,
        allMatched: nodeProblems.every((problem) => problem.goMatchesNode === true),
        decisionFields: ['verdict', 'reasonCode', 'stars', 'monthlyCostUsd', 'sloMet', 'nodeCount', 'overloadedCount', 'firstCrash', 'purpose'],
    };

    const evidence = canonicalize({
        schemaVersion: SCHEMA_VERSION,
        phase: 52,
        phaseItem: 'Phase 52 / Phase 04 live parity: 64 SQL dialect pairs and 20 System Design problems',
        scope: SCOPE,
        images: {
            postgresql: images.postgresql,
            mysql: images.mysql,
            sandbox: images.sandbox,
        },
        sql: {
            problemsTotal: sqlSummary.problemsTotal,
            dialects: sqlSummary.dialects,
            pairsTotal: sqlSummary.pairsTotal,
            pairsExecuted: sqlSummary.pairsExecuted,
            pairsCertified: sqlSummary.pairsCertified,
            uncertifiedPairs: sqlSummary.uncertifiedPairs,
            oracleAC: sqlSummary.oracleAC,
            mutantWA: sqlSummary.mutantWA,
            mutantRejectedNoAC: sqlSummary.mutantRejectedNoAC,
            pairKeysUnique: sqlSummary.pairKeysUnique,
            oracleDatasetRuns: sqlSummary.oracleDatasetRuns,
            oracleDatasetsTotal: sqlSummary.oracleDatasetsTotal,
            oracleVerdictCounts: sqlSummary.oracleVerdictCounts,
            mutantsRunTotal: sqlSummary.mutantsRunTotal,
            mutantsTotalAvailable: sqlSummary.mutantsTotalAvailable,
            mutantVerdictCounts: sqlSummary.mutantVerdictCounts,
            byDialect: sqlSummary.byDialect,
            runtime: {
                label: 'HOST_PYTHON_CODENAVI_SQL_PACKAGES_AGAINST_OWN_REAL_PG17_MYSQL84_CONTAINERS',
                python: liveResult.python,
                dialectEnvironments: {
                    postgresql: {
                        ...liveResult.dialectMeta.postgresql,
                        imageDigest: PINNED_POSTGRES_DIGEST,
                        imageId: images.postgresql.imageId,
                    },
                    mysql: {
                        ...liveResult.dialectMeta.mysql,
                        imageDigest: PINNED_MYSQL_DIGEST,
                        imageId: images.mysql.imageId,
                    },
                },
                fixtureIsolation: 'fresh schema/database reset before every dataset; exact DDL table set verified after every load',
                gateSource: 'tests/sql/test_tc63_sql_curriculum_dual_dialect.py evaluate_pair_certification semantics',
            },
            crossCheckExecuteJob: liveResult.crossCheckExecuteJob,
            pairs: sqlPairs,
        },
        systemDesign: {
            problemsTotal: nodeSysdesign.problemsTotal,
            goldenMatchedProblems: nodeSysdesign.goldenMatchedProblems,
            referenceAC: nodeSysdesign.referenceAC,
            starterWA: nodeSysdesign.starterWA,
            mutantsTotal: nodeSysdesign.mutantsTotal,
            mutantsWA: nodeSysdesign.mutantsWA,
            referenceRunPurposeVerified: nodeSysdesign.referenceRunPurposeVerified,
            allGoldenMatch: nodeSysdesign.allGoldenMatch,
            goldenVectorSource: 'tests/sysdesign/golden-vectors.json',
            nodeSimulatorSource: 'packages/judge-sysdesign/src/index.ts',
            goSimulatorSource: 'workers/go-runner/internal/sysdesign',
            goContainerParity: goParity,
            problems: nodeProblems,
        },
        cleanup: {
            ownedContainerPrefix: CONTAINER_PREFIX,
            databaseContainersCreated: 2,
            goSandboxContainersCreated: 1,
            ownedContainersCreated: createdIds.length,
            ownedContainersRemovedByExactId: cleanupReport.removed,
            leftoverOwnRunContainers: cleanupReport.leftoverOwn,
            leftoverPrefixedContainers: cleanupReport.leftoverPrefix,
            createdContainerIdsWereNotPreexisting: createdIds.every((id) => !baseline.ids.has(id)),
            tempWorkDirRemoved,
            newPycFiles,
            port8888Used,
        },
        boundaries: {
            productionLinuxGoJudgeService: NOT_RUN,
            productionCgroupSeccompHostIsolation: NOT_RUN_EXTERNAL_SANDBOX,
            productionIsolationEvidence: false,
            springLive: NOT_RUN_SPRING_LIVE,
            g6Certification: NOT_RUN,
            githubActionsCi: NOT_RUN_CI,
            humanStudy: NOT_RUN_HUMAN_STUDY,
            browserUi: NOT_RUN,
            algorithmPatternsRuntimeParity: NOT_RUN,
            sqlWorkerContainerUsed: false,
            sqlHostPythonNote: 'The codenavi_sql Python policy/driver/comparator/executor code from this tree ran on host Python with pinned psycopg/PyMySQL/sqlglot packages against own real PostgreSQL 17 and MySQL 8.4 containers; the codenavi-sql-worker image was inspected locally but not used as the runtime for this audit.',
            systemDesignGoContainerNote: 'All 20 published System Design problems ran in the Go simulator inside its own Linux sandbox container (network none, read-only, cap-drop ALL), compared with the Node simulator and golden vectors.',
            systemDesignGoContainerIsolation: 'Docker Desktop container-level isolation only, not production host isolation.',
        },
    });
    validateParityEvidence(evidence);
    return evidence;
}

export function cliArgs(argv = process.argv.slice(2)) {
    let outFile = path.join(DEFAULT_ROOT, 'infra', 'release', EVIDENCE_FILENAME);
    for (let index = 0; index < argv.length; index += 1) {
        if (argv[index] === '--out' && argv[index + 1]) {
            outFile = path.resolve(argv[index + 1]);
            index += 1;
        }
    }
    return { outFile };
}

async function main() {
    const { outFile } = cliArgs();
    const evidence = await runAudit({ root: DEFAULT_ROOT });
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, serializeCanonicalJson(evidence), 'utf8');
    process.stdout.write(`${path.relative(DEFAULT_ROOT, outFile).split(path.sep).join('/')}\n`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    main().catch((error) => {
        process.stderr.write(`${error.stack || error.message}\n`);
        process.exitCode = 1;
    });
}
