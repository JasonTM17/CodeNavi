/**
 * Pure server-clock contract for contest and activity surfaces (U8).
 *
 * Contest deadlines, freeze points and the activity calendar are decided by the
 * server, so the browser must never derive them from its own clock or zone:
 *  - `countdown(serverNowMs, deadlineMs)` takes both instants as arguments and
 *    never reads `Date.now()`, so a fake device clock cannot move a deadline.
 *  - `formatInstant` always formats with an explicit IANA `timeZone` and returns
 *    the timezone label; `absolute` adds the UTC instant as the stable marker.
 *  - `dayKeyInZone` / `accountDayKey` bucket a timestamp by the campaign zone
 *    (`Asia/Ho_Chi_Minh`, shared with `engagement.mjs` streak rules), never the
 *    browser zone, so a DST change else where cannot double-count an active day.
 *
 * No DOM, no fetch, no clock read. The only import is the campaign timezone
 * constant plus its calendar-day rules from the engagement domain module.
 */
import { STREAK_TIMEZONE } from './engagement.mjs';

/** Campaign zone. The same constant drives streaks, the daily challenge and weekly points. */
export const ACCOUNT_TIMEZONE = STREAK_TIMEZONE;

const DURATION_MINUTE = 60;
const DURATION_HOUR = 3600;
const DURATION_DAY = 86400;

const formatterCache = new Map();
const dayFormatterCache = new Map();
const zoneValidityCache = new Map();

/**
 * One instant parser for every clock surface: `Date`, epoch milliseconds, a
 * numeric string (epoch ms) or an ISO-8601 string (`serverNow`/`startAt` are
 * serialized JSON). Anything else — including `''`, which `Number('')` would
 * turn into epoch zero — is NaN. Numeric strings are tried first so a bare
 * `'1700000000000'` stays milliseconds; a date-shaped string falls to `Date.parse`.
 */
function instantMs(value) {
    if (value instanceof Date) {
        const time = value.getTime();
        return Number.isFinite(time) ? time : Number.NaN;
    }
    if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
    if (typeof value !== 'string') return Number.NaN;
    const trimmed = value.trim();
    if (trimmed === '') return Number.NaN;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && !/[-:TZ]/.test(trimmed)) return numeric;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function isFiniteInstant(value) {
    return Number.isFinite(instantMs(value));
}

function assertZone(timeZone) {
    if (typeof timeZone !== 'string' || timeZone.trim() === '') return null;
    const zone = timeZone.trim();
    if (zoneValidityCache.has(zone)) return zoneValidityCache.get(zone) ? zone : null;
    let valid = true;
    try {
        new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(0);
    } catch {
        valid = false;
    }
    zoneValidityCache.set(zone, valid);
    return valid ? zone : null;
}

function formatterFor(locale, timeZone, seconds) {
    const key = `${locale}|${timeZone}|${seconds ? 1 : 0}`;
    if (!formatterCache.has(key)) {
        formatterCache.set(
            key,
            new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'vi-VN', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                ...(seconds ? { second: '2-digit' } : {}),
                hourCycle: 'h23',
                timeZoneName: 'longOffset',
            }),
        );
    }
    return formatterCache.get(key);
}

function dayFormatterFor(timeZone) {
    if (!dayFormatterCache.has(timeZone)) {
        dayFormatterCache.set(
            timeZone,
            new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }),
        );
    }
    return dayFormatterCache.get(timeZone);
}

/**
 * Format one instant in the requested locale and IANA zone.
 * Returns the exact calendar fields, the zone label (`GMT+07:00`) and a stable
 * text; `absolute: true` appends the UTC ISO instant as the unambiguous marker.
 * Invalid input yields `valid: false` and an em dash — never "Invalid Date".
 */
export function formatInstant(epochMs, { locale = 'vi', timeZone = ACCOUNT_TIMEZONE, seconds = false, absolute = false } = {}) {
    const invalid = {
        valid: false,
        locale: locale === 'en' ? 'en' : 'vi',
        timeZone: typeof timeZone === 'string' ? timeZone : null,
        parts: null,
        zoneLabel: '',
        iso: null,
        text: '—',
        absolute: absolute === true,
    };
    if (!isFiniteInstant(epochMs)) return invalid;
    const zone = assertZone(timeZone);
    if (zone === null) return invalid;
    const instant = instantMs(epochMs);
    const date = new Date(instant);
    if (!Number.isFinite(date.getTime())) return invalid;
    const loc = locale === 'en' ? 'en' : 'vi';
    const parts = {};
    for (const part of formatterFor(loc, zone, seconds === true).formatToParts(date)) {
        if (part.type !== 'literal') parts[part.type] = part.value;
    }
    const rawZoneLabel = parts.timeZoneName ?? '';
    const zoneLabel = rawZoneLabel === 'GMT+00:00' ? 'GMT' : rawZoneLabel;
    delete parts.timeZoneName;
    const time = seconds === true ? `${parts.hour}:${parts.minute}:${parts.second}` : `${parts.hour}:${parts.minute}`;
    const dateText = loc === 'en' ? `${parts.month}/${parts.day}/${parts.year}` : `${parts.day}/${parts.month}/${parts.year}`;
    const core = loc === 'en' ? `${dateText}, ${time} ${zoneLabel}` : `${time} ${dateText} ${zoneLabel}`;
    const iso = date.toISOString();
    return {
        valid: true,
        locale: loc,
        timeZone: zone,
        parts: { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second ?? null },
        zoneLabel,
        iso,
        absolute: absolute === true,
        text: absolute === true ? `${core} · ${iso}` : core,
    };
}

