import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
    checkStructured,
    codecLimits,
    generateHarness,
    parseBoundedJSON,
    RUNTIMES,
    validateAlgorithmSpec,
    validateInput,
    validateTyped,
    stringifyWire,
} from '../../packages/judge-algorithm/src/index.ts';
import type { AlgorithmSpec, TypeSpec } from '../../packages/judge-algorithm/src/index.ts';
import {
    createAlgorithmExecutor,
    GoJudgeClient,
    SandboxCleanupUnconfirmedError,
    SandboxExecutionError,
} from '../../apps/api/src/executors/algorithm-executor.ts';
import type { AlgorithmJob } from '../../apps/api/src/executors/algorithm-executor.ts';
import {
    CasePlanRejectedError,
    prepareCasePlan,
} from '../../apps/api/src/executors/algorithm/case-plan.ts';

const spec: AlgorithmSpec = {
    version: 1,
    mode: 'function',
    invocation: { kind: 'method', className: 'Solution', methodName: 'solve' },
    parameters: [{ name: 'value', type: 'int64' }],
    returns: 'int64',
    comparison: { kind: 'exact' },
};
const frame = (value: unknown) => JSON.stringify({ protocol: 1, value });
const tagged = (value: string) => ({ $int64: value });

for (const value of ['9007199254740991', '9007199254740992', '9007199254740993', '-9223372036854775808', '9223372036854775807']) {
    test(`int64 preserves ${value}`, () => {
        assert.deepEqual(validateTyped(tagged(value), 'int64'), tagged(value));
        assert.equal(checkStructured(spec, [tagged(value)], frame(tagged(value)), tagged(value)).verdict, 'AC');
    });
}

test('int64 off by one beyond JS safe integer is wrong answer', () => {
    assert.equal(checkStructured(spec, [tagged('9007199254740993')], frame(tagged('9007199254740992')), tagged('9007199254740993')).verdict, 'WA');
});

test('int64 invalid, overflowing and numeric encodings are rejected', () => {
    for (const value of [
        9007199254740992,
        tagged('9223372036854775808'),
        tagged('-9223372036854775809'),
        tagged('01'),
        tagged('-0'),
        tagged('1e3'),
        { $int64: '1', extra: true },
    ]) {
        assert.throws(() => validateTyped(value, 'int64'));
    }
});

test('int32 and booleans do not coerce', () => {
    for (const value of ['1', true, 2147483648, -2147483649, 1.5, NaN]) assert.throws(() => validateTyped(value, 'int32'));
    assert.throws(() => validateTyped(1, 'boolean'));
    assert.equal(validateTyped(-2147483648, 'int32'), -2147483648);
});

test('finite float, null, empty and missing remain distinct', () => {
    for (const value of [NaN, Infinity, -Infinity]) assert.throws(() => validateTyped(value, 'float64'));
    assert.throws(() => validateTyped(undefined, 'null'));
    assert.throws(() => validateTyped(null, { kind: 'array', items: 'int32' }));
    assert.equal(validateTyped(null, { kind: 'nullable', value: 'int32' }), null);
    assert.deepEqual(validateTyped([], { kind: 'array', items: 'int32' }), []);
});

test('UTF-8 strings preserve Vietnamese and emoji, reject lone surrogate', () => {
    assert.equal(validateTyped('Chào bạn 🧭', 'string'), 'Chào bạn 🧭');
    assert.throws(() => validateTyped('\ud800', 'string'));
    assert.throws(() => validateTyped('éé', 'string', { maxStringBytes: 3 }));
});

test('declared record keys are exact', () => {
    const type: TypeSpec = { kind: 'record', fields: { count: 'int64', label: 'string' } };
    assert.deepEqual(validateTyped({ count: tagged('5'), label: '' }, type), { count: tagged('5'), label: '' });
    assert.throws(() => validateTyped({ count: tagged('5'), label: '', unexpected: true }, type));
    assert.throws(() => validateTyped({ count: tagged('5') }, type));
});

