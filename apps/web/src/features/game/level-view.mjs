import { el, uid, skeleton, markdown, verdictBadge, showTable } from '../../core/ui/dom.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { api, base, clientState } from '../../core/http/api.mjs';
import { errorMessage, getLocale, MODE_LABELS, RUNTIME_LABELS } from '../../core/i18n/i18n.mjs';
import { tg, gameTopicLabel, displayGameLevelTitle } from '../../core/i18n/strings/game.mjs';
import { gameGlyphSvg } from './world-diagrams.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { starGlyphs, boundedDelay, cellText } from '../../core/state/state.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { createPhoneSheet } from '../../components/system-design/phone-sheet.mjs';
import { createPatternBlueprint, renderPatternVerdict } from '../../components/pattern-studio.mjs';
import { sampleChips } from '../../components/diff-view.mjs';
import { attachCodeEditorGutter, commentPrefixForRuntime } from '../../components/code-editor-gutter.mjs';
import { createHintPanel, buildHintContent } from './hint-panel.mjs';
import { validateLocalTopology } from '../../domain/sysdesign/topology.mjs';

export { buildHintContent };

const CODE_MODES = new Set(['stdin_stdout', 'function', 'class_sequence', 'sql_query']);
const GAME_DRAFT_KEY_VERSION = 2;
const GAME_DRAFT_PREFIX = 'codenavi:game:draft';
const GAME_CODE_DRAFT_PREFIX = 'codenavi:game:code:draft';
const CODE_REASON_KEYS = Object.freeze({
    WRONG_ANSWER: 'game.code.reason.wrongAnswer',
    COMPILE_ERROR: 'game.code.reason.compileError',
    RUNTIME_ERROR: 'game.code.reason.runtimeError',
    TIME_LIMIT_EXCEEDED: 'game.code.reason.timeLimit',
    MEMORY_LIMIT_EXCEEDED: 'game.code.reason.memoryLimit',
    OUTPUT_LIMIT_EXCEEDED: 'game.code.reason.outputLimit',
    SYSTEM_ERROR: 'game.code.reason.systemError',
});

function draftPart(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function encodedDraftPart(value, fallback) {
    return encodeURIComponent(draftPart(value) || fallback);
}

function gameDraftOwnerSegment(session) {
    const domainId = encodedDraftPart(session?.domainId, 'default');
    const uid = draftPart(session?.user?.id ?? session?.userId);
    return `domain:${domainId}:uid:${uid ? encodeURIComponent(uid) : 'guest'}`;
}

function buildGameDraftKey(prefix, { session, levelId, revisionId } = {}) {
    const level = draftPart(levelId);
    if (!level) return null;
    const revision = encodedDraftPart(revisionId, 'unknown');
    return `${prefix}:v${GAME_DRAFT_KEY_VERSION}:${gameDraftOwnerSegment(session)}:level:${encodeURIComponent(level)}:revision:${revision}`;
}

/**
 * Scoped localStorage key for a generic (System Design) game draft.
 * Legacy unscoped `codenavi:game:draft:<levelId>` keys have no known owner and
 * are intentionally neither read nor migrated.
 */
export function gameDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    return buildGameDraftKey(GAME_DRAFT_PREFIX, scope);
}

/**
 * Scoped localStorage key for an Algorithm/SQL code draft. Includes domain,
 * account (or guest fallback), level, revision and runtime. Legacy unscoped
 * keys are intentionally ignored so an unknown owner's draft never leaks.
 */
export function gameCodeDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const runtime = draftPart(scope.runtimeId);
    if (!runtime) return null;
    const base = buildGameDraftKey(GAME_CODE_DRAFT_PREFIX, scope);
    return base ? `${base}:runtime:${encodeURIComponent(runtime)}` : null;
}

