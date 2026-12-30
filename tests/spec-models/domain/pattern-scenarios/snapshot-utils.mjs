/**
 * Pure snapshot helpers shared by offline pattern scenario models.
 * Browser-safe: no node:* imports, no environment access, no DOM, no I/O.
 */

export function isPlainObject(value) {
    if (value === null || typeof value !== 'object') return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

export function deepClone(value, seen = new Map()) {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    if (Array.isArray(value)) {
        const out = [];
        seen.set(value, out);
        for (const item of value) out.push(deepClone(item, seen));
        return out;
    }
    if (value instanceof Map) {
        const out = new Map();
        seen.set(value, out);
        for (const [k, v] of value.entries()) out.set(deepClone(k, seen), deepClone(v, seen));
        return out;
    }
    if (value instanceof Set) {
        const out = new Set();
        seen.set(value, out);
        for (const v of value.values()) out.add(deepClone(v, seen));
        return out;
    }
    const out = {};
    seen.set(value, out);
    for (const key of Object.keys(value)) out[key] = deepClone(value[key], seen);
    return out;
}

export function deepFreeze(value) {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    return Object.freeze(value);
}

export function immutableSnapshot(value) {
    return deepFreeze(deepClone(value));
}

export function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b || a === null || b === null) return false;
    if (typeof a !== 'object') return Number.isNaN(a) && Number.isNaN(b);
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
        return true;
    }
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
        if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    return true;
}
