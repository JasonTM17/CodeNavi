import { createRequire } from 'node:module';
import type { AuthUser } from '../../domain/constants.ts';
import { type CollectionLike, type Store } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const leaderboardDomain = require('../../domain/leaderboard.cjs');

const date = () => new Date();

/**
 * Catalog and read-projection domain operations extracted from CodeNaviService
 * (TD-002 second increment). Behavior is a verbatim move: the core service keeps
 * thin delegates so the public contract and HTTP surface are unchanged. The
 * cluster is self-contained - it reads store collections only and never calls
 * back into the submission/judge pipeline.
 */
export class CatalogService {
    private problems: CollectionLike<any>;
    private bookmarks: CollectionLike<any>;
    private userProfiles: CollectionLike<any>;
    private records: CollectionLike<any>;
    private revisions: CollectionLike<any>;
    private publications: CollectionLike<any>;
    private store: Store;
    private profileTouchCache = new Map<string, number>();

    constructor(store: Store) {
        this.store = store;
        this.problems = store.collection('problems');
        this.bookmarks = store.collection('bookmarks');
        this.userProfiles = store.collection('codenavi.user.profiles');
        this.records = store.collection('records');
        this.revisions = store.collection('codenavi.revisions');
        this.publications = store.collection('codenavi.publications');
    }

    async nextProblemId(domainId: string): Promise<number> {
        const latest = await this.problems.find({ domainId }).sort({ docId: -1 }).limit(1).toArray();
        return (latest[0]?.docId || 0) + 1;
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.problems.findOne({ domainId, docId: problemId });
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

    async touchUser(domainId: string, user: AuthUser) {
        if (!user?.id) return;
        const cacheKey = `${domainId}:${user.id}`;
        const lastTouch = this.profileTouchCache.get(cacheKey) || 0;
        if (Date.now() - lastTouch < 5 * 60 * 1000) return;
        if (!this.profileTouchCache.has(cacheKey) && this.profileTouchCache.size >= 5000) {
            this.profileTouchCache.delete(this.profileTouchCache.keys().next().value);
        }
        this.profileTouchCache.set(cacheKey, Date.now());
        const now = date();
        const displayName = String(user.name || `User ${user.id}`).slice(0, 120);
        try {
            await this.userProfiles.updateOne(
                { domainId, uid: user.id },
                {
                    $set: { displayName, lastSeenAt: now },
                    $setOnInsert: { domainId, uid: user.id, firstSeenAt: now },
                },
                { upsert: true },
            );
        } catch {
            this.profileTouchCache.delete(cacheKey);
        }
    }

    async leaderboard(domainId: string, limit = 50, now = date()) {
        const publicProblems = await this.problems
            .find({ domainId, hidden: { $ne: true } })
            .project({ docId: 1 })
            .toArray();
        const publicPids = new Set(publicProblems.map((pdoc: any) => pdoc.docId));
        const records = await this.records
            .find({
                domainId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
            })
            .project({ uid: 1, pid: 1, codenavi: 1 })
            .sort({ 'codenavi.createdAt': 1, _id: 1 })
            .toArray();
        const scoped = records.filter((record: any) => publicPids.has(record.pid));
        const uids = [...new Set(scoped.map((record: any) => record.uid))];
        const profiles = uids.length
            ? await this.userProfiles
                  .find({ domainId, uid: { $in: uids } })
                  .project({ uid: 1, displayName: 1 })
                  .toArray()
            : [];
        const board = leaderboardDomain.computeLeaderboard(scoped, profiles, now);
        return {
            generatedAt: board.generatedAt,
            total: board.rows.length,
            items: board.rows.slice(0, limit),
            projection: {
                authoritativeRecords: scoped.length,
                replaySafe: true,
                source: 'finished-public-submit-records',
            },
        };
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

    async progress(domainId: string, uid: number, problemId: number) {
        const query = { domainId, uid, pid: problemId, 'codenavi.purpose': 'submit' };
        if (
            await this.records.findOne(
                { ...query, 'codenavi.lifecycle': 'finished', 'codenavi.verdict': 'AC' },
                { projection: { _id: 1 } },
            )
        ) {
            return 'solved';
        }
        return (await this.records.findOne(query, { projection: { _id: 1 } })) ? 'attempted' : 'unattempted';
    }

    async bestStars(domainId: string, uid: number, problemId: number) {
        if (!uid) return 0;
        const rows = await this.records
            .find({
                domainId,
                uid,
                pid: problemId,
                'codenavi.purpose': 'submit',
                'codenavi.lifecycle': 'finished',
                'codenavi.verdict': 'AC',
            })
            .project({ 'codenavi.stars': 1 })
            .sort({ 'codenavi.stars': -1 })
            .limit(100)
            .toArray();
        let best = 0;
        for (const row of rows) {
            const s = row?.codenavi?.stars;
            if (Number.isSafeInteger(s) && s > best && s <= 3) best = s;
        }
        return best;
    }
}
