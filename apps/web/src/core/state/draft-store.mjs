/**
 * Single Draft Store (SSOT) for CodeNavi frontend.
 *
 * Consolidates all client-side draft namespaces (workspace code/custom-input,
 * game code/system-design/pattern drafts, and problem authoring drafts) behind
 * one versioned, owner-scoped, storage-resilient API.
 *
 * Layer contract (folder-layout.test.mjs): core/state/ may only import from
 * core/state/ or apps/web/src/domain/ (zero DOM/UI/HTTP/feature imports).
 */

import {
    resolveDraftStorage,
    readDraftRaw,
    writeDraftRaw,
    removeDraftRaw,
    readStorageValue,
    writeStorageValue,
    removeStorageValue,
} from './draft-storage.mjs';

export {
    resolveDraftStorage,
    readDraftRaw,
    writeDraftRaw,
    removeDraftRaw,
    readStorageValue,
    writeStorageValue,
    removeStorageValue,
};

export {
    AUTHOR_DRAFT_VERSION,
    AUTHOR_DRAFT_PREFIX,
    MAX_DRAFT_RAW_BYTES,
    authorDraftTarget,
    authorDraftKey,
    serializeAuthorDraft,
    parseAuthorDraft,
    readAuthorDraft,
    writeAuthorDraft,
    clearAuthorDraft,
} from './draft-author.mjs';

export const DRAFT_STORE_VERSION = 1;
export const PILLAR_NAMESPACES = Object.freeze([
    'algorithm',
    'sql',
    'system_design',
    'design_pattern',
    'workspace',
    'game',
    'authoring',
]);

export const CODE_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);

const DRAFT_KEY_PREFIX = 'codenavi:draft:';
const DRAFT_INDEX_KEY = 'codenavi:draft:index';
const DRAFT_KEEP_DEFAULT = 8;

const GAME_DRAFT_KEY_VERSION = 2;
const GAME_DRAFT_PREFIX = 'codenavi:game:draft';
const GAME_CODE_DRAFT_PREFIX = 'codenavi:game:code:draft';
const GAME_PATTERN_DRAFT_PREFIX = 'codenavi:game:pattern:draft';

function draftPart(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function encodedDraftPart(value, fallback) {
    return encodeURIComponent(draftPart(value) || fallback);
}

function utf8Bytes(value) {
    try {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
    } catch {}
    return String(value).length * 3;
}

export function ownerIdentityOf(session) {
    const domain = session?.domainId || 'default';
    const uid = session?.user?.id ?? session?.userId;
    return uid !== null && uid !== undefined && uid !== '' ? `${domain}:user:${uid}` : `${domain}:guest`;
}

/**
 * Canonical versioned namespace key by (pillar, problemId, revision) and scope.
 */
export function draftNamespaceKey({
    pillar = 'workspace',
    domainId = 'default',
    userId = 'guest',
    problemId,
    revisionId = 'unknown',
    runtimeId,
    kind = 'source',
    version = DRAFT_STORE_VERSION,
} = {}) {
    const pid = draftPart(problemId);
    if (!pid) return null;
    const parts = [
        'codenavi',
        'draft-ssot',
        `v${version}`,
        encodedDraftPart(pillar, 'workspace'),
        encodedDraftPart(domainId, 'default'),
        encodedDraftPart(userId, 'guest'),
        encodeURIComponent(pid),
        encodedDraftPart(revisionId, 'unknown'),
    ];
    if (draftPart(runtimeId)) parts.push(encodeURIComponent(draftPart(runtimeId)));
    if (draftPart(kind) && draftPart(kind) !== 'source') parts.push(encodeURIComponent(draftPart(kind)));
    return parts.join(':');
}

// ---------------------------------------------------------------------------
// Workspace draft keys + LRU recency index
// ---------------------------------------------------------------------------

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

export function customInputDraftKey(session, problem, runtime) {
    const sourceKey = draftKey(session, problem, runtime);
    return sourceKey ? `${sourceKey}:custom-input` : null;
}

function isWorkspaceDraftKey(key) {
    return typeof key === 'string' && key.startsWith(DRAFT_KEY_PREFIX) && key !== DRAFT_INDEX_KEY;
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
    if (!store || !isWorkspaceDraftKey(key)) return 0;
    const index = readDraftIndex(store);
    index.seq += 1;
    index.used[key] = index.seq;
    writeDraftIndex(store, index);
    return index.seq;
}

/**
 * Prune workspace draft keys, keeping only the newest `keepPerProblem` keys per
 * (domain, user, problem) across revisions/runtimes/custom-input variants.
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
        if (!isWorkspaceDraftKey(key)) continue;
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
            return keys.indexOf(b) - keys.indexOf(a);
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
 * Persist a workspace draft value and refresh its recency, then prune older
 * variants for the same (domain, user, problem).
 */
export function writeDraft(key, value, storageLike, keepPerProblem = DRAFT_KEEP_DEFAULT) {
    const store = resolveDraftStorage(storageLike);
    if (!store || !isWorkspaceDraftKey(key)) return false;
    try {
        store.setItem(key, value);
    } catch {
        return false;
    }
    touchDraft(key, store);
    pruneDrafts(keepPerProblem, store, [key]);
    return true;
}

// ---------------------------------------------------------------------------
// Game drafts (System Design, Algorithm/SQL code, Design Pattern)
// ---------------------------------------------------------------------------

export function gameDraftOwnerSegment(session) {
    const domainId = encodedDraftPart(session?.domainId, 'default');
    const uid = draftPart(session?.user?.id ?? session?.userId);
    return `domain:${domainId}:uid:${uid ? encodeURIComponent(uid) : 'guest'}`;
}

function buildGameDraftKey(prefix, { session, levelId, revisionId } = {}) {
    const level = draftPart(levelId);
    if (!level) return null;
    const revision = encodedDraftPart(revisionId, 'unknown');
    return `${prefix}:v${GAME_DRAFT_KEY_VERSION}:${gameDraftOwnerSegment(session)}:level:${encodeURIComponent(level)}:revision:${revision}`;
}

export function gameDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    return buildGameDraftKey(GAME_DRAFT_PREFIX, scope);
}

