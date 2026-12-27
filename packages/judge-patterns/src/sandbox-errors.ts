import type { Verdict } from '@codenavi/contracts';

export class PatternSandboxExecutionError extends Error {
    readonly verdict: Verdict;
    constructor(verdict: Verdict, message: string) {
        super(message);
        this.verdict = verdict;
    }
}

export class PatternSandboxCleanupError extends Error {
    readonly code = 'WORKER_CLEANUP_UNCONFIRMED';
    readonly cleanupPending = true;
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
    }
}
