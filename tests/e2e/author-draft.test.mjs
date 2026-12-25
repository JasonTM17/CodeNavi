/**
 * Node-safe unit tests for the Authoring unsaved-draft helper:
 *  - key scoping by domain/user/problem/revision/new
 *  - schema validation (version, types, target match, raw size limit)
 *  - storage read/write/clear, quota failures and global localStorage fallback
 *  - core/ui/dom.mjs storage.remove behavior
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
    DRAFT_PREFIX,
    MAX_DRAFT_RAW_BYTES,
    draftTarget,
    draftKey,
    serializeDraft,
    parseDraft,
    readDraft,
    writeDraft,
    clearDraft,
} = await import('../../apps/web/src/features/authoring/author-draft.mjs');
const { storage } = await import('../../apps/web/src/core/ui/dom.mjs');

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        },
    };
}

function withGlobalLocalStorage(fake, run) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
        value: fake,
        configurable: true,
        writable: true,
    });
    try {
        return run();
    } finally {
        if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
        else delete globalThis.localStorage;
    }
}

const baseInfo = {
    domainId: 'default',
    userId: 29,
    problemId: null,
    revisionId: null,
};

const sampleData = {
    title: 'Two Sum',
    statementVi: 'Mô tả tiếng Việt',
    statementEn: 'English statement',
    raw: '{"title":"Two Sum"}',
    existingProblem: '8',
};

test('draftKey scopes by domain, user, problem, revision and new target', () => {
    assert.equal(draftTarget(baseInfo), 'new');
    assert.equal(draftKey(baseInfo), `${DRAFT_PREFIX}:default:29:new`);

    const problemKey = draftKey({ ...baseInfo, problemId: 8 });
    assert.equal(problemKey, `${DRAFT_PREFIX}:default:29:8`);

    const revisionKey = draftKey({ ...baseInfo, problemId: 8, revisionId: 'rev/1' });
    assert.equal(revisionKey, `${DRAFT_PREFIX}:default:29:8:rev%2F1`);

    assert.equal(
        draftKey({ ...baseInfo, domainId: 'other domain' }),
        `${DRAFT_PREFIX}:other%20domain:29:new`,
    );
    assert.notEqual(draftKey({ ...baseInfo, userId: 30 }), draftKey(baseInfo));
    assert.notEqual(problemKey, draftKey(baseInfo));
    assert.notEqual(revisionKey, problemKey);
    assert.notEqual(revisionKey, draftKey({ ...baseInfo, problemId: 8, revisionId: 'rev/2' }));

    assert.equal(draftKey({ ...baseInfo, userId: null }), null);
    assert.equal(draftKey({ ...baseInfo, userId: undefined }), null);
    assert.equal(draftKey({ ...baseInfo, domainId: '' }), null);
    assert.equal(draftKey(null), null);
});

test('serializeDraft/parseDraft round-trip the v1 schema and validate target', () => {
    const info = { ...baseInfo, problemId: 8 };
    const text = serializeDraft(info, sampleData, 1700000000000);
    const parsed = JSON.parse(text);
    assert.deepEqual(parsed, {
        v: 1,
        savedAt: 1700000000000,
        target: '8',
        ...sampleData,
    });
    assert.deepEqual(parseDraft(text, '8'), parsed);
    assert.deepEqual(parseDraft(text, info), parsed);
    assert.equal(parseDraft(text, '9'), null);
    assert.equal(parseDraft(text, { ...info, problemId: 9 }), null);
});

test('parseDraft rejects wrong version, types, target and malformed input', () => {
    const text = serializeDraft(baseInfo, sampleData, 10);
    const valid = JSON.parse(text);
    assert.equal(parseDraft('', 'new'), null);
    assert.equal(parseDraft('{broken', 'new'), null);
    assert.equal(parseDraft('null', 'new'), null);
    assert.equal(parseDraft('[]', 'new'), null);
    assert.equal(parseDraft(null, 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, v: 2 }), 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, v: '1' }), 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, savedAt: '10' }), 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, savedAt: Number.NaN }), 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, target: '' }), 'new'), null);
    assert.equal(parseDraft(JSON.stringify({ ...valid, target: 5 }), 'new'), null);
    for (const field of ['title', 'statementVi', 'statementEn', 'raw', 'existingProblem']) {
        assert.equal(parseDraft(JSON.stringify({ ...valid, [field]: 42 }), 'new'), null);
        assert.equal(parseDraft(JSON.stringify({ ...valid, [field]: null }), 'new'), null);
    }
    assert.equal(parseDraft('{}', 'new'), null);
});

test('oversized raw manifests are rejected by both serializeDraft and parseDraft', () => {
    const tooBig = 'a'.repeat(MAX_DRAFT_RAW_BYTES + 1);
    assert.equal(serializeDraft(baseInfo, { ...sampleData, raw: tooBig }, 10), null);

    const valid = JSON.parse(serializeDraft(baseInfo, sampleData, 10));
    assert.equal(parseDraft(JSON.stringify({ ...valid, raw: tooBig }), 'new'), null);

    // A string under the character limit can still exceed the UTF-8 byte limit.
    const multibyte = '😀'.repeat(Math.floor(MAX_DRAFT_RAW_BYTES / 2));
    assert.equal(parseDraft(JSON.stringify({ ...valid, raw: multibyte }), 'new'), null);

    // Wrong field types are rejected on serialize too.
    assert.equal(serializeDraft(baseInfo, { ...sampleData, title: 123 }, 10), null);
    assert.equal(serializeDraft(baseInfo, null, 10), null);

    const store = fakeStorage();
    assert.equal(writeDraft(baseInfo, { ...sampleData, raw: tooBig }, 10, store), false);
    assert.equal(store.map.size, 0);
});

test('writeDraft/readDraft/clearDraft round-trip and stay scoped', () => {
    const store = fakeStorage();
    const info8 = { ...baseInfo, problemId: 8 };
    assert.equal(writeDraft(info8, sampleData, 500, store), true);
    const read = readDraft(info8, store);
    assert.deepEqual(read, {
        v: 1,
        savedAt: 500,
        target: '8',
        ...sampleData,
    });
    assert.equal(readDraft(baseInfo, store), null);
    assert.equal(readDraft({ ...info8, revisionId: 'r1' }, store), null);
    assert.equal(readDraft({ ...info8, userId: 30 }, store), null);

    store.map.set(draftKey(info8), '{not-json');
    assert.equal(readDraft(info8, store), null);

    assert.equal(clearDraft(info8, store), true);
    assert.equal(readDraft(info8, store), null);
    assert.equal(clearDraft(info8, store), true);
});

test('write failure or quota errors return false and preserve the previous valid draft', () => {
    const store = fakeStorage();
    const info = { ...baseInfo, problemId: 8 };
    assert.equal(writeDraft(info, sampleData, 100, store), true);
    const key = draftKey(info);
    const previous = store.map.get(key);

    store.setItem = () => {
        throw new Error('QuotaExceededError');
    };
    assert.equal(writeDraft(info, { ...sampleData, title: 'Newer' }, 200, store), false);
    assert.equal(store.map.get(key), previous);
    assert.equal(readDraft(info, store).title, 'Two Sum');

    const throwingRead = {
        getItem() {
            throw new Error('denied');
        },
    };
    assert.equal(readDraft(info, throwingRead), null);

    const throwingRemove = {
        getItem() {
            return null;
        },
        removeItem() {
            throw new Error('denied');
        },
    };
    assert.equal(clearDraft(info, throwingRemove), false);
});

test('draft helpers use a guarded global localStorage when no storage is passed', () => {
    const fake = fakeStorage();
    withGlobalLocalStorage(fake, () => {
        assert.equal(writeDraft(baseInfo, sampleData, 777), true);
        assert.equal(fake.map.has(draftKey(baseInfo)), true);
        assert.equal(readDraft(baseInfo).savedAt, 777);
        assert.equal(readDraft(baseInfo).title, 'Two Sum');
        assert.equal(clearDraft(baseInfo), true);
        assert.equal(readDraft(baseInfo), null);
    });
});

test('draft helpers work with the dom storage adapter (get/set/remove)', () => {
    const fake = fakeStorage();
    withGlobalLocalStorage(fake, () => {
        assert.equal(writeDraft(baseInfo, sampleData, 900, storage), true);
        assert.equal(readDraft(baseInfo, storage).statementEn, 'English statement');
        assert.equal(clearDraft(baseInfo, storage), true);
        assert.equal(readDraft(baseInfo, storage), null);
    });
});

test('dom storage.remove removes keys and returns false when storage throws', () => {
    const fake = fakeStorage();
    withGlobalLocalStorage(fake, () => {
        assert.equal(storage.set('codenavi.test.key', 'value'), true);
        assert.equal(storage.get('codenavi.test.key'), 'value');
        assert.equal(storage.remove('codenavi.test.key'), true);
        assert.equal(storage.get('codenavi.test.key'), null);

        fake.removeItem = () => {
            throw new Error('denied');
        };
        assert.equal(storage.remove('codenavi.test.key'), false);
    });
});
