import { createRequire } from 'node:module';
import type { ApiRouteContext } from '../../http/api-context.ts';

const require = createRequire(import.meta.url);
const domain = require('../../domain/validation.cjs');
const { readManifestZip, MAX_ARCHIVE } = require('../../domain/archive.cjs');

/** Problem authoring, revision certification, publication and archive routes. */
export async function handleAuthoringApi(ctx: ApiRouteContext): Promise<boolean> {
    const {
        method,
        path,
        url,
        session,
        service,
        readJsonBody,
        sendJson,
        requirePerm,
        authorizeAuthorProblem,
        authorizePrivateProblem,
        rateLimit,
    } = ctx;
    let match: RegExpExecArray | null;

    if (method === 'POST' && path === '/authoring/problems') {
        requirePerm(session.user.permissions.author && session.user.permissions.readProblemData);
        rateLimit(`author:${session.user.id}`, 60, 10);
        const body = await readJsonBody(5 * 1024 * 1024);
        if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
        const manifest = domain.validateManifest(body.manifest);
        const pid = await service.createProblemDoc(session.domainId, session.user.id, manifest, {
            hidden: true,
        });
        const result = await service.createDraft(session.domainId, pid, session.user.id, manifest);
        sendJson(201, { problemId: pid, ...result });
        return true;
    }

    if (method === 'GET' && (match = /^\/authoring\/problems\/([^/]+)\/revisions$/.exec(path))) {
        const pdoc = await authorizeAuthorProblem(match[1], session.user);
        const queryObj = Object.fromEntries(url.searchParams.entries());
        sendJson(200, await service.listRevisions(session.domainId, pdoc.docId, queryObj));
        return true;
    }

    if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/revisions$/.exec(path))) {
        const pdoc = await authorizePrivateProblem(match[1], session.user);
        rateLimit(`author:${session.user.id}`, 60, 10);
        const body = await readJsonBody(5 * 1024 * 1024);
        if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
        const result = await service.createDraft(session.domainId, pdoc.docId, session.user.id, body.manifest);
        sendJson(201, result);
        return true;
    }

    if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/import$/.exec(path))) {
        const pdoc = await authorizePrivateProblem(match[1], session.user);
        rateLimit(`author:${session.user.id}`, 60, 10);
        const body = await readJsonBody(12 * 1024 * 1024);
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
        const result = await service.createDraft(session.domainId, pdoc.docId, session.user.id, manifest);
        sendJson(201, result);
        return true;
    }

    if (method === 'GET' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)$/.exec(path))) {
        const pdoc = await authorizePrivateProblem(match[1], session.user);
        const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        await service.log(session.domainId, session.user.id, 'revision.private-read', revision._id);
        sendJson(200, {
            revisionId: revision._id,
            status: revision.status,
            digest: revision.digest,
            manifest: revision.manifest,
        });
        return true;
    }

    if (method === 'GET' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/preview$/.exec(path))) {
        const pdoc = await authorizeAuthorProblem(match[1], session.user);
        const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        sendJson(200, domain.publicProblem(revision, pdoc));
        return true;
    }

    if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/validate$/.exec(path))) {
        const pdoc = await authorizePrivateProblem(match[1], session.user);
        rateLimit(`author:${session.user.id}`, 60, 10);
        const result = await service.validateDraft(session.domainId, pdoc.docId, match[2], session.user.id);
        sendJson(200, result);
        return true;
    }

    if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/publish$/.exec(path))) {
        const pdoc = await authorizePrivateProblem(match[1], session.user);
        requirePerm(session.user.permissions.publish);
        rateLimit(`author:${session.user.id}`, 60, 10);
        const result = await service.publish(session.domainId, pdoc.docId, match[2], session.user.id);
        sendJson(200, result);
        return true;
    }

    if (method === 'POST' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/archive$/.exec(path))) {
        const pdoc = await authorizeAuthorProblem(match[1], session.user);
        requirePerm(session.user.permissions.publish);
        const result = await service.archive(session.domainId, pdoc.docId, match[2], session.user.id);
        sendJson(200, result);
        return true;
    }

    if (method === 'GET' && (match = /^\/authoring\/problems\/([^/]+)\/revisions\/([^/]+)\/export$/.exec(path))) {
        const pdoc = await authorizeAuthorProblem(match[1], session.user);
        const revision = await service.revision(session.domainId, pdoc.docId, match[2]);
        if (!revision) domain.fail('REVISION_NOT_FOUND', 404);
        const full = url.searchParams.get('full') === 'true';
        if (full) {
            requirePerm(session.user.permissions.readProblemData);
            await service.log(session.domainId, session.user.id, 'revision.full-export', revision._id);
        }
        sendJson(
            200,
            full ? { manifest: revision.manifest } : domain.publicProblem(revision, pdoc),
            {
                'Content-Disposition': `attachment; filename="codenavi-${pdoc.docId}-${full ? 'judge' : 'public'}.json"`,
            },
        );
        return true;
    }

    return false;
}
