import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const domain = require('../../../domain/validation.cjs');
const { readManifestZip, MAX_ARCHIVE } = require('../../../domain/archive.cjs');

/**
 * Request/response mapping for the authoring HTTP surface. Route matching,
 * authorization, rate limits and status codes stay in the controller; every
 * body, import, query and response shape is decided here.
 */

/** POST /authoring/problems body: exactly one `manifest` field, validated up front. */
export function createProblemBodyDto(body: any) {
    if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
    return domain.validateManifest(body.manifest);
}

/** POST …/revisions body: exactly one `manifest` field; the service validates it. */
export function createDraftBodyDto(body: any) {
    if (Object.keys(body).some((k) => k !== 'manifest')) domain.fail('UNEXPECTED_FIELD', 400);
    return body.manifest;
}

/** POST …/import body: a raw manifest or a base64 archive holding one. */
export function importBodyDto(body: any) {
    if (Object.keys(body).length === 1 && body.manifest) {
        return body.manifest;
    }
    if (Object.keys(body).length === 1 && typeof body.archiveBase64 === 'string') {
        if (
            body.archiveBase64.length > Math.ceil((MAX_ARCHIVE * 4) / 3) + 4 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(body.archiveBase64)
        ) {
            domain.fail('INVALID_ARCHIVE_SIZE', 413);
        }
        return readManifestZip(Buffer.from(body.archiveBase64, 'base64'));
    }
    return domain.fail('INVALID_IMPORT', 400);
}

/** GET …/revisions query string -> listRevisions options. */
export function revisionQueryDto(searchParams: URLSearchParams): Record<string, string> {
    return Object.fromEntries(searchParams.entries());
}

/** GET …/export query string -> the `full` judge-data flag. */
export function exportQueryDto(searchParams: URLSearchParams): boolean {
    return searchParams.get('full') === 'true';
}

/** Private single-revision read response. */
export function revisionDetailDto(revision: any) {
    return {
        revisionId: revision._id,
        status: revision.status,
        digest: revision.digest,
        manifest: revision.manifest,
    };
}

/** Public preview projection of a revision. */
export function publicRevisionDto(revision: any, pdoc: any) {
    return domain.publicProblem(revision, pdoc);
}

/** Export response body plus its Content-Disposition header value. */
export function revisionExportDto(revision: any, pdoc: any, full: boolean) {
    return {
        body: full ? { manifest: revision.manifest } : domain.publicProblem(revision, pdoc),
        contentDisposition: `attachment; filename="codenavi-${pdoc.docId}-${full ? 'judge' : 'public'}.json"`,
    };
}
