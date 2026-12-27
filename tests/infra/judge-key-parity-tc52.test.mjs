import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readContent } from '../../infra/release/candidate-dossier.mjs';
import {
    BASE_PILLAR_PAIRS,
    BASE_TOTAL_PAIRS,
    C17_PILOT_PROBLEM_IDS,
    C17_TOTAL_PAIRS,
    buildContentKeyEntries,
    evaluateCertificationParity,
    makeKey,
    sha256Lf,
    symmetricDifferenceKeys,
} from '../../infra/release/key-set-parity.mjs';
import { runStartupAttestation } from '../../apps/api/src/executors/sysdesign/startup-attestation.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

function positiveSpecs(keys, profileId = 'profile-linux-judge-v1') {
    return { specs: keys.map((key) => ({ key, category: 'positive' })), profileId };
}

test('TC-52 base expected certification set has exactly 272 unique manifest-derived keys across 4 pillars', () => {
    const built = buildContentKeyEntries(root);
    assert.equal(built.keys.length, BASE_TOTAL_PAIRS);
    assert.equal(new Set(built.keys).size, BASE_TOTAL_PAIRS);
    assert.equal(built.summary.version, '99/128');
    assert.equal(built.summary.problems, 99);
    assert.equal(built.summary.algorithmPairs, 128);
    for (const [pillar, pairs] of Object.entries(BASE_PILLAR_PAIRS)) {
        assert.equal(built.entries.filter((e) => e.pillar === pillar).length, pairs, pillar);
    }
    for (const e of built.entries) {
        assert.ok(e.revision >= 1);
        assert.match(e.digest, /^sha256:[0-9a-f]{64}$/);
        assert.ok(e.runtime !== 'c', 'C17 must stay out of default certified runtime set');
    }
    // SHA-256 digest is CRLF-independent so Windows and Linux checkouts certify identical bundles.
    assert.equal(sha256Lf('a\r\nb\r\n'), sha256Lf('a\nb\n'));
});

test('TC-52 C17 hypothetical 276 set differs from base by exactly the 4 C17 keys on pilot problemIds 1–4 (in-memory only)', () => {
    const base = buildContentKeyEntries(root).keys;
    const overrides = Object.fromEntries(C17_PILOT_PROBLEM_IDS.map((id) => [id, ['c']]));
    const c17Built = buildContentKeyEntries(root, { runtimeAdditionsByProblemId: overrides });
    assert.equal(c17Built.keys.length, C17_TOTAL_PAIRS);
    assert.equal(c17Built.simulatedAdditions, 4);

    const c17VsBase = symmetricDifferenceKeys(c17Built.keys, base);
    assert.equal(c17VsBase.ok, false);
    assert.equal(c17VsBase.missingCount, 4, 'expected 276 keys missing from 272 set');
    assert.equal(c17VsBase.unexpectedCount, 0);
    assert.ok(c17VsBase.missing.every((k) => k.split(':')[2] === '1' && k.split(':')[3] === 'c'));

    const baseVsC17 = symmetricDifferenceKeys(base, c17Built.keys);
    assert.equal(baseVsC17.missingCount, 0);
    assert.equal(baseVsC17.unexpectedCount, 4, 'extra C17 keys are unexpected when C17 is not in expected set');
    assert.equal(c17VsBase.missing.join('\n'), baseVsC17.unexpected.join('\n'));

    // ProblemIds 1–4 are the four algorithm pilot slugs named in plan/ADR 0016.
    const c17Entries = c17Built.entries.filter((e) => e.simulatedAddition);
    assert.deepEqual(c17Entries.map((e) => e.problemId).sort(), [1, 2, 3, 4]);
    assert.ok(c17Entries.every((e) => e.slug.match(/^0[1-4]-/)));
});

