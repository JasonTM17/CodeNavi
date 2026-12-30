/**
 * Phase 61 / TC-61 — Pure offline model for COUNT(*)/COUNT(col), RANK vs ROW_NUMBER,
 * ROWS vs RANGE window frames on missing dates, median on odd/even sets, SQL 3-valued logic,
 * integer division differences and unverified-timezone guards.
 *
 * Browser-safe: no node:* imports, no process.env, no DOM, no Date parsing guesses.
 * NULL is never silently replaced by 0; naive datetimes are never silently assigned UTC.
 */

export const THREE_VALUED = Object.freeze({
    TRUE: 'TRUE',
    FALSE: 'FALSE',
    UNKNOWN: 'UNKNOWN',
});

export const COUNT_FIXTURE = Object.freeze([
    Object.freeze({ id: 1, v: 10 }),
    Object.freeze({ id: 2, v: null }),
    Object.freeze({ id: 3, v: 10 }),
]);

export const TIE_FIXTURE = Object.freeze([
    Object.freeze({ id: 1, score: 90, label: 'học viên 1' }),
    Object.freeze({ id: 2, score: 90, label: 'học viên 2' }),
    Object.freeze({ id: 3, score: 75, label: 'học viên 3' }),
]);

export const MISSING_DATE_FIXTURE = Object.freeze([
    Object.freeze({ day: 1, occurred_on: '2026-01-01', amount: 10 }),
    Object.freeze({ day: 2, occurred_on: '2026-01-02', amount: 20 }),
    Object.freeze({ day: 5, occurred_on: '2026-01-05', amount: 50 }),
]);

export function isSqlNull(value) {
    return value === null || value === undefined;
}

export function sqlEquals(a, b) {
    if (isSqlNull(a) || isSqlNull(b)) return THREE_VALUED.UNKNOWN;
    return a === b ? THREE_VALUED.TRUE : THREE_VALUED.FALSE;
}

export function sqlNot(value) {
    if (value === THREE_VALUED.TRUE) return THREE_VALUED.FALSE;
    if (value === THREE_VALUED.FALSE) return THREE_VALUED.TRUE;
    return THREE_VALUED.UNKNOWN;
}

export function sqlCoalesce(...args) {
    for (const arg of args) if (!isSqlNull(arg)) return arg;
    return null; // never substitute 0 implicitly
}

/**
 * WHERE keeps rows ONLY when predicate truth is TRUE; FALSE and UNKNOWN both drop the row.
 */
export function whereFilterThreeValued(rows, predicate) {
    const trace = rows.map((row) => {
        const truth = predicate(row);
        const normalized = truth === true ? THREE_VALUED.TRUE : truth === false ? THREE_VALUED.FALSE : truth;
        return { rowId: row.id ?? null, truth: normalized, kept: normalized === THREE_VALUED.TRUE };
    });
    return {
        keptRows: rows.filter((_, i) => trace[i].kept).map((r) => ({ ...r })),
        keptCount: trace.filter((t) => t.kept).length,
        trace,
    };
}

export function countAggregates(rows = COUNT_FIXTURE, column = 'v') {
    let countColumn = 0;
    const distinctNonNull = new Set();
    for (const row of rows) {
        if (!isSqlNull(row[column])) {
            countColumn += 1;
            distinctNonNull.add(row[column]);
        }
    }
    return {
        countStar: rows.length,
        countColumn,
        countDistinctNonNull: distinctNonNull.size,
        column,
        rowCount: rows.length,
    };
}

function compareScalar(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
}

function makeComparator(specs) {
    return (a, b) => {
        for (const spec of specs) {
            const cmp = compareScalar(a[spec.column], b[spec.column]) * (spec.direction === 'desc' ? -1 : 1);
            if (cmp !== 0) return cmp;
        }
        return 0;
    };
}

/**
 * RANK vs ROW_NUMBER on tied data.
 *
 * Important SQL truth modeled explicitly:
 * - `RANK() OVER (ORDER BY score DESC)` keeps peer ties together -> [1, 1, 3].
 * - `ROW_NUMBER() OVER (ORDER BY score DESC, id ASC)` separates every row deterministically -> [1, 2, 3].
 * - Adding the tie-breaker ONLY to presentation sorting (or to ROW_NUMBER) keeps RANK groups intact.
 * - Putting the tie-breaker INSIDE `RANK() OVER (ORDER BY score DESC, id ASC)` DOES break RANK ties
 *   in real PostgreSQL/MySQL — also computed here as `rankIfTieBreakerInsideOver` and documented.
 */
