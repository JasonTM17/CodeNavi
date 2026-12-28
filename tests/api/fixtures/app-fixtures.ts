/**
 * Shared MemoryStore/API fixtures for admin-operations and authorization-matrix.
 *
 * Every call returns fresh objects, fresh ObjectIds and a fresh MemoryStore so
 * each test case keeps its own session and cannot observe another test's data.
 * Assertions about permissions, forbidden fields and recipients remain in the
 * owning suite, together with its explicit markers and configuration.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApp } from '../../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../../apps/api/src/platform/store.ts';

const require = createRequire(import.meta.url);
const domain = require('../../../apps/api/src/domain/validation.cjs');

export const DEFAULT_RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;

export function createManifest(options: any = {}) {
    const hiddenInput = options.hiddenInput ?? 'HIDDEN_CASE_MARKER';
    return {
        contractVersion: 1,
        title: options.title ?? 'Shared fixture',
        mode: 'stdin_stdout',
        runtimes: ['python'],
        statement: { vi: 'Fixture statement' },
        difficulty: 'easy',
        tags: [...(options.tags ?? ['fixture'])],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 64,
            pids: 16,
            outputBytes: 65536,
            compileMs: 1000,
            maxSourceBytes: 65536,
        },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: hiddenInput, expected: '9', hidden: true }],
        starterCode: { python: 'print(3)' },
        provenance: { author: 'fixture', license: 'CC0', origin: 'unit-test' },
        mutantSolutions: { python: ['print(0)'] },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
    };
}

export function createRevision(input: {
    id: string;
    domainId: string;
    problemId: number;
    status: string;
    createdBy: number;
    manifest?: any;
    runtimeDigest?: string;
}) {
    const manifest = input.manifest ?? createManifest();
    const digest = domain.digest(manifest);
    return {
        _id: input.id,
        domainId: input.domainId,
        problemId: input.problemId,
        status: input.status,
        manifest,
        digest,
        createdBy: input.createdBy,
        createdAt: new Date(),
        certificate: {
            contractVersion: 1,
            manifestDigest: digest,
            runtimes: {
                python: {
                    referencePassed: true,
                    mutantsRejected: true,
                    executorVersion: 'test-v1',
                    runtimeDigest: input.runtimeDigest ?? DEFAULT_RUNTIME_DIGEST,
                },
            },
        },
    };
}

export async function seedProblem(
    store: any,
    input: { domainId: string; docId: number; owner: number; hidden: boolean; revisionId: string; status?: string },
    options: { manifest?: any; runtimeDigest?: string } = {},
) {
    await store.collection('problems').insertOne({
        domainId: input.domainId,
        docId: input.docId,
        title: `Problem ${input.docId}`,
        content: '',
        tag: [],
        hidden: input.hidden,
        owner: input.owner,
        codenavi: { managed: true },
        createdAt: new Date(),
    });
    await store.collection('codenavi.revisions').insertOne(
        createRevision({
            id: input.revisionId,
            domainId: input.domainId,
            problemId: input.docId,
            status: input.status || 'published',
            createdBy: input.owner,
            manifest: options.manifest,
            runtimeDigest: options.runtimeDigest,
        }),
    );
    if ((input.status || 'published') === 'published') {
        await store.collection('codenavi.publications').insertOne({
            domainId: input.domainId,
            problemId: input.docId,
            revisionId: input.revisionId,
        });
    }
}

export function createRecord(
    input: { domainId: string; uid: number; pid: number; code: string; revisionId: string },
    options: { manifest?: any; time?: number; memory?: number } = {},
) {
    const now = new Date();
    return {
        _id: new ObjectId(),
        domainId: input.domainId,
        pid: input.pid,
        uid: input.uid,
        lang: 'python',
        code: input.code,
        status: 1,
        score: 0,
        time: options.time ?? 0,
        memory: options.memory ?? 0,
        judger: null,
        judgeAt: null,
        rejudged: false,
        codenavi: {
            contractVersion: 1,
            purpose: 'submit',
            mode: 'stdin_stdout',
            runtimeId: 'python',
            revisionId: input.revisionId,
            revisionDigest: domain.digest(options.manifest ?? createManifest()),
            lifecycle: 'finished',
            verdict: 'AC',
            reasonCode: 'OK',
            generation: 1,
            attemptId: 'attempt-1',
            sequence: 0,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
        },
    };
}

export class ClientJar {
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
        if (method !== 'GET' && method !== 'HEAD') {
            requestHeaders.Origin ||= this.origin;
            requestHeaders['Content-Type'] ||= 'application/json';
            if (this.csrfToken) requestHeaders['X-CodeNavi-CSRF'] ||= this.csrfToken;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, {
            method,
            headers: requestHeaders,
            body: payload,
            redirect: 'manual',
        });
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
        assert.equal(res.status, 200);
        this.csrfToken = res.json.csrfToken;
        return res.json;
    }
}

export function createMemoryFixture(options: {
    domains?: string[];
    store?: any;
    authenticate: (req: any) => any;
}) {
    const store = options.store ?? new MemoryStore();
    const base = {
        store,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        authenticate: options.authenticate,
    };
    const fixture: any = { store };
    for (const domainId of options.domains ?? ['alpha']) {
        fixture[domainId] = createApp({ ...base, domainId });
    }
    return fixture;
}

export function createFixtureKit(options: any = {}) {
    const manifestOptions = options.manifest ?? {};
    const runtimeDigest = options.runtimeDigest ?? DEFAULT_RUNTIME_DIGEST;
    const recordOptions = options.record ?? {};
    const manifest = () => createManifest(manifestOptions);
    const revision = (id: string, domainId: string, problemId: number, status: string, createdBy: number) =>
        createRevision({ id, domainId, problemId, status, createdBy, manifest: manifest(), runtimeDigest });
    const seedProblemForStore = (
        store: any,
        input: { domainId: string; docId: number; owner: number; hidden: boolean; revisionId: string; status?: string },
    ) => seedProblem(store, input, { manifest: manifest(), runtimeDigest });
    const record = (input: { domainId: string; uid: number; pid: number; code: string; revisionId: string }) =>
        createRecord(input, { ...recordOptions, manifest: manifest() });
    return { manifest, revision, seedProblem: seedProblemForStore, record };
}
