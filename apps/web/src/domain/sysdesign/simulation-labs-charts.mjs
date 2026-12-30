import { HYPOTHESIS_MIN_STATEMENT_CHARS, HYPOTHESIS_OUTCOME_OPTIONS, assertPublicPreview, escapeXml, round2, round3 } from './simulation-labs-primitives.mjs';
import { percentChange } from './simulation-ledger.mjs';

// Simulation lab chart/hypothesis models (P3 domain split from ./simulation-labs.mjs).
export function validateHypothesisSubmission(input = {}) {
    const raw = input.statement;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return {
            ok: false,
            code: 'HYPOTHESIS_EMPTY',
            statementLength: 0,
            minLength: HYPOTHESIS_MIN_STATEMENT_CHARS,
            feedbackVi: 'Giả thuyết không được để trống. Hãy viết giả thuyết cụ thể trước khi chạy simulator.',
        };
    }
    const normalized = raw.trim().replace(/\s+/g, ' ');
    if (normalized.length < HYPOTHESIS_MIN_STATEMENT_CHARS) {
        return {
            ok: false,
            code: 'HYPOTHESIS_TOO_SHORT',
            statementLength: normalized.length,
            minLength: HYPOTHESIS_MIN_STATEMENT_CHARS,
            feedbackVi: `Giả thuyết quá ngắn (${normalized.length} ký tự; yêu cầu tối thiểu ${HYPOTHESIS_MIN_STATEMENT_CHARS} ký tự). Nêu rõ cơ chế và hậu quả kỳ vọng.`,
        };
    }
    const predictedOutcome = input.predictedOutcome;
    if (!HYPOTHESIS_OUTCOME_OPTIONS.includes(predictedOutcome)) {
        return {
            ok: false,
            code: 'HYPOTHESIS_OUTCOME_REQUIRED',
            statementLength: normalized.length,
            normalizedStatement: normalized,
            feedbackVi: 'Phải chọn kết quả dự đoán rõ ràng: AC (đạt SLO) hoặc WA (vi phạm SLO/sụp đổ).',
        };
    }
    return {
        ok: true,
        code: null,
        normalizedStatement: normalized,
        statementLength: normalized.length,
        predictedOutcome,
    };
}

/** Extract public-only summary from a SimulationResult (never reads crashReport). */
export function summarizePublicRun(result) {
    const preview = result?.systemDesignPreview;
    assertPublicPreview(preview);
    return {
        verdict: result.verdict,
        reasonCode: result.reasonCode,
        sloMet: Boolean(result.sloMet),
        stars: result.stars,
        monthlyCostUsd: result.monthlyCostUsd,
        passed: result.passed,
        total: result.total,
        summary: { ...(preview.summary || {}) },
        publicWaveIds: (preview.waves || []).map((w) => w.waveId),
        publicWaveCount: (preview.waves || []).length,
        tickCount: (preview.timeline || []).length,
    };
}

/** Build side-by-side hypothesis vs observed comparison (re-validates hypothesis defensively). */
export function buildHypothesisComparison(hypothesisInput, result, scenarioMeta = {}) {
    const check = validateHypothesisSubmission(hypothesisInput);
    if (!check.ok) {
        throw Object.assign(new Error(check.feedbackVi), { code: check.code });
    }
    const observed = summarizePublicRun(result);
    return {
        scenarioId: hypothesisInput.scenarioId || scenarioMeta.id || null,
        scenarioLabelVi: scenarioMeta.labelVi || null,
        hypothesis: check.normalizedStatement,
        statementLength: check.statementLength,
        predictedOutcome: check.predictedOutcome,
        observedOutcome: observed.verdict,
        match: check.predictedOutcome === observed.verdict,
        observed,
        publicWaveOnly: true,
        purpose: 'run',
        hiddenDataIncluded: false,
    };
}

/**
 * Measure detection, peak backlog, recovery and drain/RTO from real engine public timeline
 * (`overloadedNodeIds`, `deliveredRps` vs `rps`, `queueDepth`) on a fault window [startTick, endTick].
 */
