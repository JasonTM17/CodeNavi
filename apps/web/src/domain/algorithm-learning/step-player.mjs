/**
 * TC-54 — Pure step-algorithm reducer and segment-checkpoint player.
 * Browser-safe: deterministic (clock and reducer are injectable), no wall-clock
 * or random dependency, no DOM access, no score mutation during replay.
 */

export const DEFAULT_SEGMENT_SIZE = 16;
export const DEFAULT_STEP_LIMIT = 2000;
export const ALLOWED_SPEEDS = Object.freeze([0.5, 1, 2, 4]);
export const PUBLIC_TRACE_LABEL = 'Ví dụ minh họa';

function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}

/** Pure step reducer over read-only snapshots: stack, queue, array, pointer. */
export function reduceStepAction(state, action) {
    if (!action || typeof action.type !== 'string') throw new Error('Step action requires a type');
    const next = structuredClone(state);
    const stack = Array.isArray(next.stack) ? next.stack : (next.stack = []);
    const queue = Array.isArray(next.queue) ? next.queue : (next.queue = []);
    const before = structuredClone(next);
    let reason = action.reason || '';
    switch (action.type) {
        case 'push': {
            stack.push(action.value);
            next.top = stack[stack.length - 1];
            next.focus = stack.length - 1;
            reason = reason || `push ${action.value} vào ngăn xếp`;
            break;
        }
        case 'pop': {
            const value = stack.length ? stack[stack.length - 1] : undefined;
            if (stack.length) stack.pop();
            next.top = stack.length ? stack[stack.length - 1] : null;
            next.lastPopped = stack.length || value !== undefined ? value ?? null : null;
            next.poppedHistory = Array.isArray(next.poppedHistory) ? next.poppedHistory : [];
            next.poppedHistory.push(value === undefined ? null : value);
            next.focus = stack.length - 1;
            reason = reason || `pop lấy ${value} khỏi đỉnh ngăn xếp`;
            break;
        }
        case 'enqueue': {
            queue.push(action.value);
            next.queueHead = queue[0] ?? null;
            reason = reason || `enqueue ${action.value} vào hàng đợi`;
            break;
        }
        case 'dequeue': {
            const value = queue.length ? queue.shift() : null;
            next.lastDequeued = value ?? null;
            next.queueHead = queue[0] ?? null;
            reason = reason || `dequeue lấy ${value} khỏi đầu hàng đợi`;
            break;
        }
        case 'set_cell': {
            const arr = Array.isArray(next.array) ? next.array : (next.array = []);
            arr[action.index] = action.value;
            next.focus = action.index;
            reason = reason || `gán a[${action.index}] = ${action.value}`;
            break;
        }
        case 'move_pointer': {
            next.pointer = action.pointer;
            next.focus = action.pointer;
            reason = reason || `di chuyển con trỏ tới ${action.pointer}`;
            break;
        }
        default:
            throw new Error(`Unsupported step action type: ${action.type}`);
    }
    next.changedFrom = before;
    next.reason = reason;
    return next;
}

function normalizeTrace(trace, options) {
    const maxSteps = options.maxSteps ?? DEFAULT_STEP_LIMIT;
    const rawActions = Array.isArray(trace) ? trace : (Array.isArray(trace?.actions) ? trace.actions : []);
    const truncated = rawActions.length > maxSteps;
    const actions = structuredClone(rawActions.slice(0, maxSteps));
    const initialState = structuredClone(
        options.initialState ?? (Array.isArray(trace) ? null : trace?.initialState) ?? { stack: [], queue: [], top: null },
    );
    if (!Array.isArray(initialState.stack)) initialState.stack = [];
    if (initialState.top === undefined) initialState.top = initialState.stack.length ? initialState.stack[initialState.stack.length - 1] : null;
    const label = options.label ?? trace?.label ?? PUBLIC_TRACE_LABEL;
    return { initialState, actions, truncated, label };
}

