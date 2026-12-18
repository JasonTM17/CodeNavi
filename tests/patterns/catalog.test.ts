import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import {
    analyzeDesignPatternStructure,
    buildPatternHarness,
    PATTERN_RUNTIMES,
} from '../../packages/judge-patterns/src/index.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const base = new URL('../../content/problems/design-patterns/', import.meta.url);
const folders = readdirSync(base).filter((name) => /^\d\d-/.test(name)).sort();

test('design pattern catalog contains all 15 packs covering creational, structural, behavioral, and resilience families', () => {
    assert.equal(folders.length, 15);
    const catalog = JSON.parse(readFileSync(new URL('catalog.json', base), 'utf8'));
    assert.equal(catalog.count, 15);
    assert.deepEqual([...new Set(catalog.problems.map((p: any) => p.patternFamily))].sort(), [
        'behavioral',
        'creational',
        'resilience',
        'structural',
    ]);
});

for (const folder of folders) {
    test(`${folder}: manifest, publicDesignPatternSpec, structural rules, starter codes, and 4-runtime harnesses are valid`, () => {
        const raw = JSON.parse(readFileSync(new URL(`${folder}/problem.json`, base), 'utf8'));
        const manifest = domain.validateManifest(raw);
        assert.equal(manifest.mode, 'design_pattern');
        assert.equal(manifest.provenance.license, 'CC0-1.0');
        assert.ok(manifest.statement.vi.length > 50 && manifest.statement.en.length > 50);
        assert.ok(manifest.editorial.vi.length > 20 && manifest.editorial.en.length > 20);
        assert.ok(manifest.testcases.some((t: any) => t.hidden === true));

        const pub = domain.publicDesignPatternSpec(manifest.designPattern);
        assert.ok(pub);
        assert.equal(Object.hasOwn(pub.phases?.phaseC || {}, 'harness'), false);
        assert.equal(Object.hasOwn(pub.phases?.phaseC || {}, 'source'), false);
        assert.equal(Object.hasOwn(pub, 'ocpProbeHarnesses'), false);

        for (const runtime of PATTERN_RUNTIMES) {
            const starterStruct = analyzeDesignPatternStructure(
                manifest.starterCode[runtime],
                runtime,
                manifest.designPattern.structuralRules,
            );
            assert.equal(starterStruct.passed, false, `${folder} starterCode.${runtime} unexpectedly passed structural rules`);

            const refStruct = analyzeDesignPatternStructure(
                manifest.referenceSolutions[runtime],
                runtime,
                manifest.designPattern.structuralRules,
            );
            assert.equal(refStruct.passed, true, `${folder} referenceSolutions.${runtime} failed structural rules: ${JSON.stringify(refStruct.checks)}`);

            const runPlan = buildPatternHarness(pub, runtime, manifest.referenceSolutions[runtime], 'run');
            assert.deepEqual(runPlan.expectedPhases, ['A', 'B']);
            const submitPlan = buildPatternHarness(manifest.designPattern, runtime, manifest.referenceSolutions[runtime], 'submit');
            assert.deepEqual(submitPlan.expectedPhases, ['A', 'B', 'C']);
            if (runtime === 'java') {
                assert.match(runPlan.files['compile.sh'], /\/usr\/bin\/jar -J-Djava\.io\.tmpdir=\. --create/);
                assert.match(submitPlan.files['compile.sh'], /\/usr\/bin\/jar -J-Djava\.io\.tmpdir=\. --create/);
            }

            assert.ok(manifest.mutantSolutions[runtime].length >= 2);
            for (const mutant of manifest.mutantSolutions[runtime]) {
                assert.notEqual(mutant, manifest.referenceSolutions[runtime]);
            }
        }
    });
}
