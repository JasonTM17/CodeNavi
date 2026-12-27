// Phase 45 / TC-45 isolation profile validation, job-envelope budget ceiling check
// and host attestation admission gate. Pure module (no side effects on import).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const contracts = require('../../packages/contracts/index.cjs');

export const HARD_LIMIT_FIELDS = Object.freeze([
    'cpuQuotaMs', 'wallMs', 'memoryLimitBytes', 'pidsLimit', 'fsizeBytes', 'nofile', 'network', 'readonlyRootfs',
]);
export const ALL_LIMIT_KEYS = Object.freeze([...HARD_LIMIT_FIELDS, 'tmpfsSizeBytes']);
export const HEX_DIGEST = /^sha256:[0-9a-f]{64}$/;
export const ATTESTATION_MAX_TTL_MS = 15 * 60 * 1000;

export function loadIsolationCatalog(repoRoot) {
    const path = resolve(repoRoot, 'packages/contracts/judging/isolation-profiles-v1.json');
    return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * Validates one profile against the 8 hard limit groups + tmpfsSizeBytes.
 * Bounds match isolation-profiles-v1.schema.json and cross-check runtimes/modes
 * against live contracts MODE_RUNTIMES (7 certified runtimes only; no C17/Rust).
 */
export function validateIsolationProfile(profile) {
    const errors = [];
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
        return { ok: false, errors: ['profile-not-object'] };
    }
    if (typeof profile.profileId !== 'string' || !/^[a-z0-9][a-z0-9-]{2,79}$/.test(profile.profileId)) {
        errors.push('invalid-profile-id');
    }
    if (!Array.isArray(profile.modes) || profile.modes.length === 0 || !profile.modes.every((m) => contracts.EXECUTION_MODES.includes(m))) {
        errors.push('invalid-modes');
    }
    if (!Array.isArray(profile.runtimes) || profile.runtimes.length === 0) {
        errors.push('invalid-runtimes');
    } else {
        for (const rt of profile.runtimes) {
            if (rt === 'c' || rt === 'rust') errors.push(`unapproved-runtime:${rt}`);
            const okMode = Array.isArray(profile.modes) && profile.modes.some((m) => {
                try { return contracts.runtimesForMode(m, contracts.MODE_RUNTIMES).includes(rt); } catch { return false; }
            });
            if (!okMode) errors.push(`runtime-not-approved-for-modes:${rt}`);
        }
    }
    if (typeof profile.isolationClass !== 'string' || profile.isolationClass.length < 3) errors.push('invalid-isolation-class');

    const limits = profile.limits;
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) {
        errors.push('limits-missing');
    } else {
        for (const k of Object.keys(limits)) {
            if (!ALL_LIMIT_KEYS.includes(k)) errors.push(`unknown-limit-key:${k}`);
        }
        const positiveBounds = {
            cpuQuotaMs: [50, 600_000],
            wallMs: [100, 900_000],
            memoryLimitBytes: [33_554_432, 16_777_216_000],
            pidsLimit: [1, 4096],
            fsizeBytes: [1024, 1_073_741_824],
            nofile: [16, 65_536],
            tmpfsSizeBytes: [1_048_576, 2_147_483_648],
        };
        for (const [key, [min, max]] of Object.entries(positiveBounds)) {
            const v = limits[key];
            if (!Number.isSafeInteger(v) || v < min || v > max) errors.push(`limit-out-of-bounds:${key}`);
        }
        if (limits.network !== 'none') errors.push('network-must-be-none');
        if (limits.readonlyRootfs !== true) errors.push('readonly-rootfs-must-be-true');
        if (Number.isSafeInteger(limits.tmpfsSizeBytes) && Number.isSafeInteger(limits.memoryLimitBytes)
            && limits.tmpfsSizeBytes >= limits.memoryLimitBytes) {
            errors.push('tmpfs-not-smaller-than-memory');
        }
        if (Number.isSafeInteger(limits.wallMs) && Number.isSafeInteger(limits.cpuQuotaMs) && limits.wallMs < limits.cpuQuotaMs) {
            errors.push('wall-ms-smaller-than-cpu-quota');
        }
    }

    if (Array.isArray(profile.modes) && profile.modes.includes('design_pattern')) {
        if (profile.judgeInProcessAllowed !== false) errors.push('JUDGING-003-patterns-inprocess-must-be-disabled');
    }
    if (profile.isolationClass === 'deterministic-sim-in-worker') {
        if (!profile.runtimes || profile.runtimes.length !== 1 || profile.runtimes[0] !== 'sysdesign_sim') {
            errors.push('deterministic-sim-profile-restricted-to-sysdesign-sim');
        }
    }
    return { ok: errors.length === 0, errors: [...new Set(errors)].sort() };
}