export function gameCodeDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const runtime = draftPart(scope.runtimeId);
    if (!runtime) return null;
    const base = buildGameDraftKey(GAME_CODE_DRAFT_PREFIX, scope);
    return base ? `${base}:runtime:${encodeURIComponent(runtime)}` : null;
}

export function gamePatternDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const runtime = draftPart(scope.runtimeId);
    if (!runtime) return null;
    const base = buildGameDraftKey(GAME_PATTERN_DRAFT_PREFIX, scope);
    return base ? `${base}:runtime:${encodeURIComponent(runtime)}` : null;
}

export function readGameDraft(key, storage) {
    return readDraftRaw(key, storage);
}

export function writeGameDraft(key, value, storage) {
    return writeDraftRaw(key, value, storage);
}

export function removeGameDraft(key, storage) {
    return removeDraftRaw(key, storage);
}

/**
 * Persistent Map-compatible scoped draft store so switching tabs or remounting
 * a pillar view never loses buffered edits (GAP-PDRAFT, STATE-01..02).
 */
export function createScopedDraftMap({ keyForRuntime, ownerStillMatches = () => true, storage, onWrite } = {}) {
    const cache = new Map();

    const syncFromStorage = (runtimeId) => {
        if (cache.has(runtimeId)) return true;
        const key = keyForRuntime?.(runtimeId);
        if (!key) return false;
        const stored = readDraftRaw(key, storage);
        if (stored !== null) {
            cache.set(runtimeId, stored);
            return true;
        }
        return false;
    };

    return {
        has(runtimeId) {
            return syncFromStorage(runtimeId);
        },
        get(runtimeId) {
            syncFromStorage(runtimeId);
            return cache.get(runtimeId);
        },
        set(runtimeId, value) {
            const text = value === undefined || value === null ? '' : String(value);
            cache.set(runtimeId, text);
            const key = ownerStillMatches() && keyForRuntime?.(runtimeId);
            const saved = Boolean(key) && writeDraftRaw(key, text, storage);
            onWrite?.(runtimeId, saved);
            return this;
        },
        delete(runtimeId) {
            const had = cache.delete(runtimeId);
            if (ownerStillMatches()) {
                const key = keyForRuntime?.(runtimeId);
                if (key) removeDraftRaw(key, storage);
            }
            return had;
        },
        clear() {
            if (ownerStillMatches()) {
                for (const runtimeId of cache.keys()) {
                    const key = keyForRuntime?.(runtimeId);
                    if (key) removeDraftRaw(key, storage);
                }
            }
            cache.clear();
        },
        get size() {
            return cache.size;
        },
        keys() {
            return cache.keys();
        },
        values() {
            return cache.values();
        },
        entries() {
            return cache.entries();
        },
        [Symbol.iterator]() {
            return cache[Symbol.iterator]();
        },
    };
}