test('TC-52 symmetric set difference catches equal-count ID swap and duplicate padding that count-only checks miss', () => {
    const base = buildContentKeyEntries(root).keys;
    const swapped = [`fake-algorithm:9999:1:cpp:sha256:${'0'.repeat(64)}`, ...base.slice(1)];
    assert.equal(swapped.length, base.length, 'same total count 272');
    const diff = symmetricDifferenceKeys(base, swapped);
    assert.equal(diff.ok, false);
    assert.equal(diff.expectedCount, base.length);
    assert.equal(diff.actualCount, base.length);
    assert.deepEqual(diff.missing, [base[0]]);
    assert.deepEqual(diff.unexpected, [swapped[0]]);

    const padded = [...base.slice(0, 271), base[0]];
    assert.equal(padded.length, 272);
    const padDiff = symmetricDifferenceKeys(base, padded);
    assert.equal(padDiff.ok, false);
    assert.equal(padDiff.actualCount, 272);
    assert.equal(padDiff.actualUniqueCount, 271);
    assert.deepEqual(padDiff.missing, [base[271]]);
    assert.deepEqual(padDiff.duplicateActual, [base[0]]);

    assert.equal(symmetricDifferenceKeys(base, [...base].reverse()).ok, true, 'order does not matter for sets');
});

test('TC-52 evaluation separates positive, negative and leak-guard slots and excludes skipped/SE/unattested/wrong-verdict evidence', () => {
    const keys = buildContentKeyEntries(root).keys.slice(0, 6);
    const cases = [];
    for (const key of keys) {
        cases.push({ key, category: 'positive' });
        cases.push({ key, category: 'negative', expectedVerdict: 'WA' });
        cases.push({ key, category: 'leak-guard', expectedVerdict: 'WA' });
    }
    const profileId = 'profile-linux-judge-v1';
    const profileAttestations = { [profileId]: true };
    const records = [];
    for (const s of cases) {
        records.push({
            key: s.key,
            category: s.category,
            verdict: s.category === 'positive' ? 'AC' : 'WA',
            leakDetected: s.category === 'leak-guard' ? false : undefined,
            profileId,
            revisionId: 'rev-100',
            infraErrorCode: null,
        });
    }
    const clean = evaluateCertificationParity({ expectedCases: cases, records, profileAttestations });
    assert.equal(clean.ok, true, JSON.stringify(clean.missingSlots));
    assert.equal(clean.certifiedKeyCount, keys.length);
    assert.equal(clean.certifiedSlotCount, cases.length);
    assert.deepEqual(clean.byCategory.negative, { expected: 6, certified: 6 });
    assert.deepEqual(clean.byCategory['leak-guard'], { expected: 6, certified: 6 });

    const broken = structuredClone(records);
    // 1: infra error forced to SE on positive of key 0 — must never count as pass or WA-negative.
    broken[0] = { ...broken[0], verdict: 'SE', infraErrorCode: 'SANDBOX_TIMEOUT' };
    // 2: negative expected WA got AC (learner bypass / wrong verdict).
    broken[1] = { ...broken[1], verdict: 'AC' };
    // 3: leak-guard observed leakDetected true despite expectedVerdict WA mismatching — both caught.
    broken[2] = { ...broken[2], leakDetected: true };
    // 4: skipped=true even though verdict claims AC -> skip is not certified.
    broken[3] = { ...broken[3], skipped: true };
    // 5: record self-claims profileAttested:true but external attestation map rejects profileId.
    broken[6] = { ...broken[6], profileId: 'profile-unverified-vm', profileAttested: true };
    // 6: performance record replaces positive functional record on key 3 (slot index 9 -> positive of key 3 is index 9).
    broken[9] = { key: keys[3], category: 'performance', verdict: 'AC', p95Ms: 12, profileId };

    const bad = evaluateCertificationParity({ expectedCases: cases, records: broken, profileAttestations });
    assert.equal(bad.ok, false);
    assert.equal(bad.certifiedKeyCount, 2, 'only key4 and key5 keep all 3 categories certified; keys 0,1,2,3 each lose at least one slot');
    const slotReasons = (slot) => bad.missingSlots.find((m) => m.slot === slot)?.reasons ?? [];
    assert.ok(slotReasons(`${keys[0]}#positive`).includes('infra-error-se'));
    assert.ok(slotReasons(`${keys[0]}#negative`).includes('expected-verdict-mismatch'));
    assert.ok(slotReasons(`${keys[0]}#leak-guard`).includes('data-leak-or-unproven'));
    assert.ok(slotReasons(`${keys[1]}#positive`).includes('skipped-not-certified'));
    assert.ok(slotReasons(`${keys[2]}#positive`).includes('unattested-profile'));
    assert.ok(bad.performanceOnlySlots.includes(`${keys[3]}#positive`));

    // Equal key set still has 6 expected keys; missing slots identify exact failed case categories.
    assert.ok(bad.missingSlots.length >= 6);
});

