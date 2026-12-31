import { el, skeleton, verdictBadge, showTable } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';
import { errorMessage, getLocale, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { tg, displayGameLevelTitle } from '../../core/i18n/strings/game.mjs';
import { starGlyphs, cellText } from '../../core/state/state.mjs';
import { createPhoneSheet } from '../../components/system-design/phone-sheet.mjs';
import { renderPatternVerdict } from '../../components/pattern-studio.mjs';
import { sampleChips } from '../../components/diff-view.mjs';
import { createHintPanel, buildHintContent } from './hint-panel.mjs';
import { createTutorDrawer } from '../../components/tutor-drawer.mjs';
import {
    CODE_MODES,
    gameDraftKey,
    gameCodeDraftKey,
    readGameDraft,
    writeGameDraft,
    removeGameDraft,
    createLevelDrafts,
} from './level-drafts.mjs';
import { createGameLevelSession } from './level-session.mjs';
import { createPatternArena } from './level-arena-pattern.mjs';
import { createCodeArena } from './level-arena-code.mjs';
import { createSysDesignArena } from './level-arena-sysdesign.mjs';
import { playGameSfx, handleLevelOutcomeFeedback } from './game-juice.mjs';
import { createGameLoungeControls } from './game-chill-lounge.mjs';

export { buildHintContent, gameDraftKey, gameCodeDraftKey, readGameDraft, writeGameDraft, removeGameDraft };

const CODE_REASON_KEYS = Object.freeze({
    WRONG_ANSWER: 'game.code.reason.wrongAnswer',
    COMPILE_ERROR: 'game.code.reason.compileError',
    RUNTIME_ERROR: 'game.code.reason.runtimeError',
    TIME_LIMIT_EXCEEDED: 'game.code.reason.timeLimit',
    MEMORY_LIMIT_EXCEEDED: 'game.code.reason.memoryLimit',
    OUTPUT_LIMIT_EXCEEDED: 'game.code.reason.outputLimit',
    SYSTEM_ERROR: 'game.code.reason.systemError',
});

function availableRuntimesForMode(problem, capabilities, mode) {
    const runtimes = Array.isArray(problem?.runtimes) ? problem.runtimes : [];
    const available = new Set(
        (Array.isArray(capabilities) ? capabilities : [])
            .filter((entry) => entry && entry.mode === mode && entry.available === true)
            .map((entry) => entry.runtimeId),
    );
    return runtimes.filter((runtimeId) => available.has(runtimeId));
}

function codeReasonLabel(code) {
    if (!code) return '';
    const key = CODE_REASON_KEYS[code];
    return key ? tg(key) : String(code);
}

/** Render one code-level verdict without exposing hidden test data. */
function renderCodeResult(host, record, problem, nextLevelInfo) {
    host.replaceChildren();
    if (!record) return;
    const runtimeLabel = RUNTIME_LABELS[record.runtimeId] || record.runtimeId || '';
    const purposeLabel = record.purpose === 'run' ? tg('game.run') : tg('game.submit');
    const children = [
        el('div', { class: 'cn-result-title' }, [
            verdictBadge(record),
            el('span', { class: 'cn-result-meta', text: `${runtimeLabel} · ${purposeLabel}` }),
        ]),
    ];
    const metrics = [];
    if (Number.isFinite(record.timeMs)) {
        metrics.push(el('div', { class: 'cn-metric-pill' }, [
            el('span', { text: tg('game.code.time') }),
            el('strong', { text: `${record.timeMs.toFixed(1)} ms` }),
        ]));
    }
    if (Number.isFinite(record.memoryKiB) && record.memoryKiB > 0) {
        metrics.push(el('div', { class: 'cn-metric-pill' }, [
            el('span', { text: tg('game.code.memory') }),
            el('strong', { text: `${record.memoryKiB} KiB` }),
        ]));
    }
    if (metrics.length) children.push(el('div', { class: 'cn-metric-pills' }, metrics));
    if (record.reasonCode) {
        children.push(el('p', {
            class: 'cn-result-meta',
            'data-reason-code': record.reasonCode,
            text: codeReasonLabel(record.reasonCode),
        }));
    }
    const samples = Array.isArray(problem?.samples) ? problem.samples : [];
    if (record.purpose === 'run' && record.lifecycle === 'finished' && record.verdict && samples.length) {
        // Run DTOs carry one overall verdict, not per-sample results. Keep each
        // sample neutral until the API returns per-sample status; the verdict
        // badge above is the single general conclusion.
        children.push(sampleChips(samples.map((_, index) => ({
            label: `${tg('game.code.sample')} ${index + 1}`,
            state: 'unknown',
        }))));
    }
    if (record.purpose === 'run' && record.preview?.columns) {
        const rows = (record.preview.rows || []).map((row) =>
            el('tr', {}, row.map((cell) => el('td', { text: cellText(cell) }))),
        );
        children.push(showTable(record.preview.columns.map((column) => column.name), rows));
        if (record.preview.truncated) {
            children.push(el('small', { class: 'cn-result-meta', text: tg('game.code.previewTruncated') }));
        }
    }
    if (record.purpose === 'submit' && record.verdict === 'AC' && nextLevelInfo) {
        children.push(el('a', {
            class: 'cn-button primary cn-game-code-next',
            href: nextLevelInfo.href,
            text: `${tg('game.code.nextLevel')} #${nextLevelInfo.levelId}`,
        }));
    }
    host.append(...children);
}

function subscribeMedia(query, handler) {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
    const media = window.matchMedia(query);
    if (typeof media.addEventListener === 'function') {
        media.addEventListener('change', handler);
        return () => media.removeEventListener('change', handler);
    }
    if (typeof media.addListener === 'function') {
        media.addListener(handler);
        return () => media.removeListener(handler);
    }
    return () => {};
}

function localizedProblemText(value, locale = getLocale()) {
    if (typeof value === 'string') return value.trim();
    return (!value || typeof value !== 'object') ? '' : String(value[locale === 'en' ? 'en' : 'vi'] ?? value.vi ?? value.en ?? '').trim();
}
const difficultyLabel = (value) => (['easy', 'medium', 'hard'].includes(value) ? tg(`game.difficulty.${value}`) : (value || ''));
function orderedLevelsForPillar(map, targetPillar) {
    const byWorld = new Map();
    for (const entry of (Array.isArray(map?.levels) ? map.levels : [])) {
        if (!entry) continue;
        const w = String(entry.worldId || '');
        if (!byWorld.has(w)) byWorld.set(w, []);
        byWorld.get(w).push(entry);
    }
    const worldIds = (map?.worlds || []).map((w) => String(w.id));
    for (const w of byWorld.keys()) { if (!worldIds.includes(w)) worldIds.push(w); }
    const orderedWorldIds = [...worldIds.filter((id) => !id.startsWith('patterns-')), ...worldIds.filter((id) => id.startsWith('patterns-'))];
    return orderedWorldIds.flatMap((w) => (byWorld.get(w) || []).filter((entry) => !targetPillar || entry.pillar === targetPillar));
}

/** A single campaign level; the shared workbench remains the only board implementation. */
export async function renderGameLevelView(main, levelId, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    main.replaceChildren(el('section', {
        class: 'cn-game cn-game-state cn-game-loading',
        role: 'region',
        'aria-label': tg('game.levelFallback', { id: levelId }),
    }, [skeleton('block')]));

    const signal = ctx?.signal;
    let problem;
    let map;
    let initialProfile = null;
    try {
        const results = await Promise.all([
            api(`/catalog/problems/${levelId}`, undefined, { signal }),
            api('/game/map', undefined, { signal }),
            clientState.session?.user ? api('/game/profile', undefined, { signal }).catch(() => null) : Promise.resolve(null),
        ]);
        [problem, map, initialProfile] = results;
    } catch (error) {
        if (!routeActive()) return { dispose() {} };
        throw error;
    }
    if (!routeActive()) return { dispose() {} };

    const localizedLevelTitle = () =>
        problem.title ? displayGameLevelTitle({ title: problem.title, levelId }, getLocale()) : tg('game.levelFallback', { id: levelId });
    document.title = `${localizedLevelTitle()} — CodeNavi`;
    const level = map.levels.find((entry) => entry.levelId === String(levelId)) || { levelId: String(levelId), stars: 0, hintTiers: [] };
    const isPattern = problem.mode === 'design_pattern';
    const isCode = !isPattern && CODE_MODES.has(problem.mode);
    const isSysDesign = !isPattern && !isCode;
    const codeKind = problem.mode === 'sql_query' ? 'sql' : 'algorithm';
    const kickerKey = () => isPattern ? 'game.pattern.eyebrow' : isCode ? `game.code.eyebrow.${codeKind}` : 'game.eyebrow';
    const currentPillar = level.pillar || (isPattern ? 'design_pattern' : isCode ? (codeKind === 'sql' ? 'sql' : 'algorithm') : 'system_design');
    const pillarLevels = orderedLevelsForPillar(map, currentPillar);
    const currentIdx = pillarLevels.findIndex((entry) => String(entry.levelId) === String(levelId));
    const prevLevel = currentIdx > 0 ? pillarLevels[currentIdx - 1] : null;
    const nextLevel = currentIdx >= 0 && currentIdx < pillarLevels.length - 1 ? pillarLevels[currentIdx + 1] : null;
    const nextLevelInfo = nextLevel ? { levelId: String(nextLevel.levelId), title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }), href: `${base}/game/level/${encodeURIComponent(nextLevel.levelId)}` } : null;

    const draftWarning = el('strong', { role: 'alert', hidden: true, text: tg('game.draftUnsaved') });
    const levelDrafts = createLevelDrafts({
        onUnsavedChange: (unsaved) => { draftWarning.hidden = !unsaved; },
        levelId,
        getRevisionId: () => problem.revisionId ?? level.revisionId,
        getSession: () => clientState.session,
        isSessionInvalid: () => Boolean(clientState.sessionInvalid),
    });
    const patternRuntimes = isPattern ? availableRuntimesForMode(problem, clientState.capabilities, 'design_pattern') : [];
    const codeRuntimes = isCode ? availableRuntimesForMode(problem, clientState.capabilities, problem.mode) : [];
    let runtime = isPattern ? (patternRuntimes[0] || '') : isCode ? (codeRuntimes[0] || '') : ((problem.runtimes && problem.runtimes[0]) || 'sysdesign_sim');

    let disposed = false;
    let profile = initialProfile;
    let statusKey = '';
    let statusParams = {};
    let statusRaw = '';
    let statusPending = false;
    let pendingFocusTarget = null;
    let layoutMode = null;
    let topbarObserver = null;
    let hintSheet = null;
    let resizeLayoutFallback = null;
    let unsubscribePhoneMedia = () => {};
    let unsubscribeDesktopMedia = () => {};

    const mediaOf = (q) => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(q) : null);
    const phoneMedia = mediaOf('(max-width: 740px)');
    const desktopMedia = mediaOf('(min-width: 1360px)');
    const isPhoneViewport = () => Boolean(phoneMedia && phoneMedia.matches);
    const isDesktopStudio = () => (desktopMedia ? desktopMedia.matches : (typeof window !== 'undefined' && window.innerWidth >= 1360));
    const hasMediaListeners = Boolean(phoneMedia && (typeof phoneMedia.addEventListener === 'function' || typeof phoneMedia.addListener === 'function'));
    const live = () => !disposed && routeActive();

    const status = el('p', { class: 'cn-game-status' });
    const statusLive = el('p', { class: 'cn-sr-only cn-game-status-live', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', { class: isPattern ? 'cn-game-result cn-game-pattern-result' : isCode ? 'cn-game-result cn-game-pattern-result cn-game-code-result' : 'cn-game-result' });
    const stars = el('span', { class: 'cn-game-stars', role: 'img', 'aria-label': tg('game.stars') });
    const kicker = el('p', { class: 'cn-game-level-kicker', text: tg(kickerKey()) });
    const title = el('h1', { class: 'cn-game-level-title', text: localizedLevelTitle() });
    const backLabel = el('span', { class: 'cn-game-back-label', text: tg('game.backToMap') });
    const back = el('a', { class: 'cn-game-back', href: `${base}/game`, 'aria-label': tg('game.backToMap') }, [el('span', { class: 'cn-game-back-icon', 'aria-hidden': 'true' }, [icon('chevronLeft', { size: 20 })]), backLabel]);
    const controlHint = el('p', { class: 'cn-game-control-hint', id: `cn-game-control-hint-${levelId}`, text: tg('game.runHint') });
    const note = el('p', { class: 'cn-game-note', text: tg(isPattern ? 'game.pattern.note' : isCode ? 'game.code.note' : 'game.note') });

    const setStatus = (key, params = {}, tone = '', { announce = true } = {}) => {
        statusKey = key; statusParams = params; statusRaw = ''; statusPending = !announce;
        if (!live()) return;
        status.textContent = key ? tg(key, params) : '';
        status.className = `cn-game-status${tone ? ` is-${tone}` : ''}`;
        if (announce) statusLive.textContent = status.textContent;
    };
    const setRawStatus = (message, tone = 'crash') => {
        statusKey = ''; statusParams = {}; statusRaw = String(message || ''); statusPending = false;
        if (!live()) return;
        status.textContent = statusRaw;
        status.className = `cn-game-status${tone ? ` is-${tone}` : ''}`;
        statusLive.textContent = statusRaw;
    };
    const gameError = (error) =>
        error?.code === 'GAME_DAILY_RUN_QUOTA' ? tg('game.quotaExhausted')
            : error?.code === 'EMAIL_VERIFICATION_REQUIRED' ? tg('game.emailRequired')
              : error?.code === 'RUN_TIMEOUT' ? tg('game.runTimeout')
                : (errorMessage(error) || tg('game.statusFailed'));
    const paintQuota = () => {
        if (!live()) return;
        if (profile?.signedIn) {
            const used = profile.runsUsed ?? 0;
            const limit = profile.runLimit ?? 100;
            quota.textContent = isSysDesign && isPhoneViewport() ? tg('game.quotaShort', { used, limit }) : tg(isSysDesign ? 'game.quotaPill' : 'game.quota', { used, limit });
            quota.setAttribute('title', tg('game.quota', { used, limit }));
        } else {
            const signedOut = tg('game.signedOutQuota');
            quota.textContent = signedOut;
            quota.setAttribute('title', signedOut);
        }
    };
    const currentEngineStars = () => (Number.isSafeInteger(level.engineStars) ? level.engineStars : (Number.isSafeInteger(level.stars) ? level.stars : 0));

    let hintPanel = null;
    let patternArena = null;
    let codeArena = null;
    let sysDesignArena = null;

    const paintStars = () => { if (!live()) return; const v = Number.isSafeInteger(level.stars) ? level.stars : 0; stars.textContent = starGlyphs(v); stars.setAttribute('aria-label', `${tg('game.stars')}: ${v}/3`); hintPanel?.setEngineStars(currentEngineStars()); };
    const activeRunBtn = () => patternArena?.runButton || codeArena?.runButton || sysDesignArena?.runButton || null;
    const activeSubmitBtn = () => patternArena?.submitButton || codeArena?.submitButton || sysDesignArena?.submitButton || null;

    function setControlsDisabled(disabled) {
        const unavailable = (isPattern && patternRuntimes.length === 0) || (isCode && codeRuntimes.length === 0);
        const runButton = activeRunBtn();
        const submitButton = activeSubmitBtn();
        if (disabled) {
            const active = typeof document !== 'undefined' ? document.activeElement : null;
            pendingFocusTarget = active && (active === runButton || active === submitButton) ? active : null;
        }
        for (const button of [runButton, submitButton]) {
            if (!button) continue;
            button.disabled = disabled || unavailable;
            if (disabled) button.setAttribute('aria-busy', 'true');
            else button.removeAttribute('aria-busy');
        }
        if (patternArena) { patternArena.runtimeSelect.disabled = disabled || unavailable; patternArena.editor.disabled = unavailable; }
        if (codeArena) { codeArena.runtimeSelect.disabled = disabled || unavailable; codeArena.editor.disabled = unavailable; }
        if (!disabled) {
            const target = pendingFocusTarget;
            pendingFocusTarget = null;
            if (target?.isConnected && !target.disabled) {
                const active = typeof document !== 'undefined' ? document.activeElement : null;
                if (!active || active === document.body || active === document.documentElement) target.focus({ preventScroll: true });
            }
        }
    }

    const levelSession = createGameLevelSession({
        levelId,
        getRevisionId: () => problem.revisionId,
        getRuntime: () => runtime,
        getSource: () => patternArena ? (patternRuntimes.length ? patternArena.editor.value : null) : codeArena ? (codeRuntimes.length ? codeArena.editor.value : null) : (sysDesignArena?.workbench?.getValue() ?? null),
        live,
        isPattern,
        isCode,
        onBeforeStart: () => {
            playGameSfx('run');
            if (isSysDesign) {
                if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
                sysDesignArena?.workbench?.closePhonePanel?.({ restoreFocus: false });
            }
        },
        setControlsDisabled,
        setStatus,
        setRawStatus,
        formatError: gameError,
        onCanceled: () => { resultHost.replaceChildren(); sysDesignArena?.verdictDock?.hide(); },
        onResult: async (purpose, record, { signal: reqSignal, isCurrent }) => {
            resultHost.replaceChildren();
            const fb = handleLevelOutcomeFeedback({ levelId, record, problem, rawTopology: isSysDesign ? sysDesignArena?.workbench?.getValue() : null, locale: getLocale(), onOpenChill: (tab) => loungeCtrl.open(tab) });
            if (isPattern) {
                if (!renderPatternVerdict(resultHost, record, problem, getLocale)) resultHost.append(el('p', { class: 'cn-game-pattern-empty', text: tg('game.pattern.noResult') }));
            } else if (isCode) {
                renderCodeResult(resultHost, record, problem, nextLevelInfo);
            } else {
                sysDesignArena.workbench.renderSimulationResult(resultHost, record, { nextLevel: nextLevelInfo, ...fb });
            }
            if (sysDesignArena?.verdictDock && resultHost.childNodes.length) {
                sysDesignArena.verdictDock.show();
                if (!isPhoneViewport()) hintPanel?.collapseAll?.();
            }
            if (purpose === 'submit' && record?.verdict === 'AC' && Number.isSafeInteger(record?.stars)) {
                const solutionCap = Array.isArray(level.hintTiers) && level.hintTiers.includes('solution');
                level.engineStars = record.stars;
                level.stars = solutionCap ? Math.min(record.stars, 1) : record.stars;
            } else if (purpose === 'submit' && record?.verdict === 'AC' && isCode) {
                try {
                    const nextMap = await api('/game/map', undefined, { signal: reqSignal });
                    const updated = Array.isArray(nextMap?.levels) ? nextMap.levels.find((entry) => String(entry.levelId) === String(levelId)) : null;
                    if (isCurrent() && Number.isSafeInteger(updated?.stars)) {
                        level.stars = updated.stars;
                        if (Number.isSafeInteger(updated.engineStars)) level.engineStars = updated.engineStars;
                    }
                } catch {}
            }
            if (!isCurrent()) return;
            paintStars();
            setStatus(
                isPattern ? (record?.verdict === 'AC' ? 'game.pattern.statusPassed' : 'game.pattern.statusFailed')
                    : isCode ? (record?.verdict === 'AC' ? 'game.code.statusPassed' : 'game.code.statusFailed')
                      : (record?.verdict === 'AC' ? 'game.statusHeld' : 'game.statusCrashed'),
                {},
                record?.verdict === 'AC' ? 'ok' : 'crash',
            );
        },
        onProfileRefresh: (nextProfile) => { profile = nextProfile; paintQuota(); },
    });
    const submit = (purpose) => levelSession.submit(purpose);

    hintPanel = createHintPanel({
        initialTiers: level.hintTiers,
        engineStars: currentEngineStars(),
        hints: buildHintContent(problem, getLocale()),
        onOpen: async (tier) => {
            const result = await guardedApi(main, '/game/hints', { levelId: Number(levelId), tier });
            if (!live()) return result;
            if (Array.isArray(result?.tiers)) level.hintTiers = result.tiers;
            if (Number.isSafeInteger(result?.stars)) level.stars = result.stars;
            else if (result?.capped) level.stars = Math.min(Number.isSafeInteger(level.stars) ? level.stars : 0, 1);
            paintStars();
            return result;
        },
        onError: (error) => setRawStatus(gameError(error)),
        onChange: () => syncHintsBadge(),
    });

    const prevNavLink = prevLevel ? el('a', { class: 'cn-game-nav-btn', href: `${base}/game/level/${encodeURIComponent(prevLevel.levelId)}`, 'aria-label': tg('game.nav.prevAria', { title: prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId }) }), title: prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId }), text: tg('game.nav.prev', { id: prevLevel.levelId }) }) : null;
    const nextNavLink = nextLevel ? el('a', { class: 'cn-game-nav-btn', href: `${base}/game/level/${encodeURIComponent(nextLevel.levelId)}`, 'aria-label': tg('game.nav.nextAria', { title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }) }), title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }), text: tg('game.nav.next', { id: nextLevel.levelId }) }) : null;
    const navProgressEl = currentIdx >= 0 && pillarLevels.length > 0 ? el('span', { class: 'cn-game-nav-progress', text: tg('game.nav.progress', { index: currentIdx + 1, total: pillarLevels.length }) }) : null;
    const levelNav = (prevNavLink || nextNavLink || navProgressEl) ? el('nav', { class: 'cn-game-level-nav', 'aria-label': tg('game.mapAria') }, [prevNavLink, navProgressEl, nextNavLink].filter(Boolean)) : null;

    const onGoalsKeydown = (event) => {
        if (!sysDesignArena || (typeof document !== 'undefined' && document.body?.classList?.contains('cn-modal-open'))) return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || (event.key !== 'k' && event.key !== 'K')) return;
        const target = event.target;
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''))) return;
        event.preventDefault();
        sysDesignArena.setBriefExpanded(!sysDesignArena.isBriefExpanded());
    };
    window.addEventListener('keydown', onGoalsKeydown);

    if (isPattern) {
        patternArena = createPatternArena({ levelId, problem, patternRuntimes, getRuntime: () => runtime, setRuntime: (r) => { runtime = r; }, patternDrafts: levelDrafts.patternDrafts, controlHint, resultHost, localizedProblemText, onSubmit: submit });
    } else if (isCode) {
        codeArena = createCodeArena({ levelId, problem, level, base, codeRuntimes, getRuntime: () => runtime, setRuntime: (r) => { runtime = r; }, codeDrafts: levelDrafts.codeDrafts, controlHint, resultHost, localizedProblemText, difficultyLabel, onSubmit: submit, onDraftRestored: () => setStatus('game.code.draftRestored', {}, 'running') });
    } else {
        sysDesignArena = createSysDesignArena({ levelId, problem, level, levelDrafts, controlHint, resultHost, localizedProblemText, difficultyLabel, isDesktopStudio, isPhoneViewport, getHintSheet: () => hintSheet, onSubmit: submit, onDraftRestored: () => setStatus('game.draftRestored', {}, 'running') });
        boardHost.append(sysDesignArena.workbench.root);
    }

    if (!isPattern) title.setAttribute('title', problem.title || tg('game.levelFallback', { id: levelId }));
    const titleRow = el('div', { class: 'cn-game-level-title-row' }, [back, el('div', { class: 'cn-game-level-name-wrap' }, [!isSysDesign ? kicker : null, title].filter(Boolean)), stars, isSysDesign ? levelNav : null].filter(Boolean));
    const tutorDrawer = createTutorDrawer({ problem, mode: 'learn' });
    const loungeCtrl = createGameLoungeControls({ compact: true, iconOnly: isSysDesign });
    const headRight = el('div', { class: 'cn-game-level-head-right' }, [!isSysDesign ? levelNav : null, loungeCtrl.root, tutorDrawer.triggerBtn, sysDesignArena?.controls || null].filter(Boolean));
    const header = el('header', { class: `cn-game-level-head${isSysDesign ? ' is-studio-hud' : ''}` }, [titleRow, sysDesignArena?.hudSlot || null, headRight].filter(Boolean));
    const subBar = el('div', { class: `cn-game-subbar${isSysDesign ? ' is-below-board' : ''}` }, [draftWarning, quota, status, statusLive, isSysDesign ? controlHint : null].filter(Boolean));
    const node = el('section', {
        class: `cn-game cn-game-level${isPattern ? ' cn-game-level-pattern' : isCode ? ' cn-game-level-code' : ' cn-game-level-studio'}`,
        role: 'region',
        'aria-label': problem.title || tg('game.levelFallback', { id: levelId }),
    }, [...(isPattern ? [header, subBar, patternArena.panel, hintPanel.root, note] : isCode ? [header, subBar, codeArena.panel, hintPanel.root, note] : [header, boardHost, subBar, sysDesignArena.phoneBar, hintPanel.root, note].filter(Boolean)), tutorDrawer.drawerEl]);

    function syncHintsBadge() {
        if (!sysDesignArena?.hintsBadge || !hintPanel) return;
        const count = typeof hintPanel.getOpenedTiers === 'function' ? hintPanel.getOpenedTiers().length : 0;
        sysDesignArena.hintsBadge.textContent = count > 0 ? String(count) : '';
        sysDesignArena.hintsButton.setAttribute('aria-label', count > 0 ? `${tg('game.hintsTitle')} (${count}/3)` : tg('game.hintsTitle'));
    }

    function openHintsSheet() {
        if (!sysDesignArena || !isPhoneViewport() || !hintSheet || hintSheet.isOpen()) return;
        sysDesignArena.workbench?.closePhonePanel?.({ restoreFocus: false });
        hintSheet.body.replaceChildren(hintPanel.root);
        sysDesignArena.hintsButton.setAttribute('aria-expanded', 'true');
        syncHintsBadge();
        hintSheet.open({ opener: sysDesignArena.hintsButton, focus: hintPanel.root.querySelector('.cn-game-hint:not([disabled])') });
    }

    function applyPhoneLayout(force = false) {
        if (!sysDesignArena) return;
        const phone = isPhoneViewport();
        const desktop = !phone && isDesktopStudio();
        const mode = phone ? 'phone' : desktop ? 'desktop' : 'tablet';
        if (!force && mode === layoutMode) return;
        layoutMode = mode;
        const { briefBarEl, briefBodyWrap, briefSection, briefSummaryStatusEl, briefToggleBtn, controls, hudSlot, phoneBar, setBriefExpanded, workbench } = sysDesignArena;
        if (phone) {
            setBriefExpanded(false);
            briefBarEl.insertBefore(briefSummaryStatusEl, briefToggleBtn);
            briefBarEl.insertBefore(hudSlot, briefToggleBtn);
            if (quota.parentElement !== briefBodyWrap) briefBodyWrap.insertBefore(quota, briefBodyWrap.firstChild);
            if (levelNav && levelNav.parentElement !== briefBodyWrap) briefBodyWrap.append(levelNav);
            if (loungeCtrl.root.parentElement !== briefBodyWrap) briefBodyWrap.append(loungeCtrl.root);
            if (controls.parentElement !== phoneBar) phoneBar.append(controls);
        } else {
            if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
            workbench?.closePhonePanel?.({ restoreFocus: false });
            header.insertBefore(hudSlot, headRight);
            if (desktop) { if (quota.parentElement !== hudSlot) hudSlot.append(quota); }
            else if (quota.parentElement !== subBar) subBar.insertBefore(quota, status);
            briefSection.insertBefore(briefSummaryStatusEl, briefBodyWrap);
            if (loungeCtrl.root.parentElement !== headRight) headRight.insertBefore(loungeCtrl.root, tutorDrawer.triggerBtn);
            if (controls.parentElement !== headRight) headRight.append(controls);
            if (levelNav) {
                if (desktop && (levelNav.parentElement !== headRight || levelNav.nextSibling !== controls)) headRight.insertBefore(levelNav, controls);
                else if (!desktop && levelNav.parentElement !== titleRow) titleRow.append(levelNav);
            }
            setBriefExpanded(desktop);
        }
        syncHintsBadge();
        paintQuota();
    }

    const syncTopOffset = () => {
        if (!sysDesignArena || !node) return;
        const topbar = document.querySelector('.cn-topbar');
        node.style.setProperty('--cn-game-top-offset', `${topbar ? Math.ceil(topbar.getBoundingClientRect().height) : 147}px`);
    };

    if (sysDesignArena) {
        sysDesignArena.setOnOpenHints(openHintsSheet);
        hintSheet = createPhoneSheet({
            id: 'cn-game-phone-hints',
            title: tg('game.hintsTitle'),
            closeLabel: tg('game.phone.closePanel'),
            onClose: () => {
                if (hintPanel.root.parentElement === hintSheet.body) hintSheet.body.replaceChildren();
                if (hintPanel.root.parentElement !== node) node.insertBefore(hintPanel.root, note);
                sysDesignArena.hintsButton.setAttribute('aria-expanded', 'false');
                syncHintsBadge();
            },
        });
        node.append(hintSheet.root);
        if (sysDesignArena.workbench?.phoneSheets) node.append(sysDesignArena.workbench.phoneSheets);
    }

    patternArena?.paint();
    codeArena?.paint();
    paintQuota();
    paintStars();
    if (sysDesignArena) {
        applyPhoneLayout(true);
        syncTopOffset();
        const topbar = document.querySelector('.cn-topbar');
        if (topbar && typeof ResizeObserver === 'function') {
            let pendingRaf = 0;
            let lastHeight = -1;
            topbarObserver = new ResizeObserver((entries) => {
                const h = entries[0]?.borderBoxSize?.[0]?.blockSize ?? topbar.getBoundingClientRect().height;
                if (h === lastHeight || pendingRaf) return;
                lastHeight = h;
                pendingRaf = requestAnimationFrame(() => { pendingRaf = 0; syncTopOffset(); });
            });
            topbarObserver.observe(topbar, { box: 'border-box' });
        }
        window.addEventListener('resize', syncTopOffset);
        unsubscribePhoneMedia = subscribeMedia('(max-width: 740px)', () => applyPhoneLayout());
        unsubscribeDesktopMedia = subscribeMedia('(min-width: 1360px)', () => applyPhoneLayout());
        if (!hasMediaListeners) { resizeLayoutFallback = () => applyPhoneLayout(); window.addEventListener('resize', resizeLayoutFallback); }
        syncHintsBadge();
    }
    if (live()) main.replaceChildren(node);

    return {
        refresh() {
            if (!live()) return;
            if (sysDesignArena) {
                if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
                sysDesignArena.workbench?.closePhonePanel?.({ restoreFocus: false });
            }
            const localizedTitle = localizedLevelTitle();
            document.title = `${localizedTitle} — CodeNavi`;
            title.textContent = localizedTitle;
            if (sysDesignArena) {
                title.setAttribute('title', localizedTitle);
                sysDesignArena.runButton.textContent = tg('game.run');
                sysDesignArena.runButton.setAttribute('title', tg('game.runTitle'));
                sysDesignArena.submitButton.textContent = tg('game.submit');
                sysDesignArena.submitButton.setAttribute('title', tg('game.submitTitle'));
                controlHint.textContent = tg('game.runHint');
                sysDesignArena.verdictDock.refresh();
                sysDesignArena.addButton.setAttribute('aria-label', tg('game.phone.add'));
                sysDesignArena.addButton.setAttribute('title', tg('game.phone.add'));
                sysDesignArena.hintsButton.setAttribute('aria-label', tg('game.hintsTitle'));
                sysDesignArena.hintsButton.setAttribute('title', tg('game.hintsTitle'));
                hintSheet?.setTitle(tg('game.hintsTitle'));
                hintSheet?.setCloseLabel(tg('game.phone.closePanel'));
                sysDesignArena.paintBrief();
            }
            kicker.textContent = tg(kickerKey());
            backLabel.textContent = tg('game.backToMap');
            draftWarning.textContent = tg('game.draftUnsaved');
            back.setAttribute('aria-label', tg('game.backToMap'));
            note.textContent = tg(isPattern ? 'game.pattern.note' : isCode ? 'game.code.note' : 'game.note');
            paintQuota();
            paintStars();
            hintPanel.setHints(buildHintContent(problem, getLocale()));
            if (prevNavLink && prevLevel) { prevNavLink.textContent = tg('game.nav.prev', { id: prevLevel.levelId }); prevNavLink.setAttribute('aria-label', tg('game.nav.prevAria', { title: prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId }) })); }
            if (nextNavLink && nextLevel) { nextNavLink.textContent = tg('game.nav.next', { id: nextLevel.levelId }); nextNavLink.setAttribute('aria-label', tg('game.nav.nextAria', { title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }) })); }
            if (navProgressEl && currentIdx >= 0 && pillarLevels.length > 0) navProgressEl.textContent = tg('game.nav.progress', { index: currentIdx + 1, total: pillarLevels.length });
            if (levelNav) levelNav.setAttribute('aria-label', tg('game.mapAria'));
            patternArena?.paint();
            codeArena?.paint();
            const nextStatusText = statusKey ? tg(statusKey, statusParams) : statusRaw;
            status.textContent = nextStatusText;
            if (!statusPending && nextStatusText && nextStatusText !== statusLive.textContent) statusLive.textContent = nextStatusText;
            sysDesignArena?.workbench?.refresh?.();
            loungeCtrl.refresh();
            tutorDrawer.refresh();
            syncHintsBadge();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            window.removeEventListener('keydown', onGoalsKeydown);
            window.removeEventListener('resize', syncTopOffset);
            unsubscribePhoneMedia();
            unsubscribeDesktopMedia();
            if (resizeLayoutFallback) { window.removeEventListener('resize', resizeLayoutFallback); resizeLayoutFallback = null; }
            topbarObserver?.disconnect(); topbarObserver = null;
            pendingFocusTarget = null;
            levelSession.dispose();
            hintSheet?.dispose();
            hintPanel.dispose();
            loungeCtrl.dispose();
            tutorDrawer.dispose();
            patternArena?.dispose();
            codeArena?.dispose();
            sysDesignArena?.workbench?.dispose?.();
        },
    };
}
