import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    ATTESTATION_MAX_TTL_MS,
    assertJobLimitsWithinProfile,
    attestHostForProfile,
    evaluateComposeSandboxService,
    evaluateFourLimitObservations,
    loadIsolationCatalog,
    validateIsolationProfile,
} from '../../infra/release/profile-attestation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');
const catalog = loadIsolationCatalog(root);

const SYNTHETIC_IMAGE_DIGEST = `sha256:${'7'.repeat(64)}`; // Explicit test vector only — NOT a real image digest claim.
const NOW = 1_800_000_000_000;

function profileById(id) {
    return catalog.profiles.find((p) => p.profileId === id);
}

function validHostFor(profile) {
    return {
        attestedAtMs: NOW - 10_000,
        expiresAtMs: NOW + 5 * 60 * 1000,
        imageDigest: SYNTHETIC_IMAGE_DIGEST,
        isolationClass: profile.isolationClass,
        seccompMode: 'filter',
        seccompProfileEnforced: true,
        cgroupsVersion: 2,
        cgroupControllers: ['cpu', 'memory', 'pids', 'io'],
        noNewPrivs: true,
        privileged: false,
        cgroupHostNamespace: false,
        cgroupRwMount: false,
        dockerSocketMounted: false,
        socketProxyPolicyEnforced: true,
        networkIsolationVerified: true,
        readonlyRootfsVerified: true,
        deterministicSimOnly: true,
    };
}

