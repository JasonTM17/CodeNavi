import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    clearPatternDraft,
    patternDraftKey,
    patternRuntimeKey,
    readPatternDraft,
    readPatternRuntime,
    writePatternDraft,
    writePatternRuntime,
} from '../../apps/web/src/features/game/pattern-draft.mjs';

function memoryStorage() {
    const map = new Map();
    return {
        getItem: (key) => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => map.set(key, String(value)),
        removeItem: (key) => map.delete(key),
        map,
    };
}

test('pattern game drafts are scoped by domain, account, level and runtime', () => {
    const session = { domainId: 'default', user: { id: 7 } };
    const base = patternDraftKey(session, 53, 'javascript');
    const otherUser = patternDraftKey({ ...session, user: { id: 8 } }, 53, 'javascript');
    const otherDomain = patternDraftKey({ ...session, domainId: 'school' }, 53, 'javascript');
    const otherLevel = patternDraftKey(session, 54, 'javascript');
    const otherRuntime = patternDraftKey(session, 53, 'python');
    const guest = patternDraftKey({ domainId: 'default', user: null }, 53, 'javascript');
    assert.equal(new Set([base, otherUser, otherDomain, otherLevel, otherRuntime, guest]).size, 6);
    assert.match(guest, /:guest:/);
});

test('pattern drafts round-trip and survive storage faults', () => {
    const store = memoryStorage();
    const key = patternDraftKey({ domainId: 'default', user: { id: 1 } }, 53, 'javascript');
    assert.equal(readPatternDraft(key, store), null);
    assert.equal(writePatternDraft(key, 'class Factory {}', store), true);
    assert.equal(readPatternDraft(key, store), 'class Factory {}');
    assert.equal(clearPatternDraft(key, store), true);
    assert.equal(readPatternDraft(key, store), null);

    const broken = {
        getItem: () => { throw new Error('blocked'); },
        setItem: () => { throw new Error('quota'); },
        removeItem: () => { throw new Error('blocked'); },
    };
    assert.equal(writePatternDraft(key, 'x', broken), false);
    assert.equal(readPatternDraft(key, broken), null);
    assert.equal(clearPatternDraft(key, broken), false);
    assert.equal(writePatternDraft('other-prefix', 'x', store), false);
    assert.equal(writePatternDraft(key, 'x'.repeat(600 * 1024), store), false);
});

test('pattern runtime choice is validated against available runtimes and scoped per level', () => {
    const store = memoryStorage();
    const session = { domainId: 'default', user: { id: 2 } };
    const key = patternRuntimeKey(session, 53);
    assert.equal(key, patternRuntimeKey(session, 53));
    assert.notEqual(key, patternRuntimeKey(session, 54));
    const allowed = ['python', 'javascript'];
    assert.equal(readPatternRuntime(key, allowed, store), null);
    assert.equal(writePatternRuntime(key, 'javascript', allowed, store), true);
    assert.equal(readPatternRuntime(key, allowed, store), 'javascript');
    assert.equal(readPatternRuntime(key, ['python'], store), null, 'unavailable runtime is ignored');
    assert.equal(writePatternRuntime(key, 'cpp', allowed, store), false);
});
