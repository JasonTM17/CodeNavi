#!/usr/bin/env node
// Offline CI evidence gate (Phase 95 / TC-95). Verifies that the exact set of
// required suites actually ran on the expected commit SHA with non-zero tests,
// no hidden failures and no undeclared skips, regardless of runner exit code.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REASON_CODES = Object.freeze({
    MISSING_SUITE: 'MISSING_SUITE',
    SHA_MISMATCH: 'SHA_MISMATCH',
    ZERO_TESTS: 'ZERO_TESTS',
    SUITE_EXIT_NONZERO: 'SUITE_EXIT_NONZERO',
    UNEXPECTED_FAILURES: 'UNEXPECTED_FAILURES',
    FORBIDDEN_SKIP: 'FORBIDDEN_SKIP',
    DIGEST_MISMATCH: 'DIGEST_MISMATCH',
    FIXTURE_PARITY_MISMATCH: 'FIXTURE_PARITY_MISMATCH',
    CONTRACT_VERSION_MISMATCH: 'CONTRACT_VERSION_MISMATCH',
    STALE_EVIDENCE: 'STALE_EVIDENCE',
    DUPLICATE_SUITE: 'DUPLICATE_SUITE',
});

export const FIXTURE_BUNDLES = Object.freeze(['compat', 'judging', 'mobile-v1']);
export const FIXTURE_PARITY_LOCK_PATH = 'packages/contracts/fixture-parity-v1.json';
export const FIXTURE_PARITY_ALGORITHM = 'sha256-lf-normalized-file-lines-v1';

const HEX_64 = /^[0-9a-f]{64}$/;

export function stripAnsi(text) {
    return String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
}

