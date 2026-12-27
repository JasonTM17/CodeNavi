import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { deflateRawSync } from 'node:zlib';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore } from '../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');
const contestDomain = require('../../apps/api/src/domain/contest.cjs');
const { crc32 } = require('../../apps/api/src/domain/archive.cjs');

/**
 * S3 untrusted-content boundary tests.
 *
 * Documented policy under test (see docs/audit/security-findings.md, docs/system-design-engine.md,
 * apps/web/src/core/ui/dom.mjs MARKDOWN_ALLOWED):
 *  - the API only ever answers with JSON (`application/json` + `nosniff`); user text is stored and
 *    echoed verbatim as JSON string data, never as HTML;
 *  - the client renders text through textContent (`el`/`pre`) and a markdown whitelist that forbids
 *    script/img/svg/iframe/on* attributes and non-https links;
 *  - authoring import is a bounded single-manifest archive that is never extracted to disk.
 */

const ADMIN_PASSWORD = 'bootstrap password with enough length';
const DOMAIN_ID = 'default';
const API = '/codenavi/api/v1';

const SCRIPT = '<script>alert(1)</script>';
const IMG = '<img src=x onerror=alert(1)>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
const JS_URL = '<a href="javascript:alert(1)">click</a>';
const ENTITY = '&lt;script&gt;';
const MARKUP = [SCRIPT, IMG, SVG, JS_URL, ENTITY].join('\n\n');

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

    async session() {
        const res = await this.req('GET', `${API}/session`);
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

function manifest(overrides: Record<string, any> = {}) {
    return {
        contractVersion: 1,
        title: 'Cộng hai số',
        statement: { vi: 'Tính tổng hai số nguyên.', en: 'Add two integers.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['arithmetic'],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 128,
            pids: 16,
            outputBytes: 100000,
            compileMs: 10000,
            maxSourceBytes: 10000,
        },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: '2 3', expected: '5', explanation: '2 + 3 = 5' }],
        testcases: [{ id: 'private-1', input: '314 159', expected: '473', hidden: true }],
        starterCode: { python: '# Viết lời giải' },
        referenceSolutions: { python: 'print(sum(map(int,input().split())))' },
        mutantSolutions: { python: ['print(0)'] },
        provenance: { author: 'CodeNavi', license: 'CC-BY-4.0', origin: 'original' },
        ...overrides,
    };
}

/** Minimal single-entry ZIP builder mirroring the importer's accepted frame. */
function zip(input: string, name = 'manifest.json', attrs = 0) {
    const raw = Buffer.from(input);
    const data = deflateRawSync(raw);
    const filename = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(attrs >>> 0, 38);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + filename.length, 12);
    end.writeUInt32LE(local.length + filename.length + data.length, 16);
    return Buffer.concat([local, filename, data, central, filename, end]);
}

/** Seeds a published problem row so contests, catalog reads and guest projections have data. */
async function seedPublishedProblem(store: MemoryStore, docId: number, manifestValue: any, hidden = false) {
    const now = new Date();
    await store.collection('problems').insertOne({
        _id: `problem-${docId}`,
        domainId: DOMAIN_ID,
        docId,
        title: manifestValue.title,
        content: manifestValue.statement.vi,
        tag: manifestValue.tags,
        hidden,
        owner: 1,
        codenavi: { managed: true },
        createdAt: now,
    });
    await store.collection('codenavi.revisions').insertOne({
        _id: `revision-${docId}`,
        domainId: DOMAIN_ID,
        problemId: docId,
        manifest: manifestValue,
        digest: domain.digest(manifestValue),
        status: 'published',
        createdBy: 1,
        createdAt: now,
        publishedAt: now,
    });
    await store.collection('codenavi.publications').insertOne({
        domainId: DOMAIN_ID,
        problemId: docId,
        revisionId: `revision-${docId}`,
        digest: domain.digest(manifestValue),
        epoch: 1,
        updatedAt: now,
    });
}

function assertJsonNotHtml(res: any, label: string) {
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8', `${label}: JSON only`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `${label}: nosniff`);
    assert.equal(res.text.includes('<!DOCTYPE html'), false, `${label}: no HTML document`);
    assert.equal(res.text.includes('<html'), false, `${label}: no HTML root element`);
    assert.equal(res.text.startsWith('{') && res.text.endsWith('}'), true, `${label}: JSON envelope`);
}

