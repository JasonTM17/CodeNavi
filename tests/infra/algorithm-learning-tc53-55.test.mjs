import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    LESSON_VERSION,
    MAX_LESSON_ITEMS,
    MAX_LESSON_ACTIONS,
    validateLesson,
    createLessonState,
    reduceLesson,
    runLessonSequence,
    createSumLesson,
    createPositionLesson,
    buildPublicLessonBundle,
} from '../../apps/web/src/domain/algorithm-learning/lesson-reducer.mjs';
import {
    reduceStepAction,
    createStepPlayer,
    tableRows,
    mapPlayerKey,
    exportPublicTrace,
} from '../../apps/web/src/domain/algorithm-learning/step-player.mjs';
import {
    encodeInt64,
    decodeInt64,
    encodeGraphWithIds,
    decodeGraphWithIds,
    toWireBinaryTreeValues,
    ACCUMULATE_SPECS,
    ACCUMULATE_SOURCES,
    ACCUMULATE_STARTERS,
    ACCUMULATE_USER_BODIES,
    composeFunctionSource,
    checkStarterAgainstSpec,
    runtimePairAvailability,
} from '../../apps/web/src/domain/algorithm-learning/harness-codec.mjs';
import {
    RUNTIMES,
    ContractError,
    OutputError,
    generateHarness,
    validateAlgorithmSpec,
    validateInput,
    validateTyped,
    stringifyWire,
    parseBoundedJSON,
} from '../../packages/judge-algorithm/src/index.ts';
import {
    runTc55LocalMatrix,
    executeHarnessLocal,
} from '../../infra/release/algorithm-curriculum-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n'));

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const v of Object.values(value)) deepFreeze(v);
    }
    return value;
}

function collectStrings(value, out = []) {
    if (typeof value === 'string') { if (value) out.push(value); return out; }
    if (Array.isArray(value)) { for (const v of value) collectStrings(v, out); return out; }
    if (value && typeof value === 'object') { for (const v of Object.values(value)) collectStrings(v, out); }
    return out;
}

/* ==================== TC-53 ==================== */

test('TC-53 lesson schema lessonVersion 1: allowlist, <=32 items and <=200 actions boundaries', () => {
    const base = createSumLesson();
    assert.equal(base.lessonVersion, 1);
    assert.equal(validateLesson(base), true);

    const exactBoundary = {
        ...base,
        data: Array.from({ length: MAX_LESSON_ITEMS }, (_, i) => i),
        actions: Array.from({ length: MAX_LESSON_ACTIONS }, () => ({ type: 'predict_sum', value: 0 })),
    };
    assert.equal(exactBoundary.data.length, 32);
    assert.equal(exactBoundary.actions.length, 200);
    assert.equal(validateLesson(exactBoundary), true, 'boundary 32 items and 200 actions accepted');

    assert.equal(validateLesson({ ...exactBoundary, data: Array.from({ length: 33 }, (_, i) => i) }), false, '33 items rejected');
    assert.equal(validateLesson({ ...exactBoundary, actions: Array.from({ length: 201 }, () => ({ type: 'predict_sum' })) }), false, '201 actions rejected');
    assert.equal(validateLesson({ ...base, lessonVersion: 2 }), false);
    assert.equal(validateLesson({ ...base, actions: [{ type: 'run_js', code: 'while(true){}' }] }), false, 'free code action type rejected');
    assert.equal(validateLesson({ ...base, actions: [{ type: 'add_card', code: 'return 1;' }] }), false, 'action carrying code string rejected');
});

