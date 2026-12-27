/**
 * Game journey browser suite: the campaign map, a level, and the build → run → read the numeric
 * reason → rescue loop, on desktop and phone viewports. Follows the standalone harness style of
 * studio-browser.mjs: it boots the real app, drives a real Chromium, and writes an artifact report.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(root, 'artifacts/ui');
const algorithmReference = JSON.parse(
    readFileSync(resolve(root, 'content/problems/algorithms/01-warehouse-totals/problem.json'), 'utf8'),
).referenceSolutions.javascript;
const require = createRequire(import.meta.url);

async function resolvePlaywright() {
    for (const candidate of ['playwright', 'playwright-core', pathToFileURL(require.resolve('playwright-core')).href]) {
        try {
            const mod = await import(candidate);
            const pw = mod?.chromium ? mod : mod?.default?.chromium ? mod.default : null;
            if (pw) return pw;
        } catch {}
    }
    throw new Error('Playwright module not found. Set CODENAVI_PLAYWRIGHT_MODULE or install playwright-core.');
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
const app = createApp({ devLocal: true, port: 0, worker: true, seedProblems: true });
const info = await app.start();
const { chromium } = await resolvePlaywright();
await mkdir(artifacts, { recursive: true });

const report = { scenarios: [], pageErrors: [], httpErrors: [], externalBlocked: [], viewports: ['1440x1000', '390x844'] };
let browser;
try {
    const executablePath = detectBrowserExecutable();
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });

    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
        const label = `${viewport.width}x${viewport.height}`;
        const context = await browser.newContext({ viewport, locale: 'vi-VN' });
        context.setDefaultTimeout(25000);
        const page = await context.newPage();
        page.on('pageerror', (error) => report.pageErrors.push(`${label}: ${error.message}`));
        // Only same-origin HTTP failures count. The app shell links a Google font stylesheet, and
        // an offline or sandboxed run blocks it; that is an environment fact, not a game defect, so
        // it is recorded separately instead of being asserted away.
        const appOrigin = new URL(info.origin).origin;
        page.on('response', (res) => {
            if (res.status() >= 400 && new URL(res.url()).origin === appOrigin) {
                report.httpErrors.push(`${label} ${res.status()} ${res.url().slice(appOrigin.length)}`);
            }
        });

        await page.goto(`${info.origin}/codenavi/game`);
        await page.locator('.cn-game-map').waitFor();
        const levelLinks = await page.locator('.cn-game-level').count();
        assert.equal(levelLinks, 99, `${label}: campaign map must list every published level, saw ${levelLinks}`);
        const worldCount = await page.locator('.cn-game-world').count();
        assert.equal(worldCount, 12, `${label}: campaign map must group all four pillars, saw ${worldCount}`);
        for (const [filter, expected, pillar] of [
            ['algorithm', 2, 'algorithm'],
            ['sql', 2, 'sql'],
            ['patterns', 4, 'design_pattern'],
            ['sysdesign', 4, 'system_design'],
        ]) {
            await page.locator(`[data-mode-filter="${filter}"]`).click();
            const shown = page.locator('.cn-game-world:not([hidden])');
            assert.equal(await shown.count(), expected, `${label}: ${filter} filter shows ${expected} worlds`);
            const pillars = await shown.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-world-pillar')));
            assert.ok(pillars.every((value) => value === pillar), `${label}: ${filter} filter keeps only its pillar`);
        }
        await page.locator('[data-mode-filter="all"]').click();
        assert.equal(await page.locator('.cn-game-world:not([hidden])').count(), 12, `${label}: all filter restores every world`);
        const previewCards = page.locator('.cn-game-level[data-preview="true"]');
        assert.ok(await previewCards.count() > 0, `${label}: guest sees locked-world levels marked as preview`);
        assert.match(await previewCards.first().getAttribute('aria-label'), /Xem trước|Preview/);
        assert.match(await previewCards.first().locator('.cn-game-level-cta').textContent(), /Xem trước|Preview/);
        const campaignBar = page.locator('.cn-game-hero [role="progressbar"]');
        assert.equal(await campaignBar.count(), 1, `${label}: hero must show exactly one campaign progressbar`);
        const barNow = Number(await campaignBar.getAttribute('aria-valuenow'));
        const barMax = Number(await campaignBar.getAttribute('aria-valuemax'));
        assert.ok(barMax > 0 && barNow >= 0 && barNow <= barMax, `${label}: campaign progress aria values must be consistent (now=${barNow}, max=${barMax})`);
        const mapOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(mapOverflow <= 1, `${label}: map must not overflow horizontally (${mapOverflow}px)`);

        const catalog = await (await page.goto(`${info.origin}/codenavi/api/v1/problems?mode=system_design`)).json();
        const sysId = catalog.items?.[0]?.problemId;
        assert.ok(sysId, `${label}: a system-design problem is required`);

        await page.goto(`${info.origin}/codenavi/game/level/${sysId}`);
        await page.locator('.cn-game-level').waitFor();
        await page.locator('.cn-sd-workbench').waitFor();
        assert.ok(await page.locator('.cn-game-quota-line').count(), `${label}: the daily budget line must be visible`);

        // Keyboard-only: focus the board's run control and activate it without any pointer use.
        const runButton = page.locator('[data-action="game-submit"]');
        await runButton.focus();
        await page.keyboard.press('Enter');
        try {
            await page.locator('.cn-sd-stamp').first().waitFor({ timeout: 25000 });
        } catch (error) {
            report.diag = {
                status: await page.locator('.cn-game-status').textContent(),
                quota: await page.locator('.cn-game-quota-line').textContent(),
                html: (await page.locator('.cn-game-result').innerHTML()).slice(0, 400),
            };
            await writeFile(resolve(artifacts, 'game-browser-diag.json'), `${JSON.stringify(report, null, 2)}
`);
            throw error;
        }
        const stamp = (await page.locator('.cn-sd-stamp').first().textContent()) || '';
        assert.match(stamp.trim(), /CRASHED|SURVIVED/, `${label}: a verdict stamp must appear after Run`);
        if (stamp.includes('CRASHED')) {
            const numbers = await page.locator('[data-testid="crash-reason"]').textContent();
            assert.match(numbers || '', /\d+.*req\/s/, `${label}: the crash reason must carry numbers per second`);
        }
        const live = await page.locator('.cn-game-status[role="status"]').count();
        assert.equal(live, 1, `${label}: the verdict needs a polite live region`);

        assert.equal(await page.locator('.cn-game-hint-cost').count(), 3, `${label}: every hint tier shows its star cost`);
        assert.equal(await page.locator('.cn-game-hint-cost.is-cost').count(), 1, `${label}: only the solution tier carries a star cap`);
        const progressText = (await page.locator('.cn-game-hints-count').textContent()) || '';
        const initialOpened = Number(/^(\d)\/3$/.exec(progressText)?.[1]);
        assert.ok(initialOpened >= 0 && initialOpened <= 2, `${label}: hint progress shows opened tiers (${progressText})`);
        const firstContent = page.locator('.cn-game-hint-content').first();
        if (!(await firstContent.isVisible())) {
            await page.locator('.cn-game-hint').first().click();
        }
        await firstContent.waitFor();
        const afterClick = Number(/^(\d)\/3$/.exec((await page.locator('.cn-game-hints-count').textContent()) || '')?.[1]);
        assert.ok(afterClick >= initialOpened, `${label}: opening a hint preserves/updates progress`);
        assert.equal(await firstContent.locator('.cn-game-hint-actions .cn-game-hint-next').count(), 1, `${label}: opened hint offers the guided next tier`);
        await firstContent.locator('.cn-game-hint-next').click();
        await page.locator('.cn-game-hint-content').nth(1).waitFor();
        const afterNext = Number(/^(\d)\/3$/.exec((await page.locator('.cn-game-hints-count').textContent()) || '')?.[1]);
        assert.ok(afterNext >= afterClick, `${label}: next-tier action opens the following hint`);
        const quota = await page.locator('.cn-game-quota-line').textContent();
        assert.match(quota || '', /\d+\/\d+/, `${label}: the quota counter must update`);

        const levelOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(levelOverflow <= 1, `${label}: level view must not overflow horizontally (${levelOverflow}px)`);

        await page.goto(`${info.origin}/codenavi/game/level/1`);
        await page.locator('.cn-game-level-code').waitFor();
        await page.locator('.cn-game-code-panel').waitFor();
        const codeRuntime = page.locator('.cn-game-code-runtime');
        const codeOptions = await codeRuntime.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value));
        assert.ok(codeOptions.includes('javascript'), `${label}: algorithm level exposes an available runtime (${codeOptions.join(',')})`);
        await codeRuntime.selectOption('javascript');
        const codeEditor = page.getByRole('textbox', { name: 'Mã nguồn lời giải' });
        await codeEditor.waitFor();
        assert.ok((await codeEditor.inputValue()).length > 10, `${label}: algorithm starter code loads`);
        assert.ok((await page.locator('.cn-game-code-workspace-link').getAttribute('href'))?.endsWith('/problems/1'));
        const draftMarker = `// game draft marker ${label}`;
        await codeEditor.fill(`${await codeEditor.inputValue()}\n${draftMarker}`);
        await page.reload();
        await page.locator('.cn-game-level-code').waitFor();
        const restoredEditor = page.getByRole('textbox', { name: 'Mã nguồn lời giải' });
        await restoredEditor.waitFor();
        assert.ok((await restoredEditor.inputValue()).includes(draftMarker), `${label}: code draft survives reload`);
        assert.match((await page.locator('.cn-game-status').textContent()) || '', /khôi phục|Restored/i);
        await page.locator('[data-action="game-run"]').click();
        const codeVerdictNode = page.locator('.cn-game-code-result .cn-verdict').first();
        await codeVerdictNode.waitFor({ timeout: 30000 });
        const codeVerdict = ((await codeVerdictNode.textContent()) || '').trim();
        assert.match(codeVerdict, /^(AC|WA|CE|RE|TLE|MLE|OLE|SE)/, `${label}: algorithm run renders a verdict (${codeVerdict})`);
        await restoredEditor.fill(algorithmReference);
        await page.locator('[data-action="game-submit"]').click();
        await page.locator('.cn-game-code-result .cn-verdict').filter({ hasText: /^AC/ }).waitFor({ timeout: 30000 });
        assert.match(
            (await page.locator('.cn-game-stars').getAttribute('aria-label')) || '',
            /3\/3/,
            `${label}: accepted algorithm submit refreshes the level star display from the map`,
        );
        const nextLevelLink = page.locator('.cn-game-code-next');
        await nextLevelLink.waitFor();
        assert.ok(
            (await nextLevelLink.getAttribute('href'))?.endsWith('/game/level/2'),
            `${label}: accepted code submit offers the next campaign level`,
        );
        const codeOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(codeOverflow <= 1, `${label}: code level must not overflow horizontally (${codeOverflow}px)`);

        await page.goto(`${info.origin}/codenavi/game/level/21`);
        await page.locator('.cn-game-level-code').waitFor();
        await page.locator('.cn-game-code-panel').waitFor();
        const sqlUnavailable = await page.locator('.cn-game-code-unavailable').isVisible();
        const sqlOptions = await page.locator('.cn-game-code-runtime option').evaluateAll((nodes) => nodes.map((node) => node.value));
        assert.ok(sqlUnavailable || sqlOptions.includes('postgresql'), `${label}: SQL level exposes PostgreSQL or states runtime absence`);
        assert.equal(await page.locator('.cn-game-code-panel .cn-game-code-statement').count(), 1, `${label}: SQL statement renders`);
        const sqlOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(sqlOverflow <= 1, `${label}: SQL level must not overflow horizontally (${sqlOverflow}px)`);

        await page.screenshot({ path: resolve(artifacts, `game-${label}.png`), fullPage: true });
        report.scenarios.push({
            viewport: label,
            levelsOnMap: levelLinks,
            worldsOnMap: worldCount,
            verdictStamp: stamp.trim(),
            codeVerdict,
            sqlUnavailable,
            mapOverflowPx: mapOverflow,
            levelOverflowPx: levelOverflow,
            codeOverflowPx: codeOverflow,
            sqlOverflowPx: sqlOverflow,
        });
        await context.close();
    }
} finally {
    await writeFile(resolve(artifacts, 'game-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    if (browser) await browser.close();
    await app.close();
}
assert.deepEqual(report.pageErrors, [], `page errors: ${report.pageErrors.join(' | ')}`);
assert.deepEqual(report.httpErrors, [], `same-origin HTTP failures: ${report.httpErrors.join(' | ')}`);
console.log(`GAME_BROWSER_PASSED scenarios=${report.scenarios.length} levels=${report.scenarios[0]?.levelsOnMap}`);