function resolveDraftStorage(storage) {
    if (storage !== undefined) return storage;
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/** Read a scoped draft; missing storage/quota/security errors degrade to null. */
export function readGameDraft(key, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return null;
    try {
        const value = typeof target.getItem === 'function' ? target.getItem(key) : null;
        return typeof value === 'string' ? value : null;
    } catch {
        return null;
    }
}

/** Persist a scoped draft; storage failures never break editing. */
export function writeGameDraft(key, value, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return false;
    try {
        if (typeof target.setItem !== 'function') return false;
        target.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

/** Remove a scoped draft; storage failures are reported via the boolean. */
export function removeGameDraft(key, storage) {
    const target = resolveDraftStorage(storage);
    if (!key || !target) return false;
    try {
        if (typeof target.removeItem !== 'function') return false;
        target.removeItem(key);
        return true;
    } catch {
        return false;
    }
}

function availableCodeRuntimes(problem, capabilities) {
    const runtimes = Array.isArray(problem?.runtimes) ? problem.runtimes : [];
    const available = new Set(
        (Array.isArray(capabilities) ? capabilities : [])
            .filter((entry) => entry && entry.mode === problem?.mode && entry.available === true)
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
    if (!value || typeof value !== 'object') return '';
    return String(value[locale === 'en' ? 'en' : 'vi'] ?? value.vi ?? value.en ?? '').trim();
}

function difficultyLabel(value) {
    return ['easy', 'medium', 'hard'].includes(value) ? tg(`game.difficulty.${value}`) : (value || '');
}

function orderedLevelsForPillar(map, targetPillar) {
    const allLevels = Array.isArray(map?.levels) ? map.levels : [];
    const byWorld = new Map();
    for (const entry of allLevels) {
        if (!entry) continue;
        const w = String(entry.worldId || '');
        if (!byWorld.has(w)) byWorld.set(w, []);
        byWorld.get(w).push(entry);
    }
    const worldIds = (map?.worlds || []).map((w) => String(w.id));
    for (const w of byWorld.keys()) {
        if (!worldIds.includes(w)) worldIds.push(w);
    }
    const isPatternWorld = (id) => id.startsWith('patterns-');
    const orderedWorldIds = [
        ...worldIds.filter((id) => !isPatternWorld(id)),
        ...worldIds.filter((id) => isPatternWorld(id)),
    ];
    const ordered = [];
    for (const w of orderedWorldIds) {
        for (const entry of byWorld.get(w) || []) {
            if (!targetPillar || entry.pillar === targetPillar) ordered.push(entry);
        }
    }
    return ordered;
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
    const localizedLevelTitle = () =>
        problem.title
            ? displayGameLevelTitle({ title: problem.title, levelId }, getLocale())
            : tg('game.levelFallback', { id: levelId });
    document.title = `${localizedLevelTitle()} — CodeNavi`;
    const level = map.levels.find((entry) => entry.levelId === String(levelId)) || {
        levelId: String(levelId),
        stars: 0,
        hintTiers: [],
    };
    const isPattern = problem.mode === 'design_pattern';
    const isCode = !isPattern && CODE_MODES.has(problem.mode);
    const isSysDesign = !isPattern && !isCode;
    const codeKind = problem.mode === 'sql_query' ? 'sql' : 'algorithm';
    const kickerKey = () =>
        isPattern ? 'game.pattern.eyebrow' : isCode ? `game.code.eyebrow.${codeKind}` : 'game.eyebrow';
    const currentPillar =
        level.pillar ||
        (isPattern ? 'design_pattern' : isCode ? (codeKind === 'sql' ? 'sql' : 'algorithm') : 'system_design');
    const pillarLevels = orderedLevelsForPillar(map, currentPillar);
    const currentIdx = pillarLevels.findIndex((entry) => String(entry.levelId) === String(levelId));
    const prevLevel = currentIdx > 0 ? pillarLevels[currentIdx - 1] : null;
    const nextLevel = currentIdx >= 0 && currentIdx < pillarLevels.length - 1 ? pillarLevels[currentIdx + 1] : null;
    const nextLevelInfo = nextLevel
        ? {
              levelId: String(nextLevel.levelId),
              title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }),
              href: `${base}/game/level/${encodeURIComponent(nextLevel.levelId)}`,
          }
        : null;
    const draftStorageKey = () => gameDraftKey({
        session: clientState.session,
        levelId,
        revisionId: problem.revisionId ?? level.revisionId,
    });
    const patternRuntimes = isPattern ? availablePatternRuntimes(problem, clientState.capabilities) : [];
    const codeRuntimes = isCode ? availableCodeRuntimes(problem, clientState.capabilities) : [];
    let runtime = isPattern
        ? (patternRuntimes[0] || '')
        : isCode
          ? (codeRuntimes[0] || '')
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
    let blueprint = null;
    let paintPattern = () => {};
    let codePanel = null;
    let codeEditor = null;
    let codeEditorGutter = null;
    let codeRuntimeSelect = null;
    let paintCode = () => {};
    let statusKey = '';
    let statusParams = {};
    let statusRaw = '';
    let statusPending = false;
    let pendingFocusTarget = null;
    const phoneMedia =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(max-width: 740px)')
            : null;
    const desktopMedia =
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(min-width: 1360px)')
            : null;
    const isPhoneViewport = () => Boolean(phoneMedia && phoneMedia.matches);
    const isDesktopStudio = () =>
        desktopMedia ? desktopMedia.matches : (typeof window !== 'undefined' && window.innerWidth >= 1360);
    const hasMediaListeners = Boolean(
        phoneMedia && (typeof phoneMedia.addEventListener === 'function' || typeof phoneMedia.addListener === 'function'),
    );
    let layoutMode = null;
    let topbarObserver = null;
    let hintSheet = null;
    let phoneBar = null;
    let addButton = null;
    let hintsButton = null;
    let hintsBadge = null;
    let unsubscribePhoneMedia = () => {};
    let unsubscribeDesktopMedia = () => {};
    let resizeLayoutFallback = null;
    const pollWaiters = new Set();
    const patternDrafts = new Map();
    const codeDrafts = new Map();

    const live = () => !disposed && routeActive();

    // Visual status is readable in place; only the dedicated live region announces,
    // and only final outcomes are written to it (never the pending/running text).
    const status = el('p', { class: 'cn-game-status' });
    const statusLive = el('p', {
        class: 'cn-sr-only cn-game-status-live',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
    });
    const quota = el('p', { class: 'cn-game-quota-line' });
    const boardHost = el('div', { class: 'cn-game-board' });
    const resultHost = el('div', {
        class: isPattern
            ? 'cn-game-result cn-game-pattern-result'
            : isCode
              ? 'cn-game-result cn-game-pattern-result cn-game-code-result'
              : 'cn-game-result',
    });
    const stars = el('span', { class: 'cn-game-stars', role: 'img', 'aria-label': tg('game.stars') });
    const kicker = el('p', {
        class: 'cn-game-level-kicker',
        text: tg(kickerKey()),
    });
    const title = el('h1', {
        class: 'cn-game-level-title',
        text: problem.title ? displayGameLevelTitle({ title: problem.title, levelId }, getLocale()) : tg('game.levelFallback', { id: levelId }),
    });
    const backLabel = el('span', { class: 'cn-game-back-label', text: tg('game.backToMap') });
    const back = el('a', {
        class: 'cn-game-back',
        href: `${base}/game`,
        'aria-label': tg('game.backToMap'),
    }, [
        el('span', { class: 'cn-game-back-icon', 'aria-hidden': 'true' }, [icon('chevronLeft', { size: 20 })]),
        backLabel,
    ]);
    const controlHint = el('p', {
        class: 'cn-game-control-hint',
        id: `cn-game-control-hint-${levelId}`,
        text: tg('game.runHint'),
    });
    const note = el('p', {
        class: 'cn-game-note',
        text: tg(isPattern ? 'game.pattern.note' : isCode ? 'game.code.note' : 'game.note'),
    });

    function announceStatus(message) {
        if (!live()) return;
        statusLive.textContent = message;
    }

    function setStatus(key, params = {}, tone = '', { announce = true } = {}) {
        statusKey = key;
        statusParams = params;
        statusRaw = '';
        statusPending = !announce;
        if (live()) {
            status.textContent = key ? tg(key, params) : '';
            status.className = `cn-game-status${tone ? ` is-${tone}` : ''}`;
            if (announce) announceStatus(status.textContent);
        }
    }

    function setRawStatus(message, tone = 'crash') {
        statusKey = '';
        statusParams = {};
        statusRaw = String(message || '');
        statusPending = false;
        if (live()) {
            status.textContent = statusRaw;
            status.className = `cn-game-status${tone ? ` is-${tone}` : ''}`;
            announceStatus(statusRaw);
        }
    }

    function gameError(error) {
        if (error?.code === 'GAME_DAILY_RUN_QUOTA') return tg('game.quotaExhausted');
        if (error?.code === 'EMAIL_VERIFICATION_REQUIRED') return tg('game.emailRequired');
        if (error?.code === 'RUN_TIMEOUT') return tg('game.runTimeout');
        return errorMessage(error) || tg('game.statusFailed');
    }

    function paintQuota() {
        if (!live()) return;
        if (profile?.signedIn) {
            const used = profile.runsUsed ?? 0;
            const limit = profile.runLimit ?? 100;
            const full = tg('game.quota', { used, limit });
            quota.textContent = isSysDesign && isPhoneViewport()
                ? tg('game.quotaShort', { used, limit })
                : tg(isSysDesign ? 'game.quotaPill' : 'game.quota', { used, limit });
            quota.setAttribute('title', full);
        } else {
            const signedOut = tg('game.signedOutQuota');
            quota.textContent = signedOut;
            quota.setAttribute('title', signedOut);
        }
    }

    function currentEngineStars() {
        return Number.isSafeInteger(level.engineStars)
            ? level.engineStars
            : (Number.isSafeInteger(level.stars) ? level.stars : 0);
    }

    function paintStars() {
        if (!live()) return;
        const value = Number.isSafeInteger(level.stars) ? level.stars : 0;
        stars.textContent = starGlyphs(value);
        stars.setAttribute('aria-label', `${tg('game.stars')}: ${value}/3`);
        hintPanel?.setEngineStars(currentEngineStars());
    }

    function setControlsDisabled(disabled) {
        const unavailable =
            (isPattern && patternRuntimes.length === 0) || (isCode && codeRuntimes.length === 0);
        if (disabled) {
            const active = typeof document !== 'undefined' ? document.activeElement : null;
            pendingFocusTarget =
                active && (active === runButton || active === submitButton) ? active : null;
        }
        for (const button of [runButton, submitButton]) {
            if (!button) continue;
            button.disabled = disabled || unavailable;
            if (disabled) button.setAttribute('aria-busy', 'true');
            else button.removeAttribute('aria-busy');
        }
        if (patternRuntimeSelect) patternRuntimeSelect.disabled = disabled || unavailable;
        if (patternEditor) patternEditor.disabled = unavailable;
        if (codeRuntimeSelect) codeRuntimeSelect.disabled = disabled || unavailable;
        if (codeEditor) codeEditor.disabled = unavailable;
        if (!disabled) {
            const target = pendingFocusTarget;
            pendingFocusTarget = null;
            if (target?.isConnected && !target.disabled) {
                const active = typeof document !== 'undefined' ? document.activeElement : null;
                // Restore only when disabling dropped focus to the document body; never
                // steal focus the user deliberately moved elsewhere while pending.
                if (!active || active === document.body || active === document.documentElement) {
                    target.focus({ preventScroll: true });
                }
            }
        }
    }

    function getSource() {
        if (isPattern) {
            if (!patternEditor || patternRuntimes.length === 0) return null;
            return patternEditor.value;
        }
        if (isCode) {
            if (!codeEditor || codeRuntimes.length === 0) return null;
            return codeEditor.value;
        }
        return workbench ? workbench.getValue() : null;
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
        if (!live() || activeController) return;
        const source = getSource();
        if (source == null) return;
        if (isSysDesign) {
            if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
            workbench?.closePhonePanel?.({ restoreFocus: false });
        }
        const seq = ++runSeq;
        activeController?.abort();
        cancelPollWaits();
        const controller = new AbortController();
        activeController = controller;
        setControlsDisabled(true);
        setStatus(
            isPattern ? 'game.pattern.running' : isCode ? 'game.code.running' : 'game.running',
            {},
            'running',
            { announce: false },
        );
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
                if (resultDock) resultDock.hidden = true;
                setStatus('game.statusFailed', {}, 'crash');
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
            } else if (isCode) {
                renderCodeResult(resultHost, record, problem, nextLevelInfo);
            } else {
                workbench.renderSimulationResult(resultHost, record, { nextLevel: nextLevelInfo });
            }
            if (resultDock && resultHost.childNodes.length) {
                resultDock.hidden = false;
                setResultDockCollapsed(false);
                // Desktop hints float above the result dock; collapse any open
                // hint panel so the fresh verdict is not hidden behind it.
                if (isSysDesign && !isPhoneViewport()) hintPanel?.collapseAll?.();
            }
            if (purpose === 'submit' && record?.verdict === 'AC' && Number.isSafeInteger(record?.stars)) {
                const solutionCap = Array.isArray(level.hintTiers) && level.hintTiers.includes('solution');
                level.engineStars = record.stars;
                level.stars = solutionCap ? Math.min(record.stars, 1) : record.stars;
            } else if (purpose === 'submit' && record?.verdict === 'AC' && isCode) {
                // Code verdict DTOs keep their existing starless contract; the game map
                // remains the authoritative presentation source for the awarded stars.
                try {
                    const nextMap = await api('/game/map', undefined, { signal: controller.signal });
                    const updated = Array.isArray(nextMap?.levels)
                        ? nextMap.levels.find((entry) => String(entry.levelId) === String(levelId))
                        : null;
                    if (live() && seq === runSeq && Number.isSafeInteger(updated?.stars)) {
                        level.stars = updated.stars;
                        if (Number.isSafeInteger(updated.engineStars)) level.engineStars = updated.engineStars;
                    }
                } catch {
                    // The stars stay at their previous value until the next map read.
                }
            }
            paintStars();
            if (isPattern) {
                setStatus(
                    record?.verdict === 'AC' ? 'game.pattern.statusPassed' : 'game.pattern.statusFailed',
                    {},
                    record?.verdict === 'AC' ? 'ok' : 'crash',
                );
            } else if (isCode) {
                setStatus(
                    record?.verdict === 'AC' ? 'game.code.statusPassed' : 'game.code.statusFailed',
                    {},
                    record?.verdict === 'AC' ? 'ok' : 'crash',
                );
            } else {
                setStatus(
                    record?.verdict === 'AC' ? 'game.statusHeld' : 'game.statusCrashed',
                    {},
                    record?.verdict === 'AC' ? 'ok' : 'crash',
                );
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
        // Server returns the post-cap projection for the level; keep the cap fallback for older responses.
        if (Number.isSafeInteger(result?.stars)) level.stars = result.stars;
        else if (result?.capped) level.stars = Math.min(Number.isSafeInteger(level.stars) ? level.stars : 0, 1);
        paintStars();
        return result;
    }

    hintPanel = createHintPanel({
        initialTiers: level.hintTiers,
        engineStars: currentEngineStars(),
        hints: buildHintContent(problem, getLocale()),
        onOpen: openHint,
        onError: (error) => setRawStatus(gameError(error)),
        onChange: () => syncHintsBadge(),
    });

    let controls = null;
    let briefTitleEl = null;
    let briefDiffEl = null;
    let briefSummaryStatusEl = null;
    let briefToggleLabelEl = null;
    let briefTopicsEl = null;
    let briefBodyEl = null;
    let briefExtraSlot = null;
    let hudSlot = null;
    let briefSection = null;
    let briefBarEl = null;
    let briefBodyWrap = null;
    let briefToggleBtn = null;
    let briefExpanded = true;
    let resultDock = null;
    let resultDockToggleBtn = null;
    let resultDockCloseBtn = null;
    let restoredDraft = false;

    const prevNavLink = prevLevel
        ? el('a', {
              class: 'cn-game-nav-btn',
              href: `${base}/game/level/${encodeURIComponent(prevLevel.levelId)}`,
              'aria-label': tg('game.nav.prevAria', { title: prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId }) }),
              title: prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId }),
              text: tg('game.nav.prev', { id: prevLevel.levelId }),
          })
        : null;
    const nextNavLink = nextLevel
        ? el('a', {
              class: 'cn-game-nav-btn',
              href: `${base}/game/level/${encodeURIComponent(nextLevel.levelId)}`,
              'aria-label': tg('game.nav.nextAria', { title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }) }),
              title: nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId }),
              text: tg('game.nav.next', { id: nextLevel.levelId }),
          })
        : null;
    const navProgressEl = currentIdx >= 0 && pillarLevels.length > 0
        ? el('span', {
              class: 'cn-game-nav-progress',
              text: tg('game.nav.progress', { index: currentIdx + 1, total: pillarLevels.length }),
          })
        : null;
    const levelNav = (prevNavLink || nextNavLink || navProgressEl)
        ? el('nav', {
              class: 'cn-game-level-nav',
              'aria-label': tg('game.mapAria'),
          }, [prevNavLink, navProgressEl, nextNavLink].filter(Boolean))
        : null;

    function paintBrief() {
        if (!briefSection) return;
        const loc = getLocale();
        const rawStatement = localizedProblemText(problem.statement, loc);
        const rawBrief = typeof problem.systemDesign?.scenarioBrief === 'string'
            ? problem.systemDesign.scenarioBrief.trim()
            : localizedProblemText(problem.systemDesign?.scenarioBrief, loc);
        const bodyText = rawStatement || rawBrief || tg('game.hint.noStatement');
        if (briefTitleEl) briefTitleEl.textContent = tg('game.brief.title');
        if (briefToggleBtn) briefToggleBtn.setAttribute('aria-label', tg('game.brief.toggleAria'));
        if (briefDiffEl) {
            const diff = problem.difficulty || level.difficulty || '';
            briefDiffEl.textContent = difficultyLabel(diff);
            briefDiffEl.className = `cn-game-brief-diff${diff ? ` is-${diff}` : ''}`;
            briefDiffEl.hidden = !diff;
        }
        if (briefTopicsEl) {
            const topics = (Array.isArray(level.topics) && level.topics.length ? level.topics : (problem.tags || [])).slice(0, 4);
            briefTopicsEl.replaceChildren(...topics.map((topic) =>
                el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic, loc) }),
            ));
            briefTopicsEl.hidden = topics.length === 0;
        }
        if (briefBodyEl) briefBodyEl.replaceChildren(markdown(bodyText));
    }

    function setBriefExpanded(next) {
        briefExpanded = Boolean(next);
        if (!briefSection || !briefBodyWrap || !briefToggleBtn) return;
        briefBodyWrap.hidden = !briefExpanded;
        briefSection.classList.toggle('is-collapsed', !briefExpanded);
        briefToggleBtn.setAttribute('aria-expanded', String(briefExpanded));
    }

    function setResultDockCollapsed(collapsed) {
        if (!resultDock || !resultDockToggleBtn) return;
        resultDock.classList.toggle('is-collapsed', Boolean(collapsed));
        resultDockToggleBtn.setAttribute('aria-expanded', String(!collapsed));
    }

    const onGoalsKeydown = (event) => {
        if (isPattern || isCode || !briefSection) return;
        if (typeof document !== 'undefined' && document.body?.classList?.contains('cn-modal-open')) return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        if (event.key !== 'k' && event.key !== 'K') return;
        const target = event.target;
        if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || ''))) return;
        event.preventDefault();
        setBriefExpanded(!briefExpanded);
    };
    window.addEventListener('keydown', onGoalsKeydown);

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
                patternDrafts.set(runtime, patternEditor.value);
                runtime = next;
                patternEditor.value = patternDrafts.has(runtime) ? patternDrafts.get(runtime) : starterFor(runtime);
                patternDrafts.set(runtime, patternEditor.value);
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
            patternDrafts.set(runtime, starterFor(runtime));
            patternEditor.value = patternDrafts.get(runtime);
        } else {
            patternEditor.value = '';
        }
        patternEditor.addEventListener('input', () => {
            if (!patternRuntimes.length) return;
            patternDrafts.set(runtime, patternEditor.value);
        });
        patternEditor.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            if (event.shiftKey) submit('submit');
            else submit('run');
        });
        patternEditorGutter = attachCodeEditorGutter({
            textarea: patternEditor,
            runtimeId: () => runtime,
            commentPrefix: () => commentPrefixForRuntime(runtime),
            onInput: () => {
                if (patternRuntimes.length) patternDrafts.set(runtime, patternEditor.value);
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
            class: 'cn-button',
            'data-action': 'game-run',
            'aria-describedby': controlHint.id,
            text: tg('game.pattern.run'),
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-submit',
            'aria-describedby': controlHint.id,
            text: tg('game.pattern.submit'),
            onclick: () => submit('submit'),
        });
        if (patternRuntimes.length === 0) {
            runButton.disabled = true;
            submitButton.disabled = true;
        }
        const toolbar = el('div', { class: 'cn-game-pattern-toolbar' }, [
            runtimeField,
            el('div', { class: 'cn-game-pattern-actions' }, [runButton, submitButton]),
            controlHint,
        ]);

        patternPanel = el('section', {
            class: 'cn-game-pattern-panel',
            'aria-labelledby': patternTitle.id,
        }, [
            el('div', { class: 'cn-game-arena-brief' }, [
                patternMeta,
                patternTitle,
                patternExplainer,
                el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody]),
                editorialNote,
                el('div', { class: 'cn-game-pattern-section' }, [blueprintDetails]),
            ]),
            el('div', { class: 'cn-game-arena-studio cn-game-pattern-studio' }, [
                unavailable,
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
            if (runButton) runButton.textContent = tg('game.pattern.run');
            if (submitButton) submitButton.textContent = tg('game.pattern.submit');
            controlHint.textContent = tg('game.runHint');
            const statementText = localizedProblemText(problem.statement, getLocale());
            statementBody.replaceChildren(markdown(statementText || tg('game.hint.noStatement')));
        };
    } else if (isCode) {
        const codeHeadingId = `cn-game-code-title-${levelId}`;
        const runtimeStorageKey = `codenavi:game:code:runtime:${levelId}`;
        if (codeRuntimes.length) {
            try {
                const preferredRuntime = localStorage.getItem(runtimeStorageKey);
                if (codeRuntimes.includes(preferredRuntime)) runtime = preferredRuntime;
            } catch {
                // Runtime preference is optional; fall back to the first available runtime.
            }
        }
        const codeMeta = el('div', { class: 'cn-game-pattern-meta cn-game-code-meta' });
        const codeHeading = el('h2', { class: 'cn-game-pattern-title cn-game-code-title', id: codeHeadingId });
        const workspaceLink = el('a', {
            class: 'cn-back cn-game-code-workspace-link',
            href: `${base}/problems/${encodeURIComponent(levelId)}`,
        });
        const statementHeading = el('h3', { class: 'cn-game-pattern-section-title' });
        const statementBody = el('div', { class: 'cn-game-pattern-statement cn-game-code-statement' });
        const runtimeLabelEl = el('span', { class: 'cn-game-pattern-runtime-label' });
        const draftKeyFor = (runtimeId) => gameCodeDraftKey({
            session: clientState.session,
            levelId,
            revisionId: problem.revisionId ?? level.revisionId,
            runtimeId,
        });
        const readCodeDraft = (runtimeId) => readGameDraft(draftKeyFor(runtimeId));
        const persistCodeDraft = () => {
            if (!codeEditor || !codeRuntimes.includes(runtime)) return;
            // Storage is a convenience only; editing never depends on it.
            writeGameDraft(draftKeyFor(runtime), codeEditor.value);
        };
        const starterForRuntime = (runtimeId) => String(problem.starterCode?.[runtimeId] ?? '');
        const restoreCodeDraft = (runtimeId) => {
            const saved = readCodeDraft(runtimeId);
            return saved !== null && saved !== '' ? saved : starterForRuntime(runtimeId);
        };

        codeRuntimeSelect = el('select', {
            class: 'cn-select cn-game-pattern-runtime cn-game-code-runtime',
            id: `cn-game-code-runtime-${levelId}`,
            'data-action': 'game-code-runtime',
            disabled: codeRuntimes.length === 0,
            onchange: () => {
                const next = codeRuntimeSelect.value;
                if (!codeRuntimes.includes(next) || !codeEditor) return;
                codeDrafts.set(runtime, codeEditor.value);
                persistCodeDraft();
                runtime = next;
                try {
                    localStorage.setItem(runtimeStorageKey, runtime);
                } catch {
                    // Storage is a convenience only; runtime switching still works.
                }
                codeEditor.value = codeDrafts.has(runtime) ? codeDrafts.get(runtime) : restoreCodeDraft(runtime);
                codeDrafts.set(runtime, codeEditor.value);
                codeEditorGutter?.sync();
            },
        }, codeRuntimes.length
            ? codeRuntimes.map((runtimeId) => el('option', {
                  value: runtimeId,
                  text: RUNTIME_LABELS[runtimeId] || runtimeId,
                  selected: runtimeId === runtime,
              }))
            : [el('option', { value: '', text: tg('game.code.noRuntimeOption'), selected: true })]);
        const runtimeField = el('label', { class: 'cn-game-pattern-runtime-field', htmlFor: codeRuntimeSelect.id }, [
            runtimeLabelEl,
            codeRuntimeSelect,
        ]);

        codeEditor = el('textarea', {
            class: 'cn-game-pattern-editor cn-game-code-editor',
            spellcheck: false,
            wrap: 'off',
            disabled: codeRuntimes.length === 0,
        });
        let restoredCodeDraft = false;
        if (codeRuntimes.length) {
            runtime = codeRuntimes.includes(runtime) ? runtime : codeRuntimes[0];
            codeRuntimeSelect.value = runtime;
            for (const runtimeId of codeRuntimes) {
                const saved = readCodeDraft(runtimeId);
                const value = saved !== null && saved !== '' ? saved : starterForRuntime(runtimeId);
                codeDrafts.set(runtimeId, value);
                if (saved !== null && saved !== '' && saved !== starterForRuntime(runtimeId)) {
                    restoredCodeDraft = true;
                }
            }
            codeEditor.value = codeDrafts.get(runtime) || '';
        } else {
            codeEditor.value = '';
        }
        codeEditor.addEventListener('input', () => {
            if (!codeRuntimes.length) return;
            codeDrafts.set(runtime, codeEditor.value);
            persistCodeDraft();
        });
        codeEditor.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            if (event.shiftKey) submit('submit');
            else submit('run');
        });
        codeEditorGutter = attachCodeEditorGutter({
            textarea: codeEditor,
            runtimeId: () => runtime,
            commentPrefix: () => commentPrefixForRuntime(runtime),
            onInput: () => {
                if (!codeRuntimes.length) return;
                codeDrafts.set(runtime, codeEditor.value);
                persistCodeDraft();
            },
            runtimeLabel: () => (runtime ? RUNTIME_LABELS[runtime] || runtime : ''),
        });
        const editorWrap = el('div', { class: 'cn-game-pattern-editor-wrap cn-game-code-editor-wrap' }, [
            codeEditorGutter.surface,
            codeEditorGutter.statusBar,
        ]);
        const codeUnavailable = el('p', {
            class: 'cn-game-pattern-unavailable cn-game-code-unavailable',
            role: 'note',
            hidden: codeRuntimes.length > 0,
        });
        runButton = el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-run',
            'aria-describedby': controlHint.id,
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-submit',
            'aria-describedby': controlHint.id,
            onclick: () => submit('submit'),
        });
        if (codeRuntimes.length === 0) {
            runButton.disabled = true;
            submitButton.disabled = true;
        }
        const toolbar = el('div', { class: 'cn-game-pattern-toolbar cn-game-code-toolbar' }, [
            runtimeField,
            el('div', { class: 'cn-game-pattern-actions' }, [runButton, submitButton]),
            controlHint,
        ]);
        codePanel = el('section', {
            class: 'cn-game-pattern-panel cn-game-code-panel',
            'aria-labelledby': codeHeadingId,
        }, [
            el('div', { class: 'cn-game-arena-brief' }, [
                codeMeta,
                el('div', { class: 'cn-game-code-head-row' }, [codeHeading, workspaceLink]),
                el('div', { class: 'cn-game-pattern-section' }, [statementHeading, statementBody]),
            ]),
            el('div', { class: 'cn-game-arena-studio cn-game-pattern-studio cn-game-code-studio' }, [
                codeUnavailable,
                toolbar,
                editorWrap,
                resultHost,
            ]),
        ]);
        if (restoredCodeDraft) setStatus('game.code.draftRestored', {}, 'running');

        paintCode = () => {
            const locale = getLocale();
            const isSql = problem.mode === 'sql_query';
            const difficulty = problem.difficulty || level.difficulty || '';
            const topics = (Array.isArray(level.topics) && level.topics.length ? level.topics : (problem.tags || []))
                .slice(0, 3)
                .map((topic) => el('span', { class: 'cn-game-topic', text: gameTopicLabel(topic, locale) }));
            codeMeta.replaceChildren(
                ...[
                    el('span', { class: 'cn-game-badge', text: MODE_LABELS[problem.mode] || problem.mode }),
                    difficulty ? el('span', { class: 'cn-game-badge muted', text: difficultyLabel(difficulty) }) : null,
                    ...topics,
                ].filter(Boolean),
            );
            codeHeading.textContent = tg(isSql ? 'game.code.heading.sql' : 'game.code.heading.algorithm');
            statementHeading.textContent = tg('game.code.statement');
            runtimeLabelEl.textContent = tg(isSql ? 'game.code.language.sql' : 'game.code.language.algorithm');
            codeRuntimeSelect.setAttribute('aria-label', tg(isSql ? 'game.code.language.sql' : 'game.code.language.algorithm'));
            codeEditor.setAttribute('aria-label', tg('game.code.editorAria'));
            workspaceLink.textContent = tg('game.code.openWorkspace');
            codeUnavailable.textContent = tg('game.code.unavailable');
            if (runButton) runButton.textContent = tg('game.run');
            if (submitButton) submitButton.textContent = tg('game.submit');
            controlHint.textContent = tg('game.runHint');
            const statementText = localizedProblemText(problem.statement, locale);
            statementBody.replaceChildren(markdown(statementText || tg('game.hint.noStatement')));
        };
    } else {
        runButton = el('button', {
            type: 'button',
            class: 'cn-button primary',
            'data-action': 'game-run',
            'aria-describedby': controlHint.id,
            title: tg('game.runTitle'),
            text: tg('game.run'),
            onclick: () => submit('run'),
        });
        submitButton = el('button', {
            type: 'button',
            class: 'cn-button',
            'data-action': 'game-submit',
            'aria-describedby': controlHint.id,
            title: tg('game.submitTitle'),
            text: tg('game.submit'),
            onclick: () => submit('submit'),
        });
        controls = el('div', { class: 'cn-game-controls' }, [runButton, submitButton]);

        briefExpanded = typeof window === 'undefined' || isDesktopStudio();
        briefTitleEl = el('span', { class: 'cn-game-brief-title', text: tg('game.brief.title') });
        briefDiffEl = el('span', { class: 'cn-game-brief-diff' });
        briefSummaryStatusEl = el('div', { class: 'cn-game-brief-summary-status' });
        briefTopicsEl = el('div', { class: 'cn-game-brief-topics' });
        briefBodyEl = el('div', { class: 'cn-game-brief-body' });
        briefExtraSlot = el('div', { class: 'cn-game-brief-extra' });
        hudSlot = el('div', { class: 'cn-game-hud-telemetry' });
        briefToggleBtn = el('button', {
            type: 'button',
            class: 'cn-game-brief-toggle',
            'aria-label': tg('game.brief.toggleAria'),
            'aria-expanded': String(briefExpanded),
            onclick: () => setBriefExpanded(!briefExpanded),
        }, [
            el('kbd', { class: 'cn-game-kbd', text: 'K', 'aria-hidden': 'true' }),
            el('span', { class: 'cn-game-brief-chevron', 'aria-hidden': 'true' }, [gameGlyphSvg('chevronDown', 15)]),
        ]);
        briefBodyWrap = el('div', { class: 'cn-game-brief-body-wrap', hidden: !briefExpanded }, [
            briefBodyEl,
            briefExtraSlot,
            briefTopicsEl,
        ]);
        briefBarEl = el('div', {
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
        briefSection = el('section', {
            class: `cn-game-brief cn-game-goals${briefExpanded ? '' : ' is-collapsed'}`,
            'aria-label': tg('game.brief.title'),
        }, [
            briefBarEl,
            briefSummaryStatusEl,
            briefBodyWrap,
        ]);
        paintBrief();

        let initialTopology = null;
        try {
            const savedDraft = readGameDraft(draftStorageKey());
            if (savedDraft) {
                const parsed = JSON.parse(savedDraft);
                const check = validateLocalTopology(parsed, problem.systemDesign?.allowedComponents);
                if (check.valid) {
                    initialTopology = parsed;
                    restoredDraft = true;
                }
            }
        } catch {}

        resultDockToggleBtn = el('button', {
            type: 'button',
            class: 'cn-game-result-dock-toggle',
            text: tg('game.runSummary.details'),
            'aria-expanded': 'true',
            onclick: () => setResultDockCollapsed(!resultDock?.classList.contains('is-collapsed')),
        });
        resultDockCloseBtn = el('button', {
            type: 'button',
            class: 'cn-game-result-dock-close',
            'aria-label': tg('game.runSummary.close'),
            text: '×',
            onclick: () => setResultDockCollapsed(true),
        });
        resultDock = el('div', { class: 'cn-game-result-dock', hidden: true }, [
            el('div', { class: 'cn-game-result-dock-bar' }, [resultDockToggleBtn, resultDockCloseBtn]),
            resultHost,
        ]);

        addButton = el('button', {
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
                if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
                workbench?.openPhonePanel?.('palette', { opener: addButton });
            },
        }, [
            el('span', { class: 'cn-phone-bar-icon', 'aria-hidden': 'true', text: '+' }),
        ]);
        hintsBadge = el('span', { class: 'cn-phone-hints-badge', 'aria-hidden': 'true' });
        hintsButton = el('button', {
            type: 'button',
            class: 'cn-phone-bar-btn cn-phone-bar-hints',
            'data-action': 'game-open-hints',
            'aria-label': tg('game.hintsTitle'),
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            'aria-controls': 'cn-game-phone-hints',
            title: tg('game.hintsTitle'),
            onclick: () => openHintsSheet(),
        }, [
            el('span', { class: 'cn-phone-bar-icon', 'aria-hidden': 'true' }, [gameGlyphSvg('bulb', 20)]),
            hintsBadge,
        ]);
        phoneBar = el('div', { class: 'cn-game-phone-bar' }, [addButton, hintsButton]);

        workbench = createSysDesignWorkbench({
            problem,
            getLocale,
            layoutMode: 'game',
            hudSlot,
            leftRailTopSlot: briefSection,
            briefSlot: null,
            briefSummaryStatusSlot: briefSummaryStatusEl,
            briefExtraSlot,
            resultSlot: resultDock,
            initialTopology,
            onChange: (json) => {
                writeGameDraft(draftStorageKey(), json);
            },
            onResetStarter: () => {
                removeGameDraft(draftStorageKey());
            },
            onRun: () => submit('run'),
            onSubmit: () => submit('submit'),
            onPhonePanelChange: (panel) => {
                if (addButton) addButton.setAttribute('aria-expanded', String(panel === 'palette'));
            },
            storageKey: `game:${levelId}`,
        });
        boardHost.append(workbench.root);
        // The quota element is placed by applyPhoneLayout(): compact pill in
        // the desktop HUD, subbar line on tablet/code/pattern, goal body on phone.
        if (restoredDraft) {
            setStatus('game.draftRestored', {}, 'running');
        }
    }

    if (!isPattern) {
        title.setAttribute('title', problem.title || tg('game.levelFallback', { id: levelId }));
    }
    const titleRow = el('div', { class: 'cn-game-level-title-row' }, [
        back,
        el('div', { class: 'cn-game-level-name-wrap' }, [
            !isSysDesign ? kicker : null,
            title,
        ].filter(Boolean)),
        stars,
        isSysDesign ? levelNav : null,
    ].filter(Boolean));
    const headRight = el('div', { class: 'cn-game-level-head-right' }, [
        !isSysDesign ? levelNav : null,
        isSysDesign && controls ? controls : null,
    ].filter(Boolean));
    const header = el('header', { class: `cn-game-level-head${isSysDesign ? ' is-studio-hud' : ''}` }, [
        titleRow,
        isSysDesign && hudSlot ? hudSlot : null,
        headRight,
    ].filter(Boolean));
    const subBar = el('div', { class: `cn-game-subbar${isSysDesign ? ' is-below-board' : ''}` }, [
        quota,
        status,
        statusLive,
        isSysDesign ? controlHint : null,
    ].filter(Boolean));
    const node = el('section', {
        class: `cn-game cn-game-level${
            isPattern ? ' cn-game-level-pattern' : isCode ? ' cn-game-level-code' : ' cn-game-level-studio'
        }`,
        role: 'region',
        'aria-label': problem.title || tg('game.levelFallback', { id: levelId }),
    }, isPattern
        ? [header, subBar, patternPanel, hintPanel.root, note]
        : isCode
          ? [header, subBar, codePanel, note]
          : [header, boardHost, subBar, phoneBar, hintPanel.root, note].filter(Boolean));

    function syncHintsBadge() {
        if (!hintsBadge || !hintPanel) return;
        const count = typeof hintPanel.getOpenedTiers === 'function' ? hintPanel.getOpenedTiers().length : 0;
        hintsBadge.textContent = count > 0 ? String(count) : '';
        if (hintsButton) {
            const label = tg('game.hintsTitle');
            hintsButton.setAttribute('aria-label', count > 0 ? `${label} (${count}/3)` : label);
        }
    }

    function openHintsSheet() {
        if (!isSysDesign || !isPhoneViewport() || !hintSheet || !hintsButton) return;
        workbench?.closePhonePanel?.({ restoreFocus: false });
        if (hintSheet.isOpen()) return;
        hintSheet.body.replaceChildren(hintPanel.root);
        hintsButton.setAttribute('aria-expanded', 'true');
        syncHintsBadge();
        hintSheet.open({
            opener: hintsButton,
            focus: hintPanel.root.querySelector('.cn-game-hint:not([disabled])'),
        });
    }

    function applyPhoneLayout(force = false) {
        if (!isSysDesign) return;
        const phone = isPhoneViewport();
        const desktop = !phone && isDesktopStudio();
        const mode = phone ? 'phone' : desktop ? 'desktop' : 'tablet';
        if (!force && mode === layoutMode) return;
        layoutMode = mode;
        if (phone) {
            setBriefExpanded(false);
            if (briefSummaryStatusEl && briefBarEl && briefToggleBtn) {
                briefBarEl.insertBefore(briefSummaryStatusEl, briefToggleBtn);
            }
            if (hudSlot && briefBarEl && briefToggleBtn) {
                briefBarEl.insertBefore(hudSlot, briefToggleBtn);
            }
            if (quota && briefBodyWrap && quota.parentElement !== briefBodyWrap) {
                briefBodyWrap.insertBefore(quota, briefBodyWrap.firstChild);
            }
            if (levelNav && briefBodyWrap && levelNav.parentElement !== briefBodyWrap) {
                briefBodyWrap.append(levelNav);
            }
            if (controls && phoneBar && controls.parentElement !== phoneBar) {
                phoneBar.append(controls);
            }
            syncHintsBadge();
        } else {
            if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
            workbench?.closePhonePanel?.({ restoreFocus: false });
            if (hudSlot && header && headRight) {
                header.insertBefore(hudSlot, headRight);
            }
            if (quota && subBar) {
                if (desktop && hudSlot) {
                    if (quota.parentElement !== hudSlot) hudSlot.append(quota);
                } else if (quota.parentElement !== subBar) {
                    subBar.insertBefore(quota, status);
                }
            }
            if (briefSummaryStatusEl && briefSection && briefBodyWrap) {
                briefSection.insertBefore(briefSummaryStatusEl, briefBodyWrap);
            }
            if (controls && headRight && controls.parentElement !== headRight) {
                headRight.append(controls);
            }
            if (levelNav) {
                if (desktop && headRight && controls) {
                    if (levelNav.parentElement !== headRight || levelNav.nextSibling !== controls) {
                        headRight.insertBefore(levelNav, controls);
                    }
                } else if (titleRow && levelNav.parentElement !== titleRow) {
                    titleRow.append(levelNav);
                }
            }
            setBriefExpanded(desktop);
        }
        syncHintsBadge();
        paintQuota();
    }

    function onPhoneMediaChange() {
        applyPhoneLayout();
    }

    function syncTopOffset() {
        if (!isSysDesign || !node) return;
        const topbar = document.querySelector('.cn-topbar');
        const height = topbar ? Math.ceil(topbar.getBoundingClientRect().height) : 147;
        node.style.setProperty('--cn-game-top-offset', `${height}px`);
    }

    if (isSysDesign) {
        hintSheet = createPhoneSheet({
            id: 'cn-game-phone-hints',
            title: tg('game.hintsTitle'),
            closeLabel: tg('game.phone.closePanel'),
            onClose: () => {
                if (hintSheet && hintPanel.root.parentElement === hintSheet.body) {
                    hintSheet.body.replaceChildren();
                }
                if (hintPanel.root.parentElement !== node) node.insertBefore(hintPanel.root, note);
                if (hintsButton) hintsButton.setAttribute('aria-expanded', 'false');
                syncHintsBadge();
            },
        });
        node.append(hintSheet.root);
        if (workbench?.phoneSheets) node.append(workbench.phoneSheets);
    }

    if (isPattern) paintPattern();
    if (isCode) paintCode();
    paintQuota();
    paintStars();
    if (isSysDesign) {
        applyPhoneLayout(true);
        syncTopOffset();
        const topbar = document.querySelector('.cn-topbar');
        if (topbar && typeof ResizeObserver === 'function') {
            topbarObserver = new ResizeObserver(() => syncTopOffset());
            // Observe the border box so skin border-width changes (1px -> 2px
            // in Sketch) also refresh the measured site topbar height.
            topbarObserver.observe(topbar, { box: 'border-box' });
        }
        window.addEventListener('resize', syncTopOffset);
        unsubscribePhoneMedia = subscribeMedia('(max-width: 740px)', onPhoneMediaChange);
        unsubscribeDesktopMedia = subscribeMedia('(min-width: 1360px)', onPhoneMediaChange);
        if (!hasMediaListeners) {
            resizeLayoutFallback = () => applyPhoneLayout();
            window.addEventListener('resize', resizeLayoutFallback);
        }
        syncHintsBadge();
    }
    if (live()) main.replaceChildren(node);

    function refresh() {
        if (!live()) return;
        if (isSysDesign) {
            // Close phone sheets before relabeling/rerendering so the hint,
            // palette and inspector nodes return to their home slots first.
            if (hintSheet?.isOpen()) hintSheet.close({ restoreFocus: false });
            workbench?.closePhonePanel?.({ restoreFocus: false });
        }
        const localizedTitle = localizedLevelTitle();
        document.title = `${localizedTitle} — CodeNavi`;
        title.textContent = localizedTitle;
        if (isSysDesign) title.setAttribute('title', localizedTitle);
        kicker.textContent = tg(kickerKey());
        backLabel.textContent = tg('game.backToMap');
        back.setAttribute('aria-label', tg('game.backToMap'));
        if (isSysDesign) {
            if (runButton) {
                runButton.textContent = tg('game.run');
                runButton.setAttribute('title', tg('game.runTitle'));
            }
            if (submitButton) {
                submitButton.textContent = tg('game.submit');
                submitButton.setAttribute('title', tg('game.submitTitle'));
            }
            controlHint.textContent = tg('game.runHint');
            if (resultDockToggleBtn) resultDockToggleBtn.textContent = tg('game.runSummary.details');
            if (resultDockCloseBtn) resultDockCloseBtn.setAttribute('aria-label', tg('game.runSummary.close'));
            if (addButton) {
                addButton.setAttribute('aria-label', tg('game.phone.add'));
                addButton.setAttribute('title', tg('game.phone.add'));
            }
            if (hintsButton) {
                hintsButton.setAttribute('aria-label', tg('game.hintsTitle'));
                hintsButton.setAttribute('title', tg('game.hintsTitle'));
            }
            hintSheet?.setTitle(tg('game.hintsTitle'));
            hintSheet?.setCloseLabel(tg('game.phone.closePanel'));
        }
        note.textContent = tg(isPattern ? 'game.pattern.note' : isCode ? 'game.code.note' : 'game.note');
        paintQuota();
        paintStars();
        hintPanel.setHints(buildHintContent(problem, getLocale()));
        if (prevNavLink && prevLevel) {
            const pTitle = prevLevel.title || tg('game.levelFallback', { id: prevLevel.levelId });
            prevNavLink.textContent = tg('game.nav.prev', { id: prevLevel.levelId });
            prevNavLink.setAttribute('aria-label', tg('game.nav.prevAria', { title: pTitle }));
        }
        if (nextNavLink && nextLevel) {
            const nTitle = nextLevel.title || tg('game.levelFallback', { id: nextLevel.levelId });
            nextNavLink.textContent = tg('game.nav.next', { id: nextLevel.levelId });
            nextNavLink.setAttribute('aria-label', tg('game.nav.nextAria', { title: nTitle }));
        }
        if (navProgressEl && currentIdx >= 0 && pillarLevels.length > 0) {
            navProgressEl.textContent = tg('game.nav.progress', { index: currentIdx + 1, total: pillarLevels.length });
        }
        if (levelNav) levelNav.setAttribute('aria-label', tg('game.mapAria'));
        if (isSysDesign) paintBrief();
        if (isPattern) {
            paintPattern();
            blueprint?.refresh?.();
        }
        if (isCode) paintCode();
        const nextStatusText = statusKey ? tg(statusKey, statusParams) : statusRaw;
        status.textContent = nextStatusText;
        if (!statusPending && nextStatusText && nextStatusText !== statusLive.textContent) {
            statusLive.textContent = nextStatusText;
        }
        // The board instance and its topology/positions are intentionally kept.
        workbench?.refresh?.();
        syncHintsBadge();
    }

    return {
        refresh,
        dispose() {
            if (disposed) return;
            disposed = true;
            window.removeEventListener('keydown', onGoalsKeydown);
            window.removeEventListener('resize', syncTopOffset);
            unsubscribePhoneMedia();
            unsubscribeDesktopMedia();
            unsubscribePhoneMedia = () => {};
            unsubscribeDesktopMedia = () => {};
            if (resizeLayoutFallback) {
                window.removeEventListener('resize', resizeLayoutFallback);
                resizeLayoutFallback = null;
            }
            topbarObserver?.disconnect();
            topbarObserver = null;
            pendingFocusTarget = null;
            runSeq += 1;
            activeController?.abort();
            activeController = null;
            cancelPollWaits();
            hintSheet?.dispose();
            hintPanel.dispose();
            patternEditorGutter?.dispose();
            patternEditorGutter = null;
            codeEditorGutter?.dispose();
            codeEditorGutter = null;
            blueprint?.dispose?.();
            blueprint = null;
            workbench?.dispose?.();
        },
    };
}