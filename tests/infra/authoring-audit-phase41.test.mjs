import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
    AUDIT_MINIMAL_FIELDS,
    REVISION_STATUSES,
    auditLeakCount,
    canTransitionRevision,
    checkSingleCurrentPublished,
    evaluateConflictDraftRetention,
    evaluateExpectedVersion,
    redactAuditEvent,
    transitionRevision,
    verifyAuditEvent,
} from '../../apps/web/src/domain/authoring-revision-policy.mjs';
import { runAudit, EVIDENCE_REL } from '../../infra/release/authoring-audit-phase41-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 41 pure model: lifecycle transitions and expectedVersion decisions', () => {
    assert.deepEqual(REVISION_STATUSES, ['draft', 'validated', 'in_review', 'published', 'archived']);
    assert.equal(canTransitionRevision('draft', 'validated'), true);
    assert.equal(canTransitionRevision('draft', 'archived'), true);
    assert.equal(canTransitionRevision('validated', 'in_review'), true);
    assert.equal(canTransitionRevision('validated', 'published'), true);
    assert.equal(canTransitionRevision('in_review', 'published'), true);
    assert.equal(canTransitionRevision('in_review', 'validated'), true);
    assert.equal(canTransitionRevision('published', 'published'), true);
    assert.equal(canTransitionRevision('published', 'archived'), true);
    assert.equal(canTransitionRevision('draft', 'published'), false);
    assert.equal(canTransitionRevision('archived', 'published'), false);
    assert.equal(canTransitionRevision('archived', 'draft'), false);
    assert.equal(canTransitionRevision('draft', 'unknown'), false);
    assert.deepEqual(transitionRevision('archived', 'published'), {
        ok: false,
        from: 'archived',
        to: 'published',
        reason: 'invalid_transition',
    });
    assert.deepEqual(transitionRevision('validated', 'published'), {
        ok: true,
        from: 'validated',
        to: 'published',
        reason: 'allowed_transition',
    });

    assert.equal(evaluateExpectedVersion({ currentVersion: 0, expectedVersion: 0 }).decision, 'accepted');
    assert.equal(evaluateExpectedVersion({ currentVersion: 7, expectedVersion: 7 }).decision, 'accepted');
    assert.deepEqual(evaluateExpectedVersion({ currentVersion: 7, expectedVersion: 6 }), {
        decision: 'conflict_stale',
        currentVersion: 7,
        expectedVersion: 6,
        reason: 'version_mismatch',
    });
    assert.equal(evaluateExpectedVersion({ currentVersion: 7, expectedVersion: 8 }).decision, 'conflict_stale');
    assert.equal(evaluateExpectedVersion({ currentVersion: 3, expectedVersion: 2 }).reason, 'version_mismatch');
    assert.equal(evaluateExpectedVersion({ currentVersion: 3 }).decision, 'conflict_stale');
    assert.equal(evaluateExpectedVersion({ currentVersion: 3 }).reason, 'invalid_version');
    assert.equal(evaluateExpectedVersion({ currentVersion: -1, expectedVersion: -1 }).decision, 'conflict_stale');
    assert.equal(evaluateExpectedVersion({ currentVersion: 1.5, expectedVersion: 1.5 }).decision, 'conflict_stale');
    assert.equal(evaluateExpectedVersion({ currentVersion: '1', expectedVersion: '1' }).decision, 'conflict_stale');
});

test('Phase 41 pure model: single current published invariant accepts history but rejects drift', () => {
    const healthy = checkSingleCurrentPublished({
        revisions: [
            { id: 'rev-1', status: 'published' },
            { id: 'rev-2', status: 'published' },
        ],
        publicationPointers: ['rev-2'],
        publicRevisionId: 'rev-2',
    });
    assert.deepEqual(healthy, { ok: true, activeRevisionId: 'rev-2', violations: [] });

    const multiple = checkSingleCurrentPublished({
        revisions: [
            { id: 'rev-1', status: 'published' },
            { id: 'rev-2', status: 'published' },
        ],
        publicationPointers: ['rev-1', 'rev-2'],
        publicRevisionId: 'rev-2',
    });
    assert.equal(multiple.ok, false);
    assert.ok(multiple.violations.includes('multiple_current_pointers'));

    const missing = checkSingleCurrentPublished({
        revisions: [{ id: 'rev-1', status: 'published' }],
        publicationPointers: [],
        publicRevisionId: null,
    });
    assert.equal(missing.ok, false);
    assert.ok(missing.violations.includes('no_current_pointer'));

    const notPublished = checkSingleCurrentPublished({
        revisions: [
            { id: 'rev-1', status: 'published' },
            { id: 'rev-2', status: 'archived' },
        ],
        publicationPointers: ['rev-2'],
        publicRevisionId: 'rev-2',
    });
    assert.equal(notPublished.ok, false);
    assert.ok(notPublished.violations.includes('current_not_published'));

    const dangling = checkSingleCurrentPublished({
        revisions: [{ id: 'rev-1', status: 'published' }],
        publicationPointers: ['ghost'],
        publicRevisionId: 'ghost',
    });
    assert.equal(dangling.ok, false);
    assert.ok(dangling.violations.includes('current_pointer_dangling'));

    const publicMismatch = checkSingleCurrentPublished({
        revisions: [
            { id: 'rev-1', status: 'published' },
            { id: 'rev-2', status: 'published' },
        ],
        publicationPointers: ['rev-2'],
        publicRevisionId: 'rev-1',
    });
    assert.equal(publicMismatch.ok, false);
    assert.ok(publicMismatch.violations.includes('public_revision_mismatch'));

    const duplicate = checkSingleCurrentPublished({
        revisions: [
            { id: 'rev-1', status: 'published' },
            { id: 'rev-1', status: 'draft' },
        ],
        publicationPointers: ['rev-1'],
        publicRevisionId: 'rev-1',
    });
    assert.equal(duplicate.ok, false);
    assert.ok(duplicate.violations.includes('duplicate_revision_id'));

    const noPublished = checkSingleCurrentPublished({
        revisions: [{ id: 'rev-1', status: 'draft' }],
        publicationPointers: ['rev-1'],
        publicRevisionId: 'rev-1',
    });
    assert.equal(noPublished.ok, false);
    assert.ok(noPublished.violations.includes('no_published_revision'));
    assert.ok(noPublished.violations.includes('current_not_published'));

    const badPointer = checkSingleCurrentPublished({
        revisions: [{ id: 'rev-1', status: 'published' }],
        publicationPointers: [null],
        publicRevisionId: 'rev-1',
    });
    assert.equal(badPointer.ok, false);
    assert.ok(badPointer.violations.includes('invalid_pointer'));
});

