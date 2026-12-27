import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, join, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { runGraphEditorPhase71Audit, canonicalJson, EVIDENCE_REL } from '../../infra/release/graph-editor-phase71-audit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORIGIN = 'http://grapheditor71.test';
const require = createRequire(import.meta.url);

function loadPlaywright() {
    try { return require('playwright-core'); } catch { return require('D:/CodeNavi/node_modules/playwright-core'); }
}

function chromePath() {
    for (const p of [
        process.env.CODENAVI_CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ].filter(Boolean)) {
        try { readFileSync(p); return p; } catch { /* next */ }
    }
    return undefined;
}

test('Phase 71 pure domain: copy/paste, delete/undo/redo, undoable safe legacy import, keyboard mapping, camera independence', async () => {
    const live = await runGraphEditorPhase71Audit();
    const committed = readFileSync(resolve(ROOT, EVIDENCE_REL), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(canonicalJson(live), committed, 'committed evidence JSON matches live deterministic audit byte-for-byte');
    const s = live.summary;
    assert.equal(s.copyPaste.singleUndoRestoresCanonical, true);
    assert.equal(s.copyPaste.secondPasteZeroIdCollision, true);
    assert.equal(s.deleteUndoRedo.orphanEdgesAfterDelete, 0);
    assert.equal(s.legacyImport.invalidCasesAllPreserveDraftReferenceAndContent, true);
    assert.equal(s.cameraIndependence.submitJsonByteIdenticalAfter30PlusCameraViewOps, true);
    assert.equal(s.cameraIndependence.cameraOrViewKeysFoundInSubmitJson.length, 0);
    assert.equal(s.keyboardMapping.textEntryBypassAllMutatingKeys, true);
});

test('Phase 71 real Chromium DOM: keyboard copy/paste/undo/redo/delete/arrow-nudge/connect, legacy import, rotate tablet + viewport orientation, touch tap and dispose', { timeout: 90000 }, async () => {
    const { chromium } = loadPlaywright();
    const executablePath = chromePath();
    const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });
    try {
        const context = await browser.newContext({
            hasTouch: true,
            viewport: { width: 1180, height: 820 },
        });
        const html = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Phase 71 graph editor verification</title></head>
<body>
<div id="app"></div>
<div id="app2"></div>
<script type="module">
import { mountGraphEditor } from '/apps/web/src/components/system-design/graph-editor-controller.mjs';
const initialTopology = {
    nodes: [
        { id: 'a', type: 'client_ingress' },
        { id: 'b', type: 'app_server' },
        { id: 'c', type: 'primary_db' },
    ],
    edges: [
        { from: 'a', to: 'b', kind: 'sync' },
        { from: 'b', to: 'c', kind: 'sync' },
    ],
};
window.__editor = mountGraphEditor(document.getElementById('app'), { initialTopology });
window.__editor2 = mountGraphEditor(document.getElementById('app2'), {
    initialTopology: {
        nodes: [{ id: 'ia', type: 'client_ingress' }, { id: 'ib', type: 'app_server' }],
        edges: [{ from: 'ia', to: 'ib', kind: 'async' }],
    },
});
window.__ready = true;
</script>
</body></html>`;

        await context.route('**/*', async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
            if (url.pathname === '/' || url.pathname === '/index.html') {
                return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
            }
            const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
            const full = resolve(ROOT, rel);
            if (!full.startsWith(ROOT + sep) || !['.mjs', '.js'].includes(extname(full)) || !existsSync(full) || !statSync(full).isFile()) {
                return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
            }
            return route.fulfill({
                status: 200,
                contentType: 'text/javascript; charset=utf-8',
                body: readFileSync(full, 'utf8'),
            });
        });

        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (e) => pageErrors.push(String(e?.message || e)));
        await page.goto(`${ORIGIN}/index.html`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__ready === true);

        const submitJson = () => page.locator('#app [data-role="submit-json"]').textContent();
        const activeInfo = () => page.evaluate(() => {
            const el = document.activeElement;
            return {
                tag: el?.tagName || null,
                isBody: el === document.body,
                insideApp1: Boolean(el && document.getElementById('app').contains(el)),
                insideApp2: Boolean(el && document.getElementById('app2').contains(el)),
                nodeId: el?.dataset?.nodeId ?? null,
                action: el?.dataset?.action ?? null,
            };
        });

        const initialSubmit = await submitJson();
        assert.equal(JSON.parse(initialSubmit).nodes.length, 3);
        assert.equal(JSON.parse(initialSubmit).edges.length, 2);

        // 1. Keyboard selection on node buttons preserves focus on the focused node.
        await page.locator('#app [data-node-id="a"]').focus();
        await page.keyboard.press('Enter');
        assert.equal((await activeInfo()).nodeId, 'a');
        assert.equal(await page.locator('#app [data-node-id="a"]').getAttribute('aria-pressed'), 'true');

        await page.locator('#app [data-node-id="b"]').focus();
        await page.keyboard.press('Enter');
        assert.equal((await activeInfo()).nodeId, 'b');
        const sel = await page.evaluate(() => window.__editor.getDoc().view.selectedIds.slice());
        assert.deepEqual(sel, ['a', 'b']);

        // Copy & paste via real keyboard shortcuts -> 2 fresh nodes + 1 internal edge, one Ctrl+Z undoes all.
        await page.keyboard.press('Control+c');
        assert.ok((await page.locator('#app [data-role="status"]').textContent()).includes('Đã sao chép 2 nút'));
        await page.keyboard.press('Control+v');
        assert.equal(await page.locator('#app [data-node-id]').count(), 5);
        assert.ok(await page.locator('#app [data-node-id="a-copy"]').count() === 1);
        assert.ok(await page.locator('#app [data-node-id="b-copy"]').count() === 1);
        assert.equal((await activeInfo()).nodeId, 'a-copy', 'focus moved to pasted node, not lost');
        const afterPastePayload = JSON.parse(await submitJson());
        assert.equal(afterPastePayload.edges.length, 3, 'original 2 edges + 1 pasted internal edge');
        assert.ok(afterPastePayload.edges.some((e) => e.from === 'a-copy' && e.to === 'b-copy' || e.from === 'b-copy' && e.to === 'a-copy'));

        await page.keyboard.press('Control+z');
        assert.equal(await submitJson(), initialSubmit, 'one Ctrl+Z reverts entire 2-node paste');
        assert.equal((await activeInfo()).isBody, false);

        await page.keyboard.press('Control+Shift+z');
        assert.equal(JSON.parse(await submitJson()).nodes.length, 5, 'Ctrl+Shift+Z redoes paste');
        await page.keyboard.press('Control+z');
        assert.equal(await submitJson(), initialSubmit, 'back to 3-node baseline');

        // 2. Arrow key nudges canvas position (view-only) while semantic submit payload and node focus stay unchanged.
        const posBefore = Number(await page.locator('#app [data-node-id="b"]').getAttribute('data-pos-x'));
        await page.locator('#app [data-node-id="b"]').focus();
        await page.keyboard.press('ArrowRight');
        const posAfter = Number(await page.locator('#app [data-node-id="b"]').getAttribute('data-pos-x'));
        assert.equal(posAfter, posBefore + 24);
        assert.equal((await activeInfo()).nodeId, 'b');
        assert.equal(await submitJson(), initialSubmit, 'nudging node position never alters submit JSON');

        // 3. Connect two non-adjacent nodes (a -> c) via keyboard selection + Enter on canvas; then undo.
        await page.keyboard.press('Escape');
        await page.locator('#app [data-node-id="a"]').focus();
        await page.keyboard.press('Enter');
        await page.locator('#app [data-node-id="c"]').focus();
        await page.keyboard.press('Enter');
        await page.locator('#app [data-role="canvas"]').focus();
        await page.keyboard.press('Enter');
        const connectedPayload = JSON.parse(await submitJson());
        assert.equal(connectedPayload.edges.length, 3, 'one connect action creates exactly 1 edge');
        assert.ok(connectedPayload.edges.some((e) => e.from === 'a' && e.to === 'c'));
        await page.keyboard.press('Control+z');
        assert.equal(await submitJson(), initialSubmit);

        // 4. Delete focused node b -> 0 orphan edges, focus recovers inside editor; undo restores b + 2 edges.
        await page.keyboard.press('Escape');
        await page.locator('#app [data-node-id="b"]').focus();
        await page.keyboard.press('Delete');
        assert.equal(await page.locator('#app [data-node-id="b"]').count(), 0);
        assert.equal(await page.locator('#app svg line[data-edge-line]').count(), 0, 'no orphan edges left after deleting middle node');
        const afterDeleteFocus = await activeInfo();
        assert.equal(afterDeleteFocus.isBody, false, 'focus not dropped to body after deleting focused node');
        assert.equal(afterDeleteFocus.insideApp1, true);
        assert.equal(JSON.parse(await submitJson()).nodes.length, 2);

        await page.keyboard.press('Control+z');
        assert.equal(await submitJson(), initialSubmit, 'undo restores node b and both original edges');
        assert.equal((await activeInfo()).insideApp1, true);

        // 5. Rotate tablet + keyboard rotate + zoom + pan + real viewport orientation changes leave submit JSON byte-identical.
        await page.click('#app button[data-action="rotate-tablet"]');
        assert.equal(await page.locator('#app [data-role="graph-editor-root"]').getAttribute('data-orientation-deg'), '90');
        assert.equal((await activeInfo()).action, 'rotate-tablet', 'focus preserved on rotate toolbar button');
        await page.keyboard.press('r');
        assert.equal(await page.locator('#app [data-role="graph-editor-root"]').getAttribute('data-orientation-deg'), '180');
        assert.ok((await page.locator('#app [data-role="viewport"]').getAttribute('style')).includes('rotate(180deg)'));
        await page.click('#app button[data-action="zoom-in"]');
        await page.click('#app button[data-action="pan-left"]');

        await page.setViewportSize({ width: 820, height: 1180 });
        await page.waitForFunction(() => document.querySelector('#app [data-role="graph-editor-root"]').dataset.viewportOrientation === 'portrait');
        await page.setViewportSize({ width: 1180, height: 820 });
        await page.waitForFunction(() => document.querySelector('#app [data-role="graph-editor-root"]').dataset.viewportOrientation === 'landscape');
        assert.equal(await submitJson(), initialSubmit, 'rotate/zoom/pan/resize camera never enters submit payload');

        // 6. Typing mutating key names into import textarea never edits graph.
        const textarea = page.locator('#app textarea[data-role="import-input"]');
        await textarea.fill('');
        await textarea.focus();
        await page.keyboard.type('delete r');
        assert.equal(await textarea.inputValue(), 'delete r');
        assert.equal(await submitJson(), initialSubmit, 'typing in textarea does not trigger Delete or rotate shortcuts');

        // 7. Valid legacy import -> camera kept + undo restores prior draft; invalid imports alert and keep draft verbatim.
        const legacy = JSON.stringify({
            nodes: [{ id: 'n1', type: 'client_ingress' }, { id: 'n2', type: 'app_server' }],
            edges: [{ from: 'n1', to: 'n2', kind: 'sync' }],
        });
        await textarea.fill(legacy);
        await page.click('#app button[data-action="import"]');
        assert.deepEqual(JSON.parse(await submitJson()).nodes.map((n) => n.id), ['n1', 'n2']);
        assert.equal(await page.locator('#app [data-role="graph-editor-root"]').getAttribute('data-orientation-deg'), '180');
        await page.keyboard.press('Control+z');
        assert.equal(await submitJson(), initialSubmit, 'Ctrl+Z after legacy import restores previous draft');

        await textarea.fill('{broken');
        await page.click('#app button[data-action="import"]');
        assert.ok((await page.locator('#app [data-role="error"]').textContent()).includes('INVALID_JSON'));
        assert.equal(await submitJson(), initialSubmit);

        await textarea.fill(JSON.stringify({ nodes: [{ id: '1', type: 'app_server' }, { id: '1', type: 'app_server' }], edges: [] }));
        await page.click('#app button[data-action="import"]');
        assert.ok((await page.locator('#app [data-role="error"]').textContent()).includes('DUPLICATE_NODE_ID'));
        assert.equal(await submitJson(), initialSubmit, 'failed duplicate-ID import preserved original draft 100%');

        // 8. Issue navigation: keyboard Enter focuses target node; touch tap (hasTouch emulation) also focuses target node.
        const firstIssue = page.locator('#app2 [data-issue-index="0"]');
        assert.ok(await firstIssue.count() >= 1, 'async-only chain produces flow route issue');
        const targetNodeId = await page.evaluate(() => {
            const btn = document.querySelector('#app2 [data-issue-index="0"]');
            const m = btn.getAttribute('aria-label').match(/tại nút (.+)$/);
            return m ? m[1] : null;
        });
        await firstIssue.focus();
        await page.keyboard.press('Enter');
        const afterIssueEnter = await activeInfo();
        assert.equal(afterIssueEnter.insideApp2, true);
        assert.ok(afterIssueEnter.nodeId !== null, 'Enter on issue button focuses node in DOM');
        if (targetNodeId) assert.equal(afterIssueEnter.nodeId, targetNodeId);

        await page.locator('#app2 [data-issue-index="0"]').tap();
        assert.equal(await page.locator('#app2 [data-role="graph-editor-root"]').getAttribute('data-last-modality'), 'touch');
        assert.ok((await activeInfo()).nodeId !== null, 'tap on issue focuses target node');

        await page.locator('#app2 [data-node-id]').first().tap();
        assert.equal(await page.locator('#app2 [data-role="graph-editor-root"]').getAttribute('data-last-modality'), 'touch', 'touch tap on node recorded as touch modality');

        // 9. Dispose removes every listener and DOM node; subsequent shortcuts are inert.
        const disposeInfo = await page.evaluate(() => {
            window.__editor.dispose();
            window.__editor2.dispose();
            return {
                disposed1: window.__editor.isDisposed(),
                listeners1: window.__editor.getActiveListenerCount(),
                children1: document.getElementById('app').childElementCount,
                disposed2: window.__editor2.isDisposed(),
                listeners2: window.__editor2.getActiveListenerCount(),
                children2: document.getElementById('app2').childElementCount,
            };
        });
        assert.deepEqual(disposeInfo, {
            disposed1: true, listeners1: 0, children1: 0,
            disposed2: true, listeners2: 0, children2: 0,
        });
        await page.keyboard.press('Control+z');
        assert.equal(await page.locator('#app *').count(), 0);
        assert.deepEqual(pageErrors, [], 'zero uncaught page errors across all interactions');

        await context.close();
    } finally {
        await browser.close();
    }
});
