/**
 * U8 terminology gate: one glossary for Run/Submit/verdict/freeze/rejudge/star,
 * parity across vi/en, no placeholder drift, no raw dictionary keys on the main
 * path, and technical codes that stay identical in both locales. The dictionary
 * scan covers the shell strings and both content string modules, and reports the
 * actual entry counts instead of asserting on a stale hard-coded total.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
    GLOSSARY,
    GLOSSARY_TERMS,
    GLOSSARY_CODES,
    NEVER_TRANSLATE,
    assertTermParity,
    scanDictionary,
    placeholdersOf,
    looksRawKey,
    glossaryTerm,
} from '../../apps/web/src/core/i18n/glossary.mjs';
import { SHELL_STRINGS } from '../../apps/web/src/core/i18n/i18n.mjs';
import { GAME_STRINGS } from '../../apps/web/src/core/i18n/strings/game.mjs';
import { EN_PROBLEM_TITLES } from '../../apps/web/src/core/i18n/strings/problem-titles.mjs';

const require = createRequire(import.meta.url);
const { VERDICTS } = require('../../packages/contracts/index.cjs');
const { ACTIVE, TERMINAL } = require('../../apps/api/src/domain/validation/primitives.cjs');

test('the glossary defines every required term in both locales with one technical code', () => {
    assert.deepEqual([...GLOSSARY_TERMS].sort(), ['freeze', 'rejudge', 'run', 'star', 'submit', 'verdict']);
    assert.deepEqual(assertTermParity(GLOSSARY), { entries: 6 });

    assert.equal(GLOSSARY.run.vi, 'Chạy');
    assert.equal(GLOSSARY.run.en, 'Run');
    assert.equal(GLOSSARY.submit.vi, 'Nộp bài');
    assert.equal(GLOSSARY.submit.en, 'Submit');
    assert.equal(GLOSSARY.verdict.vi, 'Kết quả chấm');
    assert.equal(GLOSSARY.verdict.en, 'Verdict');
    assert.equal(GLOSSARY.freeze.vi, 'Đóng bảng điểm');
    assert.equal(GLOSSARY.freeze.en, 'Scoreboard freeze');
    assert.equal(GLOSSARY.rejudge.vi, 'Chấm lại');
    assert.equal(GLOSSARY.rejudge.en, 'Rejudge');
    assert.equal(GLOSSARY.star.vi, 'Sao');
    assert.equal(GLOSSARY.star.en, 'Star');

    for (const term of GLOSSARY_TERMS) {
        const entry = GLOSSARY[term];
        assert.match(entry.code, /^[a-z][a-z0-9_]*$/, `${term} code is an ASCII technical token`);
        assert.ok(NEVER_TRANSLATE.includes(entry.code), `${term} code is in the never-translate table`);
        assert.ok(!/[\u00C0-\u1EF9]/.test(entry.code), `${term} code carries no Vietnamese diacritics`);
        assert.ok(entry.vi.trim() && entry.en.trim(), `${term} has both locales`);
    }

    assert.equal(glossaryTerm('submit', 'en'), 'Submit');
    assert.equal(glossaryTerm('submit', 'vi'), 'Nộp bài');
    assert.equal(glossaryTerm('submit', 'fr'), 'Nộp bài', 'an unknown locale falls back to vi');
    assert.equal(glossaryTerm('nope', 'en'), 'nope');
});

test('the glossary agrees with the shipped UI strings it canonicalizes', () => {
    assert.deepEqual(GAME_STRINGS['game.run'], [GLOSSARY.run.vi, GLOSSARY.run.en]);
    assert.deepEqual(GAME_STRINGS['game.submit'], [GLOSSARY.submit.vi, GLOSSARY.submit.en]);
});

test('verdict and lifecycle codes are identical in both locales and cover the judge contract', () => {
    for (const code of VERDICTS) {
        assert.ok(NEVER_TRANSLATE.includes(code), `contract verdict ${code} must never be translated`);
    }
    assert.deepEqual([...ACTIVE].sort(), ['checking', 'compiling', 'preparing', 'queued', 'running']);
    assert.deepEqual([...TERMINAL].sort(), ['canceled', 'finished']);
    for (const code of [...ACTIVE, ...TERMINAL]) {
        assert.ok(NEVER_TRANSLATE.includes(code), `contract lifecycle ${code} must never be translated`);
    }
    assert.deepEqual([...VERDICTS].sort(), ['AC', 'CE', 'MLE', 'OLE', 'RE', 'SE', 'TLE', 'WA']);
    assert.deepEqual(
        NEVER_TRANSLATE.filter((token) => VERDICTS.includes(token)),
        [...NEVER_TRANSLATE].filter((token) => VERDICTS.includes(token)),
        'the code list is stable in declaration order',
    );
    for (const token of NEVER_TRANSLATE) {
        assert.match(token, /^[A-Za-z][A-Za-z0-9_]*$/, `${token} is a technical token`);
        assert.equal(token, token.trim());
    }
    assert.equal(GLOSSARY_CODES.length, GLOSSARY_TERMS.length);
});

test('the parity gate fails on a missing locale, empty value, placeholder mismatch or raw key', () => {
    assert.throws(() => assertTermParity({ run: { vi: 'Chạy' } }), /missing-locale/);
    assert.throws(() => assertTermParity({ run: ['Chạy'] }), /missing-locale/);
    assert.throws(() => assertTermParity({ run: ['', 'Run'] }), /empty/);
    assert.throws(() => assertTermParity({ quota: ['{used}/{limit} lượt', '{limit} runs'] }), /placeholder/);
    assert.throws(() => assertTermParity({ nav: ['nav.practice', 'Practice'] }), /raw-key/);
    assert.throws(() => assertTermParity(null), /dictionary is required/);

    assert.deepEqual(scanDictionary({ quota: ['{used}/{limit} lượt', '{limit}/{used} runs'] }), []);
    assert.equal(placeholdersOf('{a} và {b} · {a}').join(','), 'a,a,b');
    assert.equal(looksRawKey('nav.practice'), true);
    assert.equal(looksRawKey('Node.js'), false, 'a product name is not a raw key');
    assert.equal(looksRawKey('Practice'), false);
    assert.equal(looksRawKey('  '), false);
});

test('sampled main-path strings are translated, parity-clean and free of raw keys', () => {
    const shellKeys = ['shell.skip', 'nav.practice', 'nav.contests', 'nav.history', 'shell.locale', 'shell.account', 'shell.loading'];
    const gameKeys = [
        'game.run',
        'game.submit',
        'game.running',
        'game.code.running',
        'game.code.reason.compileError',
        'game.code.reason.systemError',
        'game.pattern.statusFailed',
        'game.quota',
        'game.draftRestored',
    ];

    const samples = [];
    for (const key of shellKeys) {
        assert.ok(Object.hasOwn(SHELL_STRINGS, key), `shell key ${key} must exist`);
        samples.push([key, SHELL_STRINGS[key]]);
    }
    for (const key of gameKeys) {
        assert.ok(Object.hasOwn(GAME_STRINGS, key), `game key ${key} must exist`);
        samples.push([key, GAME_STRINGS[key]]);
    }

    for (const [key, [vi, en]] of samples) {
        assert.equal(typeof vi, 'string');
        assert.equal(typeof en, 'string');
        assert.ok(vi.trim() && en.trim(), `${key} is never empty`);
        assert.equal(looksRawKey(vi, key), false, `${key} vi is not a raw key`);
        assert.equal(looksRawKey(en, key), false, `${key} en is not a raw key`);
        assert.deepEqual(placeholdersOf(vi), placeholdersOf(en), `${key} placeholders match`);
        if (key !== 'shell.loading' && key !== 'game.running' && key !== 'game.code.running') {
            assert.notEqual(vi, en, `${key} is actually translated`);
        }
    }

    assert.equal(SHELL_STRINGS['nav.history'][0], 'Bài nộp');
    assert.equal(SHELL_STRINGS['nav.history'][1], 'Submissions');
    assert.deepEqual(GAME_STRINGS['game.code.reason.systemError'], ['Lỗi hệ thống chấm', 'Judge system error']);
});

test('every shipped dictionary scans clean, with the real entry counts', () => {
    const shellFindings = scanDictionary(SHELL_STRINGS);
    const gameFindings = scanDictionary(GAME_STRINGS);
    const titleFindings = scanDictionary(EN_PROBLEM_TITLES, { mode: 'single' });

    const counts = {
        shell: Object.keys(SHELL_STRINGS).length,
        game: Object.keys(GAME_STRINGS).length,
        titles: Object.keys(EN_PROBLEM_TITLES).length,
    };
    console.log(`[i18n-terms] SHELL_STRINGS=${counts.shell} GAME_STRINGS=${counts.game} EN_PROBLEM_TITLES=${counts.titles} findings=${shellFindings.length + gameFindings.length + titleFindings.length}`);

    assert.deepEqual(shellFindings, []);
    assert.deepEqual(gameFindings, []);
    assert.deepEqual(titleFindings, []);
    assert.ok(counts.shell >= 15, `shell dictionary is substantial (${counts.shell})`);
    assert.ok(counts.game >= 260, `game dictionary is substantial (${counts.game})`);
    assert.ok(counts.titles >= 70, `problem title map is substantial (${counts.titles})`);
    assert.equal(scanDictionary({ 'a.b': ['a.b', 'ok'] })[0].problem, 'raw-key', 'the scanner itself fires');
});

test('newly mapped API error codes return specific bilingual messages instead of generic fallback', async () => {
    const { errorMessage, setLocale, getLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');
    const prevLocale = getLocale();
    const codes = [
        'REFERENCE_VALIDATION_FAILED',
        'MUTANT_NOT_REJECTED',
        'INVALID_REVISION_ID',
        'ORIGIN_MISMATCH',
        'JSON_REQUIRED',
        'GAME_RUN_BUSY',
        'HINT_UNSUPPORTED',
        'INVALID_WALL_LIMIT',
    ];
    try {
        for (const code of codes) {
            setLocale('vi');
            const vi = errorMessage({ code });
            setLocale('en');
            const en = errorMessage({ code });
            assert.notEqual(vi, 'Không thể hoàn tất thao tác.', `${code} must not fall back in vi`);
            assert.notEqual(en, 'The operation could not be completed.', `${code} must not fall back in en`);
            assert.notEqual(vi, en, `${code} must be translated across locales`);
        }
    } finally {
        setLocale(prevLocale);
    }
});
