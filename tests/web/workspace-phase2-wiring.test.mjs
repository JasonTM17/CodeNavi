/**
 * Phase 2 controller-lane wiring (BUG-UI-06 / BUG-UI-16).
 *
 * Pure orchestration, no DOM: the per-sample rerun loop, the IDE-bar mount
 * (shell class + topbar insertion + teardown), and the `window.__codenavi.workspace`
 * bridge. The browser-visible DOM contracts (`#cn-run-submit-hint`,
 * `[data-action=run|submit|cancel]`) are pinned statically here and verified
 * live by `tests/e2e/suites/ide.mjs`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const SRC = join(resolve(import.meta.dirname, '../..'), 'apps/web/src');
const read = (rel) => readFileSync(join(SRC, rel), 'utf8');

const { createSampleRerun } = await import('../../apps/web/src/features/workspace/sample-rerun.mjs');
const { mountIdeBar, bindIdeShellClass } = await import(
    '../../apps/web/src/features/workspace/workspace-shell-class.mjs'
);
const { publishWorkspaceActions } = await import(
    '../../apps/web/src/features/workspace/workspace-debug-bridge.mjs'
);

function terminal(id, extra = {}) {
    // `finished` is one of the real TERMINAL_LIFECYCLES in core/state/state.mjs.
    return { recordId: id, lifecycle: 'finished', executionStatus: 'completed', verdict: 'WA', runOutput: `out-${id}`, ...extra };
}

test('runSample waits for a NEW terminal record, never the one from before the run', async () => {
    const stale = terminal('rec-1', { runOutput: 'stale-output' });
    let current = stale;
    let loads = 0;
    const submitted = [];
    const rerun = createSampleRerun({
        count: 2,
        loadSample: () => { loads += 1; },
        submit: async () => { submitted.push(loads); },
        getCurrent: () => current,
        live: () => true,
        intervalMs: 1,
        timeoutMs: 50,
    });
    const first = rerun.runSample(0);
    // The judge answers only on the third poll, and the record must be new.
    setTimeout(() => { current = terminal('rec-2', { verdict: 'AC', runOutput: 'actual-2' }); }, 3);
    const result = await first;
    assert.equal(result.actual, 'actual-2', 'returns the fresh record, not the stale terminal one');
    assert.equal(result.verdict, 'AC');
    assert.equal(result.recordId, 'rec-2');
    assert.equal(loads, 1);
    assert.deepEqual(submitted, [1], 'sample 0 was loaded before the run was submitted');
});

test('runSample runs samples sequentially and refuses a concurrent rerun', async () => {
    const order = [];
    let current = null;
    let tick = 0;
    const rerun = createSampleRerun({
        count: 2,
        loadSample: (index) => order.push(`load:${index}`),
        submit: async () => {
            const mine = `rec-${(tick += 1)}`;
            setTimeout(() => { current = terminal(mine); }, 2);
        },
        getCurrent: () => current,
        live: () => true,
        intervalMs: 1,
        timeoutMs: 50,
    });
    const first = rerun.runSample(0);
    const refused = await rerun.runSample(1);
    assert.equal(refused, null, 'a second sample cannot start while one run is in flight');
    const one = await first;
    assert.equal(one.recordId, 'rec-1');
    const two = await rerun.runSample(1);
    assert.equal(two.recordId, 'rec-2');
    assert.deepEqual(order, ['load:0', 'load:1'], 'one load per sequential sample');
});

test('runSample refuses out-of-range indexes and a dead view', async () => {
    let current = null;
    const rerun = createSampleRerun({
        count: 1,
        loadSample: () => {},
        submit: async () => {},
        getCurrent: () => current,
        live: () => true,
        intervalMs: 1,
        timeoutMs: 5,
    });
    assert.equal(await rerun.runSample(1), null);
    assert.equal(await rerun.runSample(-1), null);
    assert.equal(await rerun.runSample('x'), null);
    const dead = createSampleRerun({ count: 1, loadSample: () => {}, submit: async () => {}, getCurrent: () => current, live: () => false });
    assert.equal(await dead.runSample(0), null);
});

test('runSample gives up with null when the judge never answers', async () => {
    let current = null;
    const rerun = createSampleRerun({
        count: 1,
        loadSample: () => {},
        submit: async () => {},
        getCurrent: () => current,
        live: () => true,
        wait: async () => {},
        intervalMs: 10,
        timeoutMs: 30,
    });
    assert.equal(await rerun.runSample(0), null);
});

test('mountIdeBar stamps the shell class, moves the bar into the topbar, and undoes both', () => {
    const topbar = {
        children: [],
        removed: [],
        append(node) { node.parentNode = this; this.children.push(node); },
        removeChild(node) { this.children = this.children.filter((child) => child !== node); this.removed.push(node); node.parentNode = null; },
    };
    const app = { classList: { has: new Set(), contains(name) { return this.has.has(name); }, add(name) { this.has.add(name); }, remove(name) { this.has.delete(name); } } };
    const bar = { parentNode: null };
    const mounted = mountIdeBar({ app, bar, topbar });
    assert.equal(mounted.mounted, true);
    assert.equal(mounted.topbar, topbar);
    assert.equal(app.classList.contains('cn-ide-shell'), true);
    assert.deepEqual(topbar.children, [bar]);
    mounted.dispose();
    mounted.dispose();
    assert.deepEqual(topbar.children, []);
    assert.equal(app.classList.contains('cn-ide-shell'), false);
    assert.equal(mounted.topbar, topbar, 'dispose keeps the recorded host for diagnostics');
});

test('mountIdeBar keeps a pre-existing shell class and reports an unmounted bar without a topbar', () => {
    const app = { classList: { has: new Set(['cn-ide-shell']), contains(name) { return this.has.has(name); }, add(name) { this.has.add(name); }, remove(name) { this.has.delete(name); } } };
    const bar = { parent: null };
    const mounted = mountIdeBar({ app, bar, topbar: null, document: undefined });
    assert.equal(mounted.mounted, false, 'no topbar means the caller keeps the bar inside #cn-main');
    const previous = bindIdeShellClass({ app });
    previous.dispose();
    assert.equal(app.classList.contains('cn-ide-shell'), true, 'a class that was already there survives teardown');
});

test('publishWorkspaceActions publishes once and only clears its own object', () => {
    const win = {};
    const mine = { run: () => {} };
    const clear = publishWorkspaceActions(win, mine);
    assert.equal(win.__codenavi.workspace, mine);
    const other = { run: () => {} };
    win.__codenavi = { ...win.__codenavi, workspace: other };
    clear();
    assert.equal(win.__codenavi.workspace, other, 'a later view keeps its own bridge');
    clear();
    assert.equal(win.__codenavi.workspace, other);
});

test('run controls keep every pinned id, aria wiring and action contract', () => {
    const source = read('features/workspace/workspace-run-controls.mjs');
    for (const id of ['cn-result-heading', 'cn-run-submit-hint', 'cn-result-status', 'cn-console-result']) {
        assert.ok(source.includes(`'${id}'`) || source.includes(`"${id}"`), `${id} is still created`);
    }
    assert.match(source, /role: 'status'/, 'result status stays a live region');
    assert.match(source, /aria-live': 'polite'/);
    assert.match(source, /run\.dataset\.action = 'run'/);
    assert.match(source, /submitButton\.dataset\.action = 'submit'/);
    assert.match(source, /cancel\.dataset\.action = 'cancel'/);
    assert.match(source, /run\.setAttribute\('aria-describedby', 'cn-run-submit-hint'\)/);
    assert.match(source, /submitButton\.setAttribute\('aria-describedby', 'cn-run-submit-hint'\)/);

    const view = read('features/workspace/workspace-view.mjs');
    assert.ok(!view.includes("id: 'cn-run-submit-hint'"), 'the view no longer declares the hint inline');
    assert.ok(!view.includes('window.__codenavi = {'), 'the bridge is delegated to its module');
});
