/**
 * Pure read-only checks and filtered reporting for D6 reconciliation.
 *
 * Each check receives normalized, sorted read-only data plus the shared index
 * map and one scan clock, and returns only its own discrepancy class. The
 * derivations intentionally stay independent from production scoring code so
 * a drift on either side is visible.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const leaderboardDomain = require('../../../apps/api/src/domain/leaderboard.cjs');
const validationDomain = require('../../../apps/api/src/domain/validation.cjs');

const ALGORITHM_SQL_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);
const TERMINAL = new Set(validationDomain.TERMINAL);

export const SNAPSHOT_KEYS = Object.freeze(['problems', 'records', 'revisions', 'tasks', 'leaderboard', 'operations']);

/** Kind order is fixed so counts and stdout never reorder between runs. */
export const KINDS = Object.freeze(['revision_link', 'score_mismatch', 'duplicate_reward', 'stale_task']);

/** Process exit codes for reconcile-data CLI modes. */
export const RECONCILE_EXIT = Object.freeze({
    CLEAN: 0,
    DISCREPANCIES: 1,
    USAGE: 2,
    NOT_RUN: 3,
});

/** Terminal callbacks deleted after this quiet window are treated as race leftovers, not defects. */
export const DEFAULT_GRACE_MS = 60000;

const DETAIL_FIELDS = [
    'code',
    'domainId',
    'uid',
    'pid',
    'of',
    'expected',
    'actual',
    'lifecycle',
    'status',
    'generation',
    'recordGeneration',
    'revisionId',
    'scope',
];
const MAX_ID = 40;
const MAX_DETAIL_TEXT = 40;

// --- normalisation helpers (never echo raw documents) ------------------------

/** Mongo ObjectId, JSON `$oid`, nested `_id` or a plain scalar to a stable text key. */
function idText(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') return String(value);
    if (typeof value === 'object') {
        if (typeof value.toHexString === 'function') return value.toHexString();
        if (typeof value.$oid === 'string') return value.$oid;
        if (value._id !== undefined) return idText(value._id);
    }
    return null;
}

function truncateId(value) {
    const text = idText(value) ?? '';
    return text.slice(0, MAX_ID);
}

export function compareText(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}

function domainOf(document) {
    const value = document?.domainId ?? document?.domain;
    return value === null || value === undefined ? '' : String(value);
}

function documentKey(document) {
    return idText(document?._id ?? document?.docId) ?? '';
}

/** The deterministic page order every collection is normalised to: domainId then _id. */
export function compareDocuments(left, right) {
    return compareText(domainOf(left), domainOf(right)) || compareText(documentKey(left), documentKey(right));
}

function codenaviOf(record) {
    const context = record?.codenavi;
    return context && typeof context === 'object' ? context : {};
}

function contextField(record, name) {
    const context = codenaviOf(record);
    if (context[name] !== undefined) return context[name];
    return record?.[name];
}

function asDate(value) {
    if (value instanceof Date) return Number.isFinite(+value) ? value : null;
    if (typeof value === 'string' && value.length) {
        const parsed = new Date(value);
        return Number.isFinite(+parsed) ? parsed : null;
    }
    return null;
}

export function safeDetail(detail) {
    const out = {};
    const source = detail && typeof detail === 'object' ? detail : {};
    for (const field of DETAIL_FIELDS) {
        if (!(field in source)) continue;
        const value = source[field];
        if (value === undefined) continue;
        if (value === null || typeof value === 'number' || typeof value === 'boolean') out[field] = value;
        else if (typeof value === 'string') out[field] = value.slice(0, MAX_DETAIL_TEXT);
    }
    return out;
}

export function createFinding(kind, id, detail) {
    return { kind, id: truncateId(id), detail: safeDetail(detail) };
}

// --- derivations -------------------------------------------------------------

function deriveScore(purpose, verdict) {
    return purpose === 'submit' && verdict === 'AC' ? 100 : 0;
}

