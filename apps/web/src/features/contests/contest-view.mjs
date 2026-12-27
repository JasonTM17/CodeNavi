import {
    el,
    button,
    empty,
    showTable,
    notice,
    markdown,
    select,
    formatDateTime,
    skeleton,
    selfCleaningInterval,
    uid,
} from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';
import { countdown, serverClockOffset } from '../../domain/server-time.mjs';
import { createFocusTrap } from '../../core/ui/overlay.mjs';
import { setModal } from '../../core/interactions/shortcuts.mjs';

const STATE_LABELS = {
    upcoming: () => t('Sắp diễn ra', 'Upcoming'),
    running: () => t('Đang diễn ra', 'Running'),
    ended: () => t('Đã kết thúc', 'Ended'),
    archived: () => t('Đã lưu trữ', 'Archived'),
};

function contestStateLabel(state) {
    return (STATE_LABELS[state] || STATE_LABELS.ended)();
}

// L2: raw lifecycle/verdict codes surfaced by the backend, localized in place.
const CODE_LABELS = {
    draft: () => t('Bản nháp', 'Draft'),
    validated: () => t('Đã kiểm định', 'Validated'),
    published: () => t('Đã xuất bản', 'Published'),
    archived: () => t('Đã lưu trữ', 'Archived'),
    queued: () => t('Đang chờ', 'Queued'),
    running: () => t('Đang chạy', 'Running'),
    finished: () => t('Đã hoàn tất', 'Finished'),
    canceled: () => t('Đã hủy', 'Canceled'),
};

function codeLabel(code) {
    const label = CODE_LABELS[code];
    return label ? label() : String(code || '');
}

// L1/L2: every interval a view starts is registered on that view's own stop
// list, so a stale view disposal can never cancel the live view's timers.
function stopStops(stops) {
    for (const stop of stops.splice(0)) {
        try {
            stop();
        } catch {
            /* already stopped */
        }
    }
}

function prefersReducedMotion() {
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const CONTEST_TIME_HINT_ID = 'cn-contest-time-hint';
const CONTEST_MIN_DURATION_MS = 5 * 60 * 1000;
const CONTEST_MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const LOCAL_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

// datetime-local carries no timezone. Contest times are authored and displayed
// in Asia/Ho_Chi_Minh (UTC+7, no DST), so interpret the wall time explicitly.
function isoFromLocalInput(value) {
    if (!value || typeof value !== 'string') return null;
    const match = LOCAL_INPUT_PATTERN.exec(value.trim());
    if (!match) return null;
    const [, yearText, monthText, dayText, hourText, minuteText, secondText = '00'] = match;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const hour = Number(hourText);
    const minute = Number(minuteText);
    const second = Number(secondText);
    if (
        month < 1 || month > 12 ||
        day < 1 || day > 31 ||
        hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 ||
        second < 0 || second > 59
    ) {
        return null;
    }
    const wall = new Date(0);
    wall.setUTCFullYear(year, month - 1, day);
    wall.setUTCHours(hour, minute, second, 0);
    if (
        !Number.isFinite(wall.getTime()) ||
        wall.getUTCFullYear() !== year ||
        wall.getUTCMonth() !== month - 1 ||
        wall.getUTCDate() !== day ||
        wall.getUTCHours() !== hour ||
        wall.getUTCMinutes() !== minute ||
        wall.getUTCSeconds() !== second
    ) {
        return null;
    }
    return new Date(wall.getTime() - VIETNAM_OFFSET_MS).toISOString();
}

// --- Create-contest modal (S5) -------------------------------------------------
// The bare <details> only keeps the summary trigger (e2e clicks it); the form
// itself lives in a role=dialog modal with Esc/backdrop close and focus return.

let creationModal = null;
const CREATION_MODAL_KIND = 'contest-create';

function closeCreationModal() {
    if (!creationModal) return;
    const { backdrop, onKeydown, opener, trap, inertTargets, bodyWasLocked } = creationModal;
    creationModal = null;
    document.removeEventListener('keydown', onKeydown, true);
    trap?.deactivate();
    setModal(CREATION_MODAL_KIND, false);
    for (const entry of inertTargets || []) entry.node.inert = entry.wasInert;
    if (!bodyWasLocked) document.body.classList.remove('cn-modal-open');
    backdrop.remove();
    if (opener && opener.isConnected) {
        opener.setAttribute('aria-expanded', 'false');
        opener.focus();
    }
}

function openCreationModal({ form, opener, firstField }) {
    closeCreationModal();
    const backdrop = el('div', {
        class: 'cn-overlay cn-modal-backdrop',
        onclick: (event) => {
            if (event.target === backdrop) closeCreationModal();
        },
    });
    const dialog = el(
        'div',
        {
            class: 'cn-modal cn-contest-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'cn-contest-modal-title',
        },
        [
            el('div', { class: 'cn-modal-head cn-contest-modal-head' }, [
                el('h2', {
                    class: 'cn-modal-title',
                    id: 'cn-contest-modal-title',
                    text: t('Tạo contest ACM mới', 'Create a new ACM contest'),
                }),
                el('button', {
                    type: 'button',
                    class: 'cn-button small',
                    text: '✕',
                    'aria-label': t('Đóng hộp thoại', 'Close dialog'),
                    onclick: () => closeCreationModal(),
                }),
            ]),
            form,
        ],
    );
    backdrop.append(dialog);
    const trap = createFocusTrap(dialog, { scope: 'document' });
    const overlayRoot = document.querySelector('#cn-overlay-root');
    const inertTargets = [];
    const app = document.querySelector('#codenavi');
    if (app) {
        const targets = overlayRoot && app.contains(overlayRoot)
            ? [...app.children].filter((child) => child !== overlayRoot)
            : [app];
        for (const node of targets) {
            inertTargets.push({ node, wasInert: Boolean(node.inert) });
            node.inert = true;
        }
    }
    const bodyWasLocked = document.body.classList.contains('cn-modal-open');
    document.body.classList.add('cn-modal-open');
    const onKeydown = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeCreationModal();
        }
    };
    (overlayRoot || document.body).append(backdrop);
    document.addEventListener('keydown', onKeydown, true);
    trap.activate();
    setModal(CREATION_MODAL_KIND, true);
    if (opener) opener.setAttribute('aria-expanded', 'true');
    creationModal = { backdrop, onKeydown, opener, trap, inertTargets, bodyWasLocked };
    firstField.focus();
}

