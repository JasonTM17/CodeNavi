import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { runAudit, EVIDENCE_REL } from '../../infra/release/game-progress-phase39-audit.mjs';
import {
    GAME_TIMEZONE,
    MODEL_RULE_VERSION,
    createGameProgressLedger,
    dayKeyOf,
    effectiveStarsFor,
    normalizeRules,
    rebuildGameProjection,
    stableStringify,
    titleRankOf,
} from '../../apps/web/src/domain/game-progress-projection.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const CAMPAIGN = {
    rules: { worldUnlockStarRatio: 0.7, dailyRunQuota: 2, timezone: 'Asia/Ho_Chi_Minh', solutionHintStarCap: 1 },
    worlds: [
        { id: 'w1', pillar: 'system_design', maxStars: 15 },
        { id: 'w2', pillar: 'system_design', maxStars: 15 },
        { id: 'w3', pillar: 'system_design', maxStars: 15 },
        { id: 'p1', pillar: 'design_pattern', maxStars: 15 },
    ],
    levels: [
        { levelId: 'a1', worldId: 'w1', pillar: 'system_design', contentDigest: 'same-content' },
        { levelId: 'a2', worldId: 'w1', pillar: 'system_design', contentDigest: 'same-content' },
        { levelId: 'a3', worldId: 'w1', pillar: 'system_design' },
        { levelId: 'a4', worldId: 'w1', pillar: 'system_design' },
        { levelId: 'b1', worldId: 'w2', pillar: 'system_design' },
        { levelId: 'c1', worldId: 'w3', pillar: 'system_design' },
        { levelId: 'p1l1', worldId: 'p1', pillar: 'design_pattern' },
    ],
};

function event(overrides) {
    return {
        kind: 'result',
        eventId: 'evt-1',
        sourceId: 'src-1',
        levelId: 'a1',
        verdict: 'AC',
        engineStars: 3,
        revision: 1,
        occurredAt: '2026-03-03T03:00:00.000Z',
        ruleVersion: MODEL_RULE_VERSION,
        ...overrides,
    };
}

test('Phase 39 model: Vietnam day key flips exactly at UTC 17:00 and rejects malformed instants', () => {
    assert.equal(dayKeyOf('2026-03-03T16:59:59.999Z'), '2026-03-03');
    assert.equal(dayKeyOf('2026-03-03T17:00:00.000Z'), '2026-03-04');
    assert.equal(dayKeyOf('2026-03-03T16:59:00.000Z'), '2026-03-03');
    assert.equal(dayKeyOf('2026-03-03T17:00:00.000Z'), '2026-03-04');
    assert.equal(dayKeyOf('2026-12-31T17:00:00.000Z'), '2027-01-01');
    assert.equal(dayKeyOf('not-a-date'), null);
    assert.equal(dayKeyOf(null), null);
    assert.equal(GAME_TIMEZONE, 'Asia/Ho_Chi_Minh');
});

test('Phase 39 model: rules normalize with defaults, reject unsupported timezone/rule version, cap solution hints and rank stars', () => {
    const defaults = normalizeRules({});
    assert.equal(defaults.timezone, 'Asia/Ho_Chi_Minh');
    assert.equal(defaults.worldUnlockStarRatio, 0.7);
    assert.equal(defaults.dailyRunQuota, 100);
    assert.equal(defaults.solutionHintStarCap, 1);
    assert.equal(defaults.ruleVersion, MODEL_RULE_VERSION);
    assert.throws(
        () => normalizeRules({ timezone: 'UTC' }),
        (error) => error?.code === 'UNSUPPORTED_TIMEZONE',
    );
    assert.throws(
        () => normalizeRules({}, ''),
        (error) => error?.code === 'INVALID_RULE_VERSION',
    );
    const rules = normalizeRules({ solutionHintStarCap: 2, dailyRunQuota: 5 });
    assert.equal(effectiveStarsFor(rules, 3, []), 3);
    assert.equal(effectiveStarsFor(rules, 3, ['solution']), 2);
    assert.equal(effectiveStarsFor(normalizeRules({}), 3, ['solution']), 1);
    assert.equal(effectiveStarsFor(rules, 9, []), 3);
    assert.equal(effectiveStarsFor(rules, -1, []), 0);
    assert.equal(effectiveStarsFor(rules, 2, ['nudge', 'diagram']), 2);
    assert.equal(titleRankOf(0).id, 'bronze');
    assert.equal(titleRankOf(19).id, 'bronze');
    assert.equal(titleRankOf(20).id, 'silver');
    assert.equal(titleRankOf(45).id, 'gold');
    assert.equal(titleRankOf(110).id, 'diamond');
    assert.equal(titleRankOf(185).id, 'grandmaster');
});

