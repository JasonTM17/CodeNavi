import { MongoClient, ObjectId } from 'mongodb';
import type { Collection, Db, IndexSpecification, CreateIndexesOptions } from 'mongodb';

export { ObjectId };

export interface CursorLike<T = any> {
    project(fields: Record<string, 0 | 1>): CursorLike<T>;
    collation(options: { locale: string }): CursorLike<T>;
    sort(order: Record<string, 1 | -1>): CursorLike<T>;
    skip(n: number): CursorLike<T>;
    limit(n: number): CursorLike<T>;
    toArray(): Promise<T[]>;
}

export interface CollectionLike<T = any> {
    collectionName: string;
    createIndex(keys: IndexSpecification, options?: CreateIndexesOptions): Promise<unknown>;
    findOne(filter: Record<string, any>, options?: { projection?: Record<string, 0 | 1> }): Promise<T | null>;
    insertOne(doc: Record<string, any>): Promise<{ insertedId: any }>;
    updateOne(
        filter: Record<string, any>,
        update: Record<string, any>,
        options?: { upsert?: boolean },
    ): Promise<{ matchedCount: number; modifiedCount: number; upsertedId?: any }>;
    findOneAndUpdate(
        filter: Record<string, any>,
        update: Record<string, any>,
        options?: { returnDocument?: 'before' | 'after'; upsert?: boolean; sort?: Record<string, 1 | -1> },
    ): Promise<T | null>;
    countDocuments(filter?: Record<string, any>): Promise<number>;
    deleteMany(filter: Record<string, any>): Promise<{ deletedCount?: number }>;
    deleteOne(filter: Record<string, any>): Promise<{ deletedCount?: number }>;
    find(filter?: Record<string, any>): CursorLike<T>;
    aggregate(pipeline: Record<string, any>[]): { toArray(): Promise<any[]> };
}

export interface Store {
    readonly kind: 'memory' | 'mongo';
    collection<T = any>(name: string): CollectionLike<T>;
    catalogQuery(params: {
        domainId: string;
        uid: number;
        includeHidden: boolean;
        q?: string;
        tag?: string;
        difficulty?: string;
        mode?: string;
        progress?: string;
        page: number;
        pageSize: number;
    }): Promise<{ items: any[]; total: number }>;
    ping(): Promise<void>;
    close(): Promise<void>;
}

// Catalog tags are exact labels, not regular expressions. Only filter input is trimmed;
// stored labels remain exact apart from case in the browser, MemoryStore and MongoStore.
function normalizeCatalogTag(value: unknown): string {
    return String(value ?? '').trim().toLowerCase();
}

function catalogTagMatches(tags: unknown, expected: unknown): boolean {
    const needle = normalizeCatalogTag(expected);
    if (!needle) return true;
    return Array.isArray(tags) && tags.some((tag) => String(tag).toLowerCase() === needle);
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cloneValue(value: any): any {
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

function getPath(doc: any, path: string): any {
    return path.split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), doc);
}

