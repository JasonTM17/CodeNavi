/**
 * Browser view + DOM controller for Phase 72 / Phase 73 simulation labs.
 * Imports only pure domain helpers from `domain/sysdesign/simulation-labs.mjs` (allowed
 * components → domain direction). No side effects on module import: rendering and event
 * wiring run only when callers invoke the exported functions / `mountSimulationLabs`.
 */

import {
    HYPOTHESIS_GATE_RULE,
    evaluateConservationAnswer,
    validateHypothesisSubmission,
    buildHypothesisComparison,
} from '../../domain/sysdesign/simulation-labs.mjs';

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function renderTickTableHtml(tickModel) {
    if (!tickModel || !tickModel.chartVisible || !Array.isArray(tickModel.rows) || tickModel.rows.length === 0) {
        return `<p id="tick-table-unavailable" data-chart-visible="false">Simulator không trả timeline công khai (CE hoặc thiếu dữ liệu): bảng tick và biểu đồ liên quan được ẩn, không tạo số giả.</p>`;
    }
    const headers = [
        ['tick', 'Tick'],
        ['inflowRps', 'Tải vào (in) (RPS)'],
        ['deliveredRps', 'Thông lượng served/delivered (RPS)'],
        ['queueEnd', 'Hàng đợi cuối tick queueEnd (đơn vị tồn)'],
        ['errorRate', 'Tỉ lệ lỗi errorRate [0–1]'],
        ['droppedRps', 'Loại bỏ dropped (RPS)'],
        ['monthlyCostUsd', 'Chi phí cấu hình (USD/tháng)'],
        ['p95LatencyMs', 'p95 latency (ms)'],
        ['meanLatencyMs', 'Mean latency trung bình (ms)'],
    ];
    const body = tickModel.rows.map((r) => {
        const cells = [
            `<td data-field="tick">${r.tick}</td>`,
            `<td data-field="inflowRps">${r.inflowRps}</td>`,
            `<td data-field="deliveredRps">${r.deliveredRps}</td>`,
            `<td data-field="queueEnd">${r.queueEnd}</td>`,
            `<td data-field="errorRate">${r.errorRate}</td>`,
            `<td data-field="droppedRps">${r.droppedRps}</td>`,
            `<td data-field="monthlyCostUsd" data-unit="USD/month">${r.monthlyCostUsd}</td>`,
            `<td data-field="p95LatencyMs" data-unit="ms">${r.p95LatencyMs}</td>`,
            `<td data-field="meanLatencyMs" data-status="${escapeHtml(r.meanLatencyStatus)}" data-value="null">N/A (thiếu mẫu thô)</td>`,
        ].join('');
        return `<tr data-tick="${r.tick}">${cells}</tr>`;
    }).join('');
    return `<table id="tick-table" data-testid="tick-table" border="1" cellspacing="0" cellpadding="4">`
        + `<caption>Bảng theo tick từ public preview: tải, thông lượng, hàng đợi, lỗi (tỉ lệ) tách khỏi dropped (RPS), chi phí cấu hình USD/tháng và p95 tách biệt mean latency. ${escapeHtml(tickModel.costNoteVi)}</caption>`
        + `<thead><tr>${headers.map(([k, label]) => `<th scope="col" data-col="${k}">${escapeHtml(label)}</th>`).join('')}</tr></thead>`
        + `<tbody>${body}</tbody></table>`;
}

