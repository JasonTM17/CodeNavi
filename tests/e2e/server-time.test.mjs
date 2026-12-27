/**
 * U8 time contract: server-supplied instants, explicit zone labels, a campaign
 * activity calendar that ignores the browser zone, and a locale switch that never
 * touches the draft or its score fields. Every assertion pins concrete instants —
 * including the day Europe/Berlin changes to summer time — so a regression cannot
 * hide behind a lenient regex.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
    ACCOUNT_TIMEZONE,
    formatInstant,
    formatInstantAbsolute,
    countdown,
    serverClockOffset,
    dayKeyInZone,
    accountDayKey,
    localeSwitchPreservesDraft,
    draftScoreFields,
} from '../../apps/web/src/domain/server-time.mjs';

const require = createRequire(import.meta.url);
const campaign = JSON.parse(readFileSync(new URL('../../content/game/campaign.json', import.meta.url), 'utf8'));
const serverProgression = require('../../apps/api/src/domain/progression.cjs');

const START = Date.UTC(2026, 0, 10, 1, 0, 0);
const FREEZE = Date.UTC(2026, 0, 10, 6, 0, 0);
const END = Date.UTC(2026, 0, 10, 8, 0, 0);
const MINUTE = 60_000;

test('the account calendar zone is the campaign zone the server uses, never the browser zone', () => {
    assert.equal(ACCOUNT_TIMEZONE, 'Asia/Ho_Chi_Minh');
    assert.equal(campaign.rules.timezone, 'Asia/Ho_Chi_Minh');
    assert.equal(serverProgression.TIMEZONE, 'Asia/Ho_Chi_Minh');
});

test('contest start, freeze and end format identically in every zone and locale', () => {
    const cases = [
        { timeZone: 'UTC', zoneLabel: 'GMT', hour: { start: '01', freeze: '06', end: '08' } },
        { timeZone: 'Asia/Ho_Chi_Minh', zoneLabel: 'GMT+07:00', hour: { start: '08', freeze: '13', end: '15' } },
        { timeZone: 'Europe/Berlin', zoneLabel: 'GMT+01:00', hour: { start: '02', freeze: '07', end: '09' } },
    ];
    for (const { timeZone, zoneLabel, hour } of cases) {
        for (const locale of ['vi', 'en']) {
            for (const [name, instant] of Object.entries({ start: START, freeze: FREEZE, end: END })) {
                const formatted = formatInstant(instant, { locale, timeZone });
                assert.equal(formatted.valid, true, `${timeZone}/${locale}/${name} formats`);
                assert.equal(formatted.zoneLabel, zoneLabel);
                assert.equal(formatted.parts.hour, hour[name]);
                assert.equal(formatted.parts.day, '10');
                assert.equal(formatted.parts.month, '01');
                assert.equal(formatted.parts.year, '2026');
                assert.ok(formatted.text.includes(zoneLabel), 'the zone label is part of the rendered text');
                assert.ok(!formatted.text.includes('Invalid Date'), 'no raw Invalid Date can leak');
                if (locale === 'vi') {
                    assert.equal(formatted.text, `${hour[name]}:00 10/01/2026 ${zoneLabel}`);
                } else {
                    assert.equal(formatted.text, `01/10/2026, ${hour[name]}:00 ${zoneLabel}`);
                }
            }
        }
    }
});

test('the absolute marker pins the shared UTC instant', () => {
    const formatted = formatInstantAbsolute(START, { locale: 'vi', timeZone: 'Asia/Ho_Chi_Minh' });
    assert.equal(formatted.text, '08:00 10/01/2026 GMT+07:00 · 2026-01-10T01:00:00.000Z');
    assert.equal(formatted.iso, '2026-01-10T01:00:00.000Z');
    assert.equal(formatted.absolute, true);
    assert.equal(formatted.parts.second, null);

    const withSeconds = formatInstant(START, { locale: 'en', timeZone: 'UTC', seconds: true, absolute: true });
    assert.equal(withSeconds.text, '01/10/2026, 01:00:00 GMT · 2026-01-10T01:00:00.000Z');
    assert.equal(withSeconds.parts.second, '00');
});

test('a Berlin DST change does not double-count an activity day', () => {
    // 2026-03-29 02:00 CET becomes 03:00 CEST. Twenty real minutes span an
    // eighty-minute wall-clock jump; every zone key must stay one calendar day.
    const before = Date.UTC(2026, 2, 29, 0, 50, 0); // 01:50 Berlin (CET), 07:50 Ho Chi Minh
    const after = Date.UTC(2026, 2, 29, 1, 10, 0); // 03:10 Berlin (CEST), 08:10 Ho Chi Minh

    const berlinBefore = formatInstant(before, { locale: 'vi', timeZone: 'Europe/Berlin' });
    const berlinAfter = formatInstant(after, { locale: 'vi', timeZone: 'Europe/Berlin' });
    assert.deepEqual([berlinBefore.parts.hour, berlinBefore.parts.minute, berlinBefore.zoneLabel], ['01', '50', 'GMT+01:00']);
    assert.deepEqual([berlinAfter.parts.hour, berlinAfter.parts.minute, berlinAfter.zoneLabel], ['03', '10', 'GMT+02:00']);

    assert.equal(dayKeyInZone(before, 'Europe/Berlin'), '2026-03-29');
    assert.equal(dayKeyInZone(after, 'Europe/Berlin'), '2026-03-29');
    assert.equal(accountDayKey(before), '2026-03-29');
    assert.equal(accountDayKey(after), '2026-03-29');
    assert.equal(dayKeyInZone(before, 'UTC'), '2026-03-29');
    assert.equal(dayKeyInZone(after, 'UTC'), '2026-03-29');
    assert.equal(accountDayKey(before), accountDayKey(after), 'one activity day, not two');

    const wall = countdown(before, after);
    assert.equal(wall.remainingMs, 20 * MINUTE, 'elapsed time comes from instants, not the wall clock');
    assert.equal(wall.expired, false);
    assert.equal(wall.textVi, 'Còn 20m');
});

test('a skewed device clock is corrected by the server offset instead of moving a deadline', () => {
    const serverNow = Date.UTC(2026, 0, 10, 1, 0, 0);
    // The device believes it is 7 minutes ahead of the server.
    const deviceAhead = Date.UTC(2026, 0, 10, 1, 7, 0);
    const skew = serverClockOffset(serverNow, deviceAhead);
    assert.equal(skew, -7 * MINUTE, 'offset is server minus device');

    // Anchoring the device clock to the server lands exactly on the same instant.
    assert.equal(deviceAhead + skew, serverNow);
    const anchored = countdown(deviceAhead + skew, END);
    assert.equal(anchored.remainingMs, END - serverNow, 'the deadline does not move because a device is fast');

    // A device behind the server is corrected the same way.
    const deviceBehind = serverNow - 3 * MINUTE;
    assert.equal(deviceBehind + serverClockOffset(serverNow, deviceBehind), serverNow);

    // Missing or invalid instants fall back to the device clock, never to NaN.
    for (const bad of [undefined, null, '', 'not-a-time', Number.NaN]) {
        assert.equal(serverClockOffset(bad, deviceAhead), 0, `${String(bad)} yields no skew`);
        assert.equal(serverClockOffset(serverNow, bad), 0, `a device-side ${String(bad)} yields no skew`);
    }
    // An ISO string from JSON is accepted, like the DTO actually sends.
    assert.equal(serverClockOffset(new Date(serverNow).toISOString(), serverNow), 0);
});

test('ISO instants from the API parse on every clock surface, not only in countdown', () => {
    const startIso = new Date(START).toISOString();
    const endIso = new Date(END).toISOString();

    assert.equal(countdown(startIso, endIso).remainingMs, END - START, 'countdown accepts the payload strings');

    const formatted = formatInstant(startIso);
    assert.equal(formatted.valid, true, 'formatInstant accepts an ISO instant instead of showing an em dash');
    assert.equal(formatted.iso, startIso);
    assert.equal(formatted.zoneLabel, 'GMT+07:00');

    assert.equal(dayKeyInZone(startIso), accountDayKey(START), 'day bucketing accepts the payload string too');
    assert.equal(serverClockOffset(startIso, START), 0);

    // The parsers still reject what they should: empty, free text and a Date gap.
    assert.equal(formatInstant('').valid, false);
    assert.equal(formatInstant('not-a-time').valid, false);
    assert.equal(dayKeyInZone(''), null);
    assert.equal(dayKeyInZone('not-a-time'), null);
});

test('the campaign day flips at midnight Ho Chi Minh, not at midnight UTC', () => {
    assert.equal(accountDayKey(Date.UTC(2026, 11, 27, 16, 59, 59)), '2026-12-27');
    assert.equal(accountDayKey(Date.UTC(2026, 11, 27, 17, 0, 0)), '2026-12-28');
    assert.equal(dayKeyInZone(Date.UTC(2026, 11, 27, 17, 0, 0), 'UTC'), '2026-12-27');
    assert.notEqual(
        accountDayKey(Date.UTC(2026, 11, 27, 17, 0, 0)),
        dayKeyInZone(Date.UTC(2026, 11, 27, 17, 0, 0), 'UTC'),
        'the browser/UTC day must not replace the campaign day',
    );

    // Berlin is already 30 March while UTC is still 29 March.
    const crossZone = Date.UTC(2026, 2, 29, 22, 30, 0);
    assert.equal(dayKeyInZone(crossZone, 'Europe/Berlin'), '2026-03-30');
    assert.equal(dayKeyInZone(crossZone, 'UTC'), '2026-03-29');
    assert.equal(accountDayKey(crossZone), '2026-03-30');
    assert.equal(dayKeyInZone(Number.NaN, 'UTC'), null);
    assert.equal(dayKeyInZone(START, 'Mars/Olympus'), null);
});

test('countdown is immune to a fake local clock and expires at zero', () => {
    const originalNow = Date.now;
    const poisoned = [
        () => 1,
        () => 9_999_999_999_999,
        () => 0,
    ];
    const baseline = countdown(START, END);
    try {
        for (const fake of poisoned) {
            Date.now = fake;
            assert.deepEqual(countdown(START, END), baseline, 'server instants decide the countdown, not Date.now()');
        }
    } finally {
        Date.now = originalNow;
    }

    assert.equal(baseline.remainingMs, 7 * 3_600_000);
    assert.equal(baseline.expired, false);
    assert.equal(baseline.textVi, 'Còn 7h');
    assert.equal(baseline.textEn, '7h left');

    const atFreeze = countdown(START, FREEZE);
    assert.equal(atFreeze.remainingMs, 5 * 3_600_000);
    assert.equal(atFreeze.textVi, 'Còn 5h');

    const atDeadline = countdown(END, END);
    assert.equal(atDeadline.remainingMs, 0);
    assert.equal(atDeadline.expired, true, 'zero remaining counts as expired');
    assert.equal(atDeadline.textVi, 'Đã kết thúc');

    const late = countdown(END + 30_000, END);
    assert.equal(late.remainingMs, -30_000);
    assert.equal(late.expired, true);
    assert.equal(late.textEn, 'Ended');

    const subs = countdown(START, START + 90_000);
    assert.equal(subs.textVi, 'Còn 2m');
    assert.equal(countdown(0, 45_000).textEn, '45s left');

    const missing = countdown(undefined, END);
    assert.deepEqual(missing, { remainingMs: null, expired: false, textVi: 'Chưa có thời điểm máy chủ', textEn: 'No server clock yet' });
});

test('invalid instants render an em dash, never Invalid Date', () => {
    for (const bad of [Number.NaN, Infinity, 'not-a-date']) {
        const formatted = formatInstant(bad, { locale: 'vi', timeZone: 'Asia/Ho_Chi_Minh' });
        assert.equal(formatted.valid, false);
        assert.equal(formatted.text, '—');
        assert.equal(formatted.zoneLabel, '');
        assert.ok(!String(formatted.text).includes('Invalid Date'));
    }
    const badZone = formatInstant(START, { locale: 'en', timeZone: 'Mars/Olympus' });
    assert.equal(badZone.valid, false);
    assert.equal(badZone.text, '—');
});

test('draftScoreFields copies only score fields and the locale helper never mutates the draft', () => {
    const draft = Object.freeze({
        problemId: 41,
        code: 'return cache;\n',
        revision: 3,
        stars: 2,
        score: 850,
        xp: 250,
        monthlyCostUsd: 310,
        timeMs: 1800,
        verdict: 'AC',
        locale: 'vi',
    });
    const frozenSnapshot = JSON.stringify(draft);

    const score = draftScoreFields(draft);
    assert.notEqual(score, draft, 'the score snapshot is its own object');
    assert.deepEqual(
        score,
        { stars: 2, score: 850, xp: 250, monthlyCostUsd: 310, timeMs: 1800 },
        'only the six score-bearing fields are copied',
    );
    assert.equal('verdict' in score, false);
    assert.equal('code' in score, false);

    // Absent score fields are not invented as undefined keys.
    const partial = draftScoreFields({ code: 'x' });
    assert.deepEqual(partial, {});

    const toEnglish = localeSwitchPreservesDraft('en', draft);
    assert.equal(toEnglish.locale, 'en');
    assert.equal(toEnglish.draft, draft, 'the helper returns the draft by identity, not a copy');
    assert.deepEqual(toEnglish.score, score);

    const unknown = localeSwitchPreservesDraft('de', draft);
    assert.equal(unknown.locale, 'vi', 'an unknown locale falls back to vi, matching setLocale');
    assert.equal(JSON.stringify(draft), frozenSnapshot, 'a frozen draft proves no write happened');
});