function setPath(doc: any, path: string, value: any, remove = false) {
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

function equalValues(a: any, b: any): boolean {
    if (a instanceof ObjectId || b instanceof ObjectId) {
        return String(a) === String(b);
    }
    if (a instanceof Date || b instanceof Date) {
        return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    }
    return a === b;
}

function compareValues(a: any, b: any): number {
    const norm = (v: any) => (v instanceof Date ? v.getTime() : v instanceof ObjectId ? v.toHexString() : v);
    const va = norm(a);
    const vb = norm(b);
    if (va === vb) return 0;
    if (va === undefined || va === null) return -1;
    if (vb === undefined || vb === null) return 1;
    return va < vb ? -1 : 1;
}

function compareBySort(a: any, b: any, sort: Record<string, 1 | -1> = {}): number {
    for (const [path, direction] of Object.entries(sort)) {
        const compared = compareValues(getPath(a, path), getPath(b, path));
        if (compared !== 0) return direction === 1 ? compared : -compared;
    }
    return 0;
}

function isPlainConditionObject(expected: any): boolean {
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

function projectDoc(doc: any, projection?: Record<string, 0 | 1>): any {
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

interface IndexDef {
    keys: Record<string, any>;
    unique: boolean;
    expireAfterSeconds?: number;
}

export class MemoryCollection<T = any> implements CollectionLike<T> {
    public docs: any[] = [];
    public failure: Error | null = null;
    private indexes: IndexDef[] = [];
    public readonly collectionName: string;

    constructor(collectionName: string) {
        this.collectionName = collectionName;
    }

    async createIndex(keys: IndexSpecification, options: CreateIndexesOptions = {}): Promise<void> {
        const keyMap = typeof keys === 'string' ? { [keys]: 1 } : (keys as Record<string, any>);
        if (options.expireAfterSeconds !== undefined && (!Number.isFinite(options.expireAfterSeconds) || options.expireAfterSeconds < 0)) {
            throw new Error('expireAfterSeconds must be a finite non-negative number');
        }
        if (options.unique || typeof options.expireAfterSeconds === 'number') {
            this.indexes.push({ keys: keyMap, unique: Boolean(options.unique), expireAfterSeconds: options.expireAfterSeconds });
        }
    }

    private purgeExpired() {
        const ttlIndexes = this.indexes.filter((idx) => typeof idx.expireAfterSeconds === 'number');
        if (ttlIndexes.length === 0) return;
        const now = Date.now();
        this.docs = this.docs.filter((doc) => ttlIndexes.every((idx) => {
            const field = Object.keys(idx.keys)[0];
            const value = getPath(doc, field);
            const dates = value instanceof Date ? [value] : Array.isArray(value) ? value.filter((entry) => entry instanceof Date) : [];
            if (dates.length === 0) return true;
            return Math.min(...dates.map((dated) => dated.getTime())) + idx.expireAfterSeconds! * 1000 > now;
        }));
    }

    private assertUnique(candidate: any, ignoreDoc?: any) {
        for (const idx of this.indexes) {
            if (!idx.unique) continue;
            const fields = Object.keys(idx.keys);
            const conflict = this.docs.some((existing) => {
                if (existing === ignoreDoc) return false;
                return fields.every((field) => equalValues(getPath(existing, field), getPath(candidate, field)));
            });
            if (conflict) {
                throw Object.assign(new Error(`E11000 duplicate key error collection: ${this.collectionName}`), {
                    code: 11000,
                });
            }
        }
    }

    async findOne(filter: Record<string, any>, options?: { projection?: Record<string, 0 | 1> }): Promise<T | null> {
        this.purgeExpired();
        const found = this.docs.find((d) => matchesFilter(d, filter));
        return found ? projectDoc(found, options?.projection) : null;
    }

    async insertOne(doc: Record<string, any>): Promise<{ insertedId: any }> {
        this.purgeExpired();
        if (this.failure) {
            const err = this.failure;
            this.failure = null;
            throw err;
        }
        const saved = cloneValue(doc);
        if (saved._id === undefined) saved._id = new ObjectId();
        if (this.docs.some((existing) => equalValues(existing._id, saved._id))) {
            throw Object.assign(new Error(`E11000 duplicate _id in ${this.collectionName}`), { code: 11000 });
        }
        this.assertUnique(saved);
        this.docs.push(saved);
        return { insertedId: cloneValue(saved._id) };
    }

    private applyUpdate(doc: any, update: Record<string, any>, inserted: boolean) {
        if (inserted && update.$setOnInsert) {
            for (const [k, v] of Object.entries(update.$setOnInsert)) setPath(doc, k, v);
        }
        if (update.$set) {
            for (const [k, v] of Object.entries(update.$set)) setPath(doc, k, v);
        }
        if (update.$inc) {
            for (const [k, v] of Object.entries(update.$inc)) {
                setPath(doc, k, (Number(getPath(doc, k)) || 0) + Number(v));
            }
        }
        if (update.$unset) {
            for (const k of Object.keys(update.$unset)) setPath(doc, k, null, true);
        }
    }

    async updateOne(
        filter: Record<string, any>,
        update: Record<string, any>,
        options: { upsert?: boolean } = {},
    ): Promise<{ matchedCount: number; modifiedCount: number; upsertedId?: any }> {
        if (this.failure) {
            const err = this.failure;
            this.failure = null;
            throw err;
        }
        this.purgeExpired();
        let target = this.docs.find((d) => matchesFilter(d, filter));
        let inserted = false;
        if (!target && options.upsert) {
            target = {};
            for (const [k, v] of Object.entries(filter)) {
                if (!k.startsWith('$') && (!isPlainConditionObject(v) || !Object.keys(v).some((x) => x.startsWith('$')))) {
                    setPath(target, k, v);
                }
            }
            this.applyUpdate(target, update, true);
            if (target._id === undefined) target._id = new ObjectId();
            this.assertUnique(target);
            this.docs.push(target);
            inserted = true;
            return { matchedCount: 0, modifiedCount: 1, upsertedId: cloneValue(target._id) };
        }
        if (!target) return { matchedCount: 0, modifiedCount: 0 };
        const candidate = cloneValue(target);
        this.applyUpdate(candidate, update, false);
        this.assertUnique(candidate, target);
        Object.keys(target).forEach((k) => delete target[k]);
        Object.assign(target, candidate);
        return { matchedCount: 1, modifiedCount: 1 };
    }

    async findOneAndUpdate(
        filter: Record<string, any>,
        update: Record<string, any>,
        options: { returnDocument?: 'before' | 'after'; upsert?: boolean; sort?: Record<string, 1 | -1> } = {},
    ): Promise<T | null> {
        this.purgeExpired();
        let target: any;
        if (options.sort) {
            target = this.docs.filter((d) => matchesFilter(d, filter)).sort((a, b) => compareBySort(a, b, options.sort))[0];
        } else {
            target = this.docs.find((d) => matchesFilter(d, filter));
        }
        if (!target) {
            if (!options.upsert) return null;
            target = {};
            for (const [k, v] of Object.entries(filter)) {
                if (!k.startsWith('$') && (!isPlainConditionObject(v) || !Object.keys(v).some((x) => x.startsWith('$')))) {
                    setPath(target, k, v);
                }
            }
            this.applyUpdate(target, update, true);
            if (target._id === undefined) target._id = new ObjectId();
            this.assertUnique(target);
            this.docs.push(target);
            return options.returnDocument === 'before' ? null : cloneValue(target);
        }
        const before = cloneValue(target);
        const candidate = cloneValue(target);
        this.applyUpdate(candidate, update, false);
        this.assertUnique(candidate, target);
        Object.keys(target).forEach((k) => delete target[k]);
        Object.assign(target, candidate);
        return options.returnDocument === 'before' ? before : cloneValue(target);
    }

    async countDocuments(filter: Record<string, any> = {}): Promise<number> {
        this.purgeExpired();
        return this.docs.filter((d) => matchesFilter(d, filter)).length;
    }

    async deleteMany(filter: Record<string, any>): Promise<{ deletedCount: number }> {
        this.purgeExpired();
        const before = this.docs.length;
        this.docs = this.docs.filter((d) => !matchesFilter(d, filter));
        return { deletedCount: before - this.docs.length };
    }

    async deleteOne(filter: Record<string, any>): Promise<{ deletedCount: number }> {
        this.purgeExpired();
        const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
        if (idx < 0) return { deletedCount: 0 };
        this.docs.splice(idx, 1);
        return { deletedCount: 1 };
    }

    find(filter: Record<string, any> = {}): CursorLike<T> {
        this.purgeExpired();
        const docs = this.docs;
        let projection: Record<string, 0 | 1> | undefined;
        let sortOrder: Record<string, 1 | -1> | undefined;
        let skipCount = 0;
        let limitCount = Infinity;

        const cursor: CursorLike<T> = {
            project(fields) {
                projection = fields;
                return cursor;
            },
            collation() {
                return cursor;
            },
            sort(order) {
                sortOrder = order;
                return cursor;
            },
            skip(n) {
                skipCount = Math.max(0, n);
                return cursor;
            },
            limit(n) {
                limitCount = Math.max(0, n);
                return cursor;
            },
            async toArray() {
                let rows = docs.filter((d) => matchesFilter(d, filter));
                if (sortOrder) {
                    const orderEntries = Object.entries(sortOrder);
                    rows = rows.toSorted((left, right) => {
                        for (const [field, dir] of orderEntries) {
                            const cmp = compareValues(getPath(left, field), getPath(right, field));
                            if (cmp !== 0) return cmp * dir;
                        }
                        return 0;
                    });
                }
                if (skipCount > 0) rows = rows.slice(skipCount);
                if (Number.isFinite(limitCount)) rows = rows.slice(0, limitCount);
                return rows.map((row) => projectDoc(row, projection));
            },
        };
        return cursor;
    }

    aggregate(): { toArray(): Promise<any[]> } {
        throw new Error('MemoryCollection.aggregate is not directly supported; use Store.catalogQuery');
    }
}

export class MemoryStore implements Store {
    public readonly kind = 'memory' as const;
    private collections = new Map<string, MemoryCollection<any>>();

    collection<T = any>(name: string): MemoryCollection<T> {
        let coll = this.collections.get(name);
        if (!coll) {
            coll = new MemoryCollection<T>(name);
            this.collections.set(name, coll);
        }
        return coll;
    }

    async catalogQuery(params: {
        domainId: string;
        uid: number;
        includeHidden: boolean;
        q?: string;
        tag?: string;
        difficulty?: string;
        mode?: string;
        progress?: string;
        page: number;
        pageSize: number;
    }): Promise<{ items: any[]; total: number }> {
        const problems = this.collection('problems').docs;
        const publications = this.collection('codenavi.publications').docs;
        const revisions = this.collection('codenavi.revisions').docs;
        const records = this.collection('records').docs;
        const bookmarks = this.collection('bookmarks').docs;

        const pubByPid = new Map<number, any>();
        for (const pub of publications) {
            if (pub.domainId === params.domainId && pub.revisionId) {
                pubByPid.set(pub.problemId, pub);
            }
        }
        const revById = new Map<string, any>();
        for (const rev of revisions) {
            revById.set(String(rev._id), rev);
        }
        const bookmarkSet = new Set<number>();
        for (const bm of bookmarks) {
            if (bm.domainId === params.domainId && bm.uid === params.uid && bm.star) {
                bookmarkSet.add(bm.pid);
            }
        }

        const qLower = params.q ? params.q.toLowerCase() : '';
        const items: any[] = [];

        for (const pdoc of problems) {
            if (pdoc.domainId !== params.domainId) continue;
            if (!params.includeHidden && pdoc.hidden === true && pdoc.owner !== params.uid) continue;

            const pub = pubByPid.get(pdoc.docId);
            if (!pub) continue;
            const rev = revById.get(String(pub.revisionId));
            if (!rev || rev.status !== 'published') continue;

            const m = rev.manifest;
            if (qLower && !String(m.title || '').toLowerCase().includes(qLower)) continue;
            if (!catalogTagMatches(m.tags, params.tag)) continue;
            if (params.difficulty && m.difficulty !== params.difficulty) continue;
            if (params.mode && m.mode !== params.mode) continue;

            const userSubs = records.filter(
                (r) =>
                    r.domainId === params.domainId &&
                    r.uid === params.uid &&
                    r.pid === pdoc.docId &&
                    r.codenavi?.purpose === 'submit',
            );
            let progress: 'unattempted' | 'attempted' | 'solved' = 'unattempted';
            let bestStars = 0;
            if (userSubs.length > 0) {
                const hasAc = userSubs.some(
                    (r) => r.codenavi?.lifecycle === 'finished' && r.codenavi?.verdict === 'AC',
                );
                progress = hasAc ? 'solved' : 'attempted';
                for (const r of userSubs) {
                    if (
                        r.codenavi?.lifecycle === 'finished' &&
                        r.codenavi?.verdict === 'AC' &&
                        Number.isSafeInteger(r.codenavi?.stars) &&
                        r.codenavi.stars > bestStars &&
                        r.codenavi.stars <= 3
                    ) {
                        bestStars = r.codenavi.stars;
                    }
                }
            }
            if (params.progress && progress !== params.progress) continue;

            items.push({
                pdoc,
                revision: rev,
                progress,
                bestStars,
                bookmarked: bookmarkSet.has(pdoc.docId),
            });
        }

        items.sort((a, b) => a.pdoc.docId - b.pdoc.docId);
        const total = items.length;
        const start = (params.page - 1) * params.pageSize;
        return { items: items.slice(start, start + params.pageSize), total };
    }

    async ping(): Promise<void> {}

    async close(): Promise<void> {}
}

export class MongoStore implements Store {
    public readonly kind = 'mongo' as const;
    public readonly db: Db;
    private readonly client?: MongoClient;

    constructor(db: Db, client?: MongoClient) {
        this.db = db;
        this.client = client;
    }

    static async connect(uri: string, dbName?: string): Promise<MongoStore> {
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
        await client.connect();
        const db = dbName ? client.db(dbName) : client.db();
        return new MongoStore(db, client);
    }

    collection<T = any>(name: string): CollectionLike<T> {
        return this.db.collection(name) as unknown as Collection<any> as unknown as CollectionLike<T>;
    }

    async catalogQuery(params: {
        domainId: string;
        uid: number;
        includeHidden: boolean;
        q?: string;
        tag?: string;
        difficulty?: string;
        mode?: string;
        progress?: string;
        page: number;
        pageSize: number;
    }): Promise<{ items: any[]; total: number }> {
        const match: Record<string, any> = { domainId: params.domainId };
        if (!params.includeHidden) {
            match.$or = [{ hidden: { $ne: true } }, { owner: params.uid }];
        }
        const contentMatch: Record<string, any> = { 'revision.status': 'published' };
        if (params.q) {
            const escaped = escapeRegExp(params.q);
            contentMatch['revision.manifest.title'] = { $regex: escaped, $options: 'i' };
        }
        const tag = normalizeCatalogTag(params.tag);
        if (tag) {
            contentMatch['revision.manifest.tags'] = { $regex: `^${escapeRegExp(tag)}$`, $options: 'i' };
        }
        if (params.difficulty) contentMatch['revision.manifest.difficulty'] = params.difficulty;
        if (params.mode) contentMatch['revision.manifest.mode'] = params.mode;

        const pipeline: Record<string, any>[] = [
            { $match: match },
            {
                $lookup: {
                    from: 'codenavi.publications',
                    let: { pid: '$docId' },
                    pipeline: [{ $match: { domainId: params.domainId, $expr: { $eq: ['$problemId', '$$pid'] } } }],
                    as: 'publication',
                },
            },
            { $unwind: '$publication' },
            {
                $lookup: {
                    from: 'codenavi.revisions',
                    localField: 'publication.revisionId',
                    foreignField: '_id',
                    as: 'revision',
                },
            },
            { $unwind: '$revision' },
            { $match: contentMatch },
            {
                $lookup: {
                    from: 'records',
                    let: { pid: '$docId' },
                    pipeline: [
                        {
                            $match: {
                                domainId: params.domainId,
                                uid: params.uid,
                                'codenavi.purpose': 'submit',
                                $expr: { $eq: ['$pid', '$$pid'] },
                            },
                        },
                        {
                            $group: {
                                _id: null,
                                solved: {
                                    $max: {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $eq: ['$codenavi.lifecycle', 'finished'] },
                                                    { $eq: ['$codenavi.verdict', 'AC'] },
                                                ],
                                            },
                                            1,
                                            0,
                                        ],
                                    },
                                },
                                bestStars: {
                                    $max: {
                                        $cond: [
                                            {
                                                $and: [
                                                    { $eq: ['$codenavi.lifecycle', 'finished'] },
                                                    { $eq: ['$codenavi.verdict', 'AC'] },
                                                ],
                                            },
                                            { $ifNull: ['$codenavi.stars', 0] },
                                            0,
                                        ],
                                    },
                                },
                            },
                        },
                    ],
                    as: 'learning',
                },
            },
            {
                $set: {
                    progress: {
                        $cond: [
                            { $gt: [{ $size: '$learning' }, 0] },
                            { $cond: [{ $eq: [{ $arrayElemAt: ['$learning.solved', 0] }, 1] }, 'solved', 'attempted'] },
                            'unattempted',
                        ],
                    },
                    bestStars: { $ifNull: [{ $arrayElemAt: ['$learning.bestStars', 0] }, 0] },
                },
            },
        ];
        if (params.progress) pipeline.push({ $match: { progress: params.progress } });
        pipeline.push(
            { $sort: { docId: 1 } },
            {
                $facet: {
                    items: [{ $skip: (params.page - 1) * params.pageSize }, { $limit: params.pageSize }],
                    total: [{ $count: 'count' }],
                },
            },
        );
        const [result] = await this.db.collection('problems').aggregate(pipeline).toArray();
        const rawItems = result?.items || [];
        const bookmarkColl = this.db.collection('bookmarks');
        const pids = rawItems.map((item: any) => item.docId);
        const bookmarkDocs = pids.length
            ? await bookmarkColl.find({ domainId: params.domainId, uid: params.uid, pid: { $in: pids }, star: true }).toArray()
            : [];
        const bookmarkSet = new Set(bookmarkDocs.map((b: any) => b.pid));

        return {
            items: rawItems.map((item: any) => ({
                pdoc: item,
                revision: item.revision,
                progress: item.progress,
                bestStars: item.bestStars || 0,
                bookmarked: bookmarkSet.has(item.docId),
            })),
            total: result?.total?.[0]?.count || 0,
        };
    }

    async ping(): Promise<void> {
        await this.db.admin().ping();
    }

    async close(): Promise<void> {
        if (this.client) await this.client.close();
    }
}