export function renderStarTiersHtml(starTiers) {
    if (!starTiers) return `<p id="star-tiers-unavailable">Không có dữ liệu hạng sao khi simulator CE.</p>`;
    const b = starTiers.budgets;
    const cards = starTiers.tiers.map((t) => `<article class="star-tier-card" data-star-tier="${escapeHtml(t.star)}" data-pass="${escapeHtml(t.thresholdMet)}" data-achieved="${escapeHtml(t.achievedExactly)}" style="border:1px solid #cbd5e1;padding:8px;margin:6px 0;">`
        + `<h4>${escapeHtml(t.label)} — ngưỡng chi phí <= ${escapeHtml(t.thresholdCostUsd)} USD/tháng (data-pass = đạt ngưỡng hạng, data-achieved = đúng số sao engine hiện tại)</h4>`
        + `<ul>${t.criteria.map((c) => `<li data-criterion="${escapeHtml(c.id)}" data-met="${escapeHtml(c.met)}">${escapeHtml(c.labelVi)}: hiện tại <span data-field="currentValue">${escapeHtml(c.currentValue)}</span>${c.unit ? ` ${escapeHtml(c.unit)}` : ''} — ngưỡng ${escapeHtml(c.comparator)} <span data-field="thresholdValue">${escapeHtml(c.thresholdValue)}</span> — ${c.met ? 'Đạt' : 'Chưa đạt'}</li>`).join('')}</ul>`
        + `</article>`).join('');
    const slaRef = starTiers.slaReference.map((s) => `<li data-sla-ref="${escapeHtml(s.id)}" data-met="${escapeHtml(s.met)}">${escapeHtml(s.labelVi)}: hiện tại <span data-field="slaCurrent">${escapeHtml(s.currentValue ?? 'N/A')}</span> / ngưỡng <span data-field="slaTarget">${escapeHtml(s.thresholdValue ?? 'N/A')}</span> ${escapeHtml(s.unit)}</li>`).join('');
    return `<section id="star-tiers" data-engine-stars="${escapeHtml(starTiers.engineStars)}">`
        + `<h3>Điều kiện từng hạng sao từ cấu hình đề (sla budgets)</h3>`
        + `<p id="star-budgets-summary">hardBudgetUsd = <span data-budget="hard">${escapeHtml(b.hardBudgetUsd)}</span> USD/tháng, silverBudgetUsd = <span data-budget="silver">${escapeHtml(b.silverBudgetUsd)}</span> USD/tháng, goldBudgetUsd = <span data-budget="gold">${escapeHtml(b.goldBudgetUsd)}</span> USD/tháng. Số sao engine hiện tại: <span data-field="engineStars">${escapeHtml(starTiers.engineStars)}</span> (verdict ${escapeHtml(starTiers.verdict)}).</p>`
        + cards
        + `<ul class="sla-reference">${slaRef}</ul></section>`;
}

export function renderConservationGateShellHtml(gateState) {
    const steps = gateState.queueSteps;
    const options = steps.map((s, i) => `<option value="${i}"${i === gateState.defaultIndex ? ' selected' : ''}>tick ${s.tick} (wave công khai ${escapeHtml(s.waveId ?? '')})</option>`).join('');
    const s = steps[gateState.defaultIndex];
    return `<section id="conservation-gate" data-unlocked="false">`
        + `<h3>Kiểm phương trình bảo toàn trước khi xem percentile và chi phí</h3>`
        + `<p id="conservation-unit-note">Đơn vị thống nhất: <strong>requests</strong>. Mọi vế đã quy đổi cùng đơn vị: inflow(requests) = inflowRps (RPS) × tickDurationSec (s/tick); ở đây tickDurationSec = ${s.conversionFormula.match(/tickDurationSec = ([^)]+)/)?.[1] ?? '1'}.</p>`
        + `<p id="conservation-formula">${escapeHtml(gateState.formula)}</p>`
        + `<form id="conservation-form">`
        + `<label for="conservation-tick-select">Chọn tick cần kiểm</label> <select id="conservation-tick-select" name="tickIndex">${options}</select>`
        + `<dl id="conservation-terms" style="display:grid;grid-template-columns:repeat(4,auto);gap:12px;">`
        + `<div><dt>queueStart (requests)</dt><dd data-field="queueStart">${s.queueStart}</dd></div>`
        + `<div><dt>in = inflow (requests)</dt><dd data-field="inflow">${s.inflow}</dd></div>`
        + `<div><dt>served (requests)</dt><dd data-field="served">${s.served}</dd></div>`
        + `<div><dt>dropped queue (requests)</dt><dd data-field="dropped">${s.dropped}</dd></div>`
        + `</dl>`
        + `<label for="conservation-answer">Nhập queueEnd bạn tính được (cùng đơn vị requests)</label> `
        + `<input id="conservation-answer" name="queueEnd" type="text" inputmode="decimal" autocomplete="off" size="14"> `
        + `<button id="conservation-submit" type="submit">Kiểm tra bảo toàn</button>`
        + `</form>`
        + `<p id="conservation-feedback" role="status" aria-live="polite" data-correct="">Chưa kiểm chứng: percentile và chi phí còn khóa cho tới khi bạn nhập đúng queueEnd.</p>`
        + `<output id="conservation-delta" data-delta="" data-highlight="none"></output>`
        + `</section>`
        + `<div id="conservation-unlocked-panels"></div>`;
}

