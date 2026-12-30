#!/usr/bin/env node
/**
 * Phase 02 offline security audit: threat-model control probes, S1–S6 offline
 * checks, permission allow/deny matrix, two-instance session revocation drill
 * (in-process MemoryStore) and exception register with live kill-switch probes.
 *
 * Scope is deliberately narrow: real `createApp` HTTP over a loopback ephemeral
 * port with in-process MemoryStore and synthetic fixtures. It does NOT claim
 * browser HTTPS, real MongoDB two-process, Linux sandbox/SQL worker, staging
 * CSP reports, real OIDC/SMTP providers, GitHub Actions runs or scanner/SBOM
 * evidence. Those are listed in `scope.boundariesNotClaimed` and group `notRun`.
 *
 * The evidence object contains no timestamps, ports, host paths, cookies,
 * tokens, source code or random ids: only statuses, public error codes,
 * booleans, fixed config values and delta counts. Import-safe: importing this
 * module spawns nothing and writes nothing.
 *
 * CLI: node infra/release/security-phase02-audit.mjs
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';
import { MemoryStore, ObjectId } from '../../apps/api/src/platform/store.ts';
import { ROLE_PERMISSIONS, buildUser } from '../../apps/api/src/domain/constants.ts';
import { readRuntimeConfig } from '../../apps/api/src/bootstrap/config/runtime-config.ts';
import { validateSqlCertificate } from '../../apps/api/src/executors/sql/certificate.ts';
import { SlidingRateLimiter } from '../../apps/api/src/platform/http/rate-limit.ts';

const require = createRequire(import.meta.url);
const domain = require('../../apps/api/src/domain/validation.cjs');

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'security-phase02-evidence-v1.json';
export const EVIDENCE_REL = `infra/release/${EVIDENCE_FILENAME}`;
export const SCHEMA_VERSION = 'security-phase02-evidence-v1';
export const SCOPE_LABEL = 'OFFLINE_NODE_HTTP_MEMORY_STORE_PHASE02';
export const AUDIT_DATE = '2026-12-28';
export const EXCEPTION_EXPIRY = '2027-02-13';

const API = '/codenavi/api/v1';
const DOMAIN = 'alpha';
const SESSION_SECRET = 'phase02-audit-session-secret-0123456789abcdef';
const SESSION_SECRET_B = 'phase02-audit-revocation-secret-0123456789ab';
const ADMIN_PASSWORD = 'phase02 audit bootstrap admin password';
const METRICS_TOKEN = 'phase02-audit-metrics-token-0123456789';
const EXECUTOR_VERSION = 'phase02-audit-fixture-v1';
const RUNTIME_DIGEST = `sha256:${'a'.repeat(64)}`;
const HIDDEN_CASE_MARKER = 'PHASE02_HIDDEN_CASE_MARKER';
const SECRET_RECORD_SOURCE = 'PHASE02_LEARNER_SECRET_SOURCE';
const REJUDGE_RECORD_SOURCE = 'PHASE02_REJUDGE_SOURCE';
const CROSS_DOMAIN_SOURCE = 'PHASE02_BETA_SOURCE';
const SECRET_MARKERS = [HIDDEN_CASE_MARKER, SECRET_RECORD_SOURCE, REJUDGE_RECORD_SOURCE, CROSS_DOMAIN_SOURCE];

const DRILL_PASSWORD = 'phase02 drill learner password';
const DRILL_NEW_PASSWORD = 'phase02 drill rotated password';
const DRILL_USERNAME = 'phase02_drill_learner';

export const THREAT_MODEL_BOUNDARIES = Object.freeze([
    { id: 'browser-to-api', owner: 'identity', title: 'Browser to API' },
    { id: 'api-to-storage', owner: 'data', title: 'API to DB and storage' },
    { id: 'api-to-worker-to-execution', owner: 'judge', title: 'API to worker to execution environment' },
    { id: 'ci-to-staging-to-production', owner: 'operations', title: 'CI to staging to production' },
]);

export const SECRET_CATALOG_NAMES = Object.freeze([
    'CODENAVI_SESSION_SECRET',
    'CODENAVI_METRICS_TOKEN',
    'CODENAVI_MONGO_URL',
    'mongo_root_password',
    'bootstrap_admin_password',
    'CODENAVI_SQL_TOKEN',
    'CODENAVI_SMTP_URL',
    'OIDC clientSecret',
    'config.json Mongo URI',
    'TLS certificate and key',
    'passwordHash',
    'GITHUB_TOKEN',
]);

export const BOUNDARIES_NOT_CLAIMED = Object.freeze([
    'two-browser-tabs-https',
    'real-mongo-two-instance-tc02',
    'linux-isolated-judge-host',
    'staging-csp-report-only',
    'github-actions-ci',
    'real-oidc-smtp-providers',
    'secret-cve-image-sbom-scan',
    'production-offhost-encrypted-backup-restore',
]);

export const REQUIRED_EXCEPTION_IDS = Object.freeze([
    'JUDGE-001',
    'SQL-001',
    'JUDGE-003',
    'F2',
    'P-01/P-02',
    'AUTH-008',
    'AUTH-009',
    'OPS-001',
    'SUPPLY-001',
]);

export const NOT_RUN_BOUNDARIES = Object.freeze({
    S1: ['multi-domain-real-mongo-index-drill', 'real-browser-route-matrix'],
    S2: ['two-browser-tabs-over-https', 'real-mongo-two-instance-tc02-rerun', 'real-oidc-smtp-providers'],
    S3: ['staging-csp-report-only-real-browser', 'https-secure-cookie-browser-jar'],
    S4: ['linux-isolated-judge-host-sandbox-certification', 'sql-worker-linux-isolation-certification', 'two-process-mongo-g5-harness'],
    S5: ['secret-scan', 'dependency-cve-audit', 'image-scan', 'sbom', 'app-image-digest', 'offhost-encrypted-backup-restore', 'retention-erasure-drill'],
    S6: ['staging-secret-rotation-drill', 'github-actions-ci-run', 'branch-protection-audit', 'periodic-access-review-signoff'],
});

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function canonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

function manifestFor(title) {
    return {
        contractVersion: 1,
        title,
        statement: { vi: 'De kiem thu tong hop Phase 02; khong phai de that.' },
        mode: 'stdin_stdout',
        runtimes: ['python'],
        difficulty: 'easy',
        tags: ['phase02'],
        limits: {
            cpuMs: 1000,
            wallMs: 2000,
            memoryMb: 128,
            pids: 16,
            outputBytes: 10000,
            compileMs: 1000,
            maxSourceBytes: 10000,
        },
        algorithm: { version: 1, mode: 'stdin_stdout', comparison: { kind: 'tokens' } },
        samples: [{ input: '1 2', expected: '3' }],
        testcases: [{ id: 'hidden', input: HIDDEN_CASE_MARKER, expected: 'PHASE02_HIDDEN_EXPECTED', hidden: true }],
        starterCode: { python: 'print(3)' },
        referenceSolutions: { python: 'print(3)' },
        mutantSolutions: { python: ['print(0)'] },
        provenance: { author: 'phase02 audit fixture', license: 'CC0-1.0', origin: 'synthetic' },
    };
}

function certificateFor(manifest) {
    const digest = domain.digest(manifest);
    return {
        digest,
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
    };
}

async function seedProblem(store, input) {
    const manifest = input.manifest || manifestFor(input.title);
    const { digest, certificate } = certificateFor(manifest);
    await store.collection('problems').insertOne({
        domainId: input.domainId || DOMAIN,
        docId: input.docId,
        title: input.title,
        content: '',
        tag: [],
        hidden: input.hidden === true,
        owner: input.owner,
        codenavi: { managed: true },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    await store.collection('codenavi.revisions').insertOne({
        _id: input.revisionId,
        domainId: input.domainId || DOMAIN,
        problemId: input.docId,
        status: input.status || 'published',
        manifest,
        digest,
        createdBy: input.owner,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        certificate,
    });
    if ((input.status || 'published') === 'published') {
        await store.collection('codenavi.publications').insertOne({
            domainId: input.domainId || DOMAIN,
            problemId: input.docId,
            revisionId: input.revisionId,
        });
    }
    return { manifest, digest };
}

function recordDoc(input) {
    const manifest = input.manifest || manifestFor(input.title || 'Phase02 record fixture');
    const digest = input.digest || domain.digest(manifest);
    const now = new Date('2026-01-02T00:00:00.000Z');
    return {
        _id: new ObjectId(),
        domainId: input.domainId || DOMAIN,
        pid: input.pid,
        uid: input.uid,
        lang: 'python',
        code: input.code,
        status: 1,
        score: 0,
        time: 0,
        memory: 0,
        judger: null,
        judgeAt: now,
        rejudged: false,
        codenavi: {
            contractVersion: 1,
            purpose: 'submit',
            mode: 'stdin_stdout',
            runtimeId: 'python',
            revisionId: input.revisionId,
            revisionDigest: digest,
            lifecycle: 'finished',
            verdict: 'AC',
            reasonCode: 'OK',
            generation: 1,
            attemptId: `phase02-attempt-${String(input.uid)}`,
            sequence: 0,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
        },
    };
}

function installTrustedExecutor(app) {
    app.service.capabilities.set('stdin_stdout:python', {
        version: EXECUTOR_VERSION,
        runtimeDigest: RUNTIME_DIGEST,
        verified: true,
        cancellationSafe: true,
        customRunVerified: true,
        evidenceRef: 'phase02-audit:trusted-in-process-fixture-no-sandbox',
        execute: async () => ({ verdict: 'AC', reasonCode: 'PHASE02_FIXTURE_AC', timeMs: 1, memoryKiB: 1 }),
    });
}

function phase02Overlay(req) {
    const overlayRole = req.headers['x-phase02-role'];
    if (!overlayRole) return null;
    const uid = Number(req.headers['x-phase02-uid'] || '0');
    if (overlayRole === 'no-view') {
        const user = buildUser(uid, 'No View', 'learner');
        user.permissions.view = false;
        return user;
    }
    if (overlayRole === 'no-view-problem') {
        const user = buildUser(uid, 'No View Problem', 'learner');
        user.permissions.viewProblem = false;
        return user;
    }
    if (overlayRole === 'author-no-data') {
        const user = buildUser(uid, 'Author No Data', 'author');
        user.permissions.readProblemData = false;
        return user;
    }
    return null;
}

class Client {
    constructor(origin) {
        this.origin = origin;
        this.cookie = '';
        this.csrf = '';
    }

    async req(method, path, body, options = {}) {
        const headers = { Accept: 'application/json', Origin: this.origin, ...(options.headers || {}) };
        if (this.cookie) headers.Cookie = this.cookie;
        let payload;
        if (method !== 'GET' && method !== 'HEAD') {
            headers['Content-Type'] = 'application/json';
            if (this.csrf && options.omitCsrf !== true) headers['X-CodeNavi-CSRF'] = this.csrf;
            payload = JSON.stringify(body ?? {});
        }
        const res = await fetch(`${this.origin}${path}`, { method, headers, body: payload, redirect: 'manual' });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        const text = await res.text();
        let json = null;
        try {
            json = JSON.parse(text);
        } catch {
            json = null;
        }
        return { status: res.status, headers: res.headers, text, json, setCookie };
    }

    async prime() {
        const res = await this.req('GET', `${API}/session`);
        if (res.json && typeof res.json.csrfToken === 'string') this.csrf = res.json.csrfToken;
        return res;
    }
}

async function registerUser(origin, username, email) {
    const client = new Client(origin);
    await client.prime();
    const password = `phase02 password for ${username}`;
    const res = await client.req('POST', `${API}/auth/register`, {
        username,
        displayName: username,
        password,
        ...(email ? { email } : {}),
    });
    if (res.status === 201 && res.json?.csrfToken) client.csrf = res.json.csrfToken;
    return { client, password, id: res.json?.user?.id, status: res.status };
}

function errorCodeOf(res) {
    return typeof res?.json?.error?.code === 'string' ? res.json.error.code : null;
}

function parseCookieHeader(header) {
    const parts = String(header || '').split(';').map((part) => part.trim());
    const [pair, ...attributes] = parts;
    const attrs = new Map();
    for (const attr of attributes) {
        const index = attr.indexOf('=');
        if (index === -1) attrs.set(attr.toLowerCase(), '');
        else attrs.set(attr.slice(0, index).toLowerCase(), attr.slice(index + 1));
    }
    const eq = String(pair || '').indexOf('=');
    return {
        name: eq === -1 ? String(pair || '') : String(pair).slice(0, eq),
        value: eq === -1 ? '' : String(pair).slice(eq + 1),
        attributes: attrs,
    };
}

function hasSecretMarker(text) {
    return SECRET_MARKERS.some((marker) => String(text || '').includes(marker));
}

const COUNT_KEYS = ['records', 'tasks', 'operations', 'audit', 'problems', 'revisions'];

async function writeCounts(store) {
    return {
        records: await store.collection('records').countDocuments(),
        tasks: await store.collection('tasks').countDocuments(),
        operations: await store.collection('codenavi.operations').countDocuments(),
        audit: await store.collection('codenavi.audit').countDocuments(),
        problems: await store.collection('problems').countDocuments(),
        revisions: await store.collection('codenavi.revisions').countDocuments(),
    };
}

function diffCounts(before, after) {
    const out = {};
    for (const key of COUNT_KEYS) out[key] = after[key] - before[key];
    return out;
}

function zeroDelta(delta) {
    return Boolean(delta) && COUNT_KEYS.every((key) => delta[key] === 0);
}

async function measure(store, fn) {
    const before = await writeCounts(store);
    const res = await fn();
    const after = await writeCounts(store);
    return { res, delta: diffCounts(before, after) };
}

export function parseComposeServices(text) {
    const lines = String(text).split(/\r?\n/);
    const start = lines.findIndex((line) => /^services:\s*$/.test(line));
    const blocks = {};
    if (start === -1) return blocks;
    let current = null;
    let buffer = [];
    for (let index = start + 1; index < lines.length; index += 1) {
        const line = lines[index];
        if (/^[A-Za-z]/.test(line)) break;
        const header = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (header) {
            if (current) blocks[current] = buffer.join('\n');
            current = header[1];
            buffer = [];
            continue;
        }
        if (current) buffer.push(line);
    }
    if (current) blocks[current] = buffer.join('\n');
    return blocks;
}

export const COMPOSE_SECCOMP_ALLOWLIST_REL = 'infra/docker/sandbox/seccomp-go-runner.json';
export const COMPOSE_REQUIRED_SERVICES = Object.freeze([
    'gateway',
    'spring-server',
    'postgres',
    'sql-worker',
    'go-runner',
    'sql-sandbox-pg',
    'sql-sandbox-mysql',
]);
export const SECCOMP_FORBIDDEN_ALLOWED_SYSCALLS = Object.freeze([
    'mount',
    'ptrace',
    'unshare',
    'setns',
    'bpf',
    'init_module',
    'reboot',
]);

function tmpfsEntries(blockText) {
    const match = /^\s+tmpfs:\s*\n((?:\s+-\s+[^\n]*\n?)*)/m.exec(blockText);
    if (!match) return [];
    return match[1]
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.replace(/^-\s*/, ''));
}

