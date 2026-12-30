/**
 * Guarded browser storage port for CodeNavi frontend (SSOT).
 *
 * All runtime localStorage reads, writes, and removals in apps/web/src/ route
 * through this module (via draft-store.mjs) so blocked privacy modes and Node
 * unit tests with injected storage adapters degrade safely without throwing.
 *
 * Layer contract (folder-layout.test.mjs): core/state/ stays free of DOM/UI/HTTP/features.
 */

export function resolveDraftStorage(storageLike) {
    if (storageLike !== undefined) return storageLike;
    try {
        return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
            ? globalThis.localStorage
            : (typeof localStorage !== 'undefined' ? localStorage : null);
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

export function readStorageValue(key, storageLike) {
    return readDraftRaw(key, storageLike);
}

export function writeStorageValue(key, value, storageLike) {
    return writeDraftRaw(key, value, storageLike);
}

export function removeStorageValue(key, storageLike) {
    return removeDraftRaw(key, storageLike);
}
