/**
 * Phase 2 workstream F regressions (BUG-UI-02 + BUG-UI-11).
 *
 * Offline: a tiny fake DOM drives the real `createTestcasePanel` and the real
 * `createWorkspaceLayoutController`. The run-intent assertions go through the
 * controller API, because that is where the Testcase <-> Kết quả trap lived
 * (`setConsoleTabFromRunKind` used to force the console tab).
 *
 * Browser suites (`tests/e2e/editor-layout.mjs`, `tests/e2e/suites/ide.mjs`)
 * are NOT run here; this lane pins the DOM contract they rely on
 * (`.cn-custom-input` / `#cn-custom-input` / `#cn-console-testcase`).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/',
        href: 'http://127.0.0.1:8080/codenavi/',
        origin: 'http://127.0.0.1:8080',
        search: '',
        hash: '',
    };
}

const ROOT = resolve(import.meta.dirname, '../..');
const SRC = join(ROOT, 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

const { createLocaleBinder, t: tr } = await import('../../apps/web/src/core/i18n/i18n.mjs');
const { MAX_CUSTOM_INPUT_BYTES, inputBytes } = await import('../../apps/web/src/domain/custom-tests.mjs');
const { createTestcasePanel, formatBytes } = await import('../../apps/web/src/features/workspace/testcase-panel.mjs');
const { createWorkspaceLayoutController, RUN_INTENT_LABELS } = await import(
    '../../apps/web/src/features/workspace/layout-controller.mjs'
);

function makeFakeDom() {
    class ClassList {
        constructor() { this.set = new Set(); }
        add(...names) { for (const name of names) this.set.add(name); }
        remove(...names) { for (const name of names) this.set.delete(name); }
        toggle(name, force) {
            if (force === undefined) {
                if (this.set.has(name)) this.set.delete(name);
                else this.set.add(name);
            } else if (force) this.set.add(name);
            else this.set.delete(name);
            return this.set.has(name);
        }
        contains(name) { return this.set.has(name); }
    }
    class FakeElement {
        constructor(tag, ns = null) {
            this.tagName = String(tag).toUpperCase();
            this.namespaceURI = ns;
            this.attributes = new Map();
            this.children = [];
            this.listeners = new Map();
            this.classList = new ClassList();
            this.className = '';
            this.textContent = '';
            this.id = '';
            this.role = '';
            this.hidden = false;
            this.disabled = false;
            this.readOnly = false;
            this.tabIndex = 0;
            this.value = '';
            this.style = {};
            this.dataset = {};
            this.title = '';
            this.ownerDocument = null;
            this.parentElement = null;
        }
        setAttribute(key, value) {
            this.attributes.set(String(key), String(value));
            if (key === 'class') this.className = String(value);
            if (key === 'hidden') this.hidden = true;
            if (key === 'disabled') this.disabled = true;
            if (key === 'readonly') this.readOnly = true;
        }
        getAttribute(key) { return this.attributes.has(String(key)) ? this.attributes.get(String(key)) : null; }
        removeAttribute(key) {
            this.attributes.delete(String(key));
            if (key === 'hidden') this.hidden = false;
            if (key === 'disabled') this.disabled = false;
            if (key === 'readonly') this.readOnly = false;
        }
        hasAttribute(key) { return this.attributes.has(String(key)); }
        addEventListener(type, fn, opts) {
            const list = this.listeners.get(type) || [];
            list.push({ fn, opts });
            this.listeners.set(type, list);
        }
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        }
        dispatch(type, init = {}) {
            const event = {
                type,
                target: this,
                currentTarget: this,
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; },
                stopPropagation() {},
                ...init,
            };
            for (const entry of [...(this.listeners.get(type) || [])]) entry.fn(event);
            return event;
        }
        append(...nodes) {
            for (const node of nodes) {
                if (node === null || node === undefined) continue;
                node.parentElement = this;
                this.children.push(node);
            }
        }
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
            this.parentElement = null;
        }
        focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
        contains(node) {
            if (node === this) return true;
            return this.children.some((child) => child && typeof child.contains === 'function' && child.contains(node));
        }
    }
    const doc = {
        activeElement: null,
        listeners: new Map(),
        createElement(tag) { const node = new FakeElement(tag); node.ownerDocument = doc; return node; },
        createElementNS(ns, tag) { const node = new FakeElement(tag, ns); node.ownerDocument = doc; return node; },
        addEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            list.push({ fn });
            this.listeners.set(type, list);
        },
        removeEventListener(type, fn) {
            const list = this.listeners.get(type) || [];
            this.listeners.set(type, list.filter((entry) => entry.fn !== fn));
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
    };
    doc.body = doc.createElement('body');
    doc.documentElement = doc.createElement('html');
    return doc;
}

function installDom(t) {
    const previous = globalThis.document;
    const doc = makeFakeDom();
    globalThis.document = doc;
    t.after(() => {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    });
    return doc;
}

function allElements(root, out = []) {
    out.push(root);
    for (const child of root.children || []) if (child && typeof child === 'object') allElements(child, out);
    return out;
}

const hasClass = (node, name) => String(node.className || '').split(/\s+/).includes(name) || node.classList?.contains(name);

const byData = (root, key, value) => allElements(root).filter((node) => node.getAttribute?.(key) === value);
const byClass = (root, name) => allElements(root).filter((node) => hasClass(node, name));

const PROBLEM = Object.freeze({
    problemId: 7,
    revisionId: 'rev-1',
    mode: 'function',
    samples: Object.freeze([
        Object.freeze({ input: [1, 2], expected: [3] }),
        Object.freeze({ input: [4], expected: [8] }),
    ]),
});
const SCOPE = Object.freeze({ problemId: 7, revisionId: 'rev-1', runtimeId: 'python', language: 'python' });

function makePanel(t, overrides = {}) {
    const doc = installDom(t);
    const panel = createTestcasePanel({ problem: PROBLEM, scope: SCOPE, ...overrides });
    return { doc, panel };
}

test('tab bar lists samples then custom cases, + appends one, × removes only that one', (t) => {
    const { panel } = makePanel(t);
    const tabs = () => allElements(panel.element).filter((node) => node.role === 'tab');
    const addBtn = () => byData(panel.element, 'data-action', 'testcase-add-case')[0];
    const removeButtons = () => byData(panel.element, 'data-action', 'testcase-remove-case');

    assert.equal(panel.element.id, 'cn-console-testcase');
    assert.equal(panel.element.role, 'tabpanel');
    assert.equal(panel.element.getAttribute('aria-labelledby'), 'cn-console-tab-testcase');
    assert.ok(hasClass(panel.element, 'cn-custom-panel'), 'keeps the .cn-custom-panel browser hook');
    assert.equal(tabs().length, 2, 'two public samples, zero custom cases');
    assert.deepEqual(
        tabs().map((tab) => tab.textContent),
        [tr('Ví dụ 1', 'Case 1'), tr('Ví dụ 2', 'Case 2')],
    );
    assert.equal(tabs()[0].getAttribute('data-case-kind'), 'sample');
    assert.equal(removeButtons().length, 0, 'public samples are not removable');

    const textarea = allElements(panel.element).find((node) => node.id === 'cn-custom-input');
    assert.ok(textarea, '#cn-custom-input exists on the active case');
    assert.ok(hasClass(textarea, 'cn-custom-input'), '.cn-custom-input class stays on it');
    assert.equal(textarea.readOnly, true, 'public sample input is read-only');
    assert.equal(textarea.value, JSON.stringify(PROBLEM.samples[0].input, null, 2));

    addBtn().dispatch('click');
    assert.equal(tabs().length, 3, '+ appends exactly one case');
    assert.deepEqual(tabs().map((tab) => tab.textContent), [tr('Ví dụ 1', 'Case 1'), tr('Ví dụ 2', 'Case 2'), 'Case 3']);
    assert.equal(tabs()[2].getAttribute('data-case-kind'), 'custom');
    assert.equal(panel.getList().cases.length, 1);
    assert.equal(panel.isCustomActive(), true, '+ selects the new case');
    assert.equal(textarea.readOnly, false, 'custom case input is editable');

    addBtn().dispatch('click');
    assert.equal(panel.getList().cases.length, 2, 'a second + appends another case');
    assert.equal(tabs().length, 4);
    assert.equal(removeButtons().length, 2);

    removeButtons()[0].dispatch('click');
    assert.equal(panel.getList().cases.length, 1, '× removes exactly the case it belongs to');
    assert.equal(panel.getList().cases[0].name, 'Case 4', 'the untouched case keeps its name/order');
    assert.equal(tabs()[2].textContent, 'Case 4');
    assert.equal(tabs().length, 3);
});

test('byte budget comes from the domain limit, blocks + when exhausted, and previews verdicts', (t) => {
    const { panel } = makePanel(t);
    const budgetText = () => byClass(panel.element, 'cn-case-budget')[0].textContent;
    const addBtn = () => byData(panel.element, 'data-action', 'testcase-add-case')[0];
    const textarea = allElements(panel.element).find((node) => node.id === 'cn-custom-input');

    assert.equal(budgetText(), `${formatBytes(0)} / ${formatBytes(MAX_CUSTOM_INPUT_BYTES)}`, 'empty list shows 0 B');
    assert.equal(formatBytes(MAX_CUSTOM_INPUT_BYTES), `${MAX_CUSTOM_INPUT_BYTES / 1024} KiB`, 'domain budget rendered as KiB');

    panel.addCase();
    const big = 'a'.repeat(40000);
    textarea.value = big;
    textarea.dispatch('input');
    assert.equal(panel.getByteBudget().used, inputBytes(big), 'live budget reads the typed bytes');
    assert.equal(budgetText(), `${formatBytes(inputBytes(big))} / ${formatBytes(MAX_CUSTOM_INPUT_BYTES)}`);
    assert.equal(panel.activeCase().input, big, 'typing is written back into the active case');
    assert.equal(addBtn().disabled, false);

    panel.addCase();
    textarea.value = big;
    textarea.dispatch('input');
    const total = 2 * inputBytes(big);
    assert.equal(panel.getByteBudget().used, total);
    assert.ok(total > MAX_CUSTOM_INPUT_BYTES);
    assert.equal(panel.getByteBudget().blocked, true);
    assert.equal(budgetText(), `${formatBytes(total)} / ${formatBytes(MAX_CUSTOM_INPUT_BYTES)}`);
    assert.equal(addBtn().disabled, true, '+ is blocked once the budget is exhausted');
    assert.equal(panel.addCase(), null, 'adding past the budget is refused');
    assert.equal(panel.getList().cases.length, 2);

    textarea.value = 'b';
    textarea.dispatch('input');
    assert.equal(panel.getByteBudget().blocked, false);
    assert.equal(addBtn().disabled, false, '+ unblocks when there is room again');

    panel.syncVerdictPreview([
        { kind: 'sample', index: 0, verdict: 'AC' },
        { kind: 'sample', index: 1, verdict: 'WA' },
        { kind: 'custom', index: 0, verdict: 'AC' },
    ]);
    const tabs = allElements(panel.element).filter((node) => node.role === 'tab');
    assert.equal(tabs[0].dataset.verdict, 'pass');
    assert.equal(tabs[1].dataset.verdict, 'fail');
    assert.equal(tabs[2].dataset.verdict, 'pass');
    assert.equal(tabs[3].dataset.verdict, undefined, 'unreported case stays neutral');
});

test('case selection drives run intent; console tabs never flip it (BUG-UI-11)', (t) => {
    const doc = installDom(t);
    const intents = [];
    const panel = createTestcasePanel({
        problem: PROBLEM, scope: SCOPE, onIntentChange: (intent) => intents.push(intent.mode),
    });
    const relabels = [];
    const { tx, attrTx } = createLocaleBinder(relabels);
    const onRelabel = (fn) => { fn(); relabels.push(fn); return fn; };
    const runKind = { value: 'samples' };
    const runButton = doc.createElement('button');
    runButton.textContent = tr(RUN_INTENT_LABELS.samples[0], RUN_INTENT_LABELS.samples[1]);
    const intentLog = [];
    const availabilityCalls = { count: 0 };

    const layout = createWorkspaceLayoutController({
        isSysDesign: false,
        supportsCustom: true,
        problem: PROBLEM,
        tabProblemContent: doc.createElement('div'),
        tabArchContent: doc.createElement('div'),
        tabEditorialContent: doc.createElement('div'),
        tabHistoryContent: doc.createElement('div'),
        runKind,
        customPanel: doc.createElement('div'),
        resultBox: doc.createElement('div'),
        resultStatus: doc.createElement('div'),
        quickSampleButtons: [],
        loadSampleIntoCustom: () => {},
        testcasePanel: panel,
        runButton,
        onRunIntentChange: (intent) => intentLog.push(intent.mode),
        onAvailabilityChange: () => { availabilityCalls.count += 1; },
        tx,
        attrTx,
        onRelabel,
        storageRef: { get: () => null, set: () => {} },
    });

    const tabLabels = () => runButton.textContent;
    const sampleLabel = tr(RUN_INTENT_LABELS.samples[0], RUN_INTENT_LABELS.samples[1]);
    const caseLabel = tr(RUN_INTENT_LABELS.custom[0], RUN_INTENT_LABELS.custom[1]);

    assert.equal(layout.getTestcasePanel(), panel);
    assert.equal(layout.getTestcaseElement(), panel.element);
    assert.equal(layout.getActiveConsoleTab(), 'result');
    assert.deepEqual(layout.getRunIntent(), { mode: 'samples', caseId: null }, 'boots on "run all samples"');
    assert.equal(tabLabels(), sampleLabel);

    layout.activateConsoleTab('testcase');
    assert.equal(layout.getRunIntent().mode, 'samples', 'viewing Testcase keeps the sample intent');
    assert.equal(tabLabels(), sampleLabel);
    layout.activateConsoleTab('result');
    assert.equal(layout.getRunIntent().mode, 'samples', 'returning to Kết quả does not trap the label');
    assert.equal(tabLabels(), sampleLabel);
    assert.ok(!tabLabels().includes('tùy chọn'), 'no "tùy chọn" label while the intent is samples');

    panel.addCase();
    assert.equal(layout.getRunIntent().mode, 'custom', 'selecting a custom case sets "selected case" intent');
    assert.equal(layout.getRunIntent().caseId, panel.getIntent().caseId);
    assert.equal(layout.getActiveConsoleTab(), 'result', 'changing the case never switches the console tab');
    assert.equal(tabLabels(), caseLabel);
    assert.equal(runKind.value, 'custom', 'transport state mirrors the intent');
    assert.deepEqual(intentLog.at(-1), 'custom');

    layout.activateConsoleTab('testcase');
    layout.showConsoleResult();
    assert.equal(layout.getRunIntent().mode, 'custom', 'tab round-trips preserve the custom intent');
    assert.equal(tabLabels(), caseLabel);
    assert.equal(layout.getActiveConsoleTab(), 'result');

    panel.selectCase(1);
    assert.equal(layout.getRunIntent().mode, 'samples', 'selecting a sample sets "all samples" intent');
    assert.equal(layout.getActiveConsoleTab(), 'result');
    assert.equal(tabLabels(), sampleLabel);

    runKind.value = 'custom';
    layout.setConsoleTabFromRunKind();
    assert.equal(layout.getRunIntent().mode, 'custom', 'legacy select still translates to intent');
    assert.equal(layout.getActiveConsoleTab(), 'result', 'legacy select never steals the console tab');
    runKind.value = 'samples';
    layout.setConsoleTabFromRunKind();
    assert.equal(layout.getRunIntent().mode, 'samples');

    layout.setRunIntent({ mode: 'custom', caseId: panel.getList().cases[0].id });
    assert.equal(panel.isCustomActive(), true, 'external intent selects the matching case');
    assert.equal(layout.getActiveConsoleTab(), 'result');
    assert.equal(runButton.textContent, caseLabel);
    assert.equal(layout.getRunLabel(), tr(RUN_INTENT_LABELS.custom[0], RUN_INTENT_LABELS.custom[1]));

    layout.activateConsoleTab('testcase');
    assert.equal(panel.element.hidden, false, 'Testcase pane shows on the Testcase tab');
    layout.activateConsoleTab('result');
    assert.equal(panel.element.hidden, true, 'Testcase pane hides on Kết quả');

    const consoleElements = allElements(layout.consoleEl);
    assert.equal(consoleElements.filter((node) => node.tagName === 'SELECT').length, 0, 'redundant runKind select is not mounted');
    assert.equal(consoleElements.filter((node) => node.id === 'cn-console-samples').length, 0, 'sample quick-bar is replaced by case tabs');
    assert.ok(consoleElements.includes(panel.element), 'panel is the mounted Testcase content');
    assert.equal(panel.element.role, 'tabpanel');
    assert.ok(layout.getConsoleSplitPct() >= 22 && layout.getConsoleSplitPct() <= 68);
    layout.dispose();
});

test('layout-controller no longer derives the run label from the console tab', () => {
    const source = read('features/workspace/layout-controller.mjs');
    const bodyOf = (name) => {
        const start = source.indexOf(`function ${name}`);
        assert.ok(start >= 0, `${name} must exist`);
        return source.slice(start, source.indexOf('\n    }', start));
    };
    assert.match(source, /export const RUN_INTENT_LABELS/);
    assert.match(source, /function setRunIntent/);
    assert.match(source, /onRunIntentChange/);
    assert.equal(
        bodyOf('setConsoleTabFromRunKind').includes('activeConsoleTab'),
        false,
        'the legacy runKind shim never switches console tabs',
    );
    assert.equal(bodyOf('setRunIntent').includes('activeConsoleTab'), false);
    assert.match(bodyOf('applyRunIntent'), /runButton\.textContent = intentLabel\(\)/);
    assert.equal(
        /activeConsoleTab\s*=\s*['"]testcase['"]/.test(source),
        false,
        'no code path assigns the console tab from a run mode',
    );

    const editorPane = read('features/workspace/workspace-editor-pane.mjs');
    assert.match(editorPane, /from '\.\/testcase-panel\.mjs'/);
    assert.match(editorPane, /export function createWorkspaceTestcasePanel/);
    assert.match(editorPane, /mount: \(host\) =>/);

    const panelSource = read('features/workspace/testcase-panel.mjs');
    assert.equal(panelSource.includes('innerHTML'), false, 'panel is 100% DOM builder');
    assert.match(panelSource, /id: 'cn-custom-input'/);
    assert.match(panelSource, /id: 'cn-console-testcase'/);
    // WS-F's 300-LOC target grew by ~27 lines when the controller added
    // `adoptDraft` (backfilling a restored custom-input draft after a reload or
    // runtime switch). The universal 600-LOC gate still applies to this module.
    assert.ok(panelSource.split(/\r?\n/).length <= 360, 'panel stays within the 360-LOC module budget');
});
