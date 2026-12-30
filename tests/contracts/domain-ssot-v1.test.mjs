// Phase 0 SSOT contract verification:
// - BR-01..BR-18, 4-pillar decision tables (BIZ-05), contest state machine (BIZ-06), authoring/support RBAC (BIZ-07)
// - HTTP 409 / Retry-After error schema (RD-02)
// - Cross-stack golden vectors for contest, progression, leaderboard, validation (OVL2-02)
// - Image digest lock reconciliation for sql-sysdesign-live-phase52-audit.mjs (BUG-05 / OVL2-08)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

import {
    PINNED_MYSQL_DIGEST,
    PINNED_POSTGRES_DIGEST,
    readLockedDatabaseDigests,
} from '../../infra/release/sql-sysdesign-live-phase52-audit.mjs';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const progression = require('../../apps/api/src/domain/progression.cjs');

const root = resolve(import.meta.dirname, '../..');
const readText = (rel) => readFileSync(resolve(root, rel), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));

test('business-rules-v1 covers BR-01..BR-18, BIZ-05..BIZ-07, and policy invariants (6=A+DeepSeek OFF)', () => {
    const schema = readJson('packages/contracts/schema/domain-rules-v1.schema.json');
    const rules = readJson('packages/contracts/domain/business-rules-v1.json');

    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(rules.schemaVersion, 1);

    // Policy invariants
    assert.equal(rules.policyInvariants.tutorLlmDefaultEnabled, false);
    assert.equal(rules.policyInvariants.tutorLlmEnvVar, 'CODENAVI_TUTOR_LLM_ENABLED');
    assert.equal(rules.policyInvariants.tutorRuntimeFlagColumnDefault, false);
    assert.equal(rules.policyInvariants.trackedPngFilesAllowed, 0);
    assert.equal(rules.policyInvariants.rustCratesAllowed, 0);
    assert.equal(rules.policyInvariants.backendSsot, 'apps/server');

    // Exact BR-01..BR-18 coverage
    const expectedIds = Array.from({ length: 18 }, (_, i) => `BR-${String(i + 1).padStart(2, '0')}`);
    assert.deepEqual(rules.businessRules.map((r) => r.id), expectedIds);
    for (const rule of rules.businessRules) {
        assert.ok(['CONFIRMED', 'PROPOSED'].includes(rule.status), `${rule.id} valid status`);
        assert.ok(rule.testOracle.length >= 1, `${rule.id} has testOracle`);
    }

    // Actors
    assert.deepEqual(
        rules.actors.map((a) => a.id),
        ['GUEST', 'LEARNER', 'AUTHOR', 'REVIEWER', 'CONTEST_STAFF', 'ADMIN', 'WORKER'],
    );

    // BIZ-05: 4-pillar decision tables align with MODE_RUNTIMES
    assert.deepEqual(
        Object.keys(rules.decisionTables.fourPillars).sort(),
        ['algorithm', 'design_pattern', 'sql', 'system_design'],
    );
    for (const pillar of Object.values(rules.decisionTables.fourPillars)) {
        for (const mode of pillar.executionModes) {
            assert.deepEqual(pillar.runtimes, [...contracts.MODE_RUNTIMES[mode]], `${pillar.pillar}/${mode} runtime parity`);
        }
    }
    assert.ok(rules.decisionTables.tutorAsk.length >= 7);
    assert.ok(rules.decisionTables.draftSync.length >= 5);

    // BIZ-06: contest state machine
    assert.deepEqual(rules.contestStateMachine.states, ['upcoming', 'running', 'frozen', 'ended', 'archived']);
    assert.deepEqual(rules.contestStateMachine.penaltyVerdicts, ['WA', 'RE', 'TLE', 'MLE', 'OLE']);

    // BIZ-07: authoring & support RBAC parity with Kotlin source
    assert.equal(rules.authoringRbacMatrix.separationOfDuties.authorCannotSelfApprove, true);
    const authRepo = readText('apps/server/modules/authoring/src/main/kotlin/vn/codenavi/authoring/infrastructure/postgres/PostgresAuthoringRepository.kt');
    for (const st of ['draft', 'validated', 'approved', 'archived']) {
        assert.ok(rules.authoringRbacMatrix.statuses.includes(st), `authoring status ${st}`);
        assert.ok(authRepo.includes(`"${st}"`), `PostgresAuthoringRepository mentions ${st}`);
    }

    const ticketPolicy = readText('apps/server/modules/support/src/main/kotlin/vn/codenavi/support/domain/TicketStatusPolicy.kt');
    for (const [from, targets] of Object.entries(rules.supportRbacMatrix.allowedTransitions)) {
        const quotedTargets = targets.map((t) => `"${t}"`).join(', ');
        assert.ok(
            ticketPolicy.includes(`"${from}" to setOf(${quotedTargets})`),
            `TicketStatusPolicy.kt transition mismatch for ${from}`,
        );
    }
});

test('http-error-v1 schema defines RD-02 409 conflict snapshots and Retry-After semantics', () => {
    const schema = readJson('packages/contracts/schema/http-error-v1.schema.json');
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema['x-canonical-http-contract'].draftMaxBytes, 262144);
    assert.deepEqual(schema['x-canonical-http-contract'].retryAfterStatuses, [429, 503]);
    assert.deepEqual(
        schema['x-canonical-http-contract'].conflictBodyFields.draftConflict,
        ['serverVersion', 'serverCode', 'updatedAt', 'deleted'],
    );
    assert.deepEqual(schema.$defs.draftConflict409.required, ['error', 'serverVersion', 'updatedAt']);
    assert.deepEqual(schema.$defs.draftConflict409.properties.deleted, { type: 'boolean' });
    assert.deepEqual(schema.$defs.draftConflict409.properties.updatedAt, {
        oneOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
    });
    assert.equal(schema.$defs.rateLimited429.properties.retryAfterHeaderRequired.const, true);
    assert.equal(schema.$defs.payloadTooLarge413.properties.maxPayloadBytes.const, 262144);
    for (const code of ['DRAFT_CONFLICT', 'ERR_ATTEMPT_CANCELLED', 'ERR_ATTEMPT_STILL_ACTIVE']) {
        assert.ok(schema['x-canonical-http-contract'].canonicalStatusCodes['409'].includes(code));
    }
});

