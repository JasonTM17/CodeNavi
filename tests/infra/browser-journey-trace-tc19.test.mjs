import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runBrowserJourneyTrace, EVIDENCE_REL } from '../../infra/release/browser-journey-trace-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

test('Phase 19: real Chromium Run, Submit, reload read-back and replay trace to MemoryStore records with operator/privacy tags', async () => {
    const live = await runBrowserJourneyTrace();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8'));

    assert.deepEqual(live.summary, committed.summary, 'deterministic summary matches committed evidence');
    const hashes = live.steps.map((s) => s.recordIdHash);
    assert.ok(hashes.every((h) => /^[0-9a-f]{16}$/.test(h)), '16-hex redacted hashes');
    assert.notEqual(hashes[0], hashes[1], 'Run and Submit hash distinct recordIds');
    for (const step of live.steps) {
        assert.ok(step.requestIds.every((id) => /^trace-p19-browser-/.test(id)), 'only synthetic requestIds in trace');
    }

    const s = live.summary;
    assert.equal(s.browserPageLoaded, true);
    assert.equal(s.port8888Used, false);
    assert.equal(s.ephemeralPortUsed, true);
    assert.equal(s.sessionCookieInBrowserJar, true);
    assert.equal(s.runAdmissionStatus, 202);
    assert.equal(s.runFinalVerdict, 'AC');
    assert.equal(s.runStarsAbsent, true);
    assert.equal(s.submitAdmissionStatus, 202);
    assert.equal(s.submitFinalVerdictAfterReload, 'AC');
    assert.equal(s.submitStarsAfterReload, 3);
    assert.equal(s.pageReloadedBeforeSubmitReadBack, true);
    assert.equal(s.reloadReadSameRecordIdAndVerdict, true);
    assert.equal(s.idempotentReplayFromBrowserSameRecordId, true);
    assert.equal(s.recordRowCountUnchangedByReplay, true);
    assert.equal(s.runAndSubmitDistinctRecordIds, true);
    assert.equal(s.allIdsDistinctWithinEachTrace, true);
    assert.equal(s.allRequestIdsEchoed, true);
    assert.equal(s.allKeyStepsObservedByPlaywrightNetwork, true);
    assert.equal(s.taskPayloadContainsNoRawSource, true);
    assert.equal(s.publicDtoAllowlistVerifiedOnAllReads, true);
    assert.equal(s.attemptIdAbsentFromBrowserDto, true);
    assert.equal(s.chromeUncaughtPageErrorCount, 0);

    // Each traced flow step names operator owner and privacy boundary at every hop.
    assert.equal(live.steps.length, 2);
    for (const step of live.steps) {
        assert.ok(Array.isArray(step.hops) && step.hops.length === 5, '5 hops tagged per step');
        for (const hop of step.hops) {
            assert.ok(hop.edgeRef && hop.operatorOwner && hop.protocol && hop.writePermission && hop.dataClassCrossing && hop.privacyBoundary, 'complete hop metadata');
        }
    }

    // Committed JSON itself carries no code snippet or credential-like material.
    const ser = JSON.stringify(committed);
    assert.ok(!ser.includes('print(') && !ser.includes('codenavi_sid=') && !ser.includes('csrfToken":"'));
    assert.ok(Array.isArray(committed.notRunBoundaries) && committed.notRunBoundaries.length >= 3);
});
