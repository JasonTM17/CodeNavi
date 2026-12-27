/**
 * Pure TC-73 incident / resilience math and incident-timeline analysis. Browser-safe:
 * no I/O, no simulator imports, no real infrastructure touched (`scope: 'simulator_only'`).
 */

export const FAILURE_LAB_SCOPE = Object.freeze({
    scope: 'simulator_only',
    externalInfraTouched: false,
});

const round3 = (value) => {
    const r = Math.round(Number(value) * 1000) / 1000;
    return Object.is(r, -0) ? 0 : r;
};

function nonNeg(value, name, fallback) {
    const v = value === undefined ? fallback : Number(value);
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`${name} must be a finite non-negative number`);
    return v;
}

/**
 * Replica outage backlog math. Default `droppedDuringOutage = 0` ("tạo thêm backlog nếu
 * không loại bỏ"): backlogAdded = max(0, loadRps - outageCapacityRps) × outageSeconds − droppedDuringOutage
 * (droppedDuringOutage is total requests dropped during the outage window).
 */
export function replicaOutageMath({
    totalReplicas,
    capacityPerReplicaRps,
    loadRps,
    outageSeconds,
    postRecoveryCapacityPerReplicaRps,
    postRecoveryCapacityRps: postRecoveryCapacityOverride,
    droppedDuringOutage = 0,
} = {}) {
    const total = nonNeg(totalReplicas, 'totalReplicas');
    const perCap = nonNeg(capacityPerReplicaRps, 'capacityPerReplicaRps');
    const load = nonNeg(loadRps, 'loadRps');
    const outSec = nonNeg(outageSeconds, 'outageSeconds');
    const droppedTotal = nonNeg(droppedDuringOutage, 'droppedDuringOutage', 0);

    const preCapacityRps = total * perCap;
    const outageReplicas = Math.max(0, total - 1);
    const outageCapacityRps = outageReplicas * perCap;
    const deficitRps = Math.max(0, load - outageCapacityRps);
    const preSurplusRps = preCapacityRps - load;
    const backlogGeneratedRpsIntegral = deficitRps * outSec;
    const backlogAdded = Math.max(0, backlogGeneratedRpsIntegral - droppedTotal);

    const postCapRps = postRecoveryCapacityOverride !== undefined
        ? nonNeg(postRecoveryCapacityOverride, 'postRecoveryCapacityRps')
        : total * (postRecoveryCapacityPerReplicaRps !== undefined
            ? nonNeg(postRecoveryCapacityPerReplicaRps, 'postRecoveryCapacityPerReplicaRps')
            : perCap);
    const drainSurplusRps = postCapRps - load;

    let drainSeconds = 0;
    let cannotDrainWithoutScaling = false;
    if (backlogAdded > 0) {
        if (drainSurplusRps <= 0) {
            drainSeconds = null;
            cannotDrainWithoutScaling = true;
        } else {
            drainSeconds = backlogAdded / drainSurplusRps;
        }
    }

    return {
        totalReplicas: total,
        replicasDuringOutage: outageReplicas,
        capacityPerReplicaRps: perCap,
        loadRps: load,
        outageSeconds: outSec,
        preCapacityRps: round3(preCapacityRps),
        preSurplusRps: round3(preSurplusRps),
        hasSpareCapacityBefore: preCapacityRps >= load,
        outageCapacityRps: round3(outageCapacityRps),
        deficitRps: round3(deficitRps),
        droppedDuringOutage: droppedTotal,
        backlogAdded: round3(backlogAdded),
        backlogUnit: 'requests',
        unit: 'requests',
        postRecoveryCapacityRps: round3(postCapRps),
        drainSurplusRps: round3(drainSurplusRps),
        drainSeconds: drainSeconds === null ? null : round3(drainSeconds),
        drainSecondsInfinity: drainSeconds === null,
        cannotDrainWithoutScaling,
        formulaVi: `Tồn thêm = max(0, tải ${load} − công suất lúc sự cố ${round3(outageCapacityRps)}) RPS × ${outSec} s = ${round3(backlogAdded)} lượt (giả định không loại bỏ khi droppedDuringOutage=0); sau phục hồi dư công suất ${round3(drainSurplusRps)} RPS nên rút hết tồn trong ${drainSeconds === null ? 'không thể (vẫn quá tải)' : `${round3(drainSeconds)} s`}.`,
        assumptions: [
            'loadRps_and_capacityRps_measured_in_requests_per_second',
            'all_unserved_requests_queue_unless_droppedDuringOutage_specified',
            'constant_load_and_capacity_during_each_phase',
        ],
        scope: FAILURE_LAB_SCOPE.scope,
        externalInfraTouched: false,
    };
}