export function renderPercentilePanelHtml(p) {
    return `<section id="percentile-panel" data-error-samples-excluded="true" style="border:1px solid #86efac;padding:8px;margin:6px 0;">`
        + `<h3>Percentile độ trễ — tách mẫu lỗi khỏi tập đo thành công</h3>`
        + `<p>Quy tắc: p95 tính bằng nearest-rank CHỈ trên mẫu thành công; mẫu lỗi/timeout được tách riêng (không gộp vào tập thành công, kể cả mẫu lỗi có trường latency 0 ms), số mẫu lỗi báo cáo cạnh bên. Không lấy trung bình cộng các p95.</p>`
        + `<dl>`
        + `<dt>Số mẫu thành công (successCount)</dt><dd data-field="successCount">${p.successCount}</dd>`
        + `<dt>Số mẫu lỗi/timeout tách riêng (errorCount)</dt><dd data-field="errorCount">${p.errorCount}</dd>`
        + `<dt>p95 trên mẫu thành công (successP95Ms, ms)</dt><dd data-field="successP95Ms" data-unit="ms">${p.successP95Ms}</dd>`
        + `<dt>Mean trên mẫu thành công (successMeanMs, ms — trung bình cộng mẫu thô)</dt><dd data-field="successMeanMs" data-unit="ms">${p.successMeanMs}</dd>`
        + `<dt>p95 riêng của nhóm mẫu lỗi để đối chiếu (errorP95Ms, ms)</dt><dd data-field="errorP95Ms" data-unit="ms">${p.errorP95Ms ?? 'N/A'}</dd>`
        + `<dt>Trạng thái p95 hợp nhất từ wave (pooledWaveP95Status)</dt><dd data-field="pooledWaveP95Status">${escapeHtml(p.pooledWaveP95Status)}</dd>`
        + `<dt>p95 hợp nhất (chỉ khi có mẫu thô, null khi unavailable)</dt><dd data-field="pooledWaveP95Ms">${escapeHtml(p.pooledWaveP95Ms ?? 'null')}</dd>`
        + `<dt>p95 tổng hợp do engine công bố (engineSummaryP95Ms, ms — max p95 tick public)</dt><dd data-field="engineSummaryP95Ms" data-unit="ms">${p.engineSummaryP95Ms}</dd>`
        + `<dt>p50 do engine công bố (engineSummaryP50Ms, ms — không phải mean)</dt><dd data-field="engineSummaryP50Ms" data-unit="ms">${p.engineSummaryP50Ms}</dd>`
        + `</dl></section>`;
}

export function renderCostPanelHtml(c) {
    return `<section id="cost-panel" style="border:1px solid #93c5fd;padding:8px;margin:6px 0;">`
        + `<h3>Chi phí cấu hình (đã mở khóa sau kiểm bảo toàn)</h3>`
        + `<dl>`
        + `<dt>Chi phí tháng của topology (monthlyCostUsd)</dt><dd data-field="monthlyCostUsd" data-unit="USD/tháng">${c.monthlyCostUsd}</dd>`
        + `<dt>Ngân sách cứng hardBudgetUsd (USD/tháng)</dt><dd data-field="hardBudgetUsd">${c.hardBudgetUsd}</dd>`
        + `<dt>Ngân sách bạc silverBudgetUsd (USD/tháng)</dt><dd data-field="silverBudgetUsd">${c.silverBudgetUsd}</dd>`
        + `<dt>Ngân sách vàng goldBudgetUsd (USD/tháng)</dt><dd data-field="goldBudgetUsd">${c.goldBudgetUsd}</dd>`
        + `<dt>Trong ngân sách cứng (withinHardBudget)</dt><dd data-field="withinHardBudget">${c.withinHardBudget}</dd>`
        + `</dl>`
        + `<p>Đơn vị chi phí: USD/tháng cho cấu hình chạy — không phải chi phí của riêng một tick.</p></section>`;
}

