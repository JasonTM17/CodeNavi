/**
 * Phase 2 live IDE gate (plan 261231-1509, bugs BUG-UI-02/06/11/16/20).
 *
 * Boots the local dev app (`createApp({ devLocal: true })`) and asserts the
 * Phase 2 acceptance items against real Chromium:
 *   - one 48px IDE bar on `#cn-main`'s workspace (no stacked 90+40px chrome,
 *     no overlap at ~1000px, run/submit/cancel still inside `#cn-main`);
 *   - statement identity block (title, difficulty, topic chips, constraints);
 *   - multi-case Testcase panel (samples + custom case, byte budget, one run
 *     label driven by intent and never by the visible console tab);
 *   - draft-history and editor-settings popovers mounted on the toolbar row;
 *   - `#cn-run-submit-hint` still rendered;
 *   - the route stays page-error free.
 *
 * Run: `node tests/e2e/phase02-ide-regressions.mjs`
 */
import assert from 'node:assert/strict';
import { createApp } from '../../apps/api/src/app.ts';
import { launchBrowser, resolvePlaywright } from './browser-setup.mjs';

process.env.CODENAVI_DEV_LOCAL = '1';
const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();

const checks = [];
let browser;
function check(name, run) {
    return run().then(
        (detail) => checks.push({ name, ok: true, detail: detail ?? '' }),
        (error) => checks.push({ name, ok: false, detail: error?.message || String(error) }),
    );
}

