/**
 * Phase 1 live UI gate (plan 261231-1509, bugs BUG-UI-01/02/04/05/07/09/10/12/08).
 *
 * Boots the local dev app (`createApp({ devLocal: true })`, real seeded
 * catalog) and asserts the Phase 1 acceptance items against real Chromium:
 *   - every `<select>` keeps a decodable chevron data URI and is not clipped;
 *   - command palette / shortcuts modal / problem drawer surfaces are opaque;
 *   - `?` opens the shortcut map without leaking `?` into its search box;
 *   - `/game/level/1` mounts the hint dock and both game routes stay error-free
 *     (no `ResizeObserver loop completed with undelivered notifications`);
 *   - Pattern Studio list markers render once (no `• •`);
 *   - a signed-in `#cn-account` reaches `/account`;
 *   - `Đặt lại` uses the design-system confirm dialog, never a native one.
 *
 * Run: `node tests/e2e/phase01-ui-regressions.mjs`
 * Env: CODENAVI_UI_ARTIFACTS redirects screenshots (default `artifacts/ui`).
 */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';
import { launchBrowser, resolvePlaywright } from './browser-setup.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui/phase01'));

process.env.CODENAVI_DEV_LOCAL = '1';
const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });

const pageErrors = [];
const dialogs = [];
const checks = [];
let browser;

function check(name, run) {
    return run().then(
        (detail) => {
            checks.push({ name, ok: true, detail: detail ?? '' });
        },
        (error) => {
            checks.push({ name, ok: false, detail: error?.message || String(error) });
        },
    );
}

function alphaOf(color) {
    const match = String(color).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
    return match ? (match[4] === undefined ? 1 : Number(match[4])) : null;
}

