import { ObjectId } from 'mongodb';
import type { CreateIndexesOptions, IndexSpecification } from 'mongodb';
import type { CollectionLike, CursorLike, Store } from './types.ts';
import {
    cloneValue,
    compareBySort,
    compareValues,
    equalValues,
    getPath,
    isPlainConditionObject,
    matchesFilter,
    projectDoc,
    setPath,
    catalogTagMatches,
    type IndexDef,
} from './query.ts';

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
