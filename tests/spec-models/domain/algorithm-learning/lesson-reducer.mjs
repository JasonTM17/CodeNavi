/**
 * TC-53 — Pure deterministic lesson reducer for learners new to code.
 * Browser-safe: no node:* imports, no Date.now / Math.random, no DOM access.
 * Pedagogical card interactions never award game stars and never require a runtime.
 */

export const LESSON_VERSION = 1;
export const MAX_LESSON_ITEMS = 32;
export const MAX_LESSON_ACTIONS = 200;

export const LESSON_ACTION_TYPES = Object.freeze([
    'drag_symbol',
    'predict_sum',
    'open_next',
    'add_card',
    'add_n',
    'loop_start',
    'loop_step',
    'loop_end',
    'reorder_array',
    'input_n',
    'select_positions',
    'set_explanation',
    'retry_current_step',
    'syntax_error',
    'report_error',
]);

const ACTION_FORBIDDEN_KEYS = Object.freeze(['code', 'script', 'fn', 'eval', 'exec', 'run', 'sourceCode']);
const GUIDE_PROMPTS = Object.freeze({
    drag_symbol: 'Kéo thẻ n (số phần tử) ra khỏi vùng cộng để chỉ giá trị mảng mới vào ô tổng.',
    predict_sum: 'Dự đoán tổng sau lần cộng tiếp theo trước khi mở biến.',
    open_next: 'Mở biến tại chỉ số hiện tại để xem giá trị trước khi cộng.',
    add_card: 'Chọn thẻ giá trị a[i] đang mở để cộng vào ô tổng.',
    loop_step: 'Vòng lặp chỉ số i bắt đầu từ 0; chỉ cộng khi i còn nằm trong mảng.',
});

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function lessonValidationErrors(lesson) {
    const errors = [];
    if (!isPlainObject(lesson)) return ['lesson must be a plain object'];
    if (lesson.lessonVersion !== LESSON_VERSION) errors.push('lessonVersion must be 1');
    if (!Array.isArray(lesson.actions) || lesson.actions.length > MAX_LESSON_ACTIONS) {
        errors.push(`actions must be an array with at most ${MAX_LESSON_ACTIONS} steps`);
    } else {
        lesson.actions.forEach((action, index) => {
            if (!isPlainObject(action)) {
                errors.push(`action[${index}] must be a plain object`);
                return;
            }
            if (typeof action.type !== 'string' || !LESSON_ACTION_TYPES.includes(action.type)) {
                errors.push(`action[${index}] type is not in the finite allowlist`);
            }
            for (const key of ACTION_FORBIDDEN_KEYS) {
                if (key in action) errors.push(`action[${index}] carries forbidden executable key "${key}"`);
            }
            for (const value of Object.values(action)) {
                if (typeof value === 'function') errors.push(`action[${index}] carries a function value`);
            }
            if (Array.isArray(action.data) && action.data.length > MAX_LESSON_ITEMS) {
                errors.push(`action[${index}].data exceeds ${MAX_LESSON_ITEMS} items`);
            }
        });
    }
    if (lesson.data !== undefined) {
        if (!Array.isArray(lesson.data) || lesson.data.length > MAX_LESSON_ITEMS) {
            errors.push(`data must be an array with at most ${MAX_LESSON_ITEMS} items`);
        }
    }
    if (lesson.path !== undefined && !['guided', 'independent', 'new-to-code'].includes(lesson.path)) {
        errors.push('path must be guided, independent or new-to-code');
    }
    return errors;
}

/** Boolean validator: true iff lesson conforms to schema lessonVersion 1. */
export function validateLesson(lesson) {
    return lessonValidationErrors(lesson).length === 0;
}

function expectedNextTotal(state) {
    return state.sum + state.data[state.nextIndex];
}

function guideFor(state) {
    if (state.path !== 'guided') return null;
    if (!state.symbolInSumZone && state.nextIndex >= state.data.length) return 'Đã cộng đủ n giá trị; có thể kiểm tra lại tổng cuối.';
    if (state.symbolInSumZone) return GUIDE_PROMPTS.drag_symbol;
    if (state.pendingElement === null) return GUIDE_PROMPTS.predict_sum;
    return GUIDE_PROMPTS.add_card;
}

