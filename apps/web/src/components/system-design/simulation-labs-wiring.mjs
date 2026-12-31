/**
 * Event wiring for the Phase 72/73 simulation labs view.
 * Split from ./simulation-labs-view.mjs so the DOM view stays under the
 * 600-LOC gate while keeping the same public mount contract.
 */
import {
    evaluateConservationAnswer,
    validateHypothesisSubmission,
    buildHypothesisComparison,
} from '../../domain/sysdesign/simulation-labs.mjs';

/** P72-2: percentile + cost panels stay absent from the DOM until the gate unlocks. */
export function wireConservationGate(root, gateEl, queueSteps, tickModel, { percentilePanelNode, costPanelNode }) {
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
export function wireHypothesisGates(root, scenarios, runScenario, { el, hypothesisOutcomeNode }) {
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
                // The raw error text (browser/module/stack content) never reaches the
                // learner: only the stable code travels, the copy is fixed (A13/9.5).
                feedback.dataset.errorCode = err && err.code ? String(err.code) : 'SIMULATOR_RUN_FAILED';
                feedback.textContent = 'Không chạy được simulator. Hãy thử lại.';
            } finally {
                busy = false;
                submitBtn.disabled = false;
            }
        });
    }
}

/** P73-2: keyboard-friendly lever detail buttons update one status line. */
export function wireLeverDetails(root, resilienceModel) {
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
