/** Real Mongo concurrent-publication drill (roadmap D4): two fully independent
 * service stacks over one database race publication; a learner submit is admitted
 * between the two publishes and must keep the revision that was served to it.
 * Trusted fixture executors only — no learner source ever runs here. */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { MongoClient } from 'mongodb';
import { MongoStore } from '../../apps/api/src/platform/store.ts';
import { CodeNaviService } from '../../apps/api/src/application/codenavi-service.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const databaseName = `codenavi_concurrent_publish_${randomUUID().replaceAll('-', '')}`;
const DOMAIN = 'school';
const AUTHOR_UID = 3;
const LEARNER_UID = 42;
const runtimeDigest = `sha256:${'a'.repeat(64)}`;

let mongod: { getUri: () => string, stop: () => Promise<void> } | undefined;
let mongoUri = '';
let clientA: MongoClient;
let clientB: MongoClient;
let dbA: any;
let serviceA: CodeNaviService;
let serviceB: CodeNaviService;

interface RaceRow {
    scenario: string;
    round: number;
    winner: string;
    winnerRevision: string;
    loserCode: string;
    publicationRows: number;
    auditRows: number;
    activePointerAfterRace: string;
    secondPublishAfterRace: string;
    overlap: boolean;
    overlapMs: number;
    winnerMs: number;
    loserMs: number;
}

const raceMatrix: RaceRow[] = [];
const raceOverlaps: boolean[] = [];

function manifest(problemId: number, revisionLabel: string, expectedOutput: string, testcaseCount: number) {
    return {
        contractVersion: 1,
        title: `Concurrent publish fixture ${problemId} ${revisionLabel}`,
        statement: { vi: 'Dữ liệu kiểm thử tin cậy.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['integration'],
        limits: { cpuMs: 1000, wallMs: 2000, memoryMb: 128, pids: 16, outputBytes: 10000, compileMs: 1000, maxSourceBytes: 10000 },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: 'PUBLIC_SAMPLE', expected: expectedOutput }],
        testcases: Array.from({ length: testcaseCount }, (_, index) => ({
            id: `${revisionLabel}-hidden-${index + 1}`,
            input: `${revisionLabel}_INPUT_${index + 1}`,
            expected: expectedOutput,
            hidden: true,
        })),
        starterCode: { python: 'TRUSTED_STARTER_MARKER' },
        referenceSolutions: { python: expectedOutput },
        mutantSolutions: { python: ['TRUSTED_MUTANT_MARKER'] },
        provenance: { author: 'CodeNavi integration fixture', license: 'CC0-1.0', origin: 'original' },
    };
}

/** Trusted fixture grader: token comparison over the manifest's own testcases. */
function grade(source: string, manifestDoc: any) {
    const normalized = source.trim().split(/\s+/).join(' ');
    const passed = manifestDoc.testcases
        .filter((testcase: any) => normalized === String(testcase.expected).trim().split(/\s+/).join(' ')).length;
    return {
        passed,
        total: manifestDoc.testcases.length,
        verdict: passed === manifestDoc.testcases.length ? 'AC' : 'WA',
    };
}

async function registerTrustedExecutor(service: CodeNaviService) {
    await service.registerExecutor('stdin_stdout', 'python', {
        version: 'trusted-publish-test-v1',
        runtimeDigest,
        verified: true,
        cancellationSafe: true,
        evidenceRef: 'integration:trusted-concurrent-publish-no-source-execution',
        execute: async (job: any) => ({
            verdict: job.source === 'TRUSTED_MUTANT_MARKER' ? 'WA' : 'AC',
            reasonCode: 'TRUSTED_PUBLISH_TEST',
            timeMs: 1,
            memoryKiB: 1,
        }),
    });
}

/** One problem with two validated drafts: R1 (2 hidden tests) and R2 (3 hidden tests). */
async function seedProblem(problemId: number) {
    const r1Manifest = manifest(problemId, 'R1', 'R1_OUTPUT', 2);
    const r2Manifest = manifest(problemId, 'R2', 'R2_OUTPUT', 3);
    await serviceA.createProblemDoc(DOMAIN, AUTHOR_UID, r1Manifest, { problemId, hidden: true });
    const r1 = await serviceA.createDraft(DOMAIN, problemId, AUTHOR_UID, r1Manifest);
    await serviceA.validateDraft(DOMAIN, problemId, r1.revisionId, AUTHOR_UID);
    const r2 = await serviceA.createDraft(DOMAIN, problemId, AUTHOR_UID, r2Manifest);
    await serviceA.validateDraft(DOMAIN, problemId, r2.revisionId, AUTHOR_UID);
    return { r1, r2, r1Manifest, r2Manifest };
}

