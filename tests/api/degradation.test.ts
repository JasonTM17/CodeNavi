/**
 * D7 degradation contracts for phase 03, proven offline (MemoryStore, port 0,
 * no Mongo driver, no docker, no browser).
 *
 * Each test names the D7 incident it pins:
 *  - production/staging boot without a durable store, and CODENAVI_DEV_LOCAL in production;
 *  - a published revision whose runtime has no live capability -> 503, zero writes;
 *  - a full judge queue -> 429, the pending record untouched;
 *  - a store that refuses writes -> readiness 503, the write path returns an error
 *    envelope (never a fake success), zero records; catalog reads keep working;
 *  - a store that refuses every collection access -> /healthz stays 200 and /readyz
 *    reports STORE_NOT_READY (regression for system-controller.ts liveness coupling);
 *  - the published OpenAPI HealthResponse/ReadyResponse schemas match the live probes.
 *
 * Known contract gaps are asserted as observed, never invented: there is no
 * STORE_UNAVAILABLE / RETRY_LATER error code in this tree, so a store outage on
 * the write path surfaces as the generic 500 INTERNAL_ERROR envelope.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createApp, type AppOptions } from '../../apps/api/src/app.ts';
import { MemoryStore, type CollectionLike, type Store } from '../../apps/api/src/platform/store.ts';
import { buildUser, type AuthUser } from '../../apps/api/src/domain/constants.ts';
import { readRuntimeConfig } from '../../apps/api/src/bootstrap/config/runtime-config.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const DOMAIN_ID = 'degraded';
const PROBLEM_ID = 40;
const REVISION_ID = 'rev-d7';
const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const EXECUTOR_VERSION = 'degradation-v1';
const SESSION_SECRET = 'x'.repeat(32);

/** Minimal process env with every CodeNavi switch removed, so the host shell cannot leak a value in. */
function isolationEnv(): Record<string, string> {
    const env = { ...process.env } as Record<string, string>;
    for (const key of [
        'CODENAVI_ENV', 'NODE_ENV', 'CODENAVI_MONGO_URL', 'MONGO_URL', 'CODENAVI_DEV_LOCAL',
        'CODENAVI_SESSION_SECRET', 'CODENAVI_METRICS_TOKEN', 'PORT', 'HOST', 'CODENAVI_PUBLIC_BASE_URL',
        'CODENAVI_OIDC_PROVIDERS', 'CODENAVI_SMTP_URL', 'CODENAVI_SEED_PROBLEMS', 'CODENAVI_ROLE',
        'CODENAVI_WORKER', 'CODENAVI_BOOTSTRAP_ADMIN_PASSWORD', 'CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE',
        'CODENAVI_MAX_PENDING', 'CODENAVI_MAX_PENDING_PER_USER', 'CODENAVI_JUDGE_CONCURRENCY', 'CODENAVI_LEASE_MS',
        'CODENAVI_GOJUDGE_URL', 'CODENAVI_PATTERN_GOJUDGE_URL', 'CODENAVI_SQL_CERT', 'CODENAVI_MAIL_FROM',
        'CODENAVI_SOURCE_COMMIT',
    ]) {
        delete env[key];
    }
    return { ...env, HOST: '127.0.0.1' };
}

/**
 * Test double for the datastore boundary: a real MemoryStore that can be told to
 * refuse writes only, or every collection access. `catalogQuery` stays a separate
 * read interface, which is what the "public reads survive write loss" assertion
 * depends on.
 */
class FaultStore implements Store {
    public readonly kind = 'memory' as const;
    public mode: 'ok' | 'writes' | 'all' = 'ok';
    public readonly memory: MemoryStore;

    constructor(memory: MemoryStore) {
        this.memory = memory;
    }

    private outage(op: string) {
        return Object.assign(new Error(`injected store outage during ${op}`), { code: 'STORE_DOWN' });
    }

