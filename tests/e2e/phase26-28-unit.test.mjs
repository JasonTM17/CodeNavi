/**
 * Pure Node unit coverage for Wave 2 Phase 26 & Phase 28 web fixes.
 * Launches no browser and touches no network/database.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    SHAREABLE_CATALOG_KEYS,
    SHAREABLE_GAME_KEYS,
    SHAREABLE_KEYS_BY_ROUTE,
    projectShareableQuery,
} from '../../apps/web/src/domain/navigation/route-state.mjs';
import { tooltip } from '../../apps/web/src/core/ui/overlay.mjs';
import { buildComponentContracts } from '../spec-models/domain/ui-tokens/token-contracts.mjs';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

function createFakeElement(tagName, ownerDocument) {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
        tagName: tagName.toUpperCase(),
        ownerDocument,
        className: '',
        id: '',
        hidden: false,
        textContent: '',
        dataset: {},
        style: {},
        parentNode: null,
        offsetWidth: 160,
        offsetHeight: 36,
        append(...nodes) {
            for (const n of nodes) {
                n.parentNode = el;
                children.push(n);
            }
        },
        remove() {
            if (!el.parentNode) return;
            const list = el.parentNode._children;
            if (list) {
                const idx = list.indexOf(el);
                if (idx >= 0) list.splice(idx, 1);
            }
            el.parentNode = null;
        },
        getAttribute(name) {
            return attrs.has(name) ? attrs.get(name) : null;
        },
        setAttribute(name, value) {
            attrs.set(name, String(value));
        },
        removeAttribute(name) {
            attrs.delete(name);
        },
        addEventListener(type, fn, opts) {
            const list = listeners.get(type) || [];
            const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
            list.push({ fn, capture });
            listeners.set(type, list);
        },
        removeEventListener(type, fn, opts) {
            const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
            const list = (listeners.get(type) || []).filter((entry) => !(entry.fn === fn && entry.capture === capture));
            listeners.set(type, list);
        },
        dispatch(type, event = {}) {
            for (const entry of [...(listeners.get(type) || [])]) {
                entry.fn(event);
            }
        },
        listenerCount(type) {
            return (listeners.get(type) || []).length;
        },
        getBoundingClientRect() {
            return el._rect || { left: 100, top: 120, right: 200, bottom: 152, width: 100, height: 32 };
        },
        _children: children,
    };
    return el;
}

function createFakeDocument(viewport = { width: 390, height: 844 }) {
    const docListeners = new Map();
    const doc = {
        defaultView: { innerWidth: viewport.width, innerHeight: viewport.height },
        activeElement: null,
        body: null,
        createElement(tag) {
            return createFakeElement(tag, doc);
        },
        querySelector() {
            return null;
        },
        addEventListener(type, fn, opts) {
            const list = docListeners.get(type) || [];
            list.push({ fn, capture: Boolean(opts) });
            docListeners.set(type, list);
        },
        removeEventListener(type, fn, opts) {
            const capture = Boolean(opts);
            const list = (docListeners.get(type) || []).filter((entry) => !(entry.fn === fn && entry.capture === capture));
            docListeners.set(type, list);
        },
        dispatchKey(key) {
            let stopped = false;
            let prevented = false;
            const event = {
                key,
                preventDefault() { prevented = true; },
                stopPropagation() { stopped = true; },
            };
            for (const entry of [...(docListeners.get('keydown') || [])]) {
                entry.fn(event);
            }
            return { stopped, prevented };
        },
        listenerCount(type) {
            return (docListeners.get(type) || []).length;
        },
    };
    doc.body = createFakeElement('body', doc);
    return doc;
}

test('Phase 26: route-state exposes per-route shareable keys and strips junk/duplicates on /game', () => {
    assert.deepEqual([...SHAREABLE_GAME_KEYS], ['pillar', 'q']);
    assert.equal(SHAREABLE_KEYS_BY_ROUTE['/'], SHAREABLE_CATALOG_KEYS);
    assert.equal(SHAREABLE_KEYS_BY_ROUTE['/game'], SHAREABLE_GAME_KEYS);

    const projected = projectShareableQuery('?pillar=sql&q=join&junk=1&token=abc&pillar=algorithm&q=dup', SHAREABLE_GAME_KEYS);
    assert.equal(projected.search, '?pillar=sql&q=join');
    assert.deepEqual([...projected.droppedKeys], ['junk', 'token']);
    assert.deepEqual([...projected.keys], ['pillar', 'q']);

    const gameViewSrc = read('apps/web/src/features/game/game-view.mjs');
    assert.match(gameViewSrc, /projectShareableQuery\(/);
    assert.match(gameViewSrc, /SHAREABLE_GAME_KEYS/);
    assert.match(gameViewSrc, /history\.pushState\(null, '', next\)/);
    assert.match(gameViewSrc, /window\.addEventListener\('popstate', onPopState\)/);
    assert.match(gameViewSrc, /window\.removeEventListener\('popstate', onPopState\)/);
});

test('Phase 28: tooltip() handles hover, gap-crossing grace delay, focus, Escape dismiss, aria-describedby and dispose()', async () => {
    const doc = createFakeDocument();
    const host = createFakeElement('div', doc);
    doc.body.append(host);
    const trigger = createFakeElement('button', doc);
    trigger.setAttribute('aria-describedby', 'existing-hint');
    host.append(trigger);

    const handle = tooltip(trigger, 'Helpful tip', { placement: 'top', id: 'tip-1', portal: host, closeDelay: 35 });
    assert.equal(handle.tip.getAttribute('role'), 'tooltip');
    assert.equal(handle.tip.textContent, 'Helpful tip');
    assert.equal(handle.tip.hidden, true);
    assert.equal(trigger.getAttribute('aria-describedby'), 'existing-hint tip-1');
    assert.equal(doc.listenerCount('keydown'), 0, 'no document keydown listener while closed');

    // Hover open -> cross gap (relatedTarget=null) -> enter tip within grace window stays open (WCAG 1.4.13).
    trigger.dispatch('pointerenter');
    assert.equal(handle.isOpen(), true);
    assert.equal(handle.tip.hidden, false);
    assert.equal(doc.listenerCount('keydown'), 1);

    trigger.dispatch('pointerleave', { relatedTarget: null });
    assert.equal(handle.isOpen(), true, 'grace timer keeps tooltip open while crossing trigger-to-bubble gap');
    await new Promise((r) => setTimeout(r, 12));
    handle.tip.dispatch('pointerenter');
    await new Promise((r) => setTimeout(r, 45));
    assert.equal(handle.isOpen(), true, 'entering tooltip cancels close timer');

    // Leaving tip without entering trigger closes after grace delay.
    handle.tip.dispatch('pointerleave', { relatedTarget: null });
    assert.equal(handle.isOpen(), true);
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(handle.isOpen(), false);
    assert.equal(doc.listenerCount('keydown'), 0);

    // Blur while pointer hovers trigger keeps tooltip open.
    doc.activeElement = trigger;
    trigger.dispatch('pointerenter');
    trigger.dispatch('focus');
    doc.activeElement = null;
    trigger.dispatch('blur');
    assert.equal(handle.isOpen(), true, 'blur does not hide while pointer hovers trigger');

    // Escape dismisses immediately even while hovered.
    const esc = doc.dispatchKey('Escape');
    assert.equal(esc.stopped, true);
    assert.equal(handle.isOpen(), false);
    assert.equal(handle.tip.hidden, true);
    assert.equal(doc.listenerCount('keydown'), 0);

    // Second Escape while closed does nothing.
    const escClosed = doc.dispatchKey('Escape');
    assert.equal(escClosed.stopped, false);

    // Dispose removes tip node, listeners, and only our id from aria-describedby.
    handle.dispose();
    assert.equal(trigger.getAttribute('aria-describedby'), 'existing-hint');
    assert.equal(host._children.includes(handle.tip), false);
    assert.equal(trigger.listenerCount('focus'), 0);
    assert.equal(trigger.listenerCount('pointerenter'), 0);
});

test('Phase 28: z-index primitive tokens are strictly ascending and replace raw collisions', () => {
    const primitives = read('apps/web/src/styles/design-system/tokens/primitives.css');
    const names = ['--z-sticky', '--z-dropdown', '--z-drawer', '--z-modal', '--z-toast', '--z-tooltip', '--z-tour'];
    const values = names.map((name) => {
        const m = new RegExp(`${name}:\\s*(\\d+)\\s*;`).exec(primitives);
        assert.ok(m, `missing token ${name} in primitives.css`);
        return Number(m[1]);
    });
    assert.ok(values[0] > 0, '--z-sticky is above base 0');
    for (let i = 1; i < values.length; i += 1) {
        assert.ok(values[i] > values[i - 1], `${names[i]} (${values[i]}) must exceed ${names[i - 1]} (${values[i - 1]})`);
    }

    const overlays = read('apps/web/src/styles/design-system/components/shell-auth.css');
    assert.match(overlays, /\.cn-overlay\s*\{[^}]*z-index:\s*var\(--z-modal\);/s);
    assert.match(overlays, /\.cn-drawer-overlay(?:\s*,\s*[^{}]+)?\s*\{[^}]*z-index:\s*var\(--z-drawer\);/s);
    assert.match(overlays, /\.cn-tooltip\s*\{[^}]*z-index:\s*var\(--z-tooltip\);/s);

    const onboarding = read('apps/web/src/styles/design-system/components/shell-auth.css');
    assert.match(onboarding, /\.cn-tour-card\s*\{[^}]*z-index:\s*var\(--z-tour\);/s);

    const shell = read('apps/web/src/styles/design-system/components/shell-auth.css');
    assert.match(shell, /\.cn-route-progress\s*\{[^}]*z-index:\s*var\(--z-toast\);/s);
    assert.doesNotMatch(shell, /z-index:\s*90;/);

    const feedback = read('apps/web/src/styles/design-system/components/shell-auth.css');
    assert.match(feedback, /\.cn-toasts\s*\{[^}]*z-index:\s*var\(--z-toast\);/s);

    const contests = read('apps/web/src/styles/design-system/features/contests-leaderboard.css');
    assert.match(contests, /\.cn-overlay\.cn-modal-backdrop\s*\{[^}]*z-index:\s*var\(--z-modal\);/s);

    const mobileStudio = read('apps/web/src/styles/design-system/features/game.css');
    assert.match(mobileStudio, /\.cn-phone-sheet-overlay\s*\{[^}]*z-index:\s*var\(--z-drawer\);/s);
    assert.match(mobileStudio, /\.cn-phone-sheet-backdrop\s*\{[^}]*z-index:\s*var\(--z-sticky\);/s);
    assert.match(mobileStudio, /\.cn-phone-sheet\s*\{[^}]*z-index:\s*var\(--z-drawer\);/s);

    const tourSrc = read('apps/web/src/core/interactions/tour.mjs');
    assert.match(tourSrc, /if\s*\(anyModalOpen\(\)\)\s*\{\s*hide\(\);\s*return;\s*\}/s);
});

test('Phase 28: computeTourPlacement avoids topbar, filter bar, and Run/Submit dock at 390px', async () => {
    const hadLocation = Object.hasOwn(globalThis, 'location');
    const prevLocation = globalThis.location;
    if (!hadLocation) {
        globalThis.location = { pathname: '/codenavi', search: '', hash: '', href: 'http://127.0.0.1/codenavi' };
    }
    let computeTourPlacement;
    try {
        ({ computeTourPlacement } = await import('../../apps/web/src/core/interactions/tour.mjs'));
    } finally {
        if (!hadLocation) delete globalThis.location;
        else globalThis.location = prevLocation;
    }

    const viewport = { width: 390, height: 844 };
    const cardSize = { width: 332, height: 140 };
    const topbar = { left: 0, top: 0, right: 390, bottom: 56 };
    const filterBar = { left: 0, top: 56, right: 390, bottom: 132 };
    const runDock = { left: 0, top: 760, right: 390, bottom: 844 };

    // Anchor right under filter bar -> card must stay below filterBar and above runDock.
    const topAnchor = { left: 16, top: 140, right: 374, bottom: 184, width: 358, height: 44 };
    const p1 = computeTourPlacement(topAnchor, cardSize, viewport, [topbar, filterBar, runDock]);
    assert.ok(p1.top >= filterBar.bottom + 10, `top ${p1.top} must clear filter bar bottom ${filterBar.bottom}`);
    assert.ok(p1.top + cardSize.height <= runDock.top - 10, `card bottom must clear Run/Submit dock top ${runDock.top}`);
    assert.ok(p1.top >= topAnchor.bottom + 4 || p1.top + cardSize.height <= topAnchor.top - 4, 'card must not cover anchor');

    // Anchor inside Run/Submit dock at bottom -> card must sit above dock, never covering it.
    const runAnchor = { left: 20, top: 774, right: 170, bottom: 818, width: 150, height: 44 };
    const p2 = computeTourPlacement(runAnchor, cardSize, viewport, [topbar, runDock]);
    assert.ok(p2.top >= topbar.bottom + 10, `top ${p2.top} must clear topbar ${topbar.bottom}`);
    assert.ok(p2.top + cardSize.height <= runDock.top - 10, `card bottom ${p2.top + cardSize.height} must clear dock ${runDock.top}`);
});

test('Phase 28: token-contracts buildComponentContracts parses updated sample-gallery tooltip cleanly', () => {
    const sampleGallerySource = read('apps/web/src/features/design-system/sample-gallery.mjs');
    const contracts = buildComponentContracts({ sampleGallerySource });
    const tip = contracts.components.find((c) => c.id === 'tooltip');
    assert.ok(tip, 'tooltip contract exists');
    assert.equal(tip.componentStatus, 'implemented');
    assert.deepEqual(tip.states.map((s) => s.state), ['hover', 'focus']);
});