try {
    browser = await launchBrowser(chromium);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'vi-VN' });
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
        if (message.type() !== 'error') return;
        const text = message.text();
        if (/ResizeObserver loop|ResizeObserver loop limit exceeded/.test(text)) pageErrors.push(text);
    });
    page.on('dialog', async (dialog) => {
        dialogs.push(`${dialog.type()}: ${dialog.message()}`);
        await dialog.dismiss().catch(() => {});
    });

    const origin = info.origin;
    const route = (path) => `${origin}/codenavi${path}`;

    // --- BUG-UI-04: `<select>` chevron decodes and the control is not clipped.
    await page.goto(route(''));
    await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
    await check('catalog <select> chevrons decode (no `data: image` typo) and are not clipped', async () => {
        const report = await page.evaluate(async () => {
            const selects = [...document.querySelectorAll('select')];
            const rows = [];
            for (const node of selects) {
                const image = getComputedStyle(node).backgroundImage || '';
                const urlMatch = image.match(/url\("(.*)"\)/);
                const url = urlMatch ? urlMatch[1] : '';
                let decodes = false;
                if (url.startsWith('data:image/svg+xml')) {
                    decodes = await new Promise((done) => {
                        const probe = new Image();
                        probe.onload = () => done(true);
                        probe.onerror = () => done(false);
                        probe.src = url;
                    });
                }
                rows.push({
                    label: node.getAttribute('aria-label') || node.id || '(unlabelled)',
                    backgroundImage: image.slice(0, 64),
                    decodes,
                    clipped: node.scrollHeight > node.clientHeight + 2,
                    height: Math.round(node.getBoundingClientRect().height),
                });
            }
            return rows;
        });
        assert.ok(report.length > 0, 'catalog must render at least one <select>');
        const broken = report.filter((row) => !row.decodes || row.clipped);
        assert.deepEqual(broken, [], `selects with a broken chevron or clipped text: ${JSON.stringify(broken)}`);
        return `${report.length} select(s) verified`;
    });

    // --- BUG-UI-01: signed-in account target is /account (single node).
    await check('#cn-account is a single link to /account when signed in', async () => {
        const nodes = await page.locator('#cn-account').count();
        assert.equal(nodes, 1, 'topbar must keep exactly one #cn-account (12-item tab order contract)');
        // devLocal auto-signs in user 1: pin the signed-in branch explicitly so
        // this oracle cannot silently degrade into the guest `/account?next=`
        // path (which already pointed at /account before the fix).
        await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
        const href = await page.locator('#cn-account').getAttribute('href');
        assert.ok(href && /\/codenavi\/account(?:$|\?|#)/.test(href), `#cn-account must target /account, got ${href}`);
        return href;
    });

    // --- BUG-UI-09: opaque overlay surfaces + BUG-UI-07: no `?` leak.
    await check('command palette surface is opaque', async () => {
        await page.keyboard.press('Control+k');
        const modal = page.locator('.cn-palette-modal');
        await modal.waitFor({ state: 'visible' });
        const bg = await modal.evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.equal(alphaOf(bg), 1, `palette background must be fully opaque, got ${bg}`);
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        return bg;
    });

    await check('shortcuts modal is opaque and `?` does not leak into its search box', async () => {
        await page.locator('.cn-kpi-card strong').first().click();
        await page.keyboard.press('?');
        const modal = page.locator('.cn-shortcuts-modal');
        await modal.waitFor({ state: 'visible' });
        const bg = await modal.evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.equal(alphaOf(bg), 1, `shortcuts background must be fully opaque, got ${bg}`);
        const state = await page.evaluate(() => {
            const input = document.querySelector('.cn-shortcuts-modal input');
            const items = document.querySelectorAll('.cn-shortcuts-modal li, .cn-shortcuts-modal .cn-shortcut-row');
            return { value: input ? input.value : null, items: items.length };
        });
        assert.equal(state.value, '', `shortcut search must stay empty, got ${JSON.stringify(state.value)}`);
        assert.ok(state.items > 5, `shortcut list must stay unfiltered, got ${state.items} rows`);
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'hidden' });
        return `${bg}; ${state.items} rows`;
    });

    await check('problem drawer surface is opaque', async () => {
        await page.goto(route('/problems/1'));
        await page.locator('.cn-workspace').waitFor();
        await page.locator('button[data-action="open-problem-drawer"]').click();
        const drawer = page.locator('.cn-drawer-panel');
        await drawer.waitFor({ state: 'visible' });
        const bg = await drawer.evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.equal(alphaOf(bg), 1, `drawer background must be fully opaque, got ${bg}`);
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        return bg;
    });

    // --- BUG-UI-05 + BUG-UI-10: code game level mounts hints, no observer error.
    await check('/game/level/1 mounts the hint dock and stays console-error free', async () => {
        pageErrors.length = 0;
        await page.goto(route('/game/level/1'));
        await page.locator('.cn-game-level').waitFor();
        const hints = await page.locator('.cn-game-hints').count();
        assert.ok(hints > 0, 'code level must mount .cn-game-hints (Gợi ý dock)');
        const label = await page.locator('.cn-game-hints').first().innerText();
        await page.waitForTimeout(400);
        assert.deepEqual(pageErrors, [], `page errors on /game/level/1: ${pageErrors.join(' | ')}`);
        return label.split('\n')[0].slice(0, 30);
    });

    await check('/game/level/53 stays console-error free (ResizeObserver coalescing)', async () => {
        pageErrors.length = 0;
        await page.goto(route('/game/level/53'));
        await page.locator('.cn-game-level').waitFor();
        await page.waitForTimeout(400);
        assert.deepEqual(pageErrors, [], `page errors on /game/level/53: ${pageErrors.join(' | ')}`);
        return '0 page errors';
    });

    // --- BUG-UI-08: single list marker in Pattern Studio.
    await check('Pattern Studio lists render one marker (no `• •`) and no browser disc', async () => {
        await page.goto(route('/problems/53'));
        await page.locator('.cn-workspace').waitFor();
        const rows = await page.evaluate(() => {
            const lists = [...document.querySelectorAll('.cn-ps-list')];
            return lists.map((list) => ({
                listStyle: getComputedStyle(list).listStyleType,
                items: [...list.querySelectorAll('li')].map((li) => {
                    const textNodes = [...li.childNodes]
                        .filter((node) => node.nodeType === 3)
                        .map((node) => (node.textContent || '').trim())
                        .filter(Boolean);
                    return {
                        markers: li.querySelectorAll('.cn-ps-marker').length,
                        textNodes,
                        startsWithGlyph: textNodes.some((text) => /^[•+\-−–]/.test(text)),
                        text: (li.textContent || '').trim().slice(0, 40),
                    };
                }),
            }));
        });
        assert.ok(rows.length > 0, 'pattern blueprint must expose .cn-ps-list');
        for (const list of rows) {
            assert.notEqual(list.listStyle, 'disc', 'list-style-type must not paint a browser disc');
            for (const item of list.items) {
                assert.equal(item.markers, 1, `each li carries exactly one marker span: ${item.text}`);
                assert.ok(!item.startsWithGlyph, `the text node must not repeat the marker glyph: ${item.text}`);
            }
        }
        return `${rows.length} list(s)`;
    });

    // --- BUG-UI-03: fallback editor keeps native undo for Tab / auto-pair.
    await check('fallback editor undoes a Tab insert in one Ctrl+Z (and never loses value)', async () => {
        await page.goto(route('/problems/1'));
        await page.locator('.cn-workspace').waitFor();
        const area = page.locator('textarea.cn-editor');
        if (!(await area.count()) || !(await area.first().isVisible())) {
            return 'n/a: Monaco is mounted, fallback editor not active';
        }
        const before = await area.first().inputValue();
        await area.first().click();
        await page.keyboard.press('Control+End');
        await page.keyboard.press('Tab');
        const typed = await area.first().inputValue();
        assert.ok(typed.includes('\t') || typed.length > before.length, 'Tab must insert indentation');
        await page.keyboard.press('Control+z');
        const undone = await area.first().inputValue();
        assert.equal(undone, before, 'a single Ctrl+Z must undo the whole Tab insert');
        return `${before.length} chars restored`;
    });

    // --- BUG-UI-12: design-system confirm, no native dialog.
    await check('Đặt lại opens the design-system confirm dialog, not window.confirm()', async () => {
        dialogs.length = 0;
        await page.goto(route('/problems/1'));
        await page.locator('.cn-workspace').waitFor();
        const reset = page.locator('button[data-action="reset"]').first();
        await reset.click();
        const dialog = page.locator('.cn-overlay .cn-modal').filter({ hasText: /mã nguồn|Reset code/ });
        await dialog.waitFor({ state: 'visible' });
        assert.deepEqual(dialogs, [], 'no native browser dialog may fire');
        const heading = await dialog.locator('.cn-modal-title').innerText();
        const buttons = await dialog.locator('button').allInnerTexts();
        await dialog.locator('button', { hasText: /Hủy|Cancel/ }).first().click();
        await dialog.waitFor({ state: 'hidden' });
        assert.ok(buttons.some((text) => /Đặt lại|Reset/.test(text)), `confirm action missing: ${buttons.join('|')}`);
        return `${heading} [${buttons.join('|')}]`;
    });

    await page.screenshot({ path: resolve(artifacts, 'phase01-catalog-1440.png') });
} finally {
    await browser?.close();
    await app.close();
}

const failed = checks.filter((entry) => !entry.ok);
for (const entry of checks) {
    console.log(`${entry.ok ? 'PASS' : 'FAIL'} ${entry.name}${entry.detail ? ` — ${entry.detail}` : ''}`);
}
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
if (failed.length) process.exitCode = 1;
