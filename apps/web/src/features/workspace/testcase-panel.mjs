/**
 * LeetCode-style console `Testcase` panel (BUG-UI-02 + BUG-UI-11): sample tabs,
 * then custom cases, then `+ Thêm case`. Selecting a case changes the run
 * intent only, never the console tab. One shared textarea keeps
 * `.cn-custom-input` + `#cn-custom-input` (`editor-layout.mjs:46`, `suites/ide.mjs`)
 * with a sample shown read-only. API: element, selectCase, selectByCaseId,
 * activeCase, isCustomActive, getIntent, setRunIntent, addCase, removeCase,
 * getList, getByteBudget, syncVerdictPreview, sync, focus, dispose.
 */
import { el } from '../../core/ui/element.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import {
    MAX_CUSTOM_INPUT_BYTES, inputBytes, createList, addCase as addTestCase,
} from '../../domain/custom-tests.mjs';

const BYTE_UNITS = ['B', 'KiB', 'MiB'];
const PASS_VERDICT = /^(AC|ACCEPTED|OK|PASS|PASSED)$/i;
const FAIL_VERDICT = /^(WA|TLE|RE|CE|MLE|OLE|SE|FAIL|FAILED)$/i;

export function formatBytes(value) {
    const bytes = Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
    if (bytes < 1024) return `${bytes} B`;
    const unit = Math.min(2, Math.floor(Math.log(bytes) / Math.log(1024)));
    const scaled = bytes / 1024 ** unit;
    return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')} ${BYTE_UNITS[unit]}`;
}

function bytesOf(text) {
    try { return inputBytes(String(text)); } catch { return 0; }
}

function caseText(input) {
    if (typeof input === 'string') return input;
    if (input === undefined) return '';
    try { return JSON.stringify(input, null, 2); } catch { return ''; }
}

function sampleText(problem, sample) {
    const raw = sample?.input === undefined ? '' : sample.input;
    if (problem?.mode === 'stdin_stdout') return String(raw);
    try { return JSON.stringify(raw, null, 2); } catch { return String(raw); }
}

function relist(scope, entries) {
    let next = createList(scope);
    for (const entry of entries) {
        if (bytesOf(entry.text) <= MAX_CUSTOM_INPUT_BYTES) next = addTestCase(next, { name: entry.name, input: entry.text });
    }
    return next;
}

const verdictState = (value) => (
    value === true || PASS_VERDICT.test(String(value ?? '')) ? 'pass'
        : value === false || FAIL_VERDICT.test(String(value ?? '')) ? 'fail' : ''
);