test('list and tree normalization preserve structure and duplicates', () => {
    assert.deepEqual(validateTyped([2, 2, 1], { kind: 'linked_list', items: 'int32' }), [2, 2, 1]);
    assert.deepEqual(validateTyped([1, null, 2, 3, null, null, null], { kind: 'binary_tree', items: 'int32' }), [1, null, 2, 3]);
    assert.deepEqual(validateTyped([], { kind: 'binary_tree', items: 'int32' }), []);
    for (const v of [[null], [1, null, null, 3]]) assert.throws(() => validateTyped(v, { kind: 'binary_tree', items: 'int32' }));
});

test('cyclic, deep and large values have bounded failure', () => {
    const loop: any[] = [];
    loop.push(loop);
    assert.throws(() => validateTyped(loop, { kind: 'array', items: { kind: 'array', items: 'int32' } }));
    assert.throws(() => parseBoundedJSON('[[[0]]]', { maxDepth: 2 }));
    assert.throws(() => parseBoundedJSON('[1,2,3]', { maxElements: 3 }));
    assert.throws(() => parseBoundedJSON('"123456789"', { maxBytes: 10 }));
});

test('strict framing rejects duplicate keys, extra frames and invalid UTF-8', () => {
    for (const data of ['{"protocol":1,"value":1,"value":2}', '{"a":1,"\\u0061":2}', '{}{}', '[1,]', '{"a":1,}', 'NaN', '1e309', '01']) {
        assert.throws(() => parseBoundedJSON(data));
    }
    assert.throws(() => parseBoundedJSON(Uint8Array.of(0xc3, 0x28)));
    assert.equal((parseBoundedJSON(' { "a" : [true, false, null, 1.25] } ') as any).a[3], 1.25);
});

test('fake verdict and extra envelope fields have no authority', () => {
    const input = [tagged('2')];
    const expected = tagged('2');
    for (const output of [
        'Accepted',
        '{"protocol":1,"verdict":"AC","value":{"$int64":"2"}}',
        '{"protocol":1,"value":{"$int64":"2"},"passed":true}',
        '{"protocol":1,"value":{"$int64":"2"},"value":{"$int64":"3"}}',
    ]) {
        assert.equal(checkStructured(spec, input, output, expected).verdict, 'WA');
    }
});

test('invalid expected data is system error, not contestant wrong answer', () => {
    assert.equal(checkStructured(spec, [tagged('1')], frame(tagged('1')), 1).verdict, 'SE');
});

test('numeric tolerance is explicit and signed zero can differ', () => {
    const numeric = {
        ...spec,
        parameters: [{ name: 'value', type: 'float64' as const }],
        returns: 'float64' as const,
        comparison: { kind: 'numeric' as const, absolute: 0.001, relative: 0.00001, signedZero: 'distinct' as const },
    };
    assert.equal(checkStructured(numeric, [1], frame(1.0005), 1).verdict, 'AC');
    assert.equal(checkStructured(numeric, [1], frame(1.01), 1).verdict, 'WA');
    assert.equal(checkStructured(numeric, [0], '{"protocol":1,"value":-0}', 0).verdict, 'WA');
    assert.equal(checkStructured(numeric, [-0], stringifyWire({ protocol: 1, value: -0 }), -0).verdict, 'AC');
    assert.ok(Object.is((parseBoundedJSON(stringifyWire([-0])) as number[])[0], -0));
});

test('sparse arrays are rejected before element iteration', () => {
    for (const type of [{ kind: 'array', items: 'int32' }, { kind: 'binary_tree', items: 'int32' }] as TypeSpec[]) {
        assert.throws(() => validateTyped(Array(2), type));
    }
    assert.throws(() => stringifyWire(Array(2)));
    assert.throws(() => validateInput(spec, Array(1)));
    assert.throws(() => validateAlgorithmSpec({ ...spec, mutation: { kind: 'both', arguments: Array(1) } }));
});