export function measureRecoveryOnPublicTimeline(timeline, options = {}) {
    const list = (Array.isArray(timeline) ? timeline : []).map((t) => ({
        tick: Number(t.tick),
        loadRps: Number(t.rps ?? 0),
        throughputRps: Number(t.deliveredRps ?? 0),
        backlog: Number(t.queueDepth ?? 0),
        errorRate: Number(t.errorRate ?? 0),
        overload: Array.isArray(t.overloadedNodeIds) && t.overloadedNodeIds.length > 0,
    })).sort((a, b) => a.tick - b.tick);
    if (list.length === 0) throw new RangeError('timeline must contain at least one public tick');

    const faultStartTick = Number(options.faultStartTick ?? 0);
    const faultEndTick = Number(options.faultEndTick ?? faultStartTick);
    const objectiveTicks = Number(options.recoveryObjectiveTicks ?? 2);
    const tickDurationSec = Number(options.tickDurationSec ?? 1);

    const isDegraded = (p) => p.overload || p.throughputRps < p.loadRps || p.backlog > 0;
    const detectionPoint = list.find((p) => p.tick >= faultStartTick && (p.overload || p.errorRate > (options.targetMaxErrorRate ?? 0))) || null;
    const detectionTick = detectionPoint ? detectionPoint.tick : null;
    const detectionDelayTicks = detectionTick !== null ? detectionTick - faultStartTick : null;

    let peakQueueDepth = -1;
    let peakQueueTick = list[0].tick;
    for (const p of list) {
        if (p.backlog > peakQueueDepth) {
            peakQueueDepth = p.backlog;
            peakQueueTick = p.tick;
        }
    }

    let firstDegradedIdx = list.findIndex((p) => p.tick >= faultStartTick && isDegraded(p));
    let degradationEndExclusiveTick = null;
    let degradationWindowTicks = 0;
    if (firstDegradedIdx >= 0) {
        let endIdx = firstDegradedIdx;
        while (endIdx + 1 < list.length && isDegraded(list[endIdx + 1])) endIdx += 1;
        const next = list[endIdx + 1];
        degradationEndExclusiveTick = next ? next.tick : list[endIdx].tick + tickDurationSec;
        degradationWindowTicks = round3(degradationEndExclusiveTick - list[firstDegradedIdx].tick);
    }

    const afterFault = list.filter((p) => p.tick > faultEndTick);
    const capacityRecoveryPoint = afterFault[0] || list.find((p) => p.tick >= faultEndTick) || list[list.length - 1];
    const capacityRecoveryTick = capacityRecoveryPoint.tick;
    const hadDegradation = peakQueueDepth > 0 || list.some((p) => p.tick >= faultStartTick && p.overload);
    let queueClearedPoint = hadDegradation ? list.find((p) => p.tick >= capacityRecoveryTick && p.backlog === 0) : null;
    let queueClearedTick = queueClearedPoint ? queueClearedPoint.tick : (hadDegradation ? null : capacityRecoveryTick);

    // Prefer first tick >= capacityRecoveryTick with backlog == 0 AND no overload for full steady recovery.
    const fullRecoveryPoint = hadDegradation
        ? list.find((p) => p.tick >= capacityRecoveryTick && p.backlog === 0 && !p.overload) || queueClearedPoint
        : null;
    if (fullRecoveryPoint) queueClearedTick = fullRecoveryPoint.tick;

    const drainTicksAfterFaultEnd = hadDegradation
        ? (queueClearedTick !== null ? round3(queueClearedTick - faultEndTick) : null)
        : 0;
    const drainTicksAfterCapacityRecovery = hadDegradation
        ? (queueClearedTick !== null ? round3(queueClearedTick - capacityRecoveryTick) : null)
        : 0;
    const rtoMet = drainTicksAfterFaultEnd !== null ? drainTicksAfterFaultEnd <= objectiveTicks : false;

    const detectionText = detectionTick !== null
        ? `phát hiện overload tại tick ${detectionTick} (trễ ${detectionDelayTicks} tick)`
        : 'không có mốc overload nào được phát hiện trong cửa sổ quan sát';
    const clearText = hadDegradation
        ? `tồn về 0 hoàn toàn tại tick ${queueClearedTick}`
        : 'không tích lũy tồn hàng đợi trong suốt kịch bản';
    const summaryVi = `Mốc sự cố tick ${faultStartTick}–${faultEndTick}: ${detectionText}; tồn hàng đợi đỉnh ${peakQueueDepth} đơn vị tại tick ${peakQueueTick}; mốc công suất phục hồi sau sự cố tick ${capacityRecoveryTick}; ${clearText}; khoảng rút tồn sau khi hết sự cố = ${drainTicksAfterFaultEnd} tick (mục tiêu <= ${objectiveTicks} tick → ${rtoMet ? 'ĐẠT' : 'CHƯA ĐẠT'}). Giả định quy đổi giây: 1 tick = ${tickDurationSec} s (engine không khai tickDurationSec).`;

    return {
        faultStartTick,
        faultEndTick,
        detectionTick,
        detectionDelayTicks,
        peakQueueDepth,
        peakQueueTick,
        capacityRecoveryTick,
        queueClearedTick,
        drainTicksAfterFaultEnd,
        drainTicksAfterCapacityRecovery,
        degradationWindowTicks,
        hadDegradation,
        rtoMeasuredTicks: drainTicksAfterFaultEnd,
        rtoObjectiveTicks: objectiveTicks,
        rtoMet,
        rtoUnit: 'tick',
        rtoSecondsIfTickDurationSec: drainTicksAfterFaultEnd === null ? null : round3(drainTicksAfterFaultEnd * tickDurationSec),
        tickDurationSecAssumed: tickDurationSec,
        tickDurationDeclaredByEngine: false,
        summaryVi,
    };
}