    collection<T = any>(name: string): CollectionLike<T> {
        const real = this.memory.collection<T>(name);
        const self = this;
        const rejectRead = (op: string) => {
            if (self.mode === 'all') throw self.outage(op);
        };
        const rejectWrite = (op: string) => {
            if (self.mode !== 'ok') throw self.outage(op);
        };
        return {
            collectionName: real.collectionName,
            createIndex: async (keys, options) => {
                rejectRead('createIndex');
                return real.createIndex(keys, options);
            },
            findOne: async (filter, options) => {
                rejectRead('findOne');
                return real.findOne(filter, options);
            },
            insertOne: async (doc) => {
                rejectWrite('insertOne');
                return real.insertOne(doc);
            },
            updateOne: async (filter, update, options) => {
                rejectWrite('updateOne');
                return real.updateOne(filter, update, options);
            },
            findOneAndUpdate: async (filter, update, options) => {
                rejectWrite('findOneAndUpdate');
                return real.findOneAndUpdate(filter, update, options);
            },
            countDocuments: async (filter) => {
                rejectRead('countDocuments');
                return real.countDocuments(filter);
            },
            deleteMany: async (filter) => {
                rejectWrite('deleteMany');
                return real.deleteMany(filter);
            },
            deleteOne: async (filter) => {
                rejectWrite('deleteOne');
                return real.deleteOne(filter);
            },
            find: (filter) => {
                rejectRead('find');
                return real.find(filter);
            },
            aggregate: (pipeline) => {
                rejectRead('aggregate');
                return real.aggregate(pipeline);
            },
        } as CollectionLike<T>;
    }

    async catalogQuery(params: any) {
        return this.memory.catalogQuery(params);
    }

    async ping() {
        if (this.mode !== 'ok') throw this.outage('ping');
        return this.memory.ping();
    }

    async close() {
        return this.memory.close();
    }
}

class Client {
    cookie = '';
    csrfToken = '';
    readonly origin: string;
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
        const res = await fetch(`${this.origin}${path}`, { method, headers: requestHeaders, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {}
        return { status: res.status, headers: res.headers, json, text };
    }
    async session() {
        const res = await this.req('GET', '/codenavi/api/v1/session');
        assert.equal(res.status, 200, `session bootstrap failed: ${res.text.slice(0, 200)}`);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

const LEARNER: AuthUser = buildUser(3, 'Degraded Learner', 'learner');
const learnerHeaders: Record<string, string> = { 'x-test-uid': '3' };

function identityFor(req: any): AuthUser | null {
    return req.headers['x-test-uid'] ? LEARNER : null;
}

function manifest() {
    return {
        contractVersion: 1,
        title: 'D7 degradation fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        statement: { vi: 'D7 fixture statement' },
        difficulty: 'easy',
        tags: ['d7'],
        limits: {
            cpuMs: 1000, wallMs: 2000, memoryMb: 64, pids: 16, outputBytes: 65536,
            compileMs: 1000, maxSourceBytes: 65536,
        },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: '4 5', expected: '9', hidden: true }],
        starterCode: { python: 'print(3)' },
        provenance: { author: 'fixture', license: 'CC0', origin: 'd7-test' },
        mutantSolutions: { python: ['print(0)'] },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    };
}

async function seedPublishedProblem(store: MemoryStore) {
    const m = manifest();
    const digest = domain.digest(m);
    await store.collection('problems').insertOne({
        domainId: DOMAIN_ID,
        docId: PROBLEM_ID,
        title: 'D7 problem',
        content: '',
        tag: [],
        hidden: false,
        owner: 1,
        codenavi: { managed: true },
        createdAt: new Date(),
    });
    await store.collection('codenavi.revisions').insertOne({
        _id: REVISION_ID,
        domainId: DOMAIN_ID,
        problemId: PROBLEM_ID,
        status: 'published',
        manifest: m,
        digest,
        createdBy: 1,
        createdAt: new Date(),
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: EXECUTOR_VERSION,
                    runtimeDigest: RUNTIME_DIGEST,
                },
            },
        },
    });
    await store.collection('codenavi.publications').insertOne({
        domainId: DOMAIN_ID,
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
    });
}

