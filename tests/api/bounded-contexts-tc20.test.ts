/**
 * Phase 20 / TC-20 — Bounded contexts, domain dictionary ownership, and the
 * Run-vs-Submit achievement boundary plus publish-between-submits pinning.
 *
 * Evidence runs against real HTTP routes and the real in-process System Design
 * executor (`sysdesign_sim`, registered by `judgeRoster: true`) on an isolated
 * `MemoryStore` per test (`port: 0`). No external sandbox, Docker or Mongo is
 * needed to obtain a real `AC` verdict on problem 41 (`01-viral-blog-launch`).
 * Every app instance is closed in `finally` so no timer/socket orphan remains.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { buildUser, type AuthUser } from '../../apps/api/src/domain/constants.ts';
import { SubmissionRepository } from '../../apps/api/src/contexts/submission/repository/submission-repository.ts';
import domain, {
    contest as contestDomain,
    leaderboard as leaderboardDomain,
    progression,
} from '../../apps/api/src/domain/bridge.ts';
import { computeEngagement } from '../../apps/web/src/domain/engagement.mjs';
import { DATA_OWNERSHIP } from '../../infra/scripts/gates/boundaries.mjs';

const API = '/codenavi/api/v1';
const DOMAIN_ID = 'tc20';
const SD_PROBLEM_URL = new URL('../../content/problems/system-design/01-viral-blog-launch/problem.json', import.meta.url);
const CAMPAIGN_URL = new URL('../../content/game/campaign.json', import.meta.url);
const DICTIONARY_DOC_URL = new URL('../../docs/domain-dictionary-contexts.md', import.meta.url);
const PROBLEM_ID = 41; // campaign.json levelId '41' has Number(levelId) === 41 === problemId

const AUTHOR_HEADERS = { 'x-test-role': 'author', 'x-test-uid': '501' };
const LEARNER_HEADERS = { 'x-test-role': 'learner', 'x-test-uid': '701' };
const LEARNER_USER = buildUser(701, 'Learner 701', 'learner');

const computeEngagementChecked = computeEngagement as unknown as (input: {
    submissions?: any[];
    leaderboardItems?: any[];
    uid?: number | null;
    easyProblems?: any[];
}) => {
    solved: number;
    acceptedCount: number;
    totalStars: number;
    xp: number;
    badges: Array<{ id: string; earned: boolean }>;
};

const NODE_CONTEXTS = Object.freeze([
    'identity',
    'audit',
    'catalog',
    'authoring',
    'submission',
    'judging',
    'game',
    'contest',
    'leaderboard',
]);

const REQUIRED_TERMS = Object.freeze([
    'domain',
    'level',
    'problem',
    'revision',
    'publication',
    'submission',
    'attempt',
    'job',
    'hint',
    'profile',
]);

interface OwnershipRow {
    fieldGroup: string;
    collection: string;
    writerContext: string;
    readerContexts: string[];
    fields: string[];
    terms: string[];
}

function identityFor(req: any): AuthUser | null {
    const role = String(req.headers['x-test-role'] || '');
    const uid = Number(req.headers['x-test-uid'] || '');
    if (!role || !Number.isSafeInteger(uid) || uid < 1) return null;
    if (role === 'author') return buildUser(uid, 'Author 501', 'author');
    if (role === 'admin') return buildUser(uid, 'Admin 900', 'admin');
    if (role === 'learner') return buildUser(uid, 'Learner 701', 'learner');
    return null;
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
        const requestHeaders: Record<string, string> = { ...headers };
        if (this.cookie) requestHeaders.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers: requestHeaders, body: payload });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {
            // Non-JSON response: caller assertion reports status/text.
        }
        return { status: res.status, headers: res.headers, json, text };
    }

    async session(headers: Record<string, string>) {
        const res = await this.req('GET', `${API}/session`, undefined, headers);
        assert.equal(res.status, 200, `session bootstrap failed: ${res.text}`);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function loadBaseSdManifest(): any {
    return JSON.parse(readFileSync(SD_PROBLEM_URL, 'utf8'));
}

function loadCampaign(): any {
    return JSON.parse(readFileSync(CAMPAIGN_URL, 'utf8'));
}

async function createHarness() {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN_ID,
        devLocal: false,
        port: 0,
        worker: true,
        seedProblems: false,
        judgeRoster: true,
        sessionSecret: 's'.repeat(32),
        authenticate: identityFor,
    });
    const info = await app.start();

    // Real roster must provide the in-process system-design executor for real AC verdicts.
    const sdCap = (app.service.capabilities as Map<string, any>).get('system_design:sysdesign_sim');
    assert.ok(sdCap && sdCap.verified && sdCap.cancellationSafe, 'real sysdesign_sim executor is registered');

    // Fixture seed: put docId=40 placeholder so the real POST /authoring/problems assigns docId=41,
    // matching campaign levelId '41' in content/game/campaign.json.
    await store.collection('problems').insertOne({
        domainId: DOMAIN_ID,
        docId: 40,
        title: 'fixture gap placeholder (hidden, no records)',
        hidden: true,
        owner: 1,
        codenavi: { managed: true },
        createdAt: new Date(),
    });

    const author = new ClientJar(info.origin);
    const learner = new ClientJar(info.origin);
    await author.session(AUTHOR_HEADERS);
    await learner.session(LEARNER_HEADERS);

    return { store, app, author, learner };
}

async function createPublishRevision(
    author: ClientJar,
    pid: number | null,
    manifest: any,
    existingPid?: number,
): Promise<{ problemId: number; revisionId: string }> {
    const createRes = pid === null
        ? await author.req('POST', `${API}/authoring/problems`, { manifest }, AUTHOR_HEADERS)
        : await author.req('POST', `${API}/authoring/problems/${existingPid ?? pid}/revisions`, { manifest }, AUTHOR_HEADERS);
    assert.equal(createRes.status, 201, `create draft failed: ${createRes.text}`);
    const problemId = (pid === null ? createRes.json.problemId : existingPid ?? pid) as number;
    const revisionId = createRes.json.revisionId as string;
    const validateRes = await author.req(
        'POST',
        `${API}/authoring/problems/${problemId}/revisions/${revisionId}/validate`,
        {},
        AUTHOR_HEADERS,
    );
    assert.equal(validateRes.status, 200, `validate failed: ${validateRes.text}`);
    assert.equal(validateRes.json.status, 'validated');
    const publishRes = await author.req(
        'POST',
        `${API}/authoring/problems/${problemId}/revisions/${revisionId}/publish`,
        {},
        AUTHOR_HEADERS,
    );
    assert.equal(publishRes.status, 200, `publish failed: ${publishRes.text}`);
    assert.equal(publishRes.json.status, 'published');
    return { problemId, revisionId };
}

async function pollFinished(jar: ClientJar, recordId: string, label: string) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const res = await jar.req('GET', `${API}/submissions/${recordId}`, undefined, LEARNER_HEADERS);
        assert.equal(res.status, 200, `${label} poll failed: ${res.text}`);
        if (res.json.lifecycle === 'finished' || res.json.lifecycle === 'canceled') return res.json;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(`Timed out waiting for ${label} (${recordId}) to finish`);
}

function activeContestFixture() {
    const now = Date.now();
    return {
        _id: 'tc20-contest-1',
        problemIds: [PROBLEM_ID],
        startAt: new Date(now - 60 * 60_000),
        endAt: new Date(now + 60 * 60_000),
        freezeAt: null,
        penaltyMinutes: 20,
    };
}

/**
 * Pure validator for the field-ownership manifest. Returns human-readable
 * violation strings so both the positive manifest check and negative controls
 * (planted double-writer cases) exercise the exact same checks.
 */
