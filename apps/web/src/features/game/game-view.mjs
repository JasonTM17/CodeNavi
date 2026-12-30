import { el, button } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { tg, gameRankLabel, displayGameLevelTitle } from '../../core/i18n/strings/game.mjs';
import { buildWorldBannerSvg, gameGlyphSvg } from './world-diagrams.mjs';
import { projectShareableQuery, SHAREABLE_GAME_KEYS } from '../../domain/navigation/route-state.mjs';
import {
    foldSearch,
    WORLD_PILLAR_ORDER,
    PILLAR_FOR_MODE,
    modeFromPillarQuery,
    inferWorldPillar,
    deriveNextRecommendation,
    nextRecommendationBanner,
    statCard,
    worldDisplayTitle,
    buildWorldCard,
} from './game-map-cards.mjs';
import { buildCommunitySection } from './game-community.mjs';

export async function renderGameMapView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    let disposed = false;
    const live = () => !disposed && routeActive();

    main.replaceChildren(
        el('section', { class: 'cn-game cn-game-state cn-game-loading', role: 'region', 'aria-label': tg('game.mapAria') }, [
            el('div', { class: 'cn-game-empty', role: 'status' }, [
                el('p', { text: tg('game.loading') }),
            ]),
        ]),
    );

    const signedIn = Boolean(clientState.session?.user);
    const [mapResult, profileResult, weeklyResult] = await Promise.allSettled([
        api('/game/map', undefined, { signal: ctx?.signal }),
        signedIn ? api('/game/profile', undefined, { signal: ctx?.signal }) : Promise.resolve(null),
        api('/game/weekly', undefined, { signal: ctx?.signal }),
    ]);
    if (!live()) return { dispose() {} };
    if (mapResult.status === 'rejected') {
        const retry = button(tg('game.retry'), () => {
            if (!live()) return;
            renderGameMapView(main, ctx).catch(() => {});
        }, true);
        main.replaceChildren(
            el('section', { class: 'cn-game cn-game-state cn-game-error', role: 'region', 'aria-label': tg('game.mapAria') }, [
                el('div', { class: 'cn-game-empty', role: 'alert' }, [
                    el('h2', { text: tg('game.loadError') }),
                    el('p', {}, [retry]),
                ]),
            ]),
        );
        return {
            dispose() {
                disposed = true;
            },
        };
    }
    const map = mapResult.value;
    let profile = null;
    let profileUnavailable = false;
    if (profileResult.status === 'fulfilled') {
        profile = profileResult.value;
    } else if (signedIn) {
        profileUnavailable = true;
    }

    const levels = Array.isArray(map.levels) ? map.levels : [];
    const byWorld = new Map();
    for (const level of levels) {
        if (!byWorld.has(level.worldId)) byWorld.set(level.worldId, []);
        byWorld.get(level.worldId).push(level);
    }
    const worldMeta = new Map((map.worlds || profile?.worlds || []).map((world) => [world.id, world]));
    const rawWorldIds = [
        ...(map.worlds || []).map((world) => world.id),
        ...[...byWorld.keys()].filter((id) => !worldMeta.has(id)),
    ];
    const pillarByWorld = new Map(
        rawWorldIds.map((id) => [id, inferWorldPillar(id, worldMeta.get(id), byWorld)]),
    );
    const worldIds = [...rawWorldIds].sort((left, right) => {
        const leftRank = WORLD_PILLAR_ORDER.indexOf(pillarByWorld.get(left));
        const rightRank = WORLD_PILLAR_ORDER.indexOf(pillarByWorld.get(right));
        const rankDelta = (leftRank < 0 ? WORLD_PILLAR_ORDER.length : leftRank) -
            (rightRank < 0 ? WORLD_PILLAR_ORDER.length : rightRank);
        return rankDelta || rawWorldIds.indexOf(left) - rawWorldIds.indexOf(right);
    });
    const levelCountByPillar = Object.fromEntries(WORLD_PILLAR_ORDER.map((pillar) => [pillar, 0]));
    for (const worldId of worldIds) {
        const pillar = pillarByWorld.get(worldId) || 'system_design';
        levelCountByPillar[pillar] = (levelCountByPillar[pillar] || 0) + (byWorld.get(worldId)?.length || 0);
    }
    const totalStars = Number.isSafeInteger(map.totalStars) ? map.totalStars : (profile?.totalStars || 0);
    const rank = map.rank || profile?.rank || 'bronze';
    const runsUsed = Number.isSafeInteger(profile?.runsUsed) ? profile.runsUsed : 0;
    const runLimit = Number.isSafeInteger(profile?.runLimit) ? profile.runLimit : 100;
    let campaignMax = 0;
    for (const worldId of worldIds) {
        const meta = worldMeta.get(worldId) || {};
        const worldLevels = byWorld.get(worldId) || [];
        campaignMax += Number.isSafeInteger(meta.maxStars) && meta.maxStars > 0 ? meta.maxStars : worldLevels.length * 3;
    }
    const campaignPercent = campaignMax > 0 ? Math.min(100, Math.round((totalStars / campaignMax) * 100)) : 0;
    const campaignFill = el('span', { class: 'cn-game-progress-fill' });
    campaignFill.style.width = `${campaignPercent}%`;
    const quotaBadge = profileUnavailable
        ? el('span', {
            class: 'cn-game-badge muted cn-game-quota cn-game-profile-unavailable',
            role: 'status',
            text: tg('game.profileUnavailable'),
        })
        : !profile?.signedIn
          ? el('span', { class: 'cn-game-badge muted cn-game-quota', text: tg('game.signIn') })
          : null;

    const nextRec = deriveNextRecommendation({ worldIds, byWorld, worldMeta, map });
    const nextRecNode = nextRec
        ? nextRecommendationBanner(nextRec, worldMeta.get(nextRec.worldId) || {})
        : null;
    const heroPlayHref = nextRec
        ? `${base}/game/level/${encodeURIComponent(nextRec.level.levelId)}`
        : `${base}/game`;
    const heroPlayLabel = totalStars > 0 || nextRec?.status === 'continue' ? tg('game.ctaContinue') : tg('game.ctaPlay');
    const previewWorldId = nextRec?.worldId || worldIds[0] || 'world-1-surge';
    const previewPillar = pillarByWorld.get(previewWorldId) || 'system_design';
    const windowTitle = nextRec
        ? `${displayGameLevelTitle(nextRec.level)} · ${worldDisplayTitle(nextRec.worldId, worldMeta.get(nextRec.worldId) || {})}`
        : tg('game.mapAria');

    const worldEntries = worldIds.map((worldId) =>
        buildWorldCard({
            worldId,
            worldLevels: byWorld.get(worldId) || [],
            meta: worldMeta.get(worldId) || {},
            pillar: pillarByWorld.get(worldId) || 'system_design',
            position: map.position,
        }),
    );

    const modeTabs = [
        { id: 'all', label: tg('game.filter.all', { count: levels.length }) },
        { id: 'sysdesign', label: tg('game.filter.sysdesign', { count: levelCountByPillar.system_design }) },
        { id: 'patterns', label: tg('game.filter.patterns', { count: levelCountByPillar.design_pattern }) },
        { id: 'algorithm', label: tg('game.filter.algorithm', { count: levelCountByPillar.algorithm }) },
        { id: 'sql', label: tg('game.filter.sql', { count: levelCountByPillar.sql }) },
    ];
    const rawQuery = new URLSearchParams(location.search);
    const projected = projectShareableQuery(location.search, SHAREABLE_GAME_KEYS);
    const projectedParams = new URLSearchParams(projected.search);
    let activeMode = modeFromPillarQuery(projectedParams.get('pillar')) || 'all';
    let searchQuery = projectedParams.get('q') || '';
    const canonicalParams = new URLSearchParams();
    if (PILLAR_FOR_MODE[activeMode]) canonicalParams.set('pillar', PILLAR_FOR_MODE[activeMode]);
    if (searchQuery.trim()) canonicalParams.set('q', searchQuery.trim());
    const canonicalSearch = canonicalParams.toString() ? `?${canonicalParams.toString()}` : '';
    const needsCanonicalize =
        projected.droppedKeys.length > 0 ||
        rawQuery.size !== projected.keys.length ||
        canonicalSearch !== projected.search;
    if (needsCanonicalize) {
        const next = `${location.pathname}${canonicalSearch}${location.hash}`;
        if (next !== `${location.pathname}${location.search}${location.hash}`) {
            history.replaceState(history.state, '', next);
            window.dispatchEvent(new Event('codenavi:locationchange'));
        }
    }

    function syncGameMapUrl(mode, query, { push = false } = {}) {
        const params = new URLSearchParams();
        const pillar = PILLAR_FOR_MODE[mode];
        if (pillar) params.set('pillar', pillar);
        const trimmed = String(query || '').trim();
        if (trimmed) params.set('q', trimmed);
        const safe = projectShareableQuery(params, SHAREABLE_GAME_KEYS);
        const next = `${location.pathname}${safe.search}${location.hash}`;
        if (next === `${location.pathname}${location.search}${location.hash}`) return;
        if (push) history.pushState(null, '', next);
        else history.replaceState(history.state, '', next);
        window.dispatchEvent(new Event('codenavi:locationchange'));
    }

    const searchInput = el('input', {
        type: 'search',
        class: 'cn-game-search-input',
        value: searchQuery,
        placeholder: tg('game.searchPlaceholder'),
        'aria-label': tg('game.searchLabel'),
    });
    const searchClearBtn = el('button', {
        type: 'button',
        class: 'cn-game-search-clear',
        'aria-label': tg('game.searchClear'),
        hidden: true,
    }, [icon('x', { size: 14 })]);

    const emptyResetBtn = el('button', {
        type: 'button',
        class: 'cn-button cn-game-filter-reset',
        text: tg('game.searchClear'),
    });

    const emptyFilter = el('div', { class: 'cn-game-empty-filter', role: 'status', hidden: true }, [
        el('p', { text: tg('game.searchEmpty') }),
        emptyResetBtn,
    ]);

    const modeTabButtons = modeTabs.map((tab) => el('button', {
        type: 'button',
        class: `cn-game-mode-tab${tab.id === activeMode ? ' active' : ''}`,
        'data-mode-filter': tab.id,
        'aria-pressed': String(tab.id === activeMode),
        text: tab.label,
        onclick: () => {
            if (activeMode === tab.id) return;
            activeMode = tab.id;
            syncGameMapUrl(activeMode, searchQuery, { push: true });
            applyMapFilter();
        },
    }));

    function applyMapFilter() {
        for (const b of modeTabButtons) {
            const active = b.getAttribute('data-mode-filter') === activeMode;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
        }
        searchClearBtn.hidden = searchQuery.length === 0;
        const q = foldSearch(searchQuery.trim());
        let anyVisible = false;
        for (const entry of worldEntries) {
            const modeMatch = activeMode === 'all' || entry.kind === activeMode;
            let visibleInWorld = 0;
            for (const chapter of entry.chapters) {
                let visibleInChapter = 0;
                for (const item of chapter.cells) {
                    const searchMatch = !q || (item.cell.getAttribute('data-search') || '').includes(q);
                    item.cell.hidden = !searchMatch;
                    if (searchMatch) visibleInChapter += 1;
                }
                chapter.node.hidden = visibleInChapter === 0;
                visibleInWorld += visibleInChapter;
            }
            const showWorld = modeMatch && (q ? visibleInWorld > 0 : true);
            entry.wNode.hidden = !showWorld;
            if (q && visibleInWorld > 0 && entry.wNode.classList.contains('is-collapsed')) {
                entry.wNode.classList.remove('is-collapsed');
                const ch = entry.wNode.querySelector('.cn-game-chapters');
                const tp = entry.wNode.querySelector('.cn-game-world-topics');
                const btn = entry.wNode.querySelector('.cn-game-world-toggle');
                if (ch) ch.hidden = false;
                if (tp) tp.hidden = false;
                if (btn) btn.setAttribute('aria-expanded', 'true');
            }
            if (showWorld) anyVisible = true;
        }
        emptyFilter.hidden = anyVisible;
    }

    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        syncGameMapUrl(activeMode, searchQuery, { push: false });
        applyMapFilter();
    });
    searchClearBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
        syncGameMapUrl(activeMode, searchQuery, { push: false });
        applyMapFilter();
        searchInput.focus();
    });
    emptyResetBtn.addEventListener('click', () => {
        const modeChanged = activeMode !== 'all';
        searchQuery = '';
        searchInput.value = '';
        activeMode = 'all';
        syncGameMapUrl(activeMode, searchQuery, { push: modeChanged });
        applyMapFilter();
    });

    const onPopState = () => {
        if (!live()) return;
        const proj = projectShareableQuery(location.search, SHAREABLE_GAME_KEYS);
        const params = new URLSearchParams(proj.search);
        activeMode = modeFromPillarQuery(params.get('pillar')) || 'all';
        searchQuery = params.get('q') || '';
        if (searchInput.value !== searchQuery) searchInput.value = searchQuery;
        applyMapFilter();
    };

    const modeFilterBar = el('div', {
        class: 'cn-game-mode-tabs',
        role: 'group',
        'aria-label': tg('game.filter.aria'),
    }, modeTabButtons);

    const factsList = el('div', { class: 'cn-game-facts' }, [
        el('span', { class: 'cn-game-fact' }, [icon('checkCircle', { size: 16 }), el('span', { text: tg('game.factFree') })]),
        el('span', { class: 'cn-game-fact' }, [icon('clock', { size: 16 }), el('span', { text: tg('game.factRuns', { limit: runLimit }) })]),
        el('span', { class: 'cn-game-fact' }, [gameGlyphSvg('globe', 16), el('span', { text: tg('game.factLang') })]),
        el('span', { class: 'cn-game-fact' }, [gameGlyphSvg('devices', 16), el('span', { text: tg('game.factDevice') })]),
    ]);

    const scrollToWorlds = (event) => {
        event?.preventDefault?.();
        const target = document.getElementById('cn-game-worlds');
        if (!target) return;
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    };

    const node = el('section', { class: 'cn-game cn-game-map', role: 'region', 'aria-label': tg('game.mapAria') }, [
        el('header', { class: 'cn-game-hero' }, [
            el('div', { class: 'cn-game-hero-in' }, [
                el('div', { class: 'cn-game-hero-copy' }, [
                    el('p', { class: 'cn-game-eyebrow' }, [
                        el('span', { class: 'cn-game-eyebrow-dot', 'aria-hidden': 'true' }),
                        el('span', { text: tg('game.eyebrow') }),
                    ]),
                    el('h1', { class: 'cn-game-title' }, [
                        el('span', { class: 'cn-game-title-line', text: tg('game.title') }),
                        el('span', { class: 'cn-game-title-line is-accent', text: tg('game.titleAccent', { count: levels.length }) }),
                    ]),
                    el('p', { class: 'cn-game-sub', text: tg('game.subtitle') }),
                    el('div', { class: 'cn-game-ctas' }, [
                        el('a', {
                            class: 'cn-game-cta-primary',
                            href: heroPlayHref,
                            text: heroPlayLabel,
                        }, [icon('play', { size: 16 })]),
                        el('button', {
                            type: 'button',
                            class: 'cn-game-cta-secondary',
                            text: tg('game.ctaExplore'),
                            onclick: scrollToWorlds,
                        }),
                    ]),
                    factsList,
                    quotaBadge ? el('div', { class: 'cn-game-hero-badges' }, [quotaBadge]) : null,
                ].filter(Boolean)),
                el('div', { class: 'cn-game-window' }, [
                    el('div', { class: 'cn-game-window-bar' }, [
                        el('span', { class: 'cn-game-window-dots', 'aria-hidden': 'true' }, [
                            el('span', { class: 'cn-game-window-dot' }),
                            el('span', { class: 'cn-game-window-dot' }),
                            el('span', { class: 'cn-game-window-dot' }),
                        ]),
                        el('span', { class: 'cn-game-window-title', text: windowTitle }),
                        el('span', { class: 'cn-game-window-url', 'aria-hidden': 'true', text: 'codenavi/game' }),
                    ]),
                    el('div', { class: 'cn-game-window-body' }, [
                        el('div', { class: 'cn-game-window-preview' }, [
                            el('div', { class: 'cn-game-window-art', 'aria-hidden': 'true' }, [
                                buildWorldBannerSvg(previewWorldId, previewPillar),
                            ]),
                            nextRecNode,
                        ].filter(Boolean)),
                        el('div', { class: 'cn-game-window-side' }, [
                            el('div', { class: 'cn-game-campaign-card' }, [
                                el('div', { class: 'cn-game-campaign-head' }, [
                                    el('span', { class: 'cn-game-campaign-label', text: tg('game.campaignProgress') }),
                                    el('span', { class: 'cn-game-campaign-stars', text: `${totalStars}/${campaignMax} ★` }),
                                ]),
                                el('div', {
                                    class: 'cn-game-progress cn-game-campaign-progress',
                                    role: 'progressbar',
                                    'aria-label': tg('game.campaignProgress'),
                                    'aria-valuemin': '0',
                                    'aria-valuemax': String(campaignMax),
                                    'aria-valuenow': String(Math.min(totalStars, campaignMax)),
                                }, [
                                    el('span', { class: 'cn-game-progress-track', 'aria-hidden': 'true' }, [campaignFill]),
                                    el('span', {
                                        class: 'cn-game-progress-value',
                                        text: tg('game.campaignProgressValue', { earned: totalStars, max: campaignMax, percent: campaignPercent }),
                                    }),
                                ]),
                            ]),
                            el('div', { class: 'cn-game-stat-grid', role: 'group', 'aria-label': tg('game.mapAria') }, [
                                statCard(tg('game.rank'), gameRankLabel(rank), true),
                                statCard(tg('game.stars'), String(totalStars), true),
                                statCard(tg('game.runs'), profile?.signedIn ? `${runsUsed}/${runLimit}` : '—'),
                            ]),

                        ].filter(Boolean)),
                    ]),
                ]),
            ]),
        ]),
        el('section', { class: 'cn-game-catalog', 'aria-labelledby': 'cn-game-worlds-title' }, [
            el('div', { class: 'cn-game-worlds-intro', id: 'cn-game-worlds' }, [
                el('div', { class: 'cn-game-worlds-intro-copy' }, [
                    el('p', { class: 'cn-game-worlds-kicker', text: tg('game.worldsKicker', { worlds: worldIds.length }) }),
                    el('h2', { class: 'cn-game-worlds-title', id: 'cn-game-worlds-title' }, [
                        el('span', { class: 'cn-game-worlds-title-line', text: tg('game.worldsTitle') }),
                        el('span', { class: 'cn-game-worlds-title-line is-soft', text: tg('game.worldsTitleSoft') }),
                    ]),
                    el('p', { class: 'cn-game-worlds-lead', text: tg('game.worldsLead') }),
                ]),
            ]),
            el('div', { class: 'cn-game-map-toolbar' }, [
                modeFilterBar,
                el('div', { class: 'cn-game-search' }, [
                    icon('search', { size: 16 }),
                    searchInput,
                    searchClearBtn,
                ]),
            ]),
            el('div', { class: 'cn-game-worlds' }, worldEntries.map((entry) => entry.wNode)),
            emptyFilter,
            el('p', { class: 'cn-game-roadmap cn-game-map-legend' }, [
                gameGlyphSvg('crown', 16),
                el('span', { text: tg('game.mapLegend') }),
            ]),
        ]),
        buildCommunitySection(
            profile,
            weeklyResult.status === 'fulfilled' ? weeklyResult.value : null,
            worldMeta,
            totalStars,
        ),
    ]);

    if (!disposed && routeActive()) {
        main.replaceChildren(node);
        applyMapFilter();
        window.addEventListener('popstate', onPopState);
    }
    return {
        dispose() {
            disposed = true;
            window.removeEventListener('popstate', onPopState);
        },
    };
}