function parseInlineFlowArray(raw) {
    const inner = String(raw).trim().replace(/^\[/, '').replace(/\]$/, '');
    return inner.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

// Minimal block reader for compose.yaml service keys (indentation + inline flow arrays, no yaml dep).
function readComposeServiceBlock(text, serviceName) {
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex((l) => l === `  ${serviceName}:`);
    assert.ok(start >= 0, `service ${serviceName} found in compose.yaml`);
    const out = { volumes: [], security_opt: undefined, group_add: undefined };
    let section = null;
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^  [a-zA-Z0-9_-]+:\s*$/.test(line) || /^[a-zA-Z]/.test(line)) break;
        const t = line.trim();
        if (/^    [a-zA-Z_-]+:/.test(line)) {
            section = null;
            if (t.startsWith('volumes:')) {
                if (t.includes('[')) out.volumes.push(...parseInlineFlowArray(t.slice('volumes:'.length)));
                else section = 'volumes';
            } else if (t.startsWith('group_add:')) {
                if (t.includes('[')) out.group_add = parseInlineFlowArray(t.slice('group_add:'.length));
                else section = 'group_add';
            } else if (t.startsWith('security_opt:')) {
                if (t.includes('[')) out.security_opt = parseInlineFlowArray(t.slice('security_opt:'.length));
                else section = 'security_opt';
            }
        } else if (section && /^      - /.test(line)) {
            const item = t.slice(2).trim().replace(/^["']|["']$/g, '');
            if (section === 'volumes') out.volumes.push(item);
            else if (section === 'group_add') { if (!out.group_add) out.group_add = []; out.group_add.push(item); }
            else if (section === 'security_opt') { if (!out.security_opt) out.security_opt = []; out.security_opt.push(item); }
        }
        if (t.startsWith('privileged:')) out.privileged = t.split(':')[1].trim() === 'true';
        if (t.startsWith('cgroup:')) out.cgroup = t.split(':')[1].trim();
        if (t.startsWith('security_opt: [')) out.security_opt = parseInlineFlowArray(t.slice('security_opt:'.length));
    }
    return out;
}

test('TC-45 isolation catalog has 4 valid profiles covering all 6 modes with 8 hard limit groups + tmpfs and 7 certified runtimes', () => {
    assert.equal(catalog.schemaVersion, 'isolation-profiles-v1');
    assert.equal(catalog.hardLimitGroups.length, 8);
    assert.deepEqual(catalog.hardLimitGroups, ['cpuQuotaMs', 'wallMs', 'memoryLimitBytes', 'pidsLimit', 'fsizeBytes', 'nofile', 'network', 'readonlyRootfs']);
    assert.equal(catalog.profiles.length, 4);
    const coveredModes = new Set();
    for (const p of catalog.profiles) {
        const v = validateIsolationProfile(p);
        assert.equal(v.ok, true, `${p.profileId}: ${v.errors.join(',')}`);
        for (const m of p.modes) coveredModes.add(m);
        for (const rt of p.runtimes) assert.notEqual(rt, 'c');
    }
    for (const m of contracts.EXECUTION_MODES) assert.ok(coveredModes.has(m), `mode ${m} covered by a profile`);

    // Schema field enum for runtimes matches the same 7 certified runtimes as job-v1.
    const schema = JSON.parse(readFileSync(resolve(root, 'packages/contracts/judging/isolation-profiles-v1.schema.json'), 'utf8'));
    assert.deepEqual([...schema.$defs.IsolationProfile.properties.runtimes.items.enum].sort(), ['cpp', 'java', 'javascript', 'mysql', 'postgresql', 'python', 'sysdesign_sim']);
    assert.equal(schema.$defs.IsolationProfile.properties.limits.properties.network.const, 'none');
});

test('TC-45 profile validation rejects network open, writable rootfs, tmpfs >= RAM, wall < cpu and patterns in-process (JUDGING-003)', () => {
    const base = profileById('patterns-out-of-process-sandbox');
    const cases = [
        [(p) => { p.limits.network = 'bridge'; }, 'network-must-be-none'],
        [(p) => { p.limits.readonlyRootfs = false; }, 'readonly-rootfs-must-be-true'],
        [(p) => { p.limits.tmpfsSizeBytes = p.limits.memoryLimitBytes; }, 'tmpfs-not-smaller-than-memory'],
        [(p) => { p.limits.cpuQuotaMs = p.limits.wallMs + 1; }, 'wall-ms-smaller-than-cpu-quota'],
        [(p) => { p.limits.pidsLimit = 0; }, 'limit-out-of-bounds:pidsLimit'],
        [(p) => { p.judgeInProcessAllowed = true; }, 'JUDGING-003-patterns-inprocess-must-be-disabled'],
        [(p) => { p.runtimes.push('c'); }, 'runtime-not-approved-for-modes:c'],
    ];
    for (const [mutate, expectedCode] of cases) {
        const copy = structuredClone(base);
        mutate(copy);
        const v = validateIsolationProfile(copy);
        assert.equal(v.ok, false, `mutation ${expectedCode} must fail`);
        assert.ok(v.errors.includes(expectedCode), `expected ${expectedCode}, got ${v.errors.join(',')}`);
    }
});

test('TC-45 admission refuses host with unverified profile, expired attestation, digest mismatch, privileged/cgroup host/docker.sock and container-posing-as-microVM', () => {
    const p = profileById('code-unprivileged-sandbox');
    const goodHost = validHostFor(p);
    const admitted = attestHostForProfile({ profile: p, host: goodHost, nowMs: NOW, expectedImageDigest: SYNTHETIC_IMAGE_DIGEST });
    assert.equal(admitted.admitted, true, admitted.reasons.join(','));

    const scenarios = [
        ['missing-host', null, 'host-attestation-missing'],
        ['expired', { ...goodHost, expiresAtMs: NOW }, 'attestation-expired'],
        ['future', { ...goodHost, attestedAtMs: NOW + 60_000 }, 'attestation-from-future'],
        ['long-ttl', { ...goodHost, expiresAtMs: NOW + ATTESTATION_MAX_TTL_MS + 1 }, 'attestation-ttl-too-long'],
        ['digest-wrong', { ...goodHost, imageDigest: `sha256:${'8'.repeat(64)}` }, 'image-digest-mismatch'],
        ['privileged', { ...goodHost, privileged: true }, 'privileged-container-or-unreported'],
        ['cgroup-host', { ...goodHost, cgroupHostNamespace: true }, 'cgroup-host-namespace-not-excluded'],
        ['docker-sock', { ...goodHost, dockerSocketMounted: true }, 'docker-socket-access-not-excluded'],
        ['seccomp-unconfined', { ...goodHost, seccompMode: 'unconfined', seccompProfileEnforced: false }, 'seccomp-not-enforced'],
        ['cgroups-v1', { ...goodHost, cgroupsVersion: 1 }, 'cgroups-v2-required'],
        ['pids-controller-missing', { ...goodHost, cgroupControllers: ['cpu', 'memory'] }, 'cgroup-controller-missing:pids'],
        ['container-claiming-microvm', { ...goodHost, isolationClass: 'firecracker-microvm' }, 'isolation-class-mismatch'],
        ['missing-network-proof', { ...goodHost, networkIsolationVerified: false }, 'network-isolation-unverified'],
    ];
    for (const [name, host, reason] of scenarios) {
        const r = attestHostForProfile({ profile: p, host, nowMs: NOW, expectedImageDigest: SYNTHETIC_IMAGE_DIGEST });
        assert.equal(r.admitted, false, `${name} must be refused`);
        if (host !== null) assert.ok(r.reasons.includes(reason), `${name}: expected ${reason} in ${r.reasons.join(',')}`);
    }

    // Non-pinned expected digest also blocks even if host digest string matches format.
    const badExpected = attestHostForProfile({ profile: p, host: { ...goodHost, imageDigest: 'postgres:latest' }, nowMs: NOW, expectedImageDigest: 'latest' });
    assert.equal(badExpected.admitted, false);
    assert.ok(badExpected.reasons.includes('expected-image-digest-not-pinned'));

    // MicroVM scenario: container observation report never proves microVM class.
    const micro = { ...p, profileId: 'microvm-test', isolationClass: 'firecracker-microvm' };
    const containerEvidence = { ...goodHost, isolationClass: 'go-judge-seccomp-cgroupv2-vm' };
    const mr = attestHostForProfile({ profile: micro, host: containerEvidence, nowMs: NOW, expectedImageDigest: SYNTHETIC_IMAGE_DIGEST });
    assert.equal(mr.admitted, false);
    assert.ok(mr.reasons.includes('isolation-class-mismatch'));
});

test('TC-45 JUDGING-003: Patterns in-process nonce driver is explicitly refused on production patterns profile', () => {
    const p = profileById('patterns-out-of-process-sandbox');
    const host = { ...validHostFor(p), inProcessDriverOnly: true };
    const r = attestHostForProfile({ profile: p, host, nowMs: NOW, expectedImageDigest: SYNTHETIC_IMAGE_DIGEST });
    assert.equal(r.admitted, false);
    assert.ok(r.reasons.includes('JUDGING-003-inprocess-nonce-driver-is-not-sandbox'));
    assert.equal(catalog.judging003.inProcessAllowedForProduction, false);
});

test('TC-45 job envelope budgets exceeding profile ceilings are refused without silent clamping', () => {
    const p = profileById('code-unprivileged-sandbox');
    const ok = assertJobLimitsWithinProfile({ cpuQuotaMs: 1500, wallMs: 4000, memoryLimitBytes: 128 * 1048576, network: 'none' }, p);
    assert.equal(ok.ok, true, ok.violations.join(','));

    const over = assertJobLimitsWithinProfile({ cpuQuotaMs: p.limits.cpuQuotaMs + 1, fsizeBytes: p.limits.fsizeBytes + 1, network: 'host' }, p);
    assert.equal(over.ok, false);
    assert.deepEqual(over.violations, ['cpuQuotaMs-exceeds-profile-ceiling', 'fsizeBytes-exceeds-profile-ceiling', 'network-exceeds-profile-none']);
});

test('TC-45 historical privileged sandbox and docker.sock sql-worker baseline are REFUSED by target isolation policy; live compose judge services pass', () => {
    // Frozen pre-ARCH-02 judge baseline: the privileged `sandbox` container (retired in
    // favour of the unprivileged go-runner) and the Docker-socket SQL worker. The live
    // compose.yaml has already been remediated, so the refusal probe uses this fixed
    // historical shape instead of the current file — the policy must never admit it.
    const historicalUnsafeBaseline = [
        '  sandbox:',
        '    privileged: true',
        '    cgroup: private',
        '    mem_limit: 2g',
        '    pids_limit: 256',
        '',
        '  sql-worker:',
        '    group_add: ["${CODENAVI_DOCKER_GID:-0}"]',
        '    volumes:',
        '      - /var/run/docker.sock:/var/run/docker.sock',
        '      - /var/lib/codenavi-sql/slots:/var/lib/codenavi-sql/slots',
    ].join('\n');
    const composeText = readFileSync(resolve(root, 'infra/docker/compose.yaml'), 'utf8');

    const sandbox = readComposeServiceBlock(historicalUnsafeBaseline, 'sandbox');
    const sqlWorker = readComposeServiceBlock(historicalUnsafeBaseline, 'sql-worker');

    for (const service of [sandbox]) {
        assert.equal(service.cgroup, 'private');
        assert.ok(service.volumes.every(v => !v.includes('/sys/fs/cgroup')));
        const current = evaluateComposeSandboxService(service);
        assert.equal(current.admitted, false);
        assert.ok(current.reasons.includes('compose-privileged-true'));
    }
    const sRes = evaluateComposeSandboxService({
        ...sandbox, cgroup: 'host', volumes: ['/sys/fs/cgroup:/sys/fs/cgroup:rw'],
    });
    assert.equal(sRes.admitted, false);
    assert.ok(sRes.reasons.includes('compose-privileged-true'));
    assert.ok(sRes.reasons.includes('compose-cgroup-host'));
    assert.ok(sRes.reasons.includes('compose-cgroup-rw-mount'));

    const wRes = evaluateComposeSandboxService(sqlWorker);
    assert.equal(wRes.admitted, false);
    assert.ok(wRes.reasons.includes('compose-docker-socket-mount'));
    assert.ok(wRes.reasons.includes('compose-docker-socket-group-add'));

    const remediatedSandbox = { privileged: false, cgroup: 'private', volumes: ['/work:ro'], security_opt: ['no-new-privileges:true'] };
    assert.equal(evaluateComposeSandboxService(remediatedSandbox).admitted, true);

    const remediatedSqlWorker = { read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], volumes: ['/var/run/codenavi-proxy/codenavi-proxy.sock:/run/codenavi-proxy.sock'] };
    assert.equal(evaluateComposeSandboxService(remediatedSqlWorker).admitted, true, 'restricted unix socket-proxy mount without docker.sock/docker GID is allowed');

    // Live compose judge services must satisfy the same policy (B13 content mount included).
    const liveRunner = readComposeServiceBlock(composeText, 'go-runner');
    const liveSqlWorker = readComposeServiceBlock(composeText, 'sql-worker');
    assert.equal(liveRunner.cgroup, 'private');
    assert.ok(liveRunner.volumes.every(v => !v.includes('/sys/fs/cgroup')));
    assert.ok(liveRunner.volumes.includes('../../content/problems:/app/content/problems:ro'), 'B13 judge content root is a read-only mount');
    assert.ok(liveRunner.security_opt?.includes('no-new-privileges:true'), 'go-runner keeps no-new-privileges');
    assert.ok(liveRunner.security_opt?.some(v => v.startsWith('seccomp:')), 'go-runner keeps a seccomp profile');
    const liveRunnerRes = evaluateComposeSandboxService(liveRunner);
    assert.equal(liveRunnerRes.admitted, true, liveRunnerRes.reasons.join(','));

    assert.ok(liveSqlWorker.volumes.every(v => !String(v).includes('docker.sock')), 'ARCH-02 dropped the Docker socket mount');
    assert.equal(liveSqlWorker.group_add, undefined, 'ARCH-02 dropped the docker GID override');
    assert.ok(liveSqlWorker.security_opt?.includes('no-new-privileges:true'));
    const liveSqlWorkerRes = evaluateComposeSandboxService(liveSqlWorker);
    assert.equal(liveSqlWorkerRes.admitted, true, liveSqlWorkerRes.reasons.join(','));
});

