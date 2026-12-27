import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rejudgeRequestDto } from '../../apps/api/src/contexts/submission/dto/submission-dto.ts';

const VALID = '3f2a9c61-1e4b-4a77-9a1e-2f5d6c7b8a90';

/** Runs the mapper and returns the failure identity instead of throwing. */
function failure(body: any) {
    try {
        rejudgeRequestDto(body);
        return null;
    } catch (error: any) {
        return { code: error.code, status: error.status };
    }
}

test('a canonical revision id is forwarded unchanged', () => {
    assert.deepEqual(rejudgeRequestDto({ revisionId: VALID }), { revisionId: VALID });
});

test('an omitted revision id stays optional, so rejudge can use the record revision', () => {
    assert.deepEqual(rejudgeRequestDto({}), {});
});

test('a non-string revision id is rejected before any authoring lookup', () => {
    // The controller maps the body before it reads the record or asks the authoring
    // context, so this is the boundary that decides whether such a value can travel.
    for (const revisionId of [{}, 42, ['x'], true, null]) {
        assert.deepEqual(failure({ revisionId }), { code: 'INVALID_REVISION_ID', status: 400 });
    }
});

test('an empty or non-uuid string is rejected as INVALID_REVISION_ID', () => {
    for (const revisionId of ['', 'not-a-uuid', '3f2a9c611e4b4a779a1e2f5d6c7b8a90', VALID.toUpperCase()]) {
        assert.deepEqual(failure({ revisionId }), { code: 'INVALID_REVISION_ID', status: 400 });
    }
});

test('a body that is not a plain object is INVALID_BODY', () => {
    for (const body of [null, [], 'string', 7, true]) {
        assert.deepEqual(failure(body), { code: 'INVALID_BODY', status: 400 });
    }
});

test('an unknown field is still the first thing rejected', () => {
    assert.deepEqual(failure({ revisionId: VALID, extra: 1 }), { code: 'UNEXPECTED_FIELD', status: 400 });
    assert.deepEqual(failure({ extra: 1 }), { code: 'UNEXPECTED_FIELD', status: 400 });
});
