/**
 * Game journey browser suite: the campaign map, a level, and the build → run → read the numeric
 * reason → rescue loop, on desktop and phone viewports. Follows the standalone harness style of
 * studio-browser.mjs: it boots the real app, drives a real Chromium, and writes an artifact report.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from '../../apps/api/src/app.ts';
import { ObjectId } from '../../apps/api/src/platform/store.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(process.env.CODENAVI_UI_ARTIFACTS || resolve(root, 'artifacts/ui'));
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

async function seedFinishedRecord(app, { uid, pid, stars, mode, runtimeId, revisionId, createdAt }) {
    await app.service.records.insertOne({
        _id: new ObjectId(),
        domainId: 'default',
        uid,
        pid,
        lang: runtimeId,
        code: '',
        status: 0,
        score: 0,
        time: 4,
        memory: 64,
        codenavi: {
            purpose: 'submit',
            lifecycle: 'finished',
            verdict: 'AC',
            reasonCode: 'AC',
            mode,
            runtimeId,
            revisionId,
            generation: 1,
            sequence: 1,
            stars,
            createdAt,
            updatedAt: createdAt,
        },
    });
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
        const initialWeeklyApi = await (await page.request.get(`${info.origin}/codenavi/api/v1/game/weekly`)).json();
        const weeklyCardInitial = page.locator('[data-testid="game-weekly-card"]');
        await weeklyCardInitial.waitFor();
        assert.match((await weeklyCardInitial.locator('.cn-game-panel-title').textContent()) || '', /Bảng xếp hạng tuần/);
        if (initialWeeklyApi.entries.length === 0) {
            assert.match((await weeklyCardInitial.locator('.cn-game-panel-empty').textContent()) || '', /Chưa có điểm tuần nào/);
        } else {
            assert.equal(await weeklyCardInitial.locator('tbody tr').count(), initialWeeklyApi.entries.length);
        }
        const mapOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(mapOverflow <= 1, `${label}: map must not overflow horizontally (${mapOverflow}px)`);

        const catalog = await (await page.goto(`${info.origin}/codenavi/api/v1/problems?mode=system_design`)).json();
        const sysId = catalog.items?.[0]?.problemId;
        assert.ok(sysId, `${label}: a system-design problem is required`);

        await page.goto(`${info.origin}/codenavi/game/level/${sysId}`);
        await page.locator('.cn-game-level').waitFor();
        await page.locator('.cn-sd-workbench').waitFor();
        assert.ok(await page.locator('.cn-game-quota-line').count(), `${label}: the daily budget line must exist in the DOM`);

        if (label === '390x844') {
            // Phone studio: one-screen locked shell, palette + inspector sheets.
            const phoneShell = await page.evaluate(() => {
                const doc = document.documentElement;
                const overlayOpen = (id) => {
                    const overlay = document.getElementById(id)?.closest('.cn-phone-sheet-overlay');
                    return overlay ? !overlay.hidden : false;
                };
                return {
                    scrollHeight: doc.scrollHeight,
                    innerHeight: window.innerHeight,
                    overflow: doc.scrollWidth - doc.clientWidth,
                    stageHeight: document.querySelector('.cn-sd-stage').getBoundingClientRect().height,
                    paletteOpen: overlayOpen('cn-sd-phone-palette'),
                    inspectorOpen: overlayOpen('cn-sd-phone-inspector'),
                };
            });
            assert.ok(phoneShell.scrollHeight <= phoneShell.innerHeight + 1, `${label}: phone studio must fit one screen (${phoneShell.scrollHeight} > ${phoneShell.innerHeight})`);
            assert.ok(phoneShell.overflow <= 1, `${label}: phone studio must not overflow horizontally (${phoneShell.overflow}px)`);
            assert.ok(phoneShell.stageHeight >= 500, `${label}: phone canvas must fill the board (${phoneShell.stageHeight}px)`);
            assert.equal(phoneShell.paletteOpen, false, `${label}: palette sheet starts closed`);
            assert.equal(phoneShell.inspectorOpen, false, `${label}: inspector sheet starts closed`);
            // The quota line lives in the goals body on phone: expand to reveal it.
            assert.equal(await page.locator('.cn-game-quota-line').isVisible(), false, `${label}: quota hides with the collapsed goals body`);
            await page.locator('.cn-game-brief-toggle').click();
            await page.locator('.cn-game-quota-line').waitFor({ state: 'visible' });
            assert.match((await page.locator('.cn-game-quota-line').textContent()) || '', /\d+\/\d+/, `${label}: expanded goals show the quota counter`);
            await page.locator('.cn-game-brief-toggle').click();
            await page.locator('.cn-game-brief-body-wrap').waitFor({ state: 'hidden' });
            await page.locator('[data-action="game-open-palette"]').click();
            const phonePaletteDialog = page.locator('#cn-sd-phone-palette');
            await phonePaletteDialog.waitFor();
            assert.equal(await phonePaletteDialog.getAttribute('aria-modal'), 'true');
            assert.ok(
                (await phonePaletteDialog.locator('.cn-sd-palette .cn-sd-comp-btn[data-component]').count()) > 0,
                `${label}: phone palette sheet hosts the existing palette`,
            );
            await phonePaletteDialog.locator('.cn-phone-sheet-close').click();
            await phonePaletteDialog.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('[data-action="game-open-palette"]').getAttribute('aria-expanded'), 'false');
            const selectedStrip = page.locator('.cn-sd-phone-selected');
            await selectedStrip.waitFor();
            await selectedStrip.click();
            const phoneInspectorDialog = page.locator('#cn-sd-phone-inspector');
            await phoneInspectorDialog.waitFor();
            assert.equal(await phoneInspectorDialog.getAttribute('aria-modal'), 'true');
            assert.equal(await phoneInspectorDialog.locator('.cn-sd-inspector').count(), 1, `${label}: inspector sheet hosts the existing inspector`);
            await page.keyboard.press('Escape');
            await phoneInspectorDialog.waitFor({ state: 'hidden' });
        }

        if (label !== '390x844') {
            // Desktop: an expanded hint panel must not hide the fresh result dock.
            const hintButton = page.locator('.cn-game-hint').first();
            await hintButton.click();
            await page.locator('.cn-game-hint-content').first().waitFor({ state: 'visible' });
        }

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
        const live = await page.locator('.cn-game-status-live[role="status"][aria-live="polite"]').count();
        assert.equal(live, 1, `${label}: the verdict needs a dedicated polite live region outside visual status`);
        if (label !== '390x844') {
            assert.equal(await page.locator('.cn-game-result-dock').isVisible(), true, `${label}: result dock appears after Run`);
            assert.equal(await page.locator('.cn-game-hint-content:visible').count(), 0, `${label}: open hint panels collapse so the result dock is unobstructed`);
        }

        if (label === '390x844') {
            // Phone hints live in a modal bottom sheet opened from the action bar.
            await page.locator('[data-action="game-open-hints"]').click();
            await page.locator('#cn-game-phone-hints').waitFor();
            assert.equal(await page.locator('#cn-game-phone-hints .cn-game-hints').count(), 1, `${label}: hints sheet hosts the existing hint panel`);
            assert.equal(await page.locator('.cn-game-level-head').evaluate((node) => Boolean(node.inert)), true, `${label}: hint sheet inerts the page header`);
        }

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
        if (label === '390x844') {
            assert.match(await page.locator('[data-action="game-open-hints"]').getAttribute('aria-label'), /\([12]\/3\)/, `${label}: hint badge count is exposed on the trigger label`);
            await page.locator('#cn-game-phone-hints .cn-phone-sheet-close').click();
            await page.locator('#cn-game-phone-hints').waitFor({ state: 'hidden' });
            assert.equal(await page.locator('.cn-game-hints').count(), 1, `${label}: hint panel returns to its single home node`);
            assert.equal(await page.locator('[data-action="game-open-hints"]').getAttribute('aria-expanded'), 'false');
        }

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
        const draftKeys = await page.evaluate(() =>
            Object.keys(localStorage).filter((key) => key.includes('codenavi:game:') && key.includes('draft')),
        );
        assert.ok(
            draftKeys.some(
                (key) =>
                    key.startsWith('codenavi:game:code:draft:v2:') &&
                    key.includes(':domain:') &&
                    key.includes(':uid:') &&
                    key.includes(':level:1:revision:') &&
                    key.endsWith(':runtime:javascript'),
            ),
            `${label}: code draft key must be scoped by domain/uid/revision/runtime (${draftKeys.join(', ')})`,
        );
        assert.equal(
            draftKeys.includes('codenavi:game:code:draft:1:javascript'),
            false,
            `${label}: legacy unscoped code draft key must not be written`,
        );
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
        const runSampleChips = page.locator('.cn-game-code-result .cn-sample-chip');
        await runSampleChips.first().waitFor();
        const chipClasses = await runSampleChips.evaluateAll((nodes) => nodes.map((node) => node.className));
        assert.ok(
            chipClasses.length >= 1 &&
                chipClasses.every(
                    (className) =>
                        className.includes('is-unknown') &&
                        !className.includes('is-pass') &&
                        !className.includes('is-fail'),
                ),
            `${label}: per-sample chips stay neutral without per-sample API results (${chipClasses.join(', ')})`,
        );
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

        // Community band reflects live /game/weekly and /game/profile projections after real AC work.
        const weekStart = new Date();
        const rev42 = await app.service.activeRevision('default', 42);
        await seedFinishedRecord(app, { uid: 880002, pid: 42, stars: 3, mode: 'system_design', runtimeId: 'sysdesign_sim', revisionId: rev42._id, createdAt: weekStart });
        await seedFinishedRecord(app, { uid: 880003, pid: 42, stars: 2, mode: 'system_design', runtimeId: 'sysdesign_sim', revisionId: rev42._id, createdAt: weekStart });
        // Positive control for badges: clear 5 distinct queue-topic levels so a real topic badge is earned.
        const campaignManifest = JSON.parse(readFileSync(resolve(root, 'content/game/campaign.json'), 'utf8'));
        const viewerUid = (await (await page.request.get(`${info.origin}/codenavi/api/v1/session`)).json()).user.id;
        const queueLevels = campaignManifest.levels
            .filter((entry) => Array.isArray(entry.topics) && entry.topics.includes('queue'))
            .slice(0, 5);
        assert.equal(queueLevels.length, 5, `${label}: campaign exposes at least 5 queue-topic levels`);
        for (const entry of queueLevels) {
            const mode = entry.pillar === 'system_design'
                ? 'system_design'
                : entry.pillar === 'design_pattern'
                  ? 'design_pattern'
                  : entry.pillar === 'sql'
                    ? 'sql_query'
                    : 'stdin_stdout';
            const rev = await app.service.activeRevision('default', Number(entry.levelId));
            await seedFinishedRecord(app, {
                uid: viewerUid,
                pid: Number(entry.levelId),
                stars: 2,
                mode,
                runtimeId: rev.manifest.runtimes[0],
                revisionId: rev._id,
                createdAt: weekStart,
            });
        }
        const weeklyApi = await (await page.request.get(`${info.origin}/codenavi/api/v1/game/weekly`)).json();
        const profileApi = await (await page.request.get(`${info.origin}/codenavi/api/v1/game/profile`)).json();
        assert.ok(weeklyApi.viewer && weeklyApi.viewer.points >= 3, `${label}: API weekly viewer reflects level 1 AC`);
        assert.ok(weeklyApi.totalPlayers >= 3, `${label}: weekly board includes seeded peers plus viewer`);

        await page.goto(`${info.origin}/codenavi/game`);
        await page.locator('.cn-game-map').waitFor();
        const meRow = page.locator('[data-testid="game-weekly-card"] tbody tr.cn-game-weekly-me').first();
        await meRow.waitFor();
        assert.equal((await meRow.locator('.cn-game-weekly-you').textContent())?.trim(), 'Bạn');
        assert.equal((await meRow.locator('td').nth(3).textContent())?.trim(), String(weeklyApi.viewer.points));
        const badgesCard = page.locator('[data-testid="game-badges-card"]');
        await badgesCard.waitFor();
        assert.ok(profileApi.badges.length > 0, `${label}: seeded queue clears earn at least one campaign badge`);
        assert.equal(await badgesCard.locator('.cn-game-badge-chip').count(), profileApi.badges.length);
        assert.match((await badgesCard.locator('.cn-game-panel-meta').textContent()) || '', new RegExp(`\\b${profileApi.badges.length}\\b`));
        const rankProgress = page.locator('[data-testid="game-rank-progress"]');
        await rankProgress.waitFor();
        if (profileApi.rankProgress?.nextRankId) {
            const rankBar = rankProgress.locator('[role="progressbar"]');
            assert.equal(await rankBar.getAttribute('aria-valuenow'), String(profileApi.totalStars));
            assert.ok(Number(await rankBar.getAttribute('aria-valuemax')) > Number(await rankBar.getAttribute('aria-valuemin')));
        }
        await page.locator('[data-testid="game-community"]').screenshot({ path: resolve(artifacts, `game-community-${label}.png`) });

        await page.evaluate(() => localStorage.setItem('codenavi.locale', 'en'));
        await page.goto(`${info.origin}/codenavi/game`);
        await page.locator('.cn-game-map').waitFor();
        await page.locator('[data-testid="game-weekly-card"]').waitFor();
        assert.equal((await page.locator('[data-testid="game-weekly-card"] .cn-game-panel-title').textContent())?.trim(), 'Weekly leaderboard');
        assert.equal((await badgesCard.locator('.cn-game-panel-title').textContent())?.trim(), 'Campaign badges');
        const communityTextEn = (await page.locator('[data-testid="game-community"]').textContent()) || '';
        assert.ok(!/game\.(weekly|badges|badgeTier)\./.test(communityTextEn), `${label}: community band renders no raw i18n keys in English`);
        const communityOverflowEn = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(communityOverflowEn <= 1, `${label}: community band in English must not overflow horizontally (${communityOverflowEn}px)`);
        await page.evaluate(() => localStorage.setItem('codenavi.locale', 'vi'));

        // Regression: after a solution hint caps a 3-star level to 1 star, reloading the level
        // must keep showing the engine-star cost notice rather than claiming the level started at <=1 star.
        const rev53 = await app.service.activeRevision('default', 53);
        assert.ok(rev53, `${label}: pattern level 53 seeded`);
        const sessionJson = await (await page.request.get(`${info.origin}/codenavi/api/v1/session`)).json();
        const postHeaders = {
            Origin: info.origin,
            'X-CodeNavi-CSRF': sessionJson.csrfToken,
            'Content-Type': 'application/json',
        };
        const submit53 = await page.request.post(`${info.origin}/codenavi/api/v1/game/runs`, {
            headers: postHeaders,
            data: {
                levelId: 53,
                topology: rev53.manifest.referenceSolutions.javascript,
                runtimeId: 'javascript',
                revisionId: rev53._id,
                idempotencyKey: randomUUID(),
            },
        });
        assert.equal(submit53.status(), 202, `${label}: pattern 53 submit accepted`);
        const submit53Json = await submit53.json();
        let finished53 = null;
        const pollDeadline = Date.now() + 25000;
        while (Date.now() < pollDeadline) {
            const pollRes = await page.request.get(`${info.origin}/codenavi/api/v1/submissions/${submit53Json.recordId}`);
            const body = await pollRes.json();
            if (body.lifecycle === 'finished') {
                finished53 = body;
                break;
            }
            await page.waitForTimeout(100);
        }
        assert.equal(finished53?.verdict, 'AC', `${label}: pattern 53 reference solution earns AC`);
        const hintRes = await page.request.post(`${info.origin}/codenavi/api/v1/game/hints`, {
            headers: postHeaders,
            data: { levelId: 53, tier: 'solution' },
        });
        assert.equal(hintRes.status(), 200, `${label}: solution hint opens on pattern level 53`);
        const hintJson = await hintRes.json();
        assert.equal(hintJson.stars, 1, `${label}: server caps effective stars to 1 after solution hint`);

        await page.goto(`${info.origin}/codenavi/game/level/53`);
        await page.locator('.cn-game-hints').waitFor();
        await page.locator('[data-testid="hint-cap-warning"]').filter({ hasText: /\S/ }).waitFor();
        const warningAfterCap = (await page.locator('[data-testid="hint-cap-warning"]').textContent()) || '';
        assert.match(warningAfterCap, /chỉ tính tối đa 1 sao/, `${label}: post-cap reload keeps engine-star cap notice, got "${warningAfterCap}"`);
        assert.doesNotMatch(warningAfterCap, /không làm giảm thêm sao/);
        assert.match((await page.locator('.cn-game-stars').getAttribute('aria-label')) || '', /1\/3$/, `${label}: displayed level stars remain capped at 1/3`);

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
            weeklyViewerPoints: weeklyApi.viewer.points,
            badgeCount: profileApi.badges.length,
            communityOverflowEnPx: communityOverflowEn,
            hintWarningAfterCap: warningAfterCap,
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
