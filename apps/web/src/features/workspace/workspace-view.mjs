import { el, button, select, empty, toast, skeleton } from '../../core/ui/dom.mjs';
import { t, getLocale, createLocaleBinder, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { base, clientState, guardedApi, freshSession, renderAccountChangeNotice, setSessionNoticeSink } from '../../core/http/api.mjs';
import { navigateTo } from '../../core/router/navigation.mjs';
import { problemTrack } from '../../core/state/state.mjs';
import { createDraftSyncClient } from '../../core/http/draft-sync-client.mjs';
import { createDraftConflictModal } from '../../components/draft-conflict-modal.mjs';
import { createConfirmGate } from './confirm-gate.mjs';
import { anyModalOpen, isEditableTarget } from '../../core/interactions/shortcuts.mjs';
import { attachCodeEditorGutter, commentPrefixForRuntime } from '../../components/code-editor-gutter.mjs';
import { fetchProblemCached } from '../../core/http/catalog-cache.mjs';
import { invalidateCatalog } from '../../components/problem-drawer.mjs';
import { createSysDesignWorkbench } from '../../components/sd-board.mjs';
import { invalidateProfileStrip } from '../../components/profile-strip.mjs';
import { createWorkspaceDraftSession } from './draft-session.mjs';
import { createWorkspaceResultPanel } from './result-panel.mjs';
import { createWorkspaceSubmissionSession } from './submission-session.mjs';
import { createWorkspaceLayoutController } from './layout-controller.mjs';
import {
    createWorkspaceEditorToolbar,
    createWorkspaceTimer,
    WORKSPACE_IDE_CAPABILITIES,
} from './workspace-editor-pane.mjs';
import { createWorkspaceStatementPane } from './workspace-statement-pane.mjs';
import {
    createWorkspaceSecondaryTabs,
    WORKSPACE_PILLAR_MODULES,
} from './workspace-run-controller.mjs';
import { createWorkspaceHeader, tryMountMonacoEditor } from './workspace-header-nav.mjs';
import { bindWorkspaceLifecycle } from './workspace-lifecycle.mjs';
import { createSupportTicketModal, supportTicketTrigger } from '../../components/support-ticket-modal.mjs';

export { WORKSPACE_IDE_CAPABILITIES, WORKSPACE_PILLAR_MODULES };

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
    const onRelabel = (fn) => { fn(); relabels.push(fn); return fn; };
    const localized = (value) => {
        if (!value) return '';
        if (typeof value === 'string') return value;
        const locale = getLocale();
        return value[locale] || value.vi || value.en || '';
    };
    let refreshView = () => {};
    let draftSession = null;
    let submissionSession = null;
    let layout = null;
    let monacoRef = null;
    let editorFacade = null;
    let editorGutter = null;
    let timer = null;

    async function boot() {
        if (!live()) return;
        const renderSessionInvalid = () => {
            main.removeAttribute('aria-busy');
            main.replaceChildren(
                empty(
                    t('Phiên làm việc đã thay đổi', 'Session changed'),
                    t('Tài khoản đã thay đổi hoặc phiên đăng nhập không còn hợp lệ. Hãy tải lại trang để tiếp tục.', 'Your account changed or your session is no longer valid. Reload the page to continue.'),
                ),
                button(t('Mở lại trang', 'Open the page'), () =>
                    navigateTo(location.href, { restartSession: true }),
                ),
            );
        };
        // S6: the draft-sync caller issues requests with no DOM host, so this
        // view owns the account-change notice. Without it a switch detected
        // while an editor draft was syncing invalidated the session and
        // stopped polling with nothing shown to the user.
        onDispose(
            setSessionNoticeSink(() => {
                if (!live()) return false;
                main.removeAttribute('aria-busy');
                renderAccountChangeNotice(main);
                return true;
            }),
        );
        document.title = 'CodeNavi';
        main.setAttribute('aria-busy', 'true');
        main.replaceChildren(skeleton('workspace'));
        let problem;
        try {
            problem = await fetchProblemCached(pid, { signal: viewSignal, force: true });
        } catch (e) {
            if (!live()) return;
            document.title = t('Không tải được đề bài — CodeNavi', 'Unable to load this problem — CodeNavi');
            main.removeAttribute('aria-busy');
            main.replaceChildren(
                empty(t('Không tải được đề bài', 'Unable to load this problem'), errorMessage(e)),
                button(t('Thử lại', 'Retry'), () => { boot().catch(() => {}); }),
            );
            return;
        }
        if (!live()) return;
        if (clientState.sessionInvalid) { renderSessionInvalid(); return; }
        if (problem.problemId != null && problem.title != null) {
            onRelabel(() => { document.title = `${problem.problemId}. ${displayProblemTitle(problem.title)} — CodeNavi`; });
        }
        let runtime = problem.runtimes.find((r) => clientState.capabilities.some((c) => c.mode === problem.mode && c.runtimeId === r && c.available)) || problem.runtimes[0];
        const isSysDesign = problem.mode === 'system_design';
        const isPattern = problem.mode === 'design_pattern';
        const isSqlQuery = problem.mode === 'sql_query';
        const supportsCustom = ['stdin_stdout', 'function', 'class_sequence'].includes(problem.mode);

        const runtimeSelect = select(problem.runtimes.map((x) => [x, RUNTIME_LABELS[x] || x]), runtime, t('Ngôn ngữ hoặc hệ SQL', 'Language or SQL engine'));
        attrTx(runtimeSelect, 'aria-label', 'Ngôn ngữ hoặc hệ SQL', 'Language or SQL engine');
        let draftStatusState = 'scoped';
        const draftStatus = el('span', { class: 'cn-draft-status', text: '' });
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
        const textarea = el('textarea', { class: 'cn-editor', spellcheck: false, wrap: 'off', 'aria-label': t('Mã nguồn lời giải', 'Solution source') });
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
        if (editorGutter) onDispose(() => { editorGutter?.dispose(); editorGutter = null; });

        const runKind = select([['samples', t('Bộ ví dụ mẫu', 'Samples set')], ['custom', t('Dữ liệu tùy chọn', 'Custom input')]], 'samples', t('Dữ liệu để chạy', 'Run input selection'));
        attrTx(runKind, 'aria-label', 'Dữ liệu để chạy', 'Run input selection');
        onRelabel(() => {
            if (runKind.options[0]) runKind.options[0].textContent = t('Bộ ví dụ mẫu', 'Samples set');
            if (runKind.options[1]) runKind.options[1].textContent = t('Dữ liệu tùy chọn', 'Custom input');
        });
        const quickSampleButtons = [];
        const syncQuickSampleActive = (activeIndex = -1) => {
            quickSampleButtons.forEach((btn, idx) => {
                btn.classList.toggle('is-active', idx === activeIndex);
                btn.setAttribute('aria-pressed', String(idx === activeIndex));
            });
        };
        const customInput = el('textarea', { class: 'cn-input cn-custom-input', spellcheck: false, 'aria-label': t('Dữ liệu tùy chọn', 'Custom input') });
        customInput.id = 'cn-custom-input';
        attrTx(customInput, 'aria-label', 'Dữ liệu tùy chọn', 'Custom input');
        const customPanelLabel = el('label', { htmlFor: 'cn-custom-input' });
        onRelabel(() => { customPanelLabel.textContent = t('Dữ liệu tùy chọn', 'Custom input'); });
        const customPanelHint = el('p', { class: 'cn-result-meta' });
        onRelabel(() => {
            const hint = problem.mode === 'stdin_stdout'
                ? t('Nhập nội dung gửi vào stdin.', 'Enter the text to send to stdin.')
                : problem.mode === 'function'
                  ? t('Nhập mảng đối số dạng JSON, theo cấu trúc của ví dụ.', 'Enter a JSON argument array using the sample format.')
                  : t('Nhập JSON có operations và arguments, theo cấu trúc của ví dụ.', 'Enter JSON with operations and arguments using the sample format.');
            customPanelHint.textContent = `${hint} ${t('Tối đa 64 KiB. Kết quả chạy này chưa được kiểm tra đúng/sai.', 'Up to 64 KiB. This execution does not check correctness.')}`;
        });
        const customPanel = el(
            'div',
            {
                id: 'cn-console-testcase',
                class: 'cn-custom-panel',
                hidden: true,
                ...(supportsCustom ? { role: 'tabpanel', 'aria-labelledby': 'cn-console-tab-testcase' } : {}),
            },
            [customPanelLabel, customPanelHint, customInput],
        );

        const starter = () => problem.starterCode?.[runtime] || '';
        let sdWorkbench = null;
        // RD-04: authenticated learners get background remote draft sync. The local
        // draft stays the SSOT; a 409 opens the recovery modal, a 429 pauses sync
        // without blocking typing, and an account change aborts in-flight writes.
        const draftTrack = problemTrack(problem.mode);
        const draftRevisionId = String(problem.revisionId ?? problem.revision?.id ?? '');
        const draftSyncClient = clientState.session?.user
            ? createDraftSyncClient({
                apiFn: (path, body, options) => guardedApi(null, path, body, options),
                getSession: () => clientState.session,
                signal: viewSignal,
            })
            : null;
        let conflictModal = null;
        const closeConflictModal = () => {
            conflictModal?.dispose();
            conflictModal = null;
        };
        const openConflictModal = (conflict, localCode, client) => {
            closeConflictModal();
            const host = document.querySelector('#cn-overlay-root') || document.body;
            conflictModal = createDraftConflictModal({
                serverVersion: conflict.serverVersion,
                serverCode: conflict.serverCode,
                localCode,
                deleted: conflict.deleted,
                updatedAt: conflict.updatedAt,
                returnFocusTo: typeof document !== 'undefined' ? document.activeElement : null,
                onKeepServer: () => {
                    editorFacade?.setValue?.(conflict.serverCode ?? '');
                    client.setBaseVersion(conflict.serverVersion);
                    toast(t('Đã dùng bản máy chủ.', 'Server draft adopted.'), { kind: 'success', timeout: 2400 });
                },
                onOverwrite: () => {
                    client
                        .resolveConflict({
                            resolution: 'overwrite',
                            conflict,
                            content: editorFacade?.getValue?.() ?? localCode,
                        })
                        .then((result) => {
                            if (result.ok) toast(t('Đã ghi đè bản máy chủ.', 'Server draft overwritten.'), { kind: 'success', timeout: 2400 });
                            else if (result.conflict && !result.deleted) openConflictModal(result, editorFacade?.getValue?.() ?? localCode, client);
                            // A18: a tombstone that still refuses the overwrite
                            // must not reopen the same dialog forever; keep the
                            // local draft and say so.
                            else if (result.conflict) toast(t('Bản máy chủ đã bị xóa và từ chối ghi đè. Bản đang soạn vẫn được giữ trên máy.', 'The server draft is deleted and refused the overwrite. Your local draft is kept.'), { kind: 'warning', timeout: 3600 });
                        })
                        .catch(() => {});
                },
            });
            host.append(conflictModal.element);
            conflictModal.open();
        };
        onDispose(closeConflictModal);
        onDispose(() => draftSyncClient?.dispose?.());
        draftSession = createWorkspaceDraftSession({
            problem,
            getRuntime: () => runtime,
            getClientState: () => clientState,
            getCustomInput: () => customInput,
            getStarter: starter,
            syncGutter: () => editorGutter?.sync(),
            resetQuickSample: () => syncQuickSampleActive(-1),
            onStatusChange: (nextState) => { draftStatusState = nextState; applyDraftStatus(); },
            draftSync: draftSyncClient && Number(problem.problemId) > 0
                ? {
                    client: draftSyncClient,
                    track: draftTrack,
                    problemId: Number(problem.problemId),
                    // A16: read the live runtime per write; a captured string
                    // pushed `cpp` source into the `python` remote draft after a
                    // language switch.
                    get language() { return runtime; },
                    revisionId: draftRevisionId,
                    onConflict: (conflict, { localCode }) => {
                        if (!live()) return;
                        openConflictModal(conflict, localCode, draftSyncClient);
                    },
                    onRetryAfter: ({ retryAfterMs }) => {
                        if (!live()) return;
                        const seconds = Math.max(1, Math.round((Number(retryAfterMs) || 0) / 1000));
                        toast(
                            t(
                                `Đồng bộ bản nháp tạm dừng ${seconds}s do máy chủ giới hạn. Bản nháp vẫn được lưu trên máy.`,
                                `Draft sync paused for ${seconds}s by server rate limit. Your draft is still saved locally.`,
                            ),
                            { kind: 'warning', timeout: 3200 },
                        );
                    },
                }
                : null,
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
            editorFacade = { getValue: () => sdWorkbench.getValue(), setValue: (v) => sdWorkbench.setValue(v), layout: () => sdWorkbench.layout() };
        } else {
            editorFacade = { getValue: () => textarea.value, setValue: (v) => { textarea.value = v; } };
        }
        clientState.editor = editorFacade;
        textarea.addEventListener('input', () => draftSession?.saveDraft());
        customInput.addEventListener('input', () => {
            if (supportsCustom && customInput.value.trim().length > 0 && runKind.value !== 'custom') {
                runKind.value = 'custom';
                setAvailability();
            }
            draftSession?.scheduleCustomInputSave();
        });
        draftSession.restoreDraft();

        const resultHeading = el('h3', { id: 'cn-result-heading' });
        onRelabel(() => { resultHeading.textContent = t('Kết quả', 'Results'); });
        const resultHint = el('p', { id: 'cn-run-submit-hint', class: 'cn-result-meta' });
        onRelabel(() => {
            resultHint.textContent = isSysDesign
                ? t('Chạy mô phỏng kiểm tra sóng tải công khai. Nộp bài chấm cả ẩn tải & tính sao.', 'Run simulates public waves. Submit grades hidden chaos waves and awards stars.')
                : isPattern
                  ? t('Chạy kiểm tra kiểm định AST + Phase A/B. Nộp bài kích hoạt thêm Phase C (OCP Probe).', 'Run checks AST structure + Phase A/B. Submit additionally runs Phase C (OCP Probe).')
                  : t('Run kiểm tra mẫu. Submit chấm toàn bộ bộ test.', 'Run checks samples. Submit grades the full test suite.');
        });
        const resultStatus = el('p', { id: 'cn-result-status', class: 'cn-sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
        const resultBody = el('div', { class: 'cn-result-body' });
        const resultBox = el('div', { id: 'cn-console-result', class: 'cn-results', role: 'tabpanel', 'aria-labelledby': supportsCustom ? 'cn-console-tab-result' : 'cn-result-heading' }, [resultHeading, resultHint, resultBody]);

        const defaultRunLabel = () => isSysDesign ? t('▷ Chạy mô phỏng', '▷ Run simulation') : isPattern ? t('▷ Chạy kiểm tra', '▷ Run checks') : t('▷ Chạy mẫu', '▷ Run samples');
        const run = button(defaultRunLabel(), () => submissionSession?.submit('run'));
        const submitButton = button('', () => submissionSession?.submit('submit'), true);
        onRelabel(() => { submitButton.textContent = t('Nộp bài →', 'Submit →'); });
        run.setAttribute('aria-describedby', 'cn-run-submit-hint');
        submitButton.setAttribute('aria-describedby', 'cn-run-submit-hint');
        run.dataset.action = 'run';
        submitButton.dataset.action = 'submit';
        const cancel = button('', () => submissionSession?.cancel());
        cancel.dataset.action = 'cancel';
        onRelabel(() => { cancel.textContent = t('Hủy chấm', 'Cancel judging'); });
        cancel.hidden = true;

        const resultPanel = createWorkspaceResultPanel({
            problem, pid, isSysDesign, isPattern, resultBox, resultBody, resultStatus, cancelButton: cancel, live,
            getCurrent: () => submissionSession?.getCurrent() ?? null,
            getSdWorkbench: () => sdWorkbench,
        });
        const capability = () => clientState.capabilities.find((c) => c.mode === problem.mode && c.runtimeId === runtime);
        const available = () => !clientState.sessionInvalid && clientState.session?.user && capability()?.available;
        const runAvailable = () => available() && (runKind.value !== 'custom' || capability()?.customRunAvailable === true);
        const availability = el('small');
        function setAvailability() {
            const busy = submissionSession?.isSending() ?? false;
            run.disabled = busy || !runAvailable();
            submitButton.disabled = busy || !available();
            run.textContent = runKind.value === 'custom' ? t('▷ Chạy tùy chọn', '▷ Run custom input') : defaultRunLabel();
            availability.textContent = !clientState.session?.user
                ? t('Đăng nhập để chạy và nộp bài.', 'Sign in to run and submit.')
                : !available()
                  ? t('Máy chấm cho lựa chọn này chưa sẵn sàng.', 'The selected executor is not available.')
                  : !runAvailable()
                    ? errorMessage({ code: 'CUSTOM_INPUT_NOT_CERTIFIED' })
                    : t('Ctrl+Enter để chạy · Ctrl+Shift+Enter để nộp', 'Ctrl+Enter to run · Ctrl+Shift+Enter to submit');
        }
        runKind.addEventListener('change', () => { layout?.setConsoleTabFromRunKind(); setAvailability(); });
        setAvailability();

        const statementPane = createWorkspaceStatementPane({
            problem, base, isSqlQuery, supportsCustom, getRuntime: () => runtime, localized, copyText, runKind, customInput,
            getLayout: () => layout, getDraftSession: () => draftSession, setAvailability, syncQuickSampleActive, tx, attrTx, onRelabel,
        });
        // The dialog mounts in the global #cn-overlay-root, so the view owns it:
        // teardown closes it and `live()` is re-checked after every await.
        const confirms = createConfirmGate(); onDispose(() => confirms.dispose());
        runtimeSelect.addEventListener('change', async () => {
            if (draftSession?.isDirty()) {
                const switchLanguage = await confirms.ask({
                    title: t('Đổi ngôn ngữ', 'Change language'),
                    body: t('Đổi ngôn ngữ? Bản nháp hiện tại đã được lưu riêng.', 'Switch language? The current draft is saved separately.'),
                    confirmLabel: t('Đổi', 'Switch'),
                    cancelLabel: t('Ở lại', 'Stay'),
                    returnFocusTo: runtimeSelect,
                });
                if (!live()) return;
                if (!switchLanguage) {
                    runtimeSelect.value = runtime;
                    return;
                }
            }
            draftSession?.flushDraft();
            draftSession?.flushCustomInput();
            runtime = runtimeSelect.value;
            draftSession?.restoreDraft();
            editorGutter?.sync();
            if (isSqlQuery) statementPane.renderAllSqlSamples();
            setAvailability();
            clientState.editor?.setLanguage?.({ cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript', postgresql: 'sql', mysql: 'sql' }[runtime]);
        });

        const reset = button('', async () => {
            const replaceDraft = await confirms.ask({
                title: t('Đặt lại mã nguồn', 'Reset code'),
                body: t('Thay nội dung hiện tại bằng mã khởi đầu?', 'Replace the current draft with starter code?'),
                confirmLabel: t('Đặt lại', 'Reset'),
                cancelLabel: t('Hủy', 'Cancel'),
                danger: true,
                returnFocusTo: reset,
            });
            if (!live() || !replaceDraft) return;
            clientState.editor?.setValue(starter());
            editorGutter?.sync();
            draftSession?.saveDraft();
        });
        onRelabel(() => { reset.textContent = t('Đặt lại', 'Reset'); });
        reset.classList.add('small');
        reset.dataset.action = 'reset';

        const editorToolbar = createWorkspaceEditorToolbar({
            app, clientState, isSysDesign, textarea, getMonacoRef: () => monacoRef, getEditorGutter: () => editorGutter,
            getLayout: () => layout, copyText, tx, attrTx, onRelabel,
        });
        const secondaryTabs = createWorkspaceSecondaryTabs({
            problem, pid, isSysDesign, isPattern, getLocale, localized, viewSignal, live, tx, onRelabel, onDispose,
        });
        layout = createWorkspaceLayoutController({
            isSysDesign, supportsCustom, problem,
            showArchTab: Boolean((isPattern && problem.designPattern) || (isSysDesign && problem.systemDesign)),
            tabProblemContent: statementPane.tabProblemContent,
            tabArchContent: secondaryTabs.tabArchContent,
            tabEditorialContent: secondaryTabs.tabEditorialContent,
            tabHistoryContent: secondaryTabs.tabHistoryContent,
            runKind, customPanel, resultBox, resultStatus, quickSampleButtons,
            loadSampleIntoCustom: statementPane.loadSampleIntoCustom,
            onHistoryTabActivated: () => { if (!secondaryTabs.isHistoryLoaded()) secondaryTabs.loadInlineHistory(); },
            onAvailabilityChange: setAvailability,
            onEditorLayout: () => clientState.editor?.layout?.(),
            tx, attrTx, onRelabel,
        });

        const editorColumn = el('section', { class: 'cn-editor-column', 'aria-label': t('Trình soạn thảo', 'Editor') }, [
            el('div', { class: 'cn-editor-toolbar' }, [runtimeSelect, !isSysDesign ? editorToolbar.toolGroup : null, el('span', { class: 'cn-spacer' }), !isSysDesign ? editorToolbar.copyCodeBtn : null, reset]),
            isSysDesign ? sdWorkbench.root : editorGutter.surface,
            !isSysDesign ? monacoHost : null,
            el('div', { class: 'cn-editor-info' }, [editorGutter?.statusBar, draftStatus]),
            el('div', { class: 'cn-runbar' }, [availability, layout.consoleToggleBtn, run, submitButton, cancel].filter(Boolean)),
            layout.consoleSep,
            layout.consoleEl,
        ]);
        attrTx(editorColumn, 'aria-label', 'Trình soạn thảo', 'Editor');
        const { panels, mobileTabs } = layout.attachWorkspacePanels(editorColumn);

        timer = createWorkspaceTimer({ live, attrTx });
        onDispose(() => timer?.dispose());
        // 07.6: learner-visible bug report bound to this problem and, when the
        // workspace has them, the current revision and submission record. The
        // modal reads the binding at submit time, so a report filed after a
        // judgement carries that record's id.
        const reportTicket = createSupportTicketModal({
            getBinding: () => ({
                problemId: problem.problemId,
                revisionId: problem.revisionId ?? problem.revision?.id ?? null,
                recordId: submissionSession?.getCurrent()?.recordId ?? null,
            }),
            apiFn: (path, body) => guardedApi(main, path, body),
        });
        onDispose(() => reportTicket.dispose());
        const reportBtn = supportTicketTrigger(() => reportTicket.open());
        onRelabel(() => { reportBtn.textContent = t('Báo lỗi đề', 'Report a problem'); });
        const { headerEl, problemDrawer, tutorDrawer, navigateRelative } = createWorkspaceHeader({
            main, base, pid, problem, isSysDesign, timer, live, tx, attrTx, onRelabel, onDispose,
            actions: [reportBtn],
        });

        if (!live()) return;
        if (clientState.sessionInvalid) { renderSessionInvalid(); return; }
        main.replaceChildren(headerEl, mobileTabs, panels);
        main.removeAttribute('aria-busy');

        refreshView = () => {
            for (const apply of relabels) apply();
            secondaryTabs.refreshBlueprint();
            sdWorkbench?.refresh?.();
            editorGutter?.sync();
            problemDrawer?.refresh();
            tutorDrawer?.refresh();
            setAvailability();
            if (secondaryTabs.isHistoryLoaded() && secondaryTabs.hasInlineHistoryData()) secondaryTabs.renderInlineHistory();
            else if (layout?.getActiveLeftTab() === 'history' && !clientState.session?.user) secondaryTabs.renderInlineHistory();
            if (submissionSession?.getCurrent()) resultPanel.renderResult();
            layout?.refreshSplit();
        };

        layout.mountSplitPane();
        editorToolbar.applyZen();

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
            if (window.__codenavi && window.__codenavi.workspace === workspaceActions) delete window.__codenavi.workspace;
        });

        const lifecycle = bindWorkspaceLifecycle({
            win: window, doc: document, live,
            onPagehide: () => { draftSession?.flushDraft(); draftSession?.flushCustomInput(); submissionSession?.clearPollTimer(); },
            onVisibility: () => {
                if (timer?.isRunning()) timer.paintTimer();
                if (document.hidden) { draftSession?.flushDraft(); draftSession?.flushCustomInput(); }
            },
            onResume: () => { freshSession(main).catch(() => {}); timer?.paintTimer(); refreshView(); },
        });
        onDispose(() => lifecycle.dispose());

        const onEditorEnter = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submissionSession?.submit(e.shiftKey ? 'submit' : 'run'); } };
        textarea.addEventListener('keydown', onEditorEnter);
        customInput.addEventListener('keydown', onEditorEnter);
        const onWorkspaceShortcut = (e) => {
            if (!live() || e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
            if (anyModalOpen() || isEditableTarget(e.target) || submissionSession?.isSending()) return;
            e.preventDefault();
            submissionSession?.submit(e.shiftKey ? 'submit' : 'run');
        };
        document.addEventListener('keydown', onWorkspaceShortcut);
        onDispose(() => document.removeEventListener('keydown', onWorkspaceShortcut));

        if (!isSysDesign && window.HydroExports?.loadMonaco) {
            await tryMountMonacoEditor({
                app, monacoHost, textarea, runtime, editorToolbar, editorGutter, fallbackFacade: editorFacade,
                live, getDraftSession: () => draftSession, getSubmissionSession: () => submissionSession,
                onMounted: (ref, facade) => { monacoRef = ref; editorFacade = facade; clientState.editor = facade; },
            });
        }

        submissionSession = createWorkspaceSubmissionSession({
            main, pid, problem, isSysDesign, supportsCustom, viewSignal, live,
            getRuntime: () => runtime,
            getRunKind: () => runKind.value,
            getCustomInputValue: () => customInput.value,
            isAvailable: available,
            isRunAvailable: runAvailable,
            setBusyButtons: (busy) => { run.disabled = busy; submitButton.disabled = busy; },
            setCancelDisabled: (disabled) => { cancel.disabled = disabled; },
            setAvailability,
            onInvalidateSubmit: (problemId) => { invalidateCatalog(); invalidateProfileStrip(); resultPanel.invalidateRecommendations(problemId); },
            onAfterSubmit: () => {
                secondaryTabs.invalidateHistory();
                layout?.showConsoleResult();
                if (layout?.getActiveLeftTab() === 'history') secondaryTabs.loadInlineHistory().catch(() => {});
            },
            onResume: () => { secondaryTabs.invalidateHistory(); },
            onRenderResult: (record) => resultPanel.renderResult(record),
        });
        submissionSession.resumePendingSubmission();
    }

    await boot();

    return {
        refresh() { if (!live()) return; refreshView(); },
        dispose() {
            if (disposed) return;
            disposed = true;
            try { viewController.abort(); } catch {}
            submissionSession?.dispose(); submissionSession = null;
            draftSession?.dispose(); draftSession = null;
            timer?.dispose(); timer = null;
            try { main.removeAttribute('aria-busy'); } catch {}
            for (const fn of disposers.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
            try { layout?.dispose(); } catch (e) { console.error(e); }
            layout = null;
            try { monacoRef?.instance.dispose(); } catch (e) { console.error(e); }
            if (monacoRef && clientState.monacoInstance === monacoRef.monaco) clientState.monacoInstance = null;
            monacoRef = null;
            if (editorFacade && clientState.editor === editorFacade) clientState.editor = null;
            editorFacade = null;
        },
    };
}
