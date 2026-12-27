/**
 * Phase 54 item 1 — Read-only trace state for array, pointer, stack, tree, queue.
 *
 * Pure browser-safe ESM domain module: zero imports, no DOM access, no fetch, no
 * Date.now / Math.random. Model is `initialState + actions[]` with immutable
 * deep-frozen snapshots, segment checkpoints every 16 steps (restore nearest
 * checkpoint <= k then replay forward), structured trace entries recording
 * `op`/`operation`, `beforeIndices`, `afterIndices`, `before`/`after` snapshots,
 * affected slot values and Vietnamese `reason`. Every view model carries
 * `illustrationLabel: 'Ví dụ minh họa'` — an illustrative example, NEVER a
 * debugger of the learner's real code.
 */

export const TRACE_STRUCTURE_KINDS = Object.freeze(['array', 'pointer', 'stack', 'tree', 'queue']);
export const KIND_LABELS_VI = Object.freeze({
    array: 'Mảng',
    pointer: 'Con trỏ',
    stack: 'Ngăn xếp',
    tree: 'Cây',
    queue: 'Hàng đợi',
});
export const ILLUSTRATION_LABEL = 'Ví dụ minh họa';
export const TRACE_SCOPE = 'illustrative-example-not-learner-code-debugger';
export const DEFAULT_SEGMENT_SIZE = 16;
export const DEFAULT_MAX_STEPS = 2000;
export const DEFAULT_BASE_INTERVAL_MS = 500;
export const ALLOWED_TRACE_SPEEDS = Object.freeze([0.5, 1, 2, 4]);

/** Recursively Object.freeze an object graph (handles shared references safely). */
export function deepFreezeTrace(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
        deepFreezeTrace(value[key], seen);
    }
    return Object.freeze(value);
}

export function isDeepFrozen(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object') return true;
    if (seen.has(value)) return true;
    seen.add(value);
    if (!Object.isFrozen(value)) return false;
    return Reflect.ownKeys(value).every((key) => isDeepFrozen(value[key], seen));
}

function clone(value) {
    return structuredClone(value);
}

function assertKind(kind) {
    if (!TRACE_STRUCTURE_KINDS.includes(kind)) {
        throw new Error(`Unsupported trace structure kind: ${kind}; expected one of ${TRACE_STRUCTURE_KINDS.join(', ')}`);
    }
}

function assertArrayIndex(index, length, label = 'index') {
    if (!Number.isInteger(index) || index < 0 || index >= length) {
        throw new RangeError(`${label} ${index} out of bounds for length ${length}`);
    }
}

function fmtValue(value) {
    if (value === null || value === undefined) return 'null';
    return typeof value === 'string' ? value : JSON.stringify(value);
}

function fmtPointerPosition(pos) {
    if (pos === null || pos === undefined) return 'null';
    if (pos === 'end') return "'end' (sau phần tử cuối)";
    return `chỉ số ${pos}`;
}

function isValidPointerPosition(pos, length) {
    return pos === null || pos === 'end' || (Number.isInteger(pos) && pos >= 0 && pos < length);
}

function normalizeActionOp(action) {
    if (!action || typeof action !== 'object') throw new Error('Trace action must be an object');
    const raw = action.op ?? action.operation ?? action.type;
    if (typeof raw !== 'string' || !raw) throw new Error('Trace action requires string op/operation/type');
    const aliases = {
        set_cell: 'assign',
        set: 'assign',
        move_pointer: 'movePointer',
        visit_node: 'visit',
        insert_child: 'insertNode',
    };
    return aliases[raw] ?? raw;
}

function chooseReason(action, fallback) {
    return typeof action.reason === 'string' && action.reason.trim().length > 0 ? action.reason.trim() : fallback;
}

/**
 * Build a deep-frozen normalized initial state for one of the 5 structure kinds.
 * Initial inputs are never mutated.
 */
