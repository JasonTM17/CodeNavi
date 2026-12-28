import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runAudit, EVIDENCE_REL } from '../../infra/release/tutor-ingest-queue-phase83-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 83: allowlist export + license/expiry/revocation before enqueue + real durable PostgreSQL 17 embedding queue', { timeout: 110000 }, async () => {
    const committedRaw = readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8');
    assert.ok(committedRaw.endsWith('\n'), 'canonical evidence ends with a trailing newline');
    assert.ok(!committedRaw.includes('\r'), 'canonical evidence uses LF only');
    assert.ok(!/(?:^|[^A-Za-z])[A-Za-z]:[\\/]/.test(committedRaw), 'evidence has no absolute host drive path');
    assert.ok(!committedRaw.includes('PGPASSWORD') && !committedRaw.includes('127.0.0.1'), 'evidence has no password env or loopback port');
    assert.ok(!committedRaw.includes('cn-tutor83q-'), 'evidence has no container name/id prefix');

    const committed = JSON.parse(committedRaw);
    const live = await runAudit({ root: ROOT });
    assert.deepStrictEqual(live.summary, committed, 'fresh PostgreSQL 17 run must equal committed canonical evidence');

    const s = live.summary;
    assert.equal(s.schemaVersion, 1);
    assert.equal(s.phase, 83);
    assert.equal(s.component, 'tutor-ingest-queue');
    assert.equal(s.scopeLabel, 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE');
    assert.equal(s.modulePath, 'workers/tutor-index/src/codenavi_tutor_index/ingest_queue.py');
    assert.equal(s.fixturePath, 'workers/tutor-index/fixtures/synthetic-sources.json');

    // Real durable PostgreSQL 17 schema/table, idempotent DDL, idempotency key and SKIP LOCKED claim SQL.
    assert.equal(s.queue.schema, 'tutor');
    assert.equal(s.queue.table, 'tutor.embedding_queue');
    assert.equal(s.queue.resultsTable, 'tutor.embedding_results');
    assert.match(s.queue.postgresqlVersion, /^17\.\d+$/);
    assert.deepStrictEqual(s.queue.columns, [
        'id', 'source_id', 'revision', 'chunk_hash', 'source_type', 'language', 'domain_id',
        'acl_scope', 'pillar', 'owner', 'license', 'attribution', 'approved_by', 'expires_at',
        'payload', 'status', 'enqueued_at', 'claimed_at', 'claimed_by', 'attempts', 'embedded_at',
    ]);
    assert.deepStrictEqual(s.queue.resultColumns, [
        'id', 'queue_id', 'source_id', 'revision', 'chunk_hash', 'model_label', 'embedding', 'created_at',
    ]);
    assert.deepStrictEqual(s.queue.idempotencyKey, ['source_id', 'revision', 'chunk_hash']);
    assert.equal(s.queue.idempotentSchemaDdl, true);
    assert.equal(s.queue.initialRowsAfterDoubleSchemaInit, 0);
    assert.equal(s.queue.claimSqlUsesForUpdateSkipLocked, true);
    assert.equal(s.queue.insertSqlUsesOnConflictDoNothing, true);
    assert.equal(s.queue.reusesProjectionExtractorByReference, true);
    assert.equal(s.queue.durablePostgresTable, true);

    // Allowlist export, not copied manifest + blacklist.
    assert.equal(s.allowlistExport.manifestCopy, false);
    assert.deepStrictEqual(s.allowlistExport.payloadTopLevelKeys, ['projectedFields', 'provenance', 'sourceType', 'text']);
    assert.equal(s.allowlistExport.payloadHasManifestKey, false);
    assert.deepStrictEqual(s.allowlistExport.projectedFieldKeys, ['examplePrompt', 'explanation', 'title']);
    assert.deepStrictEqual(s.allowlistExport.approvedSourceFieldsByType, {
        curated_hint: ['title', 'hintText', 'hintTier'],
        public_statement: ['title', 'statement'],
        theory: ['title', 'body'],
        worked_public_example: ['title', 'examplePrompt', 'explanation'],
    });
    assert.deepStrictEqual(s.allowlistExport.provenanceKeys, [
        'aclScope', 'approvedBy', 'attribution', 'domainId', 'expiresAt', 'license',
        'locale', 'owner', 'pillar', 'revision', 'sourceId',
    ]);
    assert.equal(s.allowlistExport.requiredProvenanceKeyCount, 11);
    assert.equal(s.allowlistExport.allChunksTraceToApprover, true);
    assert.equal(s.allowlistExport.allChunksLicenseApproved, true);
    assert.equal(s.allowlistExport.unknownManifestKeyIgnored, true);
    assert.equal(s.allowlistExport.payloadTextSha256.length, 64);
    assert.equal(s.allowlistExport.queueRowChunkHash.length, 64);
    assert.equal(s.allowlistExport.payloadCanonicalSha256.length, 64);
    assert.ok(s.allowlistExport.forbiddenFieldNames.includes('referenceSolutions'));
    assert.ok(s.allowlistExport.forbiddenFieldNames.includes('testcases[hidden]'));
    assert.ok(s.allowlistExport.forbiddenFieldNames.includes('editorial.solution'));

    // Mixed fixture batch: only the 1 allowed example enters; 8 rejected insert 0 rows and touch no DB cursor.
    assert.equal(s.fixtureBatch.sourceCount, 9);
    assert.equal(s.fixtureBatch.acceptedCount, 1);
    assert.deepStrictEqual(s.fixtureBatch.acceptedSourceIds, ['tc83-allowed-example']);
    assert.equal(s.fixtureBatch.rejectedCount, 8);
    assert.deepStrictEqual(s.fixtureBatch.rejectedSourceIds, [
        'edge-exact-expiry-boundary', 'edge-lineage-derivative', 'edge-missing-attribution',
        'edge-revoked-source', 'edge-unapproved-license', 'tc83-expired-source',
        'tc83-private-ref-solution', 'tc83-unpublished-draft',
    ]);
    assert.deepStrictEqual(s.fixtureBatch.rejectedByReason, {
        'attribution-missing': 1,
        'expired-license': 2,
        'forbidden-field': 1,
        'license-unapproved': 1,
        'lineage-derivative': 1,
        'revoked-source': 1,
        'unpublished-draft': 1,
    });
    assert.equal(s.fixtureBatch.rowsInserted, 1);
    assert.equal(s.fixtureBatch.rowsInQueueAfterBatch, 1);
    assert.equal(s.fixtureBatch.rejectedSourcesRowsInQueue, 0);
    assert.equal(s.fixtureBatch.rejectedPathsZeroDbCalls, true);

    // Provenance columns on the allowed row match the fixture revision/owner/license/approver/expiry.
    assert.deepStrictEqual(s.provenanceColumns.allowedRow, {
        sourceId: 'tc83-allowed-example',
        revision: 1,
        sourceType: 'worked_public_example',
        language: 'vi',
        domainId: 'codenavi-public',
        aclScope: 'public',
        pillar: 'algorithm',
        owner: 'team-curriculum-synthetic',
        license: 'CC-BY-4.0',
        attribution: 'Đội ngũ học liệu CodeNavi (synthetic)',
        approvedBy: 'reviewer-synthetic-01',
        expiresAt: '2027-12-31T23:59:59+00:00',
        statusWhenEnqueued: 'pending',
    });
    assert.equal(s.provenanceColumns.allRowsHaveApprover, true);

    // License/expiry/revocation checks strictly BEFORE enqueue.
    const ler = s.licenseExpiryRevocation;
    assert.equal(ler.exactExpiryNowEqualsExpiresAtRejected, true);
    assert.equal(ler.exactExpiryReason, 'expired-license');
    assert.equal(ler.oneSecondBeforeExpiryAccepted, true);
    assert.equal(ler.oneSecondBeforeExpiryInserted, 1);
    assert.equal(ler.revokedSourceRejected, true);
    assert.equal(ler.revokedReason, 'revoked-source');
    assert.equal(ler.unapprovedLicenseRejected, true);
    assert.equal(ler.unapprovedLicenseReason, 'license-unapproved');
    assert.equal(ler.missingAttributionRejected, true);
    assert.equal(ler.missingAttributionReason, 'attribution-missing');
    assert.equal(ler.lineageDerivativeRejected, true);
    assert.equal(ler.forbiddenTypeRejected, true);
    assert.equal(ler.draftRejected, true);
    assert.equal(ler.expiredFixtureRejected, true);
    assert.equal(ler.neighborApprovedInserted, 1);
    assert.equal(ler.checksBeforeAnyInsert, true);

    // Idempotent re-enqueue creates zero duplicate rows.
    assert.equal(s.idempotency.fixtureBatchReplayInserted, 0);
    assert.equal(s.idempotency.rowsAfterFixtureReplay, 1);
    assert.equal(s.idempotency.finalReplayInserted, 0);
    assert.equal(s.idempotency.rowsAfterReplay, 4);
    assert.equal(s.idempotency.duplicateGroups, 0);

    // Durability across a brand-new connection.
    assert.equal(s.durability.freshConnectionSeesPending, true);
    assert.equal(s.durability.freshConnectionPendingCount, 3);
    assert.equal(s.durability.freshConnectionTotalCount, 4);
    assert.equal(s.durability.freshPayloadDigestMatches, true);
    assert.equal(s.durability.freshPayloadCanonicalSha256, s.allowlistExport.payloadCanonicalSha256);

    // Two concurrent claimers never double-claim the same row.
    const c = s.concurrency;
    assert.equal(c.claimers, 2);
    assert.equal(c.pendingBeforeClaims, 3);
    assert.deepStrictEqual(c.claimErrors, []);
    assert.equal(c.claimedNonEmptyCount, 2);
    assert.equal(c.distinctClaimedRowIds, 2);
    assert.equal(c.doubleClaimedRowIds, 0);
    assert.equal(c.claimedCountAfterConcurrent, 2);
    assert.equal(c.pendingAfterConcurrent, 1);
    assert.equal(c.allClaimersDisjoint, true);

    // Fake deterministic embedding callback only for allowed chunks; ack drives pending to 0.
    const e = s.embedding;
    assert.equal(e.callbackKind, 'fake-deterministic-sha256-v1');
    assert.equal(e.callbackIsFakeDeterministic, true);
    assert.equal(e.realLlmCalled, false);
    assert.equal(e.realEmbeddingModelUsed, false);
    assert.equal(e.callbackCalls, 3);
    assert.deepStrictEqual(e.callbackSourceIds, [
        'edge-exact-expiry-boundary-minus1s', 'tc83-allowed-example', 'tc83-allowed-neighbor-2',
    ]);
    assert.equal(e.callbackCallsForRejectedSources, 0);
    assert.equal(e.callbackCallsForRetiredSource, 0);
    assert.equal(e.allCallbackRowsAllowed, true);
    assert.equal(e.embeddingResultRows, 3);
    assert.equal(e.embeddingQueueIdsUnique, true);
    assert.deepStrictEqual(e.embeddingModelLabels, ['fake-deterministic-sha256-v1']);
    assert.equal(e.duplicateAckReturnedFalse, true);
    assert.equal(e.ackedManuallyCount, 2);
    assert.equal(e.consumedViaConsumerCount, 1);
    assert.equal(e.rejectedSourcesInEmbeddingResults, 0);
    assert.equal(e.retiredSourceInEmbeddingResults, 0);
    assert.equal(e.ackFinalPending, 0);
    assert.equal(e.ackFinalClaimed, 0);
    assert.equal(e.ackFinalEmbedded, 3);
    assert.equal(e.ackFinalRetired, 1);
    assert.equal(e.ackFinalTotal, 4);

    // Revocation after enqueue, before claim, retires the pending row and never embeds it.
    const rev = s.revocationAfterEnqueueBeforeClaim;
    assert.equal(rev.implemented, true);
    assert.equal(rev.enqueuedWhileApproved, 1);
    assert.equal(rev.retiredBeforeClaimRows, 1);
    assert.equal(rev.retireReason, 'revoked-source');
    assert.equal(rev.embeddingsForRetiredSource, 0);
    assert.equal(rev.retiredRowsInEmbeddingResults, 0);
    assert.equal(rev.finalRetiredCount, 1);
    assert.deepStrictEqual(rev.retiredRowStatusInQueue, ['retired']);

    // Recursive forbidden field + sentinel scan over queue and embedding results tables.
    const f = s.forbiddenScan;
    assert.deepStrictEqual(f.tablesScanned, ['tutor.embedding_queue', 'tutor.embedding_results']);
    assert.equal(f.forbiddenFieldHits, 0);
    assert.equal(f.forbiddenTopKeyHits, 0);
    assert.equal(f.sentinelHits, 0);
    assert.ok(f.sentinelMarkerCount >= 10);
    assert.equal(f.sentinelMarkersChecked.length, f.sentinelMarkerCount);
    assert.equal(f.recursiveKeyAndValueScanPassed, true);

    // Honest scope and NOT_RUN boundaries.
    const b = s.boundaries;
    assert.equal(b.scopeLabel, 'LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_PINNED_IMAGE');
    assert.equal(b.fakeDeterministicEmbeddingCallback, true);
    assert.equal(b.realLlmCalled, false);
    assert.equal(b.realEmbeddingModelUsed, false);
    assert.equal(b.externalMessageBrokerUsed, false);
    assert.equal(b.persistence, 'PostgreSQL 17 durable queue table');
    assert.equal(b.springLive, 'NOT_RUN_SPRING_LIVE');
    assert.equal(b.externalSandbox, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(b.ciRun, 'NOT_RUN_CI');
    assert.equal(b.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(b.realEmbeddingModel, 'NOT_RUN_REAL_EMBEDDING');
    assert.equal(b.externalMqBroker, 'NOT_RUN_EXTERNAL_MQ_BROKER');

    // Throwaway container cleanup happens in finally and leaves zero prefixed containers.
    assert.equal(s.cleanup.containerRemovedInFinally, true);
    assert.equal(s.cleanup.leftoverContainersForPrefix, 0);
});
