/**
 * Phase 01 / BUG-UI-07 — pressing `?` opens the shortcut map without leaking
 * the `?` character into its search box.
 *
 * The fix defers the dialog focus by one animation frame; `scheduleHelpFocus`
 * is the injectable seam. Oracles:
 *  1. focus is not called synchronously in the keydown turn (the frame is only
 *     queued), so the browser's pending `Shift+/` insertion has landed already;
 *  2. focus is called exactly once when the queued frame runs while the dialog
 *     is open;
 *  3. a closed dialog, or a cancelled schedule, never focuses;
 *  4. the search input value is untouched by scheduling/focusing.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const SHORTCUTS_SOURCE = readFileSync(
    join(ROOT, 'apps/web/src/core/interactions/shortcuts.mjs'),
    'utf8',
).replace(/\r\n/g, '\n');

const { scheduleHelpFocus, createHelpFocusScheduler } = await import(
    '../../apps/web/src/core/interactions/help-focus.mjs'
);

/** Records queued frame callbacks so the test decides when the frame runs. */
function makeFrame() {
    const queue = [];
    const cancelled = [];
    return {
        frame: (callback) => {
            queue.push(callback);
            return queue.length - 1;
        },
        cancelFrame: (handle) => {
            cancelled.push(handle);
        },
        runFrame(index = 0) {
            queue[index]();
        },
        queued: () => queue.length,
        cancelledHandles: () => cancelled,
    };
}

function makeSearchBox(value = '') {
    return {
        value,
        focusCalls: [],
        focus(options) {
            this.focusCalls.push(options || null);
        },
    };
}

test('scheduling defers focus: nothing happens in the keydown turn, one focus inside the frame', () => {
    const frame = makeFrame();
    const search = makeSearchBox('');
    let open = true;

    scheduleHelpFocus({
        frame: frame.frame,
        cancelFrame: frame.cancelFrame,
        isOpen: () => open,
        focus: () => search.focus({ preventScroll: true }),
    });

    assert.equal(frame.queued(), 1, 'exactly one frame is queued');
    assert.equal(search.focusCalls.length, 0, 'no synchronous focus => the "?" insertion cannot land in the search box');
    assert.equal(search.value, '', 'search box stays empty while the frame is pending');

    frame.runFrame();

    assert.equal(search.focusCalls.length, 1, 'focus runs once inside the frame');
    assert.deepEqual(search.focusCalls[0], { preventScroll: true }, 'focus keeps preventScroll');
    assert.equal(search.value, '', 'focusing does not mutate the search input value');
});

test('a frame that runs twice still focuses only once', () => {
    const frame = makeFrame();
    let focuses = 0;
    scheduleHelpFocus({
        frame: frame.frame,
        isOpen: () => true,
        focus: () => {
            focuses += 1;
        },
    });
    frame.runFrame();
    frame.runFrame();
    assert.equal(focuses, 1);
});

test('focus is skipped when the dialog closed before the frame ran', () => {
    const frame = makeFrame();
    const search = makeSearchBox('');
    let open = true;

    scheduleHelpFocus({
        frame: frame.frame,
        cancelFrame: frame.cancelFrame,
        isOpen: () => open,
        focus: () => search.focus({ preventScroll: true }),
    });

    open = false;
    frame.runFrame();

    assert.equal(search.focusCalls.length, 0, 'a closed dialog never receives focus');
});

test('cancelling a pending schedule drops the focus and releases the frame', () => {
    const frame = makeFrame();
    const search = makeSearchBox('');

    const cancel = scheduleHelpFocus({
        frame: frame.frame,
        cancelFrame: frame.cancelFrame,
        isOpen: () => true,
        focus: () => search.focus({ preventScroll: true }),
    });

    cancel();
    frame.runFrame();

    assert.equal(search.focusCalls.length, 0, 'cancelled schedule never focuses');
    assert.deepEqual(frame.cancelledHandles(), [0], 'the queued frame handle is released');

    cancel();
    assert.deepEqual(frame.cancelledHandles(), [0], 'cancelling twice is a no-op');
});

test('createHelpFocusScheduler keeps one pending frame and cancels cleanly', () => {
    const frame = makeFrame();
    const search = makeSearchBox('');
    let open = true;
    let target = search;
    const scheduler = createHelpFocusScheduler({
        isOpen: () => open,
        target: () => target,
        frame: frame.frame,
        cancelFrame: frame.cancelFrame,
    });

    scheduler.schedule();
    scheduler.schedule();
    assert.equal(frame.queued(), 2, 'each schedule queues its own frame');
    assert.deepEqual(frame.cancelledHandles(), [0], 'the previous pending frame is released (no leak)');
    assert.equal(search.focusCalls.length, 0, 'nothing focuses synchronously');

    frame.runFrame(0);
    assert.equal(search.focusCalls.length, 0, 'a superseded frame never focuses');
    frame.runFrame(1);
    assert.equal(search.focusCalls.length, 1, 'only the live frame focuses, exactly once');
    assert.equal(scheduler.isPending(), false, 'a frame that ran is no longer pending');

    frame.runFrame(1);
    assert.equal(search.focusCalls.length, 1, 'the already-run frame cannot focus twice');

    open = false;
    scheduler.schedule();
    assert.equal(frame.queued(), 2, 'a closed dialog queues nothing');
    assert.equal(scheduler.isPending(), false, 'a skipped schedule is not left pending');
    open = true;
    scheduler.schedule();
    scheduler.cancel();
    assert.deepEqual(frame.cancelledHandles(), [0, 2], 'cancel() releases the queued frame');
    frame.runFrame(2);
    assert.equal(search.focusCalls.length, 1, 'cancel() drops the pending frame');
    assert.equal(scheduler.isPending(), false);
    target = null;
    const queuedBefore = frame.queued();
    scheduler.schedule();
    assert.equal(frame.queued(), queuedBefore, 'no target queues nothing');
    assert.equal(scheduler.isPending(), false, 'no target means no pending frame');
});

test('the real "?" handler schedules instead of focusing synchronously', () => {
    assert.ok(
        SHORTCUTS_SOURCE.includes('helpFocus.schedule();'),
        'openHelp must go through the deferred focus scheduler',
    );
    assert.equal(
        SHORTCUTS_SOURCE.includes('(searchEl || modal)?.focus({ preventScroll: true });'),
        false,
        'the synchronous focus from the keydown turn must be gone',
    );
    assert.ok(
        SHORTCUTS_SOURCE.includes('helpFocus.cancel();'),
        'close/dispose must cancel a frame that is still pending',
    );
    assert.ok(
        /export \{ scheduleHelpFocus, createHelpFocusScheduler/.test(SHORTCUTS_SOURCE),
        'the scheduling seam is re-exported for unit tests',
    );

    const HELP_FOCUS_SOURCE = readFileSync(
        join(ROOT, 'apps/web/src/core/interactions/help-focus.mjs'),
        'utf8',
    ).replace(/\r\n/g, '\n');
    assert.ok(
        /export function scheduleHelpFocus\(/.test(HELP_FOCUS_SOURCE),
        'the scheduling seam lives in help-focus.mjs and stays unit-testable',
    );

    // The `?` binding itself is unchanged: it opens/closes the map.
    assert.ok(SHORTCUTS_SOURCE.includes("keys: ['?'],"), 'the ? binding still exists');
});