test('Phase 39 model: deterministic rebuild replaces an old contribution on rejudge and ignores duplicate replay', () => {
    const events = [
        event({ eventId: 'r1-v1', sourceId: 'src-1', levelId: 'a1', verdict: 'AC', engineStars: 3, revision: 1 }),
        event({
            eventId: 'r1-v2',
            sourceId: 'src-1',
            levelId: 'a1',
            verdict: 'WA',
            engineStars: 0,
            revision: 2,
            occurredAt: '2026-03-03T03:05:00.000Z',
        }),
        event({
            eventId: 'r2-v1',
            sourceId: 'src-2',
            levelId: 'a2',
            verdict: 'AC',
            engineStars: 2,
            revision: 1,
            occurredAt: '2026-03-03T03:01:00.000Z',
        }),
    ];
    const projection = rebuildGameProjection({ campaign: CAMPAIGN, rules: CAMPAIGN.rules, events });
    const reversed = rebuildGameProjection({
        campaign: CAMPAIGN,
        rules: CAMPAIGN.rules,
        events: [...events].reverse(),
    });
    assert.equal(stableStringify(projection), stableStringify(reversed));
    assert.equal(projection.totalStars, 2, 'old AC 3-star contribution is replaced, never doubled');
    assert.equal(projection.levels.find((level) => level.levelId === 'a1').stars, 0);
    assert.deepEqual(projection.levels.find((level) => level.levelId === 'a1').sourceIds, []);
    assert.equal(projection.levels.find((level) => level.levelId === 'a2').stars, 2);
    assert.deepEqual(projection.levels.find((level) => level.levelId === 'a2').sourceIds, ['src-2']);
    assert.deepEqual(projection.replacedSources, ['src-1']);
    const deltas = projection.starChanges.filter((change) => change.levelStarsBefore !== change.levelStarsAfter);
    assert.equal(deltas.length, 3);
    assert.ok(deltas.every((change) => typeof change.sourceId === 'string' && change.sourceId.length > 0));
    assert.ok(deltas.every((change) => change.ruleVersion === MODEL_RULE_VERSION));
    assert.equal(deltas.filter((change) => change.sourceId === 'src-1').length, 2);

    const ledger = createGameProgressLedger({ campaign: CAMPAIGN, rules: CAMPAIGN.rules });
    for (const item of events) ledger.append(item);
    const beforeDuplicate = ledger.project();
    const duplicate = ledger.append(events[0]);
    assert.equal(duplicate.accepted, false);
    assert.equal(duplicate.duplicate, true);
    const afterDuplicate = ledger.project();
    assert.equal(afterDuplicate.totalStars, beforeDuplicate.totalStars);
    assert.equal(afterDuplicate.quota.totalCountedUnits, beforeDuplicate.quota.totalCountedUnits);
    assert.deepEqual(afterDuplicate.levels, beforeDuplicate.levels);
});

test('Phase 39 model: tampered events are rejected with explicit codes and never mutate the ledger', () => {
    const ledger = createGameProgressLedger({ campaign: CAMPAIGN, rules: { ...CAMPAIGN.rules, dailyRunQuota: 2 } });
    ledger.append(event({ eventId: 'ok-1', sourceId: 's1', levelId: 'a1', revision: 1 }));
    ledger.append({
        kind: 'run',
        eventId: 'run-ok',
        operationRef: 'op-1',
        levelId: 'a1',
        designDigest: 'd1',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:00.000Z',
        ruleVersion: MODEL_RULE_VERSION,
    });
    const before = stableStringify(ledger.orderedEvents());
    const cases = [
        [
            'NON_AC_STARS_FORBIDDEN',
            () => ledger.append(event({ eventId: 'bad-1', sourceId: 's2', verdict: 'WA', engineStars: 3 })),
        ],
        [
            'UNKNOWN_LEVEL',
            () => ledger.append(event({ eventId: 'bad-2', sourceId: 's3', levelId: 'missing' })),
        ],
        [
            'RULE_VERSION_MISMATCH',
            () => ledger.append(event({ eventId: 'bad-3', sourceId: 's4', ruleVersion: 'other-rules' })),
        ],
        [
            'SOURCE_REVISION_CONFLICT',
            () => ledger.append(event({ eventId: 'bad-4', sourceId: 's1', levelId: 'a1', revision: 1, verdict: 'WA', engineStars: 0 })),
        ],
        [
            'SOURCE_LEVEL_MISMATCH',
            () => ledger.append(event({ eventId: 'bad-5', sourceId: 's1', levelId: 'a2', revision: 2 })),
        ],
        [
            'EVENT_ID_CONFLICT',
            () => ledger.append(event({ eventId: 'ok-1', sourceId: 's9', levelId: 'a2' })),
        ],
        [
            'DAY_KEY_MISMATCH',
            () =>
                ledger.append({
                    kind: 'run',
                    eventId: 'bad-6',
                    operationRef: 'op-2',
                    levelId: 'a1',
                    designDigest: 'd1',
                    action: 'reserve',
                    occurredAt: '2026-03-03T03:00:00.000Z',
                    dayKey: '2026-03-04',
                    ruleVersion: MODEL_RULE_VERSION,
                }),
        ],
        [
            'OPERATION_REF_CONFLICT',
            () =>
                ledger.append({
                    kind: 'run',
                    eventId: 'bad-7',
                    operationRef: 'op-1',
                    levelId: 'a1',
                    designDigest: 'different',
                    action: 'reserve',
                    occurredAt: '2026-03-03T03:01:00.000Z',
                    ruleVersion: MODEL_RULE_VERSION,
                }),
        ],
        ['INVALID_VERDICT', () => ledger.append(event({ eventId: 'bad-8', sourceId: 's5', verdict: 'XX', engineStars: 0 }))],
        ['INVALID_ENGINE_STARS', () => ledger.append(event({ eventId: 'bad-9', sourceId: 's6', engineStars: 4 }))],
        [
            'INVALID_HINT_TIER',
            () =>
                ledger.append({
                    kind: 'hint',
                    eventId: 'bad-10',
                    sourceId: 'h1',
                    levelId: 'a1',
                    tier: 'answer',
                    occurredAt: '2026-03-03T03:00:00.000Z',
                    ruleVersion: MODEL_RULE_VERSION,
                }),
        ],
    ];
    for (const [code, fn] of cases) {
        assert.throws(fn, (error) => error?.code === code, `expected ${code}`);
    }
    assert.equal(stableStringify(ledger.orderedEvents()), before, 'rejected events never mutate the log');
});

