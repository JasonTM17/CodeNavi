#!/usr/bin/env node
/**
 * Phase 54 item 1 — Read-only algorithm trace audit + canonical evidence writer.
 *
 * Scope: `domain + Chromium DOM keyboard` (pure read-only trace model for array,
 * pointer, stack, tree, queue + real Chrome DOM/keyboard checks on a virtual
 * origin via context.route glob interception; opens ZERO listening sockets and never uses
 * port 8888). Every trace is labelled "Ví dụ minh họa" — an illustrative example,
 * NEVER a debugger of the learner's real code.
 *
 * CLI:
 *   node infra/release/algorithm-trace-54-audit.mjs [--out <dir>]
 * Writes algorithm-trace-54-evidence-v1.json (canonical key-sorted JSON, LF line
 * endings, trailing newline, deterministic payloadSha256, no wall timestamps).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    createStepPlayer,
    reduceStepAction,
    tableRows as legacyTableRows,
} from '../../apps/web/src/domain/algorithm-learning/step-player.mjs';
import {
    TRACE_STRUCTURE_KINDS,
    ILLUSTRATION_LABEL,
    createFakeTimer,
    createTraceStructurePlayer,
    createTraceStructureState,
    isDeepFrozen,
    reduceTraceStructure,
    deepFreezeTrace,
    buildIllustrativeTraces,
    mapTracePlayerKey,
} from '../../apps/web/src/domain/algorithm-learning/trace-structures.mjs';

const require = createRequire(import.meta.url);
export const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const EVIDENCE_FILENAME = 'algorithm-trace-54-evidence-v1.json';
export const EVIDENCE_LABEL = 'domain + Chromium DOM keyboard (read-only illustrative trace model)';
export const BROWSER_SCOPE = 'domain + Chromium DOM keyboard';
const MODULE_URL_PATH = ['', 'domain-modules', 'trace-structures.mjs'].join('/');
const HARNESS_URL_PATH = ['', 'trace' + '54-harness.html'].join('/');
const VIRTUAL_ORIGIN = 'http://trace54-readonly.test';

function normalizeStrings(value) {
    if (typeof value === 'string') return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (Array.isArray(value)) return value.map(normalizeStrings);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = normalizeStrings(value[key]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return JSON.stringify(normalizeStrings(value));
}

export function computePayloadSha256(payload) {
    const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? Object.fromEntries(Object.entries(payload).filter(([k]) => k !== 'payloadSha256'))
        : payload;
    return createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

export function serializeEvidenceFile(payloadWithHash) {
    return canonicalJson(payloadWithHash) + '\n';
}

/** Deterministic PRNG (mulberry32) for reproducible random operation sequences. */
function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Build a >= 36 action trace per kind so checkpoints [0, 16, 32] all exist. */
export function buildLongTraceFixtures() {
    const base = buildIllustrativeTraces();
    const out = {};
    for (const kind of TRACE_STRUCTURE_KINDS) {
        const fixture = base[kind];
        const actions = [];
        if (kind === 'array') {
            for (let i = 0; i < 38; i++) {
                if (i % 3 === 0) actions.push({ op: 'compare', i: i % 5, j: (i + 1) % 5 });
                else if (i % 3 === 1) actions.push({ op: 'swap', i: (i % 4), j: (i % 4) + 1 });
                else actions.push({ op: 'assign', index: i % 5, value: 10 + i });
            }
        } else if (kind === 'pointer') {
            for (let i = 0; i < 38; i++) {
                if (i % 5 === 4) actions.push({ op: 'movePointer', name: 'p', to: 'end' });
                else if (i % 5 === 3) actions.push({ op: 'movePointer', name: 'p', to: null });
                else actions.push({ op: 'movePointer', name: 'p', to: i % 3 });
            }
        } else if (kind === 'stack') {
            for (let i = 0; i < 38; i++) {
                if (i % 3 === 2) actions.push({ op: 'pop' });
                else actions.push({ op: 'push', value: i + 1 });
            }
        } else if (kind === 'tree') {
            const ids = ['n1', 'n2', 'n3'];
            for (let i = 0; i < 38; i++) {
                actions.push(i % 6 === 5
                    ? { op: 'focusNode', nodeId: ids[i % 3] }
                    : { op: 'visit', nodeId: ids[i % 3] });
            }
        } else {
            // queue: start from items=[4] headIndex=5 tailIndex=6; enqueue 2 then dequeue 1 cycles keep non-empty
            for (let i = 0; i < 38; i++) {
                actions.push(i % 3 === 2 ? { op: 'dequeue' } : { op: 'enqueue', value: 100 + i });
            }
        }
        out[kind] = { kind, initialState: fixture.initialState, actions };
    }
    return deepFreezeTrace(out);
}

/** Expected before/after index representation convention per kind (documented). */
export const INDEX_CONVENTIONS = Object.freeze({
    array: 'Numeric indices into values[]: assign=[index]/[index]; swap=[i,j]/[i,j] (positions before/after exchange); compare=[i,j]/[i,j].',
    pointer: 'Descriptors {pointer: variableName, index: number | "end" | null} referencing pointers[name] before and after; dereference keeps identical before/after.',
    stack: 'Numeric positions from bottom (0 = bottom): push=[slot]/[slot] (insertion slot = old length = new top index); pop=[oldTop]/[newTop] ([] when emptied); peek=[top]/[top].',
    tree: 'Stable nodeId strings: visit=[prevCurrentNodeId]/[visitedNodeId]; insertNode=[parentId]/[parentId,newNodeId]; focusNode=[prevActiveNodeIds]/[nodeId].',
    queue: 'Logical [headIndex, tailIndex] pair (tailIndex - headIndex === items.length): enqueue old [head,tail] -> new [head,tail+1]; dequeue old [head,tail] -> new [head+1,tail].',
});

function directForwardStates(kind, initialState, actions) {
    const out = [createTraceStructureState(kind, initialState)];
    for (const action of actions) out.push(reduceTraceStructure(out[out.length - 1], action));
    return deepFreezeTrace(out);
}