/** Build real inline SVG load-and-queue chart model (dual labelled axes, legend, title/desc). */
export function buildLoadQueueChartModel(runOrPreview, options = {}) {
    const result = runOrPreview?.systemDesignPreview ? runOrPreview : null;
    const preview = result ? result.systemDesignPreview : runOrPreview;
    const verdict = options.verdict ?? result?.verdict ?? (preview ? 'WA' : 'CE');
    if (verdict === 'CE' || !preview || !Array.isArray(preview.timeline) || preview.timeline.length === 0) {
        return {
            visible: false,
            reason: verdict === 'CE' ? 'SIMULATOR_VERDICT_CE' : 'NO_PUBLIC_TIMELINE',
            svg: null,
            loadPoints: [],
            queuePoints: [],
            syntheticDataCreated: false,
        };
    }
    assertPublicPreview(preview, options.forbiddenTokens || []);

    const ticks = preview.timeline;
    const width = 760;
    const height = 290;
    const padL = 58;
    const padR = 64;
    const padT = 26;
    const padB = 48;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const axisY = round2(padT + plotH);

    const loadValues = ticks.map((t) => Number(t.rps));
    const queueValues = ticks.map((t) => Number(t.queueDepth ?? 0));
    const peakLoadRps = Math.max(...loadValues);
    const peakQueueDepth = Math.max(...queueValues);
    const loadScaleMax = Math.max(peakLoadRps, 1);
    const queueScaleMax = Math.max(peakQueueDepth, 1);

    const loadPoints = ticks.map((t, i) => {
        const x = round2(padL + (ticks.length === 1 ? plotW / 2 : (i * plotW) / (ticks.length - 1)));
        const y = round2(axisY - (loadValues[i] / loadScaleMax) * plotH);
        return { tick: Number(t.tick), index: i, value: loadValues[i], x, y };
    });
    const queuePoints = ticks.map((t, i) => {
        const x = round2(padL + (ticks.length === 1 ? plotW / 2 : (i * plotW) / (ticks.length - 1)));
        const y = round2(axisY - (queueValues[i] / queueScaleMax) * plotH);
        return { tick: Number(t.tick), index: i, value: queueValues[i], x, y };
    });

    const peakLoadTick = ticks[loadValues.indexOf(peakLoadRps)].tick;
    const peakQueueTick = ticks[queueValues.indexOf(peakQueueDepth)].tick;
    const rec = options.recovery || null;
    const recoveryPhrase = rec
        ? `Tồn rút về 0 tại tick ${rec.queueClearedTick}, rút tồn sau khi hết sự cố mất ${rec.drainTicksAfterFaultEnd} tick (mục tiêu <= ${rec.rtoObjectiveTicks} tick).`
        : 'Không kèm phép đo phục hồi riêng.';
    const descText = `Đồ thị tải vào và hàng đợi trên ${ticks.length} tick công khai: đỉnh tải ${peakLoadRps} RPS tại tick ${peakLoadTick}, đỉnh hàng đợi ${peakQueueDepth} đơn vị tại tick ${peakQueueTick}. ${recoveryPhrase}`;

    const perTickParts = ticks.map((t, i) => `T${t.tick}: tải ${loadValues[i]} RPS, tồn ${queueValues[i]}`);
    const textSummary = `${descText} Số liệu từng tick: ${perTickParts.join('; ')}. Trục tung trái đo tải bằng RPS (thang 0–${loadScaleMax}), trục tung phải đo tồn hàng đợi theo đơn vị queue (thang 0–${queueScaleMax}), hai thang không trộn lẫn.`;

    const toPolyPoints = (pts) => pts.map((p) => `${p.x},${p.y}`).join(' ');
    const parts = [];
    parts.push(`<svg id="load-queue-chart" data-testid="load-queue-chart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="load-queue-chart-title load-queue-chart-desc" tabindex="0">`);
    parts.push(`<title id="load-queue-chart-title">Đồ thị tải (RPS) và tồn hàng đợi theo tick — public preview</title>`);
    parts.push(`<desc id="load-queue-chart-desc">${escapeXml(descText)}</desc>`);
    // Subtle horizontal grid lines at 0%, 50%, 100% of each axis scale.
    for (const frac of [0, 0.5, 1]) {
        const y = round2(axisY - frac * plotH);
        parts.push(`<line class="grid-line" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#e2e8f0" stroke-width="1"/>`);
    }
    parts.push(`<line class="axis axis-x" x1="${padL}" y1="${axisY}" x2="${width - padR}" y2="${axisY}" stroke="#1e293b" stroke-width="1.5"/>`);
    parts.push(`<line class="axis axis-y axis-y-load" x1="${padL}" y1="${padT}" x2="${padL}" y2="${axisY}" stroke="#2563eb" stroke-width="1.5"/>`);
    parts.push(`<line class="axis axis-y axis-y-queue" x1="${width - padR}" y1="${padT}" x2="${width - padR}" y2="${axisY}" stroke="#d97706" stroke-width="1.5"/>`);
    // Axis numeric ticks.
    for (const frac of [0, 0.5, 1]) {
        const y = round2(axisY - frac * plotH);
        parts.push(`<text class="axis-tick-label load-tick-label" x="${padL - 8}" y="${round2(y + 4)}" text-anchor="end" font-size="10" fill="#1d4ed8">${round2(frac * loadScaleMax)}</text>`);
        parts.push(`<text class="axis-tick-label queue-tick-label" x="${width - padR + 8}" y="${round2(y + 4)}" text-anchor="start" font-size="10" fill="#b45309">${round2(frac * queueScaleMax)}</text>`);
    }
    for (const p of loadPoints) {
        parts.push(`<text class="x-tick-label" x="${p.x}" y="${axisY + 16}" text-anchor="middle" font-size="10" fill="#334155">${p.tick}</text>`);
    }
    parts.push(`<text class="axis-title" x="${round2(padL + plotW / 2)}" y="${height - 6}" text-anchor="middle" font-size="11" fill="#0f172a">Tick (trục hoành)</text>`);
    parts.push(`<text class="axis-title" x="${padL}" y="${padT - 10}" text-anchor="start" font-size="11" fill="#1d4ed8">Tải RPS (trái)</text>`);
    parts.push(`<text class="axis-title" x="${width - padR}" y="${padT - 10}" text-anchor="end" font-size="11" fill="#b45309">Tồn queue (phải)</text>`);
    // Series polylines.
    parts.push(`<polyline data-series="load" class="series series-load" fill="none" stroke="#2563eb" stroke-width="2.5" points="${toPolyPoints(loadPoints)}"/>`);
    parts.push(`<polyline data-series="queue" class="series series-queue" fill="none" stroke="#d97706" stroke-width="2.5" points="${toPolyPoints(queuePoints)}"/>`);
    for (const p of loadPoints) {
        parts.push(`<circle data-series="load" data-tick="${p.tick}" data-value="${p.value}" cx="${p.x}" cy="${p.y}" r="3.6" fill="#2563eb"/>`);
    }
    for (const p of queuePoints) {
        parts.push(`<circle data-series="queue" data-tick="${p.tick}" data-value="${p.value}" cx="${p.x}" cy="${p.y}" r="3.6" fill="#d97706"/>`);
    }
    // Legend.
    parts.push(`<g class="legend" transform="translate(${padL + 120}, 4)">`);
    parts.push(`<rect x="0" y="-9" width="14" height="4" fill="#2563eb"/>`);
    parts.push(`<text data-legend-series="load" x="20" y="-4" font-size="11" fill="#1e293b">Tải vào (RPS, trục trái)</text>`);
    parts.push(`<rect x="190" y="-9" width="14" height="4" fill="#d97706"/>`);
    parts.push(`<text data-legend-series="queue" x="210" y="-4" font-size="11" fill="#1e293b">Tồn hàng đợi (đơn vị queue, trục phải)</text>`);
    parts.push(`</g>`);
    parts.push(`</svg>`);

    return {
        visible: true,
        reason: null,
        svg: parts.join(''),
        width,
        height,
        loadPoints,
        queuePoints,
        peakLoadRps,
        peakLoadTick,
        peakQueueDepth,
        peakQueueTick,
        recoveryDrainTicksAfterFaultEnd: rec ? rec.drainTicksAfterFaultEnd : null,
        recoveryClearedTick: rec ? rec.queueClearedTick : null,
        descText,
        textSummary,
        seriesMeta: {
            load: { key: 'rps', unit: 'RPS', axis: 'left', scaleMax: loadScaleMax },
            queue: { key: 'queueDepth', unit: 'engine queue units', axis: 'right', scaleMax: queueScaleMax },
        },
        syntheticDataCreated: false,
    };
}