export function rankAndRowNumber(rows = TIE_FIXTURE, {
    scoreColumn = 'score',
    direction = 'desc',
    tieBreakerColumn = 'id',
    tieBreakerDirection = 'asc',
} = {}) {
    const rankSpecs = [{ column: scoreColumn, direction }];
    const displaySpecs = tieBreakerColumn
        ? [...rankSpecs, { column: tieBreakerColumn, direction: tieBreakerDirection }]
        : [...rankSpecs];

    const indexed = rows.map((r, index) => ({ ...r, __inputIndex: index }));
    const rankComparator = makeComparator(rankSpecs);
    const displayComparator = makeComparator(displaySpecs);

    // Presentation order: order by rank keys, break ties by tie-breaker for display stability only.
    const ordered = [...indexed].sort((a, b) => {
        const cmp = displayComparator(a, b);
        return cmp !== 0 ? cmp : a.__inputIndex - b.__inputIndex;
    });

    const ranks = [];
    let currentRank = 1;
    for (let i = 0; i < ordered.length; i++) {
        if (i > 0 && rankComparator(ordered[i - 1], ordered[i]) !== 0) currentRank = i + 1;
        ranks.push(currentRank);
    }

    const rowNumbers = ordered.map((_, i) => i + 1);
    const rankIfTieBreakerInsideOver = [];
    const overComparatorWithTie = makeComparator(displaySpecs);
    let overRank = 1;
    for (let i = 0; i < ordered.length; i++) {
        if (i > 0 && overComparatorWithTie(ordered[i - 1], ordered[i]) !== 0) overRank = i + 1;
        rankIfTieBreakerInsideOver.push(overRank);
    }

    const hasPeerTies = ranks.some((r, i) => i > 0 && r === ranks[i - 1]);

    return {
        rows: ordered.map((r, i) => {
            const { __inputIndex, ...clean } = r;
            void __inputIndex;
            return {
                ...clean,
                rank: ranks[i],
                rowNumber: rowNumbers[i],
                rankIfTieBreakerInsideOver: rankIfTieBreakerInsideOver[i],
            };
        }),
        rankValues: ranks,
        rowNumbers,
        rankIfTieBreakerInsideOver,
        hasPeerTies,
        tieBreakerPlacement: 'display-and-row_number-only',
        rowNumberWithoutTieBreakerIsDeterministic: !hasPeerTies,
        explanation: 'Thêm tie-breaker vào sắp xếp trình bày (và vào ORDER BY của ROW_NUMBER) giúp thứ tự ổn định và tách vị trí ROW_NUMBER, nhưng không phá nhóm đồng hạng của RANK vì RANK vẫn tính OVER (ORDER BY score DESC). Nếu đưa tie-breaker thẳng vào OVER của RANK thì theo SQL thật RANK cũng tách hạng (xem rankIfTieBreakerInsideOver).',
    };
}

export function computeRowsFrameAtIndex(rows, index, precedingCount = 2) {
    const startIndex = Math.max(0, index - precedingCount);
    const endIndex = index;
    const frame = rows.slice(startIndex, endIndex + 1);
    return {
        frameKind: 'ROWS',
        anchorIndex: index,
        anchorDay: rows[index].day,
        startIndex,
        endIndex,
        precedingCount,
        rowCount: frame.length,
        daysInFrame: frame.map((r) => r.day),
        valuesInFrame: frame.map((r) => r.amount),
        boundaryState: index - precedingCount < 0 ? 'clipped-at-start' : 'full-size',
    };
}

export function computeRangeFrameAtDay(rows, targetDay, precedingDays = 2, valueColumn = 'amount') {
    const low = targetDay - precedingDays;
    const high = targetDay;
    const matched = rows.filter((r) => r.day >= low && r.day <= high);
    return {
        frameKind: 'RANGE',
        intervalSqlUnit: `${precedingDays} DAY`,
        anchorDay: targetDay,
        rangeStartInclusive: low,
        rangeEndInclusive: high,
        rowCount: matched.length,
        daysInFrame: matched.map((r) => r.day),
        valuesInFrame: matched.map((r) => r[valueColumn]),
        boundaryState: 'logical-interval-range',
        medianInFrame: median(matched.map((r) => r[valueColumn])).median,
    };
}

