/**
 * Phase 60 / TC-60 — Pure offline model for LEFT JOIN, ON vs WHERE filtering,
 * NULL-padded rows, cardinality explosion (1:N / M:N), NOT IN NULL trap vs NOT EXISTS,
 * and curated-only lineage.
 *
 * Browser-safe: no node:* imports, no process.env, no DOM, no network.
 */

export const SQL_TRUTH = Object.freeze({
    TRUE: 'TRUE',
    FALSE: 'FALSE',
    UNKNOWN: 'UNKNOWN',
});

export const CUSTOMERS_FIXTURE = Object.freeze([
    Object.freeze({ customer_id: 1, code: 'A', name: 'Khách A', color: '#2563eb', symbol: '●' }),
    Object.freeze({ customer_id: 2, code: 'B', name: 'Khách B', color: '#d97706', symbol: '▲' }),
    Object.freeze({ customer_id: 3, code: 'C', name: 'Khách C', color: '#059669', symbol: '■' }),
]);

export const ORDERS_FIXTURE = Object.freeze([
    Object.freeze({ order_id: 101, customer_id: 1, status: 'paid', amount: 100 }),
    Object.freeze({ order_id: 102, customer_id: 1, status: 'paid', amount: 150 }),
    Object.freeze({ order_id: 103, customer_id: 2, status: 'pending', amount: 70 }),
]);

// 3-valued logic primitives (SQL:1999 / PostgreSQL / MySQL)
export function sqlNot(value) {
    if (value === SQL_TRUTH.TRUE) return SQL_TRUTH.FALSE;
    if (value === SQL_TRUTH.FALSE) return SQL_TRUTH.TRUE;
    return SQL_TRUTH.UNKNOWN;
}

export function sqlAnd(left, right) {
    if (left === SQL_TRUTH.FALSE || right === SQL_TRUTH.FALSE) return SQL_TRUTH.FALSE;
    if (left === SQL_TRUTH.TRUE && right === SQL_TRUTH.TRUE) return SQL_TRUTH.TRUE;
    return SQL_TRUTH.UNKNOWN;
}

export function sqlOr(left, right) {
    if (left === SQL_TRUTH.TRUE || right === SQL_TRUTH.TRUE) return SQL_TRUTH.TRUE;
    if (left === SQL_TRUTH.FALSE && right === SQL_TRUTH.FALSE) return SQL_TRUTH.FALSE;
    return SQL_TRUTH.UNKNOWN;
}

export function sqlEquals(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) return SQL_TRUTH.UNKNOWN;
    return a === b ? SQL_TRUTH.TRUE : SQL_TRUTH.FALSE;
}

export function sqlIn(value, candidates) {
    if (!Array.isArray(candidates) || candidates.length === 0) return SQL_TRUTH.FALSE;
    let hasUnknown = value === null || value === undefined;
    for (const candidate of candidates) {
        const eq = sqlEquals(value, candidate);
        if (eq === SQL_TRUTH.TRUE) return SQL_TRUTH.TRUE;
        if (eq === SQL_TRUTH.UNKNOWN) hasUnknown = true;
    }
    return hasUnknown ? SQL_TRUTH.UNKNOWN : SQL_TRUTH.FALSE;
}

function nonNull(value) {
    return value !== null && value !== undefined;
}

/**
 * LEFT JOIN customers → orders on customer_id with `paidConditionAt`:
 * - 'on'    : ON c.customer_id = o.customer_id AND o.status = 'paid'   (TC-60 ON variant)
 * - 'where' : LEFT JOIN ... ON c.customer_id = o.customer_id WHERE o.status = 'paid'
 * - 'none'  : plain LEFT JOIN ... ON c.customer_id = o.customer_id
 *
 * Every result row carries:
 *  - `nullExtended: true` iff SQL padded the right side with NULLs because ON found no match
 *  - `leftLabel` / `rightLabel` / `pairText` human-readable pair labels
 *  - `whereTruth` for WHERE filter stage
 */
