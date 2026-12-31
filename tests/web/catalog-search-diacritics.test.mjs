/**
 * 06.4 — catalog search must match Vietnamese titles typed without diacritics.
 *
 * Vietnamese learners commonly type "cong thuc", "dao danh sach" or "ngan xep"
 * instead of the accented title/tag. The catalog search now folds both the
 * query and the indexed text through the same `foldText` contract the command
 * palette and shortcut filter use (lowercase, NFD mark stripping, đ→d), so an
 * unaccented query still finds the problem while accented queries keep working.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { matchesCatalogQuery, filterCatalogSnapshot } from '../../apps/web/src/features/catalog/catalog-query.mjs';

const problem = {
    problemId: 42,
    title: 'Cộng hai số nguyên lớn',
    mode: 'stdin_stdout',
    difficulty: 'easy',
    progress: 'attempted',
    bookmarked: true,
    tags: ['Mảng', 'Đệ quy'],
};

test('06.4: unaccented queries match accented Vietnamese titles and tags', () => {
    assert.equal(matchesCatalogQuery(problem, 'cong'), true, 'cong must find "Cộng"');
    assert.equal(matchesCatalogQuery(problem, 'cong hai so'), true, 'multi-token unaccented query');
    assert.equal(matchesCatalogQuery(problem, 'nguyen lon'), true);
    assert.equal(matchesCatalogQuery(problem, 'mang'), true, 'tag "Mảng" folds to mang');
    assert.equal(matchesCatalogQuery(problem, 'de quy'), true, 'tag "Đệ quy" folds đ→d');
    assert.equal(matchesCatalogQuery(problem, '42'), true, 'problem id still matches');
});

test('06.4: accented, upper-case and mixed queries keep matching', () => {
    assert.equal(matchesCatalogQuery(problem, 'Cộng'), true);
    assert.equal(matchesCatalogQuery(problem, 'CỘNG HAI'), true);
    assert.equal(matchesCatalogQuery(problem, 'Đệ Quy'), true);
    assert.equal(matchesCatalogQuery(problem, '  cộng   số  '), true, 'collapsed whitespace and accents');
    assert.equal(matchesCatalogQuery(problem, ''), true, 'empty query matches every row');
    assert.equal(matchesCatalogQuery(problem, '   '), true);
});

test('06.4: the English display title is searchable as before', () => {
    // Titles with a mapped English display name stay reachable in both locales.
    const warehouse = { problemId: 1, title: 'Tổng kiện hàng tại các kho', tags: [] };
    assert.equal(matchesCatalogQuery(warehouse, 'warehouse'), true, 'EN display title');
    assert.equal(matchesCatalogQuery(warehouse, 'tong kien hang'), true, 'unaccented VI title');
    assert.equal(matchesCatalogQuery(warehouse, 'kho'), true);
});

test('06.4: the fold does not invent matches', () => {
    assert.equal(matchesCatalogQuery(problem, 'xyz'), false);
    assert.equal(matchesCatalogQuery(problem, 'cong sai'), false, 'every token must match');
    assert.equal(matchesCatalogQuery({ problemId: 7, title: 'Two Sum', tags: ['array'] }, 'ngan xep'), false);
    assert.equal(matchesCatalogQuery(null, ''), true, 'empty query on a missing row stays a no-op');
});

test('06.4: filterCatalogSnapshot keeps saved/bookmark filtering and diacritic folding together', () => {
    const items = [
        problem,
        { problemId: 43, title: 'Đảo danh sách liên kết', bookmarked: false, tags: [], difficulty: 'medium' },
    ];
    assert.deepEqual(
        filterCatalogSnapshot(items, { savedOnly: true, q: 'cong so' }).map((row) => row.problemId),
        [42],
        'unaccented search inside the saved-only filter',
    );
    assert.deepEqual(
        filterCatalogSnapshot(items, { q: 'dao danh sach' }).map((row) => row.problemId),
        [43],
        'đ folds to d',
    );
});