function creationPanel(main, onCreated) {
    const title = el('input', { class: 'cn-input', type: 'text', required: true, maxlength: 200 });
    const problemIds = el('input', {
        class: 'cn-input',
        type: 'text',
        required: true,
        placeholder: '1, 2, 3',
    });
    const startAt = el('input', {
        class: 'cn-input',
        type: 'datetime-local',
        required: true,
        step: 60,
        'aria-describedby': CONTEST_TIME_HINT_ID,
    });
    const endAt = el('input', {
        class: 'cn-input',
        type: 'datetime-local',
        required: true,
        step: 60,
        'aria-describedby': CONTEST_TIME_HINT_ID,
    });
    const freezeAt = el('input', {
        class: 'cn-input',
        type: 'datetime-local',
        step: 60,
        'aria-describedby': CONTEST_TIME_HINT_ID,
    });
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

    // S5: inline field errors. The error node is a sibling of the <label> (never
    // inside it) so the input's accessible name stays exactly the field label.
    const fields = {};
    const makeField = (key, labelText, input) => {
        const error = el('p', {
            class: 'cn-field-error',
            id: `cn-contest-error-${key}`,
            role: 'alert',
            hidden: true,
        });
        const wrap = el('div', { class: 'cn-contest-field' }, [
            el('label', { class: 'cn-field' }, [el('span', { text: labelText }), input]),
            error,
        ]);
        const describedBy = (input.getAttribute('aria-describedby') || '')
            .split(/\s+/)
            .filter(Boolean);
        fields[key] = { input, error, describedBy };
        input.addEventListener('input', () => clearFieldError(fields[key]));
        input.addEventListener('change', () => clearFieldError(fields[key]));
        return wrap;
    };
    const setFieldError = ({ input, error, describedBy = [] }, message) => {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', [...describedBy, error.id].join(' '));
        error.textContent = message;
        error.hidden = false;
    };
    const clearFieldError = (entry) => {
        if (!entry) return;
        entry.input.removeAttribute('aria-invalid');
        if (entry.describedBy?.length) entry.input.setAttribute('aria-describedby', entry.describedBy.join(' '));
        else entry.input.removeAttribute('aria-describedby');
        entry.error.textContent = '';
        entry.error.hidden = true;
    };
    const formError = el('p', {
        class: 'cn-field-error cn-contest-form-error',
        role: 'alert',
        hidden: true,
    });

    const form = el('form', {
        class: 'cn-contest-form',
        novalidate: true,
        onsubmit: async (event) => {
            event.preventDefault();
            Object.values(fields).forEach(clearFieldError);
            formError.textContent = '';
            formError.hidden = true;
            const idTokens = problemIds.value
                .split(',')
                .map((part) => part.trim())
                .filter(Boolean);
            const ids = idTokens.map(Number);
            const startIso = isoFromLocalInput(startAt.value);
            const endIso = isoFromLocalInput(endAt.value);
            const freezeIso = isoFromLocalInput(freezeAt.value);
            const penalty = Number(penaltyMinutes.value);
            let firstInvalid = null;
            const fail = (key, message) => {
                setFieldError(fields[key], message);
                if (!firstInvalid) firstInvalid = fields[key].input;
            };
            if (!title.value.trim()) {
                fail('title', t('Tên contest không được để trống.', 'Contest title must not be empty.'));
            }
            if (!idTokens.length || ids.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
                fail('problemIds', t(
                    'Cần ít nhất một mã bài là số nguyên dương.',
                    'At least one positive integer problem ID is required.',
                ));
            } else if (new Set(ids).size !== ids.length) {
                fail('problemIds', t('Danh sách mã bài bị trùng.', 'Duplicate problem IDs.'));
            }
            if (!startIso) fail('startAt', t('Cần thời điểm bắt đầu hợp lệ.', 'A valid start time is required.'));
            if (!endIso) {
                fail('endAt', t('Cần thời điểm kết thúc hợp lệ.', 'A valid end time is required.'));
            } else if (startIso) {
                const duration = +new Date(endIso) - +new Date(startIso);
                if (duration <= 0) {
                    fail('endAt', t('Thời điểm kết thúc phải sau thời điểm bắt đầu.', 'End must be after start.'));
                } else if (duration < CONTEST_MIN_DURATION_MS || duration > CONTEST_MAX_DURATION_MS) {
                    fail('endAt', t(
                        'Khoảng thời gian contest phải từ 5 phút đến 30 ngày.',
                        'The contest duration must be between 5 minutes and 30 days.',
                    ));
                }
            }
            if (freezeAt.value && !freezeIso) {
                fail('freezeAt', t('Thời điểm đóng bảng điểm không hợp lệ.', 'Invalid scoreboard freeze time.'));
            } else if (freezeIso && startIso && endIso &&
                (+new Date(freezeIso) < +new Date(startIso) || +new Date(freezeIso) >= +new Date(endIso))) {
                fail('freezeAt', t(
                    'Thời điểm đóng bảng điểm phải nằm trong khoảng contest và trước khi kết thúc.',
                    'The scoreboard freeze time must fall inside the contest window and before the end.',
                ));
            }
            if (!Number.isSafeInteger(penalty) || penalty < 0 || penalty > 120) {
                fail('penalty', t(
                    'Phạt mỗi lượt sai phải là số nguyên từ 0 đến 120.',
                    'Penalty per wrong try must be an integer from 0 to 120.',
                ));
            }
            if (new TextEncoder().encode(description.value).length > 8192) {
                fail('description', t(
                    'Mô tả không được vượt quá 8192 byte.',
                    'Description must not exceed 8192 bytes.',
                ));
            }
            if (firstInvalid) {
                // invalid client-side: never POST
                firstInvalid.focus();
                return;
            }
            submit.disabled = true;
            try {
                const payload = {
                    title: title.value.trim(),
                    description: description.value,
                    problemIds: ids,
                    startAt: startIso,
                    endAt: endIso,
                    penaltyMinutes: penalty,
                };
                if (freezeIso) payload.freezeAt = freezeIso;
                const created = await guardedApi(main, '/contests', payload);
                closeCreationModal();
                notice(t('Contest đã được tạo.', 'Contest created.'));
                onCreated(created);
            } catch (error) {
                const fieldByCode = {
                    INVALID_CONTEST_TITLE: 'title',
                    INVALID_CONTEST_DESCRIPTION: 'description',
                    INVALID_CONTEST_PROBLEMS: 'problemIds',
                    DUPLICATE_CONTEST_PROBLEM: 'problemIds',
                    CONTEST_PROBLEM_UNAVAILABLE: 'problemIds',
                    INVALID_CONTEST_START_AT: 'startAt',
                    INVALID_CONTEST_END_AT: 'endAt',
                    INVALID_CONTEST_WINDOW: 'endAt',
                    INVALID_CONTEST_FREEZE_AT: 'freezeAt',
                    INVALID_CONTEST_FREEZE: 'freezeAt',
                    INVALID_CONTEST_PENALTY: 'penalty',
                    INVALID_CONTEST: 'title',
                    INVALID_JSON: 'title',
                    INVALID_BODY: 'title',
                };
                const message = errorMessage(error);
                formError.textContent = message;
                formError.hidden = false;
                const key = fieldByCode[error?.code];
                if (key && fields[key]) {
                    fail(key, message);
                    fields[key].input.focus();
                }
                notice(message, true);
            } finally {
                submit.disabled = false;
            }
        },
    }, [
        el('p', {
            id: CONTEST_TIME_HINT_ID,
            class: 'cn-result-meta cn-contest-time-hint',
            text: t('Thời gian dùng giờ Việt Nam (UTC+7).', 'Times use Vietnam time (UTC+7).'),
        }),
        el('div', { class: 'cn-contest-form-grid' }, [
            makeField('title', t('Tên contest', 'Contest title'), title),
            makeField('problemIds', t('Mã bài (phân tách bằng dấu phẩy)', 'Problem IDs (comma-separated)'), problemIds),
            makeField('startAt', t('Bắt đầu', 'Starts'), startAt),
            makeField('endAt', t('Kết thúc', 'Ends'), endAt),
            makeField('freezeAt', t('Đóng bảng điểm (tuỳ chọn)', 'Scoreboard freeze (optional)'), freezeAt),
            makeField('penalty', t('Phạt mỗi lượt sai (phút)', 'Penalty per wrong try (minutes)'), penaltyMinutes),
        ]),
        makeField('description', t('Mô tả', 'Description'), description),
        formError,
        el('div', { class: 'cn-form-actions' }, [submit]),
    ]);

    const summary = el('summary', {
        text: t('Tạo contest ACM mới', 'Create a new ACM contest'),
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
    });
    summary.addEventListener('click', (event) => {
        event.preventDefault(); // the details never opens; the modal hosts the form
        openCreationModal({ form, opener: summary, firstField: title });
    });
    return el('details', { class: 'cn-contest-create' }, [summary]);
}