/** Pure initial state for a lesson. languageId may be null (new-to-code path). */
export function createLessonState(lesson, options = {}) {
    if (!validateLesson(lesson)) throw new Error(`Invalid lesson: ${lessonValidationErrors(lesson).join('; ')}`);
    const data = structuredClone(options.data ?? lesson.data ?? [0, -3, 8]);
    if (data.length > MAX_LESSON_ITEMS) throw new Error('lesson data exceeds 32 items');
    const path = options.path ?? options.pathMode ?? lesson.path ?? 'guided';
    if (!['guided', 'independent', 'new-to-code'].includes(path)) throw new Error(`Unsupported lesson path: ${path}`);
    const state = {
        lessonVersion: LESSON_VERSION,
        levelId: String(lesson.levelId ?? options.levelId ?? '1'),
        path,
        languageId: options.languageId ?? lesson.languageId ?? null,
        target: lesson.target ?? null,
        data,
        initialData: structuredClone(data),
        n: data.length,
        nZone: options.symbolInSumZone === false ? 'outside' : 'sum',
        symbolInSumZone: options.symbolInSumZone !== false,
        sum: 0,
        runningTotals: [],
        predictions: [],
        predictionChecks: [],
        nextIndex: 0,
        pendingElement: null,
        loopIndex: null,
        inLoop: false,
        accessedIndices: [],
        steps: [],
        selectedIndices: [],
        selectionValid: null,
        selectionError: null,
        firstWrongStep: null,
        hasError: false,
        pendingError: null,
        corrected: false,
        fallbackCard: null,
        fallbackReason: null,
        learnerExplanation: '',
        learnerExplanations: [],
        stars: options.stars ?? 0,
        completed: false,
    };
    return { ...state, guide: guideFor(state) };
}

function recordStep(state, action, extra) {
    const record = {
        index: state.steps.length,
        type: action.type,
        beforeSum: state.sum,
        afterSum: state.sum,
        loopIndex: state.loopIndex,
        dataBefore: structuredClone(state.data),
        dataAfter: structuredClone(state.data),
        correct: true,
        ...extra,
    };
    state.steps.push(record);
    return record;
}

function markWrong(state, action, detail) {
    const stepIndex = state.steps.length;
    if (state.firstWrongStep === null) state.firstWrongStep = stepIndex;
    state.hasError = true;
    state.pendingError = { stepIndex, arrayIndex: state.nextIndex, ...detail };
    const record = recordStep(state, action, {
        correct: false,
        wrongKind: detail.kind ?? 'value',
        indexInArray: detail.arrayIndex ?? state.nextIndex,
        addedValue: detail.actualAdded,
        expectedValue: detail.expectedAdded,
        sumBefore: detail.sumBefore,
        sumAfter: detail.sumAfter,
        afterSum: detail.sumAfter,
        reason: detail.reason,
    });
    return record;
}