export function windowFrameScenario({ precedingRows = 2, precedingDays = 2, targetDay = 5, rows = MISSING_DATE_FIXTURE } = {}) {
    const ordered = [...rows].sort((a, b) => a.day - b.day);
    const targetIndex = ordered.findIndex((r) => r.day === targetDay);
    const rowsFramesPerRow = ordered.map((_, i) => computeRowsFrameAtIndex(ordered, i, precedingRows));
    const rangeFramesPerRow = ordered.map((r) => computeRangeFrameAtDay(ordered, r.day, precedingDays));

    const rowsAtTarget = targetIndex >= 0 ? computeRowsFrameAtIndex(ordered, targetIndex, precedingRows) : null;
    const rangeAtTarget = computeRangeFrameAtDay(ordered, targetDay, precedingDays);

    // Inclusive boundary probe: adding day 3 to the fixture proves RANGE [3..5] includes day 3.
    const withDay3 = [...ordered.filter((r) => r.day !== 3), { day: 3, occurred_on: '2026-01-03', amount: 30 }]
        .sort((a, b) => a.day - b.day);
    const rangeWithDay3 = computeRangeFrameAtDay(withDay3, targetDay, precedingDays);

    return {
        fixtureDays: ordered.map((r) => r.day),
        rowsSpec: `ROWS BETWEEN ${precedingRows} PRECEDING AND CURRENT ROW`,
        rangeSpec: `RANGE BETWEEN INTERVAL '${precedingDays}' DAY PRECEDING AND CURRENT ROW`,
        rowsAtTarget,
        rangeAtTarget,
        rowsFramesPerRow,
        rangeFramesPerRow,
        boundaryInclusiveProbeWithDay3: {
            days: withDay3.map((r) => r.day),
            rangeFrame: rangeWithDay3,
            includesLowerBoundaryDay3: rangeWithDay3.daysInFrame.includes(3),
        },
        contrastSummary: 'ROWS đếm số hàng vật lý trước mốc hiện tại (3 hàng gần nhất nhìn thấy ngày 1, 2, 5), còn RANGE đếm theo khoảng giá trị ngày (ngày 3–5 trên dãy 1, 2, 5 chỉ chứa hàng ngày 5 → 1 hàng). 3 hàng khác 3 ngày.',
    };
}

export function median(values, { ignoreNulls = true } = {}) {
    const input = [...values];
    const nullCount = input.filter(isSqlNull).length;
    if (!ignoreNulls && nullCount > 0) {
        return { median: null, countUsed: 0, parity: 'null-present', nullsIgnored: 0, nullPolicy: 'strict-no-implicit-zero' };
    }
    const numeric = input.filter((v) => !isSqlNull(v)).map(Number);
    if (numeric.length === 0) {
        return { median: null, countUsed: 0, parity: 'empty', nullsIgnored: nullCount, nullPolicy: 'ignore-null-never-zero' };
    }
    const sorted = [...numeric].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) {
        return {
            median: sorted[mid],
            countUsed: sorted.length,
            parity: 'odd-middle',
            middleIndex: mid,
            lowerMiddle: null,
            upperMiddle: null,
            nullsIgnored: nullCount,
            nullPolicy: 'ignore-null-never-zero',
        };
    }
    const lower = sorted[mid - 1];
    const upper = sorted[mid];
    return {
        median: (lower + upper) / 2,
        countUsed: sorted.length,
        parity: 'even-mean',
        middleIndex: mid - 1,
        lowerMiddle: lower,
        upperMiddle: upper,
        nullsIgnored: nullCount,
        nullPolicy: 'ignore-null-never-zero',
    };
}

export function medianScenario() {
    return {
        odd: median([5, 1, 9]),
        even: median([1, 2, 8, 9]),
        withNullNeverZero: median([10, null, 20, 30]), // values 10,20,30 -> median 20, NOT (0+10+20+30)/4
        allNull: median([null, null]),
        frameOddBoundaryDay1: median([10]),
        frameEvenBoundaryDay2: median([10, 20]),
        frameOddAtDay5: median([10, 20, 50]),
    };
}

