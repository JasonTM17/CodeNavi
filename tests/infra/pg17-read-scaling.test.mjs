import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EVIDENCE_PATH = path.join(ROOT, 'infra', 'release', 'pg17-read-scaling-evidence-v1.json');
const HA_COMPOSE_PATH = path.join(ROOT, 'apps', 'server', 'docker', 'docker-compose.postgres-ha.yml');

test('committed PG17 read-scaling evidence holds all Tier 1-4 invariants and honest boundaries', () => {
    const ev = JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8'));
    assert.equal(ev.schemaVersion, 1);
    assert.equal(ev.scope, 'local-loopback-docker');
    assert.equal(ev.flywayMigrationsApplied, 16);
    assert.equal(ev.seededProblems, 99);

    assert.equal(ev.coldStampede50.statusCounts['200'], 50);
    assert.equal(ev.warmCache1000x50.statusCounts['200'], 1000);
    assert.equal(ev.conditional304x500.statusCounts['304'], 500);
    assert.equal(ev.conditional304x500.totalBodyBytes, 0);

    // Warm L1 cache (1000 reqs) and 304 burst (500 reqs) perform zero disk reads and near-zero DB tuple fetches vs stats probe overhead
    const probeOverhead = ev.statsProbeOverhead.tupFetched;
    assert.ok(
        ev.warmCache1000x50.dbDelta.tupFetched <= probeOverhead + 100,
        `expected near-zero app DB tuple fetches when warm (got ${ev.warmCache1000x50.dbDelta.tupFetched}, probeOverhead ${probeOverhead})`,
    );
    assert.equal(ev.warmCache1000x50.dbDelta.blksRead, 0);
    assert.ok(
        ev.conditional304x500.dbDelta.tupFetched <= probeOverhead + 100,
        `expected near-zero app DB tuple fetches on 304 burst (got ${ev.conditional304x500.dbDelta.tupFetched}, probeOverhead ${probeOverhead})`,
    );
    assert.equal(ev.conditional304x500.dbDelta.blksRead, 0);

    assert.equal(ev.compressionBrowse50.gzipEncoding, 'gzip');
    assert.ok(ev.compressionBrowse50.gzipWireBytes < ev.compressionBrowse50.uncompressedBytes);
    assert.ok(ev.compressionBrowse50.savingsPct > 40);

    assert.equal(ev.immutableRevision.status, 200);
    assert.equal(ev.immutableRevision.cacheControl, 'public, max-age=31536000, immutable');
    assert.equal(ev.immutableRevision.vary.toLowerCase(), 'accept-encoding');
    assert.equal(ev.immutableRevision.draftStatus, 404);
    assert.equal(ev.immutableRevision.canaryLeaked, false);

    assert.equal(ev.writeRateLimiter.saw429, true);
    assert.equal(ev.writeRateLimiter.retryAfterPresent, true);

    assert.equal(ev.boundaries.staging1kTo10kVu, 'NOT_RUN_EXTERNAL_STAGING');
    assert.equal(ev.boundaries.redisL2Live, 'NOT_RUN_REDIS_OPTIONAL');
    assert.equal(ev.boundaries.asyncReplicaLive, 'NOT_RUN_SINGLE_NODE_LOCAL');
});

test('HA compose defines optional async read replica with hot_standby_feedback=off and ephemeral redis cache', () => {
    const yaml = fs.readFileSync(HA_COMPOSE_PATH, 'utf8');
    assert.match(yaml, /postgres-replica:/);
    assert.match(yaml, /profiles:\s*\["replica"\]/);
    assert.match(yaml, /hot_standby_feedback=off/);
    assert.match(yaml, /redis-cache:/);
    assert.match(yaml, /profiles:\s*\["redis"\]/);
    assert.match(yaml, /--appendonly[\s\S]{0,20}"no"/);
    assert.match(yaml, /allkeys-lru/);
});
