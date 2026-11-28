import { el, button, empty, showTable, notice, markdown } from '../../core/dom.mjs';
import { t, getLocale, errorMessage } from '../../core/i18n.mjs';
import { api, base, clientState, freshSession } from '../../core/api.mjs';

const STATE_LABELS = {
    upcoming: () => t('Sắp diễn ra', 'Upcoming'),
    running: () => t('Đang diễn ra', 'Running'),
    ended: () => t('Đã kết thúc', 'Ended'),
    archived: () => t('Đã lưu trữ', 'Archived'),
};

function contestStateLabel(state) {
    return (STATE_LABELS[state] || STATE_LABELS.ended)();
}

function formatDate(value) {
    return new Intl.DateTimeFormat(getLocale() === 'vi' ? 'vi-VN' : 'en-US', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
    }).format(new Date(value));
}

function isoFromLocalInput(value) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isFinite(+parsed) ? parsed.toISOString() : null;
}

function creationPanel(onCreated) {
    const title = el('input', { class: 'cn-input', type: 'text', required: true, maxlength: 200 });
    const problemIds = el('input', {
        class: 'cn-input',
        type: 'text',
        required: true,
        placeholder: '1, 2, 3',
    });
    const startAt = el('input', { class: 'cn-input', type: 'datetime-local', required: true, step: 60 });
    const endAt = el('input', { class: 'cn-input', type: 'datetime-local', required: true, step: 60 });
    const freezeAt = el('input', { class: 'cn-input', type: 'datetime-local', step: 60 });
    const penaltyMinutes = el('input', {
        class: 'cn-input',
        type: 'number',
        min: 0,
        max: 120,
        value: 20,
        required: true,
    });
    const description = el('textarea', {
        class: 'cn-input cn-contest-description',
        rows: 4,
        maxlength: 8192,
    });
    const submit = el('button', {
        class: 'cn-button primary',
        type: 'submit',
        text: t('Tạo contest', 'Create contest'),
    });
    const form = el('form', {
        class: 'cn-contest-form',
        onsubmit: async (event) => {
            event.preventDefault();
            submit.disabled = true;
            try {
                const ids = problemIds.value
                    .split(',')
                    .map((part) => Number(part.trim()))
                    .filter((value) => Number.isSafeInteger(value) && value > 0);
                const payload = {
                    title: title.value.trim(),
                    description: description.value,
                    problemIds: ids,
                    startAt: isoFromLocalInput(startAt.value),
                    endAt: isoFromLocalInput(endAt.value),
                    penaltyMinutes: Number(penaltyMinutes.value),
                };
                const freezeIso = isoFromLocalInput(freezeAt.value);
                if (freezeIso) payload.freezeAt = freezeIso;
                const created = await api('/contests', payload);
                notice(t('Contest đã được tạo.', 'Contest created.'));
                onCreated(created);
            } catch (error) {
                notice(errorMessage(error), true);
            } finally {
                submit.disabled = false;
            }
        },
    }, [
        el('div', { class: 'cn-contest-form-grid' }, [
            el('label', { class: 'cn-field' }, [el('span', { text: t('Tên contest', 'Contest title') }), title]),
            el('label', { class: 'cn-field' }, [el('span', { text: t('Mã bài (phân tách bằng dấu phẩy)', 'Problem IDs (comma-separated)') }), problemIds]),
            el('label', { class: 'cn-field' }, [el('span', { text: t('Bắt đầu', 'Starts') }), startAt]),
            el('label', { class: 'cn-field' }, [el('span', { text: t('Kết thúc', 'Ends') }), endAt]),
            el('label', { class: 'cn-field' }, [el('span', { text: t('Đóng bảng điểm (tuỳ chọn)', 'Scoreboard freeze (optional)') }), freezeAt]),
            el('label', { class: 'cn-field' }, [el('span', { text: t('Phạt mỗi lượt sai (phút)', 'Penalty per wrong try (minutes)') }), penaltyMinutes]),
        ]),
        el('label', { class: 'cn-field' }, [el('span', { text: t('Mô tả', 'Description') }), description]),
        el('div', { class: 'cn-form-actions' }, [submit]),
    ]);
    return el('details', { class: 'cn-contest-create' }, [
        el('summary', { text: t('Tạo contest ACM mới', 'Create a new ACM contest') }),
        form,
    ]);
}

