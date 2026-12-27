import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
    checkStructured,
    generateHarness,
    RUNTIMES,
    stringifyWire,
    validateAlgorithmSpec,
    validateInput,
} from '../../packages/judge-algorithm/src/index.ts';

const base = new URL('../../content/problems/algorithms/', import.meta.url);
const folders = readdirSync(base).filter((name) => /^\d\d-/.test(name));

test('catalog has thirty-two original packages covering required algorithm modes', () => {
    assert.equal(folders.length, 32);
    const catalog = JSON.parse(readFileSync(new URL('catalog.json', base), 'utf8'));
    assert.equal(catalog.count, 32);
    assert.deepEqual([...new Set(catalog.problems.map((p: any) => p.mode))].sort(), ['class_sequence', 'function', 'stdin_stdout']);
    assert.ok(catalog.problems.every((p: any) => p.status === 'draft-unverified'));
});

for (const folder of folders) {
    test(`${folder}: contracts, expected fixtures and four runtime artifacts are internally consistent`, () => {
        const manifest = JSON.parse(readFileSync(new URL(`${folder}/problem.json`, base), 'utf8'));
        const spec = validateAlgorithmSpec(manifest.algorithm);
        assert.equal(manifest.mode, spec.mode);
        assert.equal(manifest.provenance.license, 'CC0-1.0');
        assert.ok(manifest.statement.vi.length > 100 && manifest.editorial.vi.length > 50);
        assert.ok(manifest.testcases.some((c: any) => c.hidden));
        assert.equal(new Set(manifest.testcases.map((c: any) => c.id)).size, manifest.testcases.length);
        for (const testcase of manifest.testcases) {
            validateInput(spec, testcase.input);
            const actual =
                spec.mode === 'stdin_stdout'
                    ? testcase.expected
                    : stringifyWire(
                          spec.mutation?.kind && spec.mutation.kind !== 'none'
                              ? { protocol: 1, ...testcase.expected }
                              : { protocol: 1, value: testcase.expected },
                      );
            assert.equal(checkStructured(spec, testcase.input, actual, testcase.expected).verdict, 'AC');
        }
        for (const runtime of RUNTIMES) {
            assert.ok(manifest.starterCode[runtime]);
            assert.ok(manifest.referenceSolutions[runtime]);
            assert.ok(manifest.mutantSolutions[runtime].length);
            const plan = generateHarness(spec, runtime, manifest.referenceSolutions[runtime]);
            assert.equal(plan.files[plan.sourceFile], manifest.referenceSolutions[runtime]);
            assert.notEqual(manifest.referenceSolutions[runtime], manifest.mutantSolutions[runtime][0]);
        }
    });
}
