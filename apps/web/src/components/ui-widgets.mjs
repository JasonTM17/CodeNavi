import { el, svgEl } from '../core/ui/dom.mjs';
import { icon } from '../core/ui/icons.mjs';
import {
    renderStudyPlansWidget,
    renderTrackPrepKit,
    renderCatalogQuickControls,
    renderCatalogSidebar,
} from './ui-widgets-catalog.mjs';

const STAT_TONE_COLOR = Object.freeze({
    ok: 'var(--ok)',
    danger: 'var(--danger-ink)',
    warn: 'var(--warn)',
    accent: 'var(--accent)',
    muted: 'var(--muted)',
});

function badgeIcon(id) {
    if (id.includes('star') || id.includes('sysdesign')) return icon('starFill', { size: 12 });
    if (id.includes('10') || id.includes('ten')) return icon('trophy', { size: 12 });
    if (id.includes('easy') || id.includes('sweep')) return icon('flame', { size: 12 });
    return icon('checkCircle', { size: 12 });
}

function renderHistorySidebarPanel({
    locale = 'vi',
    problemQuery = '',
    verdictValues = [],
    runtimeValue = '',
    purposeValue = '',
    verdictOptions = [],
    runtimeOptions = [],
    purposeOptions = [],
    stats = [],
    totalCount = 0,
    acCount = 0,
    hasActiveFilters = false,
    onProblemQuerySubmit,
    onVerdictsChange,
    onRuntimeChange,
    onPurposeChange,
    onToggleVerdictStat,
    onReset,
}) {
    const en = locale === 'en';
    const queryInput = el('input', {
        id: 'cn-hist-problem-q',
        type: 'search',
        class: 'cn-input cn-history-query-input',
        placeholder: en ? 'e.g. 8' : 'VD: 8',
        value: problemQuery,
        onkeydown: (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                onProblemQuerySubmit?.(queryInput.value.trim());
            }
        },
        oninput: () => {
            if (!queryInput.value.trim() && problemQuery) onProblemQuerySubmit?.('');
        },
    });

    const verdictSelect = el('div', {
        class: 'cn-diff-pills cn-history-verdict-pills',
        role: 'group',
        'aria-label': en ? 'Filter by verdict' : 'Lọc theo kết quả',
    }, verdictOptions.map((opt) => {
        const active = verdictValues.includes(opt.value);
        return el('button', {
            type: 'button',
            class: `cn-diff-pill${active ? ' active' : ''}`,
            'aria-pressed': String(active),
            text: opt.label,
            onclick: () => {
                const next = active
                    ? verdictValues.filter((v) => v !== opt.value)
                    : [...verdictValues, opt.value];
                onVerdictsChange?.(next);
            },
        });
    }));

    const runtimeSelect = el('select', {
        class: 'cn-select cn-history-select',
        'aria-label': en ? 'Filter by language' : 'Lọc theo ngôn ngữ',
        onchange: () => onRuntimeChange?.(runtimeSelect.value || ''),
    }, [
        el('option', { value: '', text: en ? 'All languages' : 'Tất cả ngôn ngữ', selected: !runtimeValue }),
        ...runtimeOptions.map((opt) =>
            el('option', { value: opt.value, text: opt.label, selected: opt.value === runtimeValue }),
        ),
    ]);

    const purposeGroup = el('div', {
        class: 'cn-diff-pills cn-history-purpose-group',
        role: 'group',
        'aria-label': en ? 'Filter by run type' : 'Lọc theo loại thực thi',
    }, purposeOptions.map((opt) => {
        const active = purposeValue === opt.value;
        return el('button', {
            type: 'button',
            class: `cn-diff-pill${active ? ' active' : ''}`,
            'aria-pressed': String(active),
            text: opt.label,
            onclick: () => onPurposeChange?.(opt.value),
        });
    }));

    const filterCard = el('section', {
        class: 'cn-history-card',
        'aria-label': en ? 'Filter submissions' : 'Bộ lọc bài nộp',
    }, [
        el('div', { class: 'cn-history-card-head' }, [
            el('span', { class: 'cn-history-card-title' }, [
                icon('sliders', { size: 14 }),
                el('span', { text: en ? 'Filter submissions' : 'Bộ lọc bài nộp' }),
            ]),
            hasActiveFilters
                ? el('button', {
                      type: 'button',
                      class: 'cn-button small cn-history-reset-btn',
                      onclick: () => onReset?.(),
                  }, [
                      icon('rotateCcw', { size: 12 }),
                      el('span', { text: en ? 'Reset' : 'Xóa lọc' }),
                  ])
                : null,
        ]),
        el('div', { class: 'cn-history-card-body' }, [
            el('div', { class: 'cn-history-filter-group' }, [
                el('label', { class: 'cn-history-filter-label', htmlFor: 'cn-hist-problem-q', text: en ? 'Problem ID' : 'Mã bài tập' }),
                el('div', { class: 'cn-history-search-row' }, [
                    queryInput,
                    el('button', {
                        type: 'button',
                        class: 'cn-button primary small',
                        text: en ? 'Go' : 'Lọc',
                        onclick: () => onProblemQuerySubmit?.(queryInput.value.trim()),
                    }),
                ]),
            ]),
            el('div', { class: 'cn-history-filter-group' }, [
                el('span', { class: 'cn-history-filter-label', text: en ? 'Verdict (on page)' : 'Kết quả (trên trang)' }),
                verdictSelect,
            ]),
            el('div', { class: 'cn-history-filter-group' }, [
                el('span', { class: 'cn-history-filter-label', text: en ? 'Language / Runtime' : 'Ngôn ngữ / Môi trường' }),
                runtimeSelect,
            ]),
            el('div', { class: 'cn-history-filter-group' }, [
                el('span', { class: 'cn-history-filter-label', text: en ? 'Run type' : 'Loại thực thi' }),
                purposeGroup,
            ]),
        ]),
    ]);

    const radius = 50;
    const circumference = 2 * Math.PI * radius;
    const acRate = totalCount > 0 ? Math.round((acCount / totalCount) * 100) : 0;
    let offset = 0;
    const segments = stats
        .filter((s) => s.count > 0 && totalCount > 0)
        .map((s) => {
            const len = (s.count / totalCount) * circumference;
            const seg = { ...s, len, dashOffset: -offset };
            offset += len;
            return seg;
        });

    const donutSvg = svgEl('svg', {
        class: 'cn-history-donut',
        viewBox: '0 0 132 132',
        role: 'img',
        'aria-label': en
            ? `Acceptance rate ${acRate} percent out of ${totalCount} submissions`
            : `Tỷ lệ AC ${acRate}% trên ${totalCount} bài nộp`,
    }, [
        svgEl('circle', { cx: 66, cy: 66, r: radius, fill: 'none', stroke: 'var(--line)', 'stroke-width': 14 }),
        ...segments.map((seg) =>
            svgEl('circle', {
                cx: 66,
                cy: 66,
                r: radius,
                fill: 'none',
                stroke: STAT_TONE_COLOR[seg.tone] || 'var(--muted)',
                'stroke-width': 14,
                'stroke-linecap': 'butt',
                'stroke-dasharray': `${seg.len} ${circumference}`,
                'stroke-dashoffset': seg.dashOffset,
                transform: 'rotate(-90 66 66)',
            }),
        ),
    ]);

    const legend = stats.length > 0
        ? el('div', { class: 'cn-history-stat-legend' }, stats.map((s) => {
              const active = verdictValues.includes(s.code);
              const pct = totalCount > 0 ? Math.round((s.count / totalCount) * 100) : 0;
              return el('button', {
                  type: 'button',
                  class: `cn-history-legend-btn${active ? ' is-active' : ''}`,
                  'aria-pressed': String(active),
                  title: en ? `Filter by ${s.label}` : `Lọc theo ${s.label}`,
                  onclick: () => onToggleVerdictStat?.(s.code),
              }, [
                  el('span', { class: 'cn-history-legend-swatch', 'data-tone': s.tone, 'aria-hidden': 'true' }),
                  el('span', { class: 'cn-history-legend-code', text: s.code }),
                  el('span', { class: 'cn-history-legend-val', text: `${s.count} · ${pct}%` }),
              ]);
          }))
        : null;

    const statsCard = el('section', {
        class: 'cn-history-card',
        'aria-label': en ? 'Verdict statistics' : 'Thống kê kết quả',
    }, [
        el('div', { class: 'cn-history-card-head' }, [
            el('span', { class: 'cn-history-card-title' }, [
                icon('barChart', { size: 14 }),
                el('span', { text: en ? 'Statistics' : 'Thống kê kết quả' }),
            ]),
            el('span', { class: 'cn-history-card-meta', text: `${totalCount} ${en ? 'rows' : 'bài'}` }),
        ]),
        el('div', { class: 'cn-history-card-body' }, [
            el('div', { class: 'cn-history-donut-wrap' }, [
                donutSvg,
                el('div', { class: 'cn-history-donut-center' }, [
                    el('strong', { text: `${acRate}%` }),
                    el('span', { text: en ? 'AC rate' : 'Tỷ lệ AC' }),
                ]),
            ]),
            legend,
        ]),
    ]);

    return el('div', { class: 'cn-history-sidebar-stack' }, [filterCard, statsCard]);
}

