import {
    starGlyphs,
    cellText,
    stringifyJson,
} from '../../core/state/state.mjs';

import {
    el,
    button,
    pre,
    select,
    empty,
    tags,
    difficulty,
    showTable,
    markdown,
    storage,
    notice,
    toast,
    skeleton,
} from '../../core/ui/dom.mjs';

import { t, getLocale, createLocaleBinder, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { icon } from '../../core/ui/icons.mjs';

import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';
import { anyModalOpen, isEditableTarget } from '../../core/interactions/shortcuts.mjs';

import { attachCodeEditorGutter, commentPrefixForRuntime } from '../../components/code-editor-gutter.mjs';
import { fetchProblemCached, prefetchProblem } from '../../core/http/catalog-cache.mjs';

import {
    createProblemDrawer,
    fetchAllProblems,
    invalidateCatalog,
    pickAdjacentProblem,
    pickRandomProblem,
} from '../../components/problem-drawer.mjs';

import { createSysDesignWorkbench } from '../../components/sd-board.mjs';

import { createPatternBlueprint } from '../../components/pattern-studio.mjs';

import { invalidateProfileStrip } from '../../components/profile-strip.mjs';
import { loadSettings, saveSettings, FONT_SIZE_MIN, FONT_SIZE_MAX } from '../../domain/editor-settings.mjs';

import { formatElapsed, navigateInPlace, clampInt } from './workspace-utils.mjs';
import { recordBadge } from './result-labels.mjs';
import { buildWorkspaceSpecStrip } from './workspace-metadata.mjs';
import {
    formatSqlSampleExpectedText,
    formatSqlSampleInputText,
    renderSqlSampleExpected,
    renderSqlSampleInput,
    renderSqlSchemaSection,
} from './sql-sample-view.mjs';
import { createWorkspaceDraftSession } from './draft-session.mjs';
import { createWorkspaceResultPanel } from './result-panel.mjs';
import { createWorkspaceSubmissionSession } from './submission-session.mjs';
import { createWorkspaceLayoutController } from './layout-controller.mjs';

async function copyText(text, okVi = 'Đã sao chép', okEn = 'Copied') {
    const str = String(text ?? '');
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(str);
            toast(t(okVi, okEn), { kind: 'success', timeout: 2200 });
            return true;
        }
    } catch {}
    try {
        const helper = document.createElement('textarea');
        helper.value = str;
        helper.setAttribute('readonly', '');
        helper.className = 'cn-hidden-copy';
        document.body.append(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (ok) {
            toast(t(okVi, okEn), { kind: 'success', timeout: 2200 });
            return true;
        }
    } catch {}
    toast(t('Không thể sao chép tự động.', 'Unable to copy automatically.'), { kind: 'error', timeout: 2800 });
    return false;
}

