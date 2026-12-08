import { stringifyJson } from '../../core/state.mjs';
import {
    el,
    button,
    empty,
    showTable,
    notice,
    field,
    formatDateTime,
    setActiveNav,
    skeleton,
    markdown,
} from '../../core/dom.mjs';
import { t, errorMessage } from '../../core/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/api.mjs';
import { createSplitPane } from '../../components/split-pane.mjs';

// L2: raw revision/lifecycle codes surfaced by the backend, localized in place.
const CODE_LABELS = {
    draft: () => t('Bản nháp', 'Draft'),
    validated: () => t('Đã kiểm định', 'Validated'),
    published: () => t('Đã xuất bản', 'Published'),
    archived: () => t('Đã lưu trữ', 'Archived'),
    validate: () => t('Kiểm định', 'Validate'),
    publish: () => t('Xuất bản', 'Publish'),
    archive: () => t('Lưu trữ', 'Archive'),
    queued: () => t('Đang chờ', 'Queued'),
    running: () => t('Đang chạy', 'Running'),
    finished: () => t('Đã hoàn tất', 'Finished'),
    canceled: () => t('Đã hủy', 'Canceled'),
};

function codeLabel(code) {
    const label = CODE_LABELS[code];
    return label ? label() : String(code || '');
}

const FIELD_ERROR_STYLE =
    'margin:0;color:var(--danger);font-size:var(--text-sm);font-weight:var(--w-600);';

function setFieldError(input, error, message) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', error.id);
    error.textContent = message;
    error.hidden = false;
}

function clearFieldError(input, error) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
    error.textContent = '';
    error.hidden = true;
}

