/**
 * Modular E2E suite: game (2 scenarios).
 */
export async function runGameSuite(ctx) {
    const {
        assert, base, origin, desktop, dpFactoryManifest,
        check, snapshot, noOverflow, openPage,
    } = ctx;

    await check('game World 4 labels, real hint content/disclosures and playable pattern levels with stars', async () => {
        const page = await openPage(desktop, '/game');
        page.on('dialog', (dialog) => dialog.accept());
        try {
            const world4 = page.locator('.cn-game-world[data-world-id="world-4-ai"]');
            await world4.waitFor();
            assert.match(await world4.locator('.cn-game-world-title').textContent(), /AI \/ RAG/);
            assert.match(await world4.locator('.cn-game-world-desc').textContent(), /vector DB|semantic cache|token/i);
            assert.equal(await world4.locator('.cn-game-level').count(), 5);
            const world3 = page.locator('.cn-game-world[data-world-id="world-3-chaos"]');
            assert.match(await world3.locator('.cn-game-world-title').textContent(), /Chaos/);
            assert.doesNotMatch(await world4.textContent(), /agent-loop-cost/, 'raw topic slugs are localized on cards');
            const upNext = page.locator('.cn-game-next-rec');
            await upNext.waitFor();
            assert.equal(await upNext.getAttribute('role'), 'region');
            const upNextId = await upNext.getAttribute('data-level-id');
            assert.match(upNextId || '', /^\d+$/);
            assert.equal(await upNext.locator('.cn-game-next-rec-link').getAttribute('href'), `${base}/game/level/${upNextId}`);
            assert.ok(((await upNext.locator('.cn-game-next-rec-reason').textContent()) || '').trim().length > 5);
            assert.match(await upNext.locator('.cn-game-next-rec-title').textContent(), new RegExp(`^${upNextId} · `));
            await noOverflow(page);

            await page.goto(`${origin}${base}/game/level/50`);
            await page.locator('.cn-game-level').waitFor();
            const waitHint = async (locator, pattern) => {
                const id = await locator.getAttribute('aria-controls');
                await page.waitForFunction(
                    ([contentId, reSource]) =>
                        (document.getElementById(contentId)?.textContent || '').trim().length > 20 &&
                        new RegExp(reSource).test(document.getElementById(contentId)?.textContent || ''),
                    [id, pattern.source],
                );
            };
            const nudge = page.locator('[data-testid="hint-tier-nudge"]');
            await nudge.click();
            await waitHint(nudge, /Bối cảnh/);
            const nudgeContent = page.locator(`#${await nudge.getAttribute('aria-controls')}`);
            await nudgeContent.waitFor({ state: 'visible' });
            assert.match(await nudgeContent.textContent(), /vector_db/);
            assert.equal(await nudge.getAttribute('aria-expanded'), 'true');
            const diagram = page.locator('[data-testid="hint-tier-diagram"]');
            await diagram.click();
            await waitHint(diagram, /Thành phần được phép|Allowed components/);
            const diagramContent = page.locator(`#${await diagram.getAttribute('aria-controls')}`);
            await diagramContent.waitFor({ state: 'visible' });
            assert.match(await diagramContent.textContent(), /vector_db|CSDL Vector/i);
            const solution = page.locator('[data-testid="hint-tier-solution"]');
            await solution.click();
            await waitHint(solution, /semanticCache/);
            const solutionContent = page.locator(`#${await solution.getAttribute('aria-controls')}`);
            await solutionContent.waitFor({ state: 'visible' });
            assert.match(await solutionContent.textContent(), /tieredRouting/);
            assert.match(await page.locator('[data-testid="hint-cap-warning"]').textContent(), /1 sao|1 star/i);
            await noOverflow(page);

            await page.goto(`${origin}${base}/game/level/53`);
            await page.locator('.cn-game-level-pattern').waitFor();
            assert.equal(await page.locator('.cn-sd-workbench').count(), 0, 'pattern level must not render the topology workbench');
            await page.locator('.cn-game-pattern-panel').waitFor();
            assert.match(await page.locator('.cn-game-pattern-statement').textContent(), /Factory Method/);
            assert.equal(await page.locator('.cn-game-pattern-cta').count(), 0, 'pattern levels are playable in-game');
            assert.match(await page.locator('.cn-game-pattern-editorial-note').textContent(), /Lời giải|Solution/i);
            const runtimeSelect = page.locator('.cn-game-pattern-runtime');
            await runtimeSelect.waitFor();
            const runtimeOptions = await runtimeSelect.locator('option').evaluateAll((nodes) => nodes.map((node) => node.value));
            assert.ok(runtimeOptions.includes('javascript'), 'dev-local pattern capability includes javascript');
            await runtimeSelect.selectOption('javascript');
            const editor = page.getByRole('textbox', { name: 'Mã nguồn lời giải' });
            await editor.waitFor();
            assert.ok((await editor.inputValue()).length > 20, 'pattern starter code is loaded');
            assert.equal(await page.locator('.cn-game-pattern-blueprint').count(), 1);
            await editor.fill(dpFactoryManifest.referenceSolutions.javascript);
            await page.locator('[data-action="game-run"]').click();
            await page.locator('.cn-game-pattern-result .cn-ps-verdict-section').waitFor();
            await page.locator('[data-action="game-submit"]').click();
            await page.locator('.cn-game-status').filter({ hasText: 'Kiểm tra đạt.' }).waitFor();
            assert.equal(await page.locator('.cn-game-stars').getAttribute('aria-label'), 'Tổng sao: 3/3');
            await noOverflow(page);
            await snapshot(page, '1440-game-pattern-playable');
            await page.locator('[data-testid="hint-tier-nudge"]').click();
            await page.locator('.cn-game-hint-content:visible').waitFor();
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });

    await check('game level 95: Mission Brief, Prev/Next nav, Preflight Coach, Live Tick HUD, Node Health & Draft Persistence', async () => {
        const page = await openPage(desktop, '/game/level/95');
        try {
            await page.locator('.cn-game-brief').waitFor();
            assert.match(await page.locator('.cn-game-brief-body').textContent(), /webhook/i);
            assert.ok((await page.locator('.cn-game-level-nav a').count()) >= 1, 'campaign prev/next nav links must render');
            // Starter topology for #95 has immediate retry + DB pool risk.
            assert.ok((await page.locator('[data-preflight-id="IMMEDIATE_RETRY_RISK"]').count()) === 1, 'preflight must flag immediate retry');
            assert.ok((await page.locator('[data-preflight-id="DB_POOL_RISK"]').count()) === 1, 'preflight must flag DB pool risk');

            // Add an unconnected Redis cache -> orphan badge + preflight pill.
            await page.locator('.cn-sd-comp-btn[data-component="redis_cache"]').click();
            await page.locator('.cn-sd-node[data-node-id="redis_1"].is-orphan').waitFor();
            assert.ok((await page.locator('[data-preflight-id="ORPHAN_NODES"]').count()) === 1, 'preflight must flag orphan nodes');

            // Reload preserves the draft topology, then Reset Starter clears it.
            await page.reload();
            await page.locator('.cn-sd-node[data-node-id="redis_1"]').waitFor();
            await page.getByRole('button', { name: /Khôi phục mẫu đầu|Reset starter/ }).click();
            await page.waitForFunction(() => !document.querySelector('.cn-sd-node[data-node-id="redis_1"]'));

            // Run simulation -> live HUD, SLA pass/fail pills, Node Health breakdown, scrubber sync & node focus.
            await page.locator('[data-action="game-run"]').click();
            await page.locator('.cn-sd-stamp').first().waitFor({ timeout: 25000 });
            await page.locator('.cn-sd-live-hud').waitFor();
            await page.locator('.cn-sd-node-health').waitFor();
            assert.ok(
                (await page.locator('.cn-sd-sla-pill.is-pass, .cn-sd-sla-pill.is-fail').count()) >= 4,
                'SLA scorecard pills must show live pass/fail state after run',
            );
            const scrubber = page.locator('.cn-sd-scrubber');
            await scrubber.fill('0');
            await scrubber.dispatchEvent('input');
            assert.match(await page.locator('.cn-sd-live-hud-text').textContent(), /Tick 1\//);
            const firstHealthRow = page.locator('.cn-sd-health-row').first();
            const targetNodeId = await firstHealthRow.getAttribute('data-health-node');
            await firstHealthRow.click();
            await page.waitForFunction(
                (id) => document.querySelector(`.cn-sd-node[data-node-id="${id}"]`)?.classList.contains('selected'),
                targetNodeId,
            );
            await noOverflow(page);
            await page.close();
        } finally {
            await page.close().catch(() => {});
        }
    });
}