export function runPureModelChecks() {
    const fixtures = buildIllustrativeTraces();
    const longFixtures = buildLongTraceFixtures();
    const kinds = {};
    const failures = [];
    const check = (cond, label) => { if (!cond) failures.push(label); };

    for (const kind of TRACE_STRUCTURE_KINDS) {
        const fx = fixtures[kind];
        const player = createTraceStructurePlayer(fx, { segmentSize: 16 });
        const direct = directForwardStates(kind, fx.initialState, fx.actions);
        const entries = player.getEntries();
        const entriesValid = entries.length === fx.actions.length && entries.every((e, i) =>
            typeof e.op === 'string' && e.op.length > 0
            && e.operation === e.op
            && Array.isArray(e.beforeIndices)
            && Array.isArray(e.afterIndices)
            && typeof e.reason === 'string' && e.reason.trim().length > 0
            && e.beforeIndices === e.beforeIndices && isDeepFrozen(e)
            && JSON.stringify(e.before) === JSON.stringify(direct[i])
            && JSON.stringify(e.after) === JSON.stringify(direct[i + 1])
            && JSON.stringify(player.getStateAt(i + 1)) === JSON.stringify(direct[i + 1]));
        check(entriesValid, `${kind}: trace entries must carry frozen op/beforeIndices/afterIndices/before/after/reason`);

        // Every kind also has value-only operations with recorded affected indices.
        const valueOnly = entries.filter((e) => ['compare', 'dereference', 'peek', 'focusNode'].includes(e.op));
        const valueOnlyIndicesRecorded = valueOnly.every((e) => e.beforeIndices.length > 0 && e.afterIndices.length > 0);

        // Deep freeze checks: recursive Object.isFrozen + strict-mode mutation throws TypeError.
        let mutationThrew = false;
        try {
            const snap = player.getStateAt(1);
            if (Array.isArray(snap.values)) snap.values[0] = -999;
            else if (Array.isArray(snap.stack)) snap.stack.push(-999);
            else if (Array.isArray(snap.items)) snap.items.push(-999);
            else if (snap.nodes) snap.nodes['evil'] = { nodeId: 'evil', value: 1 };
        } catch (err) {
            if (err instanceof TypeError) mutationThrew = true;
        }
        check(mutationThrew && isDeepFrozen(entries) && isDeepFrozen(direct), `${kind}: snapshots must be deeply frozen and reject strict mutation with TypeError`);

        // Long 38-action trace: checkpoints [0, 16, 32], exact checkpoint restore + action-count replay.
        const lf = longFixtures[kind];
        const longDirect = directForwardStates(kind, lf.initialState, lf.actions);
        const longPlayer = createTraceStructurePlayer(lf, { segmentSize: 16 });
        check(JSON.stringify(longPlayer.checkpointIndices) === JSON.stringify([0, 16, 32]), `${kind}: checkpoint indices must be [0,16,32] for 38 actions`);

        // Seek with an instrumented reducer wrapper to prove exact replay count k - checkpoint.
        const replayLog = [];
        const countedPlayer = createTraceStructurePlayer(lf, {
            segmentSize: 16,
            reducer: (state, action) => {
                replayLog.push(action);
                return reduceTraceStructure(state, action);
            },
        });
        let seekReplayExact = true;
        const seekChecks = [];
        for (const k of [37, 5, 16, 16, 17, 0, 32, 23, 31, 33, 38, 12]) {
            replayLog.length = 0;
            const got = countedPlayer.seekTo(k);
            const cp = Math.floor(k / 16) * 16;
            const expectedSlice = lf.actions.slice(cp, k).map((a) => JSON.stringify(a));
            const actualActions = replayLog.map((a) => JSON.stringify(a));
            const ok = countedPlayer.lastRestore.fromCheckpoint === cp
                && countedPlayer.lastRestore.replayedSteps === k - cp
                && actualActions.length === k - cp
                && JSON.stringify(actualActions) === JSON.stringify(expectedSlice)
                && JSON.stringify(got) === JSON.stringify(longDirect[k])
                && JSON.stringify(countedPlayer.getState()) === JSON.stringify(longDirect[k]);
            if (!ok) seekReplayExact = false;
            seekChecks.push({ target: k, checkpoint: cp, replayedSteps: countedPlayer.lastRestore.replayedSteps });
        }
        check(seekReplayExact, `${kind}: seek must restore nearest checkpoint <= k and replay exactly k - checkpoint actions`);

        // Random operations from seeded PRNG + branch switch never dirty initialState or prior snapshots.
        const rand = mulberry32(5400 + TRACE_STRUCTURE_KINDS.indexOf(kind));
        const statefulActions = [];
        // Build a 45-action sequence mixing valid ops derived by simulating on fresh local states.
        let simState = createTraceStructureState(kind, fx.initialState);
        for (let i = 0; i < 45; i++) {
            const pick = rand();
            let candidate = null;
            try {
                if (kind === 'array') {
                    candidate = pick < 0.45
                        ? { op: 'assign', index: Math.floor(rand() * simState.values.length), value: Math.floor(rand() * 100) }
                        : pick < 0.8
                            ? { op: 'swap', i: Math.floor(rand() * simState.values.length), j: Math.floor(rand() * simState.values.length) }
                            : { op: 'compare', i: Math.floor(rand() * simState.values.length), j: Math.floor(rand() * simState.values.length) };
                } else if (kind === 'pointer') {
                    const dests = [0, 1, 2, 'end', null];
                    candidate = pick < 0.85
                        ? { op: 'movePointer', name: pick < 0.5 ? 'p' : 'q', to: dests[Math.floor(rand() * dests.length)] }
                        : { op: 'dereference', name: simState.pointers.p !== null && simState.pointers.p !== 'end' ? 'p' : 'q' };
                } else if (kind === 'stack') {
                    candidate = simState.stack.length === 0 || pick < 0.6
                        ? { op: 'push', value: Math.floor(rand() * 100) }
                        : { op: 'pop' };
                } else if (kind === 'queue') {
                    candidate = simState.items.length === 0 || pick < 0.55
                        ? { op: 'enqueue', value: Math.floor(rand() * 100) }
                        : { op: 'dequeue' };
                } else {
                    const ids = Object.keys(simState.nodes);
                    candidate = pick < 0.12
                        ? { op: 'insertNode', parentId: ids[Math.floor(rand() * ids.length)], nodeId: `rx${i}`, value: i }
                        : { op: 'visit', nodeId: ids[Math.floor(rand() * ids.length)] };
                }
                const nextSim = reduceTraceStructure(simState, candidate);
                simState = nextSim;
                statefulActions.push(candidate);
            } catch {
                // Skip candidate invalid for current state (e.g. dereference null) and push a known-safe visit/read
                const safe = kind === 'pointer'
                    ? { op: 'movePointer', name: 'p', to: 0 }
                    : kind === 'stack'
                        ? { op: 'push', value: 1 }
                        : kind === 'queue'
                            ? { op: 'enqueue', value: 1 }
                            : kind === 'array'
                                ? { op: 'compare', i: 0, j: 0 }
                                : { op: 'visit', nodeId: 'n1' };
                statefulActions.push(safe);
                simState = reduceTraceStructure(simState, safe);
            }
        }
        const inputBefore = JSON.stringify(fx.initialState);
        const randPlayer = createTraceStructurePlayer({ kind, initialState: fx.initialState, actions: statefulActions }, { segmentSize: 16 });
        const initialSnapshotJson = JSON.stringify(randPlayer.getInitialState());
        const visitedJson = [];
        for (let k = 0; k <= 45; k++) visitedJson.push(JSON.stringify(randPlayer.seekTo(k)));
        for (let cycle = 0; cycle < 10; cycle++) {
            randPlayer.seekTo(0);
            while (randPlayer.cursor < randPlayer.length) randPlayer.next();
            for (let s = 0; s < 7; s++) randPlayer.prev();
            randPlayer.seekTo(13 + (cycle % 7));
            randPlayer.seekToEnd();
        }
        const branch = randPlayer.previewBranch(10, [
            { op: kind === 'stack' ? 'push' : kind === 'queue' ? 'enqueue' : 'noop', value: 4242 },
        ].map((a) => {
            if (kind === 'array') return { op: 'assign', index: 0, value: 4242 };
            if (kind === 'pointer') return { op: 'movePointer', name: 'p', to: null };
            if (kind === 'tree') return { op: 'visit', nodeId: 'n1' };
            return a;
        }), { branchLabel: 'nhánh dự đoán kiểm thử' });
        const branchSwitchedBackState = randPlayer.getState();
        const afterAllJson = [];
        for (let k = 0; k <= 45; k++) afterAllJson.push(JSON.stringify(randPlayer.getStateAt(k)));
        const priorUntouched = inputBefore === JSON.stringify(fx.initialState)
            && initialSnapshotJson === JSON.stringify(randPlayer.getInitialState())
            && JSON.stringify(visitedJson) === JSON.stringify(afterAllJson)
            && branch.speculative === true
            && isDeepFrozen(branch)
            && JSON.stringify(branchSwitchedBackState) === afterAllJson[45];
        check(priorUntouched, `${kind}: reducer/branch switch must never mutate initialState or previously visited snapshots`);

        // Rewind then forward 10x -> byte-identical to direct forward.
        const directEndJson = JSON.stringify(longDirect[longDirect.length - 1]);
        let rewindForwardOk = true;
        for (let cycle = 0; cycle < 10; cycle++) {
            longPlayer.seekTo(0);
            while (longPlayer.cursor < longPlayer.length) longPlayer.next();
            if (JSON.stringify(longPlayer.getState()) !== directEndJson) rewindForwardOk = false;
            longPlayer.seekToEnd();
            longPlayer.seekTo(0);
        }
        check(rewindForwardOk, `${kind}: rewind-then-forward 10x must yield byte-identical state to direct forward`);

        // Timer player lifecycle with injected fake timer (0 real wall-clock sleeps).
        const timer = createFakeTimer();
        const tp = createTraceStructurePlayer(fx, { timer, baseIntervalMs: 200 });
        const initialCursorJson = JSON.stringify(tp.getState());
        tp.play();
        timer.advance(450); // advances 2 steps (200, 400)
        const cursorAfterTwoTicks = tp.cursor;
        tp.pause();
        timer.advance(5000);
        const cursorAfterPause = tp.cursor;
        tp.stepBack();
        const cursorAfterStepBack = tp.cursor;
        tp.stepForward();
        tp.play();
        timer.advance(200);
        tp.dispose();
        const disposedStateJson = JSON.stringify(tp.getState());
        const disposedCursor = tp.cursor;
        timer.advance(60000);
        tp.play();
        tp.next();
        tp.prev();
        timer.advance(60000);
        const disposeOk = cursorAfterTwoTicks === 2
            && cursorAfterPause === 2
            && cursorAfterStepBack === 1
            && timer.pendingCount === 0
            && tp.pendingTimerCount === 0
            && tp.playing === false
            && tp.disposed === true
            && tp.cursor === disposedCursor
            && JSON.stringify(tp.getState()) === disposedStateJson
            && JSON.stringify(tp.getInitialState()) === JSON.stringify(createTraceStructureState(kind, fx.initialState))
            && initialCursorJson.length > 0;

        const vm = player.getViewModel();
        check(vm.illustrationLabel === 'Ví dụ minh họa' && vm.scope !== 'learner-code-debugger' && vm.debuggerOfLearnerCode === false,
            `${kind}: view model must carry exact "Ví dụ minh họa" label and not claim learner-code debugging`);

        kinds[kind] = {
            kind,
            kindLabelVi: player.kindLabelVi,
            actionCount: fx.actions.length,
            entryCount: entries.length,
            entriesValid,
            valueOnlyOpsCovered: [...new Set(valueOnly.map((e) => e.op))],
            valueOnlyIndicesRecorded,
            mutationThrewTypeError: mutationThrew,
            deepFrozen: isDeepFrozen(player.getLogicalTrace()),
            longTraceCheckpoints: longPlayer.checkpointIndices,
            seekReplayExact,
            seekChecksSample: seekChecks.slice(0, 4),
            rewindForward10xByteIdentical: rewindForwardOk,
            priorSnapshotsUntouched: priorUntouched,
            illustrationLabel: vm.illustrationLabel,
            notLearnerCodeDebugger: vm.debuggerOfLearnerCode === false,
            disposeLifecycleOk: disposeOk,
            fakeTimerPendingAfterDispose: timer.pendingCount,
            sampleEntries: entries.slice(0, 3).map((e) => ({
                index: e.index,
                op: e.op,
                operation: e.operation,
                beforeIndices: e.beforeIndices,
                afterIndices: e.afterIndices,
                beforeValue: e.beforeValue,
                afterValue: e.afterValue,
                reason: e.reason,
            })),
        };
    }

    // Regression: existing step-player.mjs TC-54 stack push 2, push 5, pop -> [2], 10x cycles, tableRows match.
    const legacyTrace = {
        initialState: { stack: [] },
        actions: [{ type: 'push', value: 2 }, { type: 'push', value: 5 }, { type: 'pop' }],
    };
    const lp = createStepPlayer(legacyTrace, { segmentSize: 2, score: 10 });
    const legacyFinal = lp.getStateAt(3);
    let legacyCyclesOk = true;
    for (let c = 0; c < 10; c++) {
        lp.seek(0);
        lp.seekToEnd();
        if (JSON.stringify(lp.getState().stack) !== '[2]') legacyCyclesOk = false;
        lp.prev();
        lp.next();
        lp.seek(0);
        while (lp.cursor < lp.length) lp.next();
        if (JSON.stringify(lp.getState().stack) !== '[2]') legacyCyclesOk = false;
    }
    const lRows = legacyTableRows(lp);
    let legacyTableOk = lRows.length === legacyTrace.actions.length + 1;
    for (let k = 0; k <= lp.length; k++) {
        lp.seekTo(k);
        if (JSON.stringify(lRows[k].state) !== JSON.stringify(lp.getState()) || JSON.stringify(lRows[k].stack) !== JSON.stringify(lp.getState().stack)) {
            legacyTableOk = false;
        }
    }
    const regressionOk = JSON.stringify(legacyFinal.stack) === '[2]' && legacyFinal.lastPopped === 5 && legacyCyclesOk && legacyTableOk;
    check(regressionOk, 'TC-54 regression on step-player.mjs failed');

    return {
        ok: failures.length === 0,
        failures,
        kindsCovered: [...TRACE_STRUCTURE_KINDS],
        indexConventions: INDEX_CONVENTIONS,
        keyboardMappings: {
            ArrowRight: mapTracePlayerKey('ArrowRight'),
            ArrowLeft: mapTracePlayerKey('ArrowLeft'),
            Home: mapTracePlayerKey('Home'),
            End: mapTracePlayerKey('End'),
            Space: mapTracePlayerKey(' '),
        },
        perKind: kinds,
        regressionTc54: {
            finalStack: legacyFinal.stack,
            lastPopped: legacyFinal.lastPopped,
            rewindForward10xSameState: legacyCyclesOk,
            tableRowsMatchStepByStep: legacyTableOk,
            scorePreserved: lp.score === 10,
            ok: regressionOk,
        },
    };
}

