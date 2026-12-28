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
const cppTemplate = readFileSync(new URL('../../packages/judge-algorithm/templates/codenavi.hpp', import.meta.url), 'utf8');
const HARNESS_CPP_HEADERS = new Set([...cppTemplate.matchAll(/^\s*#include\s*<([^>]+)>/gm)].map((m) => m[1]));

const CPP_SYMBOL_HEADERS: ReadonlyArray<readonly [RegExp, string]> = [
    [/\b(?:priority_queue|queue)\s*</, 'queue'],
    [/\bunordered_map\s*</, 'unordered_map'],
    [/\bunordered_set\s*</, 'unordered_set'],
    [/\bstack\s*</, 'stack'],
    [/\bfunction\s*</, 'functional'],
    [/\bbitset\s*</, 'bitset'],
    [/\btuple\s*</, 'tuple'],
    [/\barray\s*</, 'array'],
    [/\b(?:iota|accumulate|partial_sum|gcd|lcm)\s*\(/, 'numeric'],
    [/\b(?:LLONG_MIN|LLONG_MAX|INT_MIN|INT_MAX|ULLONG_MAX)\b/, 'climits'],
];

function findMissingCppHeaders(source: string): string[] {
    const stripped = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/[^\n]*/g, '')
        .replace(/"(?:\\.|[^"\\])*"/g, '""');
    const included = new Set([...stripped.matchAll(/^\s*#include\s*<([^>]+)>/gm)].map((m) => m[1]));
    if (included.has('bits/stdc++.h')) return [];
    const missing: string[] = [];
    for (const [pattern, header] of CPP_SYMBOL_HEADERS) {
        if (pattern.test(stripped) && !HARNESS_CPP_HEADERS.has(header) && !included.has(header)) {
            missing.push(header);
        }
    }
    return missing;
}

test('C++ header guard catches missing stdlib headers outside codenavi.hpp', () => {
    assert.deepEqual(findMissingCppHeaders('priority_queue<int> pq; unordered_set<string> s; unordered_map<int,int> m; iota(a,b,0); auto x = LLONG_MIN;'), [
        'queue',
        'unordered_map',
        'unordered_set',
        'numeric',
        'climits',
    ]);
    assert.deepEqual(findMissingCppHeaders('#include <queue>\npriority_queue<int> pq;'), []);
    assert.deepEqual(findMissingCppHeaders('#include <bits/stdc++.h>\npriority_queue<int> pq;'), []);
});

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
            if (runtime === 'cpp') {
                assert.deepEqual(
                    findMissingCppHeaders(manifest.referenceSolutions.cpp),
                    [],
                    `${folder} referenceSolutions.cpp is missing C++ #include header(s)`,
                );
                for (const [idx, mutant] of manifest.mutantSolutions.cpp.entries()) {
                    assert.deepEqual(
                        findMissingCppHeaders(mutant),
                        [],
                        `${folder} mutantSolutions.cpp[${idx}] is missing C++ #include header(s)`,
                    );
                }
            }
        }
    });
}
