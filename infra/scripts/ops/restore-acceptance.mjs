#!/usr/bin/env node
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fixtureAccessError, fixturePathKind } from '../lib/restore-fixture.mjs';

const DEFAULT_PROBLEM_ID = 41;

function usage() {
    console.error('Usage: restore-acceptance.mjs prepare <origin> <fixture.json> | verify <origin> <fixture.json> [--execute-smoke]');
    process.exit(2);
}

function fail(message, details) {
    const suffix = details === undefined ? '' : ` ${JSON.stringify(details)}`;
    console.error(`RESTORE_ACCEPTANCE_FAIL: ${message}${suffix}`);
    process.exit(1);
}

function assert(condition, message, details) {
    if (!condition) fail(message, details);
}

function argFlag(name) {
    return process.argv.includes(`--${name}`);
}

async function lstatIfExists(path) {
    try {
        return await lstat(path);
    } catch (error) {
        if (error?.code === 'ENOENT') return null;
        throw error;
    }
}

async function assertNewFixturePath(fixturePath) {
    const existing = await lstatIfExists(fixturePath);
    assert(existing === null, 'refusing to overwrite existing fixture path', {
        path: fixturePath,
        kind: existing ? fixturePathKind(existing) : 'missing',
    });
}

async function readPrivateFixture(fixturePath) {
    const info = await lstatIfExists(fixturePath);
    const problem = fixtureAccessError(info);
    if (problem) {
        fail(problem, {
            path: fixturePath,
            ...(info ? { kind: fixturePathKind(info), mode: (info.mode & 0o777).toString(8).padStart(4, '0') } : {}),
        });
    }
    return readFile(fixturePath, 'utf8');
}

class ApiClient {
    constructor(origin) {
        const url = new URL(origin);
        this.origin = url.origin;
        this.base = `${this.origin}/codenavi/api/v1`;
        this.cookie = '';
        this.csrfToken = '';
    }

    capture(res) {
        const cookie = res.headers.get('set-cookie');
        if (cookie && cookie.startsWith('codenavi_sid=')) this.cookie = cookie.split(';')[0];
    }