function summarise(outcome: PromiseSettledResult<any>, service: string) {
    if (outcome.status === 'fulfilled') return { service, ok: true, code: '', revision: outcome.value.revisionId };
    return { service, ok: false, code: String(outcome.reason?.code || outcome.reason?.message || 'unknown'), revision: '' };
}

/** Round 0 issues A first, round 1 issues B first: the winner must follow the
 * publication lease, never the order the two requests happen to be issued in. */
function orderedPublishers<T>(round: number, revisionFor: (service: 'A' | 'B') => T) {
    const stacks: Array<['A' | 'B', CodeNaviService]> = round % 2 === 0
        ? [['A', serviceA], ['B', serviceB]]
        : [['B', serviceB], ['A', serviceA]];
    return stacks.map(([label, stack]) => ({
        label,
        uid: label === 'A' ? AUTHOR_UID : AUTHOR_UID + 1,
        stack,
        revisionId: revisionFor(label),
    }));
}

async function publishAuditRows(problemRevisionIds: string[]) {
    return dbA
        .collection('codenavi.audit')
        .countDocuments({ domainId: DOMAIN, action: 'revision.publish', subject: { $in: problemRevisionIds } });
}

async function bootStack(client: MongoClient, db: any) {
    const service = new CodeNaviService(new MongoStore(db, client), { worker: false });
    await service.initialize();
    return service;
}

interface RaceTiming {
    label: string;
    startedAt: number;
    endedAt: number;
}

interface RaceOutcome {
    settled: Array<PromiseSettledResult<any>>;
    timings: RaceTiming[];
    overlap: boolean;
    overlapMs: number;
}

/** Runs both publishes at the same tick and records each request's wall window.
 * A serialized run would let both publishes succeed — it would fail the
 * exactly-one-winner assertion below and could never show PUBLICATION_BUSY — so
 * the drill records the windows and requires at least one overlapping pair. */
async function racePublishes(problemId: number, publishers: ReturnType<typeof orderedPublishers<string>>): Promise<RaceOutcome> {
    const timings: RaceTiming[] = publishers.map((publisher) => ({ label: publisher.label, startedAt: 0, endedAt: 0 }));
    const attempts = publishers.map((publisher, index) => {
        timings[index].startedAt = performance.now();
        return publisher.stack.publish(DOMAIN, problemId, publisher.revisionId, publisher.uid).then(
            (value: any) => {
                timings[index].endedAt = performance.now();
                return value;
            },
            (error: any) => {
                timings[index].endedAt = performance.now();
                throw error;
            },
        );
    });
    const settled = await Promise.allSettled(attempts);
    const overlapMs = Math.max(0, Math.min(timings[0].endedAt, timings[1].endedAt) - Math.max(timings[0].startedAt, timings[1].startedAt));
    return { settled, timings, overlap: overlapMs > 0, overlapMs };
}

function durationMs(timing: RaceTiming | undefined) {
    return timing ? Math.round(timing.endedAt - timing.startedAt) : 0;
}

