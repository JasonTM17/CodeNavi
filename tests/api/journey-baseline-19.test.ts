/**
 * TC-19 — đường đi của một lượt học: Run, Submit và đọc kết quả trên bốn trụ cột.
 *
 * Bằng chứng được chụp từ một `createApp` thật chạy trong tiến trình:
 * - `MemoryStore`, `port: 0`, `worker: false` (không có vòng drain tự động).
 * - System Design dùng executor thật trong tiến trình (`createSysDesignExecutor`),
 *   nên verdict + stars ở đây là kết quả chấm thật.
 * - Algorithm/SQL/Design Pattern cần go-judge Linux / SQL worker / cổng chứng nhận
 *   local, môi trường này không có. Chúng được đăng ký một adapter do test cấp
 *   (`evidenceRef: 'trace:test-adapter'`) chỉ để chứng minh admission, ledger
 *   idempotency và đơn vị hàng đợi; KHÔNG chạy và KHÔNG ghi verdict giả.
 *
 * Ba nhóm khẳng định:
 * 1. Mười hai tuyến (4 trụ cột × Run/Submit/Read) thực sự trả 202/200, tạo đúng
 *    `tasks` với `_id` tất định từ `(recordId, generation)`, và `recordId` khác
 *    `attemptId` khác đơn vị hàng đợi.
 * 2. Bảng 12 tuyến trong `docs/architecture-journey-flows.md` khớp route đang mount
 *    (và khớp OpenAPI), nên tài liệu không thể trôi khỏi mã nguồn.
 * 3. Bản ghi công khai không rò `attemptId`, lease, testcase ẩn hay chẩn đoán chấm.
 *
 * Trace ghi ra `plans/261226-1624-codenavi-judge-roadmap/reports/phase-19-trace-redacted.json`
 * chỉ chứa route/status/purpose/thời điểm và id đã băm — không có mã nguồn, cookie,
 * email hay token.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from '../../apps/api/src/app.ts';
import { API_BASE_PATH } from '../../apps/api/src/transport/types.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { queueId } from '../../apps/api/src/platform/execution/grading-ids.ts';
import { discoverRouteInventory, normalizePathTemplate, routeKey } from './route-inventory.ts';
import domain from '../../apps/api/src/domain/bridge.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const JOURNEY_DOC = 'docs/architecture-journey-flows.md';
const TRACE_REPORT = 'plans/261226-1624-codenavi-judge-roadmap/reports/phase-19-trace-redacted.json';
const SD_PROBLEM = 'content/problems/system-design/01-viral-blog-launch/problem.json';

const DOMAIN_ID = 'default';
const REQUEST_ID_TOKEN = /^[A-Za-z0-9._-]{8,64}$/;
/** Field set `domain.publicRecord` is allowed to expose; anything else is a leak. */
const PUBLIC_RECORD_FIELDS = new Set([
    'recordId',
    'problemId',
    'revisionId',
    'runtimeId',
    'mode',
    'purpose',
    'lifecycle',
    'generation',
    'sequence',
    'verdict',
    'reasonCode',
    'timeMs',
    'memoryKiB',
    'createdAt',
    'updatedAt',
    'cleanupPending',
    'runKind',
    'executionStatus',
    'stars',
    'monthlyCostUsd',
    'source',
    'customInput',
    'runOutput',
    'systemDesignPreview',
    'designPatternPreview',
    'preview',
]);

interface ProbeResponse {
    status: number;
    headers: Headers;
    text: string;
    json: any;
}

/** Session-aware client: never binds a fixed port, always `port: 0`. */
class TraceClient {
    readonly origin: string;
    cookie = '';
    csrfToken = '';

    constructor(origin: string) {
        this.origin = origin;
    }

    async prime(): Promise<void> {
        const res = await this.send('GET', `${API_BASE_PATH}/session`);
        assert.equal(res.status, 200, `session prime failed: ${res.status} ${res.text.slice(0, 160)}`);
        this.csrfToken = typeof res.json?.csrfToken === 'string' ? res.json.csrfToken : '';
        assert.ok(this.csrfToken.length >= 32, 'guest session must expose a CSRF token');
    }

