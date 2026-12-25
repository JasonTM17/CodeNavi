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

export const TRACKS = Object.freeze([
    { id: '', vi: 'Tất cả', en: 'All', count: 67 },
    { id: 'algorithm', vi: 'Thuật toán', en: 'Algorithms', count: 20 },
    { id: 'sql', vi: 'SQL Lab', en: 'SQL Lab', count: 20 },
    { id: 'system_design', vi: 'System Design Crash Lab', en: 'System Design Crash Lab', count: 12 },
    { id: 'design_pattern', vi: 'Design Pattern Studio', en: 'Design Pattern Studio', count: 15 },
]);

export function problemTrack(mode) {
    if (mode === 'sql_query') return 'sql';
    if (mode === 'system_design') return 'system_design';
    if (mode === 'design_pattern') return 'design_pattern';
    return 'algorithm';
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

export function draftKey(session, problem, runtime) {
    if (!session?.user?.id) return null;
    return [
        'codenavi',
        'draft',
        1,
        session.domainId,
        session.user.id,
        problem.problemId,
        problem.revisionId,
        runtime,
        problem.mode,
    ]
        .map(encodeURIComponent)
        .join(':');
}

export function newerRecord(current, incoming) {
    if (
        !incoming ||
        !Number.isSafeInteger(incoming.generation) ||
        !Number.isSafeInteger(incoming.sequence)
    ) {
        return current;
    }
    if (!current || current.recordId !== incoming.recordId) return incoming;
    if (incoming.generation < current.generation) return current;
    if (incoming.generation === current.generation && incoming.sequence < current.sequence) {
        return current;
    }
    if (
        incoming.generation === current.generation &&
        ['finished', 'canceled'].includes(current.lifecycle) &&
        !['finished', 'canceled'].includes(incoming.lifecycle)
    ) {
        return current;
    }
    return incoming;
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

export function customInputDraftKey(session, problem, runtime) {
    const sourceKey = draftKey(session, problem, runtime);
    return sourceKey ? `${sourceKey}:custom-input` : null;
}

const DRAFT_KEY_PREFIX = 'codenavi:draft:';

/**
 * P10: prune draft keys, keeping only the newest `keepPerProblem` keys per
 * (domain, user, problem) across revisions/runtimes/custom-input variants.
 * Key parts are encodeURIComponent'd, so ':' never appears inside a part.
 * Returns the number of removed keys. Pure: pass `storageLike` in tests.
 */
export function pruneDrafts(keepPerProblem = 2, storageLike) {
    const store = storageLike ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return 0;
    const keep = Math.max(1, Number.isSafeInteger(keepPerProblem) ? keepPerProblem : 2);
    const groups = new Map();
    for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
        const parts = key.split(':');
        const group = parts.slice(3, 6).join(':'); // domain:user:problem
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(key);
    }
    let removed = 0;
    for (const keys of groups.values()) {
        if (keys.length <= keep) continue;
        for (const key of keys.slice(0, keys.length - keep)) {
            try {
                store.removeItem(key);
                removed++;
            } catch {}
        }
    }
    return removed;
}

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