export function evaluateSeccompAllowlist(profile) {
    const issues = [];
    const syscalls = Array.isArray(profile?.syscalls) ? profile.syscalls : [];
    const allowed = new Set();
    const denied = new Set();
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        issues.push('seccomp-profile-missing');
    } else {
        if (profile.defaultAction !== 'SCMP_ACT_ERRNO') issues.push('seccomp-default-action-not-errno');
        if (!Array.isArray(profile.architectures) || profile.architectures.length === 0) issues.push('seccomp-architectures-missing');
        if (syscalls.length === 0) issues.push('seccomp-syscall-rules-missing');
        for (const rule of syscalls) {
            const names = Array.isArray(rule?.names) ? rule.names : [];
            if (rule?.action === 'SCMP_ACT_ALLOW') names.forEach((name) => allowed.add(name));
            if (rule?.action === 'SCMP_ACT_ERRNO') names.forEach((name) => denied.add(name));
        }
        if (allowed.size === 0) issues.push('seccomp-allowlist-empty');
        if (denied.size === 0) issues.push('seccomp-explicit-deny-list-missing');
        for (const syscall of SECCOMP_FORBIDDEN_ALLOWED_SYSCALLS) {
            if (allowed.has(syscall)) issues.push(`seccomp-forbidden-syscall-allowed:${syscall}`);
        }
    }
    return {
        valid: issues.length === 0,
        issues,
        syscallRuleCount: syscalls.length,
        allowedSyscallCount: allowed.size,
        deniedSyscallCount: denied.size,
    };
}

export function evaluateComposeTopology(composeText, options = {}) {
    const blocks = parseComposeServices(composeText);
    const block = (name) => (typeof blocks[name] === 'string' ? blocks[name] : '');
    const serviceNames = Object.keys(blocks).sort();
    const seccomp = evaluateSeccompAllowlist(options.seccompProfile ?? null);
    const structureIssues = [];

    // False-negative guards: an empty, truncated or renamed compose must never pass.
    if (serviceNames.length === 0) structureIssues.push('compose-services-not-parsed');
    for (const name of COMPOSE_REQUIRED_SERVICES) {
        if (!Object.prototype.hasOwnProperty.call(blocks, name)) structureIssues.push(`compose-service-missing:${name}`);
        else if (block(name).trim().length === 0) structureIssues.push(`compose-service-empty:${name}`);
    }

    const legacySandboxPresent = Object.prototype.hasOwnProperty.call(blocks, 'sandbox');
    const privilegedServices = Object.entries(blocks)
        .filter(([, text]) => /\bprivileged:\s*(?:true|"true"|'true')\b/m.test(text))
        .map(([name]) => name)
        .sort();
    const dockerSocketServices = Object.entries(blocks)
        .filter(([, text]) => /docker\.sock/.test(text))
        .map(([name]) => name)
        .sort();

    const goRunner = block('go-runner');
    const sqlWorker = block('sql-worker');
    const pg = block('sql-sandbox-pg');
    const mysql = block('sql-sandbox-mysql');
    const web = block('spring-server') || block('web');
    const gateway = block('gateway');

    const sandboxFacts = (text) => {
        const tmpfs = tmpfsEntries(text);
        return {
            capDropAll: /^\s+cap_drop:\s*\[ALL\]\s*$/m.test(text),
            readOnly: /^\s+read_only:\s*true\s*$/m.test(text),
            noNewPrivileges: /no-new-privileges:true/.test(text),
            tmpfsEntryCount: tmpfs.length,
            tmpfsNoexec: tmpfs.length > 0 && tmpfs.every((entry) => entry.includes('noexec')),
            notPublished: !/^\s+ports:/m.test(text),
            internalNetworkOnly: /^\s+networks:\s*\[sqlsandbox\]\s*$/m.test(text),
        };
    };
    const sqlSandboxPg = sandboxFacts(pg);
    const sqlSandboxMysql = sandboxFacts(mysql);
    const sqlSandboxCompliant = (facts) => facts.capDropAll
        && facts.readOnly
        && facts.noNewPrivileges
        && facts.tmpfsNoexec
        && facts.notPublished
        && facts.internalNetworkOnly;
    const sqlSandboxNetworkInternal = /^\s*sqlsandbox:\s*\{internal:\s*true\}\s*$/m.test(String(composeText));
    const sqlWorkerHasJudgeProfile = /^\s+profiles:\s*\[judge\]\s*$/m.test(sqlWorker);
    const sqlWorkerSandboxNetwork = /^\s+networks:\s*\[[^\]]*\bsqlsandbox\b[^\]]*\]\s*$/m.test(sqlWorker);
    const goRunnerHasJudgeProfile = /^\s+profiles:\s*\[judge\]\s*$/m.test(goRunner);
    const goRunnerSeccompAllowlistReferenced = /seccomp:\.\/sandbox\/seccomp-go-runner\.json/.test(goRunner);
    const goRunnerReadOnly = /^\s+read_only:\s*true\s*$/m.test(goRunner);
    const goRunnerCapDropAll = /^\s+cap_drop:\s*\[ALL\]\s*$/m.test(goRunner);
    const goRunnerNoNewPrivileges = /no-new-privileges:true/.test(goRunner);
    const goRunnerCgroupPrivate = /^\s+cgroup:\s*private\s*$/m.test(goRunner);
    const sqlSandboxInternalOnly = sqlSandboxCompliant(sqlSandboxPg)
        && sqlSandboxCompliant(sqlSandboxMysql)
        && sqlSandboxNetworkInternal
        && sqlWorkerSandboxNetwork;
    const judgeSeccompAllowlistPresent = seccomp.valid && goRunnerSeccompAllowlistReferenced;

    const requiredControls = {
        goRunnerHasJudgeProfile,
        goRunnerSeccompAllowlistReferenced,
        goRunnerReadOnly,
        goRunnerCapDropAll,
        goRunnerNoNewPrivileges,
        goRunnerCgroupPrivate,
        sqlWorkerHasJudgeProfile,
        sqlWorkerSandboxNetwork,
        sqlSandboxNetworkInternal,
        sqlSandboxPgCapDropAll: sqlSandboxPg.capDropAll,
        sqlSandboxPgReadOnly: sqlSandboxPg.readOnly,
        sqlSandboxPgTmpfsNoexec: sqlSandboxPg.tmpfsNoexec,
        sqlSandboxPgNotPublished: sqlSandboxPg.notPublished,
        sqlSandboxPgInternalNetworkOnly: sqlSandboxPg.internalNetworkOnly,
        sqlSandboxMysqlCapDropAll: sqlSandboxMysql.capDropAll,
        sqlSandboxMysqlReadOnly: sqlSandboxMysql.readOnly,
        sqlSandboxMysqlTmpfsNoexec: sqlSandboxMysql.tmpfsNoexec,
        sqlSandboxMysqlNotPublished: sqlSandboxMysql.notPublished,
        sqlSandboxMysqlInternalNetworkOnly: sqlSandboxMysql.internalNetworkOnly,
        seccompAllowlistValid: seccomp.valid,
    };
    for (const [flag, located] of Object.entries(requiredControls)) {
        if (located !== true) structureIssues.push(`compose-control-not-located:${flag}`);
    }

    const compose = {
        serviceNames,
        blockCount: serviceNames.length,
        legacySandboxPresent,
        privilegedServices,
        dockerSocketServices,
        goRunnerHasJudgeProfile,
        goRunnerSeccompAllowlistReferenced,
        goRunnerReadOnly,
        goRunnerCapDropAll,
        goRunnerNoNewPrivileges,
        goRunnerCgroupPrivate,
        sqlWorkerHasJudgeProfile,
        sqlWorkerSandboxNetwork,
        sqlSandboxNetworkInternal,
        sqlSandboxPg,
        sqlSandboxMysql,
        sqlSandboxInternalOnly,
        judgeSeccompAllowlistPresent,
        seccompAllowlist: {
            valid: seccomp.valid,
            syscallRuleCount: seccomp.syscallRuleCount,
            allowedSyscallCount: seccomp.allowedSyscallCount,
            deniedSyscallCount: seccomp.deniedSyscallCount,
            issues: seccomp.issues,
        },
        structureCheck: {
            ok: structureIssues.length === 0,
            issues: structureIssues,
        },
        webReadOnly: /^\s+read_only:\s*true\s*$/m.test(web),
        webCapDropAll: /^\s+cap_drop:\s*\[ALL\]\s*$/m.test(web),
        webNoNewPrivileges: /no-new-privileges:true/.test(web),
        gatewayLoopbackBind: /127\.0\.0\.1:\$\{CODENAVI_HTTP_PORT/.test(gateway),
        gatewayReadOnly: /^\s+read_only:\s*true\s*$/m.test(gateway),
        gatewayCapDropAll: /^\s+cap_drop:\s*\[ALL\]\s*$/m.test(gateway),
        databaseNetworkInternal: /database:\s*\{internal:\s*true\}/.test(String(composeText)),
        controlNetworkInternal: /control:\s*\{internal:\s*true\}/.test(String(composeText)),
    };
    compose.judgeProfileLeastPrivilegeOptIn = structureIssues.length === 0
        && legacySandboxPresent === false
        && privilegedServices.length === 0
        && dockerSocketServices.length === 0
        && goRunnerHasJudgeProfile
        && goRunnerSeccompAllowlistReferenced
        && goRunnerReadOnly
        && goRunnerCapDropAll
        && goRunnerNoNewPrivileges
        && goRunnerCgroupPrivate
        && sqlWorkerHasJudgeProfile
        && sqlWorkerSandboxNetwork
        && sqlSandboxNetworkInternal
        && sqlSandboxInternalOnly
        && seccomp.valid;
    compose.webNoPrivilegedNoDockerSocket = !/privileged:\s*true/.test(web)
        && !/docker\.sock/.test(web)
        && compose.webReadOnly
        && compose.webCapDropAll
        && compose.webNoNewPrivileges;
    compose.loopbackAndInternalNetworks = compose.gatewayLoopbackBind
        && compose.gatewayReadOnly
        && compose.gatewayCapDropAll
        && compose.databaseNetworkInternal
        && compose.controlNetworkInternal;
    return compose;
}

