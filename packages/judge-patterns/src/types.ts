import type { DesignPatternPreview, Purpose, Verdict } from '@codenavi/contracts';

export type PatternRuntime = 'cpp' | 'python' | 'java' | 'javascript';
export const PATTERN_RUNTIMES: readonly PatternRuntime[] = ['cpp', 'python', 'java', 'javascript'];

export type StructuralRuleKind =
    | 'require_declarations'
    | 'forbid_type_dispatch'
    | 'forbid_concrete_coupling'
    | 'require_delegation'
    | 'require_encapsulation';

export interface RequiredMethodSpec {
    name: string;
    owner?: string;
}

export interface StructuralRule {
    id: string;
    kind: StructuralRuleKind;
    description?: string;
    reasonCode?: string;
    // require_declarations
    classes?: Array<string | string[]>;
    abstractOrInterface?: Array<string | string[]>;
    methods?: Array<string | RequiredMethodSpec>;
    minInterfaces?: number;
    minClasses?: number;
    // forbid_type_dispatch
    targets?: string[];
    excludeTargets?: string[];
    discriminators?: string[];
    forbidInstanceof?: boolean;
    // forbid_concrete_coupling
    fromClasses?: string[];
    fromFunctions?: string[];
    forbiddenConcretes?: string[];
    // require_delegation
    collaboratorTypes?: string[];
    delegatedMethods?: string[];
    requireFieldOrMember?: boolean;
    requirePolymorphicCall?: boolean;
    minSubclasses?: Array<{ base: string; count: number }>;
    // require_encapsulation
    classesToCheck?: string[];
    requirePrivateFields?: boolean;
    requirePrivateConstructor?: boolean;
    forbiddenPublicFields?: string[];
    requireAccessorsOrMethods?: string[];
}

export interface CppDriverSnippet {
    decl?: string;
    body: string;
}

export interface JavaDriverSnippet {
    decl?: string;
    body: string;
}

export type RuntimeDriverMap = {
    cpp: string | CppDriverSnippet;
    python: string;
    java: string | JavaDriverSnippet;
    javascript: string;
};

export type LocalizedText = string | { vi: string; en: string };

export interface DesignPatternPhaseSpec {
    title: LocalizedText;
    description?: LocalizedText;
    totalCount: number;
    hidden?: boolean;
    driver?: RuntimeDriverMap;
    harness?: RuntimeDriverMap;
}

export interface DesignPatternSpec {
    version: 1;
    patternId: string;
    patternName: string;
    patternFamily: 'creational' | 'structural' | 'behavioral' | 'resilience';
    antiPattern: string | { name: LocalizedText; smell: LocalizedText; symptoms?: LocalizedText[] };
    umlGraph: Record<string, unknown>;
    sequenceSteps: unknown[];
    tradeoffs: Record<string, unknown> | unknown[];
    structuralRules: StructuralRule[];
    phases: {
        phaseA: DesignPatternPhaseSpec;
        phaseB: DesignPatternPhaseSpec;
        phaseC?: DesignPatternPhaseSpec;
    };
    hiddenTestVectors?: unknown[];
    ocpProbeHarnesses?: RuntimeDriverMap;
}

export interface StructuralCheckOutcome {
    ruleId: string;
    kind: StructuralRuleKind;
    passed: boolean;
    reasonCode?: string;
    message: string;
}

export interface PatternStaticMetrics {
    cyclomaticComplexity: number;
    couplingScore: number;
    branchCount: number;
    interfaceCount: number;
    scoreDelta: number;
}

export interface StructuralAnalysisResult {
    passed: boolean;
    reasonCode?: string;
    checks: StructuralCheckOutcome[];
    metrics: PatternStaticMetrics;
    strippedCode: string;
}

export interface HarnessPlan {
    version: 'codenavi-patterns-harness/1';
    runtime: PatternRuntime;
    nonce: string;
    purpose: Purpose;
    files: Record<string, string>;
    sourceFile: string;
    driverFile: string;
    entrypoint: string;
    compileArgv?: string[];
    runArgv: string[];
    expectedPhases: Array<'A' | 'B' | 'C'>;
}

export interface ExecutionLimits {
    cpuMs: number;
    wallMs: number;
    memoryMb: number;
    pids: number;
    outputBytes: number;
    compileMs: number;
    maxSourceBytes: number;
}

export interface PatternSandboxOutcome {
    verdict: 'OK' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'SE';
    stdout: string;
    stderr: string;
    timeMs: number;
    memoryKiB: number;
}

export interface PatternSandboxPort {
    readonly capabilities: {
        compileIsolation: boolean;
        runIsolation: boolean;
        cancellationSafe: boolean;
        completeLimits: boolean;
    };
    compile(plan: HarnessPlan, limits: ExecutionLimits, signal: AbortSignal): Promise<unknown>;
    run(compiled: unknown, stdin: string, limits: ExecutionLimits, signal: AbortSignal): Promise<PatternSandboxOutcome>;
    dispose(compiled: unknown): Promise<void>;
}

export interface DesignPatternJob {
    mode: 'design_pattern';
    runtimeId: PatternRuntime;
    source: string;
    purpose?: Purpose;
    execution: {
        designPattern: DesignPatternSpec;
        limits: ExecutionLimits;
        testcases?: unknown[];
    };
}

export interface DesignPatternExecutionResult {
    verdict: Verdict;
    reasonCode: string;
    timeMs: number;
    memoryKiB: number;
    passed: number;
    total: number;
    designPatternPreview: Readonly<DesignPatternPreview>;
}
