/**
 * Modular E2E suite: ide (40 scenarios).
 */
export async function runIdeSuite(ctx) {
    const {
        assert, base, origin, browser, desktop, state,
        algoManifest, sdManifest, dpManifest, ragManifest,
        customStdout, customResult, mockRevisions,
        customInputDraftKey, draftKey, stringifyJson,
        responseDelay, attachInterceptor,
        check, snapshot, noOverflow, observePage, openPage, settleFrontend, waitForFixture,
    } = ctx;
    let workspace;

    // The workspace opens the design-system confirm gate when a runtime switch happens while
    // the draft is dirty (BUG-UI-12: the dialog lives in #cn-overlay-root and the shell goes
    // inert). Answer it when it appears so the editor is usable again; checks that do not switch
    // on a dirty draft see no dialog and continue unchanged.
    // Phase 2 / BUG-UI-11: the `Dữ liệu để chạy` select is gone — the Testcase
    // panel owns sample/custom tabs. Driving custom input means opening the
    // Testcase console tab and adding (or re-selecting) a custom case; the shared
    // `#cn-custom-input` textarea is only editable for a custom case.
    const openCustomCase = async (page) => {
        await page.waitForSelector('.cn-workspace', { timeout: 20000 });
        const testcaseTab = page.locator('#cn-console-tab-testcase');
        await testcaseTab.waitFor({ state: 'visible', timeout: 20000 });
        await testcaseTab.click();
        await page.waitForSelector('#cn-console-testcase:not([hidden])', { timeout: 10000 });
        const customTab = page.locator('.cn-case-tab[data-case-kind="custom"]').first();
        if (await customTab.count()) await customTab.click();
        else await page.locator('.cn-case-add').click();
        return page.locator('#cn-custom-input');
    };
    const selectSampleCase = async (page, index = 0) => {
        await page.waitForSelector('.cn-workspace', { timeout: 20000 });
        const testcaseTab = page.locator('#cn-console-tab-testcase');
        await testcaseTab.waitFor({ state: 'visible', timeout: 20000 });
        await testcaseTab.click();
        const tab = page.locator(`#cn-testcase-tab-sample-${index}`);
        await tab.waitFor({ state: 'visible', timeout: 10000 });
        await tab.click();
    };

    const answerDirtySwitchPrompt = async (page) => {
        const gate = page.locator('#cn-overlay-root .cn-modal[aria-labelledby^="cn-confirm-title"]');
        if ((await gate.count()) === 0) return;
        // A destructive confirm (reset) renders `cn-button danger` instead of `cn-button primary`,
        // so accept either action inside the dialog's form actions.
        await gate.locator('.cn-form-actions button.cn-button.primary, .cn-form-actions button.cn-button.danger').click();
        await gate.waitFor({ state: 'detached', timeout: 5000 });
    };

    await check('in-place locale switch refreshes workspace markdown and board chrome while preserving board state', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '/problems/41');
            const viStatement = await page.locator('.cn-statement .cn-markdown').first().innerText();
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('heading', { name: 'Description', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Auto layout', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-sd-node[data-node-id="redis_1"]').count(), 1, 'topology node survives locale refresh');
            assert.notEqual(await page.locator('.cn-statement .cn-markdown').first().textContent(), viStatement, 'statement markdown must re-render in English');
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('heading', { name: 'Mô tả', exact: true }).waitFor();
            await page.getByRole('button', { name: 'Sắp xếp tự động', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-sd-node[data-node-id="redis_1"]').count(), 1, 'topology node survives switching back');
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('Pattern Studio blueprint refresh preserves draft and active call-flow step across locale switch', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        try {
            const page = await openPage(context, '/problems/62');
            await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript'); await answerDirtySwitchPrompt(page);
            const draft = '// locale refresh keeps this pattern draft\nclass Strategy { choose() { return 0; } }';
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(draft);
            const viStatement = await page.locator('.cn-statement .cn-markdown').first().innerText();
            await page.getByRole('tab', { name: 'Kiến trúc / UML', exact: true }).click();
            await page.locator('.cn-ps-uml-svg').waitFor();
            const blueprint = page.locator('.cn-ps-explorer');
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Rẽ nhánh bảng giá hardcode/);
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /CartPricer/);
            assert.match(await blueprint.locator('.cn-ps-card.clean').textContent(), /Khi lớp cần hoán đổi thuật toán lúc chạy/);
            await page.getByRole('button', { name: 'Bước sau →', exact: true }).click();
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            await page.locator('#cn-locale').selectOption('en');
            await page.getByRole('heading', { name: 'UML Collaborator Diagram', exact: true }).waitFor();
            await page.getByRole('heading', { name: 'Call-Flow Sequence Stepper', exact: true }).waitFor();
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Hardcoded Pricing Branch/);
            assert.match(await blueprint.locator('.cn-ps-card.clean').textContent(), /When a class needs interchangeable algorithms/);
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            assert.equal(await page.getByRole('textbox', { name: 'Solution source' }).inputValue(), draft, 'draft must survive locale refresh');
            assert.notEqual(await page.locator('.cn-statement .cn-markdown').first().textContent(), viStatement, 'bilingual statement markdown must re-render in English');
            await page.locator('#cn-locale').selectOption('vi');
            await page.getByRole('heading', { name: 'Sơ đồ cộng tác UML', exact: true }).waitFor();
            assert.match(await blueprint.locator('.cn-ps-card.smell').textContent(), /Rẽ nhánh bảng giá hardcode/);
            assert.equal(await page.locator('.cn-ps-seq-step.active').getAttribute('data-seq-step'), '2');
            assert.equal(await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).inputValue(), draft);
            await page.close();
        } finally {
            await context.close();
        }
    });

    // BUG-UI-12: switching runtime while the draft is dirty opens the design-system confirm
    // gate (a custom modal in #cn-overlay-root, not a native dialog) and marks the app shell
    // inert, so the editor cannot be filled until the prompt is answered. The assertions below
    // still require draft survival and a real run; this only answers the prompt.
    const switchRuntimeAfterDirtyDraft = async (value) => {
        const gate = workspace.locator('#cn-overlay-root .cn-modal[aria-labelledby^="cn-confirm-title"]');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption(value);
        await gate.waitFor({ state: 'visible', timeout: 5000 });
        assert.equal(await gate.getAttribute('aria-modal'), 'true', 'language-change prompt is a modal dialog');
        assert.equal(await gate.locator('.cn-modal-title').count(), 1, 'prompt carries a title');
        await gate.locator('button.cn-button.primary').click();
        await gate.waitFor({ state: 'detached', timeout: 5000 });
    };

    await check('desktop editor preserves runtime drafts and runs real JS solution against backend', async () => {
        workspace = await openPage(desktop, '/problems/8');
        const editor = workspace.getByRole('textbox', { name: 'Mã nguồn lời giải' });
        assert.match(await editor.evaluate((node) => getComputedStyle(node).fontFamily), /monospace/i);
        workspace.on('dialog', (dialog) => dialog.accept());
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python'); await answerDirtySwitchPrompt(workspace);
        await editor.fill('# independent Python draft\n');
        await switchRuntimeAfterDirtyDraft('javascript');
        await editor.fill(algoManifest.referenceSolutions.javascript);
        await switchRuntimeAfterDirtyDraft('python');
        assert.equal(await editor.inputValue(), '# independent Python draft\n');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript'); await answerDirtySwitchPrompt(workspace);

        const before = state.posts.length;
        await workspace.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
        await workspace.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
        assert.equal(state.posts.length, before + 1);
        assert.equal(state.posts.at(-1).body.source, algoManifest.referenceSolutions.javascript);
        assert.match(state.posts.at(-1).body.idempotencyKey, /^[a-f0-9-]{36}$/);
        await noOverflow(workspace);
        await snapshot(workspace, '1440-workspace-vi');
    });

    await check('SQL Run preview renders integer, null, empty string and HTML as text', async () => {
        state.sqlCapabilityOverride = true;
        state.sqlFixtureMode = true;
        try {
            const page = await openPage(desktop, '/problems/21');
            assert.equal(await page.getByRole('combobox', { name: 'Dữ liệu để chạy', exact: true }).count(), 0);
            assert.equal(await page.locator('#cn-custom-input').count(), 0);
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            const table = page.locator('.cn-results table');
            await table.waitFor();
            const cells = await table.locator('tbody td').allTextContents();
            assert.deepEqual(cells, ['9007199254740993', ' <script>window.__injected=true</script> ', 'NULL', '']);
            assert.equal(await page.evaluate(() => window.__injected), undefined);
            await noOverflow(page);
            await snapshot(page, '1440-sql-run-vi');
            await page.close();
        } finally {
            state.sqlCapabilityOverride = false;
            state.sqlFixtureMode = false;
        }
    });

    await check('statement Markdown renders semantic text without executable HTML or links', async () => {
        state.markdownXssInjection =
            '## An toàn\n\n**Quan trọng** và `SELECT`.\n\n<script>window.__statementInjected=true</script>\n\n- Một\n- Hai\n\n```sql\nSELECT \'<img src=x onerror=alert(1)>\';\n```\n\n[liên kết](javascript:alert(1))';
        try {
            const page = await openPage(desktop, '/problems/21');
            await page.getByRole('heading', { name: 'An toàn', exact: true }).waitFor();
            assert.equal(await page.locator('.cn-markdown strong').textContent(), 'Quan trọng');
            assert.equal(await page.locator('.cn-markdown li').count(), 2);
            assert((await page.locator('.cn-markdown').textContent()).includes('<script>window.__statementInjected=true</script>'));
            assert.equal(await page.locator('.cn-markdown script,.cn-markdown img,.cn-markdown svg,.cn-markdown a').count(), 0);
            assert.equal(await page.evaluate(() => window.__statementInjected), undefined);
            await page.close();
        } finally {
            state.markdownXssInjection = null;
        }
    });

    await check('history source details and author permission empty state (real learner role)', async () => {
        state.historyMockMode = true;
        try {
            const page = await openPage(desktop, '/history');
            await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
            await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
            assert.equal(await page.locator('.cn-history-section pre').textContent(), '# Fixture submission\n');
            await noOverflow(page);
            await snapshot(page, '1440-history-vi');

            // Switch role to learner via real /dev/role API, then verify /author denies author form
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/auth/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'learner' }),
                });
            });
            await page.goto(`${origin}${base}/author`);
            await page.getByRole('heading', { name: 'Cần quyền biên soạn đề' }).waitFor();
            await page.evaluate(async () => {
                const s = await fetch('/codenavi/api/v1/auth/session').then((r) => r.json());
                await fetch('/codenavi/api/v1/dev/role', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-CodeNavi-CSRF': s.csrfToken },
                    body: JSON.stringify({ role: 'admin' }),
                });
            });
            await page.close();
        } finally {
            state.historyMockMode = false;
        }
    });

    await check('account switch clears visible source without overwriting either account draft', async () => {
        const s1 = { domainId: 'default', user: { id: 1, name: 'Dev Engineer' } };
        const s2 = { domainId: 'default', user: { id: 29, name: 'Học viên Bình' }, csrfToken: 'switch-csrf', permissions: { author: false, publish: false } };
        const p8 = { problemId: 8, revisionId: '00000000-0000-4000-8000-000000000008', mode: algoManifest.mode };
        const oldKey = draftKey(s1, p8, 'python');
        const newKey = draftKey(s2, p8, 'python');
        await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python'); await answerDirtySwitchPrompt(workspace);
        await workspace.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: newKey, value: '# prior Bình draft\n' });
        state.sessionOverride = s2;
        const before = state.posts.length;
        try {
            await workspace.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await workspace.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            assert.equal(state.posts.length, before, 'Must never POST as new account');
            assert.equal(await workspace.locator('.cn-editor').count(), 0);
            const drafts = await workspace.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), [oldKey, newKey]);
            assert.deepEqual(drafts, ['# independent Python draft\n', '# prior Bình draft\n']);
            await snapshot(workspace, '1440-account-switch');
            await workspace.reload();
            await workspace.locator('#cn-account').filter({ hasText: 'Học viên Bình' }).waitFor();
            await workspace.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('python'); await answerDirtySwitchPrompt(workspace);
            assert.equal(await workspace.getByRole('textbox', { name: 'Mã nguồn lời giải' }).inputValue(), '# prior Bình draft\n');
        } finally {
            state.sessionOverride = null;
            await workspace.close();
        }
    });

    await check('polling account switch stops stale records and preserves the draft', async () => {
        state.pendingMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# polling draft\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            state.sessionOverride = { domainId: 'default', user: { id: 29, name: 'Bình' }, csrfToken: 'c2', permissions: { author: false } };
            await page.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            const afterSwitch = state.polls;
            await page.waitForTimeout(1000);
            assert.equal(state.polls, afterSwitch);
            assert.equal(await page.locator('.cn-verdict').count(), 0);
        } finally {
            state.pendingMode = false;
            state.sessionOverride = null;
            await page.close();
        }
    });

    await check('390px catalog and tabbed dark editor have no horizontal page overflow', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'vi-VN' });
        await attachInterceptor(mobile);
        const page = await openPage(mobile, '');
        await page.locator('.cn-table').waitFor();
        assert.equal(await page.locator('.cn-table th').nth(3).isVisible(), false);
        await noOverflow(page);
        await snapshot(page, '390-catalog-vi');
        await page.goto(`${origin}${base}/problems/8`);
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Trình soạn', exact: true }).click();
        assert.equal(await page.locator('.cn-statement').isVisible(), false);
        assert.equal(await page.locator('.cn-editor-column').isVisible(), true);
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'dark') {
            await page.locator('#cn-theme').click();
        }
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await noOverflow(page);
        await snapshot(page, '390-editor-dark-vi');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Editor', exact: true }).waitFor();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await mobile.close();
    });

    await check('unavailable capabilities disable execution and API errors render safely', async () => {
        state.capabilityAvailable = false;
        const page = await openPage(desktop, '/problems/8');
        try {
            assert.equal(await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Nộp bài →', exact: true }).isDisabled(), true);
            state.capabilityAvailable = true;
            state.catalogFailure = true;
            await page.goto(`${origin}${base}`);
            await page.getByRole('heading', { name: 'Không tải được danh sách' }).waitFor();
        } finally {
            state.capabilityAvailable = true;
            state.catalogFailure = false;
            await page.close();
        }
    });

    await check('custom function Run preserves int64, negative zero and null and renders ungraded text safely', async () => {
        state.customXssFixtureMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            const field = await openCustomCase(page);
            const input = '[{"$int64":"9007199254740993"},-0.0,null]';
            await field.fill(input);
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^Đã chạy — chưa kiểm tra đúng\/sai$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            const request = state.posts.at(-1);
            assert.equal(request.path, '/submissions/runs');
            assert.deepEqual(request.body.input[0], { $int64: '9007199254740993' });
            assert.equal(Object.is(request.body.input[1], -0), true);
            assert(request.raw.includes(`"input":${input}`), 'Wire JSON must preserve exact negative zero');
            assert.deepEqual(await page.locator('.cn-results pre').allTextContents(), [customStdout, customResult]);
            assert.equal(await page.locator('.cn-results .AC').count(), 0);
            assert.equal(await page.locator('.cn-results script,.cn-results img,.cn-results svg').count(), 0);
            assert.equal(await page.evaluate(() => window.__customInjected), undefined);
            await noOverflow(page);
            await snapshot(page, '1440-custom-run-ungraded');
        } finally {
            state.customXssFixtureMode = false;
            await page.close();
        }
    });

    await check('invalid custom JSON blocks Run POST and Submit omits input even with custom selected', async () => {
        state.algoSuccessMockMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            const field = await openCustomCase(page);
            await field.fill('[{"$int64":"1"},]');
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('#cn-notice').filter({ hasText: 'Dữ liệu tùy chọn chưa đúng cú pháp JSON.' }).waitFor();
            assert.equal(state.posts.length, before);
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            assert.equal(state.posts.at(-1).path, '/submissions');
            assert.equal(Object.hasOwn(state.posts.at(-1).body, 'input'), false);
        } finally {
            state.algoSuccessMockMode = false;
            await page.close();
        }
    });

    await check('uncertified custom Run stays disabled while sample Run and Submit remain usable', async () => {
        state.customRunAvailable = false;
        state.algoSuccessMockMode = true;
        try {
            const page = await openPage(desktop, '/problems/8');
            await openCustomCase(page);
            assert.equal(await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).isDisabled(), true);
            assert.equal(await page.getByRole('button', { name: 'Nộp bài →', exact: true }).isDisabled(), false);
            await page.getByText('Máy chấm chưa sẵn sàng cho dữ liệu tùy chọn. Bạn vẫn có thể lưu bản nháp.', { exact: true }).waitFor();
            await selectSampleCase(page, 0);
            const before = state.posts.length;
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            assert.equal(state.posts.length, before + 1);
            await openCustomCase(page);
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-result-title .cn-result-meta').filter({ hasText: /Submit/ }).waitFor();
            assert.equal(state.posts.length, before + 2);
            await page.close();
        } finally {
            state.customRunAvailable = true;
            state.algoSuccessMockMode = false;
        }
    });

    await check('custom input drafts isolate runtime, revision and account and account changes clear visible input/output', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        state.customXssFixtureMode = true;
        const p1 = { problemId: 8, revisionId: '00000000-0000-4000-8000-000000000008', mode: algoManifest.mode };
        const p2 = { problemId: 8, revisionId: 'fixture-revision-algorithm-v2', mode: algoManifest.mode };
        const accountA = { domainId: 'default', user: { id: 1, name: 'Dev Engineer' } };
        const accountB = { domainId: 'default', user: { id: 29, name: 'Học viên Bình' }, csrfToken: 'c-b', permissions: { author: false } };
        const pythonDraft = '[{"$int64":"9007199254740993"},-0.0,null]\n';
        const cppDraft = '["C++ input draft",null]\n';
        const nextRevisionDraft = '["revision two",-0.0]\n';
        const accountBDraft = '["Bình prior input",null]\n';
        try {
            const page = await openPage(context, '/problems/8');
            const input = page.locator('#cn-custom-input');
            const runtime = page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' });
            await runtime.selectOption('python');
            await openCustomCase(page);
            await input.fill(pythonDraft);
            const pythonKey = customInputDraftKey(accountA, p1, 'python');
            const cppKey = customInputDraftKey(accountA, p1, 'javascript');
            await runtime.selectOption('javascript');
            assert.notEqual(await input.inputValue(), pythonDraft);
            await input.fill(cppDraft);
            await runtime.selectOption('python');
            assert.equal(await input.inputValue(), pythonDraft);
            state.problem8RevisionOverride = p2.revisionId;
            const nextRevisionKey = customInputDraftKey(accountA, p2, 'python');
            await page.reload();
            await runtime.selectOption('python');
            await openCustomCase(page);
            assert.notEqual(await input.inputValue(), pythonDraft);
            await input.fill(nextRevisionDraft);
            state.problem8RevisionOverride = null;
            await page.reload();
            await runtime.selectOption('python');
            await openCustomCase(page);
            assert.equal(await input.inputValue(), pythonDraft);
            const accountBKey = customInputDraftKey(accountB, p1, 'python');
            await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: accountBKey, value: accountBDraft });
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^Đã chạy — chưa kiểm tra đúng\/sai$/ }).waitFor();
            const before = state.posts.length;
            state.sessionOverride = accountB;
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            await page.getByRole('heading', { name: 'Tài khoản đã thay đổi' }).waitFor();
            assert.equal(state.posts.length, before);
            assert.equal(await page.locator('.cn-custom-input,.cn-results,.cn-editor').count(), 0);
            assert.deepEqual(
                await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), [pythonKey, cppKey, nextRevisionKey, accountBKey]),
                [pythonDraft, cppDraft, nextRevisionDraft, accountBDraft],
            );
            await snapshot(page, '1440-custom-account-switch');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Học viên Bình' }).waitFor();
            await runtime.selectOption('python');
            await openCustomCase(page);
            assert.equal(await input.inputValue(), accountBDraft);
        } finally {
            state.customXssFixtureMode = false;
            state.problem8RevisionOverride = null;
            state.sessionOverride = null;
            await context.close();
        }
    });

    await check('delayed cancel captures record A and cannot replace the newer record B result', async () => {
        state.pendingMode = true;
        const page = await openPage(desktop, '/problems/8');
        page.on('dialog', (dialog) => dialog.accept());
        let sessionHold, cancelHold;
        try {
            // The previous scenario left a custom-input draft in this shared
            // context; this run must be a samples run, so pick the sample case.
            await selectSampleCase(page, 0);
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# first pending record A\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            const recordA = [...state.storedMockRecords.keys()].at(-1);
            sessionHold = state.sessionDelay = responseDelay();
            cancelHold = state.cancelDelay = responseDelay();
            await page.getByRole('button', { name: 'Hủy chấm', exact: true }).click();
            await waitForFixture(sessionHold.entered, 'cancel preflight session');
            await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript'); await answerDirtySwitchPrompt(page);
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('// newer record B\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-result-title .cn-result-meta').filter({ hasText: /^JavaScript · Run$/ }).waitFor();
            const recordB = [...state.storedMockRecords.keys()].at(-1);
            assert.notEqual(recordA, recordB);
            sessionHold.release();
            const canceledRequest = await waitForFixture(cancelHold.entered, 'cancel record A');
            assert.equal(canceledRequest.recordId, recordA);
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            const delayedResponse = page.waitForResponse((response) => response.url().endsWith(`/submissions/${recordA}/cancel`));
            cancelHold.release();
            await (await delayedResponse).finished();
            await settleFrontend(page);
            assert.equal(await page.locator('.cn-verdict').textContent(), 'AC');
            assert.equal(await page.locator('.cn-result-title .cn-result-meta').textContent(), 'JavaScript · Run');
            await snapshot(page, '1440-cancel-response-fence');
        } finally {
            sessionHold?.release();
            cancelHold?.release();
            state.pendingMode = false;
            state.sessionDelay = state.cancelDelay = null;
            await page.close();
        }
    });

    await check('author revision history traverses all 21 metadata rows with 20+1 cursor pages', async () => {
        state.revisionPaginationMock = true;
        const page = await openPage(desktop, '/author?problemId=8');
        try {
            const section = page.getByRole('region', { name: 'Lịch sử phiên bản đề', exact: true });
            await section.getByText('Trang 1 · 20 phiên bản', { exact: true }).waitFor();
            const previous = section.getByRole('button', { name: '← Trang trước', exact: true });
            const next = section.getByRole('button', { name: 'Trang sau →', exact: true });
            const first = await section.locator('tbody .cn-revision-id').allTextContents();
            assert.deepEqual(first, mockRevisions.slice(0, 20).map((item) => item.revisionId));
            assert.equal(await previous.isDisabled(), true);
            assert.equal(await next.isDisabled(), false);
            await next.click();
            await section.getByText('Trang 2 · 1 phiên bản', { exact: true }).waitFor();
            const last = await section.locator('tbody .cn-revision-id').allTextContents();
            assert.deepEqual([...first, ...last], mockRevisions.map((item) => item.revisionId));
            await previous.click();
            await section.getByText('Trang 1 · 20 phiên bản', { exact: true }).waitFor();
            await noOverflow(page);
            await snapshot(page, '1440-author-revision-history');

            // Test error recovery & form preservation
            const title = page.getByRole('textbox', { name: 'Tên bài', exact: true });
            const statement = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            await title.fill('Bản biên soạn chưa lưu');
            await statement.fill('Nội dung chưa lưu giữ nguyên.');
            state.revisionFailure = true;
            await next.click();
            await section.getByText(/Không thể hoàn tất thao tác/).waitFor();
            assert.doesNotMatch(await section.textContent(), /FIXTURE_REVISION_UNAVAILABLE/, 'raw internal error codes must not leak to the UI');
            state.revisionFailure = false;
            await next.click();
            await section.getByText('Trang 2 · 1 phiên bản', { exact: true }).waitFor();
            assert.equal(await title.inputValue(), 'Bản biên soạn chưa lưu');

            // New tab preserves edits
            const link = section.getByRole('link', { name: 'Mở trong tab mới', exact: true }).first();
            const tabPromise = desktop.waitForEvent('page');
            await link.click();
            const revisionTab = await tabPromise;
            observePage(revisionTab);
            await revisionTab.getByRole('textbox', { name: 'Tên bài', exact: true }).waitFor();
            assert.equal(await revisionTab.evaluate(() => window.opener), null);
            await revisionTab.close();
            await page.bringToFront();
            assert.equal(await title.inputValue(), 'Bản biên soạn chưa lưu');
        } finally {
            state.revisionPaginationMock = false;
            state.revisionFailure = false;
            await page.close();
        }
    });

    await check('System Design Canvas (#41) adds nodes, wires ports, configures replicas/toggles and updates budget live', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.locator('.cn-sd-workbench').waitFor();
        const initialBudget = await page.locator('.cn-sd-budget-text').textContent();
        assert(initialBudget.includes('$70 / $350'), `Expected $70 / $350, got ${initialBudget}`);

        await page.locator('.cn-sd-comp-btn[data-component="dns_cdn"]').click();
        await page.locator('.cn-sd-node[data-node-id="dns_1"]').waitFor();
        await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
        await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
        const afterAddBudget = await page.locator('.cn-sd-budget-text').textContent();
        assert(afterAddBudget.includes('$115 / $350'), `Expected $115 / $350, got ${afterAddBudget}`);

        await page.locator('.cn-sd-node[data-node-id="app"] .cn-sd-port.out').click();
        await page.locator('.cn-sd-wiring-hint').waitFor();
        await page.locator('.cn-sd-node[data-node-id="redis_1"] .cn-sd-port.in').click();
        await page.locator('path[data-edge="app->redis_1"]').waitFor();

        await page.locator('.cn-sd-node[data-node-id="app"]').click();
        await page.getByRole('combobox', { name: 'Cấu hình tier' }).selectOption('t2_standard');
        await page.getByRole('button', { name: 'Tăng replica' }).click();
        assert.equal(await page.locator('[data-testid="replica-count"]').textContent(), '2');

        await page.locator('.cn-sd-node[data-node-id="redis_1"]').click();
        await page.getByRole('checkbox', { name: /singleflightLock/i }).check();

        await page.locator('button[data-action="toggle-json"]').click();
        const parsed = JSON.parse(await page.getByRole('textbox', { name: 'Topology JSON' }).inputValue());
        assert(parsed.nodes.some((n) => n.id === 'redis_1' && n.config?.singleflightLock === true));
        assert(parsed.edges.some((e) => e.from === 'app' && e.to === 'redis_1'));
        await noOverflow(page);
        await page.close();
    });

    await check('REAL System Design Run (#41) renders live timeline scrubber & SVG sparklines', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.getByRole('button', { name: '▷ Chạy mô phỏng', exact: true }).click();
        await page.locator('.cn-sd-player').waitFor();
        assert.equal(await page.locator('.cn-sd-spark').count(), 3);
        const scrubber = page.getByRole('slider', { name: /thời gian mô phỏng/i });
        await scrubber.fill('2');
        await scrubber.dispatchEvent('input');
        assert((await page.locator('.cn-sd-tick-readout').textContent()).includes('Tick 2'));
        await page.close();
    });

    await check('REAL System Design Submit (#41) shows CRASHED stamp and First-Failing Node on undersized starter', async () => {
        const page = await openPage(desktop, '/problems/41');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('button', { name: 'Đặt lại', exact: true }).click();
        // Reset opens the design-system confirm gate (it no longer uses a native dialog),
        // which marks the shell inert; answer it before submitting.
        await answerDirtySwitchPrompt(page);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-sd-stamp.crashed').waitFor();
        await page.locator('.cn-sd-node.bottleneck[data-node-id="app"]').waitFor();
        await page.getByRole('button', { name: /Nút sập đầu tiên: app/i }).waitFor();
        await noOverflow(page);
        await page.close();
    });

    await check('REAL System Design Submit (#41) awards 3-star SURVIVED badge on reference topology (Light & Dark)', async () => {
        const page = await openPage(desktop, '/problems/41');
        await page.locator('button[data-action="toggle-json"]').click();
        await page.getByRole('textbox', { name: 'Topology JSON' }).fill(sdManifest.referenceSolutions.sysdesign_sim);
        await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-sd-stamp.survived').filter({ hasText: 'SURVIVED · ★★★' }).waitFor();
        await noOverflow(page);
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
            await page.locator('#cn-theme').click();
        }
        await snapshot(page, '1440-sysdesign-canvas-light');
        await page.locator('#cn-theme').click();
        assert.equal(await page.locator('#codenavi').getAttribute('data-theme'), 'dark');
        await snapshot(page, '1440-sysdesign-canvas-dark');
        await page.close();
    });

    await check('Design Pattern Studio (#62) explores UML diagram and interactive Call-Flow Sequence Stepper', async () => {
        const page = await openPage(desktop, '/problems/62');
        await page.locator('button[data-left-tab="arch"]').click();
        await page.locator('.cn-ps-uml-svg').waitFor();
        assert.equal(await page.locator('.cn-ps-uml-node').count(), 5);
        await page.locator('.cn-ps-uml-node[data-uml-node="PricingStrategy"]').click();
        assert((await page.locator('.cn-ps-uml-detail').textContent()).includes('PricingStrategy'));
        await page.getByRole('button', { name: 'Bước sau →', exact: true }).click();
        assert((await page.locator('.cn-ps-seq-readout').textContent()).includes('Bước 2/3'));
        await page.getByRole('button', { name: '← Bước trước', exact: true }).click();
        assert((await page.locator('.cn-ps-seq-readout').textContent()).includes('Bước 1/3'));
        await noOverflow(page);
        await page.close();
    });

    await check('REAL Design Pattern Studio (#62) runs JS AST check on starter and real 3-Phase AC on Submit', async () => {
        const page = await openPage(desktop, '/problems/62');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript'); await answerDirtySwitchPrompt(page);
        await page.getByRole('button', { name: '▷ Chạy kiểm tra', exact: true }).click();
        await page.locator('.cn-ps-rule.fail[data-rule-id="no-tier-switch"]').waitFor();

        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(dpManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: '▷ Chạy kiểm tra', exact: true }).click();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseA"]').waitFor();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseB"]').waitFor();
        assert.equal(await page.locator('.cn-ps-phase-card[data-phase="phaseC"]').count(), 0, 'Phase C must NOT appear on Run');

        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-ps-phase-card.pass[data-phase="phaseC"]').waitFor();
        await page.locator('button[data-left-tab="arch"]').click();
        await noOverflow(page);
        if ((await page.locator('#codenavi').getAttribute('data-theme')) !== 'light') {
            await page.locator('#cn-theme').click();
        }
        await snapshot(page, '1440-pattern-studio-light');
        await page.locator('#cn-theme').click();
        await snapshot(page, '1440-pattern-studio-dark');
        await page.close();
    });

    await check('AI/RAG System Design: readiness quick-add, context-cap failure, localized crash and RAG insights on submit', async () => {
        const page = await openPage(desktop, '/problems/50');
        try {
            await page.locator('.cn-sd-workbench').waitFor();
            const ragPanel = page.locator('.cn-sd-rag-panel');
            await ragPanel.waitFor();
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="vector_db"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="semantic_cache"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.equal(await ragPanel.locator('.cn-sd-rag-check[data-check="tiered_routing"]').evaluate((n) => n.classList.contains('warn')), true);
            assert.match(await ragPanel.locator('.cn-sd-rag-metrics').textContent(), /153 RPS/);

            // Quick-add inserts and auto-wires the missing AI component from app_server.
            await ragPanel.locator('[data-rag-add="vector_db"]').click();
            await page.locator('.cn-sd-node[data-node-type="vector_db"]').waitFor();
            assert.equal(
                await ragPanel.locator('.cn-sd-rag-check[data-check="vector_db"]').evaluate((n) => n.classList.contains('ok')),
                true,
                'quick-added vector_db is auto-wired and satisfies readiness',
            );
            await ragPanel.locator('[data-rag-add="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-type="redis_cache"]').waitFor();
            assert.equal(
                await ragPanel.locator('.cn-sd-rag-check[data-check="semantic_cache"]').evaluate((n) => n.classList.contains('ok')),
                true,
                'quick-added Redis starts with semanticCache enabled and wired',
            );

            // Context cap lower than the 1,200-token RAG wave is rejected, not priced as a discount.
            const contextTopology = JSON.parse(ragManifest.referenceSolutions.sysdesign_sim);
            contextTopology.nodes.find((n) => n.type === 'llm_router').config.maxTokensPerReq = 1000;
            await page.locator('[data-action="toggle-json"]').click();
            await page.locator('.cn-sd-json-area').fill(JSON.stringify(contextTopology));
            await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
            await page.locator('.cn-runbar button[data-action="run"]').click();
            await page.locator('.cn-sd-verdict-banner.crashed').waitFor({ timeout: 20000 });
            assert.match(await page.locator('.cn-sd-verdict-banner.crashed .cn-sd-reason-code').textContent(), /CONTEXT_BUDGET_TRUNCATED/);
            assert.equal(await page.locator('.cn-sd-verdict-banner.crashed').getAttribute('role'), 'alert');
            const ragInsights = page.locator('.cn-sd-rag-insights');
            await ragInsights.waitFor();
            assert.match(await ragInsights.textContent(), /AI \/ RAG & Token/);
            assert.match(await ragInsights.locator('.cn-sd-next-steps').textContent(), /ngữ cảnh|context/i);
            assert.match(await page.locator('#cn-console-result .cn-sd-waves').textContent(), /Vượt|Ngữ cảnh|context/i, 'wave table shows localized reason instead of raw enum');

            // Apply the 3-star reference and submit: RAG cost split + AI node load are visible.
            await page.locator('.cn-sd-json-area').fill(ragManifest.referenceSolutions.sysdesign_sim);
            await page.getByRole('button', { name: 'Áp dụng JSON', exact: true }).click();
            await page.locator('.cn-runbar button[data-action="submit"]').click();
            await page.locator('.cn-sd-verdict-banner.survived').waitFor({ timeout: 30000 });
            assert.match(await page.locator('.cn-sd-verdict-banner.survived').textContent(), /Gold Budget/);
            const costText = await ragInsights.locator('.cn-sd-rag-costs').textContent();
            assert.match(costText, /529\.072/);
            assert.match(costText, /250/);
            assert.match(costText, /279\.072/);
            assert.match(await ragInsights.locator('.cn-sd-rag-config').textContent(), /semanticCache: BẬT|semanticCache: ON/);
            assert.match(await ragInsights.locator('.cn-sd-rag-config').textContent(), /tieredRouting: BẬT|tieredRouting: ON/);
            assert.equal(await ragInsights.locator('.cn-sd-next-steps').count(), 0, 'successful submit has no failure next steps');
            assert.equal(await page.locator('.cn-sd-rag-load-row').first().isVisible(), true);

            // Editorial tab now exposes the authored RAG editorial.
            await page.locator('button[data-left-tab="editorial"]').click();
            const editorial = page.locator('#cn-left-panel-editorial .cn-markdown');
            await editorial.waitFor();
            assert.match(await editorial.textContent(), /semanticCache/);
            assert.match(await editorial.textContent(), /tieredRouting/);
            await noOverflow(page);
            await snapshot(page, '1440-rag-copilot-submit');
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('EN locale toggle & 390px mobile responsiveness across System Design and Pattern Studio', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'en-US' });
        await attachInterceptor(mobile);
        const page = await openPage(mobile, '/problems/41');
        await page.getByRole('combobox', { name: 'Ngôn ngữ', exact: true }).selectOption('en');
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Architecture Canvas', exact: true }).waitFor();
        await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Architecture Canvas', exact: true }).click();
        await page.locator('.cn-sd-workbench').waitFor();
        await noOverflow(page);
        await page.goto(`${origin}${base}/problems/62`);
        await page.getByRole('tab', { name: 'Architecture / UML', exact: true }).click();
        await page.locator('.cn-ps-uml-svg').waitFor();
        await noOverflow(page);
        await page.goto(`${origin}${base}/game/level/53`);
        await page.locator('.cn-game-pattern-panel').waitFor();
        await page.locator('.cn-game-pattern-editor').waitFor();
        assert.equal(await page.locator('.cn-game-pattern-runtime').isVisible(), true);
        await noOverflow(page);
        await mobile.close();
    });

    await check('REAL Algorithm Submit (#8) records AC in /history and marks solved in catalog', async () => {
        const page = await openPage(desktop, '/problems/8');
        page.on('dialog', (d) => d.accept());
        await page.getByRole('combobox', { name: 'Ngôn ngữ hoặc hệ SQL' }).selectOption('javascript'); await answerDirtySwitchPrompt(page);
        await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill(algoManifest.referenceSolutions.javascript);
        await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
        await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
        await page.getByText('Dữ liệu của bộ test ẩn được bảo vệ.', { exact: true }).waitFor();
        const nextRec = page.locator('.cn-results .cn-next-rec');
        await nextRec.waitFor();
        const nextRecLink = nextRec.locator('.cn-next-rec-link');
        const nextHref = await nextRecLink.getAttribute('href');
        assert.match(nextHref || '', /\/codenavi\/problems\/\d+$/);
        assert.notEqual(nextHref, `${base}/problems/8`, 'next-problem recommendation must not point back to the solved problem');
        assert.ok(((await nextRec.locator('.cn-next-rec-reason').textContent()) || '').trim().length > 5);
        await noOverflow(page);

        await page.goto(`${origin}${base}/history?problemId=8`);
        await page.locator('.cn-table tbody tr').first().waitFor();
        assert.match(
            await page.locator('.cn-history-section tbody input[type=checkbox]').first().getAttribute('aria-label'),
            /Chọn bài nộp .+ \(bài #8\)/,
            'compare checkbox names carry record/problem context',
        );
        await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
        await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
        assert.equal(
            await page.evaluate(() => document.activeElement?.tagName === 'H2' && document.activeElement.textContent.includes('Mã nguồn đã nộp')),
            true,
            'history detail moves focus to its heading',
        );
        assert.equal(await page.locator('.cn-history-section pre').textContent(), algoManifest.referenceSolutions.javascript);

        await page.goto(`${origin}${base}?q=${encodeURIComponent(algoManifest.title)}`);
        await page.locator('.cn-table tbody tr[data-problem-id="8"]').waitFor();
        const solvedCell = await page.locator('.cn-table tbody tr[data-problem-id="8"] td').first().textContent();
        assert.equal(solvedCell, '✓');
        await page.close();
    });

    await check('REAL Bookmark persistence and /author real revision list without mocks', async () => {
        const page = await openPage(desktop, '/problems/8');
        const starBtn = page.locator('.cn-work-header button[aria-label="Lưu bài tập"]');
        await starBtn.click();
        await page.locator('.cn-work-header button[aria-label="Bỏ lưu bài tập"][aria-pressed="true"]').filter({ hasText: '★' }).waitFor();
        await page.reload();
        await page.locator('.cn-work-header button[aria-label="Bỏ lưu bài tập"][aria-pressed="true"]').filter({ hasText: '★' }).waitFor();

        await page.goto(`${origin}${base}/author?problemId=41`);
        const section = page.getByRole('region', { name: 'Lịch sử phiên bản đề', exact: true });
        await section.getByText('Trang 1 · 1 phiên bản', { exact: true }).waitFor();
        await section.locator('tbody .cn-revision-id').first().waitFor();
        await noOverflow(page);
        await page.close();
    });

    await check('markdown pipe tables render ONE table with thead+tbody; only https links survive; javascript: stays literal text', async () => {
        state.markdownXssInjection =
            '## Bảng mẫu\n\n| Cột A | Cột B |\n| --- | ---: |\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |\n\nXem [tài liệu](https://example.com/docs) và [độc](javascript:alert(1)).\n\n<script>window.__tableInjected=true</script>';
        try {
            const page = await openPage(desktop, '/problems/21');
            await page.getByRole('heading', { name: 'Bảng mẫu', exact: true }).waitFor();
            const md = page.locator('.cn-markdown');
            await md.locator('table.cn-table').waitFor();
            assert.equal(await md.locator('table.cn-table').count(), 1, 'regression 3612b5e: one pipe block must render exactly one table');
            assert.equal(await md.locator('table.cn-table thead th').count(), 2);
            assert.equal(await md.locator('table.cn-table tbody tr').count(), 3, 'all pipe rows accumulate into the same tbody');
            assert.deepEqual(await md.locator('table.cn-table tbody tr').first().locator('td').allTextContents(), ['1', '2']);
            const link = md.locator('a');
            assert.equal(await link.count(), 1, 'only the https:// link becomes an anchor');
            assert.equal(await link.getAttribute('href'), 'https://example.com/docs');
            assert.match(await link.getAttribute('rel') || '', /noopener/);
            assert.equal(await link.getAttribute('target'), '_blank');
            assert((await md.textContent()).includes('[độc](javascript:alert(1))'), 'javascript: URL must remain literal text');
            assert.equal(await md.locator('script,img,svg,iframe').count(), 0);
            const onAttrs = await md.evaluate((node) => [...node.querySelectorAll('*')].flatMap((n) => [...n.attributes].map((a) => a.name)).filter((n) => n.startsWith('on')));
            assert.deepEqual(onAttrs, []);
            assert.equal(await page.evaluate(() => window.__tableInjected), undefined);
            await noOverflow(page);
            await page.close();
        } finally {
            state.markdownXssInjection = null;
        }
    });

    await check('success action fires a toast and #cn-toasts is mounted inside #codenavi', async () => {
        state.historyMockMode = true;
        state.algoSuccessMockMode = true;
        const page = await openPage(desktop, '/history');
        try {
            await page.getByRole('button', { name: 'Chi tiết', exact: true }).first().click();
            await page.getByRole('heading', { name: 'Mã nguồn đã nộp' }).waitFor();
            await page.getByRole('button', { name: 'Chạy lại', exact: true }).click();
            const toast = page.locator('#cn-toasts .cn-toast').filter({ hasText: 'Đã gửi lại bài này' });
            await toast.first().waitFor();
            assert.equal(
                await page.evaluate(() => document.querySelector('#cn-toasts')?.parentElement?.id),
                'codenavi',
                '#cn-toasts must live inside the #codenavi app shell (theme token scope, fix 3612b5e)',
            );
            assert.equal(await page.evaluate(() => document.querySelector('#cn-toasts').getAttribute('aria-live')), 'polite');
            await noOverflow(page);
            await page.close();
        } finally {
            state.historyMockMode = false;
            state.algoSuccessMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('split pane: drag persists codenavi.split + restores after reload, arrows resize, double-click resets', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '/problems/8');
            const sep = page.locator('.cn-workspace .cn-split-separator');
            await sep.waitFor();
            assert.equal(await sep.getAttribute('role'), 'separator');
            assert.equal(await sep.getAttribute('aria-orientation'), 'vertical');
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.split')), null);
            const box = await sep.boundingBox();
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await page.mouse.down();
            for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width / 2 + i * 14, box.y + box.height / 2);
            await page.mouse.up();
            const persisted = await page.evaluate(() => localStorage.getItem('codenavi.split'));
            assert(persisted, 'drag must persist codenavi.split');
            assert.notEqual(Number.parseFloat(persisted), 0.42, 'drag must change the default 0.42 ratio');
            assert.equal(await sep.getAttribute('aria-valuenow'), String(Math.round(Number.parseFloat(persisted) * 100)));
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await sep.waitFor();
            assert.equal(await sep.getAttribute('aria-valuenow'), String(Math.round(Number.parseFloat(persisted) * 100)), 'ratio restored after reload');
            const before = Number(await sep.getAttribute('aria-valuenow'));
            await sep.focus();
            await page.keyboard.press('ArrowRight');
            const afterRight = Number(await sep.getAttribute('aria-valuenow'));
            assert(Math.abs(afterRight - before - 2) <= 1, `ArrowRight should grow aria-valuenow by ~2 (${before} -> ${afterRight})`);
            await page.keyboard.press('ArrowLeft');
            const afterLeft = Number(await sep.getAttribute('aria-valuenow'));
            assert(Math.abs(afterLeft - before) <= 1, `ArrowLeft should shrink back (${afterRight} -> ${afterLeft})`);
            await sep.dblclick();
            assert.equal(await page.evaluate(() => localStorage.getItem('codenavi.split')), '0.42');
            assert.equal(await sep.getAttribute('aria-valuenow'), '42', 'double-click resets to the default ratio');
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('390px workspace hides the split separator and keeps the data-panel tabs with noOverflow', async () => {
        const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, locale: 'vi-VN' });
        mobile.setDefaultTimeout(10000);
        await attachInterceptor(mobile);
        await mobile.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(mobile, '/problems/8');
            await page.locator('.cn-mobile-tabs button').first().waitFor();
            assert.equal(await page.locator('.cn-split-separator').count(), 1);
            assert.equal(await page.evaluate(() => document.querySelector('.cn-split-separator').hidden), true, 'separator hidden at <=740px');
            assert.equal(await page.locator('.cn-mobile-tabs button').count(), 2);
            await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Trình soạn', exact: true }).click();
            assert.equal(await page.locator('.cn-workspace').getAttribute('data-panel'), 'editor');
            assert.equal(await page.locator('.cn-statement').isVisible(), false);
            assert.equal(await page.locator('.cn-editor-column').isVisible(), true);
            await noOverflow(page);
            await page.locator('.cn-mobile-tabs').getByRole('tab', { name: 'Nội dung', exact: true }).click();
            assert.equal(await page.locator('.cn-workspace').getAttribute('data-panel'), 'statement');
            assert.equal(await page.locator('.cn-statement').isVisible(), true);
            await noOverflow(page);
            await page.close();
        } finally {
            await mobile.close();
        }
    });

    await check('workspace IDE: run result history link, console tabs and problem drawer keyboard/inert/focus', async () => {
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.locator('.cn-runbar button[data-action="run"]').click();
            await page.locator('.cn-results .cn-verdict').waitFor({ timeout: 20000 });
            const historyAnchor = page.locator('.cn-results .cn-back');
            await historyAnchor.waitFor();
            assert.equal(await historyAnchor.isVisible(), true, 'result-panel history link must be visible');
            const runBtn = page.locator('.cn-runbar button[data-action="run"]');
            assert.match(
                (await runBtn.getAttribute('aria-describedby')) || '',
                /(^|\s)cn-run-submit-hint(\s|$)/,
                'run button keeps describing itself via the stable hint id',
            );
            assert.equal(await page.locator('#cn-run-submit-hint').count(), 1, 'hint survives result rendering/polling');
            assert.equal(await page.locator('#cn-run-submit-hint').isVisible(), true);
            assert.equal(await page.locator('#cn-result-status').getAttribute('role'), 'status');
            await page.waitForFunction(() => (document.querySelector('#cn-result-status')?.textContent || '').trim().length > 0);
            assert.equal(await page.locator('#cn-console-result').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-console-result').getAttribute('aria-labelledby'), 'cn-console-tab-result');

            const resultTab = page.locator('#cn-console-tab-result');
            const testcaseTab = page.locator('#cn-console-tab-testcase');
            await resultTab.waitFor();
            assert.equal(await resultTab.getAttribute('aria-selected'), 'true');
            assert.equal(await testcaseTab.getAttribute('role'), 'tab');
            assert.equal(await page.locator('#cn-console-testcase').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-console-testcase').getAttribute('aria-labelledby'), 'cn-console-tab-testcase');
            assert.equal(await page.locator('.cn-results').isVisible(), true);
            await testcaseTab.click();
            assert.equal(await testcaseTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('.cn-results').isVisible(), false, 'result panel hides on Testcase tab');
            assert.equal(await page.locator('.cn-custom-panel').isVisible(), true, 'custom panel shows on Testcase tab');
            await testcaseTab.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await resultTab.getAttribute('aria-selected'), 'true', 'arrow keys move console tab selection');
            assert.equal(await page.locator('.cn-results').isVisible(), true);

            const drawerBtn = page.locator('[data-action="open-problem-drawer"]');
            await drawerBtn.click();
            const overlay = page.locator('.cn-drawer-overlay');
            await overlay.waitFor({ state: 'visible' });
            const search = page.locator('.cn-drawer-panel input[type=search]');
            assert.equal(await search.evaluate((node) => document.activeElement === node), true, 'drawer focuses search input');
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), '', 'workspace background is inert while drawer open');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), true, 'drawer locks background scroll');
            assert.equal(await page.locator('.cn-drawer-panel').getAttribute('aria-labelledby'), 'cn-drawer-title', 'drawer dialog is labelled by its visible heading');
            assert.equal(await page.locator('#cn-drawer-list').getAttribute('role'), 'tabpanel');
            const activeTrack = page.locator('.cn-drawer-track[aria-selected="true"]');
            const beforeTrack = await activeTrack.textContent();
            await activeTrack.focus();
            await page.keyboard.press('ArrowRight');
            assert.notEqual(await page.locator('.cn-drawer-track[aria-selected="true"]').textContent(), beforeTrack);
            assert.equal(await page.locator('.cn-drawer-track[tabindex="0"]').count(), 1, 'single roving tab stop in drawer tracks');
            assert.equal(
                await page.locator('#cn-drawer-list').getAttribute('aria-labelledby'),
                await page.locator('.cn-drawer-track[aria-selected="true"]').getAttribute('id'),
                'drawer tabpanel is labelled by the active tab',
            );
            await page.locator('.cn-drawer-track').first().click();
            await search.fill('Tìm ngưỡng đầu tiên');
            const firstItem = page.locator('.cn-drawer-item').first();
            await firstItem.waitFor();
            assert.equal(await firstItem.getAttribute('data-drawer-problem'), '8');
            assert.match(await firstItem.textContent(), /Đã giải|Đã thử|Chưa làm/);
            await page.keyboard.press('Escape');
            await overlay.waitFor({ state: 'hidden' });
            assert.equal(await page.locator('#cn-main').getAttribute('inert'), null, 'background inert restored after drawer close');
            assert.equal(await page.evaluate(() => document.body.classList.contains('cn-modal-open')), false, 'drawer releases background scroll lock');
            assert.equal(await drawerBtn.evaluate((node) => document.activeElement === node), true, 'focus returns to drawer trigger');
        } finally {
            await page.close();
        }
    });

    await check('custom run matching a public sample renders two-pane diff + pass chip; submit keeps hidden-test protection', async () => {
        state.customDiffFixtureMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            const input = await openCustomCase(page);
            await input.fill(stringifyJson(algoManifest.samples[0].input));
            await page.getByRole('button', { name: '▷ Chạy tùy chọn', exact: true }).click();
            const diff = page.locator('.cn-diff');
            await diff.waitFor();
            assert.equal(await diff.locator('.cn-diff-pane').count(), 2, 'two-pane expected/actual diff');
            assert((await diff.locator('.cn-diff-pane').first().textContent()).includes('Kỳ vọng'));
            assert.ok((await diff.locator('.cn-diff-pane').first().locator('div').count()) >= 1, 'diff rows rendered');
            const chip = page.locator('.cn-sample-chips span');
            assert.equal(await chip.count(), 1);
            const chipText = await chip.textContent();
            assert(chipText.includes('Ví dụ 1') && chipText.includes('✓'), `sample chip must pass, got "${chipText}"`);
            // Submit path never leaks hidden test data.
            state.algoSuccessMockMode = true;
            await page.getByRole('button', { name: 'Nộp bài →', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            await page.getByText('Dữ liệu của bộ test ẩn được bảo vệ.', { exact: true }).waitFor();
            assert.equal(await page.locator('.cn-diff').count(), 0, 'diff viewer only for run records, never submit');
            await noOverflow(page);
            await page.close();
        } finally {
            state.customDiffFixtureMode = false;
            state.algoSuccessMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('judging stepper walks Queued -> Running -> Finished on a fixture-gated submission', async () => {
        state.pendingMode = true;
        const hold = (state.stepperHold = responseDelay());
        const page = await openPage(desktop, '/problems/8');
        try {
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# stepper draft' + String.fromCharCode(10));
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            const stepper = page.locator('ol.cn-stepper');
            await stepper.waitFor();
            // The first poll is held, so the Queued step is observable deterministically.
            await waitForFixture(hold.entered, 'first poll hold');
            await stepper.locator('li[data-step="active"]').filter({ hasText: '1. Chờ chấm' }).waitFor();
            assert.equal(await stepper.locator('li').count(), 3);
            hold.release();
            await stepper.locator('li[data-step="active"]').filter({ hasText: '2. Đang chấm' }).waitFor();
            assert.equal(await page.locator('.cn-verdict').textContent(), 'running');
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            const steps = stepper.locator('li');
            assert.deepEqual(await steps.allTextContents(), ['1. Chờ chấm', '2. Đang chấm', '3. Hoàn tất']);
            assert.deepEqual(await steps.evaluateAll((lis) => lis.map((li) => li.dataset.step)), ['done', 'done', 'active']);
            await page.close();
        } finally {
            state.stepperHold?.release();
            state.stepperHold = null;
            state.pendingMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('resume-after-reload re-attaches a running submission and lands the final verdict', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        state.resumeMockMode = true;
        state.pendingMode = true;
        try {
            const page = await openPage(context, '/problems/8');
            await page.getByRole('textbox', { name: 'Mã nguồn lời giải' }).fill('# resume draft\n');
            await page.getByRole('button', { name: '▷ Chạy mẫu', exact: true }).click();
            await page.locator('.cn-verdict').filter({ hasText: /^running$/ }).waitFor();
            const pollsBefore = state.polls;
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.locator('ol.cn-stepper li[data-step="active"]').filter({ hasText: '2. Đang chấm' }).waitFor();
            const deadline = Date.now() + 8000;
            while (state.polls <= pollsBefore && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
            assert(state.polls > pollsBefore, 'polling must resume after reload');
            state.pendingMode = false;
            await page.locator('.cn-verdict').filter({ hasText: /^AC$/ }).waitFor();
            await page.locator('ol.cn-stepper li[data-step="active"]').filter({ hasText: '3. Hoàn tất' }).waitFor();
            await page.close();
        } finally {
            state.pendingMode = false;
            state.resumeMockMode = false;
            await context.close();
        }
    });

    await check('canvas: drag persists layout + restores after reload, unwire removes edge, wheel zoom changes zoom%, minimap, keyboard select+nudge', async () => {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'vi-VN' });
        context.setDefaultTimeout(10000);
        await attachInterceptor(context);
        await context.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        try {
            const page = await openPage(context, '/problems/41');
            await page.locator('.cn-sd-workbench').waitFor();
            const layoutKeyOf = () => page.evaluate(() => Object.keys(localStorage).find((k) => k.endsWith(':layout')) || null);
            const readApp = async () => {
                const k = await layoutKeyOf();
                return k ? page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.app ?? null, k) : null;
            };
            assert.equal(await page.locator('.cn-sd-minimap').count(), 1, 'minimap exists');
            await page.locator('.cn-sd-minimap rect').first().waitFor();
            // Wheel zoom changes the zoom% indicator and persists the view transform.
            const stage = page.locator('.cn-sd-stage');
            await stage.scrollIntoViewIfNeeded();
            const zoomLbl = page.locator('.cn-sd-zoom-label');
            assert.equal((await zoomLbl.textContent()).trim(), '100%');
            const stageBox = await stage.boundingBox();
            await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + Math.min(stageBox.height / 2, 980 - stageBox.y));
            await page.mouse.wheel(0, -300);
            await page.waitForFunction(() => document.querySelector('.cn-sd-zoom-label').textContent.trim() !== '100%');
            assert(Number.parseInt(await zoomLbl.textContent(), 10) > 100, 'wheel up zooms in past 100%');
            const viewKey = await page.evaluate(() => Object.keys(localStorage).find((k) => k.endsWith(':layout:view')));
            assert(viewKey, 'view transform persisted under <draft>:layout:view');
            assert(JSON.parse(await page.evaluate((k) => localStorage.getItem(k), viewKey)).scale > 1);
            // Mouse drag of a node changes its position and persists to the layout key.
            const app = page.locator('.cn-sd-node[data-node-id="app"]');
            await app.scrollIntoViewIfNeeded();
            await app.waitFor();
            const before = await readApp();
            const nb = await app.boundingBox();
            assert(nb.y >= 0 && nb.y + nb.height <= 1000, 'node card must be inside the viewport after scroll: ' + JSON.stringify(nb));
            await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
            await page.mouse.down();
            for (let i = 1; i <= 8; i++) await page.mouse.move(nb.x + nb.width / 2 + i * 12, nb.y + nb.height / 2 + i * 8);
            await page.mouse.up();
            const afterDrag = await readApp();
            assert(afterDrag, 'layout key persisted after drag');
            assert(before == null || afterDrag.x !== before.x || afterDrag.y !== before.y, 'mouse drag must move the node');
            await page.reload();
            await page.locator('#cn-account').filter({ hasText: 'Dev Engineer' }).waitFor();
            await page.locator('.cn-sd-workbench').waitFor();
            assert.deepEqual(await readApp(), afterDrag, 'node position restored from the layout key after reload');
            const leftPct = Number.parseFloat(await page.locator('.cn-sd-node[data-node-id="app"]').evaluate((n) => n.style.left));
            assert(Math.abs(leftPct - (afterDrag.x / 860) * 100) < 0.001, 'card left% matches the persisted layout position');
            // Wire app -> dns_1, then unwire via the inspector button.
            await page.locator('.cn-sd-comp-btn[data-component="dns_cdn"]').click();
            await page.locator('.cn-sd-node[data-node-id="dns_1"]').waitFor();
            await page.locator('.cn-sd-node[data-node-id="app"] .cn-sd-port.out').click();
            await page.locator('.cn-sd-wiring-hint').waitFor();
            // Auto-layout may park the new node at the stage edge where Playwright's
            // actionability check sees the workspace container; the port is a plain
            // onclick target, so dispatch the click on the element itself.
            await page.locator('.cn-sd-node[data-node-id="dns_1"] .cn-sd-port.in').dispatchEvent('click');
            await page.locator('path[data-edge="app->dns_1"]').waitFor();
            await page.locator('.cn-sd-node[data-node-id="app"]').click();
            await page.getByRole('button', { name: 'Ngắt nối app → dns_1', exact: true }).click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->dns_1"]').length === 0);
            // Keyboard: focus node, Enter selects, ArrowRight nudges (+8px, persisted).
            const app2 = page.locator('.cn-sd-node[data-node-id="app"]');
            await app2.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelector('.cn-sd-node[data-node-id="app"]')?.classList.contains('selected'));
            const x0 = (await readApp()).x;
            await page.keyboard.press('ArrowRight');
            await page.waitForFunction((x) => {
                const k = Object.keys(localStorage).find((kk) => kk.endsWith(':layout'));
                return JSON.parse(localStorage.getItem(k)).app.x === x + 8;
            }, x0);
            await noOverflow(page);
            await page.close();
        } finally {
            await context.close();
        }
    });

    await check('canvas wire studio: Wire Tool, 6 wire kinds, Wire Inspector retype/reverse/DAG guard, clone node & Undo/Redo', async () => {
        const page = await openPage(desktop, '/problems/41');
        try {
            await page.locator('.cn-sd-workbench').waitFor();
            // Add Redis cache and switch to Wire Tool + Fallback wire kind.
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.locator('button[data-tool="wire"]').click();
            assert.equal(await page.locator('button[data-tool="wire"]').getAttribute('aria-pressed'), 'true');
            await page.locator('select[data-action="wire-kind"]').selectOption('fallback');

            // Click app -> redis_1 to create a fallback failover wire.
            await page.locator('.cn-sd-node[data-node-id="app"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="fallback"]').waitFor();
            // Verify midpoint SVG pill text AND Wire Inspector SVG swatch lines actually render!
            assert.equal(
                (await page.locator('.cn-sd-edge-label.is-kind-fallback text').first().textContent())?.trim(),
                'Failover',
            );
            assert.ok(
                await page.locator('[data-edge-kind-option="async"] svg line').count() === 1,
                'Wire Inspector SVG swatches must render their stroke line',
            );
            // Wire Inspector opens automatically for the new edge.
            await page.locator('[data-edge-kind-option="async"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();
            assert.equal(
                (await page.locator('.cn-sd-edge-label.is-kind-async text').first().textContent())?.trim(),
                'Async',
            );

            // Reverse wire flips app->redis_1 to redis_1->app, then reverse back!
            await page.locator('button[data-action="reverse-edge"]').click();
            await page.locator('path.cn-sd-edge[data-edge="redis_1->app"][data-edge-kind="async"]').waitFor();
            await page.locator('button[data-action="reverse-edge"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();

            // Verify Topology JSON encodes kind: "async".
            await page.locator('button[data-action="toggle-json"]').click();
            const parsed1 = JSON.parse(await page.getByRole('textbox', { name: 'Topology JSON' }).inputValue());
            assert.ok(parsed1.edges.some((e) => e.from === 'app' && e.to === 'redis_1' && e.kind === 'async'));

            // Delete wire -> Undo restores it -> Redo removes it.
            await page.locator('button[data-action="delete-edge"]').click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->redis_1"]').length === 0);
            await page.locator('button[data-action="undo"]').click();
            await page.locator('path.cn-sd-edge[data-edge="app->redis_1"][data-edge-kind="async"]').waitFor();
            await page.locator('button[data-action="redo"]').click();
            await page.waitForFunction(() => document.querySelectorAll('path[data-edge="app->redis_1"]').length === 0);

            // Switch back to Select mode and verify Node Clone creates redis_2 and updates budget.
            await page.locator('button[data-tool="select"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').click();
            await page.locator('button[data-action="duplicate-node"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_2"]').waitFor();

            // DAG cycle guard blocks db -> ingress on starter topology.
            await page.locator('button[data-tool="wire"]').click();
            await page.locator('.cn-sd-node[data-node-id="db"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-node[data-node-id="ingress"]').dispatchEvent('pointerdown', { button: 0 });
            await page.locator('.cn-sd-feedback').filter({ hasText: /vòng lặp|cycle/i }).waitFor();
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('pattern studio: Play auto-advances the stepper then pause freezes it; UML node Enter activates', async () => {
        const page = await openPage(desktop, '/problems/62');
        try {
            await page.locator('button[data-left-tab="arch"]').click();
            await page.locator('.cn-ps-uml-svg').waitFor();
            const umlNode = page.locator('.cn-ps-uml-node[data-uml-node="PricingStrategy"]');
            await umlNode.focus();
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => document.querySelector('.cn-ps-uml-node[data-uml-node="PricingStrategy"]')?.classList.contains('selected'));
            assert((await page.locator('.cn-ps-uml-detail').textContent()).includes('PricingStrategy'));
            const readout = page.locator('.cn-ps-seq-readout');
            assert((await readout.textContent()).includes('Bước 1/3'));
            // prev/play/next controls; the middle button toggles and relabels itself.
            const playBtn = page.locator('.cn-ps-seq-controls .cn-button').nth(1);
            assert.equal(await playBtn.textContent(), '▶ Phát');
            await playBtn.click();
            await readout.filter({ hasText: 'Bước 2/3' }).waitFor();
            assert.equal(await playBtn.getAttribute('aria-pressed'), 'true');
            assert.equal(await playBtn.textContent(), '⏸ Tạm dừng');
            await playBtn.click();
            assert.equal(await playBtn.getAttribute('aria-pressed'), 'false');
            const frozen = await readout.textContent();
            await page.waitForTimeout(1300); // bounded: one play interval is 1100ms
            assert.equal(await readout.textContent(), frozen, 'pause must freeze auto-advance');
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('workspace Editorial + History left tabs switch with aria-selected', async () => {
        state.historyMockMode = true;
        const page = await openPage(desktop, '/problems/8');
        try {
            const tabs = page.locator('.cn-left-tabs [data-left-tab]');
            await tabs.first().waitFor();
            assert.equal(await tabs.count(), 3, 'Algorithm problem #8 hides the Architecture / UML tab');
            const problem = page.locator('button[data-left-tab="problem"]');
            const editorial = page.locator('button[data-left-tab="editorial"]');
            const history = page.locator('button[data-left-tab="history"]');
            assert.equal(await page.locator('button[data-left-tab="arch"]').count(), 0);
            assert.equal(await page.locator('.cn-left-tabs').getAttribute('role'), 'tablist');
            assert.ok(await page.locator('.cn-left-tabs').getAttribute('aria-label'), 'left tablist has an accessible name');
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            assert.equal(await problem.getAttribute('tabindex'), '0');
            assert.equal(await editorial.getAttribute('tabindex'), '-1');
            assert.equal(await problem.getAttribute('aria-controls'), 'cn-left-panel-problem');
            assert.equal(await page.locator('#cn-left-panel-problem').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-left-panel-problem').getAttribute('aria-labelledby'), 'cn-left-tab-problem');
            await problem.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await editorial.getAttribute('aria-selected'), 'true', 'ArrowRight skips hidden arch tab and moves to editorial');
            assert.equal(await page.locator('#cn-left-panel-editorial').getAttribute('role'), 'tabpanel');
            assert.equal(await page.locator('#cn-left-panel-editorial').getAttribute('aria-labelledby'), 'cn-left-tab-editorial');
            await page.keyboard.press('Home');
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            await editorial.click();
            assert.equal(await editorial.getAttribute('aria-selected'), 'true');
            assert.equal(await problem.getAttribute('aria-selected'), 'false');
            assert.equal(await page.locator('.cn-statement .cn-left-tab-pane:visible').count(), 1);
            const editorialMarkdown = page.locator('#cn-left-panel-editorial .cn-markdown');
            await editorialMarkdown.waitFor();
            assert.ok(((await editorialMarkdown.textContent()) || '').trim().length > 20, 'publicProblem must expose sanitized editorial content to the Editorial tab');
            await history.click();
            assert.equal(await history.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-left-panel-history').getAttribute('aria-labelledby'), 'cn-left-tab-history');
            await page.locator('.cn-statement .cn-table tbody tr').first().waitFor();
            assert.equal(await page.locator('.cn-statement .cn-left-tab-pane:visible').count(), 1);
            await problem.click();
            assert.equal(await problem.getAttribute('aria-selected'), 'true');
            await page.locator('#cn-left-panel-problem .cn-markdown:visible').waitFor();
            await noOverflow(page);
            await page.close();

            const archPage = await openPage(desktop, '/problems/62');
            try {
                const archTabs = archPage.locator('.cn-left-tabs [data-left-tab]');
                await archTabs.first().waitFor();
                assert.equal(await archTabs.count(), 4, 'Design Pattern problem #62 shows the Architecture / UML tab');
                const archProblem = archPage.locator('button[data-left-tab="problem"]');
                const arch = archPage.locator('button[data-left-tab="arch"]');
                await archProblem.focus();
                await archPage.keyboard.press('ArrowRight');
                assert.equal(await arch.getAttribute('aria-selected'), 'true', 'ArrowRight moves to arch tab on #62');
                assert.equal(await archPage.locator('#cn-left-panel-arch').getAttribute('role'), 'tabpanel');
                assert.equal(await archPage.locator('#cn-left-panel-arch').getAttribute('aria-labelledby'), 'cn-left-tab-arch');
                await noOverflow(archPage);
            } finally {
                await archPage.close().catch(() => {});
            }
        } finally {
            state.historyMockMode = false;
            await page.close().catch(() => {});
        }
    });

    await check('author split preview renders markdown safely (one table, https-only link, zero script/img/svg/on*)', async () => {
        const page = await openPage(desktop, '/author');
        await page.locator('.cn-file-picker').waitFor();
        assert.equal(await page.locator('.cn-file-picker input[type=file]').count(), 1, 'accessible file input stays in the DOM');
        assert.equal(await page.locator('.cn-author-page .cn-author-toolbar').count(), 1, 'authoring toolbar card is present');
        try {
            await page.locator('form.cn-form').waitFor();
            const viTab = page.locator('#cn-author-tab-vi');
            const enTab = page.locator('#cn-author-tab-en');
            await viTab.waitFor();
            assert.equal(await viTab.getAttribute('aria-controls'), 'cn-author-panel-vi');
            assert.equal(await enTab.getAttribute('aria-controls'), 'cn-author-panel-en');
            await viTab.focus();
            await page.keyboard.press('ArrowRight');
            assert.equal(await enTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-author-panel-en').isVisible(), true);
            assert.equal(await page.evaluate(() => document.activeElement?.id), 'cn-author-tab-en');
            await page.keyboard.press('Home');
            assert.equal(await viTab.getAttribute('aria-selected'), 'true');
            assert.equal(await page.locator('#cn-author-panel-vi').isVisible(), true);
            const stmt = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            await stmt.fill(
                '# Xem trước\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n[an toàn](https://example.com/x) và [độc](javascript:alert(1))\n\n<script>window.__authorInjected=true</script>',
            );
            const preview = page.locator('.cn-author-preview');
            await preview.locator('table.cn-table').waitFor();
            assert.equal(await preview.locator('table.cn-table').count(), 1);
            assert.equal(await preview.locator('table.cn-table thead th').count(), 2);
            assert.equal(await preview.locator('table.cn-table tbody tr').count(), 1);
            const link = preview.locator('a');
            assert.equal(await link.count(), 1);
            assert.equal(await link.getAttribute('href'), 'https://example.com/x');
            assert.match(await link.getAttribute('rel') || '', /noopener/);
            assert.equal(await link.getAttribute('target'), '_blank');
            assert((await preview.textContent()).includes('[độc](javascript:alert(1))'));
            assert.equal(await preview.locator('script,img,svg,iframe').count(), 0);
            const onAttrs = await preview.evaluate((node) => [...node.querySelectorAll('*')].flatMap((n) => [...n.attributes].map((a) => a.name)).filter((n) => n.startsWith('on')));
            assert.deepEqual(onAttrs, []);
            assert.equal(await page.evaluate(() => window.__authorInjected), undefined);
            assert.equal(await page.locator('.cn-author-split .cn-split-separator').count(), 1, 'author split pane separator present');
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('author unsaved draft restores after reload and discard clears local storage', async () => {
        const page = await openPage(desktop, '/author');
        try {
            await page.locator('form.cn-form').waitFor();
            await page.evaluate(() => {
                for (const key of Object.keys(localStorage)) {
                    if (key.startsWith('codenavi:author:draft:')) localStorage.removeItem(key);
                }
            });
            await page.reload();
            await page.locator('form.cn-form').waitFor();
            const title = page.getByRole('textbox', { name: 'Tên bài', exact: true });
            const statement = page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true });
            const draftTitle = `Bản nháp chưa lưu ${Date.now()}`;
            const draftStatement = 'Nội dung nháp sẽ khôi phục sau khi tải lại trang.';
            await title.fill(draftTitle);
            await statement.fill(draftStatement);
            await page.waitForTimeout(700);
            const stored = await page.evaluate(() =>
                Object.keys(localStorage).filter((key) => key.startsWith('codenavi:author:draft:')),
            );
            assert.ok(stored.length >= 1, 'draft is persisted under the author draft namespace');
            await page.reload();
            await page.locator('form.cn-form').waitFor();
            const banner = page.locator('.cn-author-draft-status:not([hidden])');
            await banner.waitFor();
            assert.match(await banner.locator('.cn-author-draft-message').textContent(), /khôi phục|restored/i);
            assert.equal(await page.getByRole('textbox', { name: 'Tên bài', exact: true }).inputValue(), draftTitle);
            assert.equal(await page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true }).inputValue(), draftStatement);
            await banner.locator('.cn-author-draft-discard').click();
            await page.waitForFunction(() => {
                const node = document.querySelector('.cn-author-draft-status');
                return !node || node.hidden;
            });
            assert.equal(await page.getByRole('textbox', { name: 'Tên bài', exact: true }).inputValue(), '');
            assert.equal(await page.getByRole('textbox', { name: 'Mô tả tiếng Việt', exact: true }).inputValue(), '');
            assert.equal(
                await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('codenavi:author:draft:')).length),
                0,
                'discard removes the stored draft',
            );
            await noOverflow(page);
        } finally {
            await page.close().catch(() => {});
        }
    });
}
