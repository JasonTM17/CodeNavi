import { test } from 'node:test';
import assert from 'node:assert/strict';

if (!globalThis.location) {
    globalThis.location = new URL('http://127.0.0.1:8080/codenavi/history');
}

const { normalizeSubmissionList } = await import('../../apps/web/src/core/state/state.mjs');
const { evaluateRerunEligibility } = await import(
    '../../apps/web/src/features/history/history-detail-drawer.mjs'
);
const { verdictCellKey } = await import('../../apps/web/src/features/history/history-table.mjs');

test('B03: normalizeSubmissionList handles array and paginated wrapper without fabricating totals', () => {
    const rawArray = [
        { recordId: 'r1', pid: 1, lifecycle: 'finished', verdict: 'AC', generation: 2, sequence: 2 },
        { recordId: 'r2', pid: 2, lifecycle: 'cancelled', verdict: null, generation: 2, sequence: 2 },
    ];

    const fromArrayAll = normalizeSubmissionList(rawArray);
    assert.equal(fromArrayAll.isArraySource, true);
    assert.equal(fromArrayAll.total, undefined);
    assert.equal(fromArrayAll.hasMore, false);
    assert.equal(fromArrayAll.items.length, 2);
    assert.equal(fromArrayAll.items[0].problemId, 1);
    assert.equal(fromArrayAll.items[1].lifecycle, 'canceled');

    const fromArrayFiltered = normalizeSubmissionList(rawArray, { problemId: 1 });
    assert.equal(fromArrayFiltered.items.length, 1);
    assert.equal(fromArrayFiltered.items[0].recordId, 'r1');

    const wrapped = {
        items: [{ recordId: 'r3', pid: 1, lifecycle: 'failed_infra', verdict: null, generation: 2 }],
        page: 2,
        pageSize: 10,
        total: 25,
        hasMore: true,
    };
    const fromWrapper = normalizeSubmissionList(wrapped, { problemId: 1 });
    assert.equal(fromWrapper.isArraySource, false);
    assert.equal(fromWrapper.total, 25);
    assert.equal(fromWrapper.page, 2);
    assert.equal(fromWrapper.hasMore, true);
    assert.equal(fromWrapper.items[0].problemId, 1);
    assert.equal(fromWrapper.items[0].lifecycle, 'failed_infra');
});

test('B04: evaluateRerunEligibility blocks re-run when source is withheld or customInput was erased', () => {
    const noSource = evaluateRerunEligibility({
        recordId: 'r-no-src',
        problemId: 1,
        purpose: 'submit',
        lifecycle: 'finished',
    });
    assert.equal(noSource.allowed, false);
    assert.equal(noSource.code, 'SOURCE_UNAVAILABLE');
    assert.ok(noSource.reasonText.length > 0);

    // Custom run whose input was scrubbed (S5 erasure) MUST NOT silently re-run as sample
    const customErased = evaluateRerunEligibility({
        recordId: 'r-custom-erased',
        problemId: 1,
        purpose: 'run',
        runKind: 'custom',
        source: 'print(input())',
        lifecycle: 'finished',
        executionStatus: 'completed',
        verdict: null,
    });
    assert.equal(customErased.allowed, false);
    assert.equal(customErased.code, 'CUSTOM_INPUT_ERASED');

    const customNullInput = evaluateRerunEligibility({
        recordId: 'r-custom-null',
        problemId: 1,
        purpose: 'run',
        runKind: 'custom',
        source: 'print(input())',
        customInput: null,
    });
    assert.equal(customNullInput.allowed, false);
    assert.equal(customNullInput.code, 'CUSTOM_INPUT_ERASED');

    // Custom run with intact input is eligible
    const customOk = evaluateRerunEligibility({
        recordId: 'r-custom-ok',
        problemId: 1,
        purpose: 'run',
        runKind: 'custom',
        source: 'print(input())',
        customInput: '42\n',
    });
    assert.equal(customOk.allowed, true);

    // Sample run with source is eligible
    const sampleOk = evaluateRerunEligibility({
        recordId: 'r-sample-ok',
        problemId: 1,
        purpose: 'run',
        runKind: 'sample',
        source: 'print(1)',
    });
    assert.equal(sampleOk.allowed, true);
});

test('B04: custom completed run maps to ungraded OTHER bucket rather than AC', () => {
    assert.equal(
        verdictCellKey({
            purpose: 'run',
            runKind: 'custom',
            lifecycle: 'finished',
            executionStatus: 'completed',
            verdict: null,
        }),
        'OTHER',
    );
});