    async send(
        method: string,
        path: string,
        options: { body?: unknown; requestId?: string } = {},
    ): Promise<ProbeResponse> {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (this.cookie) headers.Cookie = this.cookie;
        let body: string | undefined;
        if (method === 'POST') {
            headers['Content-Type'] = 'application/json';
            headers.Origin = this.origin;
            headers['X-CodeNavi-CSRF'] = this.csrfToken;
            body = JSON.stringify(options.body ?? {});
        }
        if (options.requestId) headers['X-Request-Id'] = options.requestId;
        const res = await fetch(`${this.origin}${path}`, { method, headers, body, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json: any = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
        return { status: res.status, headers: res.headers, text, json };
    }
}

interface Pillar {
    key: 'algorithm' | 'sql' | 'system_design' | 'design_pattern';
    problemId: number;
    revisionId: string;
    mode: string;
    runtimeId: string;
    capabilityKey: string;
    /** Manifest is either a local fixture or the real content manifest for System Design. */
    manifestSource: string;
    manifest: any;
    source: string;
    /** True only for the pillar whose real executor runs inside this process. */
    realInProcess: boolean;
    verdictEvidence: 'REAL_IN_PROCESS' | 'NOT_RUN_EXTERNAL_SANDBOX';
}

const SYNTHETIC_DIGEST = `sha256:${'b'.repeat(64)}`;

function fixtureLimits() {
    return {
        cpuMs: 1000,
        wallMs: 2000,
        memoryMb: 128,
        pids: 16,
        outputBytes: 65536,
        compileMs: 1000,
        maxSourceBytes: 4096,
    };
}

function fixtureManifests(): Record<string, any> {
    const sqlDataset = {
        postgresql: {
            schema: 'CREATE TABLE trace_t (a integer);',
            seed: 'INSERT INTO trace_t VALUES (1);',
        },
    };
    return {
        algorithm: {
            contractVersion: 1,
            title: 'TC-19 algorithm trace fixture',
            mode: 'stdin_stdout',
            runtimes: ['javascript'],
            algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
            limits: fixtureLimits(),
            samples: [{ input: '1 2', expected: '3' }],
            testcases: [{ id: 'hidden-1', input: '4 5', expected: '9', hidden: true }],
        },
        sql: {
            contractVersion: 1,
            title: 'TC-19 SQL trace fixture',
            mode: 'sql_query',
            runtimes: ['postgresql'],
            limits: fixtureLimits(),
            sql: {
                dialects: {
                    postgresql: { dialect: 'postgresql', limits: { query_ms: 2000, max_source_bytes: 4096, max_bytes: 65536 } },
                },
            },
            samples: [{ input: sqlDataset, expected: { postgresql: '1' } }],
            testcases: [{ id: 'hidden-1', input: sqlDataset, expected: { postgresql: '1' }, hidden: true }],
        },
        design_pattern: {
            contractVersion: 1,
            title: 'TC-19 Design Pattern trace fixture',
            mode: 'design_pattern',
            runtimes: ['javascript'],
            limits: fixtureLimits(),
            designPattern: {
                version: 1,
                patternName: 'Trace fixture',
                patternFamily: 'creational',
                antiPattern: {
                    name: { vi: 'Không', en: 'None' },
                    smell: { vi: 'Không', en: 'None' },
                },
                umlGraph: {},
                sequenceSteps: [],
                tradeoffs: [],
                structuralRules: [],
                phases: {
                    phaseA: { totalCount: 1 },
                    phaseB: { totalCount: 1 },
                },
            },
            samples: [{ input: {}, expected: {} }],
            testcases: [{ id: 'hidden-1', input: {}, expected: {}, hidden: true }],
        },
    };
}

function idDigest(value: unknown): string {
    return `sha256:${createHash('sha256').update(String(value)).digest('hex').slice(0, 24)}`;
}

function routeTokens(routeCell: string): Array<{ method: string; path: string }> {
    const tokens: Array<{ method: string; path: string }> = [];
    for (const match of routeCell.matchAll(/`(GET|POST) (\/[A-Za-z0-9_./{}-]+)`/g)) {
        tokens.push({ method: match[1], path: match[2] });
    }
    return tokens;
}

let app: ReturnType<typeof createApp>;
let client: TraceClient;
let store: MemoryStore;
let pillars: Pillar[];
let openApiPaths: Set<string>;
let mountKeys: Set<string>;
const trace: any = {
    phase: 19,
    testCase: 'TC-19',
    generatedAt: new Date().toISOString(),
    redaction: {
        rule: 'no source code, cookie, token, email or raw database id is written',
        recordIdAttemptIdJobId: 'sha256 prefixes (first 24 hex)',
        keptVerbatim: ['route', 'status', 'purpose', 'lifecycle', 'verdict', 'reasonCode', 'synthetic requestId', 'synthetic idempotencyKey'],
    },
    baseline: {
        node: process.version,
        platform: process.platform,
        gateway: 'not exercised (Caddy/Docker absent)',
        store: 'MemoryStore',
        worker: 'disabled; System Design task executed manually in-process',
    },
    routes: [] as any[],
    assertions: {} as any,
};

before(async () => {
    app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: false, judgeRoster: true });
    const info = await app.start();
    store = app.store as MemoryStore;
    client = new TraceClient(info.origin);
    await client.prime();

    // Real in-process System Design capability (registered by the real roster).
    const sdExecutor = app.service.capabilities.get('system_design:sysdesign_sim');
    assert.ok(sdExecutor, 'the real sysdesign executor must be registered by the roster');
    assert.ok(sdExecutor!.verified && sdExecutor!.cancellationSafe);

    // Synthetic adapters: admission/lifecycle evidence only. They are never executed
    // and cannot produce a verdict, so the trace never claims a sandbox result.
    const synthetic: Array<{ key: string; evidence: string }> = [
        { key: 'stdin_stdout:javascript', evidence: 'trace:test-adapter:algorithm' },
        { key: 'sql_query:postgresql', evidence: 'trace:test-adapter:sql' },
        { key: 'design_pattern:javascript', evidence: 'trace:test-adapter:pattern' },
    ];
    for (const entry of synthetic) {
        app.service.capabilities.set(entry.key, {
            verified: true,
            cancellationSafe: true,
            version: 'trace-adapter/1',
            runtimeDigest: SYNTHETIC_DIGEST,
            evidenceRef: entry.evidence,
            execute: async () => {
                throw new Error('TRACE_ADAPTER_MUST_NOT_EXECUTE');
            },
        } as any);
    }

    const winners = fixtureManifests();
    const sdProblem = JSON.parse(readFileSync(resolve(REPO_ROOT, SD_PROBLEM), 'utf8'));
    const defaults: Pillar[] = [
        {
            key: 'algorithm',
            problemId: 101,
            revisionId: 'tracerev-algorithm-01',
            mode: 'stdin_stdout',
            runtimeId: 'javascript',
            capabilityKey: 'stdin_stdout:javascript',
            manifestSource: 'test fixture (algorithm)',
            manifest: winners.algorithm,
            source: 'console.log(3);',
            realInProcess: false,
            verdictEvidence: 'NOT_RUN_EXTERNAL_SANDBOX',
        },
        {
            key: 'sql',
            problemId: 102,
            revisionId: 'tracerev-sql-01',
            mode: 'sql_query',
            runtimeId: 'postgresql',
            capabilityKey: 'sql_query:postgresql',
            manifestSource: 'test fixture (sql)',
            manifest: winners.sql,
            source: 'SELECT a FROM trace_t;',
            realInProcess: false,
            verdictEvidence: 'NOT_RUN_EXTERNAL_SANDBOX',
        },
        {
            key: 'system_design',
            problemId: 103,
            revisionId: 'tracerev-system-design-01',
            mode: 'system_design',
            runtimeId: 'sysdesign_sim',
            capabilityKey: 'system_design:sysdesign_sim',
            manifestSource: SD_PROBLEM,
            manifest: sdProblem,
            source: String(sdProblem.referenceSolutions.sysdesign_sim),
            realInProcess: true,
            verdictEvidence: 'REAL_IN_PROCESS',
        },
        {
            key: 'design_pattern',
            problemId: 104,
            revisionId: 'tracerev-design-pattern-01',
            mode: 'design_pattern',
            runtimeId: 'javascript',
            capabilityKey: 'design_pattern:javascript',
            manifestSource: 'test fixture (design_pattern)',
            manifest: winners.design_pattern,
            source: 'class TraceFactory { create() { return new TraceProduct(); } }\nclass TraceProduct {}',
            realInProcess: false,
            verdictEvidence: 'NOT_RUN_EXTERNAL_SANDBOX',
        },
    ];
    pillars = defaults;

    for (const pillar of pillars) {
        const digest = domain.digest(pillar.manifest);
        const capability = app.service.capabilities.get(pillar.capabilityKey);
        assert.ok(capability, `capability ${pillar.capabilityKey} must exist before admission`);
        const revision = {
            _id: pillar.revisionId,
            domainId: DOMAIN_ID,
            problemId: pillar.problemId,
            status: 'published',
            manifest: pillar.manifest,
            digest,
            certificate: {
                contractVersion: 1,
                manifestDigest: digest,
                runtimes: {
                    [pillar.runtimeId]: {
                        referencePassed: true,
                        mutantsRejected: true,
                        executorVersion: capability!.version,
                        runtimeDigest: capability!.runtimeDigest,
                    },
                },
            },
        };
        await store.collection('problems').insertOne({
            domainId: DOMAIN_ID,
            docId: pillar.problemId,
            title: `TC-19 ${pillar.key} fixture`,
            hidden: false,
        });
        await store.collection('codenavi.revisions').insertOne(revision);
        await store.collection('codenavi.publications').insertOne({
            domainId: DOMAIN_ID,
            problemId: pillar.problemId,
            revisionId: pillar.revisionId,
        });
    }

    const inventory = discoverRouteInventory();
    mountKeys = new Set(inventory.map((route) => route.key));
    trace.routeInventory = {
        apiBranches: inventory.filter((route) => route.surface === 'api').length,
        edgeBranches: inventory.filter((route) => route.surface === 'edge').length,
    };
    const docRes = await client.send('GET', `${API_BASE_PATH}/openapi.json`, { requestId: 'trace-p19-openapi-01' });
    assert.equal(docRes.status, 200, 'OpenAPI document must be served');
    openApiPaths = new Set(Object.keys(docRes.json.paths).map((path) => normalizePathTemplate(path)));
});

