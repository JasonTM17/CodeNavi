/**
 * Authoring revision history table (cursor pagination + retry) and
 * JSON problem-package dropzone importer. Split from ./author-view.mjs (P10 / OVL-07).
 */
import { stringifyJson } from '../../core/state/state.mjs';
import { el, button, field, showTable, formatDateTime, skeleton } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/http/api.mjs';
import {
    authorCodeLabel as codeLabel,
    normalizeRevisionId,
    validateImportFile,
    parseImportManifest,
} from './author-import.mjs';
import { setFieldError, clearFieldError } from './author-statement-editor.mjs';

export function createAuthorRevisionPanel({ main, getProblemId, live, tx, attrTx }) {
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
        const rows = items.map((revision) => {
            const validRevisionId = normalizeRevisionId(revision.revisionId);
            return el('tr', {}, [
                el('td', { class: 'cn-revision-id', text: revision.revisionId }),
                el('td', { text: codeLabel(revision.status) }),
                el('td', { text: formatDateTime(revision.createdAt) }),
                el('td', {}, [
                    validRevisionId
                        ? el('a', {
                              class: 'cn-button',
                              target: '_blank',
                              rel: 'noopener',
                              href: `${base}/author?problemId=${encodeURIComponent(String(requestedProblem))}&revisionId=${encodeURIComponent(validRevisionId)}`,
                              text: t('Mở trong tab mới', 'Open in new tab'),
                          })
                        : el('span', { class: 'cn-result-meta', text: '—' }),
                ]),
            ]);
        });
        revisionRows.replaceChildren(
            rows.length
                ? showTable(
                      [t('Phiên bản', 'Revision'), t('Trạng thái', 'Status'), t('Tạo lúc UTC+7', 'Created UTC+7'), ''],
                      rows,
                  )
                : el('p', { text: t('Bài này chưa có phiên bản.', 'This problem has no revisions.') }),
        );
        revisionStatus.textContent = t(
            `Trang ${page + 1} · ${rows.length} phiên bản`,
            `Page ${page + 1} · ${rows.length} revisions`,
        );
    }

    function revisionControls() {
        const problemId = getProblemId();
        previousRevisions.disabled = revisionLoading || revisionPage <= 0;
        nextRevisions.disabled = revisionLoading || !revisionNext;
        refreshRevisions.disabled = revisionLoading || !problemId;
        retryRevisions.disabled = revisionLoading;
        revisionSection.setAttribute('aria-busy', String(revisionLoading));
    }

    async function loadRevisions(page = 0, reset = false) {
        const problemId = getProblemId();
        if (!problemId || revisionLoading || page < 0 || clientState.sessionInvalid || !live()) return;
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
            const result = await api(`/authoring/problems/${problemId}/revisions?${query}`);
            if (clientState.sessionInvalid || !live() || getProblemId() !== problemId) return;
            if (reset) revisionCursors = [null];
            revisionCursors[page] = cursor;
            revisionCursors.length = page + 1;
            revisionPage = page;
            revisionNext = result.hasMore ? result.nextCursor : null;
            lastRevisionView = { problem: problemId, page, items: result.items };
            renderRevisionTable();
        } catch (error) {
            if (!clientState.sessionInvalid && live()) {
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
    tx(revisionHint, 'Mở phiên bản trong tab mới để giữ nguyên nội dung đang biên soạn.', 'Open a revision in a new tab to preserve your current edits.');
    revisionSection.append(
        el('div', { class: 'cn-author-revisions-head' }, [revisionHeading, revisionHint]),
        revisionRows,
        el('div', { class: 'cn-pagination' }, [
            revisionStatus,
            el('div', { class: 'cn-pagination-controls' }, [previousRevisions, nextRevisions, refreshRevisions, retryRevisions]),
        ]),
    );
    revisionSection.hidden = !getProblemId();
    revisionControls();

    return {
        revisionSection,
        loadRevisions,
        refresh: () => {
            if (revisionLoading) revisionStatus.textContent = t('Đang tải phiên bản…', 'Loading revisions…');
            else renderRevisionTable();
        },
    };
}

export function createAuthorImportPicker({
    tx,
    attrTx,
    relabels,
    live,
    isBusy,
    setBusy,
    clearEditorErrors,
    onManifestLoaded,
    onStatus,
    updateActions,
}) {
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
    const fileError = el('p', { class: 'cn-field-error', id: 'cn-author-import-error', role: 'alert', hidden: true });
    const fileName = el('span', { class: 'cn-file-name' });
    const fileHint = el('span', { class: 'cn-file-hint' });
    tx(fileHint, 'Kéo thả hoặc bấm để chọn · tệp .json, tối đa 4 MiB', 'Drag and drop or click to choose · .json file, up to 4 MiB');
    const fileButton = el('span', { class: 'cn-file-button', 'aria-hidden': 'true' });
    tx(fileButton, 'Chọn tệp JSON', 'Choose JSON file');
    const fileZone = el('label', { class: 'cn-file-zone', htmlFor: file.id }, [
        el('span', { class: 'cn-file-icon', 'aria-hidden': 'true', text: '{ }' }),
        el('span', { class: 'cn-file-info' }, [fileName, fileHint]),
        fileButton,
    ]);
    const filePicker = el('div', { class: 'cn-file-picker' }, [importField[0], fileZone, file, fileError]);

    let importFileName = '';
    const applyFileName = () => {
        const hasFile = Boolean(importFileName);
        fileName.textContent = hasFile ? importFileName : t('Chưa chọn tệp', 'No file chosen');
        fileName.classList.toggle('has-file', hasFile);
        filePicker.classList.toggle('has-file', hasFile);
    };
    applyFileName();
    relabels.push(applyFileName);

    async function importFile(f) {
        if (isBusy() || !f) return;
        const fileCheck = validateImportFile(f);
        if (!fileCheck.ok) {
            const message = fileCheck.code === 'TOO_LARGE'
                ? t('Tệp vượt quá giới hạn 4 MiB.', 'File exceeds the 4 MiB limit.')
                : t('Chỉ chấp nhận tệp JSON (.json).', 'Only JSON (.json) files are accepted.');
            file.value = '';
            importFileName = '';
            applyFileName();
            setFieldError(file, fileError, message);
            onStatus(message);
            return;
        }
        clearFieldError(file, fileError);
        clearEditorErrors();
        importFileName = f.name || '';
        applyFileName();
        setBusy(true);
        updateActions();
        try {
            const parsed = parseImportManifest(await f.text());
            if (!parsed.ok) throw Object.assign(new Error(), { code: parsed.code });
            if (!live()) return;
            onManifestLoaded(parsed.manifest, stringifyJson(parsed.manifest, 2));
        } catch (e) {
            if (!live()) return;
            const message = errorMessage(e);
            setFieldError(file, fileError, message);
            onStatus(message);
        } finally {
            file.value = '';
            importFileName = '';
            applyFileName();
            setBusy(false);
            if (live()) updateActions();
        }
    }

    file.addEventListener('change', () => {
        if (isBusy()) return;
        const f = file.files[0];
        if (!f) { importFileName = ''; applyFileName(); return; }
        importFile(f);
    });
    const setDragging = (active) => filePicker.classList.toggle('is-dragover', Boolean(active) && !isBusy());
    filePicker.addEventListener('dragenter', (event) => { event.preventDefault(); if (!isBusy()) setDragging(true); });
    filePicker.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (isBusy()) return;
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
        if (isBusy()) return;
        const dropped = event.dataTransfer?.files?.[0];
        if (dropped) importFile(dropped);
    });

    return {
        file,
        filePicker,
        setBusyState(busy) {
            file.disabled = busy;
            filePicker.classList.toggle('is-disabled', busy);
            filePicker.setAttribute('aria-busy', String(busy));
        },
    };
}
