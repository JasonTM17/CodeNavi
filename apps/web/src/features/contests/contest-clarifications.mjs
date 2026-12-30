/**
 * Contest clarifications panel, lobby tabs, problem list, and scoreboard table.
 * Split from ./contest-view.mjs (P11 / OVL-07).
 */
import { el, empty, showTable, notice, select, formatDateTime, uid } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { base, guardedApi } from '../../core/http/api.mjs';
import { prefersReducedMotion } from './contest-time.mjs';

export function problemList(detail, ownRow) {
    return el('div', { class: 'cn-contest-problems' },
        detail.problems.map((problem) => {
            const cell = ownRow?.problems?.[String(problem.problemId)] || null;
            const status = !cell || (!cell.solved && !cell.attempts)
                ? el('span', { class: 'cn-contest-problem-status', text: t('Chưa thử', 'Not attempted') })
                : el('span', {
                    class: `cn-contest-problem-status ${cell.solved ? 'solved' : 'attempted'}`,
                    text: cell.solved
                        ? t(`Đã giải (AC/${cell.attempts})`, `Solved (AC/${cell.attempts})`)
                        : t(`Đã thử ${cell.attempts} lần, chưa đúng`, `${cell.attempts} tries, not solved yet`),
                });
            const link = problem.available
                ? el('a', { class: 'cn-contest-problem', href: `${base}/problems/${problem.problemId}`, text: `#${problem.problemId} ${problem.title}` })
                : el('span', { class: 'cn-contest-problem unavailable', text: `#${problem.problemId} ${t('không khả dụng', 'unavailable')}` });
            return el('div', { class: 'cn-contest-problem-item' }, [link, status]);
        }));
}

export function scoreboardTable(detail, board) {
    if (!board.rows.length) {
        return empty(t('Chưa có thí sinh', 'No participants yet'), t('Đăng ký để xuất hiện trên bảng điểm.', 'Register to appear on the scoreboard.'));
    }
    const headers = ['#', t('Thí sinh', 'Participant'), t('AC', 'Solved'), t('Phạt', 'Penalty'), t('Lượt tính điểm', 'Scored tries'), ...detail.problems.map((p) => `#${p.problemId}`)];
    const rows = board.rows.map((row) => el('tr', {}, [
        el('td', { text: String(row.rank) }),
        el('td', { text: row.displayName || `User #${row.uid}` }),
        el('td', {}, [el('strong', { text: String(row.solved) })]),
        el('td', { text: String(row.penaltyMinutes) }),
        el('td', { text: String(row.attempts) }),
        ...detail.problems.map((problem) => {
            const cell = row.problems[String(problem.problemId)] || { attempts: 0, solved: false };
            const text = cell.solved ? `AC/${cell.attempts}` : cell.attempts ? `-${cell.attempts}` : '—';
            const title = cell.solved
                ? t(`Phạt ${cell.penaltyMinutes} phút`, `${cell.penaltyMinutes} penalty minutes`)
                : cell.nonScoring
                  ? t(`${cell.nonScoring} lượt không tính phạt`, `${cell.nonScoring} non-scoring submissions`)
                  : '';
            const ariaLabel = title || (cell.solved ? t('Đã giải', 'Solved') : cell.attempts ? t('Chưa giải', 'Not solved') : t('Chưa nộp', 'Not submitted'));
            return el('td', {}, [el('span', { class: `cn-score-cell${cell.solved ? ' solved' : cell.attempts ? ' attempted' : ''}`, text, title, 'aria-label': ariaLabel })]);
        }),
    ]));
    return showTable(headers, rows);
}

