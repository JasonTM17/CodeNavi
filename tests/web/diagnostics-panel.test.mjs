/**
 * Phase 2 workstream G regressions (BUG-UI-02 + BUG-UI-06).
 *
 * The workspace controller is not loaded here: the diagnostics panel and the
 * result panel are exercised directly with a fake document (same pattern as
 * tests/e2e/ui-components.test.mjs) so the assertions cover the real DOM
 * builders, not a re-implementation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (!globalThis.location) {
    globalThis.location = {
        pathname: '/codenavi/problems/1',
        href: 'http://localhost/codenavi/problems/1',
        origin: 'http://localhost',
        search: '',
        hash: '',
    };
}

const ROOT = resolve(import.meta.dirname, '../..');
const RESULT_PANEL = join(ROOT, 'apps/web/src/features/workspace/result-panel.mjs');

const { createDiagnosticsPanel, hasCompilePayload } = await import(
    '../../apps/web/src/features/workspace/diagnostics-panel.mjs'
);
const { createWorkspaceResultPanel } = await import(
    '../../apps/web/src/features/workspace/result-panel.mjs'
);

function matches(node, selector) {
    if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1));
    if (selector.startsWith('#')) return node.attributes.id === selector.slice(1);
    return node.tagName === String(selector).toUpperCase();
}

function findFirst(node, selector) {
    for (const child of node.children) {
        if (matches(child, selector)) return child;
        const nested = findFirst(child, selector);
        if (nested) return nested;
    }
    return null;
}

function findAll(node, predicate, out = []) {
    for (const child of node.children ?? []) {
        if (predicate(child)) out.push(child);
        findAll(child, predicate, out);
    }
    return out;
}

function allText(node) {
    let text = node.textContent ?? '';
    for (const child of node.children ?? []) text += allText(child);
    return text;
}

function makeNode(tag) {
    const node = {
        tagName: String(tag).toUpperCase(),
        className: '',
        textContent: '',
        title: '',
        attributes: {},
        children: [],
        dataset: {},
        listeners: {},
        hidden: false,
        setAttribute(name, value) {
            this.attributes[name] = String(value);
        },
        getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
        },
        removeAttribute(name) {
            delete this.attributes[name];
        },
        append(...items) {
            this.children.push(...items.filter(Boolean));
        },
        replaceChildren(...items) {
            this.children = items.filter(Boolean);
        },
        addEventListener(type, handler) {
            this.listeners[type] = this.listeners[type] || [];
            this.listeners[type].push(handler);
        },
        removeEventListener() {},
        animate() {
            return { finished: Promise.resolve() };
        },
        click() {
            let result;
            for (const handler of this.listeners.click ?? []) result = handler({ type: 'click', target: this });
            return result;
        },
        querySelector(selector) {
            return findFirst(this, selector);
        },
    };
    return node;
}

/** Fake document + reduced-motion matchMedia; returns its own teardown. */
function installFakeDom() {
    const previousDocument = globalThis.document;
    const previousMatchMedia = globalThis.matchMedia;
    globalThis.document = {
        createElement: makeNode,
        createElementNS: (_ns, tag) => makeNode(tag),
        querySelector: () => null,
    };
    globalThis.matchMedia = () => ({ matches: true });
    return () => {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousMatchMedia === undefined) delete globalThis.matchMedia;
        else globalThis.matchMedia = previousMatchMedia;
    };
}

function sampleChipsOf(root) {
    return findAll(root, (node) => node.className.split(/\s+/).includes('cn-sample-chip'));
}

function diffsOf(root) {
    return findAll(root, (node) => node.className.split(/\s+/).includes('cn-sample-diff'));
}

function makeResultPanel(current, { samples, runSample = null, diagnosticsPanel = null } = {}) {
    const resultBody = makeNode('div');
    const panel = createWorkspaceResultPanel({
        problem: { problemId: 8, mode: 'stdin_stdout', samples },
        pid: '8',
        isSysDesign: false,
        isPattern: false,
        resultBox: makeNode('div'),
        resultBody,
        resultStatus: makeNode('p'),
        cancelButton: makeNode('button'),
        live: () => true,
        getCurrent: () => current,
        runSample,
        diagnosticsPanel,
    });
    return { panel, resultBody };
}