test('Phase 39 model: world unlock uses 70% ceil, isolates pillars, caps solution hints and never relocks', () => {
    const ledger = createGameProgressLedger({
        campaign: CAMPAIGN,
        rules: { ...CAMPAIGN.rules, worldUnlockStarRatio: 0.7 },
    });
    ['a1', 'a2', 'a3'].forEach((levelId, index) => {
        ledger.append(
            event({
                eventId: `ac-${levelId}`,
                sourceId: `src-${levelId}`,
                levelId,
                occurredAt: `2026-03-03T0${index}:00:00.000Z`,
            }),
        );
    });
    const atNine = ledger.project();
    assert.equal(atNine.totalStars, 9);
    assert.equal(atNine.worlds.find((world) => world.id === 'w2').unlocked, false, '9 < ceil(15*0.7)=11');
    ledger.append(event({ eventId: 'ac-a4', sourceId: 'src-a4', levelId: 'a4', occurredAt: '2026-03-03T04:00:00.000Z' }));
    ledger.append(event({ eventId: 'ac-p1', sourceId: 'src-p1', levelId: 'p1l1', occurredAt: '2026-03-03T04:01:00.000Z' }));
    const atFifteen = ledger.project();
    assert.equal(atFifteen.worlds.find((world) => world.id === 'w1').earned, 12);
    assert.equal(atFifteen.worlds.find((world) => world.id === 'w2').unlocked, true, '12 >= ceil(15*0.7)=11');
    assert.equal(atFifteen.worlds.find((world) => world.id === 'w3').unlocked, false, 'pattern stars do not open system worlds');
    assert.equal(atFifteen.worlds.find((world) => world.id === 'p1').unlocked, true);
    ledger.append({
        kind: 'hint',
        eventId: 'hint-solution-a1',
        sourceId: 'hint-src-a1',
        levelId: 'a1',
        tier: 'solution',
        occurredAt: '2026-03-03T05:00:00.000Z',
        ruleVersion: MODEL_RULE_VERSION,
    });
    const capped = ledger.project();
    const a1 = capped.levels.find((level) => level.levelId === 'a1');
    assert.equal(a1.engineStars, 3, 'engine verdict stars stay untouched');
    assert.equal(a1.stars, 1, 'solution hint caps effective stars to 1');
    assert.deepEqual(a1.hintTiers, ['solution']);
    assert.equal(capped.worlds.find((world) => world.id === 'w1').earned, 10);
    assert.equal(capped.worlds.find((world) => world.id === 'w2').unlocked, true, 'opened world never re-locks');
    assert.equal(capped.totalStars, 13);
});

test('Phase 39 model: quota ledger deduplicates shared units, releases, rejects, survives settled release and isolates levels', () => {
    const ledger = createGameProgressLedger({
        campaign: CAMPAIGN,
        rules: { ...CAMPAIGN.rules, dailyRunQuota: 1 },
    });
    const run = (overrides) => ({
        kind: 'run',
        eventId: 'run-1',
        operationRef: 'op-1',
        levelId: 'a1',
        designDigest: 'design-a',
        action: 'reserve',
        occurredAt: '2026-03-03T03:00:00.000Z',
        ruleVersion: MODEL_RULE_VERSION,
        ...overrides,
    });
    ledger.append(run({ eventId: 'r1', operationRef: 'op-1' }));
    ledger.append(run({ eventId: 'r2', operationRef: 'op-2', occurredAt: '2026-03-03T03:00:01.000Z' }));
    assert.equal(ledger.project().quota.totalCountedUnits, 1, 'same level + design digest shares one unit');
    const duplicate = ledger.append(run({ eventId: 'r1', operationRef: 'op-1' }));
    assert.equal(duplicate.duplicate, true);
    assert.equal(ledger.project().quota.totalCountedUnits, 1);
    ledger.append(run({ eventId: 'r3', operationRef: 'op-1', action: 'release', occurredAt: '2026-03-03T03:00:02.000Z' }));
    assert.equal(ledger.project().quota.totalCountedUnits, 1, 'second ref keeps the unit alive');
    ledger.append(run({ eventId: 'r4', operationRef: 'op-2', action: 'release', occurredAt: '2026-03-03T03:00:03.000Z' }));
    assert.equal(ledger.project().quota.totalCountedUnits, 0);
    ledger.append(run({ eventId: 'r5', operationRef: 'op-reject', action: 'reject', occurredAt: '2026-03-03T03:00:04.000Z' }));
    assert.equal(ledger.project().quota.totalCountedUnits, 0, 'rejected attempt never counts');
    assert.equal(ledger.project().quota.rejectedEvents, 1);
    ledger.append(run({ eventId: 'r6', operationRef: 'op-3', occurredAt: '2026-03-03T03:00:05.000Z' }));
    ledger.append(run({ eventId: 'r7', operationRef: 'op-3', action: 'commit', occurredAt: '2026-03-03T03:00:06.000Z' }));
    ledger.append(run({ eventId: 'r8', operationRef: 'op-3', action: 'release', occurredAt: '2026-03-03T03:00:07.000Z' }));
    assert.equal(ledger.project().quota.totalCountedUnits, 1, 'settled unit survives release');
    ledger.append(run({ eventId: 'r9', operationRef: 'op-4', levelId: 'a2', designDigest: 'design-a', occurredAt: '2026-03-03T03:00:08.000Z' }));
    const over = ledger.project();
    assert.equal(over.quota.totalCountedUnits, 2, 'identical design on another level is another unit');
    assert.equal(over.quota.days[0].used, 2);
    assert.equal(over.quota.days[0].limit, 1);
    assert.equal(over.quota.days[0].withinLimit, false);
    ledger.append(
        run({
            eventId: 'r10',
            operationRef: 'op-5',
            levelId: 'a2',
            designDigest: 'design-a',
            action: 'commit',
            occurredAt: '2026-03-03T17:00:00.000Z',
        }),
    );
    const nextDay = ledger.project();
    assert.equal(nextDay.quota.days.length, 2);
    assert.equal(nextDay.quota.days[0].dayKey, '2026-03-03');
    assert.equal(nextDay.quota.days[1].dayKey, '2026-03-04');
    assert.equal(nextDay.quota.days[1].used, 1, 'same design on next Vietnam day is a fresh unit');
    assert.equal(nextDay.quota.totalCountedUnits, 3);
});

