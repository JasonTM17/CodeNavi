'use strict';

/**
 * Phase 54 item 1 — Read-only trace state for array, pointer, stack, tree, queue.
 *
 * Scope: `domain + Chromium DOM keyboard` (pure model + real Google Chrome via
 * Playwright on a virtual origin; 0 listening sockets, port 8888 never touched).
 * Default run has 0 skipped tests and uses fake timers for playback lifecycle
 * checks (zero real wall-clock sleeps in pure model tests).
 * Never reads plan directories or VCS internals.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    TRACE_STRUCTURE_KINDS,
    ILLUSTRATION_LABEL,
    DEFAULT_SEGMENT_SIZE,
    createFakeTimer,
    createTraceStructureState,
    reduceTraceStructure,
    createTraceStructurePlayer,
    buildTraceViewModel,
    buildIllustrativeTraces,
    isDeepFrozen,
    mapTracePlayerKey,
} from '../spec-models/domain/algorithm-learning/trace-structures.mjs';
import {
    createStepPlayer,
    reduceStepAction,
    tableRows as legacyTableRows,
} from '../../apps/web/src/domain/algorithm-learning/step-player.mjs';
import {
    EVIDENCE_FILENAME,
    BROWSER_SCOPE,
    canonicalJson,
    computePayloadSha256,
    serializeEvidenceFile,
    buildLongTraceFixtures,
    runPureModelChecks,
    runBrowserTrace54Checks,
} from '../../infra/release/algorithm-trace-54-audit.mjs';
import { scan as scanDocLinks } from '../../infra/scripts/gates/check-doc-links.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVIDENCE_PATH = path.join(ROOT, 'infra/release', EVIDENCE_FILENAME);
const DOC_PATH = path.join(ROOT, 'docs/algorithm-trace-readonly-54.md');

function findUnfrozenPaths(value, prefix = 'root', seen = new WeakSet(), out = []) {
    if (!value || typeof value !== 'object' || seen.has(value)) return out;
    seen.add(value);
    if (!Object.isFrozen(value)) out.push(prefix);
    for (const key of Reflect.ownKeys(value)) findUnfrozenPaths(value[key], `${prefix}.${String(key)}`, seen, out);
    return out;
}

function deepFreezeLocal(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) deepFreezeLocal(value[key], seen);
    return Object.freeze(value);
}

function seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function assertValidIndicesForKind(kind, entry, beforeState, afterState) {
    const b = entry.beforeIndices;
    const a = entry.afterIndices;
    assert.ok(Array.isArray(b) && Array.isArray(a), `${kind} beforeIndices/afterIndices must be arrays`);
    if (kind === 'array') {
        for (const idx of [...b, ...a]) {
            assert.ok(Number.isInteger(idx) && idx >= 0 && idx < beforeState.values.length, `array index ${idx} in bounds`);
        }
        assert.ok(a.length > 0, 'array always records affected index(es)');
    } else if (kind === 'pointer') {
        for (const d of [...b, ...a]) {
            assert.ok(d && typeof d === 'object' && typeof d.pointer === 'string', 'pointer index descriptor has pointer name');
            assert.ok(d.index === null || d.index === 'end' || (Number.isInteger(d.index) && d.index >= 0 && d.index < beforeState.values.length),
                `pointer index position valid: ${JSON.stringify(d)}`);
        }
        assert.ok(b.length > 0 && a.length > 0);
    } else if (kind === 'stack') {
        assert.ok(b.length > 0, 'stack beforeIndices non-empty');
        for (const idx of b) assert.ok(Number.isInteger(idx) && idx >= 0 && idx <= beforeState.stack.length);
        for (const idx of a) assert.ok(Number.isInteger(idx) && idx >= 0 && idx < afterState.stack.length);
    } else if (kind === 'tree') {
        for (const id of [...b, ...a]) assert.ok(typeof id === 'string' && Boolean(afterState.nodes[id] || beforeState.nodes[id]), `tree nodeId ${id} exists`);
        assert.ok(a.length > 0);
    } else if (kind === 'queue') {
        assert.equal(b.length, 2);
        assert.equal(a.length, 2);
        assert.deepEqual(b, [beforeState.headIndex, beforeState.tailIndex], 'queue beforeIndices is [headIndex, tailIndex] before');
        assert.deepEqual(a, [afterState.headIndex, afterState.tailIndex], 'queue afterIndices is [headIndex, tailIndex] after');
        assert.equal(a[1] - a[0], afterState.items.length, 'queue logical tail-head invariant preserved');
    }
}

test('module is pure browser-safe ESM with 16-step default checkpoints and 5 structure kinds', () => {
    assert.deepEqual([...TRACE_STRUCTURE_KINDS], ['array', 'pointer', 'stack', 'tree', 'queue']);
    assert.equal(DEFAULT_SEGMENT_SIZE, 16);
    assert.equal(ILLUSTRATION_LABEL, 'Ví dụ minh họa');
    const src = fs.readFileSync(path.join(ROOT, 'tests/spec-models/domain/algorithm-learning/trace-structures.mjs'), 'utf8');
    assert.ok(!/Date\.now\s*\(/.test(src), 'domain module never calls Date.now');
    assert.ok(!/Math\.random\s*\(/.test(src), 'domain module never calls Math.random');
    assert.ok(!/\bdocument\b|\bwindow\b|\bfetch\s*\(/.test(src), 'domain module never touches DOM/window/fetch');
    assert.ok(!/^\s*import\s/m.test(src), 'domain module has zero external imports');

    assert.equal(mapTracePlayerKey('ArrowRight'), 'next');
    assert.equal(mapTracePlayerKey('ArrowLeft'), 'prev');
    assert.equal(mapTracePlayerKey('Home'), 'seek-start');
    assert.equal(mapTracePlayerKey('End'), 'seek-end');
    assert.equal(mapTracePlayerKey(' '), 'toggle-play');
    assert.equal(mapTracePlayerKey('KeyQ'), null);
});

test('all 5 structure kinds: read-only trace entries record op, beforeIndices, afterIndices, before/after snapshots and reason', () => {
    const fixtures = buildIllustrativeTraces();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const player = createTraceStructurePlayer(fixtures[kind]);
        const entries = player.getEntries();
        assert.equal(entries.length, fixtures[kind].actions.length);
        assert.equal(entries.length, player.tableRows().length - 1);

        for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            assert.equal(typeof entry.op, 'string');
            assert.ok(entry.op.length > 0);
            assert.equal(entry.operation, entry.op);
            assert.equal(entry.type, entry.op);
            assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length > 0, `${kind} step ${i} reason non-empty`);
            assert.deepEqual(entry.beforeIndices, entry.after.lastOperation.beforeIndices);
            assert.deepEqual(entry.afterIndices, entry.after.lastOperation.afterIndices);
            assertValidIndicesForKind(kind, entry, entry.before, entry.after);
            assert.equal(JSON.stringify(entry.before), JSON.stringify(player.getStateAt(i)), 'before snapshot equals state at step index');
            assert.equal(JSON.stringify(entry.after), JSON.stringify(player.getStateAt(i + 1)), 'after snapshot equals state at index+1');
            assert.equal(findUnfrozenPaths(entry).length, 0, `entry ${i} and all nested fields deeply frozen`);
        }

        // Specific non-trivial expectations per kind proving before/after indices are meaningful.
        if (kind === 'array') {
            assert.deepEqual(entries[1].beforeIndices, [0, 1]); // swap i=0,j=1
            assert.deepEqual(entries[1].beforeValue, [7, 2]);
            assert.deepEqual(entries[1].afterValue, [2, 7]);
        } else if (kind === 'pointer') {
            assert.deepEqual(entries[1].beforeIndices, [{ pointer: 'p', index: 0 }]);
            assert.deepEqual(entries[1].afterIndices, [{ pointer: 'p', index: 1 }]);
            const endStep = entries[4];
            assert.deepEqual(endStep.afterIndices, [{ pointer: 'p', index: 'end' }]);
            const nullStep = entries[5];
            assert.deepEqual(nullStep.afterIndices, [{ pointer: 'q', index: null }]);
        } else if (kind === 'stack') {
            assert.deepEqual(entries[0].beforeIndices, [0]); // push 2 at slot 0
            assert.deepEqual(entries[0].afterIndices, [0]);
            assert.deepEqual(entries[1].afterIndices, [1]); // push 5 -> top index 1
            assert.deepEqual(entries[2].beforeIndices, [1]); // pop from index 1
            assert.deepEqual(entries[2].afterIndices, [0]); // new top index 0, remaining [2]
            assert.deepEqual(player.getStateAt(3).stack, [2]);
        } else if (kind === 'tree') {
            assert.deepEqual(entries[0].afterIndices, ['n1']);
            assert.deepEqual(entries[1].beforeIndices, ['n1']);
            assert.deepEqual(entries[1].afterIndices, ['n2']);
            const insertEntry = entries.find((e) => e.op === 'insertNode');
            assert.deepEqual(insertEntry.beforeIndices, ['n2']);
            assert.deepEqual(insertEntry.afterIndices, ['n2', 'n4']);
            assert.ok(insertEntry.after.visitedNodeIds.includes('n3'));
        } else if (kind === 'queue') {
            assert.deepEqual(entries[0].beforeIndices, [5, 6]); // headIndex 5, tailIndex 6
            assert.deepEqual(entries[0].afterIndices, [5, 7]); // tailIndex increments to 7
            assert.deepEqual(entries[2].beforeIndices, [5, 8]); // dequeue from logical head 5
            assert.deepEqual(entries[2].afterIndices, [6, 8]); // headIndex becomes 6, tailIndex stays 8
        }
    }
});

test('deep-freeze rejects strict-mode mutations with TypeError; reducer never mutates frozen input state', () => {
    const fixtures = buildIllustrativeTraces();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const rawInit = fixtures[kind].initialState;
        const inputBytesBefore = JSON.stringify(rawInit);
        const frozenInit = deepFreezeLocal(createTraceStructureState(kind, rawInit));
        const next = reduceTraceStructure(frozenInit, fixtures[kind].actions[0]);
        assert.notEqual(next, frozenInit);
        assert.equal(JSON.stringify(rawInit), inputBytesBefore, 'caller input object never mutated');
        assert.ok(Object.isFrozen(frozenInit));

        const snap = reduceTraceStructure(next, fixtures[kind].actions[Math.min(1, fixtures[kind].actions.length - 1)]);
        assert.throws(() => { snap.reason = 'sửa trái phép'; }, TypeError);
        assert.throws(() => { snap.extraField = 1; }, TypeError);
        assert.throws(() => { snap.lastOperation.reason = 'x'; }, TypeError);
        assert.throws(() => { snap.lastOperation.beforeIndices.push(999); }, TypeError);
        if (kind === 'array' || kind === 'pointer') assert.throws(() => { snap.values[0] = -1; }, TypeError);
        if (kind === 'stack') assert.throws(() => { snap.stack.push(99); }, TypeError);
        if (kind === 'queue') assert.throws(() => { snap.items.shift(); }, TypeError);
        if (kind === 'tree') assert.throws(() => { snap.nodes.n1.value = 999; }, TypeError);

        // Player trace entries and table rows also deeply frozen.
        const player = createTraceStructurePlayer(fixtures[kind]);
        assert.deepEqual(findUnfrozenPaths(player.getEntries()), []);
        assert.deepEqual(findUnfrozenPaths(player.getLogicalTrace()), []);
        assert.deepEqual(findUnfrozenPaths(player.tableRows()), []);
        assert.deepEqual(findUnfrozenPaths(player.getViewModel()), []);
        assert.throws(() => { player.tableRows()[0].beforeIndicesText = 'bad'; }, TypeError);
    }
});

test('initialState + actions[] with default 16-step checkpoints [0,16,32]: arbitrary seek replays exactly k - checkpoint actions', () => {
    const longFixtures = buildLongTraceFixtures();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const fx = longFixtures[kind];
        const replayed = [];
        const player = createTraceStructurePlayer(fx, {
            // segmentSize omitted -> default 16
            reducer: (state, action) => {
                replayed.push(action);
                return reduceTraceStructure(state, action);
            },
        });
        assert.equal(player.segmentSize, 16);
        assert.deepEqual(player.checkpointIndices, [0, 16, 32]);
        assert.equal(isDeepFrozen(player.getSnapshotAtCheckpoint(16)), true);

        // Independent direct forward reference (no checkpoint logic).
        let ref = createTraceStructureState(kind, fx.initialState);
        const refStates = [ref];
        for (const a of fx.actions) { ref = reduceTraceStructure(ref, a); refStates.push(ref); }

        for (let k = 0; k <= fx.actions.length; k++) {
            replayed.length = 0;
            const got = player.seekTo(k);
            const cp = Math.floor(k / 16) * 16;
            assert.equal(player.lastRestore.fromCheckpoint, cp, `k=${k} nearest checkpoint <= k`);
            assert.equal(player.lastRestore.replayedSteps, k - cp);
            assert.deepEqual(player.lastRestore.replayedActionIndices, Array.from({ length: k - cp }, (_, j) => cp + j));
            assert.equal(replayed.length, k - cp, `reducer called exactly k - checkpoint times for k=${k}`);
            assert.deepEqual(replayed, fx.actions.slice(cp, k));
            assert.equal(JSON.stringify(got), JSON.stringify(refStates[k]));
            assert.equal(JSON.stringify(player.getState()), JSON.stringify(refStates[k]), 'getState() does not re-run reducer');
        }

        // 10 rewind-then-forward cycles are byte-identical to direct forward final state.
        const directFinalJson = JSON.stringify(refStates[refStates.length - 1]);
        for (let cycle = 0; cycle < 10; cycle++) {
            player.seekTo(0);
            assert.equal(JSON.stringify(player.getState()), JSON.stringify(refStates[0]));
            while (player.cursor < player.length) player.next();
            assert.equal(JSON.stringify(player.getState()), directFinalJson);
            player.seekToEnd();
            player.seekTo(0);
            player.seekTo(17 + (cycle % 5));
            player.seekToEnd();
            assert.equal(JSON.stringify(player.getState()), directFinalJson);
        }
    }
});

test('seeded random operations, branch preview and branch switch never dirty initialState or committed timeline', () => {
    const fixtures = buildIllustrativeTraces();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const rand = seededRandom(9001 + TRACE_STRUCTURE_KINDS.indexOf(kind) * 37);
        const input = structuredClone(fixtures[kind].initialState);
        const inputJson = JSON.stringify(input);
        const player = createTraceStructurePlayer({ kind, initialState: input, actions: [] });
        assert.equal(JSON.stringify(input), inputJson, 'input untouched by initial normalization');

        // Generate random valid actions by probing reducer purely.
        const actions = [];
        let probe = player.getInitialState();
        for (let i = 0; i < 50; i++) {
            const candidates = kind === 'array'
                ? [{ op: 'compare', i: Math.floor(rand() * 5), j: Math.floor(rand() * 5) }, { op: 'assign', index: Math.floor(rand() * 5), value: i }, { op: 'swap', i: 0, j: 4 }]
                : kind === 'pointer'
                    ? [{ op: 'movePointer', name: 'p', to: rand() < 0.2 ? 'end' : (rand() < 0.5 ? null : i % 3) }, { op: 'movePointer', name: 'q', to: i % 3 }, { op: 'dereference', name: 'q' }]
                    : kind === 'stack'
                        ? (probe.stack.length ? [{ op: 'push', value: i }, { op: 'pop' }, { op: 'peek' }] : [{ op: 'push', value: i }])
                        : kind === 'tree'
                            ? [{ op: 'visit', nodeId: ['n1', 'n2', 'n3'][Math.floor(rand() * 3)] }, { op: 'focusNode', nodeId: 'n3' }]
                            : (probe.items.length ? [{ op: 'enqueue', value: i }, { op: 'dequeue' }] : [{ op: 'enqueue', value: i }]);
            const chosen = candidates[Math.floor(rand() * candidates.length)];
            probe = reduceTraceStructure(probe, chosen);
            actions.push(chosen);
        }

        const tracePlayer = createTraceStructurePlayer({ kind, initialState: input, actions }, { segmentSize: 16 });
        const timelineBefore = JSON.stringify(tracePlayer.getLogicalTrace());
        const checkpointsBefore = JSON.stringify(tracePlayer.checkpointIndices.map((i) => tracePlayer.getSnapshotAtCheckpoint(i)));
        tracePlayer.seekTo(20);
        const cursorAt20Json = JSON.stringify(tracePlayer.getState());

        const preview = tracePlayer.previewBranch(20, [
            kind === 'array' ? { op: 'assign', index: 0, value: 777 } :
            kind === 'pointer' ? { op: 'movePointer', name: 'p', to: null } :
            kind === 'stack' ? { op: 'push', value: 777 } :
            kind === 'tree' ? { op: 'visit', nodeId: 'n3' } :
            { op: 'enqueue', value: 777 },
            kind === 'array' ? { op: 'compare', i: 0, j: 0 } :
            kind === 'pointer' ? { op: 'movePointer', name: 'q', to: 1 } :
            kind === 'stack' ? { op: 'peek' } :
            kind === 'tree' ? { op: 'focusNode', nodeId: 'n3' } :
            { op: 'peek' },
        ]);
        assert.equal(preview.speculative, true);
        assert.equal(preview.baseStep, 20);
        assert.equal(preview.illustrationLabel, 'Ví dụ minh họa');
        assert.equal(isDeepFrozen(preview), true);
        assert.notEqual(JSON.stringify(preview.finalState), cursorAt20Json, 'preview branch diverges logically from committed state');

        assert.equal(tracePlayer.cursor, 20, 'cursor unchanged by previewBranch');
        assert.equal(JSON.stringify(tracePlayer.getState()), cursorAt20Json, 'current state unchanged by previewBranch');
        assert.equal(JSON.stringify(tracePlayer.getLogicalTrace()), timelineBefore, 'committed timeline byte-identical after branch switch');
        assert.equal(JSON.stringify(tracePlayer.checkpointIndices.map((i) => tracePlayer.getSnapshotAtCheckpoint(i))), checkpointsBefore, 'checkpoints unchanged');
        assert.equal(JSON.stringify(input), inputJson, 'original initialState input never mutated');
        assert.equal(JSON.stringify(tracePlayer.getInitialState()), JSON.stringify(createTraceStructureState(kind, fixtures[kind].initialState)));
    }
});

test('illustrationLabel "Ví dụ minh họa" and explicit non-debugger scope on every view model and public trace export', () => {
    const fixtures = buildIllustrativeTraces();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const player = createTraceStructurePlayer(fixtures[kind]);
        player.seekTo(2);
        const vm = buildTraceViewModel(player, { mode: 'table' });
        assert.equal(vm.illustrationLabel, 'Ví dụ minh họa');
        assert.equal(vm.label, 'Ví dụ minh họa');
        assert.equal(vm.debuggerOfLearnerCode, false);
        assert.equal(vm.mode, 'table');
        assert.equal(vm.tableRows[2].state.reason, vm.reason);
        assert.equal(player.illustrationLabel, 'Ví dụ minh họa');
        assert.equal(player.scope, 'illustrative-example-not-learner-code-debugger');
    }
});

test('model player play/pause/step/back/dispose with injected fake timer: zero timer leak after leaving screen', () => {
    const fixtures = buildIllustrativeTraces();
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const timer = createFakeTimer();
        let renders = 0;
        const player = createTraceStructurePlayer(fixtures[kind], { timer, baseIntervalMs: 100 });
        player.subscribe(() => { renders += 1; });
        assert.equal(player.playbackIntervalMs, 100);

        player.play();
        assert.equal(player.playing, true);
        assert.equal(timer.pendingCount, 1);
        timer.advance(250); // fires at 100 and 200 -> cursor 2
        assert.equal(player.cursor, 2);
        const rendersWhilePlaying = renders;
        assert.ok(rendersWhilePlaying >= 3);

        player.pause();
        assert.equal(player.playing, false);
        assert.equal(timer.pendingCount, 0);
        timer.advance(10000);
        assert.equal(player.cursor, 2, 'paused player ignores timer advances');

        player.stepForward();
        assert.equal(player.cursor, 3);
        player.stepBack();
        assert.equal(player.cursor, 2);
        player.back();
        assert.equal(player.cursor, 1);
        player.step();
        assert.equal(player.cursor, 2);

        player.play();
        timer.advance(100);
        assert.equal(player.cursor, 3);
        const cursorAtDispose = player.cursor;
        const stateAtDispose = JSON.stringify(player.getState());
        const rendersAtDispose = renders;

        player.dispose();
        assert.equal(player.disposed, true);
        assert.equal(player.playing, false);
        assert.equal(timer.pendingCount, 0, 'dispose clears pending timer handle');
        assert.equal(player.pendingTimerCount, 0);

        // Advance fake timer far beyond all scheduled intervals: zero further state or subscriber changes.
        timer.advance(1_000_000);
        assert.equal(player.cursor, cursorAtDispose);
        assert.equal(JSON.stringify(player.getState()), stateAtDispose);
        assert.equal(renders, rendersAtDispose, 'no render callback after dispose');
        assert.equal(timer.stats.firedCount, 3, 'no timer callback fired after dispose (only 3 ticks fired before dispose)');

        // Attempts to restart after leaving screen are no-ops.
        player.play();
        player.next();
        player.prev();
        player.seekToEnd();
        timer.advance(1_000_000);
        assert.equal(player.playing, false);
        assert.equal(player.cursor, cursorAtDispose);
        assert.equal(JSON.stringify(player.getState()), stateAtDispose);
        assert.equal(timer.pendingCount, 0);
    }
});

test('TC-54 regression on existing step-player.mjs: push 2, push 5, pop -> [2], 10x back/forward, tableRows match', () => {
    const trace = {
        initialState: { stack: [] },
        actions: [{ type: 'push', value: 2 }, { type: 'push', value: 5 }, { type: 'pop' }],
    };
    const player = createStepPlayer(trace, { segmentSize: 2, score: 42 });
    assert.deepEqual(player.getStateAt(3).stack, [2]);
    assert.equal(player.getStateAt(3).top, 2);
    assert.equal(player.getStateAt(3).lastPopped, 5);
    assert.equal(player.score, 42);

    for (let i = 0; i < 10; i++) {
        player.seekTo(0);
        player.seekToEnd();
        assert.deepEqual(player.getState().stack, [2]);
        player.seekBack(2);
        player.next();
        player.prev();
        player.seekTo(0);
        while (player.cursor < player.length) player.next();
        assert.deepEqual(player.getState(), player.getStateAt(3));
    }

    const rows = legacyTableRows(player);
    assert.equal(rows.length, 4);
    for (let k = 0; k <= player.length; k++) {
        player.seekTo(k);
        assert.deepEqual(rows[k].state, player.getState());
        assert.deepEqual(rows[k].stack, player.getState().stack);
    }

    // Reference cross-check against reduceStepAction directly.
    let ref = reduceStepAction({ stack: [] }, { type: 'push', value: 2 });
    ref = reduceStepAction(ref, { type: 'push', value: 5 });
    ref = reduceStepAction(ref, { type: 'pop' });
    assert.deepEqual(ref.stack, [2]);
});

test('evidence JSON is canonical LF with trailing newline, hash-valid and consistent with fresh model + browser runs', async () => {
    const raw = fs.readFileSync(EVIDENCE_PATH, 'utf8');
    assert.ok(!raw.includes('\r'), 'evidence file uses LF only');
    assert.ok(raw.endsWith('\n') && !raw.endsWith('\n\n'), 'evidence file has single trailing newline');
    const saved = JSON.parse(raw);
    assert.equal(serializeEvidenceFile(saved), raw, 'saved bytes equal canonical key-sorted serialization');
    assert.equal(computePayloadSha256(saved), saved.payloadSha256, 'payloadSha256 matches canonical payload hash');
    assert.equal(canonicalJson({ z: 1, a: { y: 2, b: 3 } }), canonicalJson({ a: { b: 3, y: 2 }, z: 1 }), 'canonicalJson sorts keys recursively');

    assert.equal(saved.ok, true);
    assert.equal(saved.illustrationLabel, 'Ví dụ minh họa');
    assert.equal(saved.scope, BROWSER_SCOPE);
    assert.deepEqual(saved.summary.kindsCovered, ['array', 'pointer', 'stack', 'tree', 'queue']);

    // Fresh pure model run must match saved evidence pure section exactly.
    const freshPure = runPureModelChecks();
    assert.equal(freshPure.ok, true, JSON.stringify(freshPure.failures));
    assert.deepEqual(freshPure, saved.pureModel, 'pureModel evidence matches fresh deterministic computation');

    // Fresh real Chromium DOM + keyboard verification (also proves browser evidence consistency).
    const freshBrowser = await runBrowserTrace54Checks({ rootDir: ROOT });
    assert.equal(freshBrowser.scope, 'domain + Chromium DOM keyboard');
    assert.equal(freshBrowser.listeningSocketsOpened, 0);
    assert.equal(freshBrowser.unexpectedRequests, 0);
    assert.deepEqual(freshBrowser.pageErrors, []);
    assert.deepEqual(freshBrowser.failures, []);
    assert.equal(freshBrowser.perKind.length, 5);
    assert.deepEqual(freshBrowser.renderSummary.map((r) => r.ok), [true, true, true, true, true]);
    for (const row of freshBrowser.renderSummary) {
        assert.equal(row.label, 'Ví dụ minh họa');
        assert.equal(row.tableVisible, true);
        assert.equal(row.visualVisible, true);
        assert.ok(row.beforeIndicesText.length > 0 && row.afterIndicesText.length > 0 && row.reason.length > 0);
    }
    for (const row of freshBrowser.perKind) {
        assert.equal(row.keyboardMismatches, 0, `${row.kind} keyboard DOM equals reducer state`);
        assert.equal(row.spaceToggleVerified, true);
        assert.equal(row.timerDrivenDomBeforeLeave, true);
        assert.equal(row.disposeOnRouteLeaveOk, true);
        assert.equal(row.postLeaveDomMutations, 0);
        assert.equal(row.postLeaveRenderDelta, 0);
        assert.equal(row.fakeTimerPendingAfterLeave, 0);
        assert.equal(row.cursorAfterTimerAdvanceAfterLeave, row.cursorBeforeLeave);
        for (const step of row.keyboardSteps) assert.equal(step.matchesReducer, true, `${row.kind} key ${step.key} DOM matches reducer`);
    }
    // Exact documented ArrowRight/ArrowLeft/Home/End cursor trajectory for stack (length 9).
    const stackRow = freshBrowser.perKind.find((r) => r.kind === 'stack');
    assert.deepEqual(stackRow.keyboardSteps.slice(0, 9).map((s) => s.cursor), [1, 2, 3, 2, 9, 8, 0, 1, 2]);
    assert.deepEqual(freshBrowser, saved.browser, 'browser evidence matches fresh real-Chromium verification');
});

test('Vietnamese documentation passes check-doc-links and avoids plan links', () => {
    const docText = fs.readFileSync(DOC_PATH, 'utf8');
    const { failures } = scanDocLinks('docs/algorithm-trace-readonly-54.md', docText);
    assert.deepEqual(failures, []);
    assert.ok(!/\]\([^)]*plans\//.test(docText), 'doc has no links into plan folders');
    assert.ok(docText.includes('domain + Chromium DOM keyboard'));
    assert.ok(docText.includes('Ví dụ minh họa'));
});