/**
 * Recover plot geometry from a chart model: the model publishes only sampled
 * coordinates plus the per-series scale, so the axis baseline and the plot height are
 * solved from two samples with different values instead of duplicating the padding
 * constants here (a second copy would drift the first time that layout changed).
 */
export function resolveChartGeometry(chartModel) {
    const width = Number(chartModel.width);
    const height = Number(chartModel.height);
    const all = [...chartModel.loadPoints, ...chartModel.queuePoints];
    const left = Math.min(...all.map((point) => Number(point.x)));
    const right = Math.max(...all.map((point) => Number(point.x)));
    const scaleOf = (series) => Number(chartModel.seriesMeta?.[series]?.scaleMax ?? 1) || 1;
    const solve = (points, scaleMax) => {
        for (let i = 0; i < points.length; i += 1) {
            for (let j = i + 1; j < points.length; j += 1) {
                const dv = Number(points[i].value) - Number(points[j].value);
                if (dv === 0) continue;
                const plotH = (scaleMax * (Number(points[j].y) - Number(points[i].y))) / dv;
                const axisY = Number(points[i].y) + (Number(points[i].value) / scaleMax) * plotH;
                if (plotH > 0) return { plotH, axisY };
            }
        }
        return null;
    };
    const loadScaleMax = scaleOf('load');
    const queueScaleMax = scaleOf('queue');
    const solved = solve(chartModel.loadPoints, loadScaleMax) || solve(chartModel.queuePoints, queueScaleMax) || { plotH: 0, axisY: height };
    return { width, height, left, right, loadScaleMax, queueScaleMax, ...solved };
}

