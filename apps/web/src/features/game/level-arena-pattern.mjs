/**
 * Game level Design Pattern arena panel (blueprint, runtime select, editor gutter, controls).
 * Split from ./level-view.mjs (P11 / OVL-07).
 */
import { el, markdown } from '../../core/ui/dom.mjs';
import { getLocale, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { createPatternBlueprint } from '../../components/pattern-studio.mjs';
import { attachCodeEditorGutter, commentPrefixForRuntime } from '../../components/code-editor-gutter.mjs';

export function createPatternArena({
    levelId,
    problem,
    patternRuntimes,
    getRuntime,
    setRuntime,
    patternDrafts,
    controlHint,
    resultHost,
    localizedProblemText,
    onSubmit,
}) {
    const dp = problem.designPattern && typeof problem.designPattern === 'object' ? problem.designPattern : {};
    const starterFor = (selectedRuntime) => String(problem.starterCode?.[selectedRuntime] ?? '');
    const patternMeta = el('div', { class: 'cn-game-pattern-meta' });
    const patternTitle = el('h2', { class: 'cn-game-pattern-title', id: `cn-game-pattern-title-${levelId}`, text: tg('game.pattern.heading') });
    const patternExplainer = el('p', { class: 'cn-game-pattern-explainer', text: tg('game.pattern.explainer') });
    const statementHeading = el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.pattern.statement') });
    const statementBody = el('div', { class: 'cn-game-pattern-statement' });
    const editorialNote = el('p', { class: 'cn-game-pattern-editorial-note', text: tg('game.pattern.editorialHintNote') });

    const blueprintSummary = el('span', { text: tg('game.pattern.blueprint') });
    const blueprintBody = el('div', { class: 'cn-game-pattern-blueprint-body' });
    const blueprintDetails = el('details', { class: 'cn-game-pattern-blueprint', open: true }, [
        el('summary', { class: 'cn-game-pattern-blueprint-summary' }, [blueprintSummary]),
        blueprintBody,
    ]);
    let blueprint = null;
    if (problem.designPattern) {
        blueprint = createPatternBlueprint(problem, getLocale);
        blueprintBody.append(blueprint);
    }

    const statementSection = el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody, editorialNote]);
    const blueprintSection = blueprint ? el('div', { class: 'cn-game-pattern-section' }, [blueprintDetails]) : null;
    let activeBriefTab = 'all';
    const tabBriefBtn = el('button', {
        type: 'button',
        class: 'cn-game-pattern-tab',
        role: 'tab',
        'aria-selected': 'true',
        onclick: () => setBriefTab('all'),
    });
    const tabUmlBtn = el('button', {
        type: 'button',
        class: 'cn-game-pattern-tab',
        role: 'tab',
        'aria-selected': 'false',
        onclick: () => setBriefTab('uml'),
    });
    function setBriefTab(tab) {
        activeBriefTab = tab;
        const umlOnly = tab === 'uml' && Boolean(blueprintSection);
        tabBriefBtn.setAttribute('aria-selected', String(!umlOnly));
        tabUmlBtn.setAttribute('aria-selected', String(umlOnly));
        statementSection.hidden = umlOnly;
        if (blueprintSection) {
            blueprintSection.hidden = !umlOnly;
            if (umlOnly) blueprintDetails.open = true;
        }
    }
    if (blueprintSection) blueprintSection.hidden = true;
    const briefTabs = blueprintSection
        ? el('div', { class: 'cn-game-pattern-tabs', role: 'tablist' }, [tabBriefBtn, tabUmlBtn])
        : null;

    const runtimeText = el('span', { class: 'cn-game-pattern-runtime-label', text: tg('game.pattern.language') });
    const patternRuntimeSelect = el('select', {
        class: 'cn-select cn-game-pattern-runtime',
        id: `cn-game-pattern-runtime-${levelId}`,
        'data-action': 'game-pattern-runtime',
        'aria-label': tg('game.pattern.language'),
        disabled: patternRuntimes.length === 0,
        onchange: () => {
            const next = patternRuntimeSelect.value;
            if (!patternRuntimes.includes(next)) return;
            patternDrafts.set(getRuntime(), patternEditor.value);
            setRuntime(next);
            patternEditor.value = patternDrafts.get(next) ?? starterFor(next);
            patternEditorGutter?.sync();
        },
    }, patternRuntimes.length
        ? patternRuntimes.map((id) => el('option', { value: id, text: RUNTIME_LABELS[id] || id, selected: id === getRuntime() }))
        : [el('option', { value: '', text: tg('game.pattern.noRuntimeOption'), selected: true })]);

    const patternEditor = el('textarea', {
        class: 'cn-game-pattern-editor',
        spellcheck: false,
        wrap: 'off',
        'aria-label': tg('game.pattern.solutionSource'),
        disabled: patternRuntimes.length === 0,
    });
    if (patternRuntimes.length) {
        const cur = patternRuntimes.includes(getRuntime()) ? getRuntime() : patternRuntimes[0];
        setRuntime(cur);
        patternRuntimeSelect.value = cur;
        patternEditor.value = patternDrafts.get(cur) ?? starterFor(cur);
    }
    patternEditor.addEventListener('input', () => {
        if (patternRuntimes.length) patternDrafts.set(getRuntime(), patternEditor.value);
    });
    patternEditor.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        onSubmit(event.shiftKey ? 'submit' : 'run');
    });
    const patternEditorGutter = attachCodeEditorGutter({
        textarea: patternEditor,
        runtimeId: () => getRuntime(),
        commentPrefix: () => commentPrefixForRuntime(getRuntime()),
        onInput: () => { if (patternRuntimes.length) patternDrafts.set(getRuntime(), patternEditor.value); },
        runtimeLabel: () => (getRuntime() ? RUNTIME_LABELS[getRuntime()] || getRuntime() : ''),
    });

    const unavailable = el('p', { class: 'cn-game-pattern-unavailable', role: 'note', hidden: patternRuntimes.length > 0, text: tg('game.pattern.noRuntime') });
    const runButton = el('button', { type: 'button', class: 'cn-button', 'data-action': 'game-run', 'aria-describedby': controlHint.id, text: tg('game.pattern.run'), onclick: () => onSubmit('run') });
    const submitButton = el('button', { type: 'button', class: 'cn-button primary', 'data-action': 'game-submit', 'aria-describedby': controlHint.id, text: tg('game.pattern.submit'), onclick: () => onSubmit('submit') });
    if (patternRuntimes.length === 0) { runButton.disabled = true; submitButton.disabled = true; }

    const panel = el('section', { class: 'cn-game-pattern-panel', 'aria-labelledby': patternTitle.id }, [
        el('div', { class: 'cn-game-arena-brief' }, [
            patternMeta,
            patternTitle,
            patternExplainer,
            briefTabs,
            statementSection,
            blueprintSection,
        ].filter(Boolean)),
        el('div', { class: 'cn-game-arena-studio cn-game-pattern-studio' }, [
            unavailable,
            el('div', { class: 'cn-game-pattern-toolbar' }, [
                el('label', { class: 'cn-game-pattern-runtime-field', htmlFor: patternRuntimeSelect.id }, [runtimeText, patternRuntimeSelect]),
                el('div', { class: 'cn-game-pattern-actions' }, [runButton, submitButton]),
                controlHint,
            ]),
            el('div', { class: 'cn-game-pattern-editor-wrap' }, [patternEditorGutter.surface, patternEditorGutter.statusBar]),
            resultHost,
        ]),
    ]);

    const paint = () => {
        const patternName = dp.patternName || problem.patternFamily || '';
        const family = dp.patternFamily || problem.patternFamily || '';
        patternMeta.replaceChildren(...[
            patternName ? el('span', { class: 'cn-game-badge', text: String(patternName) }) : null,
            family ? el('span', { class: 'cn-game-badge muted', text: gameTopicLabel(family, getLocale()) }) : null,
        ].filter(Boolean));
        patternTitle.textContent = patternName ? String(patternName) : tg('game.pattern.heading');
        patternExplainer.textContent = tg('game.pattern.explainer');
        statementHeading.textContent = tg('game.pattern.statement');
        editorialNote.textContent = tg('game.pattern.editorialHintNote');
        blueprintSummary.textContent = tg('game.pattern.blueprint');
        tabBriefBtn.textContent = getLocale() === 'en' ? 'Problem & Brief' : 'Đề bài & Yêu cầu';
        tabUmlBtn.textContent = getLocale() === 'en' ? 'UML & Call-Flow' : 'Sơ đồ UML & Call-Flow';
        runtimeText.textContent = tg('game.pattern.language');
        patternRuntimeSelect.setAttribute('aria-label', tg('game.pattern.language'));
        patternEditor.setAttribute('aria-label', tg('game.pattern.solutionSource'));
        unavailable.textContent = tg('game.pattern.noRuntime');
        runButton.textContent = tg('game.pattern.run');
        submitButton.textContent = tg('game.pattern.submit');
        controlHint.textContent = tg('game.runHint');
        statementBody.replaceChildren(markdown(localizedProblemText(problem.statement, getLocale()) || tg('game.hint.noStatement')));
        blueprint?.refresh?.();
    };

    return {
        panel,
        runButton,
        submitButton,
        runtimeSelect: patternRuntimeSelect,
        editor: patternEditor,
        paint,
        dispose: () => {
            patternEditorGutter?.dispose();
            blueprint?.dispose?.();
            blueprint = null;
        },
    };
}