export function renderHypothesisSectionShellHtml(scenarios, rule = HYPOTHESIS_GATE_RULE) {
    const cards = scenarios.map((s) => `<section class="hypothesis-scenario" id="hyp-section-${escapeHtml(s.id)}" data-hyp-section="${escapeHtml(s.id)}" style="border:1px solid #cbd5e1;padding:10px;margin:8px 0;">`
        + `<h3>${escapeHtml(s.labelVi)}</h3>`
        + `<p class="scenario-brief">${escapeHtml(s.promptVi)}</p>`
        + `<p class="scenario-public-wave">Public wave chạy thật: <span class="public-wave-id">${escapeHtml((s.publicWaveIds || []).join(', '))}</span> (purpose=run, chỉ public wave)</p>`
        + `<form class="hypothesis-form" data-scenario-form="${escapeHtml(s.id)}">`
        + `<label>Giả thuyết của bạn (tối thiểu ${rule.minStatementChars} ký tự)<br><textarea class="hypothesis-statement" name="statement" rows="2" cols="56" placeholder="Ví dụ: tôi dự đoán ... vì cơ chế ... dẫn tới verdict ..."></textarea></label>`
        + `<fieldset class="hypothesis-outcomes"><legend>Chọn dự đoán kết quả (bắt buộc)</legend>`
        + `<label><input type="radio" class="hypothesis-radio" name="outcome-${escapeHtml(s.id)}" value="AC"> Dự đoán AC (đạt SLO)</label> `
        + `<label><input type="radio" class="hypothesis-radio" name="outcome-${escapeHtml(s.id)}" value="WA"> Dự đoán WA (vi phạm SLO / sụp đổ)</label>`
        + `</fieldset>`
        + `<button type="submit" class="hypothesis-submit">Nộp giả thuyết và chạy simulator</button>`
        + `</form>`
        + `<p class="hypothesis-feedback" role="status" aria-live="polite" data-error-code="" data-submitted="false"></p>`
        + `</section>`).join('');
    return `<section id="hypothesis-labs"><h2>Thí nghiệm sự cố: nêu giả thuyết trước khi xem kết quả</h2>`
        + `<p id="hypothesis-gate-rule">${escapeHtml(rule.ruleTextVi)} Kết quả/chart/nhận định của từng kịch bản không được render vào DOM cho tới khi giả thuyết hợp lệ.</p>`
        + cards + `</section>`;
}

export function renderHypothesisOutcomeHtml(cmp) {
    const o = cmp.observed;
    const s = o.summary || {};
    return `<h4>Đối chiếu giả thuyết và kết quả quan sát từ engine (cạnh nhau)</h4>`
        + `<p class="hypothesis-echo">Giả thuyết đã nộp: “${escapeHtml(cmp.hypothesis)}”</p>`
        + `<div class="outcome-side-by-side" style="display:grid;grid-template-columns:1fr 1fr;gap:14px;">`
        + `<div class="outcome-col-predicted" data-col="predicted" style="border:1px solid #94a3b8;padding:8px;"><h5>Kỳ vọng (giả thuyết của bạn)</h5>`
        + `<p>Dự đoán verdict: <span class="predicted-value" data-field="predictedOutcome">${escapeHtml(cmp.predictedOutcome)}</span></p></div>`
        + `<div class="outcome-col-observed" data-col="observed" style="border:1px solid #94a3b8;padding:8px;"><h5>Quan sát (simulator trên public wave)</h5>`
        + `<dl><dt>Verdict</dt><dd data-field="verdict">${escapeHtml(o.verdict)}</dd>`
        + `<dt>Reason code</dt><dd data-field="reasonCode">${escapeHtml(o.reasonCode)}</dd>`
        + `<dt>p95 latency (ms)</dt><dd data-field="p95LatencyMs">${s.p95LatencyMs}</dd>`
        + `<dt>errorRate</dt><dd data-field="errorRate">${s.errorRate}</dd>`
        + `<dt>Chi phí (USD/tháng)</dt><dd data-field="monthlyCostUsd">${o.monthlyCostUsd}</dd>`
        + `<dt>Tồn hàng đợi đỉnh</dt><dd data-field="queueDepthPeak">${s.queueDepthPeak}</dd></dl></div>`
        + `</div>`
        + `<p class="outcome-match-text">${cmp.match ? 'Giả thuyết KHỚP' : 'Giả thuyết KHÔNG KHỚP'} kết quả quan sát (dự đoán ${escapeHtml(cmp.predictedOutcome)} vs thực tế ${escapeHtml(cmp.observedOutcome)}). Public waves: ${escapeHtml(o.publicWaveIds.join(', '))}.</p>`;
}