export function createTraceStructureState(kind, input = {}) {
    assertKind(kind);
    const src = input && typeof input === 'object' ? input : {};
    const baseReason = src.reason ?? '';

    if (kind === 'array') {
        const values = clone(Array.isArray(src.values) ? src.values : (Array.isArray(src.array) ? src.array : []));
        const activeIndices = Array.isArray(src.activeIndices)
            ? clone(src.activeIndices)
            : (Number.isInteger(src.focus) ? [src.focus] : []);
        return deepFreezeTrace({
            kind,
            values,
            activeIndices,
            focus: activeIndices.length ? activeIndices[activeIndices.length - 1] : null,
            lastComparison: src.lastComparison ? clone(src.lastComparison) : null,
            lastOperation: null,
            reason: baseReason || `Khởi tạo mảng gồm ${values.length} ô chỉ đọc để bắt đầu minh họa.`,
        });
    }

    if (kind === 'pointer') {
        const values = clone(Array.isArray(src.values) ? src.values : (Array.isArray(src.array) ? src.array : [10, 20, 30, 40]));
        const rawPointers = src.pointers && typeof src.pointers === 'object' ? src.pointers : { p: 0 };
        const pointers = {};
        for (const [name, pos] of Object.entries(rawPointers)) {
            if (!isValidPointerPosition(pos, values.length)) {
                throw new RangeError(`Invalid pointer position for ${name}: ${String(pos)}`);
            }
            pointers[name] = pos;
        }
        const activePointer = src.activePointer ?? Object.keys(pointers)[0] ?? null;
        const activePos = activePointer !== null ? pointers[activePointer] : null;
        const activeIndices = Number.isInteger(activePos) ? [activePos] : [];
        return deepFreezeTrace({
            kind,
            values,
            pointers,
            activePointer,
            activeIndices,
            lastRead: null,
            lastOperation: null,
            reason: baseReason || `Khởi tạo ${Object.keys(pointers).length} biến con trỏ trỏ vào vị trí xác định hoặc null/'end'.`,
        });
    }

    if (kind === 'stack') {
        const stack = clone(Array.isArray(src.stack) ? src.stack : (Array.isArray(src.values) ? src.values : []));
        const topIndex = stack.length ? stack.length - 1 : null;
        return deepFreezeTrace({
            kind,
            stack,
            topIndex,
            lastPopped: src.lastPopped ?? null,
            lastOperation: null,
            reason: baseReason || (topIndex === null
                ? 'Khởi tạo ngăn xếp rỗng: chỉ số đỉnh topIndex là null.'
                : `Khởi tạo ngăn xếp có đỉnh tại chỉ số ${topIndex} (chỉ số 0 là đáy).`),
        });
    }

    if (kind === 'queue') {
        const items = clone(Array.isArray(src.items) ? src.items : (Array.isArray(src.queue) ? src.queue : []));
        const headIndex = Number.isInteger(src.headIndex) ? src.headIndex : 0;
        const tailIndex = Number.isInteger(src.tailIndex) ? src.tailIndex : headIndex + items.length;
        if (tailIndex - headIndex !== items.length) {
            throw new RangeError(`Queue logical index invariant broken: tailIndex (${tailIndex}) - headIndex (${headIndex}) !== items.length (${items.length})`);
        }
        return deepFreezeTrace({
            kind,
            items,
            headIndex,
            tailIndex,
            lastDequeued: src.lastDequeued ?? null,
            lastOperation: null,
            reason: baseReason || `Khởi tạo hàng đợi: headIndex = ${headIndex}, tailIndex = ${tailIndex}, số phần tử logic = ${items.length}.`,
        });
    }

    // tree
    const rawNodes = src.nodes ?? {};
    const nodes = {};
    if (Array.isArray(rawNodes)) {
        for (const n of rawNodes) nodes[n.nodeId] = clone(n);
    } else {
        for (const [id, n] of Object.entries(rawNodes)) {
            nodes[id] = { nodeId: n.nodeId ?? id, value: n.value, children: clone(n.children ?? []), parent: n.parent ?? null };
        }
    }
    for (const n of Object.values(nodes)) {
        n.nodeId = String(n.nodeId);
        n.children = Array.isArray(n.children) ? clone(n.children).map(String) : [];
        n.parent = n.parent ?? null;
        for (const childId of n.children) {
            if (!Object.prototype.hasOwnProperty.call(nodes, childId)) {
                throw new Error(`Tree node ${n.nodeId} references missing child nodeId ${childId}`);
            }
        }
    }
    const rootId = src.rootId ?? Object.values(nodes).find((n) => n.parent === null)?.nodeId ?? null;
    if (rootId !== null && !Object.prototype.hasOwnProperty.call(nodes, rootId)) {
        throw new Error(`Tree rootId ${rootId} is missing from nodes`);
    }
    const visitedNodeIds = Array.isArray(src.visitedNodeIds) ? [...new Set(src.visitedNodeIds.map(String))] : [];
    const activeNodeIds = Array.isArray(src.activeNodeIds)
        ? clone(src.activeNodeIds).map(String)
        : (rootId !== null ? [rootId] : []);
    const currentNodeId = src.currentNodeId ?? rootId;
    return deepFreezeTrace({
        kind,
        rootId,
        nodes,
        visitedNodeIds,
        activeNodeIds,
        currentNodeId,
        lastOperation: null,
        reason: baseReason || `Khởi tạo cây ${Object.keys(nodes).length} nút với rootId = ${fmtValue(rootId)} và liên kết nút ổn định theo nodeId.`,
    });
}

/**
 * Pure reducer: never mutates `state` or `action`, returns a brand-new deep-frozen
 * state carrying `lastOperation` metadata (op, operation, beforeIndices,
 * afterIndices, beforeValue, afterValue, reason). Snapshots contain no back-pointer
 * chains so nesting stays bounded.
 */
