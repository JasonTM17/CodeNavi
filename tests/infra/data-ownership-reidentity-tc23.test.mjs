import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runReidentityScenario, assertEvidenceRedacted, EVIDENCE_REL } from '../../infra/release/data-ownership-reidentity-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 23 re-identity, account switch, replay and restore scenarios on real MongoMemoryServer', async (t) => {
    t.diagnostic('running real MongoMemoryServer 7.0.24 + HTTP app on port 0 (non-8888)');
    const live = await runReidentityScenario();
    const committedRaw = readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8');
    const committed = JSON.parse(committedRaw);

    assertEvidenceRedacted(committed, live.forbiddenStringsCheckInput);
    assertEvidenceRedacted({ summary: live.summary }, live.forbiddenStringsCheckInput);
    assert.deepEqual(live.summary, committed.summary, 'deterministic summary must match committed evidence JSON');

    const s = live.summary;
    // Core scenarios from checklist item 3 all execute with proven invariants:
    assert.equal(s.accountSwitchCrossUserBlocked, true);
    assert.equal(s.crossDomainCacheKeyIsolationVerified, true);
    assert.equal(s.liveErasureZeroCanaryInThreeLocations, true);
    assert.equal(s.warmCacheFlushedOnErasure, true);
    assert.equal(s.duplicateUsernameRegistrationRejectedCode, 'USERNAME_UNAVAILABLE');
    assert.equal(s.revokedSessionS1RejectedByHttpStatus, 401);
    assert.equal(s.reAuthNewSessionValidOverHttp, true);
    assert.equal(s.postErasureNewSubmissionSurvivesOldTombstoneReplay, true);
    assert.equal(s.snapshotPhysicallyResurrectedCanaryBeforeReplay, true);
    assert.equal(s.closedGateBlockedWarmPrimedCacheDuringRestore, true);
    assert.equal(s.postReplayMarkerOccurrences, 0);
    assert.equal(s.postReplayResidualCodeFields, 0);
    assert.equal(s.postReplayCacheHoldsZeroCanary, true);
    assert.equal(s.crossDomainSchoolRecordSurvivesDefaultTombstoneReplay, true);
    assert.equal(s.otherUserCodeSurvivesRestoreReplay, true);
    assert.equal(s.independentLedgerTombstoneCountAfterRestore, 1);

    // Both Phase 23 findings are now verified FIXED (erased DTO returns 200 source-less;
    // revoked session S1 stays invalidated after snapshot restore via independent ledger replay):
    assert.equal(s.erasedRecordHttpGetStatus, 200);
    assert.equal(s.erasedRecordHttpGetSourceErased, true);
    assert.equal(s.erasedRecordHttpGetSourceIsNull, true);
    assert.equal(s.erasedRecordHttpGetErrorCode, null);
    assert.equal(s.erasedRecordHttpGetLeaksZeroCanary, true, '200 source-erased DTO must never leak erased source bytes');
    assert.equal(s.independentLedgerRevocationWatermarkCountAfterRestore, 1);
    assert.equal(s.sessionRevocationWatermarksReplayed, 1);
    assert.equal(s.sessionsRevokedOnRestoreReplay, 1);
    assert.equal(s.sessionS1RevokedThenResurrectedByFullDbSnapshotRestore, false);
    assert.equal(s.sessionS2CreatedAfterSnapshotWipedByRestore, true);
    assert.equal(s.resurrectedSessionS1CanReadErasedCanarySource, false);
    assert.equal(s.resurrectedSessionS1HttpReadStatus, 401);

    const findingIds = committed.findings.map((f) => f.id);
    assert.deepEqual(findingIds, ['FINDING-P23-ERASED-RECORD-HTTP-DTO-500', 'FINDING-P23-SESSION-ROLLBACK-ON-RESTORE']);
    assert.equal(committed.findings[0].status, 'fixed');
    assert.equal(committed.findings[1].status, 'fixed-in-reference-helper');
    for (const f of committed.findings) {
        assert.ok(f.owner && f.summary && f.mitigatingEvidence, 'finding must carry owner, evidence and mitigation');
    }
});