export function renderResilienceLeversHtml(resilienceModel) {
    const rows = resilienceModel.experiments.map((e) => `<tr data-lever-row="${escapeHtml(e.id)}" data-config-key="${escapeHtml(e.configKey)}" data-validated="${e.schemaValidated}" data-changed="${e.behaviorChanged}">`
        + `<td data-field="groupVi">${escapeHtml(e.groupVi)}</td>`
        + `<td data-field="configPath"><code>${escapeHtml(e.configPath)}</code></td>`
        + `<td data-field="beforeValue">${escapeHtml(e.beforeValue)}</td>`
        + `<td data-field="afterValue">${escapeHtml(e.afterValue)}</td>`
        + `<td data-field="metricLabel">${escapeHtml(e.metricLabel)}</td>`
        + `<td data-field="metricBefore">${escapeHtml(e.metricBefore)}</td>`
        + `<td data-field="metricAfter">${escapeHtml(e.metricAfter)}</td>`
        + `<td data-field="verdictPair">${escapeHtml(e.verdictBefore)} → ${escapeHtml(e.verdictAfter)}</td>`
        + `<td data-field="costPair">${e.monthlyCostUsdBefore} → ${e.monthlyCostUsdAfter} USD/tháng</td>`
        + `<td><button type="button" class="lever-inspect" data-lever-key="${escapeHtml(e.id)}">Chi tiết ${escapeHtml(e.configKey)}</button></td>`
        + `</tr>`).join('');
    const rc = resilienceModel.unknownKeyRejection;
    const recB = resilienceModel.recoveryBaseline;
    const sens = resilienceModel.endTickSensitivity;
    return `<section id="resilience-levers"><h2>Thử các đòn bẩy chịu tải trên kịch bản công khai</h2>`
        + `<table id="resilience-levers-table" border="1" cellspacing="0" cellpadding="4"><caption>Mỗi hàng đổi đúng một trường cấu hình thật trong schema; khóa đã qua validateTopologySource và đã kiểm chứng thay đổi đầu ra simulator.</caption>`
        + `<thead><tr><th>Nhóm</th><th>Đường dẫn cấu hình</th><th>Trước</th><th>Sau</th><th>Chỉ số đo</th><th>Giá trị trước</th><th>Giá trị sau</th><th>Verdict</th><th>Chi phí</th><th>Thao tác</th></tr></thead>`
        + `<tbody>${rows}</tbody></table>`
        + `<div id="lever-detail" role="status" data-active-lever="">Chọn nút “Chi tiết” (Tab rồi Enter) để xem tóm tắt một đòn bẩy.</div>`
        + `<p id="dead-key-guard" data-rejected="${rc.rejected}" data-error-code="${escapeHtml(rc.errorCode)}">Kiểm chứng khóa cấu hình rác: đã thử truyền khóa không tồn tại trong schema — bị chặn bởi validator với mã ${escapeHtml(rc.errorCode)} (${rc.rejected ? 'đã từ chối đúng' : 'chưa từ chối'}). Không dùng dead key để giả nhận hiệu quả.</p>`
        + `<div id="recovery-timeline" data-fault-start-tick="${recB.faultStartTick}" data-fault-end-tick="${recB.faultEndTick}" data-detection-tick="${recB.detectionTick}" data-queue-cleared-tick="${recB.queueClearedTick}" data-drain-ticks-after-fault-end="${recB.drainTicksAfterFaultEnd}" data-rto-objective-ticks="${recB.rtoObjectiveTicks}" data-rto-met="${recB.rtoMet}">`
        + `<h3>Khoảng phục hồi và RTO đo trên timeline engine công khai</h3>`
        + `<p id="recovery-summary-text">${escapeHtml(recB.summaryVi)}</p>`
        + `<p id="recovery-end-tick-sensitivity">Bằng chứng fault.endTick được engine đọc: giữ nguyên startTick=${sens.faultStartTick} nhưng đổi endTick từ ${sens.shortWindow.endTick} sang ${sens.longWindow.endTick} làm tồn hàng đợi đỉnh đổi từ ${sens.shortWindow.peakQueueDepth} sang ${sens.longWindow.peakQueueDepth} và số tick có overload đổi từ ${sens.shortWindow.overloadTickCount} lên ${sens.longWindow.overloadTickCount}.</p>`
        + `</div></section>`;
}