test('TC-53 pure deterministic reducer never mutates prior state and never uses clock/random', () => {
    const lesson = createSumLesson({ data: [0, -3, 8] });
    const actions = [
        { type: 'drag_symbol', symbol: 'n', to: 'outside' },
        { type: 'predict_sum', value: 0 },
        { type: 'add_card' },
        { type: 'predict_sum', value: -3 },
        { type: 'add_card' },
        { type: 'predict_sum', value: 5 },
        { type: 'add_card' },
    ];
    const runA = runLessonSequence(lesson, actions, { languageId: null });
    const runB = runLessonSequence(lesson, actions, { languageId: null });
    assert.deepEqual(runA, runB);

    const init = deepFreeze(createLessonState(lesson, { languageId: null }));
    const beforeJson = JSON.stringify(init);
    const next = reduceLesson(init, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    assert.equal(JSON.stringify(init), beforeJson, 'input state byte-identical after reduce');
    assert.notEqual(next, init);
    next.data.push(99);
    assert.equal(init.data.length, 3, 'mutating next.data never touches old state');

    const src = fs.readFileSync(path.join(ROOT, 'apps/web/src/domain/algorithm-learning/lesson-reducer.mjs'), 'utf8');
    assert.ok(!src.includes('Date.now('), 'reducer source must not call Date.now');
    assert.ok(!src.includes('Math.random('), 'reducer source must not call Math.random');
});

test('TC-53 public lesson bundle excludes hidden testcases, reference/mutant solutions and editorial', () => {
    const campaign = readJson('content/game/campaign.json');
    const algoLevels = campaign.levels.filter((l) => String(l.worldId).startsWith('algo'));
    for (const level of algoLevels) {
        const problem = readJson(`content/problems/algorithms/${level.slug}/problem.json`);
        const lesson = createSumLesson({ levelId: String(level.levelId), data: [0, -3, 8] });
        const bundle = buildPublicLessonBundle(problem, lesson);
        const json = JSON.stringify(bundle);

        for (const banned of ['referenceSolutions', 'mutantSolutions', 'hiddenWaves', 'testcases', 'editorial']) {
            assert.ok(!(banned in bundle), `level ${level.levelId} bundle has key ${banned}`);
            assert.ok(!json.includes(`"${banned}"`), `level ${level.levelId} serialized bundle contains key ${banned}`);
        }
        assert.deepEqual(bundle.samples, problem.samples, 'only public samples included');
        assert.ok(bundle.statement.vi.length > 0);

        for (const tc of problem.testcases.filter((t) => t.hidden === true)) {
            const rawStr = typeof tc.input === 'string' ? tc.input : JSON.stringify(tc.input);
            if (rawStr) assert.ok(!json.includes(rawStr), `level ${level.levelId} bundle leaked hidden raw input`);
            if (typeof tc.input === 'string' && tc.input.length > 0) {
                const escapedInner = JSON.stringify(tc.input).slice(1, -1);
                assert.ok(!json.includes(escapedInner), `level ${level.levelId} bundle leaked escaped hidden input`);
            }
        }
        const refStrings = collectStrings(problem.referenceSolutions).concat(collectStrings(problem.mutantSolutions));
        for (const code of refStrings) {
            assert.ok(!json.includes(code), `level ${level.levelId} bundle leaked solution code string`);
            const escaped = JSON.stringify(code).slice(1, -1);
            if (escaped.length > 16) assert.ok(!json.includes(escaped), `level ${level.levelId} bundle leaked escaped solution code`);
        }
    }
});

test('TC-53 scenario [0,-3,8]: drag n out of sum zone, predict then open, totals 0 -> -3 -> 5', () => {
    const lesson = createSumLesson({ data: [0, -3, 8] });
    let state = createLessonState(lesson, { languageId: null, path: 'new-to-code' });
    assert.equal(state.languageId, null);
    assert.equal(state.n, 3);
    assert.ok(state.symbolInSumZone, 'n starts inside sum zone so learner must drag it out');

    state = reduceLesson(state, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    assert.equal(state.nZone, 'outside');
    assert.equal(state.symbolInSumZone, false);
    assert.deepEqual(state.data, [0, -3, 8], 'n is never mixed into array values');

    const totalsAfterAdd = [];
    for (const predicted of [0, -3, 5]) {
        state = reduceLesson(state, { type: 'predict_sum', value: predicted });
        assert.equal(state.lastPredictionCorrect !== false, true);
        state = reduceLesson(state, { type: 'add_card' });
        totalsAfterAdd.push(state.sum);
    }
    assert.deepEqual(totalsAfterAdd, [0, -3, 5]);
    assert.deepEqual(state.runningTotals, [0, -3, 5]);
    assert.equal(state.n, 3);
    assert.deepEqual(state.data, [0, -3, 8]);
    assert.equal(state.firstWrongStep, null);
    assert.equal(state.completed, true);
});

test('TC-53 permutations [8,0,-3] and [-3,8,0] keep final sum 5 with different intermediates', () => {
    const runOn = (data) => {
        const lesson = createSumLesson({ data });
        const actions = [{ type: 'drag_symbol', symbol: 'n', to: 'outside' }];
        for (let i = 0; i < data.length; i++) actions.push({ type: 'add_card' });
        return runLessonSequence(lesson, actions);
    };
    const a = runOn([8, 0, -3]);
    const b = runOn([-3, 8, 0]);
    assert.equal(a.sum, 5);
    assert.equal(b.sum, 5);
    assert.deepEqual(a.runningTotals, [8, 8, 5]);
    assert.deepEqual(b.runningTotals, [-3, 5, 5]);
    assert.notDeepEqual(a.runningTotals, b.runningTotals);
    assert.notDeepEqual(a.runningTotals, [0, -3, 5]);

    // Reorder via reducer action also preserves final sum 5
    let s = createLessonState(createSumLesson({ data: [0, -3, 8] }));
    s = reduceLesson(s, { type: 'reorder_array', data: [8, -3, 0] });
    s = reduceLesson(s, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    for (let i = 0; i < 3; i++) s = reduceLesson(s, { type: 'add_card' });
    assert.equal(s.sum, 5);
});

test('TC-53 adding n instead of element is caught at the first wrong step and correctable', () => {
    const lesson = createSumLesson({ data: [0, -3, 8] });
    let state = createLessonState(lesson, { languageId: null });
    state = reduceLesson(state, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    state = reduceLesson(state, { type: 'add_card' }); // adds a[0]=0 -> sum 0 (correct)
    assert.equal(state.sum, 0);
    assert.equal(state.firstWrongStep, null);

    // Mistake at second addition (array index 1, action step index 2 after drag_symbol + add_card):
    // add n = 3 instead of a[1] = -3. firstWrongStep indexes state.steps exactly.
    const afterWrong = reduceLesson(state, { type: 'add_card', source: 'n' });
    assert.equal(afterWrong.firstWrongStep, 2, 'firstWrongStep is index of first wrong record in steps');
    assert.equal(afterWrong.steps[afterWrong.firstWrongStep].correct, false);
    assert.ok(afterWrong.steps.slice(0, afterWrong.firstWrongStep).every((s) => s.correct), 'every step before firstWrongStep was correct');
    assert.equal(afterWrong.pendingError.arrayIndex, 1, 'wrong array element is a[1] = -3');
    assert.equal(afterWrong.sum, 3, 'wrong sum = 0 + 3 instead of 0 + (-3) = -3');
    assert.equal(afterWrong.hasError, true);
    assert.equal(afterWrong.pendingError.kind, 'n_instead_of_element');
    assert.equal(afterWrong.runningTotals[1], 3);

    // First-step n mistake also caught immediately at index 0
    const s0 = reduceLesson(createLessonState(lesson), { type: 'add_n' });
    assert.equal(s0.firstWrongStep, 0);
    assert.equal(s0.sum, 3);

    // Learner can fix the mistake; historical firstWrongStep remains recorded
    const fixed = reduceLesson(afterWrong, { type: 'retry_current_step' });
    assert.equal(fixed.corrected, true);
    assert.equal(fixed.hasError, false);
    assert.equal(fixed.sum, -3);
    assert.equal(fixed.firstWrongStep, 2);
});

test('TC-53 transfers same operation to zero-based loop indices i = 0, 1, 2 without i = 3 access', () => {
    const lesson = createSumLesson({ data: [0, -3, 8] });
    let state = createLessonState(lesson);
    state = reduceLesson(state, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    state = reduceLesson(state, { type: 'loop_start' });
    const observedLoopIndices = [];
    const totals = [];
    for (let k = 0; k < 3; k++) {
        assert.equal(state.loopIndex, k);
        observedLoopIndices.push(state.loopIndex);
        state = reduceLesson(state, { type: 'loop_step' });
        totals.push(state.sum);
    }
    assert.deepEqual(observedLoopIndices, [0, 1, 2]);
    assert.deepEqual(totals, [0, -3, 5]);
    assert.deepEqual(state.accessedIndices, [0, 1, 2]);
    assert.ok(state.accessedIndices.every((i) => i < state.n && i !== 3), 'never accesses out-of-bounds i = 3');
    state = reduceLesson(state, { type: 'loop_end' });
    assert.equal(state.inLoop, false);
    assert.equal(state.loopIndex, null);

    // Predict before opening variable: pendingElement stays null until open_next reveals it
    let pv = createLessonState(lesson);
    pv = reduceLesson(pv, { type: 'predict_sum', value: 0 });
    assert.equal(pv.pendingElement, null, 'variable not revealed before open_next');
    pv = reduceLesson(pv, { type: 'open_next' });
    assert.equal(pv.pendingElement, 0, 'open_next reveals a[0] = 0 after prediction');

    // Change n and array via input_n action
    const changed = reduceLesson(pv, { type: 'input_n', n: 4, data: [5, -2, 1, 9] });
    assert.equal(changed.n, 4);
    assert.deepEqual(changed.data, [5, -2, 1, 9]);
    assert.equal(changed.sum, 0);
    assert.equal(changed.nextIndex, 0);
    assert.deepEqual(changed.runningTotals, []);
});

test('TC-53 level 5 distinguishes two positions with equal values by index not value', () => {
    const campaign = readJson('content/game/campaign.json');
    const level5 = campaign.levels.find((l) => String(l.levelId) === '5');
    const p5 = readJson(`content/problems/algorithms/${level5.slug}/problem.json`);
    assert.equal(level5.slug, '05-pair-indices');
    assert.match(p5.statement.vi, /hai chỉ số khác nhau/);

    // Real relation: level 5 requires two DIFFERENT positions i != j with values[i]+values[j] = target.
    const lesson = createPositionLesson({ data: [3, 3], target: 6, levelId: '5' });
    let state = createLessonState(lesson, { path: 'guided', languageId: null });
    state = reduceLesson(state, { type: 'select_positions', indexA: 0, indexB: 0 });
    assert.equal(state.selectionValid, false, 'same position [0,0] rejected');
    assert.equal(state.selectionError, 'same_position');

    state = reduceLesson(state, { type: 'select_positions', indexA: 0, indexB: 1 });
    assert.equal(state.data[0], state.data[1], 'values are equal');
    assert.equal(state.selectionValid, true, 'two different positions with equal values accepted');
    assert.deepEqual(state.selectedIndices, [0, 1]);

    const single = createLessonState(createPositionLesson({ data: [3], target: 6, levelId: '5' }));
    const singleSel = reduceLesson(single, { type: 'select_positions', indexA: 0, indexB: 1 });
    assert.equal(singleSel.selectionValid, false);
    assert.equal(singleSel.selectionError, 'index_out_of_bounds');
});

test('TC-53 guided, independent and new-to-code paths share reducer, record firstWrongStep/explanation, never award stars', () => {
    const guidedLesson = createSumLesson({ path: 'guided' });
    const indepLesson = createSumLesson({ path: 'independent' });

    let guided = createLessonState(guidedLesson, { path: 'guided', languageId: null, stars: 3 });
    guided = reduceLesson(guided, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    assert.ok(typeof guided.guide === 'string' && guided.guide.length > 0, 'guided path supplies guidance');
    // Guided learner makes a wrong prediction
    guided = reduceLesson(guided, { type: 'predict_sum', value: 99 });
    assert.equal(guided.firstWrongStep, 1, 'predict step was index 1 (after drag_symbol index 0)');

    let indep = createLessonState(indepLesson, { path: 'independent', languageId: 'python', stars: 3 });
    assert.equal(indep.guide, null, 'independent path omits step guidance');
    indep = reduceLesson(indep, { type: 'drag_symbol', symbol: 'n', to: 'outside' });
    indep = reduceLesson(indep, { type: 'add_card' });
    indep = reduceLesson(indep, { type: 'set_explanation', text: 'Tổng sau a[0]=0 vẫn là 0 vì 0 là phần tử trung hòa của phép cộng.' });
    assert.equal(indep.learnerExplanation, 'Tổng sau a[0]=0 vẫn là 0 vì 0 là phần tử trung hòa của phép cộng.');
    assert.deepEqual(indep.learnerExplanations[0], { step: 2, text: indep.learnerExplanation });
    assert.equal(indep.firstWrongStep, null);

    // Both paths run on the same reduceLesson reducer and produce identical numeric results on clean actions
    const cleanActions = [{ type: 'drag_symbol', symbol: 'n', to: 'outside' }, { type: 'add_card' }, { type: 'add_card' }, { type: 'add_card' }];
    const gs = runLessonSequence(guidedLesson, cleanActions, { path: 'guided', stars: 2 });
    const is = runLessonSequence(indepLesson, cleanActions, { path: 'independent', stars: 2 });
    assert.equal(gs.sum, is.sum);
    assert.equal(gs.sum, 5);
    assert.equal(gs.stars, 2, 'stars unchanged by guided card interaction');
    assert.equal(is.stars, 2, 'stars unchanged by independent card interaction');

    // new-to-code with languageId null runs end-to-end without requiring a language
    const nt = runLessonSequence(guidedLesson, cleanActions, { path: 'new-to-code', languageId: null });
    assert.equal(nt.languageId, null);
    assert.equal(nt.completed, true);
    assert.equal(nt.sum, 5);

    // Syntax/symbol error falls back to manipulation card with the same data
    const afterSyntax = reduceLesson(gs, { type: 'syntax_error', kind: 'syntax' });
    assert.ok(afterSyntax.fallbackCard);
    assert.deepEqual(afterSyntax.fallbackCard.data, [0, -3, 8]);
    assert.deepEqual(afterSyntax.fallbackCard.data, afterSyntax.data);
});

/* ==================== TC-54 ==================== */

const STACK_TRACE = {
    initialState: { stack: [], top: null, lastPopped: null },
    actions: [
        { type: 'push', value: 2 },
        { type: 'push', value: 5 },
        { type: 'pop' },
        { type: 'push', value: 7 },
        { type: 'pop' },
        { type: 'push', value: 9 },
        { type: 'push', value: 5 },
        { type: 'pop' },
        { type: 'push', value: 1 },
        { type: 'push', value: 4 },
        { type: 'pop' },
        { type: 'push', value: 5 },
    ],
};

test('TC-54 push 2, push 5, pop leaves [2] on stack with popped value 5 recorded', () => {
    const trace = { initialState: { stack: [] }, actions: [{ type: 'push', value: 2 }, { type: 'push', value: 5 }, { type: 'pop' }] };
    const player = createStepPlayer(trace, { segmentSize: 2, score: 10 });
    const final = player.getStateAt(3);
    assert.deepEqual(final.stack, [2]);
    assert.equal(final.top, 2, 'top of stack is stack[stack.length-1]');
    assert.equal(final.lastPopped, 5);
    player.seekToEnd();
    assert.deepEqual(player.getState().stack, [2]);
    assert.equal(player.score, 10);
});

test('TC-54 segment checkpoints, backward restore + forward replay, frozen snapshots and 10 back-and-forth cycles', () => {
    const player = createStepPlayer(STACK_TRACE, { segmentSize: 4, score: 25 });
    assert.deepEqual(player.checkpointIndices, [0, 4, 8, 12]);
    assert.equal(Object.isFrozen(player.getSnapshotAtCheckpoint(4)), true);

    // Reference forward-only reduction independent of player internals
    let ref = structuredClone(STACK_TRACE.initialState);
    const expectedAt = [ref];
    for (const a of STACK_TRACE.actions) { ref = reduceStepAction(ref, a); expectedAt.push(ref); }
    const expectedFinal = ref;

    const snapshotDigestBefore = JSON.stringify(player.checkpointIndices.map((i) => player.getSnapshotAtCheckpoint(i)));
    for (let cycle = 0; cycle < 10; cycle++) {
        // Mixed lùi/tiến paths: seekToEnd and next-stepping from 0
        player.seekTo(0);
        player.seekToEnd();
        assert.deepEqual(player.getState(), expectedFinal);

        player.seekBack(3); // goes backward -> must restore from checkpoint and replay forward
        assert.equal(player.cursor, STACK_TRACE.actions.length - 3);
        assert.ok(player.lastRestore.fromCheckpoint <= player.cursor);
        assert.equal(player.lastRestore.replayedSteps, player.cursor - player.lastRestore.fromCheckpoint);
        assert.deepEqual(player.getState(), expectedAt[player.cursor]);

        while (player.cursor < player.length) player.next();
        assert.deepEqual(player.getState(), expectedFinal);

        // Random-looking deterministic lùi to middle then forward to end
        player.seekTo(5);
        assert.deepEqual(player.getState(), expectedAt[5]);
        player.seekToEnd();
        assert.deepEqual(player.getState(), expectedFinal);

        assert.equal(player.score, 25);
        assert.equal(player.points, 25);
    }
    const snapshotDigestAfter = JSON.stringify(player.checkpointIndices.map((i) => player.getSnapshotAtCheckpoint(i)));
    assert.equal(snapshotDigestAfter, snapshotDigestBefore, 'intermediate snapshots unchanged after all seeks');

    // Mutating frozen snapshot throws in strict ESM
    const frozen = player.getStateAt(4);
    assert.throws(() => { frozen.stack.push(12345); }, TypeError);
    assert.deepEqual(player.getStateAt(4), expectedAt[4]);

    // Exact brief scenario on push 2, push 5, pop: 10 cycles seek(0) -> seekToEnd()/next() always end at [2], score unchanged.
    const briefPlayer = createStepPlayer(
        { initialState: { stack: [] }, actions: [{ type: 'push', value: 2 }, { type: 'push', value: 5 }, { type: 'pop' }] },
        { segmentSize: 2, score: 15 },
    );
    for (let cycle = 0; cycle < 10; cycle++) {
        briefPlayer.seek(0);
        briefPlayer.seekToEnd();
        assert.deepEqual(briefPlayer.getState().stack, [2]);
        briefPlayer.prev();
        briefPlayer.next();
        briefPlayer.seek(0);
        while (briefPlayer.cursor < briefPlayer.length) briefPlayer.next();
        assert.deepEqual(briefPlayer.getState().stack, [2]);
        assert.equal(briefPlayer.score, 15);
        assert.equal(briefPlayer.points, 15);
    }
});

test('TC-54 animation speed only changes playback schedule on injected clock, never result or score', () => {
    const results = [];
    for (const speed of [0.5, 1, 2, 4]) {
        let clockNow = 1000;
        const player = createStepPlayer(STACK_TRACE, { segmentSize: 4, speed: 1, score: 7, clock: () => clockNow });
        player.play();
        const intervalAtStart = player.playbackIntervalMs;
        player.setSpeed(speed);
        assert.equal(player.playbackIntervalMs, 500 / speed);
        assert.equal(player.nextFrameAt, clockNow + 500 / speed);

        let guard = 0;
        while (player.playing && guard++ < 500) {
            clockNow += 500 / speed;
            player.tick(clockNow);
        }
        assert.ok(guard < 500, 'playback terminates');
        results.push(player.getState());
        assert.equal(player.score, 7);
        void intervalAtStart;
    }
    for (const r of results) assert.deepEqual(r, results[0]);
    let expectedStack = [];
    for (const a of STACK_TRACE.actions) expectedStack = reduceStepAction({ stack: expectedStack }, a).stack;
    assert.deepEqual(results[0].stack, expectedStack);
});

test('TC-54 tableRows matches player state at every step k after seeking to k', () => {
    const player = createStepPlayer(STACK_TRACE, { segmentSize: 4 });
    const rows = tableRows(player);
    assert.equal(rows.length, STACK_TRACE.actions.length + 1);
    for (let k = 0; k <= player.length; k++) {
        assert.equal(rows[k].step, k);
        assert.deepEqual(rows[k].state, player.getStateAt(k));
        player.seekTo(k);
        assert.deepEqual(rows[k].state, player.getState());
        assert.deepEqual(rows[k].stack, player.getState().stack);
        assert.equal(rows[k].top, player.getState().stack[player.getState().stack.length - 1] ?? null);
    }
});

test('TC-54 exportPublicTrace round-trips in JSON and strips internal/hidden fields', () => {
    const dirtyTrace = {
        initialState: { stack: [], referenceSolutions: { javascript: 'SECRET_REF_CODE' } },
        actions: [
            { type: 'push', value: 2, testcases: [{ input: 'SECRET_HIDDEN_INPUT' }] },
            { type: 'push', value: 5 },
            { type: 'pop' },
        ],
    };
    const pub = exportPublicTrace(dirtyTrace);
    const roundTrip = JSON.parse(JSON.stringify(pub));
    assert.deepEqual(roundTrip, pub);
    assert.equal(pub.label, 'Ví dụ minh họa');
    const text = JSON.stringify(pub);
    assert.ok(!text.includes('SECRET_REF_CODE'));
    assert.ok(!text.includes('SECRET_HIDDEN_INPUT'));
    assert.ok(!text.includes('referenceSolutions'));
    assert.ok(!text.includes('testcases'));
    assert.deepEqual(pub.finalState.stack, [2]);
});

test('TC-54 keyboard mapping for 5 keys, dispose stops playback, and reducedMotion preserves logical states', () => {
    assert.equal(mapPlayerKey('ArrowRight'), 'next');
    assert.equal(mapPlayerKey('ArrowLeft'), 'prev');
    assert.equal(mapPlayerKey('Home'), 'seek-start');
    assert.equal(mapPlayerKey('End'), 'seek-end');
    assert.equal(mapPlayerKey(' '), 'toggle-play');
    assert.equal(mapPlayerKey('KeyX'), null);

    const pKey = createStepPlayer(STACK_TRACE);
    pKey.handleKey('ArrowRight');
    assert.equal(pKey.cursor, 1);
    pKey.handleKey(' ');
    assert.equal(pKey.playing, true);
    pKey.handleKey(' ');
    assert.equal(pKey.playing, false);
    pKey.handleKey('End');
    assert.equal(pKey.cursor, pKey.length);
    // Pause mid-playback (dừng giữa bước) freezes cursor across later clock ticks until resumed
    const pm = createStepPlayer(STACK_TRACE, { clock: () => 100, baseIntervalMs: 100 });
    pm.play();
    pm.tick(200);
    assert.equal(pm.cursor, 1);
    pm.pause();
    pm.tick(500);
    pm.tick(1000);
    assert.equal(pm.cursor, 1, 'paused player does not advance on later ticks');
    assert.equal(pm.playing, false);
    pKey.handleKey('Home');
    assert.equal(pKey.cursor, 0);
    pKey.handleKey('ArrowLeft');
    assert.equal(pKey.cursor, 0, 'clamped at start');
    pKey.handleKey('ArrowRight');
    pKey.dispose();
    const cursorAtDispose = pKey.cursor;
    pKey.play();
    assert.equal(pKey.playing, false, 'disposed player cannot resume playing');
    assert.equal(pKey.next().stack.length, pKey.getState().stack.length);

    const normal = createStepPlayer(STACK_TRACE, { reducedMotion: false });
    const rm = createStepPlayer(STACK_TRACE, { reducedMotion: true });
    assert.ok(normal.playbackIntervalMs > 0);
    assert.equal(rm.playbackIntervalMs, 0, 'reducedMotion removes animation delay');
    const normalSeq = [];
    const rmSeq = [];
    for (let i = 0; i <= normal.length; i++) {
        normalSeq.push(normal.getState());
        rmSeq.push(rm.getState());
        normal.next();
        rm.next();
    }
    assert.deepEqual(rmSeq, normalSeq);
    assert.deepEqual(rm.getState(), normal.getState());
    assert.deepEqual(rm.getLogicalTrace(), normal.getLogicalTrace());
    assert.equal(rm.score, normal.score);
});

/* ==================== TC-55 ==================== */

test('TC-55 single accumulate-2-3 idea fits all 3 harness modes with starter separated from generated harness', () => {
    for (const mode of ['stdin_stdout', 'function', 'class_sequence']) {
        const validated = validateAlgorithmSpec(ACCUMULATE_SPECS[mode]);
        assert.equal(validated.mode, mode);
        for (const runtime of RUNTIMES) {
            const source = ACCUMULATE_SOURCES[mode][runtime];
            const plan = generateHarness(validated, runtime, source);
            assert.equal(plan.files[plan.sourceFile], source, `source file is learner file verbatim for ${mode}/${runtime}`);
            assert.equal(checkStarterAgainstSpec(validated, source, runtime).ok, true, `starter check passes ${mode}/${runtime}`);
        }
    }
    // Starter has editable region distinct from harness wrapper files
    for (const rt of ['javascript', 'python', 'cpp', 'java']) {
        const starter = ACCUMULATE_STARTERS.function[rt];
        assert.ok(starter.includes('BEGIN LEARNER'));
        const composed = composeFunctionSource(rt, ACCUMULATE_USER_BODIES[rt]);
        const plan = generateHarness(ACCUMULATE_SPECS.function, rt, composed);
        assert.equal(plan.files[plan.sourceFile], composed);
        assert.notEqual(plan.entrypoint, plan.sourceFile, 'entrypoint is harness wrapper, sourceFile is learner submission');
        const wrapperText = Object.entries(plan.files)
            .filter(([name]) => name !== plan.sourceFile)
            .map(([, v]) => v)
            .join('\n');
        assert.ok(!plan.files[plan.sourceFile].includes('protocol'), 'submission file does not embed harness protocol wrapper');
        assert.ok(wrapperText.length > 0);
    }
});

test('TC-55 real generated harness on local-preview runtimes: 2 and 3 -> 5, fresh instance starts at 0', { timeout: 240000 }, () => {
    const { matrix, runtimesDetected } = runTc55LocalMatrix();
    assert.equal(matrix.length, 12, 'records full 3 mode x 4 runtime matrix');
    assert.equal(runtimesDetected.javascript.available, true, 'node must be available');
    assert.equal(runtimesDetected.python.available, true, 'python must be available');

    const executed = matrix.filter((r) => r.status === 'EXECUTED_LOCAL_PREVIEW');
    assert.ok(executed.length >= 6, 'at least node and python across 3 modes must execute');
    for (const rt of ['javascript', 'python']) {
        for (const r of executed.filter((x) => x.runtime === rt)) {
            assert.equal(r.exitCode, 0, `${r.mode}/${rt} exit code 0`);
            assert.equal(r.verdict, 'AC', `${r.mode}/${rt} verdict AC from package checker`);
            assert.equal(r.evidenceScope, 'local-preview');
        }
    }
    for (const r of executed) {
        assert.equal(r.verdict, 'AC', `executed ${r.mode}/${r.runtime} must pass AC (got ${r.verdict} ${r.reason} stderr=${r.stderr})`);
        if (r.mode === 'function') assert.equal(r.decoded.value, 5);
        if (r.mode === 'stdin_stdout') assert.equal(r.stdout.trim(), '5');
        if (r.mode === 'class_sequence') {
            assert.deepEqual(r.decoded.value, [null, 2, 5, 5], 'same instance accumulates 0+2=2 then +3=5 without reset');
            assert.ok(r.freshInstance && r.freshInstance.verdict === 'AC', 'fresh instance run must pass AC');
            assert.deepEqual(JSON.parse(r.freshInstance.resultRaw).value, [null, 0], 'new instance starts at 0 after previous instance reached 5');
        }
    }
});

test('TC-55 wrong learner body yields WA through real harness (preview runs learner code, not canned answer)', { timeout: 120000 }, () => {
    const wrongJs = executeHarnessLocal({
        spec: ACCUMULATE_SPECS.function,
        source: composeFunctionSource('javascript', 'return 4;'),
        runtime: 'javascript',
        input: [[2, 3]],
        expected: 5,
    });
    assert.equal(wrongJs.exitCode, 0);
    assert.equal(wrongJs.verdict, 'WA');
    const wrongPy = executeHarnessLocal({
        spec: ACCUMULATE_SPECS.function,
        source: composeFunctionSource('python', 'return 4'),
        runtime: 'python',
        input: [[2, 3]],
        expected: 5,
    });
    assert.equal(wrongPy.exitCode, 0);
    assert.equal(wrongPy.verdict, 'WA');
});

test('TC-55 validateAlgorithmSpec ContractError on bad identifiers/missing methods and starter manifest mismatch locks only pair', () => {
    assert.equal(validateAlgorithmSpec(ACCUMULATE_SPECS.function).mode, 'function');
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.function, invocation: { kind: 'function', functionName: 'class' } }), ContractError);
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.function, invocation: { kind: 'function', functionName: '1bad-name' } }), ContractError);
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.function, invocation: { kind: 'function', functionName: 'has space' } }), ContractError);
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.class_sequence, methods: [] }), ContractError);
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.class_sequence, methods: undefined }), ContractError);
    assert.throws(() => validateAlgorithmSpec({ ...ACCUMULATE_SPECS.function, returns: 'int128' }), ContractError);

    // Wrong function name in starter vs manifest entry point
    const wrongNameStarter = 'function computeSum(values) { return values[0]; } module.exports = { computeSum };';
    const nameCheck = checkStarterAgainstSpec(ACCUMULATE_SPECS.function, wrongNameStarter, 'javascript');
    assert.equal(nameCheck.ok, false);
    assert.ok(nameCheck.reasons.some((r) => r.includes('accumulate')));

    // Wrong arity
    const wrongArityStarter = 'function accumulate(a, b) { return a + b; } module.exports = { accumulate };';
    assert.equal(checkStarterAgainstSpec(ACCUMULATE_SPECS.function, wrongArityStarter, 'javascript').ok, false);

    // Missing class_sequence method in starter
    const missingMethodStarter = 'class Accumulator { constructor(){ this.v=0; } add(x){ this.v+=x; return this.v; } } module.exports = { Accumulator };';
    const mm = checkStarterAgainstSpec(ACCUMULATE_SPECS.class_sequence, missingMethodStarter, 'javascript');
    assert.equal(mm.ok, false);
    assert.ok(mm.reasons.includes('missing_method:getValue'));

    // Fallback locks exact pair while keeping statement readable
    const availability = runtimePairAvailability(ACCUMULATE_SPECS.function, wrongNameStarter, 'javascript');
    assert.equal(availability.allowSubmit, false);
    assert.equal(availability.allowRun, false);
    assert.equal(availability.problemReadable, true);
    assert.equal(availability.lockedPair.runtime, 'javascript');

    // Input/return type validation uses real package validators
    assert.throws(() => validateInput(ACCUMULATE_SPECS.function, ['not-an-array']), OutputError);
    assert.throws(() => validateTyped({ $int64: '9007199254740993x' }, 'int64'), OutputError);

    // Unsupported runtime outside RUNTIMES is rejected by generateHarness (no silent Java fallback)
    assert.deepEqual([...RUNTIMES], ['cpp', 'python', 'java', 'javascript']);
    assert.throws(() => generateHarness(ACCUMULATE_SPECS.stdin_stdout, 'c', 'int main(){return 0;}'), ContractError);
    assert.throws(() => generateHarness(ACCUMULATE_SPECS.stdin_stdout, 'rust', 'fn main(){}'), ContractError);
});

