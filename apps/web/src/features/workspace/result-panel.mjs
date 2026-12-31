import {
    cellText,
    stringifyJson,
    isTerminalLifecycle,
    normalizeSubmissionRecord,
} from '../../core/state/state.mjs';
import { el, showTable, verdictBadge, runOutputBlock } from '../../core/ui/dom.mjs';
import { t, getLocale, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { base, clientState } from '../../core/http/api.mjs';
import { diffView, sampleChipState, outputsMatch } from '../../components/diff-view.mjs';
import { fetchAllProblems } from '../../components/problem-drawer.mjs';
import { renderPatternVerdict } from '../../components/pattern-studio.mjs';
import { recommendNextProblem, formatRecommendationReason } from '../../domain/recommendations.mjs';
import { reducedMotion } from './workspace-utils.mjs';
import { lifecycleLabel, judgeReasonLabel } from './result-labels.mjs';
import { hasCompilePayload } from './diagnostics-panel.mjs';

export function stepIndexOf(lifecycle) {
    if (isTerminalLifecycle(lifecycle)) return 2;
    if (['leased', 'preparing', 'compiling', 'running', 'checking'].includes(lifecycle)) return 1;
    return 0;
}

/* ---------- BUG-UI-06: honest per-sample chips + expected/actual diff ---------- */

/** One rendered sample payload is capped before the diff so a huge blob cannot freeze the pane. */
const SAMPLE_TEXT_CAP = 2000;

const sampleLabel = (index) => t(`Ví dụ ${index + 1}`, `Sample ${index + 1}`);
const wireExpectedValue = (mode, value) =>
    mode === 'stdin_stdout' ? String(value ?? '') : stringifyJson({ value: value ?? null });
const sampleExpectedText = (mode, sample) => wireExpectedValue(mode, sample?.expected ?? null);

function runOutputText(runOutput, mode) {
    if (!runOutput || typeof runOutput !== 'object') return null;
    const output = runOutput[mode === 'stdin_stdout' ? 'stdout' : 'result'] ?? runOutput.stdout;
    if (typeof output?.text === 'string') return output.text;
    return typeof output === 'string' ? output : null;
}

/** Text of a per-sample actual value: string, `{ actual/output/stdout }` or a runOutput envelope. */
function actualTextOf(entry, mode) {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') return null;
    for (const key of ['actual', 'output', 'stdout']) if (typeof entry[key] === 'string') return entry[key];
    return runOutputText(entry.runOutput ?? entry, mode);
}

function perSampleOf(current) {
    for (const key of ['perSampleResults', 'sampleResults', 'sampleVerdicts']) {
        if (Array.isArray(current[key])) return current[key];
    }
    return null;
}

/** Per-sample state never comes from the aggregate verdict alone: a fail needs its own verdict. */
function sampleStateOf(entry, expected, actual, overallVerdict, hasPerSample) {
    if (!hasPerSample) return overallVerdict === 'AC' ? 'pass' : 'neutral';
    const direct = sampleChipState(entry);
    if (direct === 'pass' || direct === 'fail') return direct;
    if (entry && typeof entry === 'object' && typeof entry.verdict === 'string') return entry.verdict === 'AC' ? 'pass' : 'fail';
    if (entry !== null && entry !== undefined && actual !== null) return outputsMatch(expected, actual) ? 'pass' : 'fail';
    return 'neutral';
}

const chipText = (label, state) => `${label ? `${label} ` : ''}${state === 'pass' ? '✓' : state === 'fail' ? '✗' : '?'}`;
/** Chip span inside `.cn-sample-chips` (keeps the pinned e2e locator contract). */
const sampleChipNode = (label, state) =>
    el('span', { class: `cn-sample-chip is-${state}`, 'data-state': state, text: chipText(label, state) });

function paintChip(node, label, state) {
    node.className = `cn-sample-chip is-${state}`;
    node.setAttribute('data-state', state);
    node.textContent = chipText(label, state);
}

function clampSampleText(value) {
    const text = String(value ?? '');
    if (text.length <= SAMPLE_TEXT_CAP) return { text, truncated: false };
    return { text: `${text.slice(0, SAMPLE_TEXT_CAP)}…`, truncated: true };
}

/** Localized heading + two-pane diff for one failing sample (public sample data only). */
function sampleDiffBlock(index, expected, actual) {
    const wrap = el('div', { class: 'cn-sample-diff', 'data-sample': String(index + 1) });
    const left = clampSampleText(expected);
    const right = clampSampleText(actual);
    wrap.append(
        el('h4', {
            class: 'cn-result-meta',
            text: `${sampleLabel(index)} · ${t('Kỳ vọng vs Thực tế', 'Expected vs Actual')}`,
        }),
        diffView(left.text, right.text),
    );
    if (left.truncated || right.truncated) {
        wrap.append(el('small', { class: 'cn-result-meta', text: t('Nội dung dài đã được rút gọn.', 'Long outputs were truncated.') }));
    }
    return wrap;
}

/**
 * Workspace public result panel renderer.
 * Only renders public fields and `problem.samples`; submits always show the
 * protected hidden-test notice and never enter the diff/sample branch.
 */
export function createWorkspaceResultPanel({
    problem,
    pid,
    isSysDesign,
    isPattern,
    resultBox,
    resultBody,
    resultStatus,
    cancelButton,
    live,
    getCurrent,
    getSdWorkbench = () => null,
    getClientState = () => clientState,
    fetchAllProblemsFn = fetchAllProblems,
    runSample = null,
    diagnosticsPanel = null,
}) {
    const STEPPER_STEPS = [
        { label: () => t('Chờ chấm', 'Queued') },
        { label: () => t('Đang chấm', 'Running') },
        { label: () => t('Hoàn tất', 'Finished') },
    ];
    let lastStepIndex = -1;
    let lastResultStatusKey = '';
    const nextRecCache = new Map();

    function buildNextRecBlock(rec) {
        const link = el(
            'a',
            {
                class: 'cn-next-rec-link',
                href: `${base}/problems/${rec.problemId}`,
                'data-next-rec-problem': String(rec.problemId),
            },
            [
                el('span', {
                    class: 'cn-next-rec-link-text',
                    text: `#${rec.problemId} ${displayProblemTitle(rec.title ?? '')}`,
                }),
                el('span', { class: 'cn-next-rec-arrow', 'aria-hidden': 'true' }, [
                    icon('chevronRight', { size: 14 }),
                ]),
            ],
        );
        const reasonText = formatRecommendationReason(rec, getLocale());
        return el('div', { class: 'cn-next-rec' }, [
            el('span', {
                class: 'cn-next-rec-label',
                text: t('Bài tiếp theo được đề xuất:', 'Recommended next:'),
            }),
            link,
            reasonText ? el('p', { class: 'cn-next-rec-reason', text: reasonText }) : null,
        ]);
    }

    function appendNextRecommendation() {
        const current = getCurrent();
        if (!live() || getClientState().sessionInvalid || !current) return;
        if (
            !(
                current.purpose === 'submit' &&
                current.lifecycle === 'finished' &&
                current.verdict === 'AC'
            )
        ) {
            return;
        }
        const recordId = current.recordId;
        const problemId = problem.problemId;
        let entry = nextRecCache.get(problemId);
        if (!entry) {
            entry = { items: null, loading: null };
            nextRecCache.set(problemId, entry);
        }
        const isDisplayed = () => {
            const active = getCurrent();
            return (
                live() &&
                !getClientState().sessionInvalid &&
                Boolean(active) &&
                active.recordId === recordId &&
                active.purpose === 'submit' &&
                active.lifecycle === 'finished' &&
                active.verdict === 'AC'
            );
        };
        const renderNow = () => {
            if (!isDisplayed() || !entry.items) return;
            let rec = null;
            try {
                rec = recommendNextProblem(entry.items, problemId);
            } catch {
                rec = null;
            }
            if (!rec || rec.problemId == null) return;
            if (resultBody.querySelector('.cn-next-rec')) return;
            resultBody.append(buildNextRecBlock(rec));
        };
        if (entry.items) {
            renderNow();
            return;
        }
        if (!entry.loading) {
            try {
                entry.loading = fetchAllProblemsFn()
                    .then((items) => {
                        entry.items = Array.isArray(items) ? items : [];
                        return entry.items;
                    })
                    .catch(() => {
                        entry.loading = null;
                        return null;
                    });
            } catch {
                entry.loading = null;
            }
        }
        entry.loading?.then((loaded) => {
            if (!loaded) return;
            renderNow();
        });
    }

    function renderStepper(lifecycle) {
        const idx = stepIndexOf(lifecycle);
        const ol = el('ol', { class: 'cn-stepper', 'aria-label': t('Tiến trình chấm bài', 'Judging progress') });
        STEPPER_STEPS.forEach((step, i) => {
            const active = i === idx;
            const done = i < idx;
            const li = el('li', { text: `${i + 1}. ${step.label()}` });
            li.dataset.step = done ? 'done' : active ? 'active' : 'todo';
            if (active) li.setAttribute('aria-current', 'step');
            // Entrance animation, disabled under prefers-reduced-motion (A13).
            if (active && idx < 2 && lastStepIndex !== idx && !reducedMotion()) {
                li.animate(
                    [
                        { opacity: 0.25, transform: 'scale(0.94)' },
                        { opacity: 1, transform: 'scale(1)' },
                    ],
                    { duration: 180, easing: 'ease-out' },
                );
            }
            ol.append(li);
        });
        lastStepIndex = idx;
        return ol;
    }

    /**
     * BUG-UI-06: honest sample chips. Aggregate AC paints every chip pass; an
     * aggregate non-AC without per-sample data stays neutral (never `fail`) and
     * offers a one-click sequential rerun that paints real per-sample results.
     */
    function renderSampleRun(current, samples) {
        const perSample = perSampleOf(current);
        const hasPerSample = Array.isArray(perSample);
        const expectedOf = (index, entry) => {
            if (entry && typeof entry === 'object' && typeof entry.expected === 'string') {
                return entry.expected;
            }
            return sampleExpectedText(problem.mode, samples[index]);
        };
        const stateOf = (index) => {
            if (current.verdict === 'AC') return 'pass';
            const entry = hasPerSample ? perSample[index] : null;
            return sampleStateOf(
                entry,
                expectedOf(index, entry),
                actualTextOf(entry, problem.mode),
                current.verdict,
                hasPerSample,
            );
        };
        const chipNodes = samples.map((_, index) => sampleChipNode(sampleLabel(index), stateOf(index)));
        const chips = el('div', { class: 'cn-sample-chips' }, chipNodes);
        const root = el('div', { 'data-sample-run': 'true' }, [chips]);
        const diffBox = el('div', { 'data-sample-diff-box': 'true' });
        const addDiff = (index, entry, expected) => {
            const actual = actualTextOf(entry, problem.mode);
            if (actual === null) return;
            diffBox.append(sampleDiffBlock(index, expected, actual));
        };
        if (hasPerSample) {
            samples.forEach((_, index) => {
                if (stateOf(index) === 'fail') addDiff(index, perSample[index], expectedOf(index, perSample[index]));
            });
        }
        const aggregateNeutral = !hasPerSample && current.verdict !== 'AC';
        if (aggregateNeutral) {
            root.append(
                el('p', {
                    class: 'cn-result-meta cn-sample-note',
                    text: t(
                        'Máy chấm chỉ trả một verdict tổng nên chip giữ trung tính cho tới khi kiểm tra từng ví dụ.',
                        'The judge returned only one overall verdict, so chips stay neutral until each sample is checked.',
                    ),
                }),
            );
        }
        if (aggregateNeutral && typeof runSample === 'function') {
            const rerun = el('button', {
                type: 'button',
                class: 'cn-sample-rerun',
                text: t('Kiểm tra từng ví dụ', 'Check each sample'),
                onclick: () => {
                    rerun.disabled = true;
                    diffBox.replaceChildren();
                    return (async () => {
                        for (let index = 0; index < samples.length; index += 1) {
                            let entry = null;
                            try {
                                entry = await Promise.resolve(runSample(index));
                            } catch {
                                entry = null;
                            }
                            const expected = expectedOf(index, entry);
                            const actual = actualTextOf(entry, problem.mode);
                            const state = sampleStateOf(entry, expected, actual, null, true);
                            paintChip(chipNodes[index], sampleLabel(index), state);
                            if (state === 'fail' && actual !== null) {
                                diffBox.append(sampleDiffBlock(index, expected, actual));
                            }
                        }
                        rerun.disabled = false;
                    })();
                },
            });
            root.append(rerun);
        }
        root.append(diffBox);
        return root;
    }

    function renderResult(recordOverride) {
        const rawCurrent = recordOverride !== undefined ? recordOverride : getCurrent();
        if (!rawCurrent) return;
        const current = normalizeSubmissionRecord(rawCurrent);
        if (resultBox) {
            resultBox.dataset.recordId = current.recordId;
            resultBox.dataset.lifecycle = current.lifecycle;
            resultBox.dataset.verdict = current.verdict ?? '';
        }
        resultBody.querySelector('.cn-next-rec')?.remove();
        const isInfraFailed = current.lifecycle === 'failed_infra';
        const customCompleted =
            current.purpose === 'run' &&
            current.runKind === 'custom' &&
            current.lifecycle === 'finished' &&
            current.executionStatus === 'completed' &&
            current.verdict == null;
        const pendingResult = !isTerminalLifecycle(current.lifecycle);
        if (cancelButton) cancelButton.hidden = !pendingResult;
        if (pendingResult) resultBox?.setAttribute('aria-busy', 'true');
        else resultBox?.removeAttribute('aria-busy');

        const statusText = isInfraFailed
            ? lifecycleLabel('failed_infra')
            : customCompleted
              ? t('Đã chạy — chưa kiểm tra đúng/sai', 'Completed — correctness not checked')
              : current.verdict
                ? String(current.verdict)
                : lifecycleLabel(current.lifecycle);
        const statusKey = `${current.recordId}|${getLocale()}|${statusText}`;
        if (resultStatus && statusKey !== lastResultStatusKey) {
            lastResultStatusKey = statusKey;
            resultStatus.textContent = statusText;
        }

        const sdWorkbench = getSdWorkbench();
        if (isSysDesign && sdWorkbench && current.systemDesignPreview) {
            sdWorkbench.renderSimulationResult(resultBody, current);
            resultBody.append(
                el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-back',
                    text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                }),
            );
            appendNextRecommendation();
            return;
        }

        const badge = isInfraFailed
            ? el('span', {
                  class: 'cn-verdict SE',
                  'data-infra-error': 'true',
                  text: lifecycleLabel('failed_infra'),
              })
            : customCompleted
              ? el('span', {
                    class: `cn-verdict ${current.verdict || ''}`,
                    text: t('Đã chạy — chưa kiểm tra đúng/sai', 'Completed — correctness not checked'),
                })
              : verdictBadge(current);
        // Subtle verdict entrance (idea 8), gated by prefers-reduced-motion.
        if (!customCompleted && current.verdict && current.lifecycle === 'finished' && !reducedMotion()) {
            badge.animate([{ transform: 'scale(1.18)' }, { transform: 'scale(1)' }], {
                duration: 200,
                easing: 'ease-out',
            });
        }
        resultBody.replaceChildren(
            el('div', { class: 'cn-result-title' }, [
                badge,
                el('span', {
                    class: 'cn-result-meta',
                    text: `${RUNTIME_LABELS[current.runtimeId] || current.runtimeId} · ${current.purpose === 'run' ? t('Run', 'Run') : t('Submit', 'Submit')}`,
                }),
            ]),
            renderStepper(current.lifecycle),
        );
        const metrics = [];
        if (Number.isFinite(current.timeMs)) {
            metrics.push(
                el('div', { class: 'cn-metric-pill' }, [
                    el('span', { text: t('Thời gian', 'Runtime') }),
                    el('strong', { text: `${current.timeMs.toFixed(1)} ms` }),
                ]),
            );
        }
        if (Number.isFinite(current.memoryKiB)) {
            metrics.push(
                el('div', { class: 'cn-metric-pill' }, [
                    el('span', { text: t('Bộ nhớ', 'Memory') }),
                    el('strong', { text: `${current.memoryKiB} KiB` }),
                ]),
            );
        }
        if (metrics.length) {
            resultBody.append(el('div', { class: 'cn-metric-pills' }, metrics));
        }
        if (isInfraFailed) {
            resultBody.append(
                el('p', {
                    class: 'cn-result-meta cn-infra-error-note',
                    role: 'status',
                    text: t(
                        'Sự cố hạ tầng khi chấm bài — không tính Wrong Answer (WA). Bản nháp của bạn vẫn được giữ nguyên để thử lại.',
                        'Judging infrastructure error — not counted as Wrong Answer (WA). Your draft is preserved so you can retry.',
                    ),
                }),
            );
        }
        if (current.reasonCode && !customCompleted) {
            resultBody.append(
                el('p', {
                    class: 'cn-result-meta',
                    text: judgeReasonLabel(current.reasonCode),
                    title: current.reasonCode,
                    'data-reason-code': current.reasonCode,
                }),
            );
        }
        // BUG-UI-02: CE payloads get the clickable, host-path-free diagnostic list.
        if (diagnosticsPanel && typeof diagnosticsPanel.build === 'function' && hasCompilePayload(current)) {
            const diagnosticsNode = diagnosticsPanel.build(current);
            if (diagnosticsNode) resultBody.append(diagnosticsNode);
        }

        if (isPattern && current.designPatternPreview) {
            const historyAnchor = el('a', {
                href: `${base}/history?problemId=${pid}`,
                class: 'cn-back',
                text: t('Xem lịch sử bài nộp →', 'View submission history →'),
            });
            renderPatternVerdict(resultBody, current, problem, getLocale, [historyAnchor]);
            appendNextRecommendation();
            return;
        }

        if (current.purpose === 'run' && current.runKind === 'custom' && current.runOutput) {
            resultBody.append(runOutputBlock(current.runOutput));
        }

        // Idea 3: diff viewer + per-sample chips for purpose=run ONLY.
        // Expected text always comes from public problem.samples — never
        // hidden test data (anti-pattern 6). Submits keep the protected
        // message below and never reach this branch.
        if (current.purpose === 'run') {
            const samples = Array.isArray(problem.samples) ? problem.samples : [];
            if (
                (current.runKind === 'sample' || current.runKind === 'samples') &&
                current.lifecycle === 'finished' &&
                current.verdict &&
                samples.length
            ) {
                resultBody.append(renderSampleRun(current, samples));
            }
            if (
                current.runKind === 'custom' &&
                current.lifecycle === 'finished' &&
                current.executionStatus === 'completed' &&
                current.runOutput &&
                current.customInput != null
            ) {
                const idx = samples.findIndex(
                    (s) => stringifyJson(s.input ?? null) === stringifyJson(current.customInput),
                );
                if (idx >= 0) {
                    const sample = samples[idx];
                    const key = problem.mode === 'stdin_stdout' ? 'stdout' : 'result';
                    const actual = String(
                        current.runOutput[key]?.text ?? current.runOutput.stdout?.text ?? '',
                    );
                    // stdin_stdout compares raw stdout; function/class_sequence
                    // results use the {"value":…} wire envelope (judge codec).
                    const expected =
                        problem.mode === 'stdin_stdout'
                            ? String(sample.expected ?? '')
                            : stringifyJson({ value: sample.expected ?? null });
                    resultBody.append(
                        el('div', { class: 'cn-sample-chips' }, [
                            sampleChipNode(
                                sampleLabel(idx),
                                outputsMatch(expected, actual) ? 'pass' : 'fail',
                            ),
                        ]),
                        diffView(expected, actual),
                    );
                }
            }
        }

        if (current.cleanupPending) {
            resultBody.append(
                el('p', {
                    text: t(
                        'Đã yêu cầu hủy, đang xác nhận thu hồi tài nguyên.',
                        'Cancellation requested; resource cleanup is being confirmed.',
                    ),
                }),
            );
        }
        if (current.purpose === 'submit') {
            resultBody.append(
                el('p', {
                    class: 'cn-result-meta',
                    text: t(
                        'Dữ liệu của bộ test ẩn được bảo vệ.',
                        'Hidden test data is protected.',
                    ),
                }),
            );
        }
        if (current.purpose === 'run' && current.preview?.columns) {
            const rows = current.preview.rows.map((row) =>
                el(
                    'tr',
                    {},
                    row.map((cell) => el('td', { text: cellText(cell) })),
                ),
            );
            resultBody.append(
                showTable(
                    current.preview.columns.map((c) => c.name),
                    rows,
                ),
            );
            if (current.preview.truncated) {
                resultBody.append(
                    el('small', { text: t('Bảng đã được rút gọn.', 'Preview truncated.') }),
                );
            }
        }
        resultBody.append(
            el('a', {
                href: `${base}/history?problemId=${pid}`,
                class: 'cn-back',
                text: t('Xem lịch sử bài nộp →', 'View submission history →'),
            }),
        );
        appendNextRecommendation();
    }

    function invalidateRecommendations(problemId = problem.problemId) {
        nextRecCache.delete(problemId);
    }

    return {
        renderStepper,
        renderResult,
        buildNextRecBlock,
        appendNextRecommendation,
        invalidateRecommendations,
    };
}