/**
 * What `codenavi.stars` must be for a finished record, from its own purpose/mode/verdict.
 * Parity source: `apps/api/src/contexts/judging/service/judging-context.ts:511-551`.
 * - algorithm/SQL AC                          -> exactly 3
 * - system design AC                          -> 1..3, or absent (no executor is required to send it)
 * - design pattern AC                         -> exactly 3 (the worker default; no pattern
 *                                                executor emits `stars`, judging-context.ts:533-540)
 * - any other purpose/verdict/mode             -> absent, except an unrecognised mode, reported loudly
 */
export function deriveStars(purpose, mode, verdict) {
    if (purpose !== 'submit') return { rule: 'absent' };
    if (verdict !== 'AC') return { rule: 'absent' };
    if (!mode) return { rule: 'unsupported' };
    if (ALGORITHM_SQL_MODES.has(mode)) return { rule: 'exact', value: 3 };
    if (mode === 'system_design') return { rule: 'range' };
    if (mode === 'design_pattern') return { rule: 'exact', value: 3 };
    return { rule: 'unsupported' };
}

function timestampMs(value) {
    const date = asDate(value);
    return date ? +date : null;
}

function firstTimestampMs(record, fields) {
    for (const field of fields) {
        const value = timestampMs(contextField(record, field));
        if (value !== null) return value;
    }
    return null;
}

// --- shared preparation ------------------------------------------------------

export function normalizeSnapshot(snapshot = {}) {
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new TypeError('snapshot must be an object of plain arrays');
    }
    const input = {};
    for (const key of SNAPSHOT_KEYS) {
        const value = snapshot[key];
        if (value === undefined) {
            input[key] = [];
            continue;
        }
        if (!Array.isArray(value)) throw new TypeError(`snapshot.${key} must be an array`);
        input[key] = value;
    }
    return {
        problems: [...input.problems].sort(compareDocuments),
        records: [...input.records].sort(compareDocuments),
        revisions: [...input.revisions].sort(compareDocuments),
        tasks: [...input.tasks].sort(compareDocuments),
        leaderboard: [...input.leaderboard].sort(compareDocuments),
        operations: [...input.operations].sort(compareDocuments),
    };
}

export function buildReconcileIndexes(input) {
    // Revisions are looked up by id alone so a cross-domain collision reports the
    // domain mismatch instead of a misleading "missing".
    const revisionById = new Map();
    for (const revision of input.revisions) {
        const revisionId = idText(revision._id);
        if (!revisionId) continue;
        const bucket = revisionById.get(revisionId) ?? [];
        bucket.push(revision);
        revisionById.set(revisionId, bucket);
    }

    const recordById = new Map();
    for (const record of input.records) {
        const recordId = idText(record._id);
        if (recordId) recordById.set(recordId, record);
    }

    // Public scope mirrors catalogRepository.publicProblemIds (`hidden: {$ne: true}`),
    // including its empty result: a domain with no problem documents publishes nothing.
    const publicPids = new Map();
    for (const problem of input.problems) {
        const domainId = domainOf(problem);
        const bucket = publicPids.get(domainId) ?? new Set();
        if (problem.hidden !== true) bucket.add(problem.docId ?? problem._id);
        publicPids.set(domainId, bucket);
    }

    return { revisionById, recordById, publicPids };
}

export function prepareReconcileInput(snapshot = {}, options = {}) {
    const graceMs = Number.isSafeInteger(options.graceMs) && options.graceMs >= 0 ? options.graceMs : DEFAULT_GRACE_MS;
    const explicitNowMs = Number.isFinite(options.nowMs) ? options.nowMs : null;
    const input = normalizeSnapshot(snapshot);
    const checkpointMs = explicitNowMs ?? Date.now();
    const context = Object.freeze({
        indexes: buildReconcileIndexes(input),
        checkpointMs,
        quietBefore: checkpointMs - graceMs,
    });
    return { input, context };
}