// Accepts both Node's spec reporter (ℹ tests N) and TAP v13 (# tests N / 1..N).
export function parseTapSummary(text) {
    const clean = stripAnsi(text);
    const parseCounts = (re) => {
        const counts = {};
        for (const match of clean.matchAll(re)) counts[match[1]] = Number(match[2]);
        return counts;
    };
    const spec = parseCounts(/^[ \t]*ℹ[ \t]+(tests|pass|fail|skipped|todo)[ \t]+(\d+)[ \t]*$/gm);
    const tap = parseCounts(/^[ \t]*#[ \t]+(tests|pass|fail|skipped|todo)[ \t]+(\d+)[ \t]*$/gm);
    let plan = null;
    for (const match of clean.matchAll(/^[ \t]*1\.\.(\d+)(?:[ \t]+#.*)?$/gm)) plan = Number(match[1]);
    const chosen = Object.keys(spec).length > 0 ? spec : tap;
    const tests = typeof chosen.tests === 'number' ? chosen.tests : plan;
    return {
        tests: tests ?? null,
        pass: chosen.pass ?? null,
        fail: chosen.fail ?? null,
        skipped: chosen.skipped ?? null,
        todo: chosen.todo ?? null,
        plan,
    };
}

// JUnit XML fallback so suites emitting testsuite attributes are also covered by ZERO_TESTS.
export function parseJUnitSummary(text) {
    const clean = stripAnsi(text);
    let saw = false;
    let totalTests = 0;
    let totalFail = 0;
    let totalSkipped = 0;
    for (const match of clean.matchAll(/<testsuite\b([^>]*)>/g)) {
        const attr = (name) => {
            const m = new RegExp(`\\b${name}="(\\d+)"`).exec(match[1]);
            return m ? Number(m[1]) : 0;
        };
        saw = true;
        totalTests += attr('tests');
        totalFail += attr('failures') + attr('errors');
        totalSkipped += attr('skipped');
    }
    if (!saw) return null;
    return {
        tests: totalTests,
        pass: Math.max(0, totalTests - totalFail - totalSkipped),
        fail: totalFail,
        skipped: totalSkipped,
        todo: 0,
    };
}

function extractLogMeta(text) {
    const clean = stripAnsi(text);
    const pick = (re) => {
        const m = re.exec(clean);
        return m ? m[1] : undefined;
    };
    return {
        suiteId: pick(/^[ \t]*#?[ \t]*suite(?:Id)?[ \t]*[:=][ \t]*([^\s#]+)/im),
        sha: pick(/^[ \t]*#?[ \t]*(?:evidence[-_])?(?:sha|commit)[ \t]*[:=][ \t]*([0-9a-fA-F]{7,64})\b/im)
            ?? pick(/"sha"\s*:\s*"([0-9a-fA-F]{7,64})"/),
        exitCodeRaw: pick(/^[ \t]*#?[ \t]*exit(?:_)?(?:code)?[ \t]*[:=][ \t]*(-?\d+)/im),
        startedAt: pick(/^[ \t]*#?[ \t]*startedAt[ \t]*[:=][ \t]*([^\s]+)/i),
        digest: pick(/^[ \t]*#?[ \t]*(?:digest|logSha256)[ \t]*[:=][ \t]*(?:sha256:)?([0-9a-fA-F]{64})\b/im),
    };
}

// Merges structured record fields with counts/metadata parsed from an attached log string.
function normalizeRecord(raw) {
    const record = { ...raw };
    const text = typeof record.log === 'string' ? record.log : (typeof record.output === 'string' ? record.output : null);
    if (text !== null) {
        const tap = parseTapSummary(text);
        const summary = tap.tests !== null ? tap : (parseJUnitSummary(text) ?? tap);
        const meta = extractLogMeta(text);
        for (const key of ['tests', 'pass', 'fail', 'skipped', 'todo']) {
            if (typeof record[key] !== 'number' && summary[key] !== null) record[key] = summary[key];
        }
        if (record.suiteId === undefined && meta.suiteId) record.suiteId = meta.suiteId;
        if (meta.sha) record.logSha = meta.sha;
        if (record.exitCode === undefined && meta.exitCodeRaw !== undefined) record.exitCode = Number(meta.exitCodeRaw);
        if (record.startedAt === undefined && meta.startedAt) record.startedAt = meta.startedAt;
        if (record.digest === undefined && meta.digest) record.digest = meta.digest;
    }
    if (record.reportSha === undefined && record.report && typeof record.report.sha === 'string') {
        record.reportSha = record.report.sha;
    }
    return record;
}

export function parseLogEvidence(text, fallback = {}) {
    const clean = stripAnsi(text);
    const tap = parseTapSummary(clean);
    const summary = tap.tests !== null ? tap : (parseJUnitSummary(clean) ?? tap);
    const meta = extractLogMeta(clean);
    const exitCode = fallback.exitCode ?? (meta.exitCodeRaw !== undefined ? Number(meta.exitCodeRaw) : (summary.fail ? 1 : 0));
    return normalizeRecord({
        ...fallback,
        suiteId: fallback.suiteId ?? meta.suiteId,
        sha: fallback.sha ?? meta.sha,
        exitCode,
        tests: fallback.tests ?? summary.tests,
        pass: fallback.pass ?? summary.pass,
        fail: fallback.fail ?? summary.fail,
        skipped: fallback.skipped ?? summary.skipped,
        todo: fallback.todo ?? summary.todo,
        startedAt: fallback.startedAt ?? meta.startedAt,
        digest: fallback.digest ?? meta.digest,
        log: clean,
    });
}

function stemOf(fileName) {
    return fileName
        .replace(/\.(?:json|tap|log)$/i, '')
        .replace(/\.(?:tap|log)$/i, '');
}

// Reads an evidence directory containing JSON records and/or .tap / .log files.
// A log file whose stem matches a JSON record's suiteId (or logFile field) is
// attached to that record instead of being counted as a duplicate run.
export function loadEvidenceFromDir(evidenceDir) {
    const dir = resolve(evidenceDir);
    const files = readdirSync(dir).sort();
    const jsonFiles = files.filter((f) => f.toLowerCase().endsWith('.json'));
    const logFiles = files.filter((f) => /\.(?:log|tap)$/i.test(f));
    const records = [];
    const claimedLogs = new Set();

    for (const file of jsonFiles) {
        const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.records) ? parsed.records : [parsed]);
        for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const rec = { ...item };
            if (rec.suiteId === undefined) rec.suiteId = stemOf(file);
            if (typeof rec.logFile === 'string') {
                const logAbs = join(dir, basename(rec.logFile));
                if (existsSync(logAbs)) {
                    rec.log = readFileSync(logAbs, 'utf8');
                    claimedLogs.add(basename(rec.logFile));
                }
            }
            records.push(rec);
        }
    }

    for (const file of logFiles) {
        if (claimedLogs.has(file)) continue;
        const text = readFileSync(join(dir, file), 'utf8');
        const stem = stemOf(file);
        const meta = extractLogMeta(text);
        const targetId = meta.suiteId ?? stem;
        const existing = records.find((r) => (r.suiteId ?? stemOf(file)) === targetId || (r.suiteId ?? '') === stem);
        if (existing) {
            existing.log = existing.log ? `${existing.log}\n${text}` : text;
        } else {
            records.push(parseLogEvidence(text, { suiteId: targetId }));
        }
    }

    return records.map(normalizeRecord);
}

function normalizeSuiteDef(entry) {
    if (typeof entry === 'string') return { id: entry, required: true };
    const { id, ...rest } = entry;
    return { id, required: entry.required !== false, ...rest };
}

function toMs(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return null;
}

function normalizeDigest(value) {
    return typeof value === 'string' ? value.trim().replace(/^sha256:/i, '').toLowerCase() : null;
}

export function lfNormalize(text) {
    return String(text ?? '').replace(/\r\n/g, '\n');
}

// Canonical cross-stack fixture digest: uses only committed contract fixtures and
// the protocol schema contractVersion so every stack can reproduce it offline.
export function computeFixtureParity(rootDir) {
    const root = resolve(rootDir);
    const schema = JSON.parse(readFileSync(join(root, 'packages/contracts/schema/protocol-v1.schema.json'), 'utf8'));
    const contractVersion = schema?.properties?.contractVersion?.const;
    if (contractVersion === undefined) throw new Error('protocol-v1.schema.json has no contractVersion.const');
    const bundles = {};
    for (const name of FIXTURE_BUNDLES) {
        const relDir = `packages/contracts/fixtures/${name}`;
        const dir = join(root, relDir);
        const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
        const hasher = createHash('sha256');
        const fileDigests = {};
        for (const file of files) {
            const text = lfNormalize(readFileSync(join(dir, file), 'utf8'));
            const fileSha = createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
            fileDigests[file] = fileSha;
            hasher.update(`${file}\n${fileSha}\n`);
        }
        bundles[name] = { dir: relDir, files, fileDigests, sha256: hasher.digest('hex') };
    }
    const combined = createHash('sha256');
    for (const name of [...FIXTURE_BUNDLES].sort()) combined.update(`${name}\n${bundles[name].sha256}\n`);
    combined.update(`contractVersion=${contractVersion}\n`);
    return { contractVersion, bundles, combinedSha256: combined.digest('hex') };
}

export function verifyFixtureParityLock(rootDir, { lockPath } = {}) {
    const root = resolve(rootDir);
    const errors = [];
    const resolvedLockPath = lockPath ? resolve(lockPath) : join(root, FIXTURE_PARITY_LOCK_PATH);
    let lock;
    try {
        lock = JSON.parse(readFileSync(resolvedLockPath, 'utf8'));
    } catch (error) {
        return { ok: false, errors: [`cannot read fixture parity lock: ${error.message}`], lock: null, computed: null };
    }
    let computed;
    try {
        computed = computeFixtureParity(root);
    } catch (error) {
        return { ok: false, errors: [`cannot compute fixture parity: ${error.message}`], lock, computed: null };
    }
    if (lock.schemaVersion !== 1) errors.push(`schemaVersion ${lock.schemaVersion} != 1`);
    if (lock.algorithm !== FIXTURE_PARITY_ALGORITHM) errors.push(`algorithm ${lock.algorithm} != ${FIXTURE_PARITY_ALGORITHM}`);
    if (Number(lock.contractVersion) !== Number(computed.contractVersion)) {
        errors.push(`contractVersion ${lock.contractVersion} != protocol schema ${computed.contractVersion}`);
    }
    const lockNames = Object.keys(lock.bundles ?? {}).sort();
    const expectedNames = [...FIXTURE_BUNDLES].sort();
    if (JSON.stringify(lockNames) !== JSON.stringify(expectedNames)) {
        errors.push(`bundle names ${lockNames.join(',')} != ${expectedNames.join(',')}`);
    }
    for (const name of FIXTURE_BUNDLES) {
        const def = lock.bundles?.[name];
        if (!def) {
            errors.push(`missing bundle ${name}`);
            continue;
        }
        const actual = computed.bundles[name];
        const listed = Array.isArray(def.files) ? [...def.files].sort() : [];
        if (JSON.stringify(listed) !== JSON.stringify(actual.files)) {
            errors.push(`${name}: files ${listed.join(',')} != ${actual.files.join(',')}`);
        }
        if (def.dir !== actual.dir) errors.push(`${name}: dir ${def.dir} != ${actual.dir}`);
        if (normalizeDigest(def.sha256) !== actual.sha256) {
            errors.push(`${name}: sha256 ${def.sha256} != computed ${actual.sha256}`);
        }
    }
    if (normalizeDigest(lock.combinedSha256) !== computed.combinedSha256) {
        errors.push(`combinedSha256 ${lock.combinedSha256} != computed ${computed.combinedSha256}`);
    }
    try {
        const manifest = JSON.parse(readFileSync(join(root, 'packages/contracts/fixtures/mobile-v1/manifest.json'), 'utf8'));
        const manifestFiles = [];
        for (const entry of manifest.files ?? []) {
            manifestFiles.push(entry.file);
            const actual = computed.bundles['mobile-v1'].fileDigests[entry.file];
            if (actual === undefined) errors.push(`mobile-v1 manifest references missing fixture ${entry.file}`);
            else if (normalizeDigest(entry.sha256) !== actual) {
                errors.push(`mobile-v1 manifest digest mismatch for ${entry.file}`);
            }
        }
        const manifestBundleFiles = computed.bundles['mobile-v1'].files.filter((file) => file !== 'manifest.json');
        if (JSON.stringify([...manifestFiles].sort()) !== JSON.stringify(manifestBundleFiles)) {
            errors.push('mobile-v1 manifest file list does not match fixture directory');
        }
    } catch (error) {
        errors.push(`cannot verify mobile-v1 manifest: ${error.message}`);
    }
    return { ok: errors.length === 0, errors, lock, computed };
}

function matchAllowedSkip(allowedSkips, suiteId, record, policyPlatform) {
    if (!Array.isArray(allowedSkips)) return false;
    const skipped = Number(record.skipped ?? 0);
    for (const entry of allowedSkips) {
        if (typeof entry === 'string') {
            if (entry.length > 0 && (entry === suiteId || entry === record.skipReason)) return true;
            continue;
        }
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.reason !== 'string' || entry.reason.trim() === '') continue;
        if (entry.suiteId !== undefined && entry.suiteId !== suiteId) continue;
        if (entry.platform !== undefined && entry.platform !== (record.platform ?? policyPlatform)) continue;
        if (typeof entry.maxSkipped === 'number' && skipped > entry.maxSkipped) continue;
        return true;
    }
    return false;
}

function attemptOf(record) {
    for (const key of ['attempt', 'attemptId', 'runId']) {
        if (record[key] !== undefined && record[key] !== null && record[key] !== '') return record[key];
    }
    return undefined;
}

/**
 * Pure evidence evaluation. Never reads process.env, never exits the process and
 * takes an optional deterministic clock (`nowMs`).
 */
export function evaluateEvidence({ expectedSuites = [], evidenceRecords = [], expectedSha, policy = {}, nowMs, manifestSha, commitTimestampMs } = {}) {
    const reasons = [];
    const seenReasons = new Set();
    const push = (suiteId, code, detail) => {
        const key = `${suiteId ?? ''}|${code}`;
        if (seenReasons.has(key)) return;
        seenReasons.add(key);
        reasons.push(suiteId === undefined ? { code, detail } : { suiteId, code, detail });
    };

    const clockMs = nowMs ?? policy.nowMs ?? Date.now();
    const suiteDefs = expectedSuites.map(normalizeSuiteDef);
    const suiteById = new Map(suiteDefs.map((s) => [s.id, s]));
    const manifestCommitMs = commitTimestampMs ?? policy.commitTimestampMs
        ?? (policy.commitTimestamp ? toMs(policy.commitTimestamp) : null);

    const effectiveManifestSha = manifestSha ?? policy.manifestSha;
    if (expectedSha && effectiveManifestSha !== undefined && effectiveManifestSha !== expectedSha) {
        push(undefined, REASON_CODES.SHA_MISMATCH, `manifest sha ${effectiveManifestSha} != expected sha ${expectedSha}`);
    }
    if (!expectedSha || typeof expectedSha !== 'string') {
        push(undefined, REASON_CODES.SHA_MISMATCH, 'expectedSha is required to bind evidence to a commit');
    }

    const expectedFixtureDigest = normalizeDigest(policy.fixtureDigest ?? policy.expectedFixtureDigest ?? policy.fixtureDigestSha256);
    const expectedContractVersion = policy.contractVersion ?? policy.expectedContractVersion;
    const hasExpectedContractVersion = expectedContractVersion !== undefined && expectedContractVersion !== null && expectedContractVersion !== '';
    const requireFixtureParity = policy.requireFixtureParity === true || expectedFixtureDigest !== null || hasExpectedContractVersion;
    const fixtureDigestObservations = [];
    const contractVersionObservations = [];

    const groups = new Map();
    for (const raw of Array.isArray(evidenceRecords) ? evidenceRecords : []) {
        if (!raw || typeof raw !== 'object') continue;
        const rec = normalizeRecord(raw);
        if (rec.suiteId === undefined || rec.suiteId === null) continue;
        const id = String(rec.suiteId);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(rec);
    }

    const chosen = [];
    for (const [suiteId, list] of groups.entries()) {
        if (list.length === 1) {
            chosen.push(list[0]);
            continue;
        }
        if (policy.allowRerunById === true) {
            const attempts = list.map(attemptOf);
            const unique = attempts.every((a) => a !== undefined) && new Set(attempts).size === attempts.length;
            if (unique) {
                const sorted = [...list].sort((a, b) => {
                    const na = Number(attemptOf(a));
                    const nb = Number(attemptOf(b));
                    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
                    return String(attemptOf(a)).localeCompare(String(attemptOf(b)));
                });
                chosen.push(sorted[sorted.length - 1]);
                continue;
            }
        }
        push(suiteId, REASON_CODES.DUPLICATE_SUITE, `${list.length} evidence records for suite "${suiteId}" (rerun-by-id not approved with unique attempt metadata)`);
        chosen.push(list[0]);
    }

    const foundIds = new Set(groups.keys());
    for (const def of suiteDefs) {
        if (def.required !== false && !foundIds.has(def.id)) {
            push(def.id, REASON_CODES.MISSING_SUITE, `required suite "${def.id}" has no evidence record`);
        }
    }

    const wantedSha = typeof expectedSha === 'string' && expectedSha ? expectedSha.toLowerCase() : null;
    for (const record of chosen) {
        const suiteId = String(record.suiteId);
        const def = suiteById.get(suiteId) ?? { id: suiteId, required: false };
        const label = def.id;

        if (wantedSha) {
            const shas = [record.sha, record.logSha, record.reportSha].filter((s) => typeof s === 'string' && s.trim() !== '');
            if (shas.length === 0) {
                push(label, REASON_CODES.SHA_MISMATCH, 'evidence record and log carry no commit sha');
            } else if (shas.some((s) => s.toLowerCase() !== wantedSha)) {
                push(label, REASON_CODES.SHA_MISMATCH, `evidence/log sha (${shas.join(', ')}) != expected sha ${expectedSha}`);
            }
        }

        if (record.exitCode !== 0) {
            push(label, REASON_CODES.SUITE_EXIT_NONZERO, `runner exitCode=${String(record.exitCode)} (expected 0)`);
        }

        const failCount = Math.max(Number(record.fail ?? 0) || 0, Number(record.failed ?? 0) || 0);
        if (Number.isFinite(failCount) && failCount > 0) {
            push(label, REASON_CODES.UNEXPECTED_FAILURES, `reported fail=${failCount} despite exitCode=${String(record.exitCode)}`);
        }

        const allowZero = def.allowZeroTests === true || policy.allowZeroTests === true;
        const tests = typeof record.tests === 'number' && Number.isFinite(record.tests) ? record.tests : null;
        if (!allowZero && (tests === null || tests === 0)) {
            push(label, REASON_CODES.ZERO_TESTS, tests === 0 ? 'suite executed 0 tests' : 'evidence record has no test count');
        }

        const allowTodo = def.allowTodo === true || policy.allowTodo === true;
        const todoCount = Number(record.todo ?? 0);
        if (!allowTodo && Number.isFinite(todoCount) && todoCount > 0) {
            push(label, REASON_CODES.FORBIDDEN_SKIP, `suite has todo=${todoCount} counted outside passing assertions`);
        }

        const skippedCount = Number(record.skipped ?? 0);
        if (Number.isFinite(skippedCount) && skippedCount > 0) {
            const skipFlagAllowed = def.allowSkipped !== undefined ? def.allowSkipped === true : policy.allowSkipped === true;
            const declared = matchAllowedSkip(policy.allowedSkips, suiteId, record, policy.platform);
            if (!skipFlagAllowed && !declared) {
                push(label, REASON_CODES.FORBIDDEN_SKIP, `suite skipped ${skippedCount} test(s) without policy.allowedSkips declaration`);
            }
        }

        const expectedDigest = def.digest ?? policy.digests?.[suiteId] ?? policy.expectedDigests?.[suiteId];
        const pinnedDigest = normalizeDigest(expectedDigest);
        if (pinnedDigest) {
            const actualDigest = normalizeDigest(record.digest);
            if (!actualDigest || !HEX_64.test(pinnedDigest) || actualDigest !== pinnedDigest) {
                push(label, REASON_CODES.DIGEST_MISMATCH, `digest ${String(actualDigest)} != pinned digest ${pinnedDigest}`);
            }
        }
        if (typeof record.log === 'string' && typeof record.logSha256 === 'string') {
            const actualLogHash = createHash('sha256').update(record.log).digest('hex');
            if (actualLogHash !== record.logSha256.toLowerCase()) {
                push(label, REASON_CODES.DIGEST_MISMATCH, `log sha256 ${actualLogHash} != claimed logSha256 ${record.logSha256}`);
            }
        }

        // Cross-stack contract/fixture digest parity (Phase 95): every stack suite must
        // bind evidence to the same canonical fixture bundle digest and contract version.
        const hasFixtureDigestField = record.fixtureDigest !== undefined && record.fixtureDigest !== null && record.fixtureDigest !== '';
        const recordFixtureDigest = normalizeDigest(record.fixtureDigest);
        if (expectedFixtureDigest) {
            if (!recordFixtureDigest || !HEX_64.test(recordFixtureDigest) || recordFixtureDigest !== expectedFixtureDigest) {
                push(label, REASON_CODES.DIGEST_MISMATCH, `fixture digest ${String(recordFixtureDigest)} != pinned fixture digest ${expectedFixtureDigest}`);
            }
        } else if (hasFixtureDigestField && (!recordFixtureDigest || !HEX_64.test(recordFixtureDigest))) {
            push(label, REASON_CODES.DIGEST_MISMATCH, `malformed fixture digest ${String(record.fixtureDigest)}`);
        } else if (requireFixtureParity && !hasFixtureDigestField) {
            push(label, REASON_CODES.FIXTURE_PARITY_MISMATCH, 'required fixtureDigest missing for cross-stack parity');
        }
        if (recordFixtureDigest && HEX_64.test(recordFixtureDigest)) {
            fixtureDigestObservations.push({ suiteId: label, value: recordFixtureDigest });
        }

        const hasContractVersionField = record.contractVersion !== undefined && record.contractVersion !== null && record.contractVersion !== '';
        if (hasExpectedContractVersion) {
            if (!hasContractVersionField || String(record.contractVersion) !== String(expectedContractVersion)) {
                push(label, REASON_CODES.CONTRACT_VERSION_MISMATCH, `contractVersion ${String(record.contractVersion)} != expected ${String(expectedContractVersion)}`);
            }
        } else if (requireFixtureParity && !hasContractVersionField) {
            push(label, REASON_CODES.CONTRACT_VERSION_MISMATCH, 'required contractVersion missing for cross-stack parity');
        }
        if (hasContractVersionField) {
            contractVersionObservations.push({ suiteId: label, value: String(record.contractVersion) });
        }

        const maxAgeMs = policy.maxAgeMs;
        if ((typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs)) || manifestCommitMs !== null) {
            const startedMs = toMs(record.startedAt);
            if (startedMs === null) {
                push(label, REASON_CODES.STALE_EVIDENCE, 'evidence has no valid startedAt timestamp to verify freshness');
            } else {
                if (typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs) && clockMs - startedMs > maxAgeMs) {
                    push(label, REASON_CODES.STALE_EVIDENCE, `evidence age ${clockMs - startedMs}ms exceeds maxAgeMs=${maxAgeMs}ms`);
                }
                if (manifestCommitMs !== null && startedMs < manifestCommitMs) {
                    push(label, REASON_CODES.STALE_EVIDENCE, `startedAt ${startedMs} is before commit timestamp ${manifestCommitMs}`);
                }
            }
        }
    }

    const flagCrossStackDrift = (observations, code, kind) => {
        if (observations.length < 2) return;
        const counts = new Map();
        for (const o of observations) counts.set(o.value, (counts.get(o.value) ?? 0) + 1);
        const consensus = [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
        for (const o of observations) {
            if (o.value !== consensus) {
                push(o.suiteId, code, `cross-stack ${kind} mismatch: suite ${o.suiteId} has ${o.value}, consensus ${consensus}`);
            }
        }
    };
    flagCrossStackDrift(fixtureDigestObservations, REASON_CODES.FIXTURE_PARITY_MISMATCH, 'fixture digest');
    flagCrossStackDrift(contractVersionObservations, REASON_CODES.CONTRACT_VERSION_MISMATCH, 'contractVersion');

    return { ok: reasons.length === 0, exitCode: reasons.length === 0 ? 0 : 1, reasons };
}

function parseArgs(argv) {
    const options = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--')) {
            const key = arg.slice(2);
            const next = argv[i + 1];
            if (next === undefined || next.startsWith('--')) {
                options[key] = true;
            } else {
                options[key] = next;
                i++;
            }
        }
    }
    return options;
}

export function runCli(argv = process.argv.slice(2)) {
    const args = parseArgs(argv);
    if (typeof args.manifest !== 'string' || typeof args['evidence-dir'] !== 'string') {
        console.error('Usage: node infra/scripts/gates/ci-evidence-gate.mjs --manifest <path> --evidence-dir <dir> [--policy <json>] [--expected-sha <sha>] [--now-ms <ms>]');
        return 1;
    }
    let manifest;
    let extraPolicy = {};
    let evidenceRecords;
    try {
        manifest = JSON.parse(readFileSync(resolve(args.manifest), 'utf8'));
        if (typeof args.policy === 'string') extraPolicy = JSON.parse(readFileSync(resolve(args.policy), 'utf8'));
        evidenceRecords = loadEvidenceFromDir(resolve(args['evidence-dir']));
    } catch (error) {
        console.error(`FAIL ci-evidence-gate input error: ${error.message}`);
        return 1;
    }
    const policy = { ...(manifest.policy ?? {}), ...extraPolicy };
    const expectedSha = args['expected-sha'] ?? policy.expectedSha ?? manifest.sha;
    const commitTimestampMs = manifest.commitTimestampMs ?? (manifest.commitTimestamp ? toMs(manifest.commitTimestamp) : undefined);
    const rawNowMs = args['now-ms'];
    let parsedNowMs;
    if (rawNowMs !== undefined) {
        parsedNowMs = Number(rawNowMs);
        if (!Number.isFinite(parsedNowMs)) {
            console.error(`FAIL ci-evidence-gate input error: invalid --now-ms "${rawNowMs}"`);
            return 1;
        }
    }
    const result = evaluateEvidence({
        expectedSuites: manifest.suites ?? [],
        evidenceRecords,
        expectedSha,
        policy,
        nowMs: parsedNowMs,
        manifestSha: manifest.sha,
        commitTimestampMs,
    });

    const failedIds = new Set(result.reasons.map((r) => r.suiteId).filter(Boolean));
    for (const suite of manifest.suites ?? []) {
        const def = normalizeSuiteDef(suite);
        if (def.required !== false && !failedIds.has(def.id) && !result.reasons.some((r) => r.suiteId === undefined)) {
            const rec = evidenceRecords.find((r) => r.suiteId === def.id);
            console.log(`PASS suite ${def.id} tests=${rec?.tests} pass=${rec?.pass} fail=${rec?.fail ?? 0} skipped=${rec?.skipped ?? 0}`);
        }
    }
    for (const reason of result.reasons) {
        console.log(`FAIL ${reason.code}${reason.suiteId ? ` suite=${reason.suiteId}` : ''}: ${reason.detail}`);
    }
    console.log(result.ok
        ? `PASS ci-evidence-gate sha=${expectedSha} suites=${(manifest.suites ?? []).length}`
        : `FAIL ci-evidence-gate exit=${result.exitCode} reasons=${result.reasons.length}`);
    return result.exitCode;
}

function invokedDirectly() {
    if (!process.argv[1]) return false;
    try {
        const modulePath = fileURLToPath(import.meta.url);
        const entryPath = resolve(process.argv[1]);
        return process.platform === 'win32'
            ? modulePath.toLowerCase() === entryPath.toLowerCase()
            : modulePath === entryPath;
    } catch {
        return false;
    }
}

if (invokedDirectly()) {
    process.exitCode = runCli(process.argv.slice(2));
}
