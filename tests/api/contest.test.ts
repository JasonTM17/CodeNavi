import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';
import { ObjectId } from '../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const contestDomain = require('../../apps/api/src/domain/contest.cjs');

function atMinute(base: Date, minute: number) {
    return new Date(+base + minute * 60000);
}

function registration(uid: number, displayName: string, joinedAt: Date) {
    return { uid, displayName, joinedAt };
}

function projectionRecord(uid: number, pid: number, createdAt: Date, verdict: string, suffix: number, overrides: any = {}) {
    return {
        _id: new ObjectId(String(suffix).padStart(24, '0')),
        uid,
        pid,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            createdAt,
            ...overrides,
        },
    };
}

test('contest payload validation and ACM projection are deterministic, replay-safe and freeze-aware', () => {
    const startAt = new Date('2026-01-01T10:00:00Z');
    const endAt = new Date('2026-01-01T12:00:00Z');
    const freezeAt = new Date('2026-01-01T11:00:00Z');
    const payload = contestDomain.validateContestPayload({
        title: 'CodeNavi Open',
        description: 'ACM practice',
        problemIds: [1, 2],
        startAt: '2026-01-01T10:00:00Z',
        endAt: '2026-01-01T12:00:00Z',
        freezeAt: '2026-01-01T11:00:00Z',
        penaltyMinutes: 20,
    });
    assert.equal(+payload.startAt, +startAt);
    assert.throws(
        () => contestDomain.validateContestPayload({ title: 'x', problemIds: [1, 1], startAt: '2026-01-01T10:00:00Z', endAt: '2026-01-01T11:00:00Z' }),
        { code: 'DUPLICATE_CONTEST_PROBLEM' },
    );
    assert.throws(
        () => contestDomain.validateContestPayload({ title: 'x', problemIds: [1], startAt: '2026-02-31T10:00:00Z', endAt: '2026-03-01T10:00:00Z' }),
        { code: 'INVALID_CONTEST_START_AT' },
    );
    assert.throws(
        () => contestDomain.validateContestPayload({ title: 'x', problemIds: [1], startAt: '2026-01-01T10:00:00Z', endAt: '2026-01-01T12:00:00Z', freezeAt: '2026-01-01T12:00:00Z' }),
        { code: 'INVALID_CONTEST_FREEZE' },
    );

    const contest = { ...payload, _id: '11111111-1111-4111-8111-111111111111' };
    const registrations = [
        registration(1, 'Alice', atMinute(startAt, -30)),
        registration(2, 'Bob', atMinute(startAt, 10)),
        registration(3, 'Carol', atMinute(startAt, -20)),
    ];
    const records = [
        projectionRecord(1, 1, atMinute(startAt, 10), 'WA', 1),
        projectionRecord(1, 1, atMinute(startAt, 15), 'CE', 2),
        projectionRecord(1, 1, atMinute(startAt, 20), 'AC', 3),
        projectionRecord(1, 1, atMinute(startAt, 30), 'WA', 4),
        projectionRecord(1, 2, atMinute(startAt, 40), 'WA', 5),
        projectionRecord(1, 2, atMinute(startAt, 50), 'AC', 6),
        projectionRecord(2, 1, atMinute(startAt, 5), 'AC', 7),
        projectionRecord(2, 1, atMinute(startAt, 12), 'AC', 8),
        projectionRecord(2, 2, atMinute(startAt, 65), 'AC', 9),
        projectionRecord(4, 1, atMinute(startAt, 5), 'AC', 10),
        projectionRecord(1, 2, atMinute(startAt, 70), 'AC', 11, { purpose: 'run' }),
        projectionRecord(1, 2, atMinute(startAt, 70), 'AC', 12, { lifecycle: 'running' }),
    ];

    const now = atMinute(startAt, 70);
    const publicBoard = contestDomain.computeScoreboard(contest, registrations, records, now, false);
    assert.equal(publicBoard.frozen, true);
    assert.equal(+publicBoard.cutoffAt, +freezeAt);
    assert.equal(publicBoard.rows[0].uid, 1);
    assert.equal(publicBoard.rows[0].solved, 2);
    assert.equal(publicBoard.rows[0].penaltyMinutes, 40 + 70);
    assert.equal(publicBoard.rows[0].attempts, 4);
    assert.equal(publicBoard.rows[0].problems['1'].attempts, 2);
    assert.equal(publicBoard.rows[0].problems['1'].nonScoring, 1);
    assert.equal(publicBoard.rows[1].uid, 2);
    assert.equal(publicBoard.rows[1].solved, 1);
    assert.equal(publicBoard.rows[1].penaltyMinutes, 12);
    assert.equal(publicBoard.rows[1].problems['2'].solved, false);
    assert.equal(publicBoard.rows[2].uid, 3);
    assert.equal(publicBoard.rows[2].solved, 0);

    const fullBoard = contestDomain.computeScoreboard(contest, registrations, records, now, true);
    assert.equal(fullBoard.frozen, false);
    assert.equal(fullBoard.rows.find((row: any) => row.uid === 2).problems['2'].solved, true);
    const recomputed = contestDomain.computeScoreboard(contest, registrations, records, now, true);
    assert.deepEqual(recomputed.rows, fullBoard.rows);

    const rejudged = records.map((record) => (
        record.uid === 1 && record.pid === 2 && record.codenavi.purpose === 'submit' && record.codenavi.verdict === 'AC'
            ? { ...record, codenavi: { ...record.codenavi, verdict: 'WA' } }
            : record
    ));
    const afterRejudge = contestDomain.computeScoreboard(contest, registrations, rejudged, now, true);
    const reread = contestDomain.computeScoreboard(contest, registrations, rejudged, now, true);
    assert.deepEqual(reread.rows, afterRejudge.rows);
    const rejudgedRow = afterRejudge.rows.find((row: any) => row.uid === 1);
    assert.equal(rejudgedRow.problems['2'].solved, false);
    assert.equal(rejudgedRow.solved, 1);
    assert.equal(fullBoard.rows.find((row: any) => row.uid === 1).problems['2'].solved, true);
});

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(method: string, path: string, body?: unknown) {
        const headers: Record<string, string> = {};
        if (this.cookie) headers.Cookie = this.cookie;
        let payload: string | undefined;
        if (method === 'POST') {
            headers.Origin = this.origin;
            headers['Content-Type'] = 'application/json';
            if (this.csrfToken) headers['X-CodeNavi-CSRF'] = this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, headers: res.headers, text, json };
    }

    async refreshSession() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

