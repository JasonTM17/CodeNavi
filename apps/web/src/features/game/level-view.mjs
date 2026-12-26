import { el, uid, skeleton, markdown } from '../../core/ui/dom.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { errorMessage, getLocale, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { starGlyphs, boundedDelay } from '../../core/state/state.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { createPatternBlueprint, renderPatternVerdict } from '../../components/pattern-studio.mjs';
import { attachCodeEditorGutter } from '../../components/code-editor-gutter.mjs';
import { createHintPanel, buildHintContent } from './hint-panel.mjs';
import {
    clearPatternDraft,
    patternDraftKey,
    patternRuntimeKey,
    readPatternDraft,
    readPatternRuntime,
    writePatternDraft,
    writePatternRuntime,
} from './pattern-draft.mjs';

export { buildHintContent };

function localizedProblemText(value, locale = getLocale()) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    return String(value[locale === 'en' ? 'en' : 'vi'] ?? value.vi ?? value.en ?? '').trim();
}

function availablePatternRuntimes(problem, capabilities) {
    const runtimes = Array.isArray(problem?.runtimes) ? problem.runtimes : [];
    const available = new Set(
        (Array.isArray(capabilities) ? capabilities : [])
            .filter((entry) => entry && entry.mode === 'design_pattern' && entry.available === true)
            .map((entry) => entry.runtimeId),
    );
    return runtimes.filter((runtimeId) => available.has(runtimeId));
}

