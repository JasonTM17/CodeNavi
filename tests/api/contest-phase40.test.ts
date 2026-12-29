import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const contestDomain = require('../../apps/api/src/domain/contest.cjs');

const DOMAIN_ID = 'default';
const CONTEST_ID = '44444444-4444-4444-8444-444444444444';
const FROZEN_SENTINEL = 'TC40_FROZEN_SENTINEL';
const END_SENTINEL = 'TC40_END_SENTINEL';

let seq = 0;

function contestDoc(overrides: any = {}) {
    const startAt = overrides.startAt ?? new Date('2026-01-01T10:00:00.000Z');
    const endAt = overrides.endAt ?? new Date('2026-01-01T12:00:00.000Z');
    return {
        _id: CONTEST_ID,
        domainId: DOMAIN_ID,
        title: 'Phase 40 Cup',
        description: '',
        problemIds: [1, 2, 3],
        startAt,
        endAt,
        freezeAt: overrides.freezeAt === undefined ? new Date('2026-01-01T11:00:00.000Z') : overrides.freezeAt,
        penaltyMinutes: 20,
        status: 'published',
        createdBy: 1,
        createdAt: startAt,
        updatedAt: startAt,
        ...overrides,
    };
}

function registrationDoc(uid: number, joinedAt: Date, overrides: any = {}) {
    return {
        domainId: DOMAIN_ID,
        contestId: overrides.contestId ?? CONTEST_ID,
        uid,
        displayName: `User ${uid}`,
        joinedAt,
        ...overrides,
    };
}

function recordDoc(
    uid: number,
    pid: number,
    createdAt: Date,
    verdict: string,
    options: { id?: string; note?: string; updatedAt?: Date } = {},
) {
    const id = options.id ?? String(++seq).padStart(24, '0');
    return {
        _id: id,
        domainId: DOMAIN_ID,
        pid,
        uid,
        lang: 'python',
        code: '',
        judgeAt: null,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            createdAt,
            updatedAt: options.updatedAt ?? createdAt,
            ...(options.note ? { note: options.note } : {}),
        },
    };
}

async function boot(options: { devLocal?: boolean } = {}) {
    const store = new MemoryStore();
    const app = createApp({
        store,
        domainId: DOMAIN_ID,
        devLocal: options.devLocal === true,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
    });
    const info = await app.start();
    return { app, store, info };
}

async function seedContest(store: MemoryStore, contest: any, registrations: any[] = [], records: any[] = []) {
    await store.collection('codenavi.contests').insertOne(contest);
    for (const registration of registrations) {
        await store.collection('codenavi.contest.registrations').insertOne(registration);
    }
    for (const record of records) await store.collection('records').insertOne(record);
}

interface Sent {
    status: number;
    json: any;
    text: string;
    headers: Headers;
}

class ClientJar {
    cookie = '';
    csrfToken = '';
    readonly origin: string;

    constructor(origin: string) {
        this.origin = origin;
    }

    async req(
        method: string,
        path: string,
        body?: unknown,
        extraHeaders: Record<string, string> = {},
    ): Promise<Sent> {
        const headers: Record<string, string> = { ...extraHeaders };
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

    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }

    async become(role: string, id: number, name: string) {
        const changed = await this.req('POST', '/codenavi/api/v1/dev/role', { role, id, name });
        assert.equal(changed.status, 200);
        return this.session();
    }
}

function rowOf(rows: any[], uid: number) {
    return rows.find((row: any) => row.uid === uid);
}

// --- 9 boundary combinations: close offsets x scoreboard/page/export ---------

