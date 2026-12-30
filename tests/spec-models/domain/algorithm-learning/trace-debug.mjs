/**
 * TC-56 — Trace divergence diff, public-only counterexamples and progressive hints.
 * Browser-safe pure module. Never reads problem.testcases or hidden test data:
 * hint functions only read `samples` (public) and caller-supplied public traces.
 */

export const BROKEN_INVARIANTS = Object.freeze([
    'off_by_one',
    'empty_input',
    'duplicate_element',
    'update_order',
]);

function canonicalJson(value) {
    if (value === undefined) return '"__undefined__"';
    if (typeof value === 'number' && Object.is(value, -0)) return '-0.0';
    if (typeof value === 'bigint') return JSON.stringify({ $int64: value.toString() });
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/** Compare two per-step snapshot arrays and return the first divergent step. */
export function diffTraces(predictedTrace, canonicalTrace, options = {}) {
    const pred = Array.isArray(predictedTrace) ? predictedTrace : [];
    const canon = Array.isArray(canonicalTrace) ? canonicalTrace : [];
    const limit = Math.max(pred.length, canon.length);
    for (let i = 0; i < limit; i++) {
        if (i >= pred.length || i >= canon.length || canonicalJson(pred[i]) !== canonicalJson(canon[i])) {
            return {
                identical: false,
                firstDivergentStep: i,
                expectedAtStep: canon[i] ?? null,
                predictedAtStep: pred[i] ?? null,
                brokenInvariant: options.brokenInvariant ?? null,
            };
        }
    }
    return {
        identical: true,
        firstDivergentStep: null,
        expectedAtStep: null,
        predictedAtStep: null,
        brokenInvariant: null,
    };
}

export const diffPredictedTrace = diffTraces;

/* ------------------------------------------------------------------ *
 * Pair positions (level 5 two-sum): distinct indices only
 * ------------------------------------------------------------------ */

/** Return [i, j] with 0 <= i < j < n and values[i] + values[j] === target, else null. */
export function findPairPositions(values, target) {
    const arr = Array.isArray(values) ? values : [];
    for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
            if (arr[i] + arr[j] === target) return [i, j];
        }
    }
    return null;
}

/**
 * Trace-producing pair search; `reuseIndexBug` sets inner loop start to `j = i`
 * (reuse of one position) so trace diff catches duplicate_element on public data.
 */
export function pairSearchTrace(values, target, { reuseIndexBug = false } = {}) {
    const arr = Array.isArray(values) ? values : [];
    const trace = [];
    for (let i = 0; i < arr.length; i++) {
        const start = reuseIndexBug ? i : i + 1;
        for (let j = start; j < arr.length; j++) {
            const sum = arr[i] + arr[j];
            trace.push({ i, j, valueAtI: arr[i], valueAtJ: arr[j], sum, matches: sum === target });
            if (sum === target) return { pair: [i, j], trace };
        }
    }
    return { pair: null, trace };
}

/* ------------------------------------------------------------------ *
 * Four broken-invariant scenarios on public / explicitly reduced data
 * ------------------------------------------------------------------ */

function runThresholdScan(valuesBig, targetBig, startIndex) {
    const trace = [];
    for (let i = startIndex; i < valuesBig.length; i++) {
        const ge = valuesBig[i] >= targetBig;
        trace.push({ step: trace.length, i, value: valuesBig[i].toString(), meetsThreshold: ge });
        if (ge) return { result: i, trace };
    }
    return { result: -1, trace };
}

function runAdjacentPairSums(values, overwriteFirst) {
    const trace = [];
    let prev = values[0];
    for (let k = 1; k < values.length; k++) {
        const value = values[k];
        let sum;
        if (overwriteFirst) {
            prev = value; // BUG: overwrites prev before computing prev + value
            sum = prev + value;
        } else {
            sum = prev + value;
            prev = value;
        }
        trace.push({ k, sum });
    }
    return { result: trace.map((t) => t.sum), trace };
}

/**
 * Build the four canonical error scenarios bound to real public problem samples
 * (or explicitly documented reductions of public data). Pure data + pure runners;
 * hidden testcases are never referenced.
 */
