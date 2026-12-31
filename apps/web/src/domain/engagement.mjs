import { t } from '../core/i18n/i18n.mjs';
import { problemTrack } from '../core/state/state.mjs';

/**
 * Client-side engagement domain rules: streaks, badges and XP, all DERIVED from
 * the read-only endpoints (`/submissions`, `/leaderboard`, `/problems`) — no new
 * backend endpoints, no writes. Every badge maps to real, verifiable progress.
 *
 * This is the browser mirror of `packages/contracts/domain/business-rules-v1.json`
 * (`BR-01..BR-18`): pure functions, no DOM
 * and no fetch, so a feature can reuse the numbers without owning them. The
 * renderer that consumes them lives in `components/profile-strip.mjs`.
 */

export const STREAK_TIMEZONE = 'Asia/Ho_Chi_Minh';

// Asia/Ho_Chi_Minh is a fixed UTC+7 zone (no DST), so calendar-day ordinals
// derived from UTC midnight are exact for streak arithmetic.
const DAY_MS = 86400000;

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: STREAK_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

/** Asia/Ho_Chi_Minh calendar day key 'YYYY-MM-DD' for a timestamp; null if invalid. */
export function dayKeyOf(value) {
    const date = value instanceof Date ? value : new Date(value ?? '');
    if (Number.isNaN(date.getTime())) return null;
    const parts = {};
    for (const part of dayFormatter.formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function dayOrdinal(key) {
    const [y, m, d] = String(key).split('-').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

/**
 * Pure streak computation over submission records (any purpose counts as
 * activity). Buckets `createdAt` into Asia/Ho_Chi_Minh calendar days.
 * Returns { current, longest, activeDays, lastActiveDay }.
 * `current` survives until the end of today: a streak is only broken once a
 * full local day passes without any submission.
 */
export function computeStreak(submissions, now = new Date()) {
    const days = new Set();
    for (const record of Array.isArray(submissions) ? submissions : []) {
        const key = dayKeyOf(record?.createdAt);
        if (key) days.add(key);
    }
    const ordinals = new Set([...days].map(dayOrdinal));
    const today = dayOrdinal(dayKeyOf(now) || '1970-01-01');

    let current = 0;
    let cursor = ordinals.has(today) ? today : today - 1;
    if (ordinals.has(cursor)) {
        while (ordinals.has(cursor)) {
            current += 1;
            cursor -= 1;
        }
    }

    let longest = 0;
    let run = 0;
    let prev = null;
    for (const ord of [...ordinals].sort((a, b) => a - b)) {
        run = prev !== null && ord === prev + 1 ? run + 1 : 1;
        if (run > longest) longest = run;
        prev = ord;
    }

    const sorted = [...days].sort();
    return {
        current,
        longest,
        activeDays: days.size,
        lastActiveDay: sorted.length ? sorted[sorted.length - 1] : null,
    };
}

/**
 * Badge rules (anti-pattern 10: each badge is backed by real progress):
 *  - first-ac:          at least one AC verdict
 *  - ten-ac:            10 distinct solved problems (leaderboard projection
 *                       when available, distinct AC problem ids otherwise)
 *  - easy-track:        every easy problem of at least one track is solved
 *  - sysdesign-3star:   a system_design submit AC with 3 stars
 */
export const BADGE_DEFS = Object.freeze([
    {
        id: 'first-ac',
        label: () => t('AC đầu tiên', 'First AC'),
        hint: () => t('Nộp bài đầu tiên được chấm AC.', 'Get your first accepted submission.'),
        earned: (s) => s.acceptedCount > 0,
    },
    {
        id: 'ten-ac',
        label: () => t('10 bài AC', '10 solved'),
        hint: () => t('Giải được 10 bài khác nhau.', 'Solve 10 distinct problems.'),
        earned: (s) => s.solved >= 10,
    },
    {
        id: 'easy-track',
        label: () => t('Trọn mảng cơ bản', 'All-easy track'),
        hint: () => t('Giải hết các bài Cơ bản của một mảng.', 'Solve every easy problem in one track.'),
        earned: (s) => s.easyTrackDone,
    },
    {
        id: 'sysdesign-3star',
        label: () => t('★★★ System Design', '★★★ System Design'),
        hint: () => t('Đạt 3 sao ở một bài System Design.', 'Earn 3 stars on a System Design problem.'),
        earned: (s) => s.sysdesign3Star,
    },
]);

/**
 * Pure engagement stats derived from `/submissions` + `/leaderboard` + the
 * easy-problem catalog slice. `now` is injectable for tests.
 */
export function computeEngagement(
    { submissions = [], leaderboardItems = [], uid = null, easyProblems = [] } = {},
    now = new Date(),
) {
    const subs = Array.isArray(submissions) ? submissions : [];
    // Only a graded Submit is a solve candidate. A graded Run may carry "AC"
    // on the server, and a future non-submit purpose must not be counted either
    // (plan F2 excludes Run, cancel, system error and duplicate attempts).
    const ac = subs.filter((r) => r && r.purpose === 'submit' && r.verdict === 'AC');
    const acPids = new Set(ac.map((r) => r.problemId).filter(Number.isSafeInteger));

    const row = Number.isSafeInteger(uid)
        ? (Array.isArray(leaderboardItems) ? leaderboardItems : []).find((r) => r && r.uid === uid)
        : null;
    const solved = row && Number.isFinite(row.solved) ? row.solved : acPids.size;

    // Stars: best (max) star count per system_design problem — repeated ACs on
    // the same problem must not farm stars. Spring summaries may publish only
    // `pillar` (mode is added by the public detail), so both identify the pillar.
    const starsByPid = new Map();
    const isSystemDesign = (r) => r.mode === 'system_design' || r.pillar === 'system_design';
    for (const r of ac) {
        if (isSystemDesign(r) && Number.isSafeInteger(r.stars)) {
            const pid = r.problemId;
            starsByPid.set(pid, Math.max(starsByPid.get(pid) || 0, Math.min(3, r.stars)));
        }
    }
    const totalStars = [...starsByPid.values()].reduce((sum, n) => sum + n, 0);
    const sysdesign3Star = [...starsByPid.values()].some((n) => n === 3);

    const streak = computeStreak(subs, now);

    // Weekly solves: distinct AC problems in the last 7 local days (inclusive).
    const today = dayOrdinal(dayKeyOf(now) || '1970-01-01');
    const weekPids = new Set();
    for (const r of ac) {
        const key = dayKeyOf(r.createdAt);
        if (!key) continue;
        const ord = dayOrdinal(key);
        if (ord >= today - 6 && ord <= today) weekPids.add(r.problemId);
    }

    // all-easy-in-a-track: group the easy catalog slice by track (mode) and
    // require every problem of some track to be solved (catalog progress or
    // an AC record we already hold).
    const byTrack = new Map();
    for (const p of Array.isArray(easyProblems) ? easyProblems : []) {
        if (!p || !Number.isSafeInteger(p.problemId)) continue;
        const track = problemTrack(p.mode);
        if (!byTrack.has(track)) byTrack.set(track, []);
        byTrack.get(track).push(p);
    }
    let easyTrackDone = false;
    let easyTrack = null;
    for (const [track, items] of byTrack) {
        if (!items.length) continue;
        const done = items.every((p) => p.progress === 'solved' || acPids.has(p.problemId));
        if (done) {
            easyTrackDone = true;
            easyTrack = track;
            break;
        }
    }

    // XP is a transparent function of real progress: 100 per solved problem,
    // 50 per earned system-design star.
    const xp = solved * 100 + totalStars * 50;

    const stats = {
        streak,
        weeklySolves: weekPids.size,
        solved,
        acceptedCount: ac.length,
        totalStars,
        xp,
        easyTrackDone,
        easyTrack,
        sysdesign3Star,
    };
    return {
        ...stats,
        badges: BADGE_DEFS.map((def) => ({
            id: def.id,
            label: def.label(),
            hint: def.hint(),
            earned: !!def.earned(stats),
        })),
    };
}

/**
 * Deterministic daily challenge selection in Asia/Ho_Chi_Minh timezone.
 * Uses FNV-1a 32-bit hash of YYYY-MM-DD modulo the sorted valid catalog size,
 * so every visitor sees the same real problem on a given local day.
 */
export function pickDailyChallenge(items, now = new Date()) {
    const valid = (Array.isArray(items) ? items : [])
        .filter((item) => item && Number.isFinite(Number(item.problemId)))
        .slice()
        .sort((a, b) => Number(a.problemId) - Number(b.problemId));
    if (!valid.length) return null;
    const dateKey = dayKeyOf(now) || '1970-01-01';
    let hash = 2166136261;
    for (let i = 0; i < dateKey.length; i += 1) {
        hash ^= dateKey.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    const problem = valid[hash % valid.length];
    return { dateKey, problem };
}

function heatmapLevelForCount(count) {
    if (!count || count <= 0) return 0;
    if (count === 1) return 1;
    if (count <= 3) return 2;
    if (count <= 6) return 3;
    return 4;
}

/**
 * Pure GitHub/LeetCode-style activity heatmap grid over real submission records.
 * Returns `days` entries (default 84 = 12 weeks x 7 days) ending today in
 * Asia/Ho_Chi_Minh, plus real totals and streak metadata.
 */
export function buildActivityHeatmap(submissions, days = 84, now = new Date()) {
    const safeDays = Math.max(7, Math.min(366, Math.floor(Number(days) || 84)));
    const subs = Array.isArray(submissions) ? submissions : [];
    const buckets = new Map();
    let totalSubmissions = 0;
    for (const record of subs) {
        const key = dayKeyOf(record?.createdAt);
        if (!key) continue;
        const entry = buckets.get(key) || { count: 0, accepted: 0 };
        entry.count += 1;
        if (record?.verdict === 'AC') entry.accepted += 1;
        buckets.set(key, entry);
        totalSubmissions += 1;
    }

    const todayKey = dayKeyOf(now) || '1970-01-01';
    const todayOrd = dayOrdinal(todayKey);
    const cells = [];
    for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
        const ord = todayOrd - offset;
        const utcDate = new Date(ord * DAY_MS);
        const y = utcDate.getUTCFullYear();
        const m = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
        const d = String(utcDate.getUTCDate()).padStart(2, '0');
        const dateKey = `${y}-${m}-${d}`;
        const bucket = buckets.get(dateKey) || { count: 0, accepted: 0 };
        cells.push({
            dateKey,
            count: bucket.count,
            accepted: bucket.accepted,
            level: heatmapLevelForCount(bucket.count),
            isToday: offset === 0,
            weekday: utcDate.getUTCDay(),
        });
    }

    return {
        cells,
        totalSubmissions,
        activeDays: buckets.size,
        streak: computeStreak(subs, now),
    };
}