export function createStepPlayer(trace, options = {}) {
    const reducer = options.reducer ?? reduceStepAction;
    const segmentSize = Number.isInteger(options.segmentSize) && options.segmentSize > 0
        ? options.segmentSize
        : DEFAULT_SEGMENT_SIZE;
    const baseIntervalMs = Number.isFinite(options.baseIntervalMs) && options.baseIntervalMs > 0
        ? options.baseIntervalMs
        : 500;
    const clock = typeof options.clock === 'function' ? options.clock : () => 0;
    const { initialState, actions, truncated, label } = normalizeTrace(trace, options);
    const stepCount = actions.length;

    // Only segment checkpoints are persisted (frozen). Every seek restores the
    // nearest checkpoint <= target and replays forward — never inverse ops.
    const checkpoints = new Map();
    checkpoints.set(0, deepFreeze(structuredClone(initialState)));
    let prevCheckpoint = 0;
    for (let k = segmentSize; k <= stepCount; k += segmentSize) {
        let state = structuredClone(checkpoints.get(prevCheckpoint));
        for (let i = prevCheckpoint; i < k; i++) state = reducer(state, actions[i]);
        checkpoints.set(k, deepFreeze(state));
        prevCheckpoint = k;
    }

    function computeStateAt(k) {
        if (k === 0) return structuredClone(checkpoints.get(0));
        const cp = Math.floor(k / segmentSize) * segmentSize;
        let state = structuredClone(checkpoints.get(cp));
        for (let i = cp; i < k; i++) state = reducer(state, actions[i]);
        return deepFreeze(state);
    }

    let cursor = 0;
    let speed = options.speed ?? 1;
    let reducedMotion = Boolean(options.reducedMotion);
    let playing = false;
    let disposed = false;
    let nextFrameAt = null;
    let restoreCount = 0;
    let replayedForwardSteps = 0;
    let lastRestore = null;
    const score = options.score ?? 0;

    function getState() {
        return computeStateAt(cursor);
    }

    function setCursor(target) {
        const nextCursor = Math.max(0, Math.min(stepCount, Math.trunc(target)));
        const cp = Math.floor(nextCursor / segmentSize) * segmentSize;
        lastRestore = { target: nextCursor, fromCheckpoint: cp, replayedSteps: nextCursor - cp };
        restoreCount += 1;
        replayedForwardSteps += nextCursor - cp;
        cursor = nextCursor;
        nextFrameAt = playing ? clock() + playbackIntervalMs() : null;
        return getState();
    }

    function playbackIntervalMs() {
        return reducedMotion ? 0 : baseIntervalMs / speed;
    }

    const player = {
        label,
        segmentSize,
        truncated,
        score,
        points: score,
        get length() { return stepCount; },
        get cursor() { return cursor; },
        get stepIndex() { return cursor; },
        get playing() { return playing; },
        get disposed() { return disposed; },
        get reducedMotion() { return reducedMotion; },
        get speed() { return speed; },
        get playbackIntervalMs() { return playbackIntervalMs(); },
        get nextFrameAt() { return nextFrameAt; },
        get lastRestore() { return lastRestore; },
        get stats() { return { restoreCount, replayedForwardSteps }; },
        get checkpointIndices() { return [...checkpoints.keys()].sort((a, b) => a - b); },
        getSnapshotAtCheckpoint(index) {
            return checkpoints.get(index) ?? null;
        },
        getStateAt(k) {
            if (!Number.isInteger(k) || k < 0 || k > stepCount) throw new RangeError(`Step ${k} out of range 0..${stepCount}`);
            return computeStateAt(k);
        },
        getState() {
            return getState();
        },
        seekTo(k) {
            playing = false;
            nextFrameAt = null;
            return setCursor(k);
        },
        seek(k) {
            return player.seekTo(k);
        },
        seekToEnd() {
            return setCursor(stepCount);
        },
        seekBack(steps = 1) {
            return setCursor(cursor - steps);
        },
        next() {
            if (disposed) return getState();
            return setCursor(cursor + 1);
        },
        prev() {
            if (disposed) return getState();
            return setCursor(cursor - 1);
        },
        setSpeed(value) {
            if (!Number.isFinite(value) || value <= 0) throw new RangeError('Speed must be a positive number');
            speed = value;
            nextFrameAt = playing ? clock() + playbackIntervalMs() : null;
            return player;
        },
        setReducedMotion(value) {
            reducedMotion = Boolean(value);
            nextFrameAt = playing ? clock() + playbackIntervalMs() : null;
            return player;
        },
        play() {
            if (disposed) return player;
            playing = true;
            nextFrameAt = clock() + playbackIntervalMs();
            return player;
        },
        pause() {
            playing = false;
            nextFrameAt = null;
            return player;
        },
        togglePlay() {
            return playing ? player.pause() : player.play();
        },
        /** Advance according to injected clock. No timers are created. */
        tick(nowMs = clock()) {
            if (!playing || disposed) return { advanced: 0, state: getState(), playing };
            let advanced = 0;
            if (reducedMotion) {
                if (cursor < stepCount) {
                    setCursor(stepCount);
                    advanced = stepCount;
                }
                playing = false;
                nextFrameAt = null;
            } else if (nowMs >= (nextFrameAt ?? clock())) {
                if (cursor < stepCount) {
                    setCursor(cursor + 1);
                    advanced = 1;
                }
                if (cursor < stepCount) nextFrameAt = nowMs + playbackIntervalMs();
                else { playing = false; nextFrameAt = null; }
            }
            return { advanced, state: getState(), playing };
        },
        /** Logical state sequence independent of animation speed / reducedMotion. */
        getLogicalTrace() {
            const states = [];
            for (let k = 0; k <= stepCount; k++) states.push(player.getStateAt(k));
            return states;
        },
        handleKey(key) {
            const command = mapPlayerKey(key);
            if (command === 'next') player.next();
            else if (command === 'prev') player.prev();
            else if (command === 'seek-start') player.seekTo(0);
            else if (command === 'seek-end') player.seekToEnd();
            else if (command === 'toggle-play') player.togglePlay();
            return command;
        },
        /** Clean up playback state when leaving the screen. */
        dispose() {
            playing = false;
            disposed = true;
            nextFrameAt = null;
        },
        stop() {
            player.dispose();
        },
    };
    return player;
}

