import assert from 'node:assert/strict';
import test from 'node:test';

import {
    matchesCatalogQuery,
    sortCatalogItems,
    filterCatalogSnapshot,
    computeCatalogTrackCounts,
} from '../../apps/web/src/features/catalog/catalog-query.mjs';
import {
    MAX_IMPORT_BYTES,
    isJsonFile,
    validateImportFile,
    parseImportManifest,
    authorCodeLabel,
} from '../../apps/web/src/features/authoring/author-import.mjs';
import {
    CONTEST_MIN_DURATION_MS,
    CONTEST_MAX_DURATION_MS,
    isoFromLocalInput,
    durationText,
    contestStateLabel,
    contestCodeLabel,
    stopStops,
} from '../../apps/web/src/features/contests/contest-time.mjs';

test('U16.D catalog-query: pure matching, sorting, filtering and track counts', () => {
    const items = [
        { problemId: 2, title: 'SQL Orders', mode: 'sql_query', difficulty: 'hard', progress: 'solved', bookmarked: true, tags: ['join'] },
        { problemId: 1, title: 'Two Sum', mode: 'stdin_stdout', difficulty: 'easy', progress: 'attempted', bookmarked: false, tags: ['array'] },
        { problemId: 3, title: 'Viral Blog', mode: 'system_design', difficulty: 'medium', progress: 'solved', bookmarked: false, tags: ['cache'] },
    ];
    assert.equal(matchesCatalogQuery(items[0], 'sql join'), true);
    assert.equal(matchesCatalogQuery(items[0], 'sql missing'), false);
    assert.deepEqual(sortCatalogItems(items, 'difficulty', 'asc').map((x) => x.problemId), [1, 3, 2]);
    assert.deepEqual(sortCatalogItems(items, 'id', 'desc').map((x) => x.problemId), [3, 2, 1]);
    assert.deepEqual(filterCatalogSnapshot(items, { savedOnly: true }).map((x) => x.problemId), [2]);
    const agg = computeCatalogTrackCounts(items);
    assert.deepEqual(agg.counts, { '': 3, algorithm: 1, sql: 1, system_design: 1, design_pattern: 0 });
    assert.deepEqual(agg.solved, { '': 2, algorithm: 0, sql: 1, system_design: 1, design_pattern: 0 });
});

test('U16.D author-import: validates JSON file type, 4 MiB limit and manifest parsing', () => {
    assert.equal(isJsonFile({ name: 'p.json', type: '' }), true);
    assert.equal(isJsonFile({ name: 'p.txt', type: 'application/json' }), true);
    assert.equal(isJsonFile({ name: 'p.txt', type: 'text/plain' }), false);
    assert.deepEqual(validateImportFile(null), { ok: false, code: 'EMPTY_FILE' });
    assert.deepEqual(validateImportFile({ name: 'bad.txt', type: 'text/plain', size: 10 }), { ok: false, code: 'NOT_JSON' });
    assert.deepEqual(validateImportFile({ name: 'big.json', type: 'application/json', size: MAX_IMPORT_BYTES + 1 }), { ok: false, code: 'TOO_LARGE' });
    assert.deepEqual(validateImportFile({ name: 'ok.json', type: 'application/json', size: 100 }), { ok: true, code: null });
    assert.equal(parseImportManifest('{"title":"A"}').ok, true);
    assert.deepEqual(parseImportManifest('{bad'), { ok: false, manifest: null, code: 'INVALID_JSON' });
    assert.ok(authorCodeLabel('published').length > 0);
});

test('U16.D contest-time: parses UTC+7 wall time, formats durations and drains stop lists', () => {
    assert.equal(CONTEST_MIN_DURATION_MS, 5 * 60 * 1000);
    assert.equal(CONTEST_MAX_DURATION_MS, 30 * 24 * 60 * 60 * 1000);
    assert.equal(isoFromLocalInput('2026-12-28T07:00'), '2026-12-28T00:00:00.000Z');
    assert.equal(isoFromLocalInput('2026-02-30T10:00'), null);
    assert.equal(isoFromLocalInput('not-a-date'), null);
    assert.equal(durationText(45000), '45s');
    assert.equal(durationText(2 * 3600000 + 5 * 60000), '2h 5m');
    assert.equal(durationText(26 * 3600000), '1d 2h');
    assert.ok(contestStateLabel('running').length > 0);
    assert.ok(contestCodeLabel('queued').length > 0);

    let called = 0;
    const stops = [
        () => {
            called += 1;
            throw new Error('ignore');
        },
        () => {
            called += 1;
        },
    ];
    stopStops(stops);
    assert.equal(called, 2);
    assert.equal(stops.length, 0);
});
