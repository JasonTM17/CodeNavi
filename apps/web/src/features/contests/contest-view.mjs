import {
    el,
    button,
    empty,
    showTable,
    notice,
    markdown,
    formatDateTime,
    skeleton,
    selfCleaningInterval,
} from '../../core/ui/dom.mjs';
import { t, errorMessage } from '../../core/i18n/i18n.mjs';
import { api, base, clientState, guardedApi } from '../../core/http/api.mjs';
import { fetchProblemCached } from '../../core/http/catalog-cache.mjs';
import { navigateTo } from '../../core/router/navigation.mjs';
import { countdown, serverClockOffset } from '../../domain/server-time.mjs';
import { contestStateLabel, stopStops, durationText } from './contest-time.mjs';
import { closeCreationModal, creationPanel } from './contest-creation-modal.mjs';
import { problemList, scoreboardTable, lobbyTabs, clarificationsPanel } from './contest-clarifications.mjs';
import { contestEntryAllowed, createContestSubmitButton, createContestSubmitController } from './contest-submit.mjs';

export function projectionRecordCount(board) {
    const authoritative = Number(board?.projection?.authoritativeRecords);
    return Number.isFinite(authoritative) ? authoritative : null;
}

function projectionMeta(board) {
    const count = projectionRecordCount(board);
    return el('p', {
        class: 'cn-result-meta',
        text: count === null
            ? t('Bảng điểm được tính lại từ các bài nộp đã hoàn tất.', 'Recomputed from finished submissions.')
            : t(
                `Bảng điểm được tính lại từ ${count} bài nộp đã hoàn tất.`,
                `Recomputed from ${count} finished submissions.`,
            ),
    });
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

/** Server-clock anchored countdown (U8): never trusts device clock directly. */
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
        if (!scheduled) text = t('Chưa có lịch contest', 'No contest schedule');
        else if (now < starts) text = t(`Bắt đầu sau ${durationText(starts - now)}`, `Starts in ${durationText(starts - now)}`);
        else text = t(countdown(now, ends).textVi, countdown(now, ends).textEn);
        if (text !== lastText) { node.textContent = text; lastText = text; }
    };
    update();
    stops.push(selfCleaningInterval(update, 1000, node));
    return node;
}

function windowProgress(detail, stops) {
    const offsetMs = serverClockOffset(detail?.serverNow, Date.now());
    const starts = +new Date(detail.startAt);
    const ends = +new Date(detail.endAt);
    const scheduled = Number.isFinite(starts) && Number.isFinite(ends) && ends > starts;
    const bar = el('progress', { class: 'cn-contest-progress', max: 100, value: 0, 'aria-label': t('Tiến độ thời gian của contest', 'Contest time progress') });
    const text = el('span', { class: 'cn-contest-progress-text', text: '' });
    let lastPct = -1;
    const update = () => {
        if (!scheduled) {
            if (lastPct !== 0) { lastPct = 0; bar.value = 0; text.textContent = t('Chưa có lịch contest', 'No contest schedule'); }
            return;
        }
        const now = Date.now() + offsetMs;
        const pct = Math.max(0, Math.min(100, Math.round(((now - starts) / Math.max(1, ends - starts)) * 100)));
        if (pct !== lastPct) {
            lastPct = pct; bar.value = pct;
            text.textContent = pct >= 100 ? t('Đã hết thời gian contest', 'The contest window has elapsed') : t(`Đã qua ${pct}% thời gian contest`, `${pct}% of the contest window has elapsed`);
        }
    };
    update();
    stops.push(selfCleaningInterval(update, 1000, bar));
    return el('div', { class: 'cn-contest-progress-wrap' }, [el('p', { class: 'cn-result-meta', text: t('Tiến độ thời gian', 'Time progress') }), bar, text]);
}