    async request(method, path, body, expected = [200]) {
        const headers = { accept: 'application/json' };
        if (this.cookie) headers.cookie = this.cookie;
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            headers.origin = this.origin;
            headers['sec-fetch-site'] = 'same-origin';
            if (this.csrfToken) headers['x-codenavi-csrf'] = this.csrfToken;
        }
        const res = await fetch(`${this.base}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        this.capture(res);
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = { parseError: true, text: text.slice(0, 200) };
        }
        if (json?.csrfToken) this.csrfToken = json.csrfToken;
        if (!expected.includes(res.status)) {
            fail(`unexpected HTTP status for ${method} ${path}`, { expected, actual: res.status, body: json });
        }
        return json;
    }

    async init() {
        return this.request('GET', '/auth/session');
    }

    get(path, expected = [200]) {
        return this.request('GET', path, undefined, expected);
    }

    post(path, body, expected = [200]) {
        return this.request('POST', path, body, expected);
    }

    async login(username, password) {
        await this.init();
        const result = await this.post('/auth/login', { username, password });
        assert(result?.ok === true, 'login did not return ok');
        return result;
    }

    async register(username, displayName, password) {
        await this.init();
        const result = await this.post('/auth/register', { username, displayName, password }, [201]);
        assert(result?.ok === true, 'register did not return ok');
        return result;
    }
}

function password() {
    return `restore-${randomBytes(18).toString('base64url')}`;
}

async function waitFinished(client, recordId, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
        last = await client.get(`/submissions/${recordId}`);
        if (last.lifecycle === 'finished') return last;
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
    fail('record did not finish before deadline', { recordId, last });
}

async function referenceSource() {
    const manifest = JSON.parse(await readFile(resolve(import.meta.dirname, '../../../content/problems/system-design/01-viral-blog-launch/problem.json'), 'utf8'));
    const source = manifest?.referenceSolutions?.sysdesign_sim;
    assert(typeof source === 'string' && source.length > 100, 'system design reference source unavailable');
    return source;
}

async function prepare(origin, fixturePath) {
    await assertNewFixturePath(fixturePath);
    const suffix = randomBytes(3).toString('hex');
    const ownerName = `restore-owner-${suffix}`;
    const otherName = `restore-other-${suffix}`;
    const fixture = {
        version: 1,
        createdAt: new Date().toISOString(),
        problemId: DEFAULT_PROBLEM_ID,
        ownerUsername: ownerName,
        otherUsername: otherName,
        ownerPassword: password(),
        otherPassword: password(),
        adminUsername: 'admin',
        adminPassword: process.env.CODENAVI_RESTORE_ADMIN_PASSWORD || '',
        sourceDigestSource: 'content/problems/system-design/01-viral-blog-launch referenceSolutions.sysdesign_sim',
    };
    assert(fixture.adminPassword.length >= 12, 'CODENAVI_RESTORE_ADMIN_PASSWORD is required for prepare');

    const owner = new ApiClient(origin);
    const other = new ApiClient(origin);
    await owner.register(ownerName, 'Restore Owner', fixture.ownerPassword);
    await other.register(otherName, 'Restore Other', fixture.otherPassword);

    const problem = await owner.get(`/catalog/problems/${fixture.problemId}`);
    assert(problem?.revisionId, 'fixture problem is not published', problem);
    assert(problem.mode === 'system_design', 'fixture problem is not system_design', problem);
    fixture.revisionId = problem.revisionId;
    fixture.expectedTitle = problem.title;

    await owner.post(`/catalog/problems/${fixture.problemId}/bookmark`, { bookmarked: true });
    const source = await referenceSource();
    const submitted = await owner.post('/submissions', {
        problemId: fixture.problemId,
        revisionId: fixture.revisionId,
        runtimeId: 'sysdesign_sim',
        source,
        idempotencyKey: `restore-${suffix}`,
    }, [202]);
    assert(submitted?.recordId, 'submission did not return recordId', submitted);
    const finished = await waitFinished(owner, submitted.recordId);
    assert(finished.verdict === 'AC', 'fixture reference submission is not AC', finished);
    fixture.recordId = submitted.recordId;
    fixture.expectedSource = source;
    fixture.expectedStars = finished.stars || 0;
    fixture.idempotencyKey = `restore-${suffix}`;

    try {
        await mkdir(dirname(fixturePath), { recursive: true, mode: 0o700 });
    } catch (error) {
        fail('cannot create fixture parent directory', { code: error?.code || 'UNKNOWN' });
    }
    await assertNewFixturePath(fixturePath);
    try {
        await writeFile(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, {
            encoding: 'utf8',
            mode: 0o600,
            flag: 'wx',
        });
    } catch (error) {
        if (error?.code === 'EEXIST') fail('refusing to overwrite existing fixture path', { path: fixturePath });
        fail('cannot write private fixture', { code: error?.code || 'UNKNOWN' });
    }
    console.log(JSON.stringify({
        event: 'restore-acceptance-fixture-ready',
        fixturePath,
        problemId: fixture.problemId,
        revisionId: fixture.revisionId,
        recordId: fixture.recordId,
    }));
}

async function verify(origin, fixturePath) {
    const fixture = JSON.parse(await readPrivateFixture(fixturePath));
    assert(fixture.version === 1, 'unsupported fixture version');
    for (const key of ['problemId', 'revisionId', 'recordId', 'ownerUsername', 'otherUsername', 'ownerPassword', 'otherPassword', 'adminPassword', 'expectedSource']) {
        assert(fixture[key], `fixture missing ${key}`);
    }

    const owner = new ApiClient(origin);
    const other = new ApiClient(origin);
    const admin = new ApiClient(origin);
    await owner.login(fixture.ownerUsername, fixture.ownerPassword);
    await other.login(fixture.otherUsername, fixture.otherPassword);
    await admin.login(fixture.adminUsername || 'admin', fixture.adminPassword);

    const problem = await owner.get(`/catalog/problems/${fixture.problemId}`);
    assert(problem.revisionId === fixture.revisionId, 'active revision changed or missing after restore', { expected: fixture.revisionId, actual: problem.revisionId });
    assert(problem.progress === 'solved', 'owner progress was not restored as solved', problem);
    assert(problem.bookmarked === true, 'owner bookmark was not restored', problem);
    assert((problem.bestStars || 0) >= Math.max(1, fixture.expectedStars || 1), 'system design bestStars was not restored', problem);

    const history = await owner.get(`/submissions?problemId=${fixture.problemId}`);
    const historyItem = (history.items || []).find((item) => item.recordId === fixture.recordId);
    assert(historyItem, 'restored history does not contain fixture record', history);
    assert(historyItem.verdict === 'AC', 'restored history verdict is not AC', historyItem);

    const detail = await owner.get(`/submissions/${fixture.recordId}`);
    assert(detail.source === fixture.expectedSource, 'restored record source differs', { recordId: fixture.recordId });
    assert(detail.verdict === 'AC', 'restored record verdict is not AC', detail);

    const denied = await other.request('GET', `/submissions/${fixture.recordId}`, undefined, [404]);
    assert(denied?.error?.code === 'RECORD_NOT_FOUND', 'cross-user record ACL did not fail closed', denied);

    const privateRevision = await admin.get(`/authoring/problems/${fixture.problemId}/revisions/${fixture.revisionId}`);
    assert(privateRevision?.digest && privateRevision.manifest, 'admin private revision read failed', privateRevision);
    const exported = await admin.get(`/authoring/problems/${fixture.problemId}/revisions/${fixture.revisionId}/export?full=true`);
    assert(exported?.manifest, 'admin full export did not return manifest', exported);
    assert(
        Array.isArray(exported.manifest.systemDesign?.hiddenWaves) && exported.manifest.systemDesign.hiddenWaves.length > 0,
        'full export does not preserve private hidden waves',
    );
    const exportDenied = await other.request('GET', `/authoring/problems/${fixture.problemId}/revisions/${fixture.revisionId}/export?full=true`, undefined, [403]);
    assert(exportDenied?.error?.code === 'PERMISSION_DENIED', 'learner full export ACL did not fail closed', exportDenied);

    let smoke = null;
    if (argFlag('execute-smoke')) {
        const suffix = randomBytes(3).toString('hex');
        const submitted = await owner.post('/submissions', {
            problemId: fixture.problemId,
            revisionId: fixture.revisionId,
            runtimeId: 'sysdesign_sim',
            source: fixture.expectedSource,
            idempotencyKey: `restore-smoke-${suffix}`,
        }, [202]);
        smoke = await waitFinished(owner, submitted.recordId);
        assert(smoke.verdict === 'AC', 'post-restore execution smoke is not AC', smoke);
    }

    console.log(JSON.stringify({
        event: 'restore-acceptance-passed',
        problemId: fixture.problemId,
        revisionId: fixture.revisionId,
        recordId: fixture.recordId,
        aclChecks: ['cross-user-record-404', 'learner-full-export-403'],
        progress: problem.progress,
        bookmarked: problem.bookmarked,
        bestStars: problem.bestStars,
        executeSmoke: smoke ? { recordId: smoke.recordId, verdict: smoke.verdict } : 'not-run',
    }));
}

const [mode, origin, fixturePath] = process.argv.slice(2);
if (!['prepare', 'verify'].includes(mode) || !origin || !fixturePath) usage();
if (mode === 'prepare') await prepare(origin, resolve(fixturePath));
else await verify(origin, resolve(fixturePath));