/** Text/table view-model matching player.getStateAt(k) for every step k. */
export function tableRows(player) {
    const rows = [];
    for (let k = 0; k <= player.length; k++) {
        const state = player.getStateAt(k);
        rows.push({
            step: k,
            stack: structuredClone(state.stack || []),
            queue: structuredClone(state.queue || []),
            top: state.top ?? null,
            lastPopped: state.lastPopped ?? null,
            pointer: state.pointer ?? null,
            changedFrom: state.changedFrom ? structuredClone(state.changedFrom) : null,
            reason: state.reason || (k === 0 ? 'trạng thái khởi tạo' : ''),
            state: structuredClone(state),
        });
    }
    return rows;
}

export function mapPlayerKey(key) {
    switch (key) {
        case 'ArrowRight': return 'next';
        case 'ArrowLeft': return 'prev';
        case 'Home': return 'seek-start';
        case 'End': return 'seek-end';
        case ' ':
        case 'Space':
        case 'Spacebar':
            return 'toggle-play';
        default: return null;
    }
}

const FORBIDDEN_PUBLIC_KEYS = new Set([
    'referenceSolutions',
    'mutantSolutions',
    'testcases',
    'hidden',
    'hiddenTestcases',
    'hiddenWaves',
    'editorial',
]);

function sanitizePublic(value, depth = 0) {
    if (depth > 40) throw new Error('Trace nesting too deep');
    if (value === null || typeof value !== 'object') {
        return typeof value === 'bigint' ? { $int64: value.toString() } : value;
    }
    if (Array.isArray(value)) return value.map((v) => sanitizePublic(v, depth + 1));
    const out = {};
    for (const [key, child] of Object.entries(value)) {
        if (FORBIDDEN_PUBLIC_KEYS.has(key)) continue;
        if (child === undefined || typeof child === 'function') continue;
        out[key] = sanitizePublic(child, depth + 1);
    }
    return out;
}

/** Public JSON trace: round-trip stable and stripped of internal/hidden fields. */
export function exportPublicTrace(trace, options = {}) {
    const { initialState, actions, truncated, label } = normalizeTrace(trace, options);
    const reducer = options.reducer ?? reduceStepAction;
    let current = structuredClone(initialState);
    const steps = [];
    for (let i = 0; i < actions.length; i++) {
        const before = current;
        current = reducer(current, actions[i]);
        steps.push({
            index: i,
            action: sanitizePublic(actions[i]),
            before: sanitizePublic(before),
            state: sanitizePublic(current),
            reason: current.reason || '',
            changedFrom: sanitizePublic(before),
        });
    }
    return {
        formatVersion: 1,
        label: String(label || PUBLIC_TRACE_LABEL),
        labelKind: 'illustrative-example-not-user-code-debugger',
        truncated,
        initialState: sanitizePublic(initialState),
        steps,
        finalState: sanitizePublic(current),
    };
}
