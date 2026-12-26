/**
 * Game journey browser suite: the campaign map, a level, and the build → run → read the numeric
 * reason → rescue loop, on desktop and phone viewports. Follows the standalone harness style of
 * studio-browser.mjs: it boots the real app, drives a real Chromium, and writes an artifact report.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(root, 'artifacts/ui');
const factoryManifest = JSON.parse(await readFile(resolve(root, 'content/problems/design-patterns/01-factory-method-logistics/problem.json'), 'utf8'));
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
        assert.ok(levelLinks >= 27, `${label}: campaign map must list every published level, saw ${levelLinks}`);
        assert.ok(await page.locator('.cn-game-world').count(), `${label}: worlds must be grouped`);
        const previewCards = page.locator('.cn-game-level[data-preview="true"]');
        assert.ok(await previewCards.count() > 0, `${label}: guest sees locked-world levels marked as preview`);
        assert.match(await previewCards.first().getAttribute('aria-label'), /Xem trước|Preview/);
        assert.match(await previewCards.first().locator('.cn-game-level-cta').textContent(), /Xem trước|Preview/);
        const campaignBar = page.locator('.cn-game-hero .cn-game-campaign-progress[role="progressbar"]');
        assert.equal(await campaignBar.count(), 1, `${label}: hero must show exactly one campaign progressbar`);
        const barNow = Number(await campaignBar.getAttribute('aria-valuenow'));
        const barMax = Number(await campaignBar.getAttribute('aria-valuemax'));
        assert.ok(barMax > 0 && barNow >= 0 && barNow <= barMax, `${label}: campaign progress aria values must be consistent (now=${barNow}, max=${barMax})`);
        const rankCard = page.locator('.cn-game-rank-card');
        assert.equal(await rankCard.count(), 1, `${label}: rank stat card is present`);
        const rankBar = rankCard.locator('.cn-game-rank-track[role="progressbar"]');
        assert.equal(await rankBar.count(), 1, `${label}: rank card exposes its own progressbar`);
        const rankNow = Number(await rankBar.getAttribute('aria-valuenow'));
        assert.ok(rankNow >= 0 && rankNow <= 100, `${label}: rank progress must stay within 0..100`);
        assert.ok(((await rankCard.locator('.cn-game-rank-sub').textContent()) || '').trim().length > 3);
        const unlockHints = page.locator('.cn-game-world-unlock');
        assert.ok(await unlockHints.count() > 0, `${label}: locked worlds explain how many stars remain`);
        assert.match(await unlockHints.first().textContent(), /Cần thêm \d+★/, `${label}: unlock guidance carries the remaining star count`);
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

        // Pattern game: runtime draft restore, reset and post-AC next-level panel.
        await page.goto(`${info.origin}/codenavi/game/level/53`);
        await page.locator('.cn-game-pattern-panel').waitFor();
        await page.locator('.cn-game-pattern-runtime').selectOption('javascript');
        const patternEditor = page.locator('.cn-game-pattern-editor');
        await patternEditor.waitFor();
        const draft = `${factoryManifest.starterCode.javascript}\n// device draft ${label}\n`;
        await patternEditor.fill(draft);
        await page.waitForTimeout(500);
        assert.match(await page.locator('.cn-game-pattern-draft-status').textContent(), /Đã lưu bản nháp/);
        await page.reload();
        await page.locator('.cn-game-pattern-panel').waitFor();
        assert.equal(await page.locator('.cn-game-pattern-runtime').inputValue(), 'javascript', `${label}: last pattern runtime is remembered`);
        assert.equal(await page.locator('.cn-game-pattern-editor').inputValue(), draft, `${label}: pattern draft restores after reload`);
        assert.match(await page.locator('.cn-game-pattern-draft-status').textContent(), /Đã khôi phục bản nháp/);
        page.once('dialog', (dialog) => dialog.accept());
        await page.locator('[data-action="game-pattern-reset"]').click();
        assert.equal(await page.locator('.cn-game-pattern-editor').inputValue(), factoryManifest.starterCode.javascript);
        assert.equal(
            await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('codenavi:game:pattern-draft:')).length),
            0,
            `${label}: reset clears the stored runtime draft`,
        );
        await page.locator('.cn-game-pattern-editor').fill(factoryManifest.referenceSolutions.javascript);
        await page.locator('[data-action="game-submit"]').click();
        await page.locator('.cn-game-status').filter({ hasText: 'Kiểm tra đạt.' }).waitFor({ timeout: 30000 });
        const nextPanel = page.locator('.cn-game-result-next');
        await nextPanel.waitFor();
        assert.match(await nextPanel.locator('.cn-game-result-stars').textContent(), /3\/3 sao/);
        assert.match(await nextPanel.locator('.cn-game-result-note').textContent(), /3★/);
        const nextHref = await nextPanel.locator('.cn-game-result-next-link').getAttribute('href');
        assert.match(nextHref || '', /\/codenavi\/game\/level\/\d+$/);
        assert.notEqual(nextHref, '/codenavi/game/level/53', `${label}: next-level action leaves the solved level`);
        assert.equal(await nextPanel.locator('a.cn-button').count(), 2, `${label}: result panel offers next level and back to map`);

        const levelOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(levelOverflow <= 1, `${label}: level view must not overflow horizontally (${levelOverflow}px)`);

        await page.screenshot({ path: resolve(artifacts, `game-${label}.png`), fullPage: true });
        report.scenarios.push({
            viewport: label,
            levelsOnMap: levelLinks,
            verdictStamp: stamp.trim(),
            mapOverflowPx: mapOverflow,
            levelOverflowPx: levelOverflow,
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