export async function renderContestListView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    closeCreationModal(); // idempotent re-render: never a second modal/listener
    main.replaceChildren(skeleton('table'));
    let data;
    try {
        data = await api('/contests');
    } catch (error) {
        if (!routeActive()) return { dispose() {} };
        // S1: inline empty + Retry instead of a misleading generic boot error
        main.replaceChildren(
            empty(t('Không tải được danh sách contest', 'Could not load contests'), errorMessage(error)),
            button(t('Thử lại', 'Retry'), () => {
                renderContestListView(main, ctx);
            }),
        );
        return { dispose: () => closeCreationModal() };
    }
    if (!routeActive()) return { dispose() {} };
    const section = el('section', { class: 'cn-contest-section' }, [
        el('div', { class: 'cn-page-head' }, [
            el('h1', { text: t('Contest lập trình', 'Programming contests') }),
            el('p', {
                class: 'cn-page-sub',
                text: t(
                    'Thi đấu ACM theo thời gian thực với bảng điểm tự động, đóng băng và hỏi đáp công khai.',
                    'Compete in timed ACM contests with live scoreboards, freeze windows, and clarifications.',
                ),
            }),
        ]),
    ]);
    if (data.items?.length) {
        const stateCounts = { running: 0, upcoming: 0, ended: 0 };
        for (const contest of data.items) {
            if (contest.state === 'running') stateCounts.running += 1;
            else if (contest.state === 'upcoming') stateCounts.upcoming += 1;
            else stateCounts.ended += 1;
        }
        section.append(
            el('div', { class: 'cn-kpi-grid', 'aria-label': t('Tổng quan contest', 'Contest overview') }, [
                el('div', { class: 'cn-kpi-card' }, [
                    el('span', { text: t('Tổng contest', 'Total contests') }),
                    el('strong', { text: String(data.items.length) }),
                ]),
                el('div', { class: 'cn-kpi-card' }, [
                    el('span', { text: t('Đang diễn ra', 'Live now') }),
                    el('strong', { text: String(stateCounts.running) }),
                ]),
                el('div', { class: 'cn-kpi-card' }, [
                    el('span', { text: t('Sắp diễn ra', 'Upcoming') }),
                    el('strong', { text: String(stateCounts.upcoming) }),
                ]),
                el('div', { class: 'cn-kpi-card' }, [
                    el('span', { text: t('Đã kết thúc', 'Ended') }),
                    el('strong', { text: String(stateCounts.ended) }),
                ]),
            ]),
        );
    }
    if (clientState.session?.permissions?.publish) {
        section.append(creationPanel(main, (created) => {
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
                el('a', {
                    class: 'cn-button primary',
                    href: base,
                    text: t('Xem bài tập luyện tập', 'Browse practice problems'),
                }),
            ),
        );
        main.replaceChildren(section);
        return { dispose: () => closeCreationModal() };
    }
    const allContests = Array.isArray(data.items) ? data.items : [];
    const formatDuration = (startAt, endAt) => {
        const diffMs = new Date(endAt).getTime() - new Date(startAt).getTime();
        if (!Number.isFinite(diffMs) || diffMs <= 0) return '—';
        const totalMin = Math.round(diffMs / 60000);
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        if (h >= 24) return `${Math.round(h / 24)}d ${h % 24}h`;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };
    const stateCounts = { running: 0, upcoming: 0, ended: 0 };
    for (const contest of allContests) {
        if (contest.state === 'running') stateCounts.running += 1;
        else if (contest.state === 'upcoming') stateCounts.upcoming += 1;
        else stateCounts.ended += 1;
    }

    let stateFilter = 'all';
    let searchQuery = '';
    const tableHost = el('div');
    const searchInput = el('input', {
        type: 'search',
        class: 'cn-input cn-contest-search',
        placeholder: t('Tìm kỳ thi...', 'Search contests...'),
        'aria-label': t('Tìm kỳ thi', 'Search contests'),
    });
    const tabDefs = [
        { key: 'all', label: `${t('Tất cả', 'All')} (${allContests.length})` },
        { key: 'running', label: `${t('Đang diễn ra', 'Running')} (${stateCounts.running})` },
        { key: 'upcoming', label: `${t('Sắp diễn ra', 'Upcoming')} (${stateCounts.upcoming})` },
        { key: 'ended', label: `${t('Đã kết thúc', 'Ended')} (${stateCounts.ended})` },
    ];
    const tabButtons = tabDefs.map(({ key, label }) => {
        const btn = el('button', {
            type: 'button',
            class: `cn-track-tab${stateFilter === key ? ' active' : ''}`,
            text: label,
            'aria-pressed': String(stateFilter === key),
            onclick: () => {
                stateFilter = key;
                for (const entry of tabButtons) {
                    const active = entry.key === stateFilter;
                    entry.el.classList.toggle('active', active);
                    entry.el.setAttribute('aria-pressed', String(active));
                }
                renderContestTable();
            },
        });
        return { key, el: btn };
    });

    const listToolbar = el('div', { class: 'cn-contest-list-toolbar' }, [
        el('div', { class: 'cn-track-tabs cn-contest-tabs', role: 'group', 'aria-label': t('Lọc trạng thái kỳ thi', 'Filter contest state') }, tabButtons.map((tb) => tb.el)),
        searchInput,
    ]);

    const renderContestTable = () => {
        const q = searchQuery.trim().toLowerCase();
        const filtered = allContests.filter((contest) => {
            if (stateFilter === 'running' && contest.state !== 'running') return false;
            if (stateFilter === 'upcoming' && contest.state !== 'upcoming') return false;
            if (stateFilter === 'ended' && (contest.state === 'running' || contest.state === 'upcoming')) return false;
            if (q && !String(contest.title || '').toLowerCase().includes(q)) return false;
            return true;
        });
        if (!filtered.length) {
            tableHost.replaceChildren(
                empty(
                    t('Không có contest khớp bộ lọc', 'No contests match the filter'),
                    t('Thử đổi tab trạng thái hoặc xóa từ khóa tìm kiếm.', 'Switch state tabs or clear the search query.'),
                    button(t('Xóa bộ lọc', 'Clear filters'), () => {
                        stateFilter = 'all';
                        searchQuery = '';
                        searchInput.value = '';
                        for (const entry of tabButtons) {
                            const active = entry.key === 'all';
                            entry.el.classList.toggle('active', active);
                            entry.el.setAttribute('aria-pressed', String(active));
                        }
                        renderContestTable();
                    }, true),
                ),
            );
            return;
        }
        tableHost.replaceChildren(
            showTable(
                [
                    t('Contest', 'Contest'),
                    t('Trạng thái', 'State'),
                    t('Bắt đầu UTC+7', 'Starts UTC+7'),
                    t('Bài', 'Problems'),
                    t('Thí sinh', 'Participants'),
                    '',
                ],
                filtered.map((contest) => {
                    const actionLabel =
                        contest.state === 'running'
                            ? t('Vào thi →', 'Enter →')
                            : contest.state === 'upcoming'
                              ? t('Chi tiết', 'Details')
                              : t('Bảng điểm', 'Standings');
                    return el('tr', {}, [
                        el('td', {}, [
                            el('a', {
                                class: 'cn-problem-title',
                                href: `${base}/contests/${contest.contestId}`,
                                text: contest.title,
                            }),
                            el('div', { class: 'cn-contest-row-meta' }, [
                                el('span', { class: 'cn-contest-format-tag', text: 'ACM' }),
                                el('span', { text: formatDuration(contest.startAt, contest.endAt) }),
                            ]),
                        ]),
                        el('td', {}, [el('span', { class: `cn-contest-state ${contest.state}`, text: contestStateLabel(contest.state) })]),
                        el('td', { text: formatDateTime(contest.startAt) }),
                        el('td', { text: String(contest.problemIds.length) }),
                        el('td', { text: String(contest.participantCount) }),
                        el('td', { class: 'cn-contest-action-cell' }, [
                            el('a', {
                                class: `cn-button small${contest.state === 'running' ? ' primary' : ''}`,
                                href: `${base}/contests/${contest.contestId}`,
                                text: actionLabel,
                            }),
                        ]),
                    ]);
                }),
            ),
        );
    };

    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderContestTable();
    });

    renderContestTable();
    section.append(listToolbar, tableHost);
    main.replaceChildren(section);
    return { dispose: () => closeCreationModal() };
}