function executor() {
    return {
        verified: true,
        cancellationSafe: true,
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        evidenceRef: 'unit:degradation',
        execute: async () => ({ verdict: 'AC' }),
    } as any;
}

function submission(key: string) {
    return {
        problemId: PROBLEM_ID,
        revisionId: REVISION_ID,
        runtimeId: 'python',
        source: 'print(3)',
        idempotencyKey: key,
    };
}

function docsOf(store: Store, name: string): any[] {
    return (store.collection(name) as any).docs || [];
}

async function startApp(store: Store, overrides: Partial<AppOptions> = {}) {
    const app = createApp({
        store,
        domainId: DOMAIN_ID,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: (req) => identityFor(req),
        ...overrides,
    });
    const info = await app.start();
    return { app, info };
}

test('runtime config refuses production-shaped tiers without a durable store and never relabels dev memory as production', () => {
    const base = isolationEnv();
    const mongo = 'mongodb://127.0.0.1:27017/codenavi-degradation';

    const production = readRuntimeConfig({
        ...base, CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo, CODENAVI_SESSION_SECRET: SESSION_SECRET,
    });
    assert.equal(production.production, true);
    assert.equal(production.mongoUrl, mongo);

    assert.throws(
        () => readRuntimeConfig({ ...base, CODENAVI_ENV: 'production', CODENAVI_SESSION_SECRET: SESSION_SECRET }),
        /Production requires CODENAVI_MONGO_URL/,
        'production must not fall through to MemoryStore',
    );
    assert.throws(
        () => readRuntimeConfig({ ...base, CODENAVI_ENV: 'staging', CODENAVI_SESSION_SECRET: SESSION_SECRET }),
        /Production requires CODENAVI_MONGO_URL/,
        'staging is production-shaped and must need the durable store too',
    );
    assert.throws(
        () => readRuntimeConfig({
            ...base, CODENAVI_ENV: 'production', CODENAVI_MONGO_URL: mongo,
            CODENAVI_DEV_LOCAL: '1', CODENAVI_SESSION_SECRET: SESSION_SECRET,
        }),
        /CODENAVI_DEV_LOCAL is forbidden in production/,
        'dev-local switches are forbidden wherever production rules apply',
    );

    const development = readRuntimeConfig(base);
    assert.equal(development.production, false);
    assert.equal(development.devLocal, false);
    assert.equal(development.mongoUrl, undefined, 'development without a URL is the only shape main.ts may serve from MemoryStore');
});

test('the staging process refuses to boot instead of silently serving an in-memory store', () => {
    const result = spawnSync(process.execPath, ['apps/api/src/main.ts'], {
        cwd: process.cwd(),
        env: { ...isolationEnv(), CODENAVI_ENV: 'staging', CODENAVI_SESSION_SECRET: SESSION_SECRET, PORT: '18891' },
        encoding: 'utf8',
        timeout: 15000,
    });
    const output = `${result.stdout}\n${result.stderr}`;
    assert.notEqual(result.error?.code, 'ETIMEDOUT', `staging boot hung instead of refusing\n${output}`);
    assert.notEqual(result.status, 0, `staging booted without a Mongo URL\n${output}`);
    assert.match(output, /Production requires CODENAVI_MONGO_URL/);
    assert.equal(output.includes('codenavi.ready'), false, `a refused boot must never report ready\n${output}`);
});

