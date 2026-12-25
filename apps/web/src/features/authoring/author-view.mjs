import { stringifyJson } from '../../core/state/state.mjs';
import {
    el,
    button,
    empty,
    showTable,
    notice,
    field,
    formatDateTime,
    skeleton,
    markdown,
} from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/http/api.mjs';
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

const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

function isJsonFile(file) {
    if (!file) return false;
    const name = String(file.name || '').toLowerCase();
    const type = String(file.type || '').toLowerCase();
    if (name.endsWith('.json')) return true;
    return type === 'application/json' || type === 'text/json';
}

export async function renderAuthorView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    let disposed = false;
    let busy = false;
    let previewTimer = 0;
    let statementSplit = null;
    let stackCleanup = () => {};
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
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        clearTimeout(previewTimer);
        stackCleanup();
        statementSplit?.dispose();
        statementSplit = null;
    };
    const live = () => !disposed && routeActive();
    let refresh = () => {
        if (!live()) return;
        for (const apply of relabels) apply();
    };
    if (!clientState.session?.permissions?.author) {
        const permissionEmpty = empty('', '');
        const [emptyTitle, emptyDescription] = permissionEmpty.children;
        tx(emptyTitle, 'Cần quyền biên soạn đề', 'Author permission required');
        tx(
            emptyDescription,
            'Tài khoản của bạn chưa có quyền tạo đề trong domain này.',
            'Your account cannot create problems in this domain.',
        );
        main.replaceChildren(permissionEmpty);
        return { dispose, refresh };
    }

    let problemId = Number(new URLSearchParams(location.search).get('problemId')) || null;
    let revisionId = new URLSearchParams(location.search).get('revisionId');

    const existingProblem = el('input', {
        class: 'cn-input',
        id: 'cn-author-existing-problem',
        type: 'text',
        inputMode: 'numeric',
        placeholder: t('Mã bài đã có, ví dụ: 8', 'Existing problem ID, for example: 8'),
        value: problemId ? String(problemId) : '',
        'aria-label': t('Mã bài đã có', 'Existing problem ID'),
    });
    attrTx(existingProblem, 'placeholder', 'Mã bài đã có, ví dụ: 8', 'Existing problem ID, for example: 8');
    attrTx(existingProblem, 'aria-label', 'Mã bài đã có', 'Existing problem ID');
    const existingLink = el('a', {
        class: 'cn-button',
        target: '_blank',
        rel: 'noopener',
        text: '',
    });
    tx(existingLink, 'Mở bài trong tab mới', 'Open problem in new tab');
    function existingProblemId() {
        const value = existingProblem.value.trim();
        const id = Number(value);
        return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(id) ? id : null;
    }
    function loadExistingProblem() {
        const id = existingProblemId();
        if (id === null || busy) {
            existingProblem.focus();
            return;
        }
        location.href = `${base}/author?problemId=${id}`;
    }
    const loadExisting = button('', loadExistingProblem);
    tx(loadExisting, 'Tải đề', 'Load');
    function updateExistingLink() {
        const id = existingProblemId();
        existingLink.setAttribute('aria-disabled', String(id === null));
        if (id !== null) existingLink.href = `${base}/author?problemId=${id}`;
        else existingLink.removeAttribute('href');
        loadExisting.disabled = id === null || busy;
    }
    existingProblem.addEventListener('input', updateExistingLink);
    existingProblem.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (loadExisting.disabled) return;
        loadExistingProblem();
    });
    updateExistingLink();

    const existingTitle = el('h2', { class: 'cn-author-toolbar-title', id: 'cn-author-toolbar-title' });
    tx(existingTitle, 'Mở đề đã có', 'Open an existing problem');
    const existingLabel = el('label', {
        class: 'cn-author-toolbar-label',
        htmlFor: 'cn-author-existing-problem',
    });
    tx(existingLabel, 'Mã bài đã có', 'Existing problem ID');
    const existingToolbar = el(
        'section',
        { class: 'cn-author-toolbar', 'aria-labelledby': 'cn-author-toolbar-title' },
        [
            existingTitle,
            el('div', { class: 'cn-author-toolbar-controls' }, [
                el('div', { class: 'cn-field cn-author-toolbar-field' }, [existingLabel, existingProblem]),
                el('div', { class: 'cn-author-toolbar-buttons' }, [loadExisting, existingLink]),
            ]),
        ],
    );

    const form = el('form', { class: 'cn-form cn-author-page', novalidate: true });
    const title = el('input', { class: 'cn-input', required: true, maxLength: 300 });
    const statement = el('textarea', { class: 'cn-input', required: true });
    const statementEn = el('textarea', { class: 'cn-input', spellcheck: false });
    const titleError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-title-error',
        role: 'alert',
        hidden: true,
    });
    const statementError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-statement-error',
        role: 'alert',
        hidden: true,
    });
    const titleCounter = el('span', { class: 'cn-author-counter', id: 'cn-author-title-counter' });
    function updateTitleCounter() {
        const bytes = new TextEncoder().encode(title.value).length;
        titleCounter.textContent = t(`${bytes}/300 byte`, `${bytes}/300 bytes`);
        titleCounter.classList.toggle('is-over', bytes > 300);
    }
    title.addEventListener('input', () => {
        clearFieldError(title, titleError);
        updateTitleCounter();
    });
    statement.addEventListener('input', () => clearFieldError(statement, statementError));
    updateTitleCounter();

    // --- Phase 08 (research/06 idea 19): split-view statement editor with a
    // live Markdown preview. The preview goes through core markdown(), whose
    // whitelist forbids script/img/svg and non-https links — built via el() only.
    // VI/EN tabs switch both the edited textarea and the rendered preview.
    const statementViField = field('', statement);
    tx(statementViField[0], 'Mô tả tiếng Việt', 'Vietnamese statement');
    const statementViWrap = el('div', {
        class: 'cn-field-wrap',
        role: 'tabpanel',
        id: 'cn-author-panel-vi',
        'aria-labelledby': 'cn-author-tab-vi',
    }, [
        ...statementViField,
        statementError,
    ]);
    const statementEnField = field('', statementEn);
    tx(statementEnField[0], 'Mô tả tiếng Anh', 'English statement');
    const statementEnWrap = el('div', {
        class: 'cn-field-wrap',
        role: 'tabpanel',
        id: 'cn-author-panel-en',
        'aria-labelledby': 'cn-author-tab-en',
        hidden: true,
    }, statementEnField);
    let statementLang = 'vi';
    const previewHost = el('div', {
        class: 'cn-author-preview',
        role: 'region',
        'aria-label': t('Xem trước đề bài', 'Statement preview'),
    });
    attrTx(previewHost, 'aria-label', 'Xem trước đề bài', 'Statement preview');

    function updatePreview() {
        if (!live()) return;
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
        id: 'cn-author-tab-vi',
        class: 'cn-button primary',
        tabindex: '0',
        'aria-selected': 'true',
        'aria-controls': 'cn-author-panel-vi',
        text: '',
    });
    tx(tabVi, 'Tiếng Việt', 'Vietnamese');
    const tabEn = el('button', {
        type: 'button',
        role: 'tab',
        id: 'cn-author-tab-en',
        class: 'cn-button',
        tabindex: '-1',
        'aria-selected': 'false',
        'aria-controls': 'cn-author-panel-en',
        text: '',
    });
    tx(tabEn, 'Tiếng Anh', 'English');
    function setStatementLang(lang, { focus = false } = {}) {
        statementLang = lang === 'en' ? 'en' : 'vi';
        const vi = statementLang === 'vi';
        statementViWrap.hidden = !vi;
        statementEnWrap.hidden = vi;
        tabVi.classList.toggle('primary', vi);
        tabEn.classList.toggle('primary', !vi);
        tabVi.setAttribute('aria-selected', String(vi));
        tabEn.setAttribute('aria-selected', String(!vi));
        tabVi.tabIndex = vi ? 0 : -1;
        tabEn.tabIndex = vi ? -1 : 0;
        if (focus) (vi ? tabVi : tabEn).focus();
        updatePreview();
    }
    const onStatementTabKeydown = (event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault();
            setStatementLang(statementLang === 'vi' ? 'en' : 'vi', { focus: true });
        } else if (event.key === 'Home') {
            event.preventDefault();
            setStatementLang('vi', { focus: true });
        } else if (event.key === 'End') {
            event.preventDefault();
            setStatementLang('en', { focus: true });
        }
    };
    tabVi.addEventListener('click', () => setStatementLang('vi'));
    tabEn.addEventListener('click', () => setStatementLang('en'));
    tabVi.addEventListener('keydown', onStatementTabKeydown);
    tabEn.addEventListener('keydown', onStatementTabKeydown);
    const statementTabs = el('div', {
        class: 'cn-author-tabs',
        role: 'tablist',
        'aria-label': t('Ngôn ngữ đề bài', 'Statement language'),
    });
    attrTx(statementTabs, 'aria-label', 'Ngôn ngữ đề bài', 'Statement language');
    statementTabs.append(tabVi, tabEn);

    const editorPane = el('div', { class: 'cn-author-editor-pane' });
    editorPane.append(statementViWrap, statementEnWrap);
    const previewLabel = el('p', {
        class: 'cn-result-meta cn-author-preview-label',
    });
    tx(previewLabel, 'Xem trước trực tiếp (Markdown an toàn)', 'Live preview (safe Markdown)');
    const editorBar = el('div', { class: 'cn-author-editor-bar' }, [statementTabs, previewLabel]);
    const previewPane = el('div', { class: 'cn-author-preview-pane' });
    previewPane.append(previewHost);
    const statementSplitHost = el('div', { class: 'cn-author-split' });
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
    // Authoring stacks the editor above the preview up to tablet portrait
    // (<=800px) so both panes stay readable; >=801px keeps the draggable split.
    let stackRaf = 0;
    const stackQuery = window.matchMedia('(max-width: 800px)');
    const narrowQuery = window.matchMedia('(max-width: 740px)');
    const applyAuthorStack = () => {
        if (disposed) return;
        const stacked = stackQuery.matches;
        statementSplitHost.classList.toggle('is-stacked', stacked);
        if (stacked) statementSplitHost.style.gridTemplateColumns = '';
        if (statementSplit?.separator) {
            statementSplit.separator.hidden = stacked || narrowQuery.matches;
        }
    };
    const scheduleAuthorStack = () => {
        if (disposed || stackRaf) return;
        stackRaf = requestAnimationFrame(() => {
            stackRaf = 0;
            applyAuthorStack();
        });
    };
    window.addEventListener('resize', scheduleAuthorStack);
    stackQuery.addEventListener('change', scheduleAuthorStack);
    narrowQuery.addEventListener('change', scheduleAuthorStack);
    stackCleanup = () => {
        window.removeEventListener('resize', scheduleAuthorStack);
        stackQuery.removeEventListener('change', scheduleAuthorStack);
        narrowQuery.removeEventListener('change', scheduleAuthorStack);
        if (stackRaf) cancelAnimationFrame(stackRaf);
        stackRaf = 0;
    };
    applyAuthorStack();
    scheduleAuthorStack();
    const editorCard = el('div', { class: 'cn-author-editor-card' }, [editorBar, statementSplitHost]);
    updatePreview();
    const raw = el('textarea', {
        class: 'cn-input cn-pre',
        spellcheck: false,
        value: '{}',
        'aria-label': 'Judge manifest JSON',
    });
    attrTx(raw, 'aria-label', 'Manifest JSON của bộ chấm', 'Judge manifest JSON');
    const rawError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-manifest-error',
        role: 'alert',
        hidden: true,
    });
    raw.addEventListener('input', () => clearFieldError(raw, rawError));
    const status = el('p', {
        class: 'cn-result-meta cn-author-status',
        role: 'status',
        'aria-live': 'polite',
    });
    const bootRetry = button('', () => {
        loadExistingRevision();
    });
    tx(bootRetry, 'Thử lại', 'Retry');
    bootRetry.hidden = true;

    const revisionSection = el('section', {
        class: 'cn-revision-history cn-author-revisions',
        'aria-label': t('Lịch sử phiên bản đề', 'Problem revision history'),
    });
    attrTx(revisionSection, 'aria-label', 'Lịch sử phiên bản đề', 'Problem revision history');
    const revisionRows = el('div', { class: 'cn-author-revision-rows' });
    const revisionStatus = el('p', { class: 'cn-result-meta', 'aria-live': 'polite' });
    let revisionCursors = [null];
    let revisionPage = 0;
    let revisionNext = null;
    let revisionLoading = false;
    let failedPage = 0;
    let lastRevisionView = null;

    const previousRevisions = button('', () => loadRevisions(revisionPage - 1));
    tx(previousRevisions, '← Trang trước', '← Previous');
    const nextRevisions = button('', () => loadRevisions(revisionPage + 1));
    tx(nextRevisions, 'Trang sau →', 'Next →');
    const refreshRevisions = button('', () => loadRevisions(0, true));
    tx(refreshRevisions, 'Làm mới phiên bản', 'Refresh revisions');
    const retryRevisions = button('', () => loadRevisions(failedPage));
    tx(retryRevisions, 'Thử lại', 'Retry');
    retryRevisions.hidden = true;

    function renderRevisionTable() {
        if (!lastRevisionView) return;
        const { problem: requestedProblem, page, items } = lastRevisionView;
        const rows = items.map((revision) =>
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
    }

    function revisionControls() {
        previousRevisions.disabled = revisionLoading || revisionPage <= 0;
        nextRevisions.disabled = revisionLoading || !revisionNext;
        refreshRevisions.disabled = revisionLoading || !problemId;
        retryRevisions.disabled = revisionLoading;
        revisionSection.setAttribute('aria-busy', String(revisionLoading));
    }

    async function loadRevisions(page = 0, reset = false) {
        if (!problemId || revisionLoading || page < 0 || clientState.sessionInvalid || !live()) return;
        const requestedProblem = problemId;
        const cursor = reset ? null : page > revisionPage ? revisionNext : revisionCursors[page];
        if (page > 0 && !cursor) return;
        revisionLoading = true;
        failedPage = page;
        lastRevisionView = null;
        revisionStatus.textContent = t('Đang tải phiên bản…', 'Loading revisions…');
        retryRevisions.hidden = true;
        revisionRows.replaceChildren(skeleton('table'));
        revisionControls();
        try {
            await freshSession(main);
            if (!live()) return;
            const query = new URLSearchParams({ pageSize: '20' });
            if (cursor) query.set('cursor', cursor);
            const result = await api(`/authoring/problems/${requestedProblem}/revisions?${query}`);
            if (clientState.sessionInvalid || !live() || problemId !== requestedProblem) return;
            if (reset) revisionCursors = [null];
            revisionCursors[page] = cursor;
            revisionCursors.length = page + 1;
            revisionPage = page;
            revisionNext = result.hasMore ? result.nextCursor : null;
            lastRevisionView = { problem: requestedProblem, page, items: result.items };
            renderRevisionTable();
        } catch (error) {
            if (!clientState.sessionInvalid && live()) {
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
            if (live()) revisionControls();
        }
    }

    const revisionHeading = el('h2');
    tx(revisionHeading, 'Lịch sử phiên bản', 'Revision history');
    const revisionHint = el('p', { class: 'cn-result-meta' });
    tx(
        revisionHint,
        'Mở phiên bản trong tab mới để giữ nguyên nội dung đang biên soạn.',
        'Open a revision in a new tab to preserve your current edits.',
    );
    const revisionHeader = el('div', { class: 'cn-author-revisions-head' }, [
        revisionHeading,
        revisionHint,
    ]);
    revisionSection.append(
        revisionHeader,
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
        class: 'cn-file-input cn-sr-only',
        accept: '.json,application/json',
        'aria-label': t('Nhập gói đề JSON', 'Import problem JSON'),
    });
    attrTx(file, 'aria-label', 'Nhập gói đề JSON', 'Import problem JSON');
    const importField = field('', file);
    tx(importField[0], 'Nhập gói đề', 'Import a problem package');
    importField[0].classList.add('cn-file-label');
    const fileError = el('p', {
        class: 'cn-field-error',
        id: 'cn-author-import-error',
        role: 'alert',
        hidden: true,
    });
    const fileName = el('span', { class: 'cn-file-name' });
    const fileHint = el('span', { class: 'cn-file-hint' });
    tx(
        fileHint,
        'Kéo thả hoặc bấm để chọn · tệp .json, tối đa 4 MiB',
        'Drag and drop or click to choose · .json file, up to 4 MiB',
    );
    const fileButton = el('span', { class: 'cn-file-button', 'aria-hidden': 'true' });
    tx(fileButton, 'Chọn tệp JSON', 'Choose JSON file');
    const fileZone = el('label', { class: 'cn-file-zone', htmlFor: file.id }, [
        el('span', { class: 'cn-file-icon', 'aria-hidden': 'true', text: '{ }' }),
        el('span', { class: 'cn-file-info' }, [fileName, fileHint]),
        fileButton,
    ]);
    const filePicker = el('div', { class: 'cn-file-picker' }, [
        importField[0],
        fileZone,
        file,
        fileError,
    ]);
    let importFileName = '';
    function applyFileName() {
        const hasFile = Boolean(importFileName);
        fileName.textContent = hasFile ? importFileName : t('Chưa chọn tệp', 'No file chosen');
        fileName.classList.toggle('has-file', hasFile);
        filePicker.classList.toggle('has-file', hasFile);
    }
    applyFileName();
    relabels.push(applyFileName);

    async function importFile(f) {
        if (busy || !f) return;
        if (!isJsonFile(f)) {
            const message = t('Chỉ chấp nhận tệp JSON (.json).', 'Only JSON (.json) files are accepted.');
            file.value = '';
            importFileName = '';
            applyFileName();
            setFieldError(file, fileError, message);
            status.textContent = message;
            return;
        }
        clearFieldError(file, fileError);
        clearFieldError(raw, rawError);
        clearFieldError(title, titleError);
        clearFieldError(statement, statementError);
        if (f.size > MAX_IMPORT_BYTES) {
            const message = t('Tệp vượt quá giới hạn 4 MiB.', 'File exceeds the 4 MiB limit.');
            file.value = '';
            importFileName = '';
            applyFileName();
            setFieldError(file, fileError, message);
            status.textContent = message;
            return;
        }
        importFileName = f.name || '';
        applyFileName();
        busy = true;
        updateActions();
        try {
            let m;
            try {
                m = JSON.parse(await f.text());
            } catch {
                throw Object.assign(new Error(), { code: 'INVALID_JSON' });
            }
            if (!live()) return;
            raw.value = stringifyJson(m, 2);
            title.value = m.title || '';
            statement.value = m.statement?.vi || '';
            statementEn.value = m.statement?.en || '';
            updateTitleCounter();
            updatePreview();
            // A freshly imported package is a new problem, not an edit of the
            // problem/revision currently open in the URL.
            problemId = null;
            revisionId = null;
            existingProblem.value = '';
            updateExistingLink();
            history.replaceState(null, '', `${base}/author`);
            revisionSection.hidden = true;
            status.textContent = t(
                'Đã đọc gói đề. Lưu bản nháp trước khi kiểm định.',
                'Package loaded. Save a draft before validation.',
            );
        } catch (e) {
            // S5: inline error next to the import field (replaces notice-only)
            if (!live()) return;
            const message = errorMessage(e);
            setFieldError(file, fileError, message);
            status.textContent = message;
        } finally {
            file.value = '';
            importFileName = '';
            applyFileName();
            busy = false;
            if (live()) updateActions();
        }
    }

    file.addEventListener('change', () => {
        if (busy) return;
        const f = file.files[0];
        if (!f) {
            importFileName = '';
            applyFileName();
            return;
        }
        importFile(f);
    });

    const setDragging = (active) => {
        filePicker.classList.toggle('is-dragover', Boolean(active) && !busy);
    };
    filePicker.addEventListener('dragenter', (event) => {
        event.preventDefault();
        if (busy) return;
        setDragging(true);
    });
    filePicker.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (busy) return;
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
    });
    filePicker.addEventListener('dragleave', (event) => {
        if (event.relatedTarget && filePicker.contains(event.relatedTarget)) return;
        setDragging(false);
    });
    filePicker.addEventListener('drop', (event) => {
        event.preventDefault();
        setDragging(false);
        if (busy) return;
        const dropped = event.dataTransfer?.files?.[0];
        if (dropped) importFile(dropped);
    });

    const advancedSummary = el('summary', { class: 'cn-author-advanced-summary' });
    tx(
        advancedSummary,
        'Cấu hình chấm, mã khởi đầu và bộ test',
        'Judge configuration, starter code and tests',
    );
    const advancedHint = el('p', { class: 'cn-result-meta cn-author-hint' });
    tx(
        advancedHint,
        'Nhập manifest đầy đủ từ gói đề hoặc chỉnh sửa JSON. Dữ liệu ẩn chỉ dành cho tài khoản có quyền đọc bộ chấm.',
        'Import a complete problem manifest or edit its JSON. Private fixtures require judge-data permissions.',
    );
    const advancedBody = el('div', { class: 'cn-author-advanced-body' }, [
        advancedHint,
        raw,
        rawError,
    ]);
    const advanced = el('details', { class: 'cn-author-advanced' }, [
        advancedSummary,
        advancedBody,
    ]);

    const save = el('button', {
        type: 'submit',
        class: 'cn-button cn-author-save',
        text: '',
    });
    tx(save, 'Lưu bản nháp mới', 'Save new draft');
    const validate = button('', () => action('validate'));
    validate.classList.add('cn-author-validate');
    tx(validate, 'Kiểm định', 'Validate');
    const publish = button('', () => action('publish'), true);
    publish.classList.add('cn-author-publish');
    tx(publish, 'Xuất bản', 'Publish');
    const archive = button('', () => action('archive'));
    archive.classList.add('cn-author-archive');
    tx(archive, 'Lưu trữ', 'Archive');

    const actionsHint = el('p', {
        class: 'cn-result-meta cn-author-actions-hint',
        id: 'cn-author-actions-hint',
    });
    for (const btn of [save, validate, publish, archive]) {
        btn.setAttribute('aria-describedby', 'cn-author-actions-hint');
    }
    function updateActionsHint() {
        const canPublish = Boolean(clientState.session?.permissions?.publish);
        if (busy) {
            actionsHint.textContent = t('Đang xử lý, vui lòng chờ…', 'Working, please wait…');
        } else if (clientState.sessionInvalid) {
            actionsHint.textContent = t(
                'Phiên làm việc đã thay đổi. Hãy tải lại trang để tiếp tục.',
                'Your session changed. Reload the page to continue.',
            );
        } else if (!revisionId) {
            actionsHint.textContent = t(
                'Lưu bản nháp trước để kiểm định, xuất bản hoặc lưu trữ.',
                'Save a draft first to validate, publish or archive.',
            );
        } else if (!canPublish) {
            actionsHint.textContent = t(
                'Bạn có thể kiểm định; xuất bản và lưu trữ cần quyền xuất bản.',
                'You can validate; publishing and archiving require publish permission.',
            );
        } else {
            actionsHint.textContent = t(
                'Sẵn sàng kiểm định, xuất bản hoặc lưu trữ phiên bản này.',
                'Ready to validate, publish or archive this revision.',
            );
        }
    }

    function updateActions() {
        const canPublish = Boolean(clientState.session?.permissions?.publish);
        save.disabled = busy || Boolean(clientState.sessionInvalid);
        validate.disabled = busy || !revisionId;
        publish.disabled = busy || !revisionId || !canPublish;
        archive.disabled = busy || !revisionId || !canPublish;
        file.disabled = busy;
        filePicker.classList.toggle('is-disabled', busy);
        filePicker.setAttribute('aria-busy', String(busy));
        updateActionsHint();
        updateExistingLink();
    }
    updateActions();

    const formHeading = el('h1', { class: 'cn-author-title' });
    tx(formHeading, 'Biên soạn đề bài', 'Author a problem');
    const headerLead = el('p', { class: 'cn-author-lead' });
    tx(
        headerLead,
        'Nhập gói JSON hoặc soạn mới, xem trước Markdown rồi lưu bản nháp trước khi kiểm định và xuất bản.',
        'Import a JSON package or start fresh, preview Markdown, then save a draft before validating and publishing.',
    );
    const headerMeta = el('p', { class: 'cn-author-meta' });
    tx(headerMeta, 'JSON · Markdown · VI/EN', 'JSON · Markdown · VI/EN');
    const formHeader = el('header', { class: 'cn-author-header' }, [
        formHeading,
        headerLead,
        headerMeta,
    ]);
    const importSection = el('div', { class: 'cn-author-section cn-author-import-section' }, [
        filePicker,
    ]);
    const titleField = field('', title);
    tx(titleField[0], 'Tên bài', 'Title');
    const titleFieldHead = el('div', { class: 'cn-author-field-head' }, [titleField[0], titleCounter]);
    const titleSection = el('div', { class: 'cn-author-section cn-author-title-section' }, [
        titleFieldHead,
        titleField[1],
        titleError,
    ]);
    const actionBar = el('div', { class: 'cn-author-actions' }, [
        el('div', { class: 'cn-author-actions-main' }, [
            el('div', { class: 'cn-author-actions-group' }, [save, validate]),
            el('div', { class: 'cn-author-actions-group cn-author-actions-group-end' }, [
                publish,
                archive,
            ]),
        ]),
        el('div', { class: 'cn-author-actions-info' }, [actionsHint, status, bootRetry]),
    ]);
    form.append(formHeader, existingToolbar, importSection, titleSection, editorCard, advanced, actionBar);

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        clearFieldError(raw, rawError);
        clearFieldError(title, titleError);
        clearFieldError(statement, statementError);
        if (!title.value.trim()) {
            setFieldError(title, titleError, t('Tên bài không được để trống.', 'Title must not be empty.'));
            title.focus();
            return;
        }
        if (new TextEncoder().encode(title.value).length > 300) {
            setFieldError(title, titleError, t('Tên bài tối đa 300 byte.', 'Title must be at most 300 bytes.'));
            title.focus();
            return;
        }
        if (!statement.value.trim()) {
            setFieldError(
                statement,
                statementError,
                t('Mô tả tiếng Việt không được để trống.', 'Vietnamese statement must not be empty.'),
            );
            setStatementLang('vi');
            statement.focus();
            return;
        }
        if (new TextEncoder().encode(statement.value).length > 256 * 1024) {
            setFieldError(
                statement,
                statementError,
                t('Mô tả tiếng Việt tối đa 256 KiB.', 'Vietnamese statement must be at most 256 KiB.'),
            );
            setStatementLang('vi');
            statement.focus();
            return;
        }
        let manifest;
        try {
            manifest = JSON.parse(raw.value);
        } catch (err) {
            // S5: inline manifest parse error, no POST
            const message = errorMessage({ code: 'INVALID_JSON' });
            advanced.open = true;
            setFieldError(raw, rawError, message);
            status.textContent = message;
            raw.focus();
            return;
        }
        busy = true;
        updateActions();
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
            if (clientState.sessionInvalid || !live()) return;
            problemId = result.problemId || problemId;
            revisionId = result.revisionId;
            existingProblem.value = String(problemId);
            updateExistingLink();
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
            if (!live()) return;
            const code = err?.code;
            if (code === 'INVALID_TITLE') {
                setFieldError(title, titleError, errorMessage(err));
                title.focus();
            } else if (code === 'INVALID_STATEMENT' || code === 'VIETNAMESE_STATEMENT_REQUIRED') {
                setStatementLang('vi');
                setFieldError(statement, statementError, errorMessage(err));
                statement.focus();
            } else if (['INVALID_JSON', 'INVALID_MANIFEST_JSON', 'PAYLOAD_TOO_LARGE', 'UNEXPECTED_FIELD'].includes(code)) {
                advanced.open = true;
                setFieldError(raw, rawError, errorMessage(err));
                raw.focus();
            }
            notice(errorMessage(err), true);
            status.textContent = errorMessage(err);
        } finally {
            busy = false;
            if (live()) updateActions();
        }
    });

    async function action(name) {
        if (busy || !revisionId) return;
        busy = true;
        updateActions();
        try {
            await freshSession(main);
            if (!live()) return;
            const result = await api(
                `/authoring/problems/${problemId}/revisions/${revisionId}/${name}`,
                {},
            );
            if (clientState.sessionInvalid || !live()) return;
            status.textContent = `${t('Trạng thái', 'Status')}: ${codeLabel(result.status || name)}`;
            notice(t('Thao tác đã hoàn tất.', 'Operation completed.'));
            await loadRevisions(0, true);
        } catch (err) {
            if (!live()) return;
            notice(errorMessage(err), true);
            status.textContent = errorMessage(err);
        } finally {
            busy = false;
            if (live()) updateActions();
        }
    }

    async function loadExistingRevision() {
        if (!problemId || !revisionId || !live()) return;
        bootRetry.hidden = true;
        try {
            const result = await api(`/authoring/problems/${problemId}/revisions/${revisionId}`);
            if (clientState.sessionInvalid || !live()) return;
            raw.value = stringifyJson(result.manifest, 2);
            title.value = result.manifest.title;
            statement.value = result.manifest.statement.vi;
            statementEn.value = result.manifest.statement.en || '';
            updateTitleCounter();
            updatePreview();
            status.textContent = `${codeLabel(result.status)} · ${result.digest}`;
        } catch (error) {
            if (!live()) return;
            // S1: inline error + Retry, form contents preserved
            status.textContent = errorMessage(error);
            bootRetry.hidden = false;
        }
    }

    refresh = () => {
        if (!live()) return;
        for (const apply of relabels) apply();
        updateExistingLink();
        updateActionsHint();
        updateTitleCounter();
        updatePreview();
        statementSplit?.refresh?.();
        if (revisionLoading) {
            revisionStatus.textContent = t('Đang tải phiên bản…', 'Loading revisions…');
        } else {
            renderRevisionTable();
        }
    };

    if (!live()) return { dispose, refresh };
    main.replaceChildren(form, revisionSection);
    if (problemId && revisionId) await loadExistingRevision();
    if (problemId && live()) await loadRevisions();
    return { dispose, refresh };
}
