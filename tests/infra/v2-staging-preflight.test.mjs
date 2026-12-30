import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { validateStagingEvidence, evaluateStagingPreflight, EXTERNAL_DRILL_IDS } = await import(
    '../../infra/release/v2-staging-preflight-check.mjs',
);

const SERVICE_PATH = 'infra/release/v2-staging-preflight-check.mjs';

function bundle(drills) {
    return { schemaVersion: 2, releaseCandidate: 'v2-clean-domain', drills };
}

const PASS_RAG = {
    id: 'RAG-08',
    status: 'PASS',
    metrics: { killSwitchLatencyMs: 9000, orphanReservations: 0 },
};
const PASS_CGROUPS = {
    id: 'CGROUPS-V2',
    status: 'PASS',
    metrics: { cgroupVersion: 2, seccompMode: 'filter' },
};
const PASS_PG = {
    id: 'PG17-FAILOVER',
    status: 'PASS',
    metrics: { duplicateClaimsDuringFailover: 0, amcheckExitCode: 0 },
};
const PASS_SMTP = { id: 'SMTP-RELAY', status: 'PASS', metrics: { secretLeakHits: 0 } };

function rejects(mutated, pattern) {
    assert.throws(() => validateStagingEvidence(mutated), pattern);
}

test('accepts a fully proven bundle and honest non-PASS drill states', () => {
    const proven = validateStagingEvidence(bundle([PASS_RAG, PASS_CGROUPS, PASS_PG, PASS_SMTP]));
    assert.equal(proven.ok, true);
    assert.deepEqual(
        proven.drills.map((drill) => [drill.id, drill.status]),
        [
            ['RAG-08', 'PASS'],
            ['CGROUPS-V2', 'PASS'],
            ['PG17-FAILOVER', 'PASS'],
            ['SMTP-RELAY', 'PASS'],
        ],
    );
    const honest = validateStagingEvidence(
        bundle(
            EXTERNAL_DRILL_IDS.map((id) => ({
                id,
                status: 'BLOCKED_EXTERNAL',
                missingCapability: 'history server: irrelevant fixture value',
            })),
        ),
    );
    assert.equal(honest.ok, true);
    for (const drill of honest.drills) assert.equal(drill.status, 'BLOCKED_EXTERNAL');
});

test('rejects a fake PASS without kill-switch and ledger-orphan proof', () => {
    rejects(
        bundle([{ id: 'RAG-08', status: 'PASS', metrics: { orphanReservations: 0 } }]),
        /killSwitchLatencyMs/,
    );
    rejects(
        bundle([{ id: 'RAG-08', status: 'PASS', metrics: { killSwitchLatencyMs: 60000, orphanReservations: 0 } }]),
        /killSwitchLatencyMs <= 15000/,
    );
    rejects(
        bundle([{ id: 'RAG-08', status: 'PASS', metrics: { killSwitchLatencyMs: 9000, orphanReservations: 1 } }]),
        /orphanReservations/,
    );
    rejects(bundle([{ id: 'RAG-08', status: 'PASS' }]), /metrics/);
});

test('rejects unproven cgroups v2 / seccomp containment claims', () => {
    rejects(
        bundle([{ id: 'CGROUPS-V2', status: 'PASS', metrics: { cgroupVersion: 1, seccompMode: 'filter' } }]),
        /cgroupVersion/,
    );
    rejects(
        bundle([{ id: 'CGROUPS-V2', status: 'PASS', metrics: { cgroupVersion: 2, seccompMode: 'unconfined' } }]),
        /seccompMode/,
    );
});

test('rejects unproven PG17 failover and amcheck claims', () => {
    rejects(
        bundle([{ id: 'PG17-FAILOVER', status: 'PASS', metrics: { duplicateClaimsDuringFailover: 1, amcheckExitCode: 0 } }]),
        /duplicateClaimsDuringFailover/,
    );
    rejects(
        bundle([{ id: 'PG17-FAILOVER', status: 'PASS', metrics: { duplicateClaimsDuringFailover: 0, amcheckExitCode: 3 } }]),
        /amcheckExitCode/,
    );
});

