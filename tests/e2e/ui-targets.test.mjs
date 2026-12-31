/**
 * Source contracts for the touch-target and modality fixes found by the browser
 * audit: filter chips are 24px squares, the two drag rules expose 24px pointer
 * targets, an odd KPI card spans the mobile row, the nav shows a scroll cue,
 * and the onboarding bubble stays explicitly non-modal (no focus trap).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../apps/web/src/${path}`, import.meta.url), 'utf8');

const catalogCss = read('styles/design-system/components/catalog-workspace.css');
const feedbackCss = read('styles/design-system/components/shell-auth.css');
const workspaceCss = read('styles/design-system/components/catalog-workspace.css');
const layoutCss = read('styles/design-system/components/shell-auth.css');
const tour = read('core/interactions/tour.mjs');

function block(source, selector) {
    const start = source.indexOf(`${selector} {`);
    assert.ok(start >= 0, `${selector} rule exists`);
    const end = source.indexOf('}', start);
    return source.slice(start, end);
}

test('interactive filter chips are 24px square targets', () => {
    const rule = block(catalogCss, 'button.cn-tag');
    const minHeight = Number(rule.match(/min-height:\s*(\d+)px/)?.[1]);
    const minWidth = Number(rule.match(/min-width:\s*(\d+)px/)?.[1]);
    assert.ok(minHeight >= 24, `button.cn-tag min-height is ${minHeight}px`);
    assert.ok(minWidth >= 24, `button.cn-tag min-width is ${minWidth}px`);
});

test('the split and console rules expose 24px pointer targets', () => {
    const split = block(feedbackCss, '.cn-split-separator::before');
    assert.match(split, /inset:\s*0\s+-8px/, 'a 9px split rule gets ±8px, a 25px target');
    const consoleRule = block(workspaceCss, '.cn-console-separator::before');
    assert.match(consoleRule, /inset:\s*-8px\s+0/, 'an 8px console rule gets ±8px, a 24px target');
    for (const [name, css] of [['split', feedbackCss], ['console', workspaceCss]]) {
        const base = name === 'split' ? block(css, '.cn-split-separator') : block(css, '.cn-console-separator');
        assert.match(base, /position:\s*relative/, `${name} rule anchors its pseudo target`);
    }
});

test('an odd number of KPI cards spans the last mobile row', () => {
    const media = feedbackCss.slice(feedbackCss.indexOf('@media (max-width: 560px)'));
    assert.match(
        media,
        /\.cn-app \.cn-profile-stats > :last-child:nth-child\(odd\) \{\s*grid-column: 1 \/ -1;/,
        'the fifth card spans both columns instead of leaving an orphan cell',
    );
});

test('the mobile nav advertises horizontal overflow', () => {
    // The scrolling nav rule lives inside the ≤1000px shell media query; the bare `.cn-nav`
    // rule is the desktop row, and from ≤740px the nav is replaced by the drawer (`display: none`).
    const mediaStart = layoutCss.indexOf('@media (max-width: 1000px)');
    assert.ok(mediaStart >= 0, 'the ≤1000px shell media query exists');
    const media = layoutCss.slice(mediaStart, layoutCss.indexOf('@media (max-width: 740px)', mediaStart));
    const rule = block(media, '.cn-app .cn-nav');
    assert.match(rule, /overflow-x:\s*auto/);
    assert.match(rule, /scrollbar-width:\s*thin/, 'a thin scrollbar replaces the hidden one');
    assert.ok(!/\.cn-nav::-webkit-scrollbar\s*\{\s*display:\s*none/.test(layoutCss), 'the hidden webkit scrollbar rule is gone');
});

test('the onboarding bubble is non-modal and does not trap focus', () => {
    assert.match(tour, /'aria-modal': 'false'/);
    assert.ok(!/createFocusTrap/.test(tour), 'no focus trap is imported or created');
    assert.ok(!/focusTrap/.test(tour), 'no leftover trap state');
    assert.match(tour, /card\.focus\(/, 'focus still moves into the bubble when it opens');
});
