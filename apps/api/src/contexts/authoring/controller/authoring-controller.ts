import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../../transport/api-context.ts';
import {
    createDraftBodyDto,
    createProblemBodyDto,
    exportQueryDto,
    importBodyDto,
    publicRevisionDto,
    revisionDetailDto,
    revisionExportDto,
    revisionQueryDto,
} from '../dto/authoring-dto.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');

const REVISIONS = /^\/authoring\/problems\/([^/]+)\/revisions$/;
const REVISION = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)$/;
const REVISION_PREVIEW = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/preview$/;
const REVISION_VALIDATE = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/validate$/;
const REVISION_PUBLISH = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/publish$/;
const REVISION_ARCHIVE = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/archive$/;
const REVISION_EXPORT = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/export$/;
const PROBLEM_IMPORT = /^\/authoring\/problems\/([^/]+)\/import$/;

/**
 * Authoring context HTTP surface. Every hidden-data route asks for
 * `readProblemData` through the shared guard, and each private read or full
 * export leaves an audit entry because the statement data is judge-side only.
 * Body/import/query/response mapping lives in dto/authoring-dto.ts; use cases
 * stay behind the service facade.
 */
export const handleAuthoringApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'POST' && path === '/authoring/problems') {
        ctx.requirePerm(ctx.user.permissions.author && ctx.user.permissions.readProblemData);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        const manifest = createProblemBodyDto(body);
        const pid = await ctx.service.createProblemDoc(ctx.domainId, ctx.user.id, manifest, { hidden: true });
        const result = await ctx.service.createDraft(ctx.domainId, pid, ctx.user.id, manifest);
        ctx.sendJson(201, { problemId: pid, ...result });
        return true;
    }

    if (method === 'GET' && (match = REVISIONS.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        ctx.sendJson(200, await ctx.service.listRevisions(ctx.domainId, pdoc.docId, revisionQueryDto(ctx.url.searchParams)));
        return true;
    }

    if (method === 'POST' && (match = REVISIONS.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        ctx.sendJson(201, await ctx.service.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, createDraftBodyDto(body)));
        return true;
    }

    if (method === 'POST' && (match = PROBLEM_IMPORT.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(12 * 1024 * 1024);
        ctx.sendJson(201, await ctx.service.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, importBodyDto(body)));
        return true;
    }

    if (method === 'POST' && (match = REVISION_VALIDATE.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        ctx.sendJson(200, await ctx.service.validateDraft(ctx.domainId, pdoc.docId, match[2], ctx.user.id));
        return true;
    }

    if (method === 'POST' && (match = REVISION_PUBLISH.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        ctx.requirePerm(ctx.user.permissions.publish);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        ctx.sendJson(200, await ctx.service.publish(ctx.domainId, pdoc.docId, match[2], ctx.user.id));
        return true;
    }

    if (method === 'POST' && (match = REVISION_ARCHIVE.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        ctx.requirePerm(ctx.user.permissions.publish);
        ctx.sendJson(200, await ctx.service.archive(ctx.domainId, pdoc.docId, match[2], ctx.user.id));
        return true;
    }

    if (method === 'GET' && (match = REVISION_EXPORT.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        const revision = await ctx.service.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        const full = exportQueryDto(ctx.url.searchParams);
        if (full) {
            ctx.requirePerm(ctx.user.permissions.readProblemData);
            await ctx.service.log(ctx.domainId, ctx.user.id, 'revision.full-export', revision._id);
        }
        const exported = revisionExportDto(revision, pdoc, full);
        ctx.sendJson(200, exported.body, { 'Content-Disposition': exported.contentDisposition });
        return true;
    }

    if (method === 'GET' && (match = REVISION_PREVIEW.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        const revision = await ctx.service.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        ctx.sendJson(200, publicRevisionDto(revision, pdoc));
        return true;
    }

    if (method === 'GET' && (match = REVISION.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        const revision = await ctx.service.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        await ctx.service.log(ctx.domainId, ctx.user.id, 'revision.private-read', revision._id);
        ctx.sendJson(200, revisionDetailDto(revision));
        return true;
    }

    return false;
};