test('TC-55 codec preserves int64 9007199254740993 without rounding, float -0.0 sign, and duplicate-valued node IDs', { timeout: 240000 }, () => {
    const bigWire = { $int64: '9007199254740993' };
    assert.equal(decodeInt64(encodeInt64('9007199254740993')), 9007199254740993n);
    assert.deepEqual(validateTyped(bigWire, 'int64'), { $int64: '9007199254740993' });
    assert.equal(Number(bigWire.$int64) === 9007199254740992, true, 'Number conversion would round — proves BigInt necessity');

    const specInt64 = validateAlgorithmSpec({
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'plusOne' },
        parameters: [{ name: 'x', type: 'int64' }],
        returns: 'int64',
        comparison: { kind: 'exact' },
    });
    const plusOneSources = {
        javascript: 'function plusOne(x) { return x + 1n; } module.exports = { plusOne };',
        python: 'def plusOne(x):\n    return x + 1\n',
        cpp: 'long long plusOne(long long x) { return x + 1; }',
        java: 'public class Solution { public static long plusOne(long x) { return x + 1L; } }',
    };
    const matrix = runTc55LocalMatrix().runtimesDetected;
    for (const rt of ['javascript', 'python', 'cpp', 'java']) {
        if (!matrix[rt].available) continue;
        const r = executeHarnessLocal({ spec: specInt64, source: plusOneSources[rt], runtime: rt, input: [bigWire], expected: { $int64: '9007199254740994' }, runtimesDetected: matrix });
        assert.equal(r.verdict, 'AC', `int64 precision through real harness for ${rt}`);
        assert.equal(r.decoded.value.$int64, '9007199254740994');
        assert.equal(BigInt(r.decoded.value.$int64), 9007199254740994n, 'never rounded to ...992 or ...994 off by 1');
    }

    // Float -0.0: stringifyWire keeps literal -0.0 and round-trip via parseBoundedJSON keeps Object.is(x, -0)
    assert.equal(stringifyWire(-0), '-0.0');
    assert.equal(Object.is(parseBoundedJSON(stringifyWire(-0)), -0), true);
    const specNegZero = validateAlgorithmSpec({
        version: 1,
        mode: 'function',
        invocation: { kind: 'function', functionName: 'identityF' },
        parameters: [{ name: 'x', type: 'float64' }],
        returns: 'float64',
        comparison: { kind: 'numeric', absolute: 0, relative: 0, signedZero: 'distinct' },
    });
    assert.equal(stringifyWire(validateInput(specNegZero, [-0])), '[-0.0]');
    const negZeroSources = {
        javascript: 'function identityF(x) { return x; } module.exports = { identityF };',
        python: 'def identityF(x):\n    return x\n',
        cpp: 'double identityF(double x) { return x; }',
        java: 'public class Solution { public static double identityF(double x) { return x; } }',
    };
    for (const rt of ['javascript', 'python', 'cpp', 'java']) {
        if (!matrix[rt].available) continue;
        const r = executeHarnessLocal({ spec: specNegZero, source: negZeroSources[rt], runtime: rt, input: [-0], expected: -0, runtimesDetected: matrix });
        assert.equal(r.verdict, 'AC', `signedZero distinct AC for ${rt}`);
        assert.equal(Object.is(r.decoded.value, -0), true, `decoded keeps -0 sign for ${rt}`);
        const rWrong = executeHarnessLocal({ spec: specNegZero, source: negZeroSources[rt], runtime: rt, input: [-0], expected: 0, runtimesDetected: matrix });
        assert.equal(rWrong.verdict, 'WA', `signedZero distinct rejects +0 expectation for ${rt}`);
    }

    // Duplicate value nodes 7: reference/ID-aware helper distinguishes identities and child order
    const left7 = { val: 7, left: null, right: null };
    const right7 = { val: 7, left: null, right: null };
    const tree = { val: 1, left: left7, right: right7 };
    assert.notEqual(tree.left, tree.right);
    assert.equal(tree.left.val, tree.right.val);
    const enc = encodeGraphWithIds(tree);
    assert.equal(enc.nodes.length, 3);
    assert.notEqual(enc.nodes[1].id, enc.nodes[2].id);
    const dec = decodeGraphWithIds(enc);
    assert.notEqual(dec.left, dec.right, 'decoded nodes are two distinct object references');
    assert.equal(dec.left.val, 7);
    assert.equal(dec.right.val, 7);

    // Two nodes with equal value 7 AND distinct subtree shapes: swapping child positions changes encoding.
    const left7Branch = { val: 7, left: { val: 8, left: null, right: null }, right: null };
    const right7Branch = { val: 7, left: null, right: { val: 9, left: null, right: null } };
    const branched = { val: 1, left: left7Branch, right: right7Branch };
    const branchedSwapped = { val: 1, left: right7Branch, right: left7Branch };
    assert.notEqual(
        JSON.stringify(encodeGraphWithIds(branched)),
        JSON.stringify(encodeGraphWithIds(branchedSwapped)),
        'swapping order of two equal-valued root children with different subtrees changes ID encoding',
    );
    assert.notEqual(
        JSON.stringify(toWireBinaryTreeValues(branched)),
        JSON.stringify(toWireBinaryTreeValues(branchedSwapped)),
        'package value-array wire encoding also distinguishes non-isomorphic subtrees under swapped order',
    );
    // Two bare equal-valued leaves are structurally isomorphic: value wire is [1,7,7], while assignNodeIds still gives 2 distinct IDs.
    assert.equal(JSON.stringify(toWireBinaryTreeValues(tree)), '[1,7,7]', 'package value-array wire format compares values, helper IDs compare references');
    assert.deepEqual(validateTyped([1, 7, 7], { kind: 'binary_tree', items: 'int32' }), [1, 7, 7]);
    assert.deepEqual(validateTyped([7, 7], { kind: 'linked_list', items: 'int32' }), [7, 7]);
});

