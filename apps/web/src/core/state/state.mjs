import { trackForMode } from '../../domain/tracks.mjs';

// S1: single encapsulated client store. api.mjs re-exports this object as
// `clientState` for backward compatibility; prefer the helpers below.
const clientStore = {
    session: null,
    sessionInvalid: false,
    suppressDraftWrite: false,
    capabilities: [],
    editor: null,
    monacoInstance: null,
};

export function getClientState() {
    return clientStore;
}

export function setSession(session) {
    clientStore.session = session;
    return clientStore;
}

/** Atomic session invalidation (was inline in api.mjs freshSession). */
export function invalidateSession(session) {
    clientStore.sessionInvalid = true;
    clientStore.suppressDraftWrite = true;
    clientStore.capabilities = [];
    clientStore.session = session;
    try {
        clientStore.editor?.setValue('');
    } catch {}
    clientStore.editor = null;
    clientStore.monacoInstance = null;
    return clientStore;
}

/**
 * SPA "reload" reset: forget the ended session so the shell can re-read
 * `/auth/session` and re-render the current route without a document load.
 */
export function resetClientSession() {
    clientStore.session = null;
    clientStore.sessionInvalid = false;
    clientStore.suppressDraftWrite = false;
    clientStore.capabilities = [];
    clientStore.editor = null;
    clientStore.monacoInstance = null;
    return clientStore;
}

export const THEMES = Object.freeze(['light', 'dark']);
export const TRACKS = Object.freeze([
    { id: '', vi: 'Tất cả', en: 'All', count: 99 },
    { id: 'algorithm', vi: 'Thuật toán', en: 'Algorithms', count: 32 },
    { id: 'sql', vi: 'SQL Lab', en: 'SQL Lab', count: 32 },
    { id: 'system_design', vi: 'System Design Crash Lab', en: 'System Design Crash Lab', count: 20 },
    { id: 'design_pattern', vi: 'Design Pattern Studio', en: 'Design Pattern Studio', count: 15 },
]);

export function problemTrack(mode) {
    return trackForMode(mode);
}

export function starGlyphs(stars) {
    const n = Number.isSafeInteger(stars) ? Math.max(0, Math.min(3, stars)) : 0;
    return '★'.repeat(n) + '☆'.repeat(3 - n);
}

export function filterCatalogItems(items, filters = {}) {
    const q = String(filters.q || '').trim().toLowerCase();
    const track = String(filters.track || '');
    const mode = String(filters.mode || '');
    const difficulty = String(filters.difficulty || '');
    const progress = String(filters.progress || '');
    const runtime = String(filters.runtime || '');
    const tag = String(filters.tag || '').trim().toLowerCase();

    return (Array.isArray(items) ? items : []).filter((p) => {
        if (track && problemTrack(p.mode) !== track) return false;
        if (mode && p.mode !== mode) return false;
        if (difficulty && p.difficulty !== difficulty) return false;
        if (progress && p.progress !== progress) return false;
        if (runtime && !(Array.isArray(p.runtimes) && p.runtimes.includes(runtime))) return false;
        if (q && !String(p.title || '').toLowerCase().includes(q)) return false;
        if (tag && !(Array.isArray(p.tags) && p.tags.some((t) => String(t).toLowerCase() === tag))) return false;
        return true;
    });
}

export { SYSDESIGN_COMPONENT_COSTS } from '../../domain/sysdesign/catalog.mjs';
export {
    nodeMonthlyCost,
    computeTopologyCost,
    normalizeTopology,
    autoLayoutTopology,
    nextNonOverlappingPos,
    validateLocalTopology,
} from '../../domain/sysdesign/topology.mjs';

export {
    draftKey,
    customInputDraftKey,
    touchDraft,
    pruneDrafts,
    writeDraft,
} from './draft-store.mjs';

const TERMINAL_LIFECYCLES = new Set(['finished', 'canceled', 'cancelled', 'failed_infra']);
const LIFECYCLE_RANK = Object.freeze({
    queued: 1,
    leased: 2,
    preparing: 3,
    compiling: 4,
    running: 5,
    checking: 6,
    finished: 10,
    canceled: 10,
    cancelled: 10,
    failed_infra: 10,
});

export function normalizeLifecycle(lifecycle) {
    if (lifecycle === 'cancelled') return 'canceled';
    return typeof lifecycle === 'string' ? lifecycle : '';
}

export function isTerminalLifecycle(lifecycle) {
    return TERMINAL_LIFECYCLES.has(lifecycle);
}

export function normalizeSubmissionRecord(record) {
    if (!record || typeof record !== 'object') return record;
    const problemId = record.problemId ?? record.pid;
    const hasLifecycle = typeof record.lifecycle === 'string';
    const lifecycle = hasLifecycle ? normalizeLifecycle(record.lifecycle) : record.lifecycle;
    if (problemId === record.problemId && lifecycle === record.lifecycle) return record;
    return {
        ...record,
        ...(problemId !== undefined ? { problemId } : {}),
        ...(hasLifecycle ? { lifecycle } : {}),
    };
}