test('TC-45 four-limit synthetic model check triggers CPU/RAM/wall/fsize limits with exact non-SE verdicts and unaffected control AC', () => {
    const p = profileById('code-unprivileged-sandbox');
    const r = evaluateFourLimitObservations(p, {
        cpuSpin: { cpuMs: p.limits.cpuQuotaMs * 4 },
        memoryBomb: { allocatedBytes: p.limits.memoryLimitBytes + 1048576 },
        wallSleep: { elapsedMs: p.limits.wallMs + 5000 },
        outputFlood: { writtenBytes: p.limits.fsizeBytes * 2 },
        control: { exitCode: 0, cpuMs: 20, maxRssBytes: 8 * 1048576, elapsedMs: 80, writtenBytes: 64, verdict: 'AC' },
    });
    assert.equal(r.allFourLimited, true);
    assert.equal(r.controlUnaffected, true);
    assert.deepEqual(r.results.map((x) => x.expectedVerdict), ['TLE', 'MLE', 'TLE', 'OLE']);
});

function runCappedChild({ script, wallMs, maxBytes }) {
    return new Promise((resolvePromise, reject) => {
        const started = Date.now();
        const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        let bytes = 0;
        let settled = false;
        let killedByWall = false;
        let killedByOutput = false;
        let exitCode = null;
        let signal = null;

        const timer = setTimeout(() => {
            if (settled) return;
            killedByWall = true;
            child.kill('SIGKILL');
        }, wallMs);

        child.stdout.on('data', (chunk) => {
            if (settled) return;
            bytes += chunk.length;
            if (maxBytes && bytes > maxBytes) {
                killedByOutput = true;
                clearTimeout(timer);
                child.kill('SIGKILL');
            }
        });
        child.stderr.on('data', () => {});
        child.on('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
        child.on('close', (code, sig) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            exitCode = code;
            signal = sig;
            resolvePromise({
                elapsedMs: Date.now() - started,
                receivedBytes: bytes,
                killedByWall,
                killedByOutput,
                exitCode,
                signal,
            });
        });
    });
}