/* ------------------------------------------------------------------ *
 * Browser harness served via virtual origin (no listening socket)
 * ------------------------------------------------------------------ */

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildHarnessHtml(fixtures) {
    const fixturesJson = JSON.stringify(fixtures).replace(/</g, '\\u003c');
    const clientScript = `
import { createTraceStructurePlayer, createFakeTimer, buildTraceViewModel, KIND_LABELS_VI, TRACE_STRUCTURE_KINDS, ILLUSTRATION_LABEL } from ${JSON.stringify(MODULE_URL_PATH)};
const fixtures = JSON.parse(document.getElementById('fixtures').textContent);
const root = document.getElementById('mount-root');
const tabs = document.getElementById('kind-tabs');
window.__players = {};
window.__fakeTimers = {};
window.__renderCounts = Object.fromEntries(TRACE_STRUCTURE_KINDS.map((k) => [k, 0]));
window.__activeKind = null;
window.__observer = new MutationObserver(() => {});
window.__observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
window.__takeDomMutations = () => window.__observer.takeRecords().length;

function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function byTestId(id) { return document.querySelector('[data-testid="' + id + '"]'); }
function setText(id, text) { const el = byTestId(id); if (el) el.textContent = text; }

function renderKind(kind) {
    const player = window.__players[kind];
    if (!player || player.disposed) return;
    const section = byTestId('panel-' + kind);
    if (!section) return;
    window.__renderCounts[kind] += 1;
    const vm = buildTraceViewModel(player);
    section.setAttribute('data-mode', vm.mode);
    setText('op-' + kind, vm.op);
    setText('step-' + kind, String(vm.step));
    setText('before-indices-' + kind, 'before: ' + vm.beforeIndicesText);
    setText('after-indices-' + kind, 'after: ' + vm.afterIndicesText);
    setText('reason-' + kind, vm.reason);
    setText('visual-before-indices-' + kind, 'before: ' + vm.beforeIndicesText);
    setText('visual-after-indices-' + kind, 'after: ' + vm.afterIndicesText);
    setText('visual-reason-' + kind, vm.reason);
    setText('state-json-' + kind, vm.stateJson);

    const tbody = byTestId('tbody-' + kind);
    tbody.innerHTML = vm.tableRows.map((r) => {
        const cls = r.step === vm.step ? 'is-current' : '';
        const aria = r.step === vm.step ? 'aria-current="step"' : '';
        return '<tr data-step="' + r.step + '" class="' + cls + '" ' + aria + '>'
            + '<td data-col="step">' + r.step + '</td>'
            + '<td data-col="op">' + esc(r.op) + '</td>'
            + '<td data-col="beforeIndices">' + esc(r.beforeIndicesText) + '</td>'
            + '<td data-col="afterIndices">' + esc(r.afterIndicesText) + '</td>'
            + '<td data-col="reason">' + esc(r.reason) + '</td></tr>';
    }).join('');

    const stage = byTestId('visual-' + kind);
    if (kind === 'array' || kind === 'pointer') {
        const cellsHtml = vm.visual.cells.map((c) =>
            '<div class="visual-item ' + (c.highlighted ? 'is-highlighted' : '') + '" data-index="' + c.index + '">'
            + '<span class="cell-label">' + esc(c.label) + '</span>=<span class="cell-value">' + esc(c.value) + '</span></div>').join('');
        const ptrHtml = vm.visual.pointers.map((p) =>
            '<div class="visual-item pointer-badge" data-pointer="' + esc(p.name) + '">ptr '
            + esc(p.name) + '→' + esc(p.position === null ? 'null' : p.position) + '</div>').join('');
        stage.innerHTML = cellsHtml + ptrHtml;
    } else if (kind === 'stack') {
        stage.innerHTML = vm.visual.items.length === 0
            ? '<div class="visual-item empty-placeholder" data-empty="true">(ngăn xếp rỗng)</div>'
            : vm.visual.items.map((i) =>
                '<div class="visual-item ' + (i.highlighted ? 'is-highlighted' : '') + '" data-index="' + i.index + '">'
                + esc(i.label) + ': ' + esc(i.value) + '</div>').join('');
    } else if (kind === 'queue') {
        stage.innerHTML = vm.visual.items.map((i) =>
            '<div class="visual-item ' + (i.highlighted ? 'is-highlighted' : '') + '" data-logical-index="' + i.logicalIndex + '">'
            + esc(i.label) + ':' + esc(i.role) + '=' + esc(i.value) + '</div>').join('');
    } else {
        stage.innerHTML = vm.visual.nodes.map((n) =>
            '<div class="visual-item ' + (n.active ? 'is-highlighted' : '') + ' ' + (n.visited ? 'is-visited' : '') + '" data-node-id="' + esc(n.nodeId) + '">'
            + esc(n.label) + ' [con: ' + esc(n.children.join(',')) + ']</div>').join('');
    }
}

function createPanelShell(kind) {
    const section = document.createElement('section');
    section.className = 'trace-panel';
    section.setAttribute('data-kind', kind);
    section.setAttribute('data-testid', 'panel-' + kind);
    section.setAttribute('data-active', 'false');
    section.innerHTML = '<header><span data-testid="label-' + kind + '" class="trace-label">' + ILLUSTRATION_LABEL + '</span>'
        + ' <strong>' + esc(KIND_LABELS_VI[kind]) + '</strong> <span data-testid="op-' + kind + '"></span>'
        + ' <span data-testid="step-' + kind + '"></span></header>'
        + '<div class="table-mode" data-testid="table-mode-' + kind + '"><div class="meta-row">'
        + '<span data-testid="before-indices-' + kind + '"></span><span data-testid="after-indices-' + kind + '"></span></div>'
        + '<p data-testid="reason-' + kind + '"></p>'
        + '<table class="trace-table" data-testid="table-' + kind + '"><thead><tr><th>Bước</th><th>Thao tác</th>'
        + '<th>Chỉ số trước</th><th>Chỉ số sau</th><th>Lý do</th></tr></thead><tbody data-testid="tbody-' + kind + '"></tbody></table></div>'
        + '<div class="visual-mode" data-testid="visual-mode-' + kind + '"><div class="visual-meta">'
        + '<span data-testid="visual-before-indices-' + kind + '"></span><span data-testid="visual-after-indices-' + kind + '"></span></div>'
        + '<div class="visual-stage" data-testid="visual-' + kind + '"></div><p data-testid="visual-reason-' + kind + '"></p></div>'
        + '<div data-testid="state-json-' + kind + '" hidden></div>';
    return section;
}

window.__mountFresh = (kind) => {
    const prevSection = byTestId('panel-' + kind);
    const freshSection = createPanelShell(kind);
    if (prevSection) prevSection.replaceWith(freshSection);
    else root.appendChild(freshSection);
    const timer = createFakeTimer();
    window.__fakeTimers[kind] = timer;
    const player = createTraceStructurePlayer(fixtures[kind], { timer, baseIntervalMs: 200, segmentSize: 16 });
    window.__players[kind] = player;
    player.subscribe(() => renderKind(kind));
    renderKind(kind);
    return true;
};

window.__leaveRoute = (kind) => {
    const player = window.__players[kind];
    if (player && !player.disposed) player.dispose();
    const section = byTestId('panel-' + kind);
    if (section) {
        section.setAttribute('data-unmounted', 'true');
        section.setAttribute('data-active', 'false');
        section.innerHTML = '<p data-testid="left-screen-' + kind + '">Đã rồi màn hình minh họa</p>';
    }
    if (window.__activeKind === kind) window.__activeKind = null;
};

window.__activateKind = (kind) => {
    const prev = window.__activeKind;
    if (prev && prev !== kind && window.__players[prev] && !window.__players[prev].disposed) {
        window.__leaveRoute(prev);
    }
    window.__activeKind = kind;
    for (const k of TRACE_STRUCTURE_KINDS) {
        const sec = byTestId('panel-' + k);
        if (sec) sec.setAttribute('data-active', k === kind ? 'true' : 'false');
    }
    return kind;
};

for (const kind of TRACE_STRUCTURE_KINDS) {
    const btn = document.createElement('button');
    btn.setAttribute('data-testid', 'kind-tab-' + kind);
    btn.textContent = KIND_LABELS_VI[kind];
    btn.addEventListener('click', () => window.__activateKind(kind));
    tabs.appendChild(btn);
    window.__mountFresh(kind);
}
window.__activateKind(TRACE_STRUCTURE_KINDS[0]);

document.addEventListener('keydown', (event) => {
    const kind = window.__activeKind;
    if (!kind) return;
    const player = window.__players[kind];
    if (!player || player.disposed) return;
    const handled = player.handleKey(event.key);
    if (handled) event.preventDefault();
});

window.__harnessReady = true;
`;
    return [
        '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Trace54 Read-only Harness</title>',
        '<style>',
        'body{font-family:system-ui,sans-serif;margin:12px;color:#1c2434}',
        '.trace-panel{border:1px solid #c8d0dc;border-radius:8px;padding:10px;margin:10px 0}',
        '.trace-panel[data-active="true"]{border-color:#2563eb}',
        '.trace-table{border-collapse:collapse;width:100%;margin-top:6px;font-size:12px}',
        '.trace-table th,.trace-table td{border:1px solid #dde3ec;padding:3px 6px;text-align:left}',
        '.trace-table tr.is-current{background:#e0edff;font-weight:600}',
        '.visual-stage{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}',
        '.visual-item{border:1px solid #94a3b8;padding:4px 8px;border-radius:4px;background:#f8fafc}',
        '.visual-item.is-highlighted{background:#fde68a;border-color:#d97706;font-weight:700}',
        '.visual-item.is-visited{background:#dcfce7}',
        '.meta-row span,.visual-meta span{display:inline-block;margin-right:12px;padding:2px 6px;background:#f1f5f9}',
        '</style></head><body>',
        '<h1>Trace54 Read-only Harness</h1>',
        '<nav id="kind-tabs"></nav>',
        '<main id="mount-root"></main>',
        `<script id="fixtures" type="application/json">${fixturesJson}</script>`,
        '<script type="module">',
        clientScript,
        '</script></body></html>',
    ].join('\n');
}

