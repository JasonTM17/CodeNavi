/**
 * Game level System Design arena setup (controls, collapsible goal brief,
 * verdict dock, phone bar, workbench mount, and topbar offset helper).
 * Split from ./level-view.mjs (P11 / OVL-07).
 */
import { el, markdown } from '../../core/ui/dom.mjs';
import { getLocale } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { validateLocalTopology } from '../../domain/sysdesign/topology.mjs';
import { gameGlyphSvg } from './world-diagrams.mjs';
import { createVerdictDock } from './verdict-dock.mjs';
import { playGameSfx } from './game-juice.mjs';

export function createSysDesignArena({
    levelId,
    problem,
    level,
    levelDrafts,
    controlHint,
    resultHost,
    localizedProblemText,
    difficultyLabel,
    isDesktopStudio,
    isPhoneViewport,
    getHintSheet,
    onSubmit,
    onDraftRestored,
}) {
    const runButton = el('button', {
        type: 'button',
        class: 'cn-button primary',
        'data-action': 'game-run',
        'aria-describedby': controlHint.id,
        title: tg('game.runTitle'),
        text: tg('game.run'),
        onclick: () => onSubmit('run'),
    });
    const submitButton = el('button', {
        type: 'button',
        class: 'cn-button',
        'data-action': 'game-submit',
        'aria-describedby': controlHint.id,
        title: tg('game.submitTitle'),
        text: tg('game.submit'),
        onclick: () => onSubmit('submit'),
    });
    const controls = el('div', { class: 'cn-game-controls' }, [runButton, submitButton]);

    let briefExpanded = typeof window === 'undefined' || isDesktopStudio();
    const briefTitleEl = el('span', { class: 'cn-game-brief-title', text: tg('game.brief.title') });
    const briefDiffEl = el('span', { class: 'cn-game-brief-diff' });
    const briefSummaryStatusEl = el('div', { class: 'cn-game-brief-summary-status' });
    const briefTopicsEl = el('div', { class: 'cn-game-brief-topics' });
    const briefBodyEl = el('div', { class: 'cn-game-brief-body' });
    const briefExtraSlot = el('div', { class: 'cn-game-brief-extra' });
    const hudSlot = el('div', { class: 'cn-game-hud-telemetry' });
    const briefToggleBtn = el('button', {
        type: 'button',
        class: 'cn-game-brief-toggle',
        'aria-label': tg('game.brief.toggleAria'),
        'aria-expanded': String(briefExpanded),
        onclick: () => setBriefExpanded(!briefExpanded),
    }, [
        el('kbd', { class: 'cn-game-kbd', text: 'K', 'aria-hidden': 'true' }),
        el('span', { class: 'cn-game-brief-chevron', 'aria-hidden': 'true' }, [gameGlyphSvg('chevronDown', 15)]),
    ]);
    const briefBodyWrap = el('div', { class: 'cn-game-brief-body-wrap', hidden: !briefExpanded }, [
        briefBodyEl,
        briefExtraSlot,
        briefTopicsEl,
    ]);
    const briefBarEl = el('div', {
        class: 'cn-game-brief-bar',
        onclick: (ev) => {
            if (ev.target?.closest?.('.cn-game-brief-toggle, .cn-game-hud-telemetry, .cn-game-brief-summary-status')) return;
            setBriefExpanded(!briefExpanded);
        },
    }, [
        el('span', { class: 'cn-game-goals-icon', 'aria-hidden': 'true' }, [gameGlyphSvg('target', 18)]),
        briefTitleEl,
        briefDiffEl,
        briefToggleBtn,
    ]);
    const briefSection = el('section', {
        class: `cn-game-brief cn-game-goals${briefExpanded ? '' : ' is-collapsed'}`,
        'aria-label': tg('game.brief.title'),
    }, [briefBarEl, briefSummaryStatusEl, briefBodyWrap]);

    function setBriefExpanded(next) {
        briefExpanded = Boolean(next);
        briefBodyWrap.hidden = !briefExpanded;
        briefSection.classList.toggle('is-collapsed', !briefExpanded);
        briefToggleBtn.setAttribute('aria-expanded', String(briefExpanded));
    }

    function paintBrief() {
        const loc = getLocale();
        const rawStatement = localizedProblemText(problem.statement, loc);
        const rawBrief = typeof problem.systemDesign?.scenarioBrief === 'string'
            ? problem.systemDesign.scenarioBrief.trim()
            : localizedProblemText(problem.systemDesign?.scenarioBrief, loc);
        briefTitleEl.textContent = tg('game.brief.title');
        briefToggleBtn.setAttribute('aria-label', tg('game.brief.toggleAria'));
        const diff = problem.difficulty || level.difficulty || '';
        briefDiffEl.textContent = difficultyLabel(diff);
        briefDiffEl.className = `cn-game-brief-diff${diff ? ` is-${diff}` : ''}`;
        briefDiffEl.hidden = !diff;
        const topics = (Array.isArray(level.topics) && level.topics.length ? level.topics : (problem.tags || [])).slice(0, 4);
        briefTopicsEl.replaceChildren(...topics.map((topic) => el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic, loc) })));
        briefTopicsEl.hidden = topics.length === 0;
        briefBodyEl.replaceChildren(markdown(rawStatement || rawBrief || tg('game.hint.noStatement')));
    }
    paintBrief();

    let initialTopology = null;
    let restoredDraft = false;
    try {
        const savedDraft = levelDrafts.readSysDesign();
        if (savedDraft) {
            const parsed = JSON.parse(savedDraft);
            if (validateLocalTopology(parsed, problem.systemDesign?.allowedComponents).valid) {
                initialTopology = parsed;
                restoredDraft = true;
            }
        }
    } catch {}

    const verdictDock = createVerdictDock(resultHost);
    const addButton = el('button', {
        type: 'button',
        class: 'cn-phone-bar-btn cn-phone-bar-add',
        'data-action': 'game-open-palette',
        'aria-label': tg('game.phone.add'),
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        'aria-controls': 'cn-sd-phone-palette',
        title: tg('game.phone.add'),
        onclick: () => {
            if (!isPhoneViewport()) return;
            const hintSheet = getHintSheet();
            if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
            workbench?.openPhonePanel?.('palette', { opener: addButton });
        },
    }, [el('span', { class: 'cn-phone-bar-icon', 'aria-hidden': 'true', text: '+' })]);

    let onOpenHints = () => {};
    const hintsBadge = el('span', { class: 'cn-phone-hints-badge', 'aria-hidden': 'true' });
    const hintsButton = el('button', {
        type: 'button',
        class: 'cn-phone-bar-btn cn-phone-bar-hints',
        'data-action': 'game-open-hints',
        'aria-label': tg('game.hintsTitle'),
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        'aria-controls': 'cn-game-phone-hints',
        title: tg('game.hintsTitle'),
        onclick: () => onOpenHints(),
    }, [el('span', { class: 'cn-phone-bar-icon', 'aria-hidden': 'true' }, [gameGlyphSvg('bulb', 20)]), hintsBadge]);
    const phoneBar = el('div', { class: 'cn-game-phone-bar' }, [addButton, hintsButton]);

    const workbench = createSysDesignWorkbench({
        problem,
        getLocale,
        layoutMode: 'game',
        hudSlot,
        leftRailTopSlot: briefSection,
        briefSlot: null,
        briefSummaryStatusSlot: briefSummaryStatusEl,
        briefExtraSlot,
        resultSlot: verdictDock.root,
        initialTopology,
        onChange: (json) => levelDrafts.writeSysDesign(json),
        onResetStarter: () => levelDrafts.removeSysDesign(),
        onRun: () => onSubmit('run'),
        onSubmit: () => onSubmit('submit'),
        onSfx: playGameSfx,
        onPhonePanelChange: (panel) => addButton.setAttribute('aria-expanded', String(panel === 'palette')),
        storageKey: `game:${levelId}`,
    });

    if (restoredDraft) onDraftRestored();

    return {
        workbench,
        controls,
        runButton,
        submitButton,
        briefSection,
        briefBarEl,
        briefBodyWrap,
        briefToggleBtn,
        briefSummaryStatusEl,
        hudSlot,
        verdictDock,
        addButton,
        hintsButton,
        hintsBadge,
        phoneBar,
        isBriefExpanded: () => briefExpanded,
        setBriefExpanded,
        paintBrief,
        setOnOpenHints: (fn) => { onOpenHints = fn; },
    };
}
