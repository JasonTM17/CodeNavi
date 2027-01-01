/**
 * TC-98 / Phase 98 pure recovery-gate helpers — deterministic, zero side effects on import
 * beyond reading the local image lock (`infra/docker/images.lock.json`).
 *
 * Evidence class for real drill runs: `measured-pg17-pitr-container` (PostgreSQL 17 in a Docker
 * container, physical `pg_basebackup` + WAL archive + `pg_checksums --check` + `amcheck` + external
 * tombstone journal replay). Pure helpers in this module never open sockets or spawn processes.
 * The PostgreSQL image pin is derived from the image lock (SSOT), never a literal.
 *
 * Sources cross-checked:
 * - `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` (ADR 0015 §4, §5, §7, §Rollback item 3):
 *   vertical split `submission.records` + `submission.record_payloads`, data checksums on, Patroni Sync
 *   Standby for Contest RPO=0 vs Async Read Replica `hot_standby_feedback=off`, SLOs Contest RPO=0 / RTO≤30m,
 *   Practice RPO≤5m (24h ceiling) / RTO≤2h, Post-PITR replay of `platform.erasure_tombstones` and
 *   `tutor.tombstones` before opening read gate; production sign-off by second person still required.
 * - `docs/data-ownership-erasure.md` §4.5 and §tombstone retention: independent tombstone ledger outside
 *   PITR scope, append-only tombstones (`REVOKE UPDATE, DELETE`), idempotent replay twice, fail-closed
 *   `readGate.open = false` until every gate condition passes, purge/rebuild derived caches/indexes,
 *   second-person sign-off in production.
 */

import { lockedImageDigest, lockedImageRef } from './lib/image-pins.mjs';

export const TC98_EVIDENCE_LABEL = 'measured-pg17-pitr-container';
// Pinned PostgreSQL image from infra/docker/images.lock.json (SSOT for what this project ships).
export const PG17_IMAGE_INDEX_DIGEST = lockedImageDigest('CODENAVI_POSTGRES_IMAGE');
export const PG17_IMAGE = lockedImageRef('CODENAVI_POSTGRES_IMAGE');
export const PG17_EXPECTED_SERVER_VERSION_NUM = '170012';

export const RECOVERY_GATE_CONDITIONS = Object.freeze([
    'pitrVerified',
    'schemaVersionVerified',
    'permissionsVerified',
    'amcheckPassed',
    'checksumsPassed',
    'tombstoneReplayApplied',
    'tombstoneRecheckZeroRevived',
    'idempotencyVerified',
]);

/**
 * Pure fail-closed read-gate evaluator. Every one of the 8 flags must be strictly `true`.
 */
export function evaluateRecoveryReadiness(report) {
    const source = report && typeof report === 'object' ? report : {};
    const missing = RECOVERY_GATE_CONDITIONS.filter((key) => source[key] !== true);
    return {
        open: missing.length === 0,
        readGateOpen: missing.length === 0,
        missing,
        missingCount: missing.length,
        requiredCount: RECOVERY_GATE_CONDITIONS.length,
        conditions: Object.fromEntries(RECOVERY_GATE_CONDITIONS.map((key) => [key, source[key] === true])),
    };
}

/**
 * Pure transition helper: returns a new read-gate state; refuses to open unless readiness passes.
 */
export function openReadGate(currentState = { readGateOpen: false }, report = {}, atPerfMs = null) {
    const readiness = evaluateRecoveryReadiness(report);
    return {
        readGateOpen: readiness.open,
        openedAtPerfMs: readiness.open ? atPerfMs : null,
        missing: readiness.missing,
    };
}

/**
 * Parse PostgreSQL LSN text 'XX/YY...' into byte offset (safe integer).
 */
export function parsePgLsn(lsn) {
    if (typeof lsn !== 'string' || !/^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/.test(lsn.trim())) {
        throw new Error(`Invalid PostgreSQL LSN literal: ${String(lsn)}`);
    }
    const [hi, lo] = lsn.trim().split('/').map((part) => Number.parseInt(part, 16));
    const value = hi * 0x100000000 + lo;
    if (!Number.isSafeInteger(value)) throw new Error(`LSN exceeds safe integer range: ${lsn}`);
    return value;
}