async function resolvePlaywright() {
    const candidates = [];
    if (process.env.CODENAVI_PLAYWRIGHT_MODULE) candidates.push(process.env.CODENAVI_PLAYWRIGHT_MODULE);
    candidates.push('playwright-core', 'playwright');
    try { candidates.unshift(pathToFileURL(require.resolve('playwright-core')).href); } catch {}
    for (const candidate of candidates) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('playwright-core not found');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    return candidates.find((c) => existsSync(c));
}

async function readDomSnapshot(page, kind) {
    return page.evaluate((k) => {
        const q = (sel) => document.querySelector(`[data-testid="${sel}-${k}"]`);
        const text = (sel) => q(sel)?.textContent ?? '';
        const row = document.querySelector(`[data-testid="tbody-${k}"] tr.is-current`);
        return {
            label: text('label'),
            step: Number(text('step')),
            op: text('op'),
            beforeIndicesText: text('before-indices').replace(/^before:\s*/, ''),
            afterIndicesText: text('after-indices').replace(/^after:\s*/, ''),
            visualBeforeIndicesText: text('visual-before-indices').replace(/^before:\s*/, ''),
            visualAfterIndicesText: text('visual-after-indices').replace(/^after:\s*/, ''),
            reason: text('reason'),
            visualReason: text('visual-reason'),
            stateJson: text('state-json'),
            tableVisible: Boolean(q('table-mode')?.getClientRects().length),
            visualVisible: Boolean(q('visual-mode')?.getClientRects().length),
            visualStageVisible: Boolean(q('visual')?.getClientRects().length),
            currentRowStep: row ? Number(row.getAttribute('data-step')) : null,
            rowBeforeIndicesText: row?.querySelector('[data-col="beforeIndices"]')?.textContent ?? null,
            rowAfterIndicesText: row?.querySelector('[data-col="afterIndices"]')?.textContent ?? null,
            rowReason: row?.querySelector('[data-col="reason"]')?.textContent ?? null,
            tableRowCount: document.querySelectorAll(`[data-testid="tbody-${k}"] tr`).length,
            visualItemCount: document.querySelectorAll(`[data-testid="visual-${k}"] .visual-item`).length,
            highlightedCount: document.querySelectorAll(`[data-testid="visual-${k}"] .visual-item.is-highlighted`).length,
        };
    }, kind);
}

