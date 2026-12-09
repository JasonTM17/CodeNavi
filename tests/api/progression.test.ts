import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const progression = require('../../apps/api/src/domain/progression.cjs');
const vector = require('../fixtures/progression-vector.json');

/**
 * The campaign spine is derived, never stored: stars, title rank, world unlock, badges and
 * weekly points must all fall out of records plus the campaign manifest. These cases pin the
 * rules a player can observe, including the two that are easiest to get wrong - the
 * solution-tier star cap and the Vietnam calendar boundary.
 */

test('effective stars caps a level at one star once the solution tier is opened', () => {
    for (const caseItem of vector.capCases) {
        assert.equal(
            progression.effectiveStars(caseItem.engineStars, caseItem.hints),
            caseItem.expected,
            `${caseItem.engineStars} with hints [${caseItem.hints}]`,
        );
    }
});

test('world totals, rank and unlock come out of the campaign manifest alone', () => {
    const totals = progression.perWorldTotals(vector.campaign, vector.bestStarsByLevel);
    assert.deepEqual(totals, vector.expected.totals);

    const totalStars = Object.values(totals).reduce((sum, bucket) => sum + bucket.earned, 0);
    assert.equal(totalStars, vector.expected.totalStars);
    assert.equal(progression.titleRankOf(totalStars).id, vector.expected.titleRank);
    assert.equal(
        progression.worldUnlocked(vector.campaign, totals, 'w2'),
        vector.expected.w2Unlocked,
        'four of six prior stars is below the 70% gate',
    );

    const richer = progression.perWorldTotals(vector.campaign, vector.unlockAtThreshold.bestStarsByLevel);
    assert.equal(
        progression.worldUnlocked(vector.campaign, richer, 'w2'),
        vector.unlockAtThreshold.w2Unlocked,
        'five of six prior stars reaches ceil(6 * 0.7) = 5',
    );
    assert.equal(progression.worldUnlocked(vector.campaign, totals, 'w1'), true, 'the first world is always open');
});

test('an opened world never re-locks when stars fall below the gate', () => {
    const totals = progression.perWorldTotals(vector.campaign, vector.bestStarsByLevel);
    assert.equal(progression.worldUnlocked(vector.campaign, totals, 'w2', ['w2']), true);
});

test('title ranks change exactly at their published star boundaries', () => {
    for (const caseItem of vector.titleBoundaries) {
        assert.equal(progression.titleRankOf(caseItem.stars).id, caseItem.rank, `stars=${caseItem.stars}`);
    }
});

test('calendar keys follow Vietnam time and the ISO week belongs to its Thursday', () => {
    for (const caseItem of vector.timeCases) {
        if (caseItem.dayKey) assert.equal(progression.dayKeyOf(caseItem.iso), caseItem.dayKey, caseItem.iso);
        if (caseItem.weekKey) assert.equal(progression.weekKeyOf(caseItem.iso), caseItem.weekKey, caseItem.iso);
    }
    assert.equal(progression.dayKeyOf('not a date'), null);
    assert.equal(progression.weekKeyOf('not a date'), null);
});

test('weekly points count each cleared level once and add the boss bonus', () => {
    assert.equal(progression.weeklyPointsOf(vector.weekly.records, vector.weekly.now), vector.weekly.expectedPoints);
});

test('badges follow world star tiers, boss clears and topic mastery', () => {
    const totals = progression.perWorldTotals(vector.campaign, vector.bestStarsByLevel);
    const badges = progression.badgesOf(vector.campaign, totals, {
        bossClearedWorlds: ['w1'],
        topicAcCounts: { cache: 6, queue: 16 },
    });
    assert.ok(
        badges.some((badge) => badge.kind === 'boss' && badge.worldId === 'w1'),
        'a cleared boss must award its badge',
    );
    assert.ok(
        badges.some((badge) => badge.kind === 'world' && badge.worldId === 'w1' && badge.tier === 'bronze'),
        'four of six stars is above the 25% bronze tier',
    );
    assert.ok(!badges.some((badge) => badge.kind === 'world' && badge.worldId === 'w2'), 'an empty world awards no badge');
    assert.equal(
        badges.filter((badge) => badge.kind === 'topic').length,
        2,
        'cache (6) and queue (16) each award one mastery badge',
    );
    assert.ok(badges.some((badge) => badge.kind === 'topic' && badge.topic === 'queue' && badge.tier === 'gold'));
});

test('the map positions the player at the first level not yet cleared', () => {
    const totals = progression.perWorldTotals(vector.campaign, vector.bestStarsByLevel);
    assert.equal(totals.w1.cleared, 2);
    assert.equal(progression.mapPosition(vector.campaign, vector.bestStarsByLevel).levelId, vector.expected.mapPosition);
});