function renderProfileStripWidget({ ariaLabel = '', title = '', userName = '', stats = [], badges = [] }) {
    return el('section', { class: 'cn-profile-strip-wrap', 'aria-label': ariaLabel }, [
        el('div', { class: 'cn-card-flat cn-profile-strip' }, [
            el('div', { class: 'cn-strip-inner' }, [
                el('div', { class: 'cn-strip-title cn-profile-title' }, [
                    el('strong', { text: title }),
                    el('span', { class: 'cn-strip-label cn-profile-label', text: userName }),
                ]),
                el('div', { class: 'cn-strip-stats cn-profile-stats' }, stats.map((s) =>
                    el('div', { class: 'cn-strip-stat cn-profile-stat' }, [
                        el('strong', { text: s.value }),
                        el('span', { class: 'cn-strip-label cn-profile-label', text: s.label }),
                    ]),
                )),
                el('div', { class: 'cn-strip-badges cn-tags cn-profile-badges' }, badges.map((badge) =>
                    el('span', {
                        class: `cn-pill ${badge.earned ? 'is-gold' : 'is-muted'} cn-badge`,
                        title: badge.hint,
                        'data-badge': badge.id,
                        'data-earned': badge.earned ? 'true' : 'false',
                        ...(!badge.earned ? { 'aria-disabled': 'true' } : {}),
                    }, [
                        badgeIcon(badge.id),
                        el('span', { text: badge.label }),
                    ]),
                )),
            ]),
        ]),
    ]);
}