// --- four independent checks -------------------------------------------------

/** 1. revision_link: every codenavi record keeps a revision of its own problem and domain. */
export function checkRevisionLinks(data, context) {
    const findings = [];
    const report = (id, detail) => findings.push(createFinding('revision_link', id, detail));
    const { revisionById } = context.indexes;
    for (const record of data.records) {
        const contextObject = codenaviOf(record);
        if (!Object.keys(contextObject).length) continue; // legacy Hydro-era row, outside the codenavi contract
        const domainId = domainOf(record);
        const recordId = idText(record._id);
        const uid = Number.isSafeInteger(record.uid) ? record.uid : undefined;
        const pid = Number.isSafeInteger(record.pid) ? record.pid : undefined;
        const revisionId = idText(contextObject.revisionId ?? record.revisionId);
        if (!revisionId) {
            report(recordId, { code: 'revision-missing', domainId, uid, pid, scope: 'record' });
            continue;
        }
        const candidates = revisionById.get(revisionId) ?? [];
        const sameDomain = candidates.find((revision) => domainOf(revision) === domainId);
        if (!candidates.length) {
            report(recordId, { code: 'revision-missing', domainId, uid, pid, revisionId: revisionId.slice(0, 12) });
            continue;
        }
        if (!sameDomain) {
            report(recordId, { code: 'revision-domain-mismatch', domainId, uid, pid, revisionId: revisionId.slice(0, 12) });
            continue;
        }
        if (pid !== undefined && Number.isSafeInteger(sameDomain.problemId) && sameDomain.problemId !== pid) {
            report(recordId, {
                code: 'revision-problem-mismatch',
                domainId,
                uid,
                pid,
                expected: sameDomain.problemId,
                revisionId: revisionId.slice(0, 12),
            });
        }
    }
    return findings;
}