export function reduceTraceStructure(state, action) {
    if (!state || typeof state !== 'object' || !state.kind) throw new Error('reduceTraceStructure requires a state with kind');
    const kind = state.kind;
    assertKind(kind);
    const op = normalizeActionOp(action);
    const next = clone(state);
    let beforeIndices = [];
    let afterIndices = [];
    let beforeValue = null;
    let afterValue = null;
    let reason = '';

    if (kind === 'array') {
        const values = next.values;
        if (op === 'assign') {
            const index = action.index ?? action.i;
            assertArrayIndex(index, values.length, 'array index');
            beforeValue = values[index];
            values[index] = clone(action.value);
            afterValue = values[index];
            beforeIndices = [index];
            afterIndices = [index];
            next.activeIndices = [index];
            next.focus = index;
            reason = chooseReason(action, `Gán a[${index}] từ ${fmtValue(beforeValue)} sang ${fmtValue(afterValue)} để cập nhật đúng ô chỉ số ${index} theo yêu cầu thao tác.`);
        } else if (op === 'swap') {
            const i = action.i ?? action.indexA;
            const j = action.j ?? action.indexB;
            assertArrayIndex(i, values.length, 'array index i');
            assertArrayIndex(j, values.length, 'array index j');
            beforeValue = [values[i], values[j]];
            const tmp = values[i];
            values[i] = values[j];
            values[j] = tmp;
            afterValue = [values[i], values[j]];
            // beforeIndices/afterIndices are the two positions participating in the swap (i, j);
            // beforeValue/afterValue record [a[i], a[j]] before and after exchanging contents.
            beforeIndices = [i, j];
            afterIndices = [i, j];
            next.activeIndices = [i, j];
            next.focus = i;
            reason = chooseReason(action, `Hoán đổi nội dung a[${i}] và a[${j}] (${fmtValue(beforeValue[0])} ↔ ${fmtValue(beforeValue[1])}) để sắp xếp lại thứ tự phần tử; hai chỉ số vị trí giữ nguyên.`);
        } else if (op === 'compare') {
            const i = action.i ?? action.indexA ?? 0;
            const j = action.j ?? action.indexB ?? i;
            assertArrayIndex(i, values.length, 'array index i');
            assertArrayIndex(j, values.length, 'array index j');
            beforeValue = [values[i], values[j]];
            afterValue = [values[i], values[j]];
            beforeIndices = [i, j];
            afterIndices = [i, j];
            next.activeIndices = [i, j];
            next.focus = i;
            next.lastComparison = { i, j, equal: values[i] === values[j], leftLess: values[i] < values[j] };
            const verdict = values[i] < values[j] ? 'nhỏ hơn' : values[i] === values[j] ? 'bằng' : 'lớn hơn';
            reason = chooseReason(action, `So sánh a[${i}]=${fmtValue(values[i])} ${verdict} a[${j}]=${fmtValue(values[j])} để quyết định hướng duyệt; thao tác chỉ đọc nên giá trị hai ô không đổi.`);
        } else {
            throw new Error(`Unsupported array op: ${op}`);
        }
    } else if (kind === 'pointer') {
        const values = next.values;
        if (op === 'movePointer') {
            const name = String(action.name ?? (typeof action.pointer === 'string' ? action.pointer : null) ?? state.activePointer ?? 'p');
            const to = action.to !== undefined ? action.to : action.target;
            if (!isValidPointerPosition(to, values.length)) {
                throw new RangeError(`Invalid target pointer position: ${String(to)} (use 0..${values.length - 1}, 'end' or null)`);
            }
            const oldPos = Object.prototype.hasOwnProperty.call(next.pointers, name) ? next.pointers[name] : null;
            beforeIndices = [{ pointer: name, index: oldPos }];
            afterIndices = [{ pointer: name, index: to }];
            beforeValue = oldPos !== null && oldPos !== 'end' ? values[oldPos] : null;
            afterValue = to !== null && to !== 'end' ? values[to] : null;
            next.pointers[name] = to;
            next.activePointer = name;
            next.activeIndices = Number.isInteger(to) ? [to] : [];
            reason = chooseReason(action, `Di chuyển biến con trỏ ${name} từ ${fmtPointerPosition(oldPos)} sang ${fmtPointerPosition(to)}${to === null ? ' để biểu thị con trỏ rỗng (NULL)' : to === 'end' ? ' để biểu thị đã vượt qua phần tử cuối (biên dừng duyệt)' : ` để tham chiếu phần tử a[${to}]=${fmtValue(afterValue)}`}.`);
        } else if (op === 'dereference') {
            const name = String(action.name ?? (typeof action.pointer === 'string' ? action.pointer : null) ?? state.activePointer ?? 'p');
            if (!Object.prototype.hasOwnProperty.call(next.pointers, name)) {
                throw new Error(`Pointer variable ${name} does not exist`);
            }
            const pos = next.pointers[name];
            if (pos === null || pos === 'end') {
                throw new Error(`Cannot dereference pointer ${name} at ${pos === null ? 'null' : "'end'"} position`);
            }
            beforeIndices = [{ pointer: name, index: pos }];
            afterIndices = [{ pointer: name, index: pos }];
            beforeValue = values[pos];
            afterValue = values[pos];
            next.lastRead = { pointer: name, index: pos, value: values[pos] };
            next.activePointer = name;
            next.activeIndices = [pos];
            reason = chooseReason(action, `Đọc giá trị ${fmtValue(values[pos])} qua con trỏ ${name} tại chỉ số ${pos}; con trỏ không đổi vị trí sau khi đọc.`);
        } else {
            throw new Error(`Unsupported pointer op: ${op}`);
        }
    } else if (kind === 'stack') {
        const stack = next.stack;
        if (op === 'push') {
            const slot = stack.length;
            beforeValue = slot > 0 ? stack[slot - 1] : null;
            stack.push(clone(action.value));
            beforeIndices = [slot];
            afterIndices = [slot];
            next.topIndex = slot;
            afterValue = action.value;
            reason = chooseReason(action, `Đẩy ${fmtValue(action.value)} vào đỉnh ngăn xếp tại chỉ số ${slot} (vị trí chèn trước và ô đỉnh sau trùng chỉ số ${slot}); theo LIFO phần tử mới sẽ được lấy ra đầu tiên.`);
        } else if (op === 'pop') {
            if (stack.length === 0) throw new Error('Stack underflow: cannot pop from an empty stack');
            const slot = stack.length - 1;
            const removed = stack.pop();
            const newTop = next.stack.length ? next.stack.length - 1 : null;
            beforeIndices = [slot];
            afterIndices = newTop === null ? [] : [newTop];
            beforeValue = removed;
            afterValue = newTop === null ? null : next.stack[newTop];
            next.topIndex = newTop;
            next.lastPopped = removed;
            reason = chooseReason(action, `Lấy ${fmtValue(removed)} ra khỏi ô đỉnh cũ tại chỉ số ${slot} theo nguyên tắc LIFO; đỉnh mới chuyển sang ${newTop === null ? 'trạng thái rỗng (topIndex = null)' : `chỉ số ${newTop}`}.`);
        } else if (op === 'peek') {
            if (stack.length === 0) throw new Error('Stack is empty: nothing to peek');
            const top = stack.length - 1;
            beforeIndices = [top];
            afterIndices = [top];
            beforeValue = stack[top];
            afterValue = stack[top];
            reason = chooseReason(action, `Xem đỉnh ngăn xếp tại chỉ số ${top} (giá trị ${fmtValue(stack[top])}) mà không thay đổi kích thước hay chỉ số đỉnh.`);
        } else {
            throw new Error(`Unsupported stack op: ${op}`);
        }
    } else if (kind === 'queue') {
        const items = next.items;
        if (op === 'enqueue') {
            const oldHead = next.headIndex;
            const oldTail = next.tailIndex;
            const frontBefore = items.length ? items[0] : null;
            beforeIndices = [oldHead, oldTail];
            beforeValue = [frontBefore, items.length ? items[items.length - 1] : null];
            items.push(clone(action.value));
            next.tailIndex = oldTail + 1;
            next.headIndex = oldHead;
            afterIndices = [next.headIndex, next.tailIndex];
            afterValue = [items[0], action.value];
            reason = chooseReason(action, `Thêm ${fmtValue(action.value)} vào cuối hàng đợi tại chỉ số logic ${oldTail}; tailIndex tăng ${oldTail} → ${next.tailIndex} còn headIndex giữ ${next.headIndex} để bảo toàn nguyên tắc FIFO.`);
        } else if (op === 'dequeue') {
            if (items.length === 0) throw new Error('Queue underflow: cannot dequeue from an empty queue');
            const oldHead = next.headIndex;
            const oldTail = next.tailIndex;
            const removed = items.shift();
            next.headIndex = oldHead + 1;
            next.tailIndex = oldTail;
            beforeIndices = [oldHead, oldTail];
            afterIndices = [next.headIndex, next.tailIndex];
            beforeValue = removed;
            afterValue = items.length ? items[0] : null;
            next.lastDequeued = removed;
            reason = chooseReason(action, `Lấy ${fmtValue(removed)} ra khỏi đầu hàng đợi tại chỉ số logic ${oldHead} theo FIFO; headIndex tăng ${oldHead} → ${next.headIndex} còn tailIndex giữ ${next.tailIndex}.`);
        } else if (op === 'peek') {
            if (items.length === 0) throw new Error('Queue is empty: nothing to peek');
            beforeIndices = [next.headIndex, next.tailIndex];
            afterIndices = [next.headIndex, next.tailIndex];
            beforeValue = items[0];
            afterValue = items[0];
            reason = chooseReason(action, `Nhìn phần tử đầu hàng đợi tại chỉ số logic ${next.headIndex} (giá trị ${fmtValue(items[0])}) mà không lấy nó ra khỏi hàng.`);
        } else {
            throw new Error(`Unsupported queue op: ${op}`);
        }
    } else if (kind === 'tree') {
        const nodes = next.nodes;
        if (op === 'visit') {
            const nodeId = String(action.nodeId);
            if (!Object.prototype.hasOwnProperty.call(nodes, nodeId)) {
                throw new Error(`Tree nodeId ${nodeId} does not exist`);
            }
            const prevId = next.currentNodeId;
            beforeIndices = prevId ? [prevId] : [];
            afterIndices = [nodeId];
            beforeValue = prevId && nodes[prevId] ? nodes[prevId].value : null;
            afterValue = nodes[nodeId].value;
            next.visitedNodeIds = next.visitedNodeIds.includes(nodeId) ? [...next.visitedNodeIds] : [...next.visitedNodeIds, nodeId];
            next.activeNodeIds = [nodeId];
            next.currentNodeId = nodeId;
            reason = chooseReason(action, `Thăm nút có nodeId "${nodeId}" (giá trị ${fmtValue(afterValue)}) từ vị trí "${prevId ?? 'khởi đầu'}" và đánh dấu visitedNodeIds để bảo đảm mỗi nút chỉ được ghi nhận một lần.`);
        } else if (op === 'insertNode') {
            const parentId = String(action.parentId);
            const nodeId = String(action.nodeId);
            if (!Object.prototype.hasOwnProperty.call(nodes, parentId)) {
                throw new Error(`Tree parentId ${parentId} does not exist`);
            }
            if (Object.prototype.hasOwnProperty.call(nodes, nodeId)) {
                throw new Error(`Tree nodeId ${nodeId} already exists (nodeIds must be stable and unique)`);
            }
            const parentChildrenBefore = nodes[parentId].children.length;
            nodes[nodeId] = { nodeId, value: clone(action.value), children: [], parent: parentId };
            nodes[parentId].children = [...nodes[parentId].children, nodeId];
            beforeIndices = [parentId];
            afterIndices = [parentId, nodeId];
            beforeValue = parentChildrenBefore;
            afterValue = nodes[parentId].children.length;
            next.activeNodeIds = [parentId, nodeId];
            next.currentNodeId = nodeId;
            reason = chooseReason(action, `Gắn nút mới nodeId "${nodeId}" vào danh sách con của nút cha "${parentId}" (số con ${parentChildrenBefore} → ${afterValue}) bằng nodeId ổn định.`);
        } else if (op === 'focusNode') {
            const nodeId = String(action.nodeId);
            if (!Object.prototype.hasOwnProperty.call(nodes, nodeId)) {
                throw new Error(`Tree nodeId ${nodeId} does not exist`);
            }
            const prevActive = [...next.activeNodeIds];
            beforeIndices = prevActive.length ? prevActive : [nodeId];
            afterIndices = [nodeId];
            beforeValue = nodes[prevActive[0]]?.value ?? null;
            afterValue = nodes[nodeId].value;
            next.activeNodeIds = [nodeId];
            next.currentNodeId = nodeId;
            reason = chooseReason(action, `Đặt tiêu điểm activeNodeIds sang nodeId "${nodeId}" để chuẩn bị thao tác mà chưa thêm vào visitedNodeIds.`);
        } else {
            throw new Error(`Unsupported tree op: ${op}`);
        }
    }

    next.lastOperation = {
        op,
        operation: op,
        beforeIndices: clone(beforeIndices),
        afterIndices: clone(afterIndices),
        beforeValue: clone(beforeValue),
        afterValue: clone(afterValue),
        reason,
    };
    next.reason = reason;
    return deepFreezeTrace(next);
}