async function adminClient(origin: string) {
    const admin = new ClientJar(origin);
    await admin.session();
    const login = await admin.req('POST', `${API}/auth/login`, { username: 'admin', password: ADMIN_PASSWORD });
    assert.equal(login.status, 200, 'bootstrap admin login');
    admin.csrfToken = login.json.csrfToken;
    return admin;
}

test('untrusted markup in problem statement and editorial is stored verbatim and only leaves the API as JSON data', async () => {
    const store = new MemoryStore();
    const app = createApp({
        store,
        devLocal: false,
        seedProblems: false,
        worker: false,
        port: 0,
        bootstrapAdminPassword: ADMIN_PASSWORD,
    });
    const info = await app.start();
    try {
        const admin = await adminClient(info.origin);
        const hostileTitle = `Probe ${SCRIPT}`;
        const hostile = manifest({
            title: hostileTitle,
            statement: { vi: MARKUP, en: MARKUP },
            editorial: { vi: MARKUP, en: MARKUP },
        });

        const created = await admin.req('POST', `${API}/authoring/problems`, { manifest: hostile });
        assert.equal(created.status, 201);
        const { problemId, revisionId } = created.json;

        const preview = await admin.req(
            'GET',
            `${API}/authoring/problems/${problemId}/revisions/${revisionId}/preview`,
        );
        assert.equal(preview.status, 200);
        assertJsonNotHtml(preview, 'revision preview');

        // Exact current policy: no server-side HTML sanitizer/escaping exists on this path.
        assert.equal(preview.json.title, hostileTitle);
        assert.equal(preview.json.statement.vi, MARKUP);
        assert.equal(preview.json.statement.en, MARKUP);
        assert.equal(preview.json.editorial.vi, MARKUP);
        assert.equal(preview.json.editorial.en, MARKUP);
        assert.equal(JSON.parse(preview.text).statement.vi, MARKUP);

        // Markup survives only inside JSON string values, so a browser cannot parse it as markup.
        assert.equal(preview.text.includes(SCRIPT), true);
        assert.equal(preview.text.includes('javascript:'), true);
        assert.equal(typeof preview.json.statement.vi, 'string');

        // Editorial is public for solved or unsolved viewers by documented policy
        // (docs/system-design-engine.md), not gated on solve state.
        assert.equal(preview.json.progress, 'unattempted');
        assert.equal(Boolean(preview.json.editorial), true);
    } finally {
        await app.close();
    }
});

