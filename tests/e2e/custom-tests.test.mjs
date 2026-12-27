import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
    MAX_CUSTOM_INPUT_BYTES,
    MAX_PENDING_CUSTOM_RUNS,
    CUSTOM_TEST_CODES,
    createList,
    listKey,
    addCase,
    renameCase,
    duplicateCase,
    moveCase,
    deleteCase,
    snapshotOf,
    attachResult,
    canRun,
    inputBytes,
    beginRun,
    requestCancel,
    settleRun,
    isSettled,
    isCancelling,
} from '../../apps/web/src/domain/custom-tests.mjs';

const require = createRequire(import.meta.url);
// Exactly the module `apps/api/src/domain/validation/primitives.cjs` loads.
const { CUSTOM_RUN_LIMITS } = require('../../packages/judge-algorithm/src/custom-run.ts');

const scope = {
    problemId: 101,
    revisionId: 'a1b2c3d4-0000-4000-8000-000000000001',
    runtimeId: 'python',
    language: 'python',
};

const SOURCE_V1 = 'fnv1a64:1111111111111111';
const SOURCE_V2 = 'fnv1a64:2222222222222222';

function codeOf(fn) {
    try {
        fn();
    } catch (error) {
        return { code: error.code, caseId: error.caseId, bytes: error.bytes };
    }
    return null;
}

function threeCaseList() {
    let list = createList(scope);
    list = addCase(list, { name: 'ca 1', input: [1, 2] });
    list = addCase(list, { name: 'ca 2', input: [3, 4] });
    list = addCase(list, { name: 'ca 3', input: [-0, 5] });
    return list;
}

test('the byte budget is the real custom-input contract limit, not a local invention', () => {
    assert.equal(MAX_CUSTOM_INPUT_BYTES, 65536);
    assert.equal(MAX_CUSTOM_INPUT_BYTES, CUSTOM_RUN_LIMITS.inputBytes);
    // Mirrors the default `maxPendingPerUser` in submission-context.ts:244.
    assert.equal(MAX_PENDING_CUSTOM_RUNS, 10);
    assert.deepEqual(Object.keys(CUSTOM_RUN_LIMITS).sort(), ['inputBytes', 'previewBytes', 'resultBytes', 'stdoutBytes']);
});