test('Phase 40: all 9 close-boundary combinations expose exact rows with zero leaked frozen verdicts', async () => {
    const { app, store, info } = await boot({ devLocal: true });
    try {
        const endAt = new Date('2026-12-28T12:00:00.000Z');
        const startAt = new Date(+endAt - 2 * 3600000);
        const freezeAt = new Date(+endAt - 3600000);
        const contest = contestDoc({ startAt, endAt, freezeAt });
        const joined = new Date(+startAt - 3600000);
        const registrations = [
            registrationDoc(1, joined),
            registrationDoc(2, joined),
            registrationDoc(3, joined),
        ];
        const records = [
            recordDoc(1, 1, new Date(+startAt + 10 * 60000), 'AC'),
            recordDoc(2, 1, new Date(+freezeAt + 10 * 60000), 'AC', { note: FROZEN_SENTINEL }),
            recordDoc(3, 1, endAt, 'AC', { note: END_SENTINEL }),
        ];
        await seedContest(store, contest, registrations, records);

        let clockNow = endAt;
        const originalScoreboard = app.service.contestScoreboard.bind(app.service);
        (app.service as any).contestScoreboard = (
            domainId: string,
            contestId: string,
            includeFrozenOut = false,
        ) => originalScoreboard(domainId, contestId, includeFrozenOut, clockNow);

        const guest = new ClientJar(info.origin);
        await guest.session();
        await guest.become('guest', 0, 'Guest');

        const base = `/codenavi/api/v1/contests/${CONTEST_ID}/scoreboard`;
        const offsets = [
            { offsetMs: -1, frozen: true, cutoffAt: freezeAt, hiddenUid2Solved: 0 },
            { offsetMs: 0, frozen: false, cutoffAt: endAt, hiddenUid2Solved: 1 },
            { offsetMs: 1, frozen: false, cutoffAt: endAt, hiddenUid2Solved: 1 },
        ];

        for (const boundary of offsets) {
            clockNow = new Date(+endAt + boundary.offsetMs);
            for (const surface of ['scoreboard', 'page', 'export'] as const) {
                const path = surface === 'scoreboard'
                    ? base
                    : surface === 'page'
                      ? `${base}?page=2&limit=1`
                      : `${base}/export`;
                const res = await guest.req('GET', path);
                const label = `${surface} @ endAt${boundary.offsetMs >= 0 ? '+' : ''}${boundary.offsetMs}ms`;
                assert.equal(res.status, 200, label);
                assert.equal(res.json.frozen, boundary.frozen, `${label} frozen`);
                assert.equal(res.json.cutoffAt, boundary.cutoffAt.toISOString(), `${label} cutoffAt`);
                assert.equal(res.text.includes(FROZEN_SENTINEL), false, `${label} must not leak frozen sentinel`);
                assert.equal(res.text.includes(END_SENTINEL), false, `${label} must not leak end sentinel`);

                if (surface === 'page') {
                    assert.equal(res.json.page, 2, `${label} page`);
                    assert.equal(res.json.limit, 1, `${label} limit`);
                    assert.equal(res.json.total, 3, `${label} total`);
                    assert.equal(res.json.participantCount, 3, `${label} participantCount`);
                    assert.equal(res.json.rows.length, 1, `${label} row count`);
                    assert.equal(res.json.hasMore, true, `${label} page 2 of 3 has a next page`);
                    const second = res.json.rows[0];
                    assert.equal(second.uid, 2, `${label} second row is uid 2`);
                    assert.equal(second.solved, boundary.hiddenUid2Solved, `${label} uid 2 solved`);
                    assert.equal(second.problems['1'].solved, boundary.hiddenUid2Solved === 1, `${label} uid 2 cell`);
                } else {
                    assert.equal(res.json.rows.length, 3, `${label} row count`);
                    assert.equal(rowOf(res.json.rows, 1).solved, 1, `${label} uid 1 pre-freeze AC`);
                    assert.equal(rowOf(res.json.rows, 2).solved, boundary.hiddenUid2Solved, `${label} uid 2`);
                    assert.equal(
                        rowOf(res.json.rows, 2).problems['1'].attempts,
                        boundary.hiddenUid2Solved,
                        `${label} uid 2 attempts`,
                    );
                    assert.equal(rowOf(res.json.rows, 3).solved, 0, `${label} receipt at endAt stays outside`);
                }
                assert.match(res.headers.get('etag') || '', /^".+"$/, `${label} quoted ETag`);
                assert.equal(typeof res.json.freezeVersion, 'string', `${label} freezeVersion`);
            }
        }
    } finally {
        await app.close();
    }
});