after(async () => {
    const dir = dirname(resolve(REPO_ROOT, TRACE_REPORT));
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(REPO_ROOT, TRACE_REPORT), `${JSON.stringify(trace, null, 2)}\n`, 'utf8');
    await app?.close();
});

/** One admission call plus the store rows it must leave behind. */
async function admit(
    pillar: Pillar,
    purpose: 'run' | 'submit',
    path: string,
    extra: Record<string, unknown> = {},
): Promise<any> {
    const requestId = `trace-p19-${pillar.key}-${purpose}-01`.slice(0, 64);
    assert.match(requestId, REQUEST_ID_TOKEN);
    const idempotencyKey = `tracekey-${pillar.key}-${purpose}-0001`;
    const body = {
        problemId: pillar.problemId,
        revisionId: pillar.revisionId,
        runtimeId: pillar.runtimeId,
        source: pillar.source,
        idempotencyKey,
        ...extra,
    };
    const res = await client.send('POST', `${API_BASE_PATH}${path}`, { body, requestId });
    assert.equal(res.status, 202, `${pillar.key} ${purpose} at ${path} must answer 202 (${res.status} ${res.text.slice(0, 160)})`);
    assert.equal(res.json?.purpose, purpose, `${pillar.key} at ${path} must record purpose=${purpose}`);
    assert.equal(res.headers.get('x-request-id'), requestId, 'the request id must be echoed on a 202');
    const recordId = String(res.json?.recordId);
    assert.match(recordId, /^[a-f0-9]{24}$/, `${pillar.key} must return a recordId`);

    const record = await app.service.records.findOne({ _id: new ObjectId(recordId) });
    assert.ok(record, 'the admission must persist a record row');
    const task = await app.service.queue.findOne({ type: 'codenavi', rid: new ObjectId(recordId) });
    assert.ok(task, 'the admission must enqueue exactly one task row');

    const expectedJobId = String(queueId(new ObjectId(recordId), record.codenavi.generation));
    assert.equal(String(task._id), expectedJobId, 'the worker unit id must be queueId(recordId, generation)');
    assert.equal(task.priority, purpose === 'run' ? -20 : 0, 'Run must outrank Submit in the queue');
    assert.equal(task.capabilityKey, pillar.capabilityKey);
    assert.equal(task.generation, record.codenavi.generation);

    const ids = {
        requestId,
        idempotencyKey,
        recordId: idDigest(recordId),
        attemptId: idDigest(record.codenavi.attemptId),
        jobId: idDigest(task._id),
    };
    assert.notEqual(ids.recordId, ids.attemptId, 'recordId and attemptId must be distinct');
    assert.notEqual(ids.recordId, ids.jobId, 'recordId and queue unit must be distinct');
    assert.notEqual(ids.requestId, recordId, 'requestId is per call, never the record id');

    trace.routes.push({
        pillar: pillar.key,
        operation: purpose,
        route: `POST ${API_BASE_PATH}${path}`,
        status: res.status,
        purpose,
        lifecycle: res.json?.lifecycle,
        recordIdHash: ids.recordId,
        attemptIdHash: ids.attemptId,
        jobIdHash: ids.jobId,
        idempotencyKeySynthetic: idempotencyKey,
        requestIdSynthetic: requestId,
        queue: { capabilityKey: task.capabilityKey, priority: task.priority, generation: task.generation },
        verdictEvidence: pillar.verdictEvidence,
    });
    return { res, record, task, requestId, recordId };
}