export async function renderWorkspaceView(main, app, pid, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    const disposers = [];
    const onDispose = (fn) => disposers.push(fn);
    let disposed = false;
    const viewController = new AbortController();
    const viewSignal = viewController.signal;
    const live = () => !disposed && routeActive();
    const relabels = [];
    const { tx, attrTx } = createLocaleBinder(relabels);
    const onRelabel = (fn) => {
        fn();
        relabels.push(fn);
        return fn;
    };
    const localized = (value) => {
        if (!value) return '';
        if (typeof value === 'string') return value;
        const locale = getLocale();
        return value[locale] || value.vi || value.en || '';
    };
    let refreshView = () => {};

    // Outer-scope handles so dispose() can tear everything down (phase-02 contract).
    let draftSession = null;
    let submissionSession = null;
    let layout = null;
    let monacoRef = null;
    let editorFacade = null;
    let editorGutter = null;
    let problemDrawer = null;
    let timerInterval = null;
    let blueprint = null;

    async function boot() {
        if (!live()) return;
        const renderSessionInvalid = () => {
            main.removeAttribute('aria-busy');
            main.replaceChildren(
                empty(
                    t('Phiên làm việc đã thay đổi', 'Session changed'),
                    t(
                        'Tài khoản đã thay đổi hoặc phiên đăng nhập không còn hợp lệ. Hãy tải lại trang để tiếp tục.',
                        'Your account changed or your session is no longer valid. Reload the page to continue.',
                    ),
                ),
                button(t('Tải lại', 'Reload'), () => location.reload()),
            );
        };
        // S1/S2: view-level skeleton while the problem loads, inline error + Retry on failure.
        document.title = 'CodeNavi';
        main.setAttribute('aria-busy', 'true');
        main.replaceChildren(skeleton('workspace'));
        let problem;
        try {
            // Route entry (including Back) always revalidates access with the server so a
            // newly hidden problem can never be served from the catalog detail cache.
            problem = await fetchProblemCached(pid, { signal: viewSignal, force: true });
        } catch (e) {
            if (!live()) return;
            document.title = t('Không tải được đề bài — CodeNavi', 'Unable to load this problem — CodeNavi');
            main.removeAttribute('aria-busy');
            main.replaceChildren(
                empty(t('Không tải được đề bài', 'Unable to load this problem'), errorMessage(e)),
                button(t('Thử lại', 'Retry'), () => {
                    boot().catch(() => {});
                }),
            );
            return;
        }
        if (!live()) return;
        if (clientState.sessionInvalid) {
            renderSessionInvalid();
            return;
        }
        if (problem.problemId != null && problem.title != null) {
            const syncTitle = () => {
                document.title = `${problem.problemId}. ${displayProblemTitle(problem.title)} — CodeNavi`;
            };
            syncTitle();
            onRelabel(syncTitle);
        }
        let runtime =
            problem.runtimes.find((r) =>
                clientState.capabilities.some(
                    (c) => c.mode === problem.mode && c.runtimeId === r && c.available,
                ),
            ) || problem.runtimes[0];

        const isSysDesign = problem.mode === 'system_design';
        const isPattern = problem.mode === 'design_pattern';
        const isSqlQuery = problem.mode === 'sql_query';
        const sqlSampleRenderers = [];
        const renderAllSqlSamples = () => {
            for (const renderFn of sqlSampleRenderers) renderFn();
        };

        const runtimeSelect = select(
            problem.runtimes.map((x) => [x, RUNTIME_LABELS[x] || x]),
            runtime,
            t('Ngôn ngữ hoặc hệ SQL', 'Language or SQL engine'),
        );
        attrTx(runtimeSelect, 'aria-label', 'Ngôn ngữ hoặc hệ SQL', 'Language or SQL engine');
        let draftStatusState = 'scoped';
        const draftStatus = el('span', {
            class: 'cn-draft-status',
            text: '',
        });
        const applyDraftStatus = () => {
            draftStatus.textContent =
                draftStatusState === 'saved'
                    ? t('Đã lưu bản nháp trên thiết bị', 'Draft saved on this device')
                    : draftStatusState === 'unavailable'
                      ? t('Không thể lưu trên thiết bị này', 'Device storage is unavailable')
                      : clientState.session?.user
                        ? t('Bản nháp theo tài khoản', 'Draft scoped to your account')
                        : t('Đăng nhập để lưu bản nháp', 'Sign in to save drafts');
        };
        onRelabel(applyDraftStatus);
        const textarea = el('textarea', {
            class: 'cn-editor',
            spellcheck: false,
            wrap: 'off',
            'aria-label': t('Mã nguồn lời giải', 'Solution source'),
        });
        attrTx(textarea, 'aria-label', 'Mã nguồn lời giải', 'Solution source');
        const monacoHost = el('div', { class: 'cn-monaco', hidden: true });
        editorGutter = !isSysDesign
            ? attachCodeEditorGutter({
                  textarea,
                  onInput: () => draftSession?.saveDraft(),
                  runtimeLabel: () => RUNTIME_LABELS[runtime] || runtime,
                  commentPrefix: () => commentPrefixForRuntime(runtime),
                  runtimeId: () => runtime,
              })
            : null;
        if (editorGutter) {
            onDispose(() => {
                editorGutter?.dispose();
                editorGutter = null;
            });
        }
        const supportsCustom = ['stdin_stdout', 'function', 'class_sequence'].includes(problem.mode);
        const runKind = select(
            [
                ['samples', t('Bộ ví dụ mẫu', 'Samples set')],
                ['custom', t('Dữ liệu tùy chọn', 'Custom input')],
            ],
            'samples',
            t('Dữ liệu để chạy', 'Run input selection'),
        );
        attrTx(runKind, 'aria-label', 'Dữ liệu để chạy', 'Run input selection');
        onRelabel(() => {
            if (runKind.options[0]) runKind.options[0].textContent = t('Bộ ví dụ mẫu', 'Samples set');
            if (runKind.options[1]) runKind.options[1].textContent = t('Dữ liệu tùy chọn', 'Custom input');
        });
        const quickSampleButtons = [];
        const syncQuickSampleActive = (activeIndex = -1) => {
            quickSampleButtons.forEach((btn, idx) => {
                const on = idx === activeIndex;
                btn.classList.toggle('is-active', on);
                btn.setAttribute('aria-pressed', String(on));
            });
        };
        const customInput = el('textarea', {
            class: 'cn-input cn-custom-input',
            spellcheck: false,
            'aria-label': t('Dữ liệu tùy chọn', 'Custom input'),
        });
        attrTx(customInput, 'aria-label', 'Dữ liệu tùy chọn', 'Custom input');
        const customHintText = () => {
            const hint =
                problem.mode === 'stdin_stdout'
                    ? t('Nhập nội dung gửi vào stdin.', 'Enter the text to send to stdin.')
                    : problem.mode === 'function'
                      ? t(
                            'Nhập mảng đối số dạng JSON, theo cấu trúc của ví dụ.',
                            'Enter a JSON argument array using the sample format.',
                        )
                      : t(
                            'Nhập JSON có operations và arguments, theo cấu trúc của ví dụ.',
                            'Enter JSON with operations and arguments using the sample format.',
                        );
            return `${hint} ${t('Tối đa 64 KiB. Kết quả chạy này chưa được kiểm tra đúng/sai.', 'Up to 64 KiB. This execution does not check correctness.')}`;
        };
        const customPanelLabel = el('label', { htmlFor: 'cn-custom-input' });
        onRelabel(() => {
            customPanelLabel.textContent = t('Dữ liệu tùy chọn', 'Custom input');
        });
        const customPanelHint = el('p', { class: 'cn-result-meta' });
        onRelabel(() => {
            customPanelHint.textContent = customHintText();
        });
        const customPanel = el(
            'div',
            {
                id: 'cn-console-testcase',
                class: 'cn-custom-panel',
                hidden: true,
                ...(supportsCustom
                    ? { role: 'tabpanel', 'aria-labelledby': 'cn-console-tab-testcase' }
                    : {}),
            },
            [customPanelLabel, customPanelHint, customInput],
        );
        customInput.id = 'cn-custom-input';

        const starter = () => problem.starterCode?.[runtime] || '';

        let sdWorkbench = null;
        draftSession = createWorkspaceDraftSession({
            problem,
            getRuntime: () => runtime,
            getClientState: () => clientState,
            getCustomInput: () => customInput,
            getStarter: starter,
            syncGutter: () => editorGutter?.sync(),
            resetQuickSample: () => syncQuickSampleActive(-1),
            onStatusChange: (nextState) => {
                draftStatusState = nextState;
                applyDraftStatus();
            },
        });
        if (isSysDesign) {
            sdWorkbench = createSysDesignWorkbench({
                problem,
                getLocale,
                onChange: () => draftSession?.saveDraft(),
                onRun: () => submissionSession?.submit('run'),
                onSubmit: () => submissionSession?.submit('submit'),
                storageKey: draftSession.currentDraftKey(),
            });
            onDispose(() => sdWorkbench.dispose());
            editorFacade = {
                getValue: () => sdWorkbench.getValue(),
                setValue: (v) => sdWorkbench.setValue(v),
                layout: () => sdWorkbench.layout(),
            };
            clientState.editor = editorFacade;
        } else {
            editorFacade = {
                getValue: () => textarea.value,
                setValue: (v) => {
                    textarea.value = v;
                },
            };
            clientState.editor = editorFacade;
        }

        textarea.addEventListener('input', () => draftSession?.saveDraft());
        customInput.addEventListener('input', () => draftSession?.scheduleCustomInputSave());
        draftSession.restoreDraft();

        const resultHintText = () =>
            isSysDesign
                ? t(
                      'Chạy mô phỏng kiểm tra sóng tải công khai. Nộp bài chấm cả ẩn tải & tính sao.',
                      'Run simulates public waves. Submit grades hidden chaos waves and awards stars.',
                  )
                : isPattern
                  ? t(
                        'Chạy kiểm tra kiểm định AST + Phase A/B. Nộp bài kích hoạt thêm Phase C (OCP Probe).',
                        'Run checks AST structure + Phase A/B. Submit additionally runs Phase C (OCP Probe).',
                    )
                  : t(
                        'Run kiểm tra mẫu. Submit chấm toàn bộ bộ test.',
                        'Run checks samples. Submit grades the full test suite.',
                    );
        const resultHeading = el('h3', { id: 'cn-result-heading' });
        onRelabel(() => {
            resultHeading.textContent = t('Kết quả', 'Results');
        });
        const resultHint = el('p', { id: 'cn-run-submit-hint', class: 'cn-result-meta' });
        onRelabel(() => {
            resultHint.textContent = resultHintText();
        });
        // Concise, change-only live region for verdict/lifecycle announcements.
        const resultStatus = el('p', {
            id: 'cn-result-status',
            class: 'cn-sr-only',
            role: 'status',
            'aria-live': 'polite',
            'aria-atomic': 'true',
        });
        // Dynamic results subtree; heading/hint/status above are never replaced.
        const resultBody = el('div', { class: 'cn-result-body' });
        const resultBox = el(
            'div',
            {
                id: 'cn-console-result',
                class: 'cn-results',
                role: 'tabpanel',
                'aria-labelledby': supportsCustom ? 'cn-console-tab-result' : 'cn-result-heading',
            },
            [resultHeading, resultHint, resultBody],
        );

        const defaultRunLabel = () =>
            isSysDesign
                ? t('▷ Chạy mô phỏng', '▷ Run simulation')
                : isPattern
                  ? t('▷ Chạy kiểm tra', '▷ Run checks')
                  : t('▷ Chạy mẫu', '▷ Run samples');

        const run = button(defaultRunLabel(), () => submissionSession?.submit('run'));
        const submitButton = button('', () => submissionSession?.submit('submit'), true);
        onRelabel(() => {
            submitButton.textContent = t('Nộp bài →', 'Submit →');
        });
        // S6: disabled run/submit buttons explain themselves via the hint paragraph.
        run.setAttribute('aria-describedby', 'cn-run-submit-hint');
        submitButton.setAttribute('aria-describedby', 'cn-run-submit-hint');
        run.dataset.action = 'run';
        submitButton.dataset.action = 'submit';
        const cancel = button('', () => submissionSession?.cancel());
        cancel.dataset.action = 'cancel';
        onRelabel(() => {
            cancel.textContent = t('Hủy chấm', 'Cancel judging');
        });
        cancel.hidden = true;

        const resultPanel = createWorkspaceResultPanel({
            problem,
            pid,
            isSysDesign,
            isPattern,
            resultBox,
            resultBody,
            resultStatus,
            cancelButton: cancel,
            live,
            getCurrent: () => submissionSession?.getCurrent() ?? null,
            getSdWorkbench: () => sdWorkbench,
        });

        const capability = () =>
            clientState.capabilities.find((c) => c.mode === problem.mode && c.runtimeId === runtime);
        const available = () => !clientState.sessionInvalid && clientState.session?.user && capability()?.available;
        const runAvailable = () =>
            available() && (runKind.value !== 'custom' || capability()?.customRunAvailable === true);
        const availability = el('small');

        function setAvailability() {
            const busy = submissionSession?.isSending() ?? false;
            run.disabled = busy || !runAvailable();
            submitButton.disabled = busy || !available();
            run.textContent =
                runKind.value === 'custom'
                    ? t('▷ Chạy tùy chọn', '▷ Run custom input')
                    : defaultRunLabel();
            availability.textContent = !clientState.session?.user
                ? t('Đăng nhập để chạy và nộp bài.', 'Sign in to run and submit.')
                : !available()
                  ? t(
                        'Máy chấm cho lựa chọn này chưa sẵn sàng.',
                        'The selected executor is not available.',
                    )
                  : !runAvailable()
                    ? errorMessage({ code: 'CUSTOM_INPUT_NOT_CERTIFIED' })
                    : t(
                          'Ctrl+Enter để chạy · Ctrl+Shift+Enter để nộp',
                          'Ctrl+Enter to run · Ctrl+Shift+Enter to submit',
                      );
        }

        runKind.addEventListener('change', () => {
            layout?.setConsoleTabFromRunKind();
            setAvailability();
        });
        setAvailability();

        runtimeSelect.addEventListener('change', () => {
            if (
                draftSession?.isDirty() &&
                !confirm(
                    t(
                        'Đổi ngôn ngữ? Bản nháp hiện tại đã được lưu riêng.',
                        'Switch language? The current draft is saved separately.',
                    ),
                )
            ) {
                runtimeSelect.value = runtime;
                return;
            }
            // Flush pending debounced drafts for the OLD runtime before switching keys.
            draftSession?.flushDraft();
            draftSession?.flushCustomInput();
            runtime = runtimeSelect.value;
            draftSession?.restoreDraft();
            editorGutter?.sync();
            if (isSqlQuery) renderAllSqlSamples();
            setAvailability();
            clientState.editor?.setLanguage?.(
                {
                    cpp: 'cpp',
                    python: 'python',
                    java: 'java',
                    javascript: 'javascript',
                    postgresql: 'sql',
                    mysql: 'sql',
                }[runtime],
            );
        });

        const reset = button('', () => {
            if (
                confirm(
                    t(
                        'Thay nội dung hiện tại bằng mã khởi đầu?',
                        'Replace the current draft with starter code?',
                    ),
                )
            ) {
                clientState.editor?.setValue(starter());
                editorGutter?.sync();
                draftSession?.saveDraft();
            }
        });
        onRelabel(() => {
            reset.textContent = t('Đặt lại', 'Reset');
        });
        reset.classList.add('small');
        reset.dataset.action = 'reset';

        // Editor controls (research/06 idea 13): font-size +/-, zen/full-height,
        // Monaco minimap toggle — scoped per account on this device (F1).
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
        function persistEditorUi() {
            storage.set(editorUiKey, JSON.stringify({ zen: editorPrefs.zen, minimap: editorPrefs.minimap }));
        }
        const fontValue = el('span', { class: 'cn-editor-font-value', 'aria-live': 'polite' });
        function applyFontSize() {
            fontValue.textContent = editorPrefs.fontSize + 'px';
            fontDec.disabled = editorPrefs.fontSize <= FONT_SIZE_MIN;
            fontInc.disabled = editorPrefs.fontSize >= FONT_SIZE_MAX;
            if (monacoRef) monacoRef.instance.updateOptions({ fontSize: editorPrefs.fontSize });
            if (editorGutter) editorGutter.setFontSize(editorPrefs.fontSize);
            else textarea.style.fontSize = `${editorPrefs.fontSize}px`;
            saveSettings(storage, editorOwnerKey, { ...loadedSettings, fontSize: editorPrefs.fontSize });
        }
        function applyZen() {
            zenButton.setAttribute('aria-pressed', String(editorPrefs.zen));
            layout?.getPanels()?.classList.toggle('is-zen', editorPrefs.zen && !isSysDesign);
            persistEditorUi();
            clientState.editor?.layout?.();
        }
        function applyMinimap() {
            minimapButton.setAttribute('aria-pressed', String(editorPrefs.minimap));
            if (monacoRef) monacoRef.instance.updateOptions({ minimap: { enabled: editorPrefs.minimap } });
            persistEditorUi();
        }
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
        applyFontSize();
        applyMinimap();

        let bookmarkBusy = false;
        function syncBookmarkUi() {
            const active = Boolean(problem.bookmarked);
            bookmark.textContent = active ? '★' : '☆';
            bookmark.classList.toggle('is-bookmarked', active);
            bookmark.setAttribute('aria-pressed', String(active));
            const label = active ? t('Bỏ lưu bài tập', 'Remove bookmark') : t('Lưu bài tập', 'Bookmark problem');
            bookmark.setAttribute('aria-label', label);
            bookmark.setAttribute('title', label);
        }
        const bookmark = button('★', async () => {
            if (bookmarkBusy || !live()) return;
            const target = !problem.bookmarked;
            bookmarkBusy = true;
            bookmark.disabled = true;
            try {
                const d = await guardedApi(main, `/problems/${pid}/bookmark`, { bookmarked: target });
                if (!live()) return;
                problem.bookmarked = typeof d?.bookmarked === 'boolean' ? d.bookmarked : target;
                invalidateCatalog();
                syncBookmarkUi();
            } catch (e) {
                if (!live()) return;
                notice(errorMessage(e), true);
            } finally {
                bookmarkBusy = false;
                if (live()) bookmark.disabled = !clientState.session?.user;
            }
        });
        onRelabel(syncBookmarkUi);
        syncBookmarkUi();
        bookmark.disabled = !clientState.session?.user;

        const problemDescriptionHeading = tx(el('h2'), 'Mô tả', 'Description');
        const statementMarkdown = el('div', { class: 'cn-problem-markdown' });
        onRelabel(() => {
            statementMarkdown.replaceChildren(markdown(localized(problem.statement)));
        });
        const specStripSlot = el('div', { class: 'cn-work-spec-host' });
        const syncSpecStrip = () => {
            specStripSlot.replaceChildren(
                buildWorkspaceSpecStrip({
                    problem,
                    modeLabel: MODE_LABELS[problem.mode] || problem.mode,
                    historyHref: `${base}/history?problemId=${problem.problemId}`,
                    t,
                }),
            );
        };
        onRelabel(syncSpecStrip);

        const tabProblemContent = el(
            'div',
            {
                class: 'cn-left-tab-pane',
                id: 'cn-left-panel-problem',
                role: 'tabpanel',
                'aria-labelledby': 'cn-left-tab-problem',
            },
            [
                tags([MODE_LABELS[problem.mode] || problem.mode, ...(problem.tags || [])]),
                specStripSlot,
                problemDescriptionHeading,
                statementMarkdown,
            ],
        );
        if (problem.constraints) {
            const SQL_CONSTRAINTS_VI =
                'Một truy vấn chỉ đọc; tối đa 65.536 byte mã SQL, 10.000 dòng kết quả và 4 MiB output. Giá trị integer có thể vượt 2^53; giữ độ chính xác decimal. Tuân theo kiểu và tên cột đã mô tả.';
            const SQL_CONSTRAINTS_EN =
                'Single read-only query; up to 65,536 bytes of SQL, 10,000 result rows, and 4 MiB output. Integer values may exceed 2^53; preserve decimal precision. Match the described column names and types.';
            const constraintsHeading = tx(el('h3'), 'Giới hạn', 'Constraints');
            const constraintsBody = el('div', { class: 'cn-copy' });
            const syncConstraints = () => {
                constraintsBody.textContent =
                    getLocale() === 'en' && problem.constraints === SQL_CONSTRAINTS_VI
                        ? SQL_CONSTRAINTS_EN
                        : problem.constraints;
            };
            syncConstraints();
            onRelabel(syncConstraints);
            tabProblemContent.append(constraintsHeading, constraintsBody);
        }
        if (problem.sqlSchema) {
            const schemaHeading = tx(el('h3'), 'Lược đồ dữ liệu', 'Database schema');
            const schemaHost = el('div', { class: 'cn-sql-schema-host' });
            const syncSchema = () => {
                schemaHost.replaceChildren(renderSqlSchemaSection(problem.sqlSchema, { t }));
            };
            onRelabel(syncSchema);
            tabProblemContent.append(schemaHeading, schemaHost);
        }
        function formatSampleInput(sample) {
            if (isSqlQuery) return formatSqlSampleInputText(sample?.input, runtime);
            return problem.mode === 'stdin_stdout'
                ? String(sample?.input ?? '')
                : stringifyJson(sample?.input ?? [], 2);
        }
        function formatSampleExpected(sample) {
            if (isSqlQuery) return formatSqlSampleExpectedText(sample?.expected, runtime);
            return typeof sample?.expected === 'string'
                ? sample.expected
                : stringifyJson(sample?.expected ?? null, 2);
        }
        function loadSampleIntoCustom(sample, sampleIndex = -1) {
            if (!supportsCustom) return;
            const index =
                sampleIndex >= 0 ? sampleIndex : (Array.isArray(problem.samples) ? problem.samples.indexOf(sample) : -1);
            runKind.value = 'custom';
            customInput.value = formatSampleInput(sample);
            syncQuickSampleActive(index);
            layout?.activateConsoleTab('testcase');
            setAvailability();
            draftSession?.flushCustomInput();
            if (window.matchMedia('(max-width: 740px)').matches) {
                layout?.setMobilePanel('editor');
            }
            customInput.focus();
            toast(t('Đã nạp ví dụ vào dữ liệu tùy chọn', 'Loaded example into custom input'), {
                kind: 'success',
                timeout: 2200,
            });
        }
        const formatCompactSampleValue = (value, depth = 0) => {
            if (typeof value === 'string') return value;
            if (value === null || typeof value !== 'object') return stringifyJson(value, 0);
            const singleLine = stringifyJson(value, 0);
            if (singleLine.length <= 64) return singleLine;
            const indent = '  '.repeat(depth);
            const childIndent = '  '.repeat(depth + 1);
            if (Array.isArray(value)) {
                const items = value.map((item) => `${childIndent}${formatCompactSampleValue(item, depth + 1)}`);
                return `[\n${items.join(',\n')}\n${indent}]`;
            }
            const entries = Object.entries(value).map(
                ([key, val]) => `${childIndent}${JSON.stringify(key)}: ${formatCompactSampleValue(val, depth + 1)}`,
            );
            return `{\n${entries.join(',\n')}\n${indent}}`;
        };
        (problem.samples || []).forEach((s, i) => {
            const sampleHeading = tx(el('h3'), `Ví dụ ${i + 1}`, `Example ${i + 1}`);
            const inputLabel = tx(el('strong'), 'Đầu vào', 'Input');
            const expectedLabel = tx(el('strong'), 'Kết quả', 'Expected');
            const copyInBtn = el('button', {
                type: 'button',
                class: 'cn-sample-btn',
                onclick: () => copyText(formatSampleInput(s), 'Đã chép đầu vào', 'Input copied'),
            });
            tx(copyInBtn, 'Sao chép', 'Copy');
            attrTx(
                copyInBtn,
                'aria-label',
                `Sao chép đầu vào ví dụ ${i + 1}`,
                `Copy input for example ${i + 1}`,
            );
            const copyOutBtn = el('button', {
                type: 'button',
                class: 'cn-sample-btn',
                onclick: () => copyText(formatSampleExpected(s), 'Đã chép kết quả mẫu', 'Expected output copied'),
            });
            tx(copyOutBtn, 'Sao chép', 'Copy');
            attrTx(
                copyOutBtn,
                'aria-label',
                `Sao chép kết quả mẫu ví dụ ${i + 1}`,
                `Copy expected output for example ${i + 1}`,
            );
            const useSampleBtn = supportsCustom
                ? el('button', {
                      type: 'button',
                      class: 'cn-sample-btn',
                      onclick: () => loadSampleIntoCustom(s, i),
                  })
                : null;
            if (useSampleBtn) {
                tx(useSampleBtn, 'Dùng làm test tùy chọn', 'Use as custom input');
                attrTx(
                    useSampleBtn,
                    'aria-label',
                    `Dùng ví dụ ${i + 1} làm dữ liệu tùy chọn`,
                    `Use example ${i + 1} as custom input`,
                );
            }
            const inputNode = isSqlQuery
                ? el('div', { class: 'cn-sql-sample-host' })
                : pre(formatCompactSampleValue(s.input));
            const expectedNode = isSqlQuery
                ? el('div', { class: 'cn-sql-sample-host' })
                : pre(formatCompactSampleValue(s.expected));
            if (isSqlQuery) {
                const syncSqlSample = () => {
                    inputNode.replaceChildren(renderSqlSampleInput(s.input, { dialect: runtime, t }));
                    expectedNode.replaceChildren(renderSqlSampleExpected(s.expected, { dialect: runtime, t }));
                };
                sqlSampleRenderers.push(syncSqlSample);
                onRelabel(syncSqlSample);
            }
            tabProblemContent.append(
                el('section', { class: 'cn-sample' }, [
                    el('div', { class: 'cn-sample-head' }, [sampleHeading, useSampleBtn]),
                    el('div', { class: 'cn-sample-block-head' }, [inputLabel, copyInBtn]),
                    inputNode,
                    el('div', { class: 'cn-sample-block-head' }, [expectedLabel, copyOutBtn]),
                    expectedNode,
                    s.explanation ? el('p', { class: 'cn-sample-explanation', text: s.explanation }) : null,
                ]),
            );
        });

        const tabArchContent = el('div', {
            class: 'cn-left-tab-pane',
            id: 'cn-left-panel-arch',
            role: 'tabpanel',
            'aria-labelledby': 'cn-left-tab-arch',
            hidden: true,
        });
        if (isPattern && problem.designPattern) {
            blueprint = createPatternBlueprint(problem, getLocale);
            tabArchContent.append(blueprint);
            onDispose(() => {
                blueprint?.dispose?.();
                blueprint = null;
            });
        } else if (isSysDesign && problem.systemDesign) {
            const sd = problem.systemDesign;
            const waves = Array.isArray(sd.publicWaves) ? sd.publicWaves : [];
            const wavesHeading = tx(el('h3'), 'Đợt tải công khai (Public Waves)', 'Public Traffic Waves');
            const allowedHeading = tx(el('h3'), 'Linh kiện được phép', 'Allowed Components');
            tabArchContent.append(
                el('h2', { text: sd.worldTitle || 'System Design Blueprint' }),
                el('p', { class: 'cn-copy', text: sd.scenarioBrief || '' }),
                wavesHeading,
                el('div', { class: 'cn-sd-waves' }, waves.map((w) => {
                    const waveMeta = el('p', { class: 'cn-result-meta' });
                    onRelabel(() => {
                        waveMeta.textContent = `${w.rps} ${t('RPS', 'RPS')} · ${t('Tĩnh', 'Static')} ${Math.round((w.staticRatio ?? 0) * 100)}% · ${t('Đọc', 'Read')} ${Math.round((w.readRatio ?? 0.85) * 100)}%${w.aiRatio ? ` · ${t('AI', 'AI')} ${Math.round(w.aiRatio * 100)}%` : ''}`;
                    });
                    return el('div', { class: 'cn-sample' }, [
                        el('strong', { text: w.title || w.id || 'Wave' }),
                        waveMeta,
                    ]);
                })),
                allowedHeading,
                tags((sd.allowedComponents || []).map((c) => (typeof c === 'string' ? c : c.type || c.id))),
            );
        } else {
            const executionHeading = tx(el('h2'), 'Đặc tả thực thi', 'Execution Contract');
            const executionMeta = el('p', { class: 'cn-result-meta' });
            onRelabel(() => {
                executionMeta.textContent = `${t('Chế độ:', 'Mode:')} ${MODE_LABELS[problem.mode] || problem.mode} · ${t('Môi trường:', 'Runtimes:')} ${problem.runtimes.map((r) => RUNTIME_LABELS[r] || r).join(', ')}`;
            });
            tabArchContent.append(
                executionHeading,
                executionMeta,
                problem.limits
                    ? pre(problem.limits)
                    : tx(el('p', { class: 'cn-result-meta' }), 'Giới hạn mặc định.', 'Standard limits.'),
            );
        }

        const tabEditorialContent = el('div', {
            class: 'cn-left-tab-pane',
            id: 'cn-left-panel-editorial',
            role: 'tabpanel',
            'aria-labelledby': 'cn-left-tab-editorial',
            hidden: true,
        });
        if (problem.editorial && (problem.editorial.vi || problem.editorial.en)) {
            const editorialMarkdown = el('div', { class: 'cn-editorial-markdown' });
            onRelabel(() => {
                editorialMarkdown.replaceChildren(markdown(localized(problem.editorial)));
            });
            tabEditorialContent.append(
                tx(el('h2'), 'Phân tích & Lời giải tham khảo', 'Editorial & Approach'),
                editorialMarkdown,
            );
        } else if (isPattern && problem.designPattern?.tradeoffs) {
            tabEditorialContent.append(
                tx(el('h2'), 'Hướng dẫn kiến trúc mẫu', 'Pattern Guidance'),
                el('p', {
                    class: 'cn-copy',
                    text: localized(problem.designPattern.tradeoffs.whenToUse),
                }),
            );
        } else if (isSysDesign && problem.systemDesign) {
            tabEditorialContent.append(
                tx(el('h2'), 'Chiến lược đạt Gold Budget', 'Gold Budget Strategy'),
                el('p', { class: 'cn-copy', text: problem.systemDesign.scenarioBrief || '' }),
            );
        } else {
            const editorialEmpty = empty('', '');
            const [editorialTitle, editorialDesc] = editorialEmpty.children;
            tx(editorialTitle, 'Chưa mở khóa Editorial', 'Editorial unavailable');
            tx(
                editorialDesc,
                'Hãy phân tích ràng buộc và kiểm tra với Run/Submit trước.',
                'Analyze constraints and test with Run/Submit before.',
            );
            tabEditorialContent.append(editorialEmpty);
        }

        const tabHistoryContent = el('div', {
            class: 'cn-left-tab-pane',
            id: 'cn-left-panel-history',
            role: 'tabpanel',
            'aria-labelledby': 'cn-left-tab-history',
            hidden: true,
        });
        let historyLoaded = false;
        let inlineHistoryData = null;

        function renderInlineHistory() {
            if (!clientState.session?.user) {
                tabHistoryContent.replaceChildren(
                    empty(t('Đăng nhập để xem lịch sử', 'Sign in to view history'), ''),
                );
                return;
            }
            if (!inlineHistoryData) {
                tabHistoryContent.replaceChildren(
                    el('p', { class: 'cn-result-meta', text: t('Đang tải…', 'Loading…') }),
                );
                return;
            }
            const items = inlineHistoryData;
            if (!items.length) {
                tabHistoryContent.replaceChildren(
                    empty(t('Chưa có bài nộp cho bài này', 'No submissions yet'), ''),
                );
                return;
            }
            tabHistoryContent.replaceChildren(
                showTable(
                    [t('Môi trường', 'Runtime'), t('Chạy/Nộp', 'Run/Submit'), t('Kết quả', 'Verdict')],
                    items.slice(0, 10).map((r) =>
                        el('tr', {}, [
                            el('td', { text: RUNTIME_LABELS[r.runtimeId] || r.runtimeId }),
                            el('td', {
                                text: r.purpose === 'run' ? t('Run', 'Run') : t('Submit', 'Submit'),
                            }),
                            el('td', {}, [recordBadge(r)]),
                        ]),
                    ),
                ),
                el('div', { class: 'cn-inline-history-link' }, [
                    el('a', {
                        href: `${base}/history?problemId=${pid}`,
                        class: 'cn-button small',
                        text: t('Mở toàn bộ lịch sử →', 'Open full history →'),
                    }),
                ]),
            );
        }

        async function loadInlineHistory() {
            if (!live()) return;
            if (!clientState.session?.user) {
                historyLoaded = false;
                renderInlineHistory();
                return;
            }
            tabHistoryContent.replaceChildren(
                el('p', { class: 'cn-result-meta', text: t('Đang tải…', 'Loading…') }),
            );
            try {
                const data = await api(`/submissions?problemId=${pid}`, undefined, { signal: viewSignal });
                if (!live()) return;
                if (clientState.sessionInvalid) {
                    historyLoaded = false;
                    inlineHistoryData = null;
                    tabHistoryContent.replaceChildren(
                        el('p', {
                            class: 'cn-result-meta',
                            text: errorMessage({ code: 'SESSION_CHANGED' }),
                        }),
                    );
                    return;
                }
                inlineHistoryData = data.items || [];
                historyLoaded = true;
                renderInlineHistory();
            } catch (e) {
                if (!live()) return;
                inlineHistoryData = null;
                historyLoaded = false;
                tabHistoryContent.replaceChildren(
                    el('div', { class: 'cn-inline-history-error' }, [
                        el('p', { class: 'cn-result-meta', text: errorMessage(e) }),
                        button(t('Thử lại', 'Retry'), () => {
                            loadInlineHistory().catch(() => {});
                        }),
                    ]),
                );
            }
        }

        const showArchTab = Boolean(
            (isPattern && problem.designPattern) || (isSysDesign && problem.systemDesign),
        );
        layout = createWorkspaceLayoutController({
            isSysDesign,
            supportsCustom,
            problem,
            showArchTab,
            tabProblemContent,
            tabArchContent,
            tabEditorialContent,
            tabHistoryContent,
            runKind,
            customPanel,
            resultBox,
            resultStatus,
            quickSampleButtons,
            loadSampleIntoCustom,
            onHistoryTabActivated: () => {
                if (!historyLoaded) loadInlineHistory();
            },
            onAvailabilityChange: setAvailability,
            onEditorLayout: () => clientState.editor?.layout?.(),
            tx,
            attrTx,
            onRelabel,
        });

        const historyLink = tx(
            el('a', {
                href: `${base}/history?problemId=${pid}`,
                class: 'cn-button small',
            }),
            'Lịch sử',
            'History',
        );

        const toolbar = el('div', { class: 'cn-editor-toolbar' }, [
            runtimeSelect,
            !isSysDesign ? toolGroup : null,
            el('span', { class: 'cn-spacer' }),
            !isSysDesign ? copyCodeBtn : null,
            reset,
        ]);
        const editorInfo = el('div', { class: 'cn-editor-info' }, [
            editorGutter?.statusBar,
            draftStatus,
        ]);

        const editorColumn = el('section', {
            class: 'cn-editor-column',
            'aria-label': t('Trình soạn thảo', 'Editor'),
        }, [
            toolbar,
            isSysDesign ? sdWorkbench.root : editorGutter.surface,
            !isSysDesign ? monacoHost : null,
            editorInfo,
            el('div', { class: 'cn-runbar' }, [availability, layout.consoleToggleBtn, run, submitButton, cancel].filter(Boolean)),
            layout.consoleSep,
            layout.consoleEl,
        ]);
        attrTx(editorColumn, 'aria-label', 'Trình soạn thảo', 'Editor');

        const { panels, mobileTabs } = layout.attachWorkspacePanels(editorColumn);
        const backLink = tx(
            el('a', {
                href: base,
                class: 'cn-back cn-work-back',
            }),
            '← Ngân hàng bài tập',
            '← Problem catalog',
        );
        const difficultyNode = difficulty(problem.difficulty);
        onRelabel(() => {
            difficultyNode.textContent =
                {
                    easy: t('Cơ bản', 'Easy'),
                    medium: t('Trung bình', 'Medium'),
                    hard: t('Nâng cao', 'Hard'),
                }[problem.difficulty] || problem.difficulty;
        });

        const statusProg = problem.progress || 'unattempted';
        const statusNode =
            statusProg === 'solved' || statusProg === 'attempted'
                ? el('span', {
                      class: `cn-pill ${statusProg === 'solved' ? 'is-ok' : 'is-warn'}`,
                      text: statusProg === 'solved' ? t('✓ Đã giải', '✓ Solved') : t('◔ Đã thử', '◔ Attempted'),
                  })
                : null;
        if (statusNode) {
            onRelabel(() => {
                statusNode.textContent =
                    statusProg === 'solved' ? t('✓ Đã giải', '✓ Solved') : t('◔ Đã thử', '◔ Attempted');
            });
        }

        // LeetCode-style Problem List slide-over drawer + Prev / Next / Random nav.
        problemDrawer = createProblemDrawer({
            currentProblemId: problem.problemId,
            currentMode: problem.mode,
            onNavigate: (targetId) => navigateInPlace(`/problems/${targetId}`),
        });
        onDispose(() => {
            problemDrawer?.dispose();
            problemDrawer = null;
        });

        const drawerBtn = el('button', {
            type: 'button',
            class: 'cn-work-nav-btn',
            'data-action': 'open-problem-drawer',
            onclick: () => problemDrawer?.open(),
        });
        const drawerLabel = el('span');
        onRelabel(() => {
            drawerLabel.textContent = t('Danh sách', 'List');
        });
        drawerBtn.append(icon('list', { size: 14 }), drawerLabel);
        attrTx(drawerBtn, 'aria-label', 'Mở danh sách bài tập', 'Open problem list');

        const navigateRelative = async (kind) => {
            try {
                const items = await fetchAllProblems();
                const target =
                    kind === 'random'
                        ? pickRandomProblem(items, problem.problemId)
                        : pickAdjacentProblem(items, problem.problemId, kind);
                if (target) navigateInPlace(`/problems/${target.problemId}`);
            } catch {
                toast(t('Không tải được danh sách bài.', 'Could not load problem list.'), { kind: 'error' });
            }
        };
        const prefetchRelative = (kind) => {
            fetchAllProblems()
                .then((items) => {
                    const target = pickAdjacentProblem(items, problem.problemId, kind);
                    if (target?.problemId) prefetchProblem(target.problemId);
                })
                .catch(() => {});
        };
        const prevBtn = el('button', {
            type: 'button',
            class: 'cn-work-nav-btn',
            'data-action': 'prev-problem',
            onpointerenter: () => prefetchRelative('prev'),
            onfocus: () => prefetchRelative('prev'),
            onclick: () => navigateRelative('prev'),
        }, [icon('chevronLeft', { size: 14 })]);
        attrTx(prevBtn, 'aria-label', 'Bài trước', 'Previous problem');
        attrTx(prevBtn, 'title', 'Bài trước', 'Previous problem');
        const nextBtn = el('button', {
            type: 'button',
            class: 'cn-work-nav-btn',
            'data-action': 'next-problem',
            onpointerenter: () => prefetchRelative('next'),
            onfocus: () => prefetchRelative('next'),
            onclick: () => navigateRelative('next'),
        }, [icon('chevronRight', { size: 14 })]);
        attrTx(nextBtn, 'aria-label', 'Bài tiếp theo', 'Next problem');
        attrTx(nextBtn, 'title', 'Bài tiếp theo', 'Next problem');
        const randomBtn = el('button', {
            type: 'button',
            class: 'cn-work-nav-btn',
            'data-action': 'random-problem',
            onclick: () => navigateRelative('random'),
        }, [icon('shuffle', { size: 14 })]);
        attrTx(randomBtn, 'aria-label', 'Bài ngẫu nhiên', 'Random problem');
        attrTx(randomBtn, 'title', 'Chọn bài ngẫu nhiên', 'Pick random problem');

        // Study stopwatch timer (LeetCode-style focus timer; starts paused to stay calm).
        let elapsedMs = 0;
        let timerStartedAt = null;
        let timerRunning = false;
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
        onDispose(() => {
            stopTimerInterval();
        });

        if (!live()) return;
        if (clientState.sessionInvalid) {
            renderSessionInvalid();
            return;
        }
        const titleEl = el('h1', { text: `${problem.problemId}. ${displayProblemTitle(problem.title)}` });
        onRelabel(() => {
            titleEl.textContent = `${problem.problemId}. ${displayProblemTitle(problem.title)}`;
        });
        main.replaceChildren(
            el('header', { class: 'cn-work-header' }, [
                el('div', { class: 'cn-work-left' }, [
                    el('div', { class: 'cn-work-nav-group' }, [drawerBtn, prevBtn, nextBtn, randomBtn]),
                    el('div', { class: 'cn-work-title-wrap' }, [
                        backLink,
                        el('div', { class: 'cn-title-row' }, [
                            titleEl,
                            el('div', { class: 'cn-work-meta-pills' }, [
                                difficultyNode,
                                statusNode,
                                isSysDesign && problem.bestStars > 0
                                    ? el('span', { class: 'cn-star-pill earned', text: starGlyphs(problem.bestStars) })
                                    : null,
                            ]),
                        ]),
                    ]),
                ]),
                el('div', { class: 'cn-actions' }, [timerBtn, timerResetBtn, bookmark, historyLink]),
            ]),
            mobileTabs,
            panels,
        );
        main.removeAttribute('aria-busy');

        refreshView = () => {
            for (const apply of relabels) apply();
            blueprint?.refresh?.();
            sdWorkbench?.refresh?.();
            editorGutter?.sync();
            problemDrawer?.refresh();
            setAvailability();
            if (historyLoaded && inlineHistoryData) renderInlineHistory();
            else if (layout?.getActiveLeftTab() === 'history' && !clientState.session?.user) renderInlineHistory();
            if (submissionSession?.getCurrent()) resultPanel.renderResult();
            layout?.refreshSplit();
        };

        // Idea 2: persisted draggable split pane between statement and editor.
        layout.mountSplitPane();
        applyZen();

        // Phase-07 palette registry: tiny action surface on window.__codenavi.
        const workspaceActions = {
            run: () => submissionSession?.submit('run'),
            submit: () => submissionSession?.submit('submit'),
            switchLeftTab: (id) => layout?.leftTabButtons.get(id)?.click(),
            reset: () => reset.click(),
            toggleDrawer: () => problemDrawer?.toggle(),
            prev: () => navigateRelative('prev'),
            next: () => navigateRelative('next'),
            random: () => navigateRelative('random'),
        };
        window.__codenavi = { ...(window.__codenavi || {}), workspace: workspaceActions };
        onDispose(() => {
            if (window.__codenavi && window.__codenavi.workspace === workspaceActions) {
                delete window.__codenavi.workspace;
            }
        });

        // Draft flush hooks (P5 debounce): pagehide/visibilitychange and dispose.
        const onPagehide = () => {
            draftSession?.flushDraft();
            draftSession?.flushCustomInput();
            submissionSession?.clearPollTimer();
        };
        window.addEventListener('pagehide', onPagehide, { once: true });
        onDispose(() => window.removeEventListener('pagehide', onPagehide));
        const onVisibility = () => {
            if (timerRunning) paintTimer();
            if (document.hidden) {
                draftSession?.flushDraft();
                draftSession?.flushCustomInput();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        onDispose(() => document.removeEventListener('visibilitychange', onVisibility));

        textarea.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submissionSession?.submit(e.shiftKey ? 'submit' : 'run');
            }
        });
        customInput.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submissionSession?.submit(e.shiftKey ? 'submit' : 'run');
            }
        });
        const onWorkspaceShortcut = (e) => {
            if (!live() || e.defaultPrevented) return;
            if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
            if (anyModalOpen()) return;
            if (isEditableTarget(e.target)) return;
            if (submissionSession?.isSending()) return;
            e.preventDefault();
            submissionSession?.submit(e.shiftKey ? 'submit' : 'run');
        };
        document.addEventListener('keydown', onWorkspaceShortcut);
        onDispose(() => document.removeEventListener('keydown', onWorkspaceShortcut));

        if (!isSysDesign && window.HydroExports?.loadMonaco) {
            const fallbackFacade = editorFacade;
            let instance = null;
            try {
                const loaded = await window.HydroExports.loadMonaco([]);
                const monaco = loaded?.monaco;
                if (!monaco?.editor?.create) throw new Error('Monaco unavailable');
                if (!live() || clientState.sessionInvalid) return;
                const value = fallbackFacade?.getValue?.() ?? '';
                instance = monaco.editor.create(monacoHost, {
                    value,
                    language:
                        { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript', postgresql: 'sql', mysql: 'sql' }[runtime] || 'plaintext',
                    theme: app.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
                    automaticLayout: true,
                    minimap: { enabled: editorPrefs.minimap },
                    fontSize: editorPrefs.fontSize,
                    fontFamily: getComputedStyle(app).getPropertyValue('--font-mono').trim(),
                    fontLigatures: false,
                    padding: { top: 12, bottom: 12 },
                    renderLineHighlight: 'all',
                    scrollBeyondLastLine: false,
                    tabSize: 4,
                });
                if (!instance) throw new Error('Monaco create returned no instance');
                monacoRef = { monaco, instance };
                clientState.monacoInstance = monaco;
                const nextFacade = {
                    getValue: () => instance.getValue(),
                    setValue: (v) => instance.setValue(v),
                    layout: () => instance.layout(),
                    setLanguage: (l) => monaco.editor.setModelLanguage(instance.getModel(), l),
                };
                instance.onDidChangeModelContent(() => draftSession?.saveDraft());
                instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () =>
                    submissionSession?.submit('run'),
                );
                instance.addCommand(
                    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
                    () => submissionSession?.submit('submit'),
                );
                editorFacade = nextFacade;
                clientState.editor = nextFacade;
                minimapButton.hidden = false;
                monacoHost.hidden = false;
                textarea.hidden = true;
                if (editorGutter) {
                    editorGutter.surface.hidden = true;
                    editorGutter.statusBar.hidden = true;
                }
                applyZen();
            } catch {
                try {
                    instance?.dispose?.();
                } catch {}
                if (monacoRef && monacoRef.instance === instance) {
                    if (clientState.monacoInstance === monacoRef.monaco) clientState.monacoInstance = null;
                    monacoRef = null;
                } else if (clientState.monacoInstance && !clientState.sessionInvalid) {
                    clientState.monacoInstance = null;
                }
                minimapButton.hidden = true;
                monacoHost.hidden = true;
                textarea.hidden = false;
                if (editorGutter) {
                    editorGutter.surface.hidden = false;
                    editorGutter.statusBar.hidden = false;
                }
                editorFacade = fallbackFacade;
                clientState.editor = fallbackFacade;
                applyZen();
            }
        }

        submissionSession = createWorkspaceSubmissionSession({
            main,
            pid,
            problem,
            isSysDesign,
            supportsCustom,
            viewSignal,
            live,
            getRuntime: () => runtime,
            getRunKind: () => runKind.value,
            getCustomInputValue: () => customInput.value,
            isAvailable: available,
            isRunAvailable: runAvailable,
            setBusyButtons: (busy) => {
                run.disabled = busy;
                submitButton.disabled = busy;
            },
            setCancelDisabled: (disabled) => {
                cancel.disabled = disabled;
            },
            setAvailability,
            onInvalidateSubmit: (problemId) => {
                invalidateCatalog();
                invalidateProfileStrip();
                resultPanel.invalidateRecommendations(problemId);
            },
            onAfterSubmit: () => {
                historyLoaded = false;
                layout?.showConsoleResult();
                if (layout?.getActiveLeftTab() === 'history') loadInlineHistory().catch(() => {});
            },
            onResume: () => {
                historyLoaded = false;
            },
            onRenderResult: (record) => resultPanel.renderResult(record),
        });
        submissionSession.resumePendingSubmission();
    }

    await boot();

    return {
        refresh() {
            if (!live()) return;
            refreshView();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            try {
                viewController.abort();
            } catch {}
            submissionSession?.dispose();
            submissionSession = null;
            draftSession?.dispose();
            draftSession = null;
            clearInterval(timerInterval);
            timerInterval = null;
            try {
                main.removeAttribute('aria-busy');
            } catch {}
            for (const fn of disposers.splice(0)) {
                try {
                    fn();
                } catch (e) {
                    console.error(e);
                }
            }
            try {
                layout?.dispose();
            } catch (e) {
                console.error(e);
            }
            layout = null;
            // L3: dispose the Monaco instance so in-place navigation never reuses it.
            try {
                monacoRef?.instance.dispose();
            } catch (e) {
                console.error(e);
            }
            if (monacoRef && clientState.monacoInstance === monacoRef.monaco) {
                clientState.monacoInstance = null;
            }
            monacoRef = null;
            if (editorFacade && clientState.editor === editorFacade) {
                clientState.editor = null;
            }
            editorFacade = null;
        },
    };
}
