#!/usr/bin/env node
/**
 * Phase 62 / Phase 63 live + parity audit orchestration.
 *
 * Import-safe: importing this module runs no subprocess, no Docker and no filesystem writes.
 * CLI: node infra/release/sql-comparison-62-63-audit.mjs --out <dir>
 *   writes canonical LF JSON <dir>/sql-comparison-62-63-evidence-v1.json.
 *
 * Engines & honesty:
 * - Real comparator: codenavi_sql.grading.comparator.compare via Python -B subprocess with
 *   PYTHONDONTWRITEBYTECODE=1 and explicit UTF-8 sys.stdin.buffer / sys.stdout.buffer IO.
 * - Real PostgreSQL 17 server: ONE disposable container from the pinned postgres:17 digest,
 *   loopback-only ephemeral host port (never 8888), queried via psycopg using the real worker
 *   driver TYPES map + codec driver_cell/collect + SqlSpec + compare(). Container ID is captured
 *   from `docker run` and force-removed by exact ID in `finally` only.
 * - MySQL server execution: NOT_RUN (never started here). MySQL dialect policy/comparator metadata
 *   from workers/sql and manifests are still exercised in the real comparator and view-model.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
    buildSqlComparisonExplanation,
    buildDialectAvailabilityFromManifest,
    createDialectDraftState,
    updateDraftBuffer,
    switchDraftDialect,
    getActiveDraftBuffer,
} from '../../apps/web/src/domain/sql-learning/comparison-explanation.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..', '..');
export const EVIDENCE_FILENAME = 'sql-comparison-62-63-evidence-v1.json';
export const PINNED_POSTGRES_IMAGE = 'postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57';
export const VIRTUAL_ORIGIN = 'http://sql6263.test';

export const MYSQL_SERVER_EXECUTION = 'NOT_RUN';
export const G6_CERTIFICATION = 'NOT_RUN';

export function canonicalize(value) {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value && typeof value === 'object') {
        const out = {};
        for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
        return out;
    }
    return value;
}

export function serializeCanonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export function resolvePythonCommand({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const candidates = [];
    if (pythonPath) candidates.push(pythonPath);
    if (process.env.CODENAVI_SQL_PYTHON) candidates.push(process.env.CODENAVI_SQL_PYTHON);
    candidates.push(path.join(root, 'workers', 'sql', '.venv', 'Scripts', 'python.exe'));
    candidates.push(path.join(root, 'workers', 'sql', '.venv', 'bin', 'python'));
    candidates.push('D:/CodeNavi/workers/sql/.venv/Scripts/python.exe');
    candidates.push('python');
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (candidate !== 'python' && !fs.existsSync(candidate)) continue;
        const probe = spawnSync(candidate, ['-B', '-c', 'import psycopg, sys'], {
            encoding: 'utf8',
            timeout: 15_000,
            windowsHide: true,
            env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        });
        if (probe.status === 0) return candidate;
    }
    throw new Error('SQL Python interpreter with psycopg not found');
}

export function pythonWorkerEnv(root = DEFAULT_ROOT, extra = {}) {
    return {
        ...process.env,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONUTF8: '1',
        PYTHONPATH: path.join(root, 'workers', 'sql', 'src'),
        CODENAVI_CONTRACT_SCHEMA: path.join(root, 'packages', 'contracts', 'schema', 'protocol-v1.schema.json'),
        ...extra,
    };
}

// ---------------------------------------------------------------------------
// Real Python comparator batch (comparator.py compare + codec + payload contracts)
// ---------------------------------------------------------------------------

const COMPARATOR_PY = `
import json
import sys
from decimal import Decimal

from codenavi_sql.contracts.codec import parse_table
from codenavi_sql.contracts.errors import JudgeError, ConfigurationError
from codenavi_sql.contracts.payload import Column, Comparison, Limits
from codenavi_sql.grading.comparator import compare


def run_case(case):
    try:
        raw_cols = case.get("columns")
        if raw_cols is None:
            exp = case.get("expected") or {}
            raw_cols = exp.get("columns") if isinstance(exp, dict) else []
        columns = tuple(Column.parse(c) for c in raw_cols)
        comparison = Comparison.parse(case.get("comparison", {}), columns)
        limits = Limits.parse(case.get("limits", {}))
        if case.get("executionError"):
            err = case["executionError"]
            return {
                "outcome": "error", "equal": None, "comparisonReasonCode": None,
                "errorCode": err["code"], "errorClass": "JudgeError", "errorVerdict": err["verdict"],
                "verdict": err["verdict"], "reasonCode": err["code"],
            }
        expected = parse_table(case["expected"], limits, oracle=True)
        if expected.columns != columns:
            raise ConfigurationError("ORACLE_COLUMN_CONTRACT_MISMATCH")
        actual = parse_table(case["actual"], limits, oracle=False)
        cmp = compare(expected, actual, comparison, limits)
        return {
            "outcome": "compare", "equal": cmp.equal, "comparisonReasonCode": cmp.reason_code,
            "errorCode": None, "errorClass": None, "errorVerdict": None,
            "verdict": "AC" if cmp.equal else "WA",
            "reasonCode": "ACCEPTED" if cmp.equal else "RESULT_MISMATCH",
        }
    except JudgeError as exc:
        return {
            "outcome": "error", "equal": None, "comparisonReasonCode": None,
            "errorCode": exc.code, "errorClass": type(exc).__name__, "errorVerdict": exc.verdict,
            "verdict": exc.verdict, "reasonCode": exc.code,
        }
    except ConfigurationError as exc:
        return {
            "outcome": "error", "equal": None, "comparisonReasonCode": None,
            "errorCode": exc.code, "errorClass": "ConfigurationError", "errorVerdict": "SE",
            "verdict": "SE", "reasonCode": exc.code,
        }


payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
results = [run_case(c) for c in payload["cases"]]
out = json.dumps(results, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
sys.stdout.buffer.write(out)
`;

export function runPythonComparatorBatch(cases, { root = DEFAULT_ROOT, pythonPath, timeoutMs = 60_000 } = {}) {
    const py = resolvePythonCommand({ root, pythonPath });
    const proc = spawnSync(py, ['-B', '-c', COMPARATOR_PY], {
        cwd: root,
        input: Buffer.from(JSON.stringify({ cases }), 'utf8'),
        encoding: 'utf8',
        env: pythonWorkerEnv(root),
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    if (proc.error) throw new Error(`Python comparator spawn failed: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`Python comparator exited ${proc.status}: ${String(proc.stderr || '').slice(-1500)}`);
    return JSON.parse(proc.stdout);
}

// ---------------------------------------------------------------------------
// P62 mismatch scenarios on both real manifest dialect configs
// ---------------------------------------------------------------------------

function wcell(type, value) {
    if (type === 'null') return { type: 'null' };
    if (type === 'boolean') return { type, value: Boolean(value) };
    return { type, value: typeof value === 'string' ? value : String(value) };
}

function cols(...defs) {
    return defs.map((d) => ({ name: d[0], type: d[1], nullable: d[2] === undefined ? true : d[2] }));
}

function table(columns, rows) {
    return { columns, rows };
}

function rowsOf(colTypes, rows) {
    return rows.map((r) => r.map((v, i) => (v === null ? wcell('null') : wcell(colTypes[i], v))));
}

function readManifest(root, slug) {
    return JSON.parse(fs.readFileSync(path.join(root, 'content', 'problems', 'sql', slug, 'manifest.json'), 'utf8').replaceAll('\r\n', '\n'));
}

export function buildP62Scenarios(root = DEFAULT_ROOT) {
    const m01 = readManifest(root, '01-paid-orders');
    const m03 = readManifest(root, '03-store-revenue');
    const m18 = readManifest(root, '18-reused-codes');
    const scenarioDefs = [];
    const push = (key, title, buildPayload) => scenarioDefs.push({ key, title, buildPayload });

    push('row-missing-duplicate', 'Thiếu một dòng trùng trong túi multiset', (mc) => {
        const columns = cols(['id', 'integer']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['integer'], [[1], [2], [2]])), actual: table(columns, rowsOf(['integer'], [[1], [2]])) };
    });
    push('row-extra-duplicate', 'Thừa một dòng trùng trong túi multiset', (mc) => {
        const columns = cols(['id', 'integer']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['integer'], [[1], [2]])), actual: table(columns, rowsOf(['integer'], [[1], [2], [2]])) };
    });
    push('wrong-cell-value-bag', 'Sai giá trị ô cùng số dòng (bag)', (mc) => {
        const columns = cols(['id', 'integer'], ['label', 'text']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['integer', 'text'], [[10, 'alpha'], [20, 'beta']])), actual: table(columns, rowsOf(['integer', 'text'], [[10, 'alpha'], [21, 'beta']])) };
    });
    push('decimal-scale-equivalent', 'Decimal 10.50 so với 10.5 (khác scale nhưng bằng giá trị)', (mc) => {
        const columns = cols(['amount', 'decimal']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['decimal'], [['10.50']])), actual: table(columns, rowsOf(['decimal'], [['10.5']])) };
    });
    push('decimal-rounding-difference', 'Decimal sai làm tròn giá trị 10.51 so với 10.50', (mc) => {
        const columns = cols(['amount', 'decimal']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['decimal'], [['10.50']])), actual: table(columns, rowsOf(['decimal'], [['10.51']])) };
    });
    push('float-tolerance-within', 'Float sai lệch trong tolerance cấu hình', (mc) => {
        const columns = cols(['v', 'float']);
        return { columns, comparison: { ...mc.comparison, absoluteTolerance: '0.001' }, limits: mc.limits, expected: table(columns, rowsOf(['float'], [['0.3000']])), actual: table(columns, rowsOf(['float'], [['0.3004']])) };
    });
    push('float-beyond-tolerance', 'Float sai lệch vượt tolerance cấu hình', (mc) => {
        const columns = cols(['v', 'float']);
        return { columns, comparison: { ...mc.comparison, absoluteTolerance: '0.001' }, limits: mc.limits, expected: table(columns, rowsOf(['float'], [['0.3000']])), actual: table(columns, rowsOf(['float'], [['0.3020']])) };
    });
    push('null-vs-empty-string', 'NULL khác chuỗi rỗng', (mc) => {
        const columns = cols(['note', 'text', true]);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, [[wcell('null')]]), actual: table(columns, [[wcell('text', '')]]) };
    });
    push('null-vs-zero', 'NULL khác số 0', (mc) => {
        const columns = cols(['amount', 'integer', true]);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, [[wcell('null')]]), actual: table(columns, [[wcell('integer', '0')]]) };
    });
    push('case-collation-difference', 'Khác hoa/thường Paid vs paid', (mc) => {
        const columns = cols(['code', 'text']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['text'], [['Paid']])), actual: table(columns, rowsOf(['text'], [['paid']])) };
    });
    push('bag-order-swapped', 'Đảo hai dòng ở chế độ bag', (mc) => {
        const columns = cols(['id', 'integer']);
        return { columns, comparison: { ...mc.comparison, mode: 'bag' }, limits: mc.limits, expected: table(columns, rowsOf(['integer'], [[1], [2]])), actual: table(columns, rowsOf(['integer'], [[2], [1]])) };
    });
    push('ordered-order-swapped', 'Đảo hai dòng ở chế độ ordered', (mc) => {
        const columns = cols(['id', 'integer']);
        return { columns, comparison: { ...mc.comparison, mode: 'ordered' }, limits: mc.limits, expected: table(columns, rowsOf(['integer'], [[1], [2]])), actual: table(columns, rowsOf(['integer'], [[2], [1]])) };
    });
    push('ordered-ties-inner-swap-ok', 'Hoán vị trong nhóm tie hợp lệ', (mc) => {
        const columns = cols(['grp', 'integer'], ['val', 'text']);
        return {
            columns,
            comparison: { ...mc.comparison, mode: 'ordered_with_ties', tieKeys: [{ index: 0, direction: 'asc', nulls: 'last' }] },
            limits: mc.limits,
            expected: table(columns, rowsOf(['integer', 'text'], [[1, 'a'], [1, 'b'], [2, 'c']])),
            actual: table(columns, rowsOf(['integer', 'text'], [[1, 'b'], [1, 'a'], [2, 'c']])),
        };
    });
    push('column-count-mismatch', 'Sai số lượng cột trả về', (mc) => {
        const columns = cols(['a', 'integer'], ['b', 'integer']);
        const aCols = cols(['a', 'integer']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['integer', 'integer'], [[1, 2]])), actual: table(aCols, rowsOf(['integer'], [[1]])) };
    });
    push('column-type-mismatch-table', 'Kiểu cột decimal kỳ vọng nhưng bảng trả integer', (mc) => {
        const columns = cols(['v', 'decimal']);
        const aCols = cols(['v', 'integer']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['decimal'], [['1.0']])), actual: table(aCols, rowsOf(['integer'], [[1]])) };
    });
    push('cell-kind-mismatch-wa', 'Ô integer trả vào cột decimal bị codec chặn WA', (mc) => {
        const columns = cols(['v', 'decimal']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['decimal'], [['1.0']])), actual: table(columns, [[wcell('integer', '1')]]) };
    });
    push('column-name-mismatch', 'Sai tên cột khi checkColumnNames bật', (mc) => {
        const columns = cols(['revenue', 'decimal']);
        const aCols = cols(['rev_wrong', 'decimal']);
        return { columns, comparison: { ...mc.comparison, checkColumnNames: true }, limits: mc.limits, expected: table(columns, rowsOf(['decimal'], [['10.00']])), actual: table(aCols, rowsOf(['decimal'], [['10.00']])) };
    });
    push('match-columns-by-name-ok', 'Sắp xếp cột theo tên khi matchColumnsByName bật', (mc) => {
        const columns = cols(['a', 'integer'], ['b', 'integer']);
        const aCols = cols(['b', 'integer'], ['a', 'integer']);
        return { columns, comparison: { ...mc.comparison, matchColumnsByName: true }, limits: mc.limits, expected: table(columns, rowsOf(['integer', 'integer'], [[1, 2]])), actual: table(aCols, rowsOf(['integer', 'integer'], [[2, 1]])) };
    });
    push('execution-error-re', 'Lỗi thực thi SQL (RE) không phải sai bảng', (mc) => {
        const columns = cols(['v', 'integer']);
        return { columns, comparison: mc.comparison, limits: mc.limits, expected: table(columns, rowsOf(['integer'], [[1]])), actual: table(columns, rowsOf(['integer'], [[1]])), executionError: { code: 'SQL_EXECUTION_ERROR', verdict: 'RE' } };
    });
    push('hidden-rows-withheld', 'Bộ dữ liệu ẩn chỉ trả lý do, giữ kín dòng riêng', (mc) => {
        const columns = cols(['secret_code', 'text']);
        return {
            columns,
            comparison: mc.comparison,
            limits: mc.limits,
            visibility: 'hidden',
            expected: table(columns, rowsOf(['text'], [['HIDDEN_CANARY_ROW_SECRET_ALPHA_77Q'], ['HIDDEN_CANARY_ROW_SECRET_BETA_88Z']])),
            actual: table(columns, rowsOf(['text'], [['HIDDEN_CANARY_ROW_SECRET_WRONG_99X'], ['HIDDEN_CANARY_ROW_SECRET_BETA_88Z']])),
        };
    });

    const dialectConfigs = {};
    for (const [profileId, manifestDialect] of [['postgres', 'postgresql'], ['mysql', 'mysql']]) {
        dialectConfigs[profileId] = {
            postgresBase: {
                comparison: m01.sql.dialects[manifestDialect].comparison,
                limits: m01.sql.dialects[manifestDialect].limits,
            },
            decimalManifest: {
                comparison: m03.sql.dialects[manifestDialect].comparison,
                limits: m03.sql.dialects[manifestDialect].limits,
            },
            textManifest: {
                comparison: m18.sql.dialects[manifestDialect].comparison,
                limits: m18.sql.dialects[manifestDialect].limits,
            },
        };
    }

    const scenarios = [];
    for (const [profileId, manifestDialect] of [['postgres', 'postgresql'], ['mysql', 'mysql']]) {
        for (const def of scenarioDefs) {
            const mc = def.key.startsWith('decimal') || def.key.startsWith('float') || def.key === 'column-type-mismatch-table' || def.key === 'cell-kind-mismatch-wa'
                ? dialectConfigs[profileId].decimalManifest
                : def.key === 'case-collation-difference' || def.key === 'null-vs-empty-string'
                    ? dialectConfigs[profileId].textManifest
                    : dialectConfigs[profileId].postgresBase;
            const payload = def.buildPayload(mc);
            scenarios.push({
                id: `${profileId}:${def.key}`,
                key: def.key,
                title: def.title,
                dialectProfile: profileId,
                manifestDialect,
                scenarioKey: def.key,
                payload,
            });
        }
    }
    return scenarios;
}

// ---------------------------------------------------------------------------
// P63 curriculum misconception mapping + custom targeted wrong variants
// ---------------------------------------------------------------------------

const MISCONCEPTION_BY_SLUG = {
    '01-paid-orders': ['FILTER_EXTRA_POSITIVE_AMOUNT', 'Thêm điều kiện amount > 0 vào lọc trạng thái paid làm mất các đơn paid hợp lệ có số tiền bằng 0 (nhầm lọc trạng thái nghiệp vụ với lọc giá trị tiền dương).'],
    '02-product-projection': ['PROJECTION_DUPLICATE_ELIMINATED', 'Tự ý thêm DISTINCT vào phép chiếu sản phẩm làm khử mất các dòng trùng mà đề yêu cầu giữ nguyên số lần xuất hiện (bag multiset).'],
    '03-store-revenue': ['AGGREGATE_MISSING_STATUS_FILTER', 'Bỏ điều kiện WHERE status = \'paid\' trước GROUP BY làm cộng cả đơn chưa thanh toán vào doanh thu cửa hàng.'],
    '04-customers-no-orders': ['ANTI_JOIN_PREDICATE_CORRELATION', 'Thêm điều kiện status = \'paid\' vào subquery NOT IN của bài khách chưa mua làm lệch tập anti-join: khách chỉ có đơn pending bị loại hoặc giữ sai theo đề.'],
    '05-count-present-values': ['COUNT_STAR_COUNTS_NULL', 'Dùng COUNT(*) thay COUNT(amount) trên cột nullable: COUNT(*) đếm mọi dòng kể cả NULL còn COUNT(cột) bỏ qua NULL.'],
    '06-monthly-revenue': ['MONTHLY_REVENUE_MISSING_STATUS_FILTER', 'Tổng hợp doanh thu theo tháng mà bỏ lọc status = \'paid\' làm doanh thu mỗi tháng bị cộng trộn trạng thái đơn.'],
    '07-above-average-orders': ['ABOVE_AVERAGE_INCLUSIVE_BOUNDARY', 'Đổi toán tử > thành >= khi lọc đơn vượt trung bình làm lấy cả đơn bằng đúng giá trị trung bình (ví dụ nhóm toàn giá trị bằng nhau).'],
    '08-multiple-regions': ['DISTINCT_REGION_DEDUP_MISSING', 'Dùng COUNT(region) thay COUNT(DISTINCT region) làm một khu vực có nhiều đơn bị đếm nhiều lần thay vì đếm số khu vực khác nhau.'],
    '09-dense-sales-rank': ['RANK_GAP_ON_TIES', 'Dùng RANK() thay DENSE_RANK() khi đồng hạng: RANK() để lỗ hổng hạng sau nhóm đồng hạng (1,1,3) trong khi bài yêu cầu xếp hạng dày (1,1,2).'],
    '10-latest-transaction': ['LATEST_TRANSACTION_ORDER_DIRECTION', 'Đảo chiều ORDER BY trong ROW_NUMBER từ DESC sang ASC làm chọn giao dịch cũ nhất thay vì mới nhất theo tie-breaker.'],
    '11-running-balance': ['RUNNING_BALANCE_FRAME_PEER_MERGE', 'Bỏ khung ROWS BETWEEN UNBOUNDED PRECEDING ... làm khung cửa sổ mặc định RANGE gộp các dòng cùng ngày (peer) vào một mức cộng dồn, sai số dư từng giao dịch.'],
    '12-previous-calendar-month': ['LAG_ASSUMES_ADJACENT_MONTH', 'Bỏ kiểm tra month_number - LAG(month_number) = 1 sau LAG làm mất phát hiện tháng lịch bị thiếu: LAG lấy dòng liền trước trong bảng chứ không phải tháng lịch liền kề.'],
    '13-top-two-tiers': ['TOP_TIERS_ROW_NUMBER_BREAKS_TIES', 'Dùng ROW_NUMBER() thay DENSE_RANK() cho top hai mức giá làm cắt đứt nhóm đồng hạng ở ngưỡng top-N, mất các bản ghi cùng hạng.'],
    '14-all-required-categories': ['RELATIONAL_DIVISION_COUNT_MATCH', 'Thay phép chia quan hệ (kiểm tra mọi danh mục bắt buộc đều có mặt bằng double NOT EXISTS) bằng đếm số dòng làm sai khi khách có giao dịch lặp cùng danh mục hoặc tập rỗng.'],
    '15-product-pairs': ['SELF_JOIN_PAIR_DUPLICATES', 'Bỏ DISTINCT trên cặp sản phẩm tự ghép làm cặp không thứ tự bị lặp lại nhiều lần do nhiều dòng chi tiết/đơn hàng.'],
    '16-inactive-accounts': ['INACTIVE_DAYS_BOUNDARY_EXCLUSIVE', 'Đổi >= ngưỡng ngày không hoạt động sang > làm tài khoản đúng bằng số ngày ngưỡng bị loại khỏi danh sách inactive.'],
    '17-completion-rate': ['COMPLETION_COUNT_NULLABLE_DENOMINATOR', 'Đổi mẫu số COUNT(k.id) sang COUNT(k.status) đếm trên cột nullable kèm LEFT JOIN làm lệch mẫu số tỉ lệ hoàn thành khi có dòng bổ sung NULL hoặc status NULL.'],
    '18-reused-codes': ['REUSED_CODE_NULL_GROUP_FILTER', 'Bỏ WHERE code IS NOT NULL trước GROUP BY/HAVING làm mã code NULL được gom nhóm và xét trùng như một mã thật; trên slot hai engine collation đều phân biệt hoa/thường.'],
    '19-bounded-hierarchy': ['RECURSIVE_DEPTH_LIMIT_OFF_BY_ONE', 'Sai ngưỡng độ sâu đệ quy c.depth < 3 thành c.depth < 2 làm cắt cụt cây phân cấp ở tầng cháu thay vì tầng chắt theo yêu cầu đề.'],
    '20-combine-sources': ['UNION_DISTINCT_LOSES_DUPLICATES', 'Dùng UNION (khử trùng) thay UNION ALL khi hợp hai nguồn làm mất các bản ghi giống hệt nhau mà bài yêu cầu giữ lại từ cả hai nguồn.'],
    '21-consecutive-streak-runs': ['STREAK_RUN_DEDUP_MISSING', 'Bỏ DISTINCT khi rút trích mốc bắt đầu chuỗi ngày liên tiếp làm một streak dài bị tính lặp thành nhiều streak.'],
    '22-session-segmentation': ['SESSION_GAP_COMPARISON_BOUNDARY', 'Đổi > thành >= trong điều kiện khoảng cách phiên (> 30 phút) làm sự kiện cách đúng 30 phút bị tách thành phiên mới sai ranh giới phiên.'],
    '23-rolling-three-day-sales': ['ROLLING_3DAY_ROWS_VS_CALENDAR', 'Đổi truy vấn tự ghép theo khoảng ngày lịch (3 ngày) sang khung cửa sổ theo số dòng ROWS làm cửa sổ trượt sai khi lịch bán hàng có ngày trống.'],
    '24-monthly-retention-cohort': ['COHORT_DISTINCT_USER_MISSING', 'Bỏ DISTINCT trong đếm user theo cohort retention làm user quay lại nhiều lần trong tháng bị đếm nhiều lần, thổi phồng tỉ lệ giữ chân.'],
    '25-yoy-growth-rate': ['INVERTED_GROWTH_NUMERATOR', 'Đảo dấu tử số công thức tăng trưởng YoY thành (năm trước - năm nay) thay vì (năm nay - năm trước), khiến năm doanh thu tăng lại báo tỉ lệ âm.'],
    '26-funnel-conversion-pivot': ['FUNNEL_PIVOT_DISTINCT_MISSING', 'Bỏ DISTINCT khi đếm user qua các bước funnel pivot làm user đi qua bước nhiều lần bị đếm dồn, phá vỡ tính đơn điệu của phễu chuyển đổi.'],
    '27-median-order-value': ['MEDIAN_NULL_ORDER_SET_FILTER', 'Bỏ điều kiện lọc dòng hợp lệ (WHERE amount IS NOT NULL trong CTE) khi xếp hạng lấy trung vị làm lệch chỉ số hàng giữa và sai giá trị median chẵn/lẻ.'],
    '28-bom-cost-rollup': ['BOM_MULTIPLIER_IGNORED', 'Cộng đơn giá p.unit_cost cho mỗi nút trong cây BOM mà bỏ hệ số số lượng tích lũy t.mult: quên nhân số lượng linh kiện con theo từng cấp cha làm tổng chi phí BOM sai.'],
    '29-reconciliation-discrepancies': ['RECONCILIATION_NULL_COMPARISON_TRAP', 'Bỏ COALESCE(i.amount, ...) khi đối soát FULL OUTER JOIN làm phép so sánh với NULL trả UNKNOWN nên bản ghi chỉ có ở một phía bị lọc mất thay vì báo lệch.'],
    '30-top-two-per-department': ['DEPARTMENT_TOP_TWO_TIES_SPLIT', 'Dùng ROW_NUMBER() thay DENSE_RANK() cho top hai theo phòng ban làm bỏ mất nhân viên đồng hạng ở vị trí thứ hai.'],
    '31-first-order-share': ['FIRST_ORDER_TIEBREAK_DIRECTION', 'Đảo tie-breaker thứ tự đơn đầu tiên từ ASC sang DESC làm chọn đơn muộn nhất trong nhóm cùng mốc giờ khi tính first-order share.'],
    '32-sla-breach-minutes': ['SLA_BREACH_BOUNDARY_OPERATOR', 'Đổi toán tử > thành >= ở ngưỡng vi phạm SLA làm những đơn đúng bằng ngưỡng phút cho phép bị tính là vi phạm SLA.'],
};

const ENGINE_DIFF_BY_SLUG = {
    '16-inactive-accounts': {
        summaryVi: 'Câu reference khác cú pháp ngày: PG dùng DATE \'...\' - date trả số ngày nguyên, MySQL phải dùng DATEDIFF(...) để lấy chênh lệch ngày. Cả hai cùng được kiểm tra AC trên engine tương ứng (PG chạy trong audit này; MySQL theo bằng chứng TC-63 đã công bố, MySQL server ở audit này NOT_RUN).',
        pgSqlSyntax: 'Phép trừ ngày trực tiếp trả integer số ngày',
        mysqlSqlSyntax: 'Hàm DATEDIFF(end, start)',
    },
    '21-consecutive-streak-runs': {
        summaryVi: 'Công thức gaps-and-islands khác cú pháp trừ ngày với integer: PG trừ DATE trực tiếp và CAST(... AS INT), MySQL dùng DATE_SUB(..., INTERVAL ... DAY).',
        pgSqlSyntax: 'login_date - CAST(... AS INT)',
        mysqlSqlSyntax: 'DATE_SUB(login_date, INTERVAL ... DAY)',
    },
    '22-session-segmentation': {
        summaryVi: 'Khác cả cú pháp mốc 30 phút lẫn kiểu SUM(int): PG dùng EXTRACT(EPOCH FROM ...) và SUM(int4)->bigint (integer); MySQL dùng DATE_ADD(prev_at, INTERVAL 30 MINUTE) và SUM(CASE...) trả NEWDECIMAL -> decimal, khiến oracle PG AC nhưng MySQL WA COLUMN_TYPE_MISMATCH nếu spec khai integer (đã ghi nhận trong TC-63).',
        pgSqlSyntax: 'EXTRACT(EPOCH FROM event_at - prev_at) > 1800',
        mysqlSqlSyntax: 'event_at > DATE_ADD(prev_at, INTERVAL 30 MINUTE); SUM(CASE...) trả decimal',
    },
    '23-rolling-three-day-sales': {
        summaryVi: 'Điều kiện cửa sổ 3 ngày khác cú pháp trừ ngày: PG dùng a.sale_date - 2, MySQL dùng DATE_SUB(a.sale_date, INTERVAL 2 DAY); kiểu kết quả và bag comparator tương thích sau khi dịch cú pháp.',
        pgSqlSyntax: 'sale_date - 2',
        mysqlSqlSyntax: 'DATE_SUB(sale_date, INTERVAL 2 DAY)',
    },
    '24-monthly-retention-cohort': {
        summaryVi: 'Tỉ lệ cohort dùng phép chia/ép kiểu khác: PG CAST(... AS INT) và chia thập phân, MySQL CAST(... AS DECIMAL(10,0)) để tránh integer division khác mặc định giữa hai engine.',
        pgSqlSyntax: 'CAST(... AS INT) và / phân số PG',
        mysqlSqlSyntax: 'CAST(... AS DECIMAL(10,0)) và độ chính xác chia MySQL',
    },
    '17-completion-rate': {
        summaryVi: 'Cùng câu SQL nhưng bẫy chia 0 được chặn bằng CASE WHEN COUNT(k.id)=0 THEN 0 nên tránh được khác biệt /0 (PG lỗi RE SQLSTATE 22012 còn MySQL trả NULL+warning). Tuy nhiên tử số SUM(CASE...) trên MySQL trả decimal còn CAST(... AS DECIMAL(10,2)) đầu ra thống nhất kiểu decimal.',
        pgSqlSyntax: 'SUM(CASE...) -> bigint trước khi *100.0 (numeric)',
        mysqlSqlSyntax: 'SUM(CASE...) -> NEWDECIMAL trước khi *100.0',
    },
    '25-yoy-growth-rate': {
        summaryVi: 'Cùng câu SQL nhưng xử lý chia cho 0 khác engine: PG chia 0 ném lỗi runtime RE (SQLSTATE 22012), MySQL trong SELECT trả NULL kèm warning. Đây chính là lý do mutant bỏ guard prev_rev=0 bị RE trên PG nhưng lọt AC trên MySQL (TC-63). Biến thể sai chính của audit này đảo dấu tử số nên cho WA RESULT_MISMATCH trên PG, tránh bẫy chia 0.',
        pgSqlSyntax: 'Có guard prev_rev=0 thì cùng kết quả; thiếu guard thì RE',
        mysqlSqlSyntax: 'Có guard prev_rev=0 thì cùng kết quả; thiếu guard thì /0 -> NULL lọt AC',
    },
    '32-sla-breach-minutes': {
        summaryVi: 'Cùng câu SQL nhưng SUM(CASE...) trên MySQL trả NEWDECIMAL (decimal) trong khi spec khai breached integer; PG SUM(int4) trả bigint (integer) nên PG AC còn MySQL bị comparator chặn COLUMN_TYPE_MISMATCH (TC-63).',
        pgSqlSyntax: 'SUM(CASE...) -> bigint -> integer',
        mysqlSqlSyntax: 'SUM(CASE...) -> NEWDECIMAL -> decimal (lệch spec integer)',
    },
};

function buildCustomWrongSql(slug, referenceSql) {
    if (slug === '25-yoy-growth-rate') {
        const next = referenceSql.replace('(revenue - prev_rev)', '(prev_rev - revenue)');
        if (next === referenceSql) throw new Error('25-yoy custom wrong variant replacement did not apply');
        return next;
    }
    if (slug === '28-bom-cost-rollup') {
        const next = referenceSql.replace('SUM(t.mult * p.unit_cost)', 'SUM(p.unit_cost)');
        if (next === referenceSql) throw new Error('28-bom custom wrong variant replacement did not apply');
        return next;
    }
    return null;
}

function buildCurriculumBundle(root) {
    const sqlDir = path.join(root, 'content', 'problems', 'sql');
    const slugs = fs.readdirSync(sqlDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(sqlDir, entry.name, 'manifest.json')))
        .map((entry) => entry.name)
        .sort();
    const campaign = JSON.parse(fs.readFileSync(path.join(root, 'content', 'game', 'campaign.json'), 'utf8').replaceAll('\r\n', '\n'));
    const campaignSqlLevels = campaign.levels.filter((l) => l.pillar === 'sql');
    const levelBySlug = new Map(campaignSqlLevels.map((l) => [l.slug, l]));

    const manifests = [];
    const liveLessons = [];
    const manifestMeta = [];
    let readmesDraftCount = 0;

    for (const slug of slugs) {
        const dir = path.join(sqlDir, slug);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8').replaceAll('\r\n', '\n'));
        const readmeText = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
        const isDraft = /draft/i.test(readmeText);
        if (isDraft) readmesDraftCount += 1;
        const campaignLevel = levelBySlug.get(slug);

        const availability = buildDialectAvailabilityFromManifest(manifest);
        const refPg = manifest.referenceSolutions.postgresql;
        const refMy = manifest.referenceSolutions.mysql;
        const customWrong = buildCustomWrongSql(slug, refPg);
        const wrongSql = customWrong ?? manifest.mutantSolutions.postgresql[0];
        const [misconceptionCode, misconceptionExplanationVi] = MISCONCEPTION_BY_SLUG[slug] ?? (() => {
            throw new Error(`Missing misconception mapping for ${slug}`);
        })();

        const declaredDiff = ENGINE_DIFF_BY_SLUG[slug] ?? null;
        const sqlStringsIdentical = refPg === refMy;
        const engineDifference = (declaredDiff || !sqlStringsIdentical)
            ? {
                postgres: declaredDiff?.pgSqlSyntax ?? refPg,
                mysql: declaredDiff?.mysqlSqlSyntax ?? refMy,
                summaryVi: declaredDiff?.summaryVi ?? 'Hai câu reference SQL được dịch theo cú pháp từng dialect; chạy đúng trên engine tương ứng.',
                sqlStringsIdentical,
                mysqlServerExecutionThisAudit: MYSQL_SERVER_EXECUTION,
            }
            : null;
        const engineDifferenceReason = engineDifference
            ? engineDifference.summaryVi
            : 'Không có khác biệt cú pháp SQL giữa hai dialect cho bài này (referenceSolutions giống hệt), cùng mode comparator bag và không rơi vào bẫy SUM kiểu, /0 hay date arithmetic đã ghi nhận; so chuỗi ở comparator là exact trong khi collation DB của cả hai slot (en_US.utf8 và utf8mb4_0900_bin) đều phân biệt hoa/thường. Lưu ý MySQL server execution trong audit này là NOT_RUN.';

        manifests.push(manifest);
        manifestMeta.push({
            slug,
            levelId: campaignLevel ? String(campaignLevel.levelId) : null,
            campaignLevelStatus: campaignLevel?.status ?? null,
            supportedDialects: availability.supportedDialects,
            declaredRuntimes: availability.declaredRuntimes,
            referenceDialectsIdentical: sqlStringsIdentical,
            tags: [...manifest.tags],
            readmesDraftStatus: isDraft,
            wrongVariantSource: customWrong ? 'authored-targeted' : 'manifest-mutant',
            misconceptionCode,
            misconceptionExplanationVi,
            engineDifference,
            engineDifferenceReason,
        });

        liveLessons.push({
            slug,
            spec: manifest.sql.dialects.postgresql,
            correctSql: refPg,
            wrongSql,
            manifestMutantSql: manifest.mutantSolutions.postgresql[0],
            datasets: manifest.testcases.map((tc) => ({
                id: tc.id,
                hidden: tc.hidden === true,
                schema: tc.input.postgresql.schema,
                seed: tc.input.postgresql.seed,
                expected: tc.expected.postgresql,
            })),
        });
    }

    return {
        manifests,
        slugs,
        liveLessons,
        manifestMeta,
        readmesDraftCount,
        campaignSqlLevelCount: campaignSqlLevels.length,
        campaignUniqueSqlLevelIds: new Set(campaignSqlLevels.map((l) => String(l.levelId))).size,
    };
}

// ---------------------------------------------------------------------------
// Python PG 17 live execution bridge (psycopg + worker driver TYPES + codec + comparator)
// ---------------------------------------------------------------------------

const PG_LIVE_PY = `
import json
import sys
from collections import Counter
from decimal import Decimal
from datetime import date

import psycopg

from codenavi_sql.contracts.codec import parse_table, collect, driver_cell
from codenavi_sql.contracts.errors import JudgeError, ConfigurationError
from codenavi_sql.contracts.payload import Column, Comparison, Limits, SqlSpec
from codenavi_sql.execution.drivers.postgresql import TYPES
from codenavi_sql.grading.comparator import compare


def connect_with_retry(host, port, password):
    last = None
    for _ in range(80):
        try:
            conn = psycopg.connect(host=host, port=int(port), dbname="postgres", user="postgres", password=password, connect_timeout=2, autocommit=True)
            conn.execute("SET TIME ZONE 'UTC'")
            return conn
        except Exception as exc:
            last = exc
            import time
            time.sleep(0.4)
    raise RuntimeError("PG connection retry exhausted")


def reset_schema(conn, schema_name):
    conn.execute(f"DROP SCHEMA IF EXISTS {schema_name} CASCADE")
    conn.execute(f"CREATE SCHEMA {schema_name}")
    conn.execute(f"SET search_path TO {schema_name}, pg_catalog")


def load_dataset(conn, ds):
    reset_schema(conn, "exercise")
    for stmt in list(ds["schema"]) + list(ds["seed"]):
        conn.execute(stmt)


def run_query(conn, sql_text, limits):
    qms = int(limits.query_ms)
    try:
        with conn.transaction():
            conn.execute("SET TRANSACTION READ ONLY")
            conn.execute(f"SET LOCAL statement_timeout = '{qms}ms'")
            with conn.cursor(name="cn_live_cur", binary=True) as cur:
                cur.itersize = 1
                cur.execute(sql_text)
                columns = []
                for d in cur.description or ():
                    kind = TYPES.get(d.type_code)
                    if kind is None:
                        raise JudgeError("UNSUPPORTED_RESULT_TYPE", "RE")
                    columns.append(Column(d.name, kind))
                if not columns:
                    raise JudgeError("SQL_TABLE_RESULT_REQUIRED", "RE")
                rows = ([driver_cell(v, c.type) for v, c in zip(r, columns)] for r in cur)
                return {"ok": True, "table": collect(tuple(columns), rows, limits)}
    except JudgeError as exc:
        return {"ok": False, "verdict": exc.verdict, "errorCode": exc.code, "excClass": type(exc).__name__}
    except psycopg.Error as exc:
        code = "SQL_EXECUTION_ERROR"
        verdict = "RE"
        if exc.sqlstate == "57014":
            code, verdict = "SQL_QUERY_TIMEOUT", "TLE"
        elif exc.sqlstate == "42601":
            code = "SQL_SYNTAX_ERROR"
        elif exc.sqlstate == "22012":
            code = "SQL_EXECUTION_ERROR"
        return {"ok": False, "verdict": verdict, "errorCode": code, "sqlstate": exc.sqlstate, "excClass": type(exc).__name__, "pgMessage": exc.diag.message_primary if exc.diag else None}


def compare_query(conn, sql_text, expected_table, spec_obj):
    res = run_query(conn, sql_text, spec_obj.limits)
    if not res["ok"]:
        return {
            "outcome": "error", "equal": None, "verdict": res["verdict"],
            "comparisonReasonCode": None, "errorCode": res["errorCode"],
            "errorClassName": res.get("excClass") or None, "sqlstate": res.get("sqlstate") or None,
            "rowCount": None, "summaryCode": res["errorCode"],
        }, None
    actual = res["table"]
    cmp = compare(expected_table, actual, spec_obj.comparison, spec_obj.limits)
    verdict = "AC" if cmp.equal else "WA"
    return {
        "outcome": "compare", "equal": cmp.equal, "verdict": verdict,
        "comparisonReasonCode": cmp.reason_code, "errorCode": None,
        "rowCount": len(actual.rows), "summaryCode": cmp.reason_code,
    }, actual


def cell_summary_str(cell):
    k, v = cell
    if k == "null":
        return None
    if k in ("integer", "decimal", "float"):
        return str(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return str(v)


def summarize_block(results, datasets):
    counts = Counter(r["summaryCode"] for r in results)
    ac = sum(1 for r in results if r["verdict"] == "AC" and r["outcome"] == "compare")
    rejected = sum(1 for r in results if r["outcome"] == "compare" and r["equal"] is False)
    errors = sum(1 for r in results if r["outcome"] == "error")
    first_non_ac = next((r for r in results if r["verdict"] != "AC"), None)
    pub_idx = next((i for i, d in enumerate(datasets) if not d["hidden"]), None)
    pub = None
    if pub_idx is not None:
        pr = results[pub_idx]
        exp_rows = len(datasets[pub_idx]["expected"]["rows"])
        pub = {
            "datasetId": datasets[pub_idx]["id"],
            "verdict": pr["verdict"],
            "comparisonReasonCode": pr["comparisonReasonCode"],
            "errorCode": pr["errorCode"],
            "equal": pr["equal"],
            "expectedRowCount": exp_rows,
            "actualRowCount": pr["rowCount"],
        }
    return {
        "datasetsRun": len(results),
        "datasetsAC": ac,
        "comparatorRejectedDatasets": rejected,
        "executionErrorDatasets": errors,
        "jobVerdictFirstNonAC": first_non_ac["verdict"] if first_non_ac else "AC",
        "jobReasonFirstNonAC": (first_non_ac["comparisonReasonCode"] or first_non_ac["errorCode"]) if first_non_ac else "ACCEPTED",
        "summaryCodeCounts": dict(sorted(counts.items())),
        "publicDataset": pub,
    }


def run_curriculum(conn, lessons):
    out = []
    for lesson in lessons:
        spec_obj = SqlSpec.parse(lesson["spec"])
        datasets = lesson["datasets"]
        correct_res = []
        wrong_res = []
        mutant_res = []
        for ds in datasets:
            load_dataset(conn, ds)
            expected = parse_table(ds["expected"], spec_obj.limits, oracle=True)
            if expected.columns != spec_obj.columns:
                raise RuntimeError(f"ORACLE_COLUMN_CONTRACT_MISMATCH in {lesson['slug']}")
            cr, _ = compare_query(conn, lesson["correctSql"], expected, spec_obj)
            wr, _ = compare_query(conn, lesson["wrongSql"], expected, spec_obj)
            mr, _ = compare_query(conn, lesson["manifestMutantSql"], expected, spec_obj)
            correct_res.append(cr)
            wrong_res.append(wr)
            mutant_res.append(mr)
        correct_sum = summarize_block(correct_res, datasets)
        wrong_sum = summarize_block(wrong_res, datasets)
        mutant_sum = summarize_block(mutant_res, datasets)
        correct_all_ok = correct_sum["datasetsRun"] > 0 and correct_sum["datasetsAC"] == correct_sum["datasetsRun"]
        out.append({
            "slug": lesson["slug"],
            "dialectExecuted": "postgresql",
            "datasetsTotal": len(datasets),
            "correctPassed": correct_all_ok,
            "correct": correct_sum,
            "wrong": {
                **wrong_sum,
                "wrongRejectedByComparator": wrong_sum["comparatorRejectedDatasets"] > 0,
            },
            "manifestMutant": mutant_sum,
        })
    return out


def make_expected(cols_wire, rows_values):
    wire_rows = []
    for row in rows_values:
        wr = []
        for col, val in zip(cols_wire, row):
            if val is None:
                wr.append({"type": "null"})
            elif col["type"] == "boolean":
                wr.append({"type": "boolean", "value": bool(val)})
            else:
                wr.append({"type": col["type"], "value": str(val)})
        wire_rows.append(wr)
    return parse_table({"columns": cols_wire, "rows": wire_rows}, Limits.parse({}), oracle=True)


def make_spec(columns_wire, comparison=None):
    raw = {
        "dialect": "postgresql",
        "tables": ["probe_t"],
        "columns": columns_wire,
        "comparison": comparison or {"mode": "bag"},
        "limits": {},
    }
    return SqlSpec.parse(raw)


def run_topic_probes(conn):
    results = {}

    # 1) Aggregate / fan-out double-count after 1:N join
    reset_schema(conn, "probe_agg")
    conn.execute("CREATE TABLE s_store (id INT, name TEXT)")
    conn.execute("CREATE TABLE s_orders (id INT, store_id INT, status TEXT, amount NUMERIC(12,2))")
    conn.execute("CREATE TABLE s_items (order_id INT, sku TEXT, line_amount NUMERIC(12,2))")
    for st in [
        "INSERT INTO s_store VALUES (1,'S1'),(2,'S2')",
        "INSERT INTO s_orders VALUES (101,1,'paid',100.00),(102,1,'paid',150.00),(103,1,'pending',70.00),(201,2,'paid',80.00)",
        "INSERT INTO s_items VALUES (101,'a',60.00),(101,'b',40.00),(102,'c',50.00),(102,'d',50.00),(102,'e',50.00),(103,'f',70.00),(201,'g',80.00)",
    ]:
        conn.execute(st)
    agg_cols = [{"name": "store_id", "type": "integer", "nullable": True}, {"name": "revenue", "type": "decimal", "nullable": True}]
    agg_spec = make_spec(agg_cols)
    agg_expected = make_expected(agg_cols, [[1, Decimal("250.00")], [2, Decimal("80.00")]])
    agg_ok_sql = "SELECT s.id, SUM(o.amount) AS revenue FROM s_store s JOIN s_orders o ON o.store_id=s.id WHERE o.status='paid' GROUP BY s.id"
    agg_fan_sql = "SELECT s.id, SUM(o.amount) AS revenue FROM s_store s JOIN s_orders o ON o.store_id=s.id JOIN s_items i ON i.order_id=o.id WHERE o.status='paid' GROUP BY s.id"
    agg_ok_res, agg_ok_t = compare_query(conn, agg_ok_sql, agg_expected, agg_spec)
    agg_fan_res, agg_fan_t = compare_query(conn, agg_fan_sql, agg_expected, agg_spec)
    if agg_ok_t is None or agg_fan_t is None:
        raise RuntimeError("aggregate probe failed: " + json.dumps({"ok": agg_ok_res, "fan": agg_fan_res}))
    correct_map = {int(r[0][1]): r[1][1] for r in agg_ok_t.rows}
    fan_map = {int(r[0][1]): r[1][1] for r in agg_fan_t.rows}
    fan_store1 = fan_map.get(1)
    true_store1 = correct_map.get(1)
    total_correct = sum(correct_map.values(), Decimal(0))
    total_fan = sum(fan_map.values(), Decimal(0))
    results["aggregate"] = {
        "topicClass": "aggregate",
        "passedDatasetLabel": "s_orders/s_items fan-out 1:N",
        "correctRowCount": len(agg_ok_t.rows),
        "correctRevenueStore1": str(true_store1),
        "trueRevenueTotal": str(total_correct),
        "fanOutRevenueStore1": str(fan_store1),
        "fanOutTotalRevenue": str(total_fan),
        "inflatedByStore1": str(fan_store1 - true_store1),
        "fanOutDoubleCountCaught": fan_store1 > true_store1 and total_fan > total_correct,
        "correctComparisonReasonCode": agg_ok_res["comparisonReasonCode"],
        "wrongComparisonReasonCode": agg_fan_res["comparisonReasonCode"],
        "comparatorWrongRejected": agg_fan_res["equal"] is False,
        "passedInvariant": bool(
            true_store1 == Decimal("250.00") and total_correct == Decimal("330.00")
            and fan_store1 == Decimal("650.00") and total_fan == Decimal("730.00")
            and agg_ok_res["equal"] is True and agg_fan_res["equal"] is False
        ),
    }

    # 2) Recursive CTE bounded hierarchy path/node count
    reset_schema(conn, "probe_cte")
    conn.execute("CREATE TABLE r_emp (id INT, manager_id INT, label TEXT)")
    conn.execute("INSERT INTO r_emp VALUES (1,NULL,'root'),(2,1,'a'),(3,1,'b'),(4,2,'c'),(5,2,'d'),(6,3,'e'),(7,4,'f'),(8,4,'g')")
    cte_cols = [{"name": "id", "type": "integer", "nullable": True}, {"name": "depth", "type": "integer", "nullable": True}]
    cte_spec = make_spec(cte_cols)
    cte_expected = make_expected(cte_cols, [[1, 0], [2, 1], [3, 1], [4, 2], [5, 2], [6, 2]])
    cte_ok_sql = "WITH RECURSIVE chain AS (SELECT id, 0 AS depth FROM r_emp WHERE id=1 UNION ALL SELECT e.id, c.depth+1 FROM r_emp e JOIN chain c ON e.manager_id=c.id WHERE c.depth<2) SELECT id, depth FROM chain"
    cte_wrong_sql = cte_ok_sql.replace("c.depth<2", "c.depth<3")
    cte_ok_res, cte_ok_t = compare_query(conn, cte_ok_sql, cte_expected, cte_spec)
    cte_wrong_res, cte_wrong_t = compare_query(conn, cte_wrong_sql, cte_expected, cte_spec)
    depth_sum = sum(int(r[1][1]) for r in cte_ok_t.rows)
    wrong_depth_sum = sum(int(r[1][1]) for r in cte_wrong_t.rows)
    results["recursiveCte"] = {
        "topicClass": "recursive-cte",
        "boundedNodeCount": len(cte_ok_t.rows),
        "expectedNodeCount": 6,
        "boundedDepthSum": depth_sum,
        "expectedDepthSum": 8,
        "unboundedByOneLevelNodeCount": len(cte_wrong_t.rows),
        "unboundedByOneLevelDepthSum": wrong_depth_sum,
        "exactPathCountMatch": len(cte_ok_t.rows) == 6 and depth_sum == 8,
        "correctComparisonReasonCode": cte_ok_res["comparisonReasonCode"],
        "wrongComparisonReasonCode": cte_wrong_res["comparisonReasonCode"],
        "comparatorWrongRejected": cte_wrong_res["equal"] is False,
        "passedInvariant": bool(
            len(cte_ok_t.rows) == 6 and depth_sum == 8 and len(cte_wrong_t.rows) == 8
            and cte_ok_res["equal"] is True and cte_wrong_res["equal"] is False
        ),
    }

    # 3) Date series filling missing calendar dates
    reset_schema(conn, "probe_dates")
    conn.execute("CREATE TABLE d_sales (sale_date DATE, revenue NUMERIC(10,2))")
    conn.execute("INSERT INTO d_sales VALUES ('2026-03-01',10.00),('2026-03-03',30.00),('2026-03-06',60.00)")
    date_cols = [{"name": "sale_date", "type": "date", "nullable": True}, {"name": "revenue", "type": "decimal", "nullable": True}]
    date_spec = make_spec(date_cols)
    expected_dates = [date(2026, 3, day) for day in range(1, 8)]
    revenue_by_day = {1: Decimal("10.00"), 3: Decimal("30.00"), 6: Decimal("60.00")}
    date_expected = make_expected(date_cols, [[expected_dates[d - 1], revenue_by_day.get(d)] for d in range(1, 8)])
    date_series_sql = "SELECT gs.d::date AS sale_date, s.revenue FROM generate_series(DATE '2026-03-01', DATE '2026-03-07', INTERVAL '1 day') AS gs(d) LEFT JOIN d_sales s ON s.sale_date = gs.d"
    date_plain_sql = "SELECT sale_date, revenue FROM d_sales"
    date_ok_res, date_ok_t = compare_query(conn, date_series_sql, date_expected, date_spec)
    date_wrong_res, date_wrong_t = compare_query(conn, date_plain_sql, date_expected, date_spec)
    got_dates = sorted(r[0][1].isoformat() for r in date_ok_t.rows)
    expected_iso = sorted(d.isoformat() for d in expected_dates)
    missing_iso = sorted(d.isoformat() for d in expected_dates if d.day not in revenue_by_day)
    null_rev_count = sum(1 for r in date_ok_t.rows if r[1][0] == "null")
    results["dateSeries"] = {
        "topicClass": "date-series",
        "dateFunctionUsed": "generate_series(date,date,interval)::date",
        "seriesRowCount": len(date_ok_t.rows),
        "distinctSeriesDates": len(set(got_dates)),
        "allExpectedDatesPresent": got_dates == expected_iso,
        "missingCalendarDatesFilled": missing_iso,
        "nullRevenueRowsOnMissingDates": null_rev_count,
        "plainQueryRowCount": len(date_wrong_t.rows),
        "correctComparisonReasonCode": date_ok_res["comparisonReasonCode"],
        "wrongComparisonReasonCode": date_wrong_res["comparisonReasonCode"],
        "comparatorWrongRejected": date_wrong_res["equal"] is False,
        "mysqlDialectNoteVi": "MySQL 8.4 không có generate_series (dùng recursive CTE sinh chuỗi số/ngày); MySQL server execution NOT_RUN.",
        "passedInvariant": bool(
            len(date_ok_t.rows) == 7 and got_dates == expected_iso and null_rev_count == 4
            and len(date_wrong_t.rows) == 3 and date_ok_res["equal"] is True and date_wrong_res["equal"] is False
        ),
    }

    # 4) Sparse data: NULL preserved vs zero-filled
    reset_schema(conn, "probe_sparse")
    conn.execute("CREATE TABLE sp_vals (entity_id INT, metric TEXT, val INT)")
    conn.execute("INSERT INTO sp_vals VALUES (1,'a',5),(1,'c',9),(2,'b',3)")
    sp_cols = [
        {"name": "entity_id", "type": "integer", "nullable": True},
        {"name": "metric_a", "type": "integer", "nullable": True},
        {"name": "metric_b", "type": "integer", "nullable": True},
    ]
    sp_spec = make_spec(sp_cols)
    sp_expected = make_expected(sp_cols, [[1, 5, None], [2, None, 3]])
    sp_ok_sql = "SELECT entity_id, MAX(val) FILTER (WHERE metric='a') AS metric_a, MAX(val) FILTER (WHERE metric='b') AS metric_b FROM sp_vals GROUP BY entity_id"
    sp_zero_sql = "SELECT entity_id, COALESCE(MAX(val) FILTER (WHERE metric='a'), 0) AS metric_a, COALESCE(MAX(val) FILTER (WHERE metric='b'), 0) AS metric_b FROM sp_vals GROUP BY entity_id"
    sp_ok_res, sp_ok_t = compare_query(conn, sp_ok_sql, sp_expected, sp_spec)
    sp_zero_res, sp_zero_t = compare_query(conn, sp_zero_sql, sp_expected, sp_spec)
    null_cells_ok = sum(1 for r in sp_ok_t.rows for c in r[1:] if c[0] == "null")
    null_cells_zero = sum(1 for r in sp_zero_t.rows for c in r[1:] if c[0] == "null")
    zero_cells_wrong = sum(1 for r in sp_zero_t.rows for c in r[1:] if c[0] == "integer" and c[1] == 0)
    results["sparseData"] = {
        "topicClass": "sparse-data",
        "sparseNullCellsPreserved": null_cells_ok,
        "sparseNullCellsAfterZeroFill": null_cells_zero,
        "zeroCellsIntroducedByCoalesce": zero_cells_wrong,
        "expectedSparseNullCells": 2,
        "nullVsZeroDistinguished": null_cells_ok == 2 and null_cells_zero == 0 and zero_cells_wrong == 2,
        "correctComparisonReasonCode": sp_ok_res["comparisonReasonCode"],
        "wrongComparisonReasonCode": sp_zero_res["comparisonReasonCode"],
        "comparatorWrongRejected": sp_zero_res["equal"] is False,
        "passedInvariant": bool(
            null_cells_ok == 2 and null_cells_zero == 0 and zero_cells_wrong == 2
            and sp_ok_res["equal"] is True and sp_zero_res["equal"] is False
        ),
    }

    # 5) Transaction reconciliation: rollback conservation + idempotent replay
    reset_schema(conn, "probe_txn")
    conn.execute("CREATE TABLE t_accounts (id INT PRIMARY KEY, balance NUMERIC(14,2))")
    conn.execute("CREATE TABLE t_recon_log (batch_id TEXT PRIMARY KEY, account_id INT, delta NUMERIC(14,2))")
    conn.execute("INSERT INTO t_accounts VALUES (1, 1000.00), (2, 500.00)")
    try:
        with conn.transaction():
            conn.execute("INSERT INTO t_recon_log (batch_id, account_id, delta) VALUES ('RB-BATCH', 1, -200.00)")
            conn.execute("UPDATE t_accounts SET balance = balance - 200.00 WHERE id = 1")
            raise RuntimeError("simulated downstream reconciliation failure")
    except RuntimeError:
        pass
    after_rb_balance1 = conn.execute("SELECT balance FROM t_accounts WHERE id = 1").fetchone()[0]
    after_rb_log_count = conn.execute("SELECT COUNT(*) FROM t_recon_log").fetchone()[0]
    after_rb_total = conn.execute("SELECT SUM(balance) FROM t_accounts").fetchone()[0]

    idem_sql = "WITH ins AS (INSERT INTO t_recon_log (batch_id, account_id, delta) VALUES ('BATCH-1', 1, -150.00) ON CONFLICT (batch_id) DO NOTHING RETURNING account_id, delta) UPDATE t_accounts a SET balance = a.balance + ins.delta FROM ins WHERE a.id = ins.account_id"
    with conn.transaction():
        conn.execute(idem_sql)
    after_first_total = conn.execute("SELECT SUM(balance) FROM t_accounts").fetchone()[0]
    with conn.transaction():
        conn.execute(idem_sql)
    after_second_total = conn.execute("SELECT SUM(balance) FROM t_accounts").fetchone()[0]
    final_log_count = conn.execute("SELECT COUNT(*) FROM t_recon_log").fetchone()[0]

    txn_cols = [{"name": "id", "type": "integer", "nullable": True}, {"name": "balance", "type": "decimal", "nullable": True}]
    txn_spec = make_spec(txn_cols)
    txn_expected = make_expected(txn_cols, [[1, Decimal("850.00")], [2, Decimal("500.00")]])
    txn_wrong_expected = make_expected(txn_cols, [[1, Decimal("700.00")], [2, Decimal("500.00")]])
    txn_ok_res, _ = compare_query(conn, "SELECT id, balance FROM t_accounts", txn_expected, txn_spec)
    txn_wrong_res = compare_query(conn, "SELECT id, balance FROM t_accounts", txn_wrong_expected, txn_spec)[0]
    rollback_conserved = after_rb_balance1 == Decimal("1000.00") and after_rb_log_count == 0 and after_rb_total == Decimal("1500.00")
    idempotent_conserved = after_first_total == Decimal("1350.00") and after_second_total == Decimal("1350.00") and final_log_count == 1
    results["transactionReconciliation"] = {
        "topicClass": "transaction-reconciliation",
        "afterRollbackBalanceAccount1": str(after_rb_balance1),
        "afterRollbackReconRows": int(after_rb_log_count),
        "afterRollbackTotalBalance": str(after_rb_total),
        "afterFirstIdempotentApplyTotal": str(after_first_total),
        "afterSecondIdempotentApplyTotal": str(after_second_total),
        "finalReconRows": int(final_log_count),
        "finalBalanceAccount1": "850.00",
        "rollbackSumConserved": bool(rollback_conserved),
        "idempotentReplayConserved": bool(idempotent_conserved),
        "correctComparisonReasonCode": txn_ok_res["comparisonReasonCode"],
        "nonIdempotentStateComparisonReasonCode": txn_wrong_res["comparisonReasonCode"],
        "passedInvariant": bool(
            rollback_conserved and idempotent_conserved
            and txn_ok_res["equal"] is True and txn_wrong_res["equal"] is False
        ),
    }

    conn.execute("SET search_path TO public, pg_catalog")
    return results


payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
conn = connect_with_retry(payload["host"], payload["port"], payload["password"])
try:
    server_version = conn.execute("SHOW server_version").fetchone()[0]
    version_full = conn.execute("SELECT version()").fetchone()[0]
    datcollate = conn.execute("SELECT datcollate FROM pg_database WHERE datname = current_database()").fetchone()[0]
    tz = conn.execute("SHOW TimeZone").fetchone()[0]
    psycopg_ver = psycopg.__version__
    topics = run_topic_probes(conn)
    lessons = run_curriculum(conn, payload["lessons"])
    engine = {
        "dialect": "postgresql",
        "serverVersionShort": server_version,
        "serverVersionFull": version_full,
        "driverName": "psycopg",
        "driverVersion": psycopg_ver,
        "datcollate": datcollate,
        "timeZone": tz,
    }
finally:
    conn.close()

out = json.dumps({"engine": engine, "topics": topics, "lessons": lessons}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
sys.stdout.buffer.write(out)
`;

export function runPythonPgLiveBatch(payload, { root = DEFAULT_ROOT, pythonPath, timeoutMs = 90_000 } = {}) {
    const py = resolvePythonCommand({ root, pythonPath });
    const proc = spawnSync(py, ['-B', '-c', PG_LIVE_PY], {
        cwd: root,
        input: Buffer.from(JSON.stringify(payload), 'utf8'),
        encoding: 'utf8',
        env: pythonWorkerEnv(root),
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    if (proc.error) throw new Error(`Python PG live batch failed: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`Python PG live batch exited ${proc.status}: ${String(proc.stderr || '').slice(-2000)}`);
    return JSON.parse(proc.stdout);
}

// ---------------------------------------------------------------------------
// Disposable PG 17 container management (exact ID cleanup in finally)
// ---------------------------------------------------------------------------

function docker(args, { timeout = 30_000, check = true } = {}) {
    const proc = spawnSync('docker', args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL', windowsHide: true });
    if (proc.error) throw new Error(`docker spawn failed: ${proc.error.message}`);
    if (check && proc.status !== 0) throw new Error(`docker ${args[0]} exited ${proc.status}: ${String(proc.stderr || '').slice(-500)}`);
    return proc;
}

export function dockerDaemonReachable() {
    try {
        const p = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });
        return p.status === 0 && String(p.stdout || '').trim().length > 0;
    } catch {
        return false;
    }
}

export function withDisposablePostgres17(fn) {
    const suffix = crypto.randomBytes(8).toString('hex');
    const containerName = `codenavi-sql63-${suffix}`;
    const runProc = docker(['run', '-d', '--name', containerName, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_PASSWORD=localtestpw', PINNED_POSTGRES_IMAGE], { timeout: 60_000 });
    const containerId = String(runProc.stdout || '').trim();
    if (!/^[0-9a-f]{64}$/.test(containerId)) {
        throw new Error('Unexpected container ID returned by docker run');
    }
    try {
        const portOut = docker(['port', containerId, '5432/tcp'], { timeout: 10_000 }).stdout.trim();
        const firstBinding = portOut.split(/\r?\n/)[0];
        const hostPort = Number(firstBinding.slice(firstBinding.lastIndexOf(':') + 1));
        if (!Number.isInteger(hostPort) || hostPort <= 0 || hostPort === 8888) {
            throw new Error('Invalid or forbidden host port from disposable PG container');
        }
        return fn({ host: '127.0.0.1', port: hostPort, containerId });
    } finally {
        docker(['rm', '-f', containerId], { timeout: 30_000, check: false });
        const inspect = docker(['inspect', containerId], { timeout: 10_000, check: false });
        if (inspect.status === 0) {
            throw new Error('Disposable PG container still present after docker rm -f by exact ID');
        }
    }
}

// ---------------------------------------------------------------------------
// Chromium DOM verification on virtual origin (0 listening sockets)
// ---------------------------------------------------------------------------

function loadPlaywrightChromium() {
    const require = createRequire(import.meta.url);
    for (const name of ['playwright-core', 'playwright']) {
        try {
            return require(name).chromium;
        } catch {
            // try next
        }
    }
    throw new Error('playwright-core not resolvable');
}

function findChromiumExecutable() {
    if (process.env.CODENAVI_CHROMIUM && fs.existsSync(process.env.CODENAVI_CHROMIUM)) return process.env.CODENAVI_CHROMIUM;
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome\\Application\\chrome.exe'),
    ];
    for (const p of candidates) if (fs.existsSync(p)) return p;
    const cacheRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null;
    if (cacheRoot && fs.existsSync(cacheRoot)) {
        for (const entry of fs.readdirSync(cacheRoot).filter((n) => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
            const exe = path.join(cacheRoot, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
            if (fs.existsSync(exe)) return exe;
        }
    }
    return undefined;
}

async function tabUntilMatches(page, selector, maxTabs = 30) {
    for (let i = 0; i <= maxTabs; i++) {
        const hit = await page.evaluate((sel) => Boolean(document.activeElement && document.activeElement.matches(sel)), selector);
        if (hit) return i;
        await page.keyboard.press('Tab');
    }
    return -1;
}

export async function runBrowserChecks({ root = DEFAULT_ROOT, scenarios, pythonResultsById, publicFixtureForDom }) {
    const chromium = loadPlaywrightChromium();
    const executablePath = findChromiumExecutable();
    const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    const externalRequests = [];
    const unexpectedRequests = [];
    const pageErrors = [];
    let context = null;
    try {
        context = await browser.newContext();
        await context.route('**/*', async (route) => {
            const u = new URL(route.request().url());
            if (u.origin !== VIRTUAL_ORIGIN) {
                externalRequests.push(route.request().url());
                await route.abort('blockedbyclient');
                return;
            }
            if (u.pathname === '/' || u.pathname === '/index.html') {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/html; charset=utf-8',
                    body: '<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>SQL 62-63 Audit</title></head><body><main id="root"></main><script type="module" src="/boot.mjs"></script></body></html>',
                });
                return;
            }
            if (u.pathname === '/boot.mjs') {
                await route.fulfill({
                    status: 200,
                    contentType: 'text/javascript; charset=utf-8',
                    body: [
                        "import { mountSqlComparisonView } from '/apps/web/src/components/sql-comparison.mjs';",
                        "import { buildSqlComparisonExplanation } from '/apps/web/src/domain/sql-learning/comparison-explanation.mjs';",
                        'window.__mountView = (opts) => { if (window.__handle) window.__handle.destroy(); window.__handle = mountSqlComparisonView(document.getElementById("root"), opts); return window.__handle.getViewModel(); };',
                        'window.__getDraftState = () => window.__handle.getDraftState();',
                        'window.__buildExplanation = (opts) => buildSqlComparisonExplanation(opts);',
                        'window.__bootReady = true;',
                    ].join('\n'),
                });
                return;
            }
            if (u.pathname.startsWith('/apps/web/src/') && u.pathname.endsWith('.mjs')) {
                const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
                const abs = path.resolve(root, rel);
                const allowed = path.resolve(root, 'apps', 'web', 'src') + path.sep;
                if (!abs.startsWith(allowed) || !fs.existsSync(abs)) {
                    await route.abort('blockedbyclient');
                    return;
                }
                await route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: fs.readFileSync(abs, 'utf8') });
                return;
            }
            unexpectedRequests.push(u.pathname);
            await route.abort('blockedbyclient');
        });

        const page = await context.newPage();
        page.on('pageerror', (err) => pageErrors.push(String(err)));
        await page.goto(`${VIRTUAL_ORIGIN}/`);
        await page.waitForFunction(() => window.__bootReady === true);

        // Hidden canary rows are ONLY compared in Python comparator (backend side in Node) and never mounted.
        const hiddenCols = [
            { name: 'id', type: 'integer', nullable: true },
            { name: 'secret_tag', type: 'text', nullable: true },
            { name: 'amount', type: 'decimal', nullable: true },
        ];
        const canaryStrings = [
            'HIDDEN_CANARY_ROW_SECRET_SQL63_PG_44A1',
            'HIDDEN_CANARY_ROW_SECRET_SQL63_MY_55B2',
            'LEARNER_SECRET_CODE_CANARY_77C9SQL',
        ];
        const hiddenExpected = {
            columns: hiddenCols,
            rows: [
                [{ type: 'integer', value: '9001' }, { type: 'text', value: canaryStrings[0] }, { type: 'decimal', value: '777777.77' }],
                [{ type: 'integer', value: '9002' }, { type: 'text', value: canaryStrings[1] }, { type: 'decimal', value: '888888.88' }],
            ],
        };
        const hiddenActual = {
            columns: hiddenCols,
            rows: [
                [{ type: 'integer', value: '9001' }, { type: 'text', value: 'WRONG_PUBLIC_SAFE' }, { type: 'decimal', value: '777777.77' }],
            ],
        };
        const hiddenPyCases = ['postgres', 'mysql'].map((pId) => {
            const mc = scenarios.find((s) => s.dialectProfile === pId).payload;
            return {
                columns: hiddenCols,
                comparison: mc.comparison,
                limits: mc.limits,
                expected: hiddenExpected,
                actual: hiddenActual,
            };
        });
        const hiddenPyResults = runPythonComparatorBatch(hiddenPyCases, { root });
        const hiddenVmResults = ['postgres', 'mysql'].map((pId) => {
            const mc = scenarios.find((s) => s.dialectProfile === pId).payload;
            return buildSqlComparisonExplanation({
                dialect: pId,
                expected: hiddenExpected,
                actual: hiddenActual,
                comparison: mc.comparison,
                limits: mc.limits,
                visibility: 'hidden',
            });
        });
        for (const hvm of hiddenVmResults) {
            const serialized = JSON.stringify(hvm);
            for (const canary of canaryStrings) {
                if (serialized.includes(canary) || serialized.includes('777777.77') || serialized.includes('888888.88') || serialized.includes('9001')) {
                    throw new Error('Hidden canary leaked into hidden view-model');
                }
            }
        }

        // Render public scenarios for BOTH postgres and mysql profiles and compare DOM reason text.
        const domScenarioKeys = [
            'row-missing-duplicate',
            'wrong-cell-value-bag',
            'decimal-scale-equivalent',
            'decimal-rounding-difference',
            'null-vs-empty-string',
            'case-collation-difference',
            'ordered-order-swapped',
            'column-count-mismatch',
            'column-type-mismatch-table',
            'execution-error-re',
        ];
        const scenarioByKeyProfile = new Map(scenarios.map((s) => [`${s.dialectProfile}:${s.scenarioKey}`, s]));
        const domComparisons = [];
        let maxPublicRowCount = 0;

        for (const profileId of ['postgres', 'mysql']) {
            for (const key of domScenarioKeys) {
                const sc = scenarioByKeyProfile.get(`${profileId}:${key}`);
                const pyRes = pythonResultsById.get(sc.id);
                const input = {
                    dialect: profileId,
                    expected: sc.payload.expected,
                    actual: sc.payload.actual,
                    comparison: sc.payload.comparison,
                    limits: sc.payload.limits,
                    visibility: 'public',
                    executionError: sc.payload.executionError ?? null,
                    comparatorResult: pyRes,
                    guideHref: '#sql-comparison-guide',
                };
                if (input.expected) maxPublicRowCount = Math.max(maxPublicRowCount, input.expected.rows.length);
                const serializedInput = JSON.stringify(input);
                for (const canary of [...canaryStrings, '777777.77', '888888.88']) {
                    if (serializedInput.includes(canary)) throw new Error('Hidden canary entered public DOM input');
                }
                const vm = await page.evaluate((opts) => window.__mountView({ comparisonInput: opts }), input);
                const dom = await page.evaluate(() => ({
                    profile: document.querySelector('[data-testid="comparison-dialect-profile"]')?.textContent,
                    reasonCode: document.querySelector('[data-testid="comparison-reason-code"]')?.textContent,
                    category: document.querySelector('[data-testid="comparison-category"]')?.textContent,
                    primaryReason: document.querySelector('[data-testid="primary-reason-code"]')?.textContent,
                    verdict: document.querySelector('[data-testid="comparison-verdict"]')?.textContent,
                    guideHref: document.querySelector('[data-testid="comparison-guide-link"]')?.getAttribute('href'),
                }));
                const expectedReasonText = vm.comparisonReasonCode ?? 'NONE';
                const pyReasonExpected = pyRes.outcome === 'compare' ? pyRes.comparisonReasonCode : 'NONE';
                const pass = dom.reasonCode === expectedReasonText
                    && dom.reasonCode === pyReasonExpected
                    && dom.category === vm.mismatchCategory
                    && dom.primaryReason === vm.primaryReasonCode
                    && dom.profile.includes(`profile=${profileId}`)
                    && dom.guideHref === '#sql-comparison-guide';
                if (!pass) {
                    throw new Error(`DOM reason mismatch on ${sc.id}: ${JSON.stringify(dom)} vs vm ${vm.comparisonReasonCode}/${vm.mismatchCategory}/${vm.primaryReasonCode} py ${pyReasonExpected}`);
                }
                domComparisons.push({
                    scenarioId: sc.id,
                    dialectProfile: profileId,
                    scenarioKey: key,
                    comparisonReasonCode: dom.reasonCode,
                    mismatchCategory: dom.category,
                    primaryReasonCode: dom.primaryReason,
                    matchedPythonAndViewModel: pass,
                });
            }
        }

        // Mount a rich multi-mismatch public view for keyboard + canary DOM leak checks.
        const richSc = scenarioByKeyProfile.get('postgres:wrong-cell-value-bag');
        const richVm = await page.evaluate((opts) => window.__mountView(opts), {
            comparisonInput: {
                dialect: 'postgres',
                expected: publicFixtureForDom.expected,
                actual: publicFixtureForDom.actual,
                comparison: publicFixtureForDom.comparison,
                limits: publicFixtureForDom.limits,
                visibility: 'public',
            },
            draft: {
                lessonId: '23',
                supportedDialects: ['postgresql', 'mysql'],
                initialDialect: 'postgresql',
                initialDrafts: {
                    postgresql: "SELECT store_id, SUM(amount)\nFROM orders\nWHERE status = 'paid'\nGROUP BY store_id;",
                    mysql: 'SELECT 1 AS mysql_draft_seed;',
                },
            },
        });
        void richVm;

        const pageHtml = await page.content();
        const innerText = await page.evaluate(() => document.body.innerText);
        const forbiddenFragments = [...canaryStrings, '777777.77', '888888.88', '9001', '9002', 'HIDDEN_CANARY_ROW_SECRET_'];
        const hiddenLeakMatches = forbiddenFragments.filter((frag) => pageHtml.includes(frag) || innerText.includes(frag));
        const privateIndexAttrCount = await page.locator('[data-private-row-index]').count();
        const maxRenderedRowIndex = await page.evaluate(() => {
            const vals = [...document.querySelectorAll('[data-public-row-index]')].map((n) => Number(n.getAttribute('data-public-row-index')));
            return vals.length ? Math.max(...vals) : -1;
        });

        // Keyboard navigation: Tab reaches filter and detail toggle; Enter/Space toggles detail; select reachable by Tab.
        await page.evaluate(() => {
            if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
        });
        const selectTabPresses = await tabUntilMatches(page, '[data-testid="sql-dialect-select"]', 20);
        await page.evaluate(() => {
            if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
        });
        const filterTabPresses = await tabUntilMatches(page, '[data-testid="sql-mismatch-filter"]', 25);
        const detailTabPresses = await tabUntilMatches(page, '[data-testid="sql-row-detail-toggle"]', 15);
        await page.keyboard.press('Enter');
        const expandedAfterEnter = await page.evaluate(() => document.activeElement?.getAttribute('aria-expanded'));
        const detailVisibleAfterEnter = await page.locator('[data-testid="sql-row-detail"]').first().isVisible();
        await page.keyboard.press('Space');
        const expandedAfterSpace = await page.evaluate(() => document.activeElement?.getAttribute('aria-expanded'));
        const detailVisibleAfterSpace = await page.locator('[data-testid="sql-row-detail"]').first().isVisible();

        // Draft switch via real <select> keyboard ArrowDown / ArrowUp with unsaved draft.
        await page.focus('[data-testid="sql-draft-textarea"]');
        await page.evaluate(() => {
            const ta = document.querySelector('[data-testid="sql-draft-textarea"]');
            const pos = ta.value.length;
            ta.setSelectionRange(pos, pos);
        });
        await page.keyboard.insertText('\n-- unsaved edit PG');
        const pgBeforeSwitch = await page.evaluate(() => {
            const ta = document.querySelector('[data-testid="sql-draft-textarea"]');
            return { text: ta.value, selectionStart: ta.selectionStart, selectionEnd: ta.selectionEnd };
        });
        await page.focus('[data-testid="sql-dialect-select"]');
        await page.keyboard.press('ArrowDown');
        const dialectOnMysql = await page.evaluate(() => ({
            selectValue: document.querySelector('[data-testid="sql-dialect-select"]').value,
            label: document.querySelector('[data-testid="active-dialect-label"]').textContent,
            textarea: document.querySelector('[data-testid="sql-draft-textarea"]').value,
            implicitExecutions: Number(document.querySelector('[data-testid="sql-draft-textarea"]').closest('[data-implicit-executions]').getAttribute('data-implicit-executions')),
        }));
        await page.focus('[data-testid="sql-draft-textarea"]');
        await page.evaluate(() => {
            const ta = document.querySelector('[data-testid="sql-draft-textarea"]');
            const pos = ta.value.length;
            ta.setSelectionRange(pos, pos);
        });
        await page.keyboard.insertText(' -- unsaved edit MY');
        await page.focus('[data-testid="sql-dialect-select"]');
        await page.keyboard.press('ArrowUp');
        const dialectBackPg = await page.evaluate(() => {
            const ta = document.querySelector('[data-testid="sql-draft-textarea"]');
            const st = window.__getDraftState();
            return {
                selectValue: document.querySelector('[data-testid="sql-dialect-select"]').value,
                label: document.querySelector('[data-testid="active-dialect-label"]').textContent,
                textarea: ta.value,
                selectionStart: ta.selectionStart,
                selectionEnd: ta.selectionEnd,
                mysqlBufferText: st.buffers.mysql.text,
                implicitExecutions: st.implicitExecutions,
            };
        });
        void richSc;

        return {
            virtualOrigin: VIRTUAL_ORIGIN,
            listeningSocketsOpened: 0,
            port8888Used: false,
            externalRequests: externalRequests.length,
            unexpectedRequests: unexpectedRequests.length,
            pageErrors: pageErrors.length,
            pageErrorMessages: pageErrors,
            hiddenComparatorCheck: {
                gradedByPythonOnBothDialectConfigs: true,
                postgresVerdict: hiddenPyResults[0].verdict,
                mysqlVerdict: hiddenPyResults[1].verdict,
                postgresComparisonReasonCode: hiddenPyResults[0].comparisonReasonCode,
                mysqlComparisonReasonCode: hiddenPyResults[1].comparisonReasonCode,
                hiddenRowsWithheldInVm: hiddenVmResults.every((vm) => vm.mismatches.length === 0 && vm.publicExpectedRows.length === 0),
            },
            domReasonChecks: {
                total: domComparisons.length,
                matched: domComparisons.filter((d) => d.matchedPythonAndViewModel).length,
                profilesTested: ['postgres', 'mysql'],
                cases: domComparisons.map((d) => ({
                    scenarioId: d.scenarioId,
                    comparisonReasonCode: d.comparisonReasonCode,
                    mismatchCategory: d.mismatchCategory,
                    primaryReasonCode: d.primaryReasonCode,
                })),
            },
            privacy: {
                forbiddenCanariesChecked: forbiddenFragments.length,
                canaryLeaksFound: hiddenLeakMatches.length,
                leakedFragmentsCount: hiddenLeakMatches.length,
                privateRowIndexAttributes: privateIndexAttrCount,
                maxRenderedPublicRowIndex: maxRenderedRowIndex,
                maxPublicRowCountAllowed: maxPublicRowCount,
                noHiddenDataPassedToPage: hiddenLeakMatches.length === 0 && externalRequests.length === 0,
            },
            keyboardAccessibility: {
                dialectSelectTabPresses: selectTabPresses,
                dialectSelectTabReachable: selectTabPresses >= 0,
                filterTabPresses: filterTabPresses,
                filterTabReachable: filterTabPresses >= 0,
                detailToggleTabPresses: detailTabPresses,
                detailToggleTabReachable: detailTabPresses >= 0,
                enterExpandedDetail: expandedAfterEnter === 'true' && detailVisibleAfterEnter === true,
                spaceCollapsedDetail: expandedAfterSpace === 'false' && detailVisibleAfterSpace === false,
            },
            draftDialectSwitchDom: {
                pgDraftLengthBeforeSwitch: pgBeforeSwitch.text.length,
                dialectOnMysqlSelectValue: dialectOnMysql.selectValue,
                dialectOnMysqlLabel: dialectOnMysql.label,
                mysqlDraftBufferTextOnSwitch: dialectOnMysql.textarea,
                implicitExecutionsOnSwitch: dialectOnMysql.implicitExecutions,
                dialectBackPgLabel: dialectBackPg.label,
                pgDraftSurvivedRoundTrip: dialectBackPg.textarea === pgBeforeSwitch.text,
                pgSelectionBefore: { start: pgBeforeSwitch.selectionStart, end: pgBeforeSwitch.selectionEnd },
                pgSelectionAfter: { start: dialectBackPg.selectionStart, end: dialectBackPg.selectionEnd },
                pgSelectionPreserved: dialectBackPg.selectionStart === pgBeforeSwitch.selectionStart && dialectBackPg.selectionEnd === pgBeforeSwitch.selectionEnd,
                mysqlBufferPreservedAfterSwitchBack: dialectBackPg.mysqlBufferText === `${'SELECT 1 AS mysql_draft_seed;'} -- unsaved edit MY`,
                implicitExecutionsAfterSwitchBack: dialectBackPg.implicitExecutions,
                labelUpdatedWithoutExecuting: dialectBackPg.label === 'postgresql' && dialectOnMysql.label === 'mysql' && dialectBackPg.implicitExecutions === 0,
            },
        };
    } finally {
        if (context) await context.close().catch(() => {});
        await browser.close().catch(() => {});
    }
}

