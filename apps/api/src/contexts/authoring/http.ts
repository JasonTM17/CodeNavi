import { createRequire } from 'node:module';
import type { ApiContext, ApiRouteHandler } from '../../transport/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const { readManifestZip, MAX_ARCHIVE } = require('../../domain/archive.cjs');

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
 */
export const handleAuthoringApi: ApiRouteHandler = async (ctx: ApiContext) => {
    const { method, path } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'POST' && path === '/authoring/problems') {
        ctx.requirePerm(ctx.user.permissions.author && ctx.user.permissions.readProblemData);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
        const manifest = domain.validateManifest(body.manifest);
        const pid = await ctx.service.createProblemDoc(ctx.domainId, ctx.user.id, manifest, { hidden: true });
        const result = await ctx.service.createDraft(ctx.domainId, pid, ctx.user.id, manifest);
        ctx.sendJson(201, { problemId: pid, ...result });
        return true;
    }

    if (method === 'GET' && (match = REVISIONS.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        const queryObj = Object.fromEntries(ctx.url.searchParams.entries());
        ctx.sendJson(200, await ctx.service.listRevisions(ctx.domainId, pdoc.docId, queryObj));
        return true;
    }

    if (method === 'POST' && (match = REVISIONS.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(5 * 1024 * 1024);
        if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
        ctx.sendJson(201, await ctx.service.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, body.manifest));
        return true;
    }

    if (method === 'POST' && (match = PROBLEM_IMPORT.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        await ctx.rateLimiter.check(`author:${ctx.user.id}`, 60, 10);
        const body = await ctx.readJsonBody(12 * 1024 * 1024);
        let manifest: any;
        if (Object.keys(body).length === 1 && body.manifest) {
            manifest = body.manifest;
        } else if (Object.keys(body).length === 1 && typeof body.archiveBase64 === 'string') {
            if (
                body.archiveBase64.length > Math.ceil((MAX_ARCHIVE * 4) / 3) + 4 ||
                !/^[A-Za-z0-9+/]*={0,2}$/.test(body.archiveBase64)
            ) {
                domain.fail('INVALID_ARCHIVE_SIZE', 413);
            }
            manifest = readManifestZip(Buffer.from(body.archiveBase64, 'base64'));
        } else {
            domain.fail('INVALID_IMPORT', 400);
        }
        ctx.sendJson(201, await ctx.service.createDraft(ctx.domainId, pdoc.docId, ctx.user.id, manifest));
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
        const full = ctx.url.searchParams.get('full') === 'true';
        if (full) {
            ctx.requirePerm(ctx.user.permissions.readProblemData);
            await ctx.service.log(ctx.domainId, ctx.user.id, 'revision.full-export', revision._id);
        }
        ctx.sendJson(
            200,
            full ? { manifest: revision.manifest } : domain.publicProblem(revision, pdoc),
            {
                'Content-Disposition': `attachment; filename="codenavi-${pdoc.docId}-${full ? 'judge' : 'public'}.json"`,
            },
        );
        return true;
    }

    if (method === 'GET' && (match = REVISION_PREVIEW.exec(path))) {
        const pdoc = await ctx.authorizeAuthorProblem(match[1]);
        const revision = await ctx.service.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        ctx.sendJson(200, domain.publicProblem(revision, pdoc));
        return true;
    }

    if (method === 'GET' && (match = REVISION.exec(path))) {
        const pdoc = await ctx.authorizePrivateProblem(match[1]);
        const revision = await ctx.service.revision(ctx.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        await ctx.service.log(ctx.domainId, ctx.user.id, 'revision.private-read', revision._id);
        ctx.sendJson(200, {
            revisionId: revision._id,
            status: revision.status,
            digest: revision.digest,
            manifest: revision.manifest,
        });
        return true;
    }

    return false;
};
