import {
    codecLimits,
    plain,
    stringifyWire,
    validateCustomInput,
    validateInput,
} from '@codenavi/algorithm';
import type { AlgorithmSpec } from '@codenavi/algorithm';

/** One type-checked testcase ready to execute and later compare with its expected value. */
export interface PreparedTestCase {
    readonly input: unknown;
    readonly expected: unknown;
    readonly encoded: string;
}

/** Validated custom Run input, retained both typed for projection and encoded for the sandbox. */
export interface PreparedCustomInput {
    readonly kind: 'custom';
    readonly customInput: unknown;
    readonly encodedInput: string;
}

/** Checked testcase list; expected values are carried untouched for the package checker. */
export interface PreparedTestCases {
    readonly kind: 'testcases';
    readonly cases: readonly PreparedTestCase[];
}

export type PreparedCasePlan = PreparedCustomInput | PreparedTestCases;

export type CasePlanRejectionCode = 'INVALID_CUSTOM_RUN_JOB' | 'INVALID_CUSTOM_INPUT';

/** Custom Run admission rejection mapped by the executor to its public failure shape. */
export class CasePlanRejectedError extends Error {
    readonly code: CasePlanRejectionCode;
    constructor(code: CasePlanRejectionCode) {
        super(`Algorithm case plan rejected: ${code}`);
        this.code = code;
    }
}

export interface CasePlanExecution {
    readonly runKind?: unknown;
    readonly customInput?: unknown;
    readonly testcases?: unknown;
}

const CUSTOM_RUN_KEYS = ['algorithm', 'limits', 'runKind', 'customInput'];

function encodeInput(spec: AlgorithmSpec, input: unknown): string {
    const encoded =
        typeof input === 'string' && spec.mode === 'stdin_stdout'
            ? input
            : stringifyWire(input, spec.limits);
    if (Buffer.byteLength(encoded) > codecLimits(spec.limits).maxBytes) {
        throw new Error('Input exceeds contract budget');
    }
    return encoded;
}

export function prepareCasePlan(
    spec: AlgorithmSpec,
    execution: CasePlanExecution,
    purpose?: string,
): PreparedCasePlan {
    plain(execution);
    if (execution.runKind === 'custom') {
        if (
            purpose !== 'run' ||
            !Object.hasOwn(execution, 'customInput') ||
            Object.keys(execution).some((key) => !CUSTOM_RUN_KEYS.includes(key))
        ) {
            throw new CasePlanRejectedError('INVALID_CUSTOM_RUN_JOB');
        }
        let customInput: unknown;
        try {
            customInput = validateCustomInput(spec, execution.customInput);
        } catch {
            throw new CasePlanRejectedError('INVALID_CUSTOM_INPUT');
        }
        return { kind: 'custom', customInput, encodedInput: encodeInput(spec, customInput) };
    }
    if (
        Object.hasOwn(execution, 'customInput') ||
        ![undefined, 'samples'].includes(execution.runKind as string | undefined)
    ) {
        throw new Error('Unexpected custom input or run kind');
    }
    if (
        !Array.isArray(execution.testcases) ||
        !execution.testcases.length ||
        execution.testcases.length > 10000
    ) {
        throw new Error('Invalid testcase count');
    }
    const cases = execution.testcases.map((testcase): PreparedTestCase => {
        const input = validateInput(spec, testcase.input);
        return {
            input,
            expected: testcase.expected,
            encoded: encodeInput(spec, input),
        };
    });
    return { kind: 'testcases', cases };
}
