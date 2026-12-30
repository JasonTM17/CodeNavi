/**
 * Authoring statement editor: title/counter, VI/EN tabbed Markdown editor,
 * live safe-Markdown preview, persisted split pane, and manifest JSON section.
 * Split from ./author-view.mjs (P10 / OVL-07).
 */
import { el, field, markdown } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { createSplitPane } from '../../components/split-pane.mjs';

export function setFieldError(input, error, message) {
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', error.id);
    error.textContent = message;
    error.hidden = false;
}

export function clearFieldError(input, error) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
    error.textContent = '';
    error.hidden = true;
}

export function createAuthorStatementEditor({ tx, attrTx, live, isDisposed, onMarkDirty }) {
    let previewTimer = 0;
    let statementLang = 'vi';
    let statementSplit = null;
    let stackCleanup = () => {};

    const title = el('input', { class: 'cn-input', required: true, maxLength: 300 });
    const statement = el('textarea', { class: 'cn-input', required: true });
    const statementEn = el('textarea', { class: 'cn-input', spellcheck: false });
    const titleError = el('p', { class: 'cn-field-error', id: 'cn-author-title-error', role: 'alert', hidden: true });
    const statementError = el('p', { class: 'cn-field-error', id: 'cn-author-statement-error', role: 'alert', hidden: true });
    const titleCounter = el('span', { class: 'cn-author-counter', id: 'cn-author-title-counter' });

    function updateTitleCounter() {
        const bytes = new TextEncoder().encode(title.value).length;
        titleCounter.textContent = t(`${bytes}/300 byte`, `${bytes}/300 bytes`);
        titleCounter.classList.toggle('is-over', bytes > 300);
    }

    title.addEventListener('input', () => {
        clearFieldError(title, titleError);
        updateTitleCounter();
        onMarkDirty();
    });
    statement.addEventListener('input', () => {
        clearFieldError(statement, statementError);
        onMarkDirty();
        schedulePreview();
    });
    statementEn.addEventListener('input', () => {
        schedulePreview();
        onMarkDirty();
    });
    updateTitleCounter();

    const statementViField = field('', statement);
    tx(statementViField[0], 'Mô tả tiếng Việt', 'Vietnamese statement');
    const statementViWrap = el('div', {
        class: 'cn-field-wrap',
        role: 'tabpanel',
        id: 'cn-author-panel-vi',
        'aria-labelledby': 'cn-author-tab-vi',
    }, [...statementViField, statementError]);

    const statementEnField = field('', statementEn);
    tx(statementEnField[0], 'Mô tả tiếng Anh', 'English statement');
    const statementEnWrap = el('div', {
        class: 'cn-field-wrap',
        role: 'tabpanel',
        id: 'cn-author-panel-en',
        'aria-labelledby': 'cn-author-tab-en',
        hidden: true,
    }, statementEnField);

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

    const editorPane = el('div', { class: 'cn-author-editor-pane' }, [statementViWrap, statementEnWrap]);
    const previewLabel = el('p', { class: 'cn-result-meta cn-author-preview-label' });
    tx(previewLabel, 'Xem trước trực tiếp (Markdown an toàn)', 'Live preview (safe Markdown)');
    const editorBar = el('div', { class: 'cn-author-editor-bar' }, [statementTabs, previewLabel]);
    const previewPane = el('div', { class: 'cn-author-preview-pane' }, [previewHost]);
    const statementSplitHost = el('div', { class: 'cn-author-split' }, [editorPane, previewPane]);

    statementSplit = createSplitPane({
        container: statementSplitHost,
        first: editorPane,
        second: previewPane,
        defaultRatio: 0.5,
        minFirst: 240,
        minSecond: 240,
        storageKey: 'codenavi.authorStatementSplit',
    });

    let stackRaf = 0;
    const stackQuery = window.matchMedia('(max-width: 800px)');
    const narrowQuery = window.matchMedia('(max-width: 740px)');
    const applyAuthorStack = () => {
        if (isDisposed()) return;
        const stacked = stackQuery.matches;
        statementSplitHost.classList.toggle('is-stacked', stacked);
        if (stacked) statementSplitHost.style.gridTemplateColumns = '';
        if (statementSplit?.separator) statementSplit.separator.hidden = stacked || narrowQuery.matches;
    };
    const scheduleAuthorStack = () => {
        if (isDisposed() || stackRaf) return;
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
    const rawError = el('p', { class: 'cn-field-error', id: 'cn-author-manifest-error', role: 'alert', hidden: true });
    raw.addEventListener('input', () => {
        clearFieldError(raw, rawError);
        onMarkDirty();
    });

    const advancedSummary = el('summary', { class: 'cn-author-advanced-summary' });
    tx(advancedSummary, 'Cấu hình chấm, mã khởi đầu và bộ test', 'Judge configuration, starter code and tests');
    const advancedHint = el('p', { class: 'cn-result-meta cn-author-hint' });
    tx(
        advancedHint,
        'Nhập manifest đầy đủ từ gói đề hoặc chỉnh sửa JSON. Dữ liệu ẩn chỉ dành cho tài khoản có quyền đọc bộ chấm.',
        'Import a complete problem manifest or edit its JSON. Private fixtures require judge-data permissions.',
    );
    const advanced = el('details', { class: 'cn-author-advanced' }, [
        advancedSummary,
        el('div', { class: 'cn-author-advanced-body' }, [advancedHint, raw, rawError]),
    ]);

    const titleField = field('', title);
    tx(titleField[0], 'Tên bài', 'Title');
    const titleSection = el('div', { class: 'cn-author-section cn-author-title-section' }, [
        el('div', { class: 'cn-author-field-head' }, [titleField[0], titleCounter]),
        titleField[1],
        titleError,
    ]);

    return {
        title,
        statement,
        statementEn,
        raw,
        titleError,
        statementError,
        rawError,
        titleSection,
        editorCard,
        advanced,
        getStatementLang: () => statementLang,
        setStatementLang,
        updateTitleCounter,
        updatePreview,
        refresh: () => {
            updateTitleCounter();
            updatePreview();
            statementSplit?.refresh?.();
        },
        dispose: () => {
            clearTimeout(previewTimer);
            stackCleanup();
            statementSplit?.dispose();
            statementSplit = null;
        },
    };
}
