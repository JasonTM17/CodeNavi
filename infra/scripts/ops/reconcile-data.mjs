#!/usr/bin/env node
/**
 * Read-only data reconciliation verifier for CodeNavi operational data (Phase 03 D6).
 *
 * It answers one question: after an import, rejudge, migration or restore, does
 * the stored data still agree with the derivation the product already owns?
 * Nothing here writes, migrates or "repairs" a row, and nothing here prints
 * learner source, hidden test input, emails or tokens - only internal ids and
 * product enum values.
 *
 * Derivation authorities (do not diverge from them; report drift as a defect):
 *   - record score       apps/api/src/contexts/submission/repository/submission-record-store.ts:126
 *                        (a submit that is AC scores 100, everything else 0)
 *   - record stars       apps/api/src/contexts/judging/service/judging-context.ts:511-551
 *                        (algorithm/SQL AC = 3; system design and design pattern AC = 1..3;
 *                         runs, custom runs and non-AC stay starless)
 *   - leaderboard        apps/api/src/domain/leaderboard.cjs:8-67
 *                        (solved/submissions/accepted rebuilt from finished submit records)
 *   - lifecycle sets     apps/api/src/domain/validation/primitives.cjs:25-26 via validation.cjs
 *
 * Four discrepancy classes, one per D6 seeded defect (plan.md:224):
 *   1. revision_link    a record's revision link is missing or names another problem/domain
 *   2. score_mismatch   a record score/stars or a standings row disagrees with its derivation
 *   3. duplicate_reward the same effective submission was awarded twice (record or ledger)
 *   4. stale_task       a judge callback/queue task outlives a terminal or unknown record
 *
 * Usage:
 *   node infra/scripts/ops/reconcile-data.mjs --snapshot <snapshot.json> [--now <iso>]
 *       Offline. Exit 0 = clean, 1 = discrepancies, 2 = usage error.
 *       `--now` fixes the scan clock for a reproducible run; otherwise the operator scan
 *       time is used (one Date.now() read) so an idle database cannot hide a crash leftover.
 *   node infra/scripts/ops/reconcile-data.mjs --mongo [--now <iso>]
 *       Read-only Mongo read. Without CODENAVI_MONGO_URL (preferred) or MONGODB_URI it prints
 *       NOT_RUN and exits 3; it never opens a connection by default. Exit 3 also covers an
 *       incomplete read. Collection names come from COLLECTIONS, pinned by a test.
 *
 * Determinism: every collection is normalised to (domainId, _id) order, no clock
 * is read, no timestamp is emitted, so two runs over the same snapshot are
 * byte-identical. The Mongo path uses the same keyset order for its pages.
 */

import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const leaderboardDomain = require('../../../apps/api/src/domain/leaderboard.cjs');
const validationDomain = require('../../../apps/api/src/domain/validation.cjs');

const ALGORITHM_SQL_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);
const TERMINAL = new Set(validationDomain.TERMINAL);
const SNAPSHOT_KEYS = ['problems', 'records', 'revisions', 'tasks', 'leaderboard', 'operations'];

/** Kind order is fixed so counts and stdout never reorder between runs. */
export const KINDS = ['revision_link', 'score_mismatch', 'duplicate_reward', 'stale_task'];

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
const MONGO_READ_LIMIT = 200000;
const MONGO_PAGE_SIZE = 1000;

class UsageError extends Error {
    constructor(message) {
        super(message);
        this.code = 'USAGE';
    }
}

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