/** 2. score_mismatch: record score/stars and exported standings against their derivation. */
export function checkScoreMismatches(data, context) {
    const findings = [];
    const report = (id, detail) => findings.push(createFinding('score_mismatch', id, detail));
    for (const record of data.records) {
        if (contextField(record, 'lifecycle') !== 'finished') continue;
        const purpose = contextField(record, 'purpose');
        if (purpose !== 'submit' && purpose !== 'run') continue;
        const domainId = domainOf(record);
        const recordId = idText(record._id);
        const uid = Number.isSafeInteger(record.uid) ? record.uid : undefined;
        const pid = Number.isSafeInteger(record.pid) ? record.pid : undefined;
        const verdict = contextField(record, 'verdict');
        const mode = contextField(record, 'mode');

        const expectedScore = deriveScore(purpose, verdict);
        if (record.score !== expectedScore) {
            report(recordId, {
                code: 'record-score',
                domainId,
                uid,
                pid,
                expected: expectedScore,
                actual: Number.isFinite(record.score) ? record.score : null,
            });
        }

        const stars = contextField(record, 'stars');
        const storedStars = stars === undefined || stars === null ? undefined : stars;
        const rule = deriveStars(purpose, mode, verdict);
        if (rule.rule === 'unsupported') {
            report(recordId, {
                code: 'unsupported_mode',
                domainId,
                uid,
                pid,
                actual: typeof mode === 'string' && mode.length ? mode : null,
            });
        } else if (rule.rule === 'absent' && storedStars !== undefined) {
            report(recordId, { code: 'record-stars', domainId, uid, pid, expected: null, actual: Number.isFinite(stars) ? stars : null });
        } else if (rule.rule === 'exact' && storedStars !== rule.value) {
            report(recordId, {
                code: 'record-stars',
                domainId,
                uid,
                pid,
                expected: rule.value,
                actual: Number.isFinite(stars) ? stars : null,
            });
        } else if (rule.rule === 'range' && storedStars !== undefined) {
            if (!Number.isSafeInteger(storedStars) || storedStars < 1 || storedStars > 3) {
                report(recordId, { code: 'record-stars', domainId, uid, pid, expected: 'integer 1..3', actual: Number.isFinite(stars) ? stars : null });
            }
        }
    }

    if (data.leaderboard.length) {
        const publicPids = context.indexes.publicPids;
        const projectionRows = new Map();
        for (const record of data.records) {
            if (contextField(record, 'purpose') !== 'submit') continue;
            if (contextField(record, 'lifecycle') !== 'finished') continue;
            if (!Number.isSafeInteger(record.uid) || !Number.isSafeInteger(record.pid)) continue;
            const domainId = domainOf(record);
            const scoped = publicPids.get(domainId);
            if (!scoped || !scoped.has(record.pid)) continue;
            const createdAt = asDate(contextField(record, 'createdAt'));
            if (!createdAt) {
                report(record._id, {
                    code: 'record-created-at',
                    domainId,
                    uid: record.uid,
                    pid: record.pid,
                });
                continue;
            }
            const bucket = projectionRows.get(domainId) ?? [];
            bucket.push({ uid: record.uid, pid: record.pid, codenavi: { verdict: contextField(record, 'verdict'), createdAt } });
            projectionRows.set(domainId, bucket);
        }

        const derived = new Map();
        for (const domainId of [...projectionRows.keys()].sort(compareText)) {
            const board = leaderboardDomain.computeLeaderboard(projectionRows.get(domainId), [], new Date(0));
            for (const row of board.rows) derived.set(`${domainId}:${row.uid}`, row);
        }

        for (const row of data.leaderboard) {
            const domainId = domainOf(row);
            const uidText = idText(row.uid);
            if (uidText === null) continue;
            const key = `${domainId}:${row.uid}`;
            const expected = derived.get(key);
            if (!expected) {
                report(key, {
                    code: 'leaderboard-row-without-records',
                    domainId,
                    uid: Number.isSafeInteger(row.uid) ? row.uid : undefined,
                    expected: 0,
                    actual: Number.isFinite(row.submissions) ? row.submissions : null,
                });
                continue;
            }
            for (const field of ['solved', 'submissions', 'accepted']) {
                const actual = row[field];
                if (actual === expected[field]) continue;
                report(key, {
                    code: 'leaderboard-totals',
                    domainId,
                    uid: Number.isSafeInteger(row.uid) ? row.uid : undefined,
                    expected: expected[field],
                    actual: Number.isFinite(actual) ? actual : null,
                    scope: field,
                });
            }
        }
    }
    return findings;
}