test('stdio whitespace policy is never inferred', () => {
    const exact: AlgorithmSpec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } };
    assert.equal(checkStructured(exact, '', '42\n', '42').verdict, 'WA');
    assert.equal(checkStructured({ ...exact, comparison: { kind: 'tokens' } }, '', '42\n  7', '42 7\n').verdict, 'AC');
    assert.equal(checkStructured({ ...exact, comparison: { kind: 'tokens' } }, '', '7 42', '42 7').verdict, 'WA');
});

test('property checker accepts distinct valid pair choices and rejects invalid indices', () => {
    const pair: AlgorithmSpec = {
        ...spec,
        parameters: [
            { name: 'values', type: { kind: 'array', items: 'int32' } },
            { name: 'target', type: 'int32' },
        ],
        returns: { kind: 'array', items: 'int32' },
        comparison: { kind: 'property', checkerId: 'pair-indices-v1' },
    };
    assert.equal(checkStructured(pair, [[2, 3, 2, 3], 5], frame([3, 2]), [0, 1]).verdict, 'AC');
    assert.equal(checkStructured(pair, [[2, 3], 4], frame([0, 0]), [0, 1]).verdict, 'WA');
});

const classSpec: AlgorithmSpec = {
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

test('class operation allowlist, constructor, arity and exact result count', () => {
    assert.deepEqual(validateInput(classSpec, sequence), sequence);
    assert.equal(checkStructured(classSpec, sequence, frame([null, null, 3]), [null, null, 3]).verdict, 'AC');
    assert.equal(checkStructured(classSpec, sequence, frame([null, 3]), [null, null, 3]).verdict, 'WA');
    for (const value of [
        { operations: ['Counter', '__proto__'], arguments: [[1], []] },
        { operations: ['Counter'], arguments: [[]] },
        { operations: ['read'], arguments: [[]] },
        { operations: ['Counter'], arguments: [[1], []] },
    ]) {
        assert.throws(() => validateInput(classSpec, value));
    }
    assert.throws(() => validateInput(classSpec, { operations: ['Counter'], arguments: Array(1) }));
});

test('mutation-only and both return/argument grading are explicit', () => {
    const mutation: AlgorithmSpec = {
        ...spec,
        parameters: [{ name: 'values', type: { kind: 'array', items: 'int32' } }],
        returns: 'int32',
        mutation: { kind: 'both', arguments: [0] },
    };
    assert.equal(checkStructured(mutation, [[2, 1]], '{"protocol":1,"value":2,"arguments":[[1,2]]}', { value: 2, arguments: [[1, 2]] }).verdict, 'AC');
    assert.equal(checkStructured(mutation, [[2, 1]], '{"protocol":1,"value":2,"arguments":[[2,1]]}', { value: 2, arguments: [[1, 2]] }).verdict, 'WA');
});

test('contracts reject unsupported fields, versions, identities and permissive limits', () => {
    for (const change of [
        { version: 2 },
        { async: true },
        { invocation: { kind: 'method', className: 'Solution', methodName: '__getattribute__' } },
        { limits: { maxDepth: 1000 } },
        { comparison: { kind: 'property', checkerId: 'from-browser' } },
        { mutation: { kind: 'both', arguments: [9] } },
    ]) {
        assert.throws(() => validateAlgorithmSpec({ ...spec, ...change }));
    }
    assert.throws(() => codecLimits({ maxBytes: 0 }));
    assert.throws(() => validateAlgorithmSpec({ ...spec, returns: { kind: 'record', fields: JSON.parse('{"__proto__":"int32"}') } }));
});

test('java harnesses create jars with the workspace tempdir', () => {
    for (const contract of [spec, classSpec, { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } } as AlgorithmSpec]) {
        const plan = generateHarness(contract, 'java', 'CONTROLLED_SOURCE_TOKEN');
        assert.match(plan.files['compile.sh'], /\/usr\/bin\/jar -J-Djava\.io\.tmpdir=\. --create/, contract.mode);
    }
});

