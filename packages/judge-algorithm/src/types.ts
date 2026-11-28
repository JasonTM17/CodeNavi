export type Runtime = 'cpp' | 'python' | 'java' | 'javascript';
export type ScalarType = 'boolean' | 'int32' | 'int64' | 'float64' | 'string' | 'null' | 'void';
export type TypeSpec = ScalarType
    | { kind: 'array'; items: TypeSpec }
    | { kind: 'nullable'; value: TypeSpec }
    | { kind: 'record'; fields: Record<string, TypeSpec> }
    | { kind: 'linked_list' | 'binary_tree'; items: TypeSpec };
export interface Parameter { name: string; type: TypeSpec }
export interface Method { name: string; parameters: Parameter[]; returns: TypeSpec }
export interface CodecLimits { maxBytes: number; maxDepth: number; maxElements: number; maxStringBytes: number; maxOperations: number }
export interface AlgorithmSpec {
    version: 1;
    mode: 'stdin_stdout' | 'function' | 'class_sequence';
    invocation?: { kind: 'function' | 'method'; functionName?: string; className?: string; methodName?: string; static?: boolean };
    parameters?: Parameter[];
    returns?: TypeSpec;
    className?: string;
    constructorParameters?: Parameter[];
    methods?: Method[];
    mutation?: { kind: 'none' | 'arguments' | 'both'; arguments: number[] };
    comparison: { kind: 'exact' | 'numeric' | 'property' | 'tokens'; absolute?: number; relative?: number; signedZero?: 'equal' | 'distinct'; checkerId?: string };
    limits?: Partial<CodecLimits>;
}
export interface HarnessPlan {
    version: 'codenavi-harness/1';
    runtime: Runtime;
    files: Record<string, string>;
    sourceFile: string;
    entrypoint: string;
    compileArgv?: string[];
    runArgv: string[];
    resultFile?: 'result.json';
}
export type Verdict = 'AC' | 'WA' | 'CE' | 'RE' | 'TLE' | 'MLE' | 'OLE' | 'SE';
export interface CheckResult { verdict: 'AC' | 'WA' | 'SE'; reason: string }
/** A display prefix, never an answer or authoritative verdict. */
export interface RunOutputText { text: string; bytes: number; truncated: boolean }
export interface AlgorithmRunOutput { stdout: RunOutputText; result?: RunOutputText }
export interface StructuredResult { value?: unknown; arguments?: unknown[] }
export const RUNTIMES: readonly Runtime[] = ['cpp', 'python', 'java', 'javascript'];
export const DEFAULT_CODEC_LIMITS: Readonly<CodecLimits> = Object.freeze({
    maxBytes: 1048576, maxDepth: 64, maxElements: 100000, maxStringBytes: 262144, maxOperations: 10000,
});