test('TC-52 duplicate certification records and revision mismatch never certify silently', () => {
    const key = 'algorithms:1:1:cpp:sha256:' + '1'.repeat(64);
    const cases = [{ key, category: 'positive', expectedRevisionId: 'rev-2' }];
    const profileAttestations = { p1: true };
    const goodRec = { key, category: 'positive', verdict: 'AC', profileId: 'p1', revisionId: 'rev-2', infraErrorCode: null };

    assert.equal(evaluateCertificationParity({ expectedCases: cases, records: [goodRec], profileAttestations }).ok, true);
    const dup = evaluateCertificationParity({ expectedCases: cases, records: [goodRec, { ...goodRec }], profileAttestations });
    assert.equal(dup.ok, false);
    assert.ok(dup.missingSlots[0].reasons.includes('duplicate-certification-record'));

    const wrongRev = evaluateCertificationParity({ expectedCases: cases, records: [{ ...goodRec, revisionId: 'rev-1' }], profileAttestations });
    assert.equal(wrongRev.ok, false);
    assert.ok(wrongRev.missingSlots[0].reasons.includes('revision-mismatch'));

    const extraUnexpected = evaluateCertificationParity({
        expectedCases: cases,
        records: [goodRec, { ...goodRec, category: 'negative' }],
        profileAttestations,
    });
    assert.equal(extraUnexpected.ok, false, 'unexpected extra slot record must block clean certification');

    const k2 = makeKey({ pillar: 'sql', problemId: 1, revision: 1, runtime: 'postgresql', digest: 'sha256:' + '2'.repeat(64) });
    assert.equal(typeof k2, 'string');
});

test('TC-52 real SysDesign 11/11 startup attestation invariants and 20/20 golden vectors are present and passing', () => {
    const att = runStartupAttestation();
    assert.equal(att.passed, true);
    const checkNames = Object.keys(att.checks);
    assert.equal(checkNames.length, 11, 'startup-attestation.ts defines exactly 11 checks');
    assert.ok(checkNames.every((k) => att.checks[k] === true));
    assert.match(att.runtimeDigest, /^sha256:[0-9a-f]{64}$/);

    const golden = JSON.parse(readFileSync(resolve(root, 'tests/sysdesign/golden-vectors.json'), 'utf8'));
    assert.equal(golden.vectors.length, 20, 'exact 20 golden vectors frozen');
    assert.equal(golden.vectors.filter((v) => v.reference && v.starter).length, 20);
});

test('TC-52 job-v1 schema and live contracts keep 7 certified runtimes (no C17 and no Rust runtime)', () => {
    const schema = JSON.parse(readFileSync(resolve(root, 'packages/contracts/judging/job-v1.schema.json'), 'utf8'));
    const jobText = JSON.stringify(schema);
    const props = schema.properties ?? schema.$defs ?? {};
    void props;
    // Locate runtime enum anywhere in schema tree and assert exact 7-set membership.
    const enums = [];
    (function walk(node) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node.enum) && node.enum.includes('cpp')) enums.push(node.enum);
        for (const v of Object.values(node)) walk(v);
    })(schema);
    assert.ok(enums.length > 0, `runtime enum present in job-v1 schema (${jobText.length}B)`);
    for (const en of enums) {
        assert.deepEqual([...en].sort(), ['cpp', 'java', 'javascript', 'mysql', 'postgresql', 'python', 'sysdesign_sim']);
    }
    assert.ok(!contracts.MODE_RUNTIMES.stdin_stdout.includes('c'), 'C17 runtime not enabled in MODE_RUNTIMES');
    const live = readContent(root, contracts.MODE_RUNTIMES);
    assert.equal(live.algorithmPairs, 128);
});
