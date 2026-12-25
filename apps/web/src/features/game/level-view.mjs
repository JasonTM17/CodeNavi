import { el, uid } from '../../core/ui/dom.mjs';
import { api, base } from '../../core/http/api.mjs';
import { errorMessage, getLocale } from '../../core/i18n/i18n.mjs';
import { tg } from '../../core/i18n/strings/game.mjs';
import { starGlyphs } from '../../core/state/state.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { createHintPanel } from './hint-panel.mjs';

/** A single campaign level; the shared workbench remains the only board implementation. */
export async function renderGameLevelView(main, levelId, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    const [problem, map] = await Promise.all([api(`/problems/${levelId}`), api('/game/map')]);
    if (!routeActive()) return { dispose() {} };
    const level = map.levels.find((entry) => entry.levelId === String(levelId)) || {
        levelId: String(levelId),
        stars: 0,
        hintTiers: [],
    };
    const runtime = (problem.runtimes && problem.runtimes[0]) || 'sysdesign_sim';

    let disposed = false;
    let runSeq = 0;
    let activeController = null;
    let pendingOperation = null;
    let profile = null;
    let hintPanel = null;
    let runButton = null;
    let submitButton = null;
    let statusKey = '';
    let statusParams = {};
    let statusRaw = '';
    const pollWaiters = new Set();

    try {
        profile = await api('/game/profile');
    } catch {
        profile = null;
    }
    if (!routeActive()) return { dispose() {} };
    const live = () => !disposed && routeActive();

    const status = el('p', { class: 'cn-game-status', role: 'status', 'aria-live': 'polite' });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', { class: 'cn-game-result' });
    const stars = el('span', { class: 'cn-game-stars', 'aria-label': tg('game.stars') });
    const kicker = el('p', { class: 'cn-game-level-kicker', text: tg('game.eyebrow') });
    const title = el('h1', { class: 'cn-game-level-title', text: problem.title || tg('game.levelFallback', { id: levelId }) });
    const back = el('a', { class: 'cn-game-back', href: `${base}/game`, text: tg('game.backToMap') });
    const controlHint = el('p', { class: 'cn-game-control-hint', text: tg('game.runHint') });
    const note = el('p', { class: 'cn-game-note', text: tg('game.note') });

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

    function waitForNextPoll(ms) {
        return new Promise((resolve) => {
            const waiter = { timer: null, resolve: null };
            waiter.timer = setTimeout(() => {
                pollWaiters.delete(waiter);
                resolve();
            }, ms);
            waiter.resolve = () => {
                clearTimeout(waiter.timer);
                pollWaiters.delete(waiter);
                resolve();
            };
            pollWaiters.add(waiter);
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
            pendingOperation = { fingerprint, key: uid('') };
        }
        return pendingOperation.key;
    }

    async function poll(recordId, controller, seq) {
        for (let attempt = 0; attempt < 60; attempt += 1) {
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            const record = await api(`/submissions/${encodeURIComponent(recordId)}`, undefined, { signal: controller.signal });
            if (!live() || seq !== runSeq || controller.signal.aborted) return null;
            if (record?.lifecycle === 'finished') return record;
            await waitForNextPoll(500);
        }
        throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
    }

    async function submit(purpose) {
        if (!live()) return;
        const topology = workbench.getValue();
        const seq = ++runSeq;
        activeController?.abort();
        cancelPollWaits();
        const controller = new AbortController();
        activeController = controller;
        setControlsDisabled(true);
        setStatus('game.running');
        try {
            const request = {
                problemId: Number(levelId),
                revisionId: problem.revisionId,
                runtimeId: runtime,
                source: topology,
            };
            const started = purpose === 'submit'
                ? await api('/game/runs', {
                    levelId: Number(levelId),
                    topology,
                    runtimeId: runtime,
                    revisionId: problem.revisionId,
                    idempotencyKey: operationKey('submit', request),
                }, { signal: controller.signal })
                : await api('/runs', { ...request, idempotencyKey: operationKey('run', request) }, { signal: controller.signal });
            pendingOperation = null;
            const recordId = started.recordId || started._id || started.id;
            if (!recordId) throw Object.assign(new Error('RUN_TIMEOUT'), { code: 'RUN_TIMEOUT' });
            const record = await poll(recordId, controller, seq);
            if (!record || !live() || seq !== runSeq) return;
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
    const controls = el('div', { class: 'cn-game-controls' }, [runButton, submitButton, controlHint]);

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
        onOpen: openHint,
        onError: (error) => setRawStatus(gameError(error)),
    });

    const workbench = createSysDesignWorkbench({
        problem,
        getLocale,
        onChange: () => {},
        onRun: () => submit('run'),
        onSubmit: () => submit('submit'),
        storageKey: `game:${levelId}`,
    });
    boardHost.append(workbench.root);

    const node = el('section', { class: 'cn-game cn-game-level', 'aria-label': problem.title || tg('game.levelFallback', { id: levelId }) }, [
        el('header', { class: 'cn-game-level-head' }, [
            el('div', { class: 'cn-game-level-heading' }, [
                kicker,
                title,
                el('div', { class: 'cn-game-level-badges' }, [stars]),
            ]),
            back,
        ]),
        quota,
        status,
        boardHost,
        controls,
        resultHost,
        hintPanel.root,
        note,
    ]);

    paintQuota();
    paintStars();
    if (live()) main.replaceChildren(node);

    function refresh() {
        if (!live()) return;
        kicker.textContent = tg('game.eyebrow');
        back.textContent = tg('game.backToMap');
        runButton.textContent = tg('game.run');
        submitButton.textContent = tg('game.submit');
        controlHint.textContent = tg('game.runHint');
        note.textContent = tg('game.note');
        paintQuota();
        paintStars();
        hintPanel.refresh();
        if (statusKey) status.textContent = tg(statusKey, statusParams);
        else status.textContent = statusRaw;
        // The board instance and its topology/positions are intentionally kept.
        workbench.refresh?.();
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
            workbench.dispose?.();
        },
    };
}
