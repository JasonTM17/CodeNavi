/**
 * Modular E2E suite: contest (2 scenarios).
 */
export async function runContestSuite(ctx) {
    const {
        assert, app, base, origin, browser, desktop, state, algoManifest,
        check, snapshot, noOverflow, openPage, attachInterceptor,
    } = ctx;

    await check('REAL ACM contest creation, registration, algorithm scoring and scoreboard UI', async () => {
        const page = await openPage(desktop, '/contests');
        const inputValue = (offsetMs) => {
            // Contest datetime-local inputs are explicitly Vietnam time (UTC+7).
            const d = new Date(Date.now() + offsetMs + 7 * 60 * 60 * 1000);
            const pad = (n) => String(n).padStart(2, '0');
            return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
        };
        const title = `E2E ACM Cup ${Date.now()}`;
        await page.locator('.cn-contest-create summary').click();
        await page.locator('#cn-overlay-root .cn-modal-backdrop').waitFor();
        assert.equal(await page.locator('#cn-overlay-root .cn-modal-backdrop').count(), 1, 'contest modal mounts in token-scoped overlay root');
        assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'contest modal makes the background main inert');
        assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'contest modal locks background scroll');
        const modalBg = await page.locator('#cn-overlay-root .cn-contest-modal').evaluate((node) => getComputedStyle(node).backgroundColor);
        assert.notEqual(modalBg, 'rgba(0, 0, 0, 0)', 'contest modal inherits design-system panel background');
        assert.equal(await page.locator('.cn-contest-modal').getAttribute('aria-labelledby'), 'cn-contest-modal-title');
        assert.match(await page.locator('.cn-contest-time-hint').textContent(), /UTC\+7/);
        assert.match(await page.getByLabel('Bắt đầu', { exact: true }).getAttribute('aria-describedby'), /cn-contest-time-hint/);
        await page.getByLabel('Tên contest', { exact: true }).fill(title);
        await page.getByLabel('Mã bài (phân tách bằng dấu phẩy)', { exact: true }).fill('8');
        const startWall = inputValue(-60 * 60000);
        const endWall = inputValue(120 * 60000);
        await page.getByLabel('Bắt đầu', { exact: true }).fill(startWall);
        await page.getByLabel('Kết thúc', { exact: true }).fill(endWall);
        await page.getByLabel('Phạt mỗi lượt sai (phút)', { exact: true }).fill('20');
        const contestPosts = () => state.posts.filter((post) => post.path === '/contests').length;
        const beforeInvalid = contestPosts();
        // Client validation matches server rules: freeze must be strictly before end.
        await page.getByLabel('Đóng bảng điểm (tuỳ chọn)', { exact: true }).fill(endWall);
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.locator('.cn-field-error').filter({ hasText: 'trước khi kết thúc' }).waitFor();
        assert.equal(await page.locator('.cn-contest-modal').count(), 1, 'invalid freeze keeps modal open');
        assert.equal(contestPosts(), beforeInvalid, 'invalid freeze must not POST');
        await page.getByLabel('Đóng bảng điểm (tuỳ chọn)', { exact: true }).fill('');
        // Minimum duration is 5 minutes.
        await page.getByLabel('Kết thúc', { exact: true }).fill(inputValue(-58 * 60000));
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.locator('.cn-field-error').filter({ hasText: '5 phút' }).waitFor();
        assert.equal(contestPosts(), beforeInvalid, 'too-short window must not POST');
        await page.getByLabel('Kết thúc', { exact: true }).fill(endWall);
        await page.getByRole('button', { name: 'Tạo contest', exact: true }).click();
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        const createdPost = state.posts.filter((post) => post.path === '/contests').at(-1);
        assert.equal(createdPost.body.startAt, new Date(`${startWall}:00+07:00`).toISOString(), 'wall time is parsed as UTC+7');
        assert.equal(createdPost.body.endAt, new Date(`${endWall}:00+07:00`).toISOString());
        const contestUrl = page.url();

        await page.goto(`${origin}${base}/contests`);
        await page.locator('.cn-contest-section > .cn-kpi-grid .cn-kpi-card').first().waitFor();
        assert.equal(await page.locator('.cn-contest-section > .cn-kpi-grid .cn-kpi-card').count(), 4, 'contest list shows overview KPI cards');
        await page.goto(contestUrl);
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        assert.equal(await page.locator('.cn-contest-tabs [role="tab"][aria-selected="true"]').getAttribute('tabindex'), '0');
        assert.equal(await page.locator('.cn-contest-tabs [role="tab"][aria-selected="false"]').first().getAttribute('tabindex'), '-1');

        await page.getByRole('button', { name: 'Đăng ký thi', exact: true }).click();
        await page.getByText('Đã đăng ký', { exact: true }).waitFor();

        await page.goto(`${origin}${base}/problems/8`);
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript');
        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(algoManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();

        await page.goto(contestUrl);
        await page.locator('.cn-countdown').first().waitFor();
        await page.locator('#cn-contest-tab-scoreboard').click();
        await page.locator('.cn-score-cell.solved').filter({ hasText: 'AC/1' }).waitFor();
        await page.getByText(/được tính lại từ \d+ bài nộp/).waitFor();

        await page.locator('#cn-contest-tab-clarifications').click();
        assert.equal(await page.locator('#cn-contest-panel-overview').isHidden(), true, 'inactive contest panels are hidden');
        await page.getByPlaceholder('Nhập câu hỏi công khai cho ban tổ chức…').fill('Test hidden có thay đổi không?');
        await page.getByRole('button', { name: 'Gửi giải đáp', exact: true }).click();
        await page.getByText('Test hidden có thay đổi không?', { exact: true }).waitFor();
        await page.getByPlaceholder('Trả lời công khai…').fill('Không, test giữ nguyên trong suốt contest.');
        await page.getByRole('button', { name: 'Trả lời', exact: true }).click();
        await page.getByText('Không, test giữ nguyên trong suốt contest.', { exact: true }).waitFor();

        await noOverflow(page);
        await snapshot(page, '1440-contest-scoreboard-light');

        await page.goto(`${origin}${base}/leaderboard`);
        await page.getByRole('heading', { name: 'Bảng xếp hạng luyện tập', exact: true }).waitFor();
        await page.getByText('Dev Engineer', { exact: true }).first().waitFor();
        await page.getByText(/được tính lại từ \d+ bài nộp/).waitFor();
        await page.locator('.cn-leader-podium .cn-podium-card').first().waitFor();
        assert.ok(await page.locator('.cn-leader-podium .cn-podium-card').count() >= 1, 'leaderboard shows a top-contestant podium');
        assert.ok(await page.locator('.cn-rank-badge.is-top').count() >= 1, 'leaderboard ranks use badge styling');
        await noOverflow(page);
        await snapshot(page, '1440-leaderboard-light');
        await page.close();
    });

    await check('contest freeze banner + post-freeze submit leaves the public score cell unchanged; detail tabs arrow-navigable; back link', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '');
            const now = Date.now();
            const iso = (ms) => new Date(ms).toISOString();
            const title = 'E2E Freeze ' + now;
            const created = await page.evaluate(async (payload) => {
                const s = await fetch('/codenavi/api/v1/auth/session').then((r) => r.json());
                const res = await fetch('/codenavi/api/v1/contests', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify(payload),
                });
                return { status: res.status, body: await res.json() };
            }, {
                title,
                problemIds: [8, 9],
                startAt: iso(now - 2 * 3600e3),
                endAt: iso(now + 2 * 3600e3),
                freezeAt: iso(now - 60e3),
                penaltyMinutes: 20,
            });
            assert.equal(created.status, 201);
            const contestId = created.body.contestId;
            await app.store.collection('codenavi.contest.registrations').insertOne({
                domainId: 'default',
                contestId,
                uid: 1,
                displayName: 'Dev Engineer',
                joinedAt: new Date(now - 2 * 3600e3),
            });
            // Full record shape (publicRecord DTO requires revisionId/runtimeId/mode/
            // generation/sequence) so later GET /submissions listings stay 200.
            const recordBase = {
                domainId: 'default',
                uid: 1,
                code: 'fixture',
                status: 1,
                time: 4.5,
                memory: 12000,
            };
            const codenaviBase = (pid, createdAt) => ({
                revisionId: '00000000-0000-4000-8000-' + String(pid).padStart(12, '0'),
                runtimeId: 'javascript',
                mode: 'function',
                purpose: 'submit',
                lifecycle: 'finished',
                verdict: 'AC',
                generation: 1,
                sequence: 1,
                createdAt,
                updatedAt: createdAt,
            });
            await app.store.collection('records').insertOne({
                _id: crypto.randomUUID(),
                ...recordBase,
                pid: 8,
                codenavi: codenaviBase(8, new Date(now - 2 * 3600e3 + 30 * 60e3)), // pre-freeze AC
            });
            await app.store.collection('records').insertOne({
                _id: crypto.randomUUID(),
                ...recordBase,
                pid: 9, // second contest problem: a post-freeze AC is frozen OUT of the public cell
                codenavi: codenaviBase(9, new Date(now - 30e3)), // after freezeAt
            });
            await page.goto(origin + base + '/contests/' + contestId);
            await page.getByRole('heading', { name: title, exact: true }).waitFor();
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isHidden(), true, 'scoreboard starts hidden behind its tab');
            await page.locator('#cn-contest-tab-scoreboard').click();
            const banner = page.locator('.cn-contest-freeze');
            await banner.waitFor();
            assert((await banner.textContent()).includes('đang đóng'), 'freeze banner visible with fixture freezeAt');
            assert.equal(await page.locator('.cn-back-link').getAttribute('href'), base + '/contests', 'back link to the contest list');
            const tabOverview = page.locator('#cn-contest-tab-overview');
            await tabOverview.click();
            await tabOverview.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.locator('#cn-contest-tab-problems').getAttribute('aria-selected'), 'true');
            await page.keyboard.press('End');
            assert.equal(await page.locator('#cn-contest-tab-clarifications').getAttribute('aria-selected'), 'true');
            await page.keyboard.press('Home');
            assert.equal(await tabOverview.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-contest-panel-overview').isVisible(), true);
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isHidden(), true, 'inactive tabpanel hidden from a11y tree');
            await page.locator('#cn-contest-tab-scoreboard').click();
            assert.equal(await page.locator('#cn-contest-panel-scoreboard').isVisible(), true, 'scoreboard tabpanel activates on click');
            await page.locator('.cn-score-cell.solved').filter({ hasText: 'AC/1' }).waitFor();
            const cells = page.locator('.cn-score-cell');
            assert.equal(await cells.count(), 2, 'one score cell per contest problem');
            assert.equal(await cells.nth(0).textContent(), 'AC/1', 'pre-freeze AC counts');
            assert.equal(await cells.nth(1).textContent(), '—', 'post-freeze submit must not change the public #9 cell');
            const full = await page.evaluate(async (id) => {
                const res = await fetch('/codenavi/api/v1/contests/' + id + '/scoreboard?full=true');
                return res.json();
            }, contestId);
            assert.equal(full.frozen, false);
            assert.equal(full.rows[0].solved, 2, 'full staff projection includes the post-freeze AC');
            assert.equal(full.rows[0].problems['9'].solved, true, 'full view sees the post-freeze AC on #9');
            assert.equal(full.rows[0].problems['9'].attempts, 1);
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });
}
