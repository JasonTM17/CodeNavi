/**
 * Device-local draft persistence for playable Design Pattern game levels.
 * Keys are scoped by domain, account (or guest), level and runtime so drafts
 * never leak between accounts or language runtimes. Storage is best-effort:
 * blocked or full storage returns false and never breaks the editor.
 */
const PREFIX = 'codenavi:game:pattern-draft:1';
const RUNTIME_PREFIX = 'codenavi:game:pattern-runtime:1';
const MAX_DRAFT_LENGTH = 512 * 1024;

function resolveStorage(storageLike) {
    if (storageLike) return storageLike;
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

export function patternDraftKey(session, levelId, runtime) {
    const domain = encodeURIComponent(String(session?.domainId || 'default'));
    const user = session?.user?.id != null ? `u${encodeURIComponent(String(session.user.id))}` : 'guest';
    const level = encodeURIComponent(String(levelId ?? ''));
    const lang = encodeURIComponent(String(runtime ?? ''));
    return `${PREFIX}:${domain}:${user}:${level}:${lang}`;
}

export function readPatternDraft(key, storageLike) {
    const store = resolveStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(PREFIX)) return null;
    try {
        const value = store.getItem(key);
        if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DRAFT_LENGTH) return null;
        return value;
    } catch {
        return null;
    }
}

export function writePatternDraft(key, value, storageLike) {
    const store = resolveStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(PREFIX)) return false;
    const text = String(value ?? '');
    if (text.length > MAX_DRAFT_LENGTH) return false;
    try {
        store.setItem(key, text);
        return true;
    } catch {
        return false;
    }
}

export function clearPatternDraft(key, storageLike) {
    const store = resolveStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(PREFIX)) return false;
    try {
        store.removeItem(key);
        return true;
    } catch {
        return false;
    }
}

export function patternRuntimeKey(session, levelId) {
    const domain = encodeURIComponent(String(session?.domainId || 'default'));
    const user = session?.user?.id != null ? `u${encodeURIComponent(String(session.user.id))}` : 'guest';
    return `${RUNTIME_PREFIX}:${domain}:${user}:${encodeURIComponent(String(levelId ?? ''))}`;
}

export function readPatternRuntime(key, allowedRuntimes = [], storageLike) {
    const store = resolveStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(RUNTIME_PREFIX)) return null;
    try {
        const value = store.getItem(key);
        return typeof value === 'string' && allowedRuntimes.includes(value) ? value : null;
    } catch {
        return null;
    }
}

export function writePatternRuntime(key, runtime, allowedRuntimes = [], storageLike) {
    const store = resolveStorage(storageLike);
    if (!store || typeof key !== 'string' || !key.startsWith(RUNTIME_PREFIX)) return false;
    if (!allowedRuntimes.includes(runtime)) return false;
    try {
        store.setItem(key, runtime);
        return true;
    } catch {
        return false;
    }
}