export function runCustomerOrderJoin({
    customers = CUSTOMERS_FIXTURE,
    orders = ORDERS_FIXTURE,
    paidConditionAt = 'on',
    paidStatus = 'paid',
} = {}) {
    if (!['on', 'where', 'none'].includes(paidConditionAt)) {
        throw new Error(`INVALID_CONDITION_POSITION:${paidConditionAt}`);
    }
    const pairRows = [];
    const unmatchedLeft = [];

    for (const c of customers) {
        const matches = orders.filter((o) => {
            const onTruth = sqlAnd(
                sqlEquals(c.customer_id, o.customer_id),
                paidConditionAt === 'on' ? sqlEquals(o.status, paidStatus) : SQL_TRUTH.TRUE,
            );
            return onTruth === SQL_TRUTH.TRUE;
        });
        if (matches.length === 0) unmatchedLeft.push(c.code);
        const effective = matches.length > 0
            ? matches.map((o) => ({
                ...o,
                nullExtended: false,
                pairLabel: `${c.symbol} ${c.code} ↔ #${o.order_id}`,
            }))
            : [{
                order_id: null,
                customer_id: null,
                status: null,
                amount: null,
                nullExtended: true,
                pairLabel: `${c.symbol} ${c.code} ↔ NULL (bổ sung NULL do ON không khớp)`,
            }];
        for (const o of effective) {
            pairRows.push({
                customer_id: c.customer_id,
                code: c.code,
                customerLabel: `${c.symbol} ${c.code} (${c.color})`,
                colorKey: c.color,
                symbolKey: c.symbol,
                order_id: o.order_id,
                order_status: o.status,
                amount: o.amount,
                nullExtended: o.nullExtended,
                pairLabel: o.pairLabel,
            });
        }
    }

    let afterWhere = pairRows;
    let whereDecisions = [];
    if (paidConditionAt === 'where') {
        whereDecisions = pairRows.map((row) => {
            const truth = sqlEquals(row.order_status, paidStatus);
            return { pairLabel: row.pairLabel, truth, kept: truth === SQL_TRUTH.TRUE };
        });
        afterWhere = pairRows.filter((_, i) => whereDecisions[i].kept);
    }

    return {
        paidConditionAt,
        joinType: 'LEFT JOIN',
        onClause: paidConditionAt === 'on'
            ? 'c.customer_id = o.customer_id AND o.status = \'paid\''
            : 'c.customer_id = o.customer_id',
        whereClause: paidConditionAt === 'where' ? 'o.status = \'paid\'' : null,
        rows: afterWhere.map((r) => ({ ...r })),
        preWhereRows: pairRows.map((r) => ({ ...r })),
        whereDecisions,
        unmatchedLeftCodes: [...unmatchedLeft],
        rowCount: afterWhere.length,
        preWhereRowCount: pairRows.length,
        nullExtendedCount: afterWhere.filter((r) => r.nullExtended).length,
    };
}

export function countOrdersByCustomer(joinRows, customers = CUSTOMERS_FIXTURE) {
    const result = {};
    for (const c of customers) result[c.code] = { countOrderId: 0, countStar: 0, nullExtendedRows: 0 };
    for (const row of joinRows) {
        const bucket = result[row.code];
        if (!bucket) continue;
        bucket.countStar += 1;
        if (nonNull(row.order_id)) bucket.countOrderId += 1;
        if (row.nullExtended) bucket.nullExtendedRows += 1;
    }
    return result;
}

export function tc60Scenario() {
    const onJoin = runCustomerOrderJoin({ paidConditionAt: 'on' });
    const whereJoin = runCustomerOrderJoin({ paidConditionAt: 'where' });
    const onCounts = countOrdersByCustomer(onJoin.rows);
    const whereCounts = countOrdersByCustomer(whereJoin.rows);

    const perCustomerOn = CUSTOMERS_FIXTURE.map((c) => {
        const group = onJoin.rows.filter((r) => r.code === c.code);
        return {
            code: c.code,
            label: `${c.symbol} ${c.code} (${c.name})`,
            rowsBeforeGroupBy: group.length,
            rowLabels: group.map((r) => r.pairLabel),
            nullExtendedRows: group.filter((r) => r.nullExtended).length,
            countOrderId: onCounts[c.code].countOrderId,
            countStar: onCounts[c.code].countStar,
        };
    });

    return {
        on: onJoin,
        where: whereJoin,
        onRowCount: onJoin.rowCount,
        whereRowCount: whereJoin.rowCount,
        onCountOrderIdByCode: { A: onCounts.A.countOrderId, B: onCounts.B.countOrderId, C: onCounts.C.countOrderId },
        onCountStarByCode: { A: onCounts.A.countStar, B: onCounts.B.countStar, C: onCounts.C.countStar },
        whereCountOrderIdByCode: { A: whereCounts.A.countOrderId, B: whereCounts.B.countOrderId, C: whereCounts.C.countOrderId },
        perCustomerOn,
        explanations: {
            hiddenIdNotApplicableHere: 'Đếm COUNT(order_id) bỏ qua NULL nên khách không có đơn paid cho 0 dù vẫn có dòng NULL bổ sung.',
            whyBGetsNullInOn: 'B có 1 đơn pending; điều kiện ON status = \'paid\' từ chối đơn đó nhưng LEFT JOIN vẫn giữ B và bổ sung NULL cho cột đơn hàng.',
            whyBDisappearsInWhere: 'Khi chuyển status = \'paid\' xuống WHERE, điều kiện chạy SAU phép LEFT JOIN: dòng bổ sung NULL của B có order_status = NULL → NULL = \'paid\' là UNKNOWN → WHERE loại bỏ.',
            whyCDisappearsInWhere: 'C không có đơn nào nên LEFT JOIN bổ sung NULL; WHERE status = \'paid\' nhận UNKNOWN và loại C. Khách chưa mua bị mất khi lọc ở WHERE.',
        },
    };
}

