/**
 * Workspace editor toolbar, preferences, stopwatch timer, and F1 IDE hooks
 * (ide-history, compile-diagnostics, custom-tests). Split from ./workspace-view.mjs (P10 / OVL-07).
 */
import { el, button, storage } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { icon } from '../../core/ui/icons.mjs';
import { loadSettings, saveSettings, FONT_SIZE_MIN, FONT_SIZE_MAX } from '../../domain/editor-settings.mjs';
import { HISTORY_LAYERS, MAX_SNAPSHOT_BYTES } from '../../domain/ide-history.mjs';
import { mapDiagnostics, ceSummary, isStale } from '../../domain/compile-diagnostics.mjs';
import { createList, addCase, inputBytes } from '../../domain/custom-tests.mjs';
import { createTestcasePanel } from './testcase-panel.mjs';
import { formatElapsed, clampInt } from './workspace-utils.mjs';

export const WORKSPACE_IDE_CAPABILITIES = Object.freeze({
    historyLayers: HISTORY_LAYERS,
    maxSnapshotBytes: MAX_SNAPSHOT_BYTES,
    mapDiagnostics,
    ceSummary,
    isStale,
    createCustomTestList: createList,
    addCustomTestCase: addCase,
    customInputBytes: inputBytes,
});

/**
 * Console Testcase mount point (BUG-UI-02 / BUG-UI-11).
 *
 * The controller mounts `panel.element` as the console `Testcase` pane and
 * drives the single run button through
 * `createWorkspaceLayoutController({ testcasePanel, runButton })`.
 * Pass the pane's existing `customInput` textarea as `textarea` so the
 * `.cn-custom-input` / `#cn-custom-input` draft contract keeps pointing at one
 * element (the active case), instead of creating a second one.
 *
 * Wiring (all inside the workspace view, no other module touched):
 *   const testcase = createWorkspaceTestcasePanel({ problem, scope, textarea: customInput, ... });
 *   layout = createWorkspaceLayoutController({ ..., testcasePanel: testcase, runButton: run });
 */
export function createWorkspaceTestcasePanel({
    problem,
    scope,
    textarea = null,
    list = null,
    onChange,
    onIntentChange,
    onRelabel = null,
    signal,
} = {}) {
    const panel = createTestcasePanel({ problem, scope, textarea, list, onChange, onIntentChange, onRelabel, signal });
    return {
        ...panel,
        /** Insert the panel into a console host; returns the panel element. */
        mount: (host) => {
            if (host) host.append(panel.element);
            return panel.element;
        },
    };
}