/** 3. duplicate_reward: one effective submission must own one award, not two rows. */
export function checkDuplicateRewards(data) {
    const findings = [];
    const report = (id, detail) => findings.push(createFinding('duplicate_reward', id, detail));
    const fingerprintGroups = new Map();
    for (const record of data.records) {
        if (contextField(record, 'purpose') !== 'submit') continue;
        if (contextField(record, 'lifecycle') !== 'finished') continue;
        if (!Number.isSafeInteger(record.uid)) continue;
        const fingerprint = contextField(record, 'requestFingerprint');
        if (typeof fingerprint !== 'string' || !fingerprint) continue;
        const key = `${domainOf(record)}\u0000${record.uid}\u0000${fingerprint}`;
        const bucket = fingerprintGroups.get(key) ?? [];
        bucket.push(record);
        fingerprintGroups.set(key, bucket);
    }
    for (const key of [...fingerprintGroups.keys()].sort(compareText)) {
        const bucket = fingerprintGroups.get(key);
        if (bucket.length < 2) continue;
        const canonical = bucket[0];
        for (const extra of bucket.slice(1)) {
            report(extra._id, {
                code: 'record-duplicate-fingerprint',
                domainId: domainOf(extra),
                uid: Number.isSafeInteger(extra.uid) ? extra.uid : undefined,
                pid: Number.isSafeInteger(extra.pid) ? extra.pid : undefined,
                of: idText(canonical._id),
            });
        }
    }

    const operationKeyGroups = new Map();
    const operationRecordGroups = new Map();
    for (const operation of data.operations) {
        if (!idText(operation._id)) continue;
        const keyHash = operation.keyHash;
        if (typeof keyHash === 'string' && keyHash) {
            const key = `${domainOf(operation)}\u0000${idText(operation.uid) ?? ''}\u0000${String(operation.purpose ?? '')}\u0000${keyHash}`;
            const bucket = operationKeyGroups.get(key) ?? [];
            bucket.push(operation);
            operationKeyGroups.set(key, bucket);
        }
        const recordId = idText(operation.recordId);
        if (recordId) {
            const bucket = operationRecordGroups.get(recordId) ?? [];
            bucket.push(operation);
            operationRecordGroups.set(recordId, bucket);
        }
    }
    for (const key of [...operationKeyGroups.keys()].sort(compareText)) {
        const bucket = operationKeyGroups.get(key);
        if (bucket.length < 2) continue;
        for (const extra of bucket.slice(1)) {
            report(extra._id, {
                code: 'operation-duplicate-key',
                domainId: domainOf(extra),
                uid: Number.isSafeInteger(extra.uid) ? extra.uid : undefined,
                of: idText(bucket[0]._id),
            });
        }
    }
    for (const key of [...operationRecordGroups.keys()].sort(compareText)) {
        const bucket = operationRecordGroups.get(key);
        if (bucket.length < 2) continue;
        for (const extra of bucket.slice(1)) {
            report(extra._id, {
                code: 'operation-duplicate-record',
                domainId: domainOf(extra),
                uid: Number.isSafeInteger(extra.uid) ? extra.uid : undefined,
                of: idText(bucket[0]._id),
            });
        }
    }
    return findings;
}

/** 4. stale_task: a judge callback must not outlive its record generation or record. */
export function checkStaleTasks(data, context) {
    const findings = [];
    const report = (id, detail) => findings.push(createFinding('stale_task', id, detail));
    const { recordById } = context.indexes;
    for (const task of data.tasks) {
        if (task.type !== 'codenavi') continue;
        const recordId = idText(task.rid);
        const domainId = domainOf(task);
        const taskId = idText(task._id) ?? `rid:${recordId ?? ''}:g${String(task.generation ?? '')}`;
        const record = recordId ? recordById.get(recordId) : undefined;
        if (!record) {
            report(taskId, { code: 'task-record-missing', domainId, status: task.status });
            continue;
        }
        const lifecycle = contextField(record, 'lifecycle');
        if (TERMINAL.has(lifecycle)) {
            // A worker can delete its task a moment after finalize; only a callback older than
            // the quiet window is evidence of a stale write rather than that race.
            const terminalMs = firstTimestampMs(record, ['updatedAt', 'judgeAt', 'createdAt']);
            if (terminalMs !== null && terminalMs >= context.quietBefore) continue;
            report(taskId, {
                code: 'task-terminal-record',
                domainId,
                of: recordId,
                lifecycle,
                status: task.status,
            });
            continue;
        }
        const recordGeneration = contextField(record, 'generation');
        if (
            Number.isSafeInteger(task.generation) &&
            Number.isSafeInteger(recordGeneration) &&
            task.generation !== recordGeneration
        ) {
            report(taskId, {
                code: 'task-generation-mismatch',
                domainId,
                of: recordId,
                generation: task.generation,
                recordGeneration,
                status: task.status,
            });
        }
    }
    return findings;
}