/** Pure reducer: never mutates `state`; identical action sequence -> deepEqual states. */
export function reduceLesson(state, action) {
    if (!isPlainObject(state) || state.lessonVersion !== LESSON_VERSION) throw new Error('Invalid lesson state');
    if (!isPlainObject(action) || !LESSON_ACTION_TYPES.includes(action.type)) {
        throw new Error('Action type is not in lesson allowlist');
    }
    const next = structuredClone(state);
    const starsBefore = next.stars;

    if (action.kind === 'syntax' || action.type === 'syntax_error') {
        next.fallbackCard = {
            cardId: 'sum-manipulation-card',
            kind: 'card',
            prompt: 'Thao tác bằng thẻ trên cùng dữ liệu mảng thay vì nhập cú pháp.',
            data: structuredClone(state.data),
            values: structuredClone(state.data),
        };
        next.fallbackReason = 'syntax';
        next.steps.push({
            index: next.steps.length,
            type: action.type,
            kind: 'syntax',
            correct: false,
            afterSum: next.sum,
            dataAfter: structuredClone(next.data),
        });
        if (next.firstWrongStep === null) next.firstWrongStep = next.steps.length - 1;
        next.guide = guideFor(next);
        next.stars = starsBefore;
        return next;
    }

    switch (action.type) {
        case 'drag_symbol': {
            if (action.symbol === 'n' || action.symbol === undefined) {
                next.nZone = action.to === 'sum' ? 'sum' : 'outside';
                next.symbolInSumZone = next.nZone === 'sum';
            }
            recordStep(next, action, { symbol: 'n', nZone: next.nZone, afterSum: next.sum });
            break;
        }
        case 'predict_sum': {
            const value = Number(action.value);
            const expected = expectedNextTotal(next);
            const correct = value === expected;
            next.predictions.push(value);
            next.predictionChecks.push({ value, expected, correct, stepIndex: next.nextIndex });
            recordStep(next, action, {
                predicted: value,
                expected,
                correct,
                afterSum: next.sum,
            });
            if (!correct && next.firstWrongStep === null) {
                next.firstWrongStep = next.steps.length - 1;
                next.hasError = true;
            }
            if (!correct) next.pendingError = { kind: 'prediction', predicted: value, expected };
            break;
        }
        case 'open_next': {
            if (next.nextIndex < next.data.length) {
                next.pendingElement = next.data[next.nextIndex];
            } else {
                next.pendingElement = null;
                next.completed = next.runningTotals.length === next.data.length && !next.hasError;
            }
            recordStep(next, action, { openedIndex: next.nextIndex, openedValue: next.pendingElement, afterSum: next.sum });
            break;
        }
        case 'loop_start': {
            next.inLoop = true;
            next.loopIndex = 0;
            next.nextIndex = 0;
            recordStep(next, action, { loopIndex: next.loopIndex, afterSum: next.sum });
            break;
        }
        case 'loop_end': {
            next.inLoop = false;
            next.loopIndex = null;
            recordStep(next, action, { afterSum: next.sum });
            break;
        }
        case 'add_n': {
            const sumBefore = next.sum;
            const added = next.n;
            next.sum = sumBefore + added;
            next.runningTotals.push(next.sum);
            markWrong(next, action, {
                kind: 'n_instead_of_element',
                actualAdded: added,
                expectedAdded: next.data[next.nextIndex],
                sumBefore,
                sumAfter: next.sum,
                reason: 'Đã cộng nhầm số phần tử n vào tổng thay vì giá trị phần tử mảng.',
            });
            next.pendingError.sumAfter = next.sum;
            next.steps[next.steps.length - 1].sumAfter = next.sum;
            next.nextIndex += 1;
            if (next.inLoop && next.loopIndex !== null) next.loopIndex = Math.min(next.loopIndex + 1, next.data.length - 1);
            break;
        }
        case 'add_card':
        case 'loop_step': {
            if (action.source === 'n' || action.symbol === 'n') {
                return reduceLesson(next, { ...action, type: 'add_n' });
            }
            if (next.inLoop || action.type === 'loop_step') {
                next.inLoop = true;
                if (next.loopIndex === null) next.loopIndex = 0;
            }
            const i = action.index ?? (next.inLoop ? next.loopIndex : next.nextIndex);
            if (!Number.isInteger(i) || i < 0 || i >= next.data.length) {
                next.pendingError = { kind: 'index_out_of_bounds', index: i };
                next.hasError = true;
                if (next.firstWrongStep === null) next.firstWrongStep = next.steps.length;
                recordStep(next, action, { correct: false, wrongKind: 'index_out_of_bounds', index: i, afterSum: next.sum });
                break;
            }
            const sumBefore = next.sum;
            const value = next.data[i];
            next.accessedIndices.push(i);
            next.sum = sumBefore + value;
            next.runningTotals.push(next.sum);
            const correct = i === next.nextIndex;
            const record = recordStep(next, action, {
                indexInArray: i,
                addedValue: value,
                beforeSum: sumBefore,
                sumBefore,
                sumAfter: next.sum,
                afterSum: next.sum,
                loopIndex: next.loopIndex,
                correct,
            });
            if (!correct && next.firstWrongStep === null) {
                next.firstWrongStep = record.index;
                next.hasError = true;
            }
            next.nextIndex = Math.max(next.nextIndex, i + 1);
            next.pendingElement = null;
            if (next.inLoop) {
                next.loopIndex = next.nextIndex < next.data.length ? next.nextIndex : next.loopIndex;
            }
            if (next.nextIndex >= next.data.length) {
                next.completed = !next.hasError && next.runningTotals[next.runningTotals.length - 1] === next.data.reduce((a, b) => a + b, 0);
            }
            break;
        }
        case 'reorder_array': {
            const arr = Array.isArray(action.data) ? action.data : action.order?.map((idx) => next.initialData[idx]);
            if (!Array.isArray(arr) || arr.length !== next.data.length || arr.length > MAX_LESSON_ITEMS) {
                throw new Error('reorder_array must be a permutation of the same lesson array');
            }
            next.data = structuredClone(arr);
            next.n = next.data.length;
            next.sum = 0;
            next.runningTotals = [];
            next.nextIndex = 0;
            next.pendingElement = null;
            next.loopIndex = next.inLoop ? 0 : null;
            next.accessedIndices = [];
            next.completed = false;
            recordStep(next, action, { reordered: true, afterSum: next.sum });
            break;
        }
        case 'input_n': {
            const count = Number(action.n);
            if (!Number.isInteger(count) || count < 0 || count > MAX_LESSON_ITEMS) throw new Error('n out of bounds');
            next.data = structuredClone(Array.isArray(action.data) ? action.data : next.data.slice(0, count));
            if (next.data.length !== count) next.data = Array.from({ length: count }, (_, i) => next.data[i] ?? 0);
            next.n = count;
            next.sum = 0;
            next.runningTotals = [];
            next.nextIndex = 0;
            next.pendingElement = null;
            next.loopIndex = next.inLoop ? 0 : null;
            next.accessedIndices = [];
            next.hasError = false;
            next.pendingError = null;
            next.firstWrongStep = null;
            next.completed = false;
            recordStep(next, action, { inputN: count, afterSum: next.sum });
            break;
        }
        case 'select_positions': {
            const a = action.indexA;
            const b = action.indexB;
            const len = next.data.length;
            let error = null;
            if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= len || b >= len) {
                error = 'index_out_of_bounds';
            } else if (a === b) {
                error = 'same_position';
            }
            const validPairSum = !error && (next.target === null || next.data[a] + next.data[b] === next.target);
            next.selectionValid = !error && validPairSum;
            next.selectionError = next.selectionValid ? null : (error || 'pair_sum_mismatch');
            next.selectedIndices = next.selectionValid ? [a, b].sort((x, y) => x - y) : [];
            recordStep(next, action, {
                correct: next.selectionValid,
                indexA: a,
                indexB: b,
                afterSum: next.sum,
            });
            if (!next.selectionValid) {
                if (next.firstWrongStep === null) next.firstWrongStep = next.steps.length - 1;
                next.pendingError = { kind: next.selectionError, indexA: a, indexB: b };
            }
            break;
        }
        case 'set_explanation': {
            const text = String(action.text ?? '');
            next.learnerExplanation = text;
            next.learnerExplanations.push({ step: next.steps.length, text });
            recordStep(next, action, { explanationSaved: true, afterSum: next.sum });
            break;
        }
        case 'retry_current_step': {
            const wrongAt = next.firstWrongStep;
            if (next.pendingError && (next.pendingError.kind === 'n_instead_of_element' || next.pendingError.kind === 'value')) {
                const targetIndex = next.pendingError.stepIndex;
                const stepRecord = next.steps.find((s) => s.index === targetIndex && s.addedValue !== undefined);
                const idx = stepRecord?.indexInArray ?? targetIndex;
                if (stepRecord && idx >= 0 && idx < next.data.length) {
                    const oldAdded = stepRecord.addedValue;
                    const delta = next.data[idx] - oldAdded;
                    stepRecord.addedValue = next.data[idx];
                    stepRecord.correct = true;
                    let acc = 0;
                    next.runningTotals = [];
                    const sumBeforeRetry = next.sum;
                    for (const s of next.steps) {
                        if ((s.type === 'add_card' || s.type === 'loop_step' || s.type === 'add_n') && s.addedValue !== undefined) {
                            acc += s.addedValue;
                            next.runningTotals.push(acc);
                        }
                    }
                    next.sum = acc;
                    next.pendingError = null;
                    next.hasError = false;
                    next.corrected = true;
                    next.retryDelta = delta;
                    recordStep(next, { type: action.type }, { correctedFrom: oldAdded, beforeSum: sumBeforeRetry, afterSum: next.sum });
                }
            } else {
                next.pendingError = null;
                next.hasError = false;
                recordStep(next, action, { afterSum: next.sum });
            }
            break;
        }
        case 'report_error': {
            if (next.firstWrongStep === null) next.firstWrongStep = next.steps.length;
            next.hasError = true;
            next.pendingError = { kind: action.errorKind ?? 'reported' };
            recordStep(next, action, { correct: false, afterSum: next.sum });
            break;
        }
        default:
            throw new Error(`Unhandled lesson action: ${action.type}`);
    }

    next.guide = guideFor(next);
    next.stars = starsBefore;
    return next;
}