try {
    browser = await launchBrowser(chromium);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'vi-VN' });
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await page.goto(`${info.origin}/codenavi/problems/8`);
    await page.waitForSelector('.cn-workspace', { timeout: 30000 });
    await page.waitForSelector('#cn-run-submit-hint', { state: 'attached' });

    await check('one 48px IDE row: the work bar lives in the topbar and nothing overlaps', async () => {
        const layout = await page.evaluate(() => {
            const rect = (sel) => {
                const node = document.querySelector(sel);
                if (!node) return null;
                const box = node.getBoundingClientRect();
                return { top: box.top, bottom: box.bottom, height: box.height, width: box.width, left: box.left, right: box.right };
            };
            return {
                shell: document.querySelector('#codenavi')?.classList.contains('cn-ide-shell'),
                topbar: rect('.cn-topbar'),
                bar: rect('.cn-work-header'),
                barParent: document.querySelector('.cn-work-header')?.parentElement?.className || '',
                title: rect('#cn-main h1'),
                nav: rect('.cn-ide-nav'),
                runInMain: document.querySelector('#cn-main [data-action="run"]') !== null,
                hint: rect('#cn-run-submit-hint'),
            };
        });
        assert.equal(layout.shell, true, 'the workspace route stamps .cn-ide-shell');
        assert.match(layout.barParent, /cn-topbar/, 'the IDE bar shares the global topbar row');
        assert.ok(layout.topbar.height <= 52, `topbar is one compact row (got ${layout.topbar.height}px)`);
        assert.ok(layout.bar.height <= 52, `IDE bar is one 48px row (got ${layout.bar.height}px)`);
        assert.ok(layout.title && layout.title.top >= layout.topbar.bottom - 1, 'the statement title starts below the bar');
        assert.ok(layout.nav && layout.nav.right <= layout.topbar.right + 1, 'the IDE nav stays inside the bar');
        assert.equal(layout.runInMain, true, 'run control stays in #cn-main (browser contract)');
        assert.ok(layout.hint && layout.hint.height > 0, '#cn-run-submit-hint still renders a line');
        return `topbar ${layout.topbar.height}px · bar ${layout.bar.height}px`;
    });

    await check('no overlap at ~1000px (BUG-UI-16 collision)', async () => {
        await page.setViewportSize({ width: 1000, height: 900 });
        await page.waitForTimeout(250);
        const probe = await page.evaluate(() => {
            const rect = (sel) => {
                const node = document.querySelector(sel);
                if (!node) return null;
                const box = node.getBoundingClientRect();
                return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
            };
            return { nav: rect('.cn-ide-nav'), title: rect('#cn-main h1'), header: rect('.cn-work-header') };
        });
        assert.ok(probe.nav && probe.title, 'nav and title exist at 1000px');
        const overlaps = !(probe.nav.right <= probe.title.left + 1 || probe.nav.bottom <= probe.title.top + 1);
        assert.equal(overlaps, false, `Danh sách/nav must not overlap the statement title (nav ${probe.nav.right}, title ${probe.title.left})`);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForTimeout(250);
        return 'nav and title repack instead of overlapping';
    });

    await check('statement identity block: title, difficulty, topic chips and constraints', async () => {
        const info = await page.evaluate(() => ({
            title: document.querySelector('#cn-main h1')?.textContent?.trim() || '',
            metaChildren: document.querySelector('.cn-statement-meta')?.children?.length ?? 0,
            metaText: document.querySelector('.cn-statement-meta')?.innerText || '',
            chips: [...document.querySelectorAll('.cn-statement-head .cn-tag')].map((n) => `${n.tagName}:${n.textContent.trim()}`),
            constraints: [...document.querySelectorAll('#cn-main .cn-left-tab-pane ul.cn-copy li')].map((n) => n.textContent.trim()),
            paragraphs: document.querySelectorAll('#cn-main .cn-problem-markdown p').length,
            statementText: document.querySelector('#cn-main .cn-left-tab-pane')?.innerText || '',
            titleInBar: Boolean(document.querySelector('.cn-work-header h1')),
        }));
        assert.match(info.title, /^8\./, 'the identity block starts with the numbered title');
        assert.ok(info.metaChildren >= 1, 'the meta row carries the difficulty pill');
        assert.match(info.metaText, /Trung bình|Medium|Cơ bản|Easy|Nâng cao|Hard/, `difficulty wording in "${info.metaText}"`);
        assert.ok(info.chips.length >= 1 && info.chips[0].startsWith('SPAN:'), 'the mode chip stays a span, topic chips are buttons');
        assert.ok(info.paragraphs >= 1, 'the statement markdown renders its prose');
        // Limits show either as `Giới hạn` bullets (when the problem ships
        // `constraints`) or as the spec strip's time/memory line.
        assert.ok(
            info.constraints.length >= 1 || /Thời gian|Time|Giới hạn|Constraints/i.test(info.statementText),
            'limits render either as constraint bullets or as the spec strip',
        );
        assert.equal(info.titleInBar, false, 'the bar no longer duplicates the title');
        return `${info.chips.length} chips · ${info.constraints.length} constraint lines`;
    });

    await check('Testcase panel: samples + custom case, byte budget, intent-driven run label', async () => {
        await page.locator('#cn-console-tab-testcase').click();
        await page.waitForSelector('#cn-console-testcase:not([hidden])');
        const before = await page.evaluate(() => ({
            tabs: document.querySelectorAll('.cn-case-tab').length,
            budget: document.querySelector('.cn-case-budget')?.textContent || '',
            label: document.querySelector('.cn-runbar [data-action="run"]')?.textContent || '',
        }));
        assert.ok(before.tabs >= 1, 'public sample tabs render');
        assert.match(before.budget, /\/\s*64\s*KiB/, 'the byte budget shows the 64 KiB limit');
        assert.equal(before.label.trim(), '▷ Chạy mẫu', 'samples intent label');

        await page.locator('.cn-case-add').click();
        const after = await page.evaluate(() => ({
            tabs: document.querySelectorAll('.cn-case-tab').length,
            label: document.querySelector('.cn-runbar [data-action="run"]')?.textContent || '',
            readonly: document.querySelector('#cn-custom-input')?.readOnly,
            intent: document.querySelector('.cn-case-intent')?.textContent || '',
            consoleTab: document.querySelector('.cn-console-tab.active')?.textContent || '',
        }));
        assert.equal(after.tabs, before.tabs + 1, '+ Thêm case appends one custom case');
        assert.equal(after.readonly, false, 'the custom case textarea is editable');
        assert.equal(after.label.trim(), '▷ Chạy tùy chọn', 'custom intent label');
        assert.equal(after.intent.trim(), 'Chạy: case đang chọn');

        // Viewing the Testcase tab then switching to Kết quả must not relabel the run.
        await page.locator('#cn-console-tab-result').click();
        await page.locator('#cn-console-tab-testcase').click();
        const labelAfterTabs = await page.locator('.cn-runbar [data-action="run"]').textContent();
        assert.equal(labelAfterTabs.trim(), '▷ Chạy tùy chọn', 'console tabs never re-derive the run label');

        // Selecting the sample case flips the label back without touching the tab.
        await page.locator('#cn-testcase-tab-sample-0').click();
        const back = await page.evaluate(() => ({
            label: document.querySelector('.cn-runbar [data-action="run"]')?.textContent || '',
            testcaseActive: document.querySelector('#cn-console-tab-testcase')?.getAttribute('aria-selected'),
            readonly: document.querySelector('#cn-custom-input')?.readOnly,
        }));
        assert.equal(back.label.trim(), '▷ Chạy mẫu', 'sample case restores the samples label');
        assert.equal(back.testcaseActive, 'true', 'changing a case never steals the console tab');
        assert.equal(back.readonly, true, 'sample input is read-only');
        return `${after.tabs} cases · budget ${before.budget.trim()}`;
    });

    await check('editor-settings popover applies live tab size and closes on Escape', async () => {
        const mount = await page.evaluate(() => ({
            trigger: Boolean(document.querySelector("[data-role='editor-settings-popover']")),
            inToolbar: Boolean(document.querySelector('.cn-editor-toolbar [data-role="editor-settings-popover"]')),
            triggerButton: Boolean(document.querySelector("[data-action='open-editor-settings']")),
        }));
        assert.equal(mount.trigger, true, 'the settings popover is mounted');
        assert.equal(mount.inToolbar, true, 'it hangs off the editor toolbar row');
        await page.locator("[data-action='open-editor-settings']").first().click();
        await page.waitForSelector('.cn-ide-popover:not([hidden])');
        await page.locator('.cn-ide-popover [data-tab-size="8"]').click();
        const applied = await page.evaluate(() => {
            const field = document.querySelector('textarea.cn-editor');
            return field ? getComputedStyle(field).tabSize : null;
        });
        assert.ok(applied === '8' || applied === '8px' || applied === '8px 8px 8px 8px' || applied.startsWith('8'), `tab-size applied to the fallback editor (got ${applied})`);
        await page.keyboard.press('Escape');
        await page.waitForFunction(
            () => document.querySelector("[data-role='editor-settings-popover'] .cn-ide-popover")?.hidden === true,
            null,
            { timeout: 5000 },
        );
        return `tab-size ${applied}`;
    });

    await check('draft-history popover: checkpoint creation renders a real row', async () => {
        const trigger = page.locator("[data-action='open-history']");
        assert.equal(await trigger.count(), 1, 'the history popover has a toolbar trigger');
        await trigger.click();
        await page.waitForSelector('.cn-ide-popover:not([hidden])');
        const rowsBefore = await page.locator('.cn-ide-popover-row[data-version-id]').count();
        const historyPanel = page.locator("[data-role='ide-history-popover'] .cn-ide-popover");
        await historyPanel.locator('input.cn-input').first().fill('Phase 2 checkpoint');
        await page.locator('[data-action="history-checkpoint"]').click();
        await page.waitForFunction(
            (count) => document.querySelectorAll('.cn-ide-popover-row[data-version-id]').length > count,
            rowsBefore,
            { timeout: 5000 },
        );
        const rowsAfter = await page.locator('.cn-ide-popover-row[data-version-id]').count();
        assert.ok(rowsAfter > rowsBefore, 'creating a checkpoint adds a version row');
        await page.keyboard.press('Escape');
        return `${rowsBefore} -> ${rowsAfter} rows`;
    });

    await check('no page errors on the workspace route', async () => {
        assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join(' | ')}`);
        return '0 page errors';
    });
} finally {
    await browser?.close();
    await app.stop?.();
}

const failed = checks.filter((entry) => !entry.ok);
for (const entry of checks) console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.detail ? ` — ${entry.detail}` : ''}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