export function computeRpoMs({ disasterMs, lastRecoveredCommitMs }) {
    if (!Number.isFinite(disasterMs) || !Number.isFinite(lastRecoveredCommitMs)) {
        throw new Error('computeRpoMs requires finite disasterMs and lastRecoveredCommitMs');
    }
    const rpo = disasterMs - lastRecoveredCommitMs;
    if (rpo < 0) throw new RangeError('lastRecoveredCommitMs cannot be after disasterMs');
    return rpo;
}

export function computeRtoMs({ startPerfMs, endPerfMs }) {
    if (!Number.isFinite(startPerfMs) || !Number.isFinite(endPerfMs)) {
        throw new Error('computeRtoMs requires finite performance.now() monotonic timestamps');
    }
    const rto = endPerfMs - startPerfMs;
    if (rto < 0) throw new RangeError('endPerfMs cannot precede startPerfMs (monotonic clock violated)');
    return rto;
}

/**
 * Compare measured RPO/RTO (ms) against the approved SLO tiers in plan/ADR 0015:
 * Contest RPO=0 (via Sync Standby), RTO ≤ 30m; Practice RPO ≤ 5m (24h approved ceiling), RTO ≤ 2h.
 */
export function evaluateSloThresholds({ rpoMs, rtoMs }) {
    if (!Number.isFinite(rpoMs) || rpoMs < 0 || !Number.isFinite(rtoMs) || rtoMs < 0) {
        throw new Error('evaluateSloThresholds requires non-negative finite rpoMs and rtoMs');
    }
    const contestRpoStatus = rpoMs <= 0 ? 'PASS' : 'FAIL';
    const contestRtoStatus = rtoMs <= 1_800_000 ? 'PASS' : 'FAIL';
    const practiceRpoStatus = rpoMs <= 300_000 ? 'PASS' : 'FAIL';
    const practiceRtoStatus = rtoMs <= 7_200_000 ? 'PASS' : 'FAIL';
    return {
        contest: {
            tier: 'Contest',
            target: 'RPO=0 (requires Sync Standby), RTO <= 30m',
            rpoLimitMs: 0,
            rtoLimitMs: 1_800_000,
            measuredRpoMs: rpoMs,
            measuredRtoMs: rtoMs,
            rpoStatus: contestRpoStatus,
            rtoStatus: contestRtoStatus,
            status: contestRpoStatus === 'PASS' && contestRtoStatus === 'PASS' ? 'PASS' : 'FAIL',
        },
        practice: {
            tier: 'Practice',
            target: 'RPO <= 5m (approved ceiling 24h), RTO <= 2h',
            rpoLimitMs: 300_000,
            rpoApprovedCeilingMs: 86_400_000,
            rtoLimitMs: 7_200_000,
            measuredRpoMs: rpoMs,
            measuredRtoMs: rtoMs,
            rpoStatus: practiceRpoStatus,
            withinApproved24hCeiling: rpoMs <= 86_400_000 ? 'PASS' : 'FAIL',
            rtoStatus: practiceRtoStatus,
            status: practiceRpoStatus === 'PASS' && practiceRtoStatus === 'PASS' ? 'PASS' : 'FAIL',
        },
    };
}

/**
 * pgBackRest configuration template.
 *
 * Verified parameter names: pgBackRest indexes its configuration options by repo/host number —
 * `repo1-*` addresses repository 1 and `pg1-*` addresses PostgreSQL host 1 (so the real config keys are
 * `repo1-cipher-type`, `repo1-cipher-pass`, `pg1-path`, NOT an unindexed `repo-cipher-type` in ini files;
 * the generic option family name in pgBackRest docs is `repo-cipher-type`).
 * - `repo1-cipher-type=aes-256-cbc` is pgBackRest's built-in cipher option (only aes-256-cbc is supported by pgBackRest).
 * - `repo1-cipher-pass` MUST NEVER be written as a literal value into a committed ini file or stored in a backup:
 *   pgBackRest does NOT expand `${VAR}` inside ini values. Pass it at runtime via the environment variable
 *   `PGBACKREST_REPO1_CIPHER_PASS` (or a root-only 0600 secret include file outside version control).
 * - pgBackRest has NO ini option named `type=pg` (pgBackRest is PostgreSQL-only; `pg1-path` identifies the PG data
 *   directory and `--type=full|--type=diff` on the `backup` command selects full vs differential). `type=pg` below
 *   is an explicit comment marker, checked by the validator, never a live ini key.
 * - pgBackRest is a CLI and has no built-in cron scheduler: Full weekly + Diff daily schedules run via external
 *   cron/systemd timers (`PGBACKREST_SCHEDULE` below); continuous WAL archiving uses `archive-push` with `compress-type=zst`.
 */