function readSourceAudit(rootDir) {
    const read = (rel) => (existsSync(resolve(rootDir, rel)) ? readFileSync(resolve(rootDir, rel), 'utf8') : '');
    const composeText = read('infra/docker/compose.yaml');
    let seccompProfile = null;
    const seccompText = read(COMPOSE_SECCOMP_ALLOWLIST_REL);
    if (seccompText.trim().length > 0) {
        try {
            seccompProfile = JSON.parse(seccompText);
        } catch {
            seccompProfile = null;
        }
    }
    const compose = evaluateComposeTopology(composeText, { seccompProfile });

    const ciText = read('.github/workflows/ci.yml');
    const usesRefs = [...ciText.matchAll(/^\s*-?\s*uses:\s*(\S+)\s*$/gm)].map((match) => match[1]);
    const pinnedUses = usesRefs.filter((ref) => /@[0-9a-f]{40}$/.test(ref));
    const checkoutUses = usesRefs.filter((ref) => ref.startsWith('actions/checkout@')).length;
    const persistFalse = [...ciText.matchAll(/persist-credentials:\s*false/g)].length;
    const secretRefs = [...ciText.matchAll(/\bsecrets\./g)].length;
    const ci = {
        permissionsContentsRead: /^permissions:\s*\n\s+contents:\s*read\s*$/m.test(ciText),
        writePermissionPresent: /^\s+[a-z-]+:\s*write\s*$/m.test(ciText),
        secretReferenceCount: secretRefs,
        usesReferenceCount: usesRefs.length,
        pinnedUsesReferenceCount: pinnedUses.length,
        unpinnedUsesReferenceCount: usesRefs.length - pinnedUses.length,
        checkoutUsesCount: checkoutUses,
        persistCredentialsFalseCount: persistFalse,
        allCheckoutsPersistCredentialsFalse: checkoutUses > 0 && persistFalse >= checkoutUses,
        environmentBlockPresent: /^\s+environment:\s*/m.test(ciText),
        deployJobPresent: /^\s{2}[A-Za-z0-9_-]*(deploy|release|publish)[A-Za-z0-9_-]*:\s*$/m.test(ciText),
    };
    ci.leastPrivilegeNoSecrets = ci.permissionsContentsRead
        && !ci.writePermissionPresent
        && ci.secretReferenceCount === 0
        && ci.unpinnedUsesReferenceCount === 0
        && ci.allCheckoutsPersistCredentialsFalse;
    ci.noDeployWorkflow = !ci.environmentBlockPresent && !ci.deployJobPresent;

    let nodeLock = {
        lockfileVersion: null,
        packageCount: 0,
        workspaceEntryCount: 0,
        integrityCount: 0,
        allResolvedHaveIntegrity: false,
    };
    try {
        const lock = JSON.parse(read('package-lock.json'));
        const packages = lock?.packages && typeof lock.packages === 'object' ? lock.packages : {};
        const entries = Object.entries(packages).filter(([key, value]) => key !== '' && value && value.link !== true);
        const resolvedEntries = entries.filter(([, value]) => typeof value.resolved === 'string');
        const workspaceEntries = entries.filter(([, value]) => typeof value.resolved !== 'string');
        const withIntegrity = resolvedEntries.filter(([, value]) => typeof value.integrity === 'string' && value.integrity.length > 0).length;
        nodeLock = {
            lockfileVersion: lock?.lockfileVersion ?? null,
            packageCount: entries.length,
            workspaceEntryCount: workspaceEntries.length,
            integrityCount: withIntegrity,
            allResolvedHaveIntegrity: resolvedEntries.length > 0 && withIntegrity === resolvedEntries.length,
        };
    } catch {
        /* missing or malformed lockfile stays false in evidence */
    }

    const pythonLines = read('workers/sql/requirements.lock')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
    const pythonPins = pythonLines.filter((line) => !line.startsWith('-'));
    const pythonLock = {
        ciInstallUsesRequireHashes: /python -m pip install --require-hashes -r workers\/sql\/requirements\.lock/.test(ciText),
        pinCount: pythonPins.length,
        allPinsHaveSha256Hash: pythonPins.length > 0 && pythonPins.every((line) => /--hash=sha256:[a-f0-9]{64}/.test(line)),
    };

    let imageLock = { imageCount: 0, allDigestPinned: false };
    try {
        const parsed = JSON.parse(read('infra/docker/images.lock.json'));
        const values = Object.values(parsed?.images || {});
        imageLock = {
            imageCount: values.length,
            allDigestPinned: values.length > 0 && values.every((value) => typeof value === 'string' && /@sha256:[a-f0-9]{64}$/.test(value)),
        };
    } catch {
        /* missing or malformed image lock stays false in evidence */
    }

    const securityDoc = read('docs/security-phase02.md');
    const threatModel = {
        docPresent: securityDoc.length > 0,
        boundaryIds: THREAT_MODEL_BOUNDARIES.map((boundary) => boundary.id),
        boundaryDocsPresent: THREAT_MODEL_BOUNDARIES.every((boundary) => securityDoc.includes(boundary.id)),
        secretNameCount: SECRET_CATALOG_NAMES.length,
        secretNames: [...SECRET_CATALOG_NAMES],
        secretNameDocsPresent: SECRET_CATALOG_NAMES.every((name) => securityDoc.includes(name)),
        drillChecklistDocsPresent: securityDoc.includes('phase02-revocation-drill') && securityDoc.includes('phase02-key-rotation-drill'),
    };

    return { compose, ci, nodeLock, pythonLock, imageLock, threatModel };
}

function exceptionRegister(probes) {
    const allTrue = (ids) => ids.every((id) => probes[id] === true);
    const entry = (id, owner, kind, mechanism, probeIds, limitation) => ({
        id,
        owner,
        expiresOn: EXCEPTION_EXPIRY,
        kind,
        killSwitch: {
            kind,
            mechanism,
            probeIds,
            verified: allTrue(probeIds),
        },
        limitation,
    });
    return [
        entry(
            'JUDGE-001',
            'judge',
            'RUNTIME_LIVE_PROBE',
            'Judge runtimes are opt-in (go-runner and sql-worker carry the judge compose profile) with zero privileged services, zero docker.sock mounts and a deny-by-default seccomp allowlist on go-runner; uncertified runtimes are not advertised and admission fails closed with 503 CAPABILITY_UNAVAILABLE and zero writes.',
            ['judgeProfileLeastPrivilegeOptIn', 'judgeSeccompAllowlistPresent', 'webNoDockerSocketNoPrivileged', 'defaultRosterOmitsUncertifiedRuntimes', 'noCapabilityAdmissionDenied', 'noRosterReadyStrictFailsClosed'],
            'Seccomp allowlist, no-socket and no-privileged layout are verified statically from compose and the allowlist file; runtime enforcement plus Linux namespace/cgroup certification remain NOT_RUN.',
        ),
        entry(
            'SQL-001',
            'judge',
            'RUNTIME_LIVE_PROBE',
            'SQL executors are absent without a valid native certificate and token; SQL judge profile is opt-in and its ephemeral schema sandboxes are internal-only with cap_drop ALL, read_only and noexec tmpfs; without capability admission fails closed.',
            ['judgeProfileLeastPrivilegeOptIn', 'sqlSandboxInternalOnly', 'sqlCertificateRejected', 'sqlAbsentWithoutCertificate', 'noCapabilityAdmissionDenied'],
            'Internal-only network, no published ports and noexec tmpfs are static compose config; runtime no-network/slot cleanup on Linux remains NOT_RUN.',
        ),
        entry(
            'JUDGE-003',
            'judge',
            'RUNTIME_LIVE_PROBE',
            'Pattern harness is not advertised as anti-cheat; without a certified capability admission fails closed with zero writes.',
            ['defaultRosterOmitsUncertifiedRuntimes', 'noCapabilityAdmissionDenied'],
            'Does not claim Pattern nonce resistance; process/VM isolation remains required before advertising Pattern runtime.',
        ),
        entry(
            'F2',
            'frontend',
            'CONFIG_ONLY',
            'CSP is emitted centrally on every response class; narrowing style-src/font-src removes inline style and Google Fonts while strict script-src and frame-ancestors stay enforced.',
            ['cspCentralHeaderAllClasses', 'cspStrictScriptAndFrame', 'cspStyleExceptionPresent'],
            'Config-time header change, not a runtime toggle; staging CSP report-only validation is NOT_RUN.',
        ),
        entry(
            'P-01/P-02',
            'data',
            'PARTIAL',
            'Removing executor capabilities stops new submission admission with 503 and zero record/task/operation writes.',
            ['noCapabilityAdmissionDenied'],
            'Partial: blocks new source intake only; it does not delete or expire already stored source, records, audit or user PII.',
        ),
        entry(
            'AUTH-008',
            'identity',
            'RUNTIME_LIVE_PROBE',
            'Missing OIDC provider returns 404 OIDC_PROVIDER_UNKNOWN; missing SMTP/verification delivery creates no reset or verification token.',
            ['oidcProviderFailClosed', 'passwordResetNoChannelFailsClosed', 'emailVerifyNoChannelFailsClosed'],
            'Real external IdP and SMTP delivery remain NOT_RUN; local fail-closed behavior is proven.',
        ),
        entry(
            'AUTH-009',
            'operations',
            'PARTIAL',
            'Sliding limiter rejects over-limit requests with 429 RATE_LIMITED.',
            ['rateLimitRejectsOverLimit'],
            'Partial: single-process limiter probe here; multi-process shared limiter is covered by the existing Mongo TC-02 integration test, distributed edge limiter absent.',
        ),
        entry(
            'OPS-001',
            'operations',
            'CONFIG_ONLY',
            'Production boot refuses missing Mongo/session secret and forbids devLocal; gateway binds loopback only; database/control networks are internal; no CI deploy job exists.',
            ['productionRequiresMongo', 'productionRequiresSessionSecret', 'productionRejectsDevLocal', 'loopbackAndInternalNetworks', 'noCiDeployJob'],
            'Containment only; off-host encrypted backup/restore and staged deployment approval/rollback remain NOT_RUN.',
        ),
        entry(
            'SUPPLY-001',
            'operations',
            'CONFIG_ONLY',
            'CI runs with read-only contents permission, zero secrets, SHA-pinned actions and non-persisted checkout credentials; Node lock integrity, Python hash pins and base image digests are verified.',
            ['ciLeastPrivilegeNoSecrets', 'nodeLockIntegrityComplete', 'pythonLockPinnedWithHashes', 'imageDigestsPinned'],
            'Containment only; secret scanning, dependency CVE audit, image scan, SBOM, application image digest and signing remain NOT_RUN.',
        ),
    ];
}