function indicesForInitialState(state) {
    if (state.kind === 'tree') return Array.isArray(state.activeNodeIds) ? [...state.activeNodeIds] : [];
    if (state.kind === 'pointer') return Array.isArray(state.activeIndices) ? [...state.activeIndices] : [];
    if (state.kind === 'stack') return state.topIndex === null ? [] : [state.topIndex];
    if (state.kind === 'queue') return [state.headIndex, state.tailIndex];
    return Array.isArray(state.activeIndices) ? [...state.activeIndices] : [];
}

export function formatIndices(indices) {
    if (!Array.isArray(indices) || indices.length === 0) return '∅ (không có)';
    return indices
        .map((item) => {
            if (item && typeof item === 'object') {
                if ('pointer' in item) return `${item.pointer}@${item.index === null ? 'null' : item.index}`;
                if ('nodeId' in item) return String(item.nodeId);
            }
            return String(item);
        })
        .join(', ');
}

/**
 * Pure `initialState + actions[]` engine with segment checkpoints every
 * `segmentSize` steps (default 16). Checkpoints are frozen snapshots at indices
 * [0, segmentSize, 2*segmentSize, ... <= stepCount]. Seeking to k restores the
 * nearest checkpoint <= k and replays exactly k - checkpoint reducer actions.
 * Also provides timer-injected playback with deterministic fake-timer support.
 */