// --- export role gate -------------------------------------------------------

test('Phase 40: guest/learner ?full=true on export is denied and never reveals frozen verdicts', async () => {
    const { app, store, info } = await boot({ devLocal: true });
    try {
        const now = Date.now();
        const startAt = new Date(now - 2 * 3600000);
        const freezeAt = new Date(now - 3600000);
        const endAt = new Date(now + 3600000);
        const contest = contestDoc({ startAt, endAt, freezeAt, createdBy: 4 });
        const joined = new Date(now - 3 * 3600000);
        const registrations = [registrationDoc(1, joined), registrationDoc(2, joined)];
        const records = [
            recordDoc(1, 1, new Date(now - 90 * 60000), 'AC'),
            recordDoc(2, 1, new Date(now - 30 * 60000), 'AC', { note: FROZEN_SENTINEL }),
        ];
        await seedContest(store, contest, registrations, records);

        const guest = new ClientJar(info.origin);
        const learner = new ClientJar(info.origin);
        const outsider = new ClientJar(info.origin);
        const creator = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        for (const jar of [guest, learner, outsider, creator, admin]) await jar.session();
        await guest.become('guest', 0, 'Guest');
        await learner.become('learner', 2, 'Learner');
        await outsider.become('author', 9, 'Outsider');
        await creator.become('author', 4, 'Creator');

        const path = `/codenavi/api/v1/contests/${CONTEST_ID}/scoreboard/export`;

        // Public export is the frozen projection with zero leaked post-freeze verdicts.
        const publicExport = await guest.req('GET', path);
        assert.equal(publicExport.status, 200);
        assert.equal(publicExport.json.frozen, true);
        assert.equal(publicExport.json.projection.mode, 'public_frozen');
        assert.equal(publicExport.text.includes(FROZEN_SENTINEL), false);
        assert.equal(rowOf(publicExport.json.rows, 2).solved, 0);

        // ?full=true is staff-only: guest, learner and non-creator author all get 403.
        for (const jar of [guest, learner, outsider]) {
            const denied = await jar.req('GET', `${path}?full=true`);
            assert.equal(denied.status, 403);
            assert.equal(denied.json?.error?.code, 'PERMISSION_DENIED');
            assert.equal(denied.json?.rows, undefined);
            assert.equal(denied.json?.freezeVersion, undefined);
            assert.equal(denied.text.includes(FROZEN_SENTINEL), false);
            assert.equal(denied.text.includes('"solved":1'), false);
        }

        // Creator and admin may read the staff projection.
        for (const jar of [creator, admin]) {
            const full = await jar.req('GET', `${path}?full=true`);
            assert.equal(full.status, 200);
            assert.equal(full.json.frozen, false);
            assert.equal(full.json.projection.mode, 'staff_live');
            assert.equal(full.json.cutoffAt, endAt.toISOString());
            assert.equal(rowOf(full.json.rows, 2).solved, 1);
            assert.notEqual(full.json.freezeVersion, publicExport.json.freezeVersion);
        }
    } finally {
        await app.close();
    }
});

// --- pure domain separation and tie-break determinism -----------------------