for (const runtime of RUNTIMES) {
    for (const contract of [spec, classSpec, { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } } as AlgorithmSpec]) {
        test(`${runtime}/${contract.mode} generates deterministic files without executing source`, () => {
            const source = 'CONTROLLED_SOURCE_TOKEN';
            const plan = generateHarness(contract, runtime, source);
            assert.deepEqual(plan, generateHarness(contract, runtime, source));
            assert.equal(plan.files[plan.sourceFile], source);
            assert.ok(plan.runArgv.length);
            assert.equal(plan.resultFile, contract.mode === 'stdin_stdout' ? undefined : 'result.json');
            assert.ok(!JSON.stringify(plan).includes('HIDDEN_ORACLE_SENTINEL'));
            assert.ok(Object.keys(plan.files).every((name) => !name.includes('..') && !name.startsWith('/')));
        });
    }
}

test('unverified sandbox port cannot execute any guest submission', async () => {
    const client = new GoJudgeClient('http://127.0.0.1:5050');
    const port = client.port({ cancellationVerified: false, resourceLimitsVerified: false });
    let called = false;
    port.compile = async () => {
        called = true;
    };
    const result = await createAlgorithmExecutor(port)({ execution: { testcases: [] } } as any, new AbortController().signal);
    assert.ok('reason' in result);
    assert.equal(result.reason, 'SANDBOX_CAPABILITY_UNVERIFIED');
    assert.equal(called, false);
});

test('orchestration compiles once, checks each case externally and always disposes', async () => {
    const calls: string[] = [];
    const port: any = {
        capabilities: { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true },
        compile: async () => {
            calls.push('compile');
            return {};
        },
        run: async (_compiled: unknown, input: string) => {
            calls.push('run');
            return { verdict: 'OK', actual: frame(JSON.parse(input)[0]), stdout: 'Accepted', timeMs: 2, memoryKiB: 100 };
        },
        dispose: async () => {
            calls.push('dispose');
        },
    };
    const result = await createAlgorithmExecutor(port)(
        {
            mode: 'function',
            runtimeId: 'python',
            source: 'source',
            execution: {
                algorithm: spec,
                limits: { cpuMs: 1000, wallMs: 3000, memoryMb: 256, pids: 32, outputBytes: 1048576, compileMs: 10000, maxSourceBytes: 262144 },
                testcases: [1, 2].map((i) => ({ id: i, input: [tagged(String(i))], expected: tagged(String(i)), hidden: true })),
            },
        },
        new AbortController().signal,
    );
    assert.deepEqual(calls, ['compile', 'run', 'run', 'dispose']);
    assert.equal(result.verdict, 'AC');
    assert.ok('passed' in result);
    assert.equal(result.passed, 2);
    assert.ok(!JSON.stringify(result).includes('source'));
    assert.equal(result.timeMs, 4);
});

const stdioSpec: AlgorithmSpec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } };
const serverLimits = { cpuMs: 1000, wallMs: 3000, memoryMb: 256, pids: 32, outputBytes: 1048576, compileMs: 10000, maxSourceBytes: 262144 };
const sandboxCapabilities = { compileIsolation: true, runIsolation: true, cancellationSafe: true, completeLimits: true };

