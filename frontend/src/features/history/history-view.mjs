import { starGlyphs } from '../../core/state.mjs';
import { el, button, pre, empty, showTable, notice } from '../../core/dom.mjs';
import { t, getLocale, RUNTIME_LABELS, errorMessage } from '../../core/i18n.mjs';
import { api, base, freshSession, clientState } from '../../core/api.mjs';

export async function renderHistoryView(main) {
    document.querySelector('[data-nav=history]')?.setAttribute('aria-current', 'page');
    if (!clientState.session?.user) {
        main.replaceChildren(
            empty(
                t('Đăng nhập để xem bài nộp', 'Sign in to view submissions'),
                t(
                    'Lịch sử và mã nguồn chỉ hiển thị theo quyền tài khoản.',
                    'Submission history and source are protected by account permissions.',
                ),
            ),
        );
        return;
    }
    const params = new URLSearchParams(location.search);
    const page = Math.max(1, Number(params.get('page')) || 1);
    const data = await api(`/submissions?${params}`);
    const section = el('section', { class: 'cn-history-section' });
    section.append(
        el('h1', { text: t('Lịch sử bài nộp', 'Submission history') }),
        el('p', {
            class: 'cn-lead',
            text: t(
                'Mỗi lần nộp giữ nguyên mã nguồn và phiên bản đề tại thời điểm gửi.',
                'Each submission preserves its source and problem revision.',
            ),
        }),
    );
    if (!data.items?.length) {
        section.append(
            empty(
                t('Bạn chưa có bài nộp', 'No submissions yet'),
                t(
                    'Bắt đầu từ một bài tập trong ngân hàng đề.',
                    'Start with a problem from the catalog.',
                ),
            ),
        );
        main.replaceChildren(section);
        return;
    }
    const detail = el('div');
    const locale = getLocale();
    const rows = data.items.map((r) =>
        el('tr', {}, [
            el('td', {}, [
                el('a', { href: `${base}/problems/${r.problemId}`, text: `#${r.problemId}` }),
            ]),
            el('td', { text: RUNTIME_LABELS[r.runtimeId] || r.runtimeId }),
            el('td', { text: r.purpose }),
            el('td', {}, [
                el('span', {
                    class: `cn-verdict ${r.verdict || ''}`,
                    text:
                        r.purpose === 'run' &&
                        r.runKind === 'custom' &&
                        r.executionStatus === 'completed' &&
                        r.verdict === null
                            ? t('Đã chạy, chưa chấm', 'Completed, ungraded')
                            : `${r.verdict || r.lifecycle}${r.stars ? ` ${starGlyphs(r.stars)}` : ''}`,
                }),
            ]),
            el('td', {
                text: new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                    timeZone: 'Asia/Ho_Chi_Minh',
                }).format(new Date(r.createdAt)),
            }),
            el('td', {}, [
                button(t('Chi tiết', 'Details'), async () => {
                    try {
                        await freshSession(main);
                        const full = await api(`/submissions/${r.recordId}`);
                        if (clientState.sessionInvalid) return;
                        const customDetail = [];
                        if (full.purpose === 'run' && full.runKind === 'custom') {
                            if (Object.hasOwn(full, 'customInput')) {
                                customDetail.push(
                                    el('h3', { text: t('Dữ liệu đã chạy', 'Executed input') }),
                                    pre(full.customInput),
                                );
                            }
                            if (full.executionStatus === 'completed') {
                                customDetail.push(
                                    el('p', {
                                        text: t(
                                            'Đã chạy — chưa kiểm tra đúng/sai',
                                            'Completed — correctness not checked',
                                        ),
                                    }),
                                );
                            }
                            for (const [key, label] of [
                                ['stdout', t('Nội dung stdout', 'Standard output')],
                                ['result', t('Giá trị trả về', 'Returned value')],
                            ]) {
                                const output = full.runOutput?.[key];
                                if (!output || typeof output.text !== 'string') continue;
                                customDetail.push(el('h3', { text: label }), pre(output.text));
                                if (output.truncated) {
                                    customDetail.push(
                                        el('small', {
                                            text: t(
                                                'Đầu ra hiển thị đã được rút gọn.',
                                                'Displayed output was truncated.',
                                            ),
                                        }),
                                    );
                                }
                            }
                        }
                        detail.replaceChildren(
                            el('section', { class: 'cn-sample' }, [
                                el('h2', { text: t('Mã nguồn đã nộp', 'Submitted source') }),
                                el('p', {
                                    class: 'cn-result-meta',
                                    text: `${full.recordId} · ${full.revisionId}`,
                                }),
                                pre(
                                    full.source ||
                                        t(
                                            'Không có quyền xem mã nguồn.',
                                            'Source is not available.',
                                        ),
                                ),
                                ...customDetail,
                            ]),
                        );
                        detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    } catch (e) {
                        notice(errorMessage(e), true);
                    }
                }),
            ]),
        ]),
    );
    section.append(
        showTable(
            [
                t('Bài', 'Problem'),
                t('Ngôn ngữ', 'Language'),
                'Run / Submit',
                t('Kết quả', 'Result'),
                t('Thời gian UTC+7', 'Time UTC+7'),
                '',
            ],
            rows,
        ),
        detail,
    );
    const prev = button('←', () => {
        params.set('page', String(page - 1));
        location.search = params;
    });
    prev.disabled = page <= 1;
    const next = button('→', () => {
        params.set('page', String(page + 1));
        location.search = params;
    });
    next.disabled = data.items.length < 20;
    section.append(
        el('div', { class: 'cn-pagination' }, [
            el('span', { text: t(`Trang ${page}`, `Page ${page}`) }),
            el('div', { class: 'cn-pagination-controls' }, [prev, next]),
        ]),
    );
    main.replaceChildren(section);
}