test('Phase 41 pure model: audit minimal redaction and private-sentinel leak verification', () => {
    const minimal = {
        uid: 11,
        action: 'revision.publish',
        subject: 'rev-1',
        createdAt: '2026-12-28T00:00:00.000Z',
    };
    assert.deepEqual(AUDIT_MINIMAL_FIELDS, ['action', 'createdAt', 'subject', 'uid']);
    const verified = verifyAuditEvent(minimal);
    assert.equal(verified.ok, true);
    assert.equal(verified.minimalFieldsOnly, true);
    assert.deepEqual(verified.fields, ['action', 'createdAt', 'subject', 'uid']);
    assert.deepEqual(verified.missingFields, []);
    assert.equal(verified.hasActor, true);
    assert.equal(verified.hasReason, false);
    assert.equal(verified.hasRequestId, false);
    assert.equal(verified.privateLeakCount, 0);

    const contaminated = {
        ...minimal,
        reason: 'contains TC41PRIVATE_SENTINEL',
        requestId: 'req-1',
        manifest: { testcases: [{ input: 'TC41PRIVATE_SENTINEL' }] },
    };
    assert.deepEqual(redactAuditEvent(contaminated), minimal);
    const rejected = verifyAuditEvent(contaminated, { sentinels: ['TC41PRIVATE_SENTINEL'] });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.minimalFieldsOnly, false);
    assert.equal(rejected.hasReason, true);
    assert.equal(rejected.hasRequestId, true);
    assert.equal(rejected.privateLeakCount, 2);

    const leakOnly = verifyAuditEvent(
        { ...minimal, subject: 'TC41PRIVATE_SENTINEL' },
        { sentinels: ['TC41PRIVATE_SENTINEL'] },
    );
    assert.equal(leakOnly.minimalFieldsOnly, true);
    assert.equal(leakOnly.privateLeakCount, 1);
    assert.equal(leakOnly.ok, false);

    const missingFields = verifyAuditEvent({ uid: 1, action: 'revision.publish' });
    assert.equal(missingFields.ok, false);
    assert.deepEqual(missingFields.missingFields, ['createdAt', 'subject']);

    assert.equal(verifyAuditEvent({ ...minimal, request_id: 'req' }).hasRequestId, true);
    assert.equal(verifyAuditEvent({ ...minimal, uid: -1 }).hasActor, false);
    assert.equal(auditLeakCount('A TC41PRIVATE_SENTINEL B TC41PRIVATE_SENTINEL', ['TC41PRIVATE_SENTINEL']), 2);
    assert.equal(auditLeakCount(JSON.stringify(minimal), ['TC41PRIVATE_SENTINEL']), 0);
});

test('Phase 41 pure model: conflict draft retention rejects mutated, promoted or overwritten drafts', () => {
    const before = {
        revisionId: 'rev-conflict',
        status: 'draft',
        digest: 'digest-a',
        manifest: { title: 'Draft A', testcases: [{ id: 'private', hidden: true }] },
    };
    const same = structuredClone(before);
    const retained = evaluateConflictDraftRetention({
        before,
        after: same,
        currentRevisionId: 'rev-winner',
    });
    assert.equal(retained.retained, true);
    assert.ok(Object.values(retained.checks).every(Boolean));

    const mutatedManifest = structuredClone(before);
    mutatedManifest.manifest.title = 'Overwritten';
    const manifestLoss = evaluateConflictDraftRetention({
        before,
        after: mutatedManifest,
        currentRevisionId: 'rev-winner',
    });
    assert.equal(manifestLoss.retained, false);
    assert.equal(manifestLoss.checks.manifestEqual, false);

    const digestLoss = evaluateConflictDraftRetention({
        before,
        after: { ...before, digest: 'digest-b' },
        currentRevisionId: 'rev-winner',
    });
    assert.equal(digestLoss.retained, false);
    assert.equal(digestLoss.checks.digestUnchanged, false);

    const promoted = evaluateConflictDraftRetention({
        before,
        after: { ...before, status: 'published' },
        currentRevisionId: 'rev-winner',
    });
    assert.equal(promoted.retained, false);
    assert.equal(promoted.checks.statusUnchanged, false);
    assert.equal(promoted.checks.statusPreserved, false);

    const archived = evaluateConflictDraftRetention({
        before,
        after: { ...before, status: 'archived' },
        currentRevisionId: 'rev-winner',
    });
    assert.equal(archived.retained, false);
    assert.equal(archived.checks.statusPreserved, false);

    const becameCurrent = evaluateConflictDraftRetention({
        before,
        after: same,
        currentRevisionId: 'rev-conflict',
    });
    assert.equal(becameCurrent.retained, false);
    assert.equal(becameCurrent.checks.notCurrentRevision, false);

    const missingAfter = evaluateConflictDraftRetention({
        before,
        after: null,
        currentRevisionId: 'rev-winner',
    });
    assert.equal(missingAfter.retained, false);
    assert.equal(missingAfter.checks.afterPresent, false);
});