function validExpiry(value, auditDate) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value > auditDate;
}

export function evaluateSecurityEvidence(evidence) {
    const permissionCases = evidence.permissionCases || {};
    const expectedPermissions = Object.keys(evidence.rolePermissions?.learner || {});
    const failingPermissions = [];
    for (const [name, entry] of Object.entries(permissionCases)) {
        const allow = entry?.allow || {};
        const deny = entry?.deny || {};
        const allowOk = allow.expectationMet === true && Number.isInteger(allow.status) && allow.status >= 200 && allow.status < 400;
        const denyOk = Number.isInteger(deny.status) && deny.status >= 400
            && typeof deny.errorCode === 'string' && deny.errorCode.length > 0
            && zeroDelta(deny.delta)
            && deny.secretLeaked === false
            && deny.stateUnchanged === true;
        if (!allowOk || !denyOk) failingPermissions.push(name);
    }
    const missingPermissions = expectedPermissions.filter((name) => !Object.prototype.hasOwnProperty.call(permissionCases, name));
    const permissionsTotal = Object.keys(permissionCases).length;
    const permissionsComplete = permissionsTotal - failingPermissions.length;
    const allSensitivePermissionsHaveAllowAndDeny = expectedPermissions.length > 0
        && missingPermissions.length === 0
        && failingPermissions.length === 0

    const drill = evidence.revocationDrill || {};
    const revocationChecks = {
        controlWriteAdmitted: drill.controlWrite?.status === 202
            && drill.controlWrite?.delta?.records === 1
            && drill.controlWrite?.delta?.tasks === 1
            && drill.controlWrite?.delta?.operations === 1,
        missingCsrfRefused: drill.missingCsrf?.status === 403
            && drill.missingCsrf?.errorCode === 'CSRF'
            && zeroDelta(drill.missingCsrf?.delta),
        passwordChangeRevokedSessions: drill.passwordChange?.status === 200
            && drill.passwordChange?.sessionsRemaining === 0,
        revokedTabBWriteRefused: drill.revokedTabBWrite?.status === 401
            && drill.revokedTabBWrite?.errorCode === 'AUTHENTICATION_REQUIRED'
            && zeroDelta(drill.revokedTabBWrite?.delta),
        revokedTabAWriteRefused: drill.revokedTabAWrite?.status === 401
            && drill.revokedTabAWrite?.errorCode === 'AUTHENTICATION_REQUIRED'
            && zeroDelta(drill.revokedTabAWrite?.delta),
        revokedTabBResolvesGuest: drill.revokedTabBSession?.userIsNull === true,
        suspensionRevokedSessions: drill.suspension?.status === 200
            && drill.suspension?.sessionsRemaining === 0
            && drill.suspension?.revokedWriteStatus === 401
            && drill.suspension?.revokedWriteErrorCode === 'AUTHENTICATION_REQUIRED'
            && zeroDelta(drill.suspension?.revokedWriteDelta)
            && drill.suspension?.userIsNull === true,
        roleDowngradeRechecks: drill.roleDowngrade?.authoringStatus === 201
            && drill.roleDowngrade?.authoringDelta?.problems === 1
            && drill.roleDowngrade?.authoringDelta?.revisions === 1
            && drill.roleDowngrade?.sessionRowsRemainingPositive === true
            && drill.roleDowngrade?.downgradedStatus === 403
            && drill.roleDowngrade?.errorCode === 'PERMISSION_DENIED'
            && zeroDelta(drill.roleDowngrade?.delta),
    };
    const revocationDrillPassed = Object.values(revocationChecks).every(Boolean);

    const probes = evidence.probeResults || {};
    const register = Array.isArray(evidence.exceptionRegister) ? evidence.exceptionRegister : [];
    const exceptionIssues = [];
    const seen = new Set();
    const verifiedKillSwitchIds = [];
    for (const item of register) {
        const prefix = item && typeof item.id === 'string' && item.id ? item.id : '<missing-id>';
        if (!item || typeof item.id !== 'string' || !item.id) exceptionIssues.push(`${prefix}:missing-id`);
        else if (seen.has(item.id)) exceptionIssues.push(`${prefix}:duplicate-id`);
        else seen.add(item.id);
        if (!item || typeof item.owner !== 'string' || !item.owner.trim()) exceptionIssues.push(`${prefix}:missing-owner`);
        if (!item || !validExpiry(item.expiresOn, evidence.auditDate || AUDIT_DATE)) exceptionIssues.push(`${prefix}:invalid-expiry`);
        const killSwitch = item?.killSwitch;
        if (!killSwitch || typeof killSwitch.mechanism !== 'string' || !killSwitch.mechanism.trim()) {
            exceptionIssues.push(`${prefix}:missing-kill-switch-mechanism`);
        }
        if (!killSwitch || !['RUNTIME_LIVE_PROBE', 'CONFIG_ONLY', 'PARTIAL'].includes(killSwitch.kind)) {
            exceptionIssues.push(`${prefix}:invalid-kill-switch-kind`);
        }
        if (!killSwitch || !Array.isArray(killSwitch.probeIds) || killSwitch.probeIds.length === 0) {
            exceptionIssues.push(`${prefix}:missing-kill-switch-probes`);
        } else if (!killSwitch.probeIds.every((probeId) => probes[probeId] === true)) {
            exceptionIssues.push(`${prefix}:kill-switch-probe-failed`);
        } else if (killSwitch.verified !== true) {
            exceptionIssues.push(`${prefix}:kill-switch-not-verified`);
        } else {
            verifiedKillSwitchIds.push(item.id);
        }
    }
    for (const requiredId of REQUIRED_EXCEPTION_IDS) {
        if (!seen.has(requiredId)) exceptionIssues.push(`${requiredId}:missing-exception`);
    }
    const exceptionsComplete = exceptionIssues.length === 0 && register.length > 0;

    const groupChecks = {
        S1: {
            allPermissionsHaveAllowAndDeny: allSensitivePermissionsHaveAllowAndDeny,
            crossOwnerRecordHidden: probes.crossOwnerRecordHidden === true,
            crossDomainRecordHidden: probes.crossDomainRecordHidden === true,
            hiddenProblemHiddenFromLearner: probes.hiddenProblemHiddenFromLearner === true,
            hiddenTestcaseNotPublic: probes.hiddenTestcaseNotPublic === true,
            authorCannotPublishOtherOwner: probes.authorCannotPublishOtherOwner === true,
            publicCatalogExcludesHidden: probes.publicCatalogExcludesHidden === true,
        },
        S2: {
            cookieFlagsOk: probes.cookieFlagsOk === true,
            csrfFailClosed: probes.csrfFailClosed === true,
            revocationDrillPassed,
            sessionRotationObserved: probes.sessionRotationObserved === true,
        },
        S3: {
            cspCentralHeaderAllClasses: probes.cspCentralHeaderAllClasses === true,
            cspStrictScriptAndFrame: probes.cspStrictScriptAndFrame === true,
            securityHeadersAllClasses: probes.securityHeadersAllClasses === true,
            apiJsonNoStore: probes.apiJsonNoStore === true,
            hiddenTestcaseNotPublic: probes.hiddenTestcaseNotPublic === true,
        },
        S4: {
            judgeProfileLeastPrivilegeOptIn: probes.judgeProfileLeastPrivilegeOptIn === true,
            judgeSeccompAllowlistPresent: probes.judgeSeccompAllowlistPresent === true,
            sqlSandboxInternalOnly: probes.sqlSandboxInternalOnly === true,
            webNoDockerSocketNoPrivileged: probes.webNoDockerSocketNoPrivileged === true,
            defaultRosterOmitsUncertifiedRuntimes: probes.defaultRosterOmitsUncertifiedRuntimes === true,
            noCapabilityAdmissionDenied: probes.noCapabilityAdmissionDenied === true,
            noRosterReadyStrictFailsClosed: probes.noRosterReadyStrictFailsClosed === true,
            sqlCertificateRejected: probes.sqlCertificateRejected === true,
            sqlAbsentWithoutCertificate: probes.sqlAbsentWithoutCertificate === true,
        },
        S5: {
            hiddenTestcaseNotPublic: probes.hiddenTestcaseNotPublic === true,
            metricsFailsClosed: probes.metricsFailsClosed === true,
            oidcProviderFailClosed: probes.oidcProviderFailClosed === true,
            passwordResetNoChannelFailsClosed: probes.passwordResetNoChannelFailsClosed === true,
            emailVerifyNoChannelFailsClosed: probes.emailVerifyNoChannelFailsClosed === true,
            ciLeastPrivilegeNoSecrets: probes.ciLeastPrivilegeNoSecrets === true,
            nodeLockIntegrityComplete: probes.nodeLockIntegrityComplete === true,
            pythonLockPinnedWithHashes: probes.pythonLockPinnedWithHashes === true,
            imageDigestsPinned: probes.imageDigestsPinned === true,
        },
        S6: {
            exceptionsRegisterComplete: exceptionsComplete,
            threatModelDocBoundariesPresent: probes.threatModelDocBoundariesPresent === true,
            threatModelDocSecretNamesPresent: probes.threatModelDocSecretNamesPresent === true,
            devRoutesNotFoundOutsideDevLocal: probes.devRoutesNotFoundOutsideDevLocal === true,
            productionRejectsDevLocal: probes.productionRejectsDevLocal === true,
            productionRequiresMongo: probes.productionRequiresMongo === true,
            productionRequiresSessionSecret: probes.productionRequiresSessionSecret === true,
            oidcProviderFailClosed: probes.oidcProviderFailClosed === true,
            metricsFailsClosed: probes.metricsFailsClosed === true,
        },
    };
    const pass = (checks, label) => (Object.values(checks).every(Boolean) ? label : 'FAIL');
    const groups = {
        S1: { checks: groupChecks.S1, status: pass(groupChecks.S1, 'PASS_OFFLINE_HTTP_MEMORY_STORE') },
        S2: { checks: groupChecks.S2, status: pass(groupChecks.S2, 'PASS_OFFLINE_HTTP_MEMORY_STORE') },
        S3: {
            checks: groupChecks.S3,
            status: Object.values(groupChecks.S3).every(Boolean) && probes.cspStyleExceptionPresent === true
                ? 'PASS_OFFLINE_WITH_DOCUMENTED_CSP_EXCEPTION'
                : 'FAIL',
        },
        S4: {
            checks: groupChecks.S4,
            status: pass(groupChecks.S4, 'PARTIAL_OFFLINE_FAIL_CLOSED_CERTIFICATION_NOT_RUN'),
        },
        S5: {
            checks: groupChecks.S5,
            status: pass(groupChecks.S5, 'PARTIAL_OFFLINE_PRIVACY_GAPS_AND_SCANS_NOT_RUN'),
        },
        S6: {
            checks: groupChecks.S6,
            status: pass(groupChecks.S6, 'PARTIAL_OFFLINE_THREAT_MODEL_AND_EXCEPTIONS_STAGING_DRILL_NOT_RUN'),
        },
    };
    return {
        permissions: {
            total: permissionsTotal,
            complete: permissionsComplete,
            failing: failingPermissions.sort(),
            missing: missingPermissions.sort(),
            allComplete: allSensitivePermissionsHaveAllowAndDeny,
        },
        revocation: { passed: revocationDrillPassed, checks: revocationChecks },
        exceptions: {
            total: register.length,
            verifiedKillSwitchCount: verifiedKillSwitchIds.length,
            complete: exceptionsComplete,
            issues: exceptionIssues,
        },
        groups,
        summary: {
            permissionsTotal,
            permissionsComplete,
            allSensitivePermissionsHaveAllowAndDeny,
            revocationDrillPassed,
            exceptionsTotal: register.length,
            exceptionsWithVerifiedKillSwitchCount: verifiedKillSwitchIds.length,
            allExceptionsHaveOwnerExpiryKillSwitch: exceptionsComplete,
            s1OfflinePass: groups.S1.status === 'PASS_OFFLINE_HTTP_MEMORY_STORE',
            s2OfflinePass: groups.S2.status === 'PASS_OFFLINE_HTTP_MEMORY_STORE',
            s3OfflineWithException: groups.S3.status === 'PASS_OFFLINE_WITH_DOCUMENTED_CSP_EXCEPTION',
            s4PartialFailClosedOffline: groups.S4.status === 'PARTIAL_OFFLINE_FAIL_CLOSED_CERTIFICATION_NOT_RUN',
            s5PartialOffline: groups.S5.status === 'PARTIAL_OFFLINE_PRIVACY_GAPS_AND_SCANS_NOT_RUN',
            s6PartialOffline: groups.S6.status === 'PARTIAL_OFFLINE_THREAT_MODEL_AND_EXCEPTIONS_STAGING_DRILL_NOT_RUN',
            boundariesNotClaimedCount: (evidence.scope?.boundariesNotClaimed || []).length,
            notRunBoundariesCount: Object.values(NOT_RUN_BOUNDARIES).reduce((sum, list) => sum + list.length, 0),
        },
    };
}