export async function renderContestListView(main) {
    document.querySelector('[data-nav=contests]')?.setAttribute('aria-current', 'page');
    const data = await api('/contests');
    const section = el('section', { class: 'cn-contest-section' }, [
        el('p', { class: 'cn-eyebrow', text: 'ACM' }),
        el('h1', { text: t('Contest lập trình', 'Programming contests') }),
        el('p', {
            class: 'cn-lead',
            text: t(
                'Bảng điểm được tính lại từ bản ghi submit có thẩm quyền, không dùng counter có thể bị cộng trùng.',
                'Standings are recomputed from authoritative submit records rather than replay-prone counters.',
            ),
        }),
    ]);
    if (clientState.session?.permissions?.publish) {
        section.append(creationPanel((created) => {
            location.href = `${base}/contests/${created.contestId}`;
        }));
    }
    if (!data.items?.length) {
        section.append(
            empty(
                t('Chưa có contest nào', 'No contests yet'),
                t(
                    'Người có quyền xuất bản có thể tạo contest từ các bài đã public.',
                    'A publisher can create a contest from public problems.',
                ),
            ),
        );
        main.replaceChildren(section);
        return;
    }
    section.append(showTable(
        [
            t('Contest', 'Contest'),
            t('Trạng thái', 'State'),
            t('Bắt đầu UTC+7', 'Starts UTC+7'),
            t('Kết thúc UTC+7', 'Ends UTC+7'),
            t('Bài', 'Problems'),
            t('Thí sinh', 'Participants'),
        ],
        data.items.map((contest) => el('tr', {}, [
            el('td', {}, [
                el('a', {
                    class: 'cn-problem-title',
                    href: `${base}/contests/${contest.contestId}`,
                    text: contest.title,
                }),
            ]),
            el('td', {}, [el('span', { class: `cn-contest-state ${contest.state}`, text: contestStateLabel(contest.state) })]),
            el('td', { text: formatDate(contest.startAt) }),
            el('td', { text: formatDate(contest.endAt) }),
            el('td', { text: String(contest.problemIds.length) }),
            el('td', { text: String(contest.participantCount) }),
        ])),
    ));
    main.replaceChildren(section);
}

function problemList(detail) {
    return el('div', { class: 'cn-contest-problems' },
        detail.problems.map((problem) => problem.available
            ? el('a', {
                class: 'cn-contest-problem',
                href: `${base}/problems/${problem.problemId}`,
                text: `#${problem.problemId} ${problem.title}`,
            })
            : el('span', {
                class: 'cn-contest-problem unavailable',
                text: `#${problem.problemId} ${t('không khả dụng', 'unavailable')}`,
            })));
}

function scoreboardTable(detail, board) {
    if (!board.rows.length) {
        return empty(
            t('Chưa có thí sinh', 'No participants yet'),
            t('Đăng ký để xuất hiện trên bảng điểm.', 'Register to appear on the scoreboard.'),
        );
    }
    const headers = [
        '#',
        t('Thí sinh', 'Participant'),
        t('AC', 'Solved'),
        t('Phạt', 'Penalty'),
        t('Lượt tính điểm', 'Scored tries'),
        ...detail.problems.map((problem) => `#${problem.problemId}`),
    ];
    const rows = board.rows.map((row) => el('tr', {}, [
        el('td', { text: String(row.rank) }),
        el('td', { text: row.displayName || `User #${row.uid}` }),
        el('td', {}, [el('strong', { text: String(row.solved) })]),
        el('td', { text: String(row.penaltyMinutes) }),
        el('td', { text: String(row.attempts) }),
        ...detail.problems.map((problem) => {
            const cell = row.problems[String(problem.problemId)] || { attempts: 0, solved: false };
            return el('td', {}, [
                el('span', {
                    class: `cn-score-cell${cell.solved ? ' solved' : cell.attempts ? ' attempted' : ''}`,
                    text: cell.solved ? `AC/${cell.attempts}` : cell.attempts ? `-${cell.attempts}` : '—',
                    title: cell.solved
                        ? t(`Phạt ${cell.penaltyMinutes} phút`, `${cell.penaltyMinutes} penalty minutes`)
                        : cell.nonScoring
                          ? t(`${cell.nonScoring} lượt không tính phạt`, `${cell.nonScoring} non-scoring submissions`)
                          : '',
                }),
            ]);
        }),
    ]));
    return showTable(headers, rows);
}

