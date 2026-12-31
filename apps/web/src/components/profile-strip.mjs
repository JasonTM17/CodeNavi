import { el, button, skeleton } from '../core/ui/dom.mjs';
import { t, getLocale } from '../core/i18n/i18n.mjs';
import { computeEngagement } from '../domain/engagement.mjs';
import { mountWidget } from './ui-widgets.mjs';

/**
 * Shared engagement strip shown on History and Leaderboard. Because more than
 * one feature renders it, it is a component rather than part of a feature; the
 * numbers it displays come from `domain/engagement.mjs`.
 *
 * `core/http/api.mjs` touches `location` at module scope, so it is imported lazily
 * inside `renderProfileStrip` — this module stays importable in plain Node.
 */

// --- rendering ---------------------------------------------------------------

function stripStat(valueText, labelText) {
    const box = el('div', { class: 'cn-strip-stat cn-profile-stat' });
    box.append(
        el('strong', { text: valueText }),
        el('span', {
            class: 'cn-strip-label cn-profile-label',
            text: labelText,
        }),
    );
    return box;
}

function renderStripCard(stats, user) {
    const card = el('section', {
        class: 'cn-card-flat cn-profile-strip',
        'aria-label': t('Tiến độ và huy hiệu của bạn', 'Your progress and badges'),
    });

    const title = el('div', { class: 'cn-strip-title cn-profile-title' });
    title.append(
        el('strong', { text: t('Tiến độ của bạn', 'Your progress') }),
        el('span', {
            class: 'cn-strip-label cn-profile-label',
            text: user?.name ? String(user.name) : '',
        }),
    );

    const statsRow = el('div', { class: 'cn-strip-stats cn-profile-stats' });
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

    const badgesRow = el('div', { class: 'cn-strip-badges cn-tags cn-profile-badges' });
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

const MAX_PAGES = 10; // safety cap: 10 * 20 = 200 records max per endpoint
export const ENGAGEMENT_TTL_MS = 30_000;

// Session-scoped engagement cache: History and Leaderboard share the same
// expensive fan-out (all pages of /submissions + leaderboard + easy catalog).
// In-flight requests are deduped, successes reused for a short TTL, and
// failures are never cached. Mutations (submit) call invalidateProfileStrip().
const engagementCache = new Map();

export function invalidateProfileStrip() {
    engagementCache.clear();
}

/** Cache key must be tenant- and account-scoped (A32: no cross-domain reuse). */
export function engagementCacheKey(domainId, uid) {
    const domain = domainId === undefined || domainId === null || String(domainId).trim() === ''
        ? 'default'
        : String(domainId);
    return `${domain}:${String(uid ?? '')}`;
}

/** Fetch every page (capped) of a paginated list endpoint; flatten to items. A
 *  failed page rejects the whole read so stats are never silently undercounted.
 *  The shared cache fetch is not bound to any one caller's AbortSignal. */
async function fetchAllPages(api, path) {
    const sep = path.includes('?') ? '&' : '?';
    const first = await api(`${path}${sep}page=1`);
    const items = [...(Array.isArray(first.items) ? first.items : [])];
    const pageSize = Number.isFinite(first.pageSize) && first.pageSize > 0 ? first.pageSize : 20;
    const total = Number.isFinite(first.total) ? first.total : items.length;
    const pages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(total / pageSize)));
    if (pages > 1) {
        const rest = await Promise.all(
            Array.from({ length: pages - 1 }, (_, i) =>
                api(`${path}${sep}page=${i + 2}`),
            ),
        );
        for (const page of rest) {
            if (Array.isArray(page?.items)) items.push(...page.items);
        }
    }
    return items;
}

/** Spring's browse endpoint ignores `?difficulty=`; filter the wire labels here (A26). */
export function pickEasyProblems(problems) {
    return (Array.isArray(problems) ? problems : []).filter((problem) => problem?.difficulty === 'easy');
}

