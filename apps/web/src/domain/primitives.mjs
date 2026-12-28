/**
 * Pure object, immutability, and typed-error primitives shared across web
 * domain modules. Zero DOM, fetch, storage, or internal imports.
 */

/** True only for plain `{}` or `Object.create(null)` records. */
export function plain(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

/** Recursively freeze arrays and plain objects while returning non-plain values as-is. */
export function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (plain(value)) {
        for (const child of Object.values(value)) deepFreeze(child);
        return Object.freeze(value);
    }
    return value;
}

/** Throw an Error tagged with `code` and optional extra detail properties. */
export function fail(code, details = null) {
    const error = new Error(code);
    error.code = code;
    if (details) Object.assign(error, details);
    throw error;
}