function compareText(left, right) {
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
function compareDocuments(left, right) {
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

function safeDetail(detail) {
    const out = {};
    for (const field of DETAIL_FIELDS) {
        if (!(field in detail)) continue;
        const value = detail[field];
        if (value === undefined) continue;
        if (value === null || typeof value === 'number' || typeof value === 'boolean') out[field] = value;
        else if (typeof value === 'string') out[field] = value.slice(0, MAX_DETAIL_TEXT);
    }
    return out;
}

// --- derivations -------------------------------------------------------------

/** Product store names, pinned by `tests/infra/reconcile-data.test.mjs` against the owning repositories. */
export const COLLECTIONS = Object.freeze({
    problems: 'problems',
    records: 'records',
    revisions: 'codenavi.revisions',
    tasks: 'tasks',
    operations: 'codenavi.operations',
});

/** Terminal callbacks deleted after this quiet window are treated as race leftovers, not defects. */
export const DEFAULT_GRACE_MS = 60000;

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

/**
 * Default checkpoint is the operator's scan time, so a crash leftover cannot stay hidden
 * forever on an idle database. `nowMs` makes a run reproducible; without it the wall clock
 * is read exactly once, at the top of the scan.
 */
function defaultNowMs() {
    return Date.now();
}

// --- pure verifier -----------------------------------------------------------

/**
 * Reconcile one snapshot of plain arrays. Pure over the data: never mutates the input,
 * never touches a database. The clock is read only for the default checkpoint.
 *
 * @param {object} snapshot
 * @param {Array} [snapshot.problems]   `{domainId, docId, hidden}` catalog rows
 * @param {Array} [snapshot.records]    `records` docs (codenavi context inline)
 * @param {Array} [snapshot.revisions]  `codenavi.revisions` docs `{_id, domainId, problemId, status}`
 * @param {Array} [snapshot.tasks]      `tasks` docs `{_id, type, rid, generation, status, domainId}`
 * @param {Array} [snapshot.leaderboard] exported/cached standings rows `{domainId, uid, solved, submissions, accepted}`
 * @param {Array} [snapshot.operations] `codenavi.operations` docs `{_id, domainId, uid, purpose, keyHash, recordId}`
 * @param {object} [options]
 * @param {number} [options.nowMs]   Operator scan time; defaults to `Date.now()` once per call.
 *                                   Pass it (or CLI `--now`) for a reproducible run.
 * @param {number} [options.graceMs] Quiet window after a record turns terminal before its leftover
 *                                   callback counts as stale (default `DEFAULT_GRACE_MS`, 60 s)
 * @returns {{scanned: object, discrepancies: Array<{kind: string, id: string, detail: object}>, clean: boolean}}
 */
export function reconcile(snapshot = {}, options = {}) {
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw new TypeError('snapshot must be an object of plain arrays');
    }
    const graceMs = Number.isSafeInteger(options.graceMs) && options.graceMs >= 0 ? options.graceMs : DEFAULT_GRACE_MS;
    const explicitNowMs = Number.isFinite(options.nowMs) ? options.nowMs : null;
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

    const problems = [...input.problems].sort(compareDocuments);
    const records = [...input.records].sort(compareDocuments);
    const revisions = [...input.revisions].sort(compareDocuments);
    const tasks = [...input.tasks].sort(compareDocuments);
    const leaderboard = [...input.leaderboard].sort(compareDocuments);
    const operations = [...input.operations].sort(compareDocuments);

    const discrepancies = [];
    const report = (kind, id, detail) => {
        discrepancies.push({ kind, id: truncateId(id), detail: safeDetail(detail) });
    };
    const checkpointMs = explicitNowMs ?? defaultNowMs();
    const quietBefore = checkpointMs - graceMs;

    // Revisions are looked up by id alone so a cross-domain collision reports the
    // domain mismatch instead of a misleading "missing".
    const revisionById = new Map();
    for (const revision of revisions) {
        const revisionId = idText(revision._id);
        if (!revisionId) continue;
        const bucket = revisionById.get(revisionId) ?? [];
        bucket.push(revision);
        revisionById.set(revisionId, bucket);
    }

    const recordById = new Map();
    for (const record of records) {
        const recordId = idText(record._id);
        if (recordId) recordById.set(recordId, record);
    }

    // 1. revision_link: every codenavi record keeps a revision of its own problem and domain.
    for (const record of records) {
        const context = codenaviOf(record);
        if (!Object.keys(context).length) continue; // legacy Hydro-era row, outside the codenavi contract
        const domainId = domainOf(record);
        const recordId = idText(record._id);
        const uid = Number.isSafeInteger(record.uid) ? record.uid : undefined;
        const pid = Number.isSafeInteger(record.pid) ? record.pid : undefined;
        const revisionId = idText(context.revisionId ?? record.revisionId);
        if (!revisionId) {
            report('revision_link', recordId, { code: 'revision-missing', domainId, uid, pid, scope: 'record' });
            continue;
        }
        const candidates = revisionById.get(revisionId) ?? [];
        const sameDomain = candidates.find((revision) => domainOf(revision) === domainId);
        if (!candidates.length) {
            report('revision_link', recordId, { code: 'revision-missing', domainId, uid, pid, revisionId: revisionId.slice(0, 12) });
            continue;
        }
        if (!sameDomain) {
            report('revision_link', recordId, { code: 'revision-domain-mismatch', domainId, uid, pid, revisionId: revisionId.slice(0, 12) });
            continue;
        }
        if (pid !== undefined && Number.isSafeInteger(sameDomain.problemId) && sameDomain.problemId !== pid) {
            report('revision_link', recordId, {
                code: 'revision-problem-mismatch',
                domainId,
                uid,
                pid,
                expected: sameDomain.problemId,
                revisionId: revisionId.slice(0, 12),
            });
        }
    }

    // 2. score_mismatch: record score/stars and exported standings against their derivation.
    for (const record of records) {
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
            report('score_mismatch', recordId, {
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
            report('score_mismatch', recordId, {
                code: 'unsupported_mode',
                domainId,
                uid,
                pid,
                actual: typeof mode === 'string' && mode.length ? mode : null,
            });
        } else if (rule.rule === 'absent' && storedStars !== undefined) {
            report('score_mismatch', recordId, { code: 'record-stars', domainId, uid, pid, expected: null, actual: Number.isFinite(stars) ? stars : null });
        } else if (rule.rule === 'exact' && storedStars !== rule.value) {
            report('score_mismatch', recordId, {
                code: 'record-stars',
                domainId,
                uid,
                pid,
                expected: rule.value,
                actual: Number.isFinite(stars) ? stars : null,
            });
        } else if (rule.rule === 'range' && storedStars !== undefined) {
            if (!Number.isSafeInteger(storedStars) || storedStars < 1 || storedStars > 3) {
                report('score_mismatch', recordId, { code: 'record-stars', domainId, uid, pid, expected: 'integer 1..3', actual: Number.isFinite(stars) ? stars : null });
            }
        }
    }

    if (leaderboard.length) {
        // Public scope mirrors catalogRepository.publicProblemIds (`hidden: {$ne: true}`),
        // including its empty result: a domain with no problem documents publishes nothing,
        // so a standings row for it has no authoritative records behind it.
        const publicPids = new Map();
        for (const problem of problems) {
            const domainId = domainOf(problem);
            const bucket = publicPids.get(domainId) ?? new Set();
            if (problem.hidden !== true) bucket.add(problem.docId ?? problem._id);
            publicPids.set(domainId, bucket);
        }

        const projectionRows = new Map();
        for (const record of records) {
            if (contextField(record, 'purpose') !== 'submit') continue;
            if (contextField(record, 'lifecycle') !== 'finished') continue;
            if (!Number.isSafeInteger(record.uid) || !Number.isSafeInteger(record.pid)) continue;
            const domainId = domainOf(record);
            const scoped = publicPids.get(domainId);
            if (!scoped || !scoped.has(record.pid)) continue;
            const createdAt = asDate(contextField(record, 'createdAt'));
            if (!createdAt) {
                report('score_mismatch', record._id, {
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

        for (const row of leaderboard) {
            const domainId = domainOf(row);
            const uidText = idText(row.uid);
            if (uidText === null) continue;
            const key = `${domainId}:${row.uid}`;
            const expected = derived.get(key);
            if (!expected) {
                report('score_mismatch', key, {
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
                report('score_mismatch', key, {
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

    // 3. duplicate_reward: one effective submission must own one award, not two rows.
    const fingerprintGroups = new Map();
    for (const record of records) {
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
            report('duplicate_reward', extra._id, {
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
    for (const operation of operations) {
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
            report('duplicate_reward', extra._id, {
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
            report('duplicate_reward', extra._id, {
                code: 'operation-duplicate-record',
                domainId: domainOf(extra),
                uid: Number.isSafeInteger(extra.uid) ? extra.uid : undefined,
                of: idText(bucket[0]._id),
            });
        }
    }

    // 4. stale_task: a judge callback must not outlive its record generation or record.
    for (const task of tasks) {
        if (task.type !== 'codenavi') continue;
        const recordId = idText(task.rid);
        const domainId = domainOf(task);
        const taskId = idText(task._id) ?? `rid:${recordId ?? ''}:g${String(task.generation ?? '')}`;
        const record = recordId ? recordById.get(recordId) : undefined;
        if (!record) {
            report('stale_task', taskId, { code: 'task-record-missing', domainId, status: task.status });
            continue;
        }
        const lifecycle = contextField(record, 'lifecycle');
        if (TERMINAL.has(lifecycle)) {
            // A worker can delete its task a moment after finalize; only a callback older than
            // the quiet window is evidence of a stale write rather than that race.
            const terminalMs = firstTimestampMs(record, ['updatedAt', 'judgeAt', 'createdAt']);
            if (terminalMs !== null && terminalMs >= quietBefore) continue;
            report('stale_task', taskId, {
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
            report('stale_task', taskId, {
                code: 'task-generation-mismatch',
                domainId,
                of: recordId,
                generation: task.generation,
                recordGeneration,
                status: task.status,
            });
        }
    }

    discrepancies.sort((left, right) =>
        compareText(left.detail.domainId ?? '', right.detail.domainId ?? '') ||
        compareText(left.id, right.id) ||
        compareText(left.kind, right.kind) ||
        compareText(left.detail.code ?? '', right.detail.code ?? ''),
    );

    return {
        scanned: {
            problems: problems.length,
            records: records.length,
            revisions: revisions.length,
            tasks: tasks.length,
            leaderboard: leaderboard.length,
            operations: operations.length,
        },
        discrepancies,
        clean: discrepancies.length === 0,
    };
}

// --- CLI ---------------------------------------------------------------------

const USAGE =
    'Usage: node infra/scripts/ops/reconcile-data.mjs --snapshot <snapshot.json> [--now <iso>] | --mongo [--now <iso>]';

function usage(message) {
    if (message) console.error(`reconcile-data: ${message}`);
    console.error(USAGE);
    return 2;
}

function readSnapshotArgument(file) {
    const path = resolve(file);
    const name = basename(path);
    if (/^\.env(?:$|\.)/i.test(name)) throw new UsageError('refusing to read environment files');
    let info;
    try {
        info = statSync(path);
    } catch {
        throw new UsageError('snapshot file is not readable');
    }
    if (!info.isFile()) throw new UsageError('snapshot path must be a regular file');
    let text;
    try {
        text = readFileSync(path, 'utf8');
    } catch {
        throw new UsageError('snapshot file is not readable');
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new UsageError('snapshot file is not valid JSON');
    }
    return parsed;
}

function countsOf(discrepancies) {
    const counts = {};
    for (const kind of KINDS) counts[kind] = 0;
    for (const item of discrepancies) if (Object.hasOwn(counts, item.kind)) counts[item.kind] += 1;
    counts.total = discrepancies.length;
    return counts;
}

function emit(payload) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function runSnapshot(file, nowMs) {
    let snapshot;
    try {
        snapshot = readSnapshotArgument(file);
    } catch (error) {
        if (error instanceof UsageError) return usage(error.message);
        throw error;
    }
    let result;
    try {
        result = reconcile(snapshot, nowMs === undefined ? {} : { nowMs });
    } catch (error) {
        if (error instanceof TypeError) return usage(error.message);
        throw error;
    }
    emit({
        event: 'reconcile-data',
        mode: 'snapshot',
        status: result.clean ? 'CLEAN' : 'DISCREPANCIES',
        complete: true,
        scanned: result.scanned,
        counts: countsOf(result.discrepancies),
        clean: result.clean,
        discrepancies: result.discrepancies,
    });
    return result.clean ? 0 : 1;
}

const MONGO_PROJECTIONS = {
    // Projections are part of the privacy contract: source, hidden test input,
    // previews, custom input and pending record snapshots never leave the database.
    problems: { docId: 1, domainId: 1, hidden: 1 },
    records: {
        domainId: 1,
        uid: 1,
        pid: 1,
        score: 1,
        status: 1,
        'codenavi.purpose': 1,
        'codenavi.mode': 1,
        'codenavi.lifecycle': 1,
        'codenavi.verdict': 1,
        'codenavi.stars': 1,
        'codenavi.revisionId': 1,
        'codenavi.createdAt': 1,
        'codenavi.updatedAt': 1,
        'codenavi.judgeAt': 1,
        'codenavi.requestFingerprint': 1,
        'codenavi.generation': 1,
    },
    revisions: { domainId: 1, problemId: 1, status: 1 },
    tasks: { domainId: 1, type: 1, status: 1, rid: 1, generation: 1 },
    operations: { domainId: 1, uid: 1, purpose: 1, keyHash: 1, recordId: 1 },
};

const MONGO_FILTERS = {
    problems: {},
    records: { codenavi: { $exists: true } },
    revisions: {},
    tasks: { type: 'codenavi' },
    operations: {},
};

/** One key per snapshot array; collection names live only in COLLECTIONS. */
export const COLLECTION_KEYS = Object.freeze(Object.keys(COLLECTIONS));

/**
 * Keyset pagination, ordered by (domainId, _id): pages never overlap or reorder,
 * so a rerun over an unchanged database reads the same documents in the same order.
 */
async function pagedFind(collection, filter, projection) {
    const documents = [];
    let last = null;
    // One page past the cap distinguishes "exactly at the cap" from "more rows exist".
    while (documents.length <= MONGO_READ_LIMIT) {
        const query = last
            ? {
                  $and: [
                      filter,
                      {
                          $or: [
                              { domainId: { $gt: domainOf(last) } },
                              { domainId: domainOf(last), _id: { $gt: last._id } },
                          ],
                      },
                  ],
              }
            : filter;
        const page = await collection
            .find(query)
            .project(projection)
            .sort({ domainId: 1, _id: 1 })
            .limit(MONGO_PAGE_SIZE)
            .toArray();
        if (!page.length) break;
        documents.push(...page);
        last = page[page.length - 1];
        if (page.length < MONGO_PAGE_SIZE) break;
    }
    const truncated = documents.length > MONGO_READ_LIMIT;
    if (truncated) documents.length = MONGO_READ_LIMIT;
    return { documents, truncated };
}

async function runMongo(nowMs) {
    const uri = process.env.CODENAVI_MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
        emit({
            event: 'reconcile-data',
            mode: 'mongo',
            status: 'NOT_RUN',
            reason: 'no Mongo URL is set (CODENAVI_MONGO_URL or MONGODB_URI); no connection was attempted',
        });
        return 3;
    }
    let client;
    try {
        const { MongoClient } = await import('mongodb');
        client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
        await client.connect();
        const db = client.db(process.env.CODENAVI_MONGO_DB || 'codenavi');
        const pages = {};
        for (const key of COLLECTION_KEYS) {
            pages[key] = await pagedFind(db.collection(COLLECTIONS[key]), MONGO_FILTERS[key], MONGO_PROJECTIONS[key]);
        }
        const truncated = Object.values(pages).some((page) => page.truncated);
        const snapshot = {};
        for (const key of COLLECTION_KEYS) snapshot[key] = pages[key].documents;
        // No standings collection exists in the product: the board is always
        // rebuilt from records (docs/audit/database-inventory.md:69-70), so a
        // live Mongo read can only verify the per-record derivation.
        snapshot.leaderboard = [];
        const result = reconcile(snapshot, nowMs === undefined ? {} : { nowMs });
        emit({
            event: 'reconcile-data',
            mode: 'mongo',
            status: truncated ? 'INCOMPLETE' : result.clean ? 'CLEAN' : 'DISCREPANCIES',
            complete: !truncated,
            scanned: result.scanned,
            counts: countsOf(result.discrepancies),
            clean: !truncated && result.clean,
            discrepancies: result.discrepancies,
        });
        if (truncated) return 3;
        return result.clean ? 0 : 1;
    } catch {
        emit({
            event: 'reconcile-data',
            mode: 'mongo',
            status: 'NOT_RUN',
            reason: 'Mongo read did not complete; no connection details printed',
        });
        return 3;
    } finally {
        await client?.close().catch(() => undefined);
    }
}

function parseArgs(args) {
    const parsed = { mode: null, file: null, nowMs: undefined };
    let index = 0;
    while (index < args.length) {
        const arg = args[index];
        if (arg === '--snapshot') {
            if (parsed.mode) throw new UsageError('choose exactly one mode');
            if (!args[index + 1]) throw new UsageError('--snapshot needs exactly one file');
            parsed.mode = 'snapshot';
            parsed.file = args[index + 1];
            index += 2;
            continue;
        }
        if (arg.startsWith('--snapshot=')) {
            if (parsed.mode) throw new UsageError('choose exactly one mode');
            const file = arg.slice('--snapshot='.length);
            if (!file) throw new UsageError('--snapshot needs exactly one file');
            parsed.mode = 'snapshot';
            parsed.file = file;
            index += 1;
            continue;
        }
        if (arg === '--mongo') {
            if (parsed.mode) throw new UsageError('choose exactly one mode');
            parsed.mode = 'mongo';
            index += 1;
            continue;
        }
        if (arg === '--now') {
            if (parsed.nowMs !== undefined) throw new UsageError('--now given twice');
            const value = args[index + 1];
            const ms = value === undefined ? Number.NaN : Date.parse(value);
            if (!Number.isFinite(ms)) throw new UsageError('--now must be an ISO-8601 timestamp');
            parsed.nowMs = ms;
            index += 2;
            continue;
        }
        throw new UsageError('unknown argument');
    }
    if (!parsed.mode) throw new UsageError('a mode is required');
    return parsed;
}

async function main() {
    const args = process.argv.slice(2);
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        console.log(USAGE);
        return 0;
    }
    let parsed;
    try {
        parsed = parseArgs(args);
    } catch (error) {
        if (error instanceof UsageError) return usage(error.message);
        throw error;
    }
    if (parsed.mode === 'snapshot') return runSnapshot(parsed.file, parsed.nowMs);
    return runMongo(parsed.nowMs);
}

if (resolve(process.argv[1] ?? '') === resolve(import.meta.filename)) {
    process.exitCode = await main();
}