export const PGBACKREST_CONFIG_TEMPLATE = [
    '# pgBackRest config template for CodeNavi PostgreSQL 17 HA — 0 literal secrets, 0 credentials URI.',
    '# Logical target marker: type=pg (PostgreSQL; stanza pg1-path identifies PG data dir).',
    '# Backup level is selected on CLI: --type=full (weekly cron) and --type=diff (daily cron).',
    '[global]',
    'repo1-type=s3',
    'repo1-path=/pgbackrest/codenavi-prod',
    'repo1-s3-bucket=codenavi-pgbackrest-offhost',
    'repo1-s3-endpoint=object-storage.internal.example',
    'repo1-s3-region=ap-southeast-1',
    'repo1-s3-uri-style=path',
    '# Off-host S3-compatible object storage with bucket policy enforcing SSE-KMS + IAM workload identity;',
    '# zero static S3 keys in this file. KMS key IDs are non-secret identifiers supplied by infra config.',
    'compress-type=zst',
    'compress-level=3',
    'repo1-cipher-type=aes-256-cbc',
    '# repo1-cipher-pass is NEVER stored in this file: injected at runtime via env PGBACKREST_REPO1_CIPHER_PASS',
    '# from the external KMS/secret manager (or a root-only 0600 config-include outside git).',
    'repo1-retention-full=2',
    'repo1-retention-full-type=count',
    'repo1-retention-diff=14',
    'repo1-retention-archive=2',
    'repo1-retention-archive-type=full',
    'archive-async=y',
    'spool-path=/var/spool/pgbackrest',
    'log-level-console=info',
    'log-level-file=info',
    '',
    '[codenavi]',
    'pg1-path=/var/lib/postgresql/data',
    'pg1-port=5432',
    'pg1-user=postgres',
    '',
].join('\n');

export const PGBACKREST_SCHEDULE = Object.freeze({
    label: 'external-cron-or-systemd-timer (pgBackRest is a CLI without an internal scheduler)',
    fullCron: '15 2 * * 0',
    diffCron: '15 2 * * 1-6',
    fullCommand: 'pgbackrest --stanza=codenavi --type=full backup',
    diffCommand: 'pgbackrest --stanza=codenavi --type=diff backup',
    sourceArchiveCommand: 'pgbackrest --stanza=codenavi archive-push %p',
    continuousWalCompression: 'zst (via compress-type=zst in archive-push)',
});

/**
 * Minimal INI parser for pgBackRest templates (strips comments starting with # or ; outside values).
 */
export function parsePgBackRestIni(text) {
    const normalized = String(text).replace(/\r\n/g, '\n');
    const sections = {};
    let current = null;
    for (const rawLine of normalized.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line.startsWith(';')) continue;
        const sectionMatch = line.match(/^\[([^\]]+)\]$/);
        if (sectionMatch) {
            current = sectionMatch[1].trim();
            sections[current] = sections[current] || {};
            continue;
        }
        const eq = line.indexOf('=');
        if (eq < 0 || !current) continue;
        const key = line.slice(0, eq).trim();
        const value = line.slice(eq + 1).trim();
        sections[current][key] = value;
    }
    return { sections };
}

/**
 * Pure secret/credential scanner for config templates, manifests and evidence files.
 */