export function normalizeSubmissionList(data, { problemId } = {}) {
    const isArraySource = Array.isArray(data);
    const rawItems = isArraySource ? data : Array.isArray(data?.items) ? data.items : [];
    let items = rawItems.filter(Boolean).map(normalizeSubmissionRecord);
    if (problemId !== undefined && problemId !== null && problemId !== '') {
        const expected = Number(problemId);
        if (Number.isSafeInteger(expected)) {
            items = items.filter((r) => Number(r.problemId ?? r.pid) === expected);
        }
    }
    if (isArraySource) {
        return {
            items,
            page: 1,
            pageSize: Math.max(1, items.length || 20),
            total: undefined,
            hasMore: false,
            isArraySource: true,
        };
    }
    return {
        ...(data && typeof data === 'object' ? data : {}),
        items,
        isArraySource: false,
    };
}

export function newerRecord(current, incoming) {
    if (!incoming || !Number.isSafeInteger(incoming.generation)) {
        return current;
    }
    const next = normalizeSubmissionRecord(incoming);
    if (!current || current.recordId !== next.recordId) return next;
    const cur = normalizeSubmissionRecord(current);
    if (next.generation < cur.generation) return current;
    if (next.generation > cur.generation) return next;

    // Same generation: never regress a terminal state back to non-terminal.
    if (isTerminalLifecycle(cur.lifecycle) && !isTerminalLifecycle(next.lifecycle)) {
        return current;
    }

    const curHasSeq = Number.isSafeInteger(cur.sequence);
    const nextHasSeq = Number.isSafeInteger(next.sequence);
    if (curHasSeq && nextHasSeq) {
        if (next.sequence < cur.sequence) return current;
        return next;
    }

    // When sequence is omitted by the server, allow monotonic progression
    // (especially into terminal states) without permitting regressions.
    if (isTerminalLifecycle(next.lifecycle)) return next;
    const curRank = LIFECYCLE_RANK[cur.lifecycle] ?? 0;
    const nextRank = LIFECYCLE_RANK[next.lifecycle] ?? 0;
    if (nextRank < curRank) return current;
    return next;
}

export function operationFingerprint(body) {
    const hasInput = Object.hasOwn(body, 'input') && body.input !== undefined;
    return stringifyJson([
        body.problemId,
        body.revisionId,
        body.runtimeId,
        body.source,
        hasInput,
        hasInput ? body.input : null,
    ]);
}

// Draft key, recency index and pruning live in ./draft-store.mjs (Single Draft Store SSOT).

export function customRunInput(mode, text) {
    let input;
    if (mode === 'stdin_stdout') input = text;
    else if (mode === 'function' || mode === 'class_sequence') {
        try {
            input = JSON.parse(text);
        } catch {
            throw Object.assign(new Error('Invalid input JSON'), {
                code: 'INVALID_CUSTOM_INPUT_JSON',
            });
        }
    } else {
        throw Object.assign(new Error('Custom input is unavailable'), {
            code: 'CUSTOM_INPUT_UNSUPPORTED',
        });
    }
    if (new TextEncoder().encode(stringifyJson(input)).byteLength > 65536) {
        throw Object.assign(new Error('Custom input too large'), { code: 'INPUT_TOO_LARGE' });
    }
    return input;
}

export function cellText(cell) {
    if (cell === null || cell?.type === 'null' || cell?.kind === 'null') return 'NULL';
    if (cell && typeof cell === 'object') {
        return Object.hasOwn(cell, 'value')
            ? String(cell.value)
            : (cell.$int64 ?? JSON.stringify(cell));
    }
    return String(cell ?? '');
}

export function boundedDelay(attempt) {
    return Math.min(10000, 800 * 2 ** Math.min(4, attempt));
}

export function sameSession(before, after) {
    return before?.domainId === after?.domainId && before?.user?.id === after?.user?.id;
}

export function applyPolledRecord(current, expectedId, incoming) {
    if (current?.recordId !== expectedId || incoming?.recordId !== expectedId) return current;
    return newerRecord(current, incoming);
}

/** Browser JSON roundtrips preserve IEEE negative zero without sentinel strings. */
export function stringifyJson(value, space = 0) {
    const indent = typeof space === 'number' ? ' '.repeat(Math.min(10, Math.max(0, space))) : '';
    let nodes = 0;
    function encode(v, depth) {
        if (++nodes > 100000 || depth > 64) {
            throw Object.assign(new Error('JSON limit'), { code: 'JSON_LIMIT' });
        }
        if (v === null) return 'null';
        if (typeof v === 'number') {
            if (!Number.isFinite(v)) throw new Error('NONFINITE_JSON');
            return Object.is(v, -0) ? '-0.0' : String(v);
        }
        if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
        const array = Array.isArray(v);
        if (!array && (typeof v !== 'object' || !v)) throw new Error('INVALID_JSON_VALUE');
        const entries = array
            ? v.map((x) => encode(x, depth + 1))
            : Object.entries(v)
                  .filter(([, x]) => x !== undefined)
                  .map(
                      ([key, x]) =>
                          JSON.stringify(key) + ':' + (indent ? ' ' : '') + encode(x, depth + 1),
                  );
        const left = array ? '[' : '{';
        const right = array ? ']' : '}';
        if (!entries.length) return left + right;
        return indent
            ? left +
                  '\n' +
                  indent.repeat(depth + 1) +
                  entries.join(',\n' + indent.repeat(depth + 1)) +
                  '\n' +
                  indent.repeat(depth) +
                  right
            : left + entries.join(',') + right;
    }
    return encode(value, 0);
}