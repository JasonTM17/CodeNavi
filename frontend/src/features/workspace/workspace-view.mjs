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
} from '../../core/dom.mjs';
import { t, getLocale, MODE_LABELS, RUNTIME_LABELS, errorMessage } from '../../core/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/api.mjs';
import { createSysDesignWorkbench } from '../system-design/sysdesign-canvas.mjs';
import { createPatternBlueprint, renderPatternVerdict } from '../design-patterns/pattern-studio.mjs';

function recordOutcome(record) {
    const ungradedRun = record.purpose === 'run' && record.lifecycle === 'finished' && record.verdict === null;
    return `${ungradedRun ? t('Đã chạy, chưa chấm', 'Completed, ungraded') : record.verdict || record.lifecycle}${record.stars ? ` ${starGlyphs(record.stars)}` : ''}`;
}

export async function renderWorkspaceView(main, app, pid) {
    document.querySelector('[data-nav=practice]')?.setAttribute('aria-current', 'page');
    const problem = await api(`/problems/${pid}`);
    let runtime =
        problem.runtimes.find((r) =>
            clientState.capabilities.some(
                (c) => c.mode === problem.mode && c.runtimeId === r && c.available,
            ),
        ) || problem.runtimes[0];
    let dirty = false;
    let pendingOperation;
    let current;
    let timer;
    let lost = 0;
    let sending = false;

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

    function saveDraft() {
        if (clientState.sessionInvalid || clientState.suppressDraftWrite || !clientState.editor) return;
        dirty = true;
        const key = draftKey(clientState.session, problem, runtime);
        try {
            if (key) {
                localStorage.setItem(key, clientState.editor.getValue());
                draftStatus.textContent = t(
                    'Đã lưu bản nháp trên thiết bị',
                    'Draft saved on this device',
                );
            }
        } catch {
            draftStatus.textContent = t(
                'Không thể lưu trên thiết bị này',
                'Device storage is unavailable',
            );
        }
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
        clientState.editor = {
            getValue: () => sdWorkbench.getValue(),
            setValue: (v) => sdWorkbench.setValue(v),
            layout: () => sdWorkbench.layout(),
        };
    } else {
        clientState.editor = {
            getValue: () => textarea.value,
            setValue: (v) => {
                textarea.value = v;
            },
        };
    }

    function restoreDraft() {
        const key = draftKey(clientState.session, problem, runtime);
        let value;
        try {
            value = key ? localStorage.getItem(key) : null;
        } catch {}
        clientState.editor?.setValue(value ?? starter());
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
        const key = customInputDraftKey(clientState.session, problem, runtime);
        if (key) storage.set(key, customInput.value);
    });
    restoreDraft();

    const resultBox = el('div', { class: 'cn-results', 'aria-live': 'polite' }, [
        el('h3', { text: t('Kết quả', 'Results') }),
        el('p', {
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
    const cancel = button(t('Hủy chấm', 'Cancel judging'), async () => {
        if (!current) return;
        const expectedId = current.recordId;
        try {
            await freshSession(main);
            const incoming = await api(`/submissions/${expectedId}/cancel`, {});
            if (clientState.sessionInvalid || current?.recordId !== expectedId) return;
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
                        text: `${w.rps} RPS · Static ${Math.round((w.staticRatio ?? 0) * 100)}% · Read ${Math.round((w.readRatio ?? 0.85) * 100)}%${w.aiRatio ? ` · AI ${Math.round(w.aiRatio * 100)}%` : ''}`,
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
            if (clientState.sessionInvalid) return;
            const items = data.items || [];
            if (!items.length) {
                tabHistoryContent.replaceChildren(
                    empty(t('Chưa có bài nộp cho bài này', 'No submissions yet'), ''),
                );
                return;
            }
            tabHistoryContent.replaceChildren(
                showTable(
                    [t('Môi trường', 'Runtime'), 'Run/Submit', t('Kết quả', 'Verdict')],
                    items.slice(0, 10).map((r) =>
                        el('tr', {}, [
                            el('td', { text: RUNTIME_LABELS[r.runtimeId] || r.runtimeId }),
                            el('td', { text: r.purpose }),
                            el('td', {}, [
                                el('span', {
                                    class: `cn-verdict ${r.verdict || ''}`,
                                    text: recordOutcome(r),
                                }),
                            ]),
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
        { id: 'editorial', label: 'Editorial', pane: tabEditorialContent },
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

    const editorColumn = el('section', { class: 'cn-editor-column', 'aria-label': 'Editor' }, [
        el('div', { class: 'cn-editor-toolbar' }, [
            runtimeSelect,
            el('span', { class: 'cn-spacer' }),
            draftStatus,
            reset,
        ]),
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
                    isSysDesign && problem.bestStars > 0
                        ? el('span', { class: 'cn-star-pill earned', text: starGlyphs(problem.bestStars) })
                        : null,
                ]),
                difficulty(problem.difficulty),
            ]),
            el('div', { class: 'cn-actions' }, [bookmark, historyLink]),
        ]),
        el('div', { class: 'cn-mobile-tabs' }, [tabStatement, tabEditor]),
        panels,
    );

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
            if (clientState.sessionInvalid) return;
            const value = clientState.editor.getValue();
            monacoHost.hidden = false;
            textarea.hidden = true;
            const instance = monaco.editor.create(monacoHost, {
                value,
                language:
                    { cpp: 'cpp', python: 'python', java: 'java', javascript: 'javascript' }[runtime] || 'sql',
                theme: app.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
                automaticLayout: true,
                minimap: { enabled: false },
                fontSize: 13,
                scrollBeyondLastLine: false,
                tabSize: 4,
            });
            clientState.monacoInstance = monaco;
            clientState.editor = {
                getValue: () => instance.getValue(),
                setValue: (v) => instance.setValue(v),
                layout: () => instance.layout(),
                setLanguage: (l) => monaco.editor.setModelLanguage(instance.getModel(), l),
            };
            instance.onDidChangeModelContent(saveDraft);
            instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => submit('run'));
            instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () => submit('submit'));
        } catch {
            monacoHost.hidden = true;
            textarea.hidden = false;
        }
    }

    async function submit(purpose) {
        if (sending || !available() || (purpose === 'run' && !runAvailable())) return;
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
            if (clientState.sessionInvalid) return;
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

        resultBox.replaceChildren(
            el('div', { class: 'cn-result-title' }, [
                el('span', {
                    class: `cn-verdict ${current.verdict || ''}`,
                    text: customCompleted
                        ? t(
                              'Đã chạy — chưa kiểm tra đúng/sai',
                              'Completed — correctness not checked',
                          )
                        : current.verdict || current.lifecycle,
                }),
                el('span', {
                    class: 'cn-result-meta',
                    text: `${RUNTIME_LABELS[current.runtimeId] || current.runtimeId} · ${current.purpose === 'run' ? 'Run' : 'Submit'}`,
                }),
            ]),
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
            for (const [key, label] of [
                ['stdout', t('Nội dung stdout', 'Standard output')],
                ['result', t('Giá trị trả về', 'Returned value')],
            ]) {
                const output = current.runOutput[key];
                if (!output || typeof output.text !== 'string') continue;
                resultBox.append(el('h3', { text: label }), pre(output.text));
                if (output.truncated) {
                    resultBox.append(
                        el('small', {
                            text: t(
                                `Đang hiển thị một phần của ${output.bytes} byte đầu ra.`,
                                `Showing part of ${output.bytes} output bytes.`,
                            ),
                        }),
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
        if (clientState.sessionInvalid || !current || ['finished', 'canceled'].includes(current.lifecycle)) {
            return;
        }
        const expectedId = current.recordId;
        timer = setTimeout(async () => {
            try {
                await freshSession(main);
                const incoming = await api(`/submissions/${expectedId}`);
                if (clientState.sessionInvalid || current?.recordId !== expectedId) return;
                current = applyPolledRecord(current, expectedId, incoming);
                lost = 0;
                renderResult();
                schedulePoll(800);
            } catch (e) {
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

    window.addEventListener('pagehide', () => clearTimeout(timer), { once: true });
}