export function integerDivisionModel(a = 1, b = 2, dialect = 'postgresql', operator = '/') {
    if (operator === 'DIV') {
        const v = Math.trunc(a / b);
        return {
            dialect,
            operator: 'DIV',
            supported: dialect === 'mysql',
            value: dialect === 'mysql' ? v : null,
            valueString: dialect === 'mysql' ? String(v) : null,
            type: dialect === 'mysql' ? 'integer' : 'syntax-error',
            expectedSqlNote: dialect === 'postgresql' ? 'PostgreSQL does not support DIV keyword (syntax error RE).' : null,
        };
    }
    if (dialect === 'postgresql') {
        const truncated = Math.trunc(a / b);
        return { dialect, operator: '/', supported: true, value: truncated, valueString: String(truncated), type: 'integer' };
    }
    if (dialect === 'mysql') {
        // MySQL '/' on integers produces DECIMAL with div_precision_increment = 4 fractional digits.
        const sign = a * b < 0 ? '-' : '';
        const num = BigInt(a) * 10000n;
        const den = BigInt(b);
        let q = (num < 0n ? -num : num) / (den < 0n ? -den : den);
        const rem = (num < 0n ? -num : num) % (den < 0n ? -den : den);
        const absDen = den < 0n ? -den : den;
        if (rem * 2n >= absDen) q += 1n;
        const s = q.toString().padStart(5, '0');
        const whole = s.slice(0, -4);
        const frac = s.slice(-4);
        const exact = `${sign}${whole}.${frac}`;
        return { dialect, operator: '/', supported: true, value: Number(exact), valueString: exact, type: 'decimal', divPrecisionIncrement: 4 };
    }
    throw new Error(`UNSUPPORTED_DIALECT:${dialect}`);
}

export function dialectWindowRangeSql() {
    return {
        postgresql: {
            fullSql: "SELECT d, COUNT(*) OVER (ORDER BY d RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d",
            frameClause: "RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW",
            intervalLiteralQuoted: true,
            intervalToken: "INTERVAL '2' DAY",
            orderByExpr: 'd',
            fallbackOrderByExprIfDriverNeedsTimestamp: 'd::timestamp',
            unquotedIntervalNote: 'PostgreSQL 17 yêu cầu chuỗi literal sau INTERVAL: INTERVAL 2 DAY (không nháy) bị từ chối với SQLSTATE 42601 (đo trên PG 17.12).',
        },
        mysql: {
            fullSql: 'SELECT d, COUNT(*) OVER (ORDER BY d RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d',
            shortHandFullSql: 'SELECT d, COUNT(*) OVER (ORDER BY d RANGE INTERVAL 2 DAY PRECEDING) AS n FROM events ORDER BY d',
            frameClause: 'RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW',
            shortHandFrameClause: 'RANGE INTERVAL 2 DAY PRECEDING',
            intervalLiteralQuoted: false,
            intervalToken: 'INTERVAL 2 DAY',
            orderByExpr: 'd',
            notes: 'MySQL chấp nhận cả INTERVAL 2 DAY (không nháy, chuẩn phổ biến) lẫn INTERVAL \'2\' DAY (đã đo MySQL 8.4.13 chạy được); MySQL từ chối ORDER BY CAST(d AS TIMESTAMP) trong RANGE INTERVAL (SQLSTATE 42000).',
        },
    };
}

/**
 * 3-valued logic trap model (c) on PG17 / MySQL 8.4 (identical SQL standard semantics).
 */
export function threeValuedLogicScenario() {
    const rows = [
        { id: 1, a: null, b: null },
        { id: 2, a: 5, b: 5 },
        { id: 3, a: 5, b: 7 },
    ];
    const compared = rows.map((r) => ({ ...r, eqTruth: sqlEquals(r.a, r.b) }));
    const filtered = whereFilterThreeValued(rows, (r) => sqlEquals(r.a, r.b));
    const filteredWhereUnknownLiteral = whereFilterThreeValued(rows, () => THREE_VALUED.UNKNOWN);
    return {
        nullEqualsNull: sqlEquals(null, null),
        nullEqualsZero: sqlEquals(null, 0),
        compared,
        whereABEquals: {
            keptIds: filtered.keptRows.map((r) => r.id),
            keptCount: filtered.keptCount,
            trace: filtered.trace,
        },
        whereConstantUnknownKeepsZeroRows: filteredWhereUnknownLiteral.keptCount === 0,
        coalesce: {
            nullAndLiteral: sqlCoalesce(null, 'N/A'),
            twoNullsStaysNull: sqlCoalesce(null, null),
            nullAndExplicitZero: sqlCoalesce(null, 0),
            modelNeverAutoCoalescesToZero: true,
        },
    };
}