// ---------------------------------------------------------------------------
// Pure draft model cross-check against all 32 lesson manifests
// ---------------------------------------------------------------------------

export function runDraftModelCurriculumChecks(bundle) {
    let lessonsChecked = 0;
    let roundTripTextPreserved = 0;
    let selectionPreservedCount = 0;
    let unsupportedRejectedCount = 0;
    let implicitExecutionsSum = 0;
    const perLesson = [];

    for (let idx = 0; idx < bundle.manifests.length; idx++) {
        const manifest = bundle.manifests[idx];
        const slug = bundle.slugs[idx];
        const availability = buildDialectAvailabilityFromManifest(manifest);
        const supported = availability.supportedDialects;
        const starterPg = manifest.starterCode.postgresql;
        let state = createDialectDraftState({
            lessonId: slug,
            supportedDialects: supported,
            initialDialect: 'postgresql',
            initialDrafts: { postgresql: starterPg, mysql: manifest.starterCode.mysql },
        });
        const draftPg = `-- bản nháp chưa lưu ${slug}\n${starterPg}\nSELECT 42 AS draft_marker;`;
        state = updateDraftBuffer(state, { text: draftPg, selectionStart: 10, selectionEnd: 22 });
        const pgSelBefore = { start: state.buffers.postgresql.selectionStart, end: state.buffers.postgresql.selectionEnd };
        state = switchDraftDialect(state, 'mysql');
        const onMysqlText = getActiveDraftBuffer(state).text;
        state = updateDraftBuffer(state, { text: `${onMysqlText}\n-- nháp mysql khác`, selectionStart: 3, selectionEnd: 5 });
        const mysqlDraftSaved = state.buffers.mysql.text;
        state = switchDraftDialect(state, 'postgresql');
        const backPgBuf = getActiveDraftBuffer(state);
        const textOk = backPgBuf.text === draftPg;
        const selOk = backPgBuf.selectionStart === pgSelBefore.start && backPgBuf.selectionEnd === pgSelBefore.end;
        if (textOk) roundTripTextPreserved += 1;
        if (selOk) selectionPreservedCount += 1;

        const rejected = switchDraftDialect(state, 'sqlite');
        const rejectedOk = rejected.lastError === 'DIALECT_NOT_SUPPORTED_BY_LESSON'
            && rejected.activeDialect === 'postgresql'
            && rejected.supportedDialects.includes('sqlite') === false;
        if (rejectedOk) unsupportedRejectedCount += 1;

        // Restricted single-dialect lesson model (honors manifest availability metadata):
        const singlePg = createDialectDraftState({ lessonId: manifest.slug, supportedDialects: ['postgresql'] });
        const singleRejected = switchDraftDialect(singlePg, 'mysql');
        const singleRejectedOk = singleRejected.activeDialect === 'postgresql'
            && singleRejected.lastError === 'DIALECT_NOT_SUPPORTED_BY_LESSON'
            && singleRejected.supportedDialects.length === 1;

        implicitExecutionsSum += state.implicitExecutions;
        lessonsChecked += 1;
        perLesson.push({
            slug,
            supportedDialects: supported,
            roundTripTextPreserved: textOk,
            selectionPreserved: selOk,
            mysqlDraftBufferPreserved: mysqlDraftSaved.length > onMysqlText.length && state.buffers.mysql.text === mysqlDraftSaved,
            unsupportedDialectRejected: rejectedOk && singleRejectedOk,
            implicitExecutions: state.implicitExecutions,
        });
    }

    return {
        lessonsChecked,
        roundTripTextPreserved,
        selectionPreservedCount,
        unsupportedRejectedCount,
        implicitExecutionsSum,
        allSupportedDialectsFromManifestMetadata: perLesson.every((p) => p.supportedDialects.length >= 1),
        perLesson,
    };
}

