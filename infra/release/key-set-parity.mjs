// Phase 52 / TC-52 offline certification key-set parity and evidence eligibility.
// Pure module (no import side effects). Expected outcomes always come from the
// caller's independent case spec, never inferred from the record under test.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { PILLARS, readContent } from './candidate-dossier.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

export const BASE_PILLAR_PAIRS = Object.freeze({
    algorithms: 128,
    sql: 64,
    systemDesign: 20,
    designPatterns: 60,
});
export const BASE_TOTAL_PAIRS = 272;
export const C17_TOTAL_PAIRS = 276;
export const C17_PILOT_PROBLEM_IDS = Object.freeze([1, 2, 3, 4]);
export const NON_SE_VERDICTS = Object.freeze(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE']);
export const NEGATIVE_VERDICTS = Object.freeze(['WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE']);
export const CERTIFYING_CATEGORIES = Object.freeze(['positive', 'negative', 'leak-guard']);

export function sha256Lf(text) {
    return `sha256:${createHash('sha256').update(String(text).replace(/\r\n/g, '\n'), 'utf8').digest('hex')}`;
}

export function makeKey({ pillar, problemId, revision, runtime, digest }) {
    return `${pillar}:${problemId}:${revision}:${runtime}:${digest}`;
}

/**
 * Builds one canonical key per (problemId, contractVersion, runtime, contentDigest)
 * directly from each manifest's own `runtimes` array — never multiplying by a
 * uniform runtime count. Cross-checked against candidate-dossier readContent().
 *
 * runtimeAdditionsByProblemId is an in-memory simulation hook (used ONLY to model
 * hypothetical C17 on problemIds 1–4 without writing files or mutating contracts).
 */
export function buildContentKeyEntries(repoRoot, { runtimeAdditionsByProblemId = {} } = {}) {
    const liveSummary = readContent(repoRoot, contracts.MODE_RUNTIMES);
    const entries = [];
    for (const pillar of PILLARS) {
        const catalogAbs = resolve(repoRoot, pillar.catalog);
        const catalog = JSON.parse(readFileSync(catalogAbs, 'utf8'));
        const pillarRoot = resolve(repoRoot, dirname(pillar.catalog));
        for (const item of catalog.problems) {
            const problemId = item.problemId;
            const rel = pillar.manifestPath(item);
            const manifestPath = resolve(pillarRoot, rel);
            const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
            const revision = manifest.contractVersion;
            if (!Number.isInteger(revision) || revision < 1) {
                throw new Error(`Invalid contractVersion in ${rel}`);
            }
            const contentDigest = sha256Lf(readFileSync(manifestPath, 'utf8'));
            const runtimes = [...new Set(manifest.runtimes)];
            for (const extra of runtimeAdditionsByProblemId[problemId] ?? []) {
                if (!runtimes.includes(extra)) runtimes.push(extra);
            }
            runtimes.sort();
            for (const runtime of runtimes) {
                const simulated = (runtimeAdditionsByProblemId[problemId] ?? []).includes(runtime);
                if (!simulated) {
                    const allowed = contracts.runtimesForMode(manifest.mode, contracts.MODE_RUNTIMES);
                    if (!allowed.includes(runtime)) {
                        throw new Error(`Manifest ${rel} runtime ${runtime} not approved for mode ${manifest.mode}`);
                    }
                }
                entries.push({
                    key: makeKey({
                        pillar: pillar.key,
                        problemId,
                        revision,
                        runtime,
                        digest: contentDigest,
                    }),
                    pillar: pillar.key,
                    problemId,
                    slug: item.slug ?? rel.split('/')[0],
                    revision,
                    mode: manifest.mode,
                    runtime,
                    digest: contentDigest,
                    simulatedAddition: simulated,
                });
            }
        }
    }
    entries.sort((a, b) => a.key.localeCompare(b.key));

    // Cross-check totals against candidate-dossier's own independent counter (only exact when no simulated additions).
    const simulatedCount = entries.filter((e) => e.simulatedAddition).length;
    const observedSum = Object.values(BASE_PILLAR_PAIRS).reduce((a, b) => a + b, 0);
    if (observedSum !== BASE_TOTAL_PAIRS) throw new Error('BASE_PILLAR_PAIRS oracle sum mismatch');
    if (simulatedCount === 0) {
        if (entries.length !== BASE_TOTAL_PAIRS || entries.length !== sumPillarPairs(liveSummary.pillars)) {
            throw new Error(`Base pair count mismatch: built=${entries.length} liveSummary=${sumPillarPairs(liveSummary.pillars)}`);
        }
        for (const [pillarKey, expectedPairs] of Object.entries(BASE_PILLAR_PAIRS)) {
            const n = entries.filter((e) => e.pillar === pillarKey).length;
            if (n !== expectedPairs || n !== liveSummary.pillars[pillarKey].pairs) {
                throw new Error(`Pillar pair mismatch for ${pillarKey}: ${n} vs ${expectedPairs}/${liveSummary.pillars[pillarKey].pairs}`);
            }
        }
    }
    return { entries, keys: entries.map((e) => e.key), summary: liveSummary, simulatedAdditions: simulatedCount };
}

function sumPillarPairs(pillars) {
    return Object.values(pillars).reduce((acc, p) => acc + p.pairs, 0);
}

function keyOf(v) {
    return typeof v === 'string' ? v : v && typeof v.key === 'string' ? v.key : String(v);
}

/**
 * Symmetric set difference (Expected \ Actual) U (Actual \ Expected) plus explicit
 * duplicate reporting — catches equal-count ID swaps and duplicate-key padding
 * that total-count comparisons miss.
 */
export function symmetricDifferenceKeys(expectedKeys, actualKeys) {
    const expList = (expectedKeys ?? []).map(keyOf);
    const actList = (actualKeys ?? []).map(keyOf);
    const expectedSet = new Set(expList);
    const actualSet = new Set(actList);
    const missing = [...expectedSet].filter((k) => !actualSet.has(k)).sort();
    const unexpected = [...actualSet].filter((k) => !expectedSet.has(k)).sort();
    const counts = new Map();
    for (const k of actList) counts.set(k, (counts.get(k) ?? 0) + 1);
    const duplicateActual = [...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k).sort();
    return {
        ok: missing.length === 0 && unexpected.length === 0 && duplicateActual.length === 0,
        expectedCount: expList.length,
        actualCount: actList.length,
        expectedUniqueCount: expectedSet.size,
        actualUniqueCount: actualSet.size,
        missingCount: missing.length,
        unexpectedCount: unexpected.length,
        missing,
        unexpected,
        duplicateActual,
    };
}

export function slotIdOf(key, category) {
    return `${key}#${category}`;
}

/**
 * Evaluates certification evidence per (key, category) slot and only promotes a
 * key to certified when ALL expected categories for that key are certified.
 * - expectedVerdict always comes from `expectedCases` (never inferred from record).
 * - profile truth comes from external `profileAttestations` map (record self-claim ignored).
 * - `performance` records never count toward functional key coverage.
 * - skipped, SE, non-null infraErrorCode and unattested records never certify.
 */
export function evaluateCertificationParity({ expectedCases = [], records = [], profileAttestations = {} } = {}) {
    const specBySlot = new Map();
    for (const spec of expectedCases) {
        if (!spec || typeof spec.key !== 'string' || !CERTIFYING_CATEGORIES.includes(spec.category)) {
            throw new Error(`Invalid expectedCase entry: ${JSON.stringify(spec)}`);
        }
        const sid = slotIdOf(spec.key, spec.category);
        if (specBySlot.has(sid)) throw new Error(`Duplicate expectedCase slot: ${sid}`);
        specBySlot.set(sid, spec);
    }

    const expectedKeys = [...new Set(expectedCases.map((s) => s.key))].sort();
    const categoriesPerKey = new Map(expectedKeys.map((k) => [k, []]));
    for (const s of expectedCases) categoriesPerKey.get(s.key).push(s.category);

    const candidatesBySlot = new Map();
    const performanceRecords = [];
    const unexpectedRecords = [];
    for (const rec of records) {
        if (rec.category === 'performance') {
            performanceRecords.push(rec);
            continue;
        }
        const sid = slotIdOf(rec.key, rec.category);
        if (!specBySlot.has(sid)) {
            unexpectedRecords.push({ key: rec.key, category: rec.category, reason: 'unexpected-slot' });
            continue;
        }
        if (!candidatesBySlot.has(sid)) candidatesBySlot.set(sid, []);
        candidatesBySlot.get(sid).push(rec);
    }

    const missingSlots = [];
    const certifiedSlots = new Set();
    const nonCertifyingEvidence = [];
    for (const [sid, spec] of specBySlot.entries()) {
        const candidates = candidatesBySlot.get(sid) ?? [];
        const reasons = [];
        if (candidates.length === 0) {
            const perfForKey = performanceRecords.filter((r) => r.key === spec.key);
            reasons.push(perfForKey.length ? 'performance-only-no-functional-record' : 'no-record');
        } else {
            if (candidates.length > 1) reasons.push('duplicate-certification-record');
            for (const rec of candidates) {
                const recReasons = evaluateSingleRecord(rec, spec, profileAttestations);
                for (const r of recReasons) reasons.push(r);
                if (recReasons.length) {
                    nonCertifyingEvidence.push({ key: spec.key, category: spec.category, reasons: recReasons });
                }
            }
        }
        if (reasons.length === 0) certifiedSlots.add(sid);
        else missingSlots.push({ key: spec.key, category: spec.category, slot: sid, reasons: [...new Set(reasons)].sort() });
    }

    const certifiedKeys = expectedKeys.filter((key) => categoriesPerKey.get(key).every((cat) => certifiedSlots.has(slotIdOf(key, cat))));
    const keyDiff = symmetricDifferenceKeys(expectedKeys, certifiedKeys);
    const performanceOnlySlots = missingSlots.filter((m) => m.reasons.includes('performance-only-no-functional-record')).map((m) => m.slot).sort();
    const ok = missingSlots.length === 0 && keyDiff.ok && unexpectedRecords.length === 0;

    const byCategory = {};
    for (const cat of CERTIFYING_CATEGORIES) {
        const slotsInCat = [...specBySlot.values()].filter((s) => s.category === cat);
        const certifiedInCat = slotsInCat.filter((s) => certifiedSlots.has(slotIdOf(s.key, s.category))).length;
        byCategory[cat] = { expected: slotsInCat.length, certified: certifiedInCat };
    }

    return {
        ok,
        expectedKeyCount: expectedKeys.length,
        certifiedKeyCount: certifiedKeys.length,
        certifiedSlotCount: certifiedSlots.size,
        expectedSlotCount: specBySlot.size,
        missing: keyDiff.missing,
        unexpected: keyDiff.unexpected,
        missingSlots,
        performanceOnlySlots,
        performanceRecordCount: performanceRecords.length,
        unexpectedRecords,
        nonCertifyingEvidence,
        byCategory,
    };
}

function evaluateSingleRecord(rec, spec, profileAttestations) {
    const reasons = [];
    if (rec.skipped === true || rec.status === 'NOT_RUN') reasons.push('skipped-not-certified');
    if (rec.verdict === 'SE' || (rec.infraErrorCode !== undefined && rec.infraErrorCode !== null)) {
        reasons.push('infra-error-se');
    }
    if (typeof rec.verdict !== 'string' || !NON_SE_VERDICTS.includes(rec.verdict)) {
        if (!reasons.includes('infra-error-se')) reasons.push('invalid-or-incomplete-verdict');
    }
    if (!rec.profileId || profileAttestations[rec.profileId] !== true) {
        // Self-claimed rec.profileAttested is deliberately never trusted here.
        reasons.push('unattested-profile');
    }
    if (spec.expectedRevisionId !== undefined && rec.revisionId !== spec.expectedRevisionId) {
        reasons.push('revision-mismatch');
    }

    // Only apply outcome comparison if verdict itself is a valid non-SE verdict.
    if (typeof rec.verdict === 'string' && NON_SE_VERDICTS.includes(rec.verdict)) {
        if (spec.category === 'positive' && rec.verdict !== 'AC') {
            reasons.push('expected-verdict-mismatch');
        }
        if (spec.category === 'negative') {
            const okVerdicts = spec.expectedVerdict ? [spec.expectedVerdict] : NEGATIVE_VERDICTS;
            if (!okVerdicts.includes(rec.verdict)) reasons.push('expected-verdict-mismatch');
        }
        if (spec.category === 'leak-guard') {
            if (spec.expectedVerdict && rec.verdict !== spec.expectedVerdict) reasons.push('expected-verdict-mismatch');
            if (rec.leakDetected !== false) reasons.push('data-leak-or-unproven');
        }
    }
    return [...new Set(reasons)];
}