test('TC-55 draft keys scoped by domain, uid, levelId, revisionId and runtime using real level-view.mjs helpers', async () => {
    const prevLocation = globalThis.location;
    const prevWindow = globalThis.window;
    const prevNavigator = globalThis.navigator;
    let lv;
    try {
        globalThis.location = { pathname: '/', origin: 'http://localhost', href: 'http://localhost/', search: '', protocol: 'http:', hostname: 'localhost', port: '' };
        globalThis.window = globalThis;
        Object.defineProperty(globalThis, 'navigator', { value: { language: 'vi' }, configurable: true, writable: true });
        lv = await import('../../apps/web/src/features/game/level-view.mjs');
    } finally {
        if (prevLocation === undefined) delete globalThis.location; else globalThis.location = prevLocation;
        if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
        if (prevNavigator !== undefined) Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
    }

    const store = new Map();
    const storage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(String(k), String(v)); },
        removeItem: (k) => { store.delete(k); },
    };

    const baseScope = { session: { domainId: 'a', user: { id: 'user-A' } }, levelId: '1', revisionId: 'rev-1', runtimeId: 'javascript' };
    const jsKey = lv.gameCodeDraftKey(baseScope);
    assert.equal(typeof jsKey, 'string');
    assert.ok(lv.writeGameDraft(jsKey, 'let total = 5; // js', storage));

    // Switch runtime JS -> Python then back, and reverse order on a second level
    const pyKey = lv.gameCodeDraftKey({ ...baseScope, runtimeId: 'python' });
    assert.notEqual(jsKey, pyKey);
    assert.equal(lv.writeGameDraft(pyKey, 'total = 5  # python', storage), true);
    assert.equal(lv.readGameDraft(jsKey, storage), 'let total = 5; // js', 'JS draft not overwritten when editing Python');
    assert.equal(lv.readGameDraft(pyKey, storage), 'total = 5  # python');

    const pyKey2 = lv.gameCodeDraftKey({ ...baseScope, levelId: '2', runtimeId: 'python' });
    lv.writeGameDraft(pyKey2, 'py first', storage);
    const jsKey2 = lv.gameCodeDraftKey({ ...baseScope, levelId: '2', runtimeId: 'javascript' });
    lv.writeGameDraft(jsKey2, 'js second', storage);
    assert.equal(lv.readGameDraft(pyKey2, storage), 'py first');
    assert.equal(lv.readGameDraft(jsKey2, storage), 'js second');

    // Two accounts on same machine cannot read each other
    const keyA = lv.gameCodeDraftKey({ ...baseScope, session: { domainId: 'a', userId: 'user-A' } });
    const keyB = lv.gameCodeDraftKey({ ...baseScope, session: { domainId: 'a', userId: 'user-B' } });
    assert.notEqual(keyA, keyB);
    lv.writeGameDraft(keyA, 'only-A-secret-draft', storage);
    assert.equal(lv.readGameDraft(keyB, storage), null, 'user-B cannot read user-A draft');

    // Domain, levelId and revisionId all partition keys
    const domainBKey = lv.gameCodeDraftKey({ ...baseScope, session: { domainId: 'b', user: { id: 'user-A' } } });
    const level2Key = lv.gameCodeDraftKey({ ...baseScope, levelId: '2' });
    const rev2Key = lv.gameCodeDraftKey({ ...baseScope, revisionId: 'rev-2' });
    const allKeys = [jsKey, domainBKey, level2Key, rev2Key];
    assert.equal(new Set(allKeys).size, 4, 'domain, levelId, revisionId all produce distinct keys');

    // Guest -> signed-in user-B does NOT auto-import guest draft
    const guestKey = lv.gameCodeDraftKey({ session: { domainId: 'a' }, levelId: '3', revisionId: 'rev-1', runtimeId: 'javascript' });
    assert.ok(guestKey.includes('uid:guest'));
    lv.writeGameDraft(guestKey, 'guest local draft text', storage);
    const loginBKey = lv.gameCodeDraftKey({ session: { domainId: 'a', uid: 'user-B', user: { id: 'user-B' } }, levelId: '3', revisionId: 'rev-1', runtimeId: 'javascript' });
    assert.equal(lv.readGameDraft(loginBKey, storage), null, 'guest draft is not auto-copied into new account key');
    assert.equal(lv.readGameDraft(guestKey, storage), 'guest local draft text', 'guest key remains untouched under its own scope');

    // Fail-safe behavior of real buildGameDraftKey on HEAD:
    // - missing/blank levelId or runtimeId -> null key
    // - revisionId null/undefined -> non-null key with literal 'unknown' fallback (NOT silently colliding with real revision keys)
    assert.equal(lv.gameCodeDraftKey(null), null);
    assert.equal(lv.gameCodeDraftKey(), null);
    assert.equal(lv.gameCodeDraftKey({ ...baseScope, levelId: null }), null);
    assert.equal(lv.gameCodeDraftKey({ ...baseScope, levelId: '' }), null);
    assert.equal(lv.gameCodeDraftKey({ ...baseScope, runtimeId: '' }), null);
    assert.ok(lv.gameCodeDraftKey({ ...baseScope, revisionId: null }).includes(':revision:unknown:'), 'revisionId null falls back to literal unknown token segment');
    assert.equal(lv.gameCodeDraftKey({ ...baseScope, revisionId: undefined }), lv.gameCodeDraftKey({ ...baseScope, revisionId: 'unknown' }));

    // Actual field name read by buildGameDraftKey is `revisionId` (passing `revision` alone is ignored)
    const { revisionId: _omit, ...withoutRevisionId } = baseScope;
    assert.equal(
        lv.gameCodeDraftKey({ ...withoutRevisionId, revision: 'rev-99' }),
        lv.gameCodeDraftKey({ ...baseScope, revisionId: null }),
        'real code reads revisionId (documented field-name finding)',
    );
    assert.equal(
        lv.gameCodeDraftKey({ ...baseScope, revision: 'rev-99' }),
        lv.gameCodeDraftKey(baseScope),
        'when revisionId is present, extra revision field is ignored',
    );

    // Legacy unscoped keys in storage are never matched by scoped keys
    const legacyKey = 'codenavi:game:code:draft:1';
    storage.setItem(legacyKey, 'legacy-owner-unknown');
    assert.notEqual(jsKey, legacyKey);
    assert.equal(lv.readGameDraft(domainBKey, storage), null);
    assert.equal(lv.readGameDraft(rev2Key, storage), null);
    // Generic draft key prefix differs from code draft key prefix
    const genericDraftKey = lv.gameDraftKey({ session: { domainId: 'a', user: { id: 'user-A' } }, levelId: '1', revisionId: 'rev-1' });
    assert.notEqual(genericDraftKey, jsKey);
    assert.equal(lv.readGameDraft(genericDraftKey, storage), null);
});