test('case plan returns typed encoded cases for stdin_stdout, function and class_sequence', () => {
    const stdio = prepareCasePlan(stdioSpec, {
        testcases: [{ id: 's1', input: '1 2\n', expected: '3\n', hidden: false }],
    });
    assert.ok(stdio.kind === 'testcases');
    assert.deepEqual(stdio.cases, [{ input: '1 2\n', expected: '3\n', encoded: '1 2\n' }]);

    const treeSpec: AlgorithmSpec = {
        ...spec,
        parameters: [{ name: 'tree', type: { kind: 'binary_tree', items: 'int32' } }],
        returns: { kind: 'binary_tree', items: 'int32' },
    };
    const fn = prepareCasePlan(treeSpec, {
        runKind: 'samples',
        testcases: [{ id: 7, input: [[1, null, 2, null, null]], expected: [1, null, 2], hidden: true }],
    });
    assert.ok(fn.kind === 'testcases');
    assert.equal(fn.cases[0].encoded, '[[1,null,2]]');
    assert.deepEqual(fn.cases[0].input, [[1, null, 2]]);
    assert.deepEqual(fn.cases[0].expected, [1, null, 2]);

    const klass = prepareCasePlan(classSpec, {
        testcases: [{ id: 'c1', input: sequence, expected: [null, null, 3], hidden: true }],
    });
    assert.ok(klass.kind === 'testcases');
    assert.equal(klass.cases[0].encoded, stringifyWire(sequence, classSpec.limits));
    assert.deepEqual(klass.cases[0].input, sequence);
    assert.deepEqual(klass.cases[0].expected, [null, null, 3]);
});

test('case plan returns a tagged custom input or rejects invalid custom admission', () => {
    const custom = prepareCasePlan(spec, { runKind: 'custom', customInput: [tagged('9007199254740993')] }, 'run');
    assert.ok(custom.kind === 'custom');
    assert.deepEqual(custom.customInput, [tagged('9007199254740993')]);
    assert.equal(custom.encodedInput, '[{"$int64":"9007199254740993"}]');
    const stdioCustom = prepareCasePlan(stdioSpec, { runKind: 'custom', customInput: 'raw input\n' }, 'run');
    assert.ok(stdioCustom.kind === 'custom');
    assert.equal(stdioCustom.customInput, 'raw input\n');
    assert.equal(stdioCustom.encodedInput, 'raw input\n');
    assert.throws(
        () => prepareCasePlan(stdioSpec, { runKind: 'custom', customInput: 'ok' }, 'submit'),
        (error: any) => error instanceof CasePlanRejectedError && error.code === 'INVALID_CUSTOM_RUN_JOB',
    );
    assert.throws(
        () => prepareCasePlan(stdioSpec, { runKind: 'custom', customInput: '\ud800' }, 'run'),
        (error: any) => error instanceof CasePlanRejectedError && error.code === 'INVALID_CUSTOM_INPUT',
    );
    assert.throws(() => prepareCasePlan(stdioSpec, { runKind: 'custom', testcases: [] }, 'run'));
    assert.throws(() => prepareCasePlan(stdioSpec, { runKind: 'samples', customInput: '' }));
    assert.throws(() => prepareCasePlan(stdioSpec, { testcases: [] }));
    assert.throws(() => prepareCasePlan(stdioSpec, { testcases: [{ id: 1, input: 42, expected: '42', hidden: false }] }));
});

