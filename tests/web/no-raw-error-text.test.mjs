/**
 * A13 / 09.5 — the web client never reads a raw error object's text.
 *
 * A thrown `Error` message can be a browser string ("Failed to fetch"),
 * a nested SQL/HTTP payload or a stack-adjacent internal detail. The UI must
 * show the localized catalogue copy selected by `errorMessage(code)` and never
 * interpolate `err.message` into a label, status line, notice or toast. This
 * oracle walks the shipped web source and refuses any error-like `.message`
 * read; the single allowlisted hit extracts a line/column from a JSON.parse
 * syntax error and never displays the text itself.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import test from 'node:test';

// `api.mjs` reads `location` at module scope, so the web-origin shim must exist
// before any frontend module is imported.
if (!globalThis.location) {
    globalThis.location = { pathname: '/codenavi/', search: '', hash: '', href: 'http://127.0.0.1:8080/codenavi/' };
}

const ROOT = resolve(import.meta.dirname, '../..');
const WEB_SRC = join(ROOT, 'apps/web/src');

/** `error?.message`, `err.message`, `exception["message"]`, `cause.message`, … */
const RAW_ERROR_MESSAGE = /(?:\berror|\berr|exception|cause)[A-Za-z0-9_$]*\s*(?:\?\.|\.|\[\s*['"])message/i;
const RAW_STACK = /(?:\berror|\berr|exception|cause)[A-Za-z0-9_$]*\s*(?:\?\.|\.)\s*stack\b/i;

const ALLOWLIST = [
    // JSON.parse SyntaxError: reads `error.message` only to extract the documented
    // "line N column M" / "position N" offsets. The text itself is never shown.
    'components/system-design/workbench-commands.mjs',
];

function webSources() {
    return readdirSync(WEB_SRC, { recursive: true })
        .map((entry) => join(WEB_SRC, String(entry)))
        .filter((file) => /\.(?:mjs|js)$/.test(file))
        .map((file) => ({ rel: relative(ROOT, file).replaceAll('\\', '/'), text: readFileSync(file, 'utf8') }))
        .sort((left, right) => left.rel.localeCompare(right.rel));
}

function offenders(sources) {
    const out = [];
    for (const source of sources) {
        const rel = source.rel.replace('apps/web/src/', '');
        if (ALLOWLIST.includes(rel)) continue;
        for (const [index, line] of source.text.split(/\r?\n/).entries()) {
            if (RAW_ERROR_MESSAGE.test(line)) out.push(`${source.rel}:${index + 1}: raw error message`);
            if (RAW_STACK.test(line)) out.push(`${source.rel}:${index + 1}: raw error stack`);
        }
    }
    return out;
}

test('the web client never interpolates a raw error object message or stack', () => {
    const sources = webSources();
    assert.ok(sources.length > 100, `expected the shipped web tree, saw ${sources.length} modules`);
    assert.deepEqual(offenders(sources), [], 'raw error text must never reach the UI; map the code through errorMessage()');
});

test('the oracle is non-vacuous and honours the documented locator allowlist', () => {
    const flagged = offenders([{ rel: 'apps/web/src/features/demo.mjs', text: 'feedback.textContent = `broken: ${err.message}`;' }]);
    assert.deepEqual(flagged, ['apps/web/src/features/demo.mjs:1: raw error message']);

    const stack = offenders([{ rel: 'apps/web/src/features/demo.mjs', text: 'notice(String(error?.stack));' }]);
    assert.deepEqual(stack, ['apps/web/src/features/demo.mjs:1: raw error stack']);

    const allowlisted = offenders([{ rel: 'apps/web/src/components/system-design/workbench-commands.mjs', text: 'const m = String(error?.message || "");' }]);
    assert.deepEqual(allowlisted, [], 'the JSON.parse locator stays allowlisted');
});

test('A13: level-session default formatter localizes by code instead of echoing message', async () => {
    const { createGameLevelSession } = await import('../../apps/web/src/features/game/level-session.mjs');
    const { setLocale } = await import('../../apps/web/src/core/i18n/i18n.mjs');
    const seen = [];
    setLocale('en');
    try {
        const session = createGameLevelSession({
            levelId: '1',
            getRevisionId: () => 'rev',
            getRuntime: () => 'python',
            getSource: () => 'print(1)',
            live: () => true,
            apiFn: async () => {
                throw Object.assign(new Error('internal 500 at DataSource.kt:41'), { code: 'QUEUE_OVERLOADED' });
            },
            setRawStatus: (text) => seen.push(text),
            pollIntervalMs: 0,
            delayFn: () => 0,
        });
        await session.submit('run');
        assert.equal(seen.length, 1);
        assert.equal(seen[0], 'The judging queue is overloaded. Please try again later.');
        assert.equal(seen[0].includes('DataSource'), false, 'no raw message detail');
    } finally {
        setLocale('vi');
    }
});

test('A13: the simulation labs simulator failure hides the raw error text', () => {
    const wiring = readFileSync(join(WEB_SRC, 'components/system-design/simulation-labs-wiring.mjs'), 'utf8');
    assert.equal(/err\.message/.test(wiring), false, 'the catch path must not interpolate the thrown message');
    assert.match(wiring, /feedback\.textContent = 'Không chạy được simulator\. Hãy thử lại\.';/);
    assert.match(wiring, /feedback\.dataset\.errorCode = err && err\.code/, 'the stable code still travels for support');
});
