import { createRequire } from 'node:module';
import type { AuthUser } from '../../../domain/constants.ts';
import type { Store } from '../../../platform/store.ts';
import { CatalogRepository } from '../repository/catalog-repository.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

/** Catalog use cases; persistence is injected through the context repository. */
export class CatalogService {
    public readonly repository: CatalogRepository;

    constructor(store: Store) {
        this.repository = new CatalogRepository(store);
    }

    async createIndexes() {
        return this.repository.createIndexes();
    }

    async nextProblemId(domainId: string): Promise<number> {
        return this.repository.nextProblemId(domainId);
    }

    async getProblemDoc(domainId: string, problemId: number) {
        return this.repository.getProblemDoc(domainId, problemId);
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
        return this.repository.createProblemDoc(domainId, uid, manifest, options);
    }

    async setVisibility(domainId: string, problemId: number, epoch: number, hidden: boolean): Promise<void> {
        return this.repository.setVisibility(domainId, problemId, epoch, hidden);
    }

    async getBookmark(domainId: string, pid: number, uid: number): Promise<boolean> {
        return this.repository.getBookmark(domainId, pid, uid);
    }

    async setBookmark(domainId: string, pid: number, uid: number, bookmarked: boolean): Promise<void> {
        return this.repository.setBookmark(domainId, pid, uid, bookmarked);
    }

    async catalog(domainId: string, user: AuthUser, options: any = {}) {
        if (!user.permissions.viewProblem) domain.fail('PERMISSION_DENIED', 403);
        const page = Math.max(1, Math.min(100000, Math.floor(Number(options.page)) || 1));
        const rawPageSize = Number(options.pageSize);
        const pageSize = Number.isFinite(rawPageSize)
            ? Math.max(1, Math.min(100, Math.floor(rawPageSize)))
            : 20;
        const query = String(options.q || '').trim().slice(0, 100);
        const tag = options.tag ? String(options.tag).trim().slice(0, 50) : undefined;
        const difficulty = ['easy', 'medium', 'hard'].includes(options.difficulty)
            ? options.difficulty
            : undefined;
        const mode = domain.MODES.includes(options.mode) ? options.mode : undefined;
        const progress = ['unattempted', 'attempted', 'solved'].includes(options.progress)
            ? options.progress
            : undefined;

        const { items: rawItems, total } = await this.repository.catalogQuery({
            domainId,
            uid: user.id,
            includeHidden: user.permissions.viewHidden,
            q: query || undefined,
            tag: tag || undefined,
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