export function createTraceStructurePlayer(trace, options = {}) {
    const spec = Array.isArray(trace) ? {} : (trace ?? {});
    const kind = spec.kind ?? options.kind ?? spec.initialState?.kind;
    assertKind(kind);
    const initialState = createTraceStructureState(kind, options.initialState ?? spec.initialState ?? {});
    const reducer = options.reducer ?? reduceTraceStructure;
    const maxSteps = Number.isInteger(options.maxSteps) && options.maxSteps > 0 ? options.maxSteps : DEFAULT_MAX_STEPS;
    const rawActions = Array.isArray(trace) ? trace : (Array.isArray(spec.actions) ? spec.actions : []);
    const truncated = rawActions.length > maxSteps;
    const actions = deepFreezeTrace(clone(rawActions.slice(0, maxSteps)));
    const stepCount = actions.length;
    const segmentSize = Number.isInteger(options.segmentSize) && options.segmentSize > 0
        ? options.segmentSize
        : DEFAULT_SEGMENT_SIZE;
    const label = ILLUSTRATION_LABEL;

    // Precompute frozen canonical states once for O(1) lookup of committed entries
    // and table mode; checkpoint restoration + forward replay is independently
    // executed in computeStateAt / seekTo and verified against these states.
    const committedStates = [initialState];
    const entries = [];
    for (let i = 0; i < stepCount; i++) {
        const before = committedStates[i];
        const after = reducer(before, actions[i]);
        committedStates.push(after);
        entries.push(deepFreezeTrace({
            index: i,
            step: i + 1,
            kind,
            op: after.lastOperation.op,
            operation: after.lastOperation.op,
            type: after.lastOperation.op,
            beforeIndices: clone(after.lastOperation.beforeIndices),
            afterIndices: clone(after.lastOperation.afterIndices),
            beforeValue: clone(after.lastOperation.beforeValue),
            afterValue: clone(after.lastOperation.afterValue),
            before,
            after,
            reason: after.lastOperation.reason,
            activeIndices: Array.isArray(after.activeIndices) ? clone(after.activeIndices) : null,
            activeNodeIds: Array.isArray(after.activeNodeIds) ? clone(after.activeNodeIds) : null,
        }));
    }
    deepFreezeTrace(entries);

    const checkpoints = new Map();
    checkpoints.set(0, initialState);
    let prevCheckpoint = 0;
    for (let k = segmentSize; k <= stepCount; k += segmentSize) {
        let state = checkpoints.get(prevCheckpoint);
        for (let i = prevCheckpoint; i < k; i++) state = reducer(state, actions[i]);
        checkpoints.set(k, deepFreezeTrace(state));
        prevCheckpoint = k;
    }

    function computeStateAt(k) {
        const cp = Math.floor(k / segmentSize) * segmentSize;
        let state = checkpoints.get(cp) ?? initialState;
        for (let i = cp; i < k; i++) state = reducer(state, actions[i]);
        return deepFreezeTrace(state);
    }

    const timer = options.timer && typeof options.timer.setTimeout === 'function'
        ? options.timer
        : {
            setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
            clearTimeout: (id) => globalThis.clearTimeout(id),
        };
    const clock = typeof options.clock === 'function' ? options.clock : () => 0;
    const baseIntervalMs = Number.isFinite(options.baseIntervalMs) && options.baseIntervalMs > 0
        ? options.baseIntervalMs
        : DEFAULT_BASE_INTERVAL_MS;

    let cursor = 0;
    let currentState = initialState;
    let speed = Number.isFinite(options.speed) && options.speed > 0 ? options.speed : 1;
    let reducedMotion = Boolean(options.reducedMotion);
    let playing = false;
    let disposed = false;
    let timerId = null;
    let nextFrameAt = null;
    let lastRestore = { target: 0, fromCheckpoint: 0, replayedSteps: 0, replayedActionIndices: [] };
    let restoreCount = 0;
    let replayedForwardSteps = 0;
    let mode = options.mode === 'table' ? 'table' : 'visual';
    const score = options.score ?? 0;
    const listeners = new Set();

    function playbackIntervalMs() {
        return reducedMotion ? 0 : baseIntervalMs / speed;
    }

    function clearPendingTimer() {
        if (timerId !== null) {
            timer.clearTimeout(timerId);
            timerId = null;
        }
    }

    function emitChange() {
        for (const listener of [...listeners]) {
            if (!disposed) listener(player);
        }
    }

    function internalMoveTo(target, { keepPlaying = false, recordRestore = true } = {}) {
        const nextCursor = Math.max(0, Math.min(stepCount, Math.trunc(target)));
        const cp = Math.floor(nextCursor / segmentSize) * segmentSize;
        const replayedActionIndices = [];
        let state = checkpoints.get(cp) ?? initialState;
        for (let i = cp; i < nextCursor; i++) {
            state = reducer(state, actions[i]);
            replayedActionIndices.push(i);
        }
        state = deepFreezeTrace(state);
        if (recordRestore) {
            lastRestore = {
                target: nextCursor,
                fromCheckpoint: cp,
                replayedSteps: nextCursor - cp,
                replayedActionIndices,
            };
            restoreCount += 1;
            replayedForwardSteps += nextCursor - cp;
        }
        cursor = nextCursor;
        currentState = state;
        nextFrameAt = playing && keepPlaying ? clock() + playbackIntervalMs() : null;
        return state;
    }

    function scheduleNextTimer() {
        clearPendingTimer();
        if (!playing || disposed || cursor >= stepCount) return;
        const delay = reducedMotion ? 0 : playbackIntervalMs();
        nextFrameAt = clock() + delay;
        timerId = timer.setTimeout(onScheduledTimer, delay);
    }

    function advanceOnePlaybackStep() {
        if (cursor < stepCount) {
            if (reducedMotion) internalMoveTo(stepCount, { keepPlaying: true });
            else internalMoveTo(cursor + 1, { keepPlaying: true });
        }
    }

    function onScheduledTimer() {
        timerId = null;
        if (disposed || !playing) return;
        advanceOnePlaybackStep();
        if (disposed || !playing) return;
        if (cursor < stepCount && !reducedMotion) scheduleNextTimer();
        else {
            playing = false;
            nextFrameAt = null;
        }
        emitChange();
    }

    function buildTableRows() {
        const rows = [];
        for (let k = 0; k <= stepCount; k++) {
            const entry = k === 0 ? null : entries[k - 1];
            const state = player.getStateAt(k);
            const beforeIdx = entry ? entry.beforeIndices : [];
            const afterIdx = entry ? entry.afterIndices : indicesForInitialState(state);
            rows.push(deepFreezeTrace({
                step: k,
                kind,
                op: entry ? entry.op : 'init',
                operation: entry ? entry.operation : 'init',
                beforeIndices: clone(beforeIdx),
                afterIndices: clone(afterIdx),
                beforeIndicesText: formatIndices(beforeIdx),
                afterIndicesText: formatIndices(afterIdx),
                reason: entry ? entry.reason : state.reason,
                state,
            }));
        }
        return deepFreezeTrace(rows);
    }

    const player = {
        kind,
        kindLabelVi: KIND_LABELS_VI[kind],
        label,
        illustrationLabel: ILLUSTRATION_LABEL,
        scope: TRACE_SCOPE,
        segmentSize,
        truncated,
        score,
        points: score,
        get length() { return stepCount; },
        get stepCount() { return stepCount; },
        get cursor() { return cursor; },
        get stepIndex() { return cursor; },
        get playing() { return playing; },
        get disposed() { return disposed; },
        get reducedMotion() { return reducedMotion; },
        get speed() { return speed; },
        get mode() { return mode; },
        get playbackIntervalMs() { return playbackIntervalMs(); },
        get nextFrameAt() { return nextFrameAt; },
        get pendingTimerCount() { return timerId === null ? 0 : 1; },
        get lastRestore() { return lastRestore; },
        get stats() { return { restoreCount, replayedForwardSteps }; },
        get checkpointIndices() { return [...checkpoints.keys()].sort((a, b) => a - b); },
        get actions() { return actions; },
        getInitialState() { return initialState; },
        getSnapshotAtCheckpoint(index) { return checkpoints.get(index) ?? null; },
        getEntries() { return deepFreezeTrace(entries.slice()); },
        getEntryAt(k) {
            if (k === 0) return null;
            if (!Number.isInteger(k) || k < 0 || k > stepCount) throw new RangeError(`Step ${k} out of range 0..${stepCount}`);
            return entries[k - 1];
        },
        getStateAt(k) {
            if (!Number.isInteger(k) || k < 0 || k > stepCount) throw new RangeError(`Step ${k} out of range 0..${stepCount}`);
            return computeStateAt(k);
        },
        getState() {
            return currentState;
        },
        getLogicalTrace() {
            const out = [];
            for (let k = 0; k <= stepCount; k++) out.push(computeStateAt(k));
            return deepFreezeTrace(out);
        },
        seekTo(k) {
            if (disposed) return player.getState();
            playing = false;
            clearPendingTimer();
            internalMoveTo(k);
            emitChange();
            return player.getState();
        },
        seek(k) { return player.seekTo(k); },
        seekToEnd() {
            if (disposed) return player.getState();
            return player.seekTo(stepCount);
        },
        seekStart() {
            return player.seekTo(0);
        },
        seekBack(steps = 1) {
            if (disposed) return player.getState();
            return player.seekTo(cursor - steps);
        },
        next() {
            if (disposed) return player.getState();
            playing = false;
            clearPendingTimer();
            internalMoveTo(cursor + 1);
            emitChange();
            return player.getState();
        },
        prev() {
            if (disposed) return player.getState();
            playing = false;
            clearPendingTimer();
            internalMoveTo(cursor - 1);
            emitChange();
            return player.getState();
        },
        stepForward() { return player.next(); },
        stepBack() { return player.prev(); },
        step() { return player.next(); },
        back() { return player.prev(); },
        setSpeed(value) {
            if (disposed) return player;
            if (!Number.isFinite(value) || value <= 0) throw new RangeError('Speed must be a positive number');
            speed = value;
            if (playing) scheduleNextTimer();
            return player;
        },
        setReducedMotion(value) {
            if (disposed) return player;
            reducedMotion = Boolean(value);
            if (playing) scheduleNextTimer();
            return player;
        },
        setMode(value) {
            if (disposed) return player;
            if (value !== 'table' && value !== 'visual') throw new Error(`Unknown view mode: ${value}`);
            mode = value;
            emitChange();
            return player;
        },
        play() {
            if (disposed) return player;
            if (reducedMotion) {
                playing = false;
                clearPendingTimer();
                internalMoveTo(stepCount);
                emitChange();
                return player;
            }
            if (cursor >= stepCount) internalMoveTo(0);
            playing = true;
            scheduleNextTimer();
            emitChange();
            return player;
        },
        pause() {
            if (disposed) return player;
            playing = false;
            clearPendingTimer();
            nextFrameAt = null;
            emitChange();
            return player;
        },
        togglePlay() {
            return playing ? player.pause() : player.play();
        },
        /** Manual clock-driven tick (alternative to timer callback; cancels/reschedules timer). */
        tick(nowMs = clock()) {
            if (disposed || !playing) return { advanced: 0, state: player.getState(), playing };
            if (!reducedMotion && nowMs < (nextFrameAt ?? clock())) {
                return { advanced: 0, state: player.getState(), playing };
            }
            clearPendingTimer();
            advanceOnePlaybackStep();
            if (cursor < stepCount && !reducedMotion) scheduleNextTimer();
            else {
                playing = false;
                nextFrameAt = null;
            }
            emitChange();
            return { advanced: 1, state: player.getState(), playing };
        },
        handleKey(key) {
            const command = mapTracePlayerKey(key);
            if (command === 'next') player.next();
            else if (command === 'prev') player.prev();
            else if (command === 'seek-start') player.seekTo(0);
            else if (command === 'seek-end') player.seekToEnd();
            else if (command === 'toggle-play') player.togglePlay();
            return command;
        },
        tableRows() {
            return buildTableRows();
        },
        getViewModel(opts = {}) {
            return buildTraceViewModel(player, opts);
        },
        /**
         * Speculative prediction branch ("nhánh dự đoán"): computes a separate
         * frozen branch sequence from committed state at fromStep WITHOUT touching
         * cursor, committed checkpoints, committed entries or playback schedule.
         */
        previewBranch(fromStep, speculativeActions, opts = {}) {
            const base = Number.isInteger(fromStep) ? fromStep : cursor;
            const safeBase = Math.max(0, Math.min(stepCount, base));
            const baseState = computeStateAt(safeBase);
            const specActions = Array.isArray(speculativeActions) ? speculativeActions : [];
            const states = [baseState];
            const branchEntries = [];
            for (let i = 0; i < specActions.length; i++) {
                const before = states[i];
                const after = reducer(before, specActions[i]);
                states.push(after);
                const op = after.lastOperation.op;
                branchEntries.push({
                    index: i,
                    speculative: true,
                    op,
                    operation: op,
                    beforeIndices: clone(after.lastOperation.beforeIndices),
                    afterIndices: clone(after.lastOperation.afterIndices),
                    beforeValue: clone(after.lastOperation.beforeValue),
                    afterValue: clone(after.lastOperation.afterValue),
                    before,
                    after,
                    reason: after.lastOperation.reason,
                });
            }
            return deepFreezeTrace({
                speculative: true,
                kind,
                baseStep: safeBase,
                branchLabel: opts.branchLabel ?? 'Nhánh dự đoán xem trước (không ghi vào timeline chính)',
                illustrationLabel: ILLUSTRATION_LABEL,
                scope: TRACE_SCOPE,
                actions: clone(specActions),
                states,
                entries: branchEntries,
                finalState: states[states.length - 1],
            });
        },
        subscribe(listener) {
            if (disposed || typeof listener !== 'function') return () => {};
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        /**
         * Called when leaving screen (level-view unmount): cancels pending timer,
         * stops playback permanently and drops DOM listeners so zero further
         * state or view updates can happen.
         */
        dispose() {
            if (disposed) return player;
            playing = false;
            clearPendingTimer();
            nextFrameAt = null;
            disposed = true;
            listeners.clear();
            return player;
        },
    };
    return player;
}

/** Table rows matching state at every step k (length = stepCount + 1). */
export function tableRowsForStructure(player) {
    return player.tableRows();
}

export function mapTracePlayerKey(key) {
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

/** View model shared by DOM/table renderers. Always labelled "Ví dụ minh họa". */
export function buildTraceViewModel(player, opts = {}) {
    const state = player.getState();
    const step = player.cursor;
    const entry = step === 0 ? null : player.getEntryAt(step);
    const beforeIndices = entry ? entry.beforeIndices : [];
    const afterIndices = entry ? entry.afterIndices : indicesForInitialState(state);
    const mode = opts.mode ?? player.mode;
    const rows = player.tableRows();
    return deepFreezeTrace({
        kind: player.kind,
        kindLabelVi: player.kindLabelVi,
        illustrationLabel: ILLUSTRATION_LABEL,
        label: ILLUSTRATION_LABEL,
        scope: TRACE_SCOPE,
        debuggerOfLearnerCode: false,
        mode,
        step,
        totalSteps: player.length,
        op: entry ? entry.op : 'init',
        operation: entry ? entry.operation : 'init',
        beforeIndices,
        afterIndices,
        beforeIndicesText: formatIndices(beforeIndices),
        afterIndicesText: formatIndices(afterIndices),
        beforeValue: entry ? entry.beforeValue : null,
        afterValue: entry ? entry.afterValue : null,
        reason: entry ? entry.reason : state.reason,
        state,
        stateJson: JSON.stringify(state),
        currentRow: rows[step],
        tableRows: rows,
        visual: buildVisualSummary(state, afterIndices, player.kind),
    });
}

function buildVisualSummary(state, activeAfterIndices, kind) {
    if (kind === 'array' || kind === 'pointer') {
        const activeSet = new Set(
            kind === 'pointer'
                ? Object.values(state.pointers).filter((p) => Number.isInteger(p))
                : state.activeIndices,
        );
        return {
            cells: state.values.map((value, index) => ({
                index,
                label: `a[${index}]`,
                value,
                highlighted: activeSet.has(index),
            })),
            pointers: kind === 'pointer' ? Object.entries(state.pointers).map(([name, pos]) => ({ name, position: pos })) : [],
        };
    }
    if (kind === 'stack') {
        return {
            items: state.stack.map((value, index) => ({
                index,
                label: `stack[${index}]${index === state.topIndex ? ' (đỉnh)' : ''}`,
                value,
                highlighted: index === state.topIndex || activeAfterIndices.includes(index),
            })),
            topIndex: state.topIndex,
        };
    }
    if (kind === 'queue') {
        return {
            items: state.items.map((value, offset) => ({
                logicalIndex: state.headIndex + offset,
                label: `logic[${state.headIndex + offset}]`,
                value,
                highlighted: offset === 0 || offset === state.items.length - 1,
                role: offset === 0 ? 'head' : offset === state.items.length - 1 ? 'tail' : 'body',
            })),
            headIndex: state.headIndex,
            tailIndex: state.tailIndex,
        };
    }
    return {
        nodes: Object.values(state.nodes).map((n) => ({
            nodeId: n.nodeId,
            label: `${n.nodeId} (${fmtValue(n.value)})`,
            value: n.value,
            parent: n.parent,
            children: n.children,
            visited: state.visitedNodeIds.includes(n.nodeId),
            active: state.activeNodeIds.includes(n.nodeId),
            highlighted: state.activeNodeIds.includes(n.nodeId) || activeAfterIndices.includes(n.nodeId),
        })),
        rootId: state.rootId,
        visitedNodeIds: state.visitedNodeIds,
        activeNodeIds: state.activeNodeIds,
    };
}

/** Deterministic fake timer: pure JS, works identically in Node and browser. */
export function createFakeTimer() {
    let now = 0;
    let nextId = 1;
    const tasks = new Map();
    let scheduledCount = 0;
    let clearedCount = 0;
    let firedCount = 0;
    const api = {
        get now() { return now; },
        get pendingCount() { return tasks.size; },
        get stats() {
            return { scheduledCount, clearedCount, firedCount, pendingCount: tasks.size, now };
        },
        setTimeout(fn, ms = 0) {
            const id = nextId++;
            const delay = Math.max(0, Number(ms) || 0);
            tasks.set(id, { id, due: now + delay, fn });
            scheduledCount += 1;
            return id;
        },
        clearTimeout(id) {
            if (tasks.delete(id)) clearedCount += 1;
        },
        advance(ms) {
            const target = now + Math.max(0, Number(ms) || 0);
            let guard = 0;
            while (guard++ < 100000) {
                let chosen = null;
                for (const task of tasks.values()) {
                    if (task.due <= target && (!chosen || task.due < chosen.due || (task.due === chosen.due && task.id < chosen.id))) {
                        chosen = task;
                    }
                }
                if (!chosen) break;
                tasks.delete(chosen.id);
                now = chosen.due;
                firedCount += 1;
                chosen.fn();
            }
            now = target;
            return now;
        },
    };
    return api;
}

/**
 * Canonical illustrative traces for all 5 kinds (pure data, deterministic).
 * Used by tests, evidence audit and browser harness.
 */
export function buildIllustrativeTraces() {
    return {
        array: {
            kind: 'array',
            initialState: { kind: 'array', values: [7, 2, 9, 4, 5] },
            actions: [
                { op: 'compare', i: 0, j: 1 },
                { op: 'swap', i: 0, j: 1 },
                { op: 'compare', i: 1, j: 2 },
                { op: 'assign', index: 2, value: 8 },
                { op: 'compare', i: 2, j: 3 },
                { op: 'swap', i: 2, j: 3 },
                { op: 'assign', index: 4, value: 6 },
                { op: 'compare', i: 0, j: 4 },
            ],
        },
        pointer: {
            kind: 'pointer',
            initialState: { kind: 'pointer', values: [10, 20, 30], pointers: { p: 0, q: null } },
            actions: [
                { op: 'dereference', name: 'p' },
                { op: 'movePointer', name: 'p', to: 1 },
                { op: 'movePointer', name: 'q', to: 2 },
                { op: 'dereference', name: 'q' },
                { op: 'movePointer', name: 'p', to: 'end' },
                { op: 'movePointer', name: 'q', to: null },
            ],
        },
        stack: {
            kind: 'stack',
            initialState: { kind: 'stack', stack: [] },
            actions: [
                { op: 'push', value: 2 },
                { op: 'push', value: 5 },
                { op: 'pop' },
                { op: 'peek' },
                { op: 'push', value: 8 },
                { op: 'push', value: 1 },
                { op: 'pop' },
                { op: 'pop' },
                { op: 'push', value: 7 },
            ],
        },
        tree: {
            kind: 'tree',
            initialState: {
                kind: 'tree',
                rootId: 'n1',
                nodes: {
                    n1: { nodeId: 'n1', value: 8, children: ['n2', 'n3'], parent: null },
                    n2: { nodeId: 'n2', value: 3, children: [], parent: 'n1' },
                    n3: { nodeId: 'n3', value: 12, children: [], parent: 'n1' },
                },
            },
            actions: [
                { op: 'visit', nodeId: 'n1' },
                { op: 'visit', nodeId: 'n2' },
                { op: 'focusNode', nodeId: 'n3' },
                { op: 'visit', nodeId: 'n3' },
                { op: 'insertNode', parentId: 'n2', nodeId: 'n4', value: 5 },
                { op: 'visit', nodeId: 'n4' },
            ],
        },
        queue: {
            kind: 'queue',
            initialState: { kind: 'queue', items: [4], headIndex: 5, tailIndex: 6 },
            actions: [
                { op: 'enqueue', value: 9 },
                { op: 'enqueue', value: 1 },
                { op: 'dequeue' },
                { op: 'peek' },
                { op: 'enqueue', value: 3 },
                { op: 'dequeue' },
                { op: 'dequeue' },
            ],
        },
    };
}