test('contest HTTP API enforces RBAC, registration, scoreboard projection, SPA route and archive lifecycle', async () => {
    const app = createApp({ devLocal: true, port: 0, worker: false });
    const info = await app.start();
    const admin = new ClientJar(info.origin);
    const alice = new ClientJar(info.origin);
    const bob = new ClientJar(info.origin);
    try {
        await admin.refreshSession();
        await alice.refreshSession();
        await bob.refreshSession();
        await alice.req('POST', '/codenavi/api/v1/dev/role', { role: 'learner', id: 2, name: 'Alice' });
        await bob.req('POST', '/codenavi/api/v1/dev/role', { role: 'learner', id: 3, name: 'Bob' });
        await alice.refreshSession();
        await bob.refreshSession();

        const spa = await admin.req('GET', '/codenavi/contests');
        assert.equal(spa.status, 200);
        assert.match(spa.text, /main\.mjs/);

        const now = Date.now();
        const payload = {
            title: 'API Integration Cup',
            description: 'Replay-safe projection test',
            problemIds: [1, 2],
            startAt: new Date(now - 60 * 60000).toISOString(),
            endAt: new Date(now + 60 * 60000).toISOString(),
            penaltyMinutes: 20,
        };
        const denied = await alice.req('POST', '/codenavi/api/v1/contests', payload);
        assert.equal(denied.status, 403);
        const created = await admin.req('POST', '/codenavi/api/v1/contests', payload);
        assert.equal(created.status, 201);
        assert.equal(created.json.scoring, 'acm');
        assert.equal(created.json.canManage, true);
        const contestId = created.json.contestId;

        const detail = await alice.req('GET', `/codenavi/api/v1/contests/${contestId}`);
        assert.equal(detail.status, 200);
        assert.equal(detail.json.problems.length, 2);
        assert.equal(detail.json.registered, false);
        assert.equal(detail.json.canManage, false);
        const adminDetail = await admin.req('GET', `/codenavi/api/v1/contests/${contestId}`);
        assert.equal(adminDetail.json.canManage, true);

        const registered = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/register`, {});
        assert.equal(registered.status, 200);
        assert.equal(registered.json.participantCount, 1);
        const replayRegister = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/register`, {});
        assert.equal(replayRegister.status, 200);
        assert.equal(replayRegister.json.participantCount, 1);
        await bob.req('POST', `/codenavi/api/v1/contests/${contestId}/register`, {});

        const submitTime = (minuteOffset: number) => new Date(Date.now() + minuteOffset * 60000);
        let sequence = 100;
        const insert = async (uid: number, pid: number, createdAt: Date, verdict: string) => {
            await app.service.records.insertOne({
                _id: new ObjectId(String(sequence++).padStart(24, '0')),
                domainId: 'default',
                pid,
                uid,
                lang: 'python',
                code: '',
                codenavi: {
                    purpose: 'submit',
                    lifecycle: 'finished',
                    verdict,
                    createdAt,
                    updatedAt: createdAt,
                },
            });
        };
        await insert(2, 1, submitTime(1), 'WA');
        await insert(2, 1, submitTime(2), 'AC');
        await insert(3, 1, submitTime(1), 'AC');
        await insert(4, 1, submitTime(1), 'AC');

        const board = await alice.req('GET', `/codenavi/api/v1/contests/${contestId}/scoreboard`);
        assert.equal(board.status, 200);
        assert.equal(board.json.scoring, 'acm');
        assert.equal(board.json.projection.replaySafe, true);
        assert.equal(board.json.rows.length, 2);
        const aliceRow = board.json.rows.find((row: any) => row.uid === 2);
        const bobRow = board.json.rows.find((row: any) => row.uid === 3);
        assert.equal(aliceRow.displayName, 'Alice');
        assert.equal(aliceRow.solved, 1);
        assert.equal(aliceRow.problems['1'].attempts, 2);
        assert.equal(bobRow.solved, 1);
        assert.equal(bobRow.problems['1'].attempts, 1);
        assert.ok(bobRow.penaltyMinutes < aliceRow.penaltyMinutes);

        const forbiddenFull = await alice.req('GET', `/codenavi/api/v1/contests/${contestId}/scoreboard?full=true`);
        assert.equal(forbiddenFull.status, 403);
        const full = await admin.req('GET', `/codenavi/api/v1/contests/${contestId}/scoreboard?full=true`);
        assert.equal(full.status, 200);

        const spoofedAnnouncement = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications`, {
            body: 'Người thi không được tự phát announcement',
            kind: 'announcement',
        });
        assert.equal(spoofedAnnouncement.status, 403);
        const question = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications`, {
            body: 'Khi nào công bố test mạnh?',
        });
        assert.equal(question.status, 201);
        assert.equal(question.json.kind, 'question');
        const forbiddenAnswer = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications/${question.json._id}/answer`, {
            answer: 'Không được trả lời thay ban tổ chức',
        });
        assert.equal(forbiddenAnswer.status, 403);
        const answered = await admin.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications/${question.json._id}/answer`, {
            answer: 'Test mạnh đã có ngay từ đầu contest.',
        });
        assert.equal(answered.status, 200);
        assert.equal(answered.json.answer.includes('Test mạnh'), true);
        const replayedAnswer = await admin.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications/${question.json._id}/answer`, {
            answer: 'Test mạnh đã có ngay từ đầu contest.',
        });
        assert.equal(replayedAnswer.status, 200);
        const conflictingAnswer = await admin.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications/${question.json._id}/answer`, {
            answer: 'Cố ghi đè câu trả lời cũ',
        });
        assert.equal(conflictingAnswer.status, 409);
        const announced = await admin.req('POST', `/codenavi/api/v1/contests/${contestId}/clarifications`, {
            body: 'Không thay đổi giới hạn trong contest.',
            kind: 'announcement',
        });
        assert.equal(announced.status, 201);
        assert.equal(announced.json.kind, 'announcement');
        const bobClarifications = await bob.req('GET', `/codenavi/api/v1/contests/${contestId}/clarifications`);
        assert.equal(bobClarifications.status, 200);
        assert.equal(bobClarifications.json.items.length, 1);
        assert.equal(bobClarifications.json.items[0].kind, 'announcement');
        const aliceClarifications = await alice.req('GET', `/codenavi/api/v1/contests/${contestId}/clarifications`);
        assert.equal(aliceClarifications.status, 200);
        assert.equal(aliceClarifications.json.items.length, 2);
        assert.equal(aliceClarifications.json.items.some((item: any) => item.kind === 'question' && item.answer), true);
        const adminClarifications = await admin.req('GET', `/codenavi/api/v1/contests/${contestId}/clarifications`);
        assert.equal(adminClarifications.status, 200);
        assert.equal(adminClarifications.json.items.length, 2);

        const leaderboard = await alice.req('GET', '/codenavi/api/v1/leaderboard');
        assert.equal(leaderboard.status, 200);
        assert.equal(leaderboard.json.projection.replaySafe, true);
        const leaderAlice = leaderboard.json.items.find((row: any) => row.uid === 2);
        const leaderBob = leaderboard.json.items.find((row: any) => row.uid === 3);
        assert.equal(leaderAlice.displayName, 'Alice');
        assert.equal(leaderAlice.solved, 1);
        assert.equal(leaderAlice.submissions, 2);
        assert.equal(leaderBob.rank, 1);
        assert.equal(leaderAlice.rank, 3);

        await app.service.problems.updateOne({ domainId: 'default', docId: 3 }, { $set: { hidden: true } });
        await insert(2, 3, submitTime(3), 'AC');
        const leaderboardAfterHidden = await alice.req('GET', '/codenavi/api/v1/leaderboard');
        const hiddenScopedAlice = leaderboardAfterHidden.json.items.find((row: any) => row.uid === 2);
        assert.equal(hiddenScopedAlice.solved, 1);
        assert.equal(hiddenScopedAlice.submissions, 2);

        const deniedArchive = await alice.req('POST', `/codenavi/api/v1/contests/${contestId}/archive`, {});
        assert.equal(deniedArchive.status, 403);
        const archived = await admin.req('POST', `/codenavi/api/v1/contests/${contestId}/archive`, {});
        assert.equal(archived.status, 200);
        const gone = await admin.req('GET', `/codenavi/api/v1/contests/${contestId}`);
        assert.equal(gone.status, 404);
    } finally {
        await app.close();
    }
});
