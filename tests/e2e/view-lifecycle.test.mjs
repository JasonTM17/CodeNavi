/**
 * Node-safe lifecycle regression for components that touch the DOM lazily.
 * No browser/DOM library is required: the profile strip only needs a tiny
 * container double, and its API module is imported lazily inside the task.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = {
    pathname: '/codenavi/history',
    href: 'http://localhost/codenavi/history',
    origin: 'http://localhost',
};

const { renderProfileStrip } = await import('../../apps/web/src/components/profile-strip.mjs');

test('profile strip disposed before its lazy import resolves never mutates the container', async () => {
    const calls = [];
    const container = {
        setAttribute(...args) {
            calls.push(['setAttribute', ...args]);
        },
        removeAttribute(...args) {
            calls.push(['removeAttribute', ...args]);
        },
        replaceChildren(...args) {
            calls.push(['replaceChildren', ...args]);
        },
    };
    const handle = renderProfileStrip(container);
    handle.dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(calls, []);
});

test('profile strip aborted by its host signal never mutates the container', async () => {
    const calls = [];
    const container = {
        setAttribute(...args) {
            calls.push(['setAttribute', ...args]);
        },
        removeAttribute(...args) {
            calls.push(['removeAttribute', ...args]);
        },
        replaceChildren(...args) {
            calls.push(['replaceChildren', ...args]);
        },
    };
    const controller = new AbortController();
    const handle = renderProfileStrip(container, { signal: controller.signal });
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    handle.dispose();
    assert.deepEqual(calls, []);
});