test('executor runs and grades stdin_stdout, function and class_sequence through one compile and dispose', async () => {
    const fixtures: Array<{
        mode: AlgorithmJob['mode'];
        algorithm: AlgorithmSpec;
        input: unknown;
        expected: unknown;
        encoded: string;
        outcome: (encoded: string) => any;
    }> = [
        {
            mode: 'stdin_stdout',
            algorithm: stdioSpec,
            input: '1 2\n',
            expected: '3',
            encoded: '1 2\n',
            outcome: () => ({ verdict: 'OK', stdout: '3', timeMs: 1, memoryKiB: 10 }),
        },
        {
            mode: 'function',
            algorithm: spec,
            input: [tagged('5')],
            expected: tagged('5'),
            encoded: '[{"$int64":"5"}]',
            outcome: (encoded) => ({
                verdict: 'OK',
                stdout: 'Accepted',
                actual: frame(JSON.parse(encoded)[0]),
                timeMs: 2,
                memoryKiB: 20,
            }),
        },
        {
            mode: 'class_sequence',
            algorithm: classSpec,
            input: sequence,
            expected: [null, null, 3],
            encoded: stringifyWire(sequence, classSpec.limits),
            outcome: () => ({ verdict: 'OK', stdout: 'Accepted', actual: frame([null, null, 3]), timeMs: 3, memoryKiB: 30 }),
        },
    ];
    for (const fixture of fixtures) {
        const calls: string[] = [];
        const inputs: string[] = [];
        const port: any = {
            capabilities: { ...sandboxCapabilities },
            compile: async () => {
                calls.push('compile');
                return {};
            },
            run: async (_compiled: unknown, encoded: string) => {
                calls.push('run');
                inputs.push(encoded);
                return fixture.outcome(encoded);
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: fixture.mode,
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: fixture.algorithm,
                    limits: serverLimits,
                    testcases: [{ id: 'case-1', input: fixture.input, expected: fixture.expected, hidden: false }],
                },
            },
            new AbortController().signal,
        );
        assert.deepEqual(calls, ['compile', 'run', 'dispose'], fixture.mode);
        assert.deepEqual(inputs, [fixture.encoded], fixture.mode);
        assert.equal(result.verdict, 'AC', fixture.mode);
        assert.equal((result as any).reason, 'ALL_TESTS_MATCH', fixture.mode);
        assert.ok('passed' in result && result.passed === 1 && result.total === 1, fixture.mode);
    }
});

test('invalid checked input is rejected before compile, run or dispose', async () => {
    const fixtures: Array<[AlgorithmSpec, unknown]> = [
        [stdioSpec, 42],
        [spec, [tagged('01')]],
        [classSpec, { operations: ['Counter', 'missing'], arguments: [[1], []] }],
    ];
    for (const [algorithm, input] of fixtures) {
        const calls: string[] = [];
        const port: any = {
            capabilities: { ...sandboxCapabilities },
            compile: async () => {
                calls.push('compile');
                return {};
            },
            run: async () => {
                calls.push('run');
                throw new Error('must not run');
            },
            dispose: async () => {
                calls.push('dispose');
            },
        };
        const result = await createAlgorithmExecutor(port)(
            {
                mode: algorithm.mode,
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm,
                    limits: serverLimits,
                    testcases: [{ id: 1, input, expected: 'unused', hidden: false }],
                },
            },
            new AbortController().signal,
        );
        assert.equal(result.verdict, 'SE', algorithm.mode);
        assert.equal((result as any).reason, 'EXECUTION_SYSTEM_ERROR', algorithm.mode);
        assert.ok('passed' in result && result.passed === 0 && result.total === 1, algorithm.mode);
        assert.deepEqual(calls, [], algorithm.mode);
    }
});

test('checked compile error keeps CE without running or disposing an absent artifact', async () => {
    const calls: string[] = [];
    const port: any = {
        capabilities: { ...sandboxCapabilities },
        compile: async () => {
            calls.push('compile');
            throw new SandboxExecutionError('CE', 'private compiler output');
        },
        run: async () => {
            calls.push('run');
            throw new Error('must not run');
        },
        dispose: async () => {
            calls.push('dispose');
        },
    };
    const result = await createAlgorithmExecutor(port)(
        {
            mode: 'stdin_stdout',
            runtimeId: 'python',
            source: 'source',
            execution: {
                algorithm: stdioSpec,
                limits: serverLimits,
                testcases: [{ id: 1, input: '', expected: 'ok', hidden: false }],
            },
        },
        new AbortController().signal,
    );
    assert.equal(result.verdict, 'CE');
    assert.equal((result as any).reason, 'SANDBOX_CE');
    assert.ok('passed' in result && result.passed === 0 && result.total === 1);
    assert.deepEqual(calls, ['compile']);
    assert.ok(!JSON.stringify(result).includes('private compiler output'));
});

