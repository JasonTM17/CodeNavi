import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
    baselineEntriesFromScan,
    collectSourceFiles,
    diffAgainstBaseline,
    normalizeTextFile,
    runCli,
    scanDuplication,
    syntaxDuplicateGroups,
    textDuplicateGroups,
} from '../../infra/scripts/gates/duplication-baseline.mjs';

const TEMP_ROOT = resolve(tmpdir(), 'opencode');

function tempWorkspace(t, prefix = 'codenavi-o6-measure-') {
    mkdirSync(TEMP_ROOT, { recursive: true });
    const dir = mkdtempSync(join(TEMP_ROOT, prefix));
    assert.equal(resolve(dir).startsWith(TEMP_ROOT), true);
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return dir;
}

function writeFixture(root, relativePath, content) {
    const absolute = join(root, relativePath);
    mkdirSync(resolve(absolute, '..'), { recursive: true });
    writeFileSync(absolute, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return absolute;
}

const SHARED_BLOCK = [
    'const normalizedInput = input.trim().toLowerCase();',
    'const tokens = normalizedInput.split(/\s+/).filter((token) => token.length > 0);',
    'const grouped = new Map();',
    'for (const token of tokens) {',
    '    grouped.set(token, (grouped.get(token) ?? 0) + 1);',
    '}',
    'return [...grouped.entries()].sort((left, right) => left[0].localeCompare(right[0]));',
].join('\n');

test('text scanner finds a shared block, ignores comments/imports and keeps unrelated code quiet', () => {
    const files = [
        {
            path: 'apps/alpha.mjs',
            text: `// shared helper\nimport { x } from './x.mjs';\n${SHARED_BLOCK}\nexport const alpha = 1;\n`,
        },
        {
            path: 'apps/beta.mjs',
            text: `/* header */\n${SHARED_BLOCK}\nexport const beta = 2;\n`,
        },
        {
            path: 'apps/unrelated.mjs',
            text: 'export function multiply(a, b) {\n  const product = a * b;\n  return product;\n}\n',
        },
    ];
    assert.deepEqual(
        normalizeTextFile('import x from "y";\n// comment\n\n  keep me  \n---\nconst a = 1;\n').map((line) => line.text),
        ['keep me', 'const a = 1;'],
    );
    const pairs = textDuplicateGroups(files);
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].kind, 'text');
    assert.deepEqual(pairs[0].paths, ['apps/alpha.mjs', 'apps/beta.mjs']);
    assert.equal(pairs[0].lines, 6);
    assert.match(pairs[0].group, /^text:[0-9a-f]{16}$/);
    assert.deepEqual(pairs[0].ranges.map((range) => range.path), ['apps/alpha.mjs', 'apps/beta.mjs']);
    assert.equal(pairs[0].ranges[0].path.startsWith('/'), false);
    assert.equal(pairs.some((pair) => pair.paths.includes('apps/unrelated.mjs')), false);
});

test('syntax scanner groups equivalent bodies with literals while unrelated bodies stay separate', () => {
    const body = Array.from({ length: 7 }, (_, index) => `    const value${index} = source + ${index};`).join('\n');
    const files = [
        {
            path: 'apps/one.mjs',
            text: `export function firstPolicy(source) {\n${body}\n    return value0;\n}\n`,
        },
        {
            path: 'apps/two.mjs',
            text: `export function secondPolicy(source) {\n${body}\n    return value0;\n}\n`,
        },
        {
            path: 'apps/three.mjs',
            text: 'export function unrelated(source) {\n  const result = [];\n  for (const item of source) {\n    result.push(String(item).trim());\n  }\n  return result.join(",");\n}\n',
        },
        {
            path: 'apps/different-literal.mjs',
            text: `export function literalPolicy(source) {\n    const value0 = source + 99;\n    return value0;\n}\n`,
        },
    ];
    const report = syntaxDuplicateGroups(files);
    assert.equal(report.parsedFiles, 4);
    assert.equal(report.groupCount, 1);
    assert.deepEqual(report.groups[0].positions.map((position) => position.path), ['apps/one.mjs', 'apps/two.mjs']);
    assert.equal(report.groups[0].positions[0].startLine, 1);
    assert.equal(report.groups[0].positions[0].endLine, 10);

    const changedLiteral = syntaxDuplicateGroups([
        { path: 'apps/a.mjs', text: `function a() {\n${body}\n  return value0;\n}\n` },
        { path: 'apps/b.mjs', text: `function b() {\n${body.replace('source + 0', 'source + 99')}\n  return value0;\n}\n` },
    ]);
    assert.equal(changedLiteral.groupCount, 0, 'literal text is part of the function body signature');
});

test('scan baseline outputs only relative paths and reports only new groups against a baseline', async (t) => {
    const root = tempWorkspace(t);
    writeFixture(root, 'apps/a.mjs', `import x from './x.mjs';\n${SHARED_BLOCK}\n`);
    writeFixture(root, 'apps/b.mjs', `${SHARED_BLOCK}\n`);
    writeFixture(root, 'apps/c.mjs', 'export function tiny() { return 1; }\n');
    writeFixture(root, 'content/problems/algorithms/01-fixture/problem.json', '{"not":"scanned"}');
    const files = collectSourceFiles(root);
    assert.deepEqual(files, ['apps/a.mjs', 'apps/b.mjs', 'apps/c.mjs']);

    const scan = scanDuplication(root);
    assert.equal(scan.scope.filesScanned, 3);
    assert.equal(scan.text.pairCount, 1);
    assert.equal(scan.syntax.groupCount, 0);
    const serialized = JSON.stringify(scan);
    assert.equal(serialized.includes(root.replace(/\\/g, '\\\\')), false);
    assert.equal(serialized.includes(root.replace(/\\/g, '/')), false);

    const annotated = baselineEntriesFromScan(scan, {
        [scan.text.candidatePairs[0].group]: {
            decision: 'keep',
            owner: 'qa',
            reason: 'shared fixture assertion block',
            testCase: 'tests/infra/o6-duplication-baseline.test.mjs',
        },
    });
    assert.equal(annotated[0].decision, 'keep');
    assert.equal(diffAgainstBaseline(scan, { schemaVersion: 1, entries: annotated }).newGroupCount, 0);
    const partial = diffAgainstBaseline(scan, { schemaVersion: 1, entries: [] });
    assert.equal(partial.baselineApplied, false);
    assert.equal(partial.newGroupCount, 1);

    const outDir = tempWorkspace(t, 'codenavi-o6-measure-out-');
    const outPath = join(outDir, 'baseline.json');
    const baselinePath = join(outDir, 'annotated.json');
    writeFileSync(baselinePath, JSON.stringify({ schemaVersion: 1, entries: annotated }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    assert.equal(runCli(['--root', root, '--out', outPath]), 0);
    const written = JSON.parse(readFileSync(outPath, 'utf8'));
    assert.equal(written.text.pairCount, 1);
    const diffOut = join(outDir, 'new-only.json');
    assert.equal(runCli(['--root', root, '--baseline', baselinePath, '--out', diffOut]), 0);
    assert.equal(JSON.parse(readFileSync(diffOut, 'utf8')).newGroupCount, 0);
    assert.equal(runCli(['--nope']), 2);
});
