import { el, skeleton } from '../../core/dom.mjs';
import { t } from '../../core/i18n.mjs';
import { problemTrack } from '../../core/state.mjs';

/**
 * Phase 08 (research/06 ideas 11 + 19, anti-pattern 10): engagement strip for
 * History/Leaderboard. Everything is DERIVED from existing read-only endpoints
 * (`/submissions`, `/leaderboard`, `/problems`) — no new backend endpoints, no
 * writes. Every badge maps to real, verifiable progress.
 *
 * The pure helpers (`dayKeyOf`, `computeStreak`, `computeEngagement`) are
 * exported for the phase-09 unit tests. `core/api.mjs` touches `location` at
 * module scope, so it is imported lazily inside `renderProfileStrip` — this
 * module stays importable in plain Node.
 */

export const STREAK_TIMEZONE = 'Asia/Ho_Chi_Minh';

// Asia/Ho_Chi_Minh is a fixed UTC+7 zone (no DST), so calendar-day ordinals
// derived from UTC midnight are exact for streak arithmetic.
const DAY_MS = 86400000;
const MAX_PAGES = 10; // safety cap: 10 * 20 = 200 records max per endpoint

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
    const ac = subs.filter((r) => r && r.verdict === 'AC');
    const acPids = new Set(ac.map((r) => r.problemId).filter(Number.isSafeInteger));

    const row = Number.isSafeInteger(uid)
        ? (Array.isArray(leaderboardItems) ? leaderboardItems : []).find((r) => r && r.uid === uid)
        : null;
    const solved = row && Number.isFinite(row.solved) ? row.solved : acPids.size;

    // Stars: best (max) star count per system_design problem — repeated ACs on
    // the same problem must not farm stars.
    const starsByPid = new Map();
    for (const r of ac) {
        if (r.mode === 'system_design' && Number.isSafeInteger(r.stars)) {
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

// --- rendering ---------------------------------------------------------------

// Skeleton rows are unstyled in the stylesheets, so give them the same minimal
// local treatment the list views use (token colors only).
function decorateSkeleton(node) {
    for (const row of node.children) {
        row.style.height = '16px';
        row.style.marginBottom = 'var(--space-2)';
        row.style.borderRadius = 'var(--radius-sm)';
        row.style.background = 'color-mix(in srgb, var(--line) 55%, transparent)';
    }
    return node;
}

function stripStat(valueText, labelText) {
    const box = el('div', { class: 'cn-strip-stat' });
    box.style.cssText = 'display:flex;flex-direction:column;gap:2px;min-width:0';
    box.append(
        el('strong', {
            text: valueText,
            style: 'font-size:var(--text-lg);font-weight:var(--w-750);white-space:nowrap',
        }),
        el('span', {
            class: 'cn-strip-label',
            text: labelText,
            style: 'font-size:var(--text-xs);color:var(--muted);white-space:nowrap',
        }),
    );
    return box;
}

function renderStripCard(stats, user) {
    const card = el('section', {
        class: 'cn-card-flat cn-profile-strip',
        'aria-label': t('Tiến độ và huy hiệu của bạn', 'Your progress and badges'),
    });
    card.style.cssText = [
        'display:flex',
        'flex-wrap:wrap',
        'align-items:center',
        'gap:var(--space-3) var(--space-5)',
        'padding:var(--space-4) var(--space-5)',
        'margin:0 0 var(--space-4)',
        'min-width:0',
    ].join(';');

    const title = el('div', { class: 'cn-strip-title' });
    title.style.cssText = 'display:flex;flex-direction:column;gap:2px;min-width:0;margin-right:auto';
    title.append(
        el('strong', { text: t('Tiến độ của bạn', 'Your progress') }),
        el('span', {
            class: 'cn-strip-label',
            text: user?.name ? String(user.name) : '',
            style: 'font-size:var(--text-xs);color:var(--muted);overflow-wrap:anywhere',
        }),
    );

    const statsRow = el('div', { class: 'cn-strip-stats' });
    statsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:var(--space-3) var(--space-5);align-items:center;min-width:0';
    statsRow.append(
        stripStat(
            `🔥 ${stats.streak.current}`,
            t(`ngày liên tiếp (kỷ lục ${stats.streak.longest})`, `day streak (best ${stats.streak.longest})`),
        ),
        stripStat(String(stats.weeklySolves), t('AC trong 7 ngày', 'AC last 7 days')),
        stripStat(String(stats.solved), t('bài đã giải', 'solved')),
        stripStat(`★ ${stats.totalStars}`, t('sao System Design', 'System Design stars')),
        stripStat(String(stats.xp), 'XP'),
    );

    const badgesRow = el('div', { class: 'cn-strip-badges cn-tags' });
    badgesRow.style.marginTop = '0';
    for (const badge of stats.badges) {
        const pill = el('span', {
            class: `cn-pill ${badge.earned ? 'is-gold' : 'is-muted'} cn-badge`,
            text: badge.label,
            title: badge.hint,
            'data-badge': badge.id,
            'data-earned': badge.earned ? 'true' : 'false',
        });
        if (!badge.earned) pill.setAttribute('aria-disabled', 'true');
        badgesRow.append(pill);
    }

    card.append(title, statsRow, badgesRow);
    return card;
}

/** Fetch every page (capped) of a paginated list endpoint; flatten to items. */
async function fetchAllPages(api, path, signal) {
    const sep = path.includes('?') ? '&' : '?';
    const first = await api(`${path}${sep}page=1`, undefined, { signal });
    const items = [...(Array.isArray(first.items) ? first.items : [])];
    const pageSize = Number.isFinite(first.pageSize) && first.pageSize > 0 ? first.pageSize : 20;
    const total = Number.isFinite(first.total) ? first.total : items.length;
    const pages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(total / pageSize)));
    if (pages > 1) {
        const rest = await Promise.all(
            Array.from({ length: pages - 1 }, (_, i) =>
                api(`${path}${sep}page=${i + 2}`, undefined, { signal }).catch(() => null),
            ),
        );
        for (const page of rest) {
            if (page && Array.isArray(page.items)) items.push(...page.items);
        }
    }
    return items;
}

