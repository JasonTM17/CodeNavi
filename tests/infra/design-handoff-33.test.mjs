/**
 * Phase 33 design handoff tests:
 * - pure lifecycle controller contracts (phases, separation, idempotent dispose,
 *   all 7 resource kinds, account switch hooks and epoch-guarded async work);
 * - pure CSS specificity calculator and group-split specificity parity;
 * - U16–U17 file map structural/integrity checks and live `buildFileMap` equality;
 * - live Chromium `runAudit()` deep-equal against committed canonical evidence JSON.
 *
 * Never reads planning folders or VCS metadata. Browser checks use virtual origin
 * routing inside the audit script (0 listening sockets on the machine).
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
    ACCOUNT_CHANGE_REASON,
    LifecyclePhaseError,
    RESOURCE_KINDS,
    ScreenLifecycleController,
    attachListeners,
    dispose,
    mount,
    render,
} from '../spec-models/domain/screen-lifecycle.mjs';
import {
    assertComponentManifest,
    buildFileMap,
    canonicalJsonStringify,
    compareCssGroupSpecificity,
    computeSpecificity,
    runAudit,
} from '../../infra/release/design-handoff-33-audit.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const readText = (rel) => readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function makeFakeEnv() {
    const calls = { timeoutsCleared: 0, intervalsCleared: 0, timeoutsSet: 0, intervalsSet: 0 };
    let nextHandle = 1;
    const timeouts = new Map();
    const intervals = new Map();
    class FakeAbortController {
        constructor() {
            this.signal = { aborted: false };
        }
        abort() {
            this.signal.aborted = true;
        }
    }
    class FakeObserver {
        constructor(callback) {
            this.callback = callback;
            this.disconnected = 0;
            this.observed = [];
        }
        observe(el) {
            this.observed.push(el);
        }
        disconnect() {
            this.disconnected += 1;
        }
    }
    return {
        env: {
            setTimeout(fn, ms) {
                const h = nextHandle++;
                timeouts.set(h, { fn, ms });
                calls.timeoutsSet += 1;
                return h;
            },
            clearTimeout(h) {
                timeouts.delete(h);
                calls.timeoutsCleared += 1;
            },
            setInterval(fn, ms) {
                const h = nextHandle++;
                intervals.set(h, { fn, ms });
                calls.intervalsSet += 1;
                return h;
            },
            clearInterval(h) {
                intervals.delete(h);
                calls.intervalsCleared += 1;
            },
            AbortController: FakeAbortController,
            ResizeObserver: FakeObserver,
            MutationObserver: FakeObserver,
        },
        calls,
        timeouts,
        intervals,
    };
}

function makeRootStub() {
    const children = [];
    return {
        children,
        replaced: 0,
        replaceChildren(...next) {
            this.replaced += 1;
            this.children.length = 0;
            this.children.push(...next);
        },
    };
}

test('lifecycle phases, separation rules and functional mount/render/attachListeners/dispose facades', () => {
    const root = makeRootStub();
    const c = new ScreenLifecycleController({ screenName: 'studio', accountId: 'account-A', root });
    assert.equal(c.phase, 'unmounted');
    assert.deepEqual(c.resourceCounts(), {
        total: 0,
        byKind: { route: 0, listener: 0, timer: 0, polling: 0, editor: 0, widget: 0, observer: 0 },
    });

    assert.throws(() => attachListeners(c, () => {}), (err) => {
        assert.ok(err instanceof LifecyclePhaseError);
        assert.equal(err.code, 'INVALID_LIFECYCLE_PHASE');
        return true;
    });
    assert.throws(() => render(c, () => {}), LifecyclePhaseError);

    mount(c, root);
    assert.equal(c.phase, 'mounted');
    assert.equal(c.resourceCounts().byKind.route, 1);

    let renderedWith = null;
    render(c, (el, api) => {
        renderedWith = { el, hasController: Boolean(api.controller) };
    });
    assert.equal(c.phase, 'rendered');
    assert.equal(renderedWith.el, root);
    assert.equal(renderedWith.hasController, true);

    let setupCalled = 0;
    attachListeners(c, () => {
        setupCalled += 1;
    });
    assert.equal(setupCalled, 1);

    const firstDispose = dispose(c, 'route-leave');
    assert.equal(firstDispose.disposed, true);
    assert.equal(firstDispose.alreadyDisposed, false);
    assert.equal(firstDispose.resourceCounts.total, 0);
    assert.equal(c.phase, 'disposed');
    assert.throws(() => attachListeners(c, () => {}), LifecyclePhaseError);
    assert.throws(() => mount(c), LifecyclePhaseError, 'disposed controller instance cannot be remounted');

    const secondDispose = dispose(c, 'route-leave');
    assert.equal(secondDispose.alreadyDisposed, true);

    const fresh = new ScreenLifecycleController({ screenName: 'studio', accountId: 'account-A' });
    assert.equal(fresh.phase, 'unmounted');
    fresh.mount(makeRootStub());
    fresh.render(() => {});
    assert.equal(fresh.phase, 'rendered');
    fresh.dispose();
    assert.equal(fresh.phase, 'disposed');
});

test('dispose cleans all 7 resource kinds exactly once and records ownership metadata', () => {
    const fake = makeFakeEnv();
    const root = makeRootStub();
    const target = new EventTarget();
    const originalRemove = target.removeEventListener.bind(target);
    let removeCalls = 0;
    target.removeEventListener = (...args) => {
        removeCalls += 1;
        return originalRemove(...args);
    };
    const observers = [];
    class CountingResizeObserver {
        constructor() {
            this.disconnected = 0;
            observers.push(this);
        }
        disconnect() {
            this.disconnected += 1;
        }
    }
    const env = { ...fake.env, ResizeObserver: CountingResizeObserver };

    let editorDisposed = 0;
    let widgetDisposed = 0;
    const c = new ScreenLifecycleController({ screenName: 'game', accountId: 'acc-1', root, env });
    c.mount();
    c.render((el) => {
        el.children.push('widget-dom');
    });
    c.attachListeners((api) => {
        api.on(target, 'custom-event', () => {});
        api.timer(() => {}, 5000);
        api.polling({ intervalMs: 500, task: async () => 'ok' });
        api.observer('ResizeObserver', () => {});
        api.editor({ dispose: () => { editorDisposed += 1; } });
        api.widget({ dispose: () => { widgetDisposed += 1; } });
    });

    const expectedByKind = { route: 1, listener: 1, timer: 1, polling: 1, editor: 1, widget: 1, observer: 1 };
    assert.deepEqual(c.resourceCounts().byKind, expectedByKind);
    assert.deepEqual(RESOURCE_KINDS, ['route', 'listener', 'timer', 'polling', 'editor', 'widget', 'observer']);
    for (const record of c.resourceRecords()) {
        assert.equal(record.ownerScreen, 'game');
        assert.equal(record.ownerAccountId, 'acc-1');
    }

    const result = c.dispose('route-leave');
    assert.equal(result.errors.length, 0);
    assert.equal(c.resourceCounts().total, 0);
    assert.equal(removeCalls, 1, 'target listener removed via removeEventListener');
    assert.equal(fake.calls.timeoutsCleared, 1);
    assert.equal(fake.calls.intervalsCleared, 1);
    assert.equal(observers.length, 1);
    assert.equal(observers[0].disconnected, 1);
    assert.equal(editorDisposed, 1);
    assert.equal(widgetDisposed, 1);
    assert.equal(root.children.length, 0, 'mount root cleared by route disposer');

    c.dispose('route-leave');
    assert.equal(removeCalls, 1, 'idempotent dispose never removes/calls twice');
    assert.equal(editorDisposed, 1);
    assert.equal(widgetDisposed, 1);
});

test('switchAccount runs accountSwitched hook, aborts A in-flight signal and blocks late A commit', async () => {
    const fake = makeFakeEnv();
    const target = new EventTarget();
    const hookEvents = [];
    const root = makeRootStub();
    const c = new ScreenLifecycleController({
        screenName: 'catalog',
        accountId: 'account-A',
        root,
        env: fake.env,
        onAccountSwitched: (event) => hookEvents.push(event),
    });
    c.mount();
    c.render(() => {});

    let resolveLateA;
    const slowA = new Promise((res) => {
        resolveLateA = res;
    });
    let aSignal = null;
    const state = { value: 'initial' };
    const aWork = c.runAsync(
        (signal) => {
            aSignal = signal;
            return slowA;
        },
        (value) => {
            state.value = value;
        },
    );

    const beforeEpoch = c.epoch;
    const switchSummary = c.switchAccount('account-B');
    assert.equal(switchSummary.errors.length, 0);
    assert.equal(switchSummary.resourceCounts.total, 0);
    assert.equal(hookEvents.length, 1);
    assert.equal(hookEvents[0].reason, ACCOUNT_CHANGE_REASON);
    assert.equal(hookEvents[0].previousAccountId, 'account-A');
    assert.equal(hookEvents[0].nextAccountId, 'account-B');
    assert.equal(switchSummary.epoch, beforeEpoch + 1);
    assert.equal(c.phase, 'mounted');
    assert.equal(c.accountId, 'account-B');
    assert.equal(aSignal.aborted, true, 'in-flight account A signal aborted on switch');

    c.render(() => {});
    c.attachListeners(() => {});
    const bResult = await c.runAsync(async () => 'B-value', (value) => {
        state.value = value;
    });
    assert.equal(bResult.committed, true);
    assert.equal(state.value, 'B-value');

    resolveLateA('A-late-value');
    const aResult = await aWork;
    assert.deepEqual(aResult, { committed: false, reason: 'stale-epoch' });
    assert.equal(state.value, 'B-value', 'late account A result never overwrites account B state');
    assert.equal(c.metrics.staleResultsIgnored, 1);
    c.dispose();
});

test('pure CSS specificity tuples match CSS Selectors Level 3/4 semantics', () => {
    assert.deepEqual(computeSpecificity('#id .a > button:hover'), [1, 2, 1]);
    assert.deepEqual(computeSpecificity(':where(#a .b) .c'), [0, 1, 0]);
    assert.deepEqual(computeSpecificity(':is(#a, .b) span'), [1, 0, 1]);
    assert.deepEqual(computeSpecificity(':not(.x, #y)'), [1, 0, 0]);
    assert.deepEqual(computeSpecificity('ul > li::before'), [0, 0, 3]);
    assert.deepEqual(computeSpecificity('input[data-kind="a"]:not([data-off])'), [0, 2, 1]);
    assert.deepEqual(computeSpecificity('*'), [0, 0, 0]);

    const comparison = compareCssGroupSpecificity();
    assert.equal(comparison.allSpecificitiesEqual, true);
    assert.equal(comparison.verbatimRuleOrderAndBodyPreserved, true);
    assert.equal(comparison.specificityMismatches, 0);
    assert.equal(comparison.selectorCount, comparison.rows.length);
});

test('U16–U17 file map matches live clean-source build and maps existing files, imports, exports and tests', () => {
    const mapRaw = readText('infra/release/u16-u17-file-map-v1.json');
    const mapJson = JSON.parse(mapRaw);
    assert.equal(canonicalJsonStringify(mapJson), mapRaw, 'file map is canonical sorted-key LF JSON');

    const liveMap = buildFileMap({ root: ROOT });
    assert.deepStrictEqual(mapJson, liveMap);

    assert.equal(mapJson.schemaVersion, 1);
    assert.equal(mapJson.groups.length, 7);
    assert.equal(mapJson.summary.uniqueTrackedFileCount, 49);
    assert.equal(mapJson.summary.allMappedFilesExist, true);
    assert.equal(mapJson.summary.allRegressionTestsExist, true);
    assert.equal(mapJson.summary.filesWithEmptyExportsAndSelectors.length, 5, 'only main entry + 4 @import-only CSS facades have no direct export/selector');

    const fileByPath = new Map(mapJson.files.map((f) => [f.path, f]));
    for (const f of mapJson.files) {
        assert.ok(existsSync(join(ROOT, f.path)), `mapped file exists: ${f.path}`);
        assert.ok(f.groups.length > 0);
        for (const gid of f.groups) {
            const group = mapJson.groups.find((g) => g.id === gid);
            assert.ok(group && group.filePaths.includes(f.path), `group ${gid} back-reference matches`);
        }
        assert.ok(Array.isArray(f.publicExports));
        assert.ok(Array.isArray(f.imports));
        assert.ok(Array.isArray(f.internalDependencies));
        assert.ok(Array.isArray(f.importedBy));
        assert.ok(f.regressionTests.length > 0, `regression tests mapped for ${f.path}`);
        for (const t of f.regressionTests) assert.ok(existsSync(join(ROOT, t)), `regression test exists: ${t}`);
        for (const imp of f.imports) {
            assert.equal(typeof imp.specifier, 'string');
            assert.ok(imp.specifier.length > 0);
        }
    }

    const lcsEntry = mapJson.files.find((f) => f.path.endsWith('/domain/lcs.mjs'));
    assert.deepEqual(lcsEntry.publicExports, ['LCS_MAX_CELLS', 'LCS_TOO_LARGE', 'computeLcsOps']);
    const graphEntry = mapJson.files.find((f) => f.path.endsWith('/graph-traversal.mjs'));
    assert.deepEqual(graphEntry.publicExports, ['traverseReachableFromStarts']);
    const tokensCss = mapJson.files.find((f) => f.path.endsWith('/styles/tokens.css'));
    assert.equal(tokensCss.imports.length, 4);
    assert.ok(tokensCss.imports.every((i) => i.kind === 'css-import' && i.resolvedPath));

    for (const g of mapJson.groups) {
        assert.ok(g.publicApiNames.length > 0 || g.id === 'u16-e-css-build');
        assert.ok(g.rollbackSteps.length >= 2, `concrete rollback steps for ${g.id}`);
        assert.ok(g.regressionTests.length > 0);
        for (const pm of g.proposedModules) {
            assert.ok(
                pm.status === 'proposed-not-in-head' || pm.status === 'implemented-in-head',
                `unexpected status for ${pm.path}: ${pm.status}`,
            );
            assert.equal(pm.existsInRoot, pm.status === 'implemented-in-head', `${pm.path} existence must match status`);
            assert.ok(pm.responsibility.length > 0);
        }
    }

    const expectedPathSuffixes = [
        'features/workspace/workspace-view.mjs',
        'features/game/level-view.mjs',
        'components/system-design/workbench.mjs',
        'components/system-design/canvas.mjs',
        'catalog/catalog-view.mjs',
        'authoring/author-view.mjs',
        'contest-view.mjs',
        'leaderboard-view.mjs',
        'domain/sysdesign/rag.mjs',
        'domain/sysdesign/preflight.mjs',
        'domain/compile-diagnostics.mjs',
    ];
    for (const suffix of expectedPathSuffixes) {
        assert.ok([...fileByPath.keys()].some((p) => p.endsWith(suffix)), `file map covers ${suffix}`);
    }
});

test('component manifest has non-empty token, states, test and usage documented in the guide', () => {
    const check = assertComponentManifest();
    assert.equal(check.valid, true);
    assert.equal(check.componentCount, 8);
    const doc = readText('docs/design-handoff-33.md');
    const manifest = JSON.parse(readText('infra/release/design-handoff-33-evidence-v1.json')).componentManifest;
    for (const item of manifest) {
        assert.ok(doc.includes(item.name), `doc documents component ${item.name}`);
        for (const state of item.states) assert.ok(doc.includes(state), `doc documents state ${state} of ${item.name}`);
    }
});

test('canonical evidence JSON matches live runAudit() deepStrictEqual (real Chromium + CDP measurements)', { timeout: 90000 }, async () => {
    const evRaw = readText('infra/release/design-handoff-33-evidence-v1.json');
    const saved = JSON.parse(evRaw);
    assert.equal(canonicalJsonStringify(saved), evRaw, 'evidence is canonical LF JSON');

    const live = await runAudit({ root: ROOT });
    assert.equal(typeof live.browser.version, 'string');
    assert.match(live.browser.version, /^\d+(\.\d+){1,3}$/, 'live Chromium version must be a valid non-empty version string');
    // Host Chromium patch version differs across OS runners (Linux GHA vs Windows);
    // compare every behavioral and measurement field strictly via deepStrictEqual.
    const stripHostBrowserVersion = (doc) => {
        const clone = structuredClone(doc);
        clone.browser.version = '<host-chromium-version>';
        return clone;
    };
    assert.deepStrictEqual(stripHostBrowserVersion(live), stripHostBrowserVersion(saved));

    assert.equal(live.checksPassed, true);
    const nav = live.browser.navigationCycles;
    assert.equal(nav.cycles, 50);
    assert.equal(Object.values(nav.cyclesPerScreen).reduce((a, b) => a + b, 0), 50);
    for (const count of Object.values(nav.cyclesPerScreen)) assert.equal(count, 10);
    assert.deepEqual(nav.minWhileMountedDeltaOverBaseline, { window: 1, document: 1, mountRoot: 1 });
    assert.deepEqual(nav.maxWhileMountedDeltaOverBaseline, { window: 1, document: 1, mountRoot: 1 });
    assert.deepEqual(nav.netListenerGrowthAfter50Navigations, { window: 0, document: 0, mountRoot: 0 });
    assert.equal(nav.maxPostDisposeListenerDeltaAbsolute, 0);
    assert.equal(nav.timersAndObserversAfterFinalDispose.activeTimeouts, 0);
    assert.equal(nav.timersAndObserversAfterFinalDispose.activeIntervals, 0);
    assert.equal(nav.timersAndObserversAfterFinalDispose.liveResizeObserversDelta, 0);
    assert.equal(nav.timersAndObserversAfterFinalDispose.resizeObserversCreatedIn50Mounts, 50);

    const poll = live.browser.pollingVerification;
    assert.equal(poll.pollRequestsWhileMountedPositive, true);
    assert.equal(poll.pollDeltaInPostDisposeFlatWindow, 0);
    assert.equal(poll.pollAppliedDeltaInPostDisposeFlatWindow, 0);
    assert.equal(poll.pollDeltaAfterWaitingOver2xIntervalAfter50thDispose, 0);

    const acc = live.browser.accountSwitch;
    assert.equal(acc.aAbortSignalAborted, true);
    assert.equal(acc.aLateCommitted, false);
    assert.equal(acc.aLateReason, 'stale-epoch');
    assert.equal(acc.bannerAfterLateA, 'B-payload');
    assert.equal(acc.staleResultsIgnoredDelta, 1);
    assert.equal(acc.cdpDeltaWhileBMountedOverBaseline.window, 1);
    assert.equal(acc.postDisposeCdpDeltaOverBaseline.window, 0);

    const kb = live.browser.keyboardAndRun;
    assert.deepEqual(kb.perPressKeyHandlerDeltas, [1, 1, 1, 1, 1, 1]);
    assert.equal(kb.counterDomTextAfterSixPresses, '6');
    assert.equal(kb.simulatedRunRequestsDelta, 1);
    assert.equal(kb.runHandlerInvocations, 1);

    assert.equal(live.browser.cssComparison.computedStylesEqual, true);
    assert.equal(live.browser.cssComparison.allSpecificitiesEqual, true);
    assert.equal(live.boundaries.imageComparisonSameDataStateFontViewport.startsWith('NOT_RUN'), true);
});