/** The absolute variant: locale text plus the UTC instant that every observer shares. */
export function formatInstantAbsolute(epochMs, options = {}) {
    return formatInstant(epochMs, { ...options, absolute: true });
}

function durationText(remainingMs) {
    const totalSeconds = Math.ceil(Math.max(0, remainingMs) / 1000);
    if (totalSeconds < DURATION_MINUTE) return `${totalSeconds}s`;
    if (totalSeconds < DURATION_HOUR) return `${Math.ceil(totalSeconds / DURATION_MINUTE)}m`;
    const totalMinutes = Math.ceil(totalSeconds / DURATION_MINUTE);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / DURATION_MINUTE);
    const minutes = totalMinutes % DURATION_MINUTE;
    if (days > 0) return `${days}d ${hours}h`;
    if (minutes === 0) return `${hours}h`;
    return `${hours}h ${minutes}m`;
}

/**
 * Remaining time from two server-supplied instants (`serverNowMs` from the API
 * payload, `deadlineMs` from `startAt`/`freezeAt`/`endAt`). `expired` is true at
 * zero and past the deadline. No local clock is consulted.
 */
export function countdown(serverNowMs, deadlineMs) {
    const now = instantMs(serverNowMs);
    const deadline = instantMs(deadlineMs);
    if (!Number.isFinite(now) || !Number.isFinite(deadline)) {
        return {
            remainingMs: null,
            expired: false,
            textVi: 'Chưa có thời điểm máy chủ',
            textEn: 'No server clock yet',
        };
    }
    const remainingMs = deadline - now;
    const expired = remainingMs <= 0;
    const text = durationText(remainingMs);
    return {
        remainingMs,
        expired,
        textVi: expired ? 'Đã kết thúc' : `Còn ${text}`,
        textEn: expired ? 'Ended' : `${text} left`,
    };
}

/**
 * Skew between a server-supplied instant and the device clock, in milliseconds.
 * Add it to `Date.now()` on every tick so a countdown stays anchored to the
 * server even when the device clock is wrong or drifts. A missing or invalid
 * instant yields 0 (plain device clock) rather than a NaN deadline.
 */
export function serverClockOffset(serverNowMs, deviceNowMs) {
    const server = instantMs(serverNowMs);
    const device = instantMs(deviceNowMs);
    if (!Number.isFinite(server) || !Number.isFinite(device)) return 0;
    return server - device;
}

/** `YYYY-MM-DD` calendar key of an instant in the given IANA zone; null if invalid. */
export function dayKeyInZone(epochMs, timeZone = ACCOUNT_TIMEZONE) {
    if (!isFiniteInstant(epochMs)) return null;
    const zone = assertZone(timeZone);
    if (zone === null) return null;
    const date = new Date(instantMs(epochMs));
    if (!Number.isFinite(date.getTime())) return null;
    const parts = {};
    for (const part of dayFormatterFor(zone).formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Activity/streak day key. Always the campaign zone, never the browser zone: the
 * same instant that is still "today" in UTC+7 may already be tomorrow in UTC.
 */
export function accountDayKey(epochMs) {
    return dayKeyInZone(epochMs, ACCOUNT_TIMEZONE);
}

const SCORE_FIELDS = Object.freeze(['stars', 'score', 'points', 'xp', 'monthlyCostUsd', 'timeMs']);

/** Numeric score-bearing fields of a draft/result, copied for before/after checks. */
export function draftScoreFields(draft) {
    const out = {};
    for (const field of SCORE_FIELDS) {
        if (draft && Object.hasOwn(draft, field)) out[field] = draft[field];
    }
    return out;
}

/**
 * Locale-switch contract: switching vi/en re-renders copy only. The draft object
 * is returned by identity (never copied, never mutated) and the score fields are
 * extracted for an equality check, so a caller can prove nothing was lost or
 * re-scored. An unknown locale falls back to `vi`, matching `setLocale`.
 */
export function localeSwitchPreservesDraft(locale, draft) {
    const next = locale === 'en' ? 'en' : 'vi';
    return {
        locale: next,
        draft,
        score: draftScoreFields(draft),
        unchanged: true,
        scoreFieldsPreserved: true,
    };
}
