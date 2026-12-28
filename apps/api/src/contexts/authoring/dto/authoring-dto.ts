import domain, { archive } from '../../../domain/bridge.ts';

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
            body.archiveBase64.length > Math.ceil((archive.MAX_ARCHIVE * 4) / 3) + 4 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(body.archiveBase64)
        ) {
            domain.fail('INVALID_ARCHIVE_SIZE', 413);
        }
        return archive.readManifestZip(Buffer.from(body.archiveBase64, 'base64'));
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

/** Bounded single-line audit reason; control characters are stripped, never stored. */
export const MAX_REASON_LENGTH = 200;

export function sanitizeReason(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') domain.fail('INVALID_REASON', 400);
    const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return undefined;
    if (cleaned.length > MAX_REASON_LENGTH) domain.fail('INVALID_REASON', 400);
    return cleaned;
}

/** Optional optimistic lock value; absent preserves legacy callers, invalid types fail 400. */
export function parseExpectedVersion(value: unknown): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        domain.fail('INVALID_EXPECTED_VERSION', 400);
    }
    return value;
}

/** Mutating revision action body (`publish`/`archive`/`restore`/`validate`). */
export function revisionActionBodyDto(
    body: any,
    options: { allowExpectedVersion?: boolean } = {},
): { expectedVersion?: number; reason?: string } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) domain.fail('INVALID_JSON', 400);
    const result: { expectedVersion?: number; reason?: string } = {};
    if (options.allowExpectedVersion && Object.hasOwn(body, 'expectedVersion') && body.expectedVersion !== undefined) {
        result.expectedVersion = parseExpectedVersion(body.expectedVersion);
    }
    if (Object.hasOwn(body, 'reason') && body.reason !== undefined) {
        const reason = sanitizeReason(body.reason);
        if (reason !== undefined) result.reason = reason;
    }
    return result;
}

/** GET export/read query reason, if supplied. */
export function queryReasonDto(searchParams: URLSearchParams): string | undefined {
    if (!searchParams.has('reason')) return undefined;
    return sanitizeReason(searchParams.get('reason') ?? undefined);
}

export function normalizePublicationVersion(value: unknown): number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Private single-revision read response. */
export function revisionDetailDto(revision: any, publicationVersion = 0) {
    return {
        revisionId: revision._id,
        status: revision.status,
        digest: revision.digest,
        manifest: revision.manifest,
        publicationVersion: normalizePublicationVersion(publicationVersion),
    };
}

/** Revision list response with the problem's current publication version. */
export function revisionListDto(page: any, publicationVersion = 0) {
    return { ...page, publicationVersion: normalizePublicationVersion(publicationVersion) };
}

/** Public preview projection of a revision. */
export function publicRevisionDto(revision: any, pdoc: any) {
    return domain.publicProblem(revision, pdoc);
}

/**
 * Reviewer projection: lifecycle metadata plus the public preview, never the
 * raw manifest or any hidden/judge-only field. Its key set is distinct from
 * both `revisionDetailDto` (author/admin) and `publicRevisionDto` (learner).
 */
export function reviewerRevisionDto(revision: any, pdoc: any, publicationVersion = 0) {
    return {
        revisionId: revision._id,
        status: revision.status,
        digest: revision.digest,
        publicationVersion: normalizePublicationVersion(publicationVersion),
        createdAt: revision.createdAt ?? null,
        updatedAt: revision.updatedAt ?? revision.publishedAt ?? revision.archivedAt ?? revision.createdAt ?? null,
        publishedAt: revision.publishedAt ?? null,
        preview: domain.publicProblem(revision, pdoc),
    };
}

/** Export response body plus its Content-Disposition header value. */
export function revisionExportDto(revision: any, pdoc: any, full: boolean) {
    return {
        body: full ? { manifest: revision.manifest } : domain.publicProblem(revision, pdoc),
        contentDisposition: `attachment; filename="codenavi-${pdoc.docId}-${full ? 'judge' : 'public'}.json"`,
    };
}
