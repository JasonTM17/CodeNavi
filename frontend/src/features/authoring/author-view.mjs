import { stringifyJson } from '../../core/state.mjs';
import { el, button, empty, showTable, notice } from '../../core/dom.mjs';
import { t, getLocale, errorMessage } from '../../core/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/api.mjs';

export async function renderAuthorView(main) {
    document.querySelector('[data-nav=author]')?.setAttribute('aria-current', 'page');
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
        return;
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

    const form = el('form', { class: 'cn-form' });
    const title = el('input', { class: 'cn-input', required: true, maxLength: 300 });
    const statement = el('textarea', { class: 'cn-input', required: true });
    const raw = el('textarea', {
        class: 'cn-input cn-pre',
        spellcheck: false,
        value: '{}',
        'aria-label': 'Judge manifest JSON',
    });
    const status = el('p', { class: 'cn-result-meta' });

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

    const previousRevisions = button(t('← Trang trước', '← Previous'), () =>
        loadRevisions(revisionPage - 1),
    );
    const nextRevisions = button(t('Trang sau →', 'Next →'), () => loadRevisions(revisionPage + 1));
    const refreshRevisions = button(t('Làm mới phiên bản', 'Refresh revisions'), () =>
        loadRevisions(0, true),
    );

    function revisionControls() {
        previousRevisions.disabled = revisionLoading || revisionPage <= 0;
        nextRevisions.disabled = revisionLoading || !revisionNext;
        refreshRevisions.disabled = revisionLoading || !problemId;
        revisionSection.setAttribute('aria-busy', String(revisionLoading));
    }

    async function loadRevisions(page = 0, reset = false) {
        if (!problemId || revisionLoading || page < 0 || clientState.sessionInvalid) return;
        const requestedProblem = problemId;
        const cursor = reset ? null : page > revisionPage ? revisionNext : revisionCursors[page];
        if (page > 0 && !cursor) return;
        revisionLoading = true;
        revisionStatus.textContent = t('Đang tải phiên bản…', 'Loading revisions…');
        revisionControls();
        try {
            await freshSession(main);
            const query = new URLSearchParams({ pageSize: '20' });
            if (cursor) query.set('cursor', cursor);
            const result = await api(`/authoring/problems/${requestedProblem}/revisions?${query}`);
            if (clientState.sessionInvalid || problemId !== requestedProblem) return;
            if (reset) revisionCursors = [null];
            revisionCursors[page] = cursor;
            revisionCursors.length = page + 1;
            revisionPage = page;
            revisionNext = result.hasMore ? result.nextCursor : null;
            const locale = getLocale();
            const rows = result.items.map((revision) =>
                el('tr', {}, [
                    el('td', { class: 'cn-revision-id', text: revision.revisionId }),
                    el('td', { text: revision.status }),
                    el('td', {
                        text: new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
                            dateStyle: 'short',
                            timeStyle: 'short',
                            timeZone: 'Asia/Ho_Chi_Minh',
                        }).format(new Date(revision.createdAt)),
                    }),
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
            if (!clientState.sessionInvalid) {
                revisionStatus.textContent = errorMessage(error);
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
            ]),
        ]),
    );
    revisionSection.hidden = !problemId;
    revisionControls();

    function field(text, input) {
        const id = `cn-field-${crypto.randomUUID()}`;
        input.id = id;
        return [el('label', { htmlFor: id, text }), input];
    }

    const file = el('input', {
        type: 'file',
        accept: '.json,application/json',
        'aria-label': t('Nhập gói đề JSON', 'Import problem JSON'),
    });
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
            status.textContent = t(
                'Đã đọc gói đề. Lưu bản nháp trước khi kiểm định.',
                'Package loaded. Save a draft before validation.',
            );
        } catch (e) {
            notice(errorMessage(e), true);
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
        el('p', { class: 'cn-eyebrow', text: 'AUTHOR WORKSPACE' }),
        el('h1', { text: t('Biên soạn đề bài', 'Author a problem') }),
        el('p', {
            class: 'cn-lead',
            text: t(
                'Tạo bản nháp, kiểm chứng lời giải chuẩn và bộ test, rồi xuất bản một phiên bản bất biến.',
                'Create a draft, verify references and tests, then publish an immutable revision.',
            ),
        }),
        el('div', { class: 'cn-form-actions' }, [existingProblem, existingLink]),
        ...field(t('Nhập gói đề', 'Import a problem package'), file),
        ...field(t('Tên bài', 'Title'), title),
        ...field(t('Mô tả tiếng Việt', 'Vietnamese statement'), statement),
        advanced,
        el('div', { class: 'cn-form-actions' }, [save, validate, publish, archive]),
        status,
    );

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        save.disabled = true;
        try {
            await freshSession(main);
            const manifest = JSON.parse(raw.value);
            manifest.title = title.value;
            manifest.statement = { ...manifest.statement, vi: statement.value };
            const result = await api(
                problemId ? `/authoring/problems/${problemId}/revisions` : '/authoring/problems',
                { manifest },
            );
            if (clientState.sessionInvalid) return;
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
            if (clientState.sessionInvalid) return;
            status.textContent = `${t('Trạng thái', 'Status')}: ${result.status || name}`;
            notice(t('Thao tác đã hoàn tất.', 'Operation completed.'));
            await loadRevisions(0, true);
        } catch (err) {
            notice(errorMessage(err), true);
        }
    }

    main.replaceChildren(form, revisionSection);
    if (problemId && revisionId) {
        const result = await api(`/authoring/problems/${problemId}/revisions/${revisionId}`);
        if (clientState.sessionInvalid) return;
        raw.value = stringifyJson(result.manifest, 2);
        title.value = result.manifest.title;
        statement.value = result.manifest.statement.vi;
        status.textContent = `${result.status} · ${result.digest}`;
    }
    if (problemId) await loadRevisions();
}