test('list is ordered per problem + revision + runtime + language and every edit keeps stable ids', () => {
    let list = threeCaseList();
    assert.deepEqual(list.cases.map((item) => item.id), ['case-1', 'case-2', 'case-3']);
    assert.deepEqual(list.cases.map((item) => item.name), ['ca 1', 'ca 2', 'ca 3']);

    list = renameCase(list, 'case-2', '  tên mới  ');
    assert.equal(list.cases[1].name, 'tên mới');
    assert.equal(list.cases[1].id, 'case-2');

    list = duplicateCase(list, 'case-2');
    assert.deepEqual(list.cases.map((item) => item.id), ['case-1', 'case-2', 'case-4', 'case-3']);
    assert.equal(list.cases[2].name, 'tên mới');
    assert.deepEqual(list.cases[2].input, [3, 4]);

    list = moveCase(list, 'case-4', 'up');
    assert.deepEqual(list.cases.map((item) => item.id), ['case-1', 'case-4', 'case-2', 'case-3']);
    list = moveCase(list, 'case-4', 'down');
    assert.deepEqual(list.cases.map((item) => item.id), ['case-1', 'case-2', 'case-4', 'case-3']);

    // Boundary moves are safe no-ops (same frozen object back).
    const atTop = moveCase(list, 'case-1', 'up');
    assert.equal(atTop, list);
    const atBottom = moveCase(list, 'case-3', 'down');
    assert.equal(atBottom, list);

    list = deleteCase(list, 'case-2');
    assert.deepEqual(list.cases.map((item) => item.id), ['case-1', 'case-4', 'case-3']);
    assert.equal(list.seq, 4);
    // Deleting frees the slot but never reuses the id for a new case.
    list = addCase(list, { name: 'ca 5', input: [9] });
    assert.equal(list.cases[3].id, 'case-5');

    const otherScope = { ...scope, language: 'cpp', runtimeId: 'cpp' };
    const other = createList(otherScope);
    assert.equal(listKey(otherScope), 'problem:101:rev:a1b2c3d4-0000-4000-8000-000000000001:runtime:cpp:lang:cpp');
    assert.notEqual(listKey(otherScope), listKey(scope));
    assert.equal(other.cases.length, 0);

    for (const bad of [null, {}, { problemId: 0, revisionId: 'r', runtimeId: 'p', language: 'p' }, { ...scope, revisionId: '' }]) {
        assert.equal(codeOf(() => createList(bad))?.code, CUSTOM_TEST_CODES.INVALID_SCOPE);
    }
    assert.equal(codeOf(() => addCase(list, { name: '  ', input: [1] }))?.code, CUSTOM_TEST_CODES.INVALID_CASE_NAME);
    assert.equal(codeOf(() => renameCase(list, 'case-404', 'x'))?.code, CUSTOM_TEST_CODES.UNKNOWN_CASE);
    assert.equal(codeOf(() => duplicateCase(list, 'case-404'))?.code, CUSTOM_TEST_CODES.UNKNOWN_CASE);
    assert.equal(codeOf(() => deleteCase(list, 'case-404'))?.code, CUSTOM_TEST_CODES.UNKNOWN_CASE);
    assert.equal(codeOf(() => moveCase(list, 'case-1', 'left'))?.code, CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
});

test('case input is copied, bounded by the JSON envelope the judge counts, and never mutated', () => {
    let list = createList(scope);
    const shared = [1, [2, 3]];
    list = addCase(list, { name: 'ca chia sẻ', input: shared });
    assert.deepEqual(shared, [1, [2, 3]]);

    // Caller mutation after admission cannot reach the stored case.
    shared[0] = 99;
    shared[1].push(4);
    assert.deepEqual(list.cases[0].input, [1, [2, 3]]);

    // A frozen caller value is accepted read-only: the op copies instead of writing.
    const frozenInput = Object.freeze([1, Object.freeze([2, 3])]);
    list = addCase(list, { name: 'ca đông lạnh', input: frozenInput });
    assert.deepEqual(list.cases[1].input, [1, [2, 3]]);
    assert.deepEqual(frozenInput, [1, [2, 3]]);

    // Signed zero survives the snapshot exactly as the API admission retains it.
    list = addCase(list, { name: 'ca -0', input: [-0] });
    assert.ok(Object.is(list.cases[2].input[0], -0));
    assert.notEqual(inputBytes([-0]), inputBytes([0]));

    // The bound is the canonical JSON envelope, exactly what normalizeCustomInput bounds.
    assert.equal(inputBytes('x'.repeat(65534)), 65536);
    assert.equal(inputBytes('x'.repeat(65535)), 65537);
    let boundary = createList(scope);
    boundary = addCase(boundary, { name: 'vừa đủ', input: 'x'.repeat(65534) });
    assert.equal(boundary.cases[0].bytes, 65536);
    const tooLarge = codeOf(() => addCase(boundary, { name: 'quá lớn', input: 'x'.repeat(65535) }));
    assert.equal(tooLarge?.code, CUSTOM_TEST_CODES.CUSTOM_CASE_TOO_LARGE);
    assert.equal(tooLarge?.bytes, 65537);
    // Control characters expand sixfold in the JSON frame and are refused early.
    assert.equal(
        codeOf(() => addCase(boundary, { name: 'nul', input: '\u0000'.repeat(12000) }))?.code,
        CUSTOM_TEST_CODES.CUSTOM_CASE_TOO_LARGE,
    );
    assert.equal(codeOf(() => addCase(boundary, { name: 'x', input: undefined }))?.code, CUSTOM_TEST_CODES.INVALID_CASE_INPUT);
    assert.equal(codeOf(() => addCase(boundary, { name: 'x', input: [Infinity] }))?.code, CUSTOM_TEST_CODES.INVALID_CASE_INPUT);

    // Every output object is deeply frozen: a UI cannot mutate a bound snapshot.
    const fresh = threeCaseList();
    assert.ok(Object.isFrozen(fresh) && Object.isFrozen(fresh.cases));
    assert.ok(Object.isFrozen(fresh.scope) && Object.isFrozen(fresh.cases[0]) && Object.isFrozen(fresh.cases[2].input));
});

test('snapshot digest binds ids + order + source, stays stable under rename, changes under reorder or content edit', () => {
    const list = threeCaseList();
    const first = snapshotOf(list, { sourceDigest: SOURCE_V1 });
    assert.equal(first.caseCount, 3);
    assert.equal(first.sourceDigest, SOURCE_V1);
    assert.deepEqual(first.caseIds, ['case-1', 'case-2', 'case-3']);
    assert.equal(snapshotOf(list, { sourceDigest: SOURCE_V1 }).digest, first.digest);

    const renamed = renameCase(list, 'case-1', 'đổi tên');
    assert.equal(snapshotOf(renamed, { sourceDigest: SOURCE_V1 }).digest, first.digest);

    const reordered = moveCase(list, 'case-3', 'up');
    assert.notEqual(snapshotOf(reordered, { sourceDigest: SOURCE_V1 }).digest, first.digest);

    const changedInput = deleteCase(list, 'case-2');
    assert.notEqual(snapshotOf(changedInput, { sourceDigest: SOURCE_V1 }).digest, first.digest);

    // Same list, different source: the run is bound to the exact source too.
    assert.notEqual(snapshotOf(list, { sourceDigest: SOURCE_V2 }).digest, first.digest);
    assert.equal(snapshotOf(list, { sourceDigest: SOURCE_V1 }).caseDigests['case-3'], first.caseDigests['case-3']);
    assert.ok(Object.isFrozen(first.caseDigests) && Object.isFrozen(first.caseIds));
});

test('attachResult refuses a stale snapshot, unknown case or official verdict before rendering', () => {
    const list = threeCaseList();
    const snapshot = snapshotOf(list, { sourceDigest: SOURCE_V1 });
    const bound = attachResult(list, snapshot, {
        caseId: 'case-2',
        verdict: null,
        executionStatus: 'completed',
        reasonCode: 'CUSTOM_RUN_COMPLETED',
        timeMs: 12,
        memoryKiB: 128,
    });
    assert.equal(bound.caseId, 'case-2');
    assert.equal(bound.verdict, null);
    assert.equal(bound.official, false);
    assert.equal(bound.affectsScore, false);
    assert.equal(bound.snapshotDigest, snapshot.digest);
    assert.equal(bound.sourceDigest, SOURCE_V1);
    assert.ok(Object.isFrozen(bound));

    const edited = addCase(list, { name: 'ca 4', input: [7] });
    assert.equal(
        codeOf(() => attachResult(edited, snapshot, { caseId: 'case-1', verdict: null, executionStatus: 'completed' }))?.code,
        CUSTOM_TEST_CODES.STALE_SNAPSHOT,
    );
    assert.equal(
        codeOf(() => attachResult(list, snapshot, { caseId: 'case-99', verdict: null, executionStatus: 'completed' }))?.code,
        CUSTOM_TEST_CODES.UNKNOWN_CASE,
    );
    assert.equal(
        codeOf(() => attachResult(list, { ...snapshot, digest: 'fnv1a64:0000000000000000' }, { caseId: 'case-1', verdict: null, executionStatus: 'completed' }))?.code,
        CUSTOM_TEST_CODES.STALE_SNAPSHOT,
    );
    assert.equal(
        codeOf(() => attachResult(list, { digest: snapshot.digest, caseDigests: snapshot.caseDigests, sourceDigest: '' }, { caseId: 'case-1', verdict: null, executionStatus: 'completed' }))?.code,
        CUSTOM_TEST_CODES.MISSING_SOURCE_DIGEST,
    );

    // A custom run can never carry an official verdict, and the flags are not caller inputs.
    for (const verdict of ['AC', 'WA', 'Accepted']) {
        assert.equal(
            codeOf(() => attachResult(list, snapshot, { caseId: 'case-1', verdict, executionStatus: 'failed' }))?.code,
            CUSTOM_TEST_CODES.OFFICIAL_VERDICT_REJECTED,
        );
    }
    const spoofed = attachResult(list, snapshot, {
        caseId: 'case-1',
        verdict: null,
        executionStatus: 'completed',
        official: true,
        affectsScore: true,
    });
    assert.equal(spoofed.official, false);
    assert.equal(spoofed.affectsScore, false);

    const failed = attachResult(list, snapshot, {
        caseId: 'case-3',
        verdict: 'TLE',
        executionStatus: 'failed',
        reasonCode: 'judge timeout',
    });
    assert.equal(failed.verdict, 'TLE');
    assert.equal(failed.reasonCode, 'JUDGE_RESULT');
    assert.equal(failed.official, false);
    assert.equal(
        codeOf(() => attachResult(list, snapshot, { caseId: 'case-1', verdict: null, executionStatus: 'failed' }))?.code,
        CUSTOM_TEST_CODES.INVALID_RUN_RESULT,
    );
});

test('canRun rejects over-limit, empty and unknown selections before any request is sent', () => {
    const list = threeCaseList();
    assert.deepEqual(canRun(list), {
        ok: true,
        selected: ['case-1', 'case-2', 'case-3'],
        caseCount: 3,
        totalBytes: inputBytes([1, 2]) + inputBytes([3, 4]) + inputBytes([-0, 5]),
    });
    assert.deepEqual(canRun(list, { selected: ['case-3'] }), {
        ok: true,
        selected: ['case-3'],
        caseCount: 1,
        totalBytes: inputBytes([-0, 5]),
    });
    assert.equal(canRun(createList(scope)).code, CUSTOM_TEST_CODES.NO_CASES);
    assert.equal(canRun(list, { selected: [] }).code, CUSTOM_TEST_CODES.SELECTION_EMPTY);
    assert.equal(canRun(list, { selected: ['case-1', 'case-77'] }).code, CUSTOM_TEST_CODES.UNKNOWN_SELECTION);
    assert.equal(canRun(list, { pending: 10 }).code, CUSTOM_TEST_CODES.PENDING_LIMIT);
    assert.equal(canRun(list, { pending: 9 }).ok, true);
    assert.equal(canRun(list, { pending: -1 }).code, CUSTOM_TEST_CODES.INVALID_PENDING);

    // A legacy/imported case that already exceeds the budget is refused pre-send.
    const legacy = {
        key: 'legacy',
        scope,
        seq: 1,
        cases: [{ id: 'case-1', name: 'to', input: 'y'.repeat(65535), inputDigest: 'fnv1a64:0', bytes: 65537 }],
    };
    const refused = canRun(legacy);
    assert.equal(refused.code, CUSTOM_TEST_CODES.CUSTOM_CASE_TOO_LARGE);
    assert.equal(refused.caseId, 'case-1');
    assert.equal(refused.bytes, 65537);
    assert.equal(refused.limit, 65536);
});

test('cancel is a visible state and a late result is discarded instead of reported', () => {
    const list = threeCaseList();
    const snapshot = snapshotOf(list, { sourceDigest: SOURCE_V1 });
    const run = beginRun({ list, snapshot, selected: ['case-2'] });
    assert.equal(run.status, 'pending');
    assert.deepEqual(run.selected, ['case-2']);
    assert.equal(isSettled(run), false);
    assert.equal(isCancelling(run), false);

    const cancelling = requestCancel(run);
    assert.equal(cancelling.status, 'cancelling');
    assert.equal(isCancelling(cancelling), true);
    assert.equal(isSettled(cancelling), false);

    const late = settleRun(cancelling, {
        caseId: 'case-2',
        verdict: null,
        executionStatus: 'completed',
        official: false,
    });
    assert.equal(late.status, 'canceled');
    assert.equal(late.result, null);
    assert.equal(isSettled(late), true);
    assert.equal(requestCancel(late).status, 'canceled');

    const finished = settleRun(run, { caseId: 'case-2', verdict: null, executionStatus: 'completed' });
    assert.equal(finished.status, 'finished');
    assert.equal(finished.result.caseId, 'case-2');
    assert.equal(requestCancel(finished), finished);

    // Admission failures never produce a run state at all.
    assert.equal(
        codeOf(() => beginRun({ list, snapshot: { ...snapshot, sourceDigest: '' }, selected: ['case-1'] }))?.code,
        CUSTOM_TEST_CODES.MISSING_SOURCE_DIGEST,
    );
    assert.equal(codeOf(() => beginRun({ list: createList(scope) }))?.code, CUSTOM_TEST_CODES.NO_CASES);
});
