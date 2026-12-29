/**
 * Local unsaved-work draft helper for the Authoring view.
 * Pure serialization/key logic; storage access is lazy and never throws.
 */

export const DRAFT_VERSION = 1;
export const DRAFT_PREFIX = 'codenavi:author:draft:1';
export const MAX_DRAFT_RAW_BYTES = 1024 * 1024;

const TEXT_FIELDS = ['title', 'statementVi', 'statementEn', 'raw', 'existingProblem'];

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

function normalizeProblemId(value) {
    const id = Number(value);
    return /^[1-9]\d*$/.test(String(value ?? '').trim()) && Number.isSafeInteger(id) ? id : null;
}

function utf8Bytes(value) {
    try {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
    } catch {}
    // Conservative fallback when TextEncoder is unavailable.
    return value.length * 3;
}

function resolveStorage(explicit) {
    if (explicit) return explicit;
    try {
        if (typeof localStorage !== 'undefined' && localStorage) return localStorage;
    } catch {}
    return null;
}

/** Target identity within a key: `new`, `<problemId>` or `<problemId>:<revisionId>`. */
export function draftTarget(targetInfo) {
    const info = isObject(targetInfo) ? targetInfo : {};
    const problemId = normalizeProblemId(info.problemId);
    if (problemId === null) return 'new';
    if (hasValue(info.revisionId)) {
        return `${problemId}:${encodeURIComponent(String(info.revisionId))}`;
    }
    return String(problemId);
}

/** Scoped storage key; returns null when session identity is incomplete. */
export function draftKey(targetInfo) {
    if (!isObject(targetInfo)) return null;
    const { domainId, userId } = targetInfo;
    if (!hasValue(domainId) || !hasValue(userId)) return null;
    return `${DRAFT_PREFIX}:${encodeURIComponent(String(domainId))}:${encodeURIComponent(String(userId))}:${draftTarget(targetInfo)}`;
}

function isValidDraft(value) {
    if (!isObject(value)) return false;
    if (value.v !== DRAFT_VERSION) return false;
    if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt) || value.savedAt < 0) return false;
    if (typeof value.target !== 'string' || value.target.length === 0) return false;
    for (const field of TEXT_FIELDS) {
        if (typeof value[field] !== 'string') return false;
    }
    if (utf8Bytes(value.raw) > MAX_DRAFT_RAW_BYTES) return false;
    return true;
}

/** Serialize a versioned draft record; returns null on invalid types/oversized raw. */
export function serializeDraft(targetInfo, data = {}, now = Date.now()) {
    if (!isObject(data)) return null;
    const draft = {
        v: DRAFT_VERSION,
        savedAt: typeof now === 'number' && Number.isFinite(now) && now >= 0 ? now : Date.now(),
        target: draftTarget(targetInfo),
    };
    for (const field of TEXT_FIELDS) {
        const value = data[field];
        if (value === undefined || value === null) draft[field] = '';
        else if (typeof value === 'string') draft[field] = value;
        else return null;
    }
    if (!isValidDraft(draft)) return null;
    try {
        return JSON.stringify(draft);
    } catch {
        return null;
    }
}

/** Parse and validate a stored draft; rejects wrong version/types/target and oversized raw. */
export function parseDraft(text, expectedTarget) {
    if (typeof text !== 'string' || !text) return null;
    let value;
    try {
        value = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isValidDraft(value)) return null;
    const expected =
        typeof expectedTarget === 'string' ? expectedTarget : isObject(expectedTarget) ? draftTarget(expectedTarget) : null;
    if (expected !== null && value.target !== expected) return null;
    return {
        v: DRAFT_VERSION,
        savedAt: value.savedAt,
        target: value.target,
        title: value.title,
        statementVi: value.statementVi,
        statementEn: value.statementEn,
        raw: value.raw,
        existingProblem: value.existingProblem,
    };
}

export function readDraft(targetInfo, storageOverride) {
    const key = draftKey(targetInfo);
    if (!key) return null;
    const store = resolveStorage(storageOverride);
    if (!store) return null;
    let text;
    try {
        if (typeof store.getItem === 'function') text = store.getItem(key);
        else if (typeof store.get === 'function') text = store.get(key);
        else return null;
    } catch {
        return null;
    }
    return parseDraft(text, draftTarget(targetInfo));
}

export function writeDraft(targetInfo, data, now = Date.now(), storageOverride) {
    if (now && typeof now === 'object') {
        storageOverride = now;
        now = Date.now();
    }
    const key = draftKey(targetInfo);
    if (!key) return false;
    const store = resolveStorage(storageOverride);
    if (!store) return false;
    const serialized = serializeDraft(targetInfo, data, now);
    if (serialized === null) return false;
    try {
        if (typeof store.setItem === 'function') {
            store.setItem(key, serialized);
            return true;
        }
        if (typeof store.set === 'function') {
            return store.set(key, serialized) !== false;
        }
        return false;
    } catch {
        return false;
    }
}

export function clearDraft(targetInfo, storageOverride) {
    const key = draftKey(targetInfo);
    if (!key) return false;
    const store = resolveStorage(storageOverride);
    if (!store) return false;
    try {
        if (typeof store.removeItem === 'function') {
            store.removeItem(key);
            return true;
        }
        if (typeof store.remove === 'function') {
            return store.remove(key) !== false;
        }
        return false;
    } catch {
        return false;
    }
}
