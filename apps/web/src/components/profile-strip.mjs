import { el, skeleton } from '../core/dom.mjs';
import { t } from '../core/i18n.mjs';
import { computeEngagement } from '../domain/engagement.mjs';

/**
 * Shared engagement strip shown on History and Leaderboard. Because more than
 * one feature renders it, it is a component rather than part of a feature; the
 * numbers it displays come from `domain/engagement.mjs`.
 *
 * `core/api.mjs` touches `location` at module scope, so it is imported lazily
 * inside `renderProfileStrip` — this module stays importable in plain Node.
 */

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

const MAX_PAGES = 10; // safety cap: 10 * 20 = 200 records max per endpoint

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
        const { api, clientState } = await import('../core/api.mjs');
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