/**
 * Analyze timestamped incident points (`tSec` or `tick`, capacity/load/throughput/backlog)
 * into detection time, degradation window and backlog drain time, with text narrative.
 */
export function analyzeIncidentTimeline(eventsOrTicks, options = {}) {
    const rawList = Array.isArray(eventsOrTicks) ? eventsOrTicks : (Array.isArray(eventsOrTicks?.points) ? eventsOrTicks.points : []);
    const opts = !Array.isArray(eventsOrTicks) && eventsOrTicks && typeof eventsOrTicks === 'object'
        ? { ...eventsOrTicks, ...options }
        : options;
    const tickDurationSec = opts.tickDurationSec !== undefined ? nonNeg(opts.tickDurationSec, 'tickDurationSec') : 1;
    const targetP95Ms = opts.targetP95Ms ?? null;
    const maxErrorRate = opts.maxErrorRate ?? null;

    const points = rawList.map((p, index) => {
        const tSec = p.tSec !== undefined ? Number(p.tSec) : Number(p.tick ?? index) * tickDurationSec;
        const capacityRps = Number(p.capacityRps ?? p.healthyCapacityRps ?? 0);
        const loadRps = Number(p.loadRps ?? p.rps ?? 0);
        const throughputRps = p.throughputRps !== undefined
            ? Number(p.throughputRps)
            : (p.deliveredRps !== undefined ? Number(p.deliveredRps) : Math.min(loadRps, capacityRps));
        const backlog = Number(p.backlog ?? p.queueDepth ?? 0);
        return { ...p, index, tSec, capacityRps, loadRps, throughputRps, backlog };
    });

    if (points.length === 0) {
        return {
            empty: true,
            detectionTimeSec: null,
            degradationWindowSec: null,
            backlogDrainTimeSec: null,
            descriptionVi: 'Không có mốc thờI điểm nào để phân tích.',
            chartNarrative: { fullVi: 'Không có dữ liệu thờI điểm.' },
            unit: { time: 's', rate: 'RPS', backlog: 'requests' },
        };
    }

    const isOverloadSignal = (p) => p.overload === true || p.overloaded === true
        || (Array.isArray(p.overloadedNodeIds) && p.overloadedNodeIds.length > 0)
        || (p.errorRate !== undefined && maxErrorRate !== null && Number(p.errorRate) > maxErrorRate);
    const isDegraded = (p) => p.throughputRps < p.loadRps
        || (targetP95Ms !== null && p.p95LatencyMs !== undefined && Number(p.p95LatencyMs) > Number(targetP95Ms))
        || (maxErrorRate !== null && p.errorRate !== undefined && Number(p.errorRate) > maxErrorRate);

    const defaultFaultIdx = points.findIndex((p) => isDegraded(p) || isOverloadSignal(p));
    const faultStartSec = opts.faultStartSec !== undefined && opts.faultStartSec !== null
        ? Number(opts.faultStartSec)
        : (defaultFaultIdx >= 0 ? points[defaultFaultIdx].tSec : points[0].tSec);

    const hasExplicitDetection = points.some((p) => p.detected !== undefined || p.overload !== undefined || p.overloaded !== undefined || p.overloadedNodeIds !== undefined);
    const detectionPredicate = hasExplicitDetection
        ? (p) => p.detected === true || isOverloadSignal(p)
        : (p) => isDegraded(p) || p.backlog > 0;
    const detectedPoint = points.find((p) => p.tSec >= faultStartSec && detectionPredicate(p)) || null;
    const detectionTimeSec = detectedPoint ? detectedPoint.tSec : null;
    const detectionDelaySec = detectionTimeSec !== null ? round3(detectionTimeSec - faultStartSec) : null;

    const firstDegradedIdx = points.findIndex((p) => p.tSec >= faultStartSec && isDegraded(p));
    let degradationWindowStartSec = null;
    let degradationWindowEndSec = null;
    let degradationWindowSec = null;
    let stillDegraded = false;
    if (firstDegradedIdx >= 0) {
        degradationWindowStartSec = points[firstDegradedIdx].tSec;
        let endIdx = firstDegradedIdx;
        while (endIdx + 1 < points.length && isDegraded(points[endIdx + 1])) endIdx += 1;
        const nextAfter = points[endIdx + 1] || null;
        stillDegraded = !nextAfter;
        degradationWindowEndSec = nextAfter ? nextAfter.tSec : points[endIdx].tSec;
        degradationWindowSec = round3(Math.max(0, degradationWindowEndSec - degradationWindowStartSec));
    }

    // Backlog drain: from recovery (explicit recovered flag or capacity >= load after backlog peak) to backlog == 0.
    let peakBacklog = -Infinity;
    let peakBacklogIdx = 0;
    points.forEach((p, idx) => {
        if (p.backlog > peakBacklog) {
            peakBacklog = p.backlog;
            peakBacklogIdx = idx;
        }
    });
    const hasExplicitRecovered = points.some((p) => p.recovered !== undefined);
    const faultStartIdx = Math.max(0, points.findIndex((p) => p.tSec >= faultStartSec));
    const matchesRecovery = (p) => (hasExplicitRecovered ? p.recovered === true : p.capacityRps >= p.loadRps);
    const recoverIdx = points.findIndex((p, idx) => idx >= faultStartIdx && matchesRecovery(p));
    // Prefer recovery after the backlog peak when there was an accumulation phase before recovery.
    let recoveryIdxEffective = recoverIdx;
    if (peakBacklog > 0) {
        const afterPeakRecover = points.findIndex((p, idx) => idx >= Math.max(faultStartIdx, peakBacklogIdx) && matchesRecovery(p));
        if (afterPeakRecover >= 0) recoveryIdxEffective = afterPeakRecover;
    }
    const recoveryTimeSec = recoveryIdxEffective >= 0 ? points[recoveryIdxEffective].tSec : null;
    const clearedPoint = recoveryIdxEffective >= 0
        ? points.slice(recoveryIdxEffective).find((p) => p.backlog <= 0)
        : null;
    const backlogClearedTimeSec = clearedPoint ? clearedPoint.tSec : null;
    const backlogDrainTimeSec = recoveryTimeSec !== null && backlogClearedTimeSec !== null
        ? round3(Math.max(0, backlogClearedTimeSec - recoveryTimeSec))
        : null;

    const normalEnd = Number.isFinite(faultStartSec) ? faultStartSec : points[0].tSec;
    const incidentVi = `Từ ${faultStartSec} s: sự cố làm công suất giảm, tồn hàng đợi đạt đỉnh ${round3(peakBacklog)} lượt tại ${points[peakBacklogIdx].tSec} s`;
    const detectionVi = detectionTimeSec !== null
        ? `Hệ thống phát hiện sự cố ở mốc ${detectionTimeSec} s (độ trễ phát hiện ${detectionDelaySec} s so với mốc bắt đầu ${faultStartSec} s).`
        : `Chưa ghi nhận mốc phát hiện rõ ràng sau ${faultStartSec} s trong dữ liệu đầu vào.`;
    const degradeVi = degradationWindowSec !== null
        ? `Khoảng suy giảm (throughput < tải hoặc SLA vi phạm) kéo dài ${degradationWindowSec} s (từ ${degradationWindowStartSec} s tới ${degradationWindowEndSec} s${stillDegraded ? ', chưa thoát suy giảm tại mẫu cuối' : ''}).`
        : 'Không có khoảng throughput thấp hơn tải trong cửa sổ quan sát.';
    const drainVi = recoveryTimeSec !== null
        ? (backlogDrainTimeSec !== null
            ? `Sau khi phục hồi công suất tại ${recoveryTimeSec} s, mất ${backlogDrainTimeSec} s để rút hết tồn về 0 (tại ${backlogClearedTimeSec} s).`
            : `Đã phục hồi công suất tại ${recoveryTimeSec} s nhưng tồn chưa về 0 trong chuỗi quan sát.`)
        : 'Chưa xác định được mốc phục hồi công suất.';
    const fullVi = `Trước ${round3(normalEnd)} s hệ thống phục vụ bình thường trong ngân sách tải. ${incidentVi}. ${detectionVi} ${degradeVi} ${drainVi}`;

    return {
        empty: false,
        pointCount: points.length,
        faultStartSec,
        detectionTimeSec,
        detectionDelaySec,
        degradationWindowStartSec,
        degradationWindowEndSec,
        degradationWindowSec,
        stillDegraded,
        peakBacklog: peakBacklog === -Infinity ? 0 : peakBacklog,
        peakBacklogTimeSec: points[peakBacklogIdx].tSec,
        recoveryTimeSec,
        backlogClearedTimeSec,
        backlogDrainTimeSec,
        descriptionVi: fullVi,
        chartNarrative: {
            normalPhaseVi: `Bình thường: tới ${round3(normalEnd)} s công suất đủ phục vụ tải vào.`,
            incidentBuildUpPhaseVi: `${incidentVi}.`,
            recoveryDrainPhaseVi: drainVi,
            fullVi,
        },
        unit: { time: 's (giây)', rate: 'RPS', backlog: 'requests' },
        scope: FAILURE_LAB_SCOPE.scope,
        externalInfraTouched: false,
    };
}