function renderLeaderboardPodiumWidget({ locale = 'vi', entries = [] }) {
    const modifier = entries.length === 1 ? ' is-single' : entries.length === 2 ? ' is-pair' : '';
    return el('ol', { class: `cn-leader-podium${modifier}`, 'aria-hidden': 'true' }, entries.map((row, index) => {
        const rankIdx = index + 1;
        const rate = Math.max(0, Math.min(100, Math.round(Number(row.acceptanceRate) || 0)));
        return el('li', { class: `cn-podium-card is-rank-${rankIdx}${row.isMe ? ' is-me' : ''}` }, [
            el('div', { class: 'cn-podium-head' }, [
                el('span', { class: `cn-podium-rank is-rank-${rankIdx}` }, [
                    index === 0 ? icon('trophy', { size: 14 }) : null,
                    el('span', { text: `#${row.rank}` }),
                ]),
                el('span', {
                    class: `cn-avatar cn-podium-avatar is-rank-${rankIdx}`,
                    text: row.initial,
                }),
            ]),
            el('strong', { class: 'cn-podium-name', text: row.displayName }),
            el('div', { class: 'cn-podium-stat' }, [
                el('strong', { text: String(row.solved) }),
                el('span', { text: locale === 'en' ? 'AC solved' : 'bài AC' }),
            ]),
            el('span', { class: 'cn-podium-meta', text: row.meta }),
            el('progress', { class: 'cn-podium-progress', max: 100, value: rate }),
        ]);
    }));
}

const WIDGET_RENDERERS = Object.freeze({
    StudyPlansWidget: renderStudyPlansWidget,
    TrackPrepKit: renderTrackPrepKit,
    CatalogQuickControls: renderCatalogQuickControls,
    CatalogSidebar: renderCatalogSidebar,
    HistorySidebarPanel: renderHistorySidebarPanel,
    ProfileStripWidget: renderProfileStripWidget,
    LeaderboardPodiumWidget: renderLeaderboardPodiumWidget,
});

/**
 * Mount a pure-vanilla interactive widget inside `container`.
 * Node-safe: returns no-op handle when `document` is absent.
 * Lifecycle-safe: `dispose()` aborts listeners and clears owned DOM cleanly.
 */
export function mountWidget(container, widgetName, initialProps = {}) {
    const renderer = WIDGET_RENDERERS[widgetName];
    if (!renderer) {
        throw new Error(`Unknown UI widget: ${widgetName}`);
    }
    if (!container || typeof document === 'undefined') {
        return {
            update() {},
            dispose() {},
        };
    }

    let disposed = false;
    let controller = new AbortController();

    const paint = (props) => {
        if (disposed) return;
        controller.abort();
        controller = new AbortController();
        const node = renderer(props || {}, container, controller.signal);
        if (node) container.replaceChildren(node);
    };

    paint(initialProps);

    return {
        update(nextProps) {
            if (disposed) return;
            paint(nextProps);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            controller.abort();
            container.replaceChildren?.();
        },
    };
}
