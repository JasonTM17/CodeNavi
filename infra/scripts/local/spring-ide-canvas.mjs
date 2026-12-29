import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { normalizeTopology } from '../../../apps/web/src/domain/sysdesign/topology.mjs';

const STAGE_SELECTOR = '#cn-main .cn-sd-stage';
const COMPONENT_SELECTOR = '.cn-sd-comp-btn[data-component="app_server"][draggable="true"]';

async function waitForStableLayout(page) {
    // Allow async resumePendingSubmission() to render #cn-console-result before measuring.
    await page.waitForLoadState('networkidle', { timeout: 1500 }).catch(() => {});
    await page.evaluate(async ({ componentSelector, stageSelector }) => {
        if (document.fonts?.ready) await document.fonts.ready;
        const snapshot = () => [componentSelector, stageSelector, '#cn-console-result'].map(selector => {
            const node = document.querySelector(selector);
            if (!node) return '';
            const r = node.getBoundingClientRect();
            return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
        }).join('|') + '|' + Math.round(window.scrollY);
        const deadline = performance.now() + 2000;
        let prev = snapshot();
        let stable = 0;
        while (performance.now() < deadline && stable < 2) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            const next = snapshot();
            if (next === prev) stable += 1;
            else {
                prev = next;
                stable = 0;
            }
        }
    }, { componentSelector: COMPONENT_SELECTOR, stageSelector: STAGE_SELECTOR });
}