test('display names, contest text and clarification text carry hostile characters as data and stay bounded', async () => {
    const store = new MemoryStore();
    const app = createApp({
        store,
        devLocal: false,
        seedProblems: false,
        worker: false,
        port: 0,
        bootstrapAdminPassword: ADMIN_PASSWORD,
    });
    const info = await app.start();
    try {
        const guest = new ClientJar(info.origin);
        await guest.session();

        const hostileName = `Probe\u202eName\u0007${SCRIPT}`;
        const registered = await guest.req('POST', `${API}/auth/register`, {
            username: 'markup.learner',
            password: 'a sufficiently long learner password',
            displayName: hostileName,
        });
        assert.equal(registered.status, 201);
        assertJsonNotHtml(registered, 'register');
        // Stored and echoed verbatim: bidi override, control character and markup are data.
        assert.equal(registered.json.user.name, hostileName);
        assert.equal(registered.text.includes(SCRIPT), true);
        guest.csrfToken = registered.json.csrfToken;

        const session = await guest.req('GET', `${API}/session`);
        assert.equal(session.status, 200);
        assertJsonNotHtml(session, 'session');
        assert.equal(session.json.user.name, hostileName);

        // Very long display name is bounded by the existing 64-character slice.
        const longClient = new ClientJar(info.origin);
        await longClient.session();
        const longName = await longClient.req('POST', `${API}/auth/register`, {
            username: 'long.name',
            password: 'a sufficiently long learner password',
            displayName: 'N'.repeat(500),
        });
        assert.equal(longName.status, 201);
        assert.equal(longName.json.user.name.length, 64);

        // Markup/control characters cannot be smuggled through the username field.
        const badUserClient = new ClientJar(info.origin);
        await badUserClient.session();
        const badUsername = await badUserClient.req('POST', `${API}/auth/register`, {
            username: '<script>',
            password: 'a sufficiently long learner password',
        });
        assert.equal(badUsername.status, 400);
        assert.equal(badUsername.json.error.code, 'INVALID_USERNAME');

        const admin = await adminClient(info.origin);
        await seedPublishedProblem(store, 1, domain.validateManifest(manifest()));
        const contestDescription = `${IMG}\n\n${JS_URL}`;
        const contest = await admin.req('POST', `${API}/contests`, {
            title: `Probe \u202e${SCRIPT}`,
            description: contestDescription,
            problemIds: [1],
            startAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
            endAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        });
        assert.equal(contest.status, 201);
        const contestId = contest.json.contestId;
        assert.equal(contest.json.description, contestDescription);

        // Guest reads the same text back as JSON data.
        const detail = await new ClientJar(info.origin).req('GET', `${API}/contests/${contestId}`);
        assert.equal(detail.status, 200);
        assertJsonNotHtml(detail, 'contest detail');
        assert.equal(detail.json.description, contestDescription);
        assert.equal(detail.json.title, `Probe \u202e${SCRIPT}`);

        // Clarification text: the HTTP DTO validator (called by the controller) trims, caps at 2000
        // bytes and keeps hostile characters as text; oversize and unknown fields fail before use.
        assert.deepEqual(contestDomain.validateClarificationPayload({ body: `  ${IMG}  ` }), {
            body: IMG,
            kind: 'question',
        });
        assert.throws(
            () => contestDomain.validateClarificationPayload({ body: 'x'.repeat(2001) }),
            (error: any) => error.code === 'INVALID_CLARIFICATION_BODY',
        );
        assert.throws(
            () => contestDomain.validateClarificationPayload({ body: 'ok', html: SCRIPT }),
            (error: any) => error.code === 'UNEXPECTED_FIELD',
        );
        assert.throws(
            () => contestDomain.validateClarificationPayload({ body: '   ' }),
            (error: any) => error.code === 'INVALID_CLARIFICATION_BODY',
        );
    } finally {
        await app.close();
    }
});

