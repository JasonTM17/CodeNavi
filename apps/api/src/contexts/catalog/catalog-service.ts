import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Catalog context. Owns `problems` and `bookmarks`; every read and write of the
 * problem bank goes through this service.
 */
export class CatalogService {
    public readonly problems: CollectionLike<any>;
    public readonly bookmarks: CollectionLike<any>;
    private readonly store: Store;

    constructor(store: Store) {
        this.store = store;
        this.problems = store.collection('problems');
        this.bookmarks = store.collection('bookmarks');
    }

    async createIndexes() {
        await Promise.all([
            this.problems.createIndex({ domainId: 1, docId: 1 }, { unique: true }),
            this.bookmarks.createIndex({ domainId: 1, pid: 1, uid: 1 }, { unique: true }),
        ]);
    }

    async nextProblemId(domainId: string): Promise<number> {
        const latest = await this.problems.find({ domainId }).sort({ docId: -1 }).limit(1).toArray();
        return (latest[0]?.docId || 0) + 1;
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.problems.findOne({ domainId, docId: problemId });
    }

    canViewProblem(pdoc: any, user: AuthUser | null): boolean {
        if (!pdoc) return false;
        if (!pdoc.hidden) return true;
        if (!user) return false;
        return user.permissions.viewHidden || pdoc.owner === user.id;
    }

    async createProblemDoc(
        domainId: string,
        uid: number,
        manifest: any,
        options: { problemId?: number; hidden?: boolean } = {},
    ): Promise<number> {
        const docId = options.problemId ?? (await this.nextProblemId(domainId));
        await this.problems.updateOne(
            { domainId, docId },
            {
                $setOnInsert: {
                    domainId,
                    docId,
                    title: manifest.title,
                    content: manifest.statement?.vi || '',
                    tag: manifest.tags || [],
                    hidden: options.hidden ?? true,
                    owner: uid,
                    codenavi: { managed: true },
                    createdAt: new Date(),
                },
            },
            { upsert: true },
        );
        return docId;
    }

    /**
     * Publication epoch fencing: the authoring context may only move visibility
     * forward, never resurrect an older epoch. Owned here because `problems` is
     * catalog data.
     */
    async setVisibility(domainId: string, problemId: number, epoch: number, hidden: boolean): Promise<void> {
        await this.problems.updateOne(
            {
                domainId,
                docId: problemId,
                $or: [{ 'codenavi.epoch': { $exists: false } }, { 'codenavi.epoch': { $lte: epoch } }],
            },
            { $set: { hidden, 'codenavi.managed': true, 'codenavi.epoch': epoch } },
        );
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        if (!uid) return false;
        const row = await this.bookmarks.findOne({ domainId, pid, uid });
        return !!row?.star;
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        await this.bookmarks.updateOne(
            { domainId, pid, uid },
            { $set: { star: bookmarked, updatedAt: new Date() } },
            { upsert: true },
        );
    }

    async catalog(domainId: string, user: AuthUser, options: any = {}) {
        if (!user.permissions.viewProblem) domain.fail('PERMISSION_DENIED', 403);
        const page = Math.max(1, Math.min(100000, Math.floor(Number(options.page)) || 1));
        const pageSize = 20;
        const query = String(options.q || '').trim().slice(0, 100);
        const tag = options.tag ? String(options.tag).slice(0, 50) : undefined;
        const difficulty = ['easy', 'medium', 'hard'].includes(options.difficulty)
            ? options.difficulty
            : undefined;
        const mode = domain.MODES.includes(options.mode) ? options.mode : undefined;
        const progress = ['unattempted', 'attempted', 'solved'].includes(options.progress)
            ? options.progress
            : undefined;

        const { items: rawItems, total } = await this.store.catalogQuery({
            domainId,
            uid: user.id,
            includeHidden: user.permissions.viewHidden,
            q: query || undefined,
            tag,
            difficulty,
            mode,
            progress,
            page,
            pageSize,
        });

        const items = rawItems.map((entry) =>
            domain.publicProblem(entry.revision, entry.pdoc, {
                progress: entry.progress,
                bookmarked: entry.bookmarked,
                bestStars: entry.bestStars || 0,
            }),
        );
        return { items, total, page, pageSize };
    }
}
