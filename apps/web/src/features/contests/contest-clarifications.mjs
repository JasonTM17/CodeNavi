/**
 * Contest clarifications panel, lobby tabs, problem list, and scoreboard table.
 * Split from ./contest-view.mjs (P11 / OVL-07).
 */
import { el, empty, showTable, notice, select, formatDateTime, uid } from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { base, guardedApi } from '../../core/http/api.mjs';
import { prefersReducedMotion } from './contest-time.mjs';

/**
 * Spring `ContestResponse` publishes `problemIds` only; a richer embedder may
 * still send `problems`. Normalize both so the tab renders on the real DTO
 * instead of calling `.map` on `undefined` (A13).
 */
export function contestProblemEntries(detail) {
    const embedded = Array.isArray(detail?.problems) ? detail.problems : null;
    if (embedded) {
        return embedded
            .map((problem) => {
                if (!problem || typeof problem !== 'object') return null;
                const problemId = Number(problem.problemId ?? problem.id ?? problem.docId);
                if (!Number.isSafeInteger(problemId) || problemId < 1) return null;
                // The contest read publishes the problem's `availability`; older
                // shapes used `available`. Either spelling can hide the row, and
                // an absent flag keeps it visible (the server still decides).
                const unavailable = problem.available === false
                    || problem.availability === false
                    || problem.availability === 'unavailable';
                return {
                    problemId,
                    title: String(problem.title ?? ''),
                    available: !unavailable,
                };
            })
            .filter(Boolean);
    }
    const ids = Array.isArray(detail?.problemIds) ? detail.problemIds : [];
    return ids
        .map((id) => Number(id))
        .filter((problemId) => Number.isSafeInteger(problemId) && problemId > 0)
        .map((problemId) => ({ problemId, title: '', available: true }));
}

function problemText(problem, suffix = '') {
    const baseText = `#${problem.problemId}`;
    const title = problem.title ? ` ${problem.title}` : '';
    return `${baseText}${title}${suffix}`;
}

export function problemList(detail, ownRow, { problemAction = null } = {}) {
    const problems = contestProblemEntries(detail);
    if (!problems.length) {
        return empty(t('Chưa có bài thi', 'No contest problems'), t('Ban tổ chức sẽ công bố bài thi trước giờ bắt đầu.', 'Contest staff publish the problems before the start.'));
    }
    return el('div', { class: 'cn-contest-problems' },
        problems.map((problem) => {
            const cell = ownRow?.problems?.[String(problem.problemId)] ?? null;
            const attempts = cell?.attempts ?? 0;
            const status = !cell || (!cell.solved && !attempts)
                ? el('span', { class: 'cn-contest-problem-status', text: t('Chưa thử', 'Not attempted') })
                : el('span', {
                    class: `cn-contest-problem-status ${cell.solved ? 'solved' : 'attempted'}`,
                    text: cell.solved
                        ? t(`Đã giải (AC/${attempts})`, `Solved (AC/${attempts})`)
                        : t(`Đã thử ${attempts} lần, chưa đúng`, `${attempts} tries, not solved yet`),
                });
            const link = problem.available
                ? el('a', { class: 'cn-contest-problem', href: `${base}/problems/${problem.problemId}`, text: problemText(problem) })
                : el('span', { class: 'cn-contest-problem unavailable', text: problemText(problem, ` ${t('không khả dụng', 'unavailable')}`) });
            const action = problemAction ? problemAction(problem) : null;
            return el('div', { class: 'cn-contest-problem-item' }, [link, status, action]);
        }));
}

export function scoreboardTable(detail, board) {
    const problems = contestProblemEntries(detail);
    if (!board.rows.length) {
        return empty(t('Chưa có thí sinh', 'No participants yet'), t('Đăng ký để xuất hiện trên bảng điểm.', 'Register to appear on the scoreboard.'));
    }
    const headers = ['#', t('Thí sinh', 'Participant'), t('AC', 'Solved'), t('Phạt', 'Penalty'), t('Lượt tính điểm', 'Scored tries'), ...problems.map((p) => `#${p.problemId}`)];
    const rows = board.rows.map((row) => el('tr', {}, [
        el('td', { text: String(row.rank) }),
        el('td', { text: row.displayName || `User #${row.uid}` }),
        el('td', {}, [el('strong', { text: String(row.solved) })]),
        el('td', { text: String(row.penaltyMinutes) }),
        el('td', { text: String(row.attempts ?? 0) }),
        ...problems.map((problem) => {
            const cell = row.problems?.[String(problem.problemId)] ?? { attempts: 0, solved: false };
            const attempts = cell.attempts ?? 0;
            const text = cell.solved ? `AC/${attempts}` : attempts ? `-${attempts}` : '—';
            const title = cell.solved
                ? t(`Phạt ${cell.penaltyMinutes ?? 0} phút`, `${cell.penaltyMinutes ?? 0} penalty minutes`)
                : cell.nonScoring
                  ? t(`${cell.nonScoring} lượt không tính phạt`, `${cell.nonScoring} non-scoring submissions`)
                  : '';
            const ariaLabel = title || (cell.solved ? t('Đã giải', 'Solved') : attempts ? t('Chưa giải', 'Not solved') : t('Chưa nộp', 'Not submitted'));
            return el('td', {}, [el('span', { class: `cn-score-cell${cell.solved ? ' solved' : attempts ? ' attempted' : ''}`, text, title, 'aria-label': ariaLabel })]);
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

export function clarificationAnswerPath(contestId, item) {
    const clarificationId = item?.id ?? item?._id;
    if (clarificationId === undefined || clarificationId === null || String(clarificationId).trim() === '') return null;
    return `/contests/${contestId}/clarifications/${clarificationId}/answer`;
}

/** Staff attribution is optional on the wire; never print `undefined`. */
function answeredByLabel(item) {
    const answeredBy = item?.answeredBy || item?.answeredByUid;
    if (!answeredBy) return t('Ban tổ chức:', 'Contest staff:');
    return t(`Ban tổ chức (${answeredBy}):`, `Contest staff (${answeredBy}):`);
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
            el('strong', { text: answeredByLabel(item) }),
            el('p', { text: item.answer }),
        ]));
    } else if (canManage && item.kind === 'question') {
        const answerPath = clarificationAnswerPath(contestId, item);
        if (!answerPath) return el('article', { class: 'cn-clarification-card' }, children);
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
                    await guardedApi(main, answerPath, { answer: text });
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