export function lobbyTabs(panels, initialId = null) {
    const tablist = el('div', { class: 'cn-track-tabs cn-contest-tabs', role: 'tablist', 'aria-label': t('Khu vực của contest', 'Contest sections') });
    const buttons = [];
    let active = Math.max(0, panels.findIndex((panel) => panel.id === initialId));
    const panelNodes = panels.map((panel, i) => {
        const node = el('div', { role: 'tabpanel', id: `cn-contest-panel-${panel.id}`, 'aria-labelledby': `cn-contest-tab-${panel.id}`, class: 'cn-contest-panel', tabindex: '0' }, [panel.node]);
        node.hidden = i !== active;
        return node;
    });
    const activate = (index, { focus = false } = {}) => {
        active = ((index % panels.length) + panels.length) % panels.length;
        panels.forEach((panel, i) => {
            const on = i === active;
            buttons[i].classList.toggle('active', on);
            buttons[i].setAttribute('aria-selected', String(on));
            buttons[i].tabIndex = on ? 0 : -1;
            panelNodes[i].hidden = !on;
            if (on) panel.node.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        });
        if (focus) buttons[active].focus();
    };
    panels.forEach((panel, i) => {
        const btn = el('button', {
            type: 'button', role: 'tab', id: `cn-contest-tab-${panel.id}`,
            class: `cn-track-tab${i === active ? ' active' : ''}`, tabindex: i === active ? '0' : '-1',
            'aria-selected': String(i === active), 'aria-controls': `cn-contest-panel-${panel.id}`,
            'data-panel-id': panel.id, text: panel.label, onclick: () => activate(i),
        });
        btn.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowRight') { event.preventDefault(); activate(active + 1, { focus: true }); }
            else if (event.key === 'ArrowLeft') { event.preventDefault(); activate(active - 1, { focus: true }); }
            else if (event.key === 'Home') { event.preventDefault(); activate(0, { focus: true }); }
            else if (event.key === 'End') { event.preventDefault(); activate(panels.length - 1, { focus: true }); }
        });
        buttons.push(btn);
        tablist.append(btn);
    });
    return { tablist, panelNodes };
}

function clarificationCard(item, canManage, contestId, rerender, main) {
    const children = [
        el('div', { class: 'cn-clarification-meta' }, [
            el('span', { class: `cn-clarification-kind ${item.kind}`, text: item.kind === 'announcement' ? t('Thông báo', 'Announcement') : t('Hỏi đáp', 'Question') }),
            el('strong', { text: item.displayName || `User #${item.uid}` }),
            el('span', { text: formatDateTime(item.createdAt) }),
        ]),
        el('p', { class: 'cn-clarification-body', text: item.body }),
    ];
    if (item.answer) {
        children.push(el('div', { class: 'cn-clarification-answer' }, [
            el('strong', { text: t(`Ban tổ chức (${item.answeredBy}):`, `Contest staff (${item.answeredBy}):`) }),
            el('p', { text: item.answer }),
        ]));
    } else if (canManage && item.kind === 'question') {
        const answer = el('textarea', { class: 'cn-input cn-clarification-input', rows: 2, maxlength: 2000, placeholder: t('Trả lời công khai…', 'Public answer…'), 'aria-label': t('Trả lời công khai', 'Public answer') });
        const submitAnswer = el('button', { class: 'cn-button small', type: 'submit', text: t('Trả lời', 'Answer') });
        const answerError = el('p', { class: 'cn-field-error', id: uid('cn-clarification-answer-error'), role: 'alert', hidden: true });
        answer.addEventListener('input', () => { answer.removeAttribute('aria-invalid'); answer.removeAttribute('aria-describedby'); answerError.textContent = ''; answerError.hidden = true; });
        let submitting = false;
        children.push(el('form', {
            class: 'cn-clarification-answer-form',
            onsubmit: async (event) => {
                event.preventDefault();
                if (submitting) return;
                const text = answer.value.trim();
                if (!text) {
                    answer.setAttribute('aria-invalid', 'true');
                    answer.setAttribute('aria-describedby', answerError.id);
                    answerError.textContent = t('Câu trả lời không được để trống.', 'Answer must not be empty.');
                    answerError.hidden = false;
                    answer.focus();
                    return;
                }
                submitting = true; submitAnswer.disabled = true;
                try {
                    await guardedApi(main, `/contests/${contestId}/clarifications/${item._id}/answer`, { answer: text });
                    notice(t('Đã gửi câu trả lời.', 'Answer published.'));
                    await rerender();
                } catch (error) {
                    submitting = false; submitAnswer.disabled = false;
                    const message = errorMessage(error);
                    answer.setAttribute('aria-invalid', 'true');
                    answer.setAttribute('aria-describedby', answerError.id);
                    answerError.textContent = message; answerError.hidden = false;
                    notice(message, true);
                }
            },
        }, [answer, answerError, submitAnswer]));
    }
    return el('article', { class: 'cn-clarification-card' }, children);
}

