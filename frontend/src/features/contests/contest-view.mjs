import { el, button, empty, showTable, notice, markdown, select } from '../../core/dom.mjs';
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

function projectionMeta(board) {
    return el('p', {
        class: 'cn-result-meta',
        text: t(
            `Projection replay-safe từ ${board.projection.authoritativeRecords} submit đã hoàn tất.`,
            `Replay-safe projection from ${board.projection.authoritativeRecords} finished submissions.`,
        ),
    });
}

function durationText(ms) {
    const totalMinutes = Math.max(0, Math.floor(ms / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

function contestCountdown(detail) {
    const node = el('span', { class: 'cn-countdown' });
    const update = () => {
        const now = Date.now();
        const starts = +new Date(detail.startAt);
        const ends = +new Date(detail.endAt);
        if (now < starts) {
            node.textContent = t(`Bắt đầu sau ${durationText(starts - now)}`, `Starts in ${durationText(starts - now)}`);
        } else if (now < ends) {
            node.textContent = t(`Còn ${durationText(ends - now)}`, `${durationText(ends - now)} left`);
        } else {
            node.textContent = t('Đã kết thúc', 'Ended');
        }
    };
    update();
    const timer = setInterval(() => {
        if (!node.isConnected) {
            clearInterval(timer);
            return;
        }
        update();
    }, 1000);
    return node;
}

function freezeNotice(board) {
    if (!board.frozen) return null;
    return el('p', {
        class: 'cn-contest-freeze',
        text: t(
            `Bảng điểm công khai đang đóng tại ${formatDate(board.cutoffAt)}.`,
            `The public scoreboard is frozen at ${formatDate(board.cutoffAt)}.`,
        ),
    });
}

function refreshScoreboard(host, detail, contestId, main, live) {
    const timer = setInterval(async () => {
        if (!host.isConnected) {
            clearInterval(timer);
            return;
        }
        if (document.hidden) return;
        try {
            const [freshDetail, board] = await Promise.all([
                api(`/contests/${contestId}`),
                api(`/contests/${contestId}/scoreboard`),
            ]);
            if (
                freshDetail.state !== detail.state ||
                freshDetail.registered !== detail.registered ||
                freshDetail.canManage !== detail.canManage
            ) {
                await renderContestDetailView(main, contestId);
                return;
            }
            live.participant.textContent = t(
                `${board.participantCount} thí sinh`,
                `${board.participantCount} participants`,
            );
            live.freeze.replaceChildren(...[freezeNotice(board)].filter(Boolean));
            host.replaceChildren(scoreboardTable(freshDetail, board), projectionMeta(board));
        } catch {
            /* polling retries on the next tick */
        }
    }, 20000);
}

function clarificationCard(item, canManage, contestId, main) {
    const children = [
        el('div', { class: 'cn-clarification-meta' }, [
            el('span', {
                class: `cn-clarification-kind ${item.kind}`,
                text: item.kind === 'announcement' ? t('Thông báo', 'Announcement') : t('Hỏi đáp', 'Question'),
            }),
            el('strong', { text: item.displayName || `User #${item.uid}` }),
            el('span', { text: formatDate(item.createdAt) }),
        ]),
        el('p', { class: 'cn-clarification-body', text: item.body }),
    ];
    if (item.answer) {
        children.push(el('div', { class: 'cn-clarification-answer' }, [
            el('strong', { text: t(`Ban tổ chức (${item.answeredBy}):`, `Contest staff (${item.answeredBy}):`) }),
            el('p', { text: item.answer }),
        ]));
    } else if (canManage && item.kind === 'question') {
        const answer = el('textarea', {
            class: 'cn-input cn-clarification-input',
            rows: 2,
            maxlength: 2000,
            placeholder: t('Trả lời công khai…', 'Public answer…'),
        });
        const submitAnswer = el('button', { class: 'cn-button small', type: 'submit', text: t('Trả lời', 'Answer') });
        children.push(el('form', {
            class: 'cn-clarification-answer-form',
            onsubmit: async (event) => {
                event.preventDefault();
                submitAnswer.disabled = true;
                try {
                    await api(`/contests/${contestId}/clarifications/${item._id}/answer`, { answer: answer.value });
                    notice(t('Đã gửi câu trả lời.', 'Answer published.'));
                    await renderContestDetailView(main, contestId);
                } catch (error) {
                    submitAnswer.disabled = false;
                    notice(errorMessage(error), true);
                }
            },
        }, [
            answer,
            submitAnswer,
        ]));
    }
    return el('article', { class: 'cn-clarification-card' }, children);
}

function clarificationsPanel(contestId, data, main) {
    const section = el('section', { class: 'cn-clarifications' }, [
        el('h2', { text: t('Clarifications', 'Clarifications') }),
        el('p', {
            class: 'cn-result-meta',
            text: t(
                'Câu hỏi và trả lời trong contest này đều công khai; không gửi source code hay dữ liệu riêng tư.',
                'Contest questions and answers are public; do not include source code or private data.',
            ),
        }),
    ]);
    if (data.canAsk) {
        const body = el('textarea', {
            class: 'cn-input cn-clarification-input',
            rows: 3,
            maxlength: 2000,
            required: true,
            placeholder: t('Đặt câu hỏi công khai cho ban tổ chức…', 'Ask contest staff a public question…'),
        });
        const kind = select(
            [
                ['question', t('Câu hỏi', 'Question')],
                ['announcement', t('Thông báo', 'Announcement')],
            ],
            'question',
            t('Loại clarification', 'Clarification type'),
        );
        const submitClarification = el('button', { class: 'cn-button primary', type: 'submit', text: t('Gửi clarification', 'Post clarification') });
        section.append(el('form', {
            class: 'cn-clarification-form',
            onsubmit: async (event) => {
                event.preventDefault();
                submitClarification.disabled = true;
                try {
                    await api(`/contests/${contestId}/clarifications`, {
                        body: body.value,
                        kind: data.canManage ? kind.value : 'question',
                    });
                    notice(t('Đã gửi clarification.', 'Clarification published.'));
                    await renderContestDetailView(main, contestId);
                } catch (error) {
                    submitClarification.disabled = false;
                    notice(errorMessage(error), true);
                }
            },
        }, [
            el('div', {
                class: `cn-clarification-compose${data.canManage ? '' : ' single'}`,
            }, [body, ...(data.canManage ? [kind] : [])]),
            submitClarification,
        ]));
    }
    if (!data.items?.length) {
        section.append(empty(
            t('Chưa có clarification', 'No clarifications yet'),
            t('Thông báo và câu trả lời của ban tổ chức sẽ xuất hiện tại đây.', 'Contest announcements and staff answers will appear here.'),
        ));
    } else {
        section.append(el('div', { class: 'cn-clarification-list' },
            data.items.map((item) => clarificationCard(item, data.canManage, contestId, main))));
    }
    return section;
}

export async function renderContestDetailView(main, contestId) {
    document.querySelector('[data-nav=contests]')?.setAttribute('aria-current', 'page');
    const [detail, board, clarifications] = await Promise.all([
        api(`/contests/${contestId}`),
        api(`/contests/${contestId}/scoreboard`),
        api(`/contests/${contestId}/clarifications`),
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

    const participantNode = el('span', {
        text: t(`${detail.participantCount} thí sinh`, `${detail.participantCount} participants`),
    });
    section.append(
        el('div', { class: 'cn-contest-hero' }, [
            el('div', {}, [
                el('p', { class: 'cn-eyebrow', text: 'ACM' }),
                el('h1', { text: detail.title }),
                el('div', { class: 'cn-contest-meta' }, [
                    el('span', { class: `cn-contest-state ${detail.state}`, text: contestStateLabel(detail.state) }),
                    el('span', { text: `${formatDate(detail.startAt)} → ${formatDate(detail.endAt)}` }),
                    participantNode,
                    el('span', { text: t(`Phạt ${detail.penaltyMinutes} phút/lượt sai`, `${detail.penaltyMinutes} penalty minutes per wrong try`) }),
                    contestCountdown(detail),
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
    const freezeHost = el('div', {}, [freezeNotice(board)].filter(Boolean));
    section.append(freezeHost);
    const scoreboardHost = el('div', {}, [scoreboardTable(detail, board), projectionMeta(board)]);
    section.append(
        el('h2', { text: t('Bảng điểm', 'Scoreboard') }),
        scoreboardHost,
        clarificationsPanel(contestId, clarifications, main),
    );
    main.replaceChildren(section);
    if (detail.state === 'running' || detail.state === 'upcoming') {
        refreshScoreboard(scoreboardHost, detail, contestId, main, { participant: participantNode, freeze: freezeHost });
    }
}