export function renderLoadQueueChartHtml(chartModel) {
    if (!chartModel || !chartModel.visible) {
        return `<p id="load-queue-chart-hidden" data-chart-visible="false">Simulator không có dữ liệu công khai hợp lệ (CE): biểu đồ tải/hàng chờ được ẩn thay vì tạo số giả.</p>`;
    }
    return `${chartModel.svg}<p id="load-queue-text-summary">${escapeHtml(chartModel.textSummary)}</p>`;
}

export function renderRedundancyCostTableHtml(redundancyModel) {
    const rows = redundancyModel.rows.map((r) => `<tr data-config-row="${escapeHtml(r.id)}" data-status="${escapeHtml(r.status)}">`
        + `<td data-field="labelVi">${escapeHtml(r.labelVi)}</td>`
        + `<td data-field="monthlyCostUsd" data-unit="USD/tháng">${escapeHtml(r.monthlyCostUsd)}</td>`
        + `<td data-field="costDeltaUsd" data-unit="USD/tháng">${escapeHtml(r.costDeltaUsd)}</td>`
        + `<td data-field="costChangeDisplay">${escapeHtml(r.costChangeDisplay)}</td>`
        + `<td data-field="availability">${escapeHtml(r.availability)} (mục tiêu >= ${escapeHtml(r.availabilityTarget)})</td>`
        + `<td data-field="peakQueueDepth">${escapeHtml(r.peakQueueDepth)}</td>`
        + `<td data-field="rtoMeasuredDrainTicks">${escapeHtml(r.rtoMeasuredDrainTicks)}</td>`
        + `<td data-field="rtoObjectiveDrainTicks">${escapeHtml(r.rtoObjectiveDrainTicks)}</td>`
        + `<td data-field="rtoMet">${escapeHtml(r.rtoMet)}</td>`
        + `<td data-field="verdict">${escapeHtml(r.verdict)}</td>`
        + `<td data-field="stars">${escapeHtml(r.stars)}</td>`
        + `<td data-field="status">${escapeHtml(r.status)}</td>`
        + `</tr>`).join('');
    return `<table id="redundancy-cost-table" border="1" cellspacing="0" cellpadding="4">`
        + `<caption>So chi phí dự phòng (USD/tháng) với mục tiêu phục hồi: cột rtoMeasuredDrainTicks là số tick rút hết tồn sau khi fault window kết thúc, so với rtoObjectiveDrainTicks. Trạng thái pass/gap gồm cả availability target và mục tiêu rút tồn.</caption>`
        + `<thead><tr><th>Cấu hình</th><th>Chi phí (USD/tháng)</th><th>Chênh chi phí (USD/tháng)</th><th>% chi phí</th><th>Availability vs mục tiêu</th><th>Tồn đỉnh</th><th>RTO đo (tick rút tồn)</th><th>Mục tiêu RTO (tick)</th><th>Đạt RTO?</th><th>Verdict</th><th>Sao engine</th><th>Kết luận</th></tr></thead>`
        + `<tbody>${rows}</tbody></table>`
        + `<p id="redundancy-tradeoff-note">${escapeHtml(redundancyModel.tradeoffNoteVi)}</p>`;
}

