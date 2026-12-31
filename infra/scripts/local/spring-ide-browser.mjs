import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readPracticeFixtures } from './spring-web-browser.mjs';
import { runFaults } from './spring-ide-faults.mjs';
import { fillCanvas } from './spring-ide-canvas.mjs';

function editableExample(fixture) {
    if (fixture.mode === 'stdin_stdout') {
        return "const [count, ...values] = require('fs').readFileSync(0,'utf8').trim().split(/\\s+/);\n" +
            'let sum = 0n; for (let i = 0; i < Number(count); i++) sum += BigInt(values[i]); console.log(String(sum));';
    }
    if (fixture.mode === 'sql_query') return "SELECT q.id, q.amount FROM orders AS q WHERE q.status = 'paid'";
    if (fixture.mode === 'design_pattern') {
        return [
            "class Transport { deliver(mass) { throw new Error('abstract'); } }",
            "class TruckTransport extends Transport { deliver(mass) { return 'ROAD:' + (5 * mass); } }",
            "class AirTransport extends Transport { deliver(mass) { return 'AIR:' + (50 + 12 * mass); } }",
            "class ShipTransport extends Transport { deliver(mass) { return 'SEA:' + (20 + 2 * mass); } }",
            'class LogisticsCreator {',
            "    createTransport() { throw new Error('abstract'); }",
            '    planDelivery(mass) { return this.createTransport().deliver(mass); }',
            '}',
            'class RoadLogistics extends LogisticsCreator { createTransport() { return new TruckTransport(); } }',
            'class SeaLogistics extends LogisticsCreator { createTransport() { return new ShipTransport(); } }',
            'class AirLogistics extends LogisticsCreator { createTransport() { return new AirTransport(); } }',
            'module.exports = { Transport, LogisticsCreator, TruckTransport, ShipTransport, AirTransport,',
            '    RoadLogistics, SeaLogistics, AirLogistics };',
        ].join('\n');
    }
    const graph = JSON.parse(fixture.reference);
    const ids = new Map(graph.nodes.map((node, i) => [node.id, 'local' + i]));
    for (const node of graph.nodes) node.id = ids.get(node.id);
    for (const edge of graph.edges) {
        edge.from = ids.get(edge.from);
        edge.to = ids.get(edge.to);
    }
    return JSON.stringify(graph);
}

async function create(page, fixture, intent, source) {
    const origin = new URL(page.url()).origin;
    const path = '/codenavi/problems/' + fixture.problemId;
    // Wait for a real heartbeat before the shell reads capabilities.
    const until = performance.now() + 30000;
    for (;;) {
        const response = await page.request.get(origin + '/codenavi/api/v1/judging/capabilities');
        const { capabilities } = await response.json();
        if (capabilities.some(c => c.available && c.mode === fixture.mode && c.runtimeId === fixture.runtimeId)) break;
        assert.ok(performance.now() < until, 'No matching worker heartbeat for ' + fixture.mode);
        await delay(200);
    }
    await page.goto(origin + '/codenavi', { waitUntil: 'domcontentloaded' });
    await page.locator('#cn-main a[href="' + path + '"]:visible').first().click({ timeout: 15000 });
    if (fixture.mode === 'system_design') await fillCanvas(page, source);
    else {
        const runtime = page.locator('.cn-editor-toolbar select').first();
        if (await runtime.inputValue() !== fixture.runtimeId) await runtime.selectOption(fixture.runtimeId);
        await page.locator('textarea.cn-editor').fill(source, { timeout: 12000 });
    }
    const endpoint = '/codenavi/api/v1/' + (intent === 'run' ? 'submissions/runs' : 'submissions');
    const [response] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint),
        page.locator('.cn-runbar [data-action="' + intent + '"]:visible').first().click(),
    ]);
    assert.ok(response.ok(), 'IDE admission HTTP ' + response.status());
    const record = await response.json();
    assert.equal(record.problemId, fixture.problemId);
    assert.equal(record.runtimeId, fixture.runtimeId);
    assert.equal(record.purpose, intent);
    assert.match(record.recordId, /^[a-f0-9-]{36}$/);
    return record.recordId;
}

async function verify(page, id, verdict, onVisible) {
    const canceled = verdict === 'canceled';
    const selector = '#cn-console-result[data-record-id="' + id + '"]' +
        (canceled ? '[data-lifecycle="canceled"]' : '[data-lifecycle="finished"]');
    const check = async () => {
        const title = page.locator(selector + ' .cn-result-title');
        await title.waitFor({ state: 'visible', timeout: 65000 });
        if (!canceled) assert.equal(await page.locator(selector).getAttribute('data-verdict'), verdict);
        assert.match(await title.innerText(), canceled ? /hủy|cancel/i : new RegExp(verdict));
    };
    await check();
    onVisible?.();
    const [response] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/codenavi/api/v1/submissions' &&
            r.request().method() === 'GET'),
        page.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    assert.equal(response.status(), 200);
    const rows = (await response.json()).filter(row => row.recordId === id);
    assert.equal(rows.length, 1);
    if (canceled) assert.match(rows[0].lifecycle, /^cancel(l)?ed$/);
    else assert.equal(rows[0].verdict, verdict);
    await check();
}

export async function runIde({ page, spring, startWorker }) {
    const free = process.env.CODENAVI_LOCAL_FREE_SOURCE === '1';
    const fixtures = await readPracticeFixtures(undefined, free);
    if (free) for (const fixture of fixtures) {
        const source = editableExample(fixture);
        assert.ok(source !== fixture.reference && source !== fixture.mutant);
        fixture.reference = source;
    }
    page.on('response', r => {
        if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname.slice(0, 90));
    });
    page.on('pageerror', error => console.log('IDE error', error.name, error.stack?.split('\n')[1]));
    const faultContext = { page, spring, fixture: fixtures.find(f => f.mode === 'system_design'),
        startWorker, create, verify };
    if (process.argv.includes('--recovery-series')) {
        assert.ok(free, 'recovery series requires the local free source worker');
        return runFaults({ ...faultContext, fixture: fixtures.find(f => f.mode === 'stdin_stdout') }, 30);
    }
    const target = process.argv.find(arg => arg.startsWith('--runtime='))?.slice('--runtime='.length);
    const selected = fixtures.filter(f => !target || f.runtimeId === target);
    assert.ok(selected.length, 'Unknown test runtime');
    for (const fixture of selected) {
        const stop = await startWorker(fixture.mode, fixture.runtimeId);
        try {
            for (const [intent, source, verdict] of [['run', fixture.reference, 'AC'],
                ['submit', fixture.reference, 'AC'], ['submit', fixture.mutant, 'WA']]) {
                const id = await create(page, fixture, intent, source);
                await verify(page, id, verdict);
                console.log(JSON.stringify({ ide: fixture.mode, runtime: fixture.runtimeId, intent, verdict, reload: 'PASS' }));
            }
            if (free && fixture.mode === 'stdin_stdout') {
                // Bounded wall-clock guard exceeds the published two-second CPU limit.
                const id = await create(page, fixture, 'submit', 'const end = Date.now() + 9000; while (Date.now() < end) {}');
                await verify(page, id, 'TLE');
                console.log(JSON.stringify({ ide: fixture.mode, verdict: 'TLE', reload: 'PASS' }));
            }
        } finally {
            await stop();
        }
    }
    if (!target || target === 'sysdesign_sim') await runFaults(faultContext);
}
