'use strict';
// Pure input/result/projection boundary tests; no source is compiled or executed.
const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../../apps/api/src/domain/validation.cjs');
const { safePublicResult } = require('../../packages/contracts/index.cjs');

const context = { purpose: 'run', runKind: 'custom', mode: 'function', runtimeId: 'python' };
const spec = {
    version: 1,
    mode: 'function',
    invocation: { kind: 'function', functionName: 'identity' },
    parameters: [{ name: 'value', type: 'float64' }],
    returns: 'float64',
    comparison: { kind: 'numeric', absolute: 0, relative: 0, signedZero: 'distinct' },
};
const output = {
    stdout: { text: '<script>private custom output</script>', bytes: 38, truncated: false },
    result: { text: '-0.0', bytes: 4, truncated: false },
};
output.stdout.bytes = Buffer.byteLength(output.stdout.text);
const completed = () => ({
    verdict: null,
    executionStatus: 'completed',
    reasonCode: 'CUSTOM_RUN_COMPLETED',
    timeMs: 12,
    memoryKiB: 128,
    runOutput: structuredClone(output),
});

test('custom input admission retains signed zero, detaches values and enforces typed framing and total byte bound', () => {
    const original = [-0];
    const snapshot = domain.normalizeCustomInput(spec, original);
    original[0] = 1;
    assert.ok(Object.is(snapshot[0], -0));
    assert.notEqual(domain.digest(snapshot), domain.digest([0]));
    for (const input of [[1, 2], ['1'], null, { value: 1 }, [Infinity], new Array(1)]) {
        assert.throws(() => domain.normalizeCustomInput(spec, input), { code: 'INVALID_CUSTOM_INPUT' });
    }
    const stdio = { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } };
    assert.equal(domain.normalizeCustomInput(stdio, ''), '');
    assert.throws(() => domain.normalizeCustomInput(stdio, '\u0000'.repeat(12000)), { code: 'INVALID_CUSTOM_INPUT' });
    assert.throws(() => domain.normalizeCustomInput(stdio, 'x'.repeat(65537)), { code: 'INVALID_CUSTOM_INPUT' });
});

test('nullable verdict is exclusive to persisted custom Run context; checked results and author validation stay graded', () => {
    assert.deepEqual(domain.sanitizeCustomRunResult(completed(), context), completed());
    for (const bad of [{ ...context, purpose: 'submit' }, { ...context, purpose: 'validate' }, { ...context, runKind: 'samples' }, { ...context, mode: 'sql_query' }, {}]) {
        assert.throws(() => domain.sanitizeCustomRunResult(completed(), bad), { code: 'INVALID_WORKER_RESULT' });
    }
    for (const purpose of ['run', 'submit', 'validate']) assert.throws(() => safePublicResult(completed(), purpose));
    assert.throws(() => domain.sanitizeResult(completed()), { code: 'INVALID_WORKER_RESULT' });
    for (const verdict of ['AC', 'WA', 'Accepted']) {
        assert.throws(() => domain.sanitizeCustomRunResult({ verdict, executionStatus: 'failed' }, context), { code: 'INVALID_WORKER_RESULT' });
    }
    for (const verdict of ['CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE']) {
        const result = domain.sanitizeCustomRunResult({ verdict, executionStatus: 'failed', reasonCode: 'SAFE_FAILURE' }, context);
        assert.equal(result.verdict, verdict);
        assert.equal(result.executionStatus, 'failed');
        assert.equal(Object.hasOwn(result, 'passed'), false);
        assert.equal(Object.hasOwn(result, 'total'), false);
    }
});

test('custom result rejects graded counters, success without output, malformed UTF-8 metadata and oversized previews', () => {
    const bad = [
        { ...completed(), passed: 1 },
        { ...completed(), total: 1 },
        { ...completed(), stdout: 'UNSCOPED_OUTPUT' },
        { ...completed(), reasonCode: 'AC' },
        { ...completed(), runOutput: undefined },
        { verdict: 'RE', executionStatus: 'failed', runOutput: output },
        { ...completed(), runOutput: { ...output, hiddenExpected: 'PRIVATE' } },
        { ...completed(), runOutput: { stdout: { text: 'x', bytes: 0, truncated: false } } },
        { ...completed(), runOutput: { stdout: { text: 'x', bytes: 2, truncated: false } } },
        { ...completed(), runOutput: { stdout: { text: '\ud800', bytes: 3, truncated: false } } },
        { ...completed(), runOutput: { stdout: { text: 'x'.repeat(16385), bytes: 16385, truncated: false } } },
        { ...completed(), runOutput: { stdout: { text: '\u0000'.repeat(12000), bytes: 12000, truncated: false } } },
    ];
    for (const value of bad) assert.throws(() => domain.sanitizeCustomRunResult(value, context), { code: 'INVALID_WORKER_RESULT' });
    const result = domain.sanitizeCustomRunResult(
        { verdict: 'SE', executionStatus: 'failed', reasonCode: 'private stack trace', timeMs: Infinity, memoryKiB: -1 },
        context,
    );
    assert.equal(result.reasonCode, 'JUDGE_RESULT');
    assert.equal(result.timeMs, 0);
    assert.equal(result.memoryKiB, 0);
});

test('history exposes ungraded metadata while custom input/output require authorized detail and valid snapshot', () => {
    const record = {
        _id: 'record',
        pid: 1,
        code: 'PRIVATE_SOURCE',
        time: 12,
        memory: 128,
        codenavi: {
            ...context,
            lifecycle: 'finished',
            generation: 1,
            sequence: 3,
            verdict: null,
            reasonCode: 'CUSTOM_RUN_COMPLETED',
            executionStatus: 'completed',
            customInput: [-0],
            customInputDigest: domain.digest([-0]),
            runOutput: structuredClone(output),
            leaseHash: 'PRIVATE_LEASE',
        },
    };
    const history = domain.publicRecord(record);
    assert.equal(history.runKind, 'custom');
    assert.equal(history.executionStatus, 'completed');
    assert.equal(history.verdict, null);
    for (const key of ['source', 'customInput', 'customInputDigest', 'runOutput', 'leaseHash']) assert.equal(Object.hasOwn(history, key), false);
    const detail = domain.publicRecord(record, true);
    assert.ok(Object.is(detail.customInput[0], -0));
    assert.deepEqual(detail.runOutput, output);
    assert.equal(detail.source, 'PRIVATE_SOURCE');
    detail.customInput[0] = 3;
    detail.runOutput.stdout.text = 'changed';
    assert.ok(Object.is(record.codenavi.customInput[0], -0));
    assert.equal(record.codenavi.runOutput.stdout.text, output.stdout.text);
    record.codenavi.customInputDigest = domain.digest([0]);
    assert.equal(domain.publicRecord(record, true).customInput, undefined);
    assert.equal(domain.publicRecord(record, true).runOutput, undefined);
    record.codenavi.customInputDigest = domain.digest([-0]);
    for (const lifecycle of ['queued', 'running', 'canceled']) {
        record.codenavi.lifecycle = lifecycle;
        assert.equal(domain.publicRecord(record, true).runOutput, undefined);
    }
    record.codenavi.lifecycle = 'finished';
    record.codenavi.purpose = 'submit';
    assert.equal(domain.publicRecord(record, true).customInput, undefined);
    assert.equal(domain.publicRecord(record, true).runOutput, undefined);
});
