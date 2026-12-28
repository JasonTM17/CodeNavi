import { t } from '../../core/i18n/i18n.mjs';

/**
 * Pure contest time parsing, duration formatting, labels, and stop-list helpers.
 * Server-clock skew calculation stays explicitly anchored in contest-view.mjs.
 */

export const CONTEST_MIN_DURATION_MS = 5 * 60 * 1000;
export const CONTEST_MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
export const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const LOCAL_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

const STATE_LABELS = {
    upcoming: () => t('Sắp diễn ra', 'Upcoming'),
    running: () => t('Đang diễn ra', 'Running'),
    ended: () => t('Đã kết thúc', 'Ended'),
    archived: () => t('Đã lưu trữ', 'Archived'),
};

export function contestStateLabel(state) {
    return (STATE_LABELS[state] || STATE_LABELS.ended)();
}

// L2: raw lifecycle/verdict codes surfaced by the backend, localized in place.
const CODE_LABELS = {
    draft: () => t('Bản nháp', 'Draft'),
    validated: () => t('Đã kiểm định', 'Validated'),
    published: () => t('Đã xuất bản', 'Published'),
    archived: () => t('Đã lưu trữ', 'Archived'),
    queued: () => t('Đang chờ', 'Queued'),
    running: () => t('Đang chạy', 'Running'),
    finished: () => t('Đã hoàn tất', 'Finished'),
    canceled: () => t('Đã hủy', 'Canceled'),
};

export function contestCodeLabel(code) {
    const label = CODE_LABELS[code];
    return label ? label() : String(code || '');
}

// L1/L2: every interval a view starts is registered on that view's own stop
// list, so a stale view disposal can never cancel the live view's timers.
export function stopStops(stops) {
    for (const stop of stops.splice(0)) {
        try {
            stop();
        } catch {
            /* already stopped */
        }
    }
}

export function prefersReducedMotion() {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// datetime-local carries no timezone. Contest times are authored and displayed
// in Asia/Ho_Chi_Minh (UTC+7, no DST), so interpret the wall time explicitly.
export function isoFromLocalInput(value) {
    if (!value || typeof value !== 'string') return null;
    const match = LOCAL_INPUT_PATTERN.exec(value.trim());
    if (!match) return null;
    const [, yearText, monthText, dayText, hourText, minuteText, secondText = '00'] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText);
    if (
        month < 1 || month > 12 ||
        day < 1 || day > 31 ||
        hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 ||
        second < 0 || second > 59
    ) {
        return null;
    }
    const wall = new Date(0);
    wall.setUTCFullYear(year, month - 1, day);
    wall.setUTCHours(hour, minute, second, 0);
    if (
        !Number.isFinite(wall.getTime()) ||
        wall.getUTCFullYear() !== year ||
        wall.getUTCMonth() !== month - 1 ||
        wall.getUTCDate() !== day ||
        wall.getUTCHours() !== hour ||
        wall.getUTCMinutes() !== minute ||
        wall.getUTCSeconds() !== second
    ) {
        return null;
    }
    return new Date(wall.getTime() - VIETNAM_OFFSET_MS).toISOString();
}

export function durationText(ms) {
    const clamped = Math.max(0, ms);
    const totalSeconds = Math.ceil(clamped / 1000);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const totalMinutes = Math.ceil(totalSeconds / 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}
