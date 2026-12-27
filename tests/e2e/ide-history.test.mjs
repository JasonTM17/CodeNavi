/**
 * Contract tests for `apps/web/src/domain/ide-history.mjs` (plan F1, row
 * `Lịch sử`). Every number below is an asserted boundary, not a smoke check.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    HISTORY_CODES,
    HISTORY_LAYERS,
    MAX_AUTOSAVE_ENTRIES,
    MAX_MANUAL_ENTRIES,
    MAX_SUBMITTED_ENTRIES,
    MAX_SNAPSHOT_BYTES,
    MAX_AUTOSAVE_BYTES,
    MAX_DIFF_LINES,
    digestSource,
    ownerKeyOf,
    historyScopeKey,
    createHistory,
    recordAutosave,
    saveCheckpoint,
    recordSubmitted,
    listEntries,
    listLayers,
    selectEntry,
    deleteEntry,
    clearDraft,
    restoreAsNew,
    restoreEntry,
    requiresDraftConfirmation,
    diffVersions,
} from '../../apps/web/src/domain/ide-history.mjs';

const OWNER = ownerKeyOf({ domainId: 'public', user: { id: 42 } });
const OTHER = ownerKeyOf({ domainId: 'public', user: { id: 43 } });
const SCOPE = { problemId: 101, revisionId: 'rev-1', runtimeId: 'python' };
const CPP_SCOPE = { ...SCOPE, runtimeId: 'cpp' };
const REV2_SCOPE = { ...SCOPE, revisionId: 'rev-2' };
const T0 = 1_800_000_000_000;

function codeOf(fn) {
    try {
        fn();
    } catch (error) {
        return { code: error.code };
    }
    return null;
}

function autosaves(history, scope = SCOPE, owner = OWNER) {
    return listEntries(history, { owner, scope, layer: 'autosave' });
}

test('owner key follows the real session shape and history keys follow problem + revision + runtime', () => {
    assert.equal(OWNER, 'domain:public:user:42');
    assert.equal(ownerKeyOf({ domainId: 'a b', userId: 7 }), 'domain:a%20b:user:7');
    assert.equal(historyScopeKey(SCOPE), 'problem:101:rev:rev-1:runtime:python');
    assert.equal(historyScopeKey(CPP_SCOPE), 'problem:101:rev:rev-1:runtime:cpp');
    for (const bad of [
        null,
        {},
        { domainId: '', user: { id: 1 } },
        { domainId: 'x', user: { id: 0 } },
        { domainId: 'x' },
    ]) {
        assert.equal(codeOf(() => ownerKeyOf(bad))?.code, HISTORY_CODES.INVALID_OWNER);
    }
    for (const bad of [null, { problemId: 0, revisionId: 'r', runtimeId: 'p' }, { ...SCOPE, revisionId: '' }]) {
        assert.equal(codeOf(() => historyScopeKey(bad))?.code, HISTORY_CODES.INVALID_SCOPE);
    }
    const history = createHistory(OWNER);
    assert.deepEqual(history.entries, []);
    assert.equal(history.v, 1);
    assert.equal(history.seq, 0);
    assert.ok(Object.isFrozen(history) && Object.isFrozen(history.entries));
});

test('autosave, manual and submitted are three isolated layers of the same scope', () => {
    let history = createHistory(OWNER);
    history = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'print(1)', now: T0 });
    history = saveCheckpoint(history, {
        owner: OWNER,
        scope: SCOPE,
        name: 'bản chạy được',
        source: 'print(2)',
        now: T0 + 1,
    });
    history = recordSubmitted(history, {
        owner: OWNER,
        scope: SCOPE,
        source: 'print(3)',
        recordId: 'rec-1',
        generation: 1,
        now: T0 + 2,
        customTestsDigest: 'fnv1a64:1111111111111111',
    });

    const layers = listLayers(history, { owner: OWNER, scope: SCOPE });
    assert.equal(layers.autosave.length, 1);
    assert.equal(layers.manual.length, 1);
    assert.equal(layers.submitted.length, 1);
    assert.equal(layers.autosave[0].layer, 'autosave');
    assert.equal(layers.manual[0].layer, 'manual');
    assert.equal(layers.manual[0].name, 'bản chạy được');
    assert.equal(layers.submitted[0].layer, 'submitted');
    assert.equal(layers.submitted[0].recordId, 'rec-1');
    assert.equal(layers.submitted[0].generation, 1);
    assert.equal(layers.submitted[0].customTestsDigest, 'fnv1a64:1111111111111111');
    assert.deepEqual(layers.manual[0].scope, SCOPE);

    // Selecting one version never leaks into another layer.
    assert.equal(selectEntry(history, { owner: OWNER, entryId: layers.autosave[0].id }).source, 'print(1)');
    assert.equal(selectEntry(history, { owner: OWNER, entryId: layers.manual[0].id }).source, 'print(2)');
    assert.equal(selectEntry(history, { owner: OWNER, entryId: layers.submitted[0].id }).source, 'print(3)');
    assert.equal(selectEntry(history, { owner: OWNER, entryId: 'entry-999' }), null);

    // A runtime / revision change starts its own empty layers.
    assert.equal(autosaves(history, CPP_SCOPE).length, 0);
    assert.equal(autosaves(history, REV2_SCOPE).length, 0);
    assert.equal(listLayers(history, { owner: OWNER, scope: CPP_SCOPE }).manual.length, 0);
});

test('autosave ring keeps exactly the newest 20 and skips identical content', () => {
    let history = createHistory(OWNER);
    for (let index = 1; index <= 25; index += 1) {
        history = recordAutosave(history, {
            owner: OWNER,
            scope: SCOPE,
            source: `v${index}`,
            now: T0 + index,
        });
    }
    assert.equal(MAX_AUTOSAVE_ENTRIES, 20);
    const kept = autosaves(history);
    assert.equal(kept.length, 20);
    assert.deepEqual(
        kept.map((entry) => entry.id),
        Array.from({ length: 20 }, (_, index) => `entry-${25 - index}`),
    );
    assert.equal(kept[0].source, 'v25');
    assert.equal(kept[19].source, 'v6');
    assert.equal(kept[19].createdAt, T0 + 6);
    assert.equal(history.entries.length, 20);

    // The debounce contract: same content on the same scope is a no-op.
    const unchanged = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'v25', now: T0 + 100 });
    assert.equal(unchanged, history);
    assert.equal(autosaves(unchanged).length, 20);

    // Same content on another scope is a real new snapshot.
    const otherRuntime = recordAutosave(history, { owner: OWNER, scope: CPP_SCOPE, source: 'v25', now: T0 + 101 });
    assert.equal(autosaves(otherRuntime, CPP_SCOPE).length, 1);
    assert.equal(autosaves(otherRuntime, SCOPE).length, 20);
});

test('autosave byte budget evicts the oldest snapshot and refuses an oversized source', () => {
    let history = createHistory(OWNER);
    for (let index = 1; index <= 9; index += 1) {
        history = recordAutosave(history, {
            owner: OWNER,
            scope: SCOPE,
            source: `${'x'.repeat(MAX_SNAPSHOT_BYTES - 1)}${index}`,
            now: T0 + index,
        });
    }
    const kept = autosaves(history);
    assert.equal(MAX_AUTOSAVE_BYTES, 2097152);
    assert.equal(MAX_SNAPSHOT_BYTES, 262144);
    assert.equal(kept.length, 8);
    assert.equal(
        kept.reduce((total, entry) => total + entry.bytes, 0),
        2097152,
    );
    assert.deepEqual(
        kept.map((entry) => entry.id),
        ['entry-9', 'entry-8', 'entry-7', 'entry-6', 'entry-5', 'entry-4', 'entry-3', 'entry-2'],
    );

    // Exactly at the bound is accepted; one byte over is refused with its size.
    const boundary = recordAutosave(history, {
        owner: OWNER,
        scope: REV2_SCOPE,
        source: 'y'.repeat(MAX_SNAPSHOT_BYTES),
        now: T0 + 10,
    });
    assert.equal(autosaves(boundary, REV2_SCOPE)[0].bytes, 262144);
    assert.equal(
        codeOf(() =>
            recordAutosave(history, {
                owner: OWNER,
                scope: REV2_SCOPE,
                source: 'y'.repeat(MAX_SNAPSHOT_BYTES + 1),
                now: T0 + 11,
            }),
        )?.code,
        HISTORY_CODES.SNAPSHOT_TOO_LARGE,
    );
});

test('checkpoints are capped at 30, named, and the oldest checkpoint is evicted first', () => {
    let history = createHistory(OWNER);
    for (let index = 1; index <= 32; index += 1) {
        history = saveCheckpoint(history, {
            owner: OWNER,
            scope: SCOPE,
            name: `mốc ${index}`,
            source: `code ${index}`,
            now: T0 + index,
        });
    }
    assert.equal(MAX_MANUAL_ENTRIES, 30);
    const kept = listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'manual' });
    assert.equal(kept.length, 30);
    assert.equal(kept[0].id, 'entry-32');
    assert.equal(kept[0].name, 'mốc 32');
    assert.equal(kept[29].id, 'entry-3');
    assert.equal(kept[29].name, 'mốc 3');
    // Autosave was not touched by the manual retention rule.
    assert.equal(autosaves(history).length, 0);
});

test('autosave evicts the oldest entry first by insertion time, then the oldest large entries', () => {
    // An ancient tiny snapshot leaves before any newer 256 KiB snapshot.
    let history = createHistory(OWNER);
    history = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'tiny', now: T0 });
    for (let index = 1; index <= 8; index += 1) {
        history = recordAutosave(history, {
            owner: OWNER,
            scope: SCOPE,
            source: `${'z'.repeat(MAX_SNAPSHOT_BYTES - 1)}${index}`,
            now: T0 + index,
        });
    }
    const kept = autosaves(history);
    assert.equal(kept.length, 8);
    assert.equal(kept.some((entry) => entry.id === 'entry-1'), false);
    assert.deepEqual(
        kept.map((entry) => entry.id),
        ['entry-9', 'entry-8', 'entry-7', 'entry-6', 'entry-5', 'entry-4', 'entry-3', 'entry-2'],
    );
    assert.equal(
        kept.reduce((total, entry) => total + entry.bytes, 0),
        2097152,
    );
    assert.equal(kept[0].createdAt, T0 + 8);

    // Size never decides: an older 256 KiB snapshot leaves while a newer tiny one stays.
    let mixed = createHistory(OWNER);
    mixed = recordAutosave(mixed, {
        owner: OWNER,
        scope: SCOPE,
        source: 'q'.repeat(MAX_SNAPSHOT_BYTES),
        now: T0,
    });
    mixed = recordAutosave(mixed, { owner: OWNER, scope: SCOPE, source: 'tiny', now: T0 + 1 });
    for (let index = 1; index <= 7; index += 1) {
        mixed = recordAutosave(mixed, {
            owner: OWNER,
            scope: SCOPE,
            source: `${'w'.repeat(MAX_SNAPSHOT_BYTES - 1)}${index}`,
            now: T0 + 1 + index,
        });
    }
    const mixedKept = autosaves(mixed);
    assert.equal(mixedKept.some((entry) => entry.id === 'entry-1'), false);
    assert.equal(mixedKept.some((entry) => entry.source === 'tiny'), true);
    assert.equal(mixedKept.length, 8);
    assert.equal(
        mixedKept.reduce((total, entry) => total + entry.bytes, 0),
        7 * MAX_SNAPSHOT_BYTES + 4,
    );
});

test('the autosave count cap drops the oldest entries whatever their size', () => {
    let history = createHistory(OWNER);
    for (let index = 1; index <= 20; index += 1) {
        history = recordAutosave(history, {
            owner: OWNER,
            scope: SCOPE,
            source: `t${index}`,
            now: T0 + index,
        });
    }
    for (let index = 1; index <= 5; index += 1) {
        history = recordAutosave(history, {
            owner: OWNER,
            scope: SCOPE,
            source: `${'b'.repeat(MAX_SNAPSHOT_BYTES - 1)}${index}`,
            now: T0 + 20 + index,
        });
    }
    const kept = autosaves(history);
    assert.equal(kept.length, 20);
    assert.equal(kept[0].id, 'entry-25');
    assert.equal(kept[19].id, 'entry-6');
    // The five big snapshots survive; the 5 oldest tiny entries do not.
    assert.equal(kept.filter((entry) => entry.bytes === MAX_SNAPSHOT_BYTES).length, 5);
    assert.equal(history.entries.some((entry) => entry.id === 'entry-1'), false);
    assert.equal(
        kept.reduce((total, entry) => total + entry.bytes, 0),
        5 * MAX_SNAPSHOT_BYTES + 41,
    );
});

test('a submitted copy is immutable: autosave and restore never rewrite it', () => {
    let history = createHistory(OWNER);
    history = recordSubmitted(history, {
        owner: OWNER,
        scope: SCOPE,
        source: 'answer-v1',
        recordId: 'rec-7',
        generation: 1,
        now: T0,
    });
    const before = listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'submitted' })[0];
    assert.equal(before.source, 'answer-v1');
    assert.equal(before.recordId, 'rec-7');
    assert.equal(before.generation, 1);
    assert.ok(Object.isFrozen(before));

    history = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'answer-v1', now: T0 + 1 });
    const afterAutosave = listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'submitted' })[0];
    assert.deepEqual(afterAutosave, before);
    assert.equal(autosaves(history).length, 1);
    assert.notEqual(autosaves(history)[0].id, before.id);

    history = restoreEntry(history, { owner: OWNER, entryId: before.id, now: T0 + 2 });
    const restored = autosaves(history)[0];
    assert.equal(restored.source, 'answer-v1');
    assert.equal(restored.createdAt, T0 + 2);
    assert.equal(restored.id, 'entry-3');
    assert.deepEqual(restored.origin, { id: before.id, layer: 'submitted' });
    assert.deepEqual(listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'submitted' })[0], before);

    // Re-recording the same record replays instead of rewriting.
    const replay = recordSubmitted(history, {
        owner: OWNER,
        scope: SCOPE,
        source: 'answer-v1',
        recordId: 'rec-7',
        generation: 2,
        now: T0 + 3,
    });
    assert.equal(replay, history);
    assert.equal(listEntries(replay, { owner: OWNER, scope: SCOPE, layer: 'submitted' })[0].generation, 1);
    assert.equal(
        codeOf(() =>
            recordSubmitted(history, {
                owner: OWNER,
                scope: SCOPE,
                source: 'answer-v2',
                recordId: 'rec-7',
                generation: 3,
                now: T0 + 4,
            }),
        )?.code,
        HISTORY_CODES.RECORD_CONFLICT,
    );
    assert.equal(
        codeOf(() => deleteEntry(history, { owner: OWNER, entryId: before.id }))?.code,
        HISTORY_CODES.SUBMITTED_IMMUTABLE,
    );
});

test('restoreAsNew returns a new id and timestamp and never mutates the origin', () => {
    let history = createHistory(OWNER);
    history = saveCheckpoint(history, { owner: OWNER, scope: SCOPE, name: 'gốc', source: 'code-a', now: T0 });
    const origin = listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'manual' })[0];
    const restored = restoreAsNew(origin, { now: T0 + 90 });
    assert.notEqual(restored.id, origin.id);
    assert.equal(restored.createdAt, T0 + 90);
    assert.equal(restored.layer, 'manual');
    assert.equal(restored.name, 'gốc');
    assert.equal(restored.source, 'code-a');
    assert.equal(restored.sourceDigest, origin.sourceDigest);
    assert.equal(origin.createdAt, T0);
    assert.deepEqual(listEntries(history, { owner: OWNER, scope: SCOPE, layer: 'manual' }), [origin]);

    // A checkpoint can also restore into the live draft layer, without its label.
    const asDraft = restoreAsNew(origin, { now: T0 + 91, layer: 'autosave' });
    assert.equal(asDraft.layer, 'autosave');
    assert.equal(asDraft.name, null);

    // Restoring a submitted answer is a draft; it can never become a record.
    const submitted = recordSubmitted(history, {
        owner: OWNER,
        scope: SCOPE,
        source: 'answer',
        recordId: 'rec-9',
        generation: 1,
        now: T0 + 1,
    });
    const submittedEntry = listEntries(submitted, { owner: OWNER, scope: SCOPE, layer: 'submitted' })[0];
    assert.equal(
        codeOf(() => restoreAsNew(submittedEntry, { now: T0 + 2, layer: 'submitted' }))?.code,
        HISTORY_CODES.RESTORE_TO_SUBMITTED_FORBIDDEN,
    );
    assert.equal(
        codeOf(() => restoreAsNew(submittedEntry, { layer: 'autosave' }))?.code,
        HISTORY_CODES.INVALID_CLOCK,
    );
    assert.equal(
        codeOf(() => restoreAsNew({ ...submittedEntry, scope: null }, { now: T0 }))?.code,
        HISTORY_CODES.INVALID_SCOPE,
    );
    assert.equal(
        codeOf(() => deleteEntry(history, { owner: OWNER, entryId: 'entry-404' }))?.code,
        HISTORY_CODES.UNKNOWN_ENTRY,
    );
});

test('a foreign owner reads nothing and every write is refused', () => {
    let history = createHistory(OWNER);
    history = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'private draft', now: T0 });
    const entryId = autosaves(history)[0].id;
    assert.deepEqual(listEntries(history, { owner: OTHER, scope: SCOPE }), []);
    assert.deepEqual(listLayers(history, { owner: OTHER, scope: SCOPE }), {
        autosave: [],
        manual: [],
        submitted: [],
    });
    assert.equal(selectEntry(history, { owner: OTHER, entryId }), null);
    assert.equal(selectEntry(history, { owner: OTHER, entryId: 'entry-1' }), null);

    for (const write of [
        () => recordAutosave(history, { owner: OTHER, scope: SCOPE, source: 'x', now: T0 }),
        () => saveCheckpoint(history, { owner: OTHER, scope: SCOPE, name: 'x', source: 'x', now: T0 }),
        () =>
            recordSubmitted(history, {
                owner: OTHER,
                scope: SCOPE,
                source: 'x',
                recordId: 'rec-x',
                generation: 0,
                now: T0,
            }),
        () => deleteEntry(history, { owner: OTHER, entryId }),
        () => clearDraft(history, { owner: OTHER, problemId: 101, revisionId: 'rev-1' }),
        () => restoreEntry(history, { owner: OTHER, entryId, now: T0 }),
    ]) {
        assert.equal(codeOf(write)?.code, HISTORY_CODES.FORBIDDEN_OWNER);
    }
    assert.equal(autosaves(history).length, 1);
});

test('clearDraft removes local drafts of one revision and keeps submitted copies', () => {
    let history = createHistory(OWNER);
    history = recordAutosave(history, { owner: OWNER, scope: SCOPE, source: 'py draft', now: T0 });
    history = recordAutosave(history, { owner: OWNER, scope: CPP_SCOPE, source: 'cpp draft', now: T0 + 1 });
    history = recordAutosave(history, { owner: OWNER, scope: REV2_SCOPE, source: 'newer draft', now: T0 + 2 });
    history = saveCheckpoint(history, { owner: OWNER, scope: SCOPE, name: 'mốc', source: 'cp', now: T0 + 3 });
    history = recordSubmitted(history, {
        owner: OWNER,
        scope: SCOPE,
        source: 'submitted code',
        recordId: 'rec-2',
        generation: 0,
        now: T0 + 4,
    });
    assert.equal(history.entries.length, 5);

    const cleared = clearDraft(history, { owner: OWNER, problemId: 101, revisionId: 'rev-1' });
    assert.equal(cleared.entries.length, 2);
    assert.equal(autosaves(cleared).length, 0);
    assert.equal(listEntries(cleared, { owner: OWNER, scope: SCOPE, layer: 'manual' }).length, 0);
    assert.equal(listEntries(cleared, { owner: OWNER, scope: SCOPE, layer: 'submitted' }).length, 1);
    assert.equal(autosaves(cleared, REV2_SCOPE).length, 1);
    assert.equal(autosaves(cleared, REV2_SCOPE)[0].source, 'newer draft');

    // Nothing to clear returns the same frozen history.
    assert.equal(clearDraft(cleared, { owner: OWNER, problemId: 101, revisionId: 'rev-1' }), cleared);
    assert.equal(
        codeOf(() => clearDraft(history, { owner: OWNER, problemId: 0, revisionId: 'rev-1' }))?.code,
        HISTORY_CODES.INVALID_SCOPE,
    );
});

test('diffVersions reports exact 1-based line numbers, hunks and edited counts', () => {
    const left = 'a\nb\nc\nd\ne';
    const right = 'a\nB\nc\nd\nE\nf';
    const diff = diffVersions(left, right);
    assert.deepEqual(diff.added, [
        { line: 2, text: 'B' },
        { line: 5, text: 'E' },
        { line: 6, text: 'f' },
    ]);
    assert.deepEqual(diff.removed, [
        { line: 2, text: 'b' },
        { line: 5, text: 'e' },
    ]);
    assert.equal(diff.added.length, 3);
    assert.equal(diff.removed.length, 2);
    assert.deepEqual(diff.editedLines, { left: 2, right: 3 });
    assert.equal(diff.leftLines, 5);
    assert.equal(diff.rightLines, 6);
    assert.equal(diff.identical, false);
    assert.deepEqual(diff.hunks, [
        {
            rows: [
                { type: 'del', text: 'b', leftLine: 2, rightLine: null },
                { type: 'add', text: 'B', leftLine: null, rightLine: 2 },
            ],
            fromStart: 2,
            fromCount: 1,
            toStart: 2,
            toCount: 1,
        },
        {
            rows: [
                { type: 'del', text: 'e', leftLine: 5, rightLine: null },
                { type: 'add', text: 'E', leftLine: null, rightLine: 5 },
                { type: 'add', text: 'f', leftLine: null, rightLine: 6 },
            ],
            fromStart: 5,
            fromCount: 1,
            toStart: 5,
            toCount: 2,
        },
    ]);
    assert.ok(Object.isFrozen(diff) && Object.isFrozen(diff.hunks) && Object.isFrozen(diff.hunks[0].rows));

    // Reversed sides mirror the numbers exactly.
    const reversed = diffVersions(right, left);
    assert.deepEqual(reversed.added, [
        { line: 2, text: 'b' },
        { line: 5, text: 'e' },
    ]);
    assert.deepEqual(reversed.removed, [
        { line: 2, text: 'B' },
        { line: 5, text: 'E' },
        { line: 6, text: 'f' },
    ]);
    assert.deepEqual(reversed.editedLines, { left: 3, right: 2 });
    assert.deepEqual(reversed.hunks, [
        {
            rows: [
                { type: 'del', text: 'B', leftLine: 2, rightLine: null },
                { type: 'add', text: 'b', leftLine: null, rightLine: 2 },
            ],
            fromStart: 2,
            fromCount: 1,
            toStart: 2,
            toCount: 1,
        },
        {
            rows: [
                { type: 'del', text: 'E', leftLine: 5, rightLine: null },
                { type: 'del', text: 'f', leftLine: 6, rightLine: null },
                { type: 'add', text: 'e', leftLine: null, rightLine: 5 },
            ],
            fromStart: 5,
            fromCount: 2,
            toStart: 5,
            toCount: 1,
        },
    ]);

    const same = diffVersions('x\ny', 'x\ny');
    assert.deepEqual(same.added, []);
    assert.deepEqual(same.removed, []);
    assert.deepEqual(same.hunks, []);
    assert.deepEqual(same.editedLines, { left: 0, right: 0 });
    assert.equal(same.identical, true);

    // CRLF is normalised before diffing so Windows drafts compare as text.
    assert.deepEqual(diffVersions('a\r\nb', 'a\nb').editedLines, { left: 0, right: 0 });

    // Capped: 2000 lines is the documented cap, 2001 is refused, never truncated.
    assert.equal(MAX_DIFF_LINES, 2000);
    const atCap = Array.from({ length: 2000 }, (_, index) => `line-${index + 1}`).join('\n');
    assert.equal(diffVersions(atCap, atCap).identical, true);
    const overCap = `${atCap}\nline-2001`;
    assert.equal(codeOf(() => diffVersions(overCap, overCap))?.code, HISTORY_CODES.DIFF_TOO_LARGE);
    assert.equal(codeOf(() => diffVersions(overCap, 'x'))?.code, HISTORY_CODES.DIFF_TOO_LARGE);
    assert.equal(codeOf(() => diffVersions(1, 'x'))?.code, HISTORY_CODES.INVALID_TEXT);
});

test('a newer revision asks before replacing a real draft, and only then', () => {
    const matrix = [
        [{ draftRevisionId: 'rev-1', nextRevisionId: 'rev-2', hasDraft: true }, true],
        [{ draftRevisionId: 'rev-2', nextRevisionId: 'rev-1', hasDraft: true }, true],
        [{ draftRevisionId: 'rev-2', nextRevisionId: 'rev-2', hasDraft: true }, false],
        [{ draftRevisionId: 'rev-1', nextRevisionId: 'rev-2', hasDraft: false }, false],
        [{ draftRevisionId: 'rev-1', nextRevisionId: 'rev-2', hasDraft: 'true' }, false],
        [{ draftRevisionId: null, nextRevisionId: 'rev-2', hasDraft: true }, false],
        [{ draftRevisionId: 'rev-1', nextRevisionId: null, hasDraft: true }, false],
        [{ draftRevisionId: '  ', nextRevisionId: 'rev-2', hasDraft: true }, false],
        [{}, false],
        [undefined, false],
    ];
    for (const [input, expected] of matrix) {
        assert.equal(requiresDraftConfirmation(input), expected, JSON.stringify(input));
    }
});

test('digestSource is deterministic and bound to the exact text', () => {
    assert.equal(digestSource('abc'), digestSource('abc'));
    assert.match(digestSource('abc'), /^fnv1a64:[0-9a-f]{16}$/);
    assert.notEqual(digestSource('abc'), digestSource('abd'));
    assert.notEqual(digestSource('abc'), digestSource('abc\n'));
    assert.equal(codeOf(() => digestSource(1))?.code, HISTORY_CODES.INVALID_TEXT);
    assert.equal(HISTORY_LAYERS.length, 3);
    assert.equal(MAX_SUBMITTED_ENTRIES, 50);
});
