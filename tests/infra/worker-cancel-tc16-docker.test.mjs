// Phase 16 / TC-16 opt-in Docker SQL cancel verification (PostgreSQL 17 + MySQL 8.4).
// Runs ONLY when CODENAVI_TC16_DOCKER=1 is set explicitly. With that flag set,
// skipped count must be 0. Never touches port 8888; server binds 127.0.0.1 port 0.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runDockerSqlVerification } from '../../infra/release/worker-cancel-audit.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const enabled = process.env.CODENAVI_TC16_DOCKER === '1';

test('TC-16 Docker SQL cancel: real PostgreSQL 17 + MySQL 8.4 containers cancelled via /v1/cancel, 0 leftovers, control AC', {
    skip: enabled ? false : 'opt-in Docker verification: set CODENAVI_TC16_DOCKER=1 to run',
    timeout: 300_000,
}, () => {
    const d = runDockerSqlVerification(repoRoot);
    assert.equal(d.scriptExitCode, 0);
    assert.notEqual(d.port, 8888);
    assert.equal(d.productionIsolationEvidence, false);
    assert.equal(d.preflight.postgresql.available, true);
    assert.equal(d.preflight.mysql.available, true);
    assert.match(d.images.postgresql, /@sha256:[0-9a-f]{64}$/);
    assert.match(d.images.mysql, /@sha256:[0-9a-f]{64}$/);

    assert.ok(d.maxConcurrentOwnedContainers <= 2, `never exceed 2 concurrent SQL slot containers (saw ${d.maxConcurrentOwnedContainers})`);
    assert.equal(d.distinctContainerIdsSeen >= 4, true, 'cancelled slot container and fresh control slot container must be distinct');
    assert.deepEqual(d.leftoverManagedIds, []);
    assert.deepEqual(d.leftoverOwnedIds, []);
    assert.equal(d.fallbackCleanupNeeded, 0, 'every slot container must be cleaned by worker itself without fallback rm');
    assert.deepEqual(d.slotRootEntriesAfterAll, []);
    assert.equal(d.protectedExternalStillPresent, true, 'protected external containers (autonova/codenavi-restore/ecommerce_car/nexachat) untouched');

    for (const dialect of ['postgresql', 'mysql']) {
        const row = d.dialects[dialect];
        assert.equal(row.cancelHttpStatus, 202, `${dialect} cancel HTTP`);
        assert.deepEqual(row.cancelResponse, { cancelRequested: true });
        assert.equal(row.executeHttpStatus, 200);
        assert.equal(row.executeLifecycle, 'canceled');
        assert.equal(row.executeVerdict, 'SE');
        assert.equal(row.executeReasonCode, 'CANCELED');
        assert.ok(row.timingMs.cleanup >= 0, `${dialect} cleanup timing present`);
        assert.ok(row.activeContainerIdsAtCancel.length >= 1, `${dialect} had a real running DB container at cancel time`);
        assert.deepEqual(row.leftoverContainersAtCancelResponse, [], `${dialect} 0 leftover containers at cancel response`);
        assert.equal(row.slotDirsRemainingAfterCancel, 0, `${dialect} 0 leftover slot dirs after cancel`);
        assert.equal(row.control.verdict, 'AC', `${dialect} subsequent control query AC`);
        assert.equal(row.control.reasonCode, 'ACCEPTED');
        assert.equal(row.control.passed, row.control.total);
    }
    assert.match(String(d.dialects.postgresql.control.serverVersion), /^17\./);
    assert.match(String(d.dialects.mysql.control.serverVersion), /^8\.4\./);
});
