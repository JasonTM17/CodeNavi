import type { HarnessPlan, Verdict } from '@codenavi/algorithm';

export interface ExecutionLimits {
    cpuMs: number;
    wallMs: number;
    memoryMb: number;
    pids: number;
    outputBytes: number;
    compileMs: number;
    maxSourceBytes: number;
}

export interface SandboxOutcome {
    verdict: 'OK' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'SE';
    stdout: string;
    actual?: string | Uint8Array;
    timeMs: number;
    memoryKiB: number;
}

export interface NativeSandboxPort {
    capabilities: {
        compileIsolation: boolean;
        runIsolation: boolean;
        cancellationSafe: boolean;
        completeLimits: boolean;
        customRunVerified?: boolean;
    };
    compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal): Promise<unknown>;
    run(compiled: unknown, input: string, limits: ExecutionLimits, signal: AbortSignal): Promise<SandboxOutcome>;
    dispose(compiled: unknown): Promise<void>;
}

export class SandboxExecutionError extends Error {
    verdict: Verdict;
    constructor(verdict: Verdict, message: string) {
        super(message);
        this.verdict = verdict;
    }
}

export class SandboxCleanupUnconfirmedError extends Error {
    readonly code = 'WORKER_CLEANUP_UNCONFIRMED';
    readonly cleanupPending = true;
    constructor(message: string, cause?: unknown) {
        super(message, { cause });
    }
}