/**
 * Mount the full lab view into `root` (a DOM element). Returns a small handle with state
 * getters for diagnostics. Event handlers are attached only here, never at import time.
 */
export function mountSimulationLabs(root, options = {}) {
    if (!root || typeof root.innerHTML !== 'string') throw new TypeError('mountSimulationLabs requires a DOM element');
    const doc = root.ownerDocument;
    const tickModel = options.tickModel || { chartVisible: false };
    const queueSteps = Array.isArray(tickModel.queueSteps) ? tickModel.queueSteps : [];
    const defaultIdxRaw = queueSteps.findIndex((s) => s.queueStart > 0 && s.dropped > 0);
    const gateState = {
        queueSteps,
        defaultIndex: options.gateDefaultIndex ?? (defaultIdxRaw >= 0 ? defaultIdxRaw : 0),
        formula: 'queueEnd = queueStart + in - served - dropped',
    };
    const scenarios = options.hypothesisScenarios || [];

    const parts = [];
    parts.push('<h1>Phòng lab mô phỏng Phase 72–73 (public waves, engine thật)</h1>');
    parts.push('<section id="tick-table-section"><h2>Bảng số liệu theo tick</h2>');
    parts.push(renderTickTableHtml(tickModel));
    parts.push(renderStarTiersHtml(tickModel.starTiers));
    parts.push('</section>');
    if (queueSteps.length > 0 && tickModel.percentilePanel && tickModel.costPanel) {
        parts.push(renderConservationGateShellHtml(gateState));
    }
    parts.push(renderHypothesisSectionShellHtml(scenarios, options.hypothesisRule || HYPOTHESIS_GATE_RULE));
    if (options.resilienceModel) parts.push(renderResilienceLeversHtml(options.resilienceModel));
    parts.push('<section id="load-queue-evidence"><h2>Đồ thị tải và hàng chờ & so chi phí dự phòng</h2>');
    parts.push(`<figure id="load-queue-figure" style="margin:0;">${renderLoadQueueChartHtml(options.chartModel)}</figure>`);
    if (options.redundancyModel) parts.push(renderRedundancyCostTableHtml(options.redundancyModel));
    parts.push('</section>');

    root.innerHTML = parts.join('\n');

    // P72-2 conservation gate wiring (percentile + cost panels absent from DOM until unlocked).
    const gateEl = root.querySelector('#conservation-gate');
    if (gateEl && queueSteps.length > 0) {
        const form = gateEl.querySelector('#conservation-form');
        const select = gateEl.querySelector('#conservation-tick-select');
        const input = gateEl.querySelector('#conservation-answer');
        const feedback = gateEl.querySelector('#conservation-feedback');
        const deltaOut = gateEl.querySelector('#conservation-delta');
        const unlockedHost = root.querySelector('#conservation-unlocked-panels');

        const syncStepTerms = () => {
            const idx = Number(select.value);
            const s = queueSteps[idx];
            gateEl.querySelector('[data-field="queueStart"]').textContent = String(s.queueStart);
            gateEl.querySelector('[data-field="inflow"]').textContent = String(s.inflow);
            gateEl.querySelector('[data-field="served"]').textContent = String(s.served);
            gateEl.querySelector('[data-field="dropped"]').textContent = String(s.dropped);
        };
        select.addEventListener('change', syncStepTerms);

        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const idx = Number(select.value);
            const step = queueSteps[idx];
            const result = evaluateConservationAnswer(step, input.value);
            feedback.dataset.correct = String(result.correct);
            feedback.textContent = result.feedbackVi;
            deltaOut.dataset.delta = result.delta === null ? 'null' : String(result.delta);
            deltaOut.dataset.highlight = result.correct ? 'conserved' : (result.reason === 'NON_NUMERIC_OR_EMPTY' ? 'invalid' : 'mismatch');
            deltaOut.textContent = result.correct
                ? `delta = ${result.deltaText} requests (bảo toàn)`
                : `delta lệch = ${result.deltaText} ${result.delta === null ? '' : result.unit}`.trim();

            if (result.unlocked && !root.querySelector('#percentile-panel')) {
                gateEl.dataset.unlocked = 'true';
                const holder = doc.createElement('div');
                holder.innerHTML = renderPercentilePanelHtml(tickModel.percentilePanel) + renderCostPanelHtml(tickModel.costPanel);
                while (holder.firstChild) unlockedHost.appendChild(holder.firstChild);
            }
        });
    }

    // P73-1 hypothesis-first gates: validate first, run real simulator only when valid.
    const runScenario = options.runScenario;
    for (const s of scenarios) {
        const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(String(s.id)) : String(s.id).replace(/"/g, '\\"');
        const section = root.querySelector(`[data-hyp-section="${escapedId}"]`);
        if (!section) continue;
        const form = section.querySelector('.hypothesis-form');
        const textarea = form.querySelector('.hypothesis-statement');
        const feedback = section.querySelector('.hypothesis-feedback');
        let busy = false;

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (busy) return;
            const selected = form.querySelector(`input[name="outcome-${escapedId}"]:checked`);
            const predictedOutcome = selected ? selected.value : null;
            const check = validateHypothesisSubmission({ statement: textarea.value, predictedOutcome });
            if (!check.ok) {
                feedback.dataset.errorCode = check.code;
                feedback.dataset.submitted = 'false';
                feedback.textContent = check.feedbackVi;
                return;
            }

            busy = true;
            const submitBtn = form.querySelector('.hypothesis-submit');
            submitBtn.disabled = true;
            feedback.dataset.errorCode = '';
            feedback.textContent = 'Giả thuyết hợp lệ — đang chạy simulator trên public wave...';
            try {
                if (typeof runScenario !== 'function') throw new Error('runScenario adapter missing');
                const runResult = await runScenario(s.id);
                const cmp = buildHypothesisComparison({ scenarioId: s.id, statement: check.normalizedStatement, predictedOutcome: check.predictedOutcome }, runResult, s);
                const outcomeEl = doc.createElement('div');
                outcomeEl.className = 'hypothesis-outcome';
                outcomeEl.dataset.scenario = s.id;
                outcomeEl.dataset.predicted = cmp.predictedOutcome;
                outcomeEl.dataset.observedVerdict = cmp.observedOutcome;
                outcomeEl.dataset.match = String(cmp.match);
                outcomeEl.dataset.reasonCode = cmp.observed.reasonCode;
                outcomeEl.innerHTML = renderHypothesisOutcomeHtml(cmp);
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

    // P73-2 lever detail buttons (keyboard-friendly <button type="button">).
    if (options.resilienceModel) {
        const detailEl = root.querySelector('#lever-detail');
        const byId = new Map(options.resilienceModel.experiments.map((e) => [e.id, e]));
        root.querySelectorAll('.lever-inspect').forEach((btn) => {
            btn.addEventListener('click', () => {
                const e = byId.get(btn.dataset.leverKey);
                if (!e || !detailEl) return;
                detailEl.dataset.activeLever = e.id;
                detailEl.textContent = `${e.groupVi} | ${e.configPath}: ${e.beforeValue} → ${e.afterValue}; ${e.metricLabel}: ${e.metricBefore} → ${e.metricAfter} (thay đổi đầu ra thật: ${e.behaviorChanged}); chi phí ${e.monthlyCostUsdBefore} → ${e.monthlyCostUsdAfter} USD/tháng.`;
            });
        });
    }

    return {
        root,
        get unlocked() {
            return gateEl ? gateEl.dataset.unlocked === 'true' : false;
        },
    };
}
