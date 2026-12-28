import { randomUUID } from 'node:crypto';
import { STATUS } from '../../../domain/constants.ts';
import type { SubmissionRepository } from './submission-repository.ts';

import domain from '../../../domain/bridge.ts';

const date = () => new Date();

const nativeStatus: Record<string, number> = {
    AC: STATUS.STATUS_ACCEPTED,
    WA: STATUS.STATUS_WRONG_ANSWER,
    CE: STATUS.STATUS_COMPILE_ERROR,
    RE: STATUS.STATUS_RUNTIME_ERROR,
    TLE: STATUS.STATUS_TIME_LIMIT_EXCEEDED,
    MLE: STATUS.STATUS_MEMORY_LIMIT_EXCEEDED,
    OLE: STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED,
    SE: STATUS.STATUS_SYSTEM_ERROR,
};

/** Semantic outcome assembled by judging and persisted under the attempt fence. */
export interface SubmissionFinalizeOutcome {
    custom: boolean;
    result: any;
    purpose: string;
    preview: any;
    systemDesignPreview: any;
    designPatternPreview: any;
    stars: number | undefined;
    monthlyCostUsd: number | undefined;
    engine?: { executorVersion?: string; runtimeDigest?: string };
}

/**
 * Submission-owned record/operation port consumed by judging. The composition
 * root injects this adapter instead of handing raw collections to another
 * context. Every lease/generation/attempt/sequence predicate remains here,
 * next to the submission persistence it protects.
 */
export class SubmissionRecordStore {
    private readonly repository: SubmissionRepository;
    private readonly replayReservation: (operation: any) => Promise<void>;

    constructor(
        repository: SubmissionRepository,
        replayReservation: (operation: any) => Promise<void>,
    ) {
        this.repository = repository;
        this.replayReservation = replayReservation;
    }

    async materializeOperation(operation: any): Promise<void> {
        return this.replayReservation(operation);
    }

    async findPendingOperations(limit: number): Promise<any[]> {
        return this.repository.operations
            .find({ readyAt: { $exists: false } })
            .limit(limit)
            .toArray();
    }

    async claimQueuedRecord(task: any, leaseToken: string, leaseMs: number, now: Date): Promise<any | null> {
        return this.repository.records.findOneAndUpdate(
            domain.claimFilter(task.rid, task.domainId, task.generation, now),
            {
                $set: {
                    'codenavi.lifecycle': 'preparing',
                    'codenavi.leaseHash': domain.tokenHash(leaseToken),
                    'codenavi.leaseUntil': new Date(+now + leaseMs),
                    'codenavi.updatedAt': now,
                    status: STATUS.STATUS_FETCHED,
                },
                $inc: { 'codenavi.sequence': 1, 'codenavi.retryCount': 1 },
            },
            { returnDocument: 'after' },
        );
    }

    async renewRecordLease(record: any, leaseToken: string, leaseMs: number) {
        const c = record.codenavi;
        return this.repository.records.updateOne(
            {
                _id: record._id,
                domainId: record.domainId,
                'codenavi.generation': c.generation,
                'codenavi.attemptId': c.attemptId,
                'codenavi.leaseHash': domain.tokenHash(leaseToken),
                'codenavi.leaseUntil': { $gt: date() },
                'codenavi.lifecycle': { $in: domain.ACTIVE },
            },
            { $set: { 'codenavi.leaseUntil': new Date(Date.now() + leaseMs) } },
        );
    }

    async markRecordRunning(identity: any, sequence: number) {
        return this.repository.records.updateOne(
            domain.fenceFilter(identity, date(), sequence),
            {
                $set: {
                    'codenavi.lifecycle': 'running',
                    'codenavi.sequence': sequence,
                    'codenavi.updatedAt': date(),
                    status: STATUS.STATUS_JUDGING,
                },
            },
        );
    }

    async findFencedRecord(identity: any, sequence: number): Promise<any | null> {
        return this.repository.records.findOne(domain.fenceFilter(identity, date(), sequence));
    }

