/**
 * Browser view + DOM controller for Phase 72 / Phase 73 simulation labs.
 *
 * Components → domain only: one import statement from the domain barrel, exactly as the
 * layered-view oracle pins it (sysdesign-labs-tc72-73.test.mjs:147); no import side effects.
 *
 * PROF-06: the view used to interpolate engine data into five HTML strings and `innerHTML`
 * assignments. It now builds the identical tree with `createElement` / `createElementNS` /
 * `textContent`, so a payload can only become text or an attribute; presentation comes from
 * design-system classes (no inline style, no HTML sink). `renderTickTableHtml` and
 * `renderLoadQueueChartHtml` stay pure *string* serializers for the pinned Phase 72/73
 * harness oracle; nothing here assigns them into a DOM.
 */import {
    HYPOTHESIS_GATE_RULE,
    evaluateConservationAnswer,
    validateHypothesisSubmission,
    buildHypothesisComparison,
    resolveChartGeometry,
} from '../../domain/sysdesign/simulation-labs.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BOOLEAN_ATTRS = new Set(['disabled', 'checked', 'selected']);
const round2 = (value) => Math.round(value * 100) / 100;
const escapeHtml = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/** Attribute/text assignment shared by `el()` and `svgEl()`. */
function setProps(node, props) {
    for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null) continue;
        if (key === 'text') node.textContent = String(value);
        else if (key === 'dataset') for (const [name, data] of Object.entries(value)) node.dataset[name] = String(data);
        else if (BOOLEAN_ATTRS.has(key) && value) node.setAttribute(key, '');
        else if (!BOOLEAN_ATTRS.has(key)) node.setAttribute(key, String(value));
    }
    return node;
}

const fill = (node, children) => {
    for (const child of Array.isArray(children) ? children : [children]) if (child) node.append(child);
    return node;
};
const el = (doc, tag, props = {}, children = []) => fill(setProps(doc.createElement(tag), props), children);
const svgEl = (doc, tag, attrs = {}, children = []) => fill(setProps(doc.createElementNS(SVG_NS, tag), attrs), children);
const withText = (doc, tag, value, props = {}) => el(doc, tag, { ...props, text: value });
const textNode = (doc, value) => doc.createTextNode(String(value));
const td = (doc, field, value, extra) => withText(doc, 'td', value, { 'data-field': field, ...extra });

function tableNode(doc, { id, testId, caption, head, rows }) {
    const headRow = head.map((entry) => {
        const [label, attrs] = Array.isArray(entry) ? entry : [entry, {}];
        return withText(doc, 'th', label, { scope: 'col', ...attrs });
    });
    return el(doc, 'table', { id, class: 'cn-table', ...(testId ? { 'data-testid': testId } : {}) },
        [withText(doc, 'caption', caption), el(doc, 'thead', {}, [el(doc, 'tr', {}, headRow)]), el(doc, 'tbody', {}, rows)]);
}

/** Definition list from `[label, field, value, unit?]` rows (percentile, cost, outcome). */
function defList(doc, rows) {
    return el(doc, 'dl', {}, rows.flatMap(([label, field, value, unit]) => [withText(doc, 'dt', label),
        withText(doc, 'dd', value, { 'data-field': field, ...(unit ? { 'data-unit': unit } : {}) })]));
}

// ── Tick table (P72-1) ──────────────────────────────────────────────────────────────

const TICK_COLUMNS = [
    ['tick', 'Tick'], ['inflowRps', 'Tải vào (in) (RPS)'], ['deliveredRps', 'Thông lượng served/delivered (RPS)'],
    ['queueEnd', 'Hàng đợi cuối tick queueEnd (đơn vị tồn)'], ['errorRate', 'Tỉ lệ lỗi errorRate [0–1]'],
    ['droppedRps', 'Loại bỏ dropped (RPS)'], ['monthlyCostUsd', 'Chi phí cấu hình (USD/tháng)'],
    ['p95LatencyMs', 'p95 latency (ms)'], ['meanLatencyMs', 'Mean latency trung bình (ms)'],
];

const TICK_UNAVAILABLE = 'Simulator không trả timeline công khai (CE hoặc thiếu dữ liệu): bảng tick và biểu đồ liên quan được ẩn, không tạo số giả.';

/** One row model per tick; the same model feeds the DOM node and the string serializer. */
function tickTableModel(tickModel) {
    if (!tickModel || !tickModel.chartVisible || !Array.isArray(tickModel.rows) || tickModel.rows.length === 0) {
        return { available: false, message: TICK_UNAVAILABLE };
    }
    const cellsOf = (row) => [
        ['tick', row.tick, {}], ['inflowRps', row.inflowRps, {}], ['deliveredRps', row.deliveredRps, {}],
        ['queueEnd', row.queueEnd, {}], ['errorRate', row.errorRate, {}], ['droppedRps', row.droppedRps, {}],
        ['monthlyCostUsd', row.monthlyCostUsd, { unit: 'USD/month' }], ['p95LatencyMs', row.p95LatencyMs, { unit: 'ms' }],
        ['meanLatencyMs', 'N/A (thiếu mẫu thô)', { status: row.meanLatencyStatus, value: 'null' }],
    ];
    return {
        available: true,
        caption: `Bảng theo tick từ public preview: tải, thông lượng, hàng đợi, lỗi (tỉ lệ) tách khỏi dropped (RPS), chi phí cấu hình USD/tháng và p95 tách biệt mean latency. ${tickModel.costNoteVi}`,
        rows: tickModel.rows.map((row) => ({ tick: row.tick, cells: cellsOf(row) })),
    };
}