test('rejects an SMTP PASS that admits leaked tokens or passwords', () => {
    rejects(bundle([{ id: 'SMTP-RELAY', status: 'PASS', metrics: { secretLeakHits: 2 } }]), /secretLeakHits/);
});

test('rejects unknown statuses, unknown drill ids, duplicates and unlabelled blockers', () => {
    rejects(bundle([{ id: 'RAG-08', status: 'GREEN', metrics: {} }]), /status/);
    rejects(bundle([{ id: 'RAG-99', status: 'NOT_RUN' }]), /RAG-99/);
    rejects(bundle([PASS_RAG, { ...PASS_RAG }]), /duplicate/i);
    rejects(bundle([{ id: 'RAG-08', status: 'BLOCKED_EXTERNAL' }]), /missingCapability/);
    assert.throws(() => validateStagingEvidence({ schemaVersion: 2 }), /drills/);
});

test('fails closed on provider keys, bearer tokens, private keys and emails', () => {
    rejects(bundle([{ id: 'RAG-08', status: 'NOT_RUN', note: 'sk-live-abcdef1234567890' }]), /secret/i);
    rejects(bundle([{ id: 'RAG-08', status: 'NOT_RUN', note: 'Authorization: Bearer abcdefghijklmnop' }]), /secret/i);
    rejects(bundle([{ id: 'SMTP-RELAY', status: 'NOT_RUN', note: 'recipient learner@example.com' }]), /secret/i);
    rejects(bundle([{ id: 'SMTP-RELAY', status: 'NOT_RUN', note: '-----BEGIN RSA PRIVATE KEY-----' }]), /secret/i);
});

test('rejects raw routable IPv4 outside loopback and RFC 5737 documentation ranges', () => {
    rejects(bundle([{ id: 'CGROUPS-V2', status: 'NOT_RUN', host: '10.14.2.7' }]), /IPv4/);
    rejects(bundle([{ id: 'CGROUPS-V2', status: 'NOT_RUN', host: '172.16.40.9' }]), /IPv4/);
    const documented = validateStagingEvidence(
        bundle([
            { id: 'CGROUPS-V2', status: 'NOT_RUN', host: '192.0.2.10' },
            { id: 'SMTP-RELAY', status: 'NOT_RUN', host: '127.0.0.1' },
        ]),
    );
    assert.equal(documented.ok, true);
});

test('preflight is fail-closed to BLOCKED_EXTERNAL on this workstation', () => {
    const preflight = evaluateStagingPreflight({ env: {} });
    assert.equal(preflight.status, 'BLOCKED_EXTERNAL');
    assert.equal(preflight.localOnly, true);
    assert.deepEqual(
        preflight.drills.map((drill) => drill.id).sort(),
        [...EXTERNAL_DRILL_IDS].sort(),
    );
    for (const drill of preflight.drills) {
        assert.equal(drill.status, 'BLOCKED_EXTERNAL');
        assert.match(drill.missingCapability, /(host|relay|quota)/i);
    }
    assert.equal(evaluateStagingPreflight({ env: { CN_STAGING_LINUX_WORKER_HOST: 'worker-1' } }).status, 'BLOCKED_EXTERNAL');
});

test('CLI prints BLOCKED_EXTERNAL JSON with exit 0 and refuses a secret-bearing evidence file', () => {
    const clean = spawnSync(process.execPath, [SERVICE_PATH], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(clean.status, 0, clean.stderr);
    const payload = JSON.parse(clean.stdout);
    assert.equal(payload.status, 'BLOCKED_EXTERNAL');
    assert.equal(payload.drills.length, EXTERNAL_DRILL_IDS.length);

    const dir = mkdtempSync(join(tmpdir(), 'codenavi-preflight-'));
    const evidence = join(dir, 'evidence.json');
    writeFileSync(evidence, JSON.stringify(bundle([{ id: 'RAG-08', status: 'PASS', metrics: { killSwitchLatencyMs: 9000 } }])));
    const refused = spawnSync(process.execPath, [SERVICE_PATH, '--evidence', evidence], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH },
    });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /UNPROVEN|EVIDENCE/);
    assert.doesNotMatch(refused.stdout, /sk-|Bearer |@/);
});