test('a published revision without a live runtime capability is refused with 503 and writes nothing', async () => {
    const memory = new MemoryStore();
    await seedPublishedProblem(memory);
    const { app, info } = await startApp(memory);
    const client = new Client(info.origin);
    try {
        await client.session();

        const refused = await client.req('POST', '/codenavi/api/v1/submissions', submission('degradation-cap-a'), learnerHeaders);
        assert.equal(refused.status, 503, refused.text.slice(0, 200));
        assert.equal(refused.json?.error?.code, 'CAPABILITY_UNAVAILABLE');
        assert.equal(refused.json?.recordId, undefined, 'a refused admission must not return a record handle');
        for (const name of ['records', 'tasks', 'codenavi.operations', 'codenavi.admission.locks']) {
            assert.equal(docsOf(memory, name).length, 0, `${name} must stay empty when the capability is missing`);
        }

        // Positive control: only the capability changes. Without it this test could
        // pass because the request was malformed instead of fail-closed.
        app.service.capabilities.set('stdin_stdout:python', executor());
        const accepted = await client.req('POST', '/codenavi/api/v1/submissions', submission('degradation-cap-b'), learnerHeaders);
        assert.equal(accepted.status, 202, accepted.text.slice(0, 200));
        assert.ok(accepted.json?.recordId, 'the admitted request returns a record handle');
        assert.equal(docsOf(memory, 'records').length, 1);
        assert.equal(docsOf(memory, 'tasks').length, 1);
    } finally {
        await app.close();
    }
});

test('a full judge queue refuses the next submission with 429 and leaves the pending record intact', async () => {
    const memory = new MemoryStore();
    await seedPublishedProblem(memory);
    const { app, info } = await startApp(memory, { maxPending: 1, maxPendingPerUser: 5 });
    const client = new Client(info.origin);
    try {
        app.service.capabilities.set('stdin_stdout:python', executor());
        await client.session();

        const admitted = await client.req('POST', '/codenavi/api/v1/submissions', submission('degradation-queue-a'), learnerHeaders);
        assert.equal(admitted.status, 202, admitted.text.slice(0, 200));
        assert.equal(docsOf(memory, 'records').length, 1);
        assert.equal(docsOf(memory, 'tasks').length, 1);
        assert.equal(docsOf(memory, 'records')[0].codenavi.lifecycle, 'queued', 'the admitted record is pending, so the queue is full');

        const refused = await client.req('POST', '/codenavi/api/v1/submissions', submission('degradation-queue-b'), learnerHeaders);
        assert.equal(refused.status, 429, refused.text.slice(0, 200));
        assert.equal(refused.json?.error?.code, 'QUEUE_OVERLOADED');
        assert.equal(refused.json?.recordId, undefined);

        assert.equal(docsOf(memory, 'records').length, 1, 'the refusal must not create a second record');
        assert.equal(docsOf(memory, 'tasks').length, 1, 'the refusal must not enqueue a second task');
        assert.equal(docsOf(memory, 'codenavi.operations').length, 1, 'the refusal must not leave a reservation behind');
        assert.equal(docsOf(memory, 'records')[0].codenavi.lifecycle, 'queued', 'the pending record stays queued and intact');
        assert.equal(docsOf(memory, 'records')[0].code, 'print(3)');
    } finally {
        await app.close();
    }
});

