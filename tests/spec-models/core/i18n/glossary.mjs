/**
 * Unified vi/en terminology for the judge journeys (U8).
 *
 * One table so Run, Submit, verdict, scoreboard freeze, rejudge and star never
 * drift between screens or locales. Every term also names the technical token
 * that must stay untranslated when the locale switches: source code, input and
 * output, judge verdict codes and lifecycle codes are data, not copy.
 *
 * Pure table + pure validators: no DOM, no active-locale read, no imports, so a
 * test can check parity without booting the shell. Extra fields on a table entry
 * (`code`, `source`) never take part in locale checks.
 */

export const GLOSSARY = Object.freeze({
    run: Object.freeze({ vi: 'Chạy', en: 'Run', code: 'run', source: 'game.run' }),
    submit: Object.freeze({ vi: 'Nộp bài', en: 'Submit', code: 'submit', source: 'game.submit' }),
    verdict: Object.freeze({ vi: 'Kết quả chấm', en: 'Verdict', code: 'verdict', source: 'ui verdict badge' }),
    freeze: Object.freeze({ vi: 'Đóng bảng điểm', en: 'Scoreboard freeze', code: 'freeze', source: 'contest freezeAt' }),
    rejudge: Object.freeze({ vi: 'Chấm lại', en: 'Rejudge', code: 'rejudge', source: 'admin rejudge action' }),
    star: Object.freeze({ vi: 'Sao', en: 'Star', code: 'stars', source: 'game stars field' }),
});

/** Terms in reading order, for a glossary page or a review checklist. */
export const GLOSSARY_TERMS = Object.freeze(Object.keys(GLOSSARY));

/**
 * Technical tokens that must be identical in both locales. Verdict and lifecycle
 * codes come from the judge contracts, not from copy, so translating one would
 * make the UI disagree with the server and with submission history.
 */
export const NEVER_TRANSLATE = Object.freeze([
    'AC',
    'WA',
    'CE',
    'RE',
    'TLE',
    'MLE',
    'OLE',
    'SE',
    'queued',
    'preparing',
    'compiling',
    'running',
    'checking',
    'cancelling',
    'canceled',
    'finished',
    'run',
    'submit',
    'freeze',
    'rejudge',
    'verdict',
    'stars',
]);

/** All codes referenced by the glossary itself. */
export const GLOSSARY_CODES = Object.freeze(GLOSSARY_TERMS.map((term) => GLOSSARY[term].code));

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g;
const RAW_KEY_SHAPE = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]{2,})+$/;

/** Named `{placeholders}` of a template, sorted so order never matters. */
export function placeholdersOf(value) {
    if (typeof value !== 'string') return [];
    return [...String(value).matchAll(PLACEHOLDER)].map((match) => match[1]).sort();
}

/** True when a rendered value still looks like an untranslated dictionary key. */
export function looksRawKey(value, key = null) {
    if (typeof value !== 'string') return false;
    const text = value.trim();
    if (text === '') return false;
    if (key !== null && text === key) return true;
    return RAW_KEY_SHAPE.test(text);
}

function localeValuesOf(entry) {
    if (Array.isArray(entry)) return { vi: entry[0], en: entry[1] };
    if (entry && typeof entry === 'object') return { vi: entry.vi, en: entry.en };
    return { vi: undefined, en: undefined };
}

function finding(key, locale, problem, value) {
    return { key, locale, problem, value };
}

/**
 * Scan a `[vi, en]` / `{ vi, en }` dictionary and return findings instead of
 * throwing. Problems: `missing-locale`, `empty`, `placeholder`, `raw-key`.
 * `mode: 'single'` validates a one-locale map (its values are the vi samples).
 */
export function scanDictionary(dict, { mode = 'pair' } = {}) {
    const findings = [];
    if (!dict || typeof dict !== 'object') {
        return [finding(null, null, 'not-a-dictionary', null)];
    }
    for (const [key, entry] of Object.entries(dict)) {
        if (mode === 'single') {
            const value = typeof entry === 'string' ? entry : entry == null ? '' : String(entry);
            if (value.trim() === '') findings.push(finding(key, 'vi', 'empty', value));
            if (looksRawKey(value, key)) findings.push(finding(key, 'vi', 'raw-key', value));
            continue;
        }
        const values = localeValuesOf(entry);
        for (const locale of ['vi', 'en']) {
            const value = values[locale];
            if (typeof value !== 'string') {
                findings.push(finding(key, locale, 'missing-locale', value ?? null));
                continue;
            }
            if (value.trim() === '') findings.push(finding(key, locale, 'empty', value));
            if (looksRawKey(value, key)) findings.push(finding(key, locale, 'raw-key', value));
        }
        const viPlaceholders = placeholdersOf(values.vi).join(',');
        const enPlaceholders = placeholdersOf(values.en).join(',');
        if (viPlaceholders !== enPlaceholders) {
            findings.push(finding(key, 'en', 'placeholder', `${viPlaceholders} | ${enPlaceholders}`));
        }
    }
    return findings;
}

/**
 * Term-table gate: throws on a missing locale, an empty value, a placeholder
 * mismatch or a raw key, and returns `{ entries }` when the table is clean.
 */
export function assertTermParity(dict) {
    if (!dict || typeof dict !== 'object') throw new Error('glossary: dictionary is required');
    const findings = scanDictionary(dict);
    if (findings.length > 0) {
        const shown = findings.slice(0, 8).map((entry) => `${entry.key ?? '?'}[${entry.locale ?? '?'}] ${entry.problem}: ${String(entry.value)}`);
        const extra = findings.length > 8 ? ` (+${findings.length - 8} more)` : '';
        throw new Error(`glossary parity failed: ${shown.join('; ')}${extra}`);
    }
    return { entries: Object.keys(dict).length };
}

/** Locale label for one glossary term; unknown terms fall back to their key. */
export function glossaryTerm(term, locale = 'vi') {
    const entry = Object.hasOwn(GLOSSARY, term) ? GLOSSARY[term] : null;
    if (!entry) return String(term ?? '');
    return locale === 'en' ? entry.en : entry.vi;
}