test('Phase 39 model: same content on two levels and a failed level stay isolated from three other levels', () => {
    const ledger = createGameProgressLedger({ campaign: CAMPAIGN, rules: CAMPAIGN.rules });
    ledger.append(event({ eventId: 'same-1', sourceId: 'src-a1', levelId: 'a1', contentDigest: 'same-content' }));
    ledger.append(event({ eventId: 'same-2', sourceId: 'src-a2', levelId: 'a2', contentDigest: 'same-content' }));
    ledger.append(event({ eventId: 'iso-1', sourceId: 'src-c1', levelId: 'c1' }));
    ledger.append(event({ eventId: 'iso-2', sourceId: 'src-p1', levelId: 'p1l1' }));
    const before = ledger.project();
    assert.equal(before.totalStars, 12);
    assert.equal(before.levels.find((level) => level.levelId === 'a1').stars, 3);
    assert.equal(before.levels.find((level) => level.levelId === 'a2').stars, 3);
    assert.deepEqual(before.levels.find((level) => level.levelId === 'a1').sourceIds, ['src-a1']);
    assert.deepEqual(before.levels.find((level) => level.levelId === 'a2').sourceIds, ['src-a2']);
    ledger.append(
        event({
            eventId: 'fail-b1',
            sourceId: 'src-b1',
            levelId: 'b1',
            verdict: 'SE',
            engineStars: 0,
            occurredAt: '2026-03-03T06:00:00.000Z',
        }),
    );
    const after = ledger.project();
    for (const levelId of ['a1', 'a2', 'c1', 'p1l1']) {
        const left = before.levels.find((level) => level.levelId === levelId);
        const right = after.levels.find((level) => level.levelId === levelId);
        assert.deepEqual(right, left, `level ${levelId} unchanged`);
    }
    assert.equal(after.totalStars, 12);
    assert.equal(after.levels.find((level) => level.levelId === 'b1').stars, 0);
    assert.deepEqual(
        after.worlds.map((world) => [world.id, world.unlocked]),
        before.worlds.map((world) => [world.id, world.unlocked]),
    );
    assert.equal(after.levels.every((level) => !Object.hasOwn(level, 'contentDigest')), true);
});