export function runLessonSequence(lesson, actions, options = {}) {
    let state = createLessonState(lesson, options);
    for (const action of actions) state = reduceLesson(state, action);
    return state;
}

/**
 * TC-53 card-learning lesson for level 1 (warehouse totals / sum).
 * Uses 3 elements [0, -3, 8], n = 3 kept outside the summation zone.
 */
export function createSumLesson({ data = [0, -3, 8], path = 'guided', languageId = null, levelId = '1' } = {}) {
    return {
        lessonVersion: LESSON_VERSION,
        levelId: String(levelId),
        title: 'Tổng kiện hàng: phân biệt số phần tử n và giá trị mảng',
        path,
        languageId,
        data: structuredClone(data),
        actions: [
            { type: 'drag_symbol', symbol: 'n', to: 'outside' },
            { type: 'predict_sum', value: 0 },
            { type: 'add_card' },
            { type: 'predict_sum', value: -3 },
            { type: 'add_card' },
            { type: 'predict_sum', value: 5 },
            { type: 'add_card' },
        ],
        cards: [
            { id: 'card-n', kind: 'count', label: 'n' },
            { id: 'card-a0', kind: 'element', label: 'a[0]' },
            { id: 'card-a1', kind: 'element', label: 'a[1]' },
            { id: 'card-a2', kind: 'element', label: 'a[2]' },
        ],
    };
}