/**
 * Sơ đồ ghép có nhãn văn bản + ký hiệu đi kèm màu (không bao giờ chỉ dựa vào màu).
 */
export function buildJoinDiagram({ onVsWhere = 'on' } = {}) {
    const join = runCustomerOrderJoin({ paidConditionAt: onVsWhere });
    const nodes = CUSTOMERS_FIXTURE.map((c) => ({
        id: `customer-${c.customer_id}`,
        symbol: c.symbol,
        color: c.color,
        textLabel: `${c.symbol} Khách ${c.code} — ${onVsWhere === 'on' ? 'lọc paid tại ON' : 'lọc paid tại WHERE'}`,
        ordersNote: c.code === 'A' ? '2 đơn paid' : c.code === 'B' ? '1 đơn pending' : '0 đơn',
    }));
    const edges = ordersFixtureSummary().map((o) => ({
        fromCustomerCode: o.customerCode,
        toOrderLabel: `${o.customerSymbol} đơn #${o.orderId} (${o.status})`,
        textLabel: `1:N theo customer_id = ${o.customerId}; trạng thái '${o.status}' (${o.customerSymbol})`,
        keptInOnFilter: onVsWhere !== 'on' || o.status === 'paid',
    }));
    const textLines = [
        `[Bảng customers] 1:N [Bảng orders] qua khóa customer_id`,
        ...nodes.map((n) => `${n.textLabel}: ${n.ordersNote}`),
        `Kiểu ghép: ${join.joinType} | ON: ${join.onClause}${join.whereClause ? ` | WHERE: ${join.whereClause}` : ''}`,
        `Kết quả: ${join.rowCount} dòng (trong đó ${join.nullExtendedCount} dòng bổ sung NULL — gắn nhãn nullExtended=true)`,
        ...join.rows.map((r) => `- ${r.pairLabel} [nullExtended=${r.nullExtended}]`),
    ];
    return { nodes, edges, textLines, usesColorAlone: false };
}

function ordersFixtureSummary() {
    const symbolByCustomer = { 1: '●', 2: '▲', 3: '■' };
    return ORDERS_FIXTURE.map((o) => ({
        customerId: o.customer_id,
        customerCode: CUSTOMERS_FIXTURE.find((c) => c.customer_id === o.customer_id)?.code,
        customerSymbol: symbolByCustomer[o.customer_id],
        orderId: o.order_id,
        status: o.status,
    }));
}

/**
 * Revenue multiplication from cardinality explosion on real sample tables:
 * 1:N — orders.total_amount repeated once per order_items line;
 * M:N — non-unique key join multiplies group sizes (Cartesian product per key).
 */
