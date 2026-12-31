/**
 * Modular E2E suite: auth (6 scenarios).
 */
export async function runAuthSuite(ctx) {
    const {
        assert, authInfo, base, origin, browser, state, resetTokens, emailTokens,
        check, noOverflow, observePage, openPage, settleFrontend, attachInterceptor,
    } = ctx;

    await check('fresh learner session sees empty states on /history, /leaderboard and /contests', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/auth/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner', id: 29, name: 'Học viên Mới' }),
                });
            });
            await page.close();

            const history = await openPage(context, '/history', 'Học viên Mới');
            await history.getByRole('heading', { name: 'Bạn chưa có bài nộp', exact: true }).waitFor();
            await noOverflow(history);
            await history.close();

            const leaderboard = await openPage(context, '/leaderboard', 'Học viên Mới');
            await leaderboard.getByRole('heading', { name: 'Chưa có dữ liệu xếp hạng', exact: true }).waitFor();
            await noOverflow(leaderboard);
            await leaderboard.close();

            const contests = await openPage(context, '/contests', 'Học viên Mới');
            await contests.getByRole('heading', { name: 'Chưa có contest nào', exact: true }).waitFor();
            assert.equal(await contests.locator('.cn-contest-create').count(), 0, 'Learner must not see the contest creation panel');
            await noOverflow(contests);
            await contests.close();
        } finally {
            await context.close();
        }
    });

    await check('/account real register, logout, password rotation and login flow works on desktop and 390px', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('/leaderboard')}`);
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();
            await page.locator('.cn-auth-intro').waitFor();
            assert.equal(await page.locator('.cn-auth-points li').count(), 4, 'auth intro presents the four pillars');
            await noOverflow(page);
            await page.setViewportSize({ width: 390, height: 844 });
            await settleFrontend(page);
            await noOverflow(page);
            assert.equal(await page.locator('.cn-auth-title').isVisible(), true, 'auth h1 stays visible on mobile');
            await page.setViewportSize({ width: 1440, height: 1000 });

            const username = `e2e-user-${Date.now().toString(36)}`;
            const password = 'e2e first password long enough';
            const replacement = 'e2e replacement password long enough';
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel('Tên hiển thị').fill('E2E Learner');
            await page.getByLabel(/Mật khẩu mới/).fill(password);
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/leaderboard$`));
            await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('/problems/1')}`);
            await page.getByRole('heading', { name: 'E2E Learner', exact: true }).waitFor();
            await page.getByLabel('Mật khẩu hiện tại').fill(password);
            await page.getByLabel(/Mật khẩu mới/).fill(replacement);
            await page.getByRole('button', { name: 'Đổi mật khẩu', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill('e2e wrong password');
            state.failedLoginExpected = true;
            try {
                await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
                await page.locator('#cn-notice:not([hidden])').filter({ hasText: 'Tên đăng nhập hoặc mật khẩu không đúng.' }).waitFor();
            } finally {
                state.failedLoginExpected = false;
            }
            assert.equal(await page.locator('#cn-notice').evaluate((node) => node.classList.contains('error')), true);
            const failedPassword = page.getByLabel(/^Mật khẩu/);
            assert.equal(await failedPassword.getAttribute('aria-invalid'), 'true', 'failed login marks the password field invalid');
            const errorId = await failedPassword.getAttribute('aria-describedby');
            assert.ok(errorId, 'failed login associates the field with its error message');
            const fieldError = page.locator(`#${errorId}`);
            await fieldError.waitFor();
            assert.match(await fieldError.textContent(), /Tên đăng nhập hoặc mật khẩu không đúng\./);
            assert.equal(await failedPassword.evaluate((node) => document.activeElement === node), true, 'focus moves to the invalid field');
            assert.equal(await page.getByRole('button', { name: 'Đăng nhập', exact: true }).isEnabled(), true);
            assert.equal(new URL(page.url()).pathname, `${base}/account`);

            await failedPassword.fill(replacement);
            assert.equal(await failedPassword.getAttribute('aria-invalid'), null, 'editing clears the field error state');
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/problems/1$`));
            await page.locator('#cn-account').filter({ hasText: 'E2E Learner' }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            await page.goto(`${authInfo.origin}${base}/account?next=${encodeURIComponent('//evil.example')}`);
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill(replacement);
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('/account forgot/reset browser flow uses single-use token end-to-end', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            const username = `e2e-reset-${Date.now().toString(36)}`;
            const password = 'e2e reset original password';
            const replacement = 'e2e reset replacement password';
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel('Tên hiển thị').fill('Reset Learner');
            await page.getByLabel(/Mật khẩu mới/).fill(password);
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Đăng xuất', exact: true }).click();
            await page.getByRole('heading', { name: 'Đăng nhập hoặc tạo tài khoản', exact: true }).waitFor();

            // Forgot mode hides the password field and returns a uniform anti-enumeration notice.
            await page.getByRole('button', { name: 'Quên mật khẩu?', exact: true }).click();
            assert.equal(await page.getByLabel(/^Mật khẩu/).count(), 0, 'forgot mode must not render a password field');
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByRole('button', { name: 'Gửi hướng dẫn đặt lại', exact: true }).click();
            await page.getByText('Nếu tài khoản tồn tại, hướng dẫn đặt lại mật khẩu đã được gửi.', { exact: true }).waitFor();
            assert.equal(resetTokens.filter((entry) => entry.username === username).length, 1, 'exactly one reset token delivered');
            const { token } = resetTokens.find((entry) => entry.username === username);

            // Reset form is driven by the token URL parameter; success returns to the sign-in view.
            await page.goto(`${authInfo.origin}${base}/account?reset=${token}`);
            await page.getByRole('heading', { name: 'Đặt lại mật khẩu', exact: true }).waitFor();
            await page.getByLabel(/Mật khẩu mới/).fill(replacement);
            await page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
            await page.getByText('Mật khẩu đã được đặt lại. Hãy đăng nhập bằng mật khẩu mới.', { exact: true }).waitFor();
            await page.waitForURL(new RegExp(`${base}/account$`), { timeout: 15000 });

            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/^Mật khẩu/).fill(replacement);
            await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));
            await page.locator('#cn-account').filter({ hasText: 'Reset Learner' }).waitFor();

            // Replaying the same reset link is single-use fenced at the server.
            await page.goto(`${authInfo.origin}${base}/account?reset=${token}`);
            await page.getByLabel(/Mật khẩu mới/).fill('e2e third password long enough');
            state.resetReplayExpected = true;
            await page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true }).click();
            await page.getByText(/INVALID_RESET_TOKEN|invalid|không hợp lệ/i).waitFor();
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('/account email verification browser flow end-to-end', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await context.newPage();
            observePage(page);
            const username = `e2e-verify-${Date.now().toString(36)}`;
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByRole('button', { name: 'Chưa có tài khoản? Đăng ký', exact: true }).click();
            await page.getByLabel('Tên đăng nhập').fill(username);
            await page.getByLabel(/Mật khẩu mới/).fill('e2e verify password long');
            await page.getByRole('button', { name: 'Tạo tài khoản', exact: true }).click();
            await page.waitForURL(new RegExp(`${base}/history$`));

            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByText('Chưa có email nào cho tài khoản này.', { exact: true }).waitFor();
            await page.getByLabel('Email khôi phục').fill('verify@example.com');
            await page.getByRole('button', { name: 'Lưu email', exact: true }).click();
            await page.getByText('Email chưa được xác nhận.', { exact: true }).waitFor();

            await page.getByRole('button', { name: 'Gửi email xác nhận', exact: true }).click();
            await page.getByText('Liên kết xác nhận đã được gửi tới email của bạn.', { exact: true }).waitFor();
            assert.equal(emailTokens.filter((entry) => entry.username === username).length, 1, 'exactly one verification token delivered');
            const { token } = emailTokens.find((entry) => entry.username === username);

            await page.goto(`${authInfo.origin}${base}/account?verify=${token}`);
            await page.getByText('Email đã được xác nhận thành công.', { exact: true }).waitFor();
            await page.getByRole('button', { name: 'Về trang tài khoản', exact: true }).click();
            await page.getByText('Email đã được xác nhận.', { exact: true }).waitFor();
            await page.goto(`${authInfo.origin}${base}/account`);
            await page.getByText('Email đã được xác nhận.', { exact: true }).waitFor();
            assert.equal(await page.getByLabel('Email khôi phục').inputValue(), 'verify@example.com');

            // Replaying the verification link surfaces the invalid-token message.
            state.verifyReplayExpected = true;
            await page.goto(`${authInfo.origin}${base}/account?verify=${token}`);
            await page.getByText(/không hợp lệ|invalid/i).waitFor();
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('onboarding tour starts for a zero-submission account, sets codenavi.toured and never returns', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            let page = await openPage(context, '');
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/auth/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner', id: 29, name: 'Học viên Mới' }),
                });
            });
            await page.close();
            page = await openPage(context, '', 'Học viên Mới');
            // The pre-switch load ran as Dev Engineer (who has real submissions), which
            // silently sets the scoped tour flag - clear every coded tour flag so the
            // learner boot can start the tour.
            await page.evaluate(() => {
                for (const key of Object.keys(localStorage)) {
                    if (key.startsWith('codenavi.toured')) localStorage.removeItem(key);
                }
            });
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Mới' }).waitFor();
            await page.locator('.cn-table tbody tr').first().waitFor();
            const card = page.locator('#cn-tour .cn-tour-card');
            await card.waitFor({ state: 'visible' });
            assert.equal(await page.locator('.cn-tour-progress').textContent(), '1/4');
            assert.equal(await page.locator('#cn-tour-title').textContent(), 'Bắt đầu nhanh với CodeNavi');
            assert.equal(await card.evaluate((node) => node.contains(document.activeElement)), true, 'tour moves keyboard focus into its dialog card');
            assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('codenavi.toured')).length), 0, 'no dismissal flag is stored until dismissed');
            await page.getByRole('button', { name: 'Bỏ qua', exact: true }).click();
            await card.waitFor({ state: 'hidden' });
            const touredFlag = await page.evaluate(() => {
                const keys = Object.keys(localStorage).filter((key) => key.startsWith('codenavi.toured'));
                return {
                    keys,
                    legacy: localStorage.getItem('codenavi.toured'),
                    values: keys.map((key) => localStorage.getItem(key)),
                };
            });
            assert.equal(touredFlag.keys.length, 1, 'dismissal is stored under one per-account key');
            assert.match(touredFlag.keys[0], /^codenavi\.toured:[^:]+:\d+$/, 'the flag is scoped to domain and user id');
            assert.deepEqual(touredFlag.values, ['1'], 'the scoped flag records the dismissal');
            assert.equal(touredFlag.legacy, null, 'the legacy global flag is never written again');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Mới' }).waitFor();
            await page.locator('.cn-table tbody tr').first().waitFor();
            assert.equal(await page.locator('#cn-tour').count(), 0, 'tour must never return once toured');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('profile strip renders streak + badges on /history and /leaderboard', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        state.historyMockMode = true;
        try {
            const page = await openPage(context, '/history');
            const strip = page.locator('.cn-profile-strip');
            await strip.waitFor();
            assert.equal(await strip.locator('.cn-strip-stat').count(), 5);
            assert.equal(await strip.locator('.cn-badge').count(), 4);
            assert.equal(await strip.locator('.cn-badge[data-badge="first-ac"]').getAttribute('data-earned'), 'true');
            assert.match((await strip.locator('.cn-strip-stat strong').first().textContent()) || '', /🔥 \d+/);
            await noOverflow(page);
            const stripRequests = [];
            page.on('request', (request) => {
                const url = new URL(request.url());
                if (
                    url.pathname === `${base}/api/v1/submissions` ||
                    url.pathname === `${base}/api/v1/catalog/problems` ||
                    (url.pathname === `${base}/api/v1/leaderboard` && url.searchParams.get('limit') === '100')
                ) {
                    stripRequests.push(`${url.pathname}${url.search}`);
                }
            });
            // In-place navigation keeps the page module/cache alive (a full reload would reset it).
            await page.locator('.cn-nav a[data-nav="leaderboard"]').click();
            await page.locator('.cn-leaderboard-section .cn-strip-stat').first().waitFor();
            assert.equal(await strip.locator('.cn-badge').count(), 4);
            assert.deepEqual(
                stripRequests,
                [],
                `profile strip must reuse its session cache across History/Leaderboard, got ${stripRequests.join(', ')}`,
            );
            await noOverflow(page);
            await page.close();
        } finally {
            state.historyMockMode = false;
            await context.close();
        }
    });
}