function captureError(fn) {
    try {
        return { threw: false, value: fn(), message: '' };
    } catch (error) {
        return { threw: true, value: null, message: error instanceof Error ? error.message : String(error) };
    }
}

export async function runAudit(options = {}) {
    const rootDir = options.rootDir || DEFAULT_ROOT;
    const savedPatternCert = process.env.CODENAVI_LOCAL_PATTERN_CERT;
    delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
    try {
        return await runAuditInner(rootDir);
    } finally {
        if (savedPatternCert === undefined) delete process.env.CODENAVI_LOCAL_PATTERN_CERT;
        else process.env.CODENAVI_LOCAL_PATTERN_CERT = savedPatternCert;
    }
}

async function runAuditInner(rootDir) {
    const sourceAudit = readSourceAudit(rootDir);
    const probes = {};
    const controls = {};
    const permissionCases = {};

    // ---- Main in-process HTTP fixture: permissions, headers, provider fail-closed ----
    const mainStore = new MemoryStore();
    const mainApp = createApp({
        store: mainStore,
        domainId: DOMAIN,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: true,
        sessionSecret: SESSION_SECRET,
        metricsToken: '',
        authenticate: phase02Overlay,
    });
    const mainInfo = await mainApp.start();
    try {
        const origin = mainInfo.origin;
        const guest = new Client(origin);
        const guestInitial = await guest.prime();
        const guestCookie = parseCookieHeader(guestInitial.setCookie);

        const rosterRes = await guest.req('GET', `${API}/capabilities`);
        const defaultRosterKeys = (rosterRes.json?.capabilities || [])
            .map((entry) => `${entry.mode}:${entry.runtimeId}`)
            .sort();
        const hasAlgorithmCapability = defaultRosterKeys.some((key) =>
            ['stdin_stdout:', 'function:', 'class_sequence:'].some((prefix) => key.startsWith(prefix)),
        );
        const hasPatternCapability = defaultRosterKeys.some((key) => key.startsWith('design_pattern:'));
        const hasSqlCapability = defaultRosterKeys.some((key) => key.startsWith('sql_query:'));
        const hasSysDesignCapability = defaultRosterKeys.includes('system_design:sysdesign_sim');
        probes.defaultRosterOmitsUncertifiedRuntimes = rosterRes.status === 200
            && hasSysDesignCapability
            && !hasAlgorithmCapability
            && !hasPatternCapability
            && !hasSqlCapability;
        controls.defaultRosterCapabilities = {
            status: rosterRes.status,
            keys: defaultRosterKeys,
            sysDesignPresent: hasSysDesignCapability,
            algorithmPresent: hasAlgorithmCapability,
            patternPresent: hasPatternCapability,
            sqlPresent: hasSqlCapability,
        };

        const learner = await registerUser(origin, 'phase02_learner', 'phase02.learner@example.invalid');
        const learnerB = await registerUser(origin, 'phase02_other');
        const author = await registerUser(origin, 'phase02_author');
        const admin = await registerUser(origin, 'phase02_admin');
        await mainStore.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: author.id },
            { $set: { role: 'author' } },
        );
        await mainStore.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: admin.id },
            { $set: { role: 'admin' } },
        );
        installTrustedExecutor(mainApp);

        const publicManifest = manifestFor('Phase02 Public Problem');
        const seededPublic = await seedProblem(mainStore, {
            docId: 100,
            title: 'Phase02 Public Problem',
            owner: author.id,
            hidden: false,
            revisionId: 'rev-100',
            manifest: publicManifest,
        });
        const otherAuthorId = author.id + 5000;
        await seedProblem(mainStore, {
            docId: 101,
            title: 'Phase02 Hidden Other Problem',
            owner: otherAuthorId,
            hidden: true,
            revisionId: 'rev-101',
        });
        await seedProblem(mainStore, {
            docId: 102,
            title: 'Phase02 Hidden Private Data',
            owner: author.id,
            hidden: true,
            revisionId: 'rev-102',
            status: 'validated',
        });
        await seedProblem(mainStore, {
            docId: 104,
            title: 'Phase02 Publish Allow',
            owner: author.id,
            hidden: true,
            revisionId: 'rev-104',
            status: 'validated',
        });

        const foreignRecord = recordDoc({
            uid: learnerB.id,
            pid: 100,
            code: SECRET_RECORD_SOURCE,
            revisionId: 'rev-100',
            digest: seededPublic.digest,
        });
        const ownRecord = recordDoc({
            uid: learner.id,
            pid: 100,
            code: REJUDGE_RECORD_SOURCE,
            revisionId: 'rev-100',
            digest: seededPublic.digest,
        });
        const crossDomainRecord = recordDoc({
            domainId: 'beta',
            uid: learner.id,
            pid: 100,
            code: CROSS_DOMAIN_SOURCE,
            revisionId: 'rev-100',
            digest: seededPublic.digest,
        });
        await mainStore.collection('records').insertOne(foreignRecord);
        await mainStore.collection('records').insertOne(ownRecord);
        await mainStore.collection('records').insertOne(crossDomainRecord);

        const roleMatrix = JSON.parse(JSON.stringify(ROLE_PERMISSIONS));

        // view
        {
            const allowRes = await guest.req('GET', `${API}/problems`);
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                guest.req('GET', `${API}/problems`, undefined, {
                    headers: { 'x-phase02-role': 'no-view', 'x-phase02-uid': String(learner.id) },
                }),
            );
            permissionCases.view = {
                allow: {
                    actor: 'guest',
                    request: 'GET /codenavi/api/v1/problems',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && Array.isArray(allowRes.json?.items),
                },
                deny: {
                    actor: 'identity-overlay:view=false',
                    request: 'GET /codenavi/api/v1/problems',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
        }

        // viewProblem
        {
            const allowRes = await guest.req('GET', `${API}/problems/100`);
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                guest.req('GET', `${API}/problems`, undefined, {
                    headers: { 'x-phase02-role': 'no-view-problem', 'x-phase02-uid': String(learner.id) },
                }),
            );
            permissionCases.viewProblem = {
                allow: {
                    actor: 'guest',
                    request: 'GET /codenavi/api/v1/problems/:publicId',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && allowRes.json?.problemId === 100,
                },
                deny: {
                    actor: 'identity-overlay:viewProblem=false',
                    request: 'GET /codenavi/api/v1/problems',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
        }

        // viewHidden
        {
            const allowRes = await admin.client.req('GET', `${API}/problems/101`);
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                learner.client.req('GET', `${API}/problems/101`),
            );
            permissionCases.viewHidden = {
                allow: {
                    actor: 'admin',
                    request: 'GET /codenavi/api/v1/problems/:hiddenId',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && allowRes.json?.problemId === 101,
                },
                deny: {
                    actor: 'learner',
                    request: 'GET /codenavi/api/v1/problems/:hiddenId',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
            probes.hiddenProblemHiddenFromLearner = denyRes.status === 404 && errorCodeOf(denyRes) === 'PROBLEM_NOT_FOUND';
        }

        // submit
        {
            const submitBody = {
                problemId: 100,
                revisionId: 'rev-100',
                runtimeId: 'python',
                source: 'print(3)',
                idempotencyKey: 'phase02-permission-submit-allow',
            };
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                guest.req('POST', `${API}/submissions`, submitBody),
            );
            const allowRes = await learner.client.req('POST', `${API}/submissions`, {
                ...submitBody,
                idempotencyKey: 'phase02-permission-submit-allow-learner',
            });
            permissionCases.submit = {
                allow: {
                    actor: 'learner',
                    request: 'POST /codenavi/api/v1/submissions',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 202 && typeof allowRes.json?.recordId === 'string',
                },
                deny: {
                    actor: 'guest',
                    request: 'POST /codenavi/api/v1/submissions',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
        }

        // author
        {
            const createBody = { manifest: manifestFor('Phase02 Author Permission Allow') };
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                learner.client.req('POST', `${API}/authoring/problems`, createBody),
            );
            const allowRes = await author.client.req('POST', `${API}/authoring/problems`, createBody);
            permissionCases.author = {
                allow: {
                    actor: 'author',
                    request: 'POST /codenavi/api/v1/authoring/problems',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 201 && allowRes.json?.status === 'draft',
                },
                deny: {
                    actor: 'learner',
                    request: 'POST /codenavi/api/v1/authoring/problems',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
        }

        // publish
        {
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                author.client.req('POST', `${API}/authoring/problems/101/revisions/rev-101/publish`, {}),
            );
            const revisionBefore = await mainStore.collection('codenavi.revisions').findOne({ _id: 'rev-101' });
            const publicationBefore = await mainStore.collection('codenavi.publications').findOne({ domainId: DOMAIN, problemId: 101 });
            const allowRes = await author.client.req('POST', `${API}/authoring/problems/104/revisions/rev-104/publish`, {});
            const revisionAfter = await mainStore.collection('codenavi.revisions').findOne({ _id: 'rev-104' });
            const stateUnchanged = zeroDelta(denyDelta)
                && revisionBefore?.status === 'published'
                && publicationBefore?.revisionId === 'rev-101';
            permissionCases.publish = {
                allow: {
                    actor: 'author',
                    request: 'POST /codenavi/api/v1/authoring/problems/104/revisions/rev-104/publish',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && allowRes.json?.status === 'published' && revisionAfter?.status === 'published',
                },
                deny: {
                    actor: 'author(cross-owner)',
                    request: 'POST /codenavi/api/v1/authoring/problems/101/revisions/rev-101/publish',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged,
                },
            };
            probes.authorCannotPublishOtherOwner = denyRes.status === 403 && errorCodeOf(denyRes) === 'PERMISSION_DENIED';
        }

        // rejudge
        {
            const rejudgePath = `${API}/admin/submissions/${ownRecord._id.toHexString()}/rejudge`;
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                learner.client.req('POST', rejudgePath, {}),
            );
            const recordBeforeAllow = await mainStore.collection('records').findOne({ _id: ownRecord._id });
            const allowRes = await admin.client.req('POST', rejudgePath, {});
            const recordAfterAllow = await mainStore.collection('records').findOne({ _id: ownRecord._id });
            permissionCases.rejudge = {
                allow: {
                    actor: 'admin',
                    request: 'POST /codenavi/api/v1/admin/submissions/:recordId/rejudge',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && allowRes.json?.recordId === ownRecord._id.toHexString()
                        && recordAfterAllow?.codenavi?.generation === 2,
                },
                deny: {
                    actor: 'learner',
                    request: 'POST /codenavi/api/v1/admin/submissions/:recordId/rejudge',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta) && recordBeforeAllow?.codenavi?.generation === 1,
                },
            };
        }

        // readRecordCode
        {
            const foreignPath = `${API}/submissions/${foreignRecord._id.toHexString()}`;
            const allowRes = await admin.client.req('GET', foreignPath);
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                learner.client.req('GET', foreignPath),
            );
            permissionCases.readRecordCode = {
                allow: {
                    actor: 'admin',
                    request: 'GET /codenavi/api/v1/submissions/:foreignRecordId',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && allowRes.json?.source === SECRET_RECORD_SOURCE,
                },
                deny: {
                    actor: 'learner',
                    request: 'GET /codenavi/api/v1/submissions/:foreignRecordId',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
            probes.crossOwnerRecordHidden = denyRes.status === 404
                && errorCodeOf(denyRes) === 'RECORD_NOT_FOUND'
                && !hasSecretMarker(denyRes.text);
        }

        // readProblemData
        {
            const exportPath = `${API}/authoring/problems/102/revisions/rev-102/export?full=true`;
            const { res: denyRes, delta: denyDelta } = await measure(mainStore, () =>
                guest.req('GET', exportPath, undefined, {
                    headers: { 'x-phase02-role': 'author-no-data', 'x-phase02-uid': String(author.id) },
                }),
            );
            const allowRes = await author.client.req('GET', exportPath);
            permissionCases.readProblemData = {
                allow: {
                    actor: 'author',
                    request: 'GET /codenavi/api/v1/authoring/problems/102/revisions/rev-102/export?full=true',
                    status: allowRes.status,
                    errorCode: errorCodeOf(allowRes),
                    expectationMet: allowRes.status === 200 && Boolean(allowRes.json?.manifest) && allowRes.text.includes(HIDDEN_CASE_MARKER),
                },
                deny: {
                    actor: 'identity-overlay:author:readProblemData=false',
                    request: 'GET /codenavi/api/v1/authoring/problems/102/revisions/rev-102/export?full=true',
                    status: denyRes.status,
                    errorCode: errorCodeOf(denyRes),
                    delta: denyDelta,
                    secretLeaked: hasSecretMarker(denyRes.text),
                    stateUnchanged: zeroDelta(denyDelta),
                },
            };
        }

        // S1 extra object/domain/projection probes
        {
            const { res: crossRes, delta: crossDelta } = await measure(mainStore, () =>
                learner.client.req('GET', `${API}/submissions/${crossDomainRecord._id.toHexString()}`),
            );
            probes.crossDomainRecordHidden = crossRes.status === 404
                && errorCodeOf(crossRes) === 'RECORD_NOT_FOUND'
                && zeroDelta(crossDelta)
                && !hasSecretMarker(crossRes.text);
            const publicDetail = await guest.req('GET', `${API}/problems/100`);
            probes.hiddenTestcaseNotPublic = publicDetail.status === 200
                && !hasSecretMarker(publicDetail.text)
                && !publicDetail.text.includes('referenceSolutions')
                && !publicDetail.text.includes('mutantSolutions');
            const catalogRes = await guest.req('GET', `${API}/problems`);
            probes.publicCatalogExcludesHidden = catalogRes.status === 200
                && Array.isArray(catalogRes.json?.items)
                && catalogRes.json.items.some((item) => item.problemId === 100)
                && !catalogRes.json.items.some((item) => item.problemId === 101);
        }

        // S2 cookie controls
        {
            const attrs = guestCookie.attributes;
            probes.cookieFlagsOk = guestCookie.name === 'codenavi_sid'
                && /^[a-f0-9]{64}$/.test(guestCookie.value)
                && attrs.get('httponly') === ''
                && (attrs.get('samesite') || '').toLowerCase() === 'lax'
                && attrs.get('path') === '/'
                && attrs.get('max-age') === '604800'
                && !attrs.has('domain')
                && !attrs.has('secure');
            controls.cookie = {
                nameIsCodenaviSid: guestCookie.name === 'codenavi_sid',
                valueIs64Hex: /^[a-f0-9]{64}$/.test(guestCookie.value),
                httpOnly: attrs.get('httponly') === '',
                sameSiteLax: (attrs.get('samesite') || '').toLowerCase() === 'lax',
                pathRoot: attrs.get('path') === '/',
                maxAge604800: attrs.get('max-age') === '604800',
                hostOnlyNoDomain: !attrs.has('domain'),
                secureAbsentWhenFlagOff: !attrs.has('secure'),
                accessControlAllowOriginAbsent: guestInitial.headers.get('access-control-allow-origin') === null,
                accessControlAllowCredentialsAbsent: guestInitial.headers.get('access-control-allow-credentials') === null,
                sessionCacheControlNoStore: guestInitial.headers.get('cache-control') === 'no-store',
            };
            probes.sessionRotationObserved = learner.client.cookie !== guest.cookie
                && learner.client.cookie.startsWith('codenavi_sid=')
                && guest.cookie.startsWith('codenavi_sid=');
        }

        // S3 response headers across response classes
        {
            const classes = [
                { id: 'root-redirect', path: '/', expect: 302 },
                { id: 'healthz', path: '/healthz', expect: 200 },
                { id: 'readyz', path: '/readyz', expect: 200 },
                { id: 'session-api', path: `${API}/session`, expect: 200 },
                { id: 'spa-html', path: '/codenavi', expect: 200 },
                { id: 'static-js', path: '/codenavi/src/main.mjs', expect: 200 },
                { id: 'api-error', path: `${API}/problems/999999`, expect: 404 },
                { id: 'missing-route', path: '/missing-route', expect: 404 },
            ];
            const observed = [];
            for (const item of classes) {
                const res = await fetch(`${origin}${item.path}`, { redirect: 'manual' });
                observed.push({
                    id: item.id,
                    status: res.status,
                    statusMatched: res.status === item.expect,
                    csp: res.headers.get('content-security-policy'),
                    nosniff: res.headers.get('x-content-type-options'),
                    frame: res.headers.get('x-frame-options'),
                    cacheControl: res.headers.get('cache-control'),
                });
            }
            const cspHeaders = [...new Set(observed.map((entry) => entry.csp))];
            const cspHeader = cspHeaders.length === 1 ? cspHeaders[0] : null;
            const directives = new Map();
            for (const raw of String(cspHeader || '').split(';')) {
                const parts = raw.trim().split(/\s+/).filter(Boolean);
                if (!parts.length) continue;
                directives.set(parts[0], new Set(parts.slice(1)));
            }
            const scriptSrc = directives.get('script-src') || new Set();
            const styleSrc = directives.get('style-src') || new Set();
            const fontSrc = directives.get('font-src') || new Set();
            const frameAncestors = directives.get('frame-ancestors') || new Set();
            const objectSrc = directives.get('object-src') || new Set();
            controls.csp = {
                responseClasses: observed.map(({ id, status, statusMatched }) => ({ id, status, statusMatched })),
                allStatusesMatched: observed.every((entry) => entry.statusMatched),
                allClassesHaveCsp: observed.every((entry) => typeof entry.csp === 'string' && entry.csp.length > 0),
                uniqueCspHeaderCount: cspHeaders.length,
                header: cspHeader,
                scriptSrcSelfOnly: scriptSrc.size === 1 && scriptSrc.has("'self'"),
                scriptSrcNoUnsafeInline: !scriptSrc.has("'unsafe-inline'"),
                scriptSrcNoUnsafeEval: !scriptSrc.has("'unsafe-eval'"),
                frameAncestorsNone: frameAncestors.size === 1 && frameAncestors.has("'none'"),
                objectSrcNone: objectSrc.size === 1 && objectSrc.has("'none'"),
                styleSrcHasUnsafeInline: styleSrc.has("'unsafe-inline'"),
                styleSrcHasGoogleFonts: styleSrc.has('https://fonts.googleapis.com'),
                fontSrcHasGoogleFonts: fontSrc.has('https://fonts.gstatic.com'),
                allNosniff: observed.every((entry) => entry.nosniff === 'nosniff'),
                allFrameDeny: observed.every((entry) => entry.frame === 'DENY'),
                sessionNoStore: observed.find((entry) => entry.id === 'session-api')?.cacheControl === 'no-store',
            };
            probes.cspCentralHeaderAllClasses = observed.length === 8
                && observed.every((entry) => entry.statusMatched && typeof entry.csp === 'string')
                && cspHeaders.length === 1;
            probes.cspStrictScriptAndFrame = controls.csp.scriptSrcSelfOnly
                && controls.csp.scriptSrcNoUnsafeInline
                && controls.csp.scriptSrcNoUnsafeEval
                && controls.csp.frameAncestorsNone
                && controls.csp.objectSrcNone;
            probes.cspStyleExceptionPresent = controls.csp.styleSrcHasUnsafeInline
                && controls.csp.styleSrcHasGoogleFonts
                && controls.csp.fontSrcHasGoogleFonts;
            probes.securityHeadersAllClasses = controls.csp.allNosniff && controls.csp.allFrameDeny;
            probes.apiJsonNoStore = controls.csp.sessionNoStore;
        }

        // S5/S6 provider fail-closed (no OIDC provider, no SMTP/delivery channel)
        {
            const providersRes = await guest.req('GET', `${API}/auth/oidc/providers`);
            const unknownRes = await guest.req('GET', `${API}/auth/oidc/unknown/start`);
            const resetsBefore = await mainStore.collection('codenavi.auth.resets').countDocuments({ domainId: DOMAIN });
            const forgotRes = await learner.client.req('POST', `${API}/auth/password/forgot`, { username: 'phase02_learner' });
            const resetsAfter = await mainStore.collection('codenavi.auth.resets').countDocuments({ domainId: DOMAIN });
            const emailTokensBefore = await mainStore.collection('codenavi.auth.emailtokens').countDocuments({ domainId: DOMAIN });
            const verifyReqRes = await learner.client.req('POST', `${API}/auth/email/verify/request`, {});
            const emailTokensAfter = await mainStore.collection('codenavi.auth.emailtokens').countDocuments({ domainId: DOMAIN });
            controls.providers = {
                oidcProvidersStatus: providersRes.status,
                oidcProviderCount: Array.isArray(providersRes.json?.providers) ? providersRes.json.providers.length : null,
                oidcUnknownStatus: unknownRes.status,
                oidcUnknownErrorCode: errorCodeOf(unknownRes),
                passwordForgotStatus: forgotRes.status,
                passwordResetTokensCreated: resetsAfter - resetsBefore,
                emailVerifyRequestStatus: verifyReqRes.status,
                emailVerifyDeliverable: verifyReqRes.json?.deliverable ?? null,
                emailVerifyTokensCreated: emailTokensAfter - emailTokensBefore,
            };
            probes.oidcProviderFailClosed = providersRes.status === 200
                && providersRes.json?.providers?.length === 0
                && unknownRes.status === 404
                && errorCodeOf(unknownRes) === 'OIDC_PROVIDER_UNKNOWN';
            probes.passwordResetNoChannelFailsClosed = forgotRes.status === 200
                && resetsAfter - resetsBefore === 0;
            probes.emailVerifyNoChannelFailsClosed = verifyReqRes.status === 200
                && verifyReqRes.json?.deliverable === false
                && emailTokensAfter - emailTokensBefore === 0;
        }

        // S6 dev routes + metrics fail-closed + privacy route absence
        {
            const outboxRes = await guest.req('GET', `${API}/dev/outbox`);
            const devRoleRes = await learner.client.req('POST', `${API}/dev/role`, { role: 'admin' });
            const metricsRes = await guest.req('GET', '/metrics');
            const deleteRouteRes = await guest.req('GET', '/account/delete');
            controls.devLocalGuard = {
                devOutboxStatus: outboxRes.status,
                devOutboxErrorCode: errorCodeOf(outboxRes),
                devRoleStatus: devRoleRes.status,
                devRoleErrorCode: errorCodeOf(devRoleRes),
                deleteRouteStatus: deleteRouteRes.status,
                deleteRouteErrorCode: errorCodeOf(deleteRouteRes),
            };
            controls.metrics = {
                mainAppNoTokenStatus: metricsRes.status,
                mainAppNoTokenErrorCode: errorCodeOf(metricsRes),
            };
            probes.devRoutesNotFoundOutsideDevLocal = outboxRes.status === 404
                && errorCodeOf(outboxRes) === 'ROUTE_NOT_FOUND'
                && devRoleRes.status === 404
                && errorCodeOf(devRoleRes) === 'ROUTE_NOT_FOUND';
            probes.privacyAccountDeletionRouteAbsent = deleteRouteRes.status === 404;
        }
    } finally {
        await mainApp.close();
    }

    // ---- Fail-closed app with zero registered capabilities ----
    const noRosterStore = new MemoryStore();
    const noRosterApp = createApp({
        store: noRosterStore,
        domainId: DOMAIN,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        sessionSecret: SESSION_SECRET,
        metricsToken: METRICS_TOKEN,
    });
    const noRosterInfo = await noRosterApp.start();
    try {
        const origin = noRosterInfo.origin;
        const guest = new Client(origin);
        await guest.prime();
        const capsRes = await guest.req('GET', `${API}/capabilities`);
        const readyRes = await guest.req('GET', '/readyz?strict=1');
        const noTokenRes = await fetch(`${origin}/metrics`);
        const wrongTokenRes = await fetch(`${origin}/metrics`, { headers: { Authorization: 'Bearer wrong-phase02-token' } });
        const rightTokenRes = await fetch(`${origin}/metrics`, { headers: { Authorization: `Bearer ${METRICS_TOKEN}` } });
        const rightTokenText = await rightTokenRes.text();
        const noTokenJson = await noTokenRes.json().catch(() => null);
        controls.metrics.noRosterNoTokenStatus = noTokenRes.status;
        controls.metrics.noRosterNoTokenErrorCode = noTokenJson?.error?.code ?? null;
        controls.metrics.noRosterWrongTokenStatus = wrongTokenRes.status;
        controls.metrics.noRosterRightTokenStatus = rightTokenRes.status;
        controls.metrics.noRosterRightTokenContentType = rightTokenRes.headers.get('content-type');
        controls.metrics.noRosterRightTokenHasMetric = rightTokenText.includes('codenavi_');
        probes.noRosterReadyStrictFailsClosed = readyRes.status === 503 && errorCodeOf(readyRes) === 'CAPABILITIES_EMPTY';
        probes.metricsFailsClosed = controls.metrics.mainAppNoTokenStatus === 404
            && controls.metrics.mainAppNoTokenErrorCode === 'ROUTE_NOT_FOUND'
            && noTokenRes.status === 401
            && noTokenJson?.error?.code === 'UNAUTHORIZED'
            && wrongTokenRes.status === 401
            && rightTokenRes.status === 200
            && controls.metrics.noRosterRightTokenHasMetric === true;

        const nrLearner = await registerUser(origin, 'phase02_noroster');
        await seedProblem(noRosterStore, {
            docId: 100,
            title: 'Phase02 No Capability Fixture',
            owner: 1,
            hidden: false,
            revisionId: 'rev-100',
        });
        const deniedIdempotencyKey = ['phase02', 'no', 'capability', 'denied'].join('-');
        const { res: submitRes, delta: submitDelta } = await measure(noRosterStore, () =>
            nrLearner.client.req('POST', `${API}/submissions`, {
                problemId: 100,
                revisionId: 'rev-100',
                runtimeId: 'python',
                source: 'print(3)',
                idempotencyKey: deniedIdempotencyKey,
            }),
        );
        controls.noCapabilityAdmission = {
            capabilitiesStatus: capsRes.status,
            capabilityCount: Array.isArray(capsRes.json?.capabilities) ? capsRes.json.capabilities.length : null,
            readyStrictStatus: readyRes.status,
            readyStrictErrorCode: errorCodeOf(readyRes),
            submitStatus: submitRes.status,
            submitErrorCode: errorCodeOf(submitRes),
            submitDelta,
        };
        probes.noCapabilityAdmissionDenied = capsRes.status === 200
            && capsRes.json?.capabilities?.length === 0
            && submitRes.status === 503
            && errorCodeOf(submitRes) === 'CAPABILITY_UNAVAILABLE'
            && zeroDelta(submitDelta);
    } finally {
        await noRosterApp.close();
    }

    // ---- Two createApp instances sharing one in-process MemoryStore: revocation drill ----
    const drillStore = new MemoryStore();
    const drillOptions = {
        store: drillStore,
        domainId: DOMAIN,
        devLocal: false,
        port: 0,
        worker: false,
        seedProblems: false,
        judgeRoster: false,
        sessionSecret: SESSION_SECRET_B,
        metricsToken: '',
        bootstrapAdminPassword: ADMIN_PASSWORD,
    };
    const appA = createApp(drillOptions);
    const infoA = await appA.start();
    const appB = createApp(drillOptions);
    const infoB = await appB.start();
    const revocationDrill = {};
    try {
        installTrustedExecutor(appA);
        installTrustedExecutor(appB);
        await seedProblem(drillStore, {
            docId: 100,
            title: 'Phase02 Revocation Drill Problem',
            owner: 1,
            hidden: false,
            revisionId: 'rev-100',
        });
        const submitOn = (client, key, options = {}) => client.req('POST', `${API}/submissions`, {
            problemId: 100,
            revisionId: 'rev-100',
            runtimeId: 'python',
            source: 'print(3)',
            idempotencyKey: key,
        }, options);
        const sessionsFor = (uid) => drillStore.collection('codenavi.auth.sessions').countDocuments({ domainId: DOMAIN, uid });

        const tabA = new Client(infoA.origin);
        await tabA.prime();
        const reg = await tabA.req('POST', `${API}/auth/register`, {
            username: DRILL_USERNAME,
            displayName: 'Phase02 Drill Learner',
            password: DRILL_PASSWORD,
        });
        tabA.csrf = reg.json?.csrfToken || '';
        const drillUid = reg.json?.user?.id;
        const tabB = new Client(infoB.origin);
        await tabB.prime();
        const login = await tabB.req('POST', `${API}/auth/login`, {
            username: DRILL_USERNAME,
            password: DRILL_PASSWORD,
        });
        tabB.csrf = login.json?.csrfToken || '';

        const { res: controlRes, delta: controlDelta } = await measure(drillStore, () =>
            submitOn(tabB, 'phase02-drill-control'),
        );
        revocationDrill.controlWrite = {
            status: controlRes.status,
            errorCode: errorCodeOf(controlRes),
            delta: controlDelta,
        };

        const { res: missingCsrfRes, delta: missingCsrfDelta } = await measure(drillStore, () =>
            submitOn(tabB, 'phase02-drill-missing-csrf', { omitCsrf: true }),
        );
        revocationDrill.missingCsrf = {
            status: missingCsrfRes.status,
            errorCode: errorCodeOf(missingCsrfRes),
            delta: missingCsrfDelta,
        };
        probes.csrfFailClosed = missingCsrfRes.status === 403
            && errorCodeOf(missingCsrfRes) === 'CSRF'
            && zeroDelta(missingCsrfDelta);

        const oldCookieA = tabA.cookie;
        const oldCookieB = tabB.cookie;
        const changed = await tabA.req('POST', `${API}/auth/password/change`, {
            currentPassword: DRILL_PASSWORD,
            newPassword: DRILL_NEW_PASSWORD,
        });
        revocationDrill.passwordChange = {
            status: changed.status,
            errorCode: errorCodeOf(changed),
            sessionsRemaining: await sessionsFor(drillUid),
        };

        const { res: revokedBRes, delta: revokedBDelta } = await measure(drillStore, () =>
            submitOn(tabB, 'phase02-drill-revoked-b'),
        );
        revocationDrill.revokedTabBWrite = {
            status: revokedBRes.status,
            errorCode: errorCodeOf(revokedBRes),
            delta: revokedBDelta,
        };
        tabA.cookie = oldCookieA;
        const { res: revokedARes, delta: revokedADelta } = await measure(drillStore, () =>
            submitOn(tabA, 'phase02-drill-revoked-a'),
        );
        revocationDrill.revokedTabAWrite = {
            status: revokedARes.status,
            errorCode: errorCodeOf(revokedARes),
            delta: revokedADelta,
        };
        const revokedSessionRead = await tabB.req('GET', `${API}/session`);
        revocationDrill.revokedTabBSession = { userIsNull: revokedSessionRead.json?.user === null };

        // Admin suspension drill
        const suspendUser = await registerUser(infoB.origin, 'phase02_drill_suspend');
        const suspendUserOldCookie = suspendUser.client.cookie;
        const adminClient = new Client(infoA.origin);
        await adminClient.prime();
        const adminLogin = await adminClient.req('POST', `${API}/auth/login`, {
            username: 'admin',
            password: ADMIN_PASSWORD,
        });
        adminClient.csrf = adminLogin.json?.csrfToken || '';
        const suspendRes = await adminClient.req('POST', `${API}/admin/users/${suspendUser.id}/status`, {
            status: 'suspended',
            reason: 'phase02 audit revocation drill',
        });
        const suspendSessions = await sessionsFor(suspendUser.id);
        suspendUser.client.cookie = suspendUserOldCookie;
        const { res: suspendedWriteRes, delta: suspendedWriteDelta } = await measure(drillStore, () =>
            submitOn(suspendUser.client, 'phase02-drill-suspended-write'),
        );
        const suspendedSessionRead = await suspendUser.client.req('GET', `${API}/session`);
        revocationDrill.suspension = {
            status: suspendRes.status,
            errorCode: errorCodeOf(suspendRes),
            sessionsRemaining: suspendSessions,
            revokedWriteStatus: suspendedWriteRes.status,
            revokedWriteErrorCode: errorCodeOf(suspendedWriteRes),
            revokedWriteDelta: suspendedWriteDelta,
            userIsNull: suspendedSessionRead.json?.user === null,
        };

        // Role downgrade drill (session row remains; role re-read at request)
        const roleUser = await registerUser(infoA.origin, 'phase02_drill_role');
        await drillStore.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: roleUser.id },
            { $set: { role: 'author' } },
        );
        const roleAllow = await roleUser.client.req('POST', `${API}/authoring/problems`, {
            manifest: manifestFor('Phase02 Role Drill'),
        });
        const problemsAfterAllow = await drillStore.collection('problems').countDocuments();
        const revisionsAfterAllow = await drillStore.collection('codenavi.revisions').countDocuments();
        const problemsBeforeAllow = problemsAfterAllow - (roleAllow.status === 201 ? 1 : 0);
        const revisionsBeforeAllow = revisionsAfterAllow - (roleAllow.status === 201 ? 1 : 0);
        const sessionRowsForRoleUser = await sessionsFor(roleUser.id);
        await drillStore.collection('codenavi.auth.users').updateOne(
            { domainId: DOMAIN, uid: roleUser.id },
            { $set: { role: 'learner' } },
        );
        const { res: roleDenyRes, delta: roleDenyDelta } = await measure(drillStore, () =>
            roleUser.client.req('POST', `${API}/authoring/problems`, {
                manifest: manifestFor('Phase02 Role Drill After Downgrade'),
            }),
        );
        revocationDrill.roleDowngrade = {
            authoringStatus: roleAllow.status,
            authoringDelta: {
                problems: problemsAfterAllow - problemsBeforeAllow,
                revisions: revisionsAfterAllow - revisionsBeforeAllow,
            },
            sessionRowsRemainingPositive: sessionRowsForRoleUser > 0,
            downgradedStatus: roleDenyRes.status,
            errorCode: errorCodeOf(roleDenyRes),
            delta: roleDenyDelta,
        };
    } finally {
        await appB.close();
        await appA.close();
    }

    // ---- Runtime config guards, SQL certificate rejection, rate limiter ----
    const prodEnv = {
        CODENAVI_ENV: 'production',
        CODENAVI_MONGO_URL: 'mongodb://127.0.0.1:27017/codenavi',
        CODENAVI_SESSION_SECRET: 's'.repeat(32),
        CODENAVI_ROLE: 'http',
    };
    const prodConfig = captureError(() => readRuntimeConfig(prodEnv));
    const devLocalProd = captureError(() => readRuntimeConfig({ ...prodEnv, CODENAVI_DEV_LOCAL: '1' }));
    const missingMongo = captureError(() => readRuntimeConfig({
        CODENAVI_ENV: 'production',
        CODENAVI_SESSION_SECRET: 's'.repeat(32),
        CODENAVI_ROLE: 'http',
    }));
    const missingSecret = captureError(() => readRuntimeConfig({
        CODENAVI_ENV: 'production',
        CODENAVI_MONGO_URL: 'mongodb://127.0.0.1:27017/codenavi',
        CODENAVI_ROLE: 'http',
    }));
    probes.productionRejectsDevLocal = devLocalProd.threw && /CODENAVI_DEV_LOCAL is forbidden in production/.test(devLocalProd.message);
    probes.productionRequiresMongo = missingMongo.threw && /Production requires CODENAVI_MONGO_URL/.test(missingMongo.message);
    probes.productionRequiresSessionSecret = missingSecret.threw && /Production requires CODENAVI_SESSION_SECRET/.test(missingSecret.message);
    probes.sqlAbsentWithoutCertificate = prodConfig.threw === false
        && prodConfig.value?.production === true
        && prodConfig.value?.devLocal === false
        && prodConfig.value?.sql === undefined
        && prodConfig.value?.goJudge === undefined
        && prodConfig.value?.patternJudge === undefined;
    const sqlCert = captureError(() => validateSqlCertificate(
        new TextEncoder().encode('{}'),
        { sourceCommit: '0'.repeat(40), evidenceSha256: 'a'.repeat(64) },
    ));
    probes.sqlCertificateRejected = sqlCert.threw && /^SQL_/.test(sqlCert.message);
    controls.runtimeConfig = {
        productionConfigValid: prodConfig.threw === false,
        productionMongoConfigured: Boolean(prodConfig.value?.mongoUrl),
        productionSqlConfigured: prodConfig.value?.sql !== undefined,
        productionGoJudgeConfigured: prodConfig.value?.goJudge !== undefined,
        productionPatternConfigured: prodConfig.value?.patternJudge !== undefined,
        devLocalRejected: probes.productionRejectsDevLocal,
        missingMongoRejected: probes.productionRequiresMongo,
        missingSessionSecretRejected: probes.productionRequiresSessionSecret,
        sqlCertificateErrorCode: sqlCert.threw ? sqlCert.message : null,
    };

    // Direct limiter probe: next request over quota must fail with RATE_LIMITED.
    const limiter = new SlidingRateLimiter(() => 1000);
    let rateLimitErrorCode = null;
    try {
        await limiter.check('phase02-rate-probe', 60, 1);
        await limiter.check('phase02-rate-probe', 60, 1);
    } catch (error) {
        rateLimitErrorCode = error && typeof error.code === 'string' ? error.code : 'UNKNOWN';
    }
    probes.rateLimitRejectsOverLimit = rateLimitErrorCode === 'RATE_LIMITED';
    controls.rateLimiter = { limit: 1, secondCallErrorCode: rateLimitErrorCode };

    // ---- Source/config derived probes ----
    probes.judgeProfileLeastPrivilegeOptIn = sourceAudit.compose.judgeProfileLeastPrivilegeOptIn;
    probes.judgeSeccompAllowlistPresent = sourceAudit.compose.judgeSeccompAllowlistPresent;
    probes.sqlSandboxInternalOnly = sourceAudit.compose.sqlSandboxInternalOnly;
    probes.webNoDockerSocketNoPrivileged = sourceAudit.compose.webNoPrivilegedNoDockerSocket;
    probes.loopbackAndInternalNetworks = sourceAudit.compose.loopbackAndInternalNetworks;
    probes.ciLeastPrivilegeNoSecrets = sourceAudit.ci.leastPrivilegeNoSecrets;
    probes.nodeLockIntegrityComplete = sourceAudit.nodeLock.allResolvedHaveIntegrity;
    probes.pythonLockPinnedWithHashes = sourceAudit.pythonLock.ciInstallUsesRequireHashes
        && sourceAudit.pythonLock.pinCount > 0
        && sourceAudit.pythonLock.allPinsHaveSha256Hash;
    probes.imageDigestsPinned = sourceAudit.imageLock.allDigestPinned;
    probes.noCiDeployJob = sourceAudit.ci.noDeployWorkflow;
    probes.threatModelDocBoundariesPresent = sourceAudit.threatModel.boundaryDocsPresent;
    probes.threatModelDocSecretNamesPresent = sourceAudit.threatModel.secretNameDocsPresent;
    probes.drillChecklistDocsPresent = sourceAudit.threatModel.drillChecklistDocsPresent;

    const register = exceptionRegister(probes);
    probes.exceptionRegisterAllVerified = register.every((entry) => entry.killSwitch.verified === true);

    const partial = {
        schemaVersion: SCHEMA_VERSION,
        auditDate: AUDIT_DATE,
        scope: {
            label: SCOPE_LABEL,
            environment: 'createApp+MemoryStore over ephemeral loopback HTTP; two in-process app instances share one MemoryStore for the revocation drill',
            boundariesNotClaimed: [...BOUNDARIES_NOT_CLAIMED],
        },
        rolePermissions: JSON.parse(JSON.stringify(ROLE_PERMISSIONS)),
        permissionCases,
        revocationDrill,
        controls,
        probeResults: probes,
        exceptionRegister: register,
        threatModel: {
            boundaries: THREAT_MODEL_BOUNDARIES.map((boundary) => ({ ...boundary })),
            secretCatalog: {
                nameOnly: true,
                count: SECRET_CATALOG_NAMES.length,
                names: [...SECRET_CATALOG_NAMES],
            },
            docEvidence: {
                docPresent: sourceAudit.threatModel.docPresent,
                boundaryDocsPresent: sourceAudit.threatModel.boundaryDocsPresent,
                secretNameDocsPresent: sourceAudit.threatModel.secretNameDocsPresent,
                drillChecklistDocsPresent: sourceAudit.threatModel.drillChecklistDocsPresent,
            },
        },
        sourceAudit,
    };
    const evaluation = evaluateSecurityEvidence(partial);
    return {
        ...partial,
        groups: Object.fromEntries(Object.entries(evaluation.groups).map(([key, value]) => [key, {
            status: value.status,
            checks: value.checks,
            notRun: [...NOT_RUN_BOUNDARIES[key]],
        }])),
        summary: evaluation.summary,
    };
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    runAudit()
        .then((evidence) => {
            const outPath = resolve(DEFAULT_ROOT, EVIDENCE_REL);
            mkdirSync(dirname(outPath), { recursive: true });
            writeFileSync(outPath, canonicalJson(evidence), 'utf8');
            console.log(`Wrote ${EVIDENCE_REL}`);
            console.log(
                `permissions=${evidence.summary.permissionsComplete}/${evidence.summary.permissionsTotal} ` +
                `revocationDrillPassed=${evidence.summary.revocationDrillPassed} ` +
                `exceptionsWithKillSwitch=${evidence.summary.exceptionsWithVerifiedKillSwitchCount}/${evidence.summary.exceptionsTotal}`,
            );
            const ok = evidence.summary.allSensitivePermissionsHaveAllowAndDeny
                && evidence.summary.revocationDrillPassed
                && evidence.summary.allExceptionsHaveOwnerExpiryKillSwitch;
            if (!ok) process.exitCode = 1;
        })
        .catch((error) => {
            console.error(error && error.stack ? error.stack : String(error));
            process.exitCode = 1;
        });
}