export function analyzeCardinalityExplosion() {
    const orders = [
        { order_id: 101, customer_code: 'A', total_amount: 100 },
        { order_id: 102, customer_code: 'A', total_amount: 150 },
    ];
    const items = [
        { item_id: 1, order_id: 101, line_amount: 40 },
        { item_id: 2, order_id: 101, line_amount: 60 },
        { item_id: 3, order_id: 102, line_amount: 50 },
        { item_id: 4, order_id: 102, line_amount: 60 },
        { item_id: 5, order_id: 102, line_amount: 40 },
    ];
    const trueRevenue = orders.reduce((sum, o) => sum + o.total_amount, 0);
    const joinedRows = [];
    for (const o of orders) {
        for (const it of items.filter((x) => x.order_id === o.order_id)) {
            joinedRows.push({
                pairLabel: `order #${o.order_id} × item #${it.item_id}`,
                order_id: o.order_id,
                item_id: it.item_id,
                total_amount: o.total_amount,
                line_amount: it.line_amount,
            });
        }
    }
    const naiveSumOrderTotal = joinedRows.reduce((sum, r) => sum + r.total_amount, 0);
    const naiveSumLineAmount = joinedRows.reduce((sum, r) => sum + r.line_amount, 0);
    const occurrenceByOrder = {};
    for (const r of joinedRows) occurrenceByOrder[r.order_id] = (occurrenceByOrder[r.order_id] ?? 0) + 1;
    const duplicatedOrderTotals = orders
        .filter((o) => (occurrenceByOrder[o.order_id] ?? 0) > 1)
        .map((o) => ({
            order_id: o.order_id,
            timesRepeated: occurrenceByOrder[o.order_id],
            countedAmount: o.total_amount,
            overcountedAmount: o.total_amount * (occurrenceByOrder[o.order_id] - 1),
            repeatedInPairs: joinedRows.filter((r) => r.order_id === o.order_id).map((r) => r.pairLabel),
        }));

    // M:N Cartesian fan-out on non-unique key region: group sizes computed dynamically.
    const promos = [
        { promo_id: 'P1', region: 'North' },
        { promo_id: 'P2', region: 'North' },
    ];
    const campaigns = [
        { campaign_id: 'C1', region: 'North', budget: 30 },
        { campaign_id: 'C2', region: 'North', budget: 50 },
    ];
    const mnPairs = [];
    for (const p of promos) {
        for (const c of campaigns) {
            if (p.region === c.region) mnPairs.push({ pairLabel: `${p.promo_id} × ${c.campaign_id}`, region: p.region, budget: c.budget });
        }
    }
    const distinctCampaigns = [...new Set(campaigns.map((c) => c.campaign_id))].map(
        (id) => campaigns.find((c) => c.campaign_id === id).budget,
    );
    const trueCampaignBudget = distinctCampaigns.reduce((s, b) => s + b, 0);
    const mnNaiveBudgetSum = mnPairs.reduce((s, p) => s + p.budget, 0);

    return {
        oneToMany: {
            trueRevenue,
            joinedRowCount: joinedRows.length,
            naiveSumOrderTotal,
            correctSumLineAmount: naiveSumLineAmount,
            inflatedBy: naiveSumOrderTotal - trueRevenue,
            isInflated: naiveSumOrderTotal !== trueRevenue,
            duplicatedOrderTotals,
            joinedPairs: joinedRows.map((r) => ({ pairLabel: r.pairLabel, total_amount: r.total_amount })),
        },
        manyToMany: {
            formula: 'sum over shared key k of (count(left,k) * count(right,k))',
            fanOutPairs: mnPairs.length,
            expectedFanOutPairs: 2 * 2,
            fanOutLabels: mnPairs.map((p) => p.pairLabel),
            trueCampaignBudget,
            naiveBudgetSum: mnNaiveBudgetSum,
            isCartesianPerKey: mnPairs.length === promos.length * campaigns.length,
        },
        publicPairDisplayWhenWrong: joinedRows.map((r) => r.pairLabel), // show public pairs, never insert full SQL
    };
}

/**
 * NOT IN (SELECT code ...) with NULL in subquery vs NOT EXISTS on public fixture.
 */
