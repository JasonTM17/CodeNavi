/** Semantic outcome a fenced finalize writes, assembled by the judging use case. */
export interface FinalizeOutcome {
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
 * Narrow submission-owned port consumed by judging. Implementations live beside
 * the submission persistence and are wired by the composition root; judging never
 * receives raw record or operation collections.
 */
export interface JudgingRecordStore {
    materializeOperation(operation: any): Promise<void>;
    findPendingOperations(limit: number): Promise<any[]>;
    claimQueuedRecord(task: any, leaseToken: string, leaseMs: number, now: Date): Promise<any | null>;
    renewRecordLease(record: any, leaseToken: string, leaseMs: number): Promise<{ matchedCount: number; modifiedCount: number }>;
    markRecordRunning(identity: any, sequence: number): Promise<{ matchedCount: number; modifiedCount: number }>;
    findFencedRecord(identity: any, sequence: number): Promise<any | null>;
    finalizeFencedRecord(identity: any, sequence: number, outcome: FinalizeOutcome): Promise<any | null>;
    markCleanupPending(recordId: any, domainId: string, attemptId: string): Promise<unknown>;
    confirmCleanup(recordId: any, attemptId: string): Promise<{ modifiedCount?: number }>;
    countCleanupPending(mode: string): Promise<number>;
    findExpiredLeaseRecords(limit: number): Promise<any[]>;
    requeueExpiredRecord(old: any, exhausted: boolean): Promise<any | null>;
    findRecordById(recordId: any): Promise<any | null>;
    findQueuedRecords(limit: number): Promise<any[]>;
}