/** Build redundancy cost vs recovery-objective comparison model (baseline vs HA). */
export function buildRedundancyCostTableModel({ baselineRun, haRun, spec, baselineRecovery, haRecovery, recoveryObjectiveTicks }) {
    assertPublicPreview(baselineRun.systemDesignPreview);
    assertPublicPreview(haRun.systemDesignPreview);
    const objective = recoveryObjectiveTicks ?? baselineRecovery.rtoObjectiveTicks;
    const availabilityTarget = spec.sla.minAvailability ?? (1 - spec.sla.maxErrorRate);
    const costBase = Number(baselineRun.monthlyCostUsd);
    const costHa = Number(haRun.monthlyCostUsd);
    const extraCost = round3(costHa - costBase);
    const pct = percentChange(costBase, costHa);

    const makeRow = (id, labelVi, run, rec, deltaCost, pctVal, pctDisplay) => {
        const availability = Number(run.systemDesignPreview.summary.availability);
        const meetsAvailabilityTarget = availability >= availabilityTarget;
        const rtoMet = Boolean(rec.rtoMet);
        return {
            id,
            labelVi,
            monthlyCostUsd: Number(run.monthlyCostUsd),
            costDeltaUsd: deltaCost,
            costUnit: 'USD/tháng',
            costChangePercentVsBaseline: pctVal,
            costChangeDisplay: pctDisplay,
            availability,
            availabilityTarget,
            meetsAvailabilityTarget,
            verdict: run.verdict,
            reasonCode: run.reasonCode,
            stars: run.stars,
            peakQueueDepth: rec.peakQueueDepth,
            detectionTick: rec.detectionTick,
            queueClearedTick: rec.queueClearedTick,
            rtoMeasuredDrainTicks: rec.drainTicksAfterFaultEnd,
            rtoObjectiveDrainTicks: objective,
            rtoUnit: 'tick (rút hết tồn sau khi hết fault window)',
            rtoMet,
            status: meetsAvailabilityTarget && rtoMet ? 'pass' : 'gap',
        };
    };

    return {
        costUnit: 'USD/tháng',
        timeUnitNote: 'Mục tiêu RTO đo bằng số tick rút hết tồn sau khi kết thúc fault window (1 s/tick chỉ là giả định quy đổi, engine không khai tickDurationSec).',
        availabilityTarget,
        recoveryObjectiveDrainTicks: objective,
        extraMonthlyCostUsd: extraCost,
        costChangePercent: pct,
        rows: [
            makeRow('baseline', `Đối chứng tối thiểu (${baselineRun.stars}★ engine, không thêm replica)`, baselineRun, baselineRecovery, 0, 0, 'mốc đối chứng (0%)'),
            makeRow('ha_redundant', `Thêm dự phòng (HA replica tăng công suất, ${haRun.stars}★ engine)`, haRun, haRecovery, extraCost, pct.percent, pct.display),
        ],
        tradeoffNoteVi: `Thêm dự phòng tốn thêm ${extraCost} USD/tháng (từ ${costBase} lên ${costHa} USD/tháng, ${pct.display}) và đổi hạng sao engine từ ${baselineRun.stars}★ xuống ${haRun.stars}★ do ngưỡng goldBudgetUsd, nhưng rút tồn sau sự cố từ ${baselineRecovery.drainTicksAfterFaultEnd} tick xuống ${haRecovery.drainTicksAfterFaultEnd} tick (mục tiêu <= ${objective} tick). Cả hai đều không có bằng chứng mất dữ liệu đã xác nhận — đây là chênh lệch phục hồi/tồn hàng đợi, không phải mất dữ liệu.`,
    };
}