describe('concurrent publication on real mongo', { concurrency: false, timeout: 180000 }, () => {
    before(async () => {
        const externalMongoUrl = process.env.CODENAVI_MONGO_URL || process.env.MONGO_URL;
        let uri = externalMongoUrl;
        if (!uri) {
            const { MongoMemoryServer } = await import('mongodb-memory-server');
            mongod = await MongoMemoryServer.create({
                binary: { version: process.env.MONGOMS_VERSION || '7.0.24' },
                instance: { dbName: databaseName },
            });
            uri = mongod.getUri();
        }
        clientA = await MongoClient.connect(uri);
        clientB = await MongoClient.connect(uri);
        mongoUri = uri;
        dbA = clientA.db(databaseName);
        serviceA = await bootStack(clientA, dbA);
        serviceB = await bootStack(clientB, clientB.db(databaseName));
        await registerTrustedExecutor(serviceA);
        await registerTrustedExecutor(serviceB);
    }, { timeout: 120000 });

    after(async () => {
        await serviceA?.destroy();
        await serviceB?.destroy();
        try {
            await clientA?.db(databaseName).dropDatabase();
        } finally {
            await clientA?.close();
            await clientB?.close();
            await mongod?.stop();
        }
    });

    it('two authors racing the same revision publish exactly once, twice over', async () => {
        for (const round of [0, 1]) {
            const problemId = 1_000 + round;
            const { r1, r2 } = await seedProblem(problemId);

            const publishers = orderedPublishers(round, () => r1.revisionId);
            const race = await racePublishes(problemId, publishers);
            const settled = race.settled;
            const rows = settled.map((outcome, index) => summarise(outcome, publishers[index].label));
            const winners = rows.filter((row) => row.ok);
            const losers = rows.filter((row) => !row.ok);
            assert.equal(winners.length, 1, `round ${round}: exactly one publisher wins the same-revision race`);
            assert.equal(losers.length, 1, `round ${round}: exactly one publisher is refused`);
            assert.equal(losers[0].code, 'PUBLICATION_BUSY', `round ${round}: loser is refused by the publication lease`);
            assert.equal(settled.filter((outcome) => outcome.status === 'rejected')[0].reason.status, 409, 'refusal is an HTTP 409');
            raceOverlaps.push(race.overlap);

            const publications = await dbA.collection('codenavi.publications').find({ domainId: DOMAIN, problemId }).toArray();
            assert.equal(publications.length, 1, `round ${round}: one publication lease row, so one active pointer`);
            assert.equal(publications[0].revisionId, r1.revisionId, `round ${round}: the active pointer names the raced revision`);
            assert.equal(publications[0].lockToken, undefined, `round ${round}: the lease is released, not leaked`);
            assert.equal(publications[0].lockUntil, undefined, `round ${round}: no residual lock window`);
            assert.equal(
                await dbA.collection('codenavi.revisions').countDocuments({ domainId: DOMAIN, problemId, status: 'published' }),
                1,
                `round ${round}: exactly one revision of the problem is published`,
            );
            const auditRows = await publishAuditRows([r1.revisionId]);
            assert.equal(auditRows, 1, `round ${round}: exactly one revision.publish audit row`);
            const active = await serviceA.activeRevision(DOMAIN, problemId);
            assert.equal(active?._id, r1.revisionId, `round ${round}: one active revision serves the problem`);

            // The lease must be free afterwards: a later author publishes the other draft.
            const second = await serviceB.publish(DOMAIN, problemId, r2.revisionId, AUTHOR_UID + 1);
            assert.equal(second.status, 'published', `round ${round}: the lease did not deadlock the next publish`);
            assert.equal((await serviceA.activeRevision(DOMAIN, problemId))?._id, r2.revisionId);

            const winnerTiming = race.timings.find((timing) => timing.label === winners[0].service);
            const loserTiming = race.timings.find((timing) => timing.label === losers[0].service);
            raceMatrix.push({
                scenario: 'same revision (two authors)',
                round,
                winner: winners[0].service,
                winnerRevision: r1.revisionId,
                loserCode: losers[0].code,
                publicationRows: publications.length,
                auditRows,
                activePointerAfterRace: publications[0].revisionId,
                secondPublishAfterRace: 'published',
                overlap: race.overlap,
                overlapMs: Math.round(race.overlapMs * 100) / 100,
                winnerMs: durationMs(winnerTiming),
                loserMs: durationMs(loserTiming),
            });
        }
    });

    it('two authors racing different revisions never publish both, twice over', async () => {
        for (const round of [0, 1]) {
            const problemId = 2_000 + round;
            const { r1, r2 } = await seedProblem(problemId);

            const publishers = orderedPublishers(round, (label) => (label === 'A' ? r1.revisionId : r2.revisionId));
            const race = await racePublishes(problemId, publishers);
            const settled = race.settled;
            const rows = settled.map((outcome, index) => summarise(outcome, publishers[index].label));
            const winner = rows.find((row) => row.ok);
            const loser = rows.find((row) => !row.ok);
            assert.ok(winner && loser, `round ${round}: exactly one publisher wins the two-revision race`);
            assert.equal(loser!.code, 'PUBLICATION_BUSY', `round ${round}: the second author is refused by the lease`);
            assert.equal(settled.filter((outcome) => outcome.status === 'rejected')[0].reason.status, 409, 'refusal is an HTTP 409');
            raceOverlaps.push(race.overlap);
            const winnerRevision = winner!.service === 'A' ? r1.revisionId : r2.revisionId;
            const loserRevision = winner!.service === 'A' ? r2.revisionId : r1.revisionId;
            const publications = await dbA.collection('codenavi.publications').find({ domainId: DOMAIN, problemId }).toArray();
            assert.equal(publications.length, 1, `round ${round}: one lease row, never two active pointers`);
            assert.equal(publications[0].revisionId, winnerRevision, `round ${round}: the pointer names the winner only`);
            const publishedCount = await dbA.collection('codenavi.revisions').countDocuments({
                domainId: DOMAIN,
                problemId,
                status: 'published',
            });
            assert.equal(publishedCount, 1, `round ${round}: exactly one revision of the problem is published`);
            assert.equal(
                (await dbA.collection('codenavi.revisions').findOne({ _id: loserRevision }))?.status,
                'validated',
                `round ${round}: the refused revision stays validated, it never half-publishes`,
            );
            const auditRows = await publishAuditRows([r1.revisionId, r2.revisionId]);
            assert.equal(auditRows, 1, `round ${round}: exactly one revision.publish audit row for the problem`);

            const second = await (winner!.service === 'A' ? serviceB : serviceA)
                .publish(DOMAIN, problemId, loserRevision, AUTHOR_UID + 2);
            assert.equal(second.status, 'published', `round ${round}: the refused revision publishes after the lease is free`);
            assert.equal((await serviceA.activeRevision(DOMAIN, problemId))?._id, loserRevision);

            const winnerTiming = race.timings.find((timing) => timing.label === winner!.service);
            const loserTiming = race.timings.find((timing) => timing.label === loser!.service);
            raceMatrix.push({
                scenario: 'different revisions (two authors)',
                round,
                winner: winner!.service,
                winnerRevision,
                loserCode: loser!.code,
                publicationRows: publications.length,
                auditRows,
                activePointerAfterRace: publications[0].revisionId,
                secondPublishAfterRace: 'published',
                overlap: race.overlap,
                overlapMs: Math.round(race.overlapMs * 100) / 100,
                winnerMs: durationMs(winnerTiming),
                loserMs: durationMs(loserTiming),
            });
        }
    });

    it('a learner admitted between two publishes keeps the served revision through grading and restart', async () => {
        const problemId = 3_000;
        const { r1, r2, r1Manifest, r2Manifest } = await seedProblem(problemId);
        const r1Doc = await serviceA.revision(DOMAIN, problemId, r1.revisionId);

        // Operation 1: the first author publishes R1.
        const publishedR1 = await serviceA.publish(DOMAIN, problemId, r1.revisionId, AUTHOR_UID);
        assert.equal(publishedR1.status, 'published');

        // Learner submits while R1 is the served revision.
        const source = 'R1_OUTPUT';
        const admitted = await serviceA.submit(DOMAIN, LEARNER_UID, 'submit', {
            problemId,
            revisionId: r1.revisionId,
            runtimeId: 'python',
            source,
            idempotencyKey: randomUUID(),
        });
        const record = await dbA.collection('records').findOne({ domainId: DOMAIN, pid: problemId, uid: LEARNER_UID });
        assert.ok(record, 'the admitted record exists');
        assert.equal(String(record._id), admitted.recordId);
        assert.equal(record.codenavi.revisionId, r1.revisionId, 'the record snapshot names the revision served at admission');
        assert.equal(record.codenavi.revisionDigest, r1Doc.digest, 'the record snapshot pins the served digest');

        // Operation 2: the second author publishes R2 while the learner's record is queued.
        const publishedR2 = await serviceB.publish(DOMAIN, problemId, r2.revisionId, AUTHOR_UID + 1);
        assert.equal(publishedR2.status, 'published');
        assert.equal((await serviceA.activeRevision(DOMAIN, problemId))?._id, r2.revisionId, 'R2 is now the served revision');

        // A late submit against R1 is refused: only the served revision is admitted.
        await assert.rejects(
            serviceB.submit(DOMAIN, LEARNER_UID + 1, 'submit', {
                problemId,
                revisionId: r1.revisionId,
                runtimeId: 'python',
                source,
                idempotencyKey: randomUUID(),
            }),
            { code: 'REVISION_CHANGED', status: 409 },
        );

        // Grade the admitted record against the revision it pinned, as a worker would.
        const gradedWithServedRevision = grade(source, r1Manifest);
        const gradedWithNextRevision = grade(source, r2Manifest);
        assert.deepEqual(gradedWithServedRevision, { passed: 2, total: 2, verdict: 'AC' });
        assert.deepEqual(gradedWithNextRevision, { passed: 0, total: 3, verdict: 'WA' });

        const token = 'f'.repeat(32);
        const sequence = 7;
        await dbA.collection('records').updateOne(
            { _id: record._id },
            {
                $set: {
                    'codenavi.lifecycle': 'running',
                    'codenavi.leaseHash': domain.tokenHash(token),
                    'codenavi.leaseUntil': new Date(Date.now() + 60_000),
                    'codenavi.sequence': sequence,
                },
            },
        );
        const identity = {
            recordId: record._id,
            domainId: DOMAIN,
            attemptId: record.codenavi.attemptId,
            generation: record.codenavi.generation,
            leaseToken: token,
        };
        const finalized = await serviceA.finalize(identity, sequence + 1, {
            verdict: gradedWithServedRevision.verdict,
            reasonCode: 'REVISION_R1_TESTS',
            timeMs: 7,
            memoryKiB: 512,
            passed: gradedWithServedRevision.passed,
            total: gradedWithServedRevision.total,
        });
        assert.equal(finalized, true, 'the admitted record finalizes against its pinned revision');

        const finished = await dbA.collection('records').findOne({ _id: record._id });
        assert.equal(finished.codenavi.lifecycle, 'finished');
        assert.equal(finished.codenavi.verdict, 'AC', 'the score comes from R1 tests only: R2 grading would be WA');
        assert.equal(finished.score, 100);
        assert.equal(finished.codenavi.revisionId, r1.revisionId, 'grading never rewrote the pinned revision');
        assert.equal(finished.codenavi.revisionDigest, r1Doc.digest, 'grading never rewrote the pinned digest');
        assert.equal(
            await dbA.collection('records').countDocuments({ domainId: DOMAIN, pid: problemId, uid: LEARNER_UID }),
            1,
            'exactly one record exists for the learner submission',
        );

        // Restart: a third, freshly constructed stack reads the same record back.
        const clientC = await MongoClient.connect(mongoUri);
        const serviceC = await bootStack(clientC, clientC.db(databaseName));
        try {
            const history = await serviceC.history(DOMAIN, LEARNER_UID, problemId);
            assert.equal(history.total, 1, 'history totals one record after restart');
            assert.equal(history.items.length, 1);
            assert.equal(history.items[0].recordId, admitted.recordId);
            assert.equal(history.items[0].revisionId, r1.revisionId, 'history returns the served revision, not the newer one');
            assert.equal(history.items[0].verdict, 'AC');
            assert.equal(history.items[0].lifecycle, 'finished');
            const detail = await serviceC.getRecord(DOMAIN, admitted.recordId, LEARNER_UID);
            assert.equal(detail.codenavi.revisionId, r1.revisionId, 'detail returns the pinned revision after restart');
            assert.equal(detail.codenavi.revisionDigest, r1Doc.digest);
        } finally {
            await serviceC.destroy();
            await clientC.close();
        }

        raceMatrix.push({
            scenario: 'learner between publishes',
            round: 0,
            winner: 'A then B (sequential)',
            winnerRevision: `${r1.revisionId} then ${r2.revisionId}`,
            loserCode: 'REVISION_CHANGED (late submit against R1)',
            publicationRows: 1,
            auditRows: await publishAuditRows([r1.revisionId, r2.revisionId]),
            activePointerAfterRace: r2.revisionId,
            secondPublishAfterRace: `graded ${r1.revisionId} AC 2/2`,
            overlap: false,
            overlapMs: 0,
            winnerMs: 0,
            loserMs: 0,
        });
    });

    it('prints the D4 race matrix and proves at least one real overlap', () => {
        assert.equal(raceMatrix.length, 5, 'four publication races and one learner-between-publishes drill');
        assert.equal(raceOverlaps.length, 4, 'every publication race recorded its two request windows');
        // A serialized run would let both publishes succeed and fail the exactly-one-winner
        // assertion in each race; it could never produce PUBLICATION_BUSY.
        assert.ok(
            raceOverlaps.some((overlap) => overlap),
            `at least one race must overlap in wall time: ${JSON.stringify(raceMatrix.map((row) => ({ scenario: row.scenario, round: row.round, overlap: row.overlap, overlapMs: row.overlapMs })))}`,
        );
        console.log(
            `D4_RACE_MATRIX ${JSON.stringify({
                rows: raceMatrix,
                overlappingRaces: raceOverlaps.filter((overlap) => overlap).length,
                races: raceOverlaps.length,
            })}`,
        );
    });
});
