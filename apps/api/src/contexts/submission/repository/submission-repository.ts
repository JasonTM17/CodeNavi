import { randomUUID } from 'node:crypto';
import { STATUS } from '../../../domain/constants.ts';
import type { SubmissionAdmissionReadPort, SubmissionRecordReadPort } from '../../../platform/contracts/ports.ts';
import type { CollectionLike, Store } from '../../../platform/store.ts';
import { ignoringDuplicateKey, queueId } from '../../../platform/execution/grading-ids.ts';

import domain from '../../../domain/bridge.ts';

const date = () => new Date();

/**
 * Index names this repository has replaced. Dropped at boot so an upgraded
 * database converges on the declared inventory instead of serving two paths.
 */
const SUPERSEDED_RECORD_INDEXES: readonly string[] = Object.freeze(['domainId_1_uid_1_codenavi.createdAt_-1']);

/**
 * Persistence gateway for the collections owned by the submission context:
 * `records`, `record.histories`, the idempotency ledger `codenavi.operations`
 * and the global admission lock `codenavi.admission.locks`. Every collection
 * construction and every query in the context lives here, named after the use
 * case it serves; the service layer orchestrates and issues no query of its
 * own. All fence predicates and update operators are kept byte-equivalent to
 * the pre-layered context.
 */
export class SubmissionRepository implements SubmissionRecordReadPort, SubmissionAdmissionReadPort {
    public readonly records: CollectionLike<any>;
    public readonly histories: CollectionLike<any>;
    public readonly operations: CollectionLike<any>;
    public readonly admissionLocks: CollectionLike<any>;

    constructor(store: Store) {
        this.records = store.collection('records');
        this.histories = store.collection('record.histories');
        this.operations = store.collection('codenavi.operations');
        this.admissionLocks = store.collection('codenavi.admission.locks');
    }

    // --- read-only port for other contexts' replay projections ----------------