function problemList(detail, ownRow) {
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
                ? el('a', {
                    class: 'cn-contest-problem',
                    href: `${base}/problems/${problem.problemId}`,
                    text: `#${problem.problemId} ${problem.title}`,
                })
                : el('span', {
                    class: 'cn-contest-problem unavailable',
                    text: `#${problem.problemId} ${t('không khả dụng', 'unavailable')}`,
                });
            return el('div', { class: 'cn-contest-problem-item' }, [link, status]);
        }));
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
            const text = cell.solved ? `AC/${cell.attempts}` : cell.attempts ? `-${cell.attempts}` : '—';
            const title = cell.solved
                ? t(`Phạt ${cell.penaltyMinutes} phút`, `${cell.penaltyMinutes} penalty minutes`)
                : cell.nonScoring
                  ? t(`${cell.nonScoring} lượt không tính phạt`, `${cell.nonScoring} non-scoring submissions`)
                  : '';
            const ariaLabel = title || (cell.solved
                ? t('Đã giải', 'Solved')
                : cell.attempts
                  ? t('Chưa giải', 'Not solved')
                  : t('Chưa nộp', 'Not submitted'));
            return el('td', {}, [
                el('span', {
                    class: `cn-score-cell${cell.solved ? ' solved' : cell.attempts ? ' attempted' : ''}`,
                    text,
                    title,
                    'aria-label': ariaLabel,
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
            `Bảng điểm được tính lại từ ${board.projection.authoritativeRecords} bài nộp đã hoàn tất.`,
            `Recomputed from ${board.projection.authoritativeRecords} finished submissions.`,
        ),
    });
}

