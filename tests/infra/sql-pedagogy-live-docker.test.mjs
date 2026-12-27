/**
 * Opt-in live Docker evidence for SQL Phases 59-62 (TC-59..TC-61 dialect semantics).
 *
 * Default mode: skipped with an explicit reason (0 skipped is required for the default
 * suite in sql-pedagogy-tc59-62.test.mjs; opt-in runs MUST have 0 skipped).
 * Enable with: CODENAVI_SQL_PEDAGOGY_DOCKER=1
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { DEFAULT_ROOT, runDockerSlotProbes } from '../../infra/release/sql-pedagogy-audit.mjs';

const OPT_IN = process.env.CODENAVI_SQL_PEDAGOGY_DOCKER === '1';
const REPORTS_DIR = path.join(DEFAULT_ROOT, 'plans', '261226-1624-codenavi-judge-roadmap', 'reports');
const REPORT_JSON = path.join(REPORTS_DIR, 'phase-59-62-live-docker-evidence.json');

function dockerManagedSlotList() {
    const p = spawnSync('docker', ['ps', '-a', '--no-trunc', '--filter', 'label=io.codenavi.managed=sql-slot', '--format', '{{.ID}}\t{{.Names}}'], {
        encoding: 'utf8',
        timeout: 20_000,
        windowsHide: true,
    });
    if (p.status !== 0) return [];
    return p.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
}

function probeRows(result, name) {
    const p = result.probes[name];
    assert.ok(p && p.ok === true, `${result.dialect} probe ${name} failed: ${JSON.stringify(p)} ${JSON.stringify(result.probeErrors[name] || {})}`);
    return p.rows;
}

test(
    'TC-59/60/61 live probes on real PostgreSQL 17 and MySQL 8.4 Slots with container hygiene',
    { skip: OPT_IN ? false : 'Opt-in live Docker: set CODENAVI_SQL_PEDAGOGY_DOCKER=1 to run real Slot probes' },
    async () => {
        const beforeManaged = dockerManagedSlotList();
        const t0 = performance.now();
        const audit = runDockerSlotProbes({
            root: DEFAULT_ROOT,
            pythonPath: process.env.CODENAVI_SQL_PYTHON || undefined,
            timeoutMs: 170_000,
        });
        const wallMs = performance.now() - t0;

        // Persist evidence JSON into gitignored reports folder (never required by tests on clean tree).
        try {
            fs.mkdirSync(REPORTS_DIR, { recursive: true });
            fs.writeFileSync(REPORT_JSON, JSON.stringify({ wallMs, ...audit }, null, 2) + '\n', { encoding: 'utf8' });
        } catch {
            // Clean tree may not have plans/ writable constraints; evidence still returned to assertions below.
        }

        assert.ok(wallMs < 180_000, `opt-in wall time ${wallMs} ms must be < 180000 ms`);
        assert.equal(audit.ok, true, JSON.stringify(audit).slice(0, 1500));
        assert.ok(audit.maxConcurrentObserved >= 1 && audit.maxConcurrentObserved <= 2, `max concurrent slots must be <= 2, got ${audit.maxConcurrentObserved}`);
        assert.equal(audit.hygiene.remainingOwnedIds.length, 0, `leftover owned containers: ${JSON.stringify(audit.hygiene.remainingOwnedIds)}`);
        assert.equal(audit.hygiene.baselineMissingIds.length, 0, `pre-existing baseline slots disappeared: ${JSON.stringify(audit.hygiene.baselineMissingIds)}`);
        assert.equal(audit.hygiene.port8888Used, false);

        // Independent Node check: none of the owned container IDs remain in docker ps -a.
        const afterManaged = dockerManagedSlotList();
        const afterIds = new Set(afterManaged.map(([id]) => id));
        for (const cid of audit.hygiene.ownedContainerIds) {
            assert.equal(afterIds.has(cid), false, `container ${cid} still present after run`);
        }
        // No new managed sql-slot container names created by this run remain.
        const beforeIds = new Set(beforeManaged.map(([id]) => id));
        const newRemaining = afterManaged.filter(([id]) => !beforeIds.has(id));
        assert.deepEqual(newRemaining, [], `new sql-slot containers left running: ${JSON.stringify(newRemaining)}`);

        const pg = audit.results.postgresql;
        const my = audit.results.mysql;
        assert.equal(pg.ok, true, `PG failed: ${pg.fatalErrorType}`);
        assert.equal(my.ok, true, `MySQL failed: ${my.fatalErrorType}`);
        assert.ok(String(pg.serverVersion).startsWith('17.'), `PG version ${pg.serverVersion}`);
        assert.ok(String(my.serverVersion).startsWith('8.4'), `MySQL version ${my.serverVersion}`);

        for (const d of [pg, my]) {
            // TC-59 collation reality: 'Paid' vs 'paid' on slot default VARCHAR and literals.
            assert.equal(probeRows(d, 'collationLiteralPaidEqLower')[0][0], 0, `${d.dialect} literal 'Paid'='paid'`);
            assert.equal(probeRows(d, 'collationColumnStatusPaidVsLower')[0][0], 0, `${d.dialect} VARCHAR status='Paid' count`);

            // TC-59 projection & DISTINCT & WHERE paid.
            const bagNames = probeRows(d, 'selectNameBag').map((r) => r[0]);
            assert.equal(bagNames.length, 3);
            assert.equal(bagNames.filter((x) => x === 'Bút').length, 2);
            assert.equal(bagNames.filter((x) => x === 'Vở').length, 1);
            assert.equal(probeRows(d, 'selectNameDistinct').length, 2);
            assert.deepEqual(probeRows(d, 'selectWherePaid').map((r) => r[0]), ['Bút', 'Vở']);

            // TC-60 ON vs WHERE and COUNT(order_id).
            assert.equal(probeRows(d, 'leftJoinOnRows').length, 4);
            const onCounts = probeRows(d, 'leftJoinOnCountOrderId').map(([code, cnt]) => [code, Number(cnt)]);
            assert.deepEqual(onCounts, [['A', 2], ['B', 0], ['C', 0]]);
            assert.equal(probeRows(d, 'leftJoinWhereRows').length, 2);

            // NOT IN NULL trap vs NOT EXISTS.
            assert.equal(probeRows(d, 'notInNullSubquery').length, 0);
            assert.deepEqual(probeRows(d, 'notExistsSubquery').map((r) => r[0]), ['A', 'C']);

            // TC-61 count, rank, ROWS frame.
            const cntRow = probeRows(d, 'countStarVsCol')[0];
            assert.equal(Number(cntRow[0]), 3);
            assert.equal(Number(cntRow[1]), 2);

            const rankRows = probeRows(d, 'rankVsRowNumber');
            assert.deepEqual(rankRows.map((r) => Number(r[0])), [1, 2, 3]);
            assert.deepEqual(rankRows.map((r) => Number(r[1])), [1, 1, 3], `${d.dialect} RANK() ties`);
            assert.deepEqual(rankRows.map((r) => Number(r[2])), [1, 2, 3], `${d.dialect} ROW_NUMBER() with tie-breaker`);
            assert.deepEqual(rankRows.map((r) => Number(r[3])), [1, 2, 3], `${d.dialect} RANK() with tie-breaker inside OVER breaks ties too`);

            assert.deepEqual(probeRows(d, 'rowsFrame').map((r) => Number(r[1])), [1, 2, 3]);

            // RANGE frame: at least one dialect-correct INTERVAL form works and gives [1,2,1].
            const rangeCandidates = ['rangeFrameQuotedInterval', 'rangeFrameNumericInterval', 'rangeFrameShortHand', 'rangeFrameTimestampCast'];
            const working = rangeCandidates.filter((name) => d.probes[name].ok);
            assert.ok(working.length >= 1, `${d.dialect} has no working RANGE INTERVAL form: ${JSON.stringify(d.probeErrors)}`);
            for (const name of working) {
                assert.deepEqual(d.probes[name].rows.map((r) => Number(r[1])), [1, 2, 1], `${d.dialect} ${name} counts at days 1,2,5`);
            }

            // 3-valued logic NULL = NULL -> NULL (UNKNOWN) and WHERE UNKNOWN keeps 0 rows; COALESCE works.
            const tv = probeRows(d, 'nullEqNullAndCoalesce')[0];
            assert.equal(tv[0], null);
            assert.equal(tv[1], 'N/A');
            assert.equal(Number(probeRows(d, 'whereNullEqNullCount')[0][0]), 0);
        }

        // (a) integer division dialect divergence — real measured difference.
        const pgDiv = probeRows(pg, 'intDivSlash')[0][0];
        const myDiv = probeRows(my, 'intDivSlash')[0][0];
        assert.equal(Number(pgDiv), 0);
        assert.equal(pg.probes.intDivSlash.pyTypes[0][0], 'int');
        assert.equal(Number(myDiv), 0.5);
        assert.equal(typeof myDiv, 'string');
        assert.equal(myDiv, '0.5000');

        // MySQL DIV keyword works on MySQL and is a syntax error on PG.
        assert.equal(Number(probeRows(my, 'intDivKeyword')[0][0]), 0);
        assert.equal(pg.probes.intDivKeyword.ok, false);

        // MySQL collation recorded explicitly (slot uses utf8mb4_0900_bin, NOT *_ci default).
        const myColMeta = probeRows(my, 'columnCollationMeta')[0][0];
        assert.equal(myColMeta, 'utf8mb4_0900_bin', `unexpected MySQL slot column collation: ${myColMeta}`);
        assert.equal(probeRows(my, 'collationExplicitMysqlCi')[0][0], 1, 'explicit utf8mb4_0900_ai_ci compares Paid=paid as true');
        assert.equal(probeRows(pg, 'collationExtraCi')[0][0], 1, 'PG LOWER-based CI comparison');
    },
);
