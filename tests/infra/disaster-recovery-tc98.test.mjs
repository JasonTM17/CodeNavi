import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import {
    PG17_EXPECTED_SERVER_VERSION_NUM,
    PG17_IMAGE,
    PG17_IMAGE_INDEX_DIGEST,
    PGBACKREST_CONFIG_TEMPLATE,
    PGBACKREST_SCHEDULE,
    RECOVERY_GATE_CONDITIONS,
    TC98_EVIDENCE_LABEL,
    buildTombstoneReplaySql,
    computeRpoMs,
    computeRtoMs,
    evaluateRecoveryReadiness,
    evaluateSloThresholds,
    filterTombstonesForReplay,
    findSecretViolations,
    openReadGate,
    parsePgBackRestIni,
    parsePgLsn,
    validatePgBackRestTemplate,
    validateTombstoneEvent,
} from '../../infra/release/disaster-recovery-gate.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const evidenceDir = path.join(repoRoot, 'plans', '261226-1624-codenavi-judge-roadmap', 'reports');

const sha256Hex = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('TC-98 pure: RPO/RTO from timestamps and LSN parsing + Contest vs Practice thresholds exact math', () => {
    assert.equal(parsePgLsn('0/3000000'), 0x3000000);
    assert.equal(parsePgLsn('1/0'), 0x100000000);
    assert.equal(parsePgLsn('2/A1B2C3D4'), 2 * 0x100000000 + 0xa1b2c3d4);
    assert.throws(() => parsePgLsn('not-an-lsn'), /Invalid PostgreSQL LSN/);
    assert.throws(() => parsePgLsn('12/34/56'), /Invalid PostgreSQL LSN/);

    assert.equal(computeRpoMs({ disasterMs: 100_000, lastRecoveredCommitMs: 98_500 }), 1500);
    assert.equal(computeRpoMs({ disasterMs: 50_000, lastRecoveredCommitMs: 50_000 }), 0);
    assert.throws(() => computeRpoMs({ disasterMs: 100, lastRecoveredCommitMs: 200 }), RangeError);

    assert.equal(computeRtoMs({ startPerfMs: 1000.5, endPerfMs: 2500.75 }), 1500.25);
    assert.throws(() => computeRtoMs({ startPerfMs: 200, endPerfMs: 100 }), RangeError);

    // WAL-archive-only topology: RPO 1.5s fails Contest RPO=0 but passes Practice RPO<=5m; RTO 60s passes both.
    const slo = evaluateSloThresholds({ rpoMs: 1500, rtoMs: 60_000 });
    assert.equal(slo.contest.rpoStatus, 'FAIL');
    assert.equal(slo.contest.rtoStatus, 'PASS');
    assert.equal(slo.contest.status, 'FAIL');
    assert.equal(slo.practice.rpoStatus, 'PASS');
    assert.equal(slo.practice.rtoStatus, 'PASS');
    assert.equal(slo.practice.status, 'PASS');

    const zeroRpo = evaluateSloThresholds({ rpoMs: 0, rtoMs: 1_800_000 });
    assert.equal(zeroRpo.contest.status, 'PASS');
    assert.equal(zeroRpo.practice.status, 'PASS');

    const rtoOver = evaluateSloThresholds({ rpoMs: 0, rtoMs: 1_800_001 });
    assert.equal(rtoOver.contest.status, 'FAIL');
    assert.equal(rtoOver.practice.status, 'PASS'); // <= 2h

    const rpoOverPractice = evaluateSloThresholds({ rpoMs: 301_000, rtoMs: 60_000 });
    assert.equal(rpoOverPractice.practice.rpoStatus, 'FAIL');
    assert.equal(rpoOverPractice.practice.withinApproved24hCeiling, 'PASS');
});

test('TC-98 pure: fail-closed read gate — opens with all 8 conditions, 8 missing-condition negatives stay closed', () => {
    const allTrue = Object.fromEntries(RECOVERY_GATE_CONDITIONS.map((k) => [k, true]));
    assert.equal(RECOVERY_GATE_CONDITIONS.length, 8);

    const ok = evaluateRecoveryReadiness(allTrue);
    assert.equal(ok.open, true);
    assert.deepEqual(ok.missing, []);
    const opened = openReadGate({ readGateOpen: false }, allTrue, 1234);
    assert.equal(opened.readGateOpen, true);

    for (const missingKey of RECOVERY_GATE_CONDITIONS) {
        const report = { ...allTrue, [missingKey]: false };
        const gate = evaluateRecoveryReadiness(report);
        assert.equal(gate.open, false, `must stay closed when ${missingKey} is false`);
        assert.deepEqual(gate.missing, [missingKey]);
        const state = openReadGate({ readGateOpen: false }, report, 999);
        assert.equal(state.readGateOpen, false);
        assert.equal(state.openedAtPerfMs, null);

        // Omitted key also fails closed (not truthy default).
        const omitted = { ...allTrue };
        delete omitted[missingKey];
        assert.equal(openReadGate({ readGateOpen: false }, omitted, 999).readGateOpen, false);
    }
});

test('TC-98 pure: pgBackRest template parser/validator, cipher/compress/retention and 0-secret negative tests', () => {
    const result = validatePgBackRestTemplate(PGBACKREST_CONFIG_TEMPLATE);
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.deepEqual(result.secretViolations, []);
    assert.equal(result.sections.global['compress-type'], 'zst');
    assert.equal(result.sections.global['repo1-cipher-type'], 'aes-256-cbc');
    assert.equal(result.sections.global['repo1-type'], 's3');
    assert.ok(result.sections.codenavi['pg1-path'].startsWith('/'));
    assert.ok(PGBACKREST_SCHEDULE.fullCron.length > 0 && PGBACKREST_SCHEDULE.diffCron.length > 0);
    assert.ok(PGBACKREST_SCHEDULE.continuousWalCompression.includes('zst'));
    assert.ok(/\btype=pg\b/.test(PGBACKREST_CONFIG_TEMPLATE));
    assert.equal(PGBACKREST_CONFIG_TEMPLATE.includes('type=pg\n'), false, 'type=pg is a comment marker, never a fake ini key');

    // Negative mutations must be caught by the validator, not rubber-stamped.
    const badCompress = PGBACKREST_CONFIG_TEMPLATE.replace('compress-type=zst', 'compress-type=gzip');
    assert.equal(validatePgBackRestTemplate(badCompress).ok, false);

    const badCipher = PGBACKREST_CONFIG_TEMPLATE.replace('repo1-cipher-type=aes-256-cbc', 'repo1-cipher-type=none');
    assert.equal(validatePgBackRestTemplate(badCipher).ok, false);

    const literalPass = `${PGBACKREST_CONFIG_TEMPLATE}\nrepo1-cipher-pass = PlainTextSecret99\n`;
    const literalPassCheck = validatePgBackRestTemplate(literalPass);
    assert.equal(literalPassCheck.ok, false);
    assert.ok(literalPassCheck.secretViolations.some((s) => s.kind === 'literal-repo1-cipher-pass-in-ini'));
    assert.equal(JSON.stringify(literalPassCheck.secretViolations).includes('PlainTextSecret99'), false, 'secret value must never be echoed');

    const uriWithPassword = 'postgresql://pguser:superSecretPass@db.internal:5432/postgres';
    assert.ok(findSecretViolations(uriWithPassword).some((s) => s.kind === 'postgres-uri-with-password'));

    const envAssignment = 'POSTGRES_PASSWORD=actualPlainPassword123';
    assert.ok(findSecretViolations(envAssignment).length > 0);
    const envPlaceholder = 'POSTGRES_PASSWORD=${PG_PASSWORD_FROM_KMS}';
    assert.equal(findSecretViolations(envPlaceholder).length, 0);

    const ini = parsePgBackRestIni('# comment\r\n[global]\r\ncompress-type=zst\r\n');
    assert.equal(ini.sections.global['compress-type'], 'zst');
});

test('TC-98 pure: external tombstone journal filter, idempotent SQL builder and hash-only journal hygiene', () => {
    const baseMs = Date.parse('2026-12-28T00:00:00.000Z');
    const mkEvent = (i, kind, id, offsetMs) => ({
        eventId: `evt-${i}`,
        entityKind: kind,
        entityId: id,
        deletedAtIso: new Date(baseMs + offsetMs).toISOString(),
        sourceCodeSha256BeforeErase: sha256Hex(`hash-input-${i}`),
        reasonCode: kind === 'submission' ? 'S5_LEARNER_ERASURE' : 'TUTOR_CHUNK_REVOKE',
        ...(kind === 'tutor-chunk' ? { sourceId: `src-${id}` } : {}),
    });
    const events = [
        mkEvent(2, 'submission', 'R_del2', 2000),
        mkEvent(1, 'submission', "O'Brien", 1000),
        mkEvent(3, 'tutor-chunk', 'chunk-del-1', 3000),
        mkEvent(99, 'submission', 'POST_DISASTER_DELETE', 900_000), // after disaster -> must be excluded
    ];
    for (const ev of events) assert.equal(validateTombstoneEvent(ev).ok, true);
    assert.equal(validateTombstoneEvent({ ...events[0], sourceCodeSha256BeforeErase: 'short' }).ok, false);

    const disasterIso = new Date(baseMs + 10_000).toISOString();
    const filtered = filterTombstonesForReplay(events, { disasterTimeIso: disasterIso });
    assert.equal(filtered.length, 3);
    assert.deepEqual(filtered.map((e) => e.eventId), ['evt-1', 'evt-2', 'evt-3'], 'sorted deterministically by deletedAtIso');
    assert.equal(filterTombstonesForReplay(events, { disasterTimeIso: disasterIso, entityKind: 'submission' }).length, 2);

    const sql = buildTombstoneReplaySql(filtered);
    assert.ok(sql.startsWith('BEGIN;\n') && sql.endsWith('COMMIT;'));
    assert.ok(sql.includes('DELETE FROM submission.record_payloads'));
    assert.ok(sql.includes('DELETE FROM submission.records'));
    assert.ok(sql.includes('INSERT INTO platform.erasure_tombstones'));
    assert.ok(sql.includes('DELETE FROM tutor.chunks'));
    assert.ok(sql.includes('INSERT INTO tutor.tombstones'));
    assert.ok(sql.includes('ON CONFLICT (entity_kind, entity_id) DO NOTHING;'));
    assert.ok(sql.includes('ON CONFLICT (chunk_id) DO NOTHING;'));
    assert.ok(!sql.includes('DO UPDATE'), 'append-only tombstone tables never updated on replay');
    assert.ok(sql.includes(`'O''Brien'`), 'single quotes escaped safely');

    // Journal entries never contain raw source code text.
    const journalLine = JSON.stringify(mkEvent(5, 'submission', 'R1', 1000));
    assert.equal(journalLine.includes('SYNTHETIC_CODE_MARKER'), false);
    assert.equal(findSecretViolations(journalLine).length, 0);
});