test('write loss turns readiness not-ready, keeps public reads and liveness up, and never fakes a success', async () => {
    const memory = new MemoryStore();
    await seedPublishedProblem(memory);
    const store = new FaultStore(memory);
    const { app, info } = await startApp(store);
    const client = new Client(info.origin);
    try {
        // The runtime is live in-process; the fault is the datastore write path,
        // so admission must reach the store instead of stopping at the capability gate.
        app.service.capabilities.set('stdin_stdout:python', executor());
        await client.session();
        // Prime the profile-touch cache while the store is healthy so a later,
        // swallowed profile write cannot mask the admission-path failure.
        const warm = await client.req('GET', '/codenavi/api/v1/problems', undefined, learnerHeaders);
        assert.equal(warm.status, 200, warm.text.slice(0, 200));

        store.mode = 'writes';

        const health = await client.req('GET', '/healthz');
        assert.equal(health.status, 200, 'liveness stays up while only the write path is lost');
        assert.equal(health.json?.store, 'memory');

        const ready = await client.req('GET', '/readyz');
        assert.equal(ready.status, 503, ready.text.slice(0, 200));
        assert.equal(ready.json?.ok, false);
        assert.equal(ready.json?.error?.code, 'STORE_NOT_READY');

        const catalog = await client.req('GET', '/codenavi/api/v1/problems', undefined, learnerHeaders);
        assert.equal(catalog.status, 200, 'the verified public catalog is served from the read interface');
        assert.equal(catalog.json?.items?.some((item: any) => item.problemId === PROBLEM_ID), true);

        const refused = await client.req('POST', '/codenavi/api/v1/submissions', submission('degradation-write-a'), learnerHeaders);
        // Observed contract: the write failure is sanitized as the generic 500 envelope.
        // There is no STORE_UNAVAILABLE / RETRY_LATER code in this tree (see degradation.md).
        assert.equal(refused.status, 500, refused.text.slice(0, 200));
        assert.equal(refused.json?.error?.code, 'INTERNAL_ERROR');
        assert.equal(refused.json?.recordId, undefined, 'no fake success body');
        assert.equal(refused.text.includes('recordId'), false, 'no record handle leaks into the failure envelope');
        assert.equal(refused.text.includes('injected store outage'), false, 'store internals never reach the client');

        await assert.rejects(
            () => app.service.submit(DOMAIN_ID, 3, 'submit', submission('degradation-write-b')),
            (error: any) => error?.code === 'STORE_DOWN',
            'the write path fails on the store, not on validation',
        );

        for (const name of ['records', 'tasks', 'codenavi.operations', 'codenavi.admission.locks']) {
            assert.equal(docsOf(memory, name).length, 0, `${name} must not be materialised when every write rejects`);
        }
    } finally {
        await app.close();
    }
});

test('liveness stays independent of the store while readiness reports the lost dependency', async () => {
    const memory = new MemoryStore();
    await seedPublishedProblem(memory);
    const store = new FaultStore(memory);
    const { app, info } = await startApp(store);
    try {
        store.mode = 'all';

        const health = await fetch(`${info.origin}/healthz`);
        assert.equal(health.status, 200, 'liveness must describe the process, never a datastore read');
        const healthBody = await health.json();
        assert.equal(healthBody.ok, true);
        assert.equal(Object.hasOwn(healthBody, 'capabilities'), false, 'liveness must not probe the capability registry');

        const ready = await fetch(`${info.origin}/readyz`);
        assert.equal(ready.status, 503);
        assert.equal((await ready.json()).error.code, 'STORE_NOT_READY');

        // The verified public catalog is served by the separated read interface
        // (`Store.catalogQuery`), which survives the faulted collection layer.
        const catalog = await store.catalogQuery({
            domainId: DOMAIN_ID,
            uid: 3,
            includeHidden: false,
            page: 1,
            pageSize: 20,
        });
        assert.equal(catalog.items.some((entry: any) => entry.pdoc.docId === PROBLEM_ID), true);

        // The HTTP read still needs session state from the same lost store, so it fails
        // closed with an error envelope instead of inventing a response.
        const httpRead = await fetch(`${info.origin}/codenavi/api/v1/problems`);
        assert.equal(httpRead.status, 500);
        assert.equal((await httpRead.json()).error.code, 'INTERNAL_ERROR');
    } finally {
        await app.close();
    }
});

/** Resolve the component schema a documented response points at, and insist the pointer is real. */
function schemaFor(document: any, path: string, status: string) {
    const response = document?.paths?.[path]?.get?.responses?.[status];
    const ref = response?.content?.['application/json']?.schema?.$ref;
    assert.equal(typeof ref, 'string', `${path} ${status} must reference a component schema`);
    const name = String(ref).split('/').pop();
    assert.equal(ref, `#/components/schemas/${name}`, `${path} ${status} must point into components.schemas`);
    const schema = document.components?.schemas?.[name];
    assert.ok(schema, `${path} ${status} references missing schema ${name}`);
    return { name, schema };
}