export async function renderContestListView(main, ctx) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (!routeActive()) return { dispose() {} };
    closeCreationModal();
    main.replaceChildren(skeleton('table'));
    let data;
    try { data = await api('/contests', undefined, { signal: ctx?.signal }); }
    catch (error) {
        if (!routeActive()) return { dispose() {} };
        main.replaceChildren(empty(t('Không tải được danh sách contest', 'Could not load contests'), errorMessage(error)), button(t('Thử lại', 'Retry'), () => renderContestListView(main, ctx)));
        return { dispose: () => closeCreationModal() };
    }
    if (!routeActive()) return { dispose() {} };

    const allContests = Array.isArray(data.items) ? data.items : [];
    const stateCounts = { running: 0, upcoming: 0, ended: 0 };
    for (const c of allContests) stateCounts[c.state === 'running' ? 'running' : c.state === 'upcoming' ? 'upcoming' : 'ended'] += 1;

    const section = el('section', { class: 'cn-contest-section' }, [
        el('div', { class: 'cn-page-head' }, [
            el('h1', { text: t('Contest lập trình', 'Programming contests') }),
            el('p', { class: 'cn-page-sub', text: t('Thi đấu theo thời gian thực với bảng điểm tự động, đóng băng và hỏi đáp công khai.', 'Compete in timed contests with live scoreboards, freeze windows, and clarifications.') }),
        ]),
    ]);
    if (allContests.length) {
        section.append(el('div', { class: 'cn-kpi-grid', 'aria-label': t('Tổng quan contest', 'Contest overview') }, [
            [t('Tổng contest', 'Total contests'), allContests.length],
            [t('Đang diễn ra', 'Live now'), stateCounts.running],
            [t('Sắp diễn ra', 'Upcoming'), stateCounts.upcoming],
            [t('Đã kết thúc', 'Ended'), stateCounts.ended],
        ].map(([label, val]) => el('div', { class: 'cn-kpi-card' }, [el('span', { text: label }), el('strong', { text: String(val) })]))));
    }
    if (clientState.session?.permissions?.publish) section.append(creationPanel(main, (created) => { navigateTo(`${base}/contests/${created.contestId}`); }));
    if (!allContests.length) {
        section.append(empty(t('Chưa có contest nào', 'No contests yet'), t('Người có quyền xuất bản có thể tạo contest từ các bài đã public.', 'A publisher can create a contest from public problems.'), el('a', { class: 'cn-button primary', href: base, text: t('Xem bài tập luyện tập', 'Browse practice problems') })));
        main.replaceChildren(section);
        return { dispose: () => closeCreationModal() };
    }

    const formatDuration = (startAt, endAt) => {
        const diffMs = new Date(endAt).getTime() - new Date(startAt).getTime();
        if (!Number.isFinite(diffMs) || diffMs <= 0) return '—';
        const totalMin = Math.round(diffMs / 60000);
        const h = Math.floor(totalMin / 60);
        return h >= 24 ? `${Math.round(h / 24)}d ${h % 24}h` : `${String(h).padStart(2, '0')}:${String(totalMin % 60).padStart(2, '0')}`;
    };

    let stateFilter = 'all';
    let searchQuery = '';
    const tableHost = el('div', { class: 'cn-contest-list' });
    const searchInput = el('input', { type: 'search', class: 'cn-input cn-contest-search', placeholder: t('Tìm kỳ thi...', 'Search contests...'), 'aria-label': t('Tìm kỳ thi', 'Search contests') });
    const tabButtons = [
        ['all', `${t('Tất cả', 'All')} (${allContests.length})`],
        ['running', `${t('Đang diễn ra', 'Running')} (${stateCounts.running})`],
        ['upcoming', `${t('Sắp diễn ra', 'Upcoming')} (${stateCounts.upcoming})`],
        ['ended', `${t('Đã kết thúc', 'Ended')} (${stateCounts.ended})`],
    ].map(([key, label]) => {
        const btn = el('button', {
            type: 'button', class: `cn-track-tab${stateFilter === key ? ' active' : ''}`, text: label, 'aria-pressed': String(stateFilter === key),
            onclick: () => {
                stateFilter = key;
                for (const entry of tabButtons) { entry.el.classList.toggle('active', entry.key === key); entry.el.setAttribute('aria-pressed', String(entry.key === key)); }
                renderContestTable();
            },
        });
        return { key, el: btn };
    });

    const renderContestTable = () => {
        const q = searchQuery.trim().toLowerCase();
        const filtered = allContests.filter((c) => {
            if (stateFilter === 'running' && c.state !== 'running') return false;
            if (stateFilter === 'upcoming' && c.state !== 'upcoming') return false;
            if (stateFilter === 'ended' && (c.state === 'running' || c.state === 'upcoming')) return false;
            return !q || String(c.title || '').toLowerCase().includes(q);
        });
        if (!filtered.length) {
            tableHost.replaceChildren(empty(t('Không có contest khớp bộ lọc', 'No contests match the filter'), t('Thử đổi tab trạng thái hoặc xóa từ khóa tìm kiếm.', 'Switch state tabs or clear the search query.'), button(t('Xóa bộ lọc', 'Clear filters'), () => {
                stateFilter = 'all'; searchQuery = ''; searchInput.value = '';
                for (const entry of tabButtons) { entry.el.classList.toggle('active', entry.key === 'all'); entry.el.setAttribute('aria-pressed', String(entry.key === 'all')); }
                renderContestTable();
            }, true)));
            return;
        }
        const headers = [t('Kỳ thi', 'Contest'), t('Trạng thái', 'State'), t('Bắt đầu UTC+7', 'Starts UTC+7'), t('Bài', 'Problems'), t('Thí sinh', 'Participants'), ''];
        tableHost.replaceChildren(showTable(
            headers,
            filtered.map((contest) => el('tr', {}, [
                el('td', {}, [el('a', { class: 'cn-problem-title', href: `${base}/contests/${contest.contestId}`, text: contest.title }), el('div', { class: 'cn-contest-row-meta' }, [el('span', { class: 'cn-contest-format-tag', text: String(contest.scoring || 'acm').toUpperCase() }), el('span', { text: formatDuration(contest.startAt, contest.endAt) })])]),
                el('td', {}, [el('span', { class: `cn-contest-state ${contest.state}`, text: contestStateLabel(contest.state) })]),
                el('td', { 'data-label': headers[2], text: formatDateTime(contest.startAt) }),
                el('td', { 'data-label': headers[3], text: String(contest.problemIds?.length ?? 0) }),
                el('td', { 'data-label': headers[4], text: String(contest.participantCount) }),
                el('td', { class: 'cn-contest-action-cell' }, [el('a', { class: `cn-button small${contest.state === 'running' ? ' primary' : ''}`, href: `${base}/contests/${contest.contestId}`, text: contest.state === 'running' ? t('Vào thi →', 'Enter →') : contest.state === 'upcoming' ? t('Chi tiết', 'Details') : t('Bảng điểm', 'Standings') })]),
            ])),
        ));
    };
    searchInput.addEventListener('input', () => { searchQuery = searchInput.value; renderContestTable(); });
    renderContestTable();
    section.append(el('div', { class: 'cn-contest-list-toolbar' }, [el('div', { class: 'cn-track-tabs cn-contest-tabs', role: 'group', 'aria-label': t('Lọc trạng thái kỳ thi', 'Filter contest state') }, tabButtons.map((tb) => tb.el)), searchInput]), tableHost);
    main.replaceChildren(section);
    return { dispose: () => closeCreationModal() };
}