export function createWorkspaceEditorToolbar({
    app,
    clientState,
    isSysDesign,
    textarea,
    getMonacoRef,
    getEditorGutter,
    getLayout,
    copyText,
    tx,
    attrTx,
    onRelabel,
}) {
    const editorOwnerKey = clientState.session?.user?.id
        ? `${clientState.session.domainId || 'default'}:user:${clientState.session.user.id}`
        : 'guest';
    const editorUiKey = `codenavi:editor-ui:1:${encodeURIComponent(editorOwnerKey)}`;
    const loadedSettingsResult = loadSettings(storage, editorOwnerKey);
    const loadedSettings = loadedSettingsResult.settings;
    const legacyGuestFont =
        loadedSettingsResult.source === 'defaults' && editorOwnerKey === 'guest'
            ? storage.get('codenavi.editor.fontSize')
            : null;
    let savedEditorUi = {};
    try {
        const rawUi = storage.get(editorUiKey);
        const parsedUi = rawUi ? JSON.parse(rawUi) : null;
        if (parsedUi && typeof parsedUi === 'object' && !Array.isArray(parsedUi)) {
            savedEditorUi = parsedUi;
        }
    } catch {
        savedEditorUi = {};
    }
    const editorPrefs = {
        fontSize: clampInt(legacyGuestFont ?? loadedSettings.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, 14),
        zen:
            savedEditorUi.zen !== undefined
                ? savedEditorUi.zen === true
                : editorOwnerKey === 'guest' && storage.get('codenavi.editor.zen') === '1',
        minimap:
            savedEditorUi.minimap !== undefined
                ? savedEditorUi.minimap === true
                : editorOwnerKey === 'guest' && storage.get('codenavi.editor.minimap') === '1',
    };
    const persistEditorUi = () => {
        storage.set(editorUiKey, JSON.stringify({ zen: editorPrefs.zen, minimap: editorPrefs.minimap }));
    };

    const fontValue = el('span', { class: 'cn-editor-font-value', 'aria-live': 'polite' });
    const fontDec = button('A−', () => {
        editorPrefs.fontSize = Math.max(FONT_SIZE_MIN, editorPrefs.fontSize - 1);
        applyFontSize();
    });
    fontDec.classList.add('small');
    attrTx(fontDec, 'aria-label', 'Giảm cỡ chữ trình soạn thảo', 'Decrease editor font size');
    attrTx(fontDec, 'title', 'Giảm cỡ chữ (A−)', 'Decrease font size (A−)');
    fontDec.dataset.action = 'editor-font-dec';

    const fontInc = button('A+', () => {
        editorPrefs.fontSize = Math.min(FONT_SIZE_MAX, editorPrefs.fontSize + 1);
        applyFontSize();
    });
    fontInc.classList.add('small');
    attrTx(fontInc, 'aria-label', 'Tăng cỡ chữ trình soạn thảo', 'Increase editor font size');
    attrTx(fontInc, 'title', 'Tăng cỡ chữ (A+)', 'Increase font size (A+)');
    fontInc.dataset.action = 'editor-font-inc';

    const zenButton = button('⤢', () => {
        editorPrefs.zen = !editorPrefs.zen;
        applyZen();
    });
    zenButton.classList.add('small');
    zenButton.setAttribute('aria-pressed', String(editorPrefs.zen));
    attrTx(zenButton, 'aria-label', 'Chế độ zen: soạn thảo toàn chiều cao', 'Zen mode: full-height editor');
    attrTx(zenButton, 'title', 'Toàn chiều cao (Zen)', 'Full height (Zen)');
    zenButton.dataset.action = 'editor-zen';

    const minimapButton = button('▦', () => {
        editorPrefs.minimap = !editorPrefs.minimap;
        applyMinimap();
    });
    minimapButton.classList.add('small');
    minimapButton.setAttribute('aria-pressed', String(editorPrefs.minimap));
    attrTx(minimapButton, 'aria-label', 'Bật/tắt minimap của trình soạn thảo', 'Toggle editor minimap');
    attrTx(minimapButton, 'title', 'Bật/tắt minimap', 'Toggle minimap');
    minimapButton.dataset.action = 'editor-minimap';

    const copyCodeBtn = button('', () => {
        copyText(clientState.editor?.getValue?.() || '', 'Đã sao chép mã nguồn', 'Source copied');
    });
    copyCodeBtn.classList.add('small');
    const copyCodeLabel = el('span');
    onRelabel(() => {
        copyCodeLabel.textContent = t('Sao chép', 'Copy');
    });
    copyCodeBtn.replaceChildren(icon('copy', { size: 13 }), copyCodeLabel);
    attrTx(copyCodeBtn, 'title', 'Sao chép mã nguồn hiện tại', 'Copy current code');
    copyCodeBtn.dataset.action = 'editor-copy';

    const toolGroup = el('div', { class: 'cn-editor-toolgroup', role: 'group' }, [
        fontDec,
        fontValue,
        fontInc,
        zenButton,
        minimapButton,
    ]);
    attrTx(toolGroup, 'aria-label', 'Tùy chỉnh trình soạn thảo', 'Editor preferences');
    minimapButton.hidden = true;

    function applyFontSize() {
        fontValue.textContent = `${editorPrefs.fontSize}px`;
        fontDec.disabled = editorPrefs.fontSize <= FONT_SIZE_MIN;
        fontInc.disabled = editorPrefs.fontSize >= FONT_SIZE_MAX;
        const monacoRef = getMonacoRef();
        if (monacoRef) monacoRef.instance.updateOptions({ fontSize: editorPrefs.fontSize });
        const editorGutter = getEditorGutter();
        if (editorGutter) editorGutter.setFontSize(editorPrefs.fontSize);
        else textarea.style.fontSize = `${editorPrefs.fontSize}px`;
        saveSettings(storage, editorOwnerKey, { ...loadedSettings, fontSize: editorPrefs.fontSize });
    }

    function applyZen() {
        zenButton.setAttribute('aria-pressed', String(editorPrefs.zen));
        getLayout()?.getPanels()?.classList.toggle('is-zen', editorPrefs.zen && !isSysDesign);
        persistEditorUi();
        clientState.editor?.layout?.();
    }

    function applyMinimap() {
        minimapButton.setAttribute('aria-pressed', String(editorPrefs.minimap));
        const monacoRef = getMonacoRef();
        if (monacoRef) monacoRef.instance.updateOptions({ minimap: { enabled: editorPrefs.minimap } });
        persistEditorUi();
    }

    applyFontSize();
    applyMinimap();

    return {
        editorPrefs,
        toolGroup,
        copyCodeBtn,
        minimapButton,
        applyFontSize,
        applyZen,
        applyMinimap,
        ideCapabilities: WORKSPACE_IDE_CAPABILITIES,
    };
}