/**
 * Render the engagement strip into `container`. Shows a skeleton while
 * loading; on any failure the strip quietly removes itself (it is
 * non-critical decoration — the host view owns the real error UI).
 * Returns { dispose() } per the L1 in-place-routing contract.
 */
export function renderProfileStrip(container, { signal } = {}) {
    const controller = new AbortController();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        controller.abort();
    };

    void (async () => {
        if (!container) return;
        // Lazy import: core/api.mjs reads `location` at module scope.
        const { api, clientState } = await import('../../core/api.mjs');
        const user = clientState.session?.user;
        if (!user) {
            container.replaceChildren();
            return;
        }
        container.setAttribute('aria-busy', 'true');
        container.replaceChildren(decorateSkeleton(skeleton('list')));
        try {
            const [submissions, board, easyProblems] = await Promise.all([
                fetchAllPages(api, '/submissions', controller.signal),
                api('/leaderboard?limit=100', undefined, { signal: controller.signal }).catch(() => null),
                fetchAllPages(api, '/problems?difficulty=easy', controller.signal).catch(() => null),
            ]);
            if (disposed || controller.signal.aborted) return;
            container.removeAttribute('aria-busy');
            const stats = computeEngagement(
                {
                    submissions,
                    leaderboardItems: board?.items,
                    uid: user.id,
                    easyProblems: easyProblems || [],
                },
                new Date(),
            );
            container.replaceChildren(renderStripCard(stats, user));
        } catch {
            if (disposed || controller.signal.aborted) return;
            container.removeAttribute('aria-busy');
            container.replaceChildren();
        }
    })();

    return { dispose };
}
