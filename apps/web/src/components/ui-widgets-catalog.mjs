/**
 * Catalog UI widgets (StudyPlansWidget, TrackPrepKit, CatalogQuickControls,
 * CatalogSidebar), split from ./ui-widgets.mjs.
 */
import { el, svgEl } from '../core/ui/dom.mjs';
import { icon } from '../core/ui/icons.mjs';

const BUCKET_TONE_COLOR = Object.freeze({
    easy: 'var(--ok)',
    medium: 'var(--warn)',
    hard: 'var(--danger-ink)',
});

function studyPlanEmblem(id) {
    if (id === 'algorithm') {
        return svgEl('svg', { viewBox: '0 0 36 28', width: 36, height: 28, fill: 'none', 'aria-hidden': 'true', class: 'cn-plan-svg' }, [
            svgEl('line', { x1: 8, y1: 8, x2: 18, y2: 20, stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-opacity': 0.6 }),
            svgEl('line', { x1: 28, y1: 8, x2: 18, y2: 20, stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-opacity': 0.6 }),
            svgEl('line', { x1: 8, y1: 8, x2: 28, y2: 8, stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-dasharray': '2 2', 'stroke-opacity': 0.5 }),
            svgEl('circle', { cx: 8, cy: 8, r: 3.5, fill: 'currentColor', 'fill-opacity': 0.18, stroke: 'currentColor', 'stroke-width': 1.5 }),
            svgEl('circle', { cx: 28, cy: 8, r: 3.5, fill: 'currentColor', 'fill-opacity': 0.18, stroke: 'currentColor', 'stroke-width': 1.5 }),
            svgEl('circle', { cx: 18, cy: 20, r: 3.5, fill: 'currentColor', 'fill-opacity': 0.32, stroke: 'currentColor', 'stroke-width': 1.5 }),
        ]);
    }
    if (id === 'sql') {
        return svgEl('svg', { viewBox: '0 0 36 28', width: 36, height: 28, fill: 'none', 'aria-hidden': 'true', class: 'cn-plan-svg' }, [
            svgEl('ellipse', { cx: 18, cy: 7, rx: 11, ry: 3.5, fill: 'currentColor', 'fill-opacity': 0.2, stroke: 'currentColor', 'stroke-width': 1.5 }),
            svgEl('path', { d: 'M7 7v14c0 1.93 4.92 3.5 11 3.5s11-1.57 11-3.5V7', stroke: 'currentColor', 'stroke-width': 1.5 }),
            svgEl('path', { d: 'M7 14c0 1.93 4.92 3.5 11 3.5s11-1.57 11-3.5', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-opacity': 0.7 }),
        ]);
    }
    if (id === 'system_design') {
        return svgEl('svg', { viewBox: '0 0 36 28', width: 36, height: 28, fill: 'none', 'aria-hidden': 'true', class: 'cn-plan-svg' }, [
            svgEl('line', { x1: 10, y1: 14, x2: 21, y2: 6.5, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.6 }),
            svgEl('line', { x1: 10, y1: 14, x2: 21, y2: 14, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.6 }),
            svgEl('line', { x1: 10, y1: 14, x2: 21, y2: 21.5, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.6 }),
            svgEl('rect', { x: 3, y: 10, width: 8, height: 8, rx: 2, fill: 'currentColor', 'fill-opacity': 0.25, stroke: 'currentColor', 'stroke-width': 1.5 }),
            svgEl('rect', { x: 21, y: 3, width: 11, height: 6, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.16, stroke: 'currentColor', 'stroke-width': 1.4 }),
            svgEl('rect', { x: 21, y: 11, width: 11, height: 6, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.16, stroke: 'currentColor', 'stroke-width': 1.4 }),
            svgEl('rect', { x: 21, y: 19, width: 11, height: 6, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.16, stroke: 'currentColor', 'stroke-width': 1.4 }),
        ]);
    }
    return svgEl('svg', { viewBox: '0 0 36 28', width: 36, height: 28, fill: 'none', 'aria-hidden': 'true', class: 'cn-plan-svg' }, [
        svgEl('rect', { x: 11, y: 3, width: 14, height: 7, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.24, stroke: 'currentColor', 'stroke-width': 1.5 }),
        svgEl('line', { x1: 18, y1: 10, x2: 18, y2: 14.5, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.7 }),
        svgEl('line', { x1: 9, y1: 14.5, x2: 27, y2: 14.5, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.7 }),
        svgEl('line', { x1: 9, y1: 14.5, x2: 9, y2: 18, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.7 }),
        svgEl('line', { x1: 27, y1: 14.5, x2: 27, y2: 18, stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-opacity': 0.7 }),
        svgEl('rect', { x: 3, y: 18, width: 12, height: 7, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.16, stroke: 'currentColor', 'stroke-width': 1.4 }),
        svgEl('rect', { x: 21, y: 18, width: 12, height: 7, rx: 1.5, fill: 'currentColor', 'fill-opacity': 0.16, stroke: 'currentColor', 'stroke-width': 1.4 }),
    ]);
}

function trackIcon(id) {
    switch (id) {
        case 'algorithm':
            return icon('code', { size: 13 });
        case 'sql':
            return icon('database', { size: 13 });
        case 'system_design':
            return icon('layers', { size: 13 });
        case 'design_pattern':
            return icon('sparkles', { size: 13 });
        default:
            return icon('grid', { size: 13 });
    }
}

export function renderStudyPlansWidget({ locale = 'vi', heading = '', activeTrack = '', plans = [], onSelect }) {
    const grid = el('div', { class: 'cn-study-plans' });
    for (const plan of plans) {
        const isActive = activeTrack === plan.id;
        const progressText = `${plan.solved}/${plan.count}`;
        const meterDots = Array.from({ length: Math.max(0, Number(plan.count) || 0) }, (_, index) =>
            el('span', index < (Number(plan.solved) || 0) ? { class: 'is-solved' } : {}),
        );
        const selectBtn = el('button', {
            type: 'button',
            class: 'cn-plan-select-btn',
            'aria-pressed': String(isActive),
            onclick: () => onSelect?.(isActive ? '' : plan.id),
        }, [
            el('span', { class: 'cn-plan-top' }, [
                el('span', { class: `cn-plan-emblem is-${plan.id}`, 'aria-hidden': 'true' }, [studyPlanEmblem(plan.id)]),
                el('span', { class: 'cn-plan-badge', text: progressText }),
            ]),
            el('span', { class: 'cn-plan-copy' }, [
                el('span', { class: 'cn-plan-title', text: plan.title }),
                el('span', { class: 'cn-plan-tagline', text: plan.tagline }),
            ]),
        ]);
        const foot = el('div', { class: 'cn-plan-foot' }, [
            el('span', { class: 'cn-plan-meter', 'aria-hidden': 'true' }, meterDots),
            plan.launchHref
                ? el('a', {
                      class: 'cn-plan-launch',
                      href: plan.launchHref,
                      text: plan.launchLabel || (locale === 'en' ? 'Play →' : 'Chơi →'),
                  })
                : null,
        ]);
        const card = el('article', {
            class: `cn-plan-card${isActive ? ' is-active' : ''}`,
            'data-plan': plan.id,
            'data-pillar': plan.id,
            onclick: (event) => {
                if (event.target?.closest?.('.cn-plan-launch, .cn-plan-select-btn')) return;
                onSelect?.(isActive ? '' : plan.id);
            },
        }, [selectBtn, foot]);
        grid.append(card);
    }
    return el('section', { class: 'cn-study-plans-wrap', 'aria-label': heading }, [grid]);
}

export function renderTrackPrepKit({ ariaLabel = '', tracks = [], activeTrack = '', onSelect }, container) {
    const doc = container?.ownerDocument || document;
    const focusedTrack = doc.activeElement?.closest?.('[role="tab"]')?.getAttribute('data-track') || null;
    const tabRefs = [];

    const tablist = el('div', { class: 'cn-track-tabs', role: 'tablist', 'aria-label': ariaLabel });
    tracks.forEach((tr, idx) => {
        const isActive = tr.id === activeTrack;
        const pillarKey = tr.id || 'all';
        const btn = el('button', {
            type: 'button',
            role: 'tab',
            id: `cn-catalog-tab-${pillarKey}`,
            class: `cn-track-tab${isActive ? ' active' : ''}`,
            'aria-selected': String(isActive),
            'aria-controls': 'cn-catalog-results',
            tabIndex: isActive ? 0 : -1,
            'data-track': pillarKey,
            'data-pillar': pillarKey,
            onclick: () => onSelect?.(tr.id),
            onkeydown: (event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || !tracks.length) return;
                let next = -1;
                if (event.key === 'ArrowRight') next = (idx + 1) % tracks.length;
                else if (event.key === 'ArrowLeft') next = (idx - 1 + tracks.length) % tracks.length;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = tracks.length - 1;
                if (next < 0) return;
                event.preventDefault();
                const target = tracks[next];
                if (!target) return;
                onSelect?.(target.id);
                const nextBtn = container.querySelector(`[data-track="${target.id || 'all'}"]`);
                nextBtn?.focus();
            },
        }, [
            el('span', { class: 'cn-track-icon', 'aria-hidden': 'true' }, [trackIcon(tr.id)]),
            el('span', { class: 'cn-track-label', text: tr.label }),
            el('span', { class: 'cn-track-count', text: String(tr.count) }),
        ]);
        tabRefs.push({ key: pillarKey, btn });
        tablist.append(btn);
    });

    const scrollWrap = el('div', { class: 'cn-track-tabs-scroll' }, [tablist]);
    if (focusedTrack) {
        const restore = tabRefs.find((item) => item.key === (activeTrack || 'all'))?.btn
            || tabRefs.find((item) => item.key === focusedTrack)?.btn;
        if (restore) queueMicrotask(() => restore.focus());
    }
    return scrollWrap;
}

export function renderCatalogQuickControls({
    difficulty = '',
    savedOnly = false,
    savedLabel = '',
    difficultyAriaLabel = '',
    tagsAriaLabel = '',
    difficultyOptions = [],
    topTags = [],
    showTags = false,
    onDifficultyChange,
    onSavedToggle,
    onTagClick,
}) {
    const segGroup = el('div', { role: 'group', 'aria-label': difficultyAriaLabel, class: 'cn-diff-pills cn-seg-wrap' });
    for (const opt of difficultyOptions) {
        const active = difficulty === opt.value;
        const toneClass = opt.value ? ` is-${opt.value}` : '';
        segGroup.append(
            el('button', {
                type: 'button',
                class: `cn-diff-pill${toneClass}${active ? ' active' : ''}`,
                'aria-pressed': String(active),
                'data-difficulty': opt.value,
                onclick: () => onDifficultyChange?.(opt.value),
            }, [
                el('span', { class: `cn-seg-diff-label${toneClass}`, text: opt.label }),
            ]),
        );
    }

    const savedBtn = el('button', {
        type: 'button',
        class: `cn-button cn-saved-toggle${savedOnly ? ' active' : ''}`,
        'aria-pressed': String(Boolean(savedOnly)),
        onclick: () => onSavedToggle?.(),
    }, [
        icon(savedOnly ? 'starFill' : 'star', { size: 13 }),
        el('span', { text: savedLabel }),
    ]);

    const diffRow = el('div', { class: 'cn-diff-controls' }, [segGroup, savedBtn]);
    const tagsRow = showTags && topTags.length > 0
        ? el('div', { class: 'cn-top-tags', role: 'group', 'aria-label': tagsAriaLabel }, topTags.map((tag) =>
              el('button', {
                  type: 'button',
                  class: `cn-topic-tag${tag.active ? ' is-active' : ''}`,
                  'aria-pressed': String(Boolean(tag.active)),
                  onclick: () => onTagClick?.(tag.label, Boolean(tag.active)),
              }, [
                  el('span', { text: tag.label }),
                  el('span', { class: 'cn-topic-count', text: String(tag.count) }),
              ]),
          ))
        : null;

    return el('div', { class: 'cn-quick-controls' }, [diffRow, tagsRow]);
}

export function renderCatalogSidebar({
    locale = 'vi',
    progressTitle = '',
    progressAriaLabel = '',
    kpiAriaLabel = '',
    solvedTotal = 0,
    totalCount = 0,
    buckets = [],
    kpis = [],
    heatmap = null,
    recTitle = '',
    recSub = '',
    recommendations = [],
    campaign = null,
    onPrefetch,
}) {
    const stack = el('div', { class: 'cn-sidebar-stack' });
    const pct = totalCount > 0 ? Math.round((solvedTotal / totalCount) * 100) : 0;
    const radius = 38;
    const circumference = 2 * Math.PI * radius;
    const arcLen = (pct / 100) * circumference;

    const donutSvg = svgEl('svg', {
        class: 'cn-progress-donut-svg',
        viewBox: '0 0 96 96',
        width: 96,
        height: 96,
        role: 'img',
        'aria-label': `${solvedTotal} / ${totalCount}`,
    }, [
        svgEl('circle', {
            cx: 48,
            cy: 48,
            r: radius,
            fill: 'none',
            stroke: 'var(--line)',
            'stroke-width': 8,
        }),
        pct > 0
            ? svgEl('circle', {
                  cx: 48,
                  cy: 48,
                  r: radius,
                  fill: 'none',
                  stroke: 'var(--accent)',
                  'stroke-width': 8,
                  'stroke-linecap': 'round',
                  'stroke-dasharray': `${arcLen.toFixed(2)} ${circumference.toFixed(2)}`,
                  transform: 'rotate(-90 48 48)',
              })
            : null,
    ]);

    const donutWrap = el('div', { class: 'cn-donut-wrap cn-donut-ring-wrap' }, [
        donutSvg,
        el('span', { class: 'cn-donut-text' }, [
            el('strong', { text: String(solvedTotal) }),
            el('span', { text: `/ ${totalCount}` }),
        ]),
    ]);

    const legend = el('div', { class: 'cn-progress-legend' }, buckets.map((b) => {
        const barPct = b.total > 0 ? Math.round((b.solved / b.total) * 100) : 0;
        const barSvg = svgEl('svg', {
            class: 'cn-diff-meter-bar',
            viewBox: '0 0 100 5',
            preserveAspectRatio: 'none',
            'aria-hidden': 'true',
        }, [
            svgEl('rect', { x: 0, y: 0, width: 100, height: 5, rx: 2.5, fill: 'var(--line)' }),
            barPct > 0
                ? svgEl('rect', {
                      x: 0,
                      y: 0,
                      width: barPct,
                      height: 5,
                      rx: 2.5,
                      fill: BUCKET_TONE_COLOR[b.key] || 'var(--accent)',
                  })
                : null,
        ]);
        return el('div', { class: 'cn-diff-meter' }, [
            el('div', { class: 'cn-diff-meter-top' }, [
                el('span', { class: `cn-diff-meter-label is-${b.key}`, text: b.label }),
                el('strong', { text: `${b.solved}/${b.total}` }),
            ]),
            barSvg,
        ]);
    }));

    const kpiGrid = el('div', { class: 'cn-kpi-grid', role: 'group', 'aria-label': kpiAriaLabel }, kpis.map((item) =>
        el('div', { class: 'cn-kpi-card' }, [
            el('div', { class: 'cn-kpi-copy' }, [
                el('span', { text: item.label }),
                el('div', { class: 'cn-kpi-value-row' }, [
                    el('strong', { text: item.value }),
                    item.suffix ? el('span', { class: 'cn-kpi-suffix', text: item.suffix }) : null,
                ]),
            ]),
        ]),
    ));

    stack.append(
        el('section', { class: 'cn-side-card cn-progress-card', 'aria-label': progressAriaLabel }, [
            el('div', { class: 'cn-side-card-head' }, [
                el('span', { class: 'cn-side-card-title', text: progressTitle }),
            ]),
            el('div', { class: 'cn-side-card-body' }, [
                el('div', { class: 'cn-catalog-progress' }, [donutWrap, legend]),
                kpiGrid,
            ]),
        ]),
    );

    if (heatmap && Array.isArray(heatmap.cells) && heatmap.cells.length > 0) {
        const grid = el('div', {
            class: 'cn-hm-grid',
            role: 'img',
            'aria-label': `${heatmap.title}: ${heatmap.summaryLabel}`,
        }, heatmap.cells.map((cell) => {
            const level = Math.max(0, Math.min(4, Number(cell.level) || 0));
            const tip = locale === 'en'
                ? `${cell.dateKey}: ${cell.count} submission(s)${cell.accepted ? ` · ${cell.accepted} AC` : ''}`
                : `${cell.dateKey}: ${cell.count} bài nộp${cell.accepted ? ` · ${cell.accepted} AC` : ''}`;
            return el('span', {
                class: `cn-hm-cell lv-${level}${cell.isToday ? ' is-today' : ''}`,
                title: tip,
                'aria-hidden': 'true',
            });
        }));

        stack.append(
            el('section', { class: 'cn-side-card cn-heatmap-card' }, [
                el('div', { class: 'cn-side-card-head' }, [
                    el('span', { class: 'cn-side-card-title', text: heatmap.title }),
                    el('span', {
                        class: `cn-hm-streak${heatmap.currentStreak > 0 ? ' is-lit' : ''}`,
                        text: heatmap.streakLabel,
                    }),
                ]),
                el('div', { class: 'cn-side-card-body' }, [
                    grid,
                    el('div', { class: 'cn-hm-footer' }, [
                        el('span', {
                            class: 'cn-hm-summary',
                            text: !heatmap.signedIn && heatmap.totalSubmissions === 0
                                ? heatmap.emptyHint
                                : heatmap.summaryLabel,
                        }),
                        el('div', { class: 'cn-hm-legend', 'aria-hidden': 'true' }, [
                            el('span', { text: heatmap.lessLabel }),
                            el('span', { class: 'cn-hm-cell lv-0' }),
                            el('span', { class: 'cn-hm-cell lv-1' }),
                            el('span', { class: 'cn-hm-cell lv-2' }),
                            el('span', { class: 'cn-hm-cell lv-3' }),
                            el('span', { class: 'cn-hm-cell lv-4' }),
                            el('span', { text: heatmap.moreLabel }),
                        ]),
                    ]),
                ]),
            ]),
        );
    }

    if (recommendations.length > 0) {
        stack.append(
            el('section', { class: 'cn-rec-section', 'aria-labelledby': 'cn-rec-title' }, [
                el('div', { class: 'cn-side-card cn-rec-panel' }, [
                    el('div', { class: 'cn-side-card-head' }, [
                        el('div', { class: 'cn-rec-head-inline' }, [
                            el('span', { class: 'cn-rec-icon', 'aria-hidden': 'true' }, [icon('flame', { size: 15 })]),
                            el('h2', { id: 'cn-rec-title', class: 'cn-rec-heading', text: recTitle }),
                        ]),
                    ]),
                    el('div', { class: 'cn-side-card-body' }, [
                        el('p', { class: 'cn-rec-sub', text: recSub }),
                        el('div', { class: 'cn-rec-list' }, recommendations.map((rec) =>
                            el('a', {
                                class: 'cn-rec-card',
                                'data-rec-problem': String(rec.problemId),
                                'data-pillar': rec.pillar || 'algorithm',
                                href: rec.href,
                                onpointerenter: () => onPrefetch?.(rec.problemId),
                                onfocus: () => onPrefetch?.(rec.problemId),
                            }, [
                                el('div', { class: 'cn-rec-card-top' }, [
                                    el('span', { class: `cn-difficulty ${rec.difficulty}`, text: rec.difficultyLabel }),
                                    rec.modeLabel ? el('span', { class: 'cn-rec-mode', text: rec.modeLabel }) : null,
                                    el('span', { class: 'cn-rec-arrow', 'aria-hidden': 'true' }, [icon('chevronRight', { size: 13 })]),
                                ]),
                                el('span', { class: 'cn-rec-title', text: `${rec.problemId}. ${rec.title}` }),
                                el('span', { class: 'cn-rec-reason', text: rec.reason }),
                            ]),
                        )),
                    ]),
                ]),
            ]),
        );
    }

    if (campaign) {
        stack.append(
            el('section', { class: 'cn-side-card cn-campaign-card' }, [
                el('div', { class: 'cn-side-card-body cn-campaign-card-body' }, [
                    el('div', { class: 'cn-campaign-card-head' }, [
                        el('span', { class: 'cn-campaign-icon', 'aria-hidden': 'true' }, [icon('play', { size: 12 })]),
                        el('span', { class: 'cn-campaign-badge', text: campaign.badge }),
                    ]),
                    el('h3', { class: 'cn-campaign-title', text: campaign.title }),
                    el('p', { class: 'cn-campaign-sub', text: campaign.subtitle }),
                    el('a', { class: 'cn-button primary cn-campaign-cta', href: campaign.href }, [
                        icon('play', { size: 13 }),
                        el('span', { text: campaign.ctaLabel }),
                    ]),
                ]),
            ]),
        );
    }

    return stack;
}
