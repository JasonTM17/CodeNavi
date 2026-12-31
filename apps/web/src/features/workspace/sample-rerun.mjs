/**
 * Sequential per-sample rerun through the workspace custom runner
 * (Phase 2 / BUG-UI-06).
 *
 * `result-panel.mjs` refuses to paint a chip as `fail` without a per-sample
 * verdict, and offers a one-click "Kiểm tra từng ví dụ" control that calls
 * `runSample(index)`. This module turns that callback into a real custom run:
 * load the public sample into the selected case, submit a `run`, wait for the
 * judged record that belongs to *that* submission, and hand the actual output
 * back to the caller. Runs are strictly sequential because the submission
 * session refuses a second run while one is in flight.
 *
 * Everything with a clock is injected (`wait`) so the loop is deterministic in
 * Node tests; the module never reads `Date.now()` and never touches the DOM.
 */
import { isTerminalLifecycle } from '../../core/state/state.mjs';

export function createSampleRerun({
    count = 0,
    loadSample = () => {},
    submit = () => Promise.resolve(),
    getCurrent = () => null,
    live = () => true,
    wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timeoutMs = 45000,
    intervalMs = 400,
}) {
    const total = Math.max(0, Number(count) || 0);
    let running = false;

    function summarise(record) {
        if (!record) return null;
        return {
            actual: record.runOutput ?? record.output ?? record.stdout ?? record.stderr ?? null,
            verdict: record.verdict ?? null,
            executionStatus: record.executionStatus ?? null,
            recordId: record.recordId ?? null,
        };
    }

    async function awaitTerminal(previousId) {
        const deadline = Math.max(1, Number(timeoutMs) || 1);
        let waited = 0;
        while (waited < deadline) {
            if (!live()) return null;
            const current = getCurrent();
            const isNew = current && current.recordId !== previousId;
            if (isNew && isTerminalLifecycle(current.lifecycle)) return current;
            await wait(Math.max(1, Number(intervalMs) || 1));
            waited += Math.max(1, Number(intervalMs) || 1);
        }
        return null;
    }

    /**
     * Run public sample `index` and resolve with `{ actual, verdict,
     * executionStatus, recordId }`, or `null` when the view was torn down,
     * the index is out of range, or no judged record arrived in time.
     */
    async function runSample(index) {
        const position = Number(index);
        if (running || !live() || !Number.isInteger(position) || position < 0 || position >= total) return null;
        running = true;
        try {
            const previousId = getCurrent()?.recordId ?? null;
            loadSample(position);
            await submit();
            if (!live()) return null;
            const record = await awaitTerminal(previousId);
            // A rerun of the *same* sample can legitimately return the same
            // record id when the judge deduplicates; accept a fresh instance too.
            return record ? summarise(record) : null;
        } finally {
            running = false;
        }
    }

    return { runSample, isRunning: () => running, count: total };
}
