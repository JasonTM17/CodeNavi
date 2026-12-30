/**
 * Game level Algorithm / SQL code arena panel (schema/samples, runtime persistence, editor gutter).
 * Split from ./level-view.mjs (P11 / OVL-07).
 */
import { el, markdown } from '../../core/ui/dom.mjs';
import { readStorageValue, writeStorageValue } from '../../core/state/draft-store.mjs';
import { getLocale, MODE_LABELS, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { attachCodeEditorGutter, commentPrefixForRuntime } from '../../components/code-editor-gutter.mjs';
import { buildSqlSchemaSection, buildSqlSamplesSection, localizedSqlConstraints } from './sql-preview.mjs';

export function createCodeArena({
    levelId,
    problem,
    level,
    base,
    codeRuntimes,
    getRuntime,
    setRuntime,
    levelDrafts,
    codeDrafts,
    controlHint,
    resultHost,
    localizedProblemText,
    difficultyLabel,
    onSubmit,
    onDraftRestored,
}) {
    const codeHeadingId = `cn-game-code-title-${levelId}`;
    const runtimeStorageKey = `codenavi:game:code:runtime:${levelId}`;
    if (codeRuntimes.length) {
        const preferred = readStorageValue(runtimeStorageKey);
        if (codeRuntimes.includes(preferred)) setRuntime(preferred);
    }

    const codeMeta = el('div', { class: 'cn-game-pattern-meta cn-game-code-meta' });
    const codeHeading = el('h2', { class: 'cn-game-pattern-title cn-game-code-title', id: codeHeadingId });
    const workspaceLink = el('a', { class: 'cn-back cn-game-code-workspace-link', href: `${base}/problems/${encodeURIComponent(levelId)}` });
    const statementHeading = el('h3', { class: 'cn-game-pattern-section-title' });
    const statementBody = el('div', { class: 'cn-game-pattern-statement cn-game-code-statement' });
    const codeExtrasHost = el('div', { class: 'cn-game-code-extras' });
    const runtimeLabelEl = el('span', { class: 'cn-game-pattern-runtime-label' });

    const paintCodeExtras = () => {
        const locale = getLocale();
        const isSql = problem.mode === 'sql_query';
        const sections = [];
        if (isSql) {
            const schemaSection = buildSqlSchemaSection(problem, getRuntime());
            if (schemaSection) sections.push(schemaSection);
            const samplesSection = buildSqlSamplesSection(problem, getRuntime());
            if (samplesSection) sections.push(samplesSection);
        } else {
            const algoSamples = Array.isArray(problem.samples) ? problem.samples : [];
            if (algoSamples.length) {
                const cards = algoSamples.slice(0, 3).map((sample, idx) => {
                    const inputText = typeof sample?.input === 'string' ? sample.input : JSON.stringify(sample?.input ?? '', null, 2);
                    const expectedText = typeof sample?.expected === 'string' ? sample.expected : JSON.stringify(sample?.expected ?? '', null, 2);
                    return el('div', { class: 'cn-game-sql-sample-card' }, [
                        algoSamples.length > 1 ? el('p', { class: 'cn-game-sql-sample-title', text: `${tg('game.code.sample')} ${idx + 1}` }) : null,
                        el('div', { class: 'cn-game-sql-group' }, [el('h4', { class: 'cn-game-sql-subhead', text: tg('game.code.sampleInput') }), el('pre', { class: 'cn-sql-schema cn-game-sql-ddl-pre' }, [el('code', { text: inputText })])]),
                        el('div', { class: 'cn-game-sql-group' }, [el('h4', { class: 'cn-game-sql-subhead', text: tg('game.code.sampleExpected') }), el('pre', { class: 'cn-sql-schema cn-game-sql-ddl-pre' }, [el('code', { text: expectedText })])]),
                        sample?.explanation ? el('p', { class: 'cn-game-sql-explanation', text: String(sample.explanation) }) : null,
                    ].filter(Boolean));
                });
                sections.push(el('div', { class: 'cn-game-pattern-section cn-game-sql-section' }, [el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.code.sample') }), ...cards]));
            }
        }
        const constraintText = isSql ? localizedSqlConstraints(problem.constraints, locale) : String(problem.constraints || '').trim();
        if (constraintText) {
            sections.push(el('div', { class: 'cn-game-pattern-section cn-game-code-constraints' }, [el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.code.constraints') }), el('p', { class: 'cn-game-code-constraints-text', text: constraintText })]));
        }
        codeExtrasHost.replaceChildren(...sections);
        codeExtrasHost.hidden = sections.length === 0;
    };

    const starterForRuntime = (runtimeId) => String(problem.starterCode?.[runtimeId] ?? '');
    const restoreCodeDraft = (runtimeId) => {
        const saved = levelDrafts.readCode(runtimeId);
        return saved !== null && saved !== '' ? saved : starterForRuntime(runtimeId);
    };
    const persistCodeDraft = () => {
        if (!codeEditor || !codeRuntimes.includes(getRuntime())) return;
        levelDrafts.writeCode(getRuntime(), codeEditor.value);
    };

    const codeRuntimeSelect = el('select', {
        class: 'cn-select cn-game-pattern-runtime cn-game-code-runtime',
        id: `cn-game-code-runtime-${levelId}`,
        'data-action': 'game-code-runtime',
        disabled: codeRuntimes.length === 0,
        onchange: () => {
            const next = codeRuntimeSelect.value;
            if (!codeRuntimes.includes(next)) return;
            codeDrafts.set(getRuntime(), codeEditor.value);
            persistCodeDraft();
            setRuntime(next);
            writeStorageValue(runtimeStorageKey, next);
            codeEditor.value = codeDrafts.has(next) ? codeDrafts.get(next) : restoreCodeDraft(next);
            codeDrafts.set(next, codeEditor.value);
            codeEditorGutter?.sync();
            if (problem.mode === 'sql_query') paintCodeExtras();
        },
    }, codeRuntimes.length
        ? codeRuntimes.map((runtimeId) => el('option', { value: runtimeId, text: RUNTIME_LABELS[runtimeId] || runtimeId, selected: runtimeId === getRuntime() }))
        : [el('option', { value: '', text: tg('game.code.noRuntimeOption'), selected: true })]);

    const codeEditor = el('textarea', { class: 'cn-game-pattern-editor cn-game-code-editor', spellcheck: false, wrap: 'off', disabled: codeRuntimes.length === 0 });
    let restoredCodeDraft = false;
    if (codeRuntimes.length) {
        const cur = codeRuntimes.includes(getRuntime()) ? getRuntime() : codeRuntimes[0];
        setRuntime(cur);
        codeRuntimeSelect.value = cur;
        for (const runtimeId of codeRuntimes) {
            const saved = levelDrafts.readCode(runtimeId);
            const value = saved !== null && saved !== '' ? saved : starterForRuntime(runtimeId);
            codeDrafts.set(runtimeId, value);
            if (saved !== null && saved !== '' && saved !== starterForRuntime(runtimeId)) restoredCodeDraft = true;
        }
        codeEditor.value = codeDrafts.get(cur) || '';
    }
    codeEditor.addEventListener('input', () => {
        if (!codeRuntimes.length) return;
        codeDrafts.set(getRuntime(), codeEditor.value);
        persistCodeDraft();
    });
    codeEditor.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        onSubmit(event.shiftKey ? 'submit' : 'run');
    });
    const codeEditorGutter = attachCodeEditorGutter({
        textarea: codeEditor,
        runtimeId: () => getRuntime(),
        commentPrefix: () => commentPrefixForRuntime(getRuntime()),
        onInput: () => { if (codeRuntimes.length) { codeDrafts.set(getRuntime(), codeEditor.value); persistCodeDraft(); } },
        runtimeLabel: () => (getRuntime() ? RUNTIME_LABELS[getRuntime()] || getRuntime() : ''),
    });

    const codeUnavailable = el('p', { class: 'cn-game-pattern-unavailable cn-game-code-unavailable', role: 'note', hidden: codeRuntimes.length > 0 });
    const runButton = el('button', { type: 'button', class: 'cn-button', 'data-action': 'game-run', 'aria-describedby': controlHint.id, onclick: () => onSubmit('run') });
    const submitButton = el('button', { type: 'button', class: 'cn-button primary', 'data-action': 'game-submit', 'aria-describedby': controlHint.id, onclick: () => onSubmit('submit') });
    if (codeRuntimes.length === 0) { runButton.disabled = true; submitButton.disabled = true; }

    const panel = el('section', { class: 'cn-game-pattern-panel cn-game-code-panel', 'aria-labelledby': codeHeadingId }, [
        el('div', { class: 'cn-game-arena-brief' }, [
            codeMeta,
            el('div', { class: 'cn-game-code-head-row' }, [codeHeading, workspaceLink]),
            el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody]),
            codeExtrasHost,
        ]),
        el('div', { class: 'cn-game-arena-studio cn-game-pattern-studio cn-game-code-studio' }, [
            codeUnavailable,
            el('div', { class: 'cn-game-pattern-toolbar cn-game-code-toolbar' }, [
                el('label', { class: 'cn-game-pattern-runtime-field', htmlFor: codeRuntimeSelect.id }, [runtimeLabelEl, codeRuntimeSelect]),
                el('div', { class: 'cn-game-pattern-actions' }, [runButton, submitButton]),
                controlHint,
            ]),
            el('div', { class: 'cn-game-pattern-editor-wrap cn-game-code-editor-wrap' }, [codeEditorGutter.surface, codeEditorGutter.statusBar]),
            resultHost,
        ]),
    ]);
    if (restoredCodeDraft) onDraftRestored();

    const paint = () => {
        const locale = getLocale();
        const isSql = problem.mode === 'sql_query';
        const difficulty = problem.difficulty || level.difficulty || '';
        const topics = (Array.isArray(level.topics) && level.topics.length ? level.topics : (problem.tags || []))
            .slice(0, 3)
            .map((topic) => el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic, locale) }));
        codeMeta.replaceChildren(...[el('span', { class: 'cn-game-badge', text: MODE_LABELS[problem.mode] || problem.mode }), difficulty ? el('span', { class: 'cn-game-badge muted', text: difficultyLabel(difficulty) }) : null, ...topics].filter(Boolean));
        codeHeading.textContent = tg(isSql ? 'game.code.heading.sql' : 'game.code.heading.algorithm');
        statementHeading.textContent = tg('game.code.statement');
        runtimeLabelEl.textContent = tg(isSql ? 'game.code.language.sql' : 'game.code.language.algorithm');
        codeRuntimeSelect.setAttribute('aria-label', tg(isSql ? 'game.code.language.sql' : 'game.code.language.algorithm'));
        codeEditor.setAttribute('aria-label', tg('game.code.editorAria'));
        workspaceLink.textContent = tg('game.code.openWorkspace');
        codeUnavailable.textContent = tg('game.code.unavailable');
        runButton.textContent = tg('game.run');
        submitButton.textContent = tg('game.submit');
        controlHint.textContent = tg('game.runHint');
        statementBody.replaceChildren(markdown(localizedProblemText(problem.statement, locale) || tg('game.hint.noStatement')));
        paintCodeExtras();
    };

    return {
        panel,
        runButton,
        submitButton,
        runtimeSelect: codeRuntimeSelect,
        editor: codeEditor,
        paint,
        dispose: () => { codeEditorGutter?.dispose(); },
    };
}
