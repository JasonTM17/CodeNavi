export interface Executor {
    execute: (job: any, signal: AbortSignal) => Promise<any>;
    version: string;
    runtimeDigest: string;
    verified: boolean;
    cancellationSafe: boolean;
    customRunVerified?: boolean;
    evidenceRef: string;
}
