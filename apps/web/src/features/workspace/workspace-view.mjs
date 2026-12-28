import {
    starGlyphs,
    draftKey,
    operationFingerprint,
    cellText,
    boundedDelay,
    applyPolledRecord,
    stringifyJson,
    customInputDraftKey,
    customRunInput,
    writeDraft,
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
    verdictBadge,
    runOutputBlock,
    uid,
} from '../../core/ui/dom.mjs';

import { t, getLocale, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { icon } from '../../core/ui/icons.mjs';

import { api, base, freshSession, guardedApi, clientState } from '../../core/http/api.mjs';
import { anyModalOpen, isEditableTarget } from '../../core/interactions/shortcuts.mjs';

import { createSplitPane } from '../../components/split-pane.mjs';

import { diffView, sampleChips, outputsMatch } from '../../components/diff-view.mjs';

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

import { createPatternBlueprint, renderPatternVerdict } from '../../components/pattern-studio.mjs';

import { invalidateProfileStrip } from '../../components/profile-strip.mjs';
import { loadSettings, saveSettings, FONT_SIZE_MIN, FONT_SIZE_MAX } from '../../domain/editor-settings.mjs';

import { recommendNextProblem } from '../../domain/recommendations.mjs';

const CONSOLE_SPLIT_KEY = 'codenavi.consoleSplit';

function formatElapsed(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
}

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

function navigateInPlace(path) {
    const target = `${base}${path.startsWith('/') ? path : `/${path}`}`;
    const url = new URL(target, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search) return;
    history.pushState(null, '', url.pathname + url.search + url.hash);
    window.dispatchEvent(new PopStateEvent('popstate'));
}

/** L2: lifecycle codes mapped through t() (verdict codes stay universal, e.g. AC/WA). */
const LIFECYCLE_LABELS = {
    queued: ['Đang chờ', 'Queued'],
    preparing: ['Đang chuẩn bị', 'Preparing'],
    compiling: ['Đang biên dịch', 'Compiling'],
    running: ['Đang chạy', 'Running'],
    checking: ['Đang kiểm tra', 'Checking'],
    finished: ['Hoàn tất', 'Finished'],
    canceled: ['Đã hủy', 'Canceled'],
};

function lifecycleLabel(lifecycle) {
    const pair = LIFECYCLE_LABELS[lifecycle];
    return pair ? t(pair[0], pair[1]) : String(lifecycle || '');
}

// Friendly localized text for raw judge reason codes surfaced in result meta.
const REASON_LABELS = {
    ALL_PATTERN_CHECKS_PASSED: ['Đạt mọi kiểm tra mẫu thiết kế', 'All pattern checks passed'],
    ANTI_PATTERN_TYPE_SWITCH_DETECTED: [
        'Phát hiện rẽ nhánh theo kiểu hoặc chuỗi',
        'Conditional type/string branching detected',
    ],
    TIGHT_CONCRETE_COUPLING: [
        'Phụ thuộc trực tiếp vào lớp cụ thể',
        'Direct coupling to concrete classes',
    ],
    MISSING_COMPOSITION_DELEGATION: [
        'Thiếu ủy quyền gọi collaborator abstraction',
        'Missing delegation to collaborator abstraction',
    ],
    MISSING_REQUIRED_DECLARATION: [
        'Thiếu lớp, interface hoặc phương thức bắt buộc',
        'Missing required declaration',
    ],
    BROKEN_ENCAPSULATION: ['Thuộc tính nội bộ chưa được đóng gói', 'Internal state is not encapsulated'],
    OCP_EXTENSION_PROBE_FAILED: [
        'Kiểm thử mở rộng OCP thất bại',
        'OCP extension probe failed',
    ],
    STRUCTURAL_RULE_FAILED: ['Chưa đạt kiểm tra cấu trúc', 'Structural rule failed'],
    FUNCTIONAL_PARITY_FAILED: ['Chưa đạt kiểm tra hành vi chức năng', 'Functional parity failed'],
    PATTERN_INVARIANT_FAILED: ['Chưa đạt bất biến mẫu thiết kế', 'Pattern invariant failed'],
    SKIPPED_STRUCTURAL_FAIL: [
        'Bỏ qua vì chưa đạt kiểm tra cấu trúc',
        'Skipped after structural failure',
    ],
    HARNESS_PROTOCOL_VIOLATION: ['Lỗi giao thức bộ chấm mẫu', 'Pattern harness protocol violation'],
    COMPILE_ERROR: ['Lỗi biên dịch', 'Compile error'],
    PATTERN_EXECUTION_ERROR: ['Lỗi thực thi bộ chấm mẫu', 'Pattern execution error'],
    SOURCE_LIMIT: ['Mã nguồn vượt quá giới hạn', 'Source limit exceeded'],
    CANCELED: ['Đã hủy', 'Canceled'],
    CUSTOM_RUN_COMPLETED: ['Đã chạy xong', 'Run completed'],
};

function reasonLabel(code) {
    const pair = REASON_LABELS[code];
    return pair ? t(pair[0], pair[1]) : String(code || '');
}

function recordBadge(record) {
    const badge = verdictBadge(record);
    const ungraded =
        record.purpose === 'run' &&
        record.runKind === 'custom' &&
        record.verdict == null &&
        record.executionStatus === 'completed';
    if (!record.verdict && !ungraded) badge.textContent = lifecycleLabel(record.lifecycle);
    return badge;
}

function reducedMotion() {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function clampInt(value, min, max, fallback) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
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
    const tx = (node, vi, en) => {
        const apply = () => {
            node.textContent = t(vi, en);
        };
        apply();
        relabels.push(apply);
        return node;
    };
    const attrTx = (node, name, vi, en) => {
        const apply = () => {
            node.setAttribute(name, t(vi, en));
        };
        apply();
        relabels.push(apply);
        return node;
    };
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
    let timer = null;
    let draftTimer = null;
    let customInputTimer = null;
    let lastSavedSource = null;
    let current = null;
    let pendingOperation = null;
    let pollCheckCount = 0;
    let lost = 0;
    let sending = false;
    let cancelBusy = false;
    let reconnectNoticeShown = null;
    let lastResultStatusKey = '';
    let monacoRef = null;
    let editorFacade = null;
    let editorGutter = null;
    let problemDrawer = null;
    let timerInterval = null;
    let split = null;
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
        let dirty = false;
        let restoringDraft = false;

        const isSysDesign = problem.mode === 'system_design';
        const isPattern = problem.mode === 'design_pattern';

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
                  onInput: () => saveDraft(),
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

        // P5: draft writes are debounced 300ms and skip unchanged values; flush on
        // runtime switch, pagehide/visibilitychange and view dispose.
        function flushDraft() {
            clearTimeout(draftTimer);
            draftTimer = null;
            if (clientState.sessionInvalid || clientState.suppressDraftWrite || !clientState.editor) return;
            const key = draftKey(clientState.session, problem, runtime);
            if (!key) return;
            const value = clientState.editor.getValue();
            if (value === lastSavedSource) return;
            if (writeDraft(key, value)) {
                lastSavedSource = value;
                draftStatusState = 'saved';
            } else {
                draftStatusState = 'unavailable';
            }
            applyDraftStatus();
        }

        function saveDraft() {
            if (restoringDraft) return;
            if (clientState.sessionInvalid || clientState.suppressDraftWrite || !clientState.editor) return;
            if (clientState.editor.getValue() === lastSavedSource) {
                dirty = false;
                return;
            }
            dirty = true;
            clearTimeout(draftTimer);
            draftTimer = setTimeout(flushDraft, 300);
        }

        function flushCustomInput() {
            clearTimeout(customInputTimer);
            customInputTimer = null;
            if (clientState.sessionInvalid || clientState.suppressDraftWrite) return;
            const key = customInputDraftKey(clientState.session, problem, runtime);
            if (key) writeDraft(key, customInput.value);
        }

        let sdWorkbench = null;
        if (isSysDesign) {
            sdWorkbench = createSysDesignWorkbench({
                problem,
                getLocale,
                onChange: () => saveDraft(),
                onRun: () => submit('run'),
                onSubmit: () => submit('submit'),
                storageKey: draftKey(clientState.session, problem, runtime),
            });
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

        function restoreDraft() {
            const key = draftKey(clientState.session, problem, runtime);
            let value;
            try {
                value = key ? localStorage.getItem(key) : null;
            } catch {}
            restoringDraft = true;
            try {
                clientState.editor?.setValue(value ?? starter());
            } finally {
                restoringDraft = false;
            }
            editorGutter?.sync();
            lastSavedSource = clientState.editor?.getValue?.() ?? null;
            const inputKey = customInputDraftKey(clientState.session, problem, runtime);
            const sample = problem.samples?.[0]?.input;
            customInput.value =
                (inputKey ? storage.get(inputKey) : null) ??
                (problem.mode === 'stdin_stdout'
                    ? String(sample ?? '')
                    : stringifyJson(sample ?? [], 2));
            syncQuickSampleActive(-1);
            dirty = false;
        }

        textarea.addEventListener('input', saveDraft);
        customInput.addEventListener('input', () => {
            syncQuickSampleActive(-1);
            if (clientState.sessionInvalid || clientState.suppressDraftWrite) return;
            clearTimeout(customInputTimer);
            customInputTimer = setTimeout(flushCustomInput, 300);
        });
        restoreDraft();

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
        const nextRecCache = new Map();

        function nextRecReasonText(rec) {
            const reason = rec?.reason;
            if (reason && typeof reason === 'object') {
                const locale = getLocale();
                return reason[locale] || reason.vi || reason.en || String(rec?.reasonKey || '');
            }
            return String(reason || rec?.reasonKey || '');
        }

        function buildNextRecBlock(rec) {
            const link = el(
                'a',
                {
                    class: 'cn-next-rec-link',
                    href: `${base}/problems/${rec.problemId}`,
                    'data-next-rec-problem': String(rec.problemId),
                },
                [
                    el('span', {
                        class: 'cn-next-rec-link-text',
                        text: `#${rec.problemId} ${displayProblemTitle(rec.title ?? '')}`,
                    }),
                    el('span', { class: 'cn-next-rec-arrow', 'aria-hidden': 'true' }, [
                        icon('chevronRight', { size: 14 }),
                    ]),
                ],
            );
            const reasonText = nextRecReasonText(rec);
            return el('div', { class: 'cn-next-rec' }, [
                el('span', {
                    class: 'cn-next-rec-label',
                    text: t('Bài tiếp theo được đề xuất:', 'Recommended next:'),
                }),
                link,
                reasonText ? el('p', { class: 'cn-next-rec-reason', text: reasonText }) : null,
            ]);
        }

        function appendNextRecommendation() {
            if (!live() || clientState.sessionInvalid || !current) return;
            if (
                !(
                    current.purpose === 'submit' &&
                    current.lifecycle === 'finished' &&
                    current.verdict === 'AC'
                )
            ) {
                return;
            }
            const recordId = current.recordId;
            const problemId = problem.problemId;
            let entry = nextRecCache.get(problemId);
            if (!entry) {
                entry = { items: null, loading: null };
                nextRecCache.set(problemId, entry);
            }
            const isDisplayed = () =>
                live() &&
                !clientState.sessionInvalid &&
                Boolean(current) &&
                current.recordId === recordId &&
                current.purpose === 'submit' &&
                current.lifecycle === 'finished' &&
                current.verdict === 'AC';
            const renderNow = () => {
                if (!isDisplayed() || !entry.items) return;
                let rec = null;
                try {
                    rec = recommendNextProblem(entry.items, problemId);
                } catch {
                    rec = null;
                }
                if (!rec || rec.problemId == null) return;
                if (resultBody.querySelector('.cn-next-rec')) return;
                resultBody.append(buildNextRecBlock(rec));
            };
            if (entry.items) {
                renderNow();
                return;
            }
            if (!entry.loading) {
                try {
                    entry.loading = fetchAllProblems()
                        .then((items) => {
                            entry.items = Array.isArray(items) ? items : [];
                            return entry.items;
                        })
                        .catch(() => {
                            entry.loading = null;
                            return null;
                        });
                } catch {
                    entry.loading = null;
                }
            }
            entry.loading?.then((loaded) => {
                if (!loaded) return;
                renderNow();
            });
        }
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

        const run = button(defaultRunLabel(), () => submit('run'));
        const submitButton = button('', () => submit('submit'), true);
        onRelabel(() => {
            submitButton.textContent = t('Nộp bài →', 'Submit →');
        });
        // S6: disabled run/submit buttons explain themselves via the hint paragraph.
        run.setAttribute('aria-describedby', 'cn-run-submit-hint');
        submitButton.setAttribute('aria-describedby', 'cn-run-submit-hint');
        run.dataset.action = 'run';
        submitButton.dataset.action = 'submit';
        const cancel = button('', async () => {
            if (!live() || cancelBusy || !current) return;
            cancelBusy = true;
            cancel.disabled = true;
            const expectedId = current.recordId;
            try {
                await freshSession(main);
                // The cancel intent was captured for `expectedId`: still deliver it
                // even if a newer run starts meanwhile; only the response apply is fenced.
                if (!live() || clientState.sessionInvalid) return;
                const incoming = await api(`/submissions/${expectedId}/cancel`, {});
                if (!live() || clientState.sessionInvalid || current?.recordId !== expectedId) return;
                current = applyPolledRecord(current, expectedId, incoming);
                renderResult();
            } catch (e) {
                if (!live()) return;
                notice(errorMessage(e), true);
            } finally {
                cancelBusy = false;
                if (live()) cancel.disabled = false;
            }
        });
        onRelabel(() => {
            cancel.textContent = t('Hủy chấm', 'Cancel judging');
        });
        cancel.hidden = true;

        const capability = () =>
            clientState.capabilities.find((c) => c.mode === problem.mode && c.runtimeId === runtime);
        const available = () => !clientState.sessionInvalid && clientState.session?.user && capability()?.available;
        const runAvailable = () =>
            available() && (runKind.value !== 'custom' || capability()?.customRunAvailable === true);
        const availability = el('small');

        function setAvailability() {
            run.disabled = sending || !runAvailable();
            submitButton.disabled = sending || !available();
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

        let activeConsoleTab = 'result';
        let syncConsoleTabs = () => {};

        runKind.addEventListener('change', () => {
            if (runKind.value === 'custom') activeConsoleTab = 'testcase';
            else if (activeConsoleTab === 'testcase') activeConsoleTab = 'result';
            syncConsoleTabs();
            setAvailability();
        });
        setAvailability();

        runtimeSelect.addEventListener('change', () => {
            if (
                dirty &&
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
            flushDraft();
            flushCustomInput();
            runtime = runtimeSelect.value;
            restoreDraft();
            editorGutter?.sync();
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
                saveDraft();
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
            panels.classList.toggle('is-zen', editorPrefs.zen && !isSysDesign);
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
        const specItems = [];
        if (Number.isFinite(problem.limits?.cpuMs)) {
            const secs = problem.limits.cpuMs / 1000;
            const timeText = secs >= 1 ? `${secs % 1 === 0 ? secs.toFixed(0) : secs.toFixed(1)}s` : `${problem.limits.cpuMs}ms`;
            specItems.push(
                el('span', { class: 'cn-work-spec-item' }, [
                    el('span', { class: 'cn-work-spec-label', text: t('Thời gian:', 'Time:') }),
                    el('strong', { text: timeText }),
                ]),
            );
        }
        if (Number.isFinite(problem.limits?.memoryMb)) {
            specItems.push(
                el('span', { class: 'cn-work-spec-item' }, [
                    el('span', { class: 'cn-work-spec-label', text: t('Bộ nhớ:', 'Memory:') }),
                    el('strong', { text: `${problem.limits.memoryMb} MB` }),
                ]),
            );
        }
        const specStrip = el('div', { class: 'cn-work-spec-strip' }, [
            el('div', { class: 'cn-work-spec-meta' }, [
                ...specItems,
                el('span', { class: 'cn-work-spec-item' }, [
                    el('span', { class: 'cn-work-spec-label', text: t('Chế độ:', 'Track:') }),
                    el('strong', { text: MODE_LABELS[problem.mode] || problem.mode }),
                ]),
            ]),
            el('a', {
                class: 'cn-work-spec-link',
                href: `${base}/history?problemId=${problem.problemId}`,
                text: t('Lịch sử bài này →', 'My submissions →'),
            }),
        ]);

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
                specStrip,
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
            tabProblemContent.append(schemaHeading, pre(problem.sqlSchema));
        }
        function formatSampleInput(sample) {
            return problem.mode === 'stdin_stdout'
                ? String(sample?.input ?? '')
                : stringifyJson(sample?.input ?? [], 2);
        }
        function formatSampleExpected(sample) {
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
            activeConsoleTab = 'testcase';
            syncConsoleTabs();
            setAvailability();
            flushCustomInput();
            if (window.matchMedia('(max-width: 740px)').matches) {
                setMobilePanel('editor');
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
            tabProblemContent.append(
                el('section', { class: 'cn-sample' }, [
                    el('div', { class: 'cn-sample-head' }, [sampleHeading, useSampleBtn]),
                    el('div', { class: 'cn-sample-block-head' }, [inputLabel, copyInBtn]),
                    pre(formatCompactSampleValue(s.input)),
                    el('div', { class: 'cn-sample-block-head' }, [expectedLabel, copyOutBtn]),
                    pre(formatCompactSampleValue(s.expected)),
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

        const leftTabsMeta = [
            {
                id: 'problem',
                label: () => t('Đề bài', 'Problem'),
                pane: tabProblemContent,
            },
            {
                id: 'arch',
                label: () => t('Kiến trúc / UML', 'Architecture / UML'),
                pane: tabArchContent,
            },
            {
                id: 'editorial',
                label: () => t('Lời giải', 'Editorial'),
                pane: tabEditorialContent,
            },
            {
                id: 'history',
                label: () => t('Lịch sử', 'History'),
                pane: tabHistoryContent,
            },
        ];
        let activeLeftTab = 'problem';
        const leftTabButtons = new Map();
        const leftTabBar = attrTx(
            el('div', { class: 'cn-left-tabs', role: 'tablist' }),
            'aria-label',
            'Nội dung bài tập',
            'Problem content',
        );
        function activateLeftTab(id, { focus = false } = {}) {
            activeLeftTab = id;
            for (const m of leftTabsMeta) {
                const on = m.id === activeLeftTab;
                m.pane.hidden = !on;
                const b = leftTabButtons.get(m.id);
                if (!b) continue;
                b.classList.toggle('active', on);
                b.setAttribute('aria-selected', String(on));
                b.setAttribute('tabindex', on ? '0' : '-1');
            }
            if (activeLeftTab === 'history' && !historyLoaded) loadInlineHistory();
            if (focus) leftTabButtons.get(activeLeftTab)?.focus();
        }
        function onLeftTabKeydown(event, index) {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            let next = index;
            if (event.key === 'ArrowLeft') next = (index - 1 + leftTabsMeta.length) % leftTabsMeta.length;
            else if (event.key === 'ArrowRight') next = (index + 1) % leftTabsMeta.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = leftTabsMeta.length - 1;
            activateLeftTab(leftTabsMeta[next].id, { focus: true });
        }
        for (const [index, item] of leftTabsMeta.entries()) {
            const btn = el('button', {
                type: 'button',
                role: 'tab',
                id: `cn-left-tab-${item.id}`,
                class: `cn-left-tab${item.id === activeLeftTab ? ' active' : ''}`,
                'aria-selected': String(item.id === activeLeftTab),
                'aria-controls': item.pane.id,
                tabindex: item.id === activeLeftTab ? '0' : '-1',
                'data-left-tab': item.id,
                'data-action': 'switch-left-tab',
                text: item.label(),
                onclick: () => activateLeftTab(item.id),
                onkeydown: (event) => onLeftTabKeydown(event, index),
            });
            onRelabel(() => {
                btn.textContent = item.label();
            });
            leftTabButtons.set(item.id, btn);
            leftTabBar.append(btn);
        }

        const statement = el('article', { class: 'cn-statement' }, [
            leftTabBar,
            tabProblemContent,
            tabArchContent,
            tabEditorialContent,
            tabHistoryContent,
        ]);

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

        // Vertical console split (Editor / Console), persisted under codenavi.consoleSplit.
        const defaultConsoleSplitPct = supportsCustom ? 42 : 30;
        let consoleSplitPct = clampInt(
            storage.get(CONSOLE_SPLIT_KEY),
            22,
            68,
            defaultConsoleSplitPct,
        );
        const consoleEl = el('div', { class: 'cn-console' });
        const consoleSep = !isSysDesign
            ? el('div', {
                  class: 'cn-console-separator',
                  role: 'separator',
                  tabindex: '0',
                  'aria-orientation': 'horizontal',
                  'aria-valuemin': '22',
                  'aria-valuemax': '68',
                  'aria-valuenow': String(consoleSplitPct),
              }, [el('div', { class: 'cn-console-grip' })])
            : null;
        if (consoleSep) {
            attrTx(
                consoleSep,
                'aria-label',
                'Kéo hoặc dùng phím mũi tên lên/xuống để đổi chiều cao bảng kết quả',
                'Drag or use up/down arrow keys to resize the console panel',
            );
        }
        let consoleCollapsed = false;
        const consoleToggleBtn = !isSysDesign
            ? el('button', {
                  type: 'button',
                  class: 'cn-button small ghost cn-console-toggle',
                  'aria-expanded': 'true',
                  onclick: () => {
                      consoleCollapsed = !consoleCollapsed;
                      applyConsoleHeight();
                      clientState.editor?.layout?.();
                  },
              })
            : null;
        if (consoleToggleBtn) {
            onRelabel(() => {
                consoleToggleBtn.textContent = consoleCollapsed
                    ? t('▲ Mở kết quả', '▲ Expand console')
                    : t('▼ Thu gọn', '▼ Collapse');
                consoleToggleBtn.setAttribute(
                    'aria-label',
                    consoleCollapsed
                        ? t('Mở rộng bảng kết quả', 'Expand console panel')
                        : t('Thu gọn bảng kết quả để tối đa hóa trình soạn thảo', 'Collapse console to maximize editor'),
                );
            });
        }
        function applyConsoleHeight() {
            if (isSysDesign) return;
            consoleEl.classList.toggle('is-collapsed', consoleCollapsed);
            consoleEl.style.flex = consoleCollapsed ? '0 0 auto' : `0 1 ${consoleSplitPct}%`;
            if (consoleSep) {
                consoleSep.hidden = consoleCollapsed;
                consoleSep.setAttribute('aria-valuenow', String(consoleSplitPct));
            }
            if (consoleToggleBtn) {
                consoleToggleBtn.setAttribute('aria-expanded', String(!consoleCollapsed));
                consoleToggleBtn.textContent = consoleCollapsed
                    ? t('▲ Mở kết quả', '▲ Expand console')
                    : t('▼ Thu gọn', '▼ Collapse');
            }
        }

        function activateConsoleTab(tab, { focus = false } = {}) {
            activeConsoleTab = tab;
            if (tab === 'testcase') runKind.value = 'custom';
            syncConsoleTabs();
            setAvailability();
            if (focus) (tab === 'testcase' ? consoleTabTestcase : consoleTabResult)?.focus();
        }
        function onConsoleTabKeydown(event, index) {
            if (event.altKey || event.ctrlKey || event.metaKey) return;
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            let next = index;
            if (event.key === 'ArrowLeft') next = (index - 1 + 2) % 2;
            else if (event.key === 'ArrowRight') next = (index + 1) % 2;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = 1;
            activateConsoleTab(next === 0 ? 'testcase' : 'result', { focus: true });
        }
        const consoleTabTestcase = supportsCustom
            ? el('button', {
                  type: 'button',
                  role: 'tab',
                  id: 'cn-console-tab-testcase',
                  class: 'cn-console-tab',
                  'aria-controls': 'cn-console-testcase cn-console-samples',
                  'aria-selected': 'false',
                  tabindex: '-1',
                  onclick: () => activateConsoleTab('testcase'),
                  onkeydown: (event) => onConsoleTabKeydown(event, 0),
              })
            : null;
        if (consoleTabTestcase) tx(consoleTabTestcase, 'Testcase', 'Testcase');
        const consoleTabResult = supportsCustom
            ? el('button', {
                  type: 'button',
                  role: 'tab',
                  id: 'cn-console-tab-result',
                  class: 'cn-console-tab active',
                  'aria-controls': 'cn-console-result',
                  'aria-selected': 'true',
                  tabindex: '0',
                  onclick: () => activateConsoleTab('result'),
                  onkeydown: (event) => onConsoleTabKeydown(event, 1),
              })
            : null;
        if (consoleTabResult) tx(consoleTabResult, 'Kết quả', 'Test Result');

        const quickSampleBar =
            supportsCustom && Array.isArray(problem.samples) && problem.samples.length > 0
                ? el(
                      'div',
                      { id: 'cn-console-samples', class: 'cn-sample-quick', hidden: true },
                      problem.samples.map((s, i) => {
                          const b = el('button', {
                              type: 'button',
                              class: 'cn-sample-quick-btn',
                              'aria-pressed': 'false',
                              onclick: () => loadSampleIntoCustom(s, i),
                          });
                          tx(b, `Ví dụ ${i + 1}`, `Case ${i + 1}`);
                          quickSampleButtons.push(b);
                          return b;
                      }),
                  )
                : null;

        syncConsoleTabs = () => {
            if (!supportsCustom) return;
            const testcaseActive = activeConsoleTab === 'testcase';
            const resultActive = activeConsoleTab === 'result';
            consoleTabTestcase?.classList.toggle('active', testcaseActive);
            consoleTabResult?.classList.toggle('active', resultActive);
            consoleTabTestcase?.setAttribute('aria-selected', String(testcaseActive));
            consoleTabResult?.setAttribute('aria-selected', String(resultActive));
            if (consoleTabTestcase) consoleTabTestcase.setAttribute('tabindex', testcaseActive ? '0' : '-1');
            if (consoleTabResult) consoleTabResult.setAttribute('tabindex', resultActive ? '0' : '-1');
            const showCustom = testcaseActive && runKind.value === 'custom';
            if (quickSampleBar) quickSampleBar.hidden = !showCustom;
            customPanel.hidden = !showCustom;
            resultBox.hidden = !resultActive;
        };
        syncConsoleTabs();

        const consoleTabsEl = supportsCustom
            ? attrTx(
                  el('div', { class: 'cn-console-tabs', role: 'tablist' }, [
                      consoleTabTestcase,
                      consoleTabResult,
                  ]),
                  'aria-label',
                  'Bảng điều khiển',
                  'Console',
              )
            : null;
        const consoleHead = supportsCustom
            ? el('div', { class: 'cn-console-head' }, [
                  consoleTabsEl,
                  el('div', { class: 'cn-run-input-select' }, [runKind]),
              ])
            : null;

        consoleEl.append(
            ...[
                consoleHead,
                quickSampleBar,
                supportsCustom ? customPanel : null,
                resultBox,
                resultStatus,
            ].filter(Boolean),
        );

        const editorColumn = el('section', {
            class: 'cn-editor-column',
            'aria-label': t('Trình soạn thảo', 'Editor'),
        }, [
            toolbar,
            isSysDesign ? sdWorkbench.root : editorGutter.surface,
            !isSysDesign ? monacoHost : null,
            editorInfo,
            el('div', { class: 'cn-runbar' }, [availability, consoleToggleBtn, run, submitButton, cancel].filter(Boolean)),
            consoleSep,
            consoleEl,
        ]);
        if (!isSysDesign) applyConsoleHeight();
        attrTx(editorColumn, 'aria-label', 'Trình soạn thảo', 'Editor');

        if (consoleSep) {
            let draggingConsole = false;
            const onMove = (ev) => {
                if (!draggingConsole) return;
                const rect = editorColumn.getBoundingClientRect();
                if (rect.height <= 120) return;
                const pct = Math.round(((rect.bottom - ev.clientY) / rect.height) * 100);
                consoleSplitPct = Math.min(68, Math.max(22, pct));
                applyConsoleHeight();
                clientState.editor?.layout?.();
            };
            const onUp = () => {
                if (!draggingConsole) return;
                draggingConsole = false;
                storage.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
            };
            consoleSep.addEventListener('pointerdown', (ev) => {
                draggingConsole = true;
                consoleSep.setPointerCapture?.(ev.pointerId);
                ev.preventDefault();
            });
            consoleSep.addEventListener('pointermove', onMove);
            consoleSep.addEventListener('pointerup', onUp);
            consoleSep.addEventListener('pointercancel', onUp);
            const applyKeySplit = (next) => {
                consoleSplitPct = Math.min(68, Math.max(22, next));
                applyConsoleHeight();
                storage.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
                clientState.editor?.layout?.();
            };
            consoleSep.addEventListener('keydown', (ev) => {
                const step = ev.shiftKey ? 8 : 3;
                if (ev.key === 'ArrowUp') {
                    applyKeySplit(consoleSplitPct + step);
                    ev.preventDefault();
                } else if (ev.key === 'ArrowDown') {
                    applyKeySplit(consoleSplitPct - step);
                    ev.preventDefault();
                } else if (ev.key === 'Home') {
                    applyKeySplit(22);
                    ev.preventDefault();
                } else if (ev.key === 'End') {
                    applyKeySplit(68);
                    ev.preventDefault();
                }
            });
            consoleSep.addEventListener('dblclick', () => {
                consoleSplitPct = defaultConsoleSplitPct;
                applyConsoleHeight();
                storage.set(CONSOLE_SPLIT_KEY, String(consoleSplitPct));
                clientState.editor?.layout?.();
            });
        }
        statement.id = 'cn-panel-statement';
        editorColumn.id = 'cn-panel-editor';
        const panels = el('div', { class: `cn-workspace${isSysDesign ? ' sysdesign' : ''}`, 'data-panel': 'statement' }, [
            statement,
            editorColumn,
        ]);
        function setMobilePanel(panel) {
            panels.dataset.panel = panel;
            const statementOn = panel !== 'editor';
            tabStatement.classList.toggle('active', statementOn);
            tabEditor.classList.toggle('active', !statementOn);
            tabStatement.setAttribute('aria-selected', String(statementOn));
            tabEditor.setAttribute('aria-selected', String(!statementOn));
            tabStatement.setAttribute('tabindex', statementOn ? '0' : '-1');
            tabEditor.setAttribute('tabindex', statementOn ? '-1' : '0');
            if (!statementOn) clientState.editor?.layout?.();
        }
        const tabStatement = button('', () => setMobilePanel('statement'));
        tabStatement.setAttribute('role', 'tab');
        tabStatement.id = 'cn-mobile-tab-statement';
        tabStatement.setAttribute('aria-selected', 'true');
        tabStatement.setAttribute('aria-controls', 'cn-panel-statement');
        tabStatement.setAttribute('tabindex', '0');
        tx(tabStatement, 'Nội dung', 'Content');
        const tabEditor = button('', () => setMobilePanel('editor'));
        tabEditor.setAttribute('role', 'tab');
        tabEditor.id = 'cn-mobile-tab-editor';
        tabEditor.setAttribute('aria-selected', 'false');
        tabEditor.setAttribute('aria-controls', 'cn-panel-editor');
        tabEditor.setAttribute('tabindex', '-1');
        if (!statement.hasAttribute('role')) statement.setAttribute('role', 'tabpanel');
        if (!statement.hasAttribute('aria-labelledby')) statement.setAttribute('aria-labelledby', tabStatement.id);
        if (!editorColumn.hasAttribute('role')) editorColumn.setAttribute('role', 'tabpanel');
        if (!editorColumn.hasAttribute('aria-labelledby')) editorColumn.setAttribute('aria-labelledby', tabEditor.id);
        onRelabel(() => {
            tabEditor.textContent = isSysDesign
                ? t('Sơ đồ kiến trúc', 'Architecture Canvas')
                : t('Trình soạn', 'Editor');
        });
        const mobileTabs = attrTx(
            el('div', {
                class: 'cn-mobile-tabs',
                role: 'tablist',
                onkeydown: (event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey) return;
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    const currentOn = panels.dataset.panel === 'editor' ? 1 : 0;
                    let next = currentOn;
                    if (event.key === 'ArrowLeft') next = (currentOn - 1 + 2) % 2;
                    else if (event.key === 'ArrowRight') next = (currentOn + 1) % 2;
                    else if (event.key === 'Home') next = 0;
                    else if (event.key === 'End') next = 1;
                    event.preventDefault();
                    setMobilePanel(next === 0 ? 'statement' : 'editor');
                    (next === 0 ? tabStatement : tabEditor).focus();
                },
            }, [tabStatement, tabEditor]),
            'aria-label',
            'Chuyển khung làm việc',
            'Switch workspace pane',
        );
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
            else if (activeLeftTab === 'history' && !clientState.session?.user) renderInlineHistory();
            if (current) renderResult();
            split?.refresh?.();
        };

        // Idea 2: persisted draggable split pane between statement and editor.
        split = createSplitPane({
            container: panels,
            first: statement,
            second: editorColumn,
            defaultRatio: isSysDesign ? 0.33 : 0.42,
            onRatio: () => clientState.editor?.layout?.(),
        });
        applyZen();

        // Phase-07 palette registry: tiny action surface on window.__codenavi.
        const workspaceActions = {
            run: () => submit('run'),
            submit: () => submit('submit'),
            switchLeftTab: (id) => leftTabButtons.get(id)?.click(),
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
            flushDraft();
            flushCustomInput();
            clearTimeout(timer);
        };
        window.addEventListener('pagehide', onPagehide, { once: true });
        onDispose(() => window.removeEventListener('pagehide', onPagehide));
        const onVisibility = () => {
            if (timerRunning) paintTimer();
            if (document.hidden) {
                flushDraft();
                flushCustomInput();
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        onDispose(() => {
            document.removeEventListener('visibilitychange', onVisibility);
            flushDraft();
            flushCustomInput();
        });

        textarea.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submit(e.shiftKey ? 'submit' : 'run');
            }
        });
        customInput.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submit(e.shiftKey ? 'submit' : 'run');
            }
        });
        const onWorkspaceShortcut = (e) => {
            if (!live() || e.defaultPrevented) return;
            if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
            if (anyModalOpen()) return;
            if (isEditableTarget(e.target)) return;
            if (sending) return;
            e.preventDefault();
            submit(e.shiftKey ? 'submit' : 'run');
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
                        { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript' }[runtime] || 'sql',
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
                instance.onDidChangeModelContent(saveDraft);
                instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => submit('run'));
                instance.addCommand(
                    monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter,
                    () => submit('submit'),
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

        async function submit(purpose) {
            if (!live() || sending || !available() || (purpose === 'run' && !runAvailable())) return;
            sending = true;
            run.disabled = true;
            submitButton.disabled = true;
            notice('');
            reconnectNoticeShown = null;

            try {
                await freshSession(main);
                if (!live()) return;
                const source = clientState.editor.getValue();
                if (isSysDesign) {
                    try {
                        JSON.parse(source);
                    } catch {
                        throw Object.assign(new Error('Invalid topology JSON'), {
                            code: 'INVALID_TOPOLOGY_JSON',
                        });
                    }
                }
                const body = {
                    problemId: problem.problemId,
                    revisionId: problem.revisionId,
                    runtimeId: runtime,
                    source,
                };
                if (purpose === 'run' && supportsCustom && runKind.value === 'custom') {
                    body.input = customRunInput(problem.mode, customInput.value);
                }
                const fingerprint = `${purpose}:${operationFingerprint(body)}`;
                if (!pendingOperation || pendingOperation.fingerprint !== fingerprint) {
                    pendingOperation = { fingerprint, key: uid('') };
                }
                body.idempotencyKey = pendingOperation.key;
                current = await api(purpose === 'run' ? '/runs' : '/submissions', body);
                if (!live() || clientState.sessionInvalid) return;
                pendingOperation = null;
                if (purpose === 'submit') {
                    invalidateCatalog();
                    invalidateProfileStrip();
                    nextRecCache.delete(problem.problemId);
                }
                historyLoaded = false;
                if (consoleCollapsed) {
                    consoleCollapsed = false;
                    applyConsoleHeight();
                }
                activeConsoleTab = 'result';
                syncConsoleTabs();
                renderResult();
                if (activeLeftTab === 'history') loadInlineHistory().catch(() => {});
                schedulePoll(0);
            } catch (e) {
                if (!live()) return;
                notice(errorMessage(e), true);
            } finally {
                sending = false;
                if (live()) setAvailability();
            }
        }

        // Idea 8: judging stepper Queued -> Running -> Finished (labels via t()).
        const STEPPER_STEPS = [
            { label: () => t('Chờ chấm', 'Queued') },
            { label: () => t('Đang chấm', 'Running') },
            { label: () => t('Hoàn tất', 'Finished') },
        ];
        let lastStepIndex = -1;
        function stepIndexOf(lifecycle) {
            if (['finished', 'canceled'].includes(lifecycle)) return 2;
            if (['running', 'checking'].includes(lifecycle)) return 1;
            return 0;
        }
        function renderStepper() {
            const idx = stepIndexOf(current.lifecycle);
            const ol = el('ol', { class: 'cn-stepper', 'aria-label': t('Tiến trình chấm bài', 'Judging progress') });
            STEPPER_STEPS.forEach((step, i) => {
                const active = i === idx;
                const done = i < idx;
                const li = el('li', { text: `${i + 1}. ${step.label()}` });
                li.dataset.step = done ? 'done' : active ? 'active' : 'todo';
                if (active) li.setAttribute('aria-current', 'step');
                // Entrance animation, disabled under prefers-reduced-motion (A13).
                if (active && idx < 2 && lastStepIndex !== idx && !reducedMotion()) {
                    li.animate(
                        [
                            { opacity: 0.25, transform: 'scale(0.94)' },
                            { opacity: 1, transform: 'scale(1)' },
                        ],
                        { duration: 180, easing: 'ease-out' },
                    );
                }
                ol.append(li);
            });
            lastStepIndex = idx;
            return ol;
        }

        function renderResult() {
            if (!current) return;
            resultBody.querySelector('.cn-next-rec')?.remove();
            const customCompleted =
                current.purpose === 'run' &&
                current.runKind === 'custom' &&
                current.lifecycle === 'finished' &&
                current.executionStatus === 'completed' &&
                current.verdict === null;
            const pendingResult = !['finished', 'canceled'].includes(current.lifecycle);
            cancel.hidden = !pendingResult;
            if (pendingResult) resultBox.setAttribute('aria-busy', 'true');
            else resultBox.removeAttribute('aria-busy');

            const statusText = customCompleted
                ? t('Đã chạy — chưa kiểm tra đúng/sai', 'Completed — correctness not checked')
                : current.verdict
                  ? String(current.verdict)
                  : lifecycleLabel(current.lifecycle);
            const statusKey = `${current.recordId}|${getLocale()}|${statusText}`;
            if (statusKey !== lastResultStatusKey) {
                lastResultStatusKey = statusKey;
                resultStatus.textContent = statusText;
            }

            if (isSysDesign && sdWorkbench && current.systemDesignPreview) {
                sdWorkbench.renderSimulationResult(resultBody, current);
                resultBody.append(
                    el('a', {
                        href: `${base}/history?problemId=${pid}`,
                        class: 'cn-back',
                        text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                    }),
                );
                appendNextRecommendation();
                return;
            }

            const badge = customCompleted
                ? el('span', {
                      class: `cn-verdict ${current.verdict || ''}`,
                      text: t('Đã chạy — chưa kiểm tra đúng/sai', 'Completed — correctness not checked'),
                  })
                : verdictBadge(current);
            // Subtle verdict entrance (idea 8), gated by prefers-reduced-motion.
            if (!customCompleted && current.verdict && current.lifecycle === 'finished' && !reducedMotion()) {
                badge.animate([{ transform: 'scale(1.18)' }, { transform: 'scale(1)' }], {
                    duration: 200,
                    easing: 'ease-out',
                });
            }
            resultBody.replaceChildren(
                el('div', { class: 'cn-result-title' }, [
                    badge,
                    el('span', {
                        class: 'cn-result-meta',
                        text: `${RUNTIME_LABELS[current.runtimeId] || current.runtimeId} · ${current.purpose === 'run' ? t('Run', 'Run') : t('Submit', 'Submit')}`,
                    }),
                ]),
                renderStepper(),
            );
            const metrics = [];
            if (Number.isFinite(current.timeMs)) {
                metrics.push(
                    el('div', { class: 'cn-metric-pill' }, [
                        el('span', { text: t('Thời gian', 'Runtime') }),
                        el('strong', { text: `${current.timeMs.toFixed(1)} ms` }),
                    ]),
                );
            }
            if (Number.isFinite(current.memoryKiB)) {
                metrics.push(
                    el('div', { class: 'cn-metric-pill' }, [
                        el('span', { text: t('Bộ nhớ', 'Memory') }),
                        el('strong', { text: `${current.memoryKiB} KiB` }),
                    ]),
                );
            }
            if (metrics.length) {
                resultBody.append(el('div', { class: 'cn-metric-pills' }, metrics));
            }
            if (current.reasonCode && !customCompleted) {
                resultBody.append(
                    el('p', {
                        class: 'cn-result-meta',
                        text: reasonLabel(current.reasonCode),
                        title: current.reasonCode,
                        'data-reason-code': current.reasonCode,
                    }),
                );
            }

            if (isPattern && current.designPatternPreview) {
                const historyAnchor = el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-back',
                    text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                });
                renderPatternVerdict(resultBody, current, problem, getLocale, [historyAnchor]);
                appendNextRecommendation();
                return;
            }

            if (current.purpose === 'run' && current.runKind === 'custom' && current.runOutput) {
                resultBody.append(runOutputBlock(current.runOutput));
            }

            // Idea 3: diff viewer + per-sample chips for purpose=run ONLY.
            // Expected text always comes from public problem.samples — never
            // hidden test data (anti-pattern 6). Submits keep the protected
            // message below and never reach this branch.
            if (current.purpose === 'run') {
                const samples = Array.isArray(problem.samples) ? problem.samples : [];
                if (current.runKind === 'samples' && current.lifecycle === 'finished' && current.verdict && samples.length) {
                    resultBody.append(
                        sampleChips(
                            samples.map((s, i) => ({
                                label: t(`Ví dụ ${i + 1}`, `Sample ${i + 1}`),
                                state: current.verdict === 'AC' ? 'pass' : 'fail',
                                title: String(current.verdict),
                            })),
                        ),
                    );
                }
                if (
                    current.runKind === 'custom' &&
                    current.lifecycle === 'finished' &&
                    current.executionStatus === 'completed' &&
                    current.runOutput &&
                    current.customInput != null
                ) {
                    const idx = samples.findIndex(
                        (s) => stringifyJson(s.input ?? null) === stringifyJson(current.customInput),
                    );
                    if (idx >= 0) {
                        const sample = samples[idx];
                        const key = problem.mode === 'stdin_stdout' ? 'stdout' : 'result';
                        const actual = String(
                            current.runOutput[key]?.text ?? current.runOutput.stdout?.text ?? '',
                        );
                        // stdin_stdout compares raw stdout; function/class_sequence
                        // results use the {"value":…} wire envelope (judge codec).
                        const expected =
                            problem.mode === 'stdin_stdout'
                                ? String(sample.expected ?? '')
                                : stringifyJson({ value: sample.expected ?? null });
                        resultBody.append(
                            sampleChips([
                                {
                                    label: t(`Ví dụ ${idx + 1}`, `Sample ${idx + 1}`),
                                    state: outputsMatch(expected, actual) ? 'pass' : 'fail',
                                },
                            ]),
                            diffView(expected, actual),
                        );
                    }
                }
            }

            if (current.cleanupPending) {
                resultBody.append(
                    el('p', {
                        text: t(
                            'Đã yêu cầu hủy, đang xác nhận thu hồi tài nguyên.',
                            'Cancellation requested; resource cleanup is being confirmed.',
                        ),
                    }),
                );
            }
            if (current.purpose === 'submit') {
                resultBody.append(
                    el('p', {
                        class: 'cn-result-meta',
                        text: t(
                            'Dữ liệu của bộ test ẩn được bảo vệ.',
                            'Hidden test data is protected.',
                        ),
                    }),
                );
            }
            if (current.purpose === 'run' && current.preview?.columns) {
                const rows = current.preview.rows.map((row) =>
                    el(
                        'tr',
                        {},
                        row.map((cell) => el('td', { text: cellText(cell) })),
                    ),
                );
                resultBody.append(
                    showTable(
                        current.preview.columns.map((c) => c.name),
                        rows,
                    ),
                );
                if (current.preview.truncated) {
                    resultBody.append(
                        el('small', { text: t('Bảng đã được rút gọn.', 'Preview truncated.') }),
                    );
                }
            }
            resultBody.append(
                el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-back',
                    text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                }),
            );
            appendNextRecommendation();
        }

        const reconnectNoticeText = () =>
            t(
                'Mất kết nối tạm thời. Bài nộp vẫn được chấm; đang kết nối lại.',
                'Connection interrupted. Judging continues; reconnecting.',
            );
        function showReconnectNotice() {
            const message = reconnectNoticeText();
            const n = document.querySelector('#cn-notice');
            const visibleText = n && !n.hidden ? n.querySelector('.cn-notice-text')?.textContent ?? '' : '';
            if (visibleText === message) {
                reconnectNoticeShown = message;
                return;
            }
            reconnectNoticeShown = message;
            notice(message);
        }
        function clearReconnectNotice() {
            if (!reconnectNoticeShown) return;
            const n = document.querySelector('#cn-notice');
            const visibleText = n && !n.hidden ? n.querySelector('.cn-notice-text')?.textContent ?? '' : '';
            if (visibleText === reconnectNoticeShown) notice('');
            reconnectNoticeShown = null;
        }
        async function pollSubmission(expectedId) {
            // Check session identity periodically (not on every 800ms tick) so an
            // account switch is still detected while cutting polling requests ~75%.
            pollCheckCount += 1;
            if (pollCheckCount === 1 || pollCheckCount % 4 === 0) {
                await freshSession(main);
                if (!live() || clientState.sessionInvalid) {
                    throw Object.assign(new Error('Account changed'), { code: 'SESSION_CHANGED' });
                }
            }
            try {
                return await api(`/submissions/${expectedId}`, undefined, { signal: viewSignal });
            } catch (e) {
                if (e?.code !== 'SESSION_REQUIRED' && e?.code !== 'CSRF') throw e;
                if (!live() || clientState.sessionInvalid) throw e;
                await freshSession(main);
                if (!live() || clientState.sessionInvalid) throw e;
                return await api(`/submissions/${expectedId}`, undefined, { signal: viewSignal });
            }
        }

        function schedulePoll(delay) {
            clearTimeout(timer);
            if (!live() || clientState.sessionInvalid || !current || ['finished', 'canceled'].includes(current.lifecycle)) {
                return;
            }
            const expectedId = current.recordId;
            timer = setTimeout(async () => {
                if (!live()) return;
                try {
                    const incoming = await pollSubmission(expectedId);
                    if (!live() || clientState.sessionInvalid || current?.recordId !== expectedId) return;
                    current = applyPolledRecord(current, expectedId, incoming);
                    lost = 0;
                    clearReconnectNotice();
                    renderResult();
                    schedulePoll(800);
                } catch (e) {
                    if (!live()) return;
                    if (e?.code === 'SESSION_CHANGED') {
                        pendingOperation = null;
                        reconnectNoticeShown = null;
                        notice(errorMessage(e), true);
                        return;
                    }
                    if (clientState.sessionInvalid || current?.recordId !== expectedId) return;
                    showReconnectNotice();
                    schedulePoll(boundedDelay(++lost));
                }
            }, delay);
        }

        // L1: resume-after-reload — attach to the latest non-finished submission
        // for this problem and keep polling it (800ms + backoff, unchanged).
        async function resumePendingSubmission() {
            if (!live() || !clientState.session?.user || clientState.sessionInvalid) return;
            try {
                const data = await api(`/submissions?problemId=${pid}`, undefined, { signal: viewSignal });
                if (!live() || clientState.sessionInvalid) return;
                const pending = (data.items || []).find(
                    (r) => r && !['finished', 'canceled'].includes(r.lifecycle),
                );
                if (!pending || (current && current.recordId === pending.recordId)) return;
                current = pending;
                historyLoaded = false;
                renderResult();
                schedulePoll(0);
            } catch {
                // Resume is best-effort; a failed lookup must not break the view.
            }
        }
        resumePendingSubmission();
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
            clearTimeout(timer);
            clearTimeout(draftTimer);
            clearTimeout(customInputTimer);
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
                split?.dispose();
            } catch (e) {
                console.error(e);
            }
            split = null;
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