    async finalizeFencedRecord(identity: any, sequence: number, outcome: SubmissionFinalizeOutcome): Promise<any | null> {
        const { custom, result, purpose, preview, systemDesignPreview, designPatternPreview, stars, monthlyCostUsd, engine } =
            outcome;
        return this.repository.records.findOneAndUpdate(
            domain.fenceFilter(identity, date(), sequence),
            {
                $set: {
                    status:
                        custom && result.verdict === null
                            ? STATUS.STATUS_IGNORED
                            : nativeStatus[result.verdict],
                    score: purpose === 'submit' && result.verdict === 'AC' ? 100 : 0,
                    time: result.timeMs,
                    memory: result.memoryKiB,
                    judgeAt: date(),
                    'codenavi.lifecycle': 'finished',
                    'codenavi.verdict': result.verdict,
                    'codenavi.reasonCode': result.reasonCode,
                    'codenavi.sequence': sequence,
                    'codenavi.updatedAt': date(),
                    ...(custom ? { 'codenavi.executionStatus': result.executionStatus } : {}),
                    ...(custom && result.runOutput ? { 'codenavi.runOutput': result.runOutput } : {}),
                    ...(preview ? { 'codenavi.preview': preview } : {}),
                    ...(systemDesignPreview ? { 'codenavi.systemDesignPreview': systemDesignPreview } : {}),
                    ...(designPatternPreview ? { 'codenavi.designPatternPreview': designPatternPreview } : {}),
                    ...(stars !== undefined ? { 'codenavi.stars': stars } : {}),
                    ...(monthlyCostUsd !== undefined ? { 'codenavi.monthlyCostUsd': monthlyCostUsd } : {}),
                    ...(engine?.executorVersion ? { 'codenavi.executorVersion': engine.executorVersion } : {}),
                    ...(engine?.runtimeDigest ? { 'codenavi.runtimeDigest': engine.runtimeDigest } : {}),
                },
                $unset: {
                    'codenavi.leaseHash': '',
                    'codenavi.leaseUntil': '',
                    ...(!preview ? { 'codenavi.preview': '' } : {}),
                    ...(!systemDesignPreview ? { 'codenavi.systemDesignPreview': '' } : {}),
                    ...(!designPatternPreview ? { 'codenavi.designPatternPreview': '' } : {}),
                    ...(stars === undefined ? { 'codenavi.stars': '' } : {}),
                    ...(monthlyCostUsd === undefined ? { 'codenavi.monthlyCostUsd': '' } : {}),
                    ...(!engine?.executorVersion ? { 'codenavi.executorVersion': '' } : {}),
                    ...(!engine?.runtimeDigest ? { 'codenavi.runtimeDigest': '' } : {}),
                    ...(!custom ? { 'codenavi.executionStatus': '' } : {}),
                    ...(!custom || !result.runOutput ? { 'codenavi.runOutput': '' } : {}),
                },
            },
            { returnDocument: 'after' },
        );
    }

    async markCleanupPending(recordId: any, domainId: string, attemptId: string): Promise<unknown> {
        return this.repository.records.updateOne(
            {
                _id: recordId,
                domainId,
                'codenavi.attemptId': attemptId,
            },
            { $set: { 'codenavi.cleanupPending': true, 'codenavi.cleanupAttemptId': attemptId } },
        );
    }

    async confirmCleanup(recordId: any, attemptId: string): Promise<{ modifiedCount?: number }> {
        return this.repository.records.updateOne(
            { _id: recordId, 'codenavi.cleanupAttemptId': attemptId },
            {
                $set: { 'codenavi.cleanupPending': false },
                $unset: { 'codenavi.cleanupAttemptId': '' },
            },
        );
    }

    async countCleanupPending(mode: string): Promise<number> {
        return this.repository.records.countDocuments({
            'codenavi.mode': mode,
            'codenavi.cleanupPending': true,
        });
    }

    async findExpiredLeaseRecords(limit: number): Promise<any[]> {
        return this.repository.records
            .find({
                'codenavi.lifecycle': { $in: domain.ACTIVE.filter((s: string) => s !== 'queued') },
                'codenavi.leaseUntil': { $lte: date() },
            })
            .limit(limit)
            .toArray();
    }

    async requeueExpiredRecord(old: any, exhausted: boolean): Promise<any | null> {
        const c = old.codenavi;
        return this.repository.records.findOneAndUpdate(
            {
                _id: old._id,
                'codenavi.generation': c.generation,
                'codenavi.leaseUntil': { $lte: date() },
                'codenavi.lifecycle': { $in: domain.ACTIVE },
            },
            {
                $set: {
                    status: exhausted ? STATUS.STATUS_SYSTEM_ERROR : STATUS.STATUS_WAITING,
                    'codenavi.lifecycle': exhausted ? 'finished' : 'queued',
                    'codenavi.attemptId': randomUUID(),
                    'codenavi.updatedAt': date(),
                    ...(exhausted ? { 'codenavi.verdict': 'SE', 'codenavi.reasonCode': 'WORKER_LOST' } : {}),
                    ...(exhausted && domain.isCustomRun(c)
                        ? { 'codenavi.executionStatus': 'failed' }
                        : {}),
                },
                $inc: { 'codenavi.generation': 1, 'codenavi.sequence': 1 },
                $unset: {
                    'codenavi.leaseHash': '',
                    'codenavi.leaseUntil': '',
                    'codenavi.runOutput': '',
                    ...(!exhausted || !domain.isCustomRun(c)
                        ? { 'codenavi.executionStatus': '' }
                        : {}),
                },
            },
            { returnDocument: 'after' },
        );
    }

    async findRecordById(recordId: any): Promise<any | null> {
        return this.repository.findRecordById(recordId);
    }

    async findQueuedRecords(limit: number): Promise<any[]> {
        return this.repository.records
            .find({ 'codenavi.lifecycle': 'queued' })
            .limit(limit)
            .toArray();
    }
}