/**
 * Job envelope `limits` may never request more than the admitted profile ceilings.
 * No silent clamping: violations reject admission (caller may retry with smaller budget).
 */
export function assertJobLimitsWithinProfile(jobLimits, profile) {
    const violations = [];
    if (!jobLimits || typeof jobLimits !== 'object') return { ok: false, violations: ['job-limits-missing'] };
    for (const key of ['cpuQuotaMs', 'wallMs', 'memoryLimitBytes', 'pidsLimit', 'fsizeBytes', 'nofile']) {
        if (jobLimits[key] === undefined) continue;
        if (!Number.isSafeInteger(jobLimits[key]) || jobLimits[key] < 1) violations.push(`${key}-not-positive-integer`);
        else if (jobLimits[key] > profile.limits[key]) violations.push(`${key}-exceeds-profile-ceiling`);
    }
    if (jobLimits.network !== undefined && jobLimits.network !== 'none') violations.push('network-exceeds-profile-none');
    return { ok: violations.length === 0, violations: violations.sort() };
}

/**
 * Fail-closed host attestation gate. A worker/host is refused when profile is not
 * validated or any attested property is absent/expired/mismatched.
 */
export function attestHostForProfile({ profile, host, nowMs, expectedImageDigest }) {
    const reasons = [];
    const pv = validateIsolationProfile(profile);
    if (!pv.ok) reasons.push('profile-invalid');

    if (!host || typeof host !== 'object' || Array.isArray(host)) {
        return { admitted: false, reasons: ['host-attestation-missing'] };
    }

    // Freshness and monotonic lifetime window (attestation TTL bounded).
    if (!Number.isFinite(host.attestedAtMs) || !Number.isFinite(host.expiresAtMs) || !Number.isFinite(nowMs)) {
        reasons.push('attestation-timestamps-missing');
    } else {
        if (host.attestedAtMs > nowMs) reasons.push('attestation-from-future');
        if (nowMs >= host.expiresAtMs) reasons.push('attestation-expired');
        if (host.expiresAtMs - host.attestedAtMs > ATTESTATION_MAX_TTL_MS) reasons.push('attestation-ttl-too-long');
    }

    if (!expectedImageDigest || !HEX_DIGEST.test(expectedImageDigest)) reasons.push('expected-image-digest-not-pinned');
    if (!host.imageDigest || !HEX_DIGEST.test(host.imageDigest) || host.imageDigest !== expectedImageDigest) {
        reasons.push('image-digest-mismatch');
    }

    // Strict isolation class match — a container run never proves microVM/Kata/Firecracker attestation.
    if (host.isolationClass !== profile.isolationClass) reasons.push('isolation-class-mismatch');

    const req = profile.requiredHostAttestation ?? {};
    if (req.seccompProfileEnforced) {
        if (host.seccompMode !== 'filter' || host.seccompProfileEnforced !== true) reasons.push('seccomp-not-enforced');
    }
    if (req.cgroupsVersion === 2) {
        if (host.cgroupsVersion !== 2) reasons.push('cgroups-v2-required');
        const controllers = Array.isArray(host.cgroupControllers) ? host.cgroupControllers : [];
        for (const c of req.requiredCgroupControllers ?? ['cpu', 'memory', 'pids']) {
            if (!controllers.includes(c)) reasons.push(`cgroup-controller-missing:${c}`);
        }
    }
    if (req.noNewPrivs && host.noNewPrivs !== true) reasons.push('no-new-privs-not-verified');
    if (req.privileged === false && host.privileged !== false) reasons.push('privileged-container-or-unreported');
    if (req.cgroupHostNamespace === false && host.cgroupHostNamespace !== false) reasons.push('cgroup-host-namespace-not-excluded');
    if (req.cgroupRwMount === false && host.cgroupRwMount !== false) reasons.push('cgroup-rw-mount-not-excluded');
    if (req.dockerSocketMounted === false && host.dockerSocketMounted !== false) reasons.push('docker-socket-access-not-excluded');
    if (req.socketProxyPolicyEnforced && host.socketProxyPolicyEnforced !== true) reasons.push('sql-socket-proxy-policy-unverified');
    if (req.networkIsolationVerified && host.networkIsolationVerified !== true) reasons.push('network-isolation-unverified');
    if (req.readonlyRootfsVerified && host.readonlyRootfsVerified !== true) reasons.push('readonly-rootfs-unverified');
    if (req.deterministicSimOnly && host.deterministicSimOnly !== true) reasons.push('deterministic-sim-runtime-unverified');

    if (profile.modes?.includes('design_pattern') && host.inProcessDriverOnly === true) {
        reasons.push('JUDGING-003-inprocess-nonce-driver-is-not-sandbox');
    }

    const unique = [...new Set(reasons)].sort();
    return { admitted: unique.length === 0, reasons: unique };
}

