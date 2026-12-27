import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { runRagFlowPhase74Audit, canonicalJson, EVIDENCE_REL, SVG_BEFORE_REL, SVG_AFTER_REL } from '../../infra/release/rag-flow-phase74-audit.mjs';
import { buildRagFlowDiagramModel } from '../../apps/web/src/domain/sysdesign/rag-flow-diagram.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

function loadPlaywright() {
    try { return require('playwright-core'); } catch { return require('D:/CodeNavi/node_modules/playwright-core'); }
}

function chromePath() {
    for (const p of [process.env.CODENAVI_CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean)) {
        try { readFileSync(p); return p; } catch { /* next */ }
    }
    return undefined;
}

test('Phase 74 flow diagram model: cache positions, tokens, budget reference, hidden wave guard, deterministic canonical artifacts', async () => {
    const { doc, svgBefore, svgAfter } = await runRagFlowPhase74Audit();
    const committedJson = readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n');
    const committedSvgBefore = readFileSync(resolve(ROOT, SVG_BEFORE_REL), 'utf8').replace(/\r\n/g, '\n');
    const committedSvgAfter = readFileSync(resolve(ROOT, SVG_AFTER_REL), 'utf8').replace(/\r\n/g, '\n');

    assert.equal(canonicalJson(doc), committedJson, 'canonical evidence JSON byte-identical to live audit');
    assert.equal(svgBefore, committedSvgBefore, 'before-retrieval SVG matches committed file after archive line-ending normalization');
    assert.equal(svgAfter, committedSvgAfter, 'after-retrieval SVG matches committed file after archive line-ending normalization');

    const s = doc.summary;
    assert.equal(s.beforeModelCallsPerSecond, 114.75);
    assert.equal(s.afterModelCallsPerSecond, 114.75);
    assert.equal(s.beforeRetrievalCallsPerSecond, 114.75);
    assert.equal(s.afterRetrievalCallsPerSecond, 153);
    assert.equal(s.modelCallsIdenticalAcrossCachePositions, true);
    assert.equal(s.retrievalHigherWhenCacheAfterRetrieval, true);
    assert.equal(s.providerRealCallCountTotal, 0);
    assert.equal(s.hiddenWaveIdLeaks, 0);
    assert.deepEqual(s.tc74CrossCheckBefore, { modelCallsPerSecond: 15, retrievalCallsPerSecond: 15, tokensPerSecond: 3000 });
    assert.deepEqual(s.tc74CrossCheckAfter, { modelCallsPerSecond: 15, retrievalCallsPerSecond: 20, tokensPerSecond: 3000 });
    assert.equal(s.budgetAndCostBefore.isRealQuote, false);
    assert.equal(s.budgetAndCostTieredRoutingAfter.isRealQuote, false);
    assert.ok(s.budgetAndCostTieredRoutingAfter.simulatedTokenWindowCostUsd < s.budgetAndCostAfter.simulatedTokenWindowCostUsd);

    // Hidden wave rejected by guard.
    assert.throws(
        () => buildRagFlowDiagramModel({
            publicWave: { id: 'hidden-x', visibility: 'hidden', rps: 300, aiRatio: 0.85, avgTokensPerReq: 1200 },
            sla: { goldBudgetUsd: 550, silverBudgetUsd: 620, hardBudgetUsd: 700 },
        }),
        /HIDDEN_WAVE_NOT_ALLOWED/,
    );

    // XML entity escaping: every raw ampersand is a valid entity.
    for (const svg of [svgBefore, svgAfter]) {
        for (const m of svg.matchAll(/&/g)) {
            const tail = svg.slice(m.index, m.index + 6);
            assert.ok(/^&(amp|lt|gt|quot);/.test(tail), `unescaped ampersand near: ${svg.slice(m.index - 20, m.index + 20)}`);
        }
        assert.ok(svg.trimStart().startsWith('<svg') && svg.trimEnd().endsWith('</svg>'));
        assert.ok(!svg.includes('<script') && !svg.includes('href='));
    }
});

test('Phase 74 Chromium real DOM: SVG diagram nodes, edges, token/budget/throughput labels and scope notice rendered', { timeout: 60000 }, async () => {
    const { svgBefore, svgAfter } = await runRagFlowPhase74Audit();
    const { chromium } = loadPlaywright();
    const executablePath = chromePath();
    const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    try {
        const context = await browser.newContext();
        await context.route('**/*', async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== 'http://ragflow74.test') return route.abort('blockedbyclient');
            return route.fulfill({
                status: 200,
                contentType: 'text/html; charset=utf-8',
                body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>RAG flow diagram</title></head><body><main>${svgBefore.replace(/\r\n/g, '\n')}${svgAfter.replace(/\r\n/g, '\n')}</main></body></html>`,
            });
        });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
        await page.goto('http://ragflow74.test/diagram.html', { waitUntil: 'domcontentloaded' });

        const dom = await page.evaluate(() => {
            return [...document.querySelectorAll('svg')].map((svg) => {
                const nodeIds = [...svg.querySelectorAll('rect[data-node-id]')].map((r) => r.getAttribute('data-node-id'));
                const nodeSet = new Set(nodeIds);
                const edges = [...svg.querySelectorAll('line[data-edge-id]')].map((l) => ({
                    id: l.getAttribute('data-edge-id'),
                    from: l.getAttribute('data-from'),
                    to: l.getAttribute('data-to'),
                    endpointsExist: nodeSet.has(l.getAttribute('data-from')) && nodeSet.has(l.getAttribute('data-to')),
                }));
                const text = svg.textContent || '';
                return {
                    title: svg.querySelector('title')?.textContent || '',
                    desc: svg.querySelector('desc')?.textContent || '',
                    nodeCount: nodeIds.length,
                    edgeCount: edges.length,
                    allEdgeEndpointsExist: edges.every((e) => e.endpointsExist),
                    textHasTokensPerReq: text.includes('1200') && text.includes('token'),
                    textHasThroughput: text.includes('token/s') && text.includes('lượt truy xuất/s'),
                    textHasBudgets: text.includes('550') && text.includes('620') && text.includes('700') && text.includes('USD/tháng'),
                    textHasScopeNotice: text.includes('Simulator chỉ đo tải/chi phí'),
                    textHasCacheBeforeLabel: text.includes('TRƯỚC truy xuất'),
                    textHasCacheAfterLabel: text.includes('SAU truy xuất'),
                };
            });
        });

        assert.equal(dom.length, 2);
        assert.equal(dom[0].textHasCacheBeforeLabel, true);
        assert.equal(dom[0].textHasCacheAfterLabel, false);
        assert.equal(dom[1].textHasCacheAfterLabel, true);
        assert.equal(dom[1].textHasCacheBeforeLabel, false);
        for (const item of dom) {
            assert.ok(item.title.length > 20 && item.desc.length > 60);
            assert.equal(item.nodeCount, 6);
            assert.equal(item.edgeCount, 6);
            assert.equal(item.allEdgeEndpointsExist, true);
            assert.equal(item.textHasTokensPerReq, true);
            assert.equal(item.textHasThroughput, true);
            assert.equal(item.textHasBudgets, true);
            assert.equal(item.textHasScopeNotice, true);
        }
        assert.equal(await page.locator('body').textContent().then((t) => t.includes('wave-rag-peak')), false);
        assert.deepEqual(pageErrors, []);
        await context.close();
    } finally {
        await browser.close();
    }
});
