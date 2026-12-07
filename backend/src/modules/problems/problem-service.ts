import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import type { CollectionLike, Store } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

const date = () => new Date();

/**
 * Problem catalog/read-model bounded context.
 *
 * Owns problem documents, bookmarks, public catalog projection, and revision
 * read models. It does not know about judge execution, queueing, sessions, or
 * contest scoring.
 */
export class ProblemService {
    private readonly store: Store;
    private readonly problems: CollectionLike<any>;
    private readonly bookmarks: CollectionLike<any>;
    private readonly revisions: CollectionLike<any>;
    private readonly publications: CollectionLike<any>;

    constructor(deps: {
        store: Store;
        problems: CollectionLike<any>;
        bookmarks: CollectionLike<any>;
        revisions: CollectionLike<any>;
        publications: CollectionLike<any>;
    }) {
        this.store = deps.store;
        this.problems = deps.problems;
        this.bookmarks = deps.bookmarks;
        this.revisions = deps.revisions;
        this.publications = deps.publications;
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
                    createdAt: date(),
                },
            },
            { upsert: true },
        );
        return docId;
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        if (!uid) return false;
        const row = await this.bookmarks.findOne({ domainId, pid, uid });
        return !!row?.star;
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        await this.bookmarks.updateOne(
            { domainId, pid, uid },
            { $set: { star: bookmarked, updatedAt: date() } },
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

    async activeRevision(domainId: string, problemId: number) {
        const active = await this.publications.findOne({ domainId, problemId });
        if (!active || !active.revisionId) return null;
        return this.revisions.findOne({
            _id: active.revisionId,
            domainId,
            problemId,
            status: 'published',
        });
    }

    async revision(domainId: string, problemId: number, revisionId: string) {
        return this.revisions.findOne({ _id: revisionId, domainId, problemId });
    }

    async listRevisions(domainId: string, problemId: number, options: any = {}) {
        const { pageSize, before } = domain.parseRevisionPage(domainId, problemId, options);
        const query: any = { domainId, problemId };
        if (before) {
            query.$or = [
                { createdAt: { $lt: before.createdAt } },
                { createdAt: before.createdAt, _id: { $lt: before.revisionId } },
            ];
        }
        const rows = await this.revisions
            .find(query)
            .project({
                _id: 1,
                status: 1,
                digest: 1,
                createdAt: 1,
                createdBy: 1,
                publishedAt: 1,
                archivedAt: 1,
            })
            .collation({ locale: 'simple' })
            .sort({ createdAt: -1, _id: -1 })
            .limit(pageSize + 1)
            .toArray();
        const hasMore = rows.length > pageSize;
        const page = rows.slice(0, pageSize);
        const items = page.map(({ _id, status, digest, createdAt, createdBy, publishedAt, archivedAt }) => ({
            revisionId: _id,
            status,
            digest,
            createdAt,
            createdBy,
            ...(publishedAt !== undefined ? { publishedAt } : {}),
            ...(archivedAt !== undefined ? { archivedAt } : {}),
        }));
        return {
            items,
            pageSize,
            hasMore,
            nextCursor: hasMore ? domain.revisionPageCursor(domainId, problemId, page[page.length - 1]) : null,
        };
    }

}