function daysFromCivil(y, m, d) {
    const yy = y - (m <= 2 ? 1 : 0);
    const era = Math.floor(yy / 400);
    const yoe = yy - era * 400;
    const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

function pad(n, width = 2) {
    return String(Math.abs(n)).padStart(width, '0');
}

function formatUtcFromEpochSeconds(epochSeconds, micros = 0) {
    const days = Math.floor(epochSeconds / 86400);
    const remSec = epochSeconds - days * 86400;
    const z = days + 719468;
    const era = Math.floor((z >= 0 ? z : z - 146096) / 146097);
    const doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const y = yoe + era * 400;
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
    const mp = Math.floor((5 * doy + 2) / 153);
    const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
    const m = mp + (mp < 10 ? 3 : -9);
    const year = y + (m <= 2 ? 1 : 0);
    const hh = Math.floor(remSec / 3600);
    const mm = Math.floor((remSec % 3600) / 60);
    const ss = remSec % 60;
    const frac = micros ? `.${pad(micros, 6)}` : '';
    return `${year < 0 ? '-' : ''}${pad(year, 4)}-${pad(m)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}${frac}Z`;
}

function parseOffsetMinutes(text) {
    if (text === 'Z' || text === 'z') return 0;
    const m = /^([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (!m) return null;
    const minutes = Number(m[2]) * 60 + Number(m[3]);
    return m[1] === '-' ? -minutes : minutes;
}

/**
 * Never normalizes a timezone-less datetime without an explicit timezone.
 * Returns `timezoneRequired: true, unverifiedTimezone: true` instead of guessing UTC.
 */
export function inspectTimestampTimezone({ value, timezone = null } = {}) {
    if (value === null || value === undefined) {
        return {
            isNull: true,
            input: value ?? null,
            normalizedIso: null,
            timezoneRequired: false,
            unverifiedTimezone: false,
            coercedNullToZero: false,
        };
    }
    if (typeof value !== 'string') throw new Error('TIMESTAMP_MUST_BE_STRING_OR_NULL');
    const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(\.\d+)?(Z|[+-]\d{2}:\d{2}(?::\d{2})?)?$/.exec(value.trim());
    if (!m) {
        return {
            isNull: false,
            input: value,
            normalizedIso: null,
            timezoneRequired: false,
            unverifiedTimezone: true,
            reasonCode: 'UNRECOGNIZED_TIMESTAMP_FORMAT',
            coercedNullToZero: false,
        };
    }
    const [, ys, mos, ds, hs, mins, ss = '0', frac = '', inlineOffset] = m;
    const micros = frac ? Number(frac.slice(1).padEnd(6, '0').slice(0, 6)) : 0;
    const localDays = daysFromCivil(Number(ys), Number(mos), Number(ds));
    const localEpochSec = localDays * 86400 + Number(hs) * 3600 + Number(mins) * 60 + Number(ss);

    const inlineOffsetMinutes = inlineOffset ? parseOffsetMinutes(inlineOffset) : null;
    if (inlineOffset && inlineOffsetMinutes !== null) {
        return {
            isNull: false,
            input: value,
            normalizedIso: formatUtcFromEpochSeconds(localEpochSec - inlineOffsetMinutes * 60, micros),
            timezoneRequired: false,
            unverifiedTimezone: false,
            timezoneSource: 'inline-offset',
            coercedNullToZero: false,
        };
    }

    if (!timezone) {
        return {
            isNull: false,
            input: value,
            normalizedIso: null,
            timezoneRequired: true,
            unverifiedTimezone: true,
            reasonCode: 'MISSING_TIMEZONE_NO_ASSUMPTION',
            coercedNullToZero: false,
        };
    }

    const explicitOffsetMinutes = timezone === 'UTC' || timezone === 'Etc/UTC' || timezone === '+00:00'
        ? 0
        : parseOffsetMinutes(timezone);
    if (explicitOffsetMinutes === null) {
        return {
            isNull: false,
            input: value,
            normalizedIso: null,
            timezoneRequired: true,
            unverifiedTimezone: true,
            timezoneProvided: timezone,
            reasonCode: 'NAMED_TIMEZONE_OFFSET_UNVERIFIED_OFFLINE',
            coercedNullToZero: false,
        };
    }
    return {
        isNull: false,
        input: value,
        normalizedIso: formatUtcFromEpochSeconds(localEpochSec - explicitOffsetMinutes * 60, micros),
        timezoneRequired: false,
        unverifiedTimezone: false,
        timezoneSource: 'explicit-timezone-parameter',
        coercedNullToZero: false,
    };
}