export function analyzeNotInNullTrap() {
    const outer = CUSTOMERS_FIXTURE.map((c) => c.code); // ['A', 'B', 'C']
    const subquery = ['B', null]; // contains NULL
    const notInTrace = outer.map((value) => {
        const inTruth = sqlIn(value, subquery);
        const notInTruth = sqlNot(inTruth);
        return { value, inTruth, notInTruth, keptByNotIn: notInTruth === SQL_TRUTH.TRUE };
    });
    const notExistsTrace = outer.map((value) => {
        // EXISTS compares b.code = value: NULL rows never produce TRUE, so they never satisfy EXISTS.
        const matchCount = subquery.filter((s) => sqlEquals(s, value) === SQL_TRUTH.TRUE).length;
        const existsTruth = matchCount > 0 ? SQL_TRUTH.TRUE : SQL_TRUTH.FALSE;
        const notExistsTruth = sqlNot(existsTruth);
        return { value, existsTruth, notExistsTruth, keptByNotExists: notExistsTruth === SQL_TRUTH.TRUE };
    });

    const notInKept = notInTrace.filter((t) => t.keptByNotIn).map((t) => t.value);
    const notExistsKept = notExistsTrace.filter((t) => t.keptByNotExists).map((t) => t.value);
    const subqueryHasNull = subquery.some((v) => v === null);

    return {
        outerValues: [...outer],
        subqueryValues: [...subquery],
        subqueryHasNull,
        notInKept,
        notInRowCount: notInKept.length,
        notExistsKept,
        notExistsRowCount: notExistsKept.length,
        notInTrace,
        notExistsTrace,
        explanation: 'NOT IN với subquery chứa NULL: với giá trị không khớp giá trị non-NULL nào, x IN (...) là UNKNOWN nên NOT IN cũng UNKNOWN và WHERE loại toàn bộ dòng (tập rỗng). NOT EXISTS kiểm tra sự tồn tại của dòng khớp (= TRUE) nên dòng NULL không bao giờ làm khớp EXISTS và không gây UNKNOWN.',
    };
}

/**
 * Curated public fixture lineage catalog. Lineage is ONLY served from explicit declarations
 * here — arbitrary SQL strings are NEVER heuristically guessed.
 */
export const PUBLIC_LINEAGE_CATALOG = Object.freeze({
    'tc60-public-customer-order-columns': Object.freeze({
        fixtureId: 'tc60-public-customer-order-columns',
        visibility: 'public',
        tables: Object.freeze(['customers', 'orders']),
        columns: Object.freeze({
            code: Object.freeze([{ table: 'customers', column: 'code', role: 'direct' }]),
            order_id: Object.freeze([{ table: 'orders', column: 'order_id', role: 'direct' }]),
            order_status: Object.freeze([{ table: 'orders', column: 'status', role: 'direct', outputAlias: 'order_status' }]),
            pairLabel: Object.freeze([
                { table: 'customers', column: 'code', role: 'derived-label' },
                { table: 'orders', column: 'order_id', role: 'derived-label' },
            ]),
        }),
    }),
    'tc60-public-order-count-per-customer': Object.freeze({
        fixtureId: 'tc60-public-order-count-per-customer',
        visibility: 'public',
        tables: Object.freeze(['customers', 'orders']),
        columns: Object.freeze({
            code: Object.freeze([{ table: 'customers', column: 'code', role: 'group-key' }]),
            countOrderId: Object.freeze([{ table: 'orders', column: 'order_id', role: 'aggregate:COUNT' }]),
        }),
    }),
});

export function resolveLineage(queryRef, { catalog = PUBLIC_LINEAGE_CATALOG } = {}) {
    if (typeof queryRef !== 'string' || !Object.prototype.hasOwnProperty.call(catalog, queryRef)) {
        return {
            lineageUnavailable: true,
            status: 'lineage-unavailable',
            reasonCode: 'LINEAGE_ONLY_ON_CURATED_PUBLIC_FIXTURES',
            lineage: null,
        };
    }
    const entry = catalog[queryRef];
    if (!entry || entry.visibility !== 'public') {
        return {
            lineageUnavailable: true,
            status: 'lineage-unavailable',
            reasonCode: 'LINEAGE_ONLY_ON_CURATED_PUBLIC_FIXTURES',
            lineage: null,
        };
    }
    return {
        lineageUnavailable: false,
        status: 'available',
        lineage: JSON.parse(JSON.stringify(entry)),
    };
}

/**
 * Store-level aggregation after JOIN: warns when grouping at wrong grain (e.g. per order line)
 * rather than store level. Pure aggregation on explicit rows.
 */
export function aggregateByStore(rows, { storeColumn = 'store_id', amountColumn = 'amount' } = {}) {
    const groups = new Map();
    for (const r of rows) {
        const key = r[storeColumn];
        groups.set(key, (groups.get(key) ?? 0) + (Number(r[amountColumn]) || 0));
    }
    return [...groups.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([storeId, totalAmount]) => ({ storeId, totalAmount }));
}