export async function runBrowserTrace54Checks({ rootDir = DEFAULT_ROOT } = {}) {
    const pw = await resolvePlaywright();
    const executablePath = detectBrowserExecutable();
    const moduleSource = readFileSync(join(rootDir, 'apps/web/src/domain/algorithm-learning/trace-structures.mjs'), 'utf8');
    const html = buildHarnessHtml(buildIllustrativeTraces());
    const browser = await pw.chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const perKind = [];
    const failures = [];
    try {
        const context = await browser.newContext({ viewport: { width: 1366, height: 960 }, locale: 'vi-VN' });
        try {
            const unexpectedRequests = [];
            await context.route('**/*', async (route) => {
                const url = new URL(route.request().url());
                if (url.origin !== VIRTUAL_ORIGIN) {
                    unexpectedRequests.push(route.request().url());
                    return route.abort();
                }
                if (url.pathname === HARNESS_URL_PATH) {
                    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
                }
                if (url.pathname === MODULE_URL_PATH) {
                    return route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: moduleSource });
                }
                return route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'not found' });
            });

            const page = await context.newPage();
            const pageErrors = [];
            page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
            await page.goto(`${VIRTUAL_ORIGIN}${HARNESS_URL_PATH}`, { waitUntil: 'load' });
            await page.waitForFunction(() => window.__harnessReady === true);

            // 1) Initial render: table + visual both visible with before/after indices and reason for all 5 kinds.
            const renderSummary = [];
            for (const kind of TRACE_STRUCTURE_KINDS) {
                const snap = await readDomSnapshot(page, kind);
                const ok = snap.label === ILLUSTRATION_LABEL
                    && snap.tableVisible && snap.visualVisible && snap.visualStageVisible
                    && snap.tableRowCount > 1
                    && snap.beforeIndicesText.length > 0 && snap.afterIndicesText.length > 0
                    && snap.visualBeforeIndicesText.length > 0 && snap.visualAfterIndicesText.length > 0
                    && snap.reason.trim().length > 0 && snap.visualReason === snap.reason
                    && snap.currentRowStep === snap.step
                    && snap.rowReason === snap.reason
                    && snap.rowBeforeIndicesText === snap.beforeIndicesText
                    && snap.rowAfterIndicesText === snap.afterIndicesText
                    && snap.visualItemCount > 0;
                renderSummary.push({
                    kind,
                    label: snap.label,
                    tableVisible: snap.tableVisible,
                    visualVisible: snap.visualVisible,
                    tableRowCount: snap.tableRowCount,
                    beforeIndicesText: snap.beforeIndicesText,
                    afterIndicesText: snap.afterIndicesText,
                    reason: snap.reason,
                    visualItemCount: snap.visualItemCount,
                    ok,
                });
                if (!ok) failures.push(`browser initial render failed for ${kind}`);
            }

            // 2) Keyboard sequence using real page.keyboard.press per kind, checked against Node reducer state.
            const keySequence = ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'End', 'ArrowLeft', 'Home', 'ArrowRight', 'ArrowRight'];
            for (const kind of TRACE_STRUCTURE_KINDS) {
                await page.evaluate((k) => { window.__mountFresh(k); }, kind);
                await page.click(`[data-testid="kind-tab-${kind}"]`);

                const expectedPlayer = createTraceStructurePlayer(buildIllustrativeTraces()[kind], { segmentSize: 16 });
                const stepResults = [];
                let mismatches = 0;
                for (const key of keySequence) {
                    await page.keyboard.press(key);
                    expectedPlayer.handleKey(key);
                    const snap = await readDomSnapshot(page, kind);
                    const expectedState = expectedPlayer.getState();
                    const expectedBefore = expectedPlayer.getViewModel().beforeIndicesText;
                    const expectedAfter = expectedPlayer.getViewModel().afterIndicesText;
                    const expectedReason = expectedPlayer.getViewModel().reason;
                    const ok = snap.step === expectedPlayer.cursor
                        && snap.stateJson === JSON.stringify(expectedState)
                        && snap.beforeIndicesText === expectedBefore
                        && snap.afterIndicesText === expectedAfter
                        && snap.visualBeforeIndicesText === expectedBefore
                        && snap.visualAfterIndicesText === expectedAfter
                        && snap.reason === expectedReason
                        && snap.currentRowStep === expectedPlayer.cursor;
                    if (!ok) mismatches += 1;
                    stepResults.push({ key, cursor: snap.step, matchesReducer: ok });
                }
                // Space toggles playback (with fake timer injected -> no real wall timers advance on their own)
                await page.keyboard.press(' ');
                const playingAfterSpace = await page.evaluate((k) => window.__players[k].playing, kind);
                await page.keyboard.press(' ');
                const playingAfterSecondSpace = await page.evaluate((k) => window.__players[k].playing, kind);
                if (!(playingAfterSpace === true && playingAfterSecondSpace === false)) mismatches += 1;

                if (mismatches > 0) failures.push(`browser keyboard mismatches for ${kind}: ${mismatches}`);

                // 3) Route-leave dispose with fake timer: positive control while mounted, then switch kind tab and verify 0 DOM updates.
                await page.evaluate((k) => { window.__mountFresh(k); }, kind);
                await page.click(`[data-testid="kind-tab-${kind}"]`);
                await page.evaluate((k) => {
                    const p = window.__players[k];
                    p.play();
                    window.__fakeTimers[k].advance(450); // 2 steps of 200ms
                }, kind);
                const beforeLeave = await page.evaluate((k) => ({
                    cursor: window.__players[k].cursor,
                    stateJson: JSON.stringify(window.__players[k].getState()),
                    renderCount: window.__renderCounts[k],
                    pendingTimerCount: window.__players[k].pendingTimerCount,
                }), kind);
                // Positive control: fake timer advanced while mounted DID change state and DOM render count.
                const positiveControlOk = beforeLeave.cursor === 2 && beforeLeave.renderCount >= 3;

                // Switch to another structure kind via real tab click -> unmounts/disposes current kind (route leave).
                const otherKind = TRACE_STRUCTURE_KINDS[(TRACE_STRUCTURE_KINDS.indexOf(kind) + 1) % TRACE_STRUCTURE_KINDS.length];
                await page.click(`[data-testid="kind-tab-${otherKind}"]`);
                // Ensure target kind has a live player too (previous may have been unmounted in earlier loop).
                const targetDisposed = await page.evaluate((k) => window.__players[k]?.disposed ?? true, otherKind);
                if (targetDisposed) {
                    await page.evaluate((k) => { window.__mountFresh(k); window.__activateKind(k); }, otherKind);
                }
                // Flush microtasks from unmount DOM writes, then drain baseline MutationObserver records.
                await page.evaluate(async () => { await Promise.resolve(); await Promise.resolve(); window.__takeDomMutations(); });
                const afterLeaveBeforeAdvance = await page.evaluate((k) => {
                    const sec = document.querySelector(`[data-testid="panel-${k}"]`);
                    return {
                        disposed: window.__players[k].disposed,
                        html: sec.outerHTML,
                        renderCount: window.__renderCounts[k],
                        active: sec.getAttribute('data-active'),
                    };
                }, kind);

                const postLeave = await page.evaluate(async (k) => {
                    window.__fakeTimers[k].advance(60000);
                    // Also verify direct player calls after dispose are no-ops.
                    window.__players[k].play();
                    window.__players[k].next();
                    window.__fakeTimers[k].advance(60000);
                    await Promise.resolve();
                    const sec = document.querySelector(`[data-testid="panel-${k}"]`);
                    return {
                        mutations: window.__takeDomMutations(),
                        renderCount: window.__renderCounts[k],
                        cursor: window.__players[k].cursor,
                        stateJson: JSON.stringify(window.__players[k].getState()),
                        playing: window.__players[k].playing,
                        disposed: window.__players[k].disposed,
                        pendingTimerCount: window.__players[k].pendingTimerCount,
                        fakeTimerPending: window.__fakeTimers[k].pendingCount,
                        html: sec.outerHTML,
                    };
                }, kind);

                const disposeOk = positiveControlOk
                    && afterLeaveBeforeAdvance.disposed === true
                    && afterLeaveBeforeAdvance.active === 'false'
                    && postLeave.mutations === 0
                    && postLeave.renderCount === afterLeaveBeforeAdvance.renderCount
                    && postLeave.html === afterLeaveBeforeAdvance.html
                    && postLeave.cursor === beforeLeave.cursor
                    && postLeave.stateJson === beforeLeave.stateJson
                    && postLeave.playing === false
                    && postLeave.disposed === true
                    && postLeave.pendingTimerCount === 0
                    && postLeave.fakeTimerPending === 0;
                if (!disposeOk) failures.push(`browser dispose/route-leave failed for ${kind}`);

                perKind.push({
                    kind,
                    keyboardKeysTested: [...keySequence, 'Space'],
                    keyboardSteps: stepResults,
                    keyboardMismatches: mismatches,
                    spaceToggleVerified: playingAfterSpace === true && playingAfterSecondSpace === false,
                    timerDrivenDomBeforeLeave: positiveControlOk,
                    cursorBeforeLeave: beforeLeave.cursor,
                    cursorAfterTimerAdvanceAfterLeave: postLeave.cursor,
                    postLeaveDomMutations: postLeave.mutations,
                    postLeaveRenderDelta: postLeave.renderCount - afterLeaveBeforeAdvance.renderCount,
                    fakeTimerPendingAfterLeave: postLeave.fakeTimerPending,
                    disposeOnRouteLeaveOk: disposeOk,
                });
            }

            return {
                scope: BROWSER_SCOPE,
                browser: 'Chromium (Google Chrome via Playwright)',
                virtualOrigin: VIRTUAL_ORIGIN,
                listeningSocketsOpened: 0,
                routeMocking: 'context.route("**/*") on virtual origin; non-virtual requests aborted',
                unexpectedRequests: unexpectedRequests.length,
                pageErrors,
                renderSummary,
                perKind,
                ok: failures.length === 0 && pageErrors.length === 0 && unexpectedRequests.length === 0,
                failures: [...failures, ...pageErrors.map((e) => `pageerror: ${e}`)],
            };
        } finally {
            await context.close();
        }
    } finally {
        await browser.close();
    }
}