test('Phase 40: selectVisibleRecords and computeStandingsFromRecords are separated and 6 permutations are deterministic', () => {
    const startAt = new Date('2026-01-01T10:00:00.000Z');
    const endAt = new Date('2026-01-01T12:00:00.000Z');
    const freezeAt = new Date('2026-01-01T10:20:00.000Z');
    const contest = contestDoc({ startAt, endAt, freezeAt, problemIds: [1, 2] });
    const joined = new Date(+startAt - 3600000);
    const registrations = [9, 8, 4, 2, 6, 1].map((uid) => ({
        uid,
        displayName: `User ${uid}`,
        joinedAt: joined,
    }));
    const atMinute = (minute: number) => new Date(+startAt + minute * 60000);
    const record = (uid: number, pid: number, minute: number, verdict: string, suffix: number) => ({
        _id: String(suffix).padStart(24, '0'),
        uid,
        pid,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict,
            createdAt: atMinute(minute),
            updatedAt: atMinute(minute),
        },
    });
    const records = [
        // uid 9: solved 2, penalty 50, lastAcceptedAt +40
        record(9, 1, 10, 'AC', 1),
        record(9, 2, 40, 'AC', 2),
        // uid 8: solved 1, penalty 25 (5 elapsed + 1 WA), lastAcceptedAt +5
        record(8, 1, 1, 'WA', 3),
        record(8, 1, 5, 'AC', 4),
        // uid 4: solved 1, penalty 25, lastAcceptedAt +25
        record(4, 1, 25, 'AC', 5),
        // uid 2 and uid 6 both solved 1, penalty 30, lastAcceptedAt +30
        record(2, 1, 30, 'AC', 6),
        record(6, 1, 30, 'AC', 7),
    ];

    // Viewer side: frozen public vs staff visible sets differ; scoring takes no viewer flag.
    const frozenNow = atMinute(30);
    const publicVisible = contestDomain.selectVisibleRecords(contest, records, frozenNow, false);
    const staffVisible = contestDomain.selectVisibleRecords(contest, records, frozenNow, true);
    assert.ok(publicVisible.length < staffVisible.length, 'public cutoff hides post-freeze records');
    assert.equal(publicVisible.every((entry: any) => +entry.codenavi.createdAt < +freezeAt), true);
    assert.equal(contestDomain.computeStandingsFromRecords.length, 3, 'scoring function takes no viewer/now flag');

    const publicRows = contestDomain.computeStandingsFromRecords(contest, registrations, publicVisible);
    const staffRows = contestDomain.computeStandingsFromRecords(contest, registrations, staffVisible);
    assert.deepEqual(
        publicRows,
        contestDomain.computeScoreboard(contest, registrations, records, frozenNow, false).rows,
    );
    assert.deepEqual(
        staffRows,
        contestDomain.computeScoreboard(contest, registrations, records, frozenNow, true).rows,
    );
    assert.equal(rowOf(publicRows, 9).solved, 1, 'post-freeze solve is hidden from public rows');
    assert.equal(rowOf(staffRows, 9).solved, 2, 'staff rows see the full replay');

    // After the close all records are visible and the approved tie-break is stable.
    const afterEnd = new Date(+endAt + 60000);
    const visible = contestDomain.selectVisibleRecords(contest, records, afterEnd, false);
    const expectedUids = [9, 8, 4, 2, 6, 1];
    const expectedRanks = [1, 2, 2, 4, 4, 6];
    const regOrders = [
        [0, 1, 2, 3, 4, 5],
        [5, 4, 3, 2, 1, 0],
        [1, 2, 3, 4, 5, 0],
        [2, 4, 0, 5, 1, 3],
        [3, 0, 5, 2, 4, 1],
        [4, 5, 1, 3, 0, 2],
    ];
    const recOrders = [
        [0, 1, 2, 3, 4, 5, 6],
        [6, 5, 4, 3, 2, 1, 0],
        [1, 2, 3, 4, 5, 6, 0],
        [3, 0, 6, 2, 5, 1, 4],
        [4, 2, 0, 6, 1, 5, 3],
        [5, 6, 2, 4, 0, 3, 1],
    ];
    for (let index = 0; index < 6; index += 1) {
        const regsPerm = regOrders[index].map((i) => registrations[i]);
        const recsPerm = recOrders[index].map((i) => records[i]);
        const rows = contestDomain.computeStandingsFromRecords(contest, regsPerm, recsPerm);
        assert.deepEqual(rows.map((row: any) => row.uid), expectedUids, `permutation ${index} uid order`);
        assert.deepEqual(rows.map((row: any) => row.rank), expectedRanks, `permutation ${index} ranks`);
        const viaScoreboard = contestDomain.computeScoreboard(contest, regsPerm, recsPerm, afterEnd, false);
        assert.deepEqual(viaScoreboard.rows, rows, `permutation ${index} facade parity`);
        assert.deepEqual(
            rows.map((row: any) => row.uid),
            contestDomain.computeStandingsFromRecords(contest, regsPerm, visible).map((row: any) => row.uid),
        );
    }
});