export async function renderAuthorView(main) {
    setActiveNav('author');
    let disposed = false;
    let previewTimer = 0;
    let statementSplit = null;
    const dispose = () => {
        disposed = true;
        clearTimeout(previewTimer);
        statementSplit?.dispose();
        statementSplit = null;
    };
    if (!clientState.session?.permissions?.author) {
        main.replaceChildren(
            empty(
                t('Cần quyền biên soạn đề', 'Author permission required'),
                t(
                    'Tài khoản của bạn chưa có quyền tạo đề trong domain này.',
                    'Your account cannot create problems in this domain.',
                ),
            ),
        );
        return { dispose };
    }

    let problemId = Number(new URLSearchParams(location.search).get('problemId')) || null;
    let revisionId = new URLSearchParams(location.search).get('revisionId');

    const existingProblem = el('input', {
        class: 'cn-input',
        type: 'text',
        inputMode: 'numeric',
        placeholder: t('Mã bài đã có, ví dụ: 8', 'Existing problem ID, for example: 8'),
        value: problemId ? String(problemId) : '',
        'aria-label': t('Mã bài đã có', 'Existing problem ID'),
    });
    const existingLink = el('a', {
        class: 'cn-button',
        target: '_blank',
        rel: 'noopener',
        text: t('Mở bài trong tab mới', 'Open problem in new tab'),
    });
    function updateExistingLink() {
        const value = existingProblem.value.trim();
        const id = Number(value);
        const valid = /^[1-9]\d*$/.test(value) && Number.isSafeInteger(id);
        existingLink.setAttribute('aria-disabled', String(!valid));
        if (valid) existingLink.href = `${base}/author?problemId=${id}`;
        else existingLink.removeAttribute('href');
    }
    existingProblem.addEventListener('input', updateExistingLink);
    updateExistingLink();

    const form = el('form', { class: 'cn-form', novalidate: true });
    const title = el('input', { class: 'cn-input', required: true, maxLength: 300 });
    const statement = el('textarea', { class: 'cn-input', required: true });
    const statementEn = el('textarea', { class: 'cn-input', spellcheck: false });

    // --- Phase 08 (research/06 idea 19): split-view statement editor with a
    // live Markdown preview. The preview goes through core markdown(), whose
    // whitelist forbids script/img/svg and non-https links — built via el() only.
    // VI/EN tabs switch both the edited textarea and the rendered preview.
    const statementViWrap = el('div', { class: 'cn-field-wrap', role: 'tabpanel' }, [
        ...field(t('Mô tả tiếng Việt', 'Vietnamese statement'), statement),
    ]);
    const statementEnWrap = el('div', { class: 'cn-field-wrap', role: 'tabpanel', hidden: true }, [
        ...field(t('Mô tả tiếng Anh', 'English statement'), statementEn),
    ]);
    let statementLang = 'vi';
    const previewHost = el('div', {
        class: 'cn-author-preview',
        role: 'region',
        'aria-label': t('Xem trước đề bài', 'Statement preview'),
    });
    previewHost.style.cssText = [
        'min-width:0',
        'max-height:420px',
        'overflow:auto',
        'padding:var(--space-4)',
        'border:1px solid var(--line)',
        'border-radius:var(--radius-md)',
        'background:var(--code)',
    ].join(';');

    function updatePreview() {
        if (disposed) return;
        const source = statementLang === 'en' ? statementEn.value : statement.value;
        previewHost.replaceChildren(
            source.trim()
                ? markdown(source)
                : el('p', {
                      class: 'cn-result-meta',
                      text: t('Bản xem trước sẽ hiển thị tại đây.', 'The rendered preview will appear here.'),
                  }),
        );
    }
    function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(updatePreview, 120);
    }
    statement.addEventListener('input', schedulePreview);
    statementEn.addEventListener('input', schedulePreview);

    const tabVi = el('button', {
        type: 'button',
        role: 'tab',
        id: 'cn-author-statement-tab-vi',
        class: 'cn-button primary',
        'aria-selected': 'true',
        text: t('Tiếng Việt', 'Vietnamese'),
    });
    const tabEn = el('button', {
        type: 'button',
        role: 'tab',
        id: 'cn-author-statement-tab-en',
        class: 'cn-button',
        'aria-selected': 'false',
        text: t('Tiếng Anh', 'English'),
    });
    function setStatementLang(lang) {
        statementLang = lang === 'en' ? 'en' : 'vi';
        const vi = statementLang === 'vi';
        statementViWrap.hidden = !vi;
        statementEnWrap.hidden = vi;
        tabVi.classList.toggle('primary', vi);
        tabEn.classList.toggle('primary', !vi);
        tabVi.setAttribute('aria-selected', String(vi));
        tabEn.setAttribute('aria-selected', String(!vi));
        updatePreview();
    }
    tabVi.addEventListener('click', () => setStatementLang('vi'));
    tabEn.addEventListener('click', () => setStatementLang('en'));
    const statementTabs = el('div', {
        class: 'cn-author-tabs',
        role: 'tablist',
        'aria-label': t('Ngôn ngữ đề bài', 'Statement language'),
    });
    statementTabs.style.cssText = 'display:flex;gap:var(--space-2);flex-wrap:wrap;margin:var(--space-4) 0 0';
    statementTabs.append(tabVi, tabEn);
    statementViWrap.setAttribute('aria-labelledby', 'cn-author-statement-tab-vi');
    statementEnWrap.setAttribute('aria-labelledby', 'cn-author-statement-tab-en');

    const editorPane = el('div', { class: 'cn-author-editor-pane' });
    editorPane.style.cssText = 'min-width:0';
    editorPane.append(statementTabs, statementViWrap, statementEnWrap);
    const previewLabel = el('p', {
        class: 'cn-result-meta',
        text: t('Xem trước trực tiếp (Markdown an toàn)', 'Live preview (safe Markdown)'),
        style: 'margin:var(--space-4) 0 var(--space-2);font-weight:var(--w-600);color:var(--text)',
    });
    const previewPane = el('div', { class: 'cn-author-preview-pane' });
    previewPane.style.cssText = 'min-width:0';
    previewPane.append(previewLabel, previewHost);
    const statementSplitHost = el('div', { class: 'cn-author-split' });
    statementSplitHost.style.cssText = [
        'display:grid',
        'grid-template-columns:minmax(0,1fr) minmax(0,1fr)',
        'gap:var(--space-4)',
        'align-items:start',
        'min-width:0',
    ].join(';');
    statementSplitHost.append(editorPane, previewPane);
    // Reuses the phase-03 persisted split pane; <=740px it collapses to a
    // stacked single column (anti-pattern 13), ratio under codenavi.* key.
    statementSplit = createSplitPane({
        container: statementSplitHost,
        first: editorPane,
        second: previewPane,
        defaultRatio: 0.5,
        minFirst: 240,
        minSecond: 240,
        storageKey: 'codenavi.authorStatementSplit',
    });
    updatePreview();
    const raw = el('textarea', {
        class: 'cn-input cn-pre',
        spellcheck: false,
        value: '{}',
        'aria-label': 'Judge manifest JSON',
    });
    const rawError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-manifest-error',
        role: 'alert',
        hidden: true,
        style: FIELD_ERROR_STYLE,
    });
    raw.addEventListener('input', () => clearFieldError(raw, rawError));
    const status = el('p', { class: 'cn-result-meta' });
    const bootRetry = button(t('Thử lại', 'Retry'), () => {
        renderAuthorView(main);
    });
    bootRetry.hidden = true;

    const revisionSection = el('section', {
        class: 'cn-revision-history',
        'aria-label': t('Lịch sử phiên bản đề', 'Problem revision history'),
    });
    const revisionRows = el('div');
    const revisionStatus = el('p', { class: 'cn-result-meta', 'aria-live': 'polite' });
    let revisionCursors = [null];
    let revisionPage = 0;
    let revisionNext = null;
    let revisionLoading = false;
    let failedPage = 0;

    const previousRevisions = button(t('← Trang trước', '← Previous'), () =>
        loadRevisions(revisionPage - 1),
    );
    const nextRevisions = button(t('Trang sau →', 'Next →'), () => loadRevisions(revisionPage + 1));
    const refreshRevisions = button(t('Làm mới phiên bản', 'Refresh revisions'), () =>
        loadRevisions(0, true),
    );
    const retryRevisions = button(t('Thử lại', 'Retry'), () => loadRevisions(failedPage));
    retryRevisions.hidden = true;

    function revisionControls() {
        previousRevisions.disabled = revisionLoading || revisionPage <= 0;
        nextRevisions.disabled = revisionLoading || !revisionNext;
        refreshRevisions.disabled = revisionLoading || !problemId;
        retryRevisions.disabled = revisionLoading;
        revisionSection.setAttribute('aria-busy', String(revisionLoading));
    }

    async function loadRevisions(page = 0, reset = false) {
        if (!problemId || revisionLoading || page < 0 || clientState.sessionInvalid || disposed) return;
        const requestedProblem = problemId;
        const cursor = reset ? null : page > revisionPage ? revisionNext : revisionCursors[page];
        if (page > 0 && !cursor) return;
        revisionLoading = true;
        failedPage = page;
        revisionStatus.textContent = t('Đang tải phiên bản…', 'Loading revisions…');
        retryRevisions.hidden = true;
        revisionRows.replaceChildren(skeleton('table'));
        revisionControls();
        try {
            await freshSession(main);
            const query = new URLSearchParams({ pageSize: '20' });
            if (cursor) query.set('cursor', cursor);
            const result = await api(`/authoring/problems/${requestedProblem}/revisions?${query}`);
            if (clientState.sessionInvalid || disposed || problemId !== requestedProblem) return;
            if (reset) revisionCursors = [null];
            revisionCursors[page] = cursor;
            revisionCursors.length = page + 1;
            revisionPage = page;
            revisionNext = result.hasMore ? result.nextCursor : null;
            const rows = result.items.map((revision) =>
                el('tr', {}, [
                    el('td', { class: 'cn-revision-id', text: revision.revisionId }),
                    el('td', { text: codeLabel(revision.status) }),
                    el('td', { text: formatDateTime(revision.createdAt) }),
                    el('td', {}, [
                        el('a', {
                            class: 'cn-button',
                            target: '_blank',
                            rel: 'noopener',
                            href: `${base}/author?problemId=${requestedProblem}&revisionId=${encodeURIComponent(revision.revisionId)}`,
                            text: t('Mở trong tab mới', 'Open in new tab'),
                        }),
                    ]),
                ]),
            );
            revisionRows.replaceChildren(
                rows.length
                    ? showTable(
                          [
                              t('Phiên bản', 'Revision'),
                              t('Trạng thái', 'Status'),
                              t('Tạo lúc UTC+7', 'Created UTC+7'),
                              '',
                          ],
                          rows,
                      )
                    : el('p', {
                          text: t('Bài này chưa có phiên bản.', 'This problem has no revisions.'),
                      }),
            );
            revisionStatus.textContent = t(
                `Trang ${page + 1} · ${rows.length} phiên bản`,
                `Page ${page + 1} · ${rows.length} revisions`,
            );
        } catch (error) {
            if (!clientState.sessionInvalid && !disposed) {
                // S1: inline error inside the section + Retry (form state preserved)
                revisionStatus.textContent = errorMessage(error);
                revisionRows.replaceChildren(el('p', {
                    class: 'cn-result-meta',
                    text: t('Không tải được danh sách phiên bản.', 'Could not load the revision list.'),
                }));
                retryRevisions.hidden = false;
            }
        } finally {
            revisionLoading = false;
            revisionControls();
        }
    }

    revisionSection.append(
        el('h2', { text: t('Lịch sử phiên bản', 'Revision history') }),
        el('p', {
            class: 'cn-result-meta',
            text: t(
                'Mở phiên bản trong tab mới để giữ nguyên nội dung đang biên soạn.',
                'Open a revision in a new tab to preserve your current edits.',
            ),
        }),
        revisionRows,
        el('div', { class: 'cn-pagination' }, [
            revisionStatus,
            el('div', { class: 'cn-pagination-controls' }, [
                previousRevisions,
                nextRevisions,
                refreshRevisions,
                retryRevisions,
            ]),
        ]),
    );
    revisionSection.hidden = !problemId;
    revisionControls();

    const file = el('input', {
        type: 'file',
        accept: '.json,application/json',
        'aria-label': t('Nhập gói đề JSON', 'Import problem JSON'),
    });
    const fileError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-import-error',
        role: 'alert',
        hidden: true,
        style: FIELD_ERROR_STYLE,
    });
    file.addEventListener('change', () => clearFieldError(file, fileError));
    file.addEventListener('change', async () => {
        try {
            const f = file.files[0];
            if (!f) return;
            if (f.size > 4 * 1024 * 1024) {
                throw Object.assign(new Error(), { code: 'PAYLOAD_TOO_LARGE' });
            }
            const m = JSON.parse(await f.text());
            raw.value = stringifyJson(m, 2);
            title.value = m.title || '';
            statement.value = m.statement?.vi || '';
            statementEn.value = m.statement?.en || '';
            updatePreview();
            status.textContent = t(
                'Đã đọc gói đề. Lưu bản nháp trước khi kiểm định.',
                'Package loaded. Save a draft before validation.',
            );
        } catch (e) {
            // S5: inline error next to the import field (replaces notice-only)
            setFieldError(file, fileError, errorMessage(e));
            status.textContent = errorMessage(e);
        }
    });

    const advanced = el('details', {}, [
        el('summary', {
            text: t(
                'Cấu hình chấm, mã khởi đầu và bộ test',
                'Judge configuration, starter code and tests',
            ),
        }),
        el('p', {
            class: 'cn-result-meta',
            text: t(
                'Nhập manifest đầy đủ từ gói đề hoặc chỉnh sửa JSON. Dữ liệu ẩn chỉ dành cho tài khoản có quyền đọc bộ chấm.',
                'Import a complete problem manifest or edit its JSON. Private fixtures require judge-data permissions.',
            ),
        }),
        raw,
        rawError,
    ]);

    const save = el('button', {
        type: 'submit',
        class: 'cn-button primary',
        text: t('Lưu bản nháp mới', 'Save new draft'),
    });
    const validate = button(t('Kiểm định', 'Validate'), () => action('validate'));
    const publish = button(t('Xuất bản', 'Publish'), () => action('publish'), true);
    const archive = button(t('Lưu trữ', 'Archive'), () => action('archive'));

    function updateActions() {
        validate.disabled = !revisionId;
        publish.disabled = !revisionId || !clientState.session.permissions.publish;
        archive.disabled = !revisionId || !clientState.session.permissions.publish;
    }
    updateActions();

    form.append(
        el('h1', { text: t('Biên soạn đề bài', 'Author a problem') }),
        el('div', { class: 'cn-form-actions' }, [existingProblem, existingLink]),
        el('div', { class: 'cn-field-wrap' }, [
            ...field(t('Nhập gói đề', 'Import a problem package'), file),
            fileError,
        ]),
        ...field(t('Tên bài', 'Title'), title),
        statementSplitHost,
        advanced,
        el('div', { class: 'cn-form-actions' }, [save, validate, publish, archive]),
        status,
        bootRetry,
    );

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearFieldError(raw, rawError);
        save.disabled = true;
        let manifest;
        try {
            manifest = JSON.parse(raw.value);
        } catch (err) {
            // S5: inline manifest parse error, no POST
            const message = `${t('Manifest không phải JSON hợp lệ', 'Manifest is not valid JSON')}: ${err.message}`;
            advanced.open = true;
            setFieldError(raw, rawError, message);
            status.textContent = message;
            raw.focus();
            save.disabled = false;
            return;
        }
        try {
            await freshSession(main);
            manifest.title = title.value;
            manifest.statement = { ...manifest.statement, vi: statement.value };
            if (statementEn.value.trim()) manifest.statement.en = statementEn.value;
            else delete manifest.statement.en;
            const result = await api(
                problemId ? `/authoring/problems/${problemId}/revisions` : '/authoring/problems',
                { manifest },
            );
            if (clientState.sessionInvalid || disposed) return;
            problemId = result.problemId || problemId;
            revisionId = result.revisionId;
            raw.value = stringifyJson(manifest, 2);
            status.textContent = `${t('Đã lưu bản nháp', 'Draft saved')}: #${problemId} · ${revisionId}`;
            history.replaceState(
                null,
                '',
                `${base}/author?problemId=${problemId}&revisionId=${revisionId}`,
            );
            updateActions();
            notice('');
            revisionSection.hidden = false;
            await loadRevisions(0, true);
        } catch (err) {
            notice(errorMessage(err), true);
            status.textContent = errorMessage(err);
        } finally {
            save.disabled = clientState.sessionInvalid;
        }
    });

    async function action(name) {
        try {
            await freshSession(main);
            const result = await api(
                `/authoring/problems/${problemId}/revisions/${revisionId}/${name}`,
                {},
            );
            if (clientState.sessionInvalid || disposed) return;
            status.textContent = `${t('Trạng thái', 'Status')}: ${codeLabel(result.status || name)}`;
            notice(t('Thao tác đã hoàn tất.', 'Operation completed.'));
            await loadRevisions(0, true);
        } catch (err) {
            notice(errorMessage(err), true);
            status.textContent = errorMessage(err);
        }
    }

    main.replaceChildren(form, revisionSection);
    if (problemId && revisionId) {
        try {
            const result = await api(`/authoring/problems/${problemId}/revisions/${revisionId}`);
            if (clientState.sessionInvalid || disposed) return { dispose };
            raw.value = stringifyJson(result.manifest, 2);
            title.value = result.manifest.title;
            statement.value = result.manifest.statement.vi;
            statementEn.value = result.manifest.statement.en || '';
            updatePreview();
            status.textContent = `${codeLabel(result.status)} · ${result.digest}`;
        } catch (error) {
            if (disposed) return { dispose };
            // S1: inline error + Retry, form contents preserved
            status.textContent = errorMessage(error);
            bootRetry.hidden = false;
        }
    }
    if (problemId) await loadRevisions();
    return { dispose };
}