test('authoring import rejects oversized, wrong-extension, traversal and symlink archives before any write', async () => {
    const store = new MemoryStore();
    const app = createApp({
        store,
        devLocal: false,
        seedProblems: false,
        worker: false,
        port: 0,
        bootstrapAdminPassword: ADMIN_PASSWORD,
    });
    const info = await app.start();
    try {
        const admin = await adminClient(info.origin);
        const created = await admin.req('POST', `${API}/authoring/problems`, { manifest: manifest() });
        assert.equal(created.status, 201);
        const problemId = created.json.problemId;
        const revisions = () => app.service.revisions.countDocuments({ domainId: DOMAIN_ID, problemId });
        assert.equal(await revisions(), 1, 'only the initial draft exists');
        const before = await store.collection('problems').findOne({ domainId: DOMAIN_ID, docId: problemId });
        const importPath = `${API}/authoring/problems/${problemId}/import`;

        const cases: Array<{ label: string; body: unknown; status: number; code: string }> = [
            {
                label: 'archive base64 over the 8 MiB budget',
                body: { archiveBase64: 'A'.repeat(Math.ceil((8 * 1024 * 1024 * 4) / 3) + 64) },
                status: 413,
                code: 'INVALID_ARCHIVE_SIZE',
            },
            {
                label: 'traversal entry ..',
                body: { archiveBase64: zip('{}', '../manifest.json').toString('base64') },
                status: 400,
                code: 'UNSAFE_ARCHIVE_PATH',
            },
            {
                label: 'absolute path entry',
                body: { archiveBase64: zip('{}', '/manifest.json').toString('base64') },
                status: 400,
                code: 'UNSAFE_ARCHIVE_PATH',
            },
            {
                label: 'backslash traversal entry',
                body: { archiveBase64: zip('{}', '..\\manifest.json').toString('base64') },
                status: 400,
                code: 'UNSAFE_ARCHIVE_PATH',
            },
            {
                label: 'symlink entry',
                body: { archiveBase64: zip('{}', 'manifest.json', 0xa1ff0000).toString('base64') },
                status: 400,
                code: 'ARCHIVE_SYMLINK',
            },
            {
                label: 'wrong extension notes.txt',
                body: { archiveBase64: zip('{"contractVersion":1}', 'notes.txt').toString('base64') },
                status: 400,
                code: 'MANIFEST_ONLY_ARCHIVE_REQUIRED',
            },
            {
                label: 'wrong extension payload.svg (no SVG upload surface)',
                body: { archiveBase64: zip('{"contractVersion":1}', 'payload.svg').toString('base64') },
                status: 400,
                code: 'MANIFEST_ONLY_ARCHIVE_REQUIRED',
            },
            {
                label: 'unknown envelope fields',
                body: { manifest: manifest(), extra: SCRIPT },
                status: 400,
                code: 'INVALID_IMPORT',
            },
        ];

        for (const item of cases) {
            const res = await admin.req('POST', importPath, item.body);
            assert.equal(res.status, item.status, `${item.label}: status`);
            assert.equal(res.json.error.code, item.code, `${item.label}: error code`);
            assertJsonNotHtml(res, item.label);
            assert.equal(await revisions(), 1, `${item.label}: no partial revision write`);
            const after = await store.collection('problems').findOne({ domainId: DOMAIN_ID, docId: problemId });
            assert.equal(after.title, before.title, `${item.label}: problem doc untouched`);
        }

        // A manifest over the 4 MiB canonical budget is rejected before persistence as well.
        const oversizedManifest = manifest({ statement: { vi: 'A'.repeat(4 * 1024 * 1024 + 1024) } });
        const oversized = await admin.req('POST', `${API}/authoring/problems`, { manifest: oversizedManifest });
        assert.equal(oversized.status, 413);
        assert.equal(oversized.json.error.code, 'PAYLOAD_TOO_LARGE');
        assert.equal(await revisions(), 1, 'oversized manifest: no partial revision write');

        // Manifest-level unknown keys are tolerated by validateManifest (only the import *envelope*
        // rejects unknown fields); such keys are stored with the revision but never projected.
        const withUnknown = manifest({ hiddenCanary: 'DO_NOT_LEAK_UNKNOWN' });
        assert.equal(domain.validateManifest(withUnknown).hiddenCanary, 'DO_NOT_LEAK_UNKNOWN');
        const projected = domain.publicProblem({ _id: 'revision-unknown', manifest: withUnknown }, { docId: 9 });
        assert.equal(JSON.stringify(projected).includes('DO_NOT_LEAK_UNKNOWN'), false);
    } finally {
        await app.close();
    }
});