export function validateOwnershipManifest(rows: unknown): string[] {
    const errors: string[] = [];
    if (!Array.isArray(rows) || rows.length === 0) return ['manifest must be a non-empty array'];
    const validContext = new Set<string>(NODE_CONTEXTS);
    const declaredOwners = new Map<string, string>(
        (DATA_OWNERSHIP as Array<{ collection: string; owner: string }>).map((entry) => [entry.collection, entry.owner]),
    );

    const seenFieldGroups = new Set<string>();
    const seenCollectionFieldGroups = new Set<string>();
    const seenCollectionFields = new Map<string, string>();
    const writersByCollection = new Map<string, Set<string>>();
    const coveredTerms = new Set<string>();
    const coveredCollections = new Set<string>();

    for (const raw of rows as OwnershipRow[]) {
        const label = raw && typeof raw.fieldGroup === 'string' ? raw.fieldGroup : '<missing-fieldGroup>';
        if (!raw || typeof raw !== 'object') {
            errors.push('row is not an object');
            continue;
        }
        if (typeof raw.fieldGroup !== 'string' || raw.fieldGroup.length === 0) {
            errors.push('row has empty/non-string fieldGroup');
        }
        if (typeof raw.collection !== 'string' || raw.collection.length === 0) {
            errors.push(`${label}: empty/non-string collection`);
        }
        if (
            typeof raw.writerContext !== 'string'
            || raw.writerContext.length === 0
            || !validContext.has(raw.writerContext)
        ) {
            errors.push(`${label}: writerContext must be one single valid context name (got ${JSON.stringify(raw.writerContext)})`);
        }
        if (!Array.isArray(raw.readerContexts) || raw.readerContexts.length === 0) {
            errors.push(`${label}: readerContexts must be a non-empty list`);
        } else {
            for (const reader of raw.readerContexts) {
                if (typeof reader !== 'string' || !validContext.has(reader)) {
                    errors.push(`${label}: invalid readerContext ${JSON.stringify(reader)}`);
                }
            }
        }
        if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
            errors.push(`${label}: fields must be a non-empty list`);
        }
        if (!Array.isArray(raw.terms) || raw.terms.length === 0) {
            errors.push(`${label}: terms must be a non-empty list`);
        }

        const compositeKey = `${raw.collection}.${raw.fieldGroup}`;
        if (seenFieldGroups.has(raw.fieldGroup)) errors.push(`duplicate fieldGroup: ${raw.fieldGroup}`);
        if (seenCollectionFieldGroups.has(compositeKey)) errors.push(`duplicate collection.fieldGroup: ${compositeKey}`);
        seenFieldGroups.add(raw.fieldGroup);
        seenCollectionFieldGroups.add(compositeKey);

        if (typeof raw.collection === 'string' && raw.collection.length > 0) {
            coveredCollections.add(raw.collection);
            if (!writersByCollection.has(raw.collection)) writersByCollection.set(raw.collection, new Set());
            if (typeof raw.writerContext === 'string') writersByCollection.get(raw.collection)!.add(raw.writerContext);

            const declaredOwner = declaredOwners.get(raw.collection);
            if (!declaredOwner) {
                errors.push(`${label}: collection ${raw.collection} is not in DATA_OWNERSHIP`);
            } else if (raw.writerContext !== declaredOwner) {
                errors.push(`${label}: writerContext ${raw.writerContext} disagrees with DATA_OWNERSHIP owner ${declaredOwner}`);
            }

            if (Array.isArray(raw.fields)) {
                for (const field of raw.fields) {
                    const fieldKey = `${raw.collection}::${field}`;
                    const previousOwnerGroup = seenCollectionFields.get(fieldKey);
                    if (previousOwnerGroup) {
                        errors.push(`${fieldKey} is declared owned by both ${previousOwnerGroup} and ${label}`);
                    } else {
                        seenCollectionFields.set(fieldKey, label);
                    }
                }
            }
        }

        if (Array.isArray(raw.terms)) for (const term of raw.terms) coveredTerms.add(String(term));
    }

    for (const [collection, writers] of writersByCollection) {
        if (writers.size !== 1) {
            errors.push(`collection ${collection} has ${writers.size} distinct writerContext values: ${[...writers].join(', ')}`);
        }
    }
    for (const collection of declaredOwners.keys()) {
        if (!coveredCollections.has(collection)) errors.push(`DATA_OWNERSHIP collection ${collection} missing from manifest`);
    }
    for (const term of REQUIRED_TERMS) {
        if (!coveredTerms.has(term)) errors.push(`required dictionary term not covered by manifest: ${term}`);
    }
    return errors;
}