test('cancellation after compile throws the original reason and disposes the artifact once', async () => {
    const controller = new AbortController();
    const reason = new Error('cancel after compile fixture');
    const calls: string[] = [];
    const port: any = {
        capabilities: { ...sandboxCapabilities },
        compile: async () => {
            calls.push('compile');
            controller.abort(reason);
            return { artifact: 'owned' };
        },
        run: async () => {
            calls.push('run');
            throw new Error('must not run');
        },
        dispose: async (artifact: any) => {
            calls.push(`dispose:${artifact.artifact}`);
        },
    };
    await assert.rejects(
        createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: serverLimits,
                    testcases: [{ id: 1, input: '', expected: 'ok', hidden: false }],
                },
            },
            controller.signal,
        ),
        (error) => error === reason,
    );
    assert.deepEqual(calls, ['compile', 'dispose:owned']);
});

test('error between testcases preserves verdict, executed count, metrics and disposes once', async () => {
    const calls: string[] = [];
    let run = 0;
    const port: any = {
        capabilities: { ...sandboxCapabilities },
        compile: async () => {
            calls.push('compile');
            return {};
        },
        run: async () => {
            calls.push('run');
            run++;
            if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 3, memoryKiB: 40 };
            if (run === 2) throw new SandboxExecutionError('RE', 'private runtime failure');
            return { verdict: 'OK', stdout: 'ok', timeMs: 999, memoryKiB: 999 };
        },
        dispose: async () => {
            calls.push('dispose');
        },
    };
    const result = await createAlgorithmExecutor(port)(
        {
            mode: 'stdin_stdout',
            runtimeId: 'python',
            source: 'source',
            execution: {
                algorithm: stdioSpec,
                limits: serverLimits,
                testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
            },
        },
        new AbortController().signal,
    );
    assert.equal(result.verdict, 'RE');
    assert.equal((result as any).reason, 'SANDBOX_RE');
    assert.ok('passed' in result && result.passed === 1 && result.total === 3);
    assert.equal(result.timeMs, 3);
    assert.equal(result.memoryKiB, 40);
    assert.deepEqual(calls, ['compile', 'run', 'run', 'dispose']);
    assert.ok(!JSON.stringify(result).includes('private runtime failure'));
});

test('non-OK sandbox outcome between testcases preserves accounting and executed count', async () => {
    const calls: string[] = [];
    let run = 0;
    const port: any = {
        capabilities: { ...sandboxCapabilities },
        compile: async () => {
            calls.push('compile');
            return {};
        },
        run: async () => {
            calls.push('run');
            run++;
            if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 3, memoryKiB: 40 };
            if (run === 2) return { verdict: 'TLE', stdout: '', timeMs: 5, memoryKiB: 80 };
            return { verdict: 'OK', stdout: 'ok', timeMs: 999, memoryKiB: 999 };
        },
        dispose: async () => {
            calls.push('dispose');
        },
    };
    const result = await createAlgorithmExecutor(port)(
        {
            mode: 'stdin_stdout',
            runtimeId: 'python',
            source: 'source',
            execution: {
                algorithm: stdioSpec,
                limits: serverLimits,
                testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
            },
        },
        new AbortController().signal,
    );
    assert.equal(result.verdict, 'TLE');
    assert.equal((result as any).reason, 'SANDBOX_TLE');
    assert.ok('passed' in result && result.passed === 1 && result.total === 3);
    assert.equal(result.timeMs, 8);
    assert.equal(result.memoryKiB, 80);
    assert.deepEqual(calls, ['compile', 'run', 'run', 'dispose']);
});

