/**
 * Unit tests for game level draft storage scoping (R01): keys must include
 * domain + account (or guest fallback) + level + revision (+ runtime for code)
 * so drafts never leak across accounts, and legacy unscoped keys are ignored.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGameDraftController } from '../../apps/web/src/core/state/draft-store.mjs';

test('unsaved game edits survive quota failure and clear the warning only after all retries', () => {
    const storage = memoryStorage();
    const changes = [];
    const options = { levelId: '1', storage, onUnsavedChange: value => changes.push(value) };
    const drafts = createGameDraftController(options);
    drafts.patternDrafts.set('java', 'old');
    const save = storage.setItem;
    storage.setItem = () => { throw new Error('quota'); };
    assert.equal(drafts.patternDrafts.set('java', 'new'), drafts.patternDrafts);
    drafts.patternDrafts.set('python', '');
    assert.equal(drafts.patternDrafts.get('java'), 'new');
    assert.equal(createGameDraftController(options).patternDrafts.get('java'), 'old');
    storage.setItem = save;
    drafts.patternDrafts.set('java', 'new');
    assert.deepEqual(changes, [true]);
    drafts.patternDrafts.set('python', '');
    assert.deepEqual(changes, [true, false]);
    const reopened = createGameDraftController(options);
    assert.equal(reopened.patternDrafts.get('java'), 'new');
    assert.equal(reopened.patternDrafts.get('python'), '');
});

const previousLocation = globalThis.location;
if (!globalThis.location || typeof globalThis.location.pathname !== 'string') {
    globalThis.location = { pathname: '/codenavi/game/level/1' };
}
const {
    gameDraftKey,
    gameCodeDraftKey,
    readGameDraft,
    writeGameDraft,
    removeGameDraft,
} = await import('../../apps/web/src/features/game/level-view.mjs');
if (previousLocation === undefined) delete globalThis.location;
else globalThis.location = previousLocation;

test('opening the pattern editor never writes starter code over a draft', async (t) => {
    const { createPatternArena } = await import('../../apps/web/src/features/game/level-arena-pattern.mjs');
    const previous = globalThis.document;
    const previousObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    t.after(() => {
        if (previousObserver === undefined) delete globalThis.ResizeObserver;
        else globalThis.ResizeObserver = previousObserver;
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    });
    const element = () => Object.assign(new EventTarget(), {
        children: [], style: { setProperty() {} }, classList: { add() {}, remove() {} },
        append() {}, replaceChildren() {}, setAttribute() {}, hasAttribute: () => false,
    });
    globalThis.document = { createElement: element, createDocumentFragment: element, createTextNode: element };
    for (const saved of ['my solution', '', undefined]) {
        const patternDrafts = new Map(saved === undefined ? [] : [['java', saved]]);
        const arena = createPatternArena({
            problem: { starterCode: { java: 'starter' } }, patternRuntimes: ['java'],
            getRuntime: () => 'java', setRuntime() {}, patternDrafts, controlHint: element(),
        });
        assert.equal(arena.editor.value, saved ?? 'starter');
        assert.equal(patternDrafts.get('java'), saved);
        arena.editor.value = 'edited';
        arena.editor.dispatchEvent(new Event('input'));
        assert.equal(patternDrafts.get('java'), 'edited');
        arena.dispose();
    }
});

function memoryStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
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

const ALICE = Object.freeze({ domainId: 'default', user: { id: 7 } });
const BOB = Object.freeze({ domainId: 'default', user: { id: 8 } });
const GUEST = Object.freeze({ domainId: 'default', user: null });

test('scoped game draft keys include domain, account, level, revision and runtime', () => {
    assert.equal(
        gameDraftKey({ session: ALICE, levelId: 41, revisionId: 'rev-sys-1' }),
        'codenavi:game:draft:v2:domain:default:uid:7:level:41:revision:rev-sys-1',
    );
    assert.equal(
        gameCodeDraftKey({ session: ALICE, levelId: '1', revisionId: 'rev-code-1', runtimeId: 'javascript' }),
        'codenavi:game:code:draft:v2:domain:default:uid:7:level:1:revision:rev-code-1:runtime:javascript',
    );
    assert.equal(
        gameDraftKey({ session: BOB, levelId: 41, revisionId: 'rev-sys-1' }),
        'codenavi:game:draft:v2:domain:default:uid:8:level:41:revision:rev-sys-1',
    );
    assert.equal(
        gameDraftKey({ session: { domainId: 'other', user: { id: 7 } }, levelId: 41, revisionId: 'rev-sys-1' }),
        'codenavi:game:draft:v2:domain:other:uid:7:level:41:revision:rev-sys-1',
    );
});

test('guest fallback and missing scope values stay scoped and never collide with accounts', () => {
    const guestKey = gameCodeDraftKey({ session: null, levelId: '1', revisionId: 'rev-1', runtimeId: 'python' });
    assert.equal(
        guestKey,
        'codenavi:game:code:draft:v2:domain:default:uid:guest:level:1:revision:rev-1:runtime:python',
    );
    assert.equal(
        gameCodeDraftKey({ session: GUEST, levelId: '1', revisionId: 'rev-1', runtimeId: 'python' }),
        guestKey,
    );
    assert.notEqual(
        guestKey,
        gameCodeDraftKey({ session: ALICE, levelId: '1', revisionId: 'rev-1', runtimeId: 'python' }),
    );
    assert.match(
        gameDraftKey({ session: GUEST, levelId: 41 }),
        /^codenavi:game:draft:v2:domain:default:uid:guest:level:41:revision:unknown$/,
    );
    // Incomplete scope returns null instead of writing an unscoped/shared key.
    assert.equal(gameDraftKey({ session: ALICE, levelId: '', revisionId: 'rev-1' }), null);
    assert.equal(gameCodeDraftKey({ session: ALICE, levelId: '1', revisionId: 'rev-1', runtimeId: '' }), null);
    assert.equal(gameCodeDraftKey(null), null);
});

test('legacy unscoped drafts are ignored and never leak between accounts', () => {
    const store = memoryStorage({
        'codenavi:game:code:draft:1:javascript': 'alice legacy code',
        'codenavi:game:draft:41': '{"legacyTopology":true}',
    });
    const aliceCode = gameCodeDraftKey({ session: ALICE, levelId: '1', revisionId: 'rev-1', runtimeId: 'javascript' });
    const bobCode = gameCodeDraftKey({ session: BOB, levelId: '1', revisionId: 'rev-1', runtimeId: 'javascript' });
    const guestCode = gameCodeDraftKey({ session: GUEST, levelId: '1', revisionId: 'rev-1', runtimeId: 'javascript' });

    // Neither account nor guest is served the unknown-owner legacy value.
    assert.equal(readGameDraft(aliceCode, store), null);
    assert.equal(readGameDraft(bobCode, store), null);
    assert.equal(readGameDraft(guestCode, store), null);

    // Alice's scoped save is visible only to Alice's exact scope.
    assert.equal(writeGameDraft(aliceCode, 'alice scoped code', store), true);
    assert.equal(readGameDraft(aliceCode, store), 'alice scoped code');
    assert.equal(readGameDraft(bobCode, store), null);
    assert.equal(readGameDraft(guestCode, store), null);
    assert.equal(store.getItem('codenavi:game:code:draft:1:javascript'), 'alice legacy code');

    // Generic System Design drafts behave the same.
    const aliceSys = gameDraftKey({ session: ALICE, levelId: 41, revisionId: 'rev-sys' });
    const bobSys = gameDraftKey({ session: BOB, levelId: 41, revisionId: 'rev-sys' });
    assert.equal(readGameDraft(aliceSys, store), null);
    assert.equal(writeGameDraft(aliceSys, '{"nodes":[]}', store), true);
    assert.equal(readGameDraft(aliceSys, store), '{"nodes":[]}');
    assert.equal(readGameDraft(bobSys, store), null);
});

test('draft save/load round-trips per runtime/revision and key conversion is idempotent', () => {
    const store = memoryStorage();
    const scope = { session: ALICE, levelId: '1', revisionId: 'rev-1', runtimeId: 'javascript' };
    const first = gameCodeDraftKey(scope);
    const second = gameCodeDraftKey({
        session: { domainId: 'default', user: { id: '7' } },
        levelId: 1,
        revisionId: '  rev-1  ',
        runtimeId: 'javascript',
    });
    const third = gameCodeDraftKey(scope);
    assert.equal(first, second);
    assert.equal(second, third);

    const sizeBefore = store.map.size;
    writeGameDraft(first, 'draft v1', store);
    writeGameDraft(second, 'draft v2', store);
    assert.equal(store.map.size, sizeBefore + 1, 'repeated conversion/save must not add duplicate keys');
    assert.equal(readGameDraft(third, store), 'draft v2');

    // Other runtimes and revisions stay isolated even for the same account/level.
    const pythonKey = gameCodeDraftKey({ ...scope, runtimeId: 'python' });
    const nextRevisionKey = gameCodeDraftKey({ ...scope, revisionId: 'rev-2' });
    assert.notEqual(pythonKey, first);
    assert.notEqual(nextRevisionKey, first);
    assert.equal(readGameDraft(pythonKey, store), null);
    assert.equal(readGameDraft(nextRevisionKey, store), null);
    writeGameDraft(pythonKey, 'python draft', store);
    writeGameDraft(nextRevisionKey, 'revision 2 draft', store);
    assert.equal(readGameDraft(first, store), 'draft v2');
    assert.equal(readGameDraft(pythonKey, store), 'python draft');
    assert.equal(readGameDraft(nextRevisionKey, store), 'revision 2 draft');

    assert.equal(writeGameDraft(first, 'draft v3', store), true);
    assert.equal(readGameDraft(first, store), 'draft v3');
    assert.equal(removeGameDraft(first, store), true);
    assert.equal(readGameDraft(first, store), null);
    assert.equal(removeGameDraft(first, store), true);
});

test('draft storage helpers degrade gracefully when localStorage is unavailable or fails', () => {
    const broken = {
        getItem() {
            throw new Error('storage denied');
        },
        setItem() {
            throw new Error('quota exceeded');
        },
        removeItem() {
            throw new Error('storage denied');
        },
    };
    assert.equal(readGameDraft('scope', broken), null);
    assert.equal(writeGameDraft('scope', 'value', broken), false);
    assert.equal(removeGameDraft('scope', broken), false);
    assert.equal(readGameDraft('scope', null), null);
    assert.equal(writeGameDraft('scope', 'value', null), false);
    assert.equal(removeGameDraft('scope', null), false);
    assert.equal(readGameDraft(null, memoryStorage()), null);
    assert.equal(writeGameDraft(null, 'value', memoryStorage()), false);
    assert.equal(removeGameDraft(null, memoryStorage()), false);
    // Node has no global localStorage; omitted storage must not throw.
    assert.equal(readGameDraft('scope'), null);
    assert.equal(writeGameDraft('scope', 'value'), false);
    assert.equal(removeGameDraft('scope'), false);
});
