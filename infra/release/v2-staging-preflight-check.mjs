// Read-only Phase 7 (v2) staging preflight & sanitized-evidence validator.
//
// Fail-closed contract: running this on a workstation WITHOUT isolated staging
// hosts/credentials can only produce `BLOCKED_EXTERNAL` (never `PASS`). A
// `PASS` state is accepted only from an evidence bundle that carries real proof
// metrics, and a `PASS` bundle is still not a live certification by itself.
//
// Usage: node infra/release/v2-staging-preflight-check.mjs [--evidence <file>]

import { readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const EXTERNAL_DRILL_IDS = ['RAG-08', 'CGROUPS-V2', 'PG17-FAILOVER', 'SMTP-RELAY'];

const ALLOWED_STATUSES = ['PASS', 'FAIL', 'BLOCKED_EXTERNAL', 'NOT_RUN'];

export const REQUIRED_PROOFS = {
    'RAG-08': [
        { key: 'killSwitchLatencyMs', detail: 'killSwitchLatencyMs <= 15000', ok: (v) => Number.isFinite(v) && v >= 0 && v <= 15000 },
        { key: 'orphanReservations', detail: 'orphanReservations === 0', ok: (v) => v === 0 },
    ],
    'CGROUPS-V2': [
        { key: 'cgroupVersion', detail: 'cgroupVersion === 2', ok: (v) => v === 2 },
        { key: 'seccompMode', detail: 'seccompMode === "filter"', ok: (v) => v === 'filter' },
    ],
    'PG17-FAILOVER': [
        { key: 'duplicateClaimsDuringFailover', detail: 'duplicateClaimsDuringFailover === 0', ok: (v) => v === 0 },
        { key: 'amcheckExitCode', detail: 'amcheckExitCode === 0', ok: (v) => v === 0 },
    ],
    'SMTP-RELAY': [{ key: 'secretLeakHits', detail: 'secretLeakHits === 0', ok: (v) => v === 0 }],
};

export const EXTERNAL_CAPABILITIES = {
    'RAG-08': {
        requires: ['CN_STAGING_DEEPSEEK_HOST', 'CN_STAGING_DEEPSEEK_API_KEY'],
        missing: 'isolated staging host with owner-authorized DeepSeek quota (CN_STAGING_DEEPSEEK_HOST, CN_STAGING_DEEPSEEK_API_KEY)',
    },
    'CGROUPS-V2': {
        requires: ['CN_STAGING_LINUX_WORKER_HOST'],
        missing: 'Linux staging worker host with unified cgroups v2 (/sys/fs/cgroup/cgroup.controllers) and seccomp-bpf (CN_STAGING_LINUX_WORKER_HOST)',
    },
    'PG17-FAILOVER': {
        requires: ['CN_STAGING_PG_HA_DSN'],
        missing: 'multi-AZ staging PostgreSQL 17.12 host pair with replication/failover credentials (CN_STAGING_PG_HA_DSN)',
    },
    'SMTP-RELAY': {
        requires: ['CN_STAGING_SMTP_RELAY_HOST', 'CN_STAGING_SMTP_TEST_INBOX'],
        missing: 'staging SMTP relay host with TLS credentials and a disposable test inbox (CN_STAGING_SMTP_RELAY_HOST, CN_STAGING_SMTP_TEST_INBOX)',
    },
};

// Values that must never reach a committed evidence file. Messages report the
// rule name only, never the matched value (no secret echo in logs or CI output).
const SECRET_RULES = [
    { name: 'provider-key', pattern: /sk-[A-Za-z0-9_-]{8,}/ },
    { name: 'bearer-token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i },
    { name: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { name: 'github-token', pattern: /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{20,}\b/ },
    { name: 'email', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/ },
];

function fail(code, message) {
    const error = new Error(`${code}: ${message}`);
    error.code = code;
    return error;
}

// Only loopback and RFC 5737 documentation ranges (192.0.2/24, 198.51.100/24,
// 203.0.113/24) may appear; every other literal IPv4 is a host-identity leak.
function isRoutableIPv4(octets) {
    const parts = octets.map(Number);
    if (parts.some((part) => part > 255)) return false;
    const [a, b, c] = parts;
    if (a === 127) return false;
    if (a === 192 && b === 0 && c === 2) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
}

// Returns the list of hits (rule names only) for a JSON-serializable value.
export function scanForSecrets(value) {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    const hits = [];
    for (const rule of SECRET_RULES) if (rule.pattern.test(serialized)) hits.push(rule.name);
    for (const match of serialized.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g)) {
        const octets = [match[1], match[2], match[3], match[4]];
        if (isRoutableIPv4(octets)) {
            hits.push('IPv4');
            break;
        }
    }
    return hits;
}

export function assertSanitized(value) {
    const hits = scanForSecrets(value);
    if (hits.length > 0) {
        throw fail('EVIDENCE_SECRET', `evidence contains secret/PII patterns (${hits.join(', ')}); sanitize it before publishing`);
    }
}

export function validateStagingEvidence(bundle) {
    if (bundle === null || typeof bundle !== 'object' || Array.isArray(bundle)) {
        throw fail('EVIDENCE_MALFORMED', 'evidence bundle must be a JSON object');
    }
    assertSanitized(bundle);
    if (!Array.isArray(bundle.drills)) {
        throw fail('EVIDENCE_MALFORMED', 'evidence bundle must expose a drills array');
    }
    const seen = new Set();
    const validated = [];
    for (const entry of bundle.drills) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
            throw fail('EVIDENCE_MALFORMED', 'each drill entry must be a JSON object');
        }
        const { id, status } = entry;
        if (!EXTERNAL_DRILL_IDS.includes(id)) {
            throw fail('EVIDENCE_UNKNOWN_DRILL', `unknown drill id ${id}`);
        }
        if (seen.has(id)) throw fail('EVIDENCE_DUPLICATE_DRILL', `duplicate drill id ${id}`);
        seen.add(id);
        if (!ALLOWED_STATUSES.includes(status)) {
            throw fail('EVIDENCE_INVALID_STATUS', `${id} status ${JSON.stringify(status)} is not one of ${ALLOWED_STATUSES.join(', ')}`);
        }
        if (status === 'PASS') {
            const proofs = REQUIRED_PROOFS[id];
            const metrics = entry.metrics;
            const unmet = proofs.filter((proof) => !(metrics && typeof metrics === 'object' && proof.ok(metrics[proof.key])));
            if (unmet.length > 0) {
                throw fail(
                    'EVIDENCE_UNPROVEN',
                    `${id} PASS requires proof metrics (${unmet.map((proof) => proof.detail).join(', ')})`,
                );
            }
        }
        if (status === 'BLOCKED_EXTERNAL' && !(typeof entry.missingCapability === 'string' && entry.missingCapability.trim())) {
            throw fail('EVIDENCE_INCOMPLETE', `${id} BLOCKED_EXTERNAL requires a missingCapability string`);
        }
        validated.push({ id, status, proven: status === 'PASS' });
    }
    return { ok: true, drills: validated };
}

