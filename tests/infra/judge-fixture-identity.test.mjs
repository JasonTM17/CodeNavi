import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    assertCatalogFixtureMatch,
    practiceCases,
    readPracticeFixtures,
} from '../../infra/scripts/local/spring-web-browser.mjs';

const problemsRoot = fileURLToPath(new URL('../../content/problems/', import.meta.url));

test('B11: four pillar practice fixtures match catalog.json problemId, slug, mode, runtimes, and manifest SHA-256', async () => {
    const fixtures = await readPracticeFixtures(problemsRoot, true);
    assert.equal(fixtures.length, 5);

    const byKey = new Map(fixtures.map((item) => [`${item.mode}:${item.runtimeId}`, item]));
    const expected = [
        ['stdin_stdout:javascript', 1, 'algorithm-01-warehouse-totals', 'algorithms/01-warehouse-totals/problem.json'],
        ['sql_query:postgresql', 21, 'sql-01-paid-orders', 'sql/01-paid-orders/manifest.json'],
        ['sql_query:mysql', 21, 'sql-01-paid-orders', 'sql/01-paid-orders/manifest.json'],
        ['design_pattern:javascript', 53, 'patterns-01-factory-method-logistics', 'design-patterns/01-factory-method-logistics/problem.json'],
        ['system_design:sysdesign_sim', 41, 'sysdesign-01-viral-blog-launch', 'system-design/01-viral-blog-launch/problem.json'],
    ];

    for (const [key, expectedId, expectedSlug, relPath] of expected) {
        const fixture = byKey.get(key);
        assert.ok(fixture, `missing resolved fixture ${key}`);
        assert.equal(fixture.problemId, expectedId, `${key} problemId mismatch`);
        assert.equal(fixture.slug, expectedSlug, `${key} slug mismatch`);
        assert.match(fixture.manifestDigest, /^[a-f0-9]{64}$/);
        const raw = await readFile(join(problemsRoot, relPath));
        assert.equal(fixture.manifestDigest, createHash('sha256').update(raw).digest('hex'));
        assert.ok(fixture.runtimes.includes(fixture.runtimeId));
    }

    assert.deepEqual(
        practiceCases.map(([id]) => id),
        [1, 21, 53, 41],
    );
});

test('B11: swapped catalog problemIds fail fast before any submission', async () => {
    const isolated = await mkdtemp(join(await realpath(tmpdir()), 'cn-b11-swap-'));
    try {
        for (const rel of [
            'algorithms/catalog.json',
            'algorithms/01-warehouse-totals/problem.json',
            'sql/catalog.json',
            'sql/01-paid-orders/manifest.json',
            'design-patterns/catalog.json',
            'design-patterns/01-factory-method-logistics/problem.json',
            'system-design/catalog.json',
            'system-design/01-viral-blog-launch/problem.json',
        ]) {
            await cp(join(problemsRoot, rel), join(isolated, rel), { recursive: true });
        }

        // Swap SQL (21) and System Design (41) in isolated copy
        const sqlCatPath = join(isolated, 'sql/catalog.json');
        const sdCatPath = join(isolated, 'system-design/catalog.json');
        const sqlCat = JSON.parse(await readFile(sqlCatPath, 'utf8'));
        const sdCat = JSON.parse(await readFile(sdCatPath, 'utf8'));
        const sqlRow = sqlCat.problems.find((p) => (p.slug || p.id) === '01-paid-orders');
        const sdRow = sdCat.problems.find((p) => (p.slug || p.id) === '01-viral-blog-launch');
        sqlRow.problemId = 41;
        sdRow.problemId = 21;
        await writeFile(sqlCatPath, JSON.stringify(sqlCat, null, 2));
        await writeFile(sdCatPath, JSON.stringify(sdCat, null, 2));

        await assert.rejects(
            () => readPracticeFixtures(isolated),
            /fixture problemId mismatch/,
        );
    } finally {
        await rm(isolated, { recursive: true, force: true });
    }
});

test('B11: stale revisionId or mismatched remote problemId/slug rejects before submit', async () => {
    const [algo] = await readPracticeFixtures(problemsRoot);

    const matched = assertCatalogFixtureMatch(algo, {
        problemId: 1,
        slug: 'algorithm-01-warehouse-totals',
        mode: 'stdin_stdout',
        activeRevisionId: 'rev-live-1',
        manifestDigest: algo.manifestDigest,
    }, { expectedRevisionId: 'rev-live-1' });
    assert.equal(matched.revisionId, 'rev-live-1');

    assert.throws(
        () => assertCatalogFixtureMatch(algo, {
            problemId: 1,
            slug: 'algorithm-01-warehouse-totals',
            mode: 'stdin_stdout',
            activeRevisionId: 'rev-old-0',
        }, { expectedRevisionId: 'rev-live-1' }),
        /stale or mismatched revisionId/,
    );

    assert.throws(
        () => assertCatalogFixtureMatch(algo, {
            problemId: 33,
            slug: 'sql-13-something-else',
            mode: 'sql_query',
            activeRevisionId: 'rev-live-1',
        }),
        /remote problemId mismatch/,
    );

    assert.throws(
        () => assertCatalogFixtureMatch(algo, {
            problemId: 1,
            slug: 'algorithm-02-wrong-slug',
            mode: 'stdin_stdout',
        }),
        /remote slug mismatch/,
    );
});