async function alignEndpoints(page, component, stage) {
    await component.scrollIntoViewIfNeeded({ timeout: 12000 });
    await component.hover({ timeout: 12000 });
    // Bring the stage into view after hover without pushing the toolbox item off-viewport.
    await stage.evaluate(el => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
    return page.evaluate(({ componentSelector, stageSelector }) => {
        const comp = document.querySelector(componentSelector);
        const drop = document.querySelector(stageSelector);
        if (!comp || !drop) return { ok: false, reason: 'missing drag endpoint' };
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const fits = r => r.width > 0 && r.height > 0 &&
            r.left >= 0 && r.top >= 0 && r.right <= vw && r.bottom <= vh;
        let cRect = comp.getBoundingClientRect();
        let sRect = drop.getBoundingClientRect();
        if (!fits(cRect) || !fits(sRect)) {
            const unionTop = Math.min(cRect.top, sRect.top);
            const unionBottom = Math.max(cRect.bottom, sRect.bottom);
            const delta = unionBottom - unionTop <= vh - 32
                ? (unionTop < 16 ? unionTop - 16 : unionBottom > vh - 16 ? unionBottom - (vh - 16) : 0)
                : cRect.top - 16;
            if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' });
            cRect = comp.getBoundingClientRect();
            sRect = drop.getBoundingClientRect();
        }
        const cx = Math.round(cRect.left + cRect.width / 2);
        const cy = Math.round(cRect.top + cRect.height / 2);
        const cover = document.elementFromPoint(cx, cy);
        if (cover && !comp.contains(cover)) {
            const coverRect = cover.getBoundingClientRect();
            if (coverRect.bottom > cRect.top && coverRect.top <= 0) {
                window.scrollBy({ top: cRect.top - coverRect.bottom - 12, behavior: 'instant' });
                cRect = comp.getBoundingClientRect();
                sRect = drop.getBoundingClientRect();
            }
        }
        const scx = Math.round(cRect.left + cRect.width / 2);
        const scy = Math.round(cRect.top + cRect.height / 2);
        const compHit = document.elementFromPoint(scx, scy);
        if (!fits(cRect) || !compHit || !comp.contains(compHit)) {
            return { ok: false, reason: 'component not visible in viewport', cRect: cRect.toJSON(), sRect: sRect.toJSON(), vw, vh };
        }
        const stageVisible = sRect.width > 0 && sRect.height > 0 &&
            sRect.left < vw && sRect.right > 0 && sRect.top < vh && sRect.bottom > 0;
        if (!stageVisible) {
            return { ok: false, reason: 'stage not visible in viewport', cRect: cRect.toJSON(), sRect: sRect.toJSON(), vw, vh };
        }
        const minY = Math.max(0, Math.round(sRect.top + 24));
        const maxY = Math.min(vh - 4, Math.round(sRect.bottom - 12));
        const candidatesX = [0.45, 0.25, 0.65]
            .map(f => Math.round(sRect.left + sRect.width * f))
            .filter(x => x >= 0 && x + 3 < vw);
        for (const x of candidatesX) {
            for (let y = minY; y < maxY; y += 12) {
                const a = document.elementFromPoint(x, y);
                const b = document.elementFromPoint(x + 3, y + 3);
                if (a && drop.contains(a) && b && drop.contains(b)) {
                    return {
                        ok: true,
                        targetPosition: {
                            x: Math.max(1, Math.round(x - sRect.left)),
                            y: Math.max(1, Math.round(y - sRect.top)),
                        },
                    };
                }
            }
        }
        return { ok: false, reason: 'No visible workbench drop target', cRect: cRect.toJSON(), sRect: sRect.toJSON(), vw, vh };
    }, { componentSelector: COMPONENT_SELECTOR, stageSelector: STAGE_SELECTOR });
}

// Exercise the same toolbox, canvas and JSON controls used by a learner.
// Reopening JSON reads the committed diagram, not an unsubmitted text buffer.
export async function fillCanvas(page, source) {
    const stage = page.locator(STAGE_SELECTOR);
    const component = page.locator(COMPONENT_SELECTOR);
    const cards = stage.locator('[data-node-id][data-node-type="app_server"]');
    const toggle = page.locator('[data-action="toggle-json"]');
    const editor = page.locator('.cn-sd-json-area');
    await stage.waitFor({ state: 'visible', timeout: 12000 });
    if (await editor.isVisible()) await toggle.click();
    const before = await cards.count();
    await waitForStableLayout(page);
    let pick = await alignEndpoints(page, component, stage);
    if (!pick.ok) {
        await waitForStableLayout(page);
        pick = await alignEndpoints(page, component, stage);
    }
    if (!pick.ok) {
        throw new Error(`${pick.reason} (${JSON.stringify({ vw: pick.vw, vh: pick.vh, cRect: pick.cRect, sRect: pick.sRect })})`);
    }
    assert.ok(!(await stage.evaluate(el => el.classList.contains('is-drop-target'))), 'stage should not start as drop target');
    await stage.evaluate(el => {
        const key = Symbol.for('cn.sd.dropCheck');
        const records = [];
        const observer = new MutationObserver(batch => records.push(...batch));
        observer.observe(el, { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
        globalThis[key] = () => {
            records.push(...observer.takeRecords());
            observer.disconnect();
            delete globalThis[key];
            return {
                sawDropTarget: el.classList.contains('is-drop-target') ||
                    records.some(r => (r.oldValue || '').split(/\s+/).includes('is-drop-target')),
                stillDropTarget: el.classList.contains('is-drop-target'),
            };
        };
    });
    let dropCheck;
    let dragError;
    try {
        await component.dragTo(stage, { targetPosition: pick.targetPosition, timeout: 12000 });
    } catch (error) {
        dragError = error;
    } finally {
        dropCheck = await stage.evaluate(() => globalThis[Symbol.for('cn.sd.dropCheck')]?.()).catch(() => undefined);
    }
    if (dragError) throw dragError;
    assert.ok(dropCheck?.sawDropTarget, 'dragover must activate .is-drop-target on stage');
    assert.ok(!dropCheck.stillDropTarget, 'drop must clear .is-drop-target on stage');
    await cards.nth(before).waitFor({ state: 'attached', timeout: 3000 });
    assert.equal(await cards.count(), before + 1, 'drop must add one application server');

    await toggle.click();
    const dropped = JSON.parse(await editor.inputValue());
    assert.equal(dropped.nodes.filter(node => node.type === 'app_server').length, before + 1);
    await editor.fill(source);
    await page.locator('.cn-sd-json-actions button').click();
    assert.notEqual(await editor.getAttribute('aria-invalid'), 'true', 'topology rejected by editor');
    await toggle.click();
    await toggle.click();
    const applied = JSON.parse(await editor.inputValue());
    assert.ok(isDeepStrictEqual(applied, normalizeTopology(JSON.parse(source))), 'diagram did not retain input');
    await toggle.click();
}
