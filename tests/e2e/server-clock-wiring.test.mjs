/**
 * Server-clock contract between the contest DTO and its view (plan U8 / m6).
 *
 * The countdown must not trust the device clock: the API stamps `serverNow`
 * (the instant `state` was decided with), and the view corrects the device
 * clock with `serverClockOffset` on every tick. These source assertions fail if
 * either side goes back to a bare `Date.now()` decision or drops the field.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../apps/${path}`, import.meta.url), 'utf8');

const contestDomain = read('api/src/domain/contest.cjs');
const view = read('web/src/features/contests/contest-view.mjs');
const serverTime = read('web/src/domain/server-time.mjs');

test('the contest payload stamps the same clock it decided state with', () => {
    assert.match(
        contestDomain,
        /const now = contestInstant\(options\.now\);/,
        'one instant is resolved up front through the shared normalizer',
    );
    assert.match(
        contestDomain,
        /function contestInstant\(value\) \{/,
        'the normalizer exists',
    );
    assert.match(contestDomain, /state: contestState\(contest, now\),/, 'state comes from that instant');
    assert.match(
        contestDomain,
        /serverNow: now\.toISOString\(\),/,
        'serverNow is stamped from the same instant',
    );
    assert.match(contestDomain, /clients anchor their/, 'the reason stays beside the field');
});

test('the countdown corrects the device clock with the server offset', () => {
    assert.match(
        view,
        /import \{ countdown, serverClockOffset \} from '\.\.\/\.\.\/domain\/server-time\.mjs';/,
        'the view imports the pure clock helpers',
    );
    // Both the countdown and the window progress anchor to the payload instant.
    const anchors = view.match(/serverClockOffset\(detail\?\.serverNow, Date\.now\(\)\)/g) ?? [];
    assert.equal(anchors.length, 2, 'countdown and progress both anchor');
    assert.equal((view.match(/const now = Date\.now\(\) \+ offsetMs;/g) ?? []).length, 2, 'both tick on offsetMs');
    assert.ok(!/const now = Date\.now\(\);/i.test(view), 'no tick reads the raw device clock');
    assert.match(view, /countdown\(now, ends\)/, 'the shared countdown decides the remaining text');
});

test('the pure clock module never reads the device clock itself', () => {
    assert.ok(!/Date\.now\(\)/.test(serverTime.replace(/\*[^/]*\*\/?/g, '')), 'only comments mention Date.now');
    assert.match(serverTime, /export function countdown\(serverNowMs, deadlineMs\)/);
    assert.match(serverTime, /export function serverClockOffset\(serverNowMs, deviceNowMs\)/);
});
