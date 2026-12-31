import { stringifyJson } from '../../core/state/state.mjs';
import { el, button, empty, notice } from '../../core/ui/dom.mjs';
import { t, createLocaleBinder, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/http/api.mjs';
import { navigateTo } from '../../core/router/navigation.mjs';
import { readDraft, writeDraft, clearDraft } from './author-draft.mjs';
import {
    authorCodeLabel as codeLabel,
    normalizeRevisionId,
    authoringRevisionPath,
} from './author-import.mjs';
import {
    createAuthorStatementEditor,
    setFieldError,
    clearFieldError,
} from './author-statement-editor.mjs';
import {
    createAuthorRevisionPanel,
    createAuthorImportPicker,
} from './author-revision-panel.mjs';

const AUTHOR_DRAFT_SAVE_MS = 400;
const DRAFT_BANNER_COPY = {
    restored: ['Đã khôi phục bản nháp chưa lưu', 'Unsaved draft restored'],
    conflict: [
        'Đã tải phiên bản máy chủ nhưng bản nháp cục bộ được giữ lại',
        'Server revision loaded, but the local draft was kept',
    ],
    storage: ['Không lưu được bản nháp cục bộ', 'Could not save the local draft'],
};

export async function renderAuthorView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    let disposed = false;
    let busy = false;
    let editGeneration = 0;
    let draftProtected = false;
    let dirty = false;
    let draftSaveTimer = 0;
    let draftListenersBound = false;
    let beforeUnloadBound = false;
    let draftBannerKind = null;
    let discarding = false;
    const relabels = [];
    const { tx, attrTx } = createLocaleBinder(relabels);
    const live = () => !disposed && routeActive();

    let editor = null;
    let problemId = Number(new URLSearchParams(location.search).get('problemId')) || null;
    let revisionId = normalizeRevisionId(new URLSearchParams(location.search).get('revisionId'));

    const draftEligible = () => {
        const session = clientState.session;
        if (!session || clientState.sessionInvalid || !session.permissions?.author) return false;
        const userId = session.user?.id;
        return userId !== null && userId !== undefined && userId !== '';
    };
    const draftTargetInfo = () => {
        if (!draftEligible()) return null;
        return { domainId: clientState.session.domainId, userId: clientState.session.user.id, problemId, revisionId };
    };
    const draftFields = () => ({
        title: editor.title.value,
        statementVi: editor.statement.value,
        statementEn: editor.statementEn.value,
        raw: editor.raw.value,
        existingProblem: existingProblem.value,
    });
    const persistDraftNow = () => {
        const target = draftTargetInfo();
        if (!target) return false;
        const ok = writeDraft(target, draftFields(), Date.now());
        if (!ok) { if (!disposed) setDraftBanner('storage'); return false; }
        if (draftBannerKind === 'storage') setDraftBanner(null);
        return true;
    };
    const flushDraft = () => {
        if (draftSaveTimer) { clearTimeout(draftSaveTimer); draftSaveTimer = 0; }
        if (dirty) persistDraftNow();
    };
    const scheduleDraftSave = () => {
        if (!draftEligible()) return;
        if (draftSaveTimer) clearTimeout(draftSaveTimer);
        draftSaveTimer = setTimeout(() => { draftSaveTimer = 0; if (dirty && !disposed) persistDraftNow(); }, AUTHOR_DRAFT_SAVE_MS);
    };
    const onBeforeUnload = (event) => {
        if (!dirty || disposed) return undefined;
        event.preventDefault();
        event.returnValue = '';
        return '';
    };
    const attachBeforeUnload = () => {
        if (beforeUnloadBound) return;
        beforeUnloadBound = true;
        window.addEventListener('beforeunload', onBeforeUnload);
    };
    const detachBeforeUnload = () => {
        if (!beforeUnloadBound) return;
        beforeUnloadBound = false;
        window.removeEventListener('beforeunload', onBeforeUnload);
    };
    const markClean = () => {
        dirty = false;
        if (draftSaveTimer) { clearTimeout(draftSaveTimer); draftSaveTimer = 0; }
        detachBeforeUnload();
    };
    const markDirty = () => {
        if (disposed) return;
        dirty = true;
        editGeneration++;
        draftProtected = true;
        attachBeforeUnload();
        scheduleDraftSave();
    };
    const onDraftPagehide = () => flushDraft();
    const onDraftVisibility = () => { if (document.hidden) flushDraft(); };
    const bindDraftLifecycle = () => {
        if (draftListenersBound) return;
        draftListenersBound = true;
        window.addEventListener('pagehide', onDraftPagehide);
        document.addEventListener('visibilitychange', onDraftVisibility);
    };
    const dispose = () => {
        if (disposed) return;
        if (draftListenersBound && dirty) flushDraft();
        else if (draftSaveTimer) { clearTimeout(draftSaveTimer); draftSaveTimer = 0; }
        detachBeforeUnload();
        if (draftListenersBound) {
            draftListenersBound = false;
            window.removeEventListener('pagehide', onDraftPagehide);
            document.removeEventListener('visibilitychange', onDraftVisibility);
        }
        disposed = true;
        editor?.dispose();
        editor = null;
    };

    let refresh = () => { if (live()) for (const apply of relabels) apply(); };
    if (!clientState.session?.permissions?.author) {
        const permissionEmpty = empty('', '');
        const [emptyTitle, emptyDescription] = permissionEmpty.children;
        tx(emptyTitle, 'Cần quyền biên soạn đề', 'Author permission required');
        tx(emptyDescription, 'Tài khoản của bạn chưa có quyền tạo đề trong domain này.', 'Your account cannot create problems in this domain.');
        main.replaceChildren(permissionEmpty);
        return { dispose, refresh };
    }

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
    const existingLink = el('a', { class: 'cn-button', target: '_blank', rel: 'noopener', text: '' });
    tx(existingLink, 'Mở bài trong tab mới', 'Open problem in new tab');
    const existingProblemId = () => {
        const value = existingProblem.value.trim();
        const id = Number(value);
        return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(id) ? id : null;
    };
    const loadExistingProblem = () => {
        const id = existingProblemId();
        if (id === null || busy) { existingProblem.focus(); return; }
        navigateTo(`${base}/author?problemId=${id}`);
    };
    const loadExisting = button('', loadExistingProblem);
    tx(loadExisting, 'Xem phiên bản', 'View revisions');
    const updateExistingLink = () => {
        const id = existingProblemId();
        existingLink.setAttribute('aria-disabled', String(id === null));
        if (id !== null) existingLink.href = `${base}/author?problemId=${id}`;
        else existingLink.removeAttribute('href');
        loadExisting.disabled = id === null || busy;
    };
    existingProblem.addEventListener('input', () => { updateExistingLink(); markDirty(); });
    existingProblem.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (!loadExisting.disabled) loadExistingProblem();
    });
    updateExistingLink();

    const existingTitle = el('h2', { class: 'cn-author-toolbar-title', id: 'cn-author-toolbar-title' });
    tx(existingTitle, 'Mở đề đã có', 'Open an existing problem');
    const existingLabel = el('label', { class: 'cn-author-toolbar-label', htmlFor: 'cn-author-existing-problem' });
    tx(existingLabel, 'Mã bài đã có', 'Existing problem ID');
    const existingToolbar = el('section', { class: 'cn-author-toolbar', 'aria-labelledby': 'cn-author-toolbar-title' }, [
        existingTitle,
        el('div', { class: 'cn-author-toolbar-controls' }, [
            el('div', { class: 'cn-field cn-author-toolbar-field' }, [existingLabel, existingProblem]),
            el('div', { class: 'cn-author-toolbar-buttons' }, [loadExisting, existingLink]),
        ]),
    ]);

    editor = createAuthorStatementEditor({ tx, attrTx, live, isDisposed: () => disposed, onMarkDirty: markDirty });
    const status = el('p', { class: 'cn-result-meta cn-author-status', role: 'status', 'aria-live': 'polite' });
    const bootRetry = button('', () => loadExistingRevision());
    tx(bootRetry, 'Thử lại', 'Retry');
    bootRetry.hidden = true;

    const draftMessage = el('span', { class: 'cn-author-draft-message' });
    const discardDraftButton = el('button', { type: 'button', class: 'cn-button cn-author-draft-discard', text: '' });
    tx(discardDraftButton, 'Xóa bản nháp', 'Discard draft');
    discardDraftButton.addEventListener('click', () => discardDraft());
    const reloadDraftButton = el('button', { type: 'button', class: 'cn-button cn-author-draft-reload', text: '' });
    tx(reloadDraftButton, 'Tải lại bản máy chủ', 'Reload server revision');
    reloadDraftButton.hidden = true;
    reloadDraftButton.addEventListener('click', () => discardDraft());
    const draftStatusBanner = el('div', { class: 'cn-author-draft-status', role: 'status', 'aria-live': 'polite', hidden: true }, [
        draftMessage,
        el('div', { class: 'cn-author-draft-actions' }, [reloadDraftButton, discardDraftButton]),
    ]);
    const applyDraftBannerCopy = () => {
        if (!draftBannerKind) { draftMessage.textContent = ''; return; }
        const copy = DRAFT_BANNER_COPY[draftBannerKind];
        draftMessage.textContent = copy ? t(copy[0], copy[1]) : '';
    };
    const updateDraftControls = () => {
        discardDraftButton.disabled = busy || discarding;
        reloadDraftButton.disabled = busy || discarding;
    };
    function setDraftBanner(kind) {
        draftBannerKind = kind || null;
        draftStatusBanner.hidden = !draftBannerKind;
        draftStatusBanner.classList.toggle('is-conflict', draftBannerKind === 'conflict');
        draftStatusBanner.classList.toggle('is-error', draftBannerKind === 'storage');
        reloadDraftButton.hidden = draftBannerKind !== 'conflict';
        applyDraftBannerCopy();
        updateDraftControls();
    }
    relabels.push(applyDraftBannerCopy);

    const revisionPanel = createAuthorRevisionPanel({ main, getProblemId: () => problemId, live, tx, attrTx });
    const clearEditorErrors = () => {
        clearFieldError(editor.raw, editor.rawError);
        clearFieldError(editor.title, editor.titleError);
        clearFieldError(editor.statement, editor.statementError);
    };

    const save = el('button', { type: 'submit', class: 'cn-button primary cn-author-save', text: '' });
    tx(save, 'Lưu bản nháp mới', 'Save new draft');
    const validate = button('', () => action('validate'));
    validate.classList.add('cn-author-validate');
    tx(validate, 'Kiểm định', 'Validate');
    const publish = button('', () => action('publish'), false);
    publish.classList.add('cn-author-publish');
    tx(publish, 'Xuất bản', 'Publish');
    const archive = button('', () => action('archive'));
    archive.classList.add('cn-author-archive');
    tx(archive, 'Lưu trữ', 'Archive');
    const actionsHint = el('p', { class: 'cn-result-meta cn-author-actions-hint', id: 'cn-author-actions-hint' });
    for (const btn of [save, validate, publish, archive]) btn.setAttribute('aria-describedby', 'cn-author-actions-hint');

    const updateActionsHint = () => {
        const canPublish = Boolean(clientState.session?.permissions?.publish);
        actionsHint.textContent = busy
            ? t('Đang xử lý, vui lòng chờ…', 'Working, please wait…')
            : clientState.sessionInvalid
              ? t('Phiên làm việc đã thay đổi. Hãy tải lại trang để tiếp tục.', 'Your session changed. Reload the page to continue.')
              : !revisionId
                ? t('Lưu bản nháp trước để kiểm định, xuất bản hoặc lưu trữ.', 'Save a draft first to validate, publish or archive.')
                : !canPublish
                  ? t('Bạn có thể kiểm định; xuất bản và lưu trữ cần quyền xuất bản.', 'You can validate; publishing and archiving require publish permission.')
                  : t('Sẵn sàng kiểm định, xuất bản hoặc lưu trữ phiên bản này.', 'Ready to validate, publish or archive this revision.');
    };

    let importPicker = null;
    const updateActions = () => {
        const canPublish = Boolean(clientState.session?.permissions?.publish);
        const publishReady = Boolean(revisionId) && canPublish;
        save.disabled = busy || Boolean(clientState.sessionInvalid);
        validate.disabled = busy || !revisionId;
        publish.disabled = busy || !publishReady;
        archive.disabled = busy || !publishReady;
        save.classList.toggle('primary', !publishReady);
        publish.classList.toggle('primary', publishReady);
        importPicker?.setBusyState(busy);
        updateActionsHint();
        updateExistingLink();
        updateDraftControls();
    };

    importPicker = createAuthorImportPicker({
        tx,
        attrTx,
        relabels,
        live,
        isBusy: () => busy,
        setBusy: (next) => { busy = next; },
        clearEditorErrors,
        onManifestLoaded: (m, pretty) => {
            const previousTarget = draftTargetInfo();
            editor.raw.value = pretty;
            editor.title.value = m.title || '';
            editor.statement.value = m.statement?.vi || '';
            editor.statementEn.value = m.statement?.en || '';
            editor.updateTitleCounter();
            editor.updatePreview();
            problemId = null;
            revisionId = null;
            existingProblem.value = '';
            updateExistingLink();
            history.replaceState(null, '', `${base}/author`);
            revisionPanel.revisionSection.hidden = true;
            if (previousTarget) clearDraft(previousTarget);
            editGeneration++;
            draftProtected = false;
            markClean();
            setDraftBanner(null);
            status.textContent = t('Đã đọc gói đề. Lưu bản nháp trước khi kiểm định.', 'Package loaded. Save a draft before validation.');
        },
        onStatus: (msg) => { status.textContent = msg; },
        updateActions,
    });
    updateActions();

    const formHeading = el('h1', { class: 'cn-author-title' });
    tx(formHeading, 'Biên soạn đề bài', 'Author a problem');
    const headerLead = el('p', { class: 'cn-author-lead' });
    tx(headerLead, 'Nhập gói JSON hoặc soạn mới, xem trước Markdown rồi lưu bản nháp trước khi kiểm định và xuất bản.', 'Import a JSON package or start fresh, preview Markdown, then save a draft before validating and publishing.');

    const form = el('form', { class: 'cn-form cn-author-page', novalidate: true }, [
        el('header', { class: 'cn-author-header' }, [formHeading, headerLead]),
        draftStatusBanner,
        existingToolbar,
        revisionPanel.revisionSection,
        el('div', { class: 'cn-author-section cn-author-import-section' }, [importPicker.filePicker]),
        editor.titleSection,
        editor.editorCard,
        editor.advanced,
        el('div', { class: 'cn-author-actions' }, [
            el('div', { class: 'cn-author-actions-main' }, [
                el('div', { class: 'cn-author-actions-group' }, [save, validate]),
                el('div', { class: 'cn-author-actions-group cn-author-actions-group-end' }, [publish, archive]),
            ]),
            el('div', { class: 'cn-author-actions-info' }, [actionsHint, status, bootRetry]),
        ]),
    ]);

    form.addEventListener('input', (event) => {
        const target = event.target;
        if (target === editor.title || target === editor.statement || target === editor.statementEn || target === editor.raw || target === existingProblem) return;
        markDirty();
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        clearEditorErrors();
        if (!editor.title.value.trim()) { setFieldError(editor.title, editor.titleError, t('Tên bài không được để trống.', 'Title must not be empty.')); editor.title.focus(); return; }
        if (new TextEncoder().encode(editor.title.value).length > 300) { setFieldError(editor.title, editor.titleError, t('Tên bài tối đa 300 byte.', 'Title must be at most 300 bytes.')); editor.title.focus(); return; }
        if (!editor.statement.value.trim()) { setFieldError(editor.statement, editor.statementError, t('Mô tả tiếng Việt không được để trống.', 'Vietnamese statement must not be empty.')); editor.setStatementLang('vi'); editor.statement.focus(); return; }
        if (new TextEncoder().encode(editor.statement.value).length > 256 * 1024) { setFieldError(editor.statement, editor.statementError, t('Mô tả tiếng Việt tối đa 256 KiB.', 'Vietnamese statement must be at most 256 KiB.')); editor.setStatementLang('vi'); editor.statement.focus(); return; }
        let manifest;
        try {
            manifest = JSON.parse(editor.raw.value);
            if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('Manifest must be a JSON object');
        } catch {
            const message = errorMessage({ code: 'INVALID_JSON' });
            editor.advanced.open = true;
            setFieldError(editor.raw, editor.rawError, message);
            status.textContent = message;
            editor.raw.focus();
            return;
        }
        const saveGeneration = editGeneration;
        const draftTargetBeforeSave = draftTargetInfo();
        const rawAtSave = editor.raw.value;
        const existingProblemAtSave = existingProblem.value;
        busy = true;
        updateActions();
        try {
            await freshSession(main);
            manifest.title = editor.title.value;
            manifest.statement = { ...manifest.statement, vi: editor.statement.value };
            if (editor.statementEn.value.trim()) manifest.statement.en = editor.statementEn.value;
            else delete manifest.statement.en;
            const result = await api(problemId ? `/authoring/problems/${problemId}/revisions` : '/authoring/problems', { manifest });
            if (clientState.sessionInvalid || !live()) return;
            const cleanAfterSave = editGeneration === saveGeneration;
            problemId = result.problemId || problemId;
            revisionId = normalizeRevisionId(result.revisionId);
            if (!revisionId) throw Object.assign(new Error('Invalid revision id'), { code: 'INVALID_REVISION_ID' });
            if (cleanAfterSave || existingProblem.value === existingProblemAtSave) existingProblem.value = String(problemId);
            updateExistingLink();
            if (cleanAfterSave || editor.raw.value === rawAtSave) editor.raw.value = stringifyJson(manifest, 2);
            if (cleanAfterSave) {
                if (draftTargetBeforeSave) clearDraft(draftTargetBeforeSave);
                markClean();
                draftProtected = false;
                setDraftBanner(null);
            } else {
                persistDraftNow();
                scheduleDraftSave();
            }
            status.textContent = `${t('Đã lưu bản nháp', 'Draft saved')}: #${problemId} · ${revisionId}`;
            history.replaceState(null, '', `${base}/author?problemId=${encodeURIComponent(String(problemId))}&revisionId=${encodeURIComponent(revisionId)}`);
            updateActions();
            notice('');
            revisionPanel.revisionSection.hidden = false;
            await revisionPanel.loadRevisions(0, true);
        } catch (err) {
            if (!live()) return;
            const code = err?.code;
            if (code === 'INVALID_TITLE') { setFieldError(editor.title, editor.titleError, errorMessage(err)); editor.title.focus(); }
            else if (code === 'INVALID_STATEMENT' || code === 'VIETNAMESE_STATEMENT_REQUIRED') { editor.setStatementLang('vi'); setFieldError(editor.statement, editor.statementError, errorMessage(err)); editor.statement.focus(); }
            else if (['INVALID_JSON', 'INVALID_MANIFEST_JSON', 'PAYLOAD_TOO_LARGE', 'UNEXPECTED_FIELD'].includes(code)) { editor.advanced.open = true; setFieldError(editor.raw, editor.rawError, errorMessage(err)); editor.raw.focus(); }
            notice(errorMessage(err), true);
            status.textContent = errorMessage(err);
        } finally {
            busy = false;
            if (live()) updateActions();
        }
    });

    async function action(name) {
        if (busy || !revisionId) return;
        const targetPath = authoringRevisionPath(problemId, revisionId, name);
        if (!targetPath) return;
        busy = true;
        updateActions();
        try {
            await freshSession(main);
            if (!live()) return;
            const result = await api(targetPath, {});
            if (clientState.sessionInvalid || !live()) return;
            status.textContent = `${t('Trạng thái', 'Status')}: ${codeLabel(result.status || name)}`;
            notice(t('Thao tác đã hoàn tất.', 'Operation completed.'));
            await revisionPanel.loadRevisions(0, true);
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
        const targetPath = authoringRevisionPath(problemId, revisionId);
        if (!targetPath || !live()) return false;
        bootRetry.hidden = true;
        const generationAtStart = editGeneration;
        const protectedAtStart = draftProtected;
        try {
            const result = await api(targetPath);
            if (clientState.sessionInvalid || !live()) return false;
            if (protectedAtStart || draftProtected || editGeneration !== generationAtStart) {
                if (dirty) flushDraft();
                setDraftBanner('conflict');
                return false;
            }
            editor.raw.value = stringifyJson(result.manifest, 2);
            editor.title.value = result.manifest.title;
            editor.statement.value = result.manifest.statement.vi;
            editor.statementEn.value = result.manifest.statement.en || '';
            markClean();
            draftProtected = false;
            editor.updateTitleCounter();
            editor.updatePreview();
            updateExistingLink();
            status.textContent = `${codeLabel(result.status)} · ${result.digest}`;
            return true;
        } catch (error) {
            if (!live()) return false;
            status.textContent = errorMessage(error);
            bootRetry.hidden = false;
            return false;
        }
    }

    async function discardDraft() {
        if (busy || discarding || !live()) return;
        discarding = true;
        updateDraftControls();
        try {
            const target = draftTargetInfo();
            if (target) clearDraft(target);
            editGeneration++;
            draftProtected = false;
            markClean();
            setDraftBanner(null);
            editor.title.value = '';
            editor.statement.value = '';
            editor.statementEn.value = '';
            editor.raw.value = '{}';
            existingProblem.value = problemId ? String(problemId) : '';
            clearEditorErrors();
            editor.updateTitleCounter();
            updateExistingLink();
            editor.setStatementLang('vi');
            updateActions();
            if (problemId && revisionId) {
                status.textContent = t('Đang tải lại phiên bản máy chủ…', 'Reloading server revision…');
                const ok = await loadExistingRevision();
                if (live() && ok) status.textContent = t('Đã xóa bản nháp cục bộ', 'Local draft discarded');
            } else status.textContent = t('Đã xóa bản nháp cục bộ', 'Local draft discarded');
        } finally {
            discarding = false;
            if (live()) updateDraftControls();
        }
    }

    function restoreDraftOnMount() {
        const target = draftTargetInfo();
        if (!target) return false;
        const draft = readDraft(target);
        if (!draft) return false;
        editor.title.value = draft.title;
        editor.statement.value = draft.statementVi;
        editor.statementEn.value = draft.statementEn;
        editor.raw.value = draft.raw;
        existingProblem.value = draft.existingProblem;
        clearEditorErrors();
        editor.updateTitleCounter();
        if (!editor.statement.value.trim() && editor.statementEn.value.trim()) editor.setStatementLang('en');
        else editor.setStatementLang(editor.getStatementLang());
        editor.updatePreview();
        updateExistingLink();
        editGeneration++;
        draftProtected = true;
        markClean();
        setDraftBanner('restored');
        updateActions();
        return true;
    }

    refresh = () => {
        if (!live()) return;
        for (const apply of relabels) apply();
        updateExistingLink();
        updateActionsHint();
        updateDraftControls();
        editor.refresh();
        revisionPanel.refresh();
    };

    if (!live()) return { dispose, refresh };
    main.replaceChildren(form);
    restoreDraftOnMount();
    bindDraftLifecycle();
    if (problemId && revisionId) await loadExistingRevision();
    if (problemId && live()) await revisionPanel.loadRevisions();
    return { dispose, refresh };
}