test('Phase 41 clean-HEAD HTTP audit rerun matches committed evidence and measured invariants', { timeout: 90000 }, async () => {
    const live = await runAudit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8'));
    assert.deepStrictEqual(live, committed, 'deterministic audit object matches committed evidence JSON');

    const s = live;
    assert.equal(s.schemaVersion, 1);
    assert.equal(s.scope.evidenceScopeLabel, 'SCOPE_CLEAN_HEAD_HTTP_MEMORY_STORE_AUTHORING_PHASE41');
    assert.equal(s.scope.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(s.scope.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(s.scope.ci, 'NOT_RUN_CI');
    assert.equal(s.scope.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(s.scope.ownerSignOff, 'PENDING_HUMAN');

    // Role model and DTO separation.
    assert.equal(s.rolesAndDtos.reviewerRoleSwitch.status, 200);
    assert.equal(s.rolesAndDtos.reviewerRoleSwitch.errorCode, null);
    assert.equal(s.rolesAndDtos.reviewerRoleValue, 'reviewer');
    assert.equal(s.rolesAndDtos.reviewerRoleDevLocal, true);
    assert.deepEqual(s.rolesAndDtos.reviewerPermissions, { author: false, publish: false, rejudge: false });
    assert.deepEqual(s.rolesAndDtos.staffRoleSwitch, { status: 400, errorCode: 'INVALID_ROLE' });
    assert.equal(s.rolesAndDtos.distinctReviewerRoleExists, true);
    assert.equal(s.rolesAndDtos.distinctReviewerDtoExists, true);
    assert.deepEqual(s.rolesAndDtos.rolePermissionsFromDevRoleSwitch, {
        admin: { author: true, publish: true, rejudge: true },
        author: { author: true, publish: true, rejudge: false },
        learner: { author: false, publish: false, rejudge: false },
        reviewer: { author: false, publish: false, rejudge: false },
    });
    assert.deepEqual(s.rolesAndDtos.authorDetailDto.keysSorted, [
        'digest',
        'manifest',
        'publicationVersion',
        'revisionId',
        'status',
    ]);
    assert.equal(s.rolesAndDtos.authorDetailDto.publicationVersion, 0);
    assert.equal(s.rolesAndDtos.authorDetailDto.hasHiddenTestcase, true);
    assert.equal(s.rolesAndDtos.authorDetailDto.privateSentinelCountPositive, true);
    assert.equal(s.rolesAndDtos.adminDetailDto.keysEqualAuthorDetailKeys, true);
    assert.equal(s.rolesAndDtos.adminDetailDto.publicationVersion, 0);
    assert.deepEqual(s.rolesAndDtos.reviewerDetailDto.keysSorted, [
        'createdAt',
        'digest',
        'preview',
        'publicationVersion',
        'publishedAt',
        'revisionId',
        'status',
        'updatedAt',
    ]);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.status, 200);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.statusValue, 'draft');
    assert.equal(s.rolesAndDtos.reviewerDetailDto.publicationVersion, 0);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.keysEqualAuthorDetailKeys, false);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.keysEqualPublicCatalogKeys, false);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.keysEqualPreviewKeys, false);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.hasManifest, false);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.hasPreviewProjection, true);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.publishedStatus, 200);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.publishedStatusValue, 'published');
    assert.equal(s.rolesAndDtos.reviewerDetailDto.publishedPublicationVersion, 1);
    assert.equal(s.rolesAndDtos.reviewerDetailDto.publishedPrivateSentinelCount, 0);
    assert.deepEqual(s.rolesAndDtos.reviewerListDto.responseKeysSorted, [
        'hasMore',
        'items',
        'nextCursor',
        'pageSize',
        'publicationVersion',
    ]);
    assert.equal(s.rolesAndDtos.reviewerListDto.status, 200);
    assert.equal(s.rolesAndDtos.reviewerListDto.publicationVersion, 0);
    assert.equal(s.rolesAndDtos.reviewerListDto.itemHasManifest, false);
    assert.equal(s.rolesAndDtos.reviewerListDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.reviewerPreviewDto.keysEqualAuthorPreviewKeys, true);
    assert.equal(s.rolesAndDtos.reviewerPreviewDto.keysEqualReviewerDetailKeys, false);
    assert.equal(s.rolesAndDtos.reviewerPreviewDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.reviewerPublicExportDto.status, 200);
    assert.equal(s.rolesAndDtos.reviewerPublicExportDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.reviewerPublicExportDto.contentDispositionContainsPublicFilename, true);
    assert.deepEqual(s.rolesAndDtos.reviewerDeniedActions, {
        adminUserStatus: { errorCode: 'PERMISSION_DENIED', status: 403 },
        adminUsersList: { errorCode: 'PERMISSION_DENIED', status: 403 },
        archive: { errorCode: 'PERMISSION_DENIED', status: 403 },
        createDraft: { errorCode: 'PERMISSION_DENIED', status: 403 },
        createProblem: { errorCode: 'PERMISSION_DENIED', status: 403 },
        fullExport: { errorCode: 'PERMISSION_DENIED', status: 403 },
        fullExportPrivateSentinelCount: 0,
        publish: { errorCode: 'PERMISSION_DENIED', status: 403 },
        restore: { errorCode: 'PERMISSION_DENIED', status: 403 },
        validate: { errorCode: 'PERMISSION_DENIED', status: 403 },
    });
    assert.deepEqual(s.rolesAndDtos.revisionListDto.responseKeysSorted, [
        'hasMore',
        'items',
        'nextCursor',
        'pageSize',
        'publicationVersion',
    ]);
    assert.equal(s.rolesAndDtos.revisionListDto.publicationVersion, 0);
    assert.deepEqual(s.rolesAndDtos.authorExportFullDto.keysSorted, ['manifest']);
    assert.equal(s.rolesAndDtos.authorExportFullDto.privateSentinelCountPositive, true);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.keysEqualPreviewKeys, true);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.keysEqualAuthorDetailKeys, false);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.containsTestcasesKey, false);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.containsManifestKey, false);
    assert.equal(s.rolesAndDtos.publicCatalogGuestDto.containsReferenceSolutionsKey, false);
    assert.equal(s.rolesAndDtos.publicCatalogLearnerDto.privateSentinelCount, 0);
    assert.equal(s.rolesAndDtos.publicCatalogLearnerDto.keysEqualGuestKeys, true);
    assert.equal(s.rolesAndDtos.revisionListDto.itemHasManifest, false);
    assert.equal(s.rolesAndDtos.revisionListDto.privateSentinelCount, 0);

    const matrix = s.rolesAndDtos.roleStatusMatrix;
    assert.equal(matrix.createProblemPost.guest.status, 401);
    assert.equal(matrix.createProblemPost.guest.errorCode, 'AUTHENTICATION_REQUIRED');
    assert.equal(matrix.createProblemPost.learner.status, 403);
    assert.equal(matrix.createProblemPost.learner.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.createProblemPost.authorOwner.status, 201);
    assert.equal(matrix.createProblemPost.admin.status, 201);
    assert.equal(matrix.privateRevisionReadHiddenDraft.guest.status, 401);
    assert.equal(matrix.privateRevisionReadHiddenDraft.learner.status, 404);
    assert.equal(matrix.privateRevisionReadHiddenDraft.authorOwner.status, 200);
    assert.equal(matrix.privateRevisionReadHiddenDraft.authorNonOwner.status, 403);
    assert.equal(matrix.privateRevisionReadHiddenDraft.reviewer.status, 200);
    assert.equal(matrix.privateRevisionReadHiddenDraft.admin.status, 200);
    assert.equal(matrix.privateRevisionReadPublished.learner.status, 403);
    assert.equal(matrix.privateRevisionReadPublished.reviewer.status, 200);
    assert.equal(matrix.publicProblemReadHiddenDraft.guest.errorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(matrix.publicProblemReadHiddenDraft.authorOwner.errorCode, 'PROBLEM_NOT_PUBLISHED');
    assert.equal(matrix.publicProblemReadPublished.guest.status, 200);
    assert.equal(matrix.publicProblemReadPublished.learner.status, 200);
    assert.equal(matrix.adminAuditList.admin.status, 200);
    assert.equal(matrix.adminAuditList.authorOwner.status, 403);
    assert.equal(matrix.adminAuditList.reviewer.status, 403);
    assert.equal(matrix.adminAuditList.guest.status, 403);
    assert.equal(matrix.reviewerPublish.status, 403);
    assert.equal(matrix.reviewerPublish.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerArchive.status, 403);
    assert.equal(matrix.reviewerArchive.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerRestore.status, 403);
    assert.equal(matrix.reviewerRestore.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerCreateDraft.status, 403);
    assert.equal(matrix.reviewerCreateDraft.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerFullExport.status, 403);
    assert.equal(matrix.reviewerFullExport.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerAdminUsersList.status, 403);
    assert.equal(matrix.reviewerAdminUsersList.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.reviewerAdminUserStatus.status, 403);
    assert.equal(matrix.reviewerAdminUserStatus.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.nonOwnerAuthorPublish.status, 403);
    assert.equal(matrix.nonOwnerAuthorPublish.errorCode, 'PERMISSION_DENIED');
    assert.equal(matrix.nonOwnerAuthorCreateDraft.status, 403);
    assert.equal(matrix.adminStaffPublishOtherAuthorProblem.status, 200);

    // Expected-version boundary: stale version conflicts without moving the pointer.
    const ev = s.expectedVersionBoundary;
    assert.equal(ev.createDraftWithExpectedVersionStatus, 400);
    assert.equal(ev.createDraftWithExpectedVersionErrorCode, 'UNEXPECTED_FIELD');
    assert.deepEqual(ev.createDraftWithExpectedVersionResponseKeysSorted, ['error']);
    assert.equal(ev.publishRouteHonorsExpectedVersionBody, true);
    assert.equal(ev.publishWithInvalidExpectedVersionStatus, 400);
    assert.equal(ev.publishWithInvalidExpectedVersionErrorCode, 'INVALID_EXPECTED_VERSION');
    assert.deepEqual(ev.publishWithInvalidExpectedVersionResponseKeysSorted, ['error']);
    assert.deepEqual(ev.publishWithInvalidExpectedVersionErrorObjectKeysSorted, ['code', 'requestId']);
    assert.equal(ev.publishWithInvalidExpectedVersionPointerUnchanged, true);
    assert.equal(ev.publishWithInvalidExpectedVersionRevisionStillValidated, true);
    assert.equal(ev.publishWithWrongExpectedVersionStatus, 409);
    assert.equal(ev.publishWithWrongExpectedVersionErrorCode, 'VERSION_CONFLICT');
    assert.deepEqual(ev.publishWithWrongExpectedVersionResponseKeysSorted, ['error']);
    assert.deepEqual(ev.publishWithWrongExpectedVersionErrorObjectKeysSorted, ['code', 'requestId']);
    assert.equal(ev.publishWithWrongExpectedVersionResponseStatus, null);
    assert.equal(ev.publishWithWrongExpectedVersionPointerUnchanged, true);
    assert.equal(ev.publishWithWrongExpectedVersionRevisionStillValidated, true);
    assert.equal(ev.publishWithMatchingExpectedVersionStatus, 200);
    assert.deepEqual(ev.publishWithMatchingExpectedVersionResponseKeysSorted, [
        'publicationVersion',
        'revisionId',
        'status',
    ]);
    assert.equal(ev.publishWithMatchingExpectedVersionResponseStatus, 'published');
    assert.equal(ev.publishWithMatchingExpectedVersionPublicationVersion, 1);
    assert.equal(ev.publicationVersionOnPointerAfterRev1Publish, 1);
    assert.equal(ev.publishWithStaleExpectedVersionAfterFirstPublishStatus, 409);
    assert.equal(ev.publishWithStaleExpectedVersionAfterFirstPublishErrorCode, 'VERSION_CONFLICT');
    assert.deepEqual(ev.publishWithStaleExpectedVersionAfterFirstPublishResponseKeysSorted, ['error']);
    assert.equal(ev.publishWithStaleExpectedVersionAfterFirstPublishPointerUnchanged, true);
    assert.equal(ev.publishWithStaleExpectedVersionAfterFirstPublishRevisionStillValidated, true);
    assert.equal(ev.publishWithStaleExpectedVersionAfterFirstPublishCatalogStillRev1, true);
    assert.equal(ev.publishWithMatchingExpectedVersionAfterFirstPublishStatus, 200);
    assert.deepEqual(ev.publishWithMatchingExpectedVersionAfterFirstPublishResponseKeysSorted, [
        'publicationVersion',
        'revisionId',
        'status',
    ]);
    assert.equal(ev.publishWithMatchingExpectedVersionAfterFirstPublishPublicationVersion, 2);
    assert.equal(ev.publicationVersionOnPointerAfterRev2Publish, 2);
    assert.equal(ev.publishIgnoredExpectedVersionBecauseStatusWas200, false);
    assert.equal(ev.modelDecisionForWrongExpectedVersion, 'conflict_stale');
    assert.equal(ev.staleDraftPublishStatus, 409);
    assert.equal(ev.staleDraftPublishErrorCode, 'VALIDATED_REVISION_REQUIRED');
    assert.equal(ev.pointerUnchangedAfterRejectedStaleDraftPublish, true);
    assert.equal(ev.serverEnforcedExpectedVersionOptimisticLock, true);
    assert.equal(ev.serverEnforcedExpectedVersionOnSubsequentPublish, true);

    // Lifecycle + archive + recovery.
    const lc = s.lifecycle;
    assert.equal(lc.createStatus, 201);
    assert.equal(lc.validateStatus, 200);
    assert.deepEqual(lc.validateRuntimes, ['javascript']);
    assert.equal(lc.previewStatus, 200);
    assert.equal(lc.publishStatus, 200);
    assert.deepEqual(lc.publishResponseKeysSorted, ['publicationVersion', 'revisionId', 'status']);
    assert.equal(lc.publishStatusValue, 'published');
    assert.equal(lc.updateByNewImmutableDraftStatus, 201);
    assert.equal(lc.importStatus, 201);
    assert.equal(lc.exportPublicStatus, 200);
    assert.equal(lc.exportFullStatus, 200);
    assert.equal(lc.archiveStatus, 200);
    assert.equal(lc.archiveStatusValue, 'archived');
    assert.equal(lc.archivePublicationVersion, 2);
    assert.equal(lc.archivedProblemHidden, true);
    assert.equal(lc.archivedPublicationPointerCleared, true);
    assert.equal(lc.archivedPublicationVersionOnPointer, 2);
    assert.equal(lc.archivedPublicGuestReadStatus, 404);
    assert.equal(lc.archivedPublicGuestReadErrorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(lc.archivedPublicOwnerReadStatus, 404);
    assert.equal(lc.archivedPublicOwnerReadErrorCode, 'PROBLEM_NOT_PUBLISHED');
    assert.equal(lc.archivedSubmissionAttemptStatus, 404);
    assert.equal(lc.archivedSubmissionStillInLearnerHistory, true);
    assert.equal(lc.archivedRepublishStatus, 409);
    assert.equal(lc.archivedRepublishErrorCode, 'VALIDATED_REVISION_REQUIRED');
    assert.equal(lc.restoreStaleExpectedVersionStatus, 409);
    assert.equal(lc.restoreStaleExpectedVersionErrorCode, 'VERSION_CONFLICT');
    assert.equal(lc.restoreStaleExpectedVersionPointerUnchanged, true);
    assert.equal(lc.restoreStaleExpectedVersionRevisionStillArchived, true);
    assert.equal(lc.restoreStaleExpectedVersionCatalogGuestStillHiddenStatus, 404);
    assert.equal(lc.restoreEndpointStatus, 200);
    assert.equal(lc.restoreEndpointErrorCode, null);
    assert.deepEqual(lc.restoreEndpointResponseKeysSorted, ['publicationVersion', 'revisionId', 'status']);
    assert.equal(lc.restoreEndpointStatusValue, 'validated');
    assert.equal(lc.restoreEndpointRevisionIdEqualsArchived, true);
    assert.equal(lc.restoreEndpointPublicationVersion, 3);
    assert.equal(lc.restoreEndpointPublicationVersionOnPointer, 3);
    assert.equal(lc.restoreEndpointPointerStillCleared, true);
    assert.equal(lc.restoreEndpointPreservesDigest, true);
    assert.equal(lc.restoreEndpointPreservesManifest, true);
    assert.equal(lc.restoreEndpointPreservesHistoricalRecord, true);
    assert.equal(lc.restoreEndpointDetailStatus, 'validated');
    assert.equal(lc.restoreEndpointListStatus, 200);
    assert.equal(lc.restoreEndpointListedStatus, 'validated');
    assert.equal(lc.restoreEndpointListedDigestPreserved, true);
    assert.equal(lc.restoreEndpointListedCreatedByPreserved, true);
    assert.equal(lc.restoreEndpointHistoricalSubmissionHistoryStatus, 200);
    assert.equal(lc.restoreEndpointHistoricalSubmissionInHistory, true);
    assert.equal(lc.restoreEndpointHistoricalSubmissionRevisionIdEqualsImported, true);
    assert.equal(lc.restoreEndpointHistoricalSubmissionVerdict, 'AC');
    assert.equal(lc.restoreEndpointProblemRemainsHidden, true);
    assert.equal(lc.restoreEndpointCatalogGuestStillHiddenStatus, 404);
    assert.equal(lc.restoreEndpointCatalogGuestStillHiddenCode, 'PROBLEM_NOT_FOUND');
    assert.equal(lc.restoreEndpointNonArchivedRetryStatus, 409);
    assert.equal(lc.restoreEndpointNonArchivedRetryErrorCode, 'INVALID_REVISION_STATE');
    assert.equal(lc.recoveryNewDraftStatus, 201);
    assert.equal(lc.recoveryNewDraftDigestEqualsArchivedDigest, true);
    assert.equal(lc.recoveryNewDraftRevisionIdDiffersFromArchived, true);
    assert.equal(lc.recoveryValidateStatus, 200);
    assert.equal(lc.recoveryPublishStatus, 200);
    assert.equal(lc.recoveredProblemHidden, false);
    assert.equal(lc.recoveredPublicRevisionIdIsRecovery, true);

    // Audit entries carry actor, optional sanitized reason and requestId with zero private-test leak.
    const au = s.audit;
    assert.deepEqual(au.httpItemKeysSorted, ['action', 'createdAt', 'reason', 'requestId', 'subject', 'uid']);
    assert.deepEqual(au.storeItemKeysSorted, [
        '_id',
        'action',
        'createdAt',
        'domainId',
        'requestId',
        'subject',
        'uid',
    ]);
    assert.deepEqual(au.finalHttpItemKeyPatterns, [
        '["action","createdAt","reason","requestId","subject","uid"]',
        '["action","createdAt","requestId","subject","uid"]',
    ]);
    assert.deepEqual(au.storeFinalItemKeyPatterns, [
        '["_id","action","createdAt","domainId","reason","requestId","subject","uid"]',
        '["_id","action","createdAt","domainId","requestId","subject","uid"]',
    ]);
    assert.equal(au.httpAuditEntriesUnexpectedFieldCount, 0);
    assert.equal(au.httpAuditEntriesMissingRequiredFieldCount, 0);
    assert.equal(au.publishEntryCountAfterFirstPublish, 1);
    assert.equal(au.publishEntryUidIsOwnerUid, true);
    assert.equal(au.publishEntrySubjectEqualsRevisionId, true);
    assert.equal(au.publishEntryReasonSanitized, true);
    assert.equal(au.publishEntryReason, 'phase41 release candidate');
    assert.equal(au.publishEntryRequestIdMatchesHeader, true);
    assert.equal(au.publishEntryVerification.hasActor, true);
    assert.equal(au.publishEntryVerification.hasReason, true);
    assert.equal(au.publishEntryVerification.hasRequestId, true);
    assert.equal(au.publishEntryVerification.minimalFieldsOnly, false);
    assert.deepEqual(au.publishEntryVerification.fields, [
        'action',
        'createdAt',
        'reason',
        'requestId',
        'subject',
        'uid',
    ]);
    assert.equal(au.publishEntryVerification.privateLeakCount, 0);
    assert.equal(au.finalPublishEntryVerification.hasActor, true);
    assert.equal(au.finalPublishEntryVerification.hasReason, false);
    assert.equal(au.finalPublishEntryVerification.hasRequestId, true);
    assert.equal(au.finalPublishEntryVerification.privateLeakCount, 0);
    assert.equal(au.rev2PublishEntryUidIsOwnerUid, true);
    assert.equal(au.rev2PublishEntryHasReason, false);
    assert.equal(au.rev2PublishEntryRequestIdPatternValid, true);
    assert.equal(au.httpAuditEntriesWithReasonCount, 2);
    assert.equal(au.httpAuditEntriesWithRequestIdCount, au.httpAuditEntriesTotalCount);
    assert.equal(au.httpAuditEntriesWithRequestIdCount, 41);
    assert.equal(au.httpAuditEntriesAllHaveRequestId, true);
    assert.equal(au.httpAuditEntriesAllHaveActorUid, true);
    assert.equal(au.httpAuditEntriesContainDomainId, false);
    assert.equal(au.storeAuditEntriesContainDomainId, true);
    assert.equal(au.storeAuditEntriesTotalCount, 41);
    assert.equal(au.storeAuditEntriesCountEqualsHttpCount, true);
    assert.equal(au.storeAuditEntriesWithReasonCount, 2);
    assert.equal(au.storeAuditEntriesWithRequestIdCount, 41);
    assert.equal(au.storePublishEntryReasonMatchesHttp, true);
    assert.equal(au.storePublishEntryRequestIdMatchesHttp, true);
    assert.equal(au.storePublishEntryUidMatchesHttp, true);
    assert.equal(au.publishDecisionEventCount, 9);
    assert.equal(au.validateDecisionEventCount, 6);
    assert.equal(au.archiveDecisionEventCount, 1);
    assert.equal(au.restoreDecisionEventCount, 1);
    assert.equal(au.restoreAuditLogged, true);
    assert.equal(au.restoreAuditEntryCount, 1);
    assert.deepEqual(au.restoreAuditEntryKeysSorted, [
        'action',
        'createdAt',
        'reason',
        'requestId',
        'subject',
        'uid',
    ]);
    assert.equal(au.restoreAuditEntryUidIsAdminUid, true);
    assert.equal(au.restoreAuditEntryReason, 'restore archived revision');
    assert.equal(au.restoreAuditEntryRequestIdPatternValid, true);
    assert.equal(au.fullExportAuditEventCount, 2);
    assert.equal(au.privateReadAuditEventCount, 13);
    assert.equal(au.fullExportAuditLogged, true);
    assert.equal(au.privateReadAuditLogged, true);
    assert.equal(au.auditPublishEntriesForRev1AfterTwoRevisions, 1);
    assert.equal(au.auditPublishEntriesForRev2AfterTwoRevisions, 1);
    assert.equal(au.publishResponseRequestIdHeaderEchoed, true);
    assert.equal(au.errorEnvelopeRequestIdMatchesHeader, true);
    assert.equal(au.auditSerializedContainsPublishRequestIdHeaderValue, true);
    assert.equal(au.auditPublishEntryRequestIdEqualsHeaderValue, true);
    assert.equal(au.auditHttpPrivateSentinelOccurrences, 0);
    assert.equal(au.auditStorePrivateSentinelOccurrences, 0);
    assert.equal(au.auditSentinelsCheckedCount, 36);

    // Revision switch: old record stays on old revision, one active pointer, no leak.
    const rs = s.revisionSwitchAndOldRecord;
    assert.equal(rs.singlePublicationPointerCountAfterRev2, 1);
    assert.equal(rs.activePointerEqualsRev2, true);
    assert.equal(rs.catalogPublicRevisionEqualsRev2, true);
    assert.equal(rs.catalogProblemItemCountForProblem, 1);
    assert.equal(rs.catalogProblemItemRevisionIdEqualsRev2, true);
    assert.equal(rs.publishedStatusRowsForProblem, 2);
    assert.equal(rs.draftStatusRowsForProblem, 0);
    assert.equal(rs.modelSingleCurrentInvariant.ok, true);
    assert.deepEqual(rs.modelSingleCurrentInvariant.violations, []);
    assert.equal(rs.modelSingleCurrentInvariant.activeRevisionIdPresent, true);
    assert.equal(rs.oldSubmissionReadStatus, 200);
    assert.equal(rs.oldSubmissionRevisionIdEqualsRev1, true);
    assert.equal(rs.oldSubmissionRevisionIdEqualsRev2, false);
    assert.equal(rs.oldSubmissionVerdict, 'AC');
    assert.equal(rs.oldSubmissionLifecycle, 'finished');
    assert.equal(rs.oldRecordRevisionIdUnchanged, true);
    assert.equal(rs.oldRecordRevisionDigestUnchanged, true);
    assert.equal(rs.oldRecordCodeUnchanged, true);
    assert.equal(rs.oldRecordVerdictUnchanged, true);
    assert.equal(rs.oldRecordLifecycleUnchanged, true);
    assert.equal(rs.oldRecordGenerationUnchanged, true);
    assert.equal(rs.oldRecordRevisionIdStillRev1, true);
    assert.equal(rs.oldSubmissionInLearnerHistory, true);
    assert.equal(rs.rejectedDraftSubmissionStatus, 409);
    assert.equal(rs.rejectedDraftSubmissionErrorCode, 'REVISION_CHANGED');
    assert.equal(rs.rejectedValidatedNotActiveSubmissionStatus, 409);
    assert.equal(rs.rejectedValidatedNotActiveSubmissionErrorCode, 'REVISION_CHANGED');
    assert.equal(rs.rejectedDraftSubmissionCreatedNoRecord, true);

    // Concurrent publishers, interleaved submission, import/preview/export.
    const cp = s.concurrentPublish.twoAuthorSessionsP2;
    assert.deepEqual(cp.responseStatusesSorted, [200, 409]);
    assert.equal(cp.successCount, 1);
    assert.equal(cp.conflictCount, 1);
    assert.equal(cp.conflictHttpStatus, 409);
    assert.equal(cp.conflictErrorCode, 'PUBLICATION_BUSY');
    assert.equal(cp.successResponseStatus, 'published');
    assert.equal(cp.publicationPointerCount, 1);
    assert.equal(cp.activePointerEqualsImportedRevision, true);
    assert.equal(cp.catalogPublicRevisionEqualsImported, true);
    assert.equal(cp.publishedStatusRowsForProblem, 1);
    assert.equal(cp.draftStatusRowsForProblem, 1);
    assert.equal(cp.modelSingleCurrentInvariant.ok, true);

    const interleave = s.concurrentPublish.interleavedLearnerSubmission;
    assert.equal(interleave.beforeValidateStatus, 404);
    assert.equal(interleave.beforeValidateErrorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(interleave.validatedNotPublishedStatus, 404);
    assert.equal(interleave.validatedNotPublishedErrorCode, 'PROBLEM_NOT_FOUND');
    assert.equal(interleave.afterPublishAdmissionStatus, 202);
    assert.equal(interleave.afterPublishResponseRevisionIdEqualsImported, true);
    assert.equal(interleave.afterPublishExecuteVerdict, 'AC');
    assert.equal(interleave.afterPublishExecuteLifecycle, 'finished');
    assert.equal(interleave.afterPublishExecuteRevisionIdEqualsImported, true);

    const ipe = s.concurrentPublish.importPreviewExportExercised;
    assert.equal(ipe.importStatus, 201);
    assert.equal(ipe.previewStatus, 200);
    assert.equal(ipe.exportPublicStatus, 200);
    assert.equal(ipe.exportFullStatus, 200);
    assert.equal(ipe.previewPrivateSentinelCount, 0);
    assert.equal(ipe.exportPublicPrivateSentinelCount, 0);
    assert.equal(ipe.exportFullPrivateSentinelCountPositive, true);

    // TC-41: two author sessions and distinct-uid owner+admin concurrency, draft retained.
    const tc = s.tc41;
    assert.deepEqual(tc.twoAuthorSessionsSameOwner.responseStatusesSorted, [200, 409]);
    assert.equal(tc.twoAuthorSessionsSameOwner.successCount, 1);
    assert.equal(tc.twoAuthorSessionsSameOwner.conflictCount, 1);
    assert.equal(tc.twoAuthorSessionsSameOwner.conflictErrorCode, 'PUBLICATION_BUSY');
    assert.equal(tc.twoAuthorSessionsSameOwner.publicationPointerCount, 1);
    assert.equal(tc.twoAuthorSessionsSameOwner.activePointerEqualsRev30, true);
    assert.equal(tc.twoAuthorSessionsSameOwner.publishedStatusRowsForProblem, 1);
    assert.equal(tc.twoAuthorSessionsSameOwner.draftStatusRowsForProblem, 1);
    assert.equal(tc.twoAuthorSessionsSameOwner.modelSingleCurrentInvariant.ok, true);

    assert.deepEqual(tc.distinctUidAuthorAdminConcurrent.responseStatusesSorted, [200, 409]);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.successCount, 1);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.conflictCount, 1);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.conflictErrorCode, 'PUBLICATION_BUSY');
    assert.equal(tc.distinctUidAuthorAdminConcurrent.distinctUidCount, 2);
    assert.deepEqual(tc.distinctUidAuthorAdminConcurrent.principalRolesSorted, ['admin', 'author']);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.publicationPointerCount, 1);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.activePointerEqualsRev32, true);
    assert.equal(tc.distinctUidAuthorAdminConcurrent.modelSingleCurrentInvariant.ok, true);

    const cr = tc.conflictDraftRetention;
    assert.equal(cr.draftRetrievedBySessionAStatus, 200);
    assert.equal(cr.draftRetrievedBySessionBStatus, 200);
    assert.equal(cr.draftStatus, 'draft');
    assert.equal(cr.draftManifestMatchesOriginal, true);
    assert.equal(cr.modelRetentionFirst.retained, true);
    assert.equal(cr.draftManifestStillOriginalAfterSecondPublish, true);
    assert.equal(cr.modelRetentionSecond.retained, true);
    assert.deepEqual(cr.revisionStatusesInListSorted, ['draft', 'published']);
    assert.equal(cr.listItemCount, 2);
    assert.equal(tc.objectScope.nonOwnerAuthorPublish.status, 403);
    assert.equal(tc.objectScope.nonOwnerAuthorPublish.errorCode, 'PERMISSION_DENIED');

    // Restore-by-pointer vs archive restore.
    const rp = s.restoreByPointer;
    assert.equal(rp.priorPublishedRevisionIdRepublishedStatus, 200);
    assert.equal(rp.activePointerSwitchedToRev1, true);
    assert.equal(rp.catalogPublicRevisionIsRev1, true);
    assert.equal(rp.modelSingleCurrentInvariantRev1.ok, true);
    assert.equal(rp.secondRevisionRepublishedStatus, 200);
    assert.equal(rp.activePointerRestoredToRev2, true);
    assert.equal(rp.catalogPublicRevisionIsRev2, true);
    assert.equal(rp.archivedRepublishBeforeRestoreStatus, 409);
    assert.equal(rp.archivedRepublishBeforeRestoreErrorCode, 'VALIDATED_REVISION_REQUIRED');
    assert.equal(rp.archiveThenRestoreArchivedRevisionSameIdSupported, true);
    assert.equal(rp.archiveThenRestoreArchivedRevisionSameIdStatus, 200);
    assert.equal(rp.archiveThenRestoreArchivedRevisionSameIdErrorCode, null);
    assert.equal(rp.archiveThenRestoreResponseStatusValue, 'validated');
    assert.equal(rp.archiveThenRestorePreservesRevisionId, true);
    assert.equal(rp.archiveThenRestorePreservesDigest, true);
    assert.equal(rp.archiveThenRestorePreservesManifest, true);
    assert.equal(rp.archiveThenRestorePreservesHistoricalRecord, true);

    // Search index decoupling is not observable on clean HEAD.
    const si = s.searchIndexDecoupling;
    assert.equal(si.publishReturnsSearchIndexJobId, false);
    assert.deepEqual(si.publishResponseKeysSorted, ['publicationVersion', 'revisionId', 'status']);
    assert.equal(si.devOutboxStatus, 200);
    assert.deepEqual(si.devOutboxKeysSorted, ['emailVerifications', 'passwordResets']);
    assert.equal(si.devOutboxEntryCount, 0);
    assert.equal(si.devOutboxContainsPublishOrSearchEvent, false);
    assert.equal(si.publishDecoupledFromSearchIndexObservable, false);

    assert.equal(s.publicProjectionLeaks.totalPublicPrivateSentinelOccurrences, 0);
    assert.equal(s.publicProjectionLeaks.reviewerDetailDraft, 0);
    assert.equal(s.publicProjectionLeaks.reviewerDetailPublished, 0);
    assert.equal(s.publicProjectionLeaks.reviewerList, 0);
    assert.equal(s.publicProjectionLeaks.reviewerPreview, 0);
    assert.equal(s.publicProjectionLeaks.reviewerPublicExport, 0);
    assert.equal(s.publicProjectionLeaks.reviewerFullExportDenied, 0);
    assert.equal(s.publicProjectionLeaks.privatePresentInAuthorDetail, true);
    assert.equal(s.publicProjectionLeaks.privatePresentInFullExport, true);
    assert.equal(s.publicProjectionLeaks.privatePresentInP2FullExport, true);

    const serialized = JSON.stringify(live);
    assert.doesNotMatch(serialized, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    assert.doesNotMatch(serialized, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    assert.equal(serialized.includes('TC41PRIVATE'), false);
});
