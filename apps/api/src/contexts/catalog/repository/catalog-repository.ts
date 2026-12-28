import type { CatalogQueryPort, ProblemReadPort } from '../../../platform/contracts/ports.ts';
import type { CollectionLike, Store } from '../../../platform/store.ts';
import type { CatalogQueryParams } from '../../../platform/store/types.ts';

/** Persistence gateway for the collections owned by the catalog context. */
export class CatalogRepository implements ProblemReadPort, CatalogQueryPort {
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

    async publicProblemIds(domainId: string) {
        return this.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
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

    async catalogQuery(options: CatalogQueryParams): Promise<{ items: any[]; total: number }> {
        return this.store.catalogQuery(options);
    }
}