/** A single campaign level; the shared workbench remains the only board implementation. */
export async function renderGameLevelView(main, levelId, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };

    main.replaceChildren(
        el('section', {
            class: 'cn-game cn-game-state cn-game-loading',
            role: 'region',
            'aria-label': tg('game.levelFallback', { id: levelId }),
        }, [skeleton('block')]),
    );

    const signal = ctx?.signal;
    let problem;
    let map;
    let initialProfile = null;
    try {
        const results = await Promise.all([
            api(`/problems/${levelId}`, undefined, { signal }),
            api('/game/map', undefined, { signal }),
            api('/game/profile', undefined, { signal }).catch(() => null),
        ]);
        problem = results[0];
        map = results[1];
        initialProfile = results[2];
    } catch (error) {
        if (!routeActive()) return { dispose() {} };
        throw error;
    }
    if (!routeActive()) return { dispose() {} };
    const level = map.levels.find((entry) => entry.levelId === String(levelId)) || {
        levelId: String(levelId),
        stars: 0,
        hintTiers: [],
    };
    const isPattern = problem.mode === 'design_pattern';
    const patternRuntimes = isPattern ? availablePatternRuntimes(problem, clientState.capabilities) : [];
    const savedPatternRuntime = isPattern
        ? readPatternRuntime(patternRuntimeKey(clientState.session, levelId), patternRuntimes)
        : null;
    let runtime = isPattern
        ? (savedPatternRuntime || patternRuntimes[0] || '')
        : ((problem.runtimes && problem.runtimes[0]) || 'sysdesign_sim');

    let disposed = false;
    let runSeq = 0;
    let activeController = null;
    let pendingOperation = null;
    let profile = initialProfile;
    let hintPanel = null;
    let runButton = null;
    let submitButton = null;
    let workbench = null;
    let patternPanel = null;
    let patternEditor = null;
    let patternEditorGutter = null;
    let patternRuntimeSelect = null;
    let patternDraftStatus = null;
    let patternResetButton = null;
    let patternDraftTimer = null;
    let patternDraftState = '';
    let blueprint = null;
    let paintPattern = () => {};
    let statusKey = '';
    let statusParams = {};
    let statusRaw = '';
    const pollWaiters = new Set();
    const patternDrafts = new Map();

    const live = () => !disposed && routeActive();

    const status = el('p', { class: 'cn-game-status', role: 'status', 'aria-live': 'polite' });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', {
        class: isPattern ? 'cn-game-result cn-game-pattern-result' : 'cn-game-result',
    });
    const stars = el('span', { class: 'cn-game-stars', role: 'img', 'aria-label': tg('game.stars') });
    const kicker = el('p', {
        class: 'cn-game-level-kicker',
        text: tg(isPattern ? 'game.pattern.eyebrow' : 'game.eyebrow'),
    });
    const title = el('h1', { class: 'cn-game-level-title', text: problem.title || tg('game.levelFallback', { id: levelId }) });
    const back = el('a', { class: 'cn-game-back', href: `${base}/game`, text: tg('game.backToMap') });
    const controlHint = el('p', {
        class: 'cn-game-control-hint',
        id: `cn-game-control-hint-${levelId}`,
        text: tg('game.runHint'),
    });
    const note = el('p', { class: 'cn-game-note', text: tg(isPattern ? 'game.pattern.note' : 'game.note') });

    function setStatus(key, params = {}) {
        statusKey = key;
        statusParams = params;
        statusRaw = '';
        if (live()) status.textContent = key ? tg(key, params) : '';
    }

    function setRawStatus(message) {
        statusKey = '';
        statusParams = {};
        statusRaw = String(message || '');
        if (live()) status.textContent = statusRaw;
    }

    function gameError(error) {
        if (error?.code === 'GAME_DAILY_RUN_QUOTA') return tg('game.quotaExhausted');
        if (error?.code === 'EMAIL_VERIFICATION_REQUIRED') return tg('game.emailRequired');
        if (error?.code === 'RUN_TIMEOUT') return tg('game.runTimeout');
        return errorMessage(error) || tg('game.statusFailed');
    }

    function paintQuota() {
        if (!live()) return;
        quota.textContent = profile?.signedIn
            ? tg('game.quota', { used: profile.runsUsed ?? 0, limit: profile.runLimit ?? 100 })
            : tg('game.signedOutQuota');
    }

    function paintStars() {
        if (!live()) return;
        const value = Number.isSafeInteger(level.stars) ? level.stars : 0;
        stars.textContent = starGlyphs(value);
        stars.setAttribute('aria-label', `${tg('game.stars')}: ${value}/3`);
        hintPanel?.setEngineStars(value);
    }

    function setControlsDisabled(disabled) {
        const unavailable = isPattern && patternRuntimes.length === 0;
        if (runButton) runButton.disabled = disabled || unavailable;
        if (submitButton) submitButton.disabled = disabled || unavailable;
        if (patternRuntimeSelect) patternRuntimeSelect.disabled = disabled || unavailable;
        if (patternResetButton) patternResetButton.disabled = disabled || unavailable;
        if (patternEditor) patternEditor.disabled = unavailable;
    }

    function getSource() {
        if (isPattern) {
            if (!patternEditor || patternRuntimes.length === 0) return null;
            return patternEditor.value;
        }
        return workbench ? workbench.getValue() : null;
    }

    function draftStorageKey(runtimeId = runtime) {
        return patternDraftKey(clientState.session, levelId, runtimeId);
    }

    function paintPatternDraftStatus() {
        if (!patternDraftStatus) return;
        const key = patternDraftState
            ? {
                saved: 'game.pattern.draftSaved',
                restored: 'game.pattern.draftRestored',
                unavailable: 'game.pattern.draftUnavailable',
            }[patternDraftState]
            : '';
        patternDraftStatus.textContent = key ? tg(key) : '';
        patternDraftStatus.classList.toggle('is-error', patternDraftState === 'unavailable');
        patternDraftStatus.classList.toggle('is-restored', patternDraftState === 'restored');
    }

    function setPatternDraftState(state) {
        patternDraftState = state;
        paintPatternDraftStatus();
    }

    function persistPatternDraft() {
        clearTimeout(patternDraftTimer);
        patternDraftTimer = null;
        if (!isPattern || !patternEditor || !runtime || patternRuntimes.length === 0) return;
        patternDrafts.set(runtime, patternEditor.value);
        if (patternEditor.value === starterFor(runtime)) {
            clearPatternDraft(draftStorageKey(runtime));
            setPatternDraftState('');
            return;
        }
        const ok = writePatternDraft(draftStorageKey(runtime), patternEditor.value);
        setPatternDraftState(ok ? 'saved' : 'unavailable');
    }

    function schedulePatternDraft() {
        clearTimeout(patternDraftTimer);
        patternDraftTimer = setTimeout(persistPatternDraft, 350);
    }

    function nextLevelTarget() {
        const levels = Array.isArray(map?.levels) ? map.levels : [];
        const worlds = new Map((map?.worlds || []).map((world) => [world.id, world]));
        const current = levels.findIndex((entry) => entry.levelId === String(levelId));
        if (current < 0) return null;
        const candidates = [...levels.slice(current + 1), ...levels.slice(0, current)];
        return candidates.find((entry) => (entry.stars || 0) < 1 && worlds.get(entry.worldId)?.unlocked !== false)
            || candidates.find((entry) => (entry.stars || 0) < 1)
            || null;
    }

    function resultNextPanel(record) {
        if (!record || record.verdict !== 'AC' || record.lifecycle !== 'finished') return null;
        const starsEarned = Number.isSafeInteger(level.stars)
            ? level.stars
            : (Number.isSafeInteger(record.stars) ? record.stars : 0);
        const next = nextLevelTarget();
        const notes = [];
        if (starsEarned >= 3) notes.push(tg('game.result.mastered'));
        else if (Array.isArray(level.hintTiers) && level.hintTiers.includes('solution')) notes.push(tg('game.result.hintCapped'));
        else notes.push(tg('game.result.polish'));
        const actions = [];
        if (next) {
            actions.push(el('a', {
                class: 'cn-button primary cn-game-result-next-link',
                href: `${base}/game/level/${encodeURIComponent(next.levelId)}`,
                text: tg('game.result.nextLevel'),
            }));
        }
        actions.push(el('a', { class: 'cn-button', href: `${base}/game`, text: tg('game.backToMap') }));
        return el('section', {
            class: 'cn-game-result-next',
            role: 'region',
            'aria-label': tg('game.result.aria'),
            'data-next-level': next?.levelId || '',
        }, [
            el('p', { class: 'cn-game-result-stars', text: tg('game.result.starsEarned', { stars: starsEarned }) }),
            el('p', { class: 'cn-game-result-note', text: notes[0] }),
            el('div', { class: 'cn-game-result-actions' }, actions),
        ]);
    }

    function waitForNextPoll(ms, signal) {
        if (signal?.aborted) return Promise.resolve();
        return new Promise((resolve) => {
            const waiter = { timer: null, resolve: null };
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(waiter.timer);
                pollWaiters.delete(waiter);
                signal?.removeEventListener('abort', finish);
                resolve();
            };
            waiter.resolve = finish;
            pollWaiters.add(waiter);
            waiter.timer = setTimeout(finish, ms);
            signal?.addEventListener('abort', finish, { once: true });
        });
    }

    function cancelPollWaits() {
        for (const waiter of [...pollWaiters]) waiter.resolve();
    }

    // Same idempotency discipline as the practice workspace: an identical
    // design retains its key, so retrying cannot reserve a second daily run.
    function operationKey(purpose, body) {
        const fingerprint = `${purpose}:${JSON.stringify(body)}`;
        if (!pendingOperation || pendingOperation.fingerprint !== fingerprint) {
            pendingOperation = { fingerprint, key: uid(''), recordId: null };
        }
        return pendingOperation.key;
    }

    async function poll(recordId, controller, seq) {
        let failures = 0;
        for (let attempt = 0; attempt < 60; attempt += 1) {
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            let record;
            try {
                record = await api(`/submissions/${encodeURIComponent(recordId)}`, undefined, { signal: controller.signal });
                failures = 0;
            } catch (error) {
                if (!live() || seq !== runSeq || controller.signal.aborted || error?.name === 'AbortError') return null;
                failures += 1;
                if (failures >= 8) throw error;
                await waitForNextPoll(boundedDelay(failures - 1), controller.signal);
                continue;
            }
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            if (record?.lifecycle === 'finished' || record?.lifecycle === 'canceled') return record;
            await waitForNextPoll(500, controller.signal);
        }
        throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
    }

    async function submit(purpose) {
        if (!live()) return;
        const source = getSource();
        if (source == null) return;
        const seq = ++runSeq;
        activeController?.abort();
        cancelPollWaits();
        const controller = new AbortController();
        activeController = controller;
        setControlsDisabled(true);
        setStatus(isPattern ? 'game.pattern.running' : 'game.running');
        let operation = null;
        try {
            const request = {
                problemId: Number(levelId),
                revisionId: problem.revisionId,
                runtimeId: runtime,
                source,
            };
            const key = operationKey(purpose, request);
            operation = pendingOperation;
            let recordId = operation?.recordId || null;
            if (!recordId) {
                const started = purpose === 'submit'
                    ? await api('/game/runs', {
                        levelId: Number(levelId),
                        topology: source,
                        runtimeId: runtime,
                        revisionId: problem.revisionId,
                        idempotencyKey: key,
                    }, { signal: controller.signal })
                    : await api('/runs', { ...request, idempotencyKey: key }, { signal: controller.signal });
                if (!live() || seq !== runSeq || controller.signal.aborted) return;
                recordId = started.recordId || started._id || started.id;
                if (!recordId) throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
                if (pendingOperation === operation) operation.recordId = recordId;
            }
            const record = await poll(recordId, controller, seq);
            if (!record || !live() || seq !== runSeq) return;
            if (pendingOperation === operation) pendingOperation = null;
            if (record?.lifecycle === 'canceled') {
                resultHost.replaceChildren();
                setStatus('game.statusFailed');
                return;
            }
            resultHost.replaceChildren();
            if (isPattern) {
                const rendered = renderPatternVerdict(resultHost, record, problem, getLocale);
                if (!rendered) {
                    resultHost.append(el('p', {
                        class: 'cn-game-pattern-empty',
                        text: tg('game.pattern.noResult'),
                    }));
                }
            } else {
                workbench.renderSimulationResult(resultHost, record);
            }
            if (purpose === 'submit' && record?.verdict === 'AC' && Number.isSafeInteger(record?.stars)) {
                const solutionCap = Array.isArray(level.hintTiers) && level.hintTiers.includes('solution');
                level.stars = solutionCap ? Math.min(record.stars, 1) : record.stars;
            }
            if (purpose === 'submit') {
                const nextPanel = resultNextPanel(record);
                if (nextPanel) resultHost.append(nextPanel);
            }
            paintStars();
            if (isPattern) {
                setStatus(record?.verdict === 'AC' ? 'game.pattern.statusPassed' : 'game.pattern.statusFailed');
            } else {
                setStatus(record?.verdict === 'AC' ? 'game.statusHeld' : 'game.statusCrashed');
            }
            try {
                const nextProfile = await api('/game/profile', undefined, { signal: controller.signal });
                if (live() && seq === runSeq) {
                    profile = nextProfile;
                    paintQuota();
                }
            } catch {
                // A profile refresh failure must not turn a finished simulation
                // into a failed run; the next map/profile read can retry it.
            }
        } catch (error) {
            if (!live() || seq !== runSeq || error?.name === 'AbortError') return;
            setRawStatus(gameError(error));
        } finally {
            if (live() && seq === runSeq) {
                setControlsDisabled(false);
                activeController = null;
            }
        }
    }

    async function openHint(tier) {
        const result = await api('/game/hints', { levelId: Number(levelId), tier });
        if (!live()) return result;
        if (Array.isArray(result?.tiers)) level.hintTiers = result.tiers;
        // This is presentation of the server's cap, not a second progression
        // engine. The next map replay remains authoritative.
        if (result?.capped) level.stars = Math.min(Number.isSafeInteger(level.stars) ? level.stars : 0, 1);
        paintStars();
        return result;
    }

    hintPanel = createHintPanel({
        initialTiers: level.hintTiers,
        engineStars: level.stars,
        hints: buildHintContent(problem, getLocale()),
        onOpen: openHint,
        onError: (error) => setRawStatus(gameError(error)),
    });

    let controls = null;

    function starterFor(selectedRuntime) {
        return String(problem.starterCode?.[selectedRuntime] ?? '');
    }

    if (isPattern) {
        const dp = problem.designPattern && typeof problem.designPattern === 'object' ? problem.designPattern : {};
        const patternMeta = el('div', { class: 'cn-game-pattern-meta' });
        const patternTitle = el('h2', {
            class: 'cn-game-pattern-title',
            id: `cn-game-pattern-title-${levelId}`,
            text: tg('game.pattern.heading'),
        });
        const patternExplainer = el('p', { class: 'cn-game-pattern-explainer', text: tg('game.pattern.explainer') });
        const statementHeading = el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.pattern.statement') });
        const statementBody = el('div', { class: 'cn-game-pattern-statement' });
        const editorialNote = el('p', {
            class: 'cn-game-pattern-editorial-note',
            text: tg('game.pattern.editorialHintNote'),
        });

        const blueprintSummary = el('span', { text: tg('game.pattern.blueprint') });
        const blueprintBody = el('div', { class: 'cn-game-pattern-blueprint-body' });
        const blueprintDetails = el('details', { class: 'cn-game-pattern-blueprint' }, [
            el('summary', { class: 'cn-game-pattern-blueprint-summary' }, [blueprintSummary]),
            blueprintBody,
        ]);
        if (problem.designPattern) {
            blueprint = createPatternBlueprint(problem, getLocale);
            blueprintBody.append(blueprint);
        } else {
            blueprintDetails.hidden = true;
        }

        const runtimeText = el('span', { class: 'cn-game-pattern-runtime-label', text: tg('game.pattern.language') });
        patternRuntimeSelect = el('select', {
            class: 'cn-select cn-game-pattern-runtime',
            id: `cn-game-pattern-runtime-${levelId}`,
            'data-action': 'game-pattern-runtime',
            'aria-label': tg('game.pattern.language'),
            disabled: patternRuntimes.length === 0,
            onchange: () => {
                const next = patternRuntimeSelect.value;
                if (!patternRuntimes.includes(next) || !patternEditor) return;
                persistPatternDraft();
                patternDrafts.set(runtime, patternEditor.value);
                runtime = next;
                writePatternRuntime(patternRuntimeKey(clientState.session, levelId), runtime, patternRuntimes);
                if (!patternDrafts.has(runtime)) {
                    const stored = readPatternDraft(draftStorageKey(runtime));
                    patternDrafts.set(runtime, stored !== null ? stored : starterFor(runtime));
                    if (stored !== null && stored !== starterFor(runtime)) setPatternDraftState('restored');
                }
                patternEditor.value = patternDrafts.get(runtime);
                patternEditorGutter?.sync();
            },
        }, patternRuntimes.length
            ? patternRuntimes.map((id) => el('option', {
                value: id,
                text: RUNTIME_LABELS[id] || id,
                selected: id === runtime,
            }))
            : [el('option', { value: '', text: tg('game.pattern.noRuntimeOption'), selected: true })]);
        const runtimeField = el('label', { class: 'cn-game-pattern-runtime-field', htmlFor: patternRuntimeSelect.id }, [
            runtimeText,
            patternRuntimeSelect,
        ]);

        patternEditor = el('textarea', {
            class: 'cn-game-pattern-editor',
            spellcheck: false,
            wrap: 'off',
            'aria-label': tg('game.pattern.solutionSource'),
            disabled: patternRuntimes.length === 0,
        });
        if (patternRuntimes.length) {
            runtime = patternRuntimes.includes(runtime) ? runtime : patternRuntimes[0];
            patternRuntimeSelect.value = runtime;
            const stored = readPatternDraft(draftStorageKey(runtime));
            const initial = stored !== null ? stored : starterFor(runtime);
            patternDrafts.set(runtime, initial);
            patternEditor.value = initial;
            if (stored !== null && stored !== starterFor(runtime)) {
                patternDraftState = 'restored';
            }
        } else {
            patternEditor.value = '';
        }
        patternEditor.addEventListener('input', () => {
            if (!patternRuntimes.length) return;
            patternDrafts.set(runtime, patternEditor.value);
            schedulePatternDraft();
        });
        patternEditor.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            if (event.shiftKey) submit('submit');
            else submit('run');
        });
        patternEditorGutter = attachCodeEditorGutter({
            textarea: patternEditor,
            onInput: () => {
                if (!patternRuntimes.length) return;
                patternDrafts.set(runtime, patternEditor.value);
                schedulePatternDraft();
            },
            runtimeLabel: () => (runtime ? RUNTIME_LABELS[runtime] || runtime : ''),
        });
        const editorWrap = el('div', { class: 'cn-game-pattern-editor-wrap' }, [
            patternEditorGutter.surface,
            patternEditorGutter.statusBar,
        ]);

        const unavailable = el('p', {
            class: 'cn-game-pattern-unavailable',
            role: 'note',
            hidden: patternRuntimes.length > 0,
            text: tg('game.pattern.noRuntime'),
        });

        runButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-run',
            'aria-describedby': controlHint.id,
            text: tg('game.pattern.run'),
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-submit',
            'aria-describedby': controlHint.id,
            text: tg('game.pattern.submit'),
            onclick: () => submit('submit'),
        });
        if (patternRuntimes.length === 0) {
            runButton.disabled = true;
            submitButton.disabled = true;
        }
        patternResetButton = el('button', {
            type: 'button',
            class: 'cn-button small cn-game-pattern-reset',
            'data-action': 'game-pattern-reset',
            text: tg('game.pattern.reset'),
            disabled: patternRuntimes.length === 0,
            onclick: () => {
                if (!patternEditor || patternRuntimes.length === 0) return;
                if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tg('game.pattern.resetConfirm'))) {
                    return;
                }
                clearTimeout(patternDraftTimer);
                patternDraftTimer = null;
                patternEditor.value = starterFor(runtime);
                patternDrafts.set(runtime, patternEditor.value);
                clearPatternDraft(draftStorageKey(runtime));
                patternEditorGutter?.sync();
                setPatternDraftState('');
                patternEditor.focus();
            },
        });
        patternDraftStatus = el('span', {
            class: 'cn-game-pattern-draft-status',
            role: 'status',
            'aria-live': 'polite',
        });
        paintPatternDraftStatus();
        const toolbar = el('div', { class: 'cn-game-pattern-toolbar' }, [
            runtimeField,
            el('div', { class: 'cn-game-pattern-actions' }, [patternResetButton, runButton, submitButton]),
            controlHint,
            patternDraftStatus,
        ]);

        patternPanel = el('section', {
            class: 'cn-game-pattern-panel',
            'aria-labelledby': patternTitle.id,
        }, [
            patternMeta,
            patternTitle,
            patternExplainer,
            el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody]),
            editorialNote,
            el('div', { class: 'cn-game-pattern-section' }, [blueprintDetails]),
            unavailable,
            el('div', { class: 'cn-game-pattern-studio' }, [
                toolbar,
                editorWrap,
                resultHost,
            ]),
        ]);

        paintPattern = () => {
            const patternName = dp.patternName || problem.patternFamily || '';
            const family = dp.patternFamily || problem.patternFamily || '';
            patternMeta.replaceChildren(...[
                patternName ? el('span', { class: 'cn-game-badge', text: String(patternName) }) : null,
                family ? el('span', { class: 'cn-game-badge muted', text: gameTopicLabel(family, getLocale()) }) : null,
            ].filter(Boolean));
            patternTitle.textContent = tg('game.pattern.heading');
            patternExplainer.textContent = tg('game.pattern.explainer');
            statementHeading.textContent = tg('game.pattern.statement');
            editorialNote.textContent = tg('game.pattern.editorialHintNote');
            blueprintSummary.textContent = tg('game.pattern.blueprint');
            runtimeText.textContent = tg('game.pattern.language');
            patternRuntimeSelect.setAttribute('aria-label', tg('game.pattern.language'));
            patternEditor.setAttribute('aria-label', tg('game.pattern.solutionSource'));
            unavailable.textContent = tg('game.pattern.noRuntime');
            if (patternResetButton) patternResetButton.textContent = tg('game.pattern.reset');
            if (runButton) runButton.textContent = tg('game.pattern.run');
            if (submitButton) submitButton.textContent = tg('game.pattern.submit');
            paintPatternDraftStatus();
            controlHint.textContent = tg('game.runHint');
            const statementText = localizedProblemText(problem.statement, getLocale());
            statementBody.replaceChildren(markdown(statementText || tg('game.hint.noStatement')));
        };
    } else {
        runButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-run',
            'aria-describedby': controlHint.id,
            text: tg('game.run'),
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-submit',
            'aria-describedby': controlHint.id,
            text: tg('game.submit'),
            onclick: () => submit('submit'),
        });
        controls = el('div', { class: 'cn-game-controls' }, [runButton, submitButton, controlHint]);

        workbench = createSysDesignWorkbench({
            problem,
            getLocale,
            onChange: () => {},
            onRun: () => submit('run'),
            onSubmit: () => submit('submit'),
            storageKey: `game:${levelId}`,
        });
        boardHost.append(workbench.root);
    }

    const header = el('header', { class: 'cn-game-level-head' }, [
        el('div', { class: 'cn-game-level-heading' }, [
            kicker,
            title,
            el('div', { class: 'cn-game-level-badges' }, [stars]),
        ]),
        back,
    ]);
    const node = el('section', {
        class: `cn-game cn-game-level${isPattern ? ' cn-game-level-pattern' : ''}`,
        role: 'region',
        'aria-label': problem.title || tg('game.levelFallback', { id: levelId }),
    }, isPattern
        ? [header, quota, status, patternPanel, hintPanel.root, note]
        : [header, quota, status, boardHost, controls, resultHost, hintPanel.root, note]);

    if (isPattern) paintPattern();
    paintQuota();
    paintStars();
    if (live()) main.replaceChildren(node);

    function refresh() {
        if (!live()) return;
        kicker.textContent = tg(isPattern ? 'game.pattern.eyebrow' : 'game.eyebrow');
        back.textContent = tg('game.backToMap');
        if (!isPattern) {
            if (runButton) runButton.textContent = tg('game.run');
            if (submitButton) submitButton.textContent = tg('game.submit');
            controlHint.textContent = tg('game.runHint');
        }
        note.textContent = tg(isPattern ? 'game.pattern.note' : 'game.note');
        paintQuota();
        paintStars();
        hintPanel.setHints(buildHintContent(problem, getLocale()));
        if (isPattern) {
            paintPattern();
            blueprint?.refresh?.();
        }
        if (statusKey) status.textContent = tg(statusKey, statusParams);
        else status.textContent = statusRaw;
        // The board instance and its topology/positions are intentionally kept.
        workbench?.refresh?.();
    }

    return {
        refresh,
        dispose() {
            if (disposed) return;
            disposed = true;
            runSeq += 1;
            activeController?.abort();
            activeController = null;
            cancelPollWaits();
            if (isPattern && patternEditor && runtime && patternRuntimes.length > 0) {
                clearTimeout(patternDraftTimer);
                patternDraftTimer = null;
                patternDrafts.set(runtime, patternEditor.value);
                if (patternEditor.value === starterFor(runtime)) {
                    clearPatternDraft(draftStorageKey(runtime));
                } else {
                    writePatternDraft(draftStorageKey(runtime), patternEditor.value);
                }
            } else if (patternDraftTimer) {
                clearTimeout(patternDraftTimer);
                patternDraftTimer = null;
            }
            hintPanel.dispose();
            patternEditorGutter?.dispose();
            patternEditorGutter = null;
            blueprint?.dispose?.();
            blueprint = null;
            workbench?.dispose?.();
        },
    };
}