export async function renderContestDetailView(main, contestId, ctx, lifecycle = { disposed: false, stops: [] }) {
    const routeActive = () => !ctx || typeof ctx.isCurrent !== 'function' || ctx.isCurrent();
    if (lifecycle.disposed || !routeActive()) return { dispose() {} };
    const stops = [];
    lifecycle.stops = stops;
    let disposed = false;
    const live = () => !disposed && !lifecycle.disposed && routeActive();
    const stopOwn = () => { disposed = true; stopStops(lifecycle.stops); };
    const rerender = () => (!live() ? Promise.resolve() : (stopStops(lifecycle.stops), renderContestDetailView(main, contestId, ctx, lifecycle)));
    const previousTabId = main.querySelector?.('.cn-contest-tabs [role="tab"][aria-selected="true"]')?.getAttribute('data-panel-id') || null;
    main.replaceChildren(skeleton('block'));
    const initialController = new AbortController();
    stops.push(() => initialController.abort());
    let detail; let board; let clarifications;
    try {
        [detail, board, clarifications] = await Promise.all([
            api(`/contests/${contestId}`, undefined, { signal: initialController.signal }),
            api(`/contests/${contestId}/scoreboard`, undefined, { signal: initialController.signal }),
            api(`/contests/${contestId}/clarifications`, undefined, { signal: initialController.signal }),
        ]);
    } catch (error) {
        if (!live() || initialController.signal.aborted) return { dispose: stopOwn };
        main.replaceChildren(empty(t('Không tải được contest', 'Could not load the contest'), errorMessage(error)), button(t('Thử lại', 'Retry'), () => renderContestDetailView(main, contestId, ctx, lifecycle)));
        return { dispose() { lifecycle.disposed = true; stopOwn(); } };
    }
    if (!live()) return { dispose: stopOwn };
    document.title = `${detail.title} — CodeNavi`;
    const section = el('section', { class: 'cn-contest-section' }, [el('a', { class: 'cn-back-link', href: `${base}/contests`, text: t('← Danh sách contest', '← Contest list') })]);
    const actions = el('div', { class: 'cn-contest-actions' });
    if (!clientState.session?.user && detail.state !== 'ended' && detail.state !== 'archived') actions.append(el('a', { class: 'cn-button primary', href: `${base}/account?next=${encodeURIComponent(`/contests/${contestId}`)}`, text: t('Đăng nhập để đăng ký', 'Sign in to register') }));
    if (clientState.session?.user && !detail.registered && detail.state !== 'ended') {
        const register = button(t('Đăng ký thi', 'Register'), async () => {
            if (register.disabled) return; register.disabled = true;
            try { await guardedApi(main, `/contests/${contestId}/register`, {}); if (!live()) return; notice(t('Bạn đã đăng ký contest.', 'You are registered.')); await rerender(); }
            catch (error) { if (!live()) return; notice(errorMessage(error), true); register.disabled = false; }
        }, true);
        actions.append(register);
    }
    if (detail.registered) actions.append(el('span', { class: 'cn-contest-state running', text: t('Đã đăng ký', 'Registered') }));
    if (detail.canManage && detail.state !== 'archived') {
        const archive = button(t('Lưu trữ contest', 'Archive contest'), async () => {
            if (archive.disabled) return; archive.disabled = true;
            try { await guardedApi(main, `/contests/${contestId}/archive`, {}); if (!live()) return; notice(t('Contest đã được lưu trữ.', 'Contest archived.')); navigateTo(`${base}/contests`); }
            catch (error) { if (!live()) return; notice(errorMessage(error), true); archive.disabled = false; }
        });
        actions.append(archive);
    }

    const ownRow = board.rows.find((row) => clientState.session?.user && row.uid === clientState.session.user.id) || null;
    // A13: a contest entry is a real submission on the contest route. The
    // scoreboard has no local verdict to invent, so an accepted entry only
    // triggers the same poller the tab already runs.
    let refreshBoard = () => {};
    const submitController = createContestSubmitController({
        contestId,
        getSession: () => clientState.session,
        apiFn: (path, body) => guardedApi(main, path, body),
        fetchProblem: (problemId) => fetchProblemCached(problemId, { force: true }),
        onAccepted: ({ recordId }) => {
            if (!live()) return;
            notice(t(`Đã nhận bài nộp ${recordId} cho contest. Bảng điểm sẽ cập nhật.`, `Contest entry ${recordId} accepted. The scoreboard will update.`));
            refreshBoard();
        },
        onMessage: (message, isError) => { if (live()) notice(message, isError); },
    });
    const participantNode = el('span', { text: t(`${detail.participantCount} thí sinh`, `${detail.participantCount} participants`) });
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
    const freezeHost = el('div', {}, [freezeNotice(board)].filter(Boolean));
    const scoreboardHost = el('div', {}, [scoreboardTable(detail, board), projectionMeta(board)]);
    const tabs = lobbyTabs([
        { id: 'overview', label: t('Tổng quan', 'Overview'), node: el('div', {}, [hero, ...(detail.description ? [markdown(detail.description)] : []), windowProgress(detail, stops)]) },
        { id: 'problems', label: t('Bài thi', 'Problems'), node: el('div', {}, [
            el('h2', { text: t('Bài thi', 'Contest problems') }),
            problemList(detail, ownRow, {
                problemAction: (problem) => (contestEntryAllowed(detail, problem)
                    ? createContestSubmitButton({ problem, submit: (row) => submitController.submit(row) })
                    : null),
            }),
        ]) },
        { id: 'scoreboard', label: t('Bảng điểm', 'Scoreboard'), node: el('div', {}, [freezeHost, el('h2', { text: t('Bảng điểm', 'Scoreboard') }), scoreboardHost]) },
        { id: 'clarifications', label: t('Giải đáp', 'Clarifications'), node: clarificationsPanel(main, contestId, clarifications, rerender) },
    ], previousTabId);
    section.append(tabs.tablist, ...tabs.panelNodes);
    if (!live()) return { dispose: stopOwn };
    main.replaceChildren(section);

    if (detail.state === 'running' || detail.state === 'upcoming') {
        let pollInFlight = false; let pollController = null; let stopPolling = null;
        stops.push(() => { pollController?.abort(); pollController = null; });
        const tick = async () => {
            if (!live()) { stopPolling?.(); return; }
            if (document.hidden || clientState.sessionInvalid || pollInFlight) return;
            pollInFlight = true;
            const controller = new AbortController();
            pollController = controller;
            try {
                const [freshDetail, next] = await Promise.all([
                    api(`/contests/${contestId}`, undefined, { signal: controller.signal }),
                    api(`/contests/${contestId}/scoreboard`, undefined, { signal: controller.signal }),
                ]);
                if (!live() || controller.signal.aborted || clientState.sessionInvalid || !scoreboardHost.isConnected) return;
                if (freshDetail.state !== detail.state || freshDetail.registered !== detail.registered || freshDetail.canManage !== detail.canManage) { await rerender(); return; }
                participantNode.textContent = t(`${next.participantCount} thí sinh`, `${next.participantCount} participants`);
                freezeHost.replaceChildren(...[freezeNotice(next)].filter(Boolean));
                scoreboardHost.replaceChildren(scoreboardTable(freshDetail, next), projectionMeta(next));
            } catch (error) { if (error?.name === 'AbortError' || controller.signal.aborted) return; }
            finally { if (pollController === controller) pollController = null; pollInFlight = false; }
        };
        stopPolling = selfCleaningInterval(tick, 20000, scoreboardHost);
        stops.push(stopPolling);
        // A13: an accepted contest entry refreshes through the same poller so
        // the projection (not a fabricated local verdict) becomes the truth.
        refreshBoard = () => { void tick(); };
    }
    return { dispose() { lifecycle.disposed = true; stopOwn(); } };
}
