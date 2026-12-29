import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { normalizeTopology } from '../../../apps/web/src/domain/sysdesign/topology.mjs';

// Exercise the same toolbox, canvas and JSON controls used by a learner.
// Reopening JSON reads the committed diagram, not an unsubmitted text buffer.
export async function fillCanvas(page, source) {
    const stage = page.locator('#cn-main .cn-sd-stage');
    const component = page.locator('.cn-sd-comp-btn[data-component="app_server"][draggable="true"]');
    const cards = stage.locator('[data-node-id][data-node-type="app_server"]');
    const toggle = page.locator('[data-action="toggle-json"]');
    const editor = page.locator('.cn-sd-json-area');
    await stage.waitFor({ state: 'visible', timeout: 12000 });
    if (await editor.isVisible()) await toggle.click();
    const before = await cards.count();
    // Chromium requires another pointer move over the drop zone after
    // dragenter to deliver dragover before the mouse is released.
    // In the stacked IDE layout the stage can start below the viewport.
    // Scroll before hovering so both endpoints share visible screen space.
    await component.scrollIntoViewIfNeeded();
    await stage.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await component.hover({ timeout: 12000 });
    const { x, y } = await stage.evaluate(el => {
        const area = el.getBoundingClientRect();
        const x = Math.round(area.left + area.width * .45);
        for (let y = Math.round(area.top + 24); y < area.bottom - 12; y += 12) {
            if (el.contains(document.elementFromPoint(x, y)) && el.contains(document.elementFromPoint(x + 3, y + 3))) {
                return { x, y };
            }
        }
        throw new Error('No visible workbench drop target');
    });
    await page.mouse.down();
    try {
        await page.mouse.move(x, y, { steps: 16 });
        await page.mouse.move(x + 3, y + 3);
        await page.locator('#cn-main .cn-sd-stage.is-drop-target').waitFor({ timeout: 3000 });
    } finally {
        await page.mouse.up();
    }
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
