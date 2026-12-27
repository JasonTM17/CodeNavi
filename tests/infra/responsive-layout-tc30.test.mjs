/**
 * TC-30 — Responsive web and studio layout on real Chromium.
 *
 * Runs by default (zero skipped tests): opens the real gallery over a virtual
 * origin (page.route, zero TCP listen sockets), mounts studio/catalog/table/code
 * fixtures using only shipped Design System classes, and verifies:
 *  - 320, 768, 1440 px with 200% CSS zoom and 200% root font-size (plus CDP page scale 2)
 *    never produce horizontal page scrolling;
 *  - workspace panes, catalog columns and gallery cards really change direction;
 *  - wide code lines and a 15-column table scroll inside their own container
 *    (overflow-x auto/scroll AND scrollWidth > clientWidth) without scrolling the page.
 */
import assert from 'node:assert/strict';
import { test, after, before } from 'node:test';
import {
    GALLERY_ORIGIN,
    VIEWPORTS,
    auditResponsiveLayout,
    launchAuditBrowser,
    openGalleryPage,
} from '../../infra/release/design-layout-audit.mjs';

let browser;

before(async () => {
    browser = await launchAuditBrowser();
});

after(async () => {
    if (browser) await browser.close();
});

test('TC-30 Chromium: 320/768/1440 px layout direction, 200% zoom/font, isolated code/table scroll', { timeout: 90000 }, async () => {
    const { page } = await openGalleryPage({ root: undefined, browser, viewport: { width: 1440, height: 900 } });
    try {
        assert.ok(page.url().startsWith(GALLERY_ORIGIN), 'gallery runs on the virtual origin via page.route');
        const result = await auditResponsiveLayout({ page });

        assert.deepEqual(result.viewports, VIEWPORTS);
        assert.equal(result.checks.passNoPageOverflow, true, 'no page horizontal overflow at any width/zoom combination');
        assert.equal(result.checks.passCodeAndTable, true, 'code and 15-column table scroll inside their own wrappers');
        assert.equal(result.checks.layoutTransitionsPass, true, 'layout direction and pane-to-tab transitions verified');
        assert.equal(result.pass, true);

        assert.equal(result.matrix.length, 9);
        for (const row of result.matrix) {
            assert.ok(
                row.scrollWidth <= row.clientWidth + 1 && row.scrollWidth <= row.viewportWidth + 1,
                `${row.width}px ${row.mode}: scrollWidth ${row.scrollWidth} <= clientWidth ${row.clientWidth} + 1`,
            );
            if (row.mode === 'normal') {
                assert.ok(row.primaryActionHorizontallyInViewport, `${row.width}px normal: primary button horizontally in viewport`);
            }
            if (row.width === 320 || row.width === 768) {
                assert.ok(['auto', 'scroll'].includes(row.codeScroll.overflowX), `code overflowX ${row.codeScroll.overflowX}`);
                assert.ok(row.codeScroll.scrollWidth > row.codeScroll.clientWidth, `code scrollWidth ${row.codeScroll.scrollWidth} > clientWidth ${row.codeScroll.clientWidth}`);
                assert.equal(row.codeScroll.whiteSpace, 'pre');
                assert.ok(['auto', 'scroll'].includes(row.tableScroll.overflowX), `table overflowX ${row.tableScroll.overflowX}`);
                assert.ok(row.tableScroll.scrollWidth > row.tableScroll.clientWidth, `table scrollWidth ${row.tableScroll.scrollWidth} > clientWidth ${row.tableScroll.clientWidth}`);
            }
        }

        // Explicit orientation contract at the 3 viewports (normal scale).
        assert.equal(result.normalByViewport['1440'].workspace.orientation, 'horizontal');
        assert.equal(result.normalByViewport['768'].workspace.orientation, 'horizontal');
        assert.equal(result.normalByViewport['320'].workspace.orientation, 'vertical');
        assert.equal(result.normalByViewport['1440'].workspace.mobileTabsDisplay, 'none');
        assert.equal(result.normalByViewport['320'].workspace.mobileTabsDisplay, 'flex');
        assert.equal(result.normalByViewport['1440'].catalogLayout.orientation, 'horizontal');
        assert.equal(result.normalByViewport['768'].catalogLayout.orientation, 'vertical');
        assert.equal(result.normalByViewport['320'].catalogLayout.orientation, 'vertical');
        assert.equal(result.normalByViewport['1440'].galleryGrid.orientation, 'horizontal-multi-column');
        assert.equal(result.normalByViewport['320'].galleryGrid.orientation, 'vertical-stacked');
        assert.equal(result.normalByViewport['320'].primaryActionHorizontallyInViewport, true);

        // Pane-to-tab model preserves statement and editor content while hiding inactive pane.
        const pp = result.transitionsSummary.panelPreservation;
        assert.notEqual(pp.statementState.stmtDisplay, 'none');
        assert.equal(pp.statementState.edDisplay, 'none');
        assert.equal(pp.editorState.stmtDisplay, 'none');
        assert.notEqual(pp.editorState.edDisplay, 'none');
        assert.equal(pp.statementTextPreserved, true);
        assert.equal(pp.editorModelPreserved, true);
    } finally {
        await page.close();
    }
});

test('TC-30 Chromium CDP: Emulation.setPageScaleFactor(2) keeps page free of horizontal scroll', { timeout: 60000 }, async () => {
    const { page } = await openGalleryPage({ root: undefined, browser, viewport: { width: 1440, height: 900 } });
    try {
        const cdp = await page.context().newCDPSession(page);
        for (const width of [1440, 768, 320]) {
            await page.setViewportSize({ width, height: 800 });
            await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
            await page.waitForTimeout(80);
            const box = await page.evaluate(() => ({
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                innerWidth: window.innerWidth,
                scale: window.visualViewport?.scale ?? 1,
            }));
            assert.ok(Math.abs(box.scale - 2) < 0.01, `CDP pageScaleFactor=2 active (visualViewport.scale=${box.scale})`);
            assert.ok(
                box.scrollWidth <= box.clientWidth + 1 && box.scrollWidth <= box.innerWidth + 1,
                `CDP 200% at ${width}px has no horizontal page scroll (${box.scrollWidth}/${box.clientWidth})`,
            );
        }
        await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    } finally {
        await page.close();
    }
});