/**
 * Tiny structural validator (no dependency): required keys present, every emitted key
 * declared, and scalar/const/enum/minimum types obeyed. Objects recurse one schema level.
 */
function assertConforms(schema: any, body: any, label: string) {
    assert.equal(schema?.type, 'object', `${label}: schema must describe an object`);
    assert.equal(Array.isArray(body), false, `${label}: payload must be an object`);
    const properties = schema.properties || {};
    const required: string[] = schema.required || [];
    for (const key of required) assert.ok(Object.hasOwn(body, key), `${label}: missing required key "${key}"`);
    for (const [key, value] of Object.entries(body)) {
        const property: any = properties[key];
        assert.ok(property, `${label}: undeclared property "${key}" is not in the published schema`);
        if (property.const !== undefined) assert.equal(value, property.const, `${label}: "${key}" must equal ${JSON.stringify(property.const)}`);
        if (property.enum) assert.ok(property.enum.includes(value), `${label}: "${key}" is outside the documented enum`);
        if (property.type === 'boolean') assert.equal(typeof value, 'boolean', `${label}: "${key}" must be a boolean`);
        else if (property.type === 'string') assert.equal(typeof value, 'string', `${label}: "${key}" must be a string`);
        else if (property.type === 'integer') {
            assert.ok(Number.isInteger(value) && value >= (property.minimum ?? 0), `${label}: "${key}" must be an integer >= ${property.minimum ?? 0}`);
        } else if (property.type === 'object') assertConforms(property, value, `${label}.${key}`);
        else if (property.type === 'array') assert.ok(Array.isArray(value), `${label}: "${key}" must be an array`);
    }
    const declared = Object.keys(properties);
    if (declared.length && declared.every((key) => required.includes(key))) {
        assert.deepEqual(Object.keys(body).sort(), [...declared].sort(), `${label}: payload must carry exactly the documented keys`);
    }
}

test('documented OpenAPI schemas match the live /healthz and /readyz payloads', async () => {
    const memory = new MemoryStore();
    const { app, info } = await startApp(memory);
    try {
        const documentRes = await fetch(`${info.origin}/codenavi/api/v1/openapi.json`);
        assert.equal(documentRes.status, 200);
        const document = await documentRes.json();

        // /healthz: the published schema is the one the probe emits, with no capability count.
        const healthSchema = schemaFor(document, '/healthz', '200');
        assert.equal(healthSchema.name, 'HealthResponse');
        assert.equal(Object.hasOwn(healthSchema.schema.properties, 'capabilities'), false, 'liveness schema must not document capabilities');
        assert.deepEqual(healthSchema.schema.required, ['ok', 'store', 'devLocal']);
        const healthRes = await fetch(`${info.origin}/healthz`);
        assert.equal(healthRes.status, 200);
        const healthBody = await healthRes.json();
        assertConforms(healthSchema.schema, healthBody, 'healthz');
        assert.equal(healthBody.devLocal, false);

        // /readyz: same component for 200 and 503, capabilities reported as the live count.
        const readySchema = schemaFor(document, '/readyz', '200');
        assert.equal(readySchema.name, 'ReadyResponse');
        assert.equal(schemaFor(document, '/readyz', '503').name, 'ReadyResponse');
        assert.equal(readySchema.schema.properties?.capabilities?.type, 'integer');
        const readyRes = await fetch(`${info.origin}/readyz`);
        assert.equal(readyRes.status, 200);
        const readyBody = await readyRes.json();
        assertConforms(readySchema.schema, readyBody, 'readyz healthy');
        assert.equal(Number.isInteger(readyBody.capabilities), true);

        const strictRes = await fetch(`${info.origin}/readyz?strict=1`);
        assert.equal(strictRes.status, 503);
        const strictBody = await strictRes.json();
        assertConforms(readySchema.schema, strictBody, 'readyz strict');
        assert.equal(strictBody.error.code, 'CAPABILITIES_EMPTY');
    } finally {
        await app.close();
    }
});