test('unconfirmed disposal after a between-test error propagates cleanup uncertainty', async () => {
    const calls: string[] = [];
    let run = 0;
    const cleanup = new Error('fixture cleanup failure');
    const port: any = {
        capabilities: { ...sandboxCapabilities },
        compile: async () => {
            calls.push('compile');
            return {};
        },
        run: async () => {
            calls.push('run');
            run++;
            if (run === 1) return { verdict: 'OK', stdout: 'ok', timeMs: 1, memoryKiB: 10 };
            throw new SandboxExecutionError('RE', 'fixture runtime failure');
        },
        dispose: async () => {
            calls.push('dispose');
            throw cleanup;
        },
    };
    await assert.rejects(
        createAlgorithmExecutor(port)(
            {
                mode: 'stdin_stdout',
                runtimeId: 'python',
                source: 'source',
                execution: {
                    algorithm: stdioSpec,
                    limits: serverLimits,
                    testcases: [1, 2, 3].map((id) => ({ id, input: '', expected: 'ok', hidden: false })),
                },
            },
            new AbortController().signal,
        ),
        (error: any) =>
            error instanceof SandboxCleanupUnconfirmedError &&
            error.code === 'WORKER_CLEANUP_UNCONFIRMED' &&
            error.cleanupPending === true &&
            error.cause === cleanup,
    );
    assert.deepEqual(calls, ['compile', 'run', 'run', 'dispose']);
});

test('templates do not contain expected results or execution verdict authority', () => {
    for (const name of ['runner.py', 'runner.cjs', 'codenavi.hpp', 'CN.java']) {
        const content = readFileSync(new URL(`../../packages/judge-algorithm/templates/${name}`, import.meta.url), 'utf8');
        assert.ok(!content.includes('HIDDEN_ORACLE_SENTINEL'));
    }
});

test('GoJudgeClient replaces Java -Xmx by flag name regardless of argv position', async () => {
    const client = new GoJudgeClient('http://127.0.0.1:5050');
    const capturedArgs: string[][] = [];
    (client as any).runCommand = async (args: string[]) => {
        capturedArgs.push(args);
        return { status: 'Accepted', exitStatus: 0, time: 0, memory: 0, files: { stdout: '' } };
    };
    const limits = { ...serverLimits, memoryMb: 200 };
    const artifact = {
        plan: {
            runtime: 'java' as const,
            runArgv: ['/usr/bin/java', '-Xmx64m', '-XX:+UseSerialGC', '-jar', 'program.jar'],
        },
        copyIn: {},
        fileIds: [],
    };
    await client.run(artifact as any, '', limits, new AbortController().signal);
    assert.deepEqual(capturedArgs[0], ['/usr/bin/java', '-Xmx120m', '-XX:+UseSerialGC', '-jar', 'program.jar']);

    const artifactNoXmx = {
        plan: {
            runtime: 'java' as const,
            runArgv: ['/usr/bin/java', '-XX:+UseSerialGC', '-jar', 'program.jar'],
        },
        copyIn: {},
        fileIds: [],
    };
    await client.run(artifactNoXmx as any, '', limits, new AbortController().signal);
    assert.deepEqual(capturedArgs[1], ['/usr/bin/java', '-XX:+UseSerialGC', '-Xmx120m', '-jar', 'program.jar']);
});

test('checkStdio rejects unpaired UTF-16 surrogates without silent replacement', () => {
    const exact: AlgorithmSpec = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'exact' } };
    assert.deepEqual(checkStructured(exact, '', '\ud800', '\ufffd'), { verdict: 'WA', reason: 'INVALID_OUTPUT' });
    assert.deepEqual(checkStructured(exact, '', '\ufffd', '\ud800'), { verdict: 'SE', reason: 'INVALID_EXPECTED_STDOUT' });
});

test('parseBoundedJSON parses large numeric arrays cleanly with sticky matcher', () => {
    const nums = Array.from({ length: 5000 }, (_, i) => i - 2500);
    const parsed = parseBoundedJSON(JSON.stringify(nums), { maxElements: 6000, maxBytes: 1024 * 1024 });
    assert.deepEqual(parsed, nums);
});