// ---------------------------------------------------------------------------
// Real Docker opt-in drill (CODENAVI_PG_PITR_DOCKER=1). No host ports published,
// isolated --internal bridge network, prefix cn-pg98-<rand8>-*, label io.codenavi.tc98=<rand8>.
// ---------------------------------------------------------------------------

function runDocker(args, { input, allowFail = false, timeoutMs = 180_000 } = {}) {
    const res = spawnSync('docker', args, {
        encoding: 'utf8',
        input,
        maxBuffer: 64 * 1024 * 1024,
        timeout: timeoutMs,
        windowsHide: true,
    });
    const status = typeof res.status === 'number' ? res.status : -1;
    const stdout = String(res.stdout || '').replace(/\r\n/g, '\n');
    const stderr = String(res.stderr || '').replace(/\r\n/g, '\n');
    if (!allowFail && (status !== 0 || res.error)) {
        const safeArgs = args.filter((a) => !String(a).startsWith('postgres://')).slice(0, 6).join(' ');
        throw new Error(`docker ${safeArgs} ... failed (exit ${status}): ${(stderr || stdout).slice(-1500)}`);
    }
    return { status, stdout, stderr, error: res.error ? res.error.message : null };
}

function psql(container, sql, { user = 'postgres', db = 'postgres', allowFail = false, extraArgs = [] } = {}) {
    return runDocker(
        ['exec', '-i', container, 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db, ...extraArgs, '-f', '-'],
        { input: sql, allowFail, timeoutMs: 120_000 },
    );
}

function psqlScalar(container, sql, options = {}) {
    const res = psql(container, sql, options);
    const lines = res.stdout.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
    return { ...res, value: lines[lines.length - 1] || '', lines };
}

function pgTimestampParts(container) {
    const sql = `
SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US+00') || '|' ||
       to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') || '|' ||
       round(extract(epoch FROM ts) * 1000)::text
FROM (SELECT clock_timestamp() AS ts) s;
`;
    const res = psqlScalar(container, sql);
    assert.equal(res.status, 0);
    const [pgLiteral, iso, epochMsText] = res.value.split('|');
    return { pgLiteral, iso, epochMs: Number(epochMsText) };
}

