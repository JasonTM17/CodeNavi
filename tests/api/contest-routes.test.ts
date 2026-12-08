import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleContestApi, type ContestRouteContext } from '../../apps/api/src/modules/contest/routes.ts';
import { buildUser } from '../../apps/api/src/domain/constants.ts';

const CONTEST_ID = 'a'.repeat(24);
const CANNED_BODY = { title: 'fixture' };

interface Call {
    operation: string;
    args: unknown[];
}

function setup(overrides: Partial<ContestRouteContext> = {}) {
    const calls: Call[] = [];
    const reads: number[] = [];
    const sends: Array<{ status: number; body: unknown }> = [];

    const record = (operation: string) => async (...args: unknown[]) => {
        calls.push({ operation, args });
        return { operation };
    };

    const ctx: ContestRouteContext = {
        method: 'GET',
        path: '/contests',
        url: new URL('http://localhost/codenavi/api/v1/contests'),
        user: buildUser(1, 'Tester', 'admin'),
        domainId: 'test-domain',
        readJsonBody: async (maxBytes: number) => {
            reads.push(maxBytes);
            return CANNED_BODY;
        },
        sendJson: (status: number, body: unknown) => {
            sends.push({ status, body });
        },
        contests: {
            create: record('create'),
            list: record('list'),
            get: record('get'),
            publish: record('publish'),
            archive: record('archive'),
            register: record('register'),
            standings: record('standings'),
        },
        ...overrides,
    };
    return { ctx, calls, reads, sends };
}

test('unknown path returns false without reading a body or sending a response', async () => {
    const { ctx, calls, reads, sends } = setup({
        path: '/problems',
        method: 'POST',
    });
    assert.equal(await handleContestApi(ctx), false);
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, []);
});

test('GET /contests calls list and sends 200', async () => {
    const { ctx, calls, reads, sends } = setup();
    assert.equal(await handleContestApi(ctx), true);
    assert.deepEqual(calls.map((call) => call.operation), ['list']);
    assert.deepEqual(calls[0].args, ['test-domain', ctx.user]);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, [{ status: 200, body: { operation: 'list' } }]);
});

test('POST /contests reads the bounded body, calls create and sends 201', async () => {
    const { ctx, calls, reads, sends } = setup({ method: 'POST' });
    assert.equal(await handleContestApi(ctx), true);
    assert.deepEqual(reads, [64 * 1024]);
    assert.deepEqual(calls.map((call) => call.operation), ['create']);
    assert.deepEqual(calls[0].args, ['test-domain', ctx.user, CANNED_BODY]);
    assert.deepEqual(sends, [{ status: 201, body: { operation: 'create' } }]);
});

test('GET standings without view uses the public view', async () => {
    const { ctx, calls, sends } = setup({
        path: `/contests/${CONTEST_ID}/standings`,
        url: new URL(`http://localhost/codenavi/api/v1/contests/${CONTEST_ID}/standings`),
    });
    assert.equal(await handleContestApi(ctx), true);
    assert.deepEqual(calls, [{ operation: 'standings', args: ['test-domain', ctx.user, CONTEST_ID, 'public'] }]);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].status, 200);
});

test('GET standings?view=live uses the live view', async () => {
    const { ctx, calls, sends } = setup({
        path: `/contests/${CONTEST_ID}/standings`,
        url: new URL(`http://localhost/codenavi/api/v1/contests/${CONTEST_ID}/standings?view=live`),
    });
    assert.equal(await handleContestApi(ctx), true);
    assert.deepEqual(calls, [{ operation: 'standings', args: ['test-domain', ctx.user, CONTEST_ID, 'live'] }]);
    assert.equal(sends.length, 1);
    assert.equal(sends[0].status, 200);
});

test('GET standings with an unknown view fails without calling standings', async () => {
    const { ctx, calls, reads, sends } = setup({
        path: `/contests/${CONTEST_ID}/standings`,
        url: new URL(`http://localhost/codenavi/api/v1/contests/${CONTEST_ID}/standings?view=secret`),
    });
    await assert.rejects(() => handleContestApi(ctx), {
        code: 'INVALID_CONTEST_VIEW',
        status: 400,
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, []);
});

test('POST publish with a malformed id fails without calling publish', async () => {
    const { ctx, calls, reads, sends } = setup({
        method: 'POST',
        path: '/contests/not-an-id/publish',
    });
    await assert.rejects(() => handleContestApi(ctx), {
        code: 'CONTEST_NOT_FOUND',
    });
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, []);
});

test('POST publish rejects an unexpected field without calling publish', async () => {
    const { ctx, calls, sends } = setup({
        method: 'POST',
        path: `/contests/${CONTEST_ID}/publish`,
        readJsonBody: async () => ({ revisionId: 'nope' }),
    });
    await assert.rejects(() => handleContestApi(ctx), { code: 'UNEXPECTED_FIELD', status: 400 });
    assert.deepEqual(calls, []);
    assert.deepEqual(sends, []);
});

test('a longer action path is not parsed as GET /contests/:id', async () => {
    const { ctx, calls, reads, sends } = setup({
        method: 'GET',
        path: `/contests/${CONTEST_ID}/publish`,
        url: new URL(`http://localhost/codenavi/api/v1/contests/${CONTEST_ID}/publish`),
    });
    assert.equal(await handleContestApi(ctx), false);
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
    assert.deepEqual(sends, []);
});