const cellExtraAttrs = (extra) => (extra.unit ? ` data-unit="${escapeHtml(extra.unit)}"` : '')
    + (extra.status ? ` data-status="${escapeHtml(extra.status)}"` : '')
    + (extra.value ? ` data-value="${escapeHtml(extra.value)}"` : '');
const cellExtraProps = (extra) => ({
    ...(extra.unit ? { 'data-unit': extra.unit } : {}),
    ...(extra.status ? { 'data-status': extra.status } : {}),
    ...(extra.value ? { 'data-value': extra.value } : {}),
});

/** Legacy HTML-string serializer (pinned Phase 72/73 harness contract). */
export function renderTickTableHtml(tickModel) {
    const model = tickTableModel(tickModel);
    if (!model.available) return `<p id="tick-table-unavailable" data-chart-visible="false">${escapeHtml(model.message)}</p>`;
    const body = model.rows.map((row) => `<tr data-tick="${row.tick}">`
        + row.cells.map(([field, value, extra]) => `<td data-field="${field}"${cellExtraAttrs(extra)}>${escapeHtml(value)}</td>`).join('')
        + '</tr>').join('');
    const head = TICK_COLUMNS.map(([key, label]) => `<th scope="col" data-col="${key}">${escapeHtml(label)}</th>`).join('');
    return `<table id="tick-table" data-testid="tick-table" border="1" cellspacing="0" cellpadding="4">`
        + `<caption>${escapeHtml(model.caption)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function tickTableNode(doc, tickModel) {
    const model = tickTableModel(tickModel);
    if (!model.available) return el(doc, 'p', { id: 'tick-table-unavailable', 'data-chart-visible': 'false', text: model.message });
    return tableNode(doc, {
        id: 'tick-table',
        testId: 'tick-table',
        caption: model.caption,
        head: TICK_COLUMNS.map(([key, label]) => [label, { 'data-col': key }]),
        rows: model.rows.map((row) => el(doc, 'tr', { 'data-tick': row.tick },
            row.cells.map(([field, value, extra]) => td(doc, field, value, cellExtraProps(extra))))),
    });
}

// ── Star tiers (P72-1) ──────────────────────────────────────────────────────────────

function starTiersNode(doc, starTiers) {
    if (!starTiers) return el(doc, 'p', { id: 'star-tiers-unavailable', text: 'Không có dữ liệu hạng sao khi simulator CE.' });
    const { budgets } = starTiers;
    const budgetLine = el(doc, 'p', { id: 'star-budgets-summary' }, [
        textNode(doc, 'hardBudgetUsd = '), withText(doc, 'span', budgets.hardBudgetUsd, { 'data-budget': 'hard' }),
        textNode(doc, ' USD/tháng, silverBudgetUsd = '), withText(doc, 'span', budgets.silverBudgetUsd, { 'data-budget': 'silver' }),
        textNode(doc, ' USD/tháng, goldBudgetUsd = '), withText(doc, 'span', budgets.goldBudgetUsd, { 'data-budget': 'gold' }),
        textNode(doc, ' USD/tháng. Số sao engine hiện tại: '), withText(doc, 'span', starTiers.engineStars, { 'data-field': 'engineStars' }),
        textNode(doc, ` (verdict ${starTiers.verdict}).`),
    ]);
    const criteria = (criterion) => el(doc, 'li', { 'data-criterion': criterion.id, 'data-met': criterion.met }, [
        textNode(doc, `${criterion.labelVi}: hiện tại `),
        withText(doc, 'span', criterion.currentValue, { 'data-field': 'currentValue' }),
        textNode(doc, `${criterion.unit ? ` ${criterion.unit}` : ''} — ngưỡng ${criterion.comparator} `),
        withText(doc, 'span', criterion.thresholdValue, { 'data-field': 'thresholdValue' }),
        textNode(doc, ` — ${criterion.met ? 'Đạt' : 'Chưa đạt'}`),
    ]);
    const cards = starTiers.tiers.map((tier) => el(doc, 'article', {
        class: 'star-tier-card', 'data-star-tier': tier.star, 'data-pass': tier.thresholdMet, 'data-achieved': tier.achievedExactly,
    }, [
        withText(doc, 'h4', `${tier.label} — ngưỡng chi phí <= ${tier.thresholdCostUsd} USD/tháng (data-pass = đạt ngưỡng hạng, data-achieved = đúng số sao engine hiện tại)`),
        el(doc, 'ul', {}, tier.criteria.map(criteria)),
    ]));
    const slaReference = el(doc, 'ul', { class: 'sla-reference' }, starTiers.slaReference.map((sla) => el(doc, 'li', {
        'data-sla-ref': sla.id, 'data-met': sla.met,
    }, [
        textNode(doc, `${sla.labelVi}: hiện tại `),
        withText(doc, 'span', sla.currentValue ?? 'N/A', { 'data-field': 'slaCurrent' }),
        textNode(doc, ' / ngưỡng '), withText(doc, 'span', sla.thresholdValue ?? 'N/A', { 'data-field': 'slaTarget' }),
        textNode(doc, ` ${sla.unit}`),
    ])));
    return el(doc, 'section', { id: 'star-tiers', 'data-engine-stars': starTiers.engineStars }, [
        withText(doc, 'h3', 'Điều kiện từng hạng sao từ cấu hình đề (sla budgets)'),
        budgetLine, ...cards, slaReference,
    ]);
}

// ── Conservation gate (P72-2) ──────────────────────────────────────────────────────

function conservationGateNode(doc, gateState) {
    const steps = gateState.queueSteps;
    const selected = steps[gateState.defaultIndex];
    const tickDuration = selected.conversionFormula.match(/tickDurationSec = ([^)]+)/)?.[1] ?? '1';
    const optionFor = (step, index) => withText(doc, 'option', `tick ${step.tick} (wave công khai ${step.waveId ?? ''})`, {
        value: index, ...(index === gateState.defaultIndex ? { selected: true } : {}),
    });
    const term = (label, field, value) => el(doc, 'div', {}, [withText(doc, 'dt', label), withText(doc, 'dd', value, { 'data-field': field })]);
    return el(doc, 'section', { id: 'conservation-gate', 'data-unlocked': 'false' }, [
        withText(doc, 'h3', 'Kiểm phương trình bảo toàn trước khi xem percentile và chi phí'),
        el(doc, 'p', { id: 'conservation-unit-note' }, [
            textNode(doc, 'Đơn vị thống nhất: '), withText(doc, 'strong', 'requests'),
            textNode(doc, `. Mọi vế đã quy đổi cùng đơn vị: inflow(requests) = inflowRps (RPS) × tickDurationSec (s/tick); ở đây tickDurationSec = ${tickDuration}.`),
        ]),
        withText(doc, 'p', gateState.formula, { id: 'conservation-formula' }),
        el(doc, 'form', { id: 'conservation-form' }, [
            withText(doc, 'label', 'Chọn tick cần kiểm', { for: 'conservation-tick-select' }), textNode(doc, ' '),
            el(doc, 'select', { id: 'conservation-tick-select', name: 'tickIndex' }, steps.map(optionFor)),
            el(doc, 'dl', { id: 'conservation-terms' }, [
                term('queueStart (requests)', 'queueStart', selected.queueStart),
                term('in = inflow (requests)', 'inflow', selected.inflow),
                term('served (requests)', 'served', selected.served),
                term('dropped queue (requests)', 'dropped', selected.dropped),
            ]),
            withText(doc, 'label', 'Nhập queueEnd bạn tính được (cùng đơn vị requests)', { for: 'conservation-answer' }), textNode(doc, ' '),
            el(doc, 'input', { id: 'conservation-answer', name: 'queueEnd', type: 'text', inputmode: 'decimal', autocomplete: 'off', size: 14 }),
            textNode(doc, ' '), withText(doc, 'button', 'Kiểm tra bảo toàn', { id: 'conservation-submit', type: 'submit' }),
        ]),
        withText(doc, 'p', 'Chưa kiểm chứng: percentile và chi phí còn khóa cho tới khi bạn nhập đúng queueEnd.', { id: 'conservation-feedback', role: 'status', 'aria-live': 'polite', 'data-correct': '' }),
        el(doc, 'output', { id: 'conservation-delta', 'data-delta': '', 'data-highlight': 'none' }),
    ]);
}
// ── Unlocked panels (P72-2) ─────────────────────────────────────────────────────────

const PERCENTILE_RULE = 'Quy tắc: p95 tính bằng nearest-rank CHỈ trên mẫu thành công; mẫu lỗi/timeout được tách riêng (không gộp vào tập thành công, kể cả mẫu lỗi có trường latency 0 ms), số mẫu lỗi báo cáo cạnh bên. Không lấy trung bình cộng các p95.';

function percentilePanelNode(doc, panel) {
    return el(doc, 'section', { id: 'percentile-panel', 'data-error-samples-excluded': 'true' }, [
        withText(doc, 'h3', 'Percentile độ trễ — tách mẫu lỗi khỏi tập đo thành công'),
        withText(doc, 'p', PERCENTILE_RULE),
        defList(doc, [
            ['Số mẫu thành công (successCount)', 'successCount', panel.successCount],
            ['Số mẫu lỗi/timeout tách riêng (errorCount)', 'errorCount', panel.errorCount],
            ['p95 trên mẫu thành công (successP95Ms, ms)', 'successP95Ms', panel.successP95Ms, 'ms'],
            ['Mean trên mẫu thành công (successMeanMs, ms — trung bình cộng mẫu thô)', 'successMeanMs', panel.successMeanMs, 'ms'],
            ['p95 riêng của nhóm mẫu lỗi để đối chiếu (errorP95Ms, ms)', 'errorP95Ms', panel.errorP95Ms ?? 'N/A', 'ms'],
            ['Trạng thái p95 hợp nhất từ wave (pooledWaveP95Status)', 'pooledWaveP95Status', panel.pooledWaveP95Status],
            ['p95 hợp nhất (chỉ khi có mẫu thô, null khi unavailable)', 'pooledWaveP95Ms', panel.pooledWaveP95Ms ?? 'null'],
            ['p95 tổng hợp do engine công bố (engineSummaryP95Ms, ms — max p95 tick public)', 'engineSummaryP95Ms', panel.engineSummaryP95Ms, 'ms'],
            ['p50 do engine công bố (engineSummaryP50Ms, ms — không phải mean)', 'engineSummaryP50Ms', panel.engineSummaryP50Ms, 'ms'],
        ]),
    ]);
}

function costPanelNode(doc, cost) {
    return el(doc, 'section', { id: 'cost-panel' }, [
        withText(doc, 'h3', 'Chi phí cấu hình (đã mở khóa sau kiểm bảo toàn)'),
        defList(doc, [
            ['Chi phí tháng của topology (monthlyCostUsd)', 'monthlyCostUsd', cost.monthlyCostUsd, 'USD/tháng'],
            ['Ngân sách cứng hardBudgetUsd (USD/tháng)', 'hardBudgetUsd', cost.hardBudgetUsd],
            ['Ngân sách bạc silverBudgetUsd (USD/tháng)', 'silverBudgetUsd', cost.silverBudgetUsd],
            ['Ngân sách vàng goldBudgetUsd (USD/tháng)', 'goldBudgetUsd', cost.goldBudgetUsd],
            ['Trong ngân sách cứng (withinHardBudget)', 'withinHardBudget', cost.withinHardBudget],
        ]),
        withText(doc, 'p', 'Đơn vị chi phí: USD/tháng cho cấu hình chạy — không phải chi phí của riêng một tick.'),
    ]);
}

// ── Hypothesis-first gate (P73-1) ───────────────────────────────────────────────────

function hypothesisCard(doc, scenario, rule) {
    const radio = (value, label) => el(doc, 'label', {}, [
        el(doc, 'input', { type: 'radio', class: 'hypothesis-radio', name: `outcome-${scenario.id}`, value }), textNode(doc, ` ${label}`),
    ]);
    return el(doc, 'section', { class: 'hypothesis-scenario', id: `hyp-section-${scenario.id}`, 'data-hyp-section': scenario.id }, [
        withText(doc, 'h3', scenario.labelVi),
        withText(doc, 'p', scenario.promptVi, { class: 'scenario-brief' }),
        el(doc, 'p', { class: 'scenario-public-wave' }, [
            textNode(doc, 'Public wave chạy thật: '),
            withText(doc, 'span', (scenario.publicWaveIds || []).join(', '), { class: 'public-wave-id' }),
            textNode(doc, ' (purpose=run, chỉ public wave)'),
        ]),
        el(doc, 'form', { class: 'hypothesis-form', 'data-scenario-form': scenario.id }, [
            el(doc, 'label', {}, [
                textNode(doc, `Giả thuyết của bạn (tối thiểu ${rule.minStatementChars} ký tự)`),
                el(doc, 'br'),
                el(doc, 'textarea', { class: 'hypothesis-statement', name: 'statement', rows: 2, cols: 56, placeholder: 'Ví dụ: tôi dự đoán ... vì cơ chế ... dẫn tới verdict ...' }),
            ]),
            el(doc, 'fieldset', { class: 'hypothesis-outcomes' }, [
                withText(doc, 'legend', 'Chọn dự đoán kết quả (bắt buộc)'),
                radio('AC', 'Dự đoán AC (đạt SLO)'), textNode(doc, ' '), radio('WA', 'Dự đoán WA (vi phạm SLO / sụp đổ)'),
            ]),
            withText(doc, 'button', 'Nộp giả thuyết và chạy simulator', { type: 'submit', class: 'hypothesis-submit' }),
        ]),
        el(doc, 'p', { class: 'hypothesis-feedback', role: 'status', 'aria-live': 'polite', 'data-error-code': '', 'data-submitted': 'false' }),
    ]);
}

function hypothesisSectionsNode(doc, scenarios, rule) {
    return el(doc, 'section', { id: 'hypothesis-labs' }, [
        withText(doc, 'h2', 'Thí nghiệm sự cố: nêu giả thuyết trước khi xem kết quả'),
        withText(doc, 'p', `${rule.ruleTextVi} Kết quả/chart/nhận định của từng kịch bản không được render vào DOM cho tới khi giả thuyết hợp lệ.`, { id: 'hypothesis-gate-rule' }),
        ...scenarios.map((scenario) => hypothesisCard(doc, scenario, rule)),
    ]);
}

/**
 * Side-by-side comparison. Two columns laid out as one table row: a table is side-by-side
 * in every rendering context, so the pinned geometry (predicted left, observed right,
 * vertically overlapping) holds without an inline style and without depending on the
 * Design System page shell — the Phase 72/73 harness mounts the view on a bare page.
 */
function hypothesisOutcomeNode(doc, cmp) {
    const { observed } = cmp;
    const summary = observed.summary || {};
    const column = (key, heading, children) => el(doc, 'td', { class: `outcome-col-${key}`, 'data-col': key }, [withText(doc, 'h5', heading), ...children]);
    const columns = [
        column('predicted', 'Dự đoán', [el(doc, 'p', {}, [
            textNode(doc, 'Dự đoán verdict: '),
            withText(doc, 'span', cmp.predictedOutcome, { class: 'predicted-value', 'data-field': 'predictedOutcome' }),
        ])]),
        column('observed', 'Kết quả engine', [defList(doc, [
            ['Verdict', 'verdict', observed.verdict],
            ['Reason code', 'reasonCode', observed.reasonCode],
            ['p95 latency (ms)', 'p95LatencyMs', summary.p95LatencyMs],
            ['errorRate', 'errorRate', summary.errorRate],
            ['Chi phí (USD/tháng)', 'monthlyCostUsd', observed.monthlyCostUsd],
            ['Tồn hàng đợi đỉnh', 'queueDepthPeak', summary.queueDepthPeak],
        ])]),
    ];
    const comparison = el(doc, 'table', { class: 'outcome-side-by-side cn-table' }, [
        el(doc, 'thead', {}, [el(doc, 'tr', {}, [
            withText(doc, 'th', 'Kỳ vọng (giả thuyết của bạn)', { scope: 'col' }),
            withText(doc, 'th', 'Quan sát (simulator trên public wave)', { scope: 'col' }),
        ])]),
        el(doc, 'tbody', {}, [el(doc, 'tr', {}, columns)]),
    ]);
    return el(doc, 'div', {}, [
        withText(doc, 'h4', 'Đối chiếu giả thuyết và kết quả quan sát từ engine (cạnh nhau)'),
        withText(doc, 'p', `Giả thuyết đã nộp: “${cmp.hypothesis}”`, { class: 'hypothesis-echo' }),
        comparison,
        withText(doc, 'p', `${cmp.match ? 'Giả thuyết KHỚP' : 'Giả thuyết KHÔNG KHỚP'} kết quả quan sát (dự đoán ${cmp.predictedOutcome} vs thực tế ${cmp.observedOutcome}). Public waves: ${observed.publicWaveIds.join(', ')}.`, { class: 'outcome-match-text' }),
    ]);
}

// ── Resilience levers + recovery timeline (P73-2) ──────────────────────────────────

const LEVER_HEADERS = ['Nhóm', 'Đường dẫn cấu hình', 'Trước', 'Sau', 'Chỉ số đo', 'Giá trị trước', 'Giá trị sau', 'Verdict', 'Chi phí', 'Thao tác'];

function resilienceLeversNode(doc, model) {
    const rows = model.experiments.map((experiment) => el(doc, 'tr', {
        'data-lever-row': experiment.id,
        'data-config-key': experiment.configKey,
        'data-validated': experiment.schemaValidated,
        'data-changed': experiment.behaviorChanged,
    }, [
        td(doc, 'groupVi', experiment.groupVi),
        el(doc, 'td', { 'data-field': 'configPath' }, [withText(doc, 'code', experiment.configPath)]),
        td(doc, 'beforeValue', experiment.beforeValue),
        td(doc, 'afterValue', experiment.afterValue),
        td(doc, 'metricLabel', experiment.metricLabel),
        td(doc, 'metricBefore', experiment.metricBefore),
        td(doc, 'metricAfter', experiment.metricAfter),
        td(doc, 'verdictPair', `${experiment.verdictBefore} → ${experiment.verdictAfter}`),
        td(doc, 'costPair', `${experiment.monthlyCostUsdBefore} → ${experiment.monthlyCostUsdAfter} USD/tháng`),
        el(doc, 'td', {}, [withText(doc, 'button', `Chi tiết ${experiment.configKey}`, { type: 'button', class: 'lever-inspect', 'data-lever-key': experiment.id })]),
    ]));
    const { unknownKeyRejection: rejection, recoveryBaseline: recovery, endTickSensitivity: sensitivity } = model;
    const table = el(doc, 'table', { id: 'resilience-levers-table', class: 'cn-table' }, [
        withText(doc, 'caption', 'Mỗi hàng đổi đúng một trường cấu hình thật trong schema; khóa đã qua validateTopologySource và đã kiểm chứng thay đổi đầu ra simulator.'),
        el(doc, 'thead', {}, [el(doc, 'tr', {}, LEVER_HEADERS.map((label) => withText(doc, 'th', label)))]),
        el(doc, 'tbody', {}, rows),
    ]);
    const timelineProps = {
        id: 'recovery-timeline',
        ...Object.fromEntries([
            ['fault-start-tick', recovery.faultStartTick], ['fault-end-tick', recovery.faultEndTick],
            ['detection-tick', recovery.detectionTick], ['queue-cleared-tick', recovery.queueClearedTick],
            ['drain-ticks-after-fault-end', recovery.drainTicksAfterFaultEnd],
            ['rto-objective-ticks', recovery.rtoObjectiveTicks], ['rto-met', recovery.rtoMet],
        ].map(([key, value]) => [`data-${key}`, value])),
    };
    const timeline = el(doc, 'div', timelineProps, [
        withText(doc, 'h3', 'Khoảng phục hồi và RTO đo trên timeline engine công khai'),
        withText(doc, 'p', recovery.summaryVi, { id: 'recovery-summary-text' }),
        withText(doc, 'p', `Bằng chứng fault.endTick được engine đọc: giữ nguyên startTick=${sensitivity.faultStartTick} nhưng đổi endTick từ ${sensitivity.shortWindow.endTick} sang ${sensitivity.longWindow.endTick} làm tồn hàng đợi đỉnh đổi từ ${sensitivity.shortWindow.peakQueueDepth} sang ${sensitivity.longWindow.peakQueueDepth} và số tick có overload đổi từ ${sensitivity.shortWindow.overloadTickCount} lên ${sensitivity.longWindow.overloadTickCount}.`, { id: 'recovery-end-tick-sensitivity' }),
    ]);
    return el(doc, 'section', { id: 'resilience-levers' }, [
        withText(doc, 'h2', 'Thử các đòn bẩy chịu tải trên kịch bản công khai'),
        table,
        withText(doc, 'div', 'Chọn nút “Chi tiết” (Tab rồi Enter) để xem tóm tắt một đòn bẩy.', { id: 'lever-detail', role: 'status', 'data-active-lever': '' }),
        withText(doc, 'p', `Kiểm chứng khóa cấu hình rác: đã thử truyền khóa không tồn tại trong schema — bị chặn bởi validator với mã ${rejection.errorCode} (${rejection.rejected ? 'đã từ chối đúng' : 'chưa từ chối'}). Không dùng dead key để giả nhận hiệu quả.`, { id: 'dead-key-guard', 'data-rejected': String(rejection.rejected), 'data-error-code': rejection.errorCode }),
        timeline,
    ]);
}

// ── Load/queue chart (P73-3) ───────────────────────────────────────────────────────

const CHART_HIDDEN_TEXT = 'Simulator không có dữ liệu công khai hợp lệ (CE): biểu đồ tải/hàng chờ được ẩn thay vì tạo số giả.';

/** Legacy HTML-string serializer (pinned Phase 72/73 harness contract). */
export function renderLoadQueueChartHtml(chartModel) {
    if (!chartModel || !chartModel.visible) return `<p id="load-queue-chart-hidden" data-chart-visible="false">${CHART_HIDDEN_TEXT}</p>`;
    return `${chartModel.svg}<p id="load-queue-text-summary">${escapeHtml(chartModel.textSummary)}</p>`;
}


function loadQueueChartNode(doc, chartModel) {
    if (!chartModel || !chartModel.visible) return el(doc, 'p', { id: 'load-queue-chart-hidden', 'data-chart-visible': 'false', text: CHART_HIDDEN_TEXT });
    const { width, height, left, right, plotH, axisY, loadScaleMax, queueScaleMax } = resolveChartGeometry(chartModel);
    const yAt = (fraction) => round2(axisY - fraction * plotH);
    const children = [
        svgEl(doc, 'title', { id: 'load-queue-chart-title', text: 'Đồ thị tải (RPS) và tồn hàng đợi theo tick — public preview' }),
        svgEl(doc, 'desc', { id: 'load-queue-chart-desc', text: chartModel.descText }),
    ];
    for (const fraction of [0, 0.5, 1]) {
        children.push(svgEl(doc, 'line', { class: 'grid-line', x1: left, y1: yAt(fraction), x2: right, y2: yAt(fraction), stroke: '#e2e8f0', 'stroke-width': 1 }));
        const labelY = round2(yAt(fraction) + 4);
        children.push(svgEl(doc, 'text', { class: 'axis-tick-label load-tick-label', x: left - 8, y: labelY, 'text-anchor': 'end', 'font-size': 10, fill: '#1d4ed8', text: round2(fraction * loadScaleMax) }));
        children.push(svgEl(doc, 'text', { class: 'axis-tick-label queue-tick-label', x: right + 8, y: labelY, 'text-anchor': 'start', 'font-size': 10, fill: '#b45309', text: round2(fraction * queueScaleMax) }));
    }
    children.push(svgEl(doc, 'line', { class: 'axis axis-x', x1: left, y1: axisY, x2: right, y2: axisY, stroke: '#1e293b', 'stroke-width': 1.5 }));
    children.push(svgEl(doc, 'line', { class: 'axis axis-y axis-y-load', x1: left, y1: yAt(1), x2: left, y2: axisY, stroke: '#2563eb', 'stroke-width': 1.5 }));
    children.push(svgEl(doc, 'line', { class: 'axis axis-y axis-y-queue', x1: right, y1: yAt(1), x2: right, y2: axisY, stroke: '#d97706', 'stroke-width': 1.5 }));
    for (const point of chartModel.loadPoints) {
        children.push(svgEl(doc, 'text', { class: 'x-tick-label', x: point.x, y: round2(axisY + 16), 'text-anchor': 'middle', 'font-size': 10, fill: '#334155', text: point.tick }));
    }
    children.push(svgEl(doc, 'text', { class: 'axis-title', x: round2((left + right) / 2), y: height - 6, 'text-anchor': 'middle', 'font-size': 11, fill: '#0f172a', text: 'Tick (trục hoành)' }));
    children.push(svgEl(doc, 'text', { class: 'axis-title', x: left, y: round2(yAt(1) - 10), 'text-anchor': 'start', 'font-size': 11, fill: '#1d4ed8', text: 'Tải RPS (trái)' }));
    children.push(svgEl(doc, 'text', { class: 'axis-title', x: right, y: round2(yAt(1) - 10), 'text-anchor': 'end', 'font-size': 11, fill: '#b45309', text: 'Tồn queue (phải)' }));
    const pointsOf = (points) => points.map((point) => `${point.x},${point.y}`).join(' ');
    children.push(svgEl(doc, 'polyline', { 'data-series': 'load', class: 'series series-load', fill: 'none', stroke: '#2563eb', 'stroke-width': 2.5, points: pointsOf(chartModel.loadPoints) }));
    children.push(svgEl(doc, 'polyline', { 'data-series': 'queue', class: 'series series-queue', fill: 'none', stroke: '#d97706', 'stroke-width': 2.5, points: pointsOf(chartModel.queuePoints) }));
    for (const [series, points, fill] of [['load', chartModel.loadPoints, '#2563eb'], ['queue', chartModel.queuePoints, '#d97706']]) {
        for (const point of points) {
            children.push(svgEl(doc, 'circle', { 'data-series': series, 'data-tick': point.tick, 'data-value': point.value, cx: point.x, cy: point.y, r: 3.6, fill }));
        }
    }
    children.push(svgEl(doc, 'g', { class: 'legend', transform: `translate(${round2(left + 120)}, 4)` }, [
        svgEl(doc, 'rect', { x: 0, y: -9, width: 14, height: 4, fill: '#2563eb' }),
        svgEl(doc, 'text', { 'data-legend-series': 'load', x: 20, y: -4, 'font-size': 11, fill: '#1e293b', text: 'Tải vào (RPS, trục trái)' }),
        svgEl(doc, 'rect', { x: 190, y: -9, width: 14, height: 4, fill: '#d97706' }),
        svgEl(doc, 'text', { 'data-legend-series': 'queue', x: 210, y: -4, 'font-size': 11, fill: '#1e293b', text: 'Tồn hàng đợi (đơn vị queue, trục phải)' }),
    ]));
    const svg = svgEl(doc, 'svg', {
        id: 'load-queue-chart', 'data-testid': 'load-queue-chart', viewBox: `0 0 ${width} ${height}`,
        width, height, role: 'img', 'aria-labelledby': 'load-queue-chart-title load-queue-chart-desc', tabindex: 0, xmlns: SVG_NS,
    }, children);
    return el(doc, 'div', {}, [svg, withText(doc, 'p', chartModel.textSummary, { id: 'load-queue-text-summary' })]);
}

// ── Redundancy cost table (P73-3) ──────────────────────────────────────────────────

const REDUNDANCY_HEADERS = ['Cấu hình', 'Chi phí (USD/tháng)', 'Chênh chi phí (USD/tháng)', '% chi phí', 'Availability vs mục tiêu', 'Tồn đỉnh',
    'RTO đo (tick rút tồn)', 'Mục tiêu RTO (tick)', 'Đạt RTO?', 'Verdict', 'Sao engine', 'Kết luận'];

function redundancyTableNode(doc, model) {
    const rows = model.rows.map((row) => el(doc, 'tr', { 'data-config-row': row.id, 'data-status': row.status }, [
        td(doc, 'labelVi', row.labelVi),
        td(doc, 'monthlyCostUsd', row.monthlyCostUsd, { 'data-unit': 'USD/tháng' }),
        td(doc, 'costDeltaUsd', row.costDeltaUsd, { 'data-unit': 'USD/tháng' }),
        td(doc, 'costChangeDisplay', row.costChangeDisplay),
        td(doc, 'availability', `${row.availability} (mục tiêu >= ${row.availabilityTarget})`),
        td(doc, 'peakQueueDepth', row.peakQueueDepth),
        td(doc, 'rtoMeasuredDrainTicks', row.rtoMeasuredDrainTicks),
        td(doc, 'rtoObjectiveDrainTicks', row.rtoObjectiveDrainTicks),
        td(doc, 'rtoMet', row.rtoMet),
        td(doc, 'verdict', row.verdict),
        td(doc, 'stars', row.stars),
        td(doc, 'status', row.status),
    ]));
    return [
        tableNode(doc, {
            id: 'redundancy-cost-table',
            caption: 'So chi phí dự phòng (USD/tháng) với mục tiêu phục hồi: cột rtoMeasuredDrainTicks là số tick rút hết tồn sau khi fault window kết thúc, so với rtoObjectiveDrainTicks. Trạng thái pass/gap gồm cả availability target và mục tiêu rút tồn.',
            head: REDUNDANCY_HEADERS,
            rows,
        }),
        withText(doc, 'p', model.tradeoffNoteVi, { id: 'redundancy-tradeoff-note' }),
    ];
}

// ── Wiring (P72-2 gate, P73-1 hypothesis-first, P73-2 lever detail) ──────────────────

/** P72-2: percentile + cost panels stay absent from the DOM until the gate unlocks. */
function wireConservationGate(root, gateEl, queueSteps, tickModel) {
    const doc = root.ownerDocument;
    const form = gateEl.querySelector('#conservation-form');
    const select = gateEl.querySelector('#conservation-tick-select');
    const input = gateEl.querySelector('#conservation-answer');
    const feedback = gateEl.querySelector('#conservation-feedback');
    const deltaOut = gateEl.querySelector('#conservation-delta');
    const unlockedHost = root.querySelector('#conservation-unlocked-panels');

    select.addEventListener('change', () => {
        const step = queueSteps[Number(select.value)];
        for (const field of ['queueStart', 'inflow', 'served', 'dropped']) gateEl.querySelector(`[data-field="${field}"]`).textContent = String(step[field]);
    });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const result = evaluateConservationAnswer(queueSteps[Number(select.value)], input.value);
        feedback.dataset.correct = String(result.correct);
        feedback.textContent = result.feedbackVi;
        deltaOut.dataset.delta = result.delta === null ? 'null' : String(result.delta);
        deltaOut.dataset.highlight = result.correct ? 'conserved' : (result.reason === 'NON_NUMERIC_OR_EMPTY' ? 'invalid' : 'mismatch');
        deltaOut.textContent = result.correct
            ? `delta = ${result.deltaText} requests (bảo toàn)`
            : `delta lệch = ${result.deltaText} ${result.delta === null ? '' : result.unit}`.trim();
        if (!result.unlocked || root.querySelector('#percentile-panel')) return;
        gateEl.dataset.unlocked = 'true';
        unlockedHost.replaceChildren(percentilePanelNode(doc, tickModel.percentilePanel), costPanelNode(doc, tickModel.costPanel));
    });
}

/** P73-1: validate the hypothesis first, run the real simulator only when it is valid. */
function wireHypothesisGates(root, scenarios, runScenario) {
    const doc = root.ownerDocument;
    const cssEscape = (value) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : value.replace(/"/g, '\\"'));
    for (const scenario of scenarios) {
        const escapedId = cssEscape(String(scenario.id));
        const section = root.querySelector(`[data-hyp-section="${escapedId}"]`);
        if (!section) continue;
        const form = section.querySelector('.hypothesis-form');
        const textarea = form.querySelector('.hypothesis-statement');
        const feedback = section.querySelector('.hypothesis-feedback');
        const submitBtn = form.querySelector('.hypothesis-submit');
        let busy = false;

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (busy) return;
            const checked = form.querySelector(`input[name="outcome-${escapedId}"]:checked`);
            const check = validateHypothesisSubmission({ statement: textarea.value, predictedOutcome: checked ? checked.value : null });
            if (!check.ok) {
                feedback.dataset.errorCode = check.code;
                feedback.dataset.submitted = 'false';
                feedback.textContent = check.feedbackVi;
                return;
            }
            busy = true;
            submitBtn.disabled = true;
            feedback.dataset.errorCode = '';
            feedback.textContent = 'Giả thuyết hợp lệ — đang chạy simulator trên public wave...';
            try {
                if (typeof runScenario !== 'function') throw new Error('runScenario adapter missing');
                const cmp = buildHypothesisComparison(
                    { scenarioId: scenario.id, statement: check.normalizedStatement, predictedOutcome: check.predictedOutcome },
                    await runScenario(scenario.id),
                    scenario,
                );
                const outcomeEl = el(doc, 'div', {
                    class: 'hypothesis-outcome',
                    dataset: {
                        scenario: scenario.id, predicted: cmp.predictedOutcome, observedVerdict: cmp.observedOutcome,
                        match: String(cmp.match), reasonCode: cmp.observed.reasonCode,
                    },
                }, [hypothesisOutcomeNode(doc, cmp)]);
                const existing = section.querySelector('.hypothesis-outcome');
                if (existing) existing.replaceWith(outcomeEl);
                else section.appendChild(outcomeEl);
                feedback.dataset.submitted = 'true';
                feedback.textContent = 'Đã chạy simulator xong — kết quả quan sát hiển thị cạnh giả thuyết.';
            } catch (err) {
                feedback.dataset.errorCode = err && err.code ? String(err.code) : 'SIMULATOR_RUN_FAILED';
                feedback.textContent = `Không thể lấy kết quả simulator: ${err && err.message ? err.message : 'lỗi không rõ'}`;
            } finally {
                busy = false;
                submitBtn.disabled = false;
            }
        });
    }
}

/** P73-2: keyboard-friendly lever detail buttons update one status line. */
function wireLeverDetails(root, resilienceModel) {
    const detailEl = root.querySelector('#lever-detail');
    const byId = new Map(resilienceModel.experiments.map((experiment) => [experiment.id, experiment]));
    for (const btn of root.querySelectorAll('.lever-inspect')) {
        btn.addEventListener('click', () => {
            const experiment = byId.get(btn.dataset.leverKey);
            if (!experiment || !detailEl) return;
            detailEl.dataset.activeLever = experiment.id;
            detailEl.textContent = `${experiment.groupVi} | ${experiment.configPath}: ${experiment.beforeValue} → ${experiment.afterValue}; `
                + `${experiment.metricLabel}: ${experiment.metricBefore} → ${experiment.metricAfter} (thay đổi đầu ra thật: ${experiment.behaviorChanged}); `
                + `chi phí ${experiment.monthlyCostUsdBefore} → ${experiment.monthlyCostUsdAfter} USD/tháng.`;
        });
    }
}

// ── Mount ─────────────────────────────────────────────────────────────────────────

/** Mount the full lab view into `root` and return a diagnostics handle; no import side effects. */
export function mountSimulationLabs(root, options = {}) {
    if (!root || root.nodeType !== 1 || typeof root.ownerDocument?.createElement !== 'function') {
        throw new TypeError('mountSimulationLabs requires a DOM element');
    }
    const doc = root.ownerDocument;
    const tickModel = options.tickModel || { chartVisible: false };
    const queueSteps = Array.isArray(tickModel.queueSteps) ? tickModel.queueSteps : [];
    const firstGateIndex = queueSteps.findIndex((step) => step.queueStart > 0 && step.dropped > 0);
    const defaultIndex = options.gateDefaultIndex ?? (firstGateIndex >= 0 ? firstGateIndex : 0);
    const gateState = { queueSteps, defaultIndex, formula: 'queueEnd = queueStart + in - served - dropped' };
    const scenarios = options.hypothesisScenarios || [];

    const shell = [
        withText(doc, 'h1', 'Phòng lab mô phỏng Phase 72–73 (public waves, engine thật)'),
        el(doc, 'section', { id: 'tick-table-section' }, [
            withText(doc, 'h2', 'Bảng số liệu theo tick'),
            tickTableNode(doc, tickModel),
            starTiersNode(doc, tickModel.starTiers),
        ]),
    ];
    if (queueSteps.length > 0 && tickModel.percentilePanel && tickModel.costPanel) {
        shell.push(conservationGateNode(doc, gateState), el(doc, 'div', { id: 'conservation-unlocked-panels' }));
    }
    shell.push(hypothesisSectionsNode(doc, scenarios, options.hypothesisRule || HYPOTHESIS_GATE_RULE));
    if (options.resilienceModel) shell.push(resilienceLeversNode(doc, options.resilienceModel));
    shell.push(el(doc, 'section', { id: 'load-queue-evidence' }, [
        withText(doc, 'h2', 'Đồ thị tải và hàng chờ & so chi phí dự phòng'),
        el(doc, 'figure', { id: 'load-queue-figure' }, [loadQueueChartNode(doc, options.chartModel)]),
        ...(options.redundancyModel ? redundancyTableNode(doc, options.redundancyModel) : []),
    ]));
    root.replaceChildren(...shell);

    const gateEl = root.querySelector('#conservation-gate');
    if (gateEl && queueSteps.length > 0) wireConservationGate(root, gateEl, queueSteps, tickModel);
    wireHypothesisGates(root, scenarios, options.runScenario);
    if (options.resilienceModel) wireLeverDetails(root, options.resilienceModel);

    return { root, get unlocked() { return gateEl ? gateEl.dataset.unlocked === 'true' : false; } };
}