function loadEngagement(identity, api, signal, raceWithAbort) {
    const key = engagementCacheKey(identity?.domainId, identity?.uid);
    const now = Date.now();
    const hit = engagementCache.get(key);
    if (hit && now - hit.at < ENGAGEMENT_TTL_MS) return raceWithAbort(hit.promise, signal);
    const entry = { at: now, promise: null };
    entry.promise = Promise.all([
        fetchAllPages(api, '/submissions'),
        api('/leaderboard?limit=100').catch(() => null),
        fetchAllPages(api, '/catalog/problems?pageSize=100')
            .then(pickEasyProblems)
            .catch(() => null),
    ])
        .then(([submissions, board, easyProblems]) => ({
            submissions,
            leaderboardItems: board?.items,
            easyProblems: easyProblems || [],
        }))
        .catch((error) => {
            if (engagementCache.get(key) === entry) engagementCache.delete(key);
            throw error;
        });
    engagementCache.set(key, entry);
    return raceWithAbort(entry.promise, signal);
}

/**
 * Render the engagement strip into `container`. Shows a skeleton while
 * loading; on failure shows a compact retry chip instead of hiding silently or
 * rendering partial numbers. Returns { dispose() } per the L1 in-place-routing
 * contract.
 */
export function renderProfileStrip(container, { signal } = {}) {
    const controller = new AbortController();
    const abortFromSignal = () => controller.abort();
    if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener('abort', abortFromSignal, { once: true });
    }
    let disposed = false;
    let widgetHandle = null;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        if (signal) signal.removeEventListener('abort', abortFromSignal);
        controller.abort();
        widgetHandle?.dispose();
        widgetHandle = null;
    };

    async function load() {
        if (!container) return;
        // Lazy import: core/http/api.mjs reads `location` at module scope.
        const { api, clientState, raceWithAbort } = await import('../core/http/api.mjs');
        if (disposed || controller.signal.aborted) return;
        const user = clientState.session?.user;
        if (!user) {
            container.replaceChildren();
            return;
        }
        container.setAttribute('aria-busy', 'true');
        container.replaceChildren(skeleton('list'));
        try {
            const data = await loadEngagement(
                { domainId: clientState.session?.domainId, uid: user.id },
                api,
                controller.signal,
                raceWithAbort,
            );
            if (disposed || controller.signal.aborted) return;
            container.removeAttribute('aria-busy');
            const stats = computeEngagement(
                {
                    submissions: data.submissions,
                    leaderboardItems: data.leaderboardItems,
                    uid: user.id,
                    easyProblems: data.easyProblems,
                },
                new Date(),
            );
            if (typeof document !== 'undefined') {
                const props = {
                    locale: getLocale(),
                    ariaLabel: t('Tiến độ và huy hiệu của bạn', 'Your progress and badges'),
                    title: t('Tiến độ của bạn', 'Your progress'),
                    userName: user?.name ? String(user.name) : '',
                    stats: [
                        {
                            value: `🔥 ${stats.streak.current}`,
                            label: t(
                                `ngày liên tiếp (kỷ lục ${stats.streak.longest})`,
                                `day streak (best ${stats.streak.longest})`,
                            ),
                        },
                        { value: String(stats.weeklySolves), label: t('AC trong 7 ngày', 'AC last 7 days') },
                        { value: String(stats.solved), label: t('bài đã giải', 'solved') },
                        { value: `★ ${stats.totalStars}`, label: t('sao System Design', 'System Design stars') },
                        { value: String(stats.xp), label: 'XP' },
                    ],
                    badges: stats.badges,
                };
                if (!widgetHandle) {
                    container.replaceChildren();
                    widgetHandle = mountWidget(container, 'ProfileStripWidget', props);
                } else {
                    widgetHandle.update(props);
                }
            } else {
                container.replaceChildren(renderStripCard(stats, user));
            }
        } catch {
            if (disposed || controller.signal.aborted) return;
            container.removeAttribute('aria-busy');
            container.replaceChildren(
                el('div', { class: 'cn-profile-strip cn-card-flat cn-profile-fallback', role: 'status' }, [
                    el('span', {
                        text: t('Không tải được tiến độ luyện tập.', 'Could not load your progress.'),
                    }),
                    button(t('Thử lại', 'Retry'), () => {
                        invalidateProfileStrip();
                        void load();
                    }),
                ]),
            );
        }
    }

    void load();

    return { dispose };
}