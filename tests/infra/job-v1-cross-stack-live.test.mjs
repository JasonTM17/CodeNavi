import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
    DEFAULT_REPO_ROOT,
    EVIDENCE_FILENAME,
    SCHEMA_VERSION,
    EXPECTED_LABELS,
    canonicalJson,
    evaluateInvariants,
    runAudit,
} from '../../infra/release/job-v1-cross-stack-audit.mjs';

const evidencePath = path.join(DEFAULT_REPO_ROOT, 'infra', 'release', EVIDENCE_FILENAME);

function readCommitted() {
    assert.ok(fs.existsSync(evidencePath), `missing committed evidence: ${EVIDENCE_FILENAME}`);
    const raw = fs.readFileSync(evidencePath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(raw, canonicalJson(parsed), 'evidence must be canonical sorted-key LF JSON');
    return parsed;
}

test('committed job-v1 cross-stack evidence is canonical and all invariants hold', () => {
    const ev = readCommitted();
    assert.equal(ev.schemaVersion, SCHEMA_VERSION);
    for (const [k, v] of Object.entries(EXPECTED_LABELS)) {
        assert.equal(ev.labels[k], v, `label ${k}`);
    }
    const evaluated = evaluateInvariants(ev);
    assert.equal(evaluated.ok, true, `invariant errors: ${evaluated.errors.join(', ')}`);
});

test('job-v1 cross-stack invariant evaluator rejects tampering across Go, Python, Dossier 52 and scheduler', () => {
    const base = readCommitted();
    const mutations = [
        ['go conflict broken', (e) => { e.goClient.conflictRejected409 = false; }],
        ['python canary leaked', (e) => { e.pythonClient.canaryLeaked = true; }],
        ['self attestation allowed', (e) => { e.dossier52.selfAttestRejected401 = false; }],
        ['db role insert allowed', (e) => { e.dossier52.roleInsertAttestAllowed = true; }],
        ['scheduler dead-letter missing', (e) => { e.scheduler.exhaustedDeadLetteredFinishedSe = false; }],
        ['external sandbox overclaimed', (e) => { e.labels.linuxGoJudgeSandbox = 'PASS'; }],
        ['leftover container', (e) => { e.cleanup.leftoverContainersPrefix = 1; }],
    ];
    for (const [name, mutate] of mutations) {
        const clone = structuredClone(base);
        mutate(clone);
        assert.equal(evaluateInvariants(clone).ok, false, `must reject: ${name}`);
    }
});

test('fresh live Spring+PG17+Go+Python cross-stack audit reproduces committed canonical evidence', { timeout: 180000 }, async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'j1xs-test-'));
    const freshPath = path.join(tempDir, 'fresh.json');
    try {
        const fresh = await runAudit({ outputPath: freshPath });
        const committed = readCommitted();
        assert.equal(fs.readFileSync(freshPath, 'utf8'), canonicalJson(fresh));
        assert.deepEqual(fresh, committed);
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});