/** Read the learner-visible record and prove the public projection is filtered. */
async function readBack(pillar: Pillar, recordId: string, expectFinished: boolean): Promise<any> {
    const requestId = `trace-p19-${pillar.key}-read-01`.slice(0, 64);
    const res = await client.send('GET', `${API_BASE_PATH}/submissions/${recordId}`, { requestId });
    assert.equal(res.status, 200, `${pillar.key} read must answer 200 (${res.status} ${res.text.slice(0, 160)})`);
    assert.equal(res.headers.get('x-request-id'), requestId, 'the request id must be echoed on a 200');
    const dto = res.json;
    for (const key of Object.keys(dto)) {
        assert.ok(
            PUBLIC_RECORD_FIELDS.has(key),
            `public record leaked field '${key}' for ${pillar.key}`,
        );
    }
    assert.equal(dto.recordId, recordId);
    if (expectFinished) {
        assert.equal(dto.lifecycle, 'finished', `${pillar.key} record must be finished`);
        assert.ok(['AC', 'WA', 'CE', 'RE', 'TLE', 'MLE', 'OLE', 'SE'].includes(dto.verdict), 'verdict must be a contract verdict');
    } else {
        assert.equal(dto.lifecycle, 'queued', `${pillar.key} record stays queued without an external sandbox`);
        assert.equal(dto.verdict, null, 'an unfinished record must not expose a verdict');
        assert.equal(dto.stars, undefined, 'a queued record must not expose stars');
    }
    trace.routes.push({
        pillar: pillar.key,
        operation: 'read',
        route: `GET ${API_BASE_PATH}/submissions/{rid}`,
        status: res.status,
        purpose: dto.purpose,
        lifecycle: dto.lifecycle,
        verdict: dto.verdict ?? null,
        stars: dto.stars ?? null,
        recordIdHash: idDigest(recordId),
        requestIdSynthetic: requestId,
        projection: { fields: Object.keys(dto).sort(), filtered: true },
        verdictEvidence: pillar.verdictEvidence,
    });
    return dto;
}

