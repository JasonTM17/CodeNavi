/**
 * U7.2 static contract for the internal Design System sample page.
 *
 * The page is deliberately standalone so it can exist while the owner's router
 * and feature files are still in progress. This test pins: it is internal
 * (noindex), it loads the real facades and the real builders, it covers all 12
 * component families and all 12 required states, it uses tokens (no hardcoded
 * colours), and the dialog implements Esc + focus restore + inert + scroll lock.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
    SAMPLE_COMPONENTS,
    SAMPLE_STATES,
    mountDesignSystemGallery,
} from '../../apps/web/src/features/design-system/sample-gallery.mjs';

const ROOT = new URL('../..', import.meta.url);
const PAGE = readFileSync(new URL('../../apps/web/design-system.html', import.meta.url), 'utf8');
const MODULE = readFileSync(new URL('../../apps/web/src/features/design-system/sample-gallery.mjs', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../../apps/web/src/styles/gallery.css', import.meta.url), 'utf8');

test('the sample page is internal, standalone and loads the real styles', () => {
    assert.match(PAGE, /<meta name="robots" content="noindex, nofollow">/);
    for (const href of ['tokens.css', 'layout.css', 'studios.css', 'contests.css', 'gallery.css']) {
        assert.match(PAGE, new RegExp(`href="\\./src/styles/${href}"`), `links ${href}`);
    }
    assert.match(PAGE, /id="ds-gallery"/);
    assert.match(PAGE, /id="cn-overlay-root"/);
    assert.match(PAGE, /src="\.\/src\/theme-boot\.js"/);
    assert.match(PAGE, /<script type="module" src="\.\/src\/features\/design-system\/sample-gallery\.mjs"><\/script>/);
    assert.ok(!/<script[^>]*>[^<]/.test(PAGE), 'no inline script: the shipped CSP is script-src self');
    assert.ok(!/fonts\.googleapis/.test(PAGE), 'internal page must not depend on a font CDN');
    assert.ok(!/antd|react/i.test(PAGE + MODULE), 'the sample page stays on the vanilla components');
});

test('every required component family and state is present exactly once as a slot', () => {
    assert.deepEqual([...SAMPLE_COMPONENTS], [
        'button', 'input', 'select', 'tab', 'dialog', 'table', 'toast', 'skeleton', 'tree', 'panel', 'verdict', 'tooltip',
    ]);
    assert.deepEqual([...SAMPLE_STATES], [
        'default', 'hover', 'focus', 'active', 'selected', 'disabled', 'loading', 'empty', 'error', 'offline', 'success', 'long-data',
    ]);
    assert.equal(typeof mountDesignSystemGallery, 'function');

    const sections = [...MODULE.matchAll(/section\('([a-z]+)', '([^']+)', \[([^\]]*)\]/g)];
    assert.equal(sections.length, 12, 'twelve rendered sections');
    const seenComponents = [];
    const seenStates = new Set();
    const sectionRanges = sections.map((match, index) => ({
        id: match[1],
        declared: [...match[3].matchAll(/'([a-z-]+)'/g)].map((state) => state[1]),
        chunk: MODULE.slice(match.index, sections[index + 1]?.index ?? MODULE.length),
    }));
    for (const { id, declared, chunk } of sectionRanges) {
        seenComponents.push(id);
        for (const state of declared) {
            assert.ok(SAMPLE_STATES.includes(state), `${id}: ${state} is a named state`);
            seenStates.add(state);
        }
        const slots = new Set(
            [...chunk.matchAll(/stateCard\('([a-z-]+)'/g), ...chunk.matchAll(/'data-state': '([a-z-]+)'/g)]
                .map((match) => match[1]),
        );
        assert.deepEqual(
            [...declared].sort(),
            [...slots].sort(),
            `${id} declares exactly the states it demonstrates (declared: ${declared.join(', ')}; slots: ${[...slots].join(', ')})`,
        );
    }
    assert.deepEqual(seenComponents, [...SAMPLE_COMPONENTS]);
    assert.deepEqual([...seenStates].sort(), [...SAMPLE_STATES].sort(), 'the union of section slots covers all 12 states');
    assert.equal(MODULE.includes('tooltip-component-absent'), false, 'tooltip gap placeholder is replaced by the real component');
    assert.match(MODULE, /import\s*\{[^}]*\btooltip\b[^}]*\}\s*from\s*'\.\.\/\.\.\/core\/ui\/overlay\.mjs'/);
    assert.match(MODULE, /tooltip\(trigger,/);
});

test('drawer rows use the real 3-column grid and the panel is bounded', () => {
    assert.match(MODULE, /function treeItem\(marker, title, meta, current = false\)/);
    for (const slot of ['cn-ds-node', 'cn-drawer-item-title', 'cn-ds-meta']) {
        assert.ok(MODULE.includes(slot), `tree rows provide the ${slot} grid slot`);
    }
    assert.ok(
        !/el\('div', \{ class: 'cn-drawer-item[^']*', role: 'treeitem'[^}]*\}, \[el\('span'/.test(MODULE),
        'tree rows never pass a single child into the 24px marker column',
    );
    assert.match(MODULE, /function panelPreview\(children\)/);
    assert.match(MODULE, /class: 'cn-ds-panel-host'/);
    assert.match(CSS, /\.cn-ds-panel-host \.cn-drawer-panel \{[\s\S]*?block-size: 100%;/, 'the 100dvh panel is overridden inside the preview frame');
    assert.match(CSS, /\.cn-ds-card \.cn-table-wrap \{[\s\S]*?overflow-x: auto;/, 'the long table scrolls inside its wrapper');
});

test('the dialog slot implements Esc, focus restore, inert background and scroll lock', () => {
    assert.match(MODULE, /event\.key === 'Escape'/);
    assert.match(MODULE, /createFocusTrap\(panel/);
    assert.match(MODULE, /setBackgroundInert\(/);
    assert.match(MODULE, /lockBackgroundScroll\(/);
    assert.match(MODULE, /opener\.focus\(\)/, 'focus returns to the opener');
    assert.match(MODULE, /role: 'dialog'/);
    assert.match(MODULE, /'aria-modal': 'true'/);
});

test('the sample styling is token-only and adds no component colours', () => {
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(CSS), 'no hardcoded hex colour in the gallery layout');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(MODULE), 'no hardcoded hex colour in the gallery module');
    assert.ok((CSS.match(/var\(--/g) || []).length >= 20, 'gallery layout uses the design tokens');
    for (const token of ['var(--panel)', 'var(--text)', 'var(--muted)', 'var(--line)']) {
        assert.ok(CSS.includes(token), `gallery layout uses ${token}`);
    }
    assert.ok(!/outline:\s*none/.test(CSS), 'the sample page never removes focus outlines');
});