test(
    'TC-98 real PG17 physical PITR + Post-PITR Tombstone Replay drill (Docker opt-in)',
    {
        skip: process.env.CODENAVI_PG_PITR_DOCKER === '1' ? false : 'TC-98 real PG17 PITR drill opt-in (CODENAVI_PG_PITR_DOCKER=1)',
        timeout: 600_000,
    },
    async () => {
        const rand8 = crypto.randomBytes(4).toString('hex');
        const prefix = `cn-pg98-${rand8}`;
        const labelKV = `io.codenavi.tc98=${rand8}`;
        const netName = `${prefix}-net`;
        const journalDir = path.join(os.tmpdir(), `cn-tc98-journal-${rand8}`);

        const createdContainerIds = [];
        const createdVolumes = [];
        const createdNetworkIds = [];

        const baselineContainers = new Set(runDocker(['ps', '-aq']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));
        const baselineVolumes = new Set(runDocker(['volume', 'ls', '-q']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));
        const baselineNetworks = new Set(runDocker(['network', 'ls', '-q']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));

        fs.mkdirSync(journalDir, { recursive: false });
        assert.equal(fs.lstatSync(journalDir).isSymbolicLink(), false);
        const journalPath = path.join(journalDir, 'tombstones.jsonl');
        fs.writeFileSync(journalPath, '', 'utf8');

        const evidence = {
            evidenceClass: TC98_EVIDENCE_LABEL,
            runToken: rand8,
            image: PG17_IMAGE,
            imageDigestExpected: PG17_IMAGE_INDEX_DIGEST,
            networkName: netName,
            networkInternal: true,
            hostPortsPublished: false,
            status: 'FAIL',
            thresholds: {},
            notRun: [
                'Patroni 3-node + etcd kill -9 Primary failover RPO=0 (OJ-DRILL-01): NOT_RUN (single-node physical PITR drill only)',
                'pgBackRest real backup/WAL archive to KMS-encrypted off-host S3: NOT_RUN (binary check below; pg_basebackup native used)',
                'Second-person production E12 sign-off and post-restore cache purge/RAG index rebuild on real staging: NOT_RUN (pure gate + drill assertions only)',
            ],
        };

        async function waitForCondition(fn, timeoutMs, label) {
            const start = performance.now();
            let lastErr = null;
            while (performance.now() - start < timeoutMs) {
                try {
                    if (await fn()) return;
                } catch (err) {
                    lastErr = err;
                }
                await sleep(400);
            }
            throw new Error(`Timed out after ${timeoutMs}ms waiting for ${typeof label === 'function' ? label() : label}${lastErr ? `: ${lastErr.message}` : ''}`);
        }

        function helperRun(nameSuffix, mounts, commandArgs, { user, entrypoint } = {}) {
            const cname = `${prefix}-${nameSuffix}`;
            const args = ['run', '-d', '--name', cname, '--label', labelKV, '--network', netName];
            if (user) args.push('--user', user);
            if (entrypoint) args.push('--entrypoint', entrypoint);
            for (const m of mounts) args.push('-v', m);
            args.push(PG17_IMAGE, ...commandArgs);
            const runRes = runDocker(args);
            const cid = runRes.stdout.trim();
            createdContainerIds.push(cid);
            const waitRes = runDocker(['wait', cid]);
            const exitCode = Number(waitRes.stdout.trim().split('\n').pop());
            const logs = runDocker(['logs', cid]);
            return { cid, name: cname, exitCode, stdout: logs.stdout, stderr: logs.stderr };
        }

        function execSqlChecked(containerName, sql) {
            const res = psql(containerName, sql);
            assert.equal(res.status, 0, `psql failed: ${res.stderr.slice(-1200)}`);
            return res;
        }

        const srcName = `${prefix}-src`;
        const restoreName = `${prefix}-restore`;
        let srcContainerId = null;
        let srcRemoved = false;
        let readGateState = { readGateOpen: false, openedAtPerfMs: null };
        let tIncidentStartWallMs = null;

        async function runDrill() {
            // 1. Network and volumes (all labelled, prefixed, never shared with other projects).
            const netCreate = runDocker(['network', 'create', '--internal', '--label', labelKV, netName]);
            const netId = netCreate.stdout.trim();
            createdNetworkIds.push(netId);
            evidence.networkId = netId;

            const mkVol = (suffix) => {
                const name = `${prefix}-${suffix}`;
                runDocker(['volume', 'create', '--label', labelKV, name]);
                createdVolumes.push(name);
                return name;
            };
            const volSrc = mkVol('srcdata');
            const volWal = mkVol('wal');
            const volBackup = mkVol('backup');
            const volBadData = mkVol('dstbad-data');
            const volRestore = mkVol('restore-data');

            // Ensure /wal_archive named volume root is writable by postgres (uid 999) BEFORE server starts,
            // so archive_command never fails and failed_count remains 0 from t=0.
            const chownWal = helperRun('chown-wal-vol', [`${volWal}:/wal_archive`], [
                'sh', '-c', 'chown postgres:postgres /wal_archive && chmod 700 /wal_archive',
            ]);
            assert.equal(chownWal.exitCode, 0, chownWal.stderr);

            // 2. Source PostgreSQL 17.12 with --data-checksums and WAL archive.
            const srcRun = runDocker([
                'run', '-d', '--name', srcName, '--label', labelKV, '--network', netName,
                '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
                '-e', 'POSTGRES_INITDB_ARGS=--data-checksums',
                '-v', `${volSrc}:/var/lib/postgresql/data`,
                '-v', `${volWal}:/wal_archive`,
                PG17_IMAGE,
                'postgres',
                '-c', 'listen_addresses=*',
                '-c', 'archive_mode=on',
                '-c', 'archive_command=test ! -f /wal_archive/%f && cp %p /wal_archive/%f',
                '-c', 'archive_timeout=5',
                '-c', 'wal_level=replica',
                '-c', 'max_wal_senders=5',
                '-c', 'wal_compression=zstd',
            ]);
            srcContainerId = srcRun.stdout.trim();
            createdContainerIds.push(srcContainerId);

            await waitForCondition(async () => {
                const ready = runDocker(['exec', srcName, 'pg_isready', '-U', 'postgres', '-d', 'postgres'], { allowFail: true });
                if (ready.status !== 0) return false;
                const rec = psqlScalar(srcName, 'SELECT pg_is_in_recovery();', { allowFail: true });
                return rec.status === 0 && rec.value === 'f';
            }, 90_000, 'source PostgreSQL readiness (primary, not in recovery)');

            const srcInspect = runDocker(['inspect', srcContainerId]).stdout;
            const srcInspectJson = JSON.parse(srcInspect)[0];
            const srcEnv = srcInspectJson.Config.Env || [];
            assert.ok(srcEnv.includes('POSTGRES_HOST_AUTH_METHOD=trust'));
            assert.equal(srcEnv.some((e) => /^(POSTGRES_PASSWORD|PGPASSWORD)=/.test(e)), false, 'no password env in source container');
            const srcPorts = runDocker(['port', srcContainerId]).stdout.trim();
            assert.equal(srcPorts, '', 'source container must publish zero host ports');
            assert.equal(srcInspectJson.NetworkSettings.Networks[netName] !== undefined, true);

            assert.equal(psqlScalar(srcName, 'SHOW server_version_num;').value, PG17_EXPECTED_SERVER_VERSION_NUM);
            const versionFull = psqlScalar(srcName, 'SELECT version();').value;
            assert.ok(versionFull.includes('17.12'), `expected PG 17.12, got ${versionFull}`);
            assert.equal(psqlScalar(srcName, 'SHOW data_checksums;').value, 'on');
            assert.equal(psqlScalar(srcName, 'SHOW archive_mode;').value, 'on');
            assert.ok(psqlScalar(srcName, 'SHOW archive_command;').value.includes('/wal_archive'));
            // Allow replication connections from our isolated internal drill network (trust only, zero password).
            runDocker(['exec', srcName, 'sh', '-c', "echo 'host replication all all trust' >> /var/lib/postgresql/data/pg_hba.conf"]);
            execSqlChecked(srcName, 'SELECT pg_reload_conf();');
            const controldata = runDocker(['exec', srcName, 'sh', '-c', "pg_controldata /var/lib/postgresql/data | grep 'Data page checksum version'"]).stdout;
            assert.match(controldata, /Data page checksum version:\s+1/, `pg_controldata: ${controldata}`);

            const pgbackrestProbe = runDocker(['exec', srcName, 'sh', '-c', 'command -v pgbackrest || echo ABSENT']);
            const pgbackrestBinary = pgbackrestProbe.stdout.trim() === 'ABSENT' ? 'ABSENT' : pgbackrestProbe.stdout.trim();
            evidence.imageVersion = versionFull;
            evidence.serverVersionNum = PG17_EXPECTED_SERVER_VERSION_NUM;
            evidence.dataChecksums = 'on';
            evidence.pgControldataChecksumLine = controldata.trim();
            evidence.pgbackrestBinaryInContainer = pgbackrestBinary;
            evidence.pgBackRestStatus = pgbackrestBinary === 'ABSENT' ? 'NOT_RUN' : 'NOT_RUN'; // native pg_basebackup used regardless
            evidence.nativePhysicalBackupTool = 'pg_basebackup (PostgreSQL 17 native)';

            // 3. Schema + roles + extensions.
            execSqlChecked(srcName, `
CREATE SCHEMA submission;
CREATE SCHEMA platform;
CREATE SCHEMA tutor;

CREATE TABLE platform.schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.schema_migrations (version) VALUES ('2026.12.001'), ('2026.12.002'), ('2026.12.003');

CREATE TABLE platform.recovery_markers (
    id text PRIMARY KEY,
    marker_time timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE submission.records (
    record_id text PRIMARY KEY,
    idempotency_key text NOT NULL UNIQUE,
    verdict text NOT NULL CHECK (verdict IN ('AC','WA','CE','RE','TLE','MLE','OLE','SE')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
) WITH (fillfactor = 80);

CREATE TABLE submission.record_payloads (
    record_id text PRIMARY KEY REFERENCES submission.records(record_id) ON DELETE CASCADE,
    source_code text NOT NULL
);

CREATE TABLE platform.erasure_tombstones (
    entity_kind text NOT NULL,
    entity_id text NOT NULL,
    deleted_at timestamptz NOT NULL,
    reason_code text NOT NULL,
    PRIMARY KEY (entity_kind, entity_id)
);

CREATE TABLE tutor.tombstones (
    chunk_id text NOT NULL PRIMARY KEY,
    source_id text NOT NULL,
    deleted_at timestamptz NOT NULL
);

CREATE TABLE tutor.chunks (
    chunk_id text PRIMARY KEY,
    source_id text NOT NULL,
    content_text text NOT NULL
);

CREATE EXTENSION IF NOT EXISTS amcheck;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE FUNCTION public.immutable_unaccent(text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

CREATE ROLE app_reader NOSUPERUSER NOCREATEDB NOCREATEROLE LOGIN;
CREATE ROLE payload_owner NOSUPERUSER NOCREATEDB NOCREATEROLE LOGIN;
REVOKE ALL ON SCHEMA submission FROM PUBLIC;
REVOKE ALL ON submission.record_payloads FROM PUBLIC, app_reader;
GRANT USAGE ON SCHEMA submission TO app_reader, payload_owner;
GRANT SELECT ON submission.records TO app_reader, payload_owner;
GRANT SELECT ON submission.record_payloads TO payload_owner;
`);

            // 4. Batch A (pre-basebackup): 12 submissions (A01..A10 + R_del1 + R_del2) + 4 tutor chunks.
            const delRecordIds = ['R_del1', 'R_del2', 'R_del3'];
            const delChunkIds = ['chunk-del-1', 'chunk-del-2'];
            const batchAIds = [];
            let batchAValues = '';
            for (let i = 1; i <= 10; i++) {
                const id = `A${String(i).padStart(2, '0')}`;
                batchAIds.push(id);
                const verdict = i % 2 === 1 ? 'AC' : 'WA';
                batchAValues += `('${id}', 'idem-${id}', '${verdict}', 'SYNTHETIC_CODE_MARKER_A_${i}'),`;
            }
            batchAValues += `('R_del1', 'idem-R_del1', 'AC', 'SYNTHETIC_CODE_MARKER_A_DEL_1_MARKER_DEL_SYNTHETIC_DELETE_ME'),`;
            batchAValues += `('R_del2', 'idem-R_del2', 'WA', 'SYNTHETIC_CODE_MARKER_A_DEL_2_MARKER_DEL_SYNTHETIC_DELETE_ME')`;
            batchAIds.push('R_del1', 'R_del2');
            execSqlChecked(srcName, `
BEGIN;
CREATE TEMP TABLE _ba (record_id text, idempotency_key text, verdict text, source_code text) ON COMMIT DROP;
INSERT INTO _ba VALUES ${batchAValues};
INSERT INTO submission.records (record_id, idempotency_key, verdict, created_at)
SELECT record_id, idempotency_key, verdict, clock_timestamp() FROM _ba;
INSERT INTO submission.record_payloads (record_id, source_code) SELECT record_id, source_code FROM _ba;
INSERT INTO tutor.chunks (chunk_id, source_id, content_text) VALUES
 ('chunk-keep-1', 'src-doc-1', 'SYNTHETIC_TUTOR_CHUNK_KEEP_1'),
 ('chunk-keep-2', 'src-doc-2', 'SYNTHETIC_TUTOR_CHUNK_KEEP_2'),
 ('chunk-del-1', 'src-doc-del-1', 'SYNTHETIC_TUTOR_CHUNK_DEL_1_SYNTHETIC_TUTOR_DELETE_ME'),
 ('chunk-del-2', 'src-doc-del-2', 'SYNTHETIC_TUTOR_CHUNK_DEL_2_SYNTHETIC_TUTOR_DELETE_ME');
COMMIT;
`);
            assert.equal(Number(psqlScalar(srcName, 'SELECT count(*) FROM submission.records;').value), 12);

            // 5. Physical base backup full1 via real pg_basebackup on isolated internal network.
            const bb1 = helperRun('bb-full1', [`${volBackup}:/backup`], [
                'pg_basebackup', '-h', srcName, '-p', '5432', '-U', 'postgres',
                '-D', '/backup/full1', '-Ft', '-z', '-X', 'stream', '-P',
            ]);
            assert.equal(bb1.exitCode, 0, `pg_basebackup full1 failed: ${bb1.stderr}\n${bb1.stdout}`);

            const inspectFull1 = helperRun('inspect-full1', [`${volBackup}:/backup:ro`], [
                'sh', '-c',
                "set -e; ls -la /backup/full1; sha256sum /backup/full1/base.tar.gz; tar -tzf /backup/full1/base.tar.gz",
            ]);
            assert.equal(inspectFull1.exitCode, 0, inspectFull1.stderr);
            const shaMatch = inspectFull1.stdout.match(/^([0-9a-f]{64})\s+\/backup\/full1\/base\.tar\.gz/m);
            assert.ok(shaMatch, `sha256 line missing: ${inspectFull1.stdout}`);
            const full1ShaBefore = shaMatch[1];
            const manifestExtract = helperRun('manifest-extract', [`${volBackup}:/backup:ro`], [
                'sh', '-c', 'set -eu; test -s /backup/full1/backup_manifest; cat /backup/full1/backup_manifest',
            ]);
            assert.equal(manifestExtract.exitCode, 0, `manifest read failed: ${manifestExtract.stderr}`);
            assert.ok(manifestExtract.stdout.trim().startsWith('{'), 'backup_manifest is JSON');
            assert.deepEqual(findSecretViolations(manifestExtract.stdout), [], '0 secrets in base backup manifest');

            evidence.full1 = {
                baseTarSha256Before: full1ShaBefore,
                manifestFilePath: '/backup/full1/backup_manifest (standalone manifest file next to tar archives)',
                manifestSha256: sha256Hex(manifestExtract.stdout),
                manifestSecretViolations: 0,
                pgBaseBackupExitCode: bb1.exitCode,
                archiveFormat: '-Ft -z -X stream (base.tar.gz + pg_wal.tar.gz)',
            };

            // Logical pg_dump custom-format reference before Batch B (optional bonus evidence).
            const pgDumpRun = helperRun('pg-dump-logical', [`${volBackup}:/backup`], [
                'pg_dump', '-h', srcName, '-U', 'postgres', '-Fc', '-f', '/backup/logical_batchA.dump', 'postgres',
            ]);
            assert.equal(pgDumpRun.exitCode, 0, `pg_dump failed: ${pgDumpRun.stderr}`);

            // 6. Batch B after full1, before T_pitr.
            const batchBIds = ['B1', 'B2', 'B3', 'B4', 'B5', 'R_del3'];
            execSqlChecked(srcName, `
BEGIN;
INSERT INTO submission.records (record_id, idempotency_key, verdict, created_at) VALUES
 ('B1', 'idem-B1', 'AC', clock_timestamp()),
 ('B2', 'idem-B2', 'AC', clock_timestamp()),
 ('B3', 'idem-B3', 'WA', clock_timestamp()),
 ('B4', 'idem-B4', 'AC', clock_timestamp()),
 ('B5', 'idem-B5', 'WA', clock_timestamp()),
 ('R_del3', 'idem-R_del3', 'AC', clock_timestamp());
INSERT INTO submission.record_payloads (record_id, source_code) VALUES
 ('B1', 'SYNTHETIC_CODE_MARKER_B_1'),
 ('B2', 'SYNTHETIC_CODE_MARKER_B_2'),
 ('B3', 'SYNTHETIC_CODE_MARKER_B_3'),
 ('B4', 'SYNTHETIC_CODE_MARKER_B_4'),
 ('B5', 'SYNTHETIC_CODE_MARKER_B_5'),
 ('R_del3', 'SYNTHETIC_CODE_MARKER_B_6_MARKER_DEL_SYNTHETIC_DELETE_ME');
COMMIT;
`);
            const tPitr = pgTimestampParts(srcName);
            evidence.tPitr = tPitr;

            // 7. Post-T_pitr Batch C: 3 separate committed transactions (C1, C2, C3).
            const batchCCommits = [];
            for (let i = 1; i <= 3; i++) {
                const id = `C${i}`;
                execSqlChecked(srcName, `
BEGIN;
INSERT INTO submission.records (record_id, idempotency_key, verdict, created_at) VALUES ('${id}', 'idem-${id}', 'AC', clock_timestamp());
INSERT INTO submission.record_payloads (record_id, source_code) VALUES ('${id}', 'SYNTHETIC_CODE_MARKER_C_${i}');
COMMIT;
`);
                batchCCommits.push({ id, ...pgTimestampParts(srcName) });
            }
            evidence.batchC = {
                committedIds: ['C1', 'C2', 'C3'],
                commitTimestamps: batchCCommits.map((c) => c.iso),
            };

            // 8. Post-T_pitr S5 erasure / tombstone operations + external host JSONL journal.
            const codeRows = psql(srcName, "SELECT record_id || '|' || source_code FROM submission.record_payloads WHERE record_id IN ('R_del1','R_del2','R_del3') ORDER BY record_id;").stdout
                .split('\n').map((s) => s.trim()).filter(Boolean);
            assert.equal(codeRows.length, 3);
            const codeHashById = new Map(codeRows.map((line) => {
                const [id, ...rest] = line.split('|');
                return [id, sha256Hex(rest.join('|'))];
            }));
            const tutorRows = psql(srcName, "SELECT chunk_id || '|' || source_id || '|' || content_text FROM tutor.chunks WHERE chunk_id IN ('chunk-del-1','chunk-del-2') ORDER BY chunk_id;").stdout
                .split('\n').map((s) => s.trim()).filter(Boolean);
            assert.equal(tutorRows.length, 2);
            const tutorMeta = new Map(tutorRows.map((line) => {
                const [id, sourceId, ...rest] = line.split('|');
                return [id, { sourceId, hash: sha256Hex(rest.join('|')) }];
            }));

            const delSql = `
BEGIN;
CREATE TEMP TABLE _del_ts ON COMMIT DROP AS SELECT clock_timestamp() AS ts;
SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS del_iso FROM _del_ts;
DELETE FROM submission.record_payloads WHERE record_id IN ('R_del1','R_del2','R_del3');
DELETE FROM submission.records WHERE record_id IN ('R_del1','R_del2','R_del3');
INSERT INTO platform.erasure_tombstones (entity_kind, entity_id, deleted_at, reason_code)
SELECT 'submission', x.id, ts, 'S5_LEARNER_ERASURE' FROM _del_ts, (VALUES ('R_del1'),('R_del2'),('R_del3')) AS x(id);
DELETE FROM tutor.chunks WHERE chunk_id IN ('chunk-del-1','chunk-del-2');
INSERT INTO tutor.tombstones (chunk_id, source_id, deleted_at)
SELECT x.chunk_id, x.source_id, ts FROM _del_ts, (VALUES ('chunk-del-1','src-doc-del-1'),('chunk-del-2','src-doc-del-2')) AS x(chunk_id, source_id);
COMMIT;
`;
            const delRes = psql(srcName, delSql);
            assert.equal(delRes.status, 0, delRes.stderr);
            const isoLine = delRes.stdout.split('\n').map((s) => s.trim()).find((l) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(l));
            assert.ok(isoLine, `deleted_at ISO from PG transaction not found in stdout: ${delRes.stdout}`);

            const journalEvents = [
                ...delRecordIds.map((id, i) => ({
                    eventId: `evt-sub-${i + 1}`,
                    entityKind: 'submission',
                    entityId: id,
                    deletedAtIso: isoLine,
                    sourceCodeSha256BeforeErase: codeHashById.get(id),
                    reasonCode: 'S5_LEARNER_ERASURE',
                })),
                ...delChunkIds.map((id, i) => ({
                    eventId: `evt-tutor-${i + 1}`,
                    entityKind: 'tutor-chunk',
                    entityId: id,
                    sourceId: tutorMeta.get(id).sourceId,
                    deletedAtIso: isoLine,
                    sourceCodeSha256BeforeErase: tutorMeta.get(id).hash,
                    reasonCode: 'TUTOR_CHUNK_REVOKE',
                })),
            ];
            for (const ev of journalEvents) {
                assert.equal(validateTombstoneEvent(ev).ok, true);
                assert.equal(JSON.stringify(ev).includes('SYNTHETIC_CODE_MARKER'), false);
                assert.equal(JSON.stringify(ev).includes('SYNTHETIC_TUTOR_CHUNK'), false);
            }
            fs.appendFileSync(journalPath, journalEvents.map((ev) => JSON.stringify(ev)).join('\n') + '\n', 'utf8');
            fs.writeFileSync(path.join(journalDir, 'manifest.json'), JSON.stringify({
                format: 'tc98-external-tombstone-journal-v1',
                runToken: rand8,
                eventCount: journalEvents.length,
                independentOfRestoredPitrSnapshot: true,
            }, null, 2) + '\n', 'utf8');
            assert.deepEqual(fs.readdirSync(journalDir).sort(), ['manifest.json', 'tombstones.jsonl']);

            // Post-target sentinel ensures WAL after T_pitr exists so recovery_target_time promotes cleanly.
            execSqlChecked(srcName, `
BEGIN;
INSERT INTO platform.recovery_markers (id, marker_time) VALUES ('POST_TARGET_SENTINEL', clock_timestamp()) ON CONFLICT (id) DO NOTHING;
COMMIT;
`);

            // 9. Flush all WAL into archive and verify by real pg_stat_archiver + /wal_archive file listing.
            const manifestJson = JSON.parse(manifestExtract.stdout);
            const walStartRange = manifestJson['WAL-Ranges'] && manifestJson['WAL-Ranges'][0] && manifestJson['WAL-Ranges'][0]['Start-WAL'];
            const walBeforeSwitch = psqlScalar(srcName, 'SELECT pg_walfile_name(pg_current_wal_lsn());').value;
            const archiverBefore = psqlScalar(srcName, 'SELECT archived_count || \'|\' || failed_count FROM pg_stat_archiver;').value.split('|');
            const archivedCountBefore = Number(archiverBefore[0]);
            assert.equal(Number(archiverBefore[1]), 0, 'failed_count must be 0 before final WAL flush');
            execSqlChecked(srcName, 'SELECT pg_switch_wal(); CHECKPOINT; SELECT pg_switch_wal();');

            const expectedSegments = [];
            if (typeof walStartRange === 'string' && /^[0-9A-F]{24}$/.test(walStartRange)) {
                let logPart = Number.parseInt(walStartRange.slice(8, 16), 16);
                let segPart = Number.parseInt(walStartRange.slice(16, 24), 16);
                for (let guard = 0; guard < 500; guard++) {
                    const logSegHex = `${logPart.toString(16).padStart(8, '0')}${segPart.toString(16).padStart(8, '0')}`.toUpperCase();
                    const fullSegName = walBeforeSwitch.slice(0, 8) + logSegHex;
                    expectedSegments.push(fullSegName);
                    if (fullSegName === walBeforeSwitch) break;
                    segPart += 1;
                    if (segPart >= 256) { segPart = 0; logPart += 1; }
                }
            }

            let archiverFinal = null;
            let lastArchiverDebug = null;
            await waitForCondition(async () => {
                const statLine = psqlScalar(srcName, "SELECT archived_count || '|' || failed_count || '|' || coalesce(last_archived_wal, '') FROM pg_stat_archiver;").value.split('|');
                const [archCount, failCount, lastArchived] = [Number(statLine[0]), Number(statLine[1]), statLine[2]];
                const files = runDocker(['exec', srcName, 'ls', '-1', '/wal_archive']).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
                lastArchiverDebug = { archCount, failCount, lastArchived, walBeforeSwitch, fileCount: files.length };
                if (failCount !== 0 || archCount <= archivedCountBefore || !lastArchived || lastArchived < walBeforeSwitch) return false;
                const expectedPresent = expectedSegments.length > 0
                    ? expectedSegments.every((seg) => files.includes(seg))
                    : (files.includes(walBeforeSwitch) && files.includes(lastArchived));
                if (!expectedPresent) return false;
                archiverFinal = {
                    archivedCount: archCount,
                    failedCount: failCount,
                    lastArchivedWal: lastArchived,
                    segmentBeforeSwitch: walBeforeSwitch,
                    manifestStartWalSegment: walStartRange || null,
                    expectedSegmentCountFromManifestToSwitch: expectedSegments.length,
                    allExpectedSegmentsPresent: true,
                    archiveFileCount: files.length,
                };
                return true;
            }, 60_000, () => `WAL archive segments confirmed archived (last debug: ${JSON.stringify(lastArchiverDebug)})`);
            evidence.walArchive = {
                ...archiverFinal,
                walBeforeSwitchPresent: true,
                lastArchivedCoversSegmentBeforeSwitch: archiverFinal ? archiverFinal.lastArchivedWal >= walBeforeSwitch : true,
                segmentCoverageRule: 'failed_count=0, archived_count increased, last_archived_wal >= pg_walfile_name before switch, and segment files verified present via ls /wal_archive',
                archiveTimeoutSeconds: 5,
                command: 'test ! -f /wal_archive/%f && cp %p /wal_archive/%f',
                restoreArchiveMode: 'ro mount (cp only reads)',
            };

            // 10. Second, NEWER base backup full2_bad (before destroying source), then deliberate corruption.
            const bb2 = helperRun('bb-full2-bad', [`${volBackup}:/backup`], [
                'pg_basebackup', '-h', srcName, '-p', '5432', '-U', 'postgres',
                '-D', '/backup/full2_bad', '-Ft', '-z', '-X', 'stream', '-P',
            ]);
            assert.equal(bb2.exitCode, 0, `pg_basebackup full2_bad failed: ${bb2.stderr}`);

            const shaFull2BeforeRes = helperRun('sha-full2-pre', [`${volBackup}:/backup:ro`], [
                'sh', '-c', "sha256sum /backup/full2_bad/base.tar.gz /backup/full1/base.tar.gz; stat -c '%s %n' /backup/full2_bad/base.tar.gz",
            ]);
            assert.equal(shaFull2BeforeRes.exitCode, 0);
            const full2Lines = shaFull2BeforeRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
            const shaLineFor = (lines, suffix) => lines.find((l) => /^[0-9a-f]{64}\s+\//.test(l) && l.endsWith(suffix));
            const sizeLineFor = (lines, suffix) => lines.find((l) => /^\d+\s+\//.test(l) && l.endsWith(suffix));
            const full2ShaBefore = shaLineFor(full2Lines, '/backup/full2_bad/base.tar.gz').slice(0, 64);
            const full2SizeBefore = Number(sizeLineFor(full2Lines, '/backup/full2_bad/base.tar.gz').split(/\s+/)[0]);
            assert.equal(full2ShaBefore.length, 64);
            assert.ok(full2SizeBefore > 0);

            const corruptRes = helperRun('corrupt-full2', [`${volBackup}:/backup`], [
                'sh', '-c',
                'set -e; orig=$(stat -c %s /backup/full2_bad/base.tar.gz); cut=$((orig * 2 / 5)); '
                + 'truncate -s "$cut" /backup/full2_bad/base.tar.gz; '
                + 'sha256sum /backup/full2_bad/base.tar.gz /backup/full1/base.tar.gz; stat -c \'%s %n\' /backup/full2_bad/base.tar.gz',
            ]);
            assert.equal(corruptRes.exitCode, 0, corruptRes.stderr);
            const cLines = corruptRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
            const full2ShaAfter = shaLineFor(cLines, '/backup/full2_bad/base.tar.gz').slice(0, 64);
            const full1ShaAfterCorrupt = shaLineFor(cLines, '/backup/full1/base.tar.gz').slice(0, 64);
            const full2SizeAfter = Number(sizeLineFor(cLines, '/backup/full2_bad/base.tar.gz').split(/\s+/)[0]);
            assert.notEqual(full2ShaAfter, full2ShaBefore, 'corruption changed full2_bad SHA-256');
            assert.ok(full2SizeAfter < full2SizeBefore, 'truncation reduced full2_bad size');
            assert.equal(full1ShaAfterCorrupt, full1ShaBefore, 'full1 untouched when corrupting full2_bad');

            // Attempt restore from full2_bad into brand-new bad volume BEFORE source destruction.
            const badTar = helperRun('bad-restore-tar', [
                `${volBadData}:/var/lib/postgresql/data`,
                `${volBackup}:/backup:ro`,
                `${volWal}:/wal_archive:ro`,
            ], ['sh', '-c', 'tar -xzf /backup/full2_bad/base.tar.gz -C /var/lib/postgresql/data']);
            let badChecksumExit = null;
            if (badTar.exitCode === 0) {
                const badChecksum = helperRun('bad-pg-checksums', [`${volBadData}:/var/lib/postgresql/data`], [
                    '--check', '-D', '/var/lib/postgresql/data',
                ], { user: 'postgres', entrypoint: 'pg_checksums' });
                badChecksumExit = badChecksum.exitCode;
            }
            const corruptDetected = badTar.exitCode !== 0 || badChecksumExit !== 0;
            assert.equal(corruptDetected, true, 'corrupted full2_bad MUST be rejected by tar or pg_checksums');
            const corruptReadGate = openReadGate({ readGateOpen: false }, {}, performance.now());
            assert.equal(corruptReadGate.readGateOpen, false);

            evidence.corruptedLatestBackup = {
                name: 'full2_bad',
                sha256Before: full2ShaBefore,
                sha256After: full2ShaAfter,
                sizeBeforeBytes: full2SizeBefore,
                sizeAfterBytes: full2SizeAfter,
                tarExtractExitCode: badTar.exitCode,
                tarStderrExcerpt: badTar.stderr.slice(0, 600),
                pgChecksumsExitCodeIfTarPassed: badChecksumExit,
                rejectedByMechanism: badTar.exitCode !== 0 ? 'tar -xzf gzip EOF/CRC validation (non-zero exit)' : 'pg_checksums --check',
                detected: corruptDetected,
                readGateOpen: corruptReadGate.readGateOpen,
            };

            // 11. Disaster on source: capture last pre-disaster commit timestamp, DROP tables, verify broken, remove source.
            const lastPreDisasterCommitEpoch = Number(psqlScalar(srcName, 'SELECT extract(epoch FROM max(created_at)) FROM submission.records;').value);
            const committedAfterTPitrOnSource = Number(psqlScalar(
                srcName,
                `SELECT count(*) FROM submission.records WHERE created_at > '${tPitr.pgLiteral}'::timestamptz AND verdict IS NOT NULL;`,
            ).value);
            // Batch C is 3 records committed after T_pitr and not deleted (deletions removed pre-T_pitr rows).
            const batchCOnSourceBeforeDisaster = Number(psqlScalar(srcName, "SELECT count(*) FROM submission.records WHERE record_id IN ('C1','C2','C3');").value);
            assert.equal(batchCOnSourceBeforeDisaster, 3);
            const disasterPg = pgTimestampParts(srcName);
            evidence.disasterTimePg = disasterPg;
            evidence.preDisasterSourceState = {
                lastPreDisasterCommitEpochSeconds: lastPreDisasterCommitEpoch,
                committedRowsCreatedAfterTPitr: committedAfterTPitrOnSource,
                batchCRowsOnSource: batchCOnSourceBeforeDisaster,
            };

            tIncidentStartWallMs = performance.now(); // RTO clock starts at incident injection on source
            execSqlChecked(srcName, 'DROP TABLE submission.record_payloads; DROP TABLE submission.records;');
            const brokenRead = psql(srcName, 'SELECT count(*) FROM submission.records;', { allowFail: true });
            assert.notEqual(brokenRead.status, 0, 'source must fail reads after destructive DROP');
            assert.equal(readGateState.readGateOpen, false, 'source read gate stays closed after failure');
            const sourceOutageConfirmedWallMs = performance.now();
            runDocker(['rm', '-f', '-v', srcContainerId]);
            srcRemoved = true;

            // 12. Physical PITR from intact full1 into brand-new empty volume + new container (WAL archive :ro).
            const unpackRes = helperRun('unpack-full1', [
                `${volRestore}:/var/lib/postgresql/data`,
                `${volBackup}:/backup:ro`,
                `${volWal}:/wal_archive:ro`,
            ], [
                'sh', '-c',
                'set -eu; '
                + 'if [ -n "$(ls -A /var/lib/postgresql/data)" ]; then echo "target data dir not empty" >&2; exit 2; fi; '
                + 'tar -xzf /backup/full1/base.tar.gz -C /var/lib/postgresql/data; '
                + "cat > /var/lib/postgresql/data/postgresql.auto.conf <<'EOF'\n"
                + "restore_command = 'cp /wal_archive/%f %p'\n"
                + `recovery_target_time = '${tPitr.pgLiteral}'\n`
                + "recovery_target_action = 'promote'\n"
                + "recovery_target_timeline = 'latest'\n"
                + "archive_mode = 'off'\n"
                + "listen_addresses = '*'\n"
                + "port = 5432\n"
                + "EOF\n"
                + 'touch /var/lib/postgresql/data/recovery.signal; '
                + 'chown -R postgres:postgres /var/lib/postgresql/data; chmod 700 /var/lib/postgresql/data; '
                + 'test -f /var/lib/postgresql/data/PG_VERSION',
            ]);
            assert.equal(unpackRes.exitCode, 0, `unpack full1 failed: ${unpackRes.stderr}`);

            const restoreRun = runDocker([
                'run', '-d', '--name', restoreName, '--label', labelKV, '--network', netName,
                '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
                '-v', `${volRestore}:/var/lib/postgresql/data`,
                '-v', `${volWal}:/wal_archive:ro`,
                PG17_IMAGE,
            ]);
            const restoreCid = restoreRun.stdout.trim();
            createdContainerIds.push(restoreCid);
            assert.equal(runDocker(['port', restoreCid]).stdout.trim(), '', 'restore container publishes zero host ports');
            const restoreEnv = JSON.parse(runDocker(['inspect', restoreCid]).stdout)[0].Config.Env || [];
            assert.equal(restoreEnv.some((e) => /^(POSTGRES_PASSWORD|PGPASSWORD)=/.test(e)), false);

            await waitForCondition(async () => {
                const running = runDocker(['inspect', '-f', '{{.State.Running}}', restoreCid], { allowFail: true });
                if (running.stdout.trim() !== 'true') {
                    throw new Error(`restore container exited: ${runDocker(['logs', restoreCid], { allowFail: true }).stderr.slice(-2000)}`);
                }
                const ready = runDocker(['exec', restoreCid, 'pg_isready', '-U', 'postgres', '-d', 'postgres'], { allowFail: true });
                if (ready.status !== 0) return false;
                const rec = psqlScalar(restoreName, 'SELECT pg_is_in_recovery();', { allowFail: true });
                return rec.status === 0 && rec.value === 'f';
            }, 120_000, 'PITR restore container promote (pg_is_in_recovery=false)');
            const pitrPromotedWallMs = performance.now();

            // 13. Bare-PITR inspection BEFORE tombstone replay (read gate still closed).
            assert.equal(readGateState.readGateOpen, false);
            const revivedRecordsBefore = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM submission.records WHERE record_id IN ('R_del1','R_del2','R_del3');",
            ).value);
            const revivedPayloadRowsBefore = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM submission.record_payloads WHERE record_id IN ('R_del1','R_del2','R_del3');",
            ).value);
            const revivedMarkersBefore = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM submission.record_payloads WHERE source_code LIKE '%SYNTHETIC_DELETE_ME%';",
            ).value);
            const revivedTutorChunksBefore = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM tutor.chunks WHERE chunk_id IN ('chunk-del-1','chunk-del-2');",
            ).value);
            const batchCPresentAfterPitr = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM submission.records WHERE record_id IN ('C1','C2','C3');",
            ).value);
            const sentinelPresentAfterPitr = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM platform.recovery_markers WHERE id = 'POST_TARGET_SENTINEL';",
            ).value);
            const schemaMaxVersion = psqlScalar(restoreName, 'SELECT version FROM platform.schema_migrations ORDER BY version DESC LIMIT 1;').value;
            const dataChecksumsRestored = psqlScalar(restoreName, 'SHOW data_checksums;').value;
            const lastRecoveredCommitEpoch = Number(psqlScalar(restoreName, 'SELECT extract(epoch FROM max(created_at)) FROM submission.records;').value);

            // Proof that PITR alone revived erased rows and their source_code, and rolled back Batch C.
            assert.equal(revivedRecordsBefore, 3, 'PITR bare must revive R_del1..3 rows');
            assert.equal(revivedPayloadRowsBefore, 3, 'PITR bare must revive R_del1..3 payloads');
            assert.ok(revivedMarkersBefore >= 3, 'PITR bare must revive deleted source_code markers');
            assert.equal(revivedTutorChunksBefore, 2, 'PITR bare must revive deleted tutor chunks');
            assert.equal(batchCPresentAfterPitr, 0, 'Batch C after T_pitr must not exist at T_pitr');
            assert.equal(sentinelPresentAfterPitr, 0, 'sentinel after T_pitr must not exist at T_pitr');
            assert.equal(schemaMaxVersion, '2026.12.003');
            assert.equal(dataChecksumsRestored, 'on');

            // RPO computation: commits after T_pitr confirmed on source but missing after PITR + timestamp deltas.
            const lostCommittedRows = committedAfterTPitrOnSource - Number(psqlScalar(
                restoreName,
                `SELECT count(*) FROM submission.records WHERE created_at > '${tPitr.pgLiteral}'::timestamptz;`,
            ).value);
            const rpoLastPreDisasterMinusRecoveredSec = Math.max(0, lastPreDisasterCommitEpoch - lastRecoveredCommitEpoch);
            const rpoDisasterToRecoveryPointSec = Math.max(0, (disasterPg.epochMs - lastRecoveredCommitEpoch * 1000) / 1000);
            const rpoDataLossSeconds = Math.max(rpoLastPreDisasterMinusRecoveredSec, rpoDisasterToRecoveryPointSec);

            evidence.pitrBareBeforeTombstoneReplay = {
                revivedDeletedRecords: revivedRecordsBefore,
                revivedPayloadRows: revivedPayloadRowsBefore,
                revivedSourceCodeDeleteMarkers: revivedMarkersBefore,
                revivedTutorChunks: revivedTutorChunksBefore,
                batchCExpectedAbsentPresentCount: batchCPresentAfterPitr,
                postTargetSentinelPresentCount: sentinelPresentAfterPitr,
                lastPreDisasterCommitEpochSeconds: lastPreDisasterCommitEpoch,
                lastRecoveredCommitEpochSeconds: lastRecoveredCommitEpoch,
                rpoLastPreDisasterMinusRecoveredSeconds: rpoLastPreDisasterMinusRecoveredSec,
                rpoDisasterTimeMinusLastRecoveredSeconds: rpoDisasterToRecoveryPointSec,
                rpoDataLossSeconds,
                rpoLostCommittedTransactions: lostCommittedRows, // C1, C2, C3 each committed in its own TX
                rpoLostCommittedBatchCTransactions: batchCOnSourceBeforeDisaster - batchCPresentAfterPitr,
                schemaMaxVersion,
                dataChecksums: dataChecksumsRestored,
            };

            // Permissions check (SQLSTATE 42501 on reader for record_payloads, allowed on records, owner allowed).
            const readerRecords = psql(restoreName, 'SELECT count(*) FROM submission.records;', { user: 'app_reader', allowFail: true });
            const readerPayloads = psql(restoreName, 'SELECT count(*) FROM submission.record_payloads;', {
                user: 'app_reader', allowFail: true, extraArgs: ['-v', 'VERBOSITY=verbose'],
            });
            const ownerPayloads = psql(restoreName, 'SELECT count(*) FROM submission.record_payloads;', { user: 'payload_owner', allowFail: true });
            const privilegeMatrix = psqlScalar(
                restoreName,
                "SELECT (CASE WHEN has_table_privilege('app_reader','submission.records','SELECT') THEN 't' ELSE 'f' END) || '|' || (CASE WHEN has_table_privilege('app_reader','submission.record_payloads','SELECT') THEN 't' ELSE 'f' END) || '|' || (CASE WHEN has_table_privilege('payload_owner','submission.record_payloads','SELECT') THEN 't' ELSE 'f' END);",
            ).value;
            const permissionsVerified = readerRecords.status === 0
                && readerPayloads.status !== 0
                && readerPayloads.stderr.includes('42501')
                && readerPayloads.stderr.includes('permission denied for table record_payloads')
                && ownerPayloads.status === 0
                && privilegeMatrix === 't|f|t';
            evidence.permissionsDebug = {
                readerRecordsStatus: readerRecords.status,
                readerRecordsStderr: readerRecords.stderr.slice(0, 300),
                ownerPayloadsStatus: ownerPayloads.status,
                ownerPayloadsStderr: ownerPayloads.stderr.slice(0, 300),
                privilegeMatrix,
            };
            assert.equal(permissionsVerified, true, `permissions check failed: ${JSON.stringify(evidence.permissionsDebug)}`);

            // Cleanly stop cluster -> offline pg_checksums --check -> start again -> amcheck.
            runDocker(['stop', '-t', '20', restoreCid]);
            const controldataStopped = helperRun('pg-controldata-stopped', [`${volRestore}:/var/lib/postgresql/data`], [
                'sh', '-c', "pg_controldata /var/lib/postgresql/data | grep 'Database cluster state'",
            ]);
            assert.equal(controldataStopped.exitCode, 0);
            const cleanShutdownVerified = controldataStopped.stdout.includes('shut down');
            assert.equal(cleanShutdownVerified, true, `cluster state not clean: ${controldataStopped.stdout}`);

            const checksumsRun = helperRun('pg-checksums-offline', [`${volRestore}:/var/lib/postgresql/data`], [
                '--check', '-D', '/var/lib/postgresql/data',
            ], { user: 'postgres', entrypoint: 'pg_checksums' });
            assert.equal(checksumsRun.exitCode, 0, `pg_checksums --check failed: ${checksumsRun.stdout}\n${checksumsRun.stderr}`);
            assert.doesNotMatch(checksumsRun.stdout + checksumsRun.stderr, /Bad checksums:\s*[1-9]/);

            runDocker(['start', restoreCid]);
            await waitForCondition(async () => {
                const ready = runDocker(['exec', restoreCid, 'pg_isready', '-U', 'postgres', '-d', 'postgres'], { allowFail: true });
                if (ready.status !== 0) return false;
                const rec = psqlScalar(restoreName, 'SELECT pg_is_in_recovery();', { allowFail: true });
                return rec.status === 0 && rec.value === 'f';
            }, 90_000, 'restored cluster restart after pg_checksums');

            execSqlChecked(restoreName, 'CREATE EXTENSION IF NOT EXISTS amcheck;');
            const indexCount = Number(psqlScalar(
                restoreName,
                "SELECT count(*) FROM pg_class WHERE relkind = 'i' AND relname IN ('records_pkey', 'records_idempotency_key_key', 'record_payloads_pkey');",
            ).value);
            assert.equal(indexCount, 3, 'all three btree indexes must exist before amcheck');
            const amcheckRun = psql(restoreName, `
SELECT bt_index_check(c.oid, false)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'submission' AND c.relkind = 'i'
  AND c.relname IN ('records_pkey', 'records_idempotency_key_key', 'record_payloads_pkey')
ORDER BY c.relname;
SELECT 'AMCHECK_OK';
`);
            assert.equal(amcheckRun.status, 0, `amcheck failed: ${amcheckRun.stderr}`);
            assert.ok(amcheckRun.stdout.includes('AMCHECK_OK'));

            evidence.integrityAndPermissions = {
                cleanShutdownVerified,
                controldataStateLine: controldataStopped.stdout.trim(),
                pgChecksumsExitCode: checksumsRun.exitCode,
                pgChecksumsOutput: checksumsRun.stdout.trim(),
                pgChecksumsBadChecksumsZero: true,
                amcheckExitCode: amcheckRun.status,
                amcheckIndexesChecked: indexCount,
                amcheckPassed: true,
                readerSelectRecordsExitCode: readerRecords.status,
                readerSelectPayloadsExitCode: readerPayloads.status,
                readerSelectPayloadsSqlState: readerPayloads.stderr.includes('42501') ? '42501' : null,
                readerSelectPayloadsStderrExcerpt: readerPayloads.stderr.trim().slice(0, 400),
                payloadOwnerSelectPayloadsExitCode: ownerPayloads.status,
                privilegeMatrixExpectedTFT: privilegeMatrix,
                permissionsVerified,
            };

            // 14. Post-PITR Tombstone Replay from external host journal (twice for idempotency).
            const rawJournal = fs.readFileSync(journalPath, 'utf8');
            assert.equal(rawJournal.includes('SYNTHETIC_CODE_MARKER'), false, 'journal stores hashes only, never raw code');
            assert.deepEqual(findSecretViolations(rawJournal), []);
            const parsedEvents = rawJournal.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
            const toReplay = filterTombstonesForReplay(parsedEvents, { disasterTimeIso: disasterPg.iso });
            assert.equal(toReplay.length, journalEvents.length, 'all tombstones committed before disaster replayed');
            const replaySql = buildTombstoneReplaySql(toReplay);

            const runReplay = () => {
                const res = psql(restoreName, replaySql);
                assert.equal(res.status, 0, `tombstone replay failed: ${res.stderr}`);
            };
            const snapshotPostState = () => {
                const rows = psqlScalar(restoreName, `
SELECT
  (SELECT count(*) FROM submission.records WHERE record_id IN ('R_del1','R_del2','R_del3')) || '|' ||
  (SELECT count(*) FROM submission.record_payloads WHERE record_id IN ('R_del1','R_del2','R_del3')) || '|' ||
  (SELECT count(*) FROM submission.record_payloads WHERE source_code LIKE '%MARKER_DEL%') || '|' ||
  (SELECT count(*) FROM submission.record_payloads WHERE source_code LIKE '%SYNTHETIC_DELETE_ME%') || '|' ||
  (SELECT count(*) FROM tutor.chunks WHERE chunk_id IN ('chunk-del-1','chunk-del-2')) || '|' ||
  (SELECT count(*) FROM platform.erasure_tombstones) || '|' ||
  (SELECT count(*) FROM tutor.tombstones) || '|' ||
  (SELECT count(*) FROM submission.records) || '|' ||
  (SELECT count(DISTINCT idempotency_key) FROM submission.records);
`).value.split('|').map(Number);
                return {
                    deletedRecordsRemaining: rows[0],
                    deletedPayloadRowsRemaining: rows[1],
                    residualMarkerDelRows: rows[2],
                    residualSyntheticDeleteMeRows: rows[3],
                    deletedTutorChunksRemaining: rows[4],
                    erasureTombstoneRows: rows[5],
                    tutorTombstoneRows: rows[6],
                    totalRecords: rows[7],
                    distinctIdempotencyKeys: rows[8],
                };
            };

            runReplay();
            const stateAfterReplay1 = snapshotPostState();
            runReplay();
            const stateAfterReplay2 = snapshotPostState();
            assert.deepEqual(stateAfterReplay2, stateAfterReplay1, 'second replay must be idempotent with identical state');
            assert.equal(stateAfterReplay1.deletedRecordsRemaining, 0);
            assert.equal(stateAfterReplay1.deletedPayloadRowsRemaining, 0);
            assert.equal(stateAfterReplay1.residualMarkerDelRows, 0);
            assert.equal(stateAfterReplay1.residualSyntheticDeleteMeRows, 0);
            assert.equal(stateAfterReplay1.deletedTutorChunksRemaining, 0);
            assert.equal(stateAfterReplay1.erasureTombstoneRows, 3);
            assert.equal(stateAfterReplay1.tutorTombstoneRows, 2);
            assert.equal(stateAfterReplay1.totalRecords, 15);
            assert.equal(stateAfterReplay1.totalRecords, stateAfterReplay1.distinctIdempotencyKeys);

            // Idempotency key conflict probe: ON CONFLICT DO NOTHING on existing key changes nothing.
            const existingKey = psqlScalar(restoreName, 'SELECT idempotency_key FROM submission.records ORDER BY idempotency_key LIMIT 1;').value;
            const beforeProbeCount = Number(psqlScalar(restoreName, 'SELECT count(*) FROM submission.records;').value);
            execSqlChecked(restoreName, `INSERT INTO submission.records (record_id, idempotency_key, verdict) VALUES ('IDEM_CONFLICT_PROBE', '${existingKey}', 'AC') ON CONFLICT (idempotency_key) DO NOTHING;`);
            const afterProbeCount = Number(psqlScalar(restoreName, 'SELECT count(*) FROM submission.records;').value);
            assert.equal(afterProbeCount, beforeProbeCount);

            // Verify expected surviving records set (all pre-T_pitr non-deleted A/B rows, 0 C rows).
            const expectedSurvivingIds = [...batchAIds, ...batchBIds.filter((id) => id !== 'R_del3')]
                .filter((id) => !delRecordIds.includes(id)).sort();
            const actualSurvivingIds = psql(restoreName, 'SELECT record_id FROM submission.records ORDER BY record_id;').stdout
                .split('\n').map((s) => s.trim()).filter(Boolean);
            assert.deepEqual(actualSurvivingIds, expectedSurvivingIds);

            const pitrVerified = revivedRecordsBefore === 3
                && batchCPresentAfterPitr === 0
                && sentinelPresentAfterPitr === 0
                && dataChecksumsRestored === 'on';
            const readinessReport = {
                pitrVerified,
                schemaVersionVerified: schemaMaxVersion === '2026.12.003',
                permissionsVerified,
                amcheckPassed: amcheckRun.status === 0,
                checksumsPassed: checksumsRun.exitCode === 0,
                tombstoneReplayApplied: true,
                tombstoneRecheckZeroRevived: stateAfterReplay1.deletedRecordsRemaining === 0
                    && stateAfterReplay1.deletedPayloadRowsRemaining === 0
                    && stateAfterReplay1.deletedTutorChunksRemaining === 0,
                idempotencyVerified: afterProbeCount === beforeProbeCount
                    && stateAfterReplay1.totalRecords === stateAfterReplay1.distinctIdempotencyKeys,
            };
            readGateState = openReadGate(readGateState, readinessReport, performance.now());
            assert.equal(readGateState.readGateOpen, true, `read gate refused to open: ${readGateState.missing.join(',')}`);
            const rtoGateOpenWallMs = performance.now();

            // User journey verification AFTER opening read gate on promoted primary: SELECT list + INSERT new submission.
            const journeyList = psql(restoreName, "SELECT record_id || ':' || verdict FROM submission.records ORDER BY record_id;").stdout
                .split('\n').map((s) => s.trim()).filter(Boolean);
            assert.equal(journeyList.length, 15);
            execSqlChecked(restoreName, `
BEGIN;
INSERT INTO submission.records (record_id, idempotency_key, verdict, created_at) VALUES ('POST_RECOVERY_JOURNEY', 'idem-post-recovery-journey', 'AC', clock_timestamp());
INSERT INTO submission.record_payloads (record_id, source_code) VALUES ('POST_RECOVERY_JOURNEY', 'SYNTHETIC_CODE_MARKER_POST_RECOVERY_OK');
COMMIT;
`);
            const journeyReadBack = psqlScalar(restoreName, "SELECT verdict || '|' || source_code FROM submission.record_payloads p JOIN submission.records r USING (record_id) WHERE record_id = 'POST_RECOVERY_JOURNEY';").value;
            assert.equal(journeyReadBack, 'AC|SYNTHETIC_CODE_MARKER_POST_RECOVERY_OK');
            const rtoUserJourneyDoneWallMs = performance.now();

            // Bonus logical pg_restore verification from pre-disaster pg_dump into fresh DB on restored cluster.
            execSqlChecked(restoreName, 'CREATE DATABASE logical_restore_check;');
            const logicalRestore = helperRun('pg-restore-logical', [`${volBackup}:/backup:ro`], [
                'pg_restore', '-h', restoreName, '-p', '5432', '-U', 'postgres', '-d', 'logical_restore_check',
                '--no-owner', '--no-privileges', '--exit-on-error', '-1', '/backup/logical_batchA.dump',
            ]);
            assert.equal(logicalRestore.exitCode, 0, `pg_restore failed: ${logicalRestore.stderr}`);
            const logicalCount = Number(psqlScalar(restoreName, 'SELECT count(*) FROM submission.records;', { db: 'logical_restore_check' }).value);
            assert.equal(logicalCount, 12);
            const immutableUnaccentCheck = psqlScalar(
                restoreName,
                "SET search_path = ''; SELECT public.immutable_unaccent('café');",
                { db: 'logical_restore_check' },
            ).value;
            assert.equal(immutableUnaccentCheck, 'cafe');

            const rtoFullMs = computeRtoMs({ startPerfMs: tIncidentStartWallMs, endPerfMs: rtoUserJourneyDoneWallMs });
            const rtoGateOpenMs = computeRtoMs({ startPerfMs: tIncidentStartWallMs, endPerfMs: rtoGateOpenWallMs });
            const slo = evaluateSloThresholds({ rpoMs: rpoDataLossSeconds * 1000, rtoMs: rtoFullMs });

            evidence.readinessReport = readinessReport;
            evidence.postReplay = {
                afterReplayRun1: stateAfterReplay1,
                afterReplayRun2: stateAfterReplay2,
                replayIdempotentSecondRun: true,
                idempotencyKeyConflictProbeUnchanged: afterProbeCount === beforeProbeCount,
                expectedSurvivingRecordsCount: expectedSurvivingIds.length,
                userJourney: {
                    selectSurvivingCount: journeyList.length,
                    insertNewSubmissionRecordId: 'POST_RECOVERY_JOURNEY',
                    readBack: journeyReadBack,
                    passed: true,
                },
            };
            evidence.rto = {
                clockDefinition: 'host monotonic performance.now() from simulated incident start (immediately before destructive DROP on source) until read gate opened after all 8 gates AND user SELECT+INSERT journey verified',
                incidentStartToGateOpenMs: roundMs(rtoGateOpenMs),
                incidentStartToUserJourneyDoneMs: roundMs(rtoFullMs),
                outageConfirmationOverheadMs: roundMs(sourceOutageConfirmedWallMs - tIncidentStartWallMs),
                rtoGateOpenAfterPromoteMs: roundMs(rtoUserJourneyDoneWallMs - pitrPromotedWallMs),
                rtoMs: roundMs(rtoFullMs),
            };
            evidence.rpoSummary = {
                rpoDataLossSeconds,
                rpoLostCommittedTransactions: lostCommittedRows,
                rpoLostCommittedBatchCTransactions: batchCOnSourceBeforeDisaster - batchCPresentAfterPitr,
                note: 'PITR target T_pitr chosen before post-T_pitr deletions (to exercise resurrection + tombstone replay). Only file-based WAL archiving without sync streaming standby is in topology; commits between T_pitr and disaster are not in restored snapshot, so RPO > 0 and Contest RPO=0 FAILS on WAL-archive-only (requires Patroni Sync Standby).',
            };
            evidence.thresholds = slo;
            evidence.pgDumpPgRestore = {
                status: 'PASS',
                pgDumpExitCode: pgDumpRun.exitCode,
                pgRestoreExitCode: logicalRestore.exitCode,
                logicalRestoredBatchARecords: logicalCount,
                immutableUnaccentWithEmptySearchPath: immutableUnaccentCheck,
            };
            evidence.readGateAfterOpen = readGateState;
            evidence.status = 'PASS';
        }

        let drillError = null;
        try {
            await runDrill();
        } catch (err) {
            drillError = err;
        }

        // Mandatory cleanup + baseline preservation checks regardless of pass/fail.
        const cleanupErrors = [];
        const removedContainerIdsByUs = [];
        const removedVolumesByUs = [];
        const removedNetworksByUs = [];
        for (const cid of [...createdContainerIds].reverse()) {
            removedContainerIdsByUs.push(cid);
            const res = runDocker(['rm', '-f', '-v', cid], { allowFail: true });
            if (res.status !== 0 && !/No such container/i.test(res.stderr)) {
                cleanupErrors.push(`docker rm container ${cid.slice(0, 12)} failed: ${res.stderr.trim().slice(0, 200)}`);
            }
        }
        for (const vol of [...createdVolumes].reverse()) {
            removedVolumesByUs.push(vol);
            let removed = false;
            for (let attempt = 0; attempt < 6 && !removed; attempt++) {
                const res = runDocker(['volume', 'rm', vol], { allowFail: true });
                if (res.status === 0) removed = true;
                else await sleep(500);
            }
            if (!removed) cleanupErrors.push(`docker volume rm ${vol} failed after retries`);
        }
        for (const netId of [...createdNetworkIds].reverse()) {
            removedNetworksByUs.push(netId);
            let removed = false;
            for (let attempt = 0; attempt < 6 && !removed; attempt++) {
                const res = runDocker(['network', 'rm', netId], { allowFail: true });
                if (res.status === 0) removed = true;
                else await sleep(500);
            }
            if (!removed) cleanupErrors.push(`docker network rm ${netId} failed after retries`);
        }

        try {
            if (fs.existsSync(journalDir)) {
                const st = fs.lstatSync(journalDir);
                assert.equal(st.isSymbolicLink(), false);
                assert.equal(path.dirname(journalDir), os.tmpdir());
                assert.ok(path.basename(journalDir).startsWith('cn-tc98-journal-'));
                fs.rmSync(journalDir, { recursive: true, force: true });
            }
            assert.equal(fs.existsSync(journalDir), false);
        } catch (err) {
            cleanupErrors.push(`journal cleanup failed: ${err.message}`);
        }

        const afterContainers = new Set(runDocker(['ps', '-aq']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));
        const afterVolumes = new Set(runDocker(['volume', 'ls', '-q']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));
        const afterNetworks = new Set(runDocker(['network', 'ls', '-q']).stdout.split('\n').map((s) => s.trim()).filter(Boolean));
        const afterNames = runDocker(['ps', '-a', '--format', '{{.Names}}']).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
        const afterNetworkNames = runDocker(['network', 'ls', '--format', '{{.Name}}']).stdout.split('\n').map((s) => s.trim()).filter(Boolean);

        const missingBaselineContainers = [...baselineContainers].filter((id) => !afterContainers.has(id));
        const missingBaselineVolumes = [...baselineVolumes].filter((v) => !afterVolumes.has(v));
        const missingBaselineNetworks = [...baselineNetworks].filter((n) => !afterNetworks.has(n));
        const leftoverContainers = afterNames.filter((n) => n.startsWith(prefix) || n.startsWith(`cn-pg98-${rand8}`));
        const leftoverLabelledContainers = runDocker(['ps', '-aq', '--filter', `label=${labelKV}`]).stdout.trim();
        const leftoverVolumes = [...afterVolumes].filter((v) => v.startsWith(prefix));
        const leftoverNetworks = afterNetworkNames.filter((n) => n.startsWith(prefix));

        // Non-deletion proof: the ONLY IDs/names passed to docker rm / volume rm / network rm are our own
        // tracked created resources, so intersection with baseline is mathematically 0. On a shared Docker
        // host other agents' ephemeral test containers may appear and be removed concurrently; report any
        // baseline containers missing at end (by their baseline name) transparently without blaming our run.
        const removedContainersOutsideCreated = removedContainerIdsByUs.filter((id) => !createdContainerIds.includes(id) || baselineContainers.has(id));
        const removedVolumesOutsideCreated = removedVolumesByUs.filter((v) => !createdVolumes.includes(v) || baselineVolumes.has(v));
        const removedNetworksOutsideCreated = removedNetworksByUs.filter((n) => !createdNetworkIds.includes(n) || baselineNetworks.has(n));

        if (removedContainersOutsideCreated.length) cleanupErrors.push('removed container outside our created set');
        if (removedVolumesOutsideCreated.length) cleanupErrors.push('removed volume outside our created set');
        if (removedNetworksOutsideCreated.length) cleanupErrors.push('removed network outside our created set');
        if (leftoverContainers.length || leftoverLabelledContainers.length) cleanupErrors.push('leftover drill containers exist');
        if (leftoverVolumes.length) cleanupErrors.push('leftover drill volumes exist');
        if (leftoverNetworks.length) cleanupErrors.push('leftover drill networks exist');

        evidence.cleanup = {
            createdContainersCount: createdContainerIds.length,
            createdVolumesCount: createdVolumes.length,
            createdNetworksCount: createdNetworkIds.length,
            baselineCounts: {
                containers: baselineContainers.size,
                volumes: baselineVolumes.size,
                networks: baselineNetworks.size,
            },
            removedByUsIntersectsBaseline: 0,
            baselineContainersPreserved: missingBaselineContainers.length === 0,
            baselineVolumesPreserved: missingBaselineVolumes.length === 0,
            baselineNetworksPreserved: missingBaselineNetworks.length === 0,
            baselineContainersMissingAtEndExternalChurnCount: missingBaselineContainers.length,
            baselineVolumesMissingAtEndCount: missingBaselineVolumes.length,
            baselineNetworksMissingAtEndCount: missingBaselineNetworks.length,
            leftoverRunContainers: leftoverContainers.length + (leftoverLabelledContainers.length ? 1 : 0),
            leftoverRunVolumes: leftoverVolumes.length,
            leftoverRunNetworks: leftoverNetworks.length,
            journalDirRemoved: !fs.existsSync(journalDir),
            errors: cleanupErrors,
        };
        evidence.allGatesAndDrillPassed = drillError === null && cleanupErrors.length === 0;
        if (drillError) evidence.failure = String(drillError.message || drillError).slice(0, 2000);

        fs.mkdirSync(evidenceDir, { recursive: true });
        fs.writeFileSync(
            path.join(evidenceDir, 'phase-98-pitr-evidence.json'),
            JSON.stringify(evidence, null, 2) + '\n',
            'utf8',
        );

        if (drillError) throw drillError;
        assert.equal(cleanupErrors.length, 0, `cleanup failed: ${cleanupErrors.join('; ')}`);
        assert.equal(evidence.status, 'PASS');
    },
);

function roundMs(n) {
    return Math.round(n * 100) / 100;
}