test('Phase 39 audit: clean-HEAD runAudit matches committed canonical evidence and semantic invariants', { timeout: 110000 }, async () => {
    const live = await runAudit();
    const committed = JSON.parse(readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n'));
    assert.deepEqual(live.summary, committed.summary, 'deterministic canonical evidence matches committed JSON');
    const forbidden = /\u1eddI|\u1edfI/;
    assert.equal(forbidden.test(JSON.stringify(live)), false, 'evidence has no forbidden sequence');

    const s = live.summary;
    const modelProof = s.modelProof;
    assert.equal(modelProof.timezone.flipsAtVietnamMidnight, true);
    assert.equal(modelProof.ruleVersionTagging.stampedRuleVersion, 'game-rules-v1');
    assert.equal(modelProof.ruleVersionTagging.mismatchErrorCode, 'RULE_VERSION_MISMATCH');
    assert.equal(modelProof.ruleVersionTagging.invalidRuleVersionErrorCode, 'INVALID_RULE_VERSION');
    assert.equal(modelProof.deterministicOrderAndReplay.allPermutationsEqual, true);
    assert.equal(modelProof.deterministicOrderAndReplay.duplicateIgnored, true);
    assert.equal(modelProof.deterministicOrderAndReplay.duplicateDoesNotChangeProjection, true);
    assert.equal(modelProof.sourceIdsOnEveryStarChange.allHaveSourceId, true);
    assert.equal(modelProof.sourceIdsOnEveryStarChange.allHaveRuleVersion, true);
    assert.deepEqual(modelProof.sourceIdsOnEveryStarChange.replacedSources, ['src-1']);
    assert.equal(modelProof.sourceIdsOnEveryStarChange.finalTotalStars, 2);
    assert.equal(modelProof.sourceIdsOnEveryStarChange.noDoubleReward, true);
    assert.deepEqual(modelProof.tamperRejections, {
        eventIdConflict: 'EVENT_ID_CONFLICT',
        invalidEngineStars: 'INVALID_ENGINE_STARS',
        invalidHintTier: 'INVALID_HINT_TIER',
        invalidVerdict: 'INVALID_VERDICT',
        nonAcWithStars: 'NON_AC_STARS_FORBIDDEN',
        operationRefConflict: 'OPERATION_REF_CONFLICT',
        ruleVersionMismatch: 'RULE_VERSION_MISMATCH',
        sourceLevelMismatch: 'SOURCE_LEVEL_MISMATCH',
        sourceRevisionConflict: 'SOURCE_REVISION_CONFLICT',
        unknownLevel: 'UNKNOWN_LEVEL',
        wrongExplicitDayKey: 'DAY_KEY_MISMATCH',
    });
    assert.equal(modelProof.starAndUnlockRules.world2UnlockedAtNine, false);
    assert.equal(modelProof.starAndUnlockRules.world2UnlockedAtTwelve, true);
    assert.equal(modelProof.starAndUnlockRules.world3UnlockedAtTwelve, false);
    assert.equal(modelProof.starAndUnlockRules.solutionHintCapStars, 1);
    assert.equal(modelProof.starAndUnlockRules.solutionHintEngineStarsUnchanged, 3);
    assert.equal(modelProof.starAndUnlockRules.world2StillUnlockedAfterStarDrop, true);
    assert.equal(modelProof.sameContentIsolation.quotaUnits, 2);
    assert.equal(modelProof.sameContentIsolation.sourceIdsDistinct, true);
    assert.equal(modelProof.crossLevelIsolation.otherLevelsUnchanged, true);
    assert.equal(modelProof.crossLevelIsolation.totalStarsAfter, 9);
    assert.equal(modelProof.quotaLedger.sharedUnitUsedWithTwoRefs, 1);
    assert.equal(modelProof.quotaLedger.afterReleaseBothUsed, 0);
    assert.equal(modelProof.quotaLedger.rejectCounted, 0);
    assert.equal(modelProof.quotaLedger.settledUnitSurvivesRelease, true);
    assert.equal(modelProof.quotaLedger.overLimitFlag, true);

    const permissions = s.quotaPermissionsAndAudit;
    assert.equal(permissions.viewingSeparateFromSubmit.viewingConsumesRunQuota, false);
    assert.equal(permissions.viewingSeparateFromSubmit.gameRunRowsAfterViews, 0);
    assert.equal(permissions.viewingSeparateFromSubmit.hintUnlockRows, 1);
    assert.equal(permissions.viewingSeparateFromSubmit.hintRepeatOpened, false);
    const caseByName = Object.fromEntries(permissions.rejectedAttempts.cases.map((entry) => [entry.name, entry]));
    assert.deepEqual(
        [caseByName.unknownLevel.status, caseByName.unknownLevel.code],
        [404, 'PROBLEM_NOT_FOUND'],
    );
    assert.deepEqual(
        [caseByName.invalidLevelIdFormat.status, caseByName.invalidLevelIdFormat.code],
        [400, 'INVALID_PROBLEM_ID'],
    );
    assert.deepEqual([caseByName.missingTopology.status, caseByName.missingTopology.code], [400, 'INVALID_TOPOLOGY']);
    assert.deepEqual([caseByName.unexpectedField.status, caseByName.unexpectedField.code], [400, 'UNEXPECTED_FIELD']);
    assert.deepEqual(
        [caseByName.revisionChangedAfterReserve.status, caseByName.revisionChangedAfterReserve.code],
        [409, 'REVISION_CHANGED'],
    );
    assert.deepEqual([caseByName.runtimeNotAllowed.status, caseByName.runtimeNotAllowed.code], [400, 'RUNTIME_NOT_ALLOWED']);
    assert.equal(permissions.rejectedAttempts.rejectedAttemptsConsumeQuota, false);
    assert.equal(permissions.rejectedAttempts.postReserveFailureReleasedHold, true);
    assert.equal(permissions.rejectedAttempts.gameRunRowsAfterRejects, 0);
    assert.equal(permissions.rejectedAttempts.recordsAfterRejects, 0);
    assert.equal(permissions.rejectedAttempts.tasksAfterRejects, 0);
    assert.equal(permissions.rejectedAttempts.operationsAfterRejects, 0);
    const holdAudit = permissions.validRunHoldAudit;
    assert.equal(holdAudit.runStatus, 202);
    assert.equal(holdAudit.quotaCounted, true);
    assert.equal(holdAudit.quotaRunsUsed, 1);
    assert.equal(holdAudit.holdSettledAfterCommit, true);
    assert.equal(holdAudit.holdRefsAfterCommit, 0);
    assert.equal(holdAudit.operationKeyHashMatchesSubmitKeyDigest, true);
    assert.equal(holdAudit.operationQuotaUnitRefEqualsHoldId, true);
    assert.equal(holdAudit.holdIdEmbedsDomainUserDayLevelDigest, true);
    assert.equal(holdAudit.holdDayKeyMatchesVietnamDayOfHoldCreatedAt, true);
    assert.equal(holdAudit.designDigestMatchesCanonicalTopologySha256, true);
    assert.equal(holdAudit.holdKeysClearedAfterCommit, true);
    assert.equal(holdAudit.detailVerdict, 'AC');
    assert.equal(holdAudit.profileTotalStarsAfterCommit, 3);
    assert.equal(holdAudit.mapLevelStars, 3);
    assert.equal(holdAudit.holdHasRuleVersionField, false);
    assert.equal(holdAudit.holdHasContractVersionField, false);
    assert.equal(holdAudit.recordHasRuleVersionField, false);
    assert.equal(holdAudit.recordContractVersion, 1);
    assert.equal(holdAudit.campaignContractVersion, 1);
    assert.deepEqual(holdAudit.campaignRulesKeys, [
        'dailyRunQuota',
        'solutionHintStarCap',
        'timezone',
        'worldUnlockStarRatio',
    ]);
    assert.equal(holdAudit.gameRuleVersionPersistedAtHead, false);
    assert.equal(permissions.cancelQueuedRun.cancelStatus, 200);
    assert.equal(permissions.cancelQueuedRun.canceledLifecycle, 'canceled');
    assert.equal(permissions.cancelQueuedRun.taskDequeued, true);
    assert.equal(permissions.cancelQueuedRun.holdSettled, true);
    assert.equal(permissions.cancelQueuedRun.holdRefs, 0);
    assert.equal(permissions.cancelQueuedRun.quotaRestored, false);
    assert.equal(permissions.cancelQueuedRun.runsUsedAfterCancel, 2);
    assert.equal(permissions.cancelQueuedRun.totalStarsAfterCancel, 3);

    const access = s.accessControl;
    assert.equal(access.guestSessionUserIsNull, true);
    assert.equal(access.guestMapStatus, 200);
    assert.deepEqual([access.guestProfileStatus, access.guestProfileCode], [401, 'AUTHENTICATION_REQUIRED']);
    assert.deepEqual([access.guestRunStatus, access.guestRunCode], [401, 'AUTHENTICATION_REQUIRED']);
    assert.deepEqual(
        [access.noSubmitPermissionEmptyBodyStatus, access.noSubmitPermissionEmptyBodyCode],
        [403, 'PERMISSION_DENIED'],
    );
    assert.deepEqual(
        [access.noSubmitPermissionRunStatus, access.noSubmitPermissionRunCode],
        [403, 'PERMISSION_DENIED'],
    );
    assert.deepEqual([access.unverifiedRunStatus, access.unverifiedRunCode], [403, 'EMAIL_VERIFICATION_REQUIRED']);
    assert.equal(access.unverifiedGameRunRows, 0);
    assert.equal(access.emailVerificationStatus, 200);
    assert.equal(access.realLearnerAccountUidConsistent, true);
    assert.deepEqual(
        [access.verifiedInvalidLevelStatus, access.verifiedInvalidLevelCode],
        [404, 'PROBLEM_NOT_FOUND'],
    );
    assert.equal(access.verifiedInvalidLevelGameRunRows, 0);
    assert.equal(access.verifiedProfileRunsUsed, 0);

    const race = s.quotaRace;
    assert.deepEqual(race.statusPairSorted, [202, 429]);
    assert.equal(race.admittedCount, 1);
    assert.equal(race.rejectedCount, 1);
    assert.equal(race.rejectedErrorCode, 'GAME_DAILY_RUN_QUOTA');
    assert.equal(race.admittedQuotaCounted, true);
    assert.equal(race.admittedRunsUsed, 1);
    assert.equal(race.admittedLimit, 1);
    assert.equal(race.gameRunRowsAfterRace, 1);
    assert.equal(race.holdSettled, true);
    assert.equal(race.holdRefs, 0);
    assert.equal(race.profileRunsUsedAfterRace, 1);
    assert.equal(race.profileRunLimit, 1);
    assert.deepEqual([race.sequentialThirdStatus, race.sequentialThirdCode], [429, 'GAME_DAILY_RUN_QUOTA']);
    assert.equal(race.gameRunRowsAfterThird, 1);
    assert.equal(race.atMostOneUnitAdded, true);

    const day = s.dayBoundary;
    assert.equal(day.timezoneDayBoundary.flipsAtVietnamMidnight, true);
    assert.equal(day.timezoneDayBoundary.modelBeforeDayKey, '2026-03-03');
    assert.equal(day.timezoneDayBoundary.modelAfterDayKey, '2026-03-04');
    assert.equal(day.timezoneDayBoundary.progressionBeforeDayKey, '2026-03-03');
    assert.equal(day.timezoneDayBoundary.progressionAfterDayKey, '2026-03-04');
    assert.equal(day.fixedClockGameContext.holdKeysStoreOperationKeyHash, true);
    assert.equal(day.fixedClockGameContext.holdKeysLength, 1);
    assert.equal(day.fixedClockGameContext.holdIdEmbedsVietnamDayKey, true);
    assert.equal(day.fixedClockGameContext.holdSettledBeforeCommit, false);
    assert.equal(day.fixedClockGameContext.holdRefsBeforeCommit, 1);
    assert.equal(day.fixedClockGameContext.holdHasRuleVersionField, false);
    assert.equal(day.fixedClockGameContext.sameDayReplayCounted, false);
    assert.equal(day.fixedClockGameContext.nextVietnamDayCounted, true);
    assert.equal(day.fixedClockGameContext.nextVietnamDayKey, '2026-03-04');
    assert.equal(day.fixedClockGameContext.rowsAcrossTwoVietnamDays, 2);
    assert.equal(day.fixedClockGameContext.rowsAfterNextDayRelease, 1);
    assert.equal(day.fixedClockGameContext.releaseRemovesUnsettledHold, true);
    assert.equal(day.fixedClockGameContext.runsUsedAfterReleaseNextDay, 0);
    assert.deepEqual(day.modelQuotaDays.dayKeys, ['2026-03-03', '2026-03-04']);
    assert.deepEqual(day.modelQuotaDays.usedPerDay, [1, 1]);
    assert.equal(day.modelQuotaDays.wrongDayKeyTamperCode, 'DAY_KEY_MISMATCH');

    const projection = s.projectionReconciliation;
    assert.equal(projection.runsExecuted, 7);
    assert.equal(projection.acRuns, 7);
    assert.equal(projection.failedRuns, 1);
    assert.equal(projection.totalStars, 21);
    assert.equal(projection.rank, 'silver');
    assert.equal(projection.runsUsed, 8);
    assert.equal(projection.runLimit, 100);
    assert.equal(projection.levelCount, 99);
    assert.equal(projection.worldCount, 12);
    assert.equal(projection.historyFinishedSubmitRecords, 7);
    assert.deepEqual(projection.mismatches, {
        dayKeyMismatches: 0,
        mapStarsVsHistory: 0,
        recordLinksMissing: 0,
        runsUsedVsLedger: 0,
        totalStars: 0,
        unlocks: 0,
        worldTotals: 0,
    });
    assert.equal(projection.allMatch, true);
    assert.deepEqual(
        projection.starredLevelsSorted.map((entry) => [entry.levelId, entry.stars]),
        [
            ['1', 3],
            ['41', 3],
            ['42', 3],
            ['43', 3],
            ['44', 3],
            ['53', 3],
            ['92', 3],
        ],
    );
    assert.equal(projection.unlockRuleProof.ratio, 0.7);
    assert.equal(projection.unlockRuleProof.world1Earned, 12);
    assert.equal(projection.unlockRuleProof.world2ThresholdStars, 11);
    assert.equal(projection.unlockRuleProof.world2Unlocked, true);
    assert.equal(projection.unlockRuleProof.world3ThresholdStars, 21);
    assert.equal(projection.unlockRuleProof.world3Unlocked, false);
    assert.equal(projection.unlockRuleProof.patternsCreationalUnlocked, true);
    assert.equal(projection.unlockRuleProof.patternsBehavioralUnlocked, false);
    assert.equal(projection.unlockRuleProof.algorithmWorld2Unlocked, false);
    assert.equal(projection.unlockRuleProof.sqlWorld1Unlocked, true);
    assert.equal(projection.unlockRuleProof.sqlWorld2Unlocked, false);
    assert.equal(projection.unlockRuleProof.firstWorldsOfEachPillarUnlocked, true);
    assert.equal(projection.unlockRuleProof.liveUnlockedMatchesExpected, true);
    assert.equal(projection.failedRunIsolation.levelId, '45');
    assert.equal(projection.failedRunIsolation.verdict, 'WA');
    assert.equal(projection.failedRunIsolation.recordHasStars, false);
    assert.equal(projection.failedRunIsolation.level45Stars, 0);
    assert.equal(projection.failedRunIsolation.runsUsedAfterFailedRun, 8);
    assert.equal(projection.failedRunIsolation.totalStarsAfterFailedRun, 21);
    assert.equal(projection.failedRunIsolation.otherStarredLevelsUnchanged, true);
    assert.equal(projection.failedRunIsolation.worldTotalsUnchanged, true);
    assert.equal(projection.failedRunIsolation.unlockedSetUnchanged, true);
    assert.deepEqual(projection.failedRunIsolation.otherLevelsStarsAfter, {
        1: 3,
        41: 3,
        42: 3,
        43: 3,
        44: 3,
        53: 3,
        92: 3,
    });
    assert.equal(projection.httpReplay.status, 202);
    assert.equal(projection.httpReplay.sameRecordId, true);
    assert.equal(projection.httpReplay.quotaCounted, false);
    assert.equal(projection.httpReplay.runsUsedAfterReplay, 8);
    assert.equal(projection.httpReplay.recordsForLevel41, 1);
    assert.equal(projection.httpReplay.mapUnchanged, true);
    assert.equal(projection.readReplayStable.profileStable, true);
    assert.equal(projection.readReplayStable.mapStable, true);
    assert.equal(projection.solutionHintCap.hintStatus, 200);
    assert.equal(projection.solutionHintCap.openedFirst, true);
    assert.equal(projection.solutionHintCap.capped, true);
    assert.equal(projection.solutionHintCap.responseStars, 1);
    assert.equal(projection.solutionHintCap.responseTotalStars, 19);
    assert.equal(projection.solutionHintCap.openedSecond, false);
    assert.equal(projection.solutionHintCap.hintRowsForLevel, 1);
    assert.equal(projection.solutionHintCap.mapLevel43EngineStars, 3);
    assert.equal(projection.solutionHintCap.mapLevel43Stars, 1);
    assert.deepEqual(projection.solutionHintCap.mapLevel43HintTiers, ['solution']);
    assert.equal(projection.solutionHintCap.totalStarsAfterHint, 19);
    assert.equal(projection.solutionHintCap.world1EarnedAfterHint, 10);
    assert.equal(projection.solutionHintCap.world2StillUnlockedAfterStarDrop, true);
    assert.equal(projection.solutionHintCap.liveUnlockedMatchesMonotonicRule, true);

    const drill = s.tc39Drill;
    assert.equal(drill.setup.fixtureExecutorVersion, 'tc39-fixture-v1');
    assert.equal(drill.setup.fixtureRuntimeDigestStable, true);
    assert.equal(drill.setup.campaignDailyRunQuota, 5);
    assert.equal(drill.infraFailureRun.runStatus, 202);
    assert.equal(drill.infraFailureRun.quotaCounted, true);
    assert.equal(drill.infraFailureRun.detailVerdict, 'SE');
    assert.equal(drill.infraFailureRun.detailLifecycle, 'finished');
    assert.equal(drill.infraFailureRun.detailReasonCode, 'WORKER_FAILURE');
    assert.equal(drill.infraFailureRun.detailHasStarsField, false);
    assert.equal(drill.infraFailureRun.holdSettled, true);
    assert.equal(drill.infraFailureRun.holdRefs, 0);
    assert.equal(drill.infraFailureRun.quotaRestored, false);
    assert.equal(drill.infraFailureRun.profileTotalStarsAfter, 0);
    assert.equal(drill.infraFailureRun.profileRunsUsedAfter, 1);
    assert.equal(drill.acRunBeforeRejudge.detailVerdict, 'AC');
    assert.equal(drill.acRunBeforeRejudge.rawRecordStars, 3);
    assert.equal(drill.acRunBeforeRejudge.profileTotalStars, 3);
    assert.equal(drill.acRunBeforeRejudge.profileRunsUsed, 2);
    assert.equal(drill.acRunBeforeRejudge.mapLevelStars, 3);
    assert.equal(drill.acRunBeforeRejudge.gameRunRows, 2);
    assert.equal(drill.sourceEventRebuildBeforeRejudge.rebuildTwiceIdentical, true);
    assert.equal(drill.sourceEventRebuildBeforeRejudge.allStarChangesHaveSourceId, true);
    assert.equal(drill.sourceEventRebuildBeforeRejudge.matchesLive, true);
    assert.equal(drill.sourceEventRebuildBeforeRejudge.rebuiltTotalStars, 3);
    assert.equal(drill.sourceEventRebuildBeforeRejudge.rebuiltQuotaUsed, 2);
    assert.deepEqual(
        [drill.rev2.draftStatus, drill.rev2.validateStatus, drill.rev2.publishStatus],
        [201, 200, 200],
    );
    assert.equal(drill.rev2.oldRecordStillRev1BeforeRejudge, true);
    assert.equal(drill.rev2.oldRecordRawStarsBeforeRejudge, 3);
    assert.equal(drill.rejudge.status, 200);
    assert.equal(drill.rejudge.returnedLifecycle, 'queued');
    assert.equal(drill.rejudge.returnedRevisionIsRev2, true);
    assert.equal(drill.rejudge.returnedGeneration, 2);
    assert.equal(drill.rejudge.historySnapshotsAfterArchive, 1);
    assert.equal(drill.rejudge.gameRunRowsAfterRejudge, 2);
    assert.equal(drill.rejudge.profileWhileQueuedTotalStars, 0);
    assert.equal(drill.rejudge.profileWhileQueuedRunsUsed, 2);
    assert.equal(drill.afterRejudge.detailVerdict, 'WA');
    assert.equal(drill.afterRejudge.detailLifecycle, 'finished');
    assert.equal(drill.afterRejudge.detailGeneration, 2);
    assert.equal(drill.afterRejudge.detailReasonCode, 'TC39_FIXTURE_WA');
    assert.equal(drill.afterRejudge.detailHasStarsField, false);
    assert.equal(drill.afterRejudge.rawRecordStarsAfter, null);
    assert.equal(drill.afterRejudge.profileTotalStars, 0);
    assert.equal(drill.afterRejudge.profileRunsUsed, 2);
    assert.equal(drill.afterRejudge.mapLevelStars, 0);
    assert.equal(drill.afterRejudge.mapWorldEarned, 0);
    assert.equal(drill.afterRejudge.historySnapshots, 1);
    assert.equal(drill.afterRejudge.gameRunRows, 2);
    assert.equal(drill.afterRejudge.recordRowsForProblem, 1);
    assert.equal(drill.sourceEventRebuildAfterRejudge.resultEvents, 3);
    assert.equal(drill.sourceEventRebuildAfterRejudge.starDeltaChanges, 2);
    assert.equal(drill.sourceEventRebuildAfterRejudge.allStarChangesHaveSourceId, true);
    assert.equal(drill.sourceEventRebuildAfterRejudge.replacedSourceCount, 1);
    assert.equal(drill.sourceEventRebuildAfterRejudge.replacedContributionNotDoubled, true);
    assert.equal(drill.sourceEventRebuildAfterRejudge.rebuildTwiceIdentical, true);
    assert.equal(drill.sourceEventRebuildAfterRejudge.rebuiltTotalStars, 0);
    assert.equal(drill.sourceEventRebuildAfterRejudge.rebuiltLevelStars, 0);
    assert.equal(drill.sourceEventRebuildAfterRejudge.rebuiltQuotaUsed, 2);
    assert.equal(drill.sourceEventRebuildAfterRejudge.matchesLive, true);
    assert.equal(drill.replayAfterRejudge.secondRejudgeStatus, 200);
    assert.equal(drill.replayAfterRejudge.secondRejudgeGeneration, 3);
    assert.equal(drill.replayAfterRejudge.detailVerdict, 'WA');
    assert.equal(drill.replayAfterRejudge.detailGeneration, 3);
    assert.equal(drill.replayAfterRejudge.detailHasStarsField, false);
    assert.equal(drill.replayAfterRejudge.profileTotalStars, 0);
    assert.equal(drill.replayAfterRejudge.profileRunsUsed, 2);
    assert.equal(drill.replayAfterRejudge.historySnapshots, 2);
    assert.equal(drill.replayAfterRejudge.gameRunRows, 2);
    assert.equal(drill.replayAfterRejudge.sourceEventRebuildTotalStars, 0);
    assert.equal(drill.replayAfterRejudge.sourceEventRebuildQuotaUsed, 2);
    assert.equal(drill.replayAfterRejudge.noDoubleReward, true);
    assert.equal(drill.replayAfterRejudge.projectionMatchesLive, true);
    assert.equal(drill.readReplay.profileStable, true);
    assert.equal(drill.readReplay.mapStable, true);
    assert.equal(drill.tc39Passed, true);

    const boundaries = s.boundaries;
    assert.equal(boundaries.humanStudy, 'NOT_RUN_HUMAN_STUDY');
    assert.equal(boundaries.ownerSignOff, 'PENDING_HUMAN');
    assert.equal(boundaries.springLiveServer, 'NOT_RUN_SPRING_LIVE');
    assert.equal(boundaries.externalSandboxLinux, 'NOT_RUN_EXTERNAL_SANDBOX');
    assert.equal(boundaries.ciGithubActions, 'NOT_RUN_CI');
    assert.equal(boundaries.g6Certification, 'NOT_RUN_G6_CERTIFICATION');
    assert.equal(boundaries.screenReader, 'NOT_RUN_SCREEN_READER');
    assert.equal(boundaries.productionMongoUsed, false);
    assert.equal(boundaries.dockerUsed, false);
    assert.equal(boundaries.port8888Used, false);
    assert.equal(boundaries.goJudgeSandboxUsed, false);
    assert.equal(boundaries.nativePostgresMysqlWorkerUsed, false);
    assert.equal(boundaries.productionWorkingTreeTouched, false);
    assert.equal(boundaries.ruleVersionPersistedOnHoldAtHead, false);
    assert.equal(boundaries.sqlPillarLiveRun, 'NOT_RUN');
});
