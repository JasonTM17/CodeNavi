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
} from '../../core/state.mjs';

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
    skeleton,
    verdictBadge,
    runOutputBlock,
    setActiveNav,
} from '../../core/dom.mjs';

import { t, getLocale, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n.mjs';

import { api, base, freshSession, clientState } from '../../core/api.mjs';

import { createSplitPane } from '../../components/split-pane.mjs';

import { diffView, sampleChips, outputsMatch } from '../../components/diff-view.mjs';

import { createSysDesignWorkbench } from '../system-design/sysdesign-canvas.mjs';

import { createPatternBlueprint, renderPatternVerdict } from '../design-patterns/pattern-studio.mjs';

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

export async function renderWorkspaceView(main, app, pid) {
    // R3: light up the Practice nav item for the workspace route.
    setActiveNav('practice');

    const disposers = [];
    const onDispose = (fn) => disposers.push(fn);
    let disposed = false;

    // Outer-scope handles so dispose() can tear everything down (phase-02 contract).
    let timer = null;
    let draftTimer = null;
    let customInputTimer = null;
    let lastSavedSource = null;
    let current = null;
    let pendingOperation = null;
    let lost = 0;
    let sending = false;
    let monacoRef = null;
    let editorFacade = null;
    let split = null;

    async function boot() {
        // S1/S2: view-level skeleton while the problem loads, inline error + Retry on failure.
        main.setAttribute('aria-busy', 'true');
        main.replaceChildren(skeleton('workspace'));
        let problem;
        try {
            problem = await api(`/problems/${pid}`);
        } catch (e) {
            if (disposed) return;
            main.removeAttribute('aria-busy');
            main.replaceChildren(
                empty(t('Không tải được đề bài', 'Unable to load this problem'), errorMessage(e)),
                button(t('Thử lại', 'Retry'), () => {
                    boot().catch(() => {});
                }),
            );
            return;
        }
        if (disposed || clientState.sessionInvalid) return;
        if (problem.problemId != null && problem.title != null) {
            document.title = `${problem.problemId}. ${problem.title} — CodeNavi`;
        }
        let runtime =
            problem.runtimes.find((r) =>
                clientState.capabilities.some(
                    (c) => c.mode === problem.mode && c.runtimeId === r && c.available,
                ),
            ) || problem.runtimes[0];
        let dirty = false;

        const isSysDesign = problem.mode === 'system_design';
        const isPattern = problem.mode === 'design_pattern';

        const runtimeSelect = select(
            problem.runtimes.map((x) => [x, RUNTIME_LABELS[x] || x]),
            runtime,
            t('Ngôn ngữ hoặc hệ SQL', 'Language or SQL engine'),
        );
        const draftStatus = el('span', {
            class: 'cn-draft-status',
            text: t('Bản nháp theo tài khoản', 'Draft scoped to your account'),
        });
        const textarea = el('textarea', {
            class: 'cn-editor',
            spellcheck: false,
            'aria-label': t('Mã nguồn lời giải', 'Solution source'),
        });
        const monacoHost = el('div', { class: 'cn-monaco', hidden: true });
        const supportsCustom = ['stdin_stdout', 'function', 'class_sequence'].includes(problem.mode);
        const runKind = select(
            [
                ['samples', t('Chạy mẫu', 'Run samples')],
                ['custom', t('Dữ liệu tùy chọn', 'Custom input')],
            ],
            'samples',
            t('Dữ liệu để chạy', 'Run input selection'),
        );
        const customInput = el('textarea', {
            class: 'cn-input cn-custom-input',
            spellcheck: false,
            'aria-label': t('Dữ liệu tùy chọn', 'Custom input'),
        });
        const inputHint =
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
        const customPanel = el('div', { class: 'cn-custom-panel', hidden: true }, [
            el('label', { htmlFor: 'cn-custom-input', text: t('Dữ liệu tùy chọn', 'Custom input') }),
            el('p', {
                class: 'cn-result-meta',
                text: `${inputHint} ${t('Tối đa 64 KiB. Kết quả chạy này chưa được kiểm tra đúng/sai.', 'Up to 64 KiB. This execution does not check correctness.')}`,
            }),
            customInput,
        ]);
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
            try {
                localStorage.setItem(key, value);
                lastSavedSource = value;
                draftStatus.textContent = t('Đã lưu bản nháp trên thiết bị', 'Draft saved on this device');
            } catch {
                draftStatus.textContent = t('Không thể lưu trên thiết bị này', 'Device storage is unavailable');
            }
        }

        function saveDraft() {
            if (clientState.sessionInvalid || clientState.suppressDraftWrite || !clientState.editor) return;
            dirty = true;
            clearTimeout(draftTimer);
            draftTimer = setTimeout(flushDraft, 300);
        }

        function flushCustomInput() {
            clearTimeout(customInputTimer);
            customInputTimer = null;
            if (clientState.sessionInvalid || clientState.suppressDraftWrite) return;
            const key = customInputDraftKey(clientState.session, problem, runtime);
            if (key) storage.set(key, customInput.value);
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
            clientState.editor?.setValue(value ?? starter());
            lastSavedSource = clientState.editor?.getValue?.() ?? null;
            const inputKey = customInputDraftKey(clientState.session, problem, runtime);
            const sample = problem.samples?.[0]?.input;
            customInput.value =
                (inputKey ? storage.get(inputKey) : null) ??
                (problem.mode === 'stdin_stdout'
                    ? String(sample ?? '')
                    : stringifyJson(sample ?? [], 2));
            dirty = false;
        }

        textarea.addEventListener('input', saveDraft);
        customInput.addEventListener('input', () => {
            if (clientState.sessionInvalid || clientState.suppressDraftWrite) return;
            clearTimeout(customInputTimer);
            customInputTimer = setTimeout(flushCustomInput, 300);
        });
        restoreDraft();

        const resultBox = el('div', { class: 'cn-results', 'aria-live': 'polite' }, [
            el('h3', { text: t('Kết quả', 'Results') }),
            el('p', {
                id: 'cn-run-submit-hint',
                class: 'cn-result-meta',
                text: isSysDesign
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
                        ),
            }),
        ]);

        const defaultRunLabel = isSysDesign
            ? t('▷ Chạy mô phỏng', '▷ Run simulation')
            : isPattern
              ? t('▷ Chạy kiểm tra', '▷ Run checks')
              : t('▷ Chạy mẫu', '▷ Run samples');

        const run = button(defaultRunLabel, () => submit('run'));
        const submitButton = button(t('Nộp bài →', 'Submit →'), () => submit('submit'), true);
        // S6: disabled run/submit buttons explain themselves via the hint paragraph.
        run.setAttribute('aria-describedby', 'cn-run-submit-hint');
        submitButton.setAttribute('aria-describedby', 'cn-run-submit-hint');
        run.dataset.action = 'run';
        submitButton.dataset.action = 'submit';
        const cancel = button(t('Hủy chấm', 'Cancel judging'), async () => {
            if (!current) return;
            const expectedId = current.recordId;
            try {
                await freshSession(main);
                const incoming = await api(`/submissions/${expectedId}/cancel`, {});
                if (disposed || clientState.sessionInvalid || current?.recordId !== expectedId) return;
                current = applyPolledRecord(current, expectedId, incoming);
                renderResult();
            } catch (e) {
                notice(errorMessage(e), true);
            }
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
                    : defaultRunLabel;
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
            customPanel.hidden = runKind.value !== 'custom';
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

        const reset = button(t('Đặt lại', 'Reset'), () => {
            if (
                confirm(
                    t(
                        'Thay nội dung hiện tại bằng mã khởi đầu?',
                        'Replace the current draft with starter code?',
                    ),
                )
            ) {
                clientState.editor?.setValue(starter());
                saveDraft();
            }
        });
        reset.classList.add('small');
        reset.dataset.action = 'reset';

        // Editor controls (research/06 idea 13): font-size +/-, zen/full-height,
        // Monaco minimap toggle — all persisted under codenavi.editor.*.
        const editorPrefs = {
            fontSize: clampInt(storage.get('codenavi.editor.fontSize'), 10, 20, 13),
            zen: storage.get('codenavi.editor.zen') === '1',
            minimap: storage.get('codenavi.editor.minimap') === '1',
        };
        function applyFontSize() {
            if (monacoRef) monacoRef.instance.updateOptions({ fontSize: editorPrefs.fontSize });
            textarea.style.fontSize = `${editorPrefs.fontSize}px`;
            storage.set('codenavi.editor.fontSize', String(editorPrefs.fontSize));
        }
        function applyZen() {
            zenButton.setAttribute('aria-pressed', String(editorPrefs.zen));
            for (const host of [textarea, monacoHost]) {
                host.style.flex = editorPrefs.zen ? '1' : '';
                host.style.height = editorPrefs.zen ? '100%' : '';
            }
            if (sdWorkbench) sdWorkbench.root.style.flex = editorPrefs.zen ? '1' : '';
            if (panels) panels.style.minHeight = editorPrefs.zen ? 'calc(100vh - 220px)' : '';
            storage.set('codenavi.editor.zen', editorPrefs.zen ? '1' : '0');
            clientState.editor?.layout?.();
        }
        function applyMinimap() {
            minimapButton.setAttribute('aria-pressed', String(editorPrefs.minimap));
            if (monacoRef) monacoRef.instance.updateOptions({ minimap: { enabled: editorPrefs.minimap } });
            storage.set('codenavi.editor.minimap', editorPrefs.minimap ? '1' : '0');
        }
        const fontDec = button('A−', () => {
            editorPrefs.fontSize = Math.max(10, editorPrefs.fontSize - 1);
            applyFontSize();
        });
        fontDec.classList.add('small');
        fontDec.setAttribute('aria-label', t('Giảm cỡ chữ trình soạn thảo', 'Decrease editor font size'));
        fontDec.dataset.action = 'editor-font-dec';
        const fontInc = button('A+', () => {
            editorPrefs.fontSize = Math.min(20, editorPrefs.fontSize + 1);
            applyFontSize();
        });
        fontInc.classList.add('small');
        fontInc.setAttribute('aria-label', t('Tăng cỡ chữ trình soạn thảo', 'Increase editor font size'));
        fontInc.dataset.action = 'editor-font-inc';
        const zenButton = button('⤢', () => {
            editorPrefs.zen = !editorPrefs.zen;
            applyZen();
        });
        zenButton.classList.add('small');
        zenButton.setAttribute('aria-pressed', String(editorPrefs.zen));
        zenButton.setAttribute('aria-label', t('Chế độ zen: soạn thảo toàn chiều cao', 'Zen mode: full-height editor'));
        zenButton.dataset.action = 'editor-zen';
        const minimapButton = button('▦', () => {
            editorPrefs.minimap = !editorPrefs.minimap;
            applyMinimap();
        });
        minimapButton.classList.add('small');
        minimapButton.setAttribute('aria-pressed', String(editorPrefs.minimap));
        minimapButton.setAttribute('aria-label', t('Bật/tắt minimap của trình soạn thảo', 'Toggle editor minimap'));
        minimapButton.dataset.action = 'editor-minimap';
        applyFontSize();
        applyMinimap();

        const bookmark = button(problem.bookmarked ? '★' : '☆', async () => {
            try {
                await freshSession(main);
                const d = await api(`/problems/${pid}/bookmark`, { bookmarked: !problem.bookmarked });
                problem.bookmarked = d.bookmarked;
                bookmark.textContent = d.bookmarked ? '★' : '☆';
            } catch (e) {
                notice(errorMessage(e), true);
            }
        });
        bookmark.setAttribute('aria-label', t('Lưu bài tập', 'Bookmark problem'));
        bookmark.disabled = !clientState.session?.user;

        const locale = getLocale();
        const tabProblemContent = el('div', { class: 'cn-left-tab-pane' }, [
            tags([MODE_LABELS[problem.mode] || problem.mode, ...(problem.tags || [])]),
            el('h2', { text: t('Mô tả', 'Description') }),
            markdown(problem.statement[locale] || problem.statement.vi),
        ]);
        if (problem.constraints) {
            tabProblemContent.append(
                el('h3', { text: t('Giới hạn', 'Constraints') }),
                el('div', { class: 'cn-copy', text: problem.constraints }),
            );
        }
        if (problem.sqlSchema) {
            tabProblemContent.append(
                el('h3', { text: t('Lược đồ dữ liệu', 'Database schema') }),
                pre(problem.sqlSchema),
            );
        }
        (problem.samples || []).forEach((s, i) =>
            tabProblemContent.append(
                el('section', { class: 'cn-sample' }, [
                    el('h3', { text: t(`Ví dụ ${i + 1}`, `Example ${i + 1}`) }),
                    el('strong', { text: t('Đầu vào', 'Input') }),
                    pre(s.input),
                    el('strong', { text: t('Kết quả', 'Expected') }),
                    pre(s.expected),
                    s.explanation ? el('p', { text: s.explanation }) : null,
                ]),
            ),
        );

        const tabArchContent = el('div', { class: 'cn-left-tab-pane', hidden: true });
        if (isPattern && problem.designPattern) {
            tabArchContent.append(createPatternBlueprint(problem, getLocale));
        } else if (isSysDesign && problem.systemDesign) {
            const sd = problem.systemDesign;
            const waves = Array.isArray(sd.publicWaves) ? sd.publicWaves : [];
            tabArchContent.append(
                el('h2', { text: sd.worldTitle || 'System Design Blueprint' }),
                el('p', { class: 'cn-copy', text: sd.scenarioBrief || '' }),
                el('h3', { text: t('Đợt tải công khai (Public Waves)', 'Public Traffic Waves') }),
                el('div', { class: 'cn-sd-waves' }, waves.map((w) =>
                    el('div', { class: 'cn-sample' }, [
                        el('strong', { text: w.title || w.id || 'Wave' }),
                        el('p', {
                            class: 'cn-result-meta',
                            text: `${w.rps} ${t('RPS', 'RPS')} · ${t('Tĩnh', 'Static')} ${Math.round((w.staticRatio ?? 0) * 100)}% · ${t('Đọc', 'Read')} ${Math.round((w.readRatio ?? 0.85) * 100)}%${w.aiRatio ? ` · ${t('AI', 'AI')} ${Math.round(w.aiRatio * 100)}%` : ''}`,
                        }),
                    ]),
                )),
                el('h3', { text: t('Linh kiện được phép', 'Allowed Components') }),
                tags((sd.allowedComponents || []).map((c) => (typeof c === 'string' ? c : c.type || c.id))),
            );
        } else {
            tabArchContent.append(
                el('h2', { text: t('Đặc tả thực thi', 'Execution Contract') }),
                el('p', {
                    class: 'cn-result-meta',
                    text: `${t('Chế độ:', 'Mode:')} ${MODE_LABELS[problem.mode] || problem.mode} · ${t('Môi trường:', 'Runtimes:')} ${problem.runtimes.map((r) => RUNTIME_LABELS[r] || r).join(', ')}`,
                }),
                problem.limits
                    ? pre(problem.limits)
                    : el('p', { class: 'cn-result-meta', text: t('Giới hạn mặc định.', 'Standard limits.') }),
            );
        }

        const tabEditorialContent = el('div', { class: 'cn-left-tab-pane', hidden: true });
        if (problem.editorial?.[locale] || problem.editorial?.vi) {
            tabEditorialContent.append(
                el('h2', { text: t('Phân tích & Lời giải tham khảo', 'Editorial & Approach') }),
                markdown(problem.editorial[locale] || problem.editorial.vi),
            );
        } else if (isPattern && problem.designPattern?.tradeoffs) {
            tabEditorialContent.append(
                el('h2', { text: t('Hướng dẫn kiến trúc mẫu', 'Pattern Guidance') }),
                el('p', { class: 'cn-copy', text: problem.designPattern.tradeoffs.whenToUse || '' }),
            );
        } else if (isSysDesign && problem.systemDesign) {
            tabEditorialContent.append(
                el('h2', { text: t('Chiến lược đạt Gold Budget', 'Gold Budget Strategy') }),
                el('p', { class: 'cn-copy', text: problem.systemDesign.scenarioBrief || '' }),
            );
        } else {
            tabEditorialContent.append(
                empty(
                    t('Chưa mở khóa Editorial', 'Editorial unavailable'),
                    t('Hãy phân tích ràng buộc và kiểm tra với Run/Submit trước.', 'Analyze constraints and test with Run/Submit.'),
                ),
            );
        }

        const tabHistoryContent = el('div', { class: 'cn-left-tab-pane', hidden: true });
        let historyLoaded = false;

        async function loadInlineHistory() {
            if (!clientState.session?.user) {
                tabHistoryContent.replaceChildren(
                    empty(t('Đăng nhập để xem lịch sử', 'Sign in to view history'), ''),
                );
                return;
            }
            tabHistoryContent.replaceChildren(el('p', { class: 'cn-result-meta', text: t('Đang tải…', 'Loading…') }));
            try {
                const data = await api(`/submissions?problemId=${pid}`);
                if (disposed || clientState.sessionInvalid) return;
                const items = data.items || [];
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
                    el('div', { style: 'margin-top:12px' }, [
                        el('a', {
                            href: `${base}/history?problemId=${pid}`,
                            class: 'cn-button small',
                            text: t('Mở toàn bộ lịch sử →', 'Open full history →'),
                        }),
                    ]),
                );
                historyLoaded = true;
            } catch (e) {
                tabHistoryContent.replaceChildren(el('p', { class: 'cn-result-meta', text: errorMessage(e) }));
            }
        }

        const leftTabsMeta = [
            { id: 'problem', label: t('Đề bài', 'Problem'), pane: tabProblemContent },
            { id: 'arch', label: t('Kiến trúc / UML', 'Architecture / UML'), pane: tabArchContent },
            { id: 'editorial', label: t('Lời giải', 'Editorial'), pane: tabEditorialContent },
            { id: 'history', label: t('Lịch sử', 'History'), pane: tabHistoryContent },
        ];
        let activeLeftTab = 'problem';
        const leftTabButtons = new Map();
        const leftTabBar = el('div', { class: 'cn-left-tabs', role: 'tablist' });
        for (const item of leftTabsMeta) {
            const btn = el('button', {
                type: 'button',
                role: 'tab',
                class: `cn-left-tab${item.id === activeLeftTab ? ' active' : ''}`,
                'aria-selected': String(item.id === activeLeftTab),
                'data-left-tab': item.id,
                'data-action': 'switch-left-tab',
                text: item.label,
                onclick: () => {
                    activeLeftTab = item.id;
                    for (const m of leftTabsMeta) {
                        const on = m.id === activeLeftTab;
                        m.pane.hidden = !on;
                        const b = leftTabButtons.get(m.id);
                        b.classList.toggle('active', on);
                        b.setAttribute('aria-selected', String(on));
                    }
                    if (activeLeftTab === 'history' && !historyLoaded) loadInlineHistory();
                },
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

        const historyLink = el('a', {
            href: `${base}/history?problemId=${pid}`,
            class: 'cn-button small',
            text: t('Lịch sử', 'History'),
        });

        const toolbar = el('div', { class: 'cn-editor-toolbar' }, [
            runtimeSelect,
            el('span', { class: 'cn-spacer' }),
            fontDec,
            fontInc,
            zenButton,
            minimapButton,
            draftStatus,
            reset,
        ]);
        // Keep the toolbar from overflowing narrow editor columns (no-overflow gate).
        toolbar.style.flexWrap = 'wrap';

        const editorColumn = el('section', {
            class: 'cn-editor-column',
            'aria-label': t('Trình soạn thảo', 'Editor'),
        }, [
            toolbar,
            isSysDesign ? sdWorkbench.root : textarea,
            !isSysDesign ? monacoHost : null,
            supportsCustom ? el('div', { class: 'cn-run-input-select' }, [runKind]) : null,
            supportsCustom ? customPanel : null,
            el('div', { class: 'cn-runbar' }, [availability, run, submitButton, cancel]),
            resultBox,
        ]);
        const panels = el('div', { class: `cn-workspace${isSysDesign ? ' sysdesign' : ''}`, 'data-panel': 'statement' }, [
            statement,
            editorColumn,
        ]);
        const tabStatement = button(t('Đề bài', 'Problem'), () => {
            panels.dataset.panel = 'statement';
        });
        const tabEditor = button(
            isSysDesign ? t('Sơ đồ kiến trúc', 'Architecture Canvas') : t('Soạn lời giải', 'Code'),
            () => {
                panels.dataset.panel = 'editor';
                clientState.editor?.layout?.();
            },
        );

        main.replaceChildren(
            el('header', { class: 'cn-work-header' }, [
                el('div', {}, [
                    el('a', {
                        href: base,
                        class: 'cn-back',
                        text: t('← Ngân hàng bài tập', '← Problem catalog'),
                    }),
                    el('div', { class: 'cn-title-row' }, [
                        el('h1', { text: `${problem.problemId}. ${problem.title}` }),
                        difficulty(problem.difficulty),
                        isSysDesign && problem.bestStars > 0
                            ? el('span', { class: 'cn-star-pill earned', text: starGlyphs(problem.bestStars) })
                            : null,
                    ]),
                ]),
                el('div', { class: 'cn-actions' }, [bookmark, historyLink]),
            ]),
            el('div', { class: 'cn-mobile-tabs' }, [tabStatement, tabEditor]),
            panels,
        );
        main.removeAttribute('aria-busy');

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

        if (!isSysDesign && window.HydroExports?.loadMonaco) {
            try {
                const { monaco } = await window.HydroExports.loadMonaco([]);
                if (disposed || clientState.sessionInvalid) return;
                const value = clientState.editor.getValue();
                monacoHost.hidden = false;
                textarea.hidden = true;
                const instance = monaco.editor.create(monacoHost, {
                    value,
                    language:
                        { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript' }[runtime] || 'sql',
                    theme: app.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
                    automaticLayout: true,
                    minimap: { enabled: editorPrefs.minimap },
                    fontSize: editorPrefs.fontSize,
                    scrollBeyondLastLine: false,
                    tabSize: 4,
                });
                monacoRef = { monaco, instance };
                clientState.monacoInstance = monaco;
                editorFacade = {
                    getValue: () => instance.getValue(),
                    setValue: (v) => instance.setValue(v),
                    layout: () => instance.layout(),
                    setLanguage: (l) => monaco.editor.setModelLanguage(instance.getModel(), l),
                };
                clientState.editor = editorFacade;
                instance.onDidChangeModelContent(saveDraft);
                instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => submit('run'));
                instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => submit('submit'));
                applyZen();
            } catch {
                monacoHost.hidden = true;
                textarea.hidden = false;
            }
        }

        async function submit(purpose) {
            if (disposed || sending || !available() || (purpose === 'run' && !runAvailable())) return;
            sending = true;
            run.disabled = true;
            submitButton.disabled = true;
            notice('');

            try {
                await freshSession(main);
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
                    pendingOperation = { fingerprint, key: crypto.randomUUID() };
                }
                body.idempotencyKey = pendingOperation.key;
                current = await api(purpose === 'run' ? '/runs' : '/submissions', body);
                if (disposed || clientState.sessionInvalid) return;
                pendingOperation = null;
                historyLoaded = false;
                renderResult();
                schedulePoll(0);
            } catch (e) {
                notice(errorMessage(e), true);
            } finally {
                sending = false;
                setAvailability();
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
            ol.style.cssText =
                'display:flex; flex-wrap:wrap; gap:6px; list-style:none; margin:0 0 12px; padding:0;';
            STEPPER_STEPS.forEach((step, i) => {
                const active = i === idx;
                const done = i < idx;
                const li = el('li', { text: `${i + 1}. ${step.label()}` });
                li.dataset.step = done ? 'done' : active ? 'active' : 'todo';
                if (active) li.setAttribute('aria-current', 'step');
                li.style.cssText = [
                    'font-size:11px',
                    'font-weight:700',
                    'padding:2px 10px',
                    'border-radius:999px',
                    'border:1px solid var(--line)',
                    `color:${done ? 'var(--ok)' : active ? 'var(--accent)' : 'var(--muted)'}`,
                    `background:${done ? 'var(--ok-soft)' : active ? 'var(--soft)' : 'transparent'}`,
                ].join(';');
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
            const customCompleted =
                current.purpose === 'run' &&
                current.runKind === 'custom' &&
                current.lifecycle === 'finished' &&
                current.executionStatus === 'completed' &&
                current.verdict === null;
            cancel.hidden = ['finished', 'canceled'].includes(current.lifecycle);

            if (isSysDesign && sdWorkbench && current.systemDesignPreview) {
                sdWorkbench.renderSimulationResult(resultBox, current);
                resultBox.append(
                    el('a', {
                        href: `${base}/history?problemId=${pid}`,
                        class: 'cn-back',
                        text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                    }),
                );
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
            resultBox.replaceChildren(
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
            if (Number.isFinite(current.timeMs)) metrics.push(`${current.timeMs.toFixed(1)} ms`);
            if (Number.isFinite(current.memoryKiB)) metrics.push(`${current.memoryKiB} KiB`);
            resultBox.append(el('p', { class: 'cn-result-meta', text: metrics.join(' · ') }));
            if (current.reasonCode && !customCompleted) {
                resultBox.append(el('p', { class: 'cn-result-meta', text: current.reasonCode }));
            }

            if (isPattern && current.designPatternPreview) {
                const historyAnchor = el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-back',
                    text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                });
                renderPatternVerdict(resultBox, current, problem, getLocale, [historyAnchor]);
                return;
            }

            if (current.purpose === 'run' && current.runKind === 'custom' && current.runOutput) {
                resultBox.append(runOutputBlock(current.runOutput));
            }

            // Idea 3: diff viewer + per-sample chips for purpose=run ONLY.
            // Expected text always comes from public problem.samples — never
            // hidden test data (anti-pattern 6). Submits keep the protected
            // message below and never reach this branch.
            if (current.purpose === 'run') {
                const samples = Array.isArray(problem.samples) ? problem.samples : [];
                if (current.runKind === 'samples' && current.lifecycle === 'finished' && current.verdict && samples.length) {
                    resultBox.append(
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
                        resultBox.append(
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
                resultBox.append(
                    el('p', {
                        text: t(
                            'Đã yêu cầu hủy, đang xác nhận thu hồi tài nguyên.',
                            'Cancellation requested; resource cleanup is being confirmed.',
                        ),
                    }),
                );
            }
            if (current.purpose === 'submit') {
                resultBox.append(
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
                resultBox.append(
                    showTable(
                        current.preview.columns.map((c) => c.name),
                        rows,
                    ),
                );
                if (current.preview.truncated) {
                    resultBox.append(
                        el('small', { text: t('Bảng đã được rút gọn.', 'Preview truncated.') }),
                    );
                }
            }
            resultBox.append(
                el('a', {
                    href: `${base}/history?problemId=${pid}`,
                    class: 'cn-back',
                    text: t('Xem lịch sử bài nộp →', 'View submission history →'),
                }),
            );
        }

        function schedulePoll(delay) {
            clearTimeout(timer);
            if (disposed || clientState.sessionInvalid || !current || ['finished', 'canceled'].includes(current.lifecycle)) {
                return;
            }
            const expectedId = current.recordId;
            timer = setTimeout(async () => {
                if (disposed) return;
                try {
                    await freshSession(main);
                    const incoming = await api(`/submissions/${expectedId}`);
                    if (disposed || clientState.sessionInvalid || current?.recordId !== expectedId) return;
                    current = applyPolledRecord(current, expectedId, incoming);
                    lost = 0;
                    renderResult();
                    schedulePoll(800);
                } catch (e) {
                    if (disposed) return;
                    if (e.code === 'SESSION_CHANGED') {
                        pendingOperation = null;
                        notice(errorMessage(e), true);
                        return;
                    }
                    if (clientState.sessionInvalid || current?.recordId !== expectedId) return;
                    notice(
                        t(
                            'Mất kết nối tạm thời. Bài nộp vẫn được chấm; đang kết nối lại.',
                            'Connection interrupted. Judging continues; reconnecting.',
                        ),
                    );
                    schedulePoll(boundedDelay(++lost));
                }
            }, delay);
        }

        // L1: resume-after-reload — attach to the latest non-finished submission
        // for this problem and keep polling it (800ms + backoff, unchanged).
        async function resumePendingSubmission() {
            if (!clientState.session?.user || clientState.sessionInvalid) return;
            try {
                const data = await api(`/submissions?problemId=${pid}`);
                if (disposed || clientState.sessionInvalid) return;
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
        dispose() {
            if (disposed) return;
            disposed = true;
            clearTimeout(timer);
            clearTimeout(draftTimer);
            clearTimeout(customInputTimer);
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
