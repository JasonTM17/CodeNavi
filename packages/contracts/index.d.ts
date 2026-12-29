export const CONTRACT_VERSION: 1;
export type ExecutionMode = 'stdin_stdout' | 'function' | 'class_sequence' | 'sql_query' | 'system_design' | 'design_pattern';
export type AlgorithmMode = 'stdin_stdout' | 'function' | 'class_sequence';
export type RuntimeId = 'cpp' | 'python' | 'java' | 'javascript' | 'postgresql' | 'mysql' | 'sysdesign_sim';
export type Verdict = 'AC' | 'WA' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'SE';
export type Purpose = 'run' | 'submit' | 'validate';
export const EXECUTION_MODES: readonly ExecutionMode[];
export const ALGORITHM_MODES: readonly AlgorithmMode[];
export const RUNTIMES: readonly RuntimeId[];
export const VERDICTS: readonly Verdict[];
export const PURPOSES: readonly Purpose[];
/** A declared table for a specific contract version. Canonical tables only name
 * published RuntimeIds; a candidate table may name an unreleased id. */
export type ModeRuntimeTable = Readonly<Record<string, readonly string[]>>;
export interface ModeRuntimePair {
    readonly mode: AlgorithmMode;
    readonly runtime: string;
}
/** Frozen canonical mode -> runtime table; every enforcement point reads this. */
export const MODE_RUNTIMES: Readonly<Record<ExecutionMode, readonly RuntimeId[]>>;
export function runtimesForMode(mode: string, table?: ModeRuntimeTable): readonly string[];
export function assertModeRuntimePair(mode: string, runtimeId: string, table?: ModeRuntimeTable): void;
export function algorithmModeRuntimePairs(table?: ModeRuntimeTable): readonly ModeRuntimePair[];
export interface AttemptIdentity {
    recordId: string;
    domainId: string;
    attemptId: string;
    generation: number;
    leaseToken: string;
    sequence: number;
}
export interface SubmissionRequest {
    problemId: number;
    revisionId: string;
    runtimeId: RuntimeId;
    source: string;
    idempotencyKey: string;
    input?: unknown;
}
export interface PublicResult {
    verdict: Verdict;
    reasonCode?: string;
    timeMs?: number;
    memoryKiB?: number;
    passed?: number;
    total?: number;
}
/** Custom output belongs only to an owner/staff-authorized algorithm Run detail.
 * Generic verdict consumers, SQL, Submit, and author validation remain graded. */
export interface RunOutputText { text: string; bytes: number; truncated: boolean }
export interface CustomRunOutput { stdout: RunOutputText; result?: RunOutputText }
export type CustomRunResult = {
    verdict: null;
    executionStatus: 'completed';
    reasonCode: 'CUSTOM_RUN_COMPLETED';
    timeMs: number;
    memoryKiB: number;
    runOutput: CustomRunOutput;
} | {
    verdict: Exclude<Verdict, 'AC' | 'WA'>;
    executionStatus: 'failed';
    reasonCode: string;
    timeMs: number;
    memoryKiB: number;
};
export interface SystemDesignWavePreview {
    waveId: string;
    title?: string;
    visibility: 'public' | 'hidden';
    passed: boolean;
    reasonCode?: string;
    p95LatencyMs?: number;
    p99LatencyMs?: number;
    errorRate?: number;
    availability?: number;
    throughputRps?: number;
    monthlyCostUsd?: number;
}
export interface SystemDesignTimelineTick {
    tick: number;
    waveId?: string;
    visibility?: 'public' | 'hidden';
    rps?: number;
    deliveredRps?: number;
    droppedRps?: number;
    p95LatencyMs?: number;
    p99LatencyMs?: number;
    errorRate?: number;
    queueDepth?: number;
    cacheHitRate?: number;
    cpuUtilization?: number;
    circuitOpen?: boolean;
    overloadedNodeIds?: readonly string[];
}
export interface SystemDesignPreview {
    stars?: number;
    monthlyCostUsd?: number;
    sloMet?: boolean;
    bottleneckNodeId?: string | null;
    nodeLoad?: Readonly<Record<string, unknown>>;
    summary?: {
        p50LatencyMs?: number;
        p95LatencyMs?: number;
        p99LatencyMs?: number;
        errorRate?: number;
        availability?: number;
        throughputRps?: number;
        droppedRps?: number;
        cacheHitRate?: number;
        queueDepthPeak?: number;
    };
    waves?: readonly SystemDesignWavePreview[];
    timeline?: readonly SystemDesignTimelineTick[];
}
export interface DesignPatternPhasePreview {
    passed: boolean;
    passedCount?: number;
    totalCount?: number;
    reasonCode?: string;
}
export interface DesignPatternStructuralCheckPreview {
    ruleId: string;
    kind: string;
    passed: boolean;
    message?: string;
}
export interface DesignPatternPreview {
    patternId?: string;
    phases?: {
        phaseA?: DesignPatternPhasePreview;
        phaseB?: DesignPatternPhasePreview;
        phaseC?: DesignPatternPhasePreview;
    };
    structuralChecks?: readonly DesignPatternStructuralCheckPreview[];
    behavioralSummary?: {
        publicPassed: number;
        publicTotal: number;
        extensionPointsVerified?: boolean;
    };
    metrics?: {
        cyclomaticComplexity?: number;
        couplingScore?: number;
        branchCount?: number;
        interfaceCount?: number;
        scoreDelta?: number;
    };
}
export class ContractError extends Error { code: string; field: string }
export function validateIdentity(value: unknown): Readonly<AttemptIdentity>;
export function parseSubmissionRequest(value: unknown): Readonly<SubmissionRequest>;
export function canonicalJson(value: unknown): string;
export function sha256(value: unknown): string;
export function safePublicResult(value: unknown, purpose?: Purpose): Readonly<PublicResult>;
export function sanitizeSystemDesignPreview(value: unknown, purpose?: Purpose): Readonly<SystemDesignPreview>;
export function sanitizeDesignPatternPreview(value: unknown, purpose?: Purpose): Readonly<DesignPatternPreview>;