function durationText(ms) {
    const clamped = Math.max(0, ms);
    const totalSeconds = Math.ceil(clamped / 1000);
    if (totalSeconds < 60) return `${totalSeconds}s`;
    const totalMinutes = Math.ceil(totalSeconds / 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

/**
 * Contest countdown and window progress are anchored to the `serverNow`
 * instant the payload carries (U8): the skew against the device clock is
 * measured once and re-added on every tick, so a wrong device clock cannot move
 * a deadline. A payload without a usable instant falls back to the device clock
 * rather than freezing the display.
 */
function contestCountdown(detail, stops) {
    const node = el('span', { class: 'cn-countdown' });
    const offsetMs = serverClockOffset(detail?.serverNow, Date.now());
    const starts = +new Date(detail.startAt);
    const ends = +new Date(detail.endAt);
    const scheduled = Number.isFinite(starts) && Number.isFinite(ends);
    let lastText = null;
    const update = () => {
        const now = Date.now() + offsetMs;
        let text;
        if (!scheduled) {
            text = t('Chưa có lịch contest', 'No contest schedule');
        } else if (now < starts) {
            text = t(`Bắt đầu sau ${durationText(starts - now)}`, `Starts in ${durationText(starts - now)}`);
        } else {
            const remaining = countdown(now, ends);
            text = t(remaining.textVi, remaining.textEn);
        }
        // P8: only touch the DOM when the rendered value actually changed
        if (text !== lastText) {
            node.textContent = text;
            lastText = text;
        }
    };
    update();
    stops.push(selfCleaningInterval(update, 1000, node));
    return node;
}

function freezeNotice(board) {
    if (!board.frozen) return null;
    return el('p', {
        class: 'cn-contest-freeze',
        text: t(
            `Bảng điểm công khai đang đóng tại ${formatDateTime(board.cutoffAt)}.`,
            `The public scoreboard is frozen at ${formatDateTime(board.cutoffAt)}.`,
        ),
    });
}

function windowProgress(detail, stops) {
    const offsetMs = serverClockOffset(detail?.serverNow, Date.now());
    const starts = +new Date(detail.startAt);
    const ends = +new Date(detail.endAt);
    const scheduled = Number.isFinite(starts) && Number.isFinite(ends) && ends > starts;
    const bar = el('progress', {
        class: 'cn-contest-progress',
        max: 100,
        value: 0,
        'aria-label': t('Tiến độ thời gian của contest', 'Contest time progress'),
    });
    const text = el('span', { class: 'cn-contest-progress-text', text: '' });
    let lastPct = -1;
    const update = () => {
        if (!scheduled) {
            if (lastPct !== 0) {
                lastPct = 0;
                bar.value = 0;
                text.textContent = t('Chưa có lịch contest', 'No contest schedule');
            }
            return;
        }
        const now = Date.now() + offsetMs;
        const total = Math.max(1, ends - starts);
        const pct = Math.max(0, Math.min(100, Math.round(((now - starts) / total) * 100)));
        if (pct !== lastPct) {
            lastPct = pct;
            bar.value = pct;
            text.textContent = pct >= 100
                ? t('Đã hết thời gian contest', 'The contest window has elapsed')
                : t(`Đã qua ${pct}% thời gian contest`, `${pct}% of the contest window has elapsed`);
        }
    };
    update();
    stops.push(selfCleaningInterval(update, 1000, bar));
    return el('div', { class: 'cn-contest-progress-wrap' }, [
        el('p', { class: 'cn-result-meta', text: t('Tiến độ thời gian', 'Time progress') }),
        bar,
        text,
    ]);
}

function lobbyTabs(panels, initialId = null) {
    const tablist = el('div', {
        class: 'cn-track-tabs cn-contest-tabs',
        role: 'tablist',
        'aria-label': t('Khu vực của contest', 'Contest sections'),
    });
    const buttons = [];
    let active = Math.max(0, panels.findIndex((panel) => panel.id === initialId));
    const select = (index, { focus = false } = {}) => {
        active = ((index % panels.length) + panels.length) % panels.length;
        panels.forEach((panel, i) => {
            const on = i === active;
            buttons[i].classList.toggle('active', on);
            buttons[i].setAttribute('aria-selected', String(on));
            buttons[i].tabIndex = on ? 0 : -1;
            panelNodes[i].hidden = !on;
            if (on) {
                panel.node.scrollIntoView({
                    block: 'nearest',
                    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                });
            }
        });
        if (focus) buttons[active].focus();
    };
    panels.forEach((panel, i) => {
        const btn = el('button', {
            type: 'button',
            role: 'tab',
            id: `cn-contest-tab-${panel.id}`,
            class: `cn-track-tab${i === active ? ' active' : ''}`,
            tabindex: i === active ? '0' : '-1',
            'aria-selected': String(i === active),
            'aria-controls': `cn-contest-panel-${panel.id}`,
            'data-panel-id': panel.id,
            text: panel.label,
            onclick: () => select(i),
        });
        btn.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                select(active + 1, { focus: true });
            } else if (event.key === 'ArrowLeft') {
                event.preventDefault();
                select(active - 1, { focus: true });
            } else if (event.key === 'Home') {
                event.preventDefault();
                select(0, { focus: true });
            } else if (event.key === 'End') {
                event.preventDefault();
                select(panels.length - 1, { focus: true });
            }
        });
        buttons.push(btn);
        tablist.append(btn);
    });
    const panelNodes = panels.map((panel) => {
        const node = el('div', {
            role: 'tabpanel',
            id: `cn-contest-panel-${panel.id}`,
            'aria-labelledby': `cn-contest-tab-${panel.id}`,
            class: 'cn-contest-panel',
            tabindex: '0',
        }, [panel.node]);
        node.hidden = panel.id !== panels[active]?.id;
        return node;
    });
    return { tablist, panelNodes };
}

