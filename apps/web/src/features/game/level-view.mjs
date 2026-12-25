import { el, uid, skeleton, markdown } from '../../core/ui/dom.mjs';
import { api, base } from '../../core/http/api.mjs';
import { errorMessage, getLocale } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel } from '../../core/i18n/strings/game.mjs';
import { starGlyphs, boundedDelay } from '../../core/state/state.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { createHintPanel, buildHintContent } from './hint-panel.mjs';

export { buildHintContent };

function localizedProblemText(value, locale = getLocale()) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    return String(value[locale === 'en' ? 'en' : 'vi'] ?? value.vi ?? value.en ?? '').trim();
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
    const runtime = (problem.runtimes && problem.runtimes[0]) || 'sysdesign_sim';
    const isPattern = problem.mode === 'design_pattern';

    let disposed = false;
    let runSeq = 0;
    let activeController = null;
    let pendingOperation = null;
    let profile = initialProfile;
    let hintPanel = null;
    let runButton = null;
    let submitButton = null;
    let workbench = null;
    let paintPattern = () => {};
    let statusKey = '';
    let statusParams = {};
    let statusRaw = '';
    const pollWaiters = new Set();

    const live = () => !disposed && routeActive();

    const status = el('p', { class: 'cn-game-status', role: 'status', 'aria-live': 'polite' });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', { class: 'cn-game-result' });
    const stars = el('span', { class: 'cn-game-stars', role: 'img', 'aria-label': tg('game.stars') });
    const kicker = el('p', {
        class: 'cn-game-level-kicker',
        text: tg(isPattern ? 'game.pattern.eyebrow' : 'game.eyebrow'),
    });
    const title = el('h1', { class: 'cn-game-level-title', text: problem.title || tg('game.levelFallback', { id: levelId }) });
    const back = el('a', { class: 'cn-game-back', href: `${base}/game`, text: tg('game.backToMap') });
    const controlHint = el('p', { class: 'cn-game-control-hint', text: tg('game.runHint') });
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
        if (runButton) runButton.disabled = disabled;
        if (submitButton) submitButton.disabled = disabled;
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
        if (!live() || !workbench) return;
        const topology = workbench.getValue();
        const seq = ++runSeq;
        activeController?.abort();
        cancelPollWaits();
        const controller = new AbortController();
        activeController = controller;
        setControlsDisabled(true);
        setStatus('game.running');
        let operation = null;
        try {
            const request = {
                problemId: Number(levelId),
                revisionId: problem.revisionId,
                runtimeId: runtime,
                source: topology,
            };
            const key = operationKey(purpose, request);
            operation = pendingOperation;
            let recordId = operation?.recordId || null;
            if (!recordId) {
                const started = purpose === 'submit'
                    ? await api('/game/runs', {
                        levelId: Number(levelId),
                        topology,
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
            workbench.renderSimulationResult(resultHost, record);
            if (Number.isSafeInteger(record?.stars)) level.stars = record.stars;
            paintStars();
            setStatus(record?.verdict === 'AC' ? 'game.statusHeld' : 'game.statusCrashed');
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
    let patternPanel = null;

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
        const editorialHeading = el('h3', { class: 'cn-game-pattern-section-title', text: tg('game.pattern.editorial') });
        const editorialBody = el('div', { class: 'cn-game-pattern-editorial' });
        const cta = el('a', {
            class: 'cn-button primary cn-game-pattern-cta',
            href: `${base}/problems/${encodeURIComponent(levelId)}`,
            text: tg('game.pattern.openStudio'),
        });
        patternPanel = el('section', {
            class: 'cn-game-pattern-panel',
            'aria-labelledby': patternTitle.id,
        }, [
            patternMeta,
            patternTitle,
            patternExplainer,
            el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody]),
            el('div', { class: 'cn-game-pattern-section' }, [editorialHeading, editorialBody]),
            el('div', { class: 'cn-game-pattern-actions' }, [cta]),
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
            editorialHeading.textContent = tg('game.pattern.editorial');
            cta.textContent = tg('game.pattern.openStudio');
            cta.setAttribute('href', `${base}/problems/${encodeURIComponent(levelId)}`);
            const statementText = localizedProblemText(problem.statement, getLocale());
            statementBody.replaceChildren(markdown(statementText || tg('game.hint.noStatement')));
            const editorialText = localizedProblemText(problem.editorial, getLocale());
            if (editorialText) editorialBody.replaceChildren(markdown(editorialText));
            else editorialBody.replaceChildren(el('p', { class: 'cn-game-pattern-empty', text: tg('game.pattern.editorialUnavailable') }));
        };
    } else {
        runButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-run',
            text: tg('game.run'),
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-submit',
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
        if (runButton) runButton.textContent = tg('game.run');
        if (submitButton) submitButton.textContent = tg('game.submit');
        controlHint.textContent = tg('game.runHint');
        note.textContent = tg(isPattern ? 'game.pattern.note' : 'game.note');
        paintQuota();
        paintStars();
        hintPanel.setHints(buildHintContent(problem, getLocale()));
        if (isPattern) paintPattern();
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
            hintPanel.dispose();
            workbench?.dispose?.();
        },
    };
}