/**
 * TC-53 level 5 position-vs-value lesson (linked to real 05-pair-indices).
 * Same reducer handles position selection via `select_positions`.
 */
export function createPositionLesson({ data = [3, 3], target = 6, levelId = '5' } = {}) {
    return {
        lessonVersion: LESSON_VERSION,
        levelId: String(levelId),
        target,
        title: 'Cặp vị trí khác nhau có cùng giá trị',
        data: structuredClone(data),
        actions: [
            { type: 'select_positions', indexA: 0, indexB: 0 },
            { type: 'select_positions', indexA: 0, indexB: 1 },
        ],
        cards: data.map((v, i) => ({ id: `pos-${i}`, kind: 'position', label: `vị trí ${i}`, value: v })),
    };
}

const BUNDLE_ACTION_KEYS = Object.freeze(['type', 'symbol', 'to', 'card', 'label', 'prompt', 'index', 'value', 'indexA', 'indexB', 'target']);
const BUNDLE_CARD_KEYS = Object.freeze(['id', 'kind', 'label', 'text', 'value']);

/**
 * Public-only bundle builder: explicit allowlist, never copies problem.testcases,
 * referenceSolutions, mutantSolutions, editorial or hiddenWaves.
 */
export function buildPublicLessonBundle(problem, lesson) {
    if (!validateLesson(lesson)) throw new Error('Cannot build bundle from an invalid lesson');
    const statement = problem?.statement && typeof problem.statement === 'object'
        ? { vi: String(problem.statement.vi ?? ''), en: String(problem.statement.en ?? '') }
        : { vi: String(problem?.statement ?? ''), en: '' };
    const samples = (Array.isArray(problem?.samples) ? problem.samples : []).map((sample) => ({
        input: structuredClone(sample.input),
        expected: structuredClone(sample.expected),
    }));
    const actions = lesson.actions.map((action) => {
        const clean = {};
        for (const key of BUNDLE_ACTION_KEYS) {
            if (action[key] !== undefined && typeof action[key] !== 'function') {
                clean[key] = structuredClone(action[key]);
            }
        }
        return clean;
    });
    const cards = (Array.isArray(lesson.cards) ? lesson.cards : []).map((card) => {
        const clean = {};
        for (const key of BUNDLE_CARD_KEYS) {
            if (card[key] !== undefined) clean[key] = card[key];
        }
        return clean;
    });
    return {
        bundleVersion: 1,
        lessonVersion: LESSON_VERSION,
        levelId: String(lesson.levelId ?? ''),
        title: String(lesson.title ?? problem?.title ?? ''),
        mode: problem?.mode ?? null,
        path: lesson.path ?? 'guided',
        data: structuredClone(lesson.data ?? []),
        statement,
        samples,
        actions,
        cards,
    };
}