/** Explain side effects of adding replicas: cost, replication lag / stale reads, non-idempotent duplicates. */
export function explainReplicaTradeoffs({ replicas = 1, replicaLagMs = 0, hasIdempotencyKey = false } = {}) {
    const rep = Math.max(1, Math.floor(Number(replicas) || 1));
    const lag = Math.max(0, Number(replicaLagMs) || 0);
    const higherMonthlyCost = rep > 1;
    const staleReadRisk = lag > 0 || rep > 1;
    const duplicateRiskWithoutIdempotency = !hasIdempotencyKey;

    const costPointVi = higherMonthlyCost
        ? `Chi phí tăng: ${rep} replica làm chi phí hạ tầng USD/tháng tăng gần tuyến tính theo số bản sao (cộng thêm standbyMultiAz nếu bật).`
        : 'Chi phí hiện tại: chỉ 1 replica nên chi phí tối thiểu nhưng thiếu dự phòng ngang.';
    const lagPointVi = `Độ trễ sao chép và đọc cũ: khi tăng replica (đặc biệt read replica bất đồng bộ với replicaLagMs=${lag} ms), replication lag làm tăng nguy cơ đọc dữ liệu cũ (stale read) và lượt đọc cũ có thể phải dội về primary.`;
    const dupPointVi = hasIdempotencyKey
        ? 'Xử lý trùng: đã có idempotency key nên retry/failover giảm khả năng xử lý trùng tác vụ (vẫn phải kiểm soát idempotency ở consumer/kho lưu trữ).'
        : 'Xử lý trùng: khi chưa có idempotency key, retry hoặc failover khi tăng replica có thể khiến cùng một tác vụ/yêu cầu bị xử lý trùng nhiều lần.';

    return {
        replicas: rep,
        replicaLagMs: lag,
        hasIdempotencyKey: Boolean(hasIdempotencyKey),
        costIncreases: higherMonthlyCost,
        replicationLagIncreases: rep > 1 || lag > 0,
        staleReadRisk,
        duplicateRiskWithoutIdempotency,
        duplicateProcessingRisk: !hasIdempotencyKey,
        idempotencyKeyPresent: Boolean(hasIdempotencyKey),
        flags: {
            higherMonthlyCost,
            higherReplicationLagRisk: rep > 1 || lag > 0,
            staleReadRisk,
            duplicateRiskWithoutIdempotency,
            mitigatedByIdempotencyKey: Boolean(hasIdempotencyKey),
        },
        pointsVi: [costPointVi, lagPointVi, dupPointVi],
        costTextVi: costPointVi,
        replicationLagTextVi: lagPointVi,
        duplicateTextVi: dupPointVi,
        textVi: [costPointVi, lagPointVi, dupPointVi].join(' '),
        textEn: `Adding replicas increases monthly USD cost, can increase replication lag and stale reads (replicaLagMs=${lag}), and increases duplicate-processing risk during retries/failovers without an idempotency key (hasIdempotencyKey=${Boolean(hasIdempotencyKey)}).`,
        scope: FAILURE_LAB_SCOPE.scope,
        externalInfraTouched: false,
    };
}

