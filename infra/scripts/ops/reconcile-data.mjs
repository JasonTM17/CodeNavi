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
 * Four discrepancy classes, one per D6 seeded defect (plan.md:224):
 *   1. revision_link    a record's revision link is missing or names another problem/domain
 *   2. score_mismatch   a record score/stars or a standings row disagrees with its derivation
 *   3. duplicate_reward the same effective submission was awarded twice (record or ledger)
 *   4. stale_task       a judge callback/queue task outlives a terminal or unknown record
 *
 * The pure checks, shared index build, filtered report and exit-code mapping
 * live in `reconcile-checks.mjs`; this module keeps the CLI, snapshot file
 * reader, Mongo keyset pager and old public exports.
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
 * is read for snapshot mode unless `--now` is passed, no timestamp is emitted, so two
 * runs over the same snapshot are byte-identical. The Mongo path uses the same
 * keyset order for its pages.
 */

import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
    RECONCILE_EXIT,
    buildNotRunReport,
    buildReconcileReport,
    exitCodeForReport,
    reconcile,
} from './reconcile-checks.mjs';

export {
    DEFAULT_GRACE_MS,
    KINDS,
    RECONCILE_EXIT,
    RECONCILIATION_CHECKS,
    SNAPSHOT_KEYS,
    buildNotRunReport,
    buildReconcileReport,
    checkDuplicateRewards,
    checkRevisionLinks,
    checkScoreMismatches,
    checkStaleTasks,
    compareDiscrepancies,
    compareDocuments,
    compareText,
    countsOf,
    createFinding,
    deriveStars,
    exitCodeForReport,
    normalizeSnapshot,
    prepareReconcileInput,
    reconcile,
    runReconciliationCheck,
    safeDetail,
    sanitizeFinding,
} from './reconcile-checks.mjs';

/** Product store names, pinned by `tests/infra/reconcile-data.test.mjs` against the owning repositories. */
export const COLLECTIONS = Object.freeze({
    problems: 'problems',
    records: 'records',
    revisions: 'codenavi.revisions',
    tasks: 'tasks',
    operations: 'codenavi.operations',
});

/** One key per snapshot array; collection names live only in COLLECTIONS. */
export const COLLECTION_KEYS = Object.freeze(Object.keys(COLLECTIONS));

const MONGO_READ_LIMIT = 200000;
const MONGO_PAGE_SIZE = 1000;

class UsageError extends Error {
    constructor(message) {
        super(message);
        this.code = 'USAGE';
    }
}

// --- CLI ---------------------------------------------------------------------

const USAGE =
    'Usage: node infra/scripts/ops/reconcile-data.mjs --snapshot <snapshot.json> [--now <iso>] | --mongo [--now <iso>]';

function usage(message) {
    if (message) console.error(`reconcile-data: ${message}`);
    console.error(USAGE);
    return RECONCILE_EXIT.USAGE;
}

export function readSnapshotFile(file) {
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

function emit(payload) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

function runSnapshot(file, nowMs) {
    let snapshot;
    try {
        snapshot = readSnapshotFile(file);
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
    const report = buildReconcileReport({ result, mode: 'snapshot', complete: true });
    emit(report);
    return exitCodeForReport(report);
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

function domainOf(document) {
    const value = document?.domainId ?? document?.domain;
    return value === null || value === undefined ? '' : String(value);
}

/**
 * Keyset pagination, ordered by (domainId, _id): pages never overlap or reorder,
 * so a rerun over an unchanged database reads the same documents in the same order.
 * One page past the cap distinguishes "exactly at the cap" from "more rows exist".
 */
export async function pagedFind(
    collection,
    filter,
    projection,
    { limit = MONGO_READ_LIMIT, pageSize = MONGO_PAGE_SIZE } = {},
) {
    const documents = [];
    let last = null;
    while (documents.length <= limit) {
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
            .limit(pageSize)
            .toArray();
        if (!page.length) break;
        documents.push(...page);
        last = page[page.length - 1];
        if (page.length < pageSize) break;
    }
    const truncated = documents.length > limit;
    if (truncated) documents.length = limit;
    return { documents, truncated };
}

async function runMongo(nowMs) {
    const uri = process.env.CODENAVI_MONGO_URL || process.env.MONGODB_URI;
    if (!uri) {
        emit(buildNotRunReport(
            'no Mongo URL is set (CODENAVI_MONGO_URL or MONGODB_URI); no connection was attempted',
            'mongo',
        ));
        return RECONCILE_EXIT.NOT_RUN;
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
        const report = buildReconcileReport({ result, mode: 'mongo', complete: !truncated });
        emit(report);
        return exitCodeForReport(report);
    } catch {
        emit(buildNotRunReport(
            'Mongo read did not complete; no connection details printed',
            'mongo',
        ));
        return RECONCILE_EXIT.NOT_RUN;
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