test('TC-45 REAL host child-process probes: wall-time cap kills sleeper while control completes; output cap stops flood while control intact', async () => {
    // 1. Wall-time probe — real sleeper process killed at 300ms wall deadline.
    const sleeper = await runCappedChild({ script: 'setInterval(() => {}, 1000);', wallMs: 300, maxBytes: 0 });
    assert.equal(sleeper.killedByWall, true);
    assert.notEqual(sleeper.exitCode, 0, 'sleeper did not exit normally');
    assert.ok(sleeper.elapsedMs < 5000, `wall kill took too long: ${sleeper.elapsedMs}ms`);

    // 2. Wall control — quick command under same wall budget finishes naturally, 0 kill flags.
    const wallControl = await runCappedChild({ script: "process.stdout.write('ok-wall');", wallMs: 5000, maxBytes: 1024 });
    assert.equal(wallControl.killedByWall, false);
    assert.equal(wallControl.killedByOutput, false);
    assert.equal(wallControl.exitCode, 0);
    assert.equal(wallControl.receivedBytes, 7);

    // 3. Output cap probe — real writer floods 512 KiB, killed as soon as 16 KiB exceeded.
    const flood = await runCappedChild({
        script: 'const b = Buffer.alloc(4096, 65); for (let i = 0; i < 128; i++) process.stdout.write(b);',
        wallMs: 10_000,
        maxBytes: 16 * 1024,
    });
    assert.equal(flood.killedByOutput, true);
    assert.equal(flood.killedByWall, false);
    assert.ok(flood.receivedBytes > 16 * 1024, `received ${flood.receivedBytes} > 16384 cap before kill`);
    assert.ok(flood.receivedBytes < 512 * 1024, `flood was stopped well before full 512 KiB: got ${flood.receivedBytes}`);
    assert.notEqual(flood.exitCode, 0);

    // 4. Output control — small output under same 16 KiB cap is NOT truncated and exits 0.
    const small = await runCappedChild({
        script: 'process.stdout.write(Buffer.alloc(1024, 66));',
        wallMs: 5000,
        maxBytes: 16 * 1024,
    });
    assert.equal(small.killedByOutput, false);
    assert.equal(small.killedByWall, false);
    assert.equal(small.exitCode, 0);
    assert.equal(small.receivedBytes, 1024);
});
