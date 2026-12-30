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

export const AUTHOR_DRAFT_VERSION = 1;
export const AUTHOR_DRAFT_PREFIX = 'codenavi:author:draft:1';
export const MAX_DRAFT_RAW_BYTES = 1024 * 1024;

const AUTHOR_TEXT_FIELDS = ['title', 'statementVi', 'statementEn', 'raw', 'existingProblem'];

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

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

export function resolveDraftStorage(storageLike) {
    if (storageLike !== undefined) return storageLike;
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

export function readDraftRaw(key, storageLike) {
    const target = resolveDraftStorage(storageLike);
    if (!key || !target) return null;
    try {
        let value = null;
        if (typeof target.getItem === 'function') value = target.getItem(key);
        else if (typeof target.get === 'function') value = target.get(key);
        return typeof value === 'string' ? value : null;
    } catch {
        return null;
    }
}

export function writeDraftRaw(key, value, storageLike) {
    const target = resolveDraftStorage(storageLike);
    if (!key || !target) return false;
    try {
        if (typeof target.setItem === 'function') {
            target.setItem(key, value);
            return true;
        }
        if (typeof target.set === 'function') {
            return target.set(key, value) !== false;
        }
        return false;
    } catch {
        return false;
    }
}

export function removeDraftRaw(key, storageLike) {
    const target = resolveDraftStorage(storageLike);
    if (!key || !target) return false;
    try {
        if (typeof target.removeItem === 'function') {
            target.removeItem(key);
            return true;
        }
        if (typeof target.remove === 'function') {
            return target.remove(key) !== false;
        }
        return false;
    } catch {
        return false;
    }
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
export function createScopedDraftMap({ keyForRuntime, ownerStillMatches = () => true, storage } = {}) {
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
            if (ownerStillMatches()) {
                const key = keyForRuntime?.(runtimeId);
                if (key) writeDraftRaw(key, text, storage);
            }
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
}) {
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
        keyForRuntime: (runtimeId) => gamePatternDraftKey(scope(runtimeId)),
        ownerStillMatches,
        storage,
    });
    const codeDrafts = createScopedDraftMap({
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
        writeSysDesign: (json) => (ownerStillMatches() ? writeGameDraft(gameDraftKey(scope()), json, storage) : false),
        removeSysDesign: () => (ownerStillMatches() ? removeGameDraft(gameDraftKey(scope()), storage) : false),
        readCode: (runtimeId) => readGameDraft(gameCodeDraftKey(scope(runtimeId)), storage),
        writeCode: (runtimeId, value) =>
            ownerStillMatches() ? writeGameDraft(gameCodeDraftKey(scope(runtimeId)), value, storage) : false,
        readPattern: (runtimeId) => readGameDraft(gamePatternDraftKey(scope(runtimeId)), storage),
        writePattern: (runtimeId, value) =>
            ownerStillMatches() ? writeGameDraft(gamePatternDraftKey(scope(runtimeId)), value, storage) : false,
    };
}

// ---------------------------------------------------------------------------
// Authoring drafts
// ---------------------------------------------------------------------------

function normalizeProblemId(value) {
    const id = Number(value);
    return /^[1-9]\d*$/.test(String(value ?? '').trim()) && Number.isSafeInteger(id) ? id : null;
}

export function authorDraftTarget(targetInfo) {
    const info = isObject(targetInfo) ? targetInfo : {};
    const problemId = normalizeProblemId(info.problemId);
    if (problemId === null) return 'new';
    if (hasValue(info.revisionId)) {
        return `${problemId}:${encodeURIComponent(String(info.revisionId))}`;
    }
    return String(problemId);
}

export function authorDraftKey(targetInfo) {
    if (!isObject(targetInfo)) return null;
    const { domainId, userId } = targetInfo;
    if (!hasValue(domainId) || !hasValue(userId)) return null;
    return `${AUTHOR_DRAFT_PREFIX}:${encodeURIComponent(String(domainId))}:${encodeURIComponent(String(userId))}:${authorDraftTarget(targetInfo)}`;
}

function isValidAuthorDraft(value) {
    if (!isObject(value)) return false;
    if (value.v !== AUTHOR_DRAFT_VERSION) return false;
    if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt) || value.savedAt < 0) return false;
    if (typeof value.target !== 'string' || value.target.length === 0) return false;
    for (const field of AUTHOR_TEXT_FIELDS) {
        if (typeof value[field] !== 'string') return false;
    }
    if (utf8Bytes(value.raw) > MAX_DRAFT_RAW_BYTES) return false;
    return true;
}

export function serializeAuthorDraft(targetInfo, data = {}, now = Date.now()) {
    if (!isObject(data)) return null;
    const draft = {
        v: AUTHOR_DRAFT_VERSION,
        savedAt: typeof now === 'number' && Number.isFinite(now) && now >= 0 ? now : Date.now(),
        target: authorDraftTarget(targetInfo),
    };
    for (const field of AUTHOR_TEXT_FIELDS) {
        const value = data[field];
        if (value === undefined || value === null) draft[field] = '';
        else if (typeof value === 'string') draft[field] = value;
        else return null;
    }
    if (!isValidAuthorDraft(draft)) return null;
    try {
        return JSON.stringify(draft);
    } catch {
        return null;
    }
}

export function parseAuthorDraft(text, expectedTarget) {
    if (typeof text !== 'string' || !text) return null;
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isValidAuthorDraft(value)) return null;
    const expected =
        typeof expectedTarget === 'string'
            ? expectedTarget
            : isObject(expectedTarget)
              ? authorDraftTarget(expectedTarget)
              : null;
    if (expected !== null && value.target !== expected) return null;
    return {
        v: AUTHOR_DRAFT_VERSION,
        savedAt: value.savedAt,
        target: value.target,
        title: value.title,
        statementVi: value.statementVi,
        statementEn: value.statementEn,
        raw: value.raw,
        existingProblem: value.existingProblem,
    };
}

export function readAuthorDraft(targetInfo, storageOverride) {
    const key = authorDraftKey(targetInfo);
    if (!key) return null;
    const text = readDraftRaw(key, storageOverride);
    return parseAuthorDraft(text, authorDraftTarget(targetInfo));
}

export function writeAuthorDraft(targetInfo, data, now = Date.now(), storageOverride) {
    if (now && typeof now === 'object') {
        storageOverride = now;
        now = Date.now();
    }
    const key = authorDraftKey(targetInfo);
    if (!key) return false;
    const serialized = serializeAuthorDraft(targetInfo, data, now);
    if (serialized === null) return false;
    return writeDraftRaw(key, serialized, storageOverride);
}

export function clearAuthorDraft(targetInfo, storageOverride) {
    const key = authorDraftKey(targetInfo);
    if (!key) return false;
    return removeDraftRaw(key, storageOverride);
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
