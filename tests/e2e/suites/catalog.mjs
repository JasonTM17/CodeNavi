/**
 * Modular E2E suite: catalog.
 */
export async function runCatalogSuite(ctx) {
    const {
        assert, base, origin, browser, desktop, state, errors,
        check, snapshot, noOverflow, observePage, openPage, settleFrontend, attachInterceptor,
    } = ctx;
    let catalog;

    await check('1440px real 99-problem catalog, filters, empty state and track tabs', async () => {
        catalog = await openPage(desktop, '');
        await catalog.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        assert.equal(await catalog.locator('.cn-table tbody tr').count(), 20);
        assert.equal(await catalog.locator('.cn-nav a[data-nav=practice]').getAttribute('href'), base);
        await noOverflow(catalog);
        await snapshot(catalog, '1440-catalog-light');

        // Phase 3: `Dạng bài` moved behind `Lọc thêm` (the track tabs own the
        // pillar), so open the advanced row before choosing the sub-mode.
        await catalog.getByRole('button', { name: 'Lọc thêm', exact: true }).click();
        await catalog.locator('#cn-catalog-advanced-filters').waitFor({ state: 'visible' });
        await catalog.getByRole('combobox', { name: 'Dạng bài', exact: true }).selectOption('sql_query');
        await catalog.waitForFunction(() => document.querySelectorAll('.cn-table tbody tr').length === 20);
        await catalog.locator('.cn-table tbody tr[data-mode="sql_query"]').first().waitFor();

        await catalog.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('missing-e2e-title');
        await catalog.getByRole('heading', { name: 'Chưa có bài phù hợp' }).waitFor();
        await catalog.close();
    });

    await check('catalog "Recommended for you" shows explainable distinct cards and navigates to the chosen problem', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            const section = page.locator('.cn-rec-section:not([hidden])');
            await section.waitFor();
            assert.equal(await section.getAttribute('aria-labelledby'), 'cn-rec-title');
            assert.equal(await page.locator('#cn-rec-title').textContent(), 'Đề xuất cho bạn');
            assert.ok(((await page.locator('.cn-rec-sub').textContent()) || '').length > 10);
            const cards = section.locator('.cn-rec-card');
            const count = await cards.count();
            assert.ok(count >= 1 && count <= 3, `expected 1..3 recommendation cards, got ${count}`);
            const ids = await cards.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-rec-problem')));
            assert.equal(new Set(ids).size, ids.length, 'recommendation cards must be distinct problems');
            for (let i = 0; i < count; i += 1) {
                const card = cards.nth(i);
                const id = await card.getAttribute('data-rec-problem');
                assert.equal(await card.getAttribute('href'), `${base}/problems/${id}`);
                assert.equal(await card.locator('.cn-rec-arrow').getAttribute('aria-hidden'), 'true');
                assert.match(await card.locator('.cn-rec-title').textContent(), new RegExp(`^${id}\\. `));
                assert.ok(((await card.locator('.cn-rec-reason').textContent()) || '').trim().length > 5);
            }
            await noOverflow(page);
            await cards.first().click();
            await page.waitForURL(new RegExp(`/codenavi/problems/${ids[0]}$`));
            await page.locator('.cn-workspace').waitFor();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('catalog uses one shared bounded snapshot; filter/sort/pagination/track tabs issue no extra /catalog/problems requests', async () => {
        const page = await desktop.newPage();
        observePage(page);
        const problemRequests = [];
        page.on('request', (request) => {
            const url = new URL(request.url());
            if (url.pathname === `${base}/api/v1/catalog/problems`) problemRequests.push(url.search);
        });
        await page.goto(`${origin}${base}`);
        await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
        await page.locator('.cn-table tbody tr').first().waitFor();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        const initialRequests = problemRequests.length;
        assert.ok(initialRequests >= 1 && initialRequests <= 10, `snapshot fetch must stay bounded (10 pages max), got ${initialRequests}`);
        const initialRow = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');

        // Search is computed from the shared snapshot (multi-field, no refetch).
        await page.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('Tìm ngưỡng đầu tiên');
        await page.waitForFunction(() => {
            const rows = [...document.querySelectorAll('.cn-table tbody tr')];
            return rows.length === 1 && rows[0].getAttribute('data-problem-id') === '8';
        });
        await page.getByRole('textbox', { name: 'Tìm bài', exact: true }).fill('');
        await page.waitForFunction(() => document.querySelectorAll('.cn-table tbody tr').length === 20);

        // Sort toggles aria-sort and row order without a network round-trip.
        const sortBtn = page.locator('.cn-sort-btn').first();
        await sortBtn.click();
        assert.equal(await page.locator('.cn-table thead th').nth(1).getAttribute('aria-sort'), 'ascending');
        await sortBtn.click();
        assert.equal(await page.locator('.cn-table thead th').nth(1).getAttribute('aria-sort'), 'descending');
        const sortedFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
        assert.notEqual(sortedFirst, initialRow, 'sorting changes the first row');

        // Pagination + track tabs reuse the same snapshot.
        await page.locator('.cn-page-btn', { hasText: /^2$/ }).click();
        await page.waitForFunction((prev) => document.querySelector('.cn-table tbody tr')?.getAttribute('data-problem-id') !== prev, sortedFirst);
        assert.equal(new URL(page.url()).searchParams.get('page'), '2');
        await page.locator('.cn-track-tab[data-track="system_design"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        const activeTab = page.locator('.cn-track-tab[aria-selected="true"]');
        assert.equal(await activeTab.getAttribute('tabindex'), '0', 'active track is the roving tab stop');
        await activeTab.focus();
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('.cn-track-tab[aria-selected="true"]').getAttribute('data-track'), 'design_pattern');
        assert.equal(
            await page.locator('#cn-catalog-results').getAttribute('aria-labelledby'),
            'cn-catalog-tab-design_pattern',
            'results tabpanel follows the selected track tab',
        );
        assert.equal(
            problemRequests.length,
            initialRequests,
            `filters/sort/pagination/tabs must not refetch /catalog/problems, saw ${problemRequests.slice(initialRequests).join(', ')}`,
        );
        await page.close();
    });

    await check('4-pillar track tabs (32 Algo, 32 SQL, 20 SysDesign, 15 Patterns), KPI cards & dark theme', async () => {
        const page = await openPage(desktop, '');
        await page.locator('.cn-track-tab[data-track="algorithm"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^32$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="sql"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^32$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="system_design"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^20$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="design_pattern"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^15$/ }).waitFor();
        await page.locator('.cn-track-tab[data-track="all"]').click();
        await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
        assert.equal(await page.locator('.cn-kpi-card').count(), 4);

        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '1440-catalog-dark');
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
        await noOverflow(page);
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await page.close();
    });

    await check('theme choice persists across reload (#codenavi[data-theme=dark])', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            // Default is dark-first; verify explicit light persists across reload, then flip back to dark.
            await page.evaluate(() => localStorage.setItem('codenavi.theme', 'light'));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi[data-theme="light"]').count(), 1);
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'light');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'light');
            await noOverflow(page);
            // The topbar toggle flips the theme and that flip survives a reload too.
            await page.locator('#cn-theme').click();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.theme')), 'dark');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
            assert.equal(await page.locator('#codenavi[data-theme="dark"]').count(), 1);
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('locale choice persists across reload (EN shell labels + codenavi.locale + html lang)', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '');
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('link', { name: 'Practice', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'en');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
            assert.equal(await page.locator('.cn-nav a[data-nav=contests]').textContent(), 'Contests');
            assert.equal(await page.locator('.cn-nav a[data-nav=history]').textContent(), 'Submissions');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.getByRole('link', { name: 'Practice', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'en');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
            assert.equal(await page.locator('.cn-nav a[data-nav=leaderboard]').textContent(), 'Leaderboard');
            assert.equal(await page.locator('.cn-nav a[data-nav=author]').textContent(), 'Authoring');
            await noOverflow(page);
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'vi');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.getByRole('link', { name: 'Luyện tập', exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.locale')), 'vi');
            assert.equal(await page.evaluate(() => document.documentElement.lang), 'vi');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('keyboard Tab from body reaches skip link, topbar brand, all nav links, then actions in DOM order', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            // Reset focus to <body> so Tab walks the document from the very top.
            await page.evaluate(() => {
                const body = document.body;
                body.setAttribute('tabindex', '-1');
                body.focus();
                body.removeAttribute('tabindex');
            });
            const trail = [];
            for (let i = 0; i < 12; i++) {
                await page.keyboard.press('Tab');
                trail.push(
                    await page.evaluate(() => {
                        const node = document.activeElement;
                        return {
                            tag: node ? node.tagName.toLowerCase() : 'none',
                            nav: node?.getAttribute('data-nav') || '',
                            id: node?.id || '',
                            cls: node ? String(node.className || '').split(' ')[0] : '',
                        };
                    }),
                );
            }
            assert.deepEqual(
                trail.map((f) => f.cls || f.nav || f.id),
                ['cn-skip', 'cn-brand', 'practice', 'game', 'contests', 'leaderboard', 'history', 'author', 'cn-locale', 'cn-skin', 'cn-theme', 'cn-account'],
            );
            assert.deepEqual(
                trail.map((f) => f.tag),
                ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'select', 'select', 'button', 'a'],
            );
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('375px shell keeps topbar single-row and opens mobile hamburger drawer with active author link', async () => {
        const phone = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'vi-VN' });
        try {
            await attachInterceptor(phone);
            const page = await openPage(phone, '/author');
            const toggle = page.locator('#cn-nav-toggle');
            await toggle.waitFor({ state: 'visible', timeout: 10000 });
            await settleFrontend(page);
            const barLayout = await page.evaluate(() => {
                const btn = document.querySelector('#cn-nav-toggle').getBoundingClientRect();
                const brand = document.querySelector('.cn-brand').getBoundingClientRect();
                const actions = document.querySelector('.cn-actions').getBoundingClientRect();
                return {
                    sameRow: actions.top < brand.bottom && actions.bottom > brand.top && btn.top < brand.bottom && btn.bottom > brand.top,
                    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                };
            });
            assert.equal(barLayout.sameRow, true);
            assert.ok(barLayout.overflow <= 1);
            await toggle.click();
            const active = page.locator('#cn-mobile-drawer a[data-nav="author"][aria-current="page"]');
            await active.waitFor({ state: 'visible', timeout: 10000 });
            const drawerVisible = await active.evaluate((link) => {
                const rail = document.querySelector('#cn-mobile-drawer').getBoundingClientRect();
                const item = link.getBoundingClientRect();
                return item.left >= rail.left - 1 && item.right <= rail.right + 1;
            });
            assert.equal(drawerVisible, true);
            await page.locator('#cn-mobile-drawer a[data-nav="practice"]').click();
            await page.locator('#cn-mobile-drawer').waitFor({ state: 'hidden' });
            await page.locator('.cn-catalog').waitFor({ state: 'visible', timeout: 10000 });
            assert.equal(await page.evaluate(() => location.pathname), '/codenavi');
            await toggle.click();
            await page.locator('#cn-mobile-drawer a[data-nav="author"]').click();
            await page.locator('#cn-mobile-drawer').waitFor({ state: 'hidden' });
            await page.locator('form.cn-form').waitFor({ state: 'visible', timeout: 10000 });
            assert.equal(await page.evaluate(() => location.pathname), '/codenavi/author');
            await toggle.click();
            await page.locator('#cn-mobile-drawer').waitFor({ state: 'visible' });
            await page.keyboard.press('Escape');
            await page.locator('#cn-mobile-drawer').waitFor({ state: 'hidden' });
        } finally {
            await phone.close();
        }
    });

    await check('768x1024 context sweeps all 8 routes with no horizontal overflow', async () => {
        const tablet = await browser.newContext({ viewport: { width: 768, height: 1024 }, locale: 'vi-VN' });
        tablet.setDefaultTimeout(10000);
        await attachInterceptor(tablet);
        const routes = [
            ['', '.cn-catalog'],
            ['/problems/8', '.cn-workspace'],
            ['/history', '.cn-history-section'],
            ['/leaderboard', '.cn-leaderboard-section'],
            ['/contests', '.cn-contest-section'],
            ['/author', 'form.cn-form'],
            ['/account', '.cn-auth-shell'],
            ['/problems/41', '.cn-sd-workbench'],
            ['/problems/62', '.cn-workspace'],
        ];
        try {
            for (const [route, selector] of routes) {
                const page = await openPage(tablet, route);
                await page.locator(selector).first().waitFor();
                await settleFrontend(page);
                await noOverflow(page);
                const topbar = await page.evaluate(() => {
                    const bar = document.querySelector('.cn-topbar').getBoundingClientRect();
                    const offenders = [];
                    for (const node of document.querySelectorAll('.cn-topbar .cn-brand, .cn-topbar .cn-actions > *')) {
                        const rect = node.getBoundingClientRect();
                        if (rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1)) {
                            offenders.push((node.textContent || '').trim().slice(0, 20));
                        }
                    }
                    return { left: bar.left, right: bar.right, offenders };
                });
                assert.ok(topbar.left >= -1 && topbar.right <= 769, `topbar overflows viewport at 768px: ${JSON.stringify(topbar)}`);
                assert.deepEqual(topbar.offenders, [], `topbar controls clipped at 768px: ${topbar.offenders.join(', ')}`);
                await page.close();
            }
        } finally {
            await tablet.close();
        }
    });

    await check('catalog pagination ?page=2 round-trip keeps URL, rows and KPI consistent', async () => {
        const page = await openPage(desktop, '?page=2');
        try {
            await page.locator('.cn-kpi-card strong').filter({ hasText: /^99$/ }).waitFor();
            await page.locator('.cn-pagination').getByText(/Trang 2\/5/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=2\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageTwoFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            const pageButtons = page.locator('.cn-pagination-controls .cn-page-btn');
            assert.equal(await pageButtons.count(), 5, 'numbered page buttons cover all five pages');
            assert.equal(await page.locator('.cn-pagination-controls .cn-page-btn.is-current').textContent(), '2');
            await page.getByRole('button', { name: 'Trang trước', exact: true }).click();
            await page.locator('.cn-pagination').getByText(/Trang 1\/5/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=1\b/);
            assert.equal(await page.locator('.cn-table tbody tr').count(), 20);
            const pageOneFirst = await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id');
            assert.notEqual(pageOneFirst, pageTwoFirst);
            await pageButtons.nth(1).click();
            await page.locator('.cn-pagination').getByText(/Trang 2\/5/).waitFor();
            assert.match(await page.evaluate(() => location.search), /[?&]page=2\b/);
            assert.equal(await page.locator('.cn-table tbody tr').first().getAttribute('data-problem-id'), pageTwoFirst);
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('boot failure with mocked /auth/session 503 renders the generic error UI with zero pageerror', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        state.sessionFailure = true;
        try {
            const page = await context.newPage();
            observePage(page);
            const errorsBefore = errors.length;
            const session503 = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/session') && response.status() === 503);
            await page.goto(`${origin}${base}`);
            await (await session503).finished();
            await page.getByRole('heading', { name: 'Không mở được không gian học tập', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Thử lại', exact: true }).waitFor();
            assert.equal(await page.locator('#cn-main .cn-empty').count(), 1);
            const bootErrorText = await page.locator('#cn-main .cn-empty p').textContent();
            assert.match(bootErrorText, /Không thể hoàn tất thao tác/);
            assert.doesNotMatch(bootErrorText, /FIXTURE_SESSION_UNAVAILABLE/, 'raw internal error codes must not leak to the UI');
            assert.equal(errors.length, errorsBefore, 'Boot failure must not produce uncaught page errors');
            await page.close();
        } finally {
            state.sessionFailure = false;
            await context.close();
        }
    });

    await check('Ctrl+K palette opens on catalog + workspace, inert in text inputs, fuzzy "#8" ranks problem 8 first, Enter navigates, recents recorded', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '');
            await page.locator('.cn-table tbody tr').first().waitFor();
            await page.keyboard.press('Control+k');
            const palette = page.locator('#cn-palette');
            await palette.waitFor({ state: 'visible' });
            assert.equal(await palette.getAttribute('data-open'), 'true');
            assert.equal(await page.evaluate(() => document.activeElement.classList.contains('cn-palette-input')), true, 'palette input focused');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'palette makes the app shell inert');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'palette locks background scroll');
            assert.equal(await palette.locator('.cn-modal').getAttribute('aria-labelledby'), 'cn-palette-title', 'palette dialog is labelled');
            await page.keyboard.type('#8');
            await page.waitForFunction(() => (document.querySelector('.cn-palette-item .cn-palette-label')?.textContent || '').trim().startsWith('#8'));
            const firstLabel = await page.locator('.cn-palette-item.active .cn-palette-label').textContent();
            assert(firstLabel.trim().startsWith('#8'), `fuzzy "#8" must rank #8 first, got "${firstLabel}"`);
            await page.keyboard.press('Enter');
            await page.waitForURL(/\/codenavi\/problems\/8$/);
            await page.locator('.cn-workspace').waitFor();
            assert.equal(await palette.getAttribute('data-open'), 'false');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'palette clears inert after navigation');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'palette releases scroll lock');
            const recents = await page.evaluate(() => JSON.parse(localStorage.getItem('codenavi.recents') || '[]'));
            assert(recents.some((r) => r.kind === 'problem' && r.id === 8), 'codenavi.recents must record the visited problem');
            await page.keyboard.press('Control+k');
            await palette.waitFor({ state: 'visible' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'palette re-locks the workspace');
            await page.keyboard.press('Escape');
            await palette.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'palette Escape restores workspace');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'palette Escape releases scroll lock');
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).focus();
            await page.keyboard.press('Control+k');
            assert.equal(await palette.getAttribute('data-open'), 'false', 'palette must not open from the editor');
            // The IDE redesign replaced the run-data <select> with the testcase panel
            // (`layout-controller` mounts `runKind` only when that panel is absent), so a
            // custom case now comes from the Testcase tab's "+ Add case" action.
            await page.locator('#cn-console-tab-testcase').click();
            await page.locator('#cn-console-testcase [data-action="testcase-add-case"]').click();
            const customInput = page.locator('#cn-custom-input');
            await customInput.waitFor({ state: 'visible' });
            assert.equal(await customInput.isEditable(), true, 'a freshly added case is writable');
            await customInput.focus();
            await page.keyboard.press('Control+k');
            assert.equal(await palette.getAttribute('data-open'), 'false', 'palette must not open from the custom input');
            await page.locator('#cn-cmdk').click();
            await palette.waitFor({ state: 'visible' });
            assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#cn-palette')).position), 'fixed');
            await noOverflow(page);
            await page.keyboard.press('Escape');
            await palette.waitFor({ state: 'hidden' });
            // Recommended-problem command navigates away from the current problem.
            await page.keyboard.press('Control+k');
            await palette.waitFor({ state: 'visible' });
            await page.keyboard.type('đề xuất');
            await page.waitForFunction(() =>
                (document.querySelector('.cn-palette-item.active .cn-palette-label')?.textContent || '').includes('Mở bài tập được đề xuất'),
            );
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => /\/codenavi\/problems\/\d+$/.test(location.pathname) && !/\/codenavi\/problems\/8$/.test(location.pathname));
            await page.locator('.cn-workspace').waitFor();
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('"?" opens the shortcut overlay and Esc closes it', async () => {
        const page = await openPage(desktop, '');
        try {
            await page.locator('.cn-table tbody tr').first().waitFor();
            await page.keyboard.press('?');
            const overlay = page.locator('#cn-shortcuts');
            await overlay.waitFor({ state: 'visible' });
            assert.equal(await overlay.getAttribute('data-open'), 'true');
            await page.getByRole('heading', { name: 'Phím tắt', exact: true }).waitFor();
            assert((await page.locator('.cn-shortcut-row').count()) >= 5, 'shortcut rows listed');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'shortcut map makes app shell inert');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'shortcut map locks background scroll');
            assert.equal(await overlay.locator('.cn-modal').getAttribute('aria-labelledby'), 'cn-shortcuts-title');
            assert.equal(await page.locator('.cn-shortcut-keys').first().getAttribute('aria-hidden'), null, 'shortcut keys are exposed to assistive tech');
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'hidden' });
            assert.equal(await overlay.getAttribute('data-open'), 'false');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'shortcut map restores app shell');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'shortcut map releases scroll lock');
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('390/768/1440 sweep over all routes with the palette open (fixed overlay, no layout push)', async () => {
        const routes = [
            ['', '.cn-catalog'],
            ['/problems/8', '.cn-workspace'],
            ['/history', '.cn-history-section'],
            ['/leaderboard', '.cn-leaderboard-section'],
            ['/contests', '.cn-contest-section'],
            ['/author', 'form.cn-form'],
            ['/problems/41', '.cn-workspace'],
            ['/problems/62', '.cn-workspace'],
        ];
        for (const [width, height] of [[390, 844], [768, 1024], [1440, 1000]]) {
            const context = await browser.newContext({
                viewport: { width, height },
                locale: 'vi-VN',
                ...(width === 390 ? { isMobile: true, deviceScaleFactor: 1 } : {}),
            });
            context.setDefaultTimeout(10000);
            await attachInterceptor(context);
            await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
            try {
                for (const [route, marker] of routes) {
                    const page = await openPage(context, route);
                    await page.locator(marker).first().waitFor();
                    await settleFrontend(page);
                    await page.keyboard.press('Control+k');
                    const palette = page.locator('#cn-palette');
                    await palette.waitFor({ state: 'visible' });
                    assert.equal(await palette.getAttribute('data-open'), 'true', `palette open at ${width}px on ${route || '/'}`);
                    assert.equal(
                        await page.evaluate(() => getComputedStyle(document.querySelector('#cn-palette')).position),
                        'fixed',
                        'palette must be a fixed overlay, not layout',
                    );
                    await noOverflow(page);
                    await page.keyboard.press('Escape');
                    await palette.waitFor({ state: 'hidden' });
                    await page.close();
                }
            } finally {
                await context.close();
            }
        }
    });
}
