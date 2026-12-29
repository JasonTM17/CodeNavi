// Run with Node 24 from an isolated temporary working directory.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createApp } from '../../apps/api/src/app.ts';

const app = createApp({ devLocal: true, port: 0, worker: false, seedProblems: true });
const { origin } = await app.start();
let browser;
const errors = [];
try {
    browser = await chromium.launch(process.env.CODENAVI_CHROMIUM
        ? { executablePath: process.env.CODENAVI_CHROMIUM }
        : { channel: 'chrome' });
    let testedWidths = 0;
    for (const width of [1440, 820, 375]) {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        page.setDefaultTimeout(7000);
        page.on('pageerror', error => errors.push(error.name));
        await page.route('https://**', route => route.abort());
        await page.addInitScript(() => localStorage.setItem('codenavi.toured', '1'));
        await page.goto(origin + '/codenavi/problems/1');
        await page.locator('.cn-workspace').waitFor();
        if (width <= 740) await page.locator('.cn-mobile-tabs button').last().click();
        const editor = page.locator('.cn-editor');
        const source = Array.from({ length: 90 }, (_, i) => 'int n' + i + ' = 0; //' + 'x'.repeat(132)).join('\n');
        await editor.fill(source);
        await page.locator('[data-action="editor-font-inc"]').click();
        assert.equal(await page.locator('.cn-editor-font-value').innerText(), '15px');
        await editor.press('Control+End');
        await page.waitForFunction(() => {
            const area = document.querySelector('.cn-editor');
            const mirror = document.querySelector('.cn-editor-highlight');
            const gutter = document.querySelector('.cn-editor-gutter');
            return area.scrollTop > 0 && area.scrollLeft > 0 &&
                Math.abs(area.scrollTop - gutter.scrollTop) <= 1 &&
                Math.abs(area.scrollTop - mirror.scrollTop) <= 1 &&
                Math.abs(area.scrollLeft - mirror.scrollLeft) <= 1;
        });
        assert.equal(await page.locator('.cn-editor-gutter-line.is-active').innerText(), '90');
        const toggle = page.locator('.cn-console-toggle');
        await toggle.click();
        assert.equal(await page.locator('.cn-console').isVisible(), false);
        assert.ok(await page.locator('.cn-runbar [data-action="submit"]').isVisible());
        await toggle.click();
        await page.locator('#cn-console-tab-testcase').click();
        assert.ok(await page.locator('.cn-custom-input').isVisible());
        await page.locator('#cn-console-tab-result').click();
        const zen = page.locator('[data-action="editor-zen"]');
        await zen.click();
        assert.equal(await page.locator('.cn-statement').isVisible(), false);
        await zen.click();
        await page.click('#cn-theme');
        assert.equal(await editor.inputValue(), source);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
            document.querySelector('.cn-editor-column').scrollWidth <= document.querySelector('.cn-editor-column').clientWidth + 1));
        await page.close();
        console.log('PASS', width);
        testedWidths += 1;
    }
    assert.deepEqual(errors, []);
    console.log(`# tests ${testedWidths}\n# pass ${testedWidths}\n# fail 0`);
} finally {
    await browser?.close();
    await app.close();
}
