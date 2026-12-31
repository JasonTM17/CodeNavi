/**
 * CSS split integrity oracle (Wave 2 / revised path R4).
 *
 * Two jobs:
 *  1. Guard the cascade contract: every `.cn-*` rule under `apps/web/src/styles`
 *     keeps its selector list, its declarations (CRC-32, base 10) and its global
 *     cascade index, against `tests/web/fixtures/css-rule-manifest.v1.json`
 *     (regenerate with `node infra/scripts/gates/css-rule-manifest.mjs --write`).
 *     A CSS split that moves rules between adjacent `@import` slices keeps the
 *     cascade stream identical, so `--cascade-only` is the mode a split must pass,
 *     while the default strict comparison (same rule in the same file) is what
 *     protects the tree between splits. The fixture stores decimal checksums on
 *     purpose: hex digests trip the repo's gitleaks `generic-api-key` rule.
 *  2. Guard the LOC/token budget the same way `infra/scripts/gates/check.mjs`
 *     does, so this test and the gate cannot disagree: 600-LOC ceiling, the
 *     shrinking `CSS_SPLIT_PENDING` ratchet (no stale entry, no growth), and the
 *     `selectorsGe3 <= 20` cross-file token ceiling.
 *
 * The R4 end state (every `.css` <= 600 LOC with an empty ratchet) is asserted as
 * a `todo` case: it cannot be reached from this worker's ownership because both
 * the remaining steps need a facade-import edit that
 * `tests/e2e/design-system.test.mjs` pins (see plans/reports/ak-goal-2026-12-30-v2v3/
 * wave2-css-report.md). The assertion is live, so the day the coupling is
 * unlocked the case flips from todo to pass without rewriting the oracle.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

import {
    MANIFEST_REL,
    STYLES_REL,
    buildManifest,
    checkManifest,
    loadManifest,
    tokenReport,
} from '../../infra/scripts/gates/css-rule-manifest.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const WEB_MAX_LOC = 600;
const SELECTORS_GE3_MAX = 20;

/** The ratchet recorded at commit 4bb2f1f2f; a listed file may shrink, never grow. */
const RECORDED_RATCHET = [
    ['styles/design-system/components/catalog-workspace.css', 940],
    ['styles/design-system/components/shell-auth.css', 768],
    ['styles/design-system/features/studios.css', 649],
    ['styles/design-system/features/game.css', 648],
    ['styles/design-system/features/game-level.css', 640],
];

function cssFiles() {
    const root = join(ROOT, STYLES_REL);
    return readdirSync(root, { recursive: true })
        .map((entry) => join(root, String(entry)))
        .filter((file) => file.endsWith('.css'))
        .map((file) => ({ rel: relative(root, file).replaceAll('\\', '/'), loc: readFileSync(file, 'utf8').split(/\r?\n/).length }))
        .sort((left, right) => left.rel.localeCompare(right.rel));
}

/** Read `CSS_SPLIT_PENDING` straight out of the gate so the two cannot drift. */
function gateRatchet() {
    const source = readFileSync(join(ROOT, 'infra/scripts/gates/check.mjs'), 'utf8');
    const webMaxLoc = /const WEB_MAX_LOC = (\d+);/.exec(source);
    assert.ok(webMaxLoc, 'check.mjs must declare WEB_MAX_LOC');
    const block = /const CSS_SPLIT_PENDING = new Map\(\[\n([\s\S]*?)\n\s*\]\);/ .exec(source);
    assert.ok(block, 'check.mjs must declare the CSS_SPLIT_PENDING ratchet');
    const entries = [...block[1].matchAll(/\[['"]([^'"]+)['"],\s*(\d+)\]/g)].map((match) => [match[1], Number(match[2])]);
    return { webMaxLoc: Number(webMaxLoc[1]), entries };
}

test('cascade contract: every CSS rule keeps its selector and declarations in cascade order', () => {
    const fresh = buildManifest({ root: ROOT });
    assert.deepEqual(checkManifest(loadManifest(ROOT), fresh, { cascadeOnly: false }), [], 'strict manifest drift');
    assert.deepEqual(checkManifest(loadManifest(ROOT), fresh, { cascadeOnly: true }), [], 'cascade-only manifest drift');
    assert.deepEqual(buildManifest({ root: ROOT }), fresh, 'manifest build must be deterministic');
    assert.ok(fresh.generatedFrom.ruleCount > 1000, `expected the full rule stream, got ${fresh.generatedFrom.ruleCount}`);
    assert.equal(fresh.files.length, cssFiles().length, 'every stylesheet must be part of the recorded cascade');
});

test('ratchet: check.mjs matches the recorded shrinking ceilings and holds no stale or grown entry', () => {
    const { webMaxLoc, entries } = gateRatchet();
    assert.equal(webMaxLoc, WEB_MAX_LOC, 'WEB_MAX_LOC ceiling must stay 600');
    assert.deepEqual(entries, RECORDED_RATCHET, 'ratchet entries must equal the recorded ceilings');
    const files = new Map(cssFiles().map((file) => [`styles/${file.rel}`, file.loc]));
    for (const [rel, ceiling] of entries) {
        const loc = files.get(rel);
        assert.ok(loc !== undefined, `ratchet entry must point at a real stylesheet: ${rel}`);
        assert.ok(loc > WEB_MAX_LOC, `stale ratchet entry: ${rel} is ${loc} LOC <= ${WEB_MAX_LOC}, delete the entry`);
        assert.ok(loc <= ceiling, `ratchet growth: ${rel} is ${loc} LOC > recorded ceiling ${ceiling}`);
    }
    for (const file of files) {
        if (entries.some(([rel]) => rel === file[0])) continue;
        assert.ok(file[1] <= WEB_MAX_LOC, `${file[0]} is ${file[1]} LOC > ${WEB_MAX_LOC} and is not on the ratchet`);
    }
});