export const RECONCILIATION_CHECKS = Object.freeze([
    Object.freeze({ kind: 'revision_link', run: checkRevisionLinks }),
    Object.freeze({ kind: 'score_mismatch', run: checkScoreMismatches }),
    Object.freeze({ kind: 'duplicate_reward', run: checkDuplicateRewards }),
    Object.freeze({ kind: 'stale_task', run: checkStaleTasks }),
]);

export function compareDiscrepancies(left, right) {
    return (
        compareText(left.detail.domainId ?? '', right.detail.domainId ?? '') ||
        compareText(left.id, right.id) ||
        compareText(left.kind, right.kind) ||
        compareText(left.detail.code ?? '', right.detail.code ?? '')
    );
}

/**
 * Reconcile one snapshot of plain arrays. Pure over the data: never mutates the input,
 * never touches a database. The clock is read only for the default checkpoint.
 */
export function reconcile(snapshot = {}, options = {}) {
    const { input, context } = prepareReconcileInput(snapshot, options);
    const discrepancies = [];
    for (const check of RECONCILIATION_CHECKS) {
        discrepancies.push(...check.run(input, context));
    }
    discrepancies.sort(compareDiscrepancies);
    return {
        scanned: {
            problems: input.problems.length,
            records: input.records.length,
            revisions: input.revisions.length,
            tasks: input.tasks.length,
            leaderboard: input.leaderboard.length,
            operations: input.operations.length,
        },
        discrepancies,
        clean: discrepancies.length === 0,
    };
}

/** Run exactly one discrepancy check, with the same normalization, index and clock as reconcile(). */
export function runReconciliationCheck(kind, snapshot = {}, options = {}) {
    const check = RECONCILIATION_CHECKS.find((candidate) => candidate.kind === kind);
    if (!check) throw new TypeError(`unknown reconciliation check: ${kind}`);
    const { input, context } = prepareReconcileInput(snapshot, options);
    const findings = check.run(input, context);
    findings.sort(compareDiscrepancies);
    return findings;
}

// --- filtered reporting and exit codes --------------------------------------

export function countsOf(discrepancies) {
    const counts = {};
    for (const kind of KINDS) counts[kind] = 0;
    for (const item of discrepancies) if (Object.hasOwn(counts, item.kind)) counts[item.kind] += 1;
    counts.total = discrepancies.length;
    return counts;
}

export function sanitizeFinding(item) {
    if (!item || typeof item !== 'object' || !KINDS.includes(item.kind)) return null;
    return createFinding(item.kind, item.id, item.detail);
}

export function buildReconcileReport({ result, mode, complete = true }) {
    const isComplete = complete !== false;
    const rawFindings = Array.isArray(result?.discrepancies) ? result.discrepancies : [];
    const discrepancies = [];
    for (const item of rawFindings) {
        const filtered = sanitizeFinding(item);
        if (filtered) discrepancies.push(filtered);
    }
    const scanned = {};
    for (const key of SNAPSHOT_KEYS) {
        const value = result?.scanned?.[key];
        scanned[key] = Number.isSafeInteger(value) && value >= 0 ? value : 0;
    }
    const clean = isComplete && result?.clean !== false && discrepancies.length === 0;
    const status = !isComplete ? 'INCOMPLETE' : clean ? 'CLEAN' : 'DISCREPANCIES';
    return {
        event: 'reconcile-data',
        mode,
        status,
        complete: isComplete,
        scanned,
        counts: countsOf(discrepancies),
        clean,
        discrepancies,
    };
}

export function buildNotRunReport(reason, mode = 'mongo') {
    return {
        event: 'reconcile-data',
        mode,
        status: 'NOT_RUN',
        reason: String(reason),
    };
}

export function exitCodeForReport(report) {
    if (!report || report.status === 'NOT_RUN' || report.status === 'INCOMPLETE' || report.complete === false) {
        return RECONCILE_EXIT.NOT_RUN;
    }
    return report.clean ? RECONCILE_EXIT.CLEAN : RECONCILE_EXIT.DISCREPANCIES;
}
