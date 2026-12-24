import { ObjectId } from 'mongodb';

// Catalog tags are exact labels, not regular expressions. Only filter input is trimmed;
// stored labels remain exact apart from case in the browser, MemoryStore and MongoStore.
export function normalizeCatalogTag(value: unknown): string {
    return String(value ?? '').trim().toLowerCase();
}

export function catalogTagMatches(tags: unknown, expected: unknown): boolean {
    const needle = normalizeCatalogTag(expected);
    if (!needle) return true;
    return Array.isArray(tags) && tags.some((tag) => String(tag).toLowerCase() === needle);
}

export function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cloneValue(value: any): any {
    if (value instanceof ObjectId) return new ObjectId(value.toHexString());
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        const out: Record<string, any> = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) out[k] = cloneValue(v);
        }
        return out;
    }
    return value;
}

export function getPath(doc: any, path: string): any {
    return path.split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), doc);
}

export function setPath(doc: any, path: string, value: any, remove = false) {
    const parts = path.split('.');
    const tail = parts.pop()!;
    let cur = doc;
    for (const part of parts) {
        if (cur[part] == null || typeof cur[part] !== 'object') cur[part] = {};
        cur = cur[part];
    }
    if (remove) delete cur[tail];
    else cur[tail] = cloneValue(value);
}

export function equalValues(a: any, b: any): boolean {
    if (a instanceof ObjectId || b instanceof ObjectId) {
        return String(a) === String(b);
    }
    if (a instanceof Date || b instanceof Date) {
        return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    }
    return a === b;
}

export function compareValues(a: any, b: any): number {
    const norm = (v: any) => (v instanceof Date ? v.getTime() : v instanceof ObjectId ? v.toHexString() : v);
    const va = norm(a);
    const vb = norm(b);
    if (va === vb) return 0;
    if (va === undefined || va === null) return -1;
    if (vb === undefined || vb === null) return 1;
    return va < vb ? -1 : 1;
}

export function compareBySort(a: any, b: any, sort: Record<string, 1 | -1> = {}): number {
    for (const [path, direction] of Object.entries(sort)) {
        const compared = compareValues(getPath(a, path), getPath(b, path));
        if (compared !== 0) return direction === 1 ? compared : -compared;
    }
    return 0;
}

export function isPlainConditionObject(expected: any): boolean {
    return (
        expected !== null &&
        typeof expected === 'object' &&
        !(expected instanceof ObjectId) &&
        !(expected instanceof Date) &&
        !Array.isArray(expected) &&
        !(expected instanceof RegExp)
    );
}

function matchScalarOrArray(actual: any, expected: any): boolean {
    if (isPlainConditionObject(expected)) {
        const ops = Object.entries(expected);
        const isOperatorObj = ops.some(([k]) => k.startsWith('$'));
        if (isOperatorObj) {
            if ('$regex' in expected) {
                const flags = typeof expected.$options === 'string' ? expected.$options : '';
                const re = expected.$regex instanceof RegExp ? expected.$regex : new RegExp(expected.$regex, flags);
                if (Array.isArray(actual)) return actual.some((item) => typeof item === 'string' && re.test(item));
                return typeof actual === 'string' && re.test(actual);
            }
            return ops.every(([op, val]) => {
                switch (op) {
                    case '$exists':
                        return (actual !== undefined) === Boolean(val);
                    case '$in':
                        return Array.isArray(val) && (Array.isArray(actual)
                            ? actual.some((item) => val.some((v) => equalValues(item, v)))
                            : val.some((v) => equalValues(actual, v)));
                    case '$lt':
                        return actual !== undefined && compareValues(actual, val) < 0;
                    case '$lte':
                        return actual !== undefined && compareValues(actual, val) <= 0;
                    case '$gt':
                        return actual !== undefined && compareValues(actual, val) > 0;
                    case '$gte':
                        return actual !== undefined && compareValues(actual, val) >= 0;
                    case '$ne':
                        return Array.isArray(actual)
                            ? !actual.some((item) => equalValues(item, val))
                            : !equalValues(actual, val);
                    case '$options':
                        return true;
                    default:
                        return false;
                }
            });
        }
    }
    if (Array.isArray(actual) && !Array.isArray(expected)) {
        return actual.some((item) => equalValues(item, expected));
    }
    return equalValues(actual, expected);
}

export function matchesFilter(doc: any, filter: Record<string, any> = {}): boolean {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return Array.isArray(expected) && expected.some((branch) => matchesFilter(doc, branch));
        if (key === '$and') return Array.isArray(expected) && expected.every((branch) => matchesFilter(doc, branch));
        const actual = getPath(doc, key);
        return matchScalarOrArray(actual, expected);
    });
}

export function projectDoc(doc: any, projection?: Record<string, 0 | 1>): any {
    if (!projection) return cloneValue(doc);
    const entries = Object.entries(projection);
    if (!entries.length) return cloneValue(doc);
    const includes = entries.filter(([, v]) => v === 1).map(([k]) => k);
    if (includes.length) {
        const out: Record<string, any> = {};
        if (projection._id !== 0 && doc._id !== undefined) out._id = cloneValue(doc._id);
        for (const field of includes) {
            const val = getPath(doc, field);
            if (val !== undefined) setPath(out, field, val);
        }
        return out;
    }
    const copy = cloneValue(doc);
    for (const [k, v] of entries) {
        if (v === 0) setPath(copy, k, null, true);
    }
    return copy;
}

export interface IndexDef {
    keys: Record<string, any>;
    unique: boolean;
    expireAfterSeconds?: number;
}