export function createGameDraftController({
    levelId,
    getRevisionId,
    getSession,
    isSessionInvalid = () => false,
    storage,
    onUnsavedChange,
}) {
    const unsaved = new Set();
    const track = (id, saved) => {
        const wasUnsaved = unsaved.size > 0;
        if (saved) unsaved.delete(id);
        else unsaved.add(id);
        if (wasUnsaved !== (unsaved.size > 0)) onUnsavedChange?.(!wasUnsaved);
        return saved;
    };
    const initialOwnerSegment = gameDraftOwnerSegment(getSession?.());
    const ownerStillMatches = () =>
        !isSessionInvalid() && gameDraftOwnerSegment(getSession?.()) === initialOwnerSegment;
    const scope = (runtimeId) => ({
        session: getSession?.(),
        levelId,
        revisionId: getRevisionId?.(),
        ...(runtimeId !== undefined ? { runtimeId } : {}),
    });

    const patternDrafts = createScopedDraftMap({
        onWrite: (id, saved) => track(`pattern:${id}`, saved),
        keyForRuntime: (runtimeId) => gamePatternDraftKey(scope(runtimeId)),
        ownerStillMatches,
        storage,
    });
    const codeDrafts = createScopedDraftMap({
        onWrite: (id, saved) => track(`code:${id}`, saved),
        keyForRuntime: (runtimeId) => gameCodeDraftKey(scope(runtimeId)),
        ownerStillMatches,
        storage,
    });

    return {
        patternDrafts,
        codeDrafts,
        ownerSegment: initialOwnerSegment,
        ownerStillMatches,
        sysDesignKey: () => gameDraftKey(scope()),
        codeKey: (runtimeId) => gameCodeDraftKey(scope(runtimeId)),
        patternKey: (runtimeId) => gamePatternDraftKey(scope(runtimeId)),
        readSysDesign: () => readGameDraft(gameDraftKey(scope()), storage),
        writeSysDesign: (json) => track('design', ownerStillMatches() && writeGameDraft(gameDraftKey(scope()), json, storage)),
        removeSysDesign: () => track('design', ownerStillMatches() && removeGameDraft(gameDraftKey(scope()), storage)),
        readCode: (runtimeId) => readGameDraft(gameCodeDraftKey(scope(runtimeId)), storage),
        writeCode: (runtimeId, value) =>
            ownerStillMatches() ? writeGameDraft(gameCodeDraftKey(scope(runtimeId)), value, storage) : false,
        readPattern: (runtimeId) => readGameDraft(gamePatternDraftKey(scope(runtimeId)), storage),
        writePattern: (runtimeId, value) =>
            ownerStillMatches() ? writeGameDraft(gamePatternDraftKey(scope(runtimeId)), value, storage) : false,
    };
}

/**
 * Generic namespaced draft store factory for any pillar.
 */
export function createDraftStore({
    pillar = 'workspace',
    version = DRAFT_STORE_VERSION,
    storage,
    keepPerProblem = DRAFT_KEEP_DEFAULT,
} = {}) {
    const keyFor = (scope = {}) =>
        draftNamespaceKey({
            pillar,
            version,
            domainId: scope.domainId ?? scope.session?.domainId ?? 'default',
            userId: scope.userId ?? scope.session?.user?.id ?? scope.session?.userId ?? 'guest',
            problemId: scope.problemId ?? scope.levelId,
            revisionId: scope.revisionId ?? 'unknown',
            runtimeId: scope.runtimeId,
            kind: scope.kind,
        });

    return {
        pillar,
        version,
        keepPerProblem,
        key: keyFor,
        read: (scope) => readDraftRaw(keyFor(scope), storage),
        write: (scope, value) => writeDraftRaw(keyFor(scope), value, storage),
        remove: (scope) => removeDraftRaw(keyFor(scope), storage),
    };
}