    async finishedSubmitRecords(domainId: string) {
        // Practice leaderboard replay needs identity, verdict and the ordering
        // timestamp only. `code`, previews, run output/input and every other
        // `codenavi` field must stay in the store rather than be fetched.
        return this.records
            .find({
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .project({ uid: 1, pid: 1, 'codenavi.createdAt': 1, 'codenavi.verdict': 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
    }

    async hasSolvedSubmission(domainId: string, uid: number, problemId: number) {
        return this.records.findOne(
            {
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            },
            { projection: { _id: 1 } },
        );
    }

    async hasSubmission(domainId: string, uid: number, problemId: number) {
        return this.records.findOne(
            { domainId, uid, pid: problemId, 'codenavi.purpose': 'submit' },
            { projection: { _id: 1 } },
        );
    }

    async acceptedStarRows(domainId: string, uid: number, problemId: number) {
        return this.records
            .find({
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            })
            .project({ 'codenavi.stars': 1 })
            .sort({ 'codenavi.stars': -1 })
            .limit(100)
            .toArray();
    }

    async scoreboardRecords(domainId: string, contest: any) {
        return this.records
            .find({
                domainId,
                pid: { $in: contest.problemIds },
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.createdAt': { $gte: contest.startAt, $lt: contest.endAt },
            })
            .project({ _id: 1, uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
    }

    async finishedCampaignRecords(domainId: string, uid: number, pillars: string[]) {
        return this.allRecordsByCreatedAt(
            {
                domainId,
                uid,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.mode': { $in: pillars },
            },
            { pid: 1, 'codenavi.stars': 1, 'codenavi.mode': 1, 'codenavi.createdAt': 1 },
        );
    }

    async weeklyCampaignRecords(domainId: string, modes: string[], problemIds: number[], start: Date, end: Date) {
        if (!problemIds.length) return [];
        // Served by the existing { domainId, purpose, lifecycle, createdAt, _id } index.
        return this.allRecordsByCreatedAt(
            {
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
                'codenavi.mode': { $in: modes },
                pid: { $in: problemIds },
                'codenavi.createdAt': { $gte: start, $lt: end },
            },
            { uid: 1, pid: 1, 'codenavi.stars': 1, 'codenavi.createdAt': 1 },
        );
    }

    /**
     * Keyset pages on (createdAt, _id) instead of a fixed row cap: a fixed limit silently drops
     * the newest records once a user or a busy week exceeds it, corrupting max-star replay.
     */
    private async allRecordsByCreatedAt(filter: Record<string, any>, projection: Record<string, 0 | 1>) {
        const PAGE_SIZE = 1000;
        const out: any[] = [];
        let lastCreatedAt: Date | null = null;
        let lastId: any = null;
        for (;;) {
            const pageFilter = lastId === null
                ? filter
                : {
                      $and: [
                          filter,
                          {
                              $or: [
                                  { 'codenavi.createdAt': { $gt: lastCreatedAt } },
                                  { 'codenavi.createdAt': lastCreatedAt, _id: { $gt: lastId } },
                              ],
                          },
                      ],
                  };
            const page = await this.records
                .find(pageFilter)
                .project(projection)
                .sort({ 'codenavi.createdAt': 1, _id: 1 })
                .limit(PAGE_SIZE)
                .toArray();
            out.push(...page);
            if (page.length < PAGE_SIZE) break;
            const last: any = page[page.length - 1];
            if (!(last?.codenavi?.createdAt instanceof Date) || last._id === undefined) break;
            lastCreatedAt = last.codenavi.createdAt;
            lastId = last._id;
        }
        return out;
    }

    async createIndexes() {
        await this.dropSupersededIndexes();
        await Promise.all([
            this.histories.createIndex({ rid: 1, 'codenavi.generation': 1 }, { unique: true }),
            this.operations.createIndex({ domainId: 1, uid: 1, purpose: 1, keyHash: 1 }, { unique: true }),
            this.operations.createIndex({ readyAt: 1, createdAt: 1 }),
            this.admissionLocks.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            this.records.createIndex(
                { domainId: 1, uid: 1, 'codenavi.createdAt': -1, _id: -1 },
                { name: 'codenavi_history_cursor_v1' },
            ),
            this.records.createIndex({ 'codenavi.lifecycle': 1, 'codenavi.leaseUntil': 1 }),
            this.records.createIndex({ domainId: 1, 'codenavi.purpose': 1, pid: 1, 'codenavi.createdAt': 1 }),
            this.records.createIndex({
                domainId: 1,
                'codenavi.purpose': 1,
                'codenavi.lifecycle': 1,
                'codenavi.createdAt': 1,
                _id: 1,
            }),
        ]);
    }

    /**
     * An upgraded database may still carry an index this repository renamed. Leaving
     * it in place would pay for a superseded write path and hide a stale inventory, so
     * it is dropped at boot. A fresh install simply reports IndexNotFound.
     */
    private async dropSupersededIndexes() {
        const records: any = this.records;
        if (typeof records.dropIndex !== 'function') return;
        for (const name of SUPERSEDED_RECORD_INDEXES) {
            try {
                await records.dropIndex(name);
            } catch (error: any) {
                // Only absence is benign: a fresh database has no namespace (26),
                // an upgraded one may already lack the superseded index (27).
                const absent = error?.code === 26
                    || error?.codeName === 'NamespaceNotFound'
                    || error?.code === 27
                    || error?.codeName === 'IndexNotFound';
                if (!absent) throw error;
            }
        }
    }

    // --- admission lock (codenavi.admission.locks) ---------------------------

    /** Insert-style acquisition; resolves false when another owner holds the lock (duplicate key). */
    async tryInsertAdmissionLock(lockId: string, owner: string, expiresAt: Date): Promise<boolean> {
        try {
            await this.admissionLocks.insertOne({ _id: lockId, owner, expiresAt, createdAt: date() });
            return true;
        } catch (error: any) {
            if (error?.code !== 11000) throw error;
            return false;
        }
    }

    /** Take over an expired lock; resolves the post-update document (null when nobody expired). */
    async takeOverExpiredAdmissionLock(lockId: string, owner: string, expiresAt: Date) {
        return this.admissionLocks.findOneAndUpdate(
            { _id: lockId, expiresAt: { $lte: date() } },
            { $set: { owner, expiresAt, updatedAt: date() } },
            { returnDocument: 'after' },
        );
    }

    /** The live lock document owned by `owner`, or null when ownership was lost. */
    async findLiveAdmissionLock(lockId: string, owner: string) {
        return this.admissionLocks.findOne({ _id: lockId, owner, expiresAt: { $gt: date() } });
    }

    async renewAdmissionLock(lockId: string, owner: string, expiresAt: Date) {
        await this.admissionLocks.updateOne(
            { _id: lockId, owner },
            { $set: { expiresAt, updatedAt: date() } },
        );
    }

    async releaseAdmissionLock(lockId: string, owner: string) {
        return this.admissionLocks.deleteOne({ _id: lockId, owner });
    }

    // --- idempotency ledger (codenavi.operations) -----------------------------

    async findOperationByKey(domainId: string, uid: number, purpose: string, keyHash: string) {
        return this.operations.findOne({ domainId, uid, purpose, keyHash });
    }

    /**
     * Admission evidence for a game budget hold: the submit operation admitted
     * under this key hash, projected to the receipt and its charged budget unit.
     * Uses the existing unique { domainId, uid, purpose, keyHash } index.
     */
    async submitAdmissionByKeyHash(
        domainId: string,
        uid: number,
        keyHash: string,
    ): Promise<{ recordId: string; quotaUnitRef?: string } | null> {
        const operation = await this.operations.findOne(
            { domainId, uid, purpose: 'submit', keyHash },
            { projection: { recordId: 1, quotaUnitRef: 1 } },
        );
        if (operation?.recordId === undefined || operation?.recordId === null) return null;
        return {
            recordId: String(operation.recordId),
            ...(typeof operation.quotaUnitRef === 'string' && operation.quotaUnitRef
                ? { quotaUnitRef: operation.quotaUnitRef }
                : {}),
        };
    }

    /** Durable reservation insert; resolves false when a racer won the same key (duplicate key). */
    async insertPendingOperation(operation: any): Promise<boolean> {
        try {
            await this.operations.insertOne(operation);
            return true;
        } catch (error: any) {
            if (error.code !== 11000) throw error;
            return false;
        }
    }

    /** Per-user active records and unmaterialized operations (checked under Tier-1 user lock). */
    async userAdmissionQuotaSnapshot(domainId: string, uid: number) {
        const activeFilter = { domainId, uid, 'codenavi.lifecycle': { $in: domain.ACTIVE } };
        const pendingOperationFilter = { domainId, uid, pendingRecord: { $exists: true } };
        return Promise.all([
            this.records.countDocuments(activeFilter),
            this.operations.countDocuments(pendingOperationFilter),
        ]);
    }

    /** Global active records and unmaterialized operations (checked under Tier-2 global lock). */
    async globalAdmissionQuotaSnapshot() {
        const activeFilter = { 'codenavi.lifecycle': { $in: domain.ACTIVE } };
        const pendingOperationFilter = { pendingRecord: { $exists: true } };
        return Promise.all([
            this.records.countDocuments(activeFilter),
            this.operations.countDocuments(pendingOperationFilter),
        ]);
    }

    /**
     * Combined four-counter admission snapshot retained for compatibility with
     * callers inspecting the full quota view at once.
     */
    async admissionQuotaSnapshot(domainId: string, uid: number) {
        const [[pending, pendingOperations], [userPending, userPendingOperations]] = await Promise.all([
            this.globalAdmissionQuotaSnapshot(),
            this.userAdmissionQuotaSnapshot(domainId, uid),
        ]);
        return [pending, userPending, pendingOperations, userPendingOperations] as const;
    }

    /** Marks a reservation materialized: stamps readyAt and drops the pending snapshot. */
    async markOperationReady(operationId: any) {
        await this.operations.updateOne(
            { _id: operationId },
            { $set: { readyAt: date() }, $unset: { pendingRecord: '' } },
        );
    }

    // --- records ---------------------------------------------------------------

    /** The record a reservation points at, scoped to its owner (replay/read path). */
    async findRecordForOperation(recordId: any, domainId: string, uid: number) {
        return this.records.findOne({ _id: recordId, domainId, uid });
    }

    async findRecordById(recordId: any) {
        return this.records.findOne({ _id: recordId });
    }

    /** Materializes a reservation snapshot exactly once; a racer's insert is ignored. */
    async insertPendingRecord(recordId: any, pendingRecord: any) {
        await ignoringDuplicateKey(() => this.records.updateOne(
            { _id: recordId },
            { $setOnInsert: pendingRecord },
            { upsert: true },
        ));
    }

    /** Owner-scoped record read; only codenavi-era records are visible. */
    async findOwnedRecord(recordId: any, domainId: string) {
        return this.records.findOne({
            _id: recordId,
            domainId,
            codenavi: { $exists: true },
        });
    }

    async findHistoryPage(domainId: string, uid: number, problemId: number | undefined, page: number, pageSize: number) {
        const query = {
            domainId,
            uid,
            codenavi: { $exists: true },
            ...(problemId ? { pid: problemId } : {}),
        };
        const [records, total] = await Promise.all([
            // Newest-first is served by codenavi_history_cursor_v1 (createdAt -1, _id -1).
            // `code` is up to SUBMIT_BODY_BYTES and only the owner/staff detail read needs it.
            this.records
                .find(query)
                .project({ code: 0 })
                .sort({ 'codenavi.createdAt': -1, _id: -1 })
                .skip((page - 1) * pageSize)
                .limit(pageSize)
                .toArray(),
            this.records.countDocuments(query),
        ]);
        return { records, total };
    }

    /**
     * Cancellation CAS: only the exact generation still in an active lifecycle
     * may be canceled; the generation and sequence fence forward together and
     * any lease is dropped so a stale worker cannot finalize over the cancel.
     */
    async cancelActiveRecord(domainId: string, before: any, running: boolean) {
        const c = before.codenavi;
        return this.records.findOneAndUpdate(
            {
                _id: before._id,
                domainId,
                'codenavi.generation': c.generation,
                'codenavi.lifecycle': { $in: domain.ACTIVE },
            },
            {
                $set: {
                    status: STATUS.STATUS_CANCELED,
                    score: 0,
                    'codenavi.lifecycle': 'canceled',
                    'codenavi.updatedAt': date(),
                    'codenavi.cleanupPending': running,
                    'codenavi.cleanupAttemptId': c.attemptId,
                },
                $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                $unset: { 'codenavi.leaseHash': '', 'codenavi.leaseUntil': '' },
            },
            { returnDocument: 'after' },
        );
    }

    // --- rejudge ----------------------------------------------------------------

    /** Snapshots the outgoing attempt into record.histories under its queue id. */
    async archiveRecordSnapshot(old: any) {
        await this.histories.updateOne(
            { rid: old._id, 'codenavi.generation': old.codenavi.generation },
            { $setOnInsert: { ...old, _id: queueId(old._id, old.codenavi.generation), rid: old._id } },
            { upsert: true },
        );
    }

    /**
     * Requeue CAS: only the exact generation/lifecycle read by the use case may
     * be reset; generation and sequence fence forward together and every
     * verdict-scoped field of the outgoing attempt is cleared.
     */
    async resetRecordForRejudge(old: any, revision: any, execution: any, custom: boolean) {
        return this.records.findOneAndUpdate(
            {
                _id: old._id,
                'codenavi.generation': old.codenavi.generation,
                'codenavi.lifecycle': old.codenavi.lifecycle,
            },
            {
                $set: {
                    status: STATUS.STATUS_WAITING,
                    score: 0,
                    time: 0,
                    memory: 0,
                    judgeAt: null,
                    rejudged: true,
                    'codenavi.lifecycle': 'queued',
                    'codenavi.attemptId': randomUUID(),
                    'codenavi.retryCount': 0,
                    'codenavi.revisionId': revision._id,
                    'codenavi.revisionDigest': revision.digest,
                    ...(old.codenavi.purpose === 'run'
                        ? { 'codenavi.runKind': custom ? 'custom' : 'samples' }
                        : {}),
                    ...(custom
                        ? {
                              'codenavi.customInput': execution.customInput,
                              'codenavi.customInputDigest': domain.digest(execution.customInput),
                          }
                        : {}),
                    'codenavi.mode': revision.manifest.mode,
                    'codenavi.updatedAt': date(),
                },
                $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                $unset: {
                    'codenavi.verdict': '',
                    'codenavi.reasonCode': '',
                    'codenavi.preview': '',
                    'codenavi.systemDesignPreview': '',
                    'codenavi.designPatternPreview': '',
                    'codenavi.stars': '',
                    'codenavi.monthlyCostUsd': '',
                    'codenavi.executionStatus': '',
                    'codenavi.runOutput': '',
                    ...(!custom ? { 'codenavi.customInput': '', 'codenavi.customInputDigest': '' } : {}),
                    ...(old.codenavi.purpose !== 'run' ? { 'codenavi.runKind': '' } : {}),
                },
            },
            { returnDocument: 'after' },
        );
    }
}