/**
 * Distinguish slow recovery with queued backlog from confirmed acknowledged data loss.
 * Only `ackedDataLossEvidence === true` yields `data_loss`.
 */
export function classifyRecoveryImpact({ backlogRemaining = 0, recovered = false, ackedDataLossEvidence = false } = {}) {
    if (ackedDataLossEvidence === true) {
        return {
            classification: 'data_loss',
            category: 'data_loss',
            isDataLoss: true,
            backlogRemaining: Number(backlogRemaining) || 0,
            recovered: Boolean(recovered),
            reasonVi: 'Có bằng chứng mất dữ liệu đã được xác nhận (acknowledged data loss) — phân loại là mất dữ liệu.',
        };
    }
    if (Number(backlogRemaining) > 0 || !recovered) {
        return {
            classification: 'slow_recovery_backlog',
            category: 'slow_recovery_backlog',
            isDataLoss: false,
            backlogRemaining: Number(backlogRemaining) || 0,
            recovered: Boolean(recovered),
            reasonVi: `Hàng đợi vẫn còn tồn chưa xử lý hết (${Number(backlogRemaining) || 0} lượt) hoặc chưa phục hồi xong — phục hồi chậm chứ không có bằng chứng mất dữ liệu.`,
        };
    }
    return {
        classification: 'recovered_clean',
        category: 'recovered_clean',
        isDataLoss: false,
        backlogRemaining: 0,
        recovered: true,
        reasonVi: 'Đã phục hồi và không còn hàng đợi tồn, không có bằng chứng mất dữ liệu đã xác nhận.',
    };
}