export function findSecretViolations(text) {
    const value = String(text).replace(/\r\n/g, '\n');
    const findings = [];
    const uriMatches = value.matchAll(/postgres(?:ql)?:\/\/[^\s:'"@]+:[^\s'"@]+@/gi);
    for (const m of uriMatches) {
        findings.push({ kind: 'postgres-uri-with-password', redacted: 'postgres://<user>:<redacted>@<host>' });
    }
    const assignMatches = value.matchAll(/\b(POSTGRES_PASSWORD|PGPASSWORD|PGBACKREST_REPO1_CIPHER_PASS|password)\s*=\s*['"]?([^\s'";#]+)/gi);
    for (const m of assignMatches) {
        const secretValue = m[2];
        if (secretValue.startsWith('${') || secretValue.startsWith('<') || secretValue.startsWith('env:')) continue;
        findings.push({ kind: `literal-secret-assignment:${m[1]}`, redacted: `${m[1]}=<redacted>` });
    }
    const cipherPassMatch = value.match(/^\s*repo1-cipher-pass\s*=\s*(\S+)/m);
    if (cipherPassMatch) {
        findings.push({ kind: 'literal-repo1-cipher-pass-in-ini', redacted: 'repo1-cipher-pass=<redacted>' });
    }
    if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(value)) {
        findings.push({ kind: 'private-key-pem', redacted: '-----BEGIN PRIVATE KEY-----<redacted>' });
    }
    if (/\bAKIA[0-9A-Z]{16}\b/.test(value)) {
        findings.push({ kind: 'aws-access-key-id', redacted: 'AKIA<redacted>' });
    }
    return findings;
}

export function validatePgBackRestTemplate(text) {
    const normalized = String(text).replace(/\r\n/g, '\n');
    const { sections } = parsePgBackRestIni(normalized);
    const globalSection = sections.global || {};
    const stanzaSections = Object.entries(sections).filter(([name]) => name !== 'global');
    const errors = [];
    const secrets = findSecretViolations(normalized);

    if (globalSection['compress-type'] !== 'zst') errors.push('compress-type must be zst');
    if (globalSection['repo1-cipher-type'] !== 'aes-256-cbc') {
        errors.push('repo1-cipher-type must be aes-256-cbc (pgBackRest indexed repo option)');
    }
    if (globalSection['repo1-type'] !== 's3') errors.push('repo1-type must be s3 (off-host object storage, not local host path)');
    if (!/^\d+$/.test(globalSection['repo1-retention-full'] || '') || Number(globalSection['repo1-retention-full']) < 1) {
        errors.push('repo1-retention-full must be a positive integer');
    }
    if (!/^\d+$/.test(globalSection['repo1-retention-diff'] || '') || Number(globalSection['repo1-retention-diff']) < 1) {
        errors.push('repo1-retention-diff must be a positive integer');
    }
    if (stanzaSections.length === 0) errors.push('at least one stanza section (e.g. [codenavi]) is required');
    for (const [name, section] of stanzaSections) {
        if (!String(section['pg1-path'] || '').startsWith('/')) errors.push(`stanza [${name}] missing absolute pg1-path`);
    }
    if (!/\btype=pg\b/.test(normalized)) errors.push('missing documented type=pg target marker');
    if (!normalized.includes('repo1-cipher-pass') || !normalized.includes('PGBACKREST_REPO1_CIPHER_PASS')) {
        errors.push('must document runtime secret injection via repo1-cipher-pass / PGBACKREST_REPO1_CIPHER_PASS without storing a literal');
    }
    if (secrets.length > 0) errors.push(`secret scan failed: ${secrets.map((s) => s.kind).join(', ')}`);
    if (PGBACKREST_SCHEDULE.continuousWalCompression.indexOf('zst') === -1) errors.push('continuous WAL schedule must use zst compression');

    return {
        ok: errors.length === 0,
        valid: errors.length === 0,
        errors,
        secretViolations: secrets,
        sections,
        schedule: PGBACKREST_SCHEDULE,
        cipherNote: 'pgBackRest config option is repo1-cipher-type (indexed repo1-*) with repo1-cipher-pass injected at runtime via PGBACKREST_REPO1_CIPHER_PASS (never literal in ini/backups).',
    };
}

function sqlLiteral(value) {
    const text = String(value);
    if (text.includes('\0')) throw new Error('NUL byte forbidden in SQL literal');
    return `'${text.replaceAll("'", "''")}'`;
}

export function validateTombstoneEvent(event) {
    const errors = [];
    if (!event || typeof event !== 'object') return { ok: false, errors: ['event must be an object'] };
    if (typeof event.eventId !== 'string' || event.eventId.length === 0) errors.push('eventId must be non-empty string');
    if (event.entityKind !== 'submission' && event.entityKind !== 'tutor-chunk') {
        errors.push(`entityKind must be submission or tutor-chunk, got ${String(event.entityKind)}`);
    }
    if (typeof event.entityId !== 'string' || event.entityId.length === 0) errors.push('entityId must be non-empty string');
    if (typeof event.deletedAtIso !== 'string' || Number.isNaN(Date.parse(event.deletedAtIso))) {
        errors.push('deletedAtIso must be a parseable ISO timestamp');
    }
    if (typeof event.sourceCodeSha256BeforeErase !== 'string' || !/^[0-9a-f]{64}$/.test(event.sourceCodeSha256BeforeErase)) {
        errors.push('sourceCodeSha256BeforeErase must be 64-char lowercase hex sha256');
    }
    if (typeof event.reasonCode !== 'string' || event.reasonCode.length === 0) errors.push('reasonCode must be non-empty string');
    if (event.entityKind === 'tutor-chunk' && (typeof event.sourceId !== 'string' || event.sourceId.length === 0)) {
        errors.push('tutor-chunk event requires non-empty sourceId');
    }
    return { ok: errors.length === 0, errors };
}

/**
 * Pure deterministic selection of external tombstone journal events to replay before opening read gate.
 * Replays every tombstone committed on or before the disaster timestamp (independent of PITR target), so
 * deletions that PITR rolled back are re-applied, while tombstones written after the disaster are excluded.
 */
export function filterTombstonesForReplay(events, { disasterTimeIso, entityKind = null } = {}) {
    if (typeof disasterTimeIso !== 'string' || Number.isNaN(Date.parse(disasterTimeIso))) {
        throw new Error('filterTombstonesForReplay requires a valid disasterTimeIso');
    }
    if (!Array.isArray(events)) throw new Error('events must be an array');
    const disasterMs = Date.parse(disasterTimeIso);
    const valid = [];
    for (const ev of events) {
        const check = validateTombstoneEvent(ev);
        if (!check.ok) throw new Error(`Invalid tombstone journal event ${ev && ev.eventId}: ${check.errors.join('; ')}`);
        const evMs = Date.parse(ev.deletedAtIso);
        if (evMs <= disasterMs && (entityKind === null || ev.entityKind === entityKind)) {
            valid.push(ev);
        }
    }
    return valid.sort((a, b) => {
        const diff = Date.parse(a.deletedAtIso) - Date.parse(b.deletedAtIso);
        return diff !== 0 ? diff : a.eventId.localeCompare(b.eventId);
    });
}

/**
 * Build one atomic, idempotent Post-PITR Tombstone Replay SQL script from external journal events.
 * - Hard-erases `submission.record_payloads` and `submission.records` rows (TC-98 drill contract) and
 *   records the tombstone in `platform.erasure_tombstones` with ON CONFLICT DO NOTHING.
 * - Deletes `tutor.chunks` physical content and records in `tutor.tombstones` with ON CONFLICT DO NOTHING.
 * - Uses ON CONFLICT DO NOTHING (never UPDATE/DELETE on tombstone tables) to respect the append-only
 *   tombstone ledger rule (`docs/data-ownership-erasure.md` line 405) while staying 100% idempotent.
 */
export function buildTombstoneReplaySql(events) {
    if (!Array.isArray(events) || events.length === 0) {
        throw new Error('buildTombstoneReplaySql requires a non-empty array of events');
    }
    const lines = ['BEGIN;'];
    for (const ev of events) {
        const check = validateTombstoneEvent(ev);
        if (!check.ok) throw new Error(`Invalid tombstone event: ${check.errors.join('; ')}`);
        const idLit = sqlLiteral(ev.entityId);
        const tsLit = sqlLiteral(ev.deletedAtIso);
        const reasonLit = sqlLiteral(ev.reasonCode);
        if (ev.entityKind === 'submission') {
            lines.push(`DELETE FROM submission.record_payloads WHERE record_id = ${idLit};`);
            lines.push(`DELETE FROM submission.records WHERE record_id = ${idLit};`);
            lines.push(
                `INSERT INTO platform.erasure_tombstones (entity_kind, entity_id, deleted_at, reason_code) `
                + `VALUES ('submission', ${idLit}, ${tsLit}::timestamptz, ${reasonLit}) `
                + 'ON CONFLICT (entity_kind, entity_id) DO NOTHING;',
            );
        } else {
            lines.push(`DELETE FROM tutor.chunks WHERE chunk_id = ${idLit};`);
            lines.push(
                `INSERT INTO tutor.tombstones (chunk_id, source_id, deleted_at) `
                + `VALUES (${idLit}, ${sqlLiteral(ev.sourceId)}, ${tsLit}::timestamptz) `
                + 'ON CONFLICT (chunk_id) DO NOTHING;',
            );
        }
    }
    lines.push('COMMIT;');
    return lines.join('\n');
}
