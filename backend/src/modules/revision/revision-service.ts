import { createRequire } from 'node:module';
import type { CollectionLike } from '../../repositories/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');

/**
 * Revision bounded context read model.
 *
 * Authoring owns revision mutations and certification. This service owns the
 * revision lookup/query contracts consumed by problem routing, submissions and
 * contest validation, making a future independent Revision Service boundary
 * explicit without changing persistence or API behavior.
 */
export class RevisionService {
    private readonly revisions: CollectionLike<any>;
    private readonly publications: CollectionLike<any>;

    constructor(deps: { revisions: CollectionLike<any>; publications: CollectionLike<any> }) {
        this.revisions = deps.revisions;
        this.publications = deps.publications;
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
