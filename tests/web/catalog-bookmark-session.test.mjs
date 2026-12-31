/**
 * 06.4 / 06.1 — a bookmark toggle rolled back after the session is lost must
 * roll back the visible control too, not only the model.
 *
 * The row star paints optimistically, then `guardedApi` can report the session
 * invalidated (or a failed write). Both revert paths restore `p.bookmarked`,
 * the snapshot override and the cached item; the control itself must be
 * repainted as well or the learner keeps seeing a bookmark the server rejected
 * until a full navigation/reload.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const source = readFileSync(resolve(import.meta.dirname, '../../apps/web/src/features/catalog/catalog-view.mjs'), 'utf8');

/** The `if (sessionInvalid …) { … }` branch inside toggleBookmark, up to its own return. */
function sessionInvalidBranch(text) {
    const start = text.indexOf('if (clientState.sessionInvalid || !routeActive()) {');
    assert.ok(start >= 0, 'toggleBookmark must keep its session-invalid branch');
    const body = text.slice(start, text.indexOf('}', text.indexOf('return;', start)));
    return body;
}

/** The catch block that rolls a failed bookmark write back. */
function catchBranch(text) {
    const anchor = text.indexOf('} catch (err) {');
    assert.ok(anchor >= 0, 'toggleBookmark must keep its error branch');
    return text.slice(anchor, text.indexOf('}', text.indexOf('paintBookmark(prev);', anchor)));
}

test('06.4: the session-invalid rollback repaints the star and the recommendations', () => {
    const branch = sessionInvalidBranch(source);
    assert.match(branch, /p\.bookmarked = prev/, 'restores the model');
    assert.match(branch, /setSnapshotBookmark\(p\.problemId, prev\)/, 'restores the snapshot override');
    assert.match(branch, /updateCatalogItem\(p\.problemId, \{ bookmarked: prev \}\)/, 'restores the shared cache');
    assert.match(branch, /bookmarkBusy = false/, 'releases the single-flight flag');
    assert.match(branch, /paintBookmark\(prev\)/, 'repaints the actual control, not only the data');
    assert.match(branch, /renderRecommendations\(\)/, 'the recommendation cards follow the reverted flag');
});

test('06.4: the failed-write rollback still repaints (regression guard for the sibling branch)', () => {
    const branch = catchBranch(source);
    assert.match(branch, /p\.bookmarked = prev/);
    assert.match(branch, /paintBookmark\(prev\)/);
    assert.match(branch, /toast\(errorMessage\(err\)/, 'the failure is localized through errorMessage, never a raw message');
});

test('06.4: the oracle is non-vacuous', () => {
    const withoutRepaint = source.replace('if (routeActive()) { paintBookmark(prev); renderRecommendations(); }', 'if (routeActive()) renderRecommendations();');
    assert.throws(() => {
        const branch = sessionInvalidBranch(withoutRepaint);
        assert.match(branch, /paintBookmark\(prev\)/);
    }, 'a rollback that only rewrites the model must fail the oracle');
});