export async function runAlgorithmTrace54Audit({ rootDir = DEFAULT_ROOT, includeBrowser = true } = {}) {
    const pureModel = runPureModelChecks();
    const browser = includeBrowser ? await runBrowserTrace54Checks({ rootDir }) : null;
    const allKindChecks = TRACE_STRUCTURE_KINDS.every((k) => {
        const pk = pureModel.perKind[k];
        const bk = browser?.perKind?.find((row) => row.kind === k);
        return pk.entriesValid
            && pk.valueOnlyIndicesRecorded
            && pk.mutationThrewTypeError
            && pk.deepFrozen
            && JSON.stringify(pk.longTraceCheckpoints) === JSON.stringify([0, 16, 32])
            && pk.seekReplayExact
            && pk.rewindForward10xByteIdentical
            && pk.priorSnapshotsUntouched
            && pk.illustrationLabel === 'Ví dụ minh họa'
            && pk.notLearnerCodeDebugger
            && pk.disposeLifecycleOk
            && (bk ? bk.keyboardMismatches === 0 && bk.disposeOnRouteLeaveOk && bk.timerDrivenDomBeforeLeave : true);
    });
    const ok = pureModel.ok && allKindChecks && (browser ? browser.ok : true) && pureModel.regressionTc54.ok;
    const payload = {
        schemaVersion: 1,
        auditId: 'algorithm-trace-54-evidence-v1',
        evidenceLabel: EVIDENCE_LABEL,
        scope: includeBrowser ? BROWSER_SCOPE : 'domain model only',
        illustrationLabel: ILLUSTRATION_LABEL,
        labelKind: 'illustrative-example-not-learner-code-debugger',
        ok,
        summary: {
            kindsCovered: [...TRACE_STRUCTURE_KINDS],
            kindCount: TRACE_STRUCTURE_KINDS.length,
            segmentSize: 16,
            checkpointIndicesForLongTrace: [0, 16, 32],
            rewindForwardCycles: 10,
            browserKindsVerified: browser ? browser.perKind.length : 0,
            browserKeyboardMismatches: browser ? browser.perKind.reduce((s, r) => s + r.keyboardMismatches, 0) : null,
            browserPostLeaveDomMutations: browser ? browser.perKind.reduce((s, r) => s + r.postLeaveDomMutations, 0) : null,
            pureFailures: pureModel.failures.length,
            browserFailures: browser ? browser.failures.length : 0,
            regressionTc54Ok: pureModel.regressionTc54.ok,
        },
        indexConventions: INDEX_CONVENTIONS,
        pureModel,
        browser,
        notRunBoundaries: {
            learnerHumanStudyF20: 'NOT_RUN',
            learnerRealCodeDebugger: 'NOT_RUN — mô hình là ví dụ minh họa, không phải debugger cho mã thật của học viên',
            levelViewRouteHookInProductionBundle: 'NOT_RUN — kiểm chứng dispose() trên harness DOM ảo của Chromium, chưa nối vào bundle level-view thật',
        },
    };
    return { ...payload, payloadSha256: computePayloadSha256(payload) };
}

function parseArgs(argv) {
    const out = { outDir: null };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--out') out.outDir = argv[++i] ?? null;
        else if (argv[i].startsWith('--out=')) out.outDir = argv[i].slice('--out='.length);
    }
    return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = parseArgs(process.argv.slice(2));
    const outDir = args.outDir ? resolve(args.outDir) : join(DEFAULT_ROOT, 'infra/release');
    runAlgorithmTrace54Audit({ rootDir: DEFAULT_ROOT }).then((report) => {
        mkdirSync(outDir, { recursive: true });
        const filePath = join(outDir, EVIDENCE_FILENAME);
        writeFileSync(filePath, serializeEvidenceFile(report), 'utf8');
        process.stdout.write(`${JSON.stringify({ file: filePath.replace(/\\/g, '/'), ok: report.ok, payloadSha256: report.payloadSha256 })}\n`);
        if (!report.ok) process.exitCode = 1;
    }).catch((err) => {
        process.stderr.write(`${err && err.stack ? err.stack : String(err)}\n`);
        process.exitCode = 1;
    });
}