/**
 * Evaluates raw compose service fields (parsed from compose.yaml text by caller)
 * against target unprivileged/sandbox policy — proves current compose baseline
 * cannot satisfy target attestation until remediated.
 */
export function evaluateComposeSandboxService(service) {
    const reasons = [];
    if (!service || typeof service !== 'object') return { admitted: false, reasons: ['service-config-missing'] };
    if (service.privileged === true || String(service.privileged) === 'true') reasons.push('compose-privileged-true');
    if (service.cgroup === 'host') reasons.push('compose-cgroup-host');
    const volumes = Array.isArray(service.volumes) ? service.volumes : [];
    if (volumes.some((v) => String(v).includes('/sys/fs/cgroup') && String(v).includes(':rw'))) reasons.push('compose-cgroup-rw-mount');
    if (volumes.some((v) => String(v).includes('docker.sock'))) reasons.push('compose-docker-socket-mount');
    const groupAdd = Array.isArray(service.group_add) ? service.group_add.join(' ') : String(service.group_add ?? '');
    if (groupAdd.includes('DOCKER_GID') || groupAdd.toLowerCase().includes('docker')) reasons.push('compose-docker-socket-group-add');
    if (service.security_opt && !JSON.stringify(service.security_opt).includes('no-new-privileges')) reasons.push('compose-no-new-privileges-missing');
    if (service.security_opt === undefined && service.profileRequiresNoNewPrivs) reasons.push('compose-no-new-privileges-missing');
    return { admitted: reasons.length === 0, reasons: reasons.sort() };
}

/**
 * Pure model check for the four hard resource cap outcomes (CPU, RAM, wall, fsize)
 * plus control-job non-interference. Used to cross-check real host probe data and
 * modeled Linux cgroup limits distinctly (never presented as Linux kernel proof).
 */
export function evaluateFourLimitObservations(profile, observations) {
    const limits = profile.limits;
    const scenarios = [
        { name: 'cpu-spin', dimension: 'cpuQuotaMs', exceeded: observations.cpuSpin.cpuMs > limits.cpuQuotaMs, expectedVerdict: 'TLE' },
        { name: 'memory-bomb', dimension: 'memoryLimitBytes', exceeded: observations.memoryBomb.allocatedBytes > limits.memoryLimitBytes, expectedVerdict: 'MLE' },
        { name: 'wall-sleep', dimension: 'wallMs', exceeded: observations.wallSleep.elapsedMs > limits.wallMs, expectedVerdict: 'TLE' },
        { name: 'output-flood', dimension: 'fsizeBytes', exceeded: observations.outputFlood.writtenBytes > limits.fsizeBytes, expectedVerdict: 'OLE' },
    ];
    const results = scenarios.map((s) => ({
        scenario: s.name,
        dimension: s.dimension,
        limitTriggered: s.exceeded,
        expectedVerdict: s.expectedVerdict,
        learnerInfraVerdictNotSE: s.expectedVerdict !== 'SE',
    }));
    const control = observations.control;
    const controlOk = control.exitCode === 0
        && control.cpuMs <= limits.cpuQuotaMs
        && control.maxRssBytes <= limits.memoryLimitBytes
        && control.elapsedMs <= limits.wallMs
        && control.writtenBytes <= limits.fsizeBytes
        && control.verdict === 'AC';
    return {
        allFourLimited: results.every((r) => r.limitTriggered && r.learnerInfraVerdictNotSE),
        controlUnaffected: controlOk,
        results,
    };
}