export function buildErrorScenarios() {
    return [
        {
            id: 'threshold-start-at-one',
            brokenInvariant: 'off_by_one',
            levelId: '8',
            slug: '08-first-threshold',
            publicSource: 'content/problems/algorithms/08-first-threshold/problem.json samples[0] (public)',
            publicExample: {
                values: [1, 3, 3, 7],
                target: 3,
                wireInput: [[{ $int64: '1' }, { $int64: '3' }, { $int64: '3' }, { $int64: '7' }], { $int64: '3' }],
                expectedIndex: 1,
            },
            canonicalResult: () => runThresholdScan([1n, 3n, 3n, 7n], 3n, 0),
            buggyResult: () => runThresholdScan([1n, 3n, 3n, 7n], 3n, 1),
            selfCheckQuestion: 'Chỉ số đầu tiên của vòng lặp đang là 1 hay 0? Vị trí i = 0 có thể đạt ngưỡng và bị bỏ sót không?',
            minimalFix: 'Đổi điểm bắt đầu duyệt từ i = 1 về i = 0 (chỉ 1 hằng số khởi tạo chỉ số).',
            fullExplanation: 'Vòng lặp bắt đầu từ chỉ số 1 đã bỏ qua phần tử đầu tiên a[0]; bắt đầu từ i = 0 kiểm tra mọi vị trí theo đúng thứ tự.',
            variant: {
                description: 'Giá trị đạt ngưỡng nằm ngay ở chỉ số 0',
                values: [4, 4, 8],
                target: 4,
                canonicalResult: () => runThresholdScan([4n, 4n, 8n], 4n, 0),
                buggyResult: () => runThresholdScan([4n, 4n, 8n], 4n, 1),
            },
        },
        {
            id: 'first-element-on-empty',
            brokenInvariant: 'empty_input',
            levelId: '8',
            slug: '08-first-threshold',
            publicSource: 'Điều kiện công khai 0 ≤ n trong statement màn 8; mẫu tham chiếu samples[0] (input rút gọn n = 0 được ghi rõ)',
            publicExample: {
                values: [],
                target: 5,
                wireInput: [[], { $int64: '5' }],
                expectedIndex: -1,
                originNote: 'Dữ liệu rỗng n = 0 (rút gọn minh họa từ điều kiện n công khai, không phải ca chấm).',
            },
            canonicalResult: () => {
                const trace = [{ step: 0, phase: 'check-empty', n: 0, result: -1 }];
                return { result: -1, trace };
            },
            buggyResult: () => {
                // BUG: assumes values[0] exists; missing element coerced to 0 threshold guess.
                const trace = [{ step: 0, phase: 'read-a0-without-length-check', n: 0, assumedFirst: 0, result: 0 }];
                return { result: 0, trace };
            },
            selfCheckQuestion: 'Trước khi đọc a[0], chương trình đã kiểm tra độ dài mảng lớn hơn 0 chưa? Khi n = 0 đầu ra mong đợi là gì?',
            minimalFix: 'Thêm một nhánh kiểm tra `values.length === 0` trả `-1` ngay trước khi truy cập `values[0]`.',
            fullExplanation: 'Truy cập phần tử đầu trên mảng rỗng không có dữ kiện; bất biến "chỉ đọc a[i] khi i < n" bị phá. Kiểm tra rỗng đầu hàm bảo toàn bất biến.',
            variant: {
                description: 'Mảng rỗng với ngưỡng khác (target = 12 thay vì 5)',
                values: [],
                target: 12,
                canonicalResult: () => ({ result: -1, trace: [{ step: 0, phase: 'check-empty', n: 0, result: -1 }] }),
                buggyResult: () => ({ result: 0, trace: [{ step: 0, phase: 'read-a0-without-length-check', n: 0, assumedFirst: 0, result: 0 }] }),
            },
        },
        {
            id: 'pair-index-reuse',
            brokenInvariant: 'duplicate_element',
            levelId: '5',
            slug: '05-pair-indices',
            publicSource: 'Kịch bản hai-sum tương thích điều kiện công khai của màn 5 (values khác rỗng, hai chỉ số i ≠ j); dữ liệu minh họa mới, không phải testcase',
            publicExample: {
                values: [1, 3, 3, 5],
                target: 6,
                expectedPair: [0, 3],
                originNote: 'Dãy có hai giá trị 3 tại hai vị trí khác nhau; minh họa cặp chỉ số phân biệt.',
            },
            canonicalResult: () => {
                const r = pairSearchTrace([1, 3, 3, 5], 6, { reuseIndexBug: false });
                return { result: r.pair, trace: r.trace };
            },
            buggyResult: () => {
                const r = pairSearchTrace([1, 3, 3, 5], 6, { reuseIndexBug: true });
                return { result: r.pair, trace: r.trace };
            },
            selfCheckQuestion: 'Vòng lặp trong đang bắt đầu tại j = i hay j = i + 1? Hai phần tử 3 có đang ở hai vị trí khác nhau không?',
            minimalFix: 'Đổi giới hạn đầu của vòng lặp trong từ `j = i` thành `j = i + 1` để không dùng lại cùng một chỉ số.',
            fullExplanation: 'Mỗi chỉ số chỉ được dùng một lần; khi j = i ta so sánh một ô với chính nó. j = i + 1 bảo đảm i < j.',
            variant: {
                description: 'Cặp tổng 4 nằm ở hai vị trí 0 và 2 của [2, 5, 2]',
                values: [2, 5, 2],
                target: 4,
                canonicalResult: () => {
                    const r = pairSearchTrace([2, 5, 2], 4, { reuseIndexBug: false });
                    return { result: r.pair, trace: r.trace };
                },
                buggyResult: () => {
                    const r = pairSearchTrace([2, 5, 2], 4, { reuseIndexBug: true });
                    return { result: r.pair, trace: r.trace };
                },
            },
        },
        {
            id: 'rolling-pair-update-order',
            brokenInvariant: 'update_order',
            levelId: '1',
            slug: '01-warehouse-totals',
            publicSource: 'Ba giá trị đầu [7, -3, 0] trích từ dòng giá trị của samples[0] công khai màn 01-warehouse-totals ("4\\n7 -3 0 9\\n")',
            publicExample: {
                values: [7, -3, 0],
                adjacentSums: [4, -3],
                originNote: 'Rút gọn 3 giá trị đầu của dãy mẫu công khai màn 1 để minh họa tổng cặp kề và thứ tự gán biến prev.',
            },
            canonicalResult: () => runAdjacentPairSums([7, -3, 0], false),
            buggyResult: () => runAdjacentPairSums([7, -3, 0], true),
            selfCheckQuestion: 'Biến prev nên được cập nhật trước hay sau khi tính tổng cặp prev + value? Tại bước 1 ta đang cộng hai giá trị của bước hiện tại hay hai giá trị kề nhau?',
            minimalFix: 'Tính `sum = prev + value` trước, rồi mới gán `prev = value` (đảo thứ tự hai câu lệnh gán).',
            fullExplanation: 'Gán prev = value trước làm mất giá trị cũ; phép cộng sau đó dùng value hai lần thay vì cặp kề nhau.',
            variant: {
                description: 'Hoán vị dãy giá trị thành [0, 7, -3] cùng cấu trúc lỗi thứ tự cập nhật',
                values: [0, 7, -3],
                canonicalResult: () => runAdjacentPairSums([0, 7, -3], false),
                buggyResult: () => runAdjacentPairSums([0, 7, -3], true),
            },
        },
    ];
}