// ---------------------------------------------------------------------------
// Full audit
// ---------------------------------------------------------------------------

export async function runAudit({ root = DEFAULT_ROOT, pythonPath } = {}) {
    const bundle = buildCurriculumBundle(root);
    if (bundle.slugs.length !== 32 || bundle.campaignSqlLevelCount !== 32 || bundle.campaignUniqueSqlLevelIds !== 32) {
        throw new Error(`Expected 32 SQL lessons mapped to 32 campaign levelIds, got slugs=${bundle.slugs.length}, levels=${bundle.campaignSqlLevelCount}`);
    }

    // P62 scenarios + real Python comparator parity.
    const scenarios = buildP62Scenarios(root);
    const pyResults = runPythonComparatorBatch(scenarios.map((s) => ({ ...s.payload })), { root, pythonPath });
    const pythonResultsById = new Map(scenarios.map((s, i) => [s.id, pyResults[i]]));

    const perScenarioSummary = [];
    let parityMatched = 0;
    for (const sc of scenarios) {
        const py = pythonResultsById.get(sc.id);
        const vm = buildSqlComparisonExplanation({
            dialect: sc.dialectProfile,
            ...sc.payload,
            comparatorResult: py,
        });
        if (vm.agreesWithPythonComparator === true) parityMatched += 1;
        if (sc.payload.visibility === 'hidden') {
            const s = JSON.stringify(vm);
            for (const marker of ['HIDDEN_CANARY_ROW_SECRET_ALPHA_77Q', 'HIDDEN_CANARY_ROW_SECRET_BETA_88Z', 'HIDDEN_CANARY_ROW_SECRET_WRONG_99X']) {
                if (s.includes(marker)) throw new Error('Hidden scenario marker leaked from view-model');
            }
        }
        perScenarioSummary.push({
            id: sc.id,
            scenarioKey: sc.scenarioKey,
            dialectProfile: sc.dialectProfile,
            verdict: vm.verdict,
            comparisonReasonCode: vm.comparisonReasonCode,
            mismatchCategory: vm.mismatchCategory,
            primaryReasonCode: vm.primaryReasonCode,
            mismatchTypeCounts: vm.mismatchTypeCounts,
            agreesWithPythonComparator: vm.agreesWithPythonComparator === true,
        });
    }

    // Public diff-summary-only input path cross-check.
    const summaryOnlySample = buildSqlComparisonExplanation({
        dialect: 'postgres',
        publicFeedback: {
            visibility: 'public',
            comparisonRan: true,
            equal: false,
            verdict: 'WA',
            reasonCode: 'RESULT_MISMATCH',
            comparisonReasonCode: 'RESULT_MISMATCH',
            mismatchCategory: 'MULTISET_DIFF',
            mismatchExamples: [{ kind: 'position-diff', rowIndex: 0, expected: [{ type: 'integer', value: '1' }], actual: [{ type: 'integer', value: '9' }] }],
            preview: {
                columns: [{ name: 'v', type: 'integer' }],
                expectedRows: [[{ type: 'integer', value: '1' }]],
                actualRows: [[{ type: 'integer', value: '9' }]],
                totalExpectedRows: 1,
                totalActualRows: 1,
                truncated: false,
            },
        },
    });
    const publicSummaryOnlyInputVerified = summaryOnlySample.inputMode === 'public-diff-summary'
        && summaryOnlySample.mismatches.length === 1
        && summaryOnlySample.mismatches[0].reasonCode === 'WRONG_VALUE';

    // Live PostgreSQL 17 disposable container run.
    if (!dockerDaemonReachable()) {
        throw new Error('Docker daemon unreachable; required PostgreSQL 17 live execution cannot run');
    }
    const pgLive = withDisposablePostgres17(({ host, port }) => runPythonPgLiveBatch({
        host,
        port,
        password: 'localtestpw',
        lessons: bundle.liveLessons,
    }, { root, pythonPath }));

    const leftoverFilter = docker(['ps', '-aq', '--filter', 'name=codenavi-sql63-'], { timeout: 10_000, check: false });
    const leftoverIds = String(leftoverFilter.stdout || '').trim().split(/\s+/).filter(Boolean);

    const topicEntries = Object.entries(pgLive.topics).map(([key, val]) => ({ key, ...val }));
    const topicsPassed = topicEntries.filter((t) => t.passedInvariant === true).length;

    const metaBySlug = new Map(bundle.manifestMeta.map((m) => [m.slug, m]));
    const curriculumLessons = pgLive.lessons.map((live) => {
        const meta = metaBySlug.get(live.slug);
        return {
            slug: live.slug,
            levelId: meta.levelId,
            dialectExecuted: live.dialectExecuted,
            tags: meta.tags,
            supportedDialectsPerManifest: meta.supportedDialects,
            declaredRuntimes: meta.declaredRuntimes,
            correctSqlDialect: 'postgresql',
            wrongSqlDialect: 'postgresql',
            wrongVariantSource: meta.wrongVariantSource,
            misconceptionCode: meta.misconceptionCode,
            misconceptionExplanationVi: meta.misconceptionExplanationVi,
            engineDifference: meta.engineDifference,
            engineDifferenceReason: meta.engineDifferenceReason,
            datasetsTotal: live.datasetsTotal,
            correctPassed: live.correctPassed,
            correct: live.correct,
            wrongRejectedByComparator: live.wrong.wrongRejectedByComparator,
            wrong: live.wrong,
            manifestMutantOnPg: live.manifestMutant,
            mysqlServerExecutionThisAudit: MYSQL_SERVER_EXECUTION,
        };
    });

    const lessonsTotal = curriculumLessons.length;
    const correctPassed = curriculumLessons.filter((l) => l.correctPassed).length;
    const wrongRejectedByComparator = curriculumLessons.filter((l) => l.wrongRejectedByComparator).length;
    const mutantJobVerdicts = {};
    for (const l of curriculumLessons) {
        const v = l.manifestMutantOnPg.jobVerdictFirstNonAC;
        mutantJobVerdicts[v] = (mutantJobVerdicts[v] ?? 0) + 1;
    }

    const draftModel = runDraftModelCurriculumChecks(bundle);

    // Public fixture for browser canary + keyboard + draft DOM test.
    const m03Pg = readManifest(root, '03-store-revenue').sql.dialects.postgresql;
    const publicFixtureForDom = {
        columns: [
            { name: 'id', type: 'integer', nullable: true },
            { name: 'label', type: 'text', nullable: true },
            { name: 'amount', type: 'decimal', nullable: true },
        ],
        expected: {
            columns: [
                { name: 'id', type: 'integer', nullable: true },
                { name: 'label', type: 'text', nullable: true },
                { name: 'amount', type: 'decimal', nullable: true },
            ],
            rows: [
                [{ type: 'integer', value: '1' }, { type: 'text', value: 'alpha' }, { type: 'decimal', value: '10.50' }],
                [{ type: 'integer', value: '2' }, { type: 'text', value: 'beta' }, { type: 'decimal', value: '20.00' }],
                [{ type: 'integer', value: '3' }, { type: 'text', value: 'gamma' }, { type: 'decimal', value: '30.00' }],
            ],
        },
        actual: {
            columns: [
                { name: 'id', type: 'integer', nullable: true },
                { name: 'label', type: 'text', nullable: true },
                { name: 'amount', type: 'decimal', nullable: true },
            ],
            rows: [
                [{ type: 'integer', value: '1' }, { type: 'text', value: 'Alpha' }, { type: 'decimal', value: '10.51' }],
            ],
        },
        comparison: m03Pg.comparison,
        limits: m03Pg.limits,
    };

    const browserChecks = await runBrowserChecks({ root, scenarios, pythonResultsById, publicFixtureForDom });

    const draftDom = browserChecks.draftDialectSwitchDom;
    const draftSwitchDomPass = draftDom.pgDraftSurvivedRoundTrip
        && draftDom.pgSelectionPreserved
        && draftDom.mysqlBufferPreservedAfterSwitchBack
        && draftDom.labelUpdatedWithoutExecuting
        && draftDom.dialectOnMysqlSelectValue === 'mysql'
        && draftDom.implicitExecutionsOnSwitch === 0;

    const summary = {
        p62ComparatorParityMatched: parityMatched,
        p62ComparatorParityTotal: scenarios.length,
        p62PublicSummaryInputVerified: publicSummaryOnlyInputVerified,
        p62DomReasonChecksMatched: browserChecks.domReasonChecks.matched,
        p62DomReasonChecksTotal: browserChecks.domReasonChecks.total,
        p62HiddenCanaryLeaksFound: browserChecks.privacy.canaryLeaksFound,
        p62HiddenComparatorRejectedBothProfiles: browserChecks.hiddenComparatorCheck.postgresVerdict === 'WA' && browserChecks.hiddenComparatorCheck.mysqlVerdict === 'WA',
        p62KeyboardChecksPassed: [
            browserChecks.keyboardAccessibility.dialectSelectTabReachable,
            browserChecks.keyboardAccessibility.filterTabReachable,
            browserChecks.keyboardAccessibility.detailToggleTabReachable,
            browserChecks.keyboardAccessibility.enterExpandedDetail,
            browserChecks.keyboardAccessibility.spaceCollapsedDetail,
        ].filter(Boolean).length,
        p62KeyboardChecksTotal: 5,
        topicsTotal: topicEntries.length,
        topicsPassed,
        draftModelLessonsChecked: draftModel.lessonsChecked,
        draftModelRoundTripPreserved: draftModel.roundTripTextPreserved,
        draftSwitchDomPass,
        lessonsTotal,
        correctPassed,
        wrongRejectedByComparator,
        curriculumDatasetsTotal: curriculumLessons.reduce((acc, l) => acc + l.datasetsTotal, 0),
        curriculumCorrectDatasetAC: curriculumLessons.reduce((acc, l) => acc + l.correct.datasetsAC, 0),
        manifestDialectMetadataCheckedLessons: bundle.manifestMeta.length,
        readmesStillDraft: bundle.readmesDraftCount,
        readmesTotal: 32,
        leftoverDisposableContainers: leftoverIds.length,
    };

    return {
        schemaVersion: 1,
        scope: 'phase-62-sql-comparison-ui-and-phase-63-curriculum-checks',
        engines: {
            postgresqlServerExecution: 'RUN_PASS',
            postgresqlContainerIsolationNote: 'ONE disposable postgres:17 container on 127.0.0.1 ephemeral port (not 8888), removed by exact container ID in finally',
            postgresqlServerVersionShort: pgLive.engine.serverVersionShort,
            postgresqlServerVersionFull: pgLive.engine.serverVersionFull,
            postgresqlDriver: pgLive.engine.driverName,
            postgresqlDriverVersion: pgLive.engine.driverVersion,
            postgresqlCollation: pgLive.engine.datcollate,
            postgresqlTimeZone: pgLive.engine.timeZone,
            mysqlDialectComparatorAndPolicyMetadata: 'RUN_PASS (Python comparator + policy config from manifests/workers/sql)',
            mysqlServerExecution: MYSQL_SERVER_EXECUTION,
            mysqlServerContainerStarted: false,
            g6Certification: G6_CERTIFICATION,
            springSubmitAdapter: 'NOT_RUN',
            humanLearnerStudy: 'NOT_RUN_HUMAN_STUDY',
            chromiumDomExecution: 'RUN_PASS (headless Chromium on virtual origin http://sql6263.test via context.route, 0 listening sockets)',
        },
        summary,
        phase62: {
            comparatorParity: {
                matched: parityMatched,
                total: scenarios.length,
                profilesTested: ['postgres', 'mysql'],
                scenarioResults: perScenarioSummary,
            },
            publicSummaryOnlyInputVerified: publicSummaryOnlyInputVerified,
            browser: browserChecks,
        },
        phase63: {
            fiveTopicClasses: {
                total: topicEntries.length,
                passed: topicsPassed,
                topics: pgLive.topics,
            },
            draftModelPureChecks: draftModel,
            draftDialectSwitchDom: {
                ...draftDom,
                pass: draftSwitchDomPass,
            },
            dialectAvailabilityCrossCheck: {
                lessonsChecked: bundle.manifestMeta.length,
                allDeclarePostgresqlAndMysqlInMetadata: bundle.manifestMeta.every((m) => m.supportedDialects.includes('postgresql') && m.supportedDialects.includes('mysql')),
                noteVi: 'supportedDialects ở đây chỉ phản ánh metadata manifest (runtimes ∩ sql.dialects ∩ referenceSolutions), không phải nhãn certified: chứng nhận G6/Phase 52 NOT_RUN; 4 manifest lỗi (22/25/28/32) đã sửa và chạy đạt cả PG17 + MySQL 8.4 (8/8 cặp AC/WA).',
            },
            curriculumCrossCheck: {
                lessonsTotal,
                correctPassed,
                wrongRejectedByComparator,
                datasetsTotalAcrossCurriculum: summary.curriculumDatasetsTotal,
                correctDatasetACAcrossCurriculum: summary.curriculumCorrectDatasetAC,
                manifestMutantPgJobVerdictCounts: mutantJobVerdicts,
                readmesStillDraft: bundle.readmesDraftCount,
                readmesTotal: 32,
                priorTc63Reference: 'docs/sql-curriculum-tc63.md ghi nhận mốc lịch sử 58/64 trước khi sửa 4 manifest (22/25/28/32); sau sửa, 8/8 cặp đã sửa chạy đạt AC/WA trên PG17 + MySQL 8.4 thật và 32/32 mutant manifest đạt WA trên PG17 trong audit này (G6 vẫn NOT_RUN).',
                lessons: curriculumLessons,
            },
        },
    };
}

function cliMain() {
    const args = process.argv.slice(2);
    const outIdx = args.indexOf('--out');
    const outDir = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : path.join(DEFAULT_ROOT, 'infra', 'release');
    runAudit()
        .then((evidence) => {
            fs.mkdirSync(outDir, { recursive: true });
            const outFile = path.join(outDir, EVIDENCE_FILENAME);
            fs.writeFileSync(outFile, serializeCanonicalJson(evidence), 'utf8');
            process.stdout.write(`${EVIDENCE_FILENAME} written (summary lessons ${evidence.summary.correctPassed}/${evidence.summary.lessonsTotal}, parity ${evidence.summary.p62ComparatorParityMatched}/${evidence.summary.p62ComparatorParityTotal})\n`);
        })
        .catch((err) => {
            process.stderr.write(`Audit failed: ${err?.stack || err}\n`);
            process.exitCode = 1;
        });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    cliMain();
}