test('golden-vectors-v1 matches live JS and Kotlin domain rules for contest, progression, leaderboard, and validation', () => {
    const vectors = readJson('packages/contracts/domain/golden-vectors-v1.json');
    assert.equal(vectors.schemaVersion, 1);

    // Progression parity vs progression.cjs AND CampaignProgression.kt
    assert.deepEqual(progression.TITLE_RANKS, vectors.progression.titleRanks);
    assert.equal(progression.WORLD_UNLOCK_RATIO, vectors.progression.constants.worldUnlockRatio);
    assert.equal(progression.SOLUTION_TIER_STAR_CAP, vectors.progression.constants.solutionTierStarCap);
    for (const c of vectors.progression.effectiveStarsCases) {
        const tiers = c.solutionUnlocked ? [vectors.progression.constants.solutionTier] : [];
        assert.equal(progression.effectiveStarsFor({ rules: { solutionHintStarCap: c.cap } }, c.engineStars, tiers), c.expected);
    }
    for (const c of vectors.progression.rankProgressCases) {
        const rp = progression.rankProgressOf(c.totalStars);
        assert.equal(rp.rankId, c.expectedRankId);
        assert.equal(rp.nextRankId, c.expectedNextRankId);
        assert.equal(rp.starsToNextRank, c.expectedStarsToNext);
    }
    const ktProg = readText('apps/server/modules/game/src/main/kotlin/vn/codenavi/game/domain/CampaignProgression.kt');
    for (const rank of vectors.progression.titleRanks) {
        assert.ok(ktProg.includes(`TitleRank("${rank.id}", ${rank.minStars})`), `CampaignProgression.kt rank ${rank.id}`);
    }
    assert.ok(ktProg.includes(`WORLD_UNLOCK_RATIO = ${vectors.progression.constants.worldUnlockRatio}`));
    assert.ok(ktProg.includes(`SOLUTION_TIER_STAR_CAP = ${vectors.progression.constants.solutionTierStarCap}`));

    // Contest & leaderboard parity vs ContestStandingsProjection.kt
    const ktBoard = readText('apps/server/modules/leaderboard/src/main/kotlin/vn/codenavi/leaderboard/domain/ContestStandingsProjection.kt');
    const penaltySet = vectors.leaderboard.penaltyVerdicts.map((v) => `"${v}"`).join(', ');
    assert.ok(ktBoard.includes(`setOf(${penaltySet})`), 'PENALTY_VERDICTS match');
    assert.ok(ktBoard.includes(`BigDecimal("${vectors.leaderboard.defaultAcScore}")`), 'DEFAULT_AC_SCORE match');
    for (const c of vectors.contest.acmPenaltyCases) {
        const computed = c.elapsedMinutes + c.wrongPenaltyAttempts * c.penaltyMinutesPerWrong;
        assert.equal(computed, c.expectedPenaltyMinutes, c.id);
        assert.equal(computed * 60, c.expectedPenaltySec, c.id);
    }

    // Validation parity vs AuthService.kt & packages/contracts MODE_RUNTIMES
    const ktAuth = readText('apps/server/modules/identity/src/main/kotlin/vn/codenavi/identity/service/AuthService.kt');
    assert.ok(ktAuth.includes(`MAX_FAILED_LOGIN_ATTEMPTS = ${vectors.validation.authLimits.maxFailedLoginAttempts}`));
    assert.ok(ktAuth.includes(`MAX_PASSWORD_CHARS = ${vectors.validation.authLimits.maxPasswordChars}`));
    assert.ok(ktAuth.includes(`MAX_PASSWORD_BYTES = ${vectors.validation.authLimits.maxPasswordBytes}`));
    assert.ok(ktAuth.includes(`Regex("${vectors.validation.authLimits.usernamePattern}")`));
    const usernameRe = new RegExp(vectors.validation.authLimits.usernamePattern);
    for (const c of vectors.validation.usernameCases) {
        const normalized = c.input.trim().toLowerCase();
        assert.equal(usernameRe.test(normalized), c.valid, `username case ${c.input}`);
        if (c.valid) assert.equal(normalized, c.normalized);
    }
    assert.deepEqual(vectors.validation.submissionLimits.modeRuntimes, contracts.MODE_RUNTIMES);
});

test('sql-sysdesign-live-phase52-audit digests dynamically match infra/docker/images.lock.json (BUG-05 / OVL2-08)', () => {
    const lock = readJson('infra/docker/images.lock.json');
    const expectedPg = lock.images.CODENAVI_POSTGRES_IMAGE.split('@')[1];
    const expectedMy = lock.images.CODENAVI_MYSQL_IMAGE.split('@')[1];
    assert.match(expectedPg, /^sha256:[a-f0-9]{64}$/);
    assert.match(expectedMy, /^sha256:[a-f0-9]{64}$/);
    assert.equal(PINNED_POSTGRES_DIGEST, expectedPg);
    assert.equal(PINNED_MYSQL_DIGEST, expectedMy);
    assert.deepEqual(readLockedDatabaseDigests(root), {
        postgresql: expectedPg,
        mysql: expectedMy,
    });
});