export function createTestcasePanel({
    problem, scope, list = null, textarea = null,
    onChange = () => {}, onIntentChange = () => {}, onRelabel = null, signal,
} = {}) {
    const samples = Array.isArray(problem?.samples) ? problem.samples : [];
    const panelScope = scope || {
        problemId: Number(problem?.problemId) || 1, revisionId: String(problem?.revisionId ?? problem?.revision?.id ?? 'r1'),
        runtimeId: 'runtime', language: 'language',
    };
    const E = (tag, props = {}, children = []) => el(tag, signal ? { ...props, signal } : props, children);
    let state = list || createList(panelScope);
    let activeFlat = 0, renderedFlat = -1, overflow = false, disposed = false, lastIntentKey = '';
    let intentListener = onIntentChange;
    const tabs = [], verdictStates = new Map();
    const input = textarea || E('textarea', { class: 'cn-input cn-custom-input', id: 'cn-custom-input', spellcheck: false });
    input.id = 'cn-custom-input';
    input.classList.add('cn-custom-input', 'cn-input');
    const budgetEl = E('span', { class: 'cn-case-budget', 'aria-live': 'polite' });
    const intentEl = E('span', { class: 'cn-case-intent' });
    const hintEl = E('p', { class: 'cn-case-hint cn-result-meta' });
    const tabBar = E('div', { class: 'cn-case-tabs', role: 'tablist' });
    const addBtn = E('button', { type: 'button', class: 'cn-case-add', 'data-action': 'testcase-add-case' });
    const body = E('div', { class: 'cn-testcase-body', id: 'cn-testcase-body', role: 'tabpanel' }, [input, hintEl]);
    const element = E('div', {
        id: 'cn-console-testcase', class: 'cn-custom-panel cn-testcase-panel', role: 'tabpanel',
        'aria-labelledby': 'cn-console-tab-testcase', hidden: true,
    }, [E('div', { class: 'cn-case-toolbar' }, [tabBar, addBtn]), E('div', { class: 'cn-case-meta' }, [budgetEl, intentEl]), body]);

    const flatCount = () => samples.length + state.cases.length;
    const clamped = (flat) => (flatCount() ? Math.max(0, Math.min(flatCount() - 1, Number.isInteger(flat) ? flat : 0)) : 0);

    function describe(flat) {
        const item = state.cases[flat - samples.length];
        if (flat < samples.length) {
            const text = sampleText(problem, samples[flat]);
            return { kind: 'sample', index: flat, flatIndex: flat, caseId: null, readOnly: true, name: t(`Ví dụ ${flat + 1}`, `Case ${flat + 1}`), input: text, bytes: bytesOf(text) };
        }
        return item
            ? { kind: 'custom', index: flat - samples.length, flatIndex: flat, caseId: item.id, readOnly: false, name: item.name, input: caseText(item.input), bytes: item.bytes }
            : samples.length ? describe(0) : { kind: 'sample', index: 0, flatIndex: 0, caseId: null, name: '', input: '', bytes: 0, readOnly: true };
    }

    function currentIntent() {
        const active = describe(clamped(activeFlat));
        return active.kind === 'custom'
            ? { mode: 'custom', caseId: active.caseId, caseIndex: active.index, sampleIndex: null, flatIndex: active.flatIndex }
            : { mode: 'samples', caseId: null, caseIndex: null, sampleIndex: active.index, flatIndex: active.flatIndex };
    }

    function emitIntent() {
        const intent = currentIntent();
        const key = `${intent.mode}:${intent.caseId ?? ''}:${intent.sampleIndex ?? ''}`;
        if (key === lastIntentKey) return intent;
        lastIntentKey = key;
        intentListener(intent);
        return intent;
    }
    function budget() {
        const active = describe(clamped(activeFlat));
        const used = state.cases.reduce((sum, item, index) => sum + (
            active.kind === 'custom' && index === active.index ? bytesOf(input.value) : item.bytes), 0);
        return { used, limit: MAX_CUSTOM_INPUT_BYTES, blocked: used >= MAX_CUSTOM_INPUT_BYTES };
    }

    function flushActive() {
        const active = describe(clamped(activeFlat));
        if (active.kind !== 'custom') return;
        overflow = bytesOf(input.value) > MAX_CUSTOM_INPUT_BYTES;
        if (overflow) return; // the frozen list refuses an over-budget snapshot
        state = relist(state.scope, state.cases.map((item, index) => ({
            name: item.name, text: index === active.index ? input.value : caseText(item.input) })));
    }

    function applyLabels() {
        const active = describe(clamped(activeFlat));
        addBtn.textContent = t('+ Thêm case', '+ Add case');
        intentEl.textContent = active.kind === 'custom'
            ? t('Chạy: case đang chọn', 'Run: selected case')
            : t('Chạy: toàn bộ mẫu', 'Run: all samples');
        hintEl.textContent = active.readOnly
            ? t('Dữ liệu mẫu chỉ đọc. Bấm “+ Thêm case” để tự nhập.', 'Sample input is read-only. Use “+ Add case” to write your own.')
            : t('Tối đa 64 KiB. Kết quả chạy case tự nhập chưa kiểm tra đúng/sai.', 'Up to 64 KiB. A custom-case run does not check correctness.');
    }

    function onTabKeydown(event, index) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !flatCount()) return;
        event.preventDefault();
        const count = flatCount();
        const next = event.key === 'ArrowLeft' ? (index - 1 + count) % count : event.key === 'ArrowRight' ? (index + 1) % count : event.key === 'Home' ? 0 : count - 1;
        selectCase(next);
        tabs[clamped(next)]?.focus?.();
    }

    function renderTabs() {
        const children = [];
        tabs.length = 0;
        for (let flat = 0; flat < flatCount(); flat += 1) {
            const entry = describe(flat);
            const isActive = flat === clamped(activeFlat);
            const tab = E('button', {
                type: 'button', role: 'tab', class: 'cn-case-tab',
                id: entry.caseId ? `cn-testcase-tab-${entry.caseId}` : `cn-testcase-tab-sample-${entry.index}`,
                'data-case-kind': entry.kind, 'data-case-index': String(entry.index),
                'aria-controls': 'cn-testcase-body',
                onclick: () => selectCase(flat),
                onkeydown: (event) => onTabKeydown(event, flat),
            });
            tab.textContent = entry.name;
            tab.classList.toggle('active', isActive);
            tab.setAttribute('aria-selected', String(isActive));
            tab.setAttribute('tabindex', isActive ? '0' : '-1');
            const verdict = verdictStates.get(`${entry.kind}:${entry.index}`);
            if (verdict) tab.dataset.verdict = verdict;
            tabs.push(tab);
            if (entry.kind === 'sample') {
                children.push(tab);
                continue;
            }
            const remove = E('button', {
                type: 'button', class: 'cn-case-remove', 'data-action': 'testcase-remove-case',
                'aria-label': t(`Xóa ${entry.name}`, `Remove ${entry.name}`), text: '×',
            });
            remove.addEventListener('click', () => removeCase(entry.caseId));
            children.push(E('div', { class: 'cn-case-tab-group', role: 'presentation' }, [tab, remove]));
        }
        tabBar.replaceChildren(...children);
        const active = describe(clamped(activeFlat));
        body.setAttribute('aria-labelledby', active.caseId ? `cn-testcase-tab-${active.caseId}` : `cn-testcase-tab-sample-${active.index}`);
    }

    function renderBody({ force = false } = {}) {
        const active = describe(clamped(activeFlat));
        input.readOnly = active.readOnly;
        if (force || active.kind === 'sample' || active.flatIndex !== renderedFlat) input.value = active.input;
        renderedFlat = active.flatIndex;
        const label = active.kind === 'custom'
            ? t('Dữ liệu case đang chọn', 'Input of the selected case')
            : t(`Đầu vào ví dụ ${active.index + 1} (chỉ đọc)`, `Input of example ${active.index + 1} (read-only)`);
        input.setAttribute('aria-label', label);
        const { used, limit } = budget();
        budgetEl.textContent = `${formatBytes(used)} / ${formatBytes(limit)}`;
        addBtn.disabled = used >= limit;
    }

    function renderAll(options = {}) {
        activeFlat = clamped(activeFlat);
        renderTabs();
        renderBody(options);
        applyLabels();
    }

    function selectCase(index, { notify = true } = {}) {
        flushActive();
        activeFlat = clamped(index);
        renderAll({ force: true });
        if (notify) emitIntent();
        return activeCase();
    }

    const selectByCaseId = (caseId, options) => {
        const index = state.cases.findIndex((item) => item.id === caseId);
        return index < 0 ? activeCase() : selectCase(samples.length + index, options);
    };

    function activeCase() {
        const active = describe(clamped(activeFlat));
        return active.kind === 'custom' ? { ...active, input: input.value, bytes: bytesOf(input.value) } : active;
    }

    const isCustomActive = () => describe(clamped(activeFlat)).kind === 'custom';

    function setRunIntent(intent) {
        if (intent?.mode === 'custom' && state.cases.length) {
            const caseIndex = intent.caseId
                ? state.cases.findIndex((item) => item.id === intent.caseId)
                : Math.max(0, clamped(activeFlat) - samples.length);
            if (caseIndex >= 0) selectCase(samples.length + Math.min(caseIndex, state.cases.length - 1), { notify: false });
        } else if (samples.length && isCustomActive()) selectCase(0, { notify: false });
        return currentIntent();
    }

    function addCase() {
        flushActive();
        if (budget().blocked) return null;
        let next;
        try { next = addTestCase(state, { name: `Case ${flatCount() + 1}`, input: '' }); } catch (error) {
            if (error?.code === 'CUSTOM_CASE_TOO_LARGE') return null;
            throw error;
        }
        state = next;
        activeFlat = flatCount() - 1;
        renderedFlat = -1;
        renderAll({ force: true });
        emitIntent();
        return activeCase();
    }

    /**
     * Backfill a restored draft into an editable custom case WITHOUT hijacking
     * the console tab or the run intent.
     *
     * `draftSession.restoreDraft()` writes the per-(problem, revision, runtime)
     * custom-input draft into the shared textarea, which is read-only while a
     * sample is selected. Turning that text into a real case keeps it reachable
     * after a reload or a runtime switch; the active tab and the run intent stay
     * exactly where the learner left them (a plain page load stays "all samples").
     */
    function adoptDraft(text = input.value) {
        const value = String(text ?? '');
        if (!value.trim() || bytesOf(value) > MAX_CUSTOM_INPUT_BYTES) return false;
        const active = describe(clamped(activeFlat));
        // The restore fallback is the first public sample when no draft exists.
        if (active.kind === 'sample' && value.trim() === String(active.input).trim()) return false;
        if (isCustomActive() && input.value === value) return true;
        if (state.cases.some((item) => caseText(item.input) === value)) return true;
        try { state = addTestCase(state, { name: `Case ${flatCount() + 1}`, input: value }); } catch { return false; }
        // Redraw only the tab bar + budget: the textarea keeps the restored draft
        // it already holds, so a debounced autosave cannot overwrite it with the
        // sample text and no intent flips behind the learner's back.
        renderTabs();
        applyLabels();
        return true;
    }

    function removeCase(indexOrId = clamped(activeFlat)) {
        const id = typeof indexOrId === 'number' ? state.cases[indexOrId - samples.length]?.id : indexOrId;
        if (!id || !state.cases.some((item) => item.id === id)) return false;
        flushActive();
        state = relist(state.scope, state.cases.filter((item) => item.id !== id)
            .map((item) => ({ name: item.name, text: caseText(item.input) })));
        overflow = false;
        renderedFlat = -1;
        renderAll({ force: true });
        emitIntent();
        return true;
    }
    function syncVerdictPreview(entries = []) {
        for (const entry of entries) {
            if (!entry || !Number.isInteger(Number(entry.index))) continue;
            const value = verdictState(entry.verdict);
            const key = `${entry.kind === 'custom' ? 'custom' : 'sample'}:${Number(entry.index)}`;
            if (value) verdictStates.set(key, value); else verdictStates.delete(key);
        }
        tabs.forEach((tab, flat) => {
            const { kind, index } = describe(flat);
            const value = verdictStates.get(`${kind}:${index}`);
            if (value) tab.dataset.verdict = value; else delete tab.dataset.verdict;
        });
    }

    addBtn.addEventListener('click', () => addCase());
    input.addEventListener('input', () => {
        flushActive();
        renderBody();
        const active = activeCase();
        onChange({ list: state, caseId: active.caseId, text: active.input });
    });
    onRelabel?.(() => { renderTabs(); applyLabels(); });
    renderAll({ force: true });

    return {
        element, selectCase, selectByCaseId, activeCase, isCustomActive, getIntent: currentIntent,
        setRunIntent,
        /** Late-bind the intent listener (layout-controller wiring point). */
        setIntentListener: (fn) => { intentListener = typeof fn === 'function' ? fn : () => {}; }, addCase, removeCase, adoptDraft, getList: () => state, getByteBudget: budget,
        syncVerdictPreview, sync: ({ force = true } = {}) => { flushActive(); renderAll({ force }); },
        focus: () => input.focus?.(), isDisposed: () => disposed, dispose: () => { disposed = true; },
    };
}
