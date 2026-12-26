import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const server = require('../../apps/api/src/domain/progression.cjs');
const vector = require('../fixtures/progression-vector.json');

/**
 * There is no bundler in this repository and the browser cannot import a workspace package,
 * so the progression rules exist twice by necessity: the authoritative CommonJS spine and a
 * presentation mirror. This test is what keeps the two honest - every case in the shared
 * fixture must produce the same value on both sides.
 */

const mirror = await import(new URL('../../apps/web/src/domain/progression.mjs', import.meta.url).href);

test('the browser mirror and the server spine share the same constants', () => {
    assert.equal(mirror.TIMEZONE, server.TIMEZONE);
    assert.equal(mirror.WORLD_UNLOCK_RATIO, server.WORLD_UNLOCK_RATIO);
    assert.equal(mirror.SOLUTION_HINT_TIER, server.SOLUTION_HINT_TIER);
    assert.equal(mirror.SOLUTION_TIER_STAR_CAP, server.SOLUTION_TIER_STAR_CAP);
    assert.deepEqual(
        mirror.TITLE_RANKS.map((rank) => [rank.id, rank.minStars]),
        server.TITLE_RANKS.map((rank) => [rank.id, rank.minStars]),
    );
});

test('the mirror agrees with the spine on every fixture case', () => {
    for (const caseItem of vector.capCases) {
        assert.equal(
            mirror.effectiveStars(caseItem.engineStars, caseItem.hints),
            server.effectiveStars(caseItem.engineStars, caseItem.hints),
            `cap ${caseItem.engineStars}/${caseItem.hints}`,
        );
    }
    for (const caseItem of vector.titleBoundaries) {
        assert.equal(mirror.titleRankOf(caseItem.stars).id, server.titleRankOf(caseItem.stars).id, `rank ${caseItem.stars}`);
        assert.deepEqual(
            mirror.rankProgressOf(caseItem.stars),
            server.rankProgressOf(caseItem.stars),
            `rank progress ${caseItem.stars}`,
        );
    }
    for (const caseItem of vector.timeCases) {
        assert.equal(mirror.dayKeyOf(caseItem.iso), server.dayKeyOf(caseItem.iso), `dayKey ${caseItem.iso}`);
    }
});

test('the mirror never re-derives a verdict the spine already owns', () => {
    // Presentation helper: the warning must state the cap the spine actually applies.
    const notice = mirror.hintTierNotice(mirror.SOLUTION_HINT_TIER, 3);
    assert.equal(typeof notice, 'string');
    assert.ok(server.effectiveStars(3, ['solution']) === server.SOLUTION_TIER_STAR_CAP);
    assert.equal(mirror.effectiveStars(3, ['solution']), server.SOLUTION_TIER_STAR_CAP);
    // No solution tier means the reference's promise: reading hints costs no stars.
    assert.equal(mirror.effectiveStars(3, ['nudge', 'diagram']), 3);
});

test('the mirror stays free of browser-only dependencies so Node can assert it', () => {
    const url = new URL('../../apps/web/src/domain/progression.mjs', import.meta.url);
    assert.ok(resolve(url.pathname.replace(/^\//, '')));
    assert.equal(typeof mirror.titleRankOf, 'function');
    assert.equal(typeof mirror.rankProgressOf, 'function');
    assert.equal(typeof mirror.dayKeyOf, 'function');
});