/** Evaluate a scenario's public example: trace diff + buggy/fixed behavioral check. */
export function evaluateScenario(scenario) {
    const pred = scenario.buggyResult();
    const canon = scenario.canonicalResult();
    const diff = diffTraces(pred.trace, canon.trace, { brokenInvariant: scenario.brokenInvariant });
    return {
        scenarioId: scenario.id,
        brokenInvariant: scenario.brokenInvariant,
        ...diff,
        predictedResult: pred.result,
        canonicalResult: canon.result,
        inputUsed: scenario.publicExample,
        selfCheckQuestion: scenario.selfCheckQuestion,
        minimalFix: scenario.minimalFix,
    };
}

/**
 * Progressive hint builder.
 * - level 1: self-check question
 * - level 2: counterexample on public data (`samples` only or scenario public example)
 * - level 3: minimal fix hint; `fullExplanation` ONLY when `learnerAttempted === true`
 * - missing/empty trace: observationOnly = true, no invented cause.
 */
export function buildProgressiveHint({
    level = 1,
    scenario,
    samples,
    trace,
    learnerAttempted = false,
} = {}) {
    const publicSamples = Array.isArray(samples)
        ? samples.map((s) => ({ input: structuredClone(s.input), expected: structuredClone(s.expected) }))
        : [];
    const sampleIndex = scenario?.sampleIndex ?? 0;
    const publicSample = publicSamples[sampleIndex] ?? publicSamples[0] ?? null;

    if (!Array.isArray(trace) || trace.length === 0) {
        return {
            observationOnly: true,
            kind: 'observation',
            level: Math.min(Math.max(Number(level) || 1, 1), 3),
            observation: 'Chưa có trace từng bước nên chỉ quan sát được đầu vào/đầu ra công khai; chưa đủ bằng chứng để kết luận nguyên nhân.',
            suggestion: 'Hãy thử lại trên ví dụ công khai nhỏ và ghi giá trị biến sau từng bước.',
            publicSample,
        };
    }

    if (!scenario) {
        return {
            observationOnly: true,
            kind: 'observation',
            level: 1,
            observation: 'Có trace nhưng chưa gắn được tình huống lỗi cụ thể; chưa kết luận nguyên nhân.',
            publicSample,
        };
    }

    const step = Number(level) >= 3 ? 3 : Number(level) === 2 ? 2 : 1;
    if (step === 1) {
        return {
            level: 1,
            kind: 'question',
            question: scenario.selfCheckQuestion,
            brokenInvariant: scenario.brokenInvariant,
        };
    }
    if (step === 2) {
        return {
            level: 2,
            kind: 'counterexample',
            brokenInvariant: scenario.brokenInvariant,
            counterexample: {
                levelId: String(scenario.levelId),
                values: Array.isArray(scenario.publicExample.values) ? [...scenario.publicExample.values] : null,
                target: scenario.publicExample.target ?? null,
                expectedValue: scenario.publicExample.expectedIndex ?? scenario.publicExample.expectedPair ?? null,
                origin: 'public-sample-or-public-reduction',
            },
            question: scenario.selfCheckQuestion,
        };
    }
    const hint = {
        level: 3,
        kind: 'minimal_fix',
        brokenInvariant: scenario.brokenInvariant,
        minimalFix: scenario.minimalFix,
        question: scenario.selfCheckQuestion,
    };
    if (learnerAttempted === true) {
        hint.fullExplanation = scenario.fullExplanation;
        if (scenario.variant) {
            hint.attemptVariant = {
                values: Array.isArray(scenario.variant.values) ? [...scenario.variant.values] : null,
                target: scenario.variant.target ?? null,
            };
        }
    }
    return hint;
}

/**
 * Pure adapter from run results to sampleChips entries.
 * Never infers per-sample pass/fail from overallVerdict: missing, null, infra
 * error or cancelled results without per-sample data stay neutral `unknown`.
 */
export function toSampleChecks({ samples, perSampleResults, overallVerdict } = {}) {
    void overallVerdict; // intentionally unused for per-sample status inference
    const list = Array.isArray(samples) ? samples : [];
    const per = Array.isArray(perSampleResults) ? perSampleResults : null;
    return list.map((sample, index) => {
        const label = sample?.label ?? `Mẫu ${index + 1}`;
        if (!per || index >= per.length || per[index] === null || per[index] === undefined) {
            return { label, state: 'unknown' };
        }
        const item = per[index];
        let state = 'unknown';
        if (typeof item === 'boolean') state = item ? 'pass' : 'fail';
        else if (item === 'pass' || item === 'fail') state = item;
        else if (item && typeof item === 'object') {
            if (item.state === 'pass' || item.state === 'fail') state = item.state;
            else if (item.pass === true) state = 'pass';
            else if (item.pass === false) state = 'fail';
        }
        return { label, state };
    });
}