test('twelve routes: Run, Submit and Read on four pillars reach the real queue and projection', async () => {
    const sd = pillars.find((pillar) => pillar.key === 'system_design')!;
    let sdSubmitRecordId = '';

    for (const pillar of pillars) {
        const run = await admit(pillar, 'run', '/runs');
        const submitted = await admit(pillar, 'submit', '/submissions');
        if (pillar.key === 'system_design') sdSubmitRecordId = submitted.recordId;

        if (pillar.realInProcess) {
            // The only pillar whose real executor exists here: execute the queued task
            // in-process, no worker loop, then read the fenced verdict.
            await app.service.executeTask(run.task);
            await app.service.executeTask(submitted.task);
            const finishedRun = await readBack(pillar, run.recordId, true);
            assert.equal(finishedRun.stars, undefined, 'a run must never award stars');
            const finishedSubmit = await readBack(pillar, submitted.recordId, true);
            assert.equal(finishedSubmit.verdict, 'AC', 'the real system-design reference topology must be accepted');
            assert.equal(finishedSubmit.stars, 3, 'an AC submit on a system-design level earns three stars');
            assert.ok(finishedSubmit.systemDesignPreview, 'the real executor must contribute a sanitized preview');
        } else {
            await readBack(pillar, run.recordId, false);
            await readBack(pillar, submitted.recordId, false);
        }
    }

    // Replay: the same idempotency key returns the same record instead of a second one.
    const replayRequestId = 'trace-p19-system_design-submit-replay-01'.slice(0, 64);
    const replay = await client.send('POST', `${API_BASE_PATH}/submissions`, {
        requestId: replayRequestId,
        body: {
            problemId: sd.problemId,
            revisionId: sd.revisionId,
            runtimeId: sd.runtimeId,
            source: sd.source,
            idempotencyKey: `tracekey-${sd.key}-submit-0001`,
        },
    });
    assert.equal(replay.status, 202);
    assert.equal(String(replay.json?.recordId), sdSubmitRecordId, 'a replay must not create a second record');
    assert.equal(replay.json?.lifecycle, 'finished', 'the replay projects the finished record');
    trace.routes.push({
        pillar: sd.key,
        operation: 'replay',
        route: `POST ${API_BASE_PATH}/submissions`,
        status: replay.status,
        purpose: replay.json?.purpose,
        lifecycle: replay.json?.lifecycle,
        verdict: replay.json?.verdict ?? null,
        stars: replay.json?.stars ?? null,
        recordIdHash: idDigest(sdSubmitRecordId),
        requestIdSynthetic: replayRequestId,
        verdictEvidence: sd.verdictEvidence,
    });

    // Run-only payload rule and the /submissions/runs alias are contract, not decoration.
    const aliasRequestId = 'trace-p19-algorithm-run-alias-01'.slice(0, 64);
    const alias = await client.send('POST', `${API_BASE_PATH}/submissions/runs`, {
        requestId: aliasRequestId,
        body: {
            problemId: pillars[0].problemId,
            revisionId: pillars[0].revisionId,
            runtimeId: pillars[0].runtimeId,
            source: pillars[0].source,
            idempotencyKey: 'tracekey-algorithm-run-alias-0001',
        },
    });
    assert.equal(alias.status, 202, `the /submissions/runs alias must admit a run (${alias.status})`);
    assert.equal(alias.json?.purpose, 'run');
    trace.routes.push({
        pillar: 'algorithm',
        operation: 'run-alias',
        route: `POST ${API_BASE_PATH}/submissions/runs`,
        status: alias.status,
        purpose: alias.json?.purpose,
        recordIdHash: idDigest(alias.json?.recordId),
        requestIdSynthetic: aliasRequestId,
        verdictEvidence: pillars[0].verdictEvidence,
    });

    const inputRequestId = 'trace-p19-algorithm-submit-input-01'.slice(0, 64);
    const inputOnSubmit = await client.send('POST', `${API_BASE_PATH}/submissions`, {
        requestId: inputRequestId,
        body: {
            problemId: pillars[0].problemId,
            revisionId: pillars[0].revisionId,
            runtimeId: pillars[0].runtimeId,
            source: pillars[0].source,
            idempotencyKey: 'tracekey-algorithm-submit-input-0001',
            input: '1 2',
        },
    });
    assert.equal(inputOnSubmit.status, 400, 'custom input is a Run-only field');
    assert.equal(inputOnSubmit.json?.error?.code, 'INPUT_ONLY_FOR_RUN');
    assert.equal(inputOnSubmit.headers.get('x-request-id'), inputRequestId);
    assert.equal(inputOnSubmit.json?.error?.requestId, inputRequestId, 'the error envelope must carry the same request id');
    trace.routes.push({
        pillar: 'algorithm',
        operation: 'submit-with-input',
        route: `POST ${API_BASE_PATH}/submissions`,
        status: inputOnSubmit.status,
        errorCode: inputOnSubmit.json?.error?.code,
        requestIdSynthetic: inputRequestId,
        verdictEvidence: 'NOT_RUN_EXTERNAL_SANDBOX',
    });

    trace.assertions.routesTraced = new Set(
        trace.routes.filter((row: any) => ['run', 'submit', 'read'].includes(row.operation)).map((row: any) => `${row.pillar}/${row.operation}`),
    ).size;
    assert.equal(trace.assertions.routesTraced, 12, 'all twelve canonical routes must be traced');
});