// --- versioned freeze cache, ETag/304, invalidation, pagination -------------

test('Phase 40: freezeVersion/ETag are audience-distinct, pagination-aware, 304-capable and invalidate on state change', async () => {
    const { app, store, info } = await boot({ devLocal: true });
    try {
        const now = Date.now();
        const startAt = new Date(now - 2 * 3600000);
        const freezeAt = new Date(now - 3600000);
        const endAt = new Date(now + 3600000);
        const contest = contestDoc({ startAt, endAt, freezeAt });
        const joined = new Date(now - 3 * 3600000);
        const registrations = [
            registrationDoc(1, joined),
            registrationDoc(2, joined),
            registrationDoc(3, joined),
        ];
        const record1 = recordDoc(1, 1, new Date(now - 90 * 60000), 'AC', { id: '500000000000000000000001' });
        const record2 = recordDoc(2, 1, new Date(now - 30 * 60000), 'AC', {
            id: '500000000000000000000002',
            note: FROZEN_SENTINEL,
        });
        await seedContest(store, contest, registrations, [record1, record2]);

        const guest = new ClientJar(info.origin);
        const admin = new ClientJar(info.origin);
        await guest.session();
        await admin.session();
        await guest.become('guest', 0, 'Guest');

        const scoreboardPath = `/codenavi/api/v1/contests/${CONTEST_ID}/scoreboard`;
        const exportPath = `${scoreboardPath}/export`;

        const publicBoard = await guest.req('GET', scoreboardPath);
        assert.equal(publicBoard.status, 200);
        assert.equal(publicBoard.json.frozen, true);
        assert.equal(publicBoard.json.projection.mode, 'public_frozen');
        assert.match(publicBoard.json.freezeVersion, /^fv1:public_frozen:/);
        const publicVersion = publicBoard.json.freezeVersion;
        const publicEtag = publicBoard.headers.get('etag') || '';
        assert.match(publicEtag, /^".+"$/);
        assert.equal(publicBoard.headers.get('cache-control'), 'private, no-cache');
        assert.match(publicBoard.headers.get('vary') || '', /Cookie/i);
        assert.match(publicBoard.headers.get('vary') || '', /Authorization/i);
        assert.equal(Object.hasOwn(publicBoard.json, 'page'), false, 'legacy shape omits page when unpaginated');
        assert.equal(Object.hasOwn(publicBoard.json, 'limit'), false);
        assert.equal(publicBoard.text.includes(FROZEN_SENTINEL), false);

        // Admin default view is the same public_frozen projection, full view is staff_live.
        const adminPublic = await admin.req('GET', scoreboardPath);
        assert.equal(adminPublic.json.freezeVersion, publicVersion);
        assert.equal(adminPublic.headers.get('etag'), publicEtag);
        const adminFull = await admin.req('GET', `${scoreboardPath}?full=true`);
        assert.equal(adminFull.status, 200);
        assert.equal(adminFull.json.frozen, false);
        assert.equal(adminFull.json.projection.mode, 'staff_live');
        assert.match(adminFull.json.freezeVersion, /^fv1:staff_live:/);
        assert.notEqual(adminFull.json.freezeVersion, publicVersion);
        assert.notEqual(adminFull.headers.get('etag'), publicEtag);
        assert.equal(adminFull.headers.get('cache-control'), 'private, no-store');
        assert.match(adminFull.headers.get('vary') || '', /Cookie/i);
        assert.match(adminFull.headers.get('vary') || '', /Authorization/i);

        // Export shares the projection ETag, sends an attachment Content-Disposition, and supports conditional 304.
        assert.equal(publicBoard.headers.get('content-disposition'), null);
        const publicExport = await guest.req('GET', exportPath);
        assert.equal(publicExport.status, 200);
        assert.equal(publicExport.json.freezeVersion, publicVersion);
        assert.equal(publicExport.headers.get('etag'), publicEtag);
        assert.equal(
            publicExport.headers.get('content-disposition'),
            `attachment; filename="codenavi-contest-${CONTEST_ID}-public.json"`,
        );
        const adminExport = await admin.req('GET', `${exportPath}?full=true`);
        assert.equal(adminExport.status, 200);
        assert.equal(adminExport.json.freezeVersion, adminFull.json.freezeVersion);
        assert.equal(adminExport.headers.get('etag'), adminFull.headers.get('etag'));
        assert.equal(
            adminExport.headers.get('content-disposition'),
            `attachment; filename="codenavi-contest-${CONTEST_ID}-staff.json"`,
        );

        // If-None-Match matches both exact and weak forms -> 304 cleanly.
        const notModified = await guest.req('GET', scoreboardPath, undefined, { 'If-None-Match': publicEtag });
        assert.equal(notModified.status, 304);
        assert.equal(notModified.text, '');
        assert.equal(notModified.headers.get('etag'), publicEtag);
        assert.equal(notModified.headers.get('cache-control'), 'private, no-cache');
        const weakNotModified = await guest.req('GET', exportPath, undefined, {
            'If-None-Match': `W/${publicEtag}`,
        });
        assert.equal(weakNotModified.status, 304);
        assert.equal(weakNotModified.headers.get('content-disposition'), null);
        const stale = await guest.req('GET', scoreboardPath, undefined, { 'If-None-Match': '"stale-etag"' });
        assert.equal(stale.status, 200);

        // Pagination slices rows and changes ETag while freezeVersion stays bound to state.
        const page1 = await guest.req('GET', `${scoreboardPath}?page=1&limit=1`);
        assert.equal(page1.status, 200);
        assert.equal(page1.json.page, 1);
        assert.equal(page1.json.limit, 1);
        assert.equal(page1.json.total, 3);
        assert.equal(page1.json.participantCount, 3);
        assert.equal(page1.json.rows.length, 1);
        assert.equal(page1.json.hasMore, true);
        assert.equal(page1.json.freezeVersion, publicVersion);
        assert.notEqual(page1.headers.get('etag'), publicEtag);
        const page2 = await guest.req('GET', `${scoreboardPath}?page=2&limit=1`);
        assert.equal(page2.json.rows.length, 1);
        assert.equal(page2.json.hasMore, true);
        assert.notEqual(page2.headers.get('etag'), page1.headers.get('etag'));
        const page3 = await guest.req('GET', `${scoreboardPath}?page=3&limit=1`);
        assert.equal(page3.json.rows.length, 1);
        assert.equal(page3.json.hasMore, false);
        for (const [query, code] of [
            ['?page=0', 'INVALID_PAGE'],
            ['?page=abc', 'INVALID_PAGE'],
            ['?limit=0', 'INVALID_LIMIT'],
            ['?limit=101', 'INVALID_LIMIT'],
        ] as const) {
            const invalid = await guest.req('GET', `${scoreboardPath}${query}`);
            assert.equal(invalid.status, 400, query);
            assert.equal(invalid.json?.error?.code, code, query);
        }

        // Contest state change (updatedAt) invalidates version + ETag and defeats old 304.
        await store.collection('codenavi.contests').updateOne(
            { _id: CONTEST_ID },
            { $set: { updatedAt: new Date(now + 5000) } },
        );
        const afterContestUpdate = await guest.req('GET', scoreboardPath, undefined, {
            'If-None-Match': publicEtag,
        });
        assert.equal(afterContestUpdate.status, 200);
        assert.notEqual(afterContestUpdate.json.freezeVersion, publicVersion);
        assert.notEqual(afterContestUpdate.headers.get('etag'), publicEtag);
        const stateVersion = afterContestUpdate.json.freezeVersion;
        const stateEtag = afterContestUpdate.headers.get('etag');

        // Record state change (rejudge-style verdict mutation) invalidates again.
        await store.collection('records').updateOne(
            { _id: record1._id },
            { $set: { 'codenavi.verdict': 'WA', 'codenavi.updatedAt': new Date(now + 6000), 'codenavi.generation': 2 } },
        );
        const afterRecordChange = await guest.req('GET', scoreboardPath, undefined, {
            'If-None-Match': stateEtag,
        });
        assert.equal(afterRecordChange.status, 200);
        assert.notEqual(afterRecordChange.json.freezeVersion, stateVersion);
        assert.notEqual(afterRecordChange.headers.get('etag'), stateEtag);
        assert.equal(rowOf(afterRecordChange.json.rows, 1).solved, 0, 'rejudged record flows into projection');
        const recordVersion = afterRecordChange.json.freezeVersion;

        // Freeze cutoff change invalidates too.
        await store.collection('codenavi.contests').updateOne(
            { _id: CONTEST_ID },
            { $set: { freezeAt: new Date(+freezeAt + 1000) } },
        );
        const afterFreezeChange = await guest.req('GET', scoreboardPath);
        assert.notEqual(afterFreezeChange.json.freezeVersion, recordVersion);
        assert.equal(afterFreezeChange.json.cutoffAt, new Date(+freezeAt + 1000).toISOString());

        // Contest list pagination preserves the default shape and pages the rest.
        for (const offsetMinutes of [30, 60]) {
            const start = new Date(now + offsetMinutes * 60000);
            await seedContest(store, contestDoc({
                _id: offsetMinutes === 30
                    ? '55555555-5555-4555-8555-555555555555'
                    : '66666666-6666-4666-8666-666666666666',
                title: `Extra ${offsetMinutes}`,
                startAt: start,
                endAt: new Date(+start + 3600000),
                freezeAt: null,
                createdBy: 1,
                createdAt: start,
                updatedAt: start,
            }));
        }
        const listDefault = await guest.req('GET', '/codenavi/api/v1/contests');
        assert.equal(listDefault.status, 200);
        assert.ok(Array.isArray(listDefault.json.items));
        assert.ok(listDefault.json.total >= 3);
        assert.equal(Object.hasOwn(listDefault.json, 'page'), false);
        assert.equal(Object.hasOwn(listDefault.json, 'limit'), false);
        assert.equal(Object.hasOwn(listDefault.json, 'hasMore'), false);
        const total = listDefault.json.total;
        const listPage1 = await guest.req('GET', '/codenavi/api/v1/contests?page=1&limit=2');
        assert.equal(listPage1.status, 200);
        assert.equal(listPage1.json.items.length, 2);
        assert.equal(listPage1.json.page, 1);
        assert.equal(listPage1.json.limit, 2);
        assert.equal(listPage1.json.total, total);
        assert.equal(listPage1.json.hasMore, total > 2);
        const listPage2 = await guest.req('GET', '/codenavi/api/v1/contests?page=2&limit=2');
        assert.equal(listPage2.status, 200);
        assert.equal(listPage2.json.page, 2);
        assert.equal(listPage2.json.items.length, Math.max(0, Math.min(2, total - 2)));
        assert.equal(listPage2.json.hasMore, 2 + listPage2.json.items.length < total);
        for (const [query, code] of [
            ['?page=0', 'INVALID_PAGE'],
            ['?limit=101', 'INVALID_LIMIT'],
        ] as const) {
            const invalid = await guest.req('GET', `/codenavi/api/v1/contests${query}`);
            assert.equal(invalid.status, 400, query);
            assert.equal(invalid.json?.error?.code, code, query);
        }
    } finally {
        await app.close();
    }
});