export function evaluateStagingPreflight({ env = {}, evidenceValidated = false } = {}) {
    const drills = EXTERNAL_DRILL_IDS.map((id) => {
        const capability = EXTERNAL_CAPABILITIES[id];
        const present = capability.requires.every((name) => String(env?.[name] ?? '').trim() !== '');
        return {
            id,
            status: 'BLOCKED_EXTERNAL',
            ready: present,
            missingCapability: capability.missing,
        };
    });
    return {
        status: drills.every((drill) => drill.ready) ? 'READY_FOR_LIVE_DRILL' : 'BLOCKED_EXTERNAL',
        localOnly: true,
        evidenceValidated,
        note: 'local preflight never certifies PASS; live drills run from docs/runbooks on isolated staging',
        drills,
    };
}

function main(argv) {
    const args = argv.slice(2);
    let evidencePath = null;
    for (let index = 0; index < args.length; index += 1) {
        if (args[index] === '--evidence') {
            evidencePath = args[index + 1];
            index += 1;
        } else if (args[index] === '--help' || args[index] === '-h') {
            process.stdout.write('usage: node infra/release/v2-staging-preflight-check.mjs [--evidence <file>]\n');
            return 0;
        } else {
            process.stderr.write(`preflight: unknown argument ${args[index]}\n`);
            return 2;
        }
    }
    if (args.includes('--evidence') && !evidencePath) {
        process.stderr.write('preflight: --evidence requires a file path\n');
        return 2;
    }
    let evidenceValidated = false;
    if (evidencePath) {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(evidencePath, 'utf8'));
        } catch (error) {
            process.stderr.write(`preflight: EVIDENCE_UNREADABLE: ${error.message}\n`);
            return 1;
        }
        try {
            validateStagingEvidence(parsed);
            evidenceValidated = true;
        } catch (error) {
            process.stderr.write(`preflight: ${error.code ?? 'EVIDENCE_INVALID'}: ${error.message}\n`);
            return 1;
        }
    }
    process.stdout.write(`${JSON.stringify(evaluateStagingPreflight({ env: process.env, evidenceValidated }), null, 2)}\n`);
    return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = main(process.argv);
}
