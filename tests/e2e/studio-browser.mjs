/**
 * Contrast and overflow check for one System Design problem and one
 * Design Pattern problem after the Stitch token change.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(root, 'artifacts/ui');
const require = createRequire(import.meta.url);

async function resolvePlaywright() {
    for (const candidate of ['playwright', 'playwright-core']) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
        try {
            const href = pathToFileURL(require.resolve(candidate)).href;
            const mod = await import(href);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('Playwright module not found');
}

function detectBrowserExecutable() {
    if (process.env.CODENAVI_CHROMIUM) return process.env.CODENAVI_CHROMIUM;
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA || '';
    return [
        join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].find((path) => existsSync(path));
}

process.env.CODENAVI_DEV_LOCAL = '1';
const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });
const pageErrors = [];
let browser;
try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({
        ...(executablePath ? { executablePath } : {}),
        headless: true,
        args: ['--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const catalog = async (mode) => {
        const response = await page.goto(`${info.origin}/codenavi/api/v1/problems?mode=${mode}`);
        const body = await response.json();
        return body.items?.[0]?.problemId;
    };
    await page.goto(`${info.origin}/codenavi`);
    await page.locator('#cn-account').waitFor();
    const sysId = await catalog('system_design');
    const patternId = await catalog('design_pattern');
    assert.ok(sysId, 'missing system design problem');
    assert.ok(patternId, 'missing design pattern problem');

    async function measure(label) {
        return page.evaluate((name) => {
            const lum = (rgb) => {
                const ch = rgb.map((v) => {
                    const s = v / 255;
                    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
                });
                return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const parse = (value) => {
                const match = String(value || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
                return match ? [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ? Number(match[4]) : 1] : null;
            };
            const ratio = (fg, bg) => {
                const a = lum(fg);
                const b = lum(bg);
                const [hi, lo] = a > b ? [a, b] : [b, a];
                return (hi + 0.05) / (lo + 0.05);
            };
            const bgOf = (node) => {
                let current = node;
                while (current) {
                    const parsed = parse(getComputedStyle(current).backgroundColor);
                    if (parsed && parsed[3] > 0.9) return parsed.slice(0, 3);
                    current = current.parentElement;
                }
                return [255, 255, 255];
            };
            const probe = (selector) => {
                const node = document.querySelector(selector);
                if (!node) return { selector, missing: true };
                const style = getComputedStyle(node);
                const fg = parse(style.color) || parse(style.fill);
                const bg = bgOf(node);
                return {
                    selector,
                    text: (node.textContent || '').trim().slice(0, 32),
                    contrast: fg ? Number(ratio(fg.slice(0, 3), bg).toFixed(2)) : null,
                    color: style.color,
                    fill: style.fill,
                };
            };
            const stereo = [...document.querySelectorAll('.cn-ps-uml-stereo')].slice(0, 3).map((node) => {
                const fill = parse(getComputedStyle(node).fill);
                const head = node.parentElement?.querySelector('.cn-ps-uml-head-rect');
                const bg = head ? parse(getComputedStyle(head).fill) : null;
                return {
                    selector: '.cn-ps-uml-stereo',
                    text: (node.textContent || '').trim().slice(0, 24),
                    contrast: fill && bg ? Number(ratio(fill.slice(0, 3), bg.slice(0, 3)).toFixed(2)) : null,
                    fill: getComputedStyle(node).fill,
                    head: head ? getComputedStyle(head).fill : null,
                };
            });
            return {
                label: name,
                theme: document.querySelector('#codenavi')?.dataset.theme || 'light',
                overflow: { viewport: innerWidth, scroll: document.documentElement.scrollWidth },
                samples: [
                    probe('h1'),
                    probe('.cn-sd-world-pill'),
                    probe('.cn-sd-sla-pill'),
                    probe('.cn-sd-budget-text'),
                    probe('.cn-sd-star-badge'),
                    probe('.cn-sd-palette-label'),
                    probe('.cn-sd-node-title'),
                    probe('.cn-sd-node-meta'),
                    probe('.cn-ps-uml-name'),
                    probe('.cn-ps-uml-detail'),
                    probe('.cn-ps-seq-num'),
                    probe('.cn-button.primary'),
                    ...stereo,
                ],
            };
        }, label);
    }

    const shots = [];
    async function ensureTheme(target) {
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== target) {
            await page.locator('#cn-theme').click();
            await page.waitForTimeout(250); // settle the 150ms theme transition before probing contrast
        }
    }
    async function visit(id, name) {
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(`${info.origin}/codenavi/problems/${id}`);
        await page.locator('h1').waitFor();
        await page.getByRole('tab', { name: /Kiến trúc|Architecture/ }).click();
        await page.locator('.cn-sd-workbench, .cn-ps-explorer').first().waitFor();
        await ensureTheme('light');
        const light = await measure(`${name}-light`);
        await page.screenshot({ path: resolve(artifacts, `1440-${name}-stitch.png`), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        const narrow = await measure(`${name}-390`);
        await page.screenshot({ path: resolve(artifacts, `390-${name}-stitch.png`), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await ensureTheme('dark');
        const dark = await measure(`${name}-dark`);
        await page.screenshot({ path: resolve(artifacts, `1440-${name}-dark-stitch.png`), fullPage: true });
        shots.push(light, narrow, dark);
    }

    await visit(sysId, 'sysdesign');
    await visit(patternId, 'pattern');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${info.origin}/codenavi/problems/1`);
    await page.locator('h1').waitFor();
    await page.locator('.cn-editor').waitFor();
    await ensureTheme('light');
    const workspace = await measure('workspace-light');
    await page.screenshot({ path: resolve(artifacts, '1440-workspace-stitch.png'), fullPage: true });
    await ensureTheme('dark');
    await page.screenshot({ path: resolve(artifacts, '1440-workspace-dark-stitch.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    const workspaceNarrow = await measure('workspace-390');
    shots.push(workspace, workspaceNarrow);

    const failures = [];
    for (const shot of shots) {
        if (shot.overflow.scroll > shot.overflow.viewport + 1) {
            failures.push(`${shot.label} overflows ${JSON.stringify(shot.overflow)}`);
        }
        for (const item of shot.samples) {
            if (item.missing || item.contrast == null) continue;
            const floor = item.selector === 'h1' ? 3 : 4.5;
            if (item.contrast < floor) {
                failures.push(`${shot.label} ${item.selector} "${item.text}" contrast ${item.contrast} < ${floor}`);
            }
        }
    }
    const report = { status: failures.length || pageErrors.length ? 'FAIL' : 'PASS', sysId, patternId, failures, pageErrors, shots };
    await writeFile(resolve(artifacts, 'studio-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ status: report.status, sysId, patternId, failures, pageErrors, summary: shots.map((shot) => ({ label: shot.label, overflow: shot.overflow, low: shot.samples.filter((item) => item.contrast != null && item.contrast < 4.5) })) }, null, 2));
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(failures, [], failures.join('\n'));
} catch (error) {
    console.error(JSON.stringify({ status: 'FAIL', message: error.message, pageErrors }, null, 2));
    process.exitCode = 1;
} finally {
    await browser?.close();
    await app.close();
}
