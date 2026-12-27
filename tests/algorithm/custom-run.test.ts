/** Pure validation and mocked orchestration only; no guest source is executed. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CUSTOM_RUN_LIMITS,
    CustomInputError,
    checkStructured,
    decodeStructuredResult,
    parseBoundedJSON,
    projectCustomRunOutput,
    sanitizeCustomRunOutput,
    stringifyWire,
    validateCustomInput,
} from '../../packages/judge-algorithm/src/index.ts';
import type { AlgorithmSpec, TypeSpec } from '../../packages/judge-algorithm/src/index.ts';
import {
    createAlgorithmExecutor,
    SandboxCleanupUnconfirmedError,
    SandboxExecutionError,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import type {
    AlgorithmJob,
    CustomRunSuccess,
    NativeSandboxPort,
    SandboxOutcome,
} from '../../apps/api/src/executors/algorithm-executor.ts';

const stdio: AlgorithmSpec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } };
const fn = (type: TypeSpec = 'int64'): AlgorithmSpec => ({
    version: 1,
    mode: 'function',
    invocation: { kind: 'function', functionName: 'solve' },
    parameters: [{ name: 'value', type }],
    returns: type,
    comparison: { kind: 'exact' },
});
const sequenceSpec: AlgorithmSpec = {
    version: 1,
    mode: 'class_sequence',
    className: 'Counter',
    constructorParameters: [{ name: 'initial', type: 'int32' }],
    methods: [
        { name: 'add', parameters: [{ name: 'amount', type: 'int32' }], returns: 'void' },
        { name: 'read', parameters: [], returns: 'int32' },
    ],
    comparison: { kind: 'exact' },
};
const sequence = { operations: ['Counter', 'add', 'read'], arguments: [[1], [2], []] };
const pairSpec: AlgorithmSpec = {
    ...fn({ kind: 'array', items: 'int32' }),
    parameters: [
        { name: 'values', type: { kind: 'array', items: 'int32' } },
        { name: 'target', type: 'int32' },
    ],
    comparison: { kind: 'property', checkerId: 'pair-indices-v1' },
};
const tag = (value: string) => ({ $int64: value });
const frame = (value: unknown) => stringifyWire({ protocol: 1, value });
const limits = { cpuMs: 1000, wallMs: 3000, memoryMb: 256, pids: 32, outputBytes: 1048576, compileMs: 10000, maxSourceBytes: 262144 };
const capabilities = { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true, customRunVerified: true };
const outcome = (overrides: Partial<SandboxOutcome> = {}): SandboxOutcome => ({
    verdict: 'OK',
    stdout: '',
    timeMs: 2,
    memoryKiB: 100,
    ...overrides,
});
const job = (algorithm: AlgorithmSpec = stdio, customInput: unknown = ''): AlgorithmJob => ({
    purpose: 'run',
    mode: algorithm.mode,
    runtimeId: 'python',
    source: 'TRUSTED_TEST_TOKEN_NEVER_EXECUTED',
    execution: { algorithm, limits, runKind: 'custom', customInput },
});

function mockPort(result = outcome(), overrides: Partial<NativeSandboxPort> = {}) {
    const calls: string[] = [];
    const inputs: string[] = [];
    const plans: unknown[] = [];
    const port: NativeSandboxPort = {
        capabilities: { ...capabilities },
        compile: async (plan) => {
            calls.push('compile');
            plans.push(plan);
            return {};
        },
        run: async (_compiled, input) => {
            calls.push('run');
            inputs.push(input);
            return result;
        },
        dispose: async () => {
            calls.push('dispose');
        },
        ...overrides,
    };
    return { port, calls, inputs, plans, execute: createAlgorithmExecutor(port) };
}

async function success(mock: ReturnType<typeof mockPort>, value: AlgorithmJob): Promise<CustomRunSuccess> {
    const result = await mock.execute(value, new AbortController().signal);
    assert.equal(result.verdict, null);
    assert.ok('executionStatus' in result && result.executionStatus === 'completed' && 'runOutput' in result);
    assert.ok(!('passed' in result) && !('total' in result));
    return result;
}

test('custom inputs retain int64 extremes, signed zero and explicit null without coercion', () => {
    for (const value of ['-9223372036854775808', '9223372036854775807', '9007199254740993']) {
        assert.deepEqual(validateCustomInput(fn(), [tag(value)]), [tag(value)]);
    }
    assert.ok(Object.is((validateCustomInput(fn('float64'), [-0]) as number[])[0], -0));
    assert.deepEqual(validateCustomInput(fn({ kind: 'nullable', value: 'int32' }), [null]), [null]);
    for (const input of [[], [1], [tag('01')], [tag('9223372036854775808')], Array(1), undefined]) {
        assert.throws(() => validateCustomInput(fn(), input), (error: any) => error instanceof CustomInputError && error.code === 'INVALID_CUSTOM_INPUT');
    }
});

test('whole custom input budget includes JSON framing, escaping and all parameters', () => {
    assert.equal(validateCustomInput(stdio, 'a'.repeat(65534)), 'a'.repeat(65534));
    assert.throws(() => validateCustomInput(stdio, 'a'.repeat(65535)));
    assert.throws(() => validateCustomInput(stdio, '\0'.repeat(11000)));
    const aggregate: AlgorithmSpec = {
        ...fn('string'),
        parameters: [
            { name: 'a', type: 'string' },
            { name: 'b', type: 'string' },
        ],
    };
    assert.throws(() => validateCustomInput(aggregate, ['a'.repeat(33000), 'b'.repeat(33000)]));
    assert.throws(() => validateCustomInput({ ...stdio, limits: { maxBytes: 20 } }, 'x'.repeat(19)));
    for (const input of ['\ud800', '\udc00']) assert.throws(() => validateCustomInput(stdio, input));
});

test('custom inputs apply list/tree normalization and exact class allowlists before execution', () => {
    const tree = fn({ kind: 'binary_tree', items: 'int32' });
    assert.deepEqual(validateCustomInput(tree, [[1, null, 2, null, null]]), [[1, null, 2]]);
    assert.throws(() => validateCustomInput(tree, [[1, null, null, 2]]));
    assert.deepEqual(validateCustomInput(fn({ kind: 'linked_list', items: 'int32' }), [[2, 2, 1]]), [[2, 2, 1]]);
    assert.deepEqual(validateCustomInput(sequenceSpec, sequence), sequence);
    for (const input of [
        { operations: ['Counter', 'unknown'], arguments: [[1], []] },
        { operations: ['read'], arguments: [[]] },
        { operations: ['Counter'], arguments: Array(1) },
        { ...sequence, expected: [null, null, 3] },
    ]) {
        assert.throws(() => validateCustomInput(sequenceSpec, input));
    }
});

test('structured decoding checks type and protocol but never applies a correctness or property oracle', () => {
    const input = [[2, 3], 5];
    const invalidPair = [0, 0];
    assert.deepEqual(decodeStructuredResult(pairSpec, input, frame(invalidPair)), { value: invalidPair });
    assert.equal(checkStructured(pairSpec, input, frame(invalidPair), [0, 1]).verdict, 'WA');
    assert.deepEqual(decodeStructuredResult(fn(), [tag('1')], frame(tag('9'))), { value: tag('9') });
    for (const actual of [
        '{"protocol":1,"value":1}',
        '{"protocol":1,"value":{"$int64":"9"},"verdict":"AC"}',
        '{"protocol":1,"value":{"$int64":"9"},"value":{"$int64":"1"}}',
        '{}{}',
    ]) {
        assert.throws(() => decodeStructuredResult(fn(), [tag('1')], actual));
    }
    assert.throws(() => decodeStructuredResult(stdio, '', frame(1)));
});

test('structured decoding retains selected mutations and exact class result slots', () => {
    const mutation: AlgorithmSpec = {
        ...fn({ kind: 'array', items: 'int32' }),
        returns: 'int32',
        mutation: { kind: 'both', arguments: [0] },
    };
    const actual = { protocol: 1, value: 2, arguments: [[1, 2]] };
    assert.deepEqual(decodeStructuredResult(mutation, [[2, 1]], stringifyWire(actual)), { value: 2, arguments: [[1, 2]] });
    const onlyMutation: AlgorithmSpec = { ...mutation, mutation: { kind: 'arguments', arguments: [0] } };
    assert.deepEqual(decodeStructuredResult(onlyMutation, [[2, 1]], '{"protocol":1,"arguments":[[1,2]]}'), { arguments: [[1, 2]] });
    assert.throws(() => decodeStructuredResult(onlyMutation, [[2, 1]], stringifyWire(actual)));
    assert.deepEqual(decodeStructuredResult(sequenceSpec, sequence, frame([null, null, 999])), { value: [null, null, 999] });
    assert.throws(() => decodeStructuredResult(sequenceSpec, sequence, frame([null, 3])));
    assert.throws(() => decodeStructuredResult(sequenceSpec, sequence, frame([0, null, 3])));
});

test('custom previews separate debug stdout from typed result and preserve exact numeric wire values', () => {
    const result = projectCustomRunOutput(fn(), [tag('1')], { stdout: 'debug\n', actual: frame(tag('9007199254740993')) });
    assert.deepEqual(result.stdout, { text: 'debug\n', bytes: 6, truncated: false });
    assert.equal(result.result?.text, '{"value":{"$int64":"9007199254740993"}}');
    const float = projectCustomRunOutput(fn('float64'), [-0], { stdout: '', actual: '{"protocol":1,"value":-0}' });
    assert.equal(float.result?.text, '{"value":-0.0}');
    assert.ok(Object.is((parseBoundedJSON(float.result!.text) as any).value, -0));
    assert.throws(() => projectCustomRunOutput(fn(), [tag('1')], { stdout: '' }));
    assert.throws(() => projectCustomRunOutput(stdio, '', { stdout: Uint8Array.of(0xc3, 0x28) }));
    assert.throws(() => projectCustomRunOutput(stdio, '', { stdout: '\ud800' }));
});

test('preview limits truncate at UTF-8 boundaries while retaining full byte counts', () => {
    const output = `${'a'.repeat(16383)}🧭tail`;
    const result = projectCustomRunOutput(stdio, '', { stdout: output });
    assert.equal(result.stdout.text, 'a'.repeat(16383));
    assert.equal(result.stdout.bytes, Buffer.byteLength(output));
    assert.equal(result.stdout.truncated, true);
    const structured = projectCustomRunOutput(fn('string'), [''], { stdout: '', actual: frame('🧭'.repeat(10000)) });
    assert.ok(structured.result!.text.isWellFormed());
    assert.ok(Buffer.byteLength(structured.result!.text) <= CUSTOM_RUN_LIMITS.resultBytes);
    assert.equal(structured.result!.bytes, Buffer.byteLength(stringifyWire({ value: '🧭'.repeat(10000) })));
    assert.equal(structured.result!.truncated, true);
});

test('JSON-escaped whole preview stays under 64KiB even for control and escape floods', () => {
    for (const value of ['\0'.repeat(30000), '\\"'.repeat(25000), '🧭'.repeat(16000)]) {
        const result = projectCustomRunOutput(fn('string'), [''], { stdout: value, actual: frame(value) });
        assert.ok(Buffer.byteLength(JSON.stringify(result)) <= CUSTOM_RUN_LIMITS.previewBytes);
        assert.ok(Buffer.byteLength(result.stdout.text) <= CUSTOM_RUN_LIMITS.stdoutBytes);
        assert.ok(Buffer.byteLength(result.result!.text) <= CUSTOM_RUN_LIMITS.resultBytes);
        for (const part of [result.stdout, result.result!]) {
            assert.equal(part.truncated, part.bytes > Buffer.byteLength(part.text));
            assert.ok(part.text.isWellFormed());
        }
        assert.deepEqual(sanitizeCustomRunOutput(JSON.parse(JSON.stringify(result))), result);
    }
});

test('final preview sanitizer rejects extra keys and forged byte/truncation metadata', () => {
    const valid = { stdout: { text: 'ok', bytes: 2, truncated: false } };
    const normalized = sanitizeCustomRunOutput(valid);
    assert.deepEqual(normalized, valid);
    assert.notEqual(normalized, valid);
    assert.notEqual(normalized.stdout, valid.stdout);
    for (const value of [
        { ...valid, expected: 'hidden' },
        { ...valid, verdict: 'AC' },
        { stdout: { ...valid.stdout, raw: 'hidden' } },
        { stdout: { text: 'ok', bytes: 1, truncated: false } },
        { stdout: { text: 'ok', bytes: 3, truncated: false } },
        { stdout: { text: 'ok', bytes: 2, truncated: true } },
        { stdout: { text: '\ud800', bytes: 3, truncated: false } },
        { stdout: { text: '', bytes: 1048577, truncated: true } },
        { stdout: { text: '\0'.repeat(16384), bytes: 16384, truncated: false } },
        { stdout: valid.stdout, result: undefined },
    ]) {
        assert.throws(() => sanitizeCustomRunOutput(value));
    }
});

test('custom STDIO compiles once, runs once, disposes and returns output without grading', async () => {
    const mock = mockPort(outcome({ stdout: 'not a correct answer\n' }));
    const result = await success(mock, job(stdio, 'custom input\n'));
    assert.deepEqual(mock.calls, ['compile', 'run', 'dispose']);
    assert.deepEqual(mock.inputs, ['custom input\n']);
    assert.equal(result.runOutput.stdout.text, 'not a correct answer\n');
    assert.equal(result.reasonCode, 'CUSTOM_RUN_COMPLETED');
    assert.equal(result.timeMs, 2);
    assert.equal(result.memoryKiB, 100);
    assert.ok(!JSON.stringify(mock.plans).includes('not a correct answer'));
    assert.ok(!JSON.stringify(result).includes('TRUSTED_TEST_TOKEN'));
});

test('custom functions return semantically wrong but well-typed values without AC or WA', async () => {
    const mock = mockPort(outcome({ stdout: 'debug', actual: frame([0, 0]) }));
    const result = await success(mock, job(pairSpec, [[2, 3], 5]));
    assert.equal(result.runOutput.result?.text, '{"value":[0,0]}');
    assert.equal(result.runOutput.stdout.text, 'debug');
    assert.deepEqual(mock.inputs, ['[[2,3],5]']);
    const floats = mockPort(outcome({ actual: frame(-0) }));
    await success(floats, job(fn('float64'), [-0]));
    assert.deepEqual(floats.inputs, ['[-0.0]']);
});

test('custom classes execute one fresh sequence and preserve exact result slots', async () => {
    const mock = mockPort(outcome({ actual: frame([null, null, 999]) }));
    const result = await success(mock, job(sequenceSpec, sequence));
    assert.deepEqual(mock.calls, ['compile', 'run', 'dispose']);
    assert.equal(result.runOutput.result?.text, '{"value":[null,null,999]}');
});

test('custom admission rejects an expected answer, testcase list, missing input or wrong purpose before compile', async () => {
    for (const change of [
        { purpose: 'submit' },
        { purpose: 'validate' },
        { execution: { ...job().execution, testcases: [] } },
        { execution: { ...job().execution, expected: null } },
        { execution: { algorithm: stdio, limits, runKind: 'custom' } },
        { execution: { ...job().execution, customInput: undefined } },
    ]) {
        const mock = mockPort();
        const result = await mock.execute({ ...job(), ...change } as AlgorithmJob, new AbortController().signal);
        assert.equal(result.verdict, 'SE');
        assert.ok('executionStatus' in result && result.executionStatus === 'failed');
        assert.deepEqual(mock.calls, []);
    }
});

test('invalid custom input never returns a score, AC, counts or output before compile', async () => {
    const fixtures: Array<[AlgorithmSpec, unknown]> = [
        [stdio, '\ud800'],
        [fn(), [tag('01')]],
        [sequenceSpec, { operations: ['read'], arguments: [[]] }],
    ];
    for (const [algorithm, customInput] of fixtures) {
        const mock = mockPort();
        const result = await mock.execute(job(algorithm, customInput), new AbortController().signal);
        assert.equal(result.verdict, 'SE', algorithm.mode);
        assert.notEqual(result.verdict, 'AC', algorithm.mode);
        assert.equal((result as any).reasonCode, 'INVALID_CUSTOM_INPUT', algorithm.mode);
        assert.equal((result as any).executionStatus, 'failed', algorithm.mode);
        assert.ok(
            !('passed' in result) && !('total' in result) && !('runOutput' in result) && !('score' in result),
            algorithm.mode,
        );
        assert.deepEqual(mock.calls, [], algorithm.mode);
    }
});

test('custom capability is separately gated and does not disable checked sample runs', async () => {
    for (const customRunVerified of [undefined, false]) {
        const mock = mockPort(outcome({ stdout: 'match' }), { capabilities: { ...capabilities, customRunVerified } });
        const custom = await mock.execute(job(), new AbortController().signal);
        assert.ok('reasonCode' in custom);
        assert.equal(custom.reasonCode, 'CUSTOM_RUN_CAPABILITY_UNVERIFIED');
        assert.equal(custom.verdict, 'SE');
        assert.deepEqual(mock.calls, []);
        const checked = await mock.execute(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'not executed',
                purpose: 'run',
                execution: {
                    algorithm: stdio,
                    limits,
                    runKind: 'samples',
                    testcases: [{ id: 'public', input: '', expected: 'match', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        assert.equal(checked.verdict, 'AC');
        assert.ok('passed' in checked && checked.passed === 1);
        assert.ok(!('runOutput' in checked));
    }
});

for (const verdict of ['CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'] as const) {
    test(`custom ${verdict} remains an execution failure with no answer or counts`, async () => {
        const mock = mockPort(outcome({ verdict }));
        const result = await mock.execute(job(), new AbortController().signal);
        assert.equal(result.verdict, verdict);
        assert.ok('executionStatus' in result && result.executionStatus === 'failed');
        assert.ok(!('passed' in result) && !('total' in result) && !('runOutput' in result));
        assert.deepEqual(mock.calls, ['compile', 'run', 'dispose']);
    });
}

test('compile failure remains CE without running or disposing an absent artifact', async () => {
    const mock = mockPort(outcome(), {
        compile: async () => {
            throw new SandboxExecutionError('CE', 'private compiler output');
        },
    });
    const result = await mock.execute(job(), new AbortController().signal);
    assert.equal(result.verdict, 'CE');
    assert.deepEqual(mock.calls, []);
    assert.ok(!JSON.stringify(result).includes('private compiler output'));
});

test('custom malformed/missing structured output is RE, output flood is OLE', async () => {
    for (const actual of [undefined, 'not JSON', '{"protocol":1,"value":1}', '{"protocol":1,"value":{"$int64":"1"},"verdict":"AC"}']) {
        const mock = mockPort(outcome({ actual }));
        const result = await mock.execute(job(fn(), [tag('1')]), new AbortController().signal);
        assert.equal(result.verdict, 'RE');
        assert.ok('reasonCode' in result && result.reasonCode === 'INVALID_CUSTOM_RESULT');
        assert.deepEqual(mock.calls, ['compile', 'run', 'dispose']);
    }
    for (const [algorithm, customInput, result] of [
        [stdio, '', outcome({ stdout: 'a'.repeat(31) })],
        [fn(), [tag('1')], outcome({ actual: 'a'.repeat(31) })],
    ] as const) {
        const mock = mockPort(result);
        const request = job(algorithm, customInput);
        request.execution.limits = { ...limits, outputBytes: 30 };
        assert.equal((await mock.execute(request, new AbortController().signal)).verdict, 'OLE');
    }
});

test('unknown or grading statuses from a sandbox cannot produce a custom correctness verdict', async () => {
    for (const verdict of ['AC', 'WA', 'unknown']) {
        const mock = mockPort(outcome({ verdict: verdict as any }));
        assert.equal((await mock.execute(job(), new AbortController().signal)).verdict, 'SE');
    }
    for (const metrics of [{ timeMs: NaN }, { memoryKiB: -1 }]) {
        const mock = mockPort(outcome(metrics));
        assert.equal((await mock.execute(job(), new AbortController().signal)).verdict, 'SE');
    }
});

test('custom cancellation keeps the original abort reason after confirmed cleanup', async () => {
    const abort = new AbortController();
    const reason = new Error('cancel custom fixture');
    const mock = mockPort(outcome(), {
        run: async () => {
            abort.abort(reason);
            throw reason;
        },
    });
    await assert.rejects(mock.execute(job(), abort.signal), (error) => error === reason);
    assert.deepEqual(mock.calls, ['compile', 'dispose']);
});

test('custom cancellation cannot hide cleanup uncertainty or an artifact deletion failure', async () => {
    const abort = new AbortController();
    const uncertain = new SandboxCleanupUnconfirmedError('fixture lost ack');
    const mock = mockPort(outcome(), {
        run: async () => {
            abort.abort(new Error('cancel'));
            throw uncertain;
        },
    });
    await assert.rejects(mock.execute(job(), abort.signal), (error) => error === uncertain);
    const disposal = mockPort(outcome(), {
        dispose: async () => {
            throw new Error('fixture delete failed');
        },
    });
    await assert.rejects(
        disposal.execute(job(), new AbortController().signal),
        (error: any) => error.cleanupPending === true && error.code === 'WORKER_CLEANUP_UNCONFIRMED',
    );
});