test('CE diagnostics render sanitized rows, jump to the proven line, and go stale after an edit', () => {
    const restore = installFakeDom();
    try {
        let source = 'def solve():\n    return 1\n';
        const revealCalls = [];
        const panel = createDiagnosticsPanel({
            getSource: () => source,
            revealLine: (line, column) => revealCalls.push([line, column]),
        });
        const root = panel.build({
            verdict: 'CE',
            diagnostics: [
                {
                    severity: 'error',
                    line: 2,
                    column: 4,
                    file: 'submission.py',
                    message: 'boom at C:\\Users\\Admin\\secret\\submission.py:2:4 and /tmp/canary/solution.py:3',
                },
                { severity: 'warning', line: 99, file: 'submission.py', message: 'unused variable' },
            ],
        });
        assert.match(root.className, /cn-diagnostics/);
        const items = findAll(root, (node) => node.className.split(/\s+/).includes('cn-diagnostics-item'));
        assert.equal(items.length, 2);

        const loc = findFirst(items[0], '.cn-diagnostics-loc');
        assert.equal(loc.textContent, '2:4');
        const rendered = allText(root);
        for (const canary of ['/tmp/', 'C:\\', 'Users', 'canary']) {
            assert.equal(rendered.includes(canary), false, `host path leaked: ${canary}`);
        }

        items[0].click();
        assert.deepEqual(revealCalls, [[2, 4]]);
        assert.equal(items[0].dataset.visited, 'true');
        // The out-of-range warning carries no proven line, so it is not jumpable.
        const secondDisabled = items[1].attributes.disabled === 'true' || items[1].disabled === true;
        assert.equal(secondDisabled, true);

        // Any later edit makes the captured diagnostics stale and unclickable.
        source = `${source}# edited\n`;
        const marked = panel.markStale();
        assert.ok(marked >= 1);
        assert.match(items[0].className, /cn-diagnostics-stale/);
        assert.equal(items[0].dataset.stale, 'true');
        assert.match(items[1].className, /cn-diagnostics-stale/);
    } finally {
        restore();
    }
});

test('a payload without compile evidence renders the truthful empty state; hasCompilePayload is strict', () => {
    const restore = installFakeDom();
    try {
        const panel = createDiagnosticsPanel({ getSource: () => '', revealLine: () => {} });
        assert.equal(hasCompilePayload(null), false);
        assert.equal(hasCompilePayload({ verdict: 'AC' }), false);
        assert.equal(hasCompilePayload({ verdict: 'ce' }), true);
        assert.equal(hasCompilePayload({ compileError: { message: 'syntax' } }), true);
        assert.equal(hasCompilePayload({ diagnostics: [{ line: 1, message: 'x' }] }), true);

        const root = panel.build({ verdict: 'AC', lifecycle: 'finished' });
        const empty = findFirst(root, '.cn-diagnostics-empty');
        assert.ok(empty);
        assert.equal(allText(empty).length > 0, true);
        assert.equal(
            findAll(root, (node) => node.className.split(/\s+/).includes('cn-diagnostics-item')).length,
            0,
        );
    } finally {
        restore();
    }
});

test('aggregate non-AC keeps chips neutral, offers a sequential rerun, and diffs only mismatching samples', async () => {
    const restore = installFakeDom();
    try {
        const samples = [
            { input: 'a', expected: '1\n' },
            { input: 'b', expected: '2\n' },
            { input: 'c', expected: '3\n' },
        ];
        const runCalls = [];
        const { panel, resultBody } = makeResultPanel(
            {
                recordId: 'r-wa',
                problemId: 8,
                purpose: 'run',
                runKind: 'samples',
                lifecycle: 'finished',
                verdict: 'WA',
                runtimeId: 'python3',
            },
            {
                samples,
                runSample: (index) => {
                    runCalls.push(index);
                    return index === 1 ? { actual: '9\n' } : { actual: `${index + 1}\n` };
                },
            },
        );
        panel.renderResult();

        const chips = sampleChipsOf(resultBody);
        assert.equal(chips.length, 3);
        assert.equal(chips.filter((chip) => chip.className.includes('is-fail')).length, 0);
        assert.ok(chips.filter((chip) => chip.className.includes('is-neutral')).length >= 1);
        assert.ok(chips.every((chip) => chip.attributes['data-state'] === 'neutral'));
        assert.match(allText(resultBody), /verdict/);
        assert.equal(diffsOf(resultBody).length, 0);

        const rerun = findFirst(resultBody, '.cn-sample-rerun');
        assert.ok(rerun, 'one-click per-sample check must exist for an aggregate verdict');
        await rerun.click();
        assert.deepEqual(runCalls, [0, 1, 2]);
        assert.deepEqual(
            chips.map((chip) => chip.attributes['data-state']),
            ['pass', 'fail', 'pass'],
        );

        const diffs = diffsOf(resultBody);
        assert.equal(diffs.length, 1, 'only the mismatching sample gets a diff');
        assert.equal(diffs[0].attributes['data-sample'], '2');
        assert.ok(findFirst(diffs[0], '.cn-diff'), 'diff view is mounted inside cn-sample-diff');
    } finally {
        restore();
    }
});