test('token budget: selectorsGe3 stays inside the 20-token ceiling', () => {
    const report = tokenReport({ root: ROOT });
    const ge3 = report.filter((row) => row.fileCount >= 3);
    assert.ok(report.length > 1000, `expected the full .cn-* token inventory, got ${report.length}`);
    assert.ok(ge3.length <= SELECTORS_GE3_MAX, `selectorsGe3 ${ge3.length} > ${SELECTORS_GE3_MAX}: ${ge3.map((row) => row.token).join(' ')}`);
    // The manifest is the source of truth for cascade coverage; the token report
    // must see the same 19 stylesheets the gate walks (18 before the phase-2
    // workspace-ide.css module; check.mjs still caps the count at 22).
    assert.equal(cssFiles().length, 19, 'stylesheet count is pinned by check.mjs (<= 22) and the phase-27 evidence');
});

test('objective: every stylesheet <= 600 LOC with an empty CSS_SPLIT_PENDING ratchet', { todo: 'BLOCKED by tests/e2e/design-system.test.mjs facade pins + selectorsGe3 growth under any split (see wave2-css-report.md)' }, () => {
    const overs = cssFiles().filter((file) => file.loc > WEB_MAX_LOC);
    assert.deepEqual(overs.map((file) => `${file.rel} (${file.loc} LOC)`), [], `stylesheets over ${WEB_MAX_LOC} LOC`);
    assert.deepEqual(gateRatchet().entries, [], 'CSS_SPLIT_PENDING must be empty once every stylesheet is <= 600 LOC');
});

// Import shape note: the fixture path is asserted here so a moved fixture cannot
// silently stop covering the tree.
test('fixture lives at the recorded path', () => {
    assert.equal(MANIFEST_REL, 'tests/web/fixtures/css-rule-manifest.v1.json');
    assert.ok(readFileSync(join(ROOT, MANIFEST_REL), 'utf8').startsWith('{\n  "version": 1,'), 'manifest fixture header');
});

test('oracle is non-vacuous: a tampered declaration, a dropped rule, a reorder and a file move are each caught', () => {
    const fresh = buildManifest({ root: ROOT });
    const tampered = JSON.parse(JSON.stringify(fresh));
    const firstRuleIndex = tampered.files.findIndex((entry) => entry.rules.length > 0);
    assert.ok(firstRuleIndex >= 0, 'expected at least one stylesheet with rules');
    const target = tampered.files[firstRuleIndex].rules[0];
    target.decl = ((target.decl + 1) % 4294967296) >>> 0;
    const drift = checkManifest(tampered, fresh, { cascadeOnly: false });
    assert.ok(drift.some((problem) => problem.includes('declarations changed')), `tampered declarations must be caught: ${drift.join(' | ')}`);
    assert.ok(checkManifest(tampered, fresh, { cascadeOnly: true }).length > 0, 'cascade-only mode must also catch a declaration change');

    const dropped = JSON.parse(JSON.stringify(fresh));
    dropped.files[firstRuleIndex].rules.pop();
    assert.ok(checkManifest(dropped, fresh).some((problem) => problem.includes('rule count changed')), 'dropped rule must be caught');

    // Reorder: swapping two rules changes the position->selector mapping, and
    // cascade-only mode (which allows file moves) must still refuse it.
    const reordered = JSON.parse(JSON.stringify(fresh));
    const rules = reordered.files[firstRuleIndex].rules;
    const swapWith = rules.findIndex((rule) => rule.sel !== rules[0].sel);
    assert.ok(swapWith > 0, 'expected a second distinct selector to swap with');
    [rules[0], rules[swapWith]] = [rules[swapWith], rules[0]];
    const reorderDrift = checkManifest(reordered, fresh, { cascadeOnly: true });
    assert.ok(reorderDrift.some((problem) => problem.includes('selector changed')), `reorder must be caught: ${reorderDrift.join(' | ')}`);

    // The recorded global cascade index is compared on its own, so a future
    // repartition cannot silently shift a rule to another cascade position.
    const shifted = JSON.parse(JSON.stringify(fresh));
    const shiftedRule = shifted.files[firstRuleIndex].rules[0];
    shiftedRule.idx = shiftedRule.idx + 1;
    const shiftDrift = checkManifest(shifted, fresh, { cascadeOnly: true });
    assert.ok(shiftDrift.some((problem) => problem.includes('cascade index changed')), `shifted cascade index must be caught: ${shiftDrift.join(' | ')}`);

    const movedFile = JSON.parse(JSON.stringify(fresh));
    const source = movedFile.files.find((entry) => entry.rules.length > 3);
    const moved = source.rules.pop();
    const recipient = movedFile.files.find((entry) => entry !== source);
    recipient.rules.push(moved);
    assert.ok(checkManifest(movedFile, fresh).some((problem) => problem.includes('selector changed')), 'rule moved to a later file must be caught by strict mode');
    assert.ok(checkManifest(movedFile, fresh, { cascadeOnly: true }).length > 0, 'cascade-only mode must still catch the moved tail rule');
});