test('an unknown record id answers 404 with a correlated envelope, never ROUTE_NOT_FOUND', async () => {
    const requestId = 'trace-p19-unknown-record-01';
    const res = await client.send('GET', `${API_BASE_PATH}/submissions/${'0'.repeat(24)}`, { requestId });
    assert.equal(res.status, 404);
    assert.equal(res.json?.error?.code, 'RECORD_NOT_FOUND');
    assert.equal(res.headers.get('x-request-id'), requestId);
    assert.equal(res.json?.error?.requestId, requestId);
    trace.routes.push({
        operation: 'read-unknown',
        route: `GET ${API_BASE_PATH}/submissions/{rid}`,
        status: res.status,
        errorCode: res.json?.error?.code,
        requestIdSynthetic: requestId,
    });
});

test('the documented 12-route table matches the mounted routes and the OpenAPI contract', () => {
    const text = readFileSync(resolve(REPO_ROOT, JOURNEY_DOC), 'utf8');
    const start = text.indexOf('<!-- journey-route-table:start -->');
    const end = text.indexOf('<!-- journey-route-table:end -->');
    assert.ok(start >= 0 && end > start, `${JOURNEY_DOC} must keep the machine-checked route table markers`);

    const rows = text
        .slice(start, end)
        .split('\n')
        .filter((line) => /^\|\s*\d+\s*\|/.test(line));
    assert.equal(rows.length, 12, `${JOURNEY_DOC} must keep exactly twelve canonical route rows`);

    const expected = new Set<string>();
    for (const pillar of pillars) {
        for (const operation of ['run', 'submit', 'read']) expected.add(`${pillar.key}/${operation}`);
    }

    const documented = new Set<string>();
    const missing: string[] = [];
    for (const row of rows) {
        const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
        const pillar = cells[1];
        const operation = cells[2];
        documented.add(`${pillar}/${operation}`);
        const tokens = routeTokens(cells[3]);
        assert.ok(tokens.length > 0, `row ${cells[0]} (${pillar}/${operation}) must name at least one mounted route`);
        for (const token of tokens) {
            const key = routeKey(token.method, token.path);
            if (!mountKeys.has(key)) missing.push(`${pillar}/${operation}: ${token.method} ${token.path} (${key}) is not mounted`);
            if (!openApiPaths.has(normalizePathTemplate(token.path))) {
                missing.push(`${pillar}/${operation}: ${token.path} is not in the OpenAPI document`);
            }
        }
    }
    assert.deepEqual(missing, [], ['journey table drifted from code:', ...missing].join('\n  '));
    assert.deepEqual([...documented].sort(), [...expected].sort(), 'the twelve rows must cover every pillar and operation exactly once');
    trace.assertions.documentedRows = rows.length;
    trace.assertions.mountedRouteKeys = mountKeys.size;
});

test('the trace report stays redacted', () => {
    const serialized = JSON.stringify(trace);
    for (const forbidden of ['codenavi_sid', 'X-CodeNavi-CSRF', 'csrfToken', '@', 'print(3)', 'SELECT a FROM trace_t']) {
        assert.ok(!serialized.includes(forbidden), `trace must not contain '${forbidden}'`);
    }
    assert.ok(trace.routes.length >= 12, 'the trace must record at least one row per canonical route');
});
