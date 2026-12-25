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
const DRAFT_INDEX_KEY = 'codenavi:draft:index';
const DRAFT_KEEP_DEFAULT = 8;

function resolveDraftStorage(storageLike) {
    return storageLike ?? (typeof localStorage !== 'undefined' ? localStorage : null);
}

function readDraftIndex(store) {
    try {
        const raw = store.getItem(DRAFT_INDEX_KEY);
        if (!raw) return { v: 1, seq: 0, used: {} };
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== 1 || !Number.isSafeInteger(parsed.seq) || !parsed.used || typeof parsed.used !== 'object') {
            return { v: 1, seq: 0, used: {} };
        }
        return { v: 1, seq: parsed.seq, used: { ...parsed.used } };
    } catch {
        return { v: 1, seq: 0, used: {} };
    }
}

function writeDraftIndex(store, index) {
    try {
        store.setItem(DRAFT_INDEX_KEY, JSON.stringify(index));
        return true;
    } catch {
        return false;
    }
}

/** Record the most-recent-use order for a draft key so pruning never evicts active drafts. */
export function touchDraft(key, storageLike) {
    const store = resolveDraftStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) return 0;
    const index = readDraftIndex(store);
    index.seq += 1;
    index.used[key] = index.seq;
    writeDraftIndex(store, index);
    return index.seq;
}

/**
 * P10: prune draft keys, keeping only the newest `keepPerProblem` keys per
 * (domain, user, problem) across revisions/runtimes/custom-input variants.
 * Recency comes from the draft index written by `writeDraft`/`touchDraft`;
 * without an index it falls back to storage insertion order. Keys listed in
 * `protectedKeys` are never removed. Returns the number of removed keys.
 */
export function pruneDrafts(keepPerProblem = DRAFT_KEEP_DEFAULT, storageLike, protectedKeys = []) {
    const store = resolveDraftStorage(storageLike);
    if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return 0;
    const keep = Math.max(1, Number.isSafeInteger(keepPerProblem) ? keepPerProblem : DRAFT_KEEP_DEFAULT);
    const protectedSet = new Set(Array.isArray(protectedKeys) ? protectedKeys : []);
    const index = readDraftIndex(store);
    const groups = new Map();
    for (let i = 0; i < store.length; i++) {
        let key;
        try {
            key = store.key(i);
        } catch {
            continue;
        }
        if (typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
        const parts = key.split(':');
        const group = parts.slice(3, 6).join(':'); // domain:user:problem
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(key);
    }
    let removed = 0;
    let indexChanged = false;
    for (const keys of groups.values()) {
        if (keys.length <= keep) continue;
        const ordered = [...keys].sort((a, b) => {
            const aProtected = protectedSet.has(a) ? 1 : 0;
            const bProtected = protectedSet.has(b) ? 1 : 0;
            if (aProtected !== bProtected) return bProtected - aProtected;
            const aUsed = Number.isSafeInteger(index.used[a]) ? index.used[a] : -1;
            const bUsed = Number.isSafeInteger(index.used[b]) ? index.used[b] : -1;
            if (aUsed !== bUsed) return bUsed - aUsed;
            return keys.indexOf(b) - keys.indexOf(a); // insertion order: newer last
        });
        for (const key of ordered.slice(keep)) {
            try {
                store.removeItem(key);
                removed++;
                if (Object.hasOwn(index.used, key)) {
                    delete index.used[key];
                    indexChanged = true;
                }
            } catch {}
        }
    }
    for (const key of Object.keys(index.used)) {
        let exists = false;
        try {
            exists = store.getItem(key) !== null && store.getItem(key) !== undefined;
        } catch {
            exists = true;
        }
        if (!exists) {
            delete index.used[key];
            indexChanged = true;
        }
    }
    if (removed > 0 || indexChanged) writeDraftIndex(store, index);
    return removed;
}

/**
 * Persist a draft value and refresh its recency, then prune older variants for
 * the same (domain, user, problem). Returns false when storage rejects the write
 * so callers can keep the previous valid draft and show a non-blocking status.
 */
export function writeDraft(key, value, storageLike, keepPerProblem = DRAFT_KEEP_DEFAULT) {
    const store = resolveDraftStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(DRAFT_KEY_PREFIX)) return false;
    try {
        store.setItem(key, value);
    } catch {
        return false;
    }
    touchDraft(key, store);
    pruneDrafts(keepPerProblem, store, [key]);
    return true;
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