export async function renderContestDetailView(main, contestId) {
    document.querySelector('[data-nav=contests]')?.setAttribute('aria-current', 'page');
    const [detail, board] = await Promise.all([
        api(`/contests/${contestId}`),
        api(`/contests/${contestId}/scoreboard`),
    ]);
    const section = el('section', { class: 'cn-contest-section' });
    const actions = el('div', { class: 'cn-contest-actions' });
    if (clientState.session?.user && !detail.registered && detail.state !== 'ended') {
        const register = button(t('Đăng ký thi', 'Register'), async () => {
            register.disabled = true;
            try {
                await freshSession(main);
                await api(`/contests/${contestId}/register`, {});
                notice(t('Bạn đã đăng ký contest.', 'You are registered.'));
                await renderContestDetailView(main, contestId);
            } catch (error) {
                notice(errorMessage(error), true);
                register.disabled = false;
            }
        }, true);
        actions.append(register);
    }
    if (detail.registered) {
        actions.append(el('span', {
            class: 'cn-contest-state running',
            text: t('Đã đăng ký', 'Registered'),
        }));
    }
    if (detail.canManage && detail.state !== 'archived') {
        actions.append(button(t('Lưu trữ contest', 'Archive contest'), async () => {
            try {
                await api(`/contests/${contestId}/archive`, {});
                notice(t('Contest đã được lưu trữ.', 'Contest archived.'));
                location.href = `${base}/contests`;
            } catch (error) {
                notice(errorMessage(error), true);
            }
        }));
    }

    section.append(
        el('div', { class: 'cn-contest-hero' }, [
            el('div', {}, [
                el('p', { class: 'cn-eyebrow', text: 'ACM' }),
                el('h1', { text: detail.title }),
                el('div', { class: 'cn-contest-meta' }, [
                    el('span', { class: `cn-contest-state ${detail.state}`, text: contestStateLabel(detail.state) }),
                    el('span', { text: `${formatDate(detail.startAt)} → ${formatDate(detail.endAt)}` }),
                    el('span', { text: t(`${detail.participantCount} thí sinh`, `${detail.participantCount} participants`) }),
                    el('span', { text: t(`Phạt ${detail.penaltyMinutes} phút/lượt sai`, `${detail.penaltyMinutes} penalty minutes per wrong try`) }),
                ]),
            ]),
            actions,
        ]),
    );
    if (detail.description) section.append(markdown(detail.description));
    section.append(
        el('h2', { text: t('Bài thi', 'Contest problems') }),
        problemList(detail),
    );
    if (board.frozen) {
        section.append(el('p', {
            class: 'cn-contest-freeze',
            text: t(
                `Bảng điểm công khai đang đóng tại ${formatDate(board.cutoffAt)}.`,
                `The public scoreboard is frozen at ${formatDate(board.cutoffAt)}.`,
            ),
        }));
    }
    section.append(
        el('h2', { text: t('Bảng điểm', 'Scoreboard') }),
        scoreboardTable(detail, board),
        el('p', {
            class: 'cn-result-meta',
            text: t(
                `Projection replay-safe từ ${board.projection.authoritativeRecords} submit đã hoàn tất.`,
                `Replay-safe projection from ${board.projection.authoritativeRecords} finished submissions.`,
            ),
        }),
    );
    main.replaceChildren(section);
}