export function clarificationsPanel(main, contestId, data, rerender) {
    const section = el('section', { class: 'cn-clarifications' }, [
        el('h2', { text: t('Giải đáp', 'Clarifications') }),
        el('p', { class: 'cn-result-meta', text: t('Câu hỏi và trả lời trong contest này đều công khai; không gửi source code hay dữ liệu riêng tư.', 'Contest questions and answers are public; do not include source code or private data.') }),
    ]);
    if (data.canAsk) {
        const body = el('textarea', { class: 'cn-input cn-clarification-input', rows: 3, maxlength: 2000, required: true, placeholder: t('Nhập câu hỏi công khai cho ban tổ chức…', 'Ask contest staff a public question…'), 'aria-label': t('Đặt câu hỏi công khai cho ban tổ chức', 'Ask contest staff a public question') });
        const kind = select([['question', t('Câu hỏi', 'Question')], ['announcement', t('Thông báo', 'Announcement')]], 'question', t('Loại giải đáp', 'Clarification type'));
        const submitClarification = el('button', { class: 'cn-button primary', type: 'submit', text: t('Gửi giải đáp', 'Post clarification') });
        const questionError = el('p', { class: 'cn-field-error', id: uid('cn-clarification-question-error'), role: 'alert', hidden: true });
        body.addEventListener('input', () => { body.removeAttribute('aria-invalid'); body.removeAttribute('aria-describedby'); questionError.textContent = ''; questionError.hidden = true; });
        let submitting = false;
        section.append(el('form', {
            class: 'cn-clarification-form',
            onsubmit: async (event) => {
                event.preventDefault();
                if (submitting) return;
                const text = body.value.trim();
                if (!text) {
                    body.setAttribute('aria-invalid', 'true');
                    body.setAttribute('aria-describedby', questionError.id);
                    questionError.textContent = t('Nội dung giải đáp không được để trống.', 'Clarification body must not be empty.');
                    questionError.hidden = false; body.focus(); return;
                }
                submitting = true; submitClarification.disabled = true;
                try {
                    await guardedApi(main, `/contests/${contestId}/clarifications`, { body: text, kind: data.canManage ? kind.value : 'question' });
                    notice(t('Đã gửi giải đáp.', 'Clarification published.'));
                    await rerender();
                } catch (error) {
                    submitting = false; submitClarification.disabled = false;
                    const message = errorMessage(error);
                    body.setAttribute('aria-invalid', 'true');
                    body.setAttribute('aria-describedby', questionError.id);
                    questionError.textContent = message; questionError.hidden = false;
                    notice(message, true);
                }
            },
        }, [el('div', { class: `cn-clarification-compose${data.canManage ? '' : ' single'}` }, [body, ...(data.canManage ? [kind] : [])]), questionError, submitClarification]));
    }
    section.append(!data.items?.length
        ? empty(t('Chưa có giải đáp', 'No clarifications yet'), t('Thông báo và câu trả lời của ban tổ chức sẽ xuất hiện tại đây.', 'Contest announcements and staff answers will appear here.'))
        : el('div', { class: 'cn-clarification-list' }, data.items.map((item) => clarificationCard(item, data.canManage, contestId, rerender, main))));
    return section;
}