test('AC paints every chip pass and never shows a diff or rerun control', () => {
    const restore = installFakeDom();
    try {
        const samples = [
            { input: 'a', expected: '1\n' },
            { input: 'b', expected: '2\n' },
        ];
        const { panel, resultBody } = makeResultPanel(
            {
                recordId: 'r-ac',
                problemId: 8,
                purpose: 'run',
                runKind: 'samples',
                lifecycle: 'finished',
                verdict: 'AC',
                runtimeId: 'python3',
            },
            { samples },
        );
        panel.renderResult();
        const chips = sampleChipsOf(resultBody);
        assert.equal(chips.length, 2);
        assert.ok(chips.every((chip) => chip.className.includes('is-pass')));
        assert.equal(chips.filter((chip) => chip.className.includes('is-fail')).length, 0);
        assert.equal(diffsOf(resultBody).length, 0);
        assert.equal(findFirst(resultBody, '.cn-sample-rerun'), null);
    } finally {
        restore();
    }
});

test('a payload with per-sample results shows real chips and only failing-sample diffs', () => {
    const restore = installFakeDom();
    try {
        const samples = [
            { input: 'a', expected: '1\n' },
            { input: 'b', expected: '2\n' },
            { input: 'c', expected: '3\n' },
        ];
        const { panel, resultBody } = makeResultPanel(
            {
                recordId: 'r-per-sample',
                problemId: 8,
                purpose: 'run',
                runKind: 'samples',
                lifecycle: 'finished',
                verdict: 'WA',
                runtimeId: 'python3',
                perSampleResults: [{ state: 'pass' }, { state: 'fail', actual: '9\n' }, { state: 'pass' }],
            },
            { samples },
        );
        panel.renderResult();
        const chips = sampleChipsOf(resultBody);
        assert.deepEqual(
            chips.map((chip) => chip.attributes['data-state']),
            ['pass', 'fail', 'pass'],
        );
        const diffs = diffsOf(resultBody);
        assert.equal(diffs.length, 1);
        assert.equal(diffs[0].attributes['data-sample'], '2');
    } finally {
        restore();
    }
});

test('CE diagnostics are mounted in the result body through the injected panel', () => {
    const restore = installFakeDom();
    try {
        const source = 'def solve():\n    return 1\n';
        const revealCalls = [];
        const diagnosticsPanel = createDiagnosticsPanel({
            getSource: () => source,
            revealLine: (line, column) => revealCalls.push([line, column]),
        });
        const { panel, resultBody } = makeResultPanel(
            {
                recordId: 'r-ce',
                problemId: 8,
                purpose: 'submit',
                lifecycle: 'finished',
                verdict: 'CE',
                runtimeId: 'python3',
                diagnostics: [{ severity: 'error', line: 2, column: 3, file: 'submission.py', message: 'bad token' }],
            },
            { samples: [], diagnosticsPanel },
        );
        panel.renderResult();
        const root = findFirst(resultBody, '.cn-diagnostics');
        assert.ok(root);
        const items = findAll(root, (node) => node.className.split(/\s+/).includes('cn-diagnostics-item'));
        assert.equal(items.length, 1);
        items[0].click();
        assert.deepEqual(revealCalls, [[2, 3]]);
    } finally {
        restore();
    }
});

test('result-panel source no longer derives per-sample state from the overall verdict', () => {
    const source = readFileSync(RESULT_PANEL, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(source.includes("current.verdict === 'AC' ? 'pass' : 'fail'"), false);
    assert.ok(source.includes('cn-sample-rerun'));
    assert.ok(source.includes('cn-sample-diff'));
    assert.ok(source.includes('hasCompilePayload'));
    assert.equal(source.includes('innerHTML'), false);
    assert.ok(source.split('\n').length <= 600, 'result-panel.mjs stays under the 600 LOC ceiling');
});