function clarificationCard(item, canManage, contestId, rerender, main) {
    const children = [
        el('div', { class: 'cn-clarification-meta' }, [
            el('span', {
                class: `cn-clarification-kind ${item.kind}`,
                text: item.kind === 'announcement' ? t('Thông báo', 'Announcement') : t('Hỏi đáp', 'Question'),
            }),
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
        const answer = el('textarea', {
            class: 'cn-input cn-clarification-input',
            rows: 2,
            maxlength: 2000,
            placeholder: t('Trả lời công khai…', 'Public answer…'),
            'aria-label': t('Trả lời công khai', 'Public answer'),
        });
        const submitAnswer = el('button', { class: 'cn-button small', type: 'submit', text: t('Trả lời', 'Answer') });
        const answerError = el('p', {
            class: 'cn-field-error',
            id: uid('cn-clarification-answer-error'),
            role: 'alert',
            hidden: true,
        });
        const clearAnswerError = () => {
            answer.removeAttribute('aria-invalid');
            answer.removeAttribute('aria-describedby');
            answerError.textContent = '';
            answerError.hidden = true;
        };
        const showAnswerError = (message) => {
            answer.setAttribute('aria-invalid', 'true');
            answer.setAttribute('aria-describedby', answerError.id);
            answerError.textContent = message;
            answerError.hidden = false;
        };
        answer.addEventListener('input', clearAnswerError);
        let submittingAnswer = false;
        children.push(el('form', {
            class: 'cn-clarification-answer-form',
            onsubmit: async (event) => {
                event.preventDefault();
                if (submittingAnswer) return;
                clearAnswerError();
                const text = answer.value.trim();
                if (!text) {
                    showAnswerError(t('Câu trả lời không được để trống.', 'Answer must not be empty.'));
                    answer.focus();
                    return;
                }
                submittingAnswer = true;
                submitAnswer.disabled = true;
                try {
                    await guardedApi(main, `/contests/${contestId}/clarifications/${item._id}/answer`, { answer: text });
                    notice(t('Đã gửi câu trả lời.', 'Answer published.'));
                    await rerender();
                } catch (error) {
                    submittingAnswer = false;
                    submitAnswer.disabled = false;
                    const message = errorMessage(error);
                    showAnswerError(message);
                    notice(message, true);
                }
            },
        }, [
            answer,
            answerError,
            submitAnswer,
        ]));
    }
    return el('article', { class: 'cn-clarification-card' }, children);
}

function clarificationsPanel(main, contestId, data, rerender) {
    const section = el('section', { class: 'cn-clarifications' }, [
        el('h2', { text: t('Giải đáp', 'Clarifications') }),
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
            placeholder: t('Nhập câu hỏi công khai cho ban tổ chức…', 'Ask contest staff a public question…'),
            'aria-label': t('Đặt câu hỏi công khai cho ban tổ chức', 'Ask contest staff a public question'),
        });
        const kind = select(
            [
                ['question', t('Câu hỏi', 'Question')],
                ['announcement', t('Thông báo', 'Announcement')],
            ],
            'question',
            t('Loại giải đáp', 'Clarification type'),
        );
        const submitClarification = el('button', { class: 'cn-button primary', type: 'submit', text: t('Gửi giải đáp', 'Post clarification') });
        const questionError = el('p', {
            class: 'cn-field-error',
            id: uid('cn-clarification-question-error'),
            role: 'alert',
            hidden: true,
        });
        const clearQuestionError = () => {
            body.removeAttribute('aria-invalid');
            body.removeAttribute('aria-describedby');
            questionError.textContent = '';
            questionError.hidden = true;
        };
        const showQuestionError = (message) => {
            body.setAttribute('aria-invalid', 'true');
            body.setAttribute('aria-describedby', questionError.id);
            questionError.textContent = message;
            questionError.hidden = false;
        };
        body.addEventListener('input', clearQuestionError);
        let submittingClarification = false;
        section.append(el('form', {
            class: 'cn-clarification-form',
            onsubmit: async (event) => {
                event.preventDefault();
                if (submittingClarification) return;
                clearQuestionError();
                const text = body.value.trim();
                if (!text) {
                    showQuestionError(t(
                        'Nội dung giải đáp không được để trống.',
                        'Clarification body must not be empty.',
                    ));
                    body.focus();
                    return;
                }
                submittingClarification = true;
                submitClarification.disabled = true;
                try {
                    await guardedApi(main, `/contests/${contestId}/clarifications`, {
                        body: text,
                        kind: data.canManage ? kind.value : 'question',
                    });
                    notice(t('Đã gửi giải đáp.', 'Clarification published.'));
                    await rerender();
                } catch (error) {
                    submittingClarification = false;
                    submitClarification.disabled = false;
                    const message = errorMessage(error);
                    showQuestionError(message);
                    notice(message, true);
                }
            },
        }, [
            el('div', {
                class: `cn-clarification-compose${data.canManage ? '' : ' single'}`,
            }, [body, ...(data.canManage ? [kind] : [])]),
            questionError,
            submitClarification,
        ]));
    }
    if (!data.items?.length) {
        section.append(empty(
            t('Chưa có giải đáp', 'No clarifications yet'),
            t('Thông báo và câu trả lời của ban tổ chức sẽ xuất hiện tại đây.', 'Contest announcements and staff answers will appear here.'),
        ));
    } else {
        section.append(el('div', { class: 'cn-clarification-list' },
            data.items.map((item) => clarificationCard(item, data.canManage, contestId, rerender, main))));
    }
    return section;
}

export async function renderContestDetailView(
    main,
    contestId,
    ctx,
    lifecycle = { disposed: false, stops: [] },
) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (lifecycle.disposed || !routeActive()) return { dispose() {} };
    const stops = [];
    lifecycle.stops = stops;
    let disposed = false;
    const live = () => !disposed && !lifecycle.disposed && routeActive();
    const stopOwn = () => {
        disposed = true;
        stopStops(lifecycle.stops);
    };
    const rerender = () => {
        if (!live()) return Promise.resolve();
        stopStops(lifecycle.stops);
        return renderContestDetailView(main, contestId, ctx, lifecycle);
    };
    const previousTabId = main.querySelector?.('.cn-contest-tabs [role="tab"][aria-selected="true"]')?.getAttribute('data-panel-id') || null;
    main.replaceChildren(skeleton('block'));
    const initialController = new AbortController();
    stops.push(() => initialController.abort());
    const initialSignal = initialController.signal;
    let detail;
    let board;
    let clarifications;
    try {
        [detail, board, clarifications] = await Promise.all([
            api(`/contests/${contestId}`, undefined, { signal: initialSignal }),
            api(`/contests/${contestId}/scoreboard`, undefined, { signal: initialSignal }),
            api(`/contests/${contestId}/clarifications`, undefined, { signal: initialSignal }),
        ]);
    } catch (error) {
        if (!live() || initialSignal.aborted) return { dispose: stopOwn };
        if (!live()) return { dispose: stopOwn };
        // S1: inline empty + Retry
        main.replaceChildren(
            empty(t('Không tải được contest', 'Could not load the contest'), errorMessage(error)),
            button(t('Thử lại', 'Retry'), () => {
                renderContestDetailView(main, contestId, ctx, lifecycle);
            }),
        );
        return {
            dispose() {
                lifecycle.disposed = true;
                stopOwn();
            },
        };
    }
    if (!live()) return { dispose: stopOwn };
    document.title = `${detail.title} — CodeNavi`;
    const section = el('section', { class: 'cn-contest-section' });
    // R6: back link to the contest list (in-place routed)
    section.append(el('a', {
        class: 'cn-back-link',
        href: `${base}/contests`,
        text: t('← Danh sách contest', '← Contest list'),
    }));
    const actions = el('div', { class: 'cn-contest-actions' });
    if (!clientState.session?.user && detail.state !== 'ended' && detail.state !== 'archived') {
        actions.append(el('a', {
            class: 'cn-button primary',
            href: `${base}/account?next=${encodeURIComponent(`/contests/${contestId}`)}`,
            text: t('Đăng nhập để đăng ký', 'Sign in to register'),
        }));
    }
    if (clientState.session?.user && !detail.registered && detail.state !== 'ended') {
        const register = button(t('Đăng ký thi', 'Register'), async () => {
            if (register.disabled) return;
            register.disabled = true;
            try {
                await guardedApi(main, `/contests/${contestId}/register`, {});
                if (!live()) return;
                notice(t('Bạn đã đăng ký contest.', 'You are registered.'));
                await rerender();
            } catch (error) {
                if (!live()) return;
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
        const archive = button(t('Lưu trữ contest', 'Archive contest'), async () => {
            if (archive.disabled) return;
            archive.disabled = true;
            try {
                await guardedApi(main, `/contests/${contestId}/archive`, {});
                if (!live()) return;
                notice(t('Contest đã được lưu trữ.', 'Contest archived.'));
                location.href = `${base}/contests`;
            } catch (error) {
                if (!live()) return;
                notice(errorMessage(error), true);
                archive.disabled = false;
            }
        });
        actions.append(archive);
    }

    const ownRow = board.rows.find((row) => clientState.session?.user && row.uid === clientState.session.user.id) || null;

    const participantNode = el('span', {
        text: t(`${detail.participantCount} thí sinh`, `${detail.participantCount} participants`),
    });
    const hero = el('div', { class: 'cn-contest-hero' }, [
        el('div', {}, [
            el('h1', { text: detail.title }),
            el('div', { class: 'cn-contest-meta' }, [
                el('span', { class: `cn-contest-state ${detail.state}`, text: contestStateLabel(detail.state) }),
                el('span', { text: `${formatDateTime(detail.startAt)} → ${formatDateTime(detail.endAt)}` }),
                participantNode,
                el('span', { text: t(`Phạt ${detail.penaltyMinutes} phút/lượt sai`, `${detail.penaltyMinutes} penalty minutes per wrong try`) }),
                contestCountdown(detail, stops),
            ]),
        ]),
        actions,
    ]);
    const overviewNode = el('div', {}, [
        hero,
        ...(detail.description ? [markdown(detail.description)] : []),
        windowProgress(detail, stops),
    ]);
    const problemsNode = el('div', {}, [
        el('h2', { text: t('Bài thi', 'Contest problems') }),
        problemList(detail, ownRow),
    ]);
    const freezeHost = el('div', {}, [freezeNotice(board)].filter(Boolean));
    const scoreboardHost = el('div', {}, [scoreboardTable(detail, board), projectionMeta(board)]);
    const scoreboardNode = el('div', {}, [
        freezeHost,
        el('h2', { text: t('Bảng điểm', 'Scoreboard') }),
        scoreboardHost,
    ]);
    const clarificationsNode = clarificationsPanel(main, contestId, clarifications, rerender);

    const tabs = lobbyTabs([
        { id: 'overview', label: t('Tổng quan', 'Overview'), node: overviewNode },
        { id: 'problems', label: t('Bài thi', 'Problems'), node: problemsNode },
        { id: 'scoreboard', label: t('Bảng điểm', 'Scoreboard'), node: scoreboardNode },
        { id: 'clarifications', label: t('Giải đáp', 'Clarifications'), node: clarificationsNode },
    ], previousTabId);
    section.append(tabs.tablist, ...tabs.panelNodes);

    if (!live()) return { dispose: stopOwn };
    main.replaceChildren(section);
    if (detail.state === 'running' || detail.state === 'upcoming') {
        let pollInFlight = false;
        let pollController = null;
        let stopPolling = null;
        stops.push(() => {
            pollController?.abort();
            pollController = null;
        });
        const tick = async () => {
            if (!live()) {
                stopPolling?.();
                return;
            }
            if (document.hidden || clientState.sessionInvalid || pollInFlight) return;
            pollInFlight = true;
            const controller = new AbortController();
            pollController = controller;
            try {
                const [freshDetail, next] = await Promise.all([
                    api(`/contests/${contestId}`, undefined, { signal: controller.signal }),
                    api(`/contests/${contestId}/scoreboard`, undefined, { signal: controller.signal }),
                ]);
                if (
                    !live() ||
                    controller.signal.aborted ||
                    clientState.sessionInvalid ||
                    !scoreboardHost.isConnected
                ) {
                    return;
                }
                if (
                    freshDetail.state !== detail.state ||
                    freshDetail.registered !== detail.registered ||
                    freshDetail.canManage !== detail.canManage
                ) {
                    await rerender();
                    return;
                }
                participantNode.textContent = t(
                    `${next.participantCount} thí sinh`,
                    `${next.participantCount} participants`,
                );
                freezeHost.replaceChildren(...[freezeNotice(next)].filter(Boolean));
                scoreboardHost.replaceChildren(scoreboardTable(freshDetail, next), projectionMeta(next));
            } catch (error) {
                if (error?.name === 'AbortError' || controller.signal.aborted) return;
                /* polling retries on the next tick */
            } finally {
                if (pollController === controller) pollController = null;
                pollInFlight = false;
            }
        };
        stopPolling = selfCleaningInterval(tick, 20000, scoreboardHost);
        stops.push(stopPolling);
    }
    return {
        dispose() {
            lifecycle.disposed = true;
            stopOwn();
        },
    };
}