export function createWorkspaceTimer({ live, attrTx }) {
    let elapsedMs = 0;
    let timerStartedAt = null;
    let timerRunning = false;
    let timerInterval = null;
    const timerText = el('span', { text: '00:00' });

    function stopTimerInterval() {
        if (timerInterval) {
            clearInterval(timerInterval);
            timerInterval = null;
        }
    }
    function startTimerInterval() {
        if (timerInterval) return;
        timerInterval = setInterval(() => {
            if (!timerRunning || !live()) return;
            paintTimer();
        }, 1000);
    }
    function timerElapsedMs() {
        if (!timerRunning || timerStartedAt == null) return elapsedMs;
        return elapsedMs + Math.max(0, Date.now() - timerStartedAt);
    }
    function paintTimer() {
        timerText.textContent = formatElapsed(timerElapsedMs() / 1000);
        timerBtn.replaceChildren(icon(timerRunning ? 'pause' : 'clock', { size: 13 }), timerText);
    }

    const timerBtn = el('button', {
        type: 'button',
        class: 'cn-timer-btn',
        'data-action': 'study-timer',
        'aria-pressed': 'false',
        onclick: () => {
            if (timerRunning) {
                elapsedMs = timerElapsedMs();
                timerStartedAt = null;
                timerRunning = false;
                stopTimerInterval();
            } else {
                timerStartedAt = Date.now();
                timerRunning = true;
                startTimerInterval();
            }
            timerBtn.classList.toggle('is-running', timerRunning);
            timerBtn.setAttribute('aria-pressed', String(timerRunning));
            paintTimer();
        },
    });
    const timerResetBtn = el('button', {
        type: 'button',
        class: 'cn-timer-reset',
        onclick: () => {
            elapsedMs = 0;
            timerStartedAt = null;
            timerRunning = false;
            stopTimerInterval();
            timerBtn.classList.remove('is-running');
            timerBtn.setAttribute('aria-pressed', 'false');
            paintTimer();
        },
    }, [icon('rotateCcw', { size: 13 })]);
    paintTimer();
    attrTx(timerBtn, 'aria-label', 'Bấm giờ luyện tập', 'Practice stopwatch');
    attrTx(timerBtn, 'title', 'Bắt đầu / tạm dừng đồng hồ', 'Start / pause timer');
    attrTx(timerResetBtn, 'aria-label', 'Đặt lại đồng hồ', 'Reset timer');
    attrTx(timerResetBtn, 'title', 'Đặt lại đồng hồ', 'Reset timer');

    return {
        timerBtn,
        timerResetBtn,
        isRunning: () => timerRunning,
        paintTimer,
        dispose: stopTimerInterval,
    };
}
