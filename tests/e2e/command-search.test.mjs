import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    chipLabel,
    filterShortcutRows,
    foldText,
    fuzzyMatch,
    highlightSegments,
    keyChordText,
    parsePaletteQuery,
    scoreCommandQuery,
} from '../../apps/web/src/core/interactions/command-search.mjs';

test('foldText is case-insensitive and strips Vietnamese diacritics including đ', () => {
    assert.equal(foldText('Đề xuất'), 'de xuat');
    assert.equal(foldText('  Luyện tập  '), 'luyen tap');
    assert.equal(foldText('Bảng lệnh'), 'bang lenh');
    assert.equal(foldText(null), '');
    assert.equal(foldText(undefined), '');
});

test('fuzzyMatch scores prefixes above substrings and subsequences', () => {
    const prefix = fuzzyMatch('sql', 'SQL Sandbox');
    const substring = fuzzyMatch('sql', 'PostgreSQL & MySQL');
    assert.ok(prefix && substring);
    assert.ok(prefix.score > substring.score, 'prefix match must outrank an interior substring');

    const subsequence = fuzzyMatch('std', 'System Design');
    assert.ok(subsequence, 'subsequence must still match');
    assert.ok(prefix.score > subsequence.score);
    assert.equal(fuzzyMatch('zzz', 'System Design'), null);
    assert.deepEqual(fuzzyMatch('', 'System Design'), { score: 0, indices: [] });
});

test('fuzzyMatch returns match indices in the original accented string', () => {
    const match = fuzzyMatch('dx', 'Đề xuất');
    assert.ok(match, 'diacritic-folded subsequence must match');
    // Đ(0) ề(1) ' '(2) x(3) ...
    assert.deepEqual(match.indices, [0, 3]);

    const segments = highlightSegments('Đề xuất', match.indices);
    assert.deepEqual(segments, [
        { text: 'Đ', match: true },
        { text: 'ề ', match: false },
        { text: 'x', match: true },
        { text: 'uất', match: false },
    ]);
    assert.equal(segments.map((segment) => segment.text).join(''), 'Đề xuất');
});

test('highlightSegments merges adjacent matches and handles empty input', () => {
    assert.deepEqual(highlightSegments('abcd', [1, 2]), [
        { text: 'a', match: false },
        { text: 'bc', match: true },
        { text: 'd', match: false },
    ]);
    assert.deepEqual(highlightSegments('abc', []), [{ text: 'abc', match: false }]);
    assert.deepEqual(highlightSegments('', [0]), []);
});

test('parsePaletteQuery understands > commands, # problems and @ recent scopes', () => {
    assert.deepEqual(parsePaletteQuery(''), { scope: 'all', term: '' });
    assert.deepEqual(parsePaletteQuery('  sql join'), { scope: 'all', term: 'sql join' });
    assert.deepEqual(parsePaletteQuery('> theme'), { scope: 'commands', term: 'theme' });
    assert.deepEqual(parsePaletteQuery('#8'), { scope: 'problems', term: '8' });
    assert.deepEqual(parsePaletteQuery('@ 12'), { scope: 'recent', term: '12' });
    assert.deepEqual(parsePaletteQuery('>'), { scope: 'commands', term: '' });
    assert.deepEqual(parsePaletteQuery('#'), { scope: 'problems', term: '' });
    assert.deepEqual(parsePaletteQuery('@'), { scope: 'recent', term: '' });
});

test('scoreCommandQuery matches labels, keywords and problem ids and reports label highlights', () => {
    const recommendation = {
        label: 'Mở bài tập được đề xuất',
        keywords: 'recommend suggestion đề xuất gợi ý next tiếp theo',
    };
    const match = scoreCommandQuery(recommendation, 'de xuat');
    assert.ok(match, 'accent-insensitive query must match the recommendation label');
    assert.ok(match.labelIndices.length > 0);
    assert.equal(highlightSegments(recommendation.label, match.labelIndices).map((s) => s.text).join(''), recommendation.label);

    const keywordOnly = scoreCommandQuery(recommendation, 'suggestion');
    assert.ok(keywordOnly);
    assert.deepEqual(keywordOnly.labelIndices, []);

    const problem = { label: '#8 Tìm ngưỡng đầu tiên', keywords: 'function binary-search', problemId: 8 };
    assert.ok(scoreCommandQuery(problem, '#8'));
    assert.ok(scoreCommandQuery(problem, '8'));
    const palindrome = { label: 'Palindrome number', keywords: 'math' };
    assert.equal(scoreCommandQuery(palindrome, 'zzz'), null);
    assert.deepEqual(scoreCommandQuery(palindrome, ''), { score: 0, labelIndices: [] });
});

test('chipLabel and keyChordText adapt modifiers for macOS', () => {
    assert.equal(chipLabel('Ctrl', false), 'Ctrl');
    assert.equal(chipLabel('Ctrl', true), '⌘');
    assert.equal(chipLabel('Alt', true), '⌥');
    assert.equal(chipLabel('⇧', true), '⇧');
    const chips = [
        ['Ctrl', 'K'],
        ['Ctrl', '⇧', 'P'],
    ];
    assert.equal(keyChordText(chips, false), 'Ctrl K / Ctrl ⇧ P');
    assert.equal(keyChordText(chips, true), '⌘ K / ⌘ ⇧ P');
});

test('filterShortcutRows searches labels in both locales, key chords and group titles', () => {
    const rows = [
        { group: 'nav', chips: [['G', 'P']], vi: 'Đi tới Luyện tập', en: 'Go to Practice' },
        { group: 'palette', chips: [['Ctrl', 'K']], vi: 'Mở bảng lệnh', en: 'Open command palette' },
        { group: 'workspace', chips: [['1']], vi: 'Tab Đề bài', en: 'Problem tab' },
    ];
    const groupTitles = { nav: 'Điều hướng', palette: 'Bảng lệnh', workspace: 'Không gian làm việc' };

    assert.equal(filterShortcutRows(rows, {}).length, 3);
    assert.deepEqual(
        filterShortcutRows(rows, { query: 'dieu huong', groupTitles }).map((row) => row.group),
        ['nav'],
        'group title must be searchable without diacritics',
    );
    assert.deepEqual(
        filterShortcutRows(rows, { query: 'ctrl k', groupTitles }).map((row) => row.group),
        ['palette'],
        'key chord text must be searchable',
    );
    assert.deepEqual(
        filterShortcutRows(rows, { query: 'problem', groupTitles }).map((row) => row.group),
        ['workspace'],
        'the inactive locale must remain searchable',
    );
    assert.deepEqual(
        filterShortcutRows(rows, { query: '', group: 'nav', groupTitles }).map((row) => row.group),
        ['nav'],
    );
    assert.deepEqual(filterShortcutRows(rows, { query: 'zzz', groupTitles }), []);
});