function extractOwnershipManifestFromDoc(markdown: string): OwnershipRow[] {
    const blocks = [...markdown.matchAll(/```json\s*\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
    const found = blocks.find((b) => b && Array.isArray(b.fieldOwnership));
    assert.ok(found, 'docs/domain-dictionary-contexts.md must contain one ```json block with fieldOwnership');
    return found.fieldOwnership as OwnershipRow[];
}

test('TC-20: Run AC on the same draft/source/idempotencyKey never enters scores/stars while Submit AC counts exactly once', async () => {
    const { store, app, author, learner } = await createHarness();
    try {
        const baseManifest = loadBaseSdManifest();
        const source = String(baseManifest.referenceSolutions.sysdesign_sim);
        const { problemId, revisionId } = await createPublishRevision(author, null, baseManifest);
        assert.equal(problemId, PROBLEM_ID);

        const subRepo = new SubmissionRepository(store);
        const contestFixture = activeContestFixture();
        const registrations = [{ uid: 701, displayName: 'Learner 701', joinedAt: new Date(Date.now() - 120_000) }];

        // 1. Run AC on exact reference topology.
        const runRes = await learner.req('POST', `${API}/runs`, {
            problemId,
            revisionId,
            runtimeId: 'sysdesign_sim',
            source,
            idempotencyKey: 'tc20-shared-key-0001',
        }, LEARNER_HEADERS);
        assert.equal(runRes.status, 202, `Run admission failed: ${runRes.text}`);
        assert.equal(runRes.json.purpose, 'run');
        assert.equal(runRes.json.runKind, 'samples');
        const runId = String(runRes.json.recordId);
        const runDto = await pollFinished(learner, runId, 'Run');
        assert.equal(runDto.verdict, 'AC', 'the real simulator gives AC on the reference topology for a Run');
        assert.equal(runDto.purpose, 'run');
        assert.equal(Object.hasOwn(runDto, 'stars'), false, 'publicRecord never emits stars for purpose=run');

        const runRow = await store.collection('records').findOne({ _id: new ObjectId(runId) }) as any;
        assert.ok(runRow, 'Run record persisted');
        assert.equal(runRow.score, 0, 'Run AC native score is 0 (ADR 0004 / submission-record-store)');
        assert.equal(runRow.codenavi.stars, undefined, 'Run AC never writes codenavi.stars');
        assert.equal(runRow.codenavi.purpose, 'run');
        assert.equal(runRow.codenavi.systemDesignPreview?.stars, 3, 'raw engine star lives only inside preview, not top-level stars');

        // Every authoritative read port and projection is still zero after Run AC alone.
        assert.deepEqual(await subRepo.finishedSubmitRecords(DOMAIN_ID), []);
        assert.deepEqual(await subRepo.acceptedStarRows(DOMAIN_ID, 701, PROBLEM_ID), []);
        assert.equal(await subRepo.hasSolvedSubmission(DOMAIN_ID, 701, PROBLEM_ID), null);
        assert.equal(await subRepo.hasSubmission(DOMAIN_ID, 701, PROBLEM_ID), null);
        assert.deepEqual(await subRepo.scoreboardRecords(DOMAIN_ID, contestFixture), []);
        assert.deepEqual(await subRepo.finishedCampaignRecords(DOMAIN_ID, 701, ['system_design']), []);
        assert.deepEqual(
            await subRepo.weeklyCampaignRecords(DOMAIN_ID, ['system_design'], [PROBLEM_ID], contestFixture.startAt, contestFixture.endAt),
            [],
        );

        const boardAfterRun = await app.service.leaderboard(DOMAIN_ID, 50);
        assert.equal(boardAfterRun.items.length, 0, 'Run AC does not create a leaderboard row');
        assert.equal(boardAfterRun.projection.authoritativeRecords, 0);
        assert.equal(await app.service.progress(DOMAIN_ID, 701, PROBLEM_ID), 'unattempted');
        assert.equal(await app.service.bestStars(DOMAIN_ID, 701, PROBLEM_ID), 0);

        const detailAfterRun = await learner.req('GET', `${API}/problems/${PROBLEM_ID}`, undefined, LEARNER_HEADERS);
        assert.equal(detailAfterRun.status, 200, detailAfterRun.text);
        assert.equal(detailAfterRun.json.progress, 'unattempted', 'Run AC leaves catalog detail progress unattempted');
        assert.equal(detailAfterRun.json.bestStars, 0);

        const listAfterRun = await learner.req('GET', `${API}/problems?pageSize=100`, undefined, LEARNER_HEADERS);
        assert.equal(listAfterRun.status, 200);
        const listItemAfterRun = listAfterRun.json.items.find((item: any) => item.problemId === PROBLEM_ID);
        assert.ok(listItemAfterRun);
        assert.equal(listItemAfterRun.progress, 'unattempted', 'catalogQuery aggregation also filters purpose=submit');
        assert.equal(listItemAfterRun.bestStars, 0);

        const gameProfileAfterRun = await app.service.gameProfile(DOMAIN_ID, LEARNER_USER);
        assert.equal(gameProfileAfterRun.totalStars, 0);
        assert.equal(gameProfileAfterRun.rank, 'bronze');
        const gameMapAfterRun = await app.service.gameMap(DOMAIN_ID, LEARNER_USER);
        const level41AfterRun = gameMapAfterRun.levels.find((level: any) => level.levelId === String(PROBLEM_ID));
        assert.ok(level41AfterRun, 'campaign map contains level 41');
        assert.equal(level41AfterRun.engineStars, 0);
        assert.equal(level41AfterRun.stars, 0);
        const weeklyAfterRun = await app.service.gameWeekly(DOMAIN_ID, LEARNER_USER);
        assert.equal(weeklyAfterRun.viewer, null);
        assert.equal(weeklyAfterRun.entries.length, 0);

        // Web engagement mirror (Wave 5 fix: r.purpose === 'submit' && r.verdict === 'AC').
        const engagementRunOnly = computeEngagementChecked({
            submissions: [runDto],
            leaderboardItems: boardAfterRun.items,
            uid: 701,
            easyProblems: [],
        });
        assert.equal(engagementRunOnly.acceptedCount, 0);
        assert.equal(engagementRunOnly.solved, 0);
        assert.equal(engagementRunOnly.totalStars, 0);
        assert.equal(engagementRunOnly.xp, 0);
        assert.equal(engagementRunOnly.badges.find((b: any) => b.id === 'first-ac')?.earned, false);

        // Contest domain defense-in-depth: even if raw Run AC rows were fed directly, scoreboard skips them.
        const scoreboardRunOnly = contestDomain.computeScoreboard(contestFixture, registrations, [runRow], new Date(), false);
        assert.equal(scoreboardRunOnly.rows.length, 1);
        assert.equal(scoreboardRunOnly.rows[0].solved, 0);
        assert.equal(scoreboardRunOnly.rows[0].attempts, 0);

        // Negative control documenting the real boundary: leaderboard.cjs trusts its caller's query
        // (leaderboard.cjs:3-7). Feeding raw Run AC directly into computeLeaderboard DOES count it,
        // which is why SubmissionRepository.finishedSubmitRecords is the mandatory single gate.
        const unfilteredControl = leaderboardDomain.computeLeaderboard([runRow], [{ uid: 701, displayName: 'Learner 701' }]);
        assert.equal(unfilteredControl.rows[0]?.solved, 1, 'negative control: computeLeaderboard alone relies on caller filtering');
        assert.equal(
            leaderboardDomain.computeLeaderboard(await subRepo.finishedSubmitRecords(DOMAIN_ID), []).rows.length,
            0,
            'real path through finishedSubmitRecords produces an empty board',
        );

        // 2. Submit on the EXACT same source/revision AND even the same idempotencyKey string.
        const submitRes = await learner.req('POST', `${API}/submissions`, {
            problemId,
            revisionId,
            runtimeId: 'sysdesign_sim',
            source,
            idempotencyKey: 'tc20-shared-key-0001',
        }, LEARNER_HEADERS);
        assert.equal(submitRes.status, 202, `Submit admission failed: ${submitRes.text}`);
        assert.equal(submitRes.json.purpose, 'submit');
        const submitId = String(submitRes.json.recordId);
        assert.notEqual(submitId, runId, 'same idempotencyKey with different purpose yields two distinct records');

        const subDto = await pollFinished(learner, submitId, 'Submit');
        assert.equal(subDto.verdict, 'AC');
        assert.equal(subDto.purpose, 'submit');
        assert.equal(subDto.stars, 3, 'Submit AC emits stars on publicRecord');

        const subRow = await store.collection('records').findOne({ _id: new ObjectId(submitId) }) as any;
        assert.equal(subRow.score, 100, 'Submit AC native score is 100');
        assert.equal(subRow.codenavi.stars, 3);
        assert.equal(+runRow.codenavi.createdAt < +subRow.codenavi.createdAt, true, 'Run was created before Submit');
        assert.equal(runRow.codenavi.revisionId, subRow.codenavi.revisionId, 'both pinned to the same draft revision');
        assert.equal(runRow.code, subRow.code, 'both ran the exact same source');

        // Idempotency ledger holds two independent rows sharing keyHash but separated by purpose.
        const operations = await store.collection('codenavi.operations').find({}).toArray() as any[];
        assert.equal(operations.length, 2);
        assert.equal(new Set(operations.map((op) => op.keyHash)).size, 2, 'keyHash incorporates purpose so same client key maps to two keyHashes');
        assert.deepEqual(new Set(operations.map((op) => op.purpose)), new Set(['run', 'submit']));
        assert.equal(new Set(operations.map((op) => String(op.recordId))).size, 2);

        // Read ports return only the submit row (never the Run row).
        const finishedSubmits = await subRepo.finishedSubmitRecords(DOMAIN_ID) as any[];
        assert.equal(finishedSubmits.length, 1);
        assert.equal(finishedSubmits[0].uid, 701);
        assert.equal(finishedSubmits[0].pid, PROBLEM_ID);
        assert.equal(finishedSubmits[0].codenavi.verdict, 'AC');
        if (finishedSubmits[0]._id !== undefined) {
            assert.equal(String(finishedSubmits[0]._id), submitId, 'the returned record is the Submit, not the Run');
        }
        const starRows = await subRepo.acceptedStarRows(DOMAIN_ID, 701, PROBLEM_ID) as any[];
        assert.equal(starRows.length, 1);
        assert.equal(starRows[0].codenavi.stars, 3);
        assert.ok(await subRepo.hasSolvedSubmission(DOMAIN_ID, 701, PROBLEM_ID));
        assert.ok(await subRepo.hasSubmission(DOMAIN_ID, 701, PROBLEM_ID));

        const contestScoped = await subRepo.scoreboardRecords(DOMAIN_ID, contestFixture);
        assert.equal(contestScoped.length, 1, 'contest scoreboard source excludes the Run row');

        // Projections reflect Submit AC exactly once (Run does not inflate submissions or accepted).
        const boardAfterSubmit = await app.service.leaderboard(DOMAIN_ID, 50);
        assert.equal(boardAfterSubmit.total, 1);
        assert.equal(boardAfterSubmit.items.length, 1);
        assert.deepEqual(
            {
                uid: boardAfterSubmit.items[0].uid,
                solved: boardAfterSubmit.items[0].solved,
                submissions: boardAfterSubmit.items[0].submissions,
                accepted: boardAfterSubmit.items[0].accepted,
            },
            { uid: 701, solved: 1, submissions: 1, accepted: 1 },
        );
        assert.equal(boardAfterSubmit.projection.authoritativeRecords, 1, '2 records exist in store but only 1 is an authoritative submit');

        assert.equal(await app.service.progress(DOMAIN_ID, 701, PROBLEM_ID), 'solved');
        assert.equal(await app.service.bestStars(DOMAIN_ID, 701, PROBLEM_ID), 3);

        const detailAfterSubmit = await learner.req('GET', `${API}/problems/${PROBLEM_ID}`, undefined, LEARNER_HEADERS);
        assert.equal(detailAfterSubmit.json.progress, 'solved');
        assert.equal(detailAfterSubmit.json.bestStars, 3);
        const listAfterSubmit = await learner.req('GET', `${API}/problems?pageSize=100`, undefined, LEARNER_HEADERS);
        const listItemAfterSubmit = listAfterSubmit.json.items.find((item: any) => item.problemId === PROBLEM_ID);
        assert.equal(listItemAfterSubmit.progress, 'solved');
        assert.equal(listItemAfterSubmit.bestStars, 3);

        const gameProfileAfterSubmit = await app.service.gameProfile(DOMAIN_ID, LEARNER_USER);
        assert.equal(gameProfileAfterSubmit.totalStars, 3);
        const gameMapAfterSubmit = await app.service.gameMap(DOMAIN_ID, LEARNER_USER);
        const level41AfterSubmit = gameMapAfterSubmit.levels.find((level: any) => level.levelId === String(PROBLEM_ID));
        assert.ok(level41AfterSubmit, 'campaign map contains level 41');
        assert.equal(level41AfterSubmit.engineStars, 3);
        assert.equal(level41AfterSubmit.stars, 3);

        const campaign = loadCampaign();
        const level41Meta = campaign.levels.find((level: any) => Number(level.levelId) === PROBLEM_ID);
        const expectedWeeklyPoints = 3 * 1 + (level41Meta.isBoss ? 2 : 0);
        const weeklyAfterSubmit = await app.service.gameWeekly(DOMAIN_ID, LEARNER_USER);
        assert.ok(weeklyAfterSubmit.viewer, 'learner appears on weekly board from Submit AC');
        assert.equal(weeklyAfterSubmit.viewer.points, expectedWeeklyPoints, 'weekly board ignores Run AC');

        const engagementBoth = computeEngagementChecked({
            submissions: [runDto, subDto],
            leaderboardItems: boardAfterSubmit.items,
            uid: 701,
            easyProblems: [],
        });
        assert.equal(engagementBoth.acceptedCount, 1, 'Run AC is not counted as an AC by web engagement');
        assert.equal(engagementBoth.solved, 1);
        assert.equal(engagementBoth.totalStars, 3, 'Run AC does not farm extra stars');
        assert.equal(engagementBoth.xp, 1 * 100 + 3 * 50);
        assert.equal(engagementBoth.badges.find((b: any) => b.id === 'first-ac')?.earned, true);
        assert.equal(engagementBoth.badges.find((b: any) => b.id === 'sysdesign-3star')?.earned, true);

        const scoreboardBoth = contestDomain.computeScoreboard(contestFixture, registrations, [runRow, subRow], new Date(), false);
        assert.equal(scoreboardBoth.rows[0].solved, 1);
        assert.equal(scoreboardBoth.rows[0].attempts, 1);
        assert.equal(
            +scoreboardBoth.rows[0].lastAcceptedAt,
            +subRow.codenavi.createdAt,
            'contest lastAcceptedAt comes from Submit, not the earlier Run AC',
        );

        // Profile cache touch document stores displayName only, never achievement counters.
        const profileDoc = await store.collection('codenavi.user.profiles').findOne({ domainId: DOMAIN_ID, uid: 701 }) as any;
        assert.ok(profileDoc, 'profile touch cache row was created by session touch');
        assert.equal(profileDoc.displayName, 'Learner 701');
        for (const forbidden of ['stars', 'solved', 'accepted', 'score']) {
            assert.equal(Object.hasOwn(profileDoc, forbidden), false, `profile cache must not own counter ${forbidden}`);
        }

        // Solution hint cap is a projection rule, never a rewrite of engineStars (ADR 0010).
        assert.equal(progression.effectiveStarsFor(campaign, subRow.codenavi.stars, ['solution']), 1);
        assert.equal(progression.effectiveStarsFor(campaign, subRow.codenavi.stars, ['nudge', 'diagram']), 3);
        const rereadSubRow = await store.collection('records').findOne({ _id: new ObjectId(submitId) }) as any;
        assert.equal(rereadSubRow.codenavi.stars, 3, 'engine stars on record are unchanged by cap computation');
        assert.equal(domain.publicRecord(runRow, false).purpose, 'run');
    } finally {
        await app.close();
    }
});

test('TC-20: a publish sandwiched between two submits pins record A to v1 and record B to v2 with resolvable snapshots', async () => {
    const { store, app, author, learner } = await createHarness();
    try {
        const base = loadBaseSdManifest();
        const v1Marker = 'TC20_STATEMENT_V1_MARKER';
        const v2Marker = 'TC20_STATEMENT_V2_MARKER';
        const manifestV1 = {
            ...base,
            title: 'Viral Tech Blog Launch [TC20-v1]',
            statement: { ...base.statement, vi: `${v1Marker} ${base.statement.vi}` },
        };
        const v1 = await createPublishRevision(author, null, manifestV1);
        assert.equal(v1.problemId, PROBLEM_ID);
        const rev1Doc = await app.service.revision(DOMAIN_ID, PROBLEM_ID, v1.revisionId);
        const digestV1 = rev1Doc.digest;
        assert.equal(domain.digest(rev1Doc.manifest), digestV1);

        const viewAfterV1 = await learner.req('GET', `${API}/problems/${PROBLEM_ID}`, undefined, LEARNER_HEADERS);
        assert.equal(viewAfterV1.status, 200, viewAfterV1.text);
        assert.equal(viewAfterV1.json.revisionId, v1.revisionId);
        assert.ok(String(viewAfterV1.json.statement.vi).includes(v1Marker));

        // Submit A on v1, before the second publish.
        const submitA = await learner.req('POST', `${API}/submissions`, {
            problemId: PROBLEM_ID,
            revisionId: v1.revisionId,
            runtimeId: 'sysdesign_sim',
            source: String(base.referenceSolutions.sysdesign_sim),
            idempotencyKey: 'tc20-pub-between-a-001',
        }, LEARNER_HEADERS);
        assert.equal(submitA.status, 202, submitA.text);
        const recordIdA = String(submitA.json.recordId);
        const dtoA = await pollFinished(learner, recordIdA, 'Submit A on v1');
        assert.equal(dtoA.verdict, 'AC');
        assert.equal(dtoA.revisionId, v1.revisionId);

        // Publish v2 between Submit A and Submit B.
        const manifestV2 = {
            ...base,
            title: 'Viral Tech Blog Launch [TC20-v2]',
            statement: { ...base.statement, vi: `${v2Marker} ${base.statement.vi}` },
        };
        const draftV2 = await author.req(
            'POST',
            `${API}/authoring/problems/${PROBLEM_ID}/revisions`,
            { manifest: manifestV2 },
            AUTHOR_HEADERS,
        );
        assert.equal(draftV2.status, 201, draftV2.text);
        const v2RevisionId = String(draftV2.json.revisionId);
        assert.notEqual(v2RevisionId, v1.revisionId);

        const valV2 = await author.req(
            'POST',
            `${API}/authoring/problems/${PROBLEM_ID}/revisions/${v2RevisionId}/validate`,
            {},
            AUTHOR_HEADERS,
        );
        assert.equal(valV2.status, 200, valV2.text);
        const pubV2 = await author.req(
            'POST',
            `${API}/authoring/problems/${PROBLEM_ID}/revisions/${v2RevisionId}/publish`,
            {},
            AUTHOR_HEADERS,
        );
        assert.equal(pubV2.status, 200, pubV2.text);

        const rev2Doc = await app.service.revision(DOMAIN_ID, PROBLEM_ID, v2RevisionId);
        const digestV2 = rev2Doc.digest;
        assert.notEqual(digestV1, digestV2);

        // Public statement read now reflects v2; v1 still keeps historical 'published' status on its own row.
        const viewAfterV2 = await learner.req('GET', `${API}/problems/${PROBLEM_ID}`, undefined, LEARNER_HEADERS);
        assert.equal(viewAfterV2.status, 200);
        assert.equal(viewAfterV2.json.revisionId, v2RevisionId);
        assert.ok(String(viewAfterV2.json.statement.vi).includes(v2Marker));
        assert.equal(String(viewAfterV2.json.statement.vi).includes(v1Marker), false);
        const rev1AfterPublish = await app.service.revision(DOMAIN_ID, PROBLEM_ID, v1.revisionId);
        assert.equal(rev1AfterPublish.status, 'published', 'superseded revision keeps its published status for history');

        // A client still holding v1 after publish v2 is refused with REVISION_CHANGED and creates no record.
        const staleSubmit = await learner.req('POST', `${API}/submissions`, {
            problemId: PROBLEM_ID,
            revisionId: v1.revisionId,
            runtimeId: 'sysdesign_sim',
            source: String(base.referenceSolutions.sysdesign_sim),
            idempotencyKey: 'tc20-pub-stale-v1-001',
        }, LEARNER_HEADERS);
        assert.equal(staleSubmit.status, 409, `stale revision submit should be 409: ${staleSubmit.text}`);
        assert.equal(staleSubmit.json?.error?.code, 'REVISION_CHANGED');
        assert.equal((await store.collection('records').find({}).toArray()).length, 1, 'rejected stale submit created no record');

        // Submit B on the newly published active revision v2.
        const submitB = await learner.req('POST', `${API}/submissions`, {
            problemId: PROBLEM_ID,
            revisionId: v2RevisionId,
            runtimeId: 'sysdesign_sim',
            source: String(base.referenceSolutions.sysdesign_sim),
            idempotencyKey: 'tc20-pub-between-b-001',
        }, LEARNER_HEADERS);
        assert.equal(submitB.status, 202, submitB.text);
        const recordIdB = String(submitB.json.recordId);
        assert.notEqual(recordIdB, recordIdA);
        const dtoB = await pollFinished(learner, recordIdB, 'Submit B on v2');
        assert.equal(dtoB.verdict, 'AC');

        // Historical records stay pinned to their own revisionId and revisionDigest.
        const storedA = await store.collection('records').findOne({ _id: new ObjectId(recordIdA) }) as any;
        const storedB = await store.collection('records').findOne({ _id: new ObjectId(recordIdB) }) as any;
        assert.equal(storedA.codenavi.revisionId, v1.revisionId);
        assert.equal(storedA.codenavi.revisionDigest, digestV1);
        assert.equal(storedB.codenavi.revisionId, v2RevisionId);
        assert.equal(storedB.codenavi.revisionDigest, digestV2);

        const rereadA = await learner.req('GET', `${API}/submissions/${recordIdA}`, undefined, LEARNER_HEADERS);
        assert.equal(rereadA.status, 200);
        assert.equal(rereadA.json.revisionId, v1.revisionId);
        assert.equal(rereadA.json.verdict, 'AC');
        const rereadB = await learner.req('GET', `${API}/submissions/${recordIdB}`, undefined, LEARNER_HEADERS);
        assert.equal(rereadB.json.revisionId, v2RevisionId);
        assert.equal(rereadB.json.verdict, 'AC');

        // Historical record resolves its pinned revision snapshot, NOT the active published revision.
        const pinnedSnapshotA = await app.service.revision(DOMAIN_ID, PROBLEM_ID, storedA.codenavi.revisionId);
        assert.equal(pinnedSnapshotA._id, v1.revisionId);
        assert.equal(pinnedSnapshotA.digest, storedA.codenavi.revisionDigest);
        assert.ok(String(pinnedSnapshotA.manifest.statement.vi).includes(v1Marker));
        assert.equal(String(pinnedSnapshotA.manifest.statement.vi).includes(v2Marker), false);

        const pinnedSnapshotB = await app.service.revision(DOMAIN_ID, PROBLEM_ID, storedB.codenavi.revisionId);
        assert.equal(pinnedSnapshotB._id, v2RevisionId);
        assert.equal(pinnedSnapshotB.digest, storedB.codenavi.revisionDigest);
        assert.ok(String(pinnedSnapshotB.manifest.statement.vi).includes(v2Marker));

        const activeNow = await app.service.activeRevision(DOMAIN_ID, PROBLEM_ID);
        assert.equal(activeNow._id, v2RevisionId);
        assert.notEqual(pinnedSnapshotA._id, activeNow._id, 'A points at historical v1 while active pointer is v2');

        // Public catalog statement stays on v2 after reading both historical records; both submits counted once each.
        const finalPublicView = await learner.req('GET', `${API}/problems/${PROBLEM_ID}`, undefined, LEARNER_HEADERS);
        assert.equal(finalPublicView.json.revisionId, v2RevisionId);
        assert.ok(String(finalPublicView.json.statement.vi).includes(v2Marker));
        const board = await app.service.leaderboard(DOMAIN_ID, 50);
        assert.equal(board.projection.authoritativeRecords, 2);
        assert.equal(board.items[0].submissions, 2);
        assert.equal(board.items[0].accepted, 2);
        assert.equal(board.items[0].solved, 1, 'same problem solved on two revisions counts as one distinct solved problem');
    } finally {
        await app.close();
    }
});

test('TC-20: field-ownership manifest in the dictionary has exactly one writer per field and matches DATA_OWNERSHIP', () => {
    const markdown = readFileSync(DICTIONARY_DOC_URL, 'utf8');
    const manifest = extractOwnershipManifestFromDoc(markdown);

    // Core invariant: single non-empty writerContext per row, no duplicate fieldGroup,
    // no duplicate collection.fieldGroup, and no two rows owning the same collection+field.
    assert.deepEqual(validateOwnershipManifest(manifest), []);

    // Per-field writer uniqueness stated directly as well.
    const fieldKeys = manifest.flatMap((row) => row.fields.map((field) => `${row.collection}::${field}`));
    assert.equal(new Set(fieldKeys).size, fieldKeys.length, 'every declared field has exactly one manifest owner row');
    assert.equal(new Set(manifest.map((row) => `${row.collection}.${row.fieldGroup}`)).size, manifest.length);

    // Markdown ownership table outside fenced blocks stays in sync with the JSON manifest.
    const proseOnly = markdown.replace(/```[\s\S]*?```/g, '');
    for (const row of manifest) {
        assert.ok(proseOnly.includes(row.fieldGroup), `markdown table outside JSON fence must mention ${row.fieldGroup}`);
        assert.ok(proseOnly.includes(row.collection), `markdown must mention collection ${row.collection}`);
        assert.ok(proseOnly.includes(row.writerContext), `markdown must mention writer context ${row.writerContext}`);
    }
    for (const term of REQUIRED_TERMS) {
        assert.ok(proseOnly.includes(term), `dictionary prose must cover term ${term}`);
    }

    // The 9 Node contexts, 11 target Spring module names and the system group are all documented.
    for (const ctx of NODE_CONTEXTS) assert.ok(proseOnly.includes(ctx), `doc mentions Node context ${ctx}`);
    for (const mod of [
        'identity', 'catalog', 'authoring', 'submission', 'judging', 'game',
        'contest', 'leaderboard', 'audit', 'learning', 'support', 'system', 'tutor', 'platform',
    ]) {
        assert.ok(proseOnly.includes(mod), `doc mentions target module/schema ${mod}`);
    }

    // Negative controls: the validator must catch planted double-writer and invalid-writer cases.
    const base = structuredClone(manifest);

    const duplicateFieldGroup = structuredClone(base);
    duplicateFieldGroup.push({
        ...structuredClone(base[0]),
        writerContext: 'leaderboard',
        fields: ['plantedNewField'],
        readerContexts: ['leaderboard'],
    });
    const dupErr = validateOwnershipManifest(duplicateFieldGroup).join('\n');
    assert.match(dupErr, /duplicate fieldGroup/);
    assert.match(dupErr, /disagrees with DATA_OWNERSHIP owner|distinct writerContext values/);

    const duplicateCollectionFieldGroup = structuredClone(base);
    const pairOnRecords = duplicateCollectionFieldGroup.filter((r: OwnershipRow) => r.collection === 'records');
    pairOnRecords[1].fieldGroup = pairOnRecords[0].fieldGroup;
    const dupComposite = validateOwnershipManifest(duplicateCollectionFieldGroup);
    assert.ok(dupComposite.some((e) => e.includes('duplicate fieldGroup')));
    assert.ok(dupComposite.some((e) => e.includes('duplicate collection.fieldGroup')));

    const sharedField = structuredClone(base);
    const recRows = sharedField.filter((r: OwnershipRow) => r.collection === 'records');
    recRows[1].fields = [recRows[0].fields[0]];
    const sharedErr = validateOwnershipManifest(sharedField).join('\n');
    assert.match(sharedErr, /is declared owned by both/);

    const twoWritersOneCollection = structuredClone(base);
    const recordsRowA = twoWritersOneCollection.find((r: OwnershipRow) => r.collection === 'records')!;
    const recordsRowB = twoWritersOneCollection.filter((r: OwnershipRow) => r.collection === 'records')[1];
    recordsRowB.writerContext = recordsRowA.writerContext === 'judging' ? 'submission' : 'judging';
    const twoWritersErr = validateOwnershipManifest(twoWritersOneCollection).join('\n');
    assert.match(twoWritersErr, /disagrees with DATA_OWNERSHIP owner|distinct writerContext values/);

    const multiWriterString = structuredClone(base);
    multiWriterString[0].writerContext = 'catalog, authoring';
    assert.match(validateOwnershipManifest(multiWriterString).join('\n'), /one single valid context name/);

    const emptyReaders = structuredClone(base);
    emptyReaders[0].readerContexts = [];
    assert.match(validateOwnershipManifest(emptyReaders).join('\n'), /readerContexts must be a non-empty list/);
});

test('Phase 20: three ambiguity dispositions remain verified against live source files', () => {
    const seederSrc = readFileSync(new URL('../../apps/api/src/bootstrap/content/problem-seeder.ts', import.meta.url), 'utf8');
    const directUpdateOneReceivers = [...seederSrc.matchAll(/service\.([A-Za-z]+)\.updateOne\(/g)].map((m) => m[1]);
    // Refactored in Phase 3 (D8/D9): zero direct collection updateOne calls remain in the seeder.
    assert.equal(directUpdateOneReceivers.length, 0, 'live problem-seeder direct updateOne count');
    assert.deepEqual(directUpdateOneReceivers, []);
    assert.equal([...seederSrc.matchAll(/\.updateOne\(/g)].length, 0, 'no updateOne on any receiver in seeder');
    // Seeder routes lookups and writes through the authoring/catalog use-case ports.
    for (const useCase of [
        'createProblemDoc',
        'createDraft',
        'validateDraft',
        'publish',
        'findRevisionById',
        'findPublication',
        'ensurePublishedRevision',
        'upsertPublication',
        'setProblemVisibility',
    ]) {
        assert.ok(seederSrc.includes(`service.${useCase}(`), `seeder calls authoring/catalog use case ${useCase}`);
    }

    const portsSrc = readFileSync(new URL('../../apps/api/src/platform/contracts/ports.ts', import.meta.url), 'utf8');
    assert.equal(portsSrc.includes('ContestCorePort'), false, 'ContestCorePort declaration removed from ports.ts');
    assert.ok(portsSrc.includes('SubmissionRecordReadPort') && portsSrc.includes('AuthoringPort'), 'live narrow ports intact');

    const gameContextSrc = readFileSync(new URL('../../apps/api/src/contexts/game/service/game-context.ts', import.meta.url), 'utf8');
    assert.equal(/\breleaseRun\s*\(/.test(gameContextSrc), false, 'legacy releaseRun() method/call absent');
    assert.ok(gameContextSrc.includes('async releaseReservation('), 'releaseReservation present');

    const gameRepoSrc = readFileSync(new URL('../../apps/api/src/contexts/game/repository/game-repository.ts', import.meta.url), 'utf8');
    const releaseStart = gameRepoSrc.indexOf('async releaseRunHold(');
    assert.ok(releaseStart > 0, 'releaseRunHold present in repository');
    const releaseBody = gameRepoSrc.slice(releaseStart, releaseStart + 900);
    assert.ok(releaseBody.includes('refs: { $gte: 1 }'), 'releaseRunHold decrements only when refs >= 1');
    assert.ok(releaseBody.includes('settled: { $ne: true }'), 'releaseRunHold never deletes a settled row');
    assert.ok(releaseBody.includes('refs: { $lte: 0 }'), 'releaseRunHold deletes only at zero refs');
});