test('guest problem reads expose samples and public editorial but never hidden tests, references or judge fields', async () => {
    const store = new MemoryStore();
    const app = createApp({ store, devLocal: false, seedProblems: false, worker: false, port: 0 });
    const info = await app.start();
    try {
        const canary = {
            hiddenInput: 'DO_NOT_LEAK_PRIVATE_INPUT',
            hiddenExpected: 'DO_NOT_LEAK_ANSWER',
            reference: 'DO_NOT_LEAK_REFERENCE',
            mutant: 'DO_NOT_LEAK_MUTANT',
            editorialHidden: 'DO_NOT_LEAK_EDITORIAL',
        };
        const seeded = domain.validateManifest(
            manifest({
                title: 'Bài công khai',
                editorial: { vi: 'Phân tích công khai.', en: 'Public editorial.', hidden: canary.editorialHidden },
                samples: [{ input: '2 3', expected: '5', explanation: '2 + 3 = 5' }],
                testcases: [
                    { id: 'public-1', input: '1 2', expected: '3', hidden: false },
                    { id: 'private-1', input: canary.hiddenInput, expected: canary.hiddenExpected, hidden: true },
                ],
                referenceSolutions: { python: `print("${canary.reference}")` },
                mutantSolutions: { python: [`print("${canary.mutant}")`] },
            }),
        );
        const now = new Date();
        for (const [docId, hidden] of [
            [41, false],
            [42, true],
        ] as Array<[number, boolean]>) {
            await store.collection('problems').insertOne({
                _id: `problem-${docId}`,
                domainId: DOMAIN_ID,
                docId,
                title: seeded.title,
                content: seeded.statement.vi,
                tag: seeded.tags,
                hidden,
                owner: 1,
                codenavi: { managed: true },
                createdAt: now,
            });
            await store.collection('codenavi.revisions').insertOne({
                _id: `revision-${docId}`,
                domainId: DOMAIN_ID,
                problemId: docId,
                manifest: seeded,
                digest: domain.digest(seeded),
                status: 'published',
                createdBy: 1,
                createdAt: now,
                publishedAt: now,
            });
            await store.collection('codenavi.publications').insertOne({
                domainId: DOMAIN_ID,
                problemId: docId,
                revisionId: `revision-${docId}`,
                digest: domain.digest(seeded),
                epoch: 1,
                updatedAt: now,
            });
        }

        const guest = new ClientJar(info.origin);
        const read = await guest.req('GET', `${API}/problems/41`);
        assert.equal(read.status, 200);
        assertJsonNotHtml(read, 'guest problem read');
        assert.equal(read.json.title, 'Bài công khai');
        assert.equal(read.json.statement.vi, seeded.statement.vi);
        assert.equal(read.json.editorial.vi, 'Phân tích công khai.');
        assert.equal(read.json.editorial.en, 'Public editorial.');
        assert.deepEqual(read.json.samples, [{ input: '2 3', expected: '5', explanation: '2 + 3 = 5' }]);
        for (const value of Object.values(canary)) {
            assert.equal(read.text.includes(value), false, `guest problem read leaks ${value}`);
        }
        for (const key of [
            'testcases',
            'referenceSolutions',
            'mutantSolutions',
            'certificate',
            'digest',
            'createdBy',
            'owner',
            'domainId',
            'validationActive',
            'leaseHash',
        ]) {
            assert.equal(Object.hasOwn(read.json, key), false, `guest problem read must not project ${key}`);
        }

        // A hidden problem is invisible to guests even though its revision exists.
        const hiddenRead = await guest.req('GET', `${API}/problems/42`);
        assert.equal(hiddenRead.status, 404);
        assert.equal(hiddenRead.json.error.code, 'PROBLEM_NOT_FOUND');

        // The catalog list is the other guest surface; it must carry no judge data either.
        const list = await guest.req('GET', `${API}/problems`);
        assert.equal(list.status, 200);
        assertJsonNotHtml(list, 'guest catalog list');
        for (const value of Object.values(canary)) {
            assert.equal(list.text.includes(value), false, `catalog list leaks ${value}`);
        }
    } finally {
        await app.close();
    }
});

test('security headers advertise script-src self while style-src still permits inline styles and Google Fonts', async () => {
    const app = createApp({ devLocal: false, seedProblems: false, worker: false, port: 0 });
    const info = await app.start();
    try {
        const cspOf = (res: Response) => {
            const header = res.headers.get('content-security-policy');
            assert.ok(header, 'every response class must carry a CSP');
            return header as string;
        };
        const classes: Array<[string, number]> = [
            ['/healthz', 200],
            [`${API}/session`, 200],
            ['/codenavi', 200],
            ['/codenavi/src/main.mjs', 200],
            [`${API}/problems/999999`, 404],
            ['/missing-route', 404],
            ['/', 302],
        ];
        for (const [path, status] of classes) {
            const res = await fetch(`${info.origin}${path}`, { redirect: 'manual' });
            assert.equal(res.status, status, path);
            assert.equal(
                cspOf(res),
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
                    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; " +
                    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
                `${path}: exact CSP policy from platform/http/response.ts`,
            );
            assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
            assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
        }

        // Proven current allowances (S3 findings, not silently tightened here).
        const csp = cspOf(await fetch(`${info.origin}/healthz`));
        assert.equal(csp.includes("script-src 'self'"), true);
        assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false, 'inline scripts stay forbidden');
        assert.equal(csp.includes("'unsafe-eval'"), false);
        assert.equal(csp.includes("style-src 'self' 'unsafe-inline'"), true, 'inline styles are currently allowed');
        assert.equal(csp.includes('https://fonts.googleapis.com'), true, 'external Google Fonts CSS is allowed');
        assert.equal(csp.includes('https://fonts.gstatic.com'), true, 'external Google Fonts files are allowed');
    } finally {
        await app.close();
    }
});
