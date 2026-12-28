import { el, difficulty, skeleton } from '../core/ui/dom.mjs';
import { classifyOperationFailure } from '../domain/operation-feedback.mjs';
import { t, MODE_LABELS } from '../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../core/i18n/strings/problem-titles.mjs';
import { base } from '../core/http/api.mjs';
import { fetchAllProblems, invalidateCatalog, getCatalogVersion } from '../core/http/catalog-cache.mjs';
import { TRACKS, problemTrack } from '../core/state/state.mjs';
import { createFocusTrap } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';

// Kept as re-exports for existing callers (workspace/catalog); the canonical
// implementation is session-scoped, TTL-bounded and shared in core/http.
export { fetchAllProblems, invalidateCatalog, getCatalogVersion };

const PROGRESS_GLYPH = {
    solved: '✓',
    attempted: '◔',
    unattempted: '—',
};

const PROGRESS_LABEL = {
    solved: ['Đã giải', 'Solved'],
    attempted: ['Đã thử', 'Attempted'],
    unattempted: ['Chưa làm', 'Unattempted'],
};

/**
 * Pure helper to pick the adjacent/random problem within a list.
 * Node-safe when imported with explicit items.
 */
export function pickAdjacentProblem(items, currentId, direction) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return null;
    const idx = list.findIndex((p) => Number(p.problemId) === Number(currentId));
    if (direction === 'prev') return idx > 0 ? list[idx - 1] : list[list.length - 1];
    if (direction === 'next') return idx >= 0 && idx < list.length - 1 ? list[idx + 1] : list[0];
    return null;
}

export function pickRandomProblem(items, excludeId = null, rng = Math.random) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return null;
    const pool = list.filter((p) => Number(p.problemId) !== Number(excludeId));
    const candidates = pool.length ? pool : list;
    const unsolved = candidates.filter((p) => p.progress !== 'solved');
    const source = unsolved.length ? unsolved : candidates;
    const index = Math.min(source.length - 1, Math.max(0, Math.floor(rng() * source.length)));
    return source[index];
}

/**
 * Slide-over Problem List drawer overlay (LeetCode-style workspace navigation).
 * Fixed-position overlay inside #cn-overlay-root; focus-trapped, Esc/backdrop close.
 */
export function createProblemDrawer({ currentProblemId, currentMode, onNavigate } = {}) {
    let host = null;
    let panel = null;
    let searchInput = null;
    let listEl = null;
    let footCount = null;
    let titleEl = null;
    let closeBtn = null;
    let trap = null;
    let lastFocus = null;
    let isOpen = false;
    let activeTrack = currentMode ? problemTrack(currentMode) : '';
    let allProblems = [];
    let allProblemsVersion = -1;
    let trackBtns = new Map();
    let tracksRowEl = null;
    let inertedSiblings = new Map();
    let bodyWasLocked = false;

    function selectTrack(id, { focus = false } = {}) {
        activeTrack = id;
        for (const [tid, btn] of trackBtns.entries()) {
            const on = tid === activeTrack;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', String(on));
            btn.setAttribute('tabindex', on ? '0' : '-1');
        }
        if (listEl) {
            listEl.setAttribute('aria-labelledby', `cn-drawer-track-${activeTrack || 'all'}`);
        }
        if (focus) trackBtns.get(id)?.focus();
        renderList();
    }

    function onTrackKeydown(event, id) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const idx = TRACKS.findIndex((tr) => tr.id === id);
        if (idx < 0) return;
        let next = idx;
        if (event.key === 'ArrowLeft') next = (idx - 1 + TRACKS.length) % TRACKS.length;
        else if (event.key === 'ArrowRight') next = (idx + 1) % TRACKS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = TRACKS.length - 1;
        event.preventDefault();
        selectTrack(TRACKS[next].id, { focus: true });
    }

    function setBackgroundInert(on) {
        if (on) {
            const overlayRoot = host?.parentElement;
            if (!overlayRoot) return;
            const shell = overlayRoot.id === 'cn-overlay-root' ? overlayRoot.parentElement : overlayRoot;
            if (!shell) return;
            for (const node of Array.from(shell.children)) {
                if (node === overlayRoot || node === host) continue;
                if (node.id === 'cn-toasts' || node.tagName === 'SCRIPT') continue;
                if (inertedSiblings.has(node)) continue;
                inertedSiblings.set(node, node.hasAttribute('inert'));
                node.setAttribute('inert', '');
            }
        } else {
            for (const [node, hadInert] of inertedSiblings) {
                if (!hadInert) node.removeAttribute('inert');
            }
            inertedSiblings.clear();
        }
    }

    function ensureDom() {
        if (host) return;
        const overlayRoot = document.querySelector('#cn-overlay-root') || document.body;
        titleEl = el('h2', {
            class: 'cn-drawer-title',
            id: 'cn-drawer-title',
            text: t('Danh sách bài tập', 'Problem list'),
        });
        closeBtn = el('button', {
            type: 'button',
            class: 'cn-modal-close',
            text: '✕',
            'aria-label': t('Đóng danh sách bài', 'Close problem list'),
            onclick: () => close(),
        });
        searchInput = el('input', {
            type: 'search',
            class: 'cn-input',
            placeholder: t('Tìm theo mã, tên hoặc tag…', 'Search by ID, title or tag…'),
            'aria-label': t('Tìm trong danh sách bài', 'Search in problem list'),
            oninput: () => renderList(),
        });
        const tracksRow = el('div', {
            class: 'cn-drawer-tracks',
            role: 'tablist',
            'aria-label': t('Chủ đề', 'Tracks'),
        });
        tracksRowEl = tracksRow;
        for (const tr of TRACKS) {
            const on = activeTrack === tr.id;
            const btn = el('button', {
                type: 'button',
                role: 'tab',
                id: `cn-drawer-track-${tr.id || 'all'}`,
                class: `cn-drawer-track${on ? ' active' : ''}`,
                'aria-selected': String(on),
                'aria-controls': 'cn-drawer-list',
                tabindex: on ? '0' : '-1',
                text: t(tr.vi, tr.en),
                onclick: () => selectTrack(tr.id),
                onkeydown: (event) => onTrackKeydown(event, tr.id),
            });
            trackBtns.set(tr.id, btn);
            tracksRow.append(btn);
        }
        listEl = el('div', {
            class: 'cn-drawer-list',
            id: 'cn-drawer-list',
            role: 'tabpanel',
            'aria-labelledby': `cn-drawer-track-${activeTrack || 'all'}`,
        });
        footCount = el('span', { role: 'status', 'aria-live': 'polite', text: '' });
        panel = el(
            'div',
            {
                class: 'cn-drawer-panel',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'cn-drawer-title',
            },
            [
                el('div', { class: 'cn-drawer-head' }, [titleEl, closeBtn]),
                el('div', { class: 'cn-drawer-controls' }, [searchInput, tracksRow]),
                listEl,
                el('div', { class: 'cn-drawer-foot' }, [
                    footCount,
                    el('span', { text: t('Esc để đóng', 'Esc to close') }),
                ]),
            ],
        );
        trap = createFocusTrap(panel, { scope: 'document' });
        host = el(
            'div',
            { class: 'cn-drawer-overlay', hidden: true, 'data-open': 'false' },
            [el('div', { class: 'cn-backdrop', onclick: () => close() }), panel],
        );
        overlayRoot.append(host);
    }

    function onKeydown(event) {
        if (event.key === 'Escape' && isOpen) {
            event.preventDefault();
            event.stopPropagation();
            close();
        }
    }

    function renderList() {
        if (!listEl) return;
        const q = (searchInput?.value || '').trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        const filtered = allProblems.filter((p) => {
            if (activeTrack && problemTrack(p.mode) !== activeTrack) return false;
            if (!tokens.length) return true;
            const hay = `${p.problemId ?? ''} ${p.title ?? ''} ${displayProblemTitle(p.title, 'en')} ${(p.tags || []).join(' ')}`.toLowerCase();
            return tokens.every((tok) => hay.includes(tok));
        });
        footCount.textContent = t(`${filtered.length} bài`, `${filtered.length} problems`);
        if (!filtered.length) {
            listEl.replaceChildren(
                el('div', {
                    class: 'cn-palette-empty',
                    text: t('Không tìm thấy bài phù hợp.', 'No matching problems.'),
                }),
            );
            return;
        }
        listEl.replaceChildren(
            ...filtered.map((p) => {
                const isCurrent = Number(p.problemId) === Number(currentProblemId);
                const prog = p.progress || 'unattempted';
                const progPair = PROGRESS_LABEL[prog] || PROGRESS_LABEL.unattempted;
                const row = el(
                    'a',
                    {
                        class: `cn-drawer-item${isCurrent ? ' is-current' : ''}`,
                        href: `${base}/problems/${p.problemId}`,
                        'data-drawer-problem': String(p.problemId),
                        title: `${p.problemId}. ${displayProblemTitle(p.title)} (${MODE_LABELS[p.mode] || p.mode})`,
                        ...(isCurrent ? { 'aria-current': 'page' } : {}),
                        onclick: (ev) => {
                            if (onNavigate) {
                                ev.preventDefault();
                                close();
                                onNavigate(p.problemId);
                            } else {
                                close();
                            }
                        },
                    },
                    [
                        el('span', {
                            class: `cn-progress-glyph is-${prog}`,
                            text: PROGRESS_GLYPH[prog] || '—',
                            'aria-hidden': 'true',
                        }),
                        el('span', { class: 'cn-sr-only', text: t(progPair[0], progPair[1]) }),
                        el('span', { class: 'cn-drawer-item-title', text: `${p.problemId}. ${displayProblemTitle(p.title)}` }),
                        difficulty(p.difficulty),
                    ],
                );
                return row;
            }),
        );
        const currentEl = listEl.querySelector('.is-current');
        currentEl?.scrollIntoView({ block: 'nearest' });
    }

    let loadSeq = 0;
    let lastLoadError = null;

    function classifyDrawerLoadError(err) {
        const rawCode = typeof err?.code === 'string' ? err.code.trim().toUpperCase() : '';
        const { state, supportCode: code } = classifyOperationFailure({
            code: rawCode || 'CATALOG_LOAD_FAILED',
            httpStatus: err?.status,
            isOffline: err?.name === 'TypeError',
        });
        if (state === 'session-error') {
            return {
                state: 'session-error',
                supportCode: code,
                message: t('Không tải được danh sách bài — phiên đăng nhập đã hết hạn.', 'Could not load problem list — session expired.'),
                hint: t('Đăng nhập lại để xem danh sách đầy đủ; bản nháp không bị xóa.', 'Sign in again to view the full list; your draft is unchanged.'),
            };
        }
        if (state === 'forbidden') {
            return {
                state: 'forbidden',
                supportCode: code,
                message: t('Không tải được danh sách bài — bạn không có quyền xem.', 'Could not load problem list — permission denied.'),
                hint: t('Dữ liệu đã mất quyền không được giữ lại trên màn hình.', 'Previously loaded data for this list is removed from the screen.'),
            };
        }
        if (state === 'rate-limited') {
            return {
                state: 'rate-limited',
                supportCode: code,
                message: t('Không tải được danh sách bài — bị giới hạn tần suất.', 'Could not load problem list — rate limited.'),
                hint: t('Chờ một nhịp rồi thử lại; không tự thử lại liên tục.', 'Wait a moment before retrying; automatic retries stay paused.'),
            };
        }
        if (state === 'offline') {
            return {
                state: 'offline',
                supportCode: code,
                message: t('Không tải được danh sách bài — mất kết nối hoặc quá thời gian chờ.', 'Could not load problem list — offline or request timed out.'),
                hint: t('Kiểm tra kết nối mạng rồi thử lại; bản nháp không bị xóa.', 'Check your network and retry; your draft is unchanged.'),
            };
        }
        return {
            state: 'service-error',
            supportCode: code,
            message: t('Không tải được danh sách bài.', 'Could not load problem list.'),
            hint: t('Dịch vụ đang báo lỗi tạm thời; bạn có thể thử lại bằng nút bên dưới.', 'The service reported a temporary error; you can retry with the button below.'),
        };
    }

    function renderLoadError(info, { focusRetry = false } = {}) {
        if (!listEl) return;
        const retry = el('button', {
            type: 'button',
            class: 'cn-button small',
            'data-action': 'retry-catalog',
            text: t('Thử lại', 'Retry'),
            onclick: () => {
                loadProblems({ restoreFocus: true }).catch(() => {});
            },
        });
        const box = el('div', {
            class: 'cn-palette-empty',
            'data-feedback-state': info.state,
            'data-support-code': info.supportCode,
            role: 'alert',
        }, [
            el('p', { text: info.message }),
            el('p', { text: info.hint }),
            el('p', {
                class: 'cn-drawer-support-code',
                'data-support-code-label': info.supportCode,
                text: t(`Mã hỗ trợ: ${info.supportCode}`, `Support code: ${info.supportCode}`),
            }),
            retry,
        ]);
        listEl.replaceChildren(box);
        if (focusRetry && retry.isConnected) retry.focus({ preventScroll: true });
    }

    async function loadProblems({ restoreFocus = false } = {}) {
        if (!listEl) return;
        const seq = ++loadSeq;
        lastLoadError = null;
        listEl.setAttribute('aria-busy', 'true');
        listEl.replaceChildren(skeleton('list'));
        const pending = fetchAllProblems();
        const versionAtStart = getCatalogVersion();
        try {
            const items = await pending;
            if (!isOpen || seq !== loadSeq) return;
            listEl.removeAttribute('aria-busy');
            allProblems = items;
            allProblemsVersion = versionAtStart === getCatalogVersion() ? getCatalogVersion() : -1;
            renderList();
            if (restoreFocus) searchInput?.focus({ preventScroll: true });
        } catch (err) {
            if (!isOpen || seq !== loadSeq) return;
            listEl.removeAttribute('aria-busy');
            allProblemsVersion = -1;
            const info = classifyDrawerLoadError(err);
            if (info.state === 'forbidden' || info.state === 'session-error') allProblems = [];
            lastLoadError = info;
            renderLoadError(info, { focusRetry: restoreFocus });
        }
    }

    async function open() {
        ensureDom();
        if (isOpen) return;
        isOpen = true;
        lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        host.hidden = false;
        host.dataset.open = 'true';
        setBackgroundInert(true);
        bodyWasLocked = document.body.classList.contains('cn-modal-open');
        document.body.classList.add('cn-modal-open');
        setModal('drawer', true);
        trap?.activate();
        document.addEventListener('keydown', onKeydown, true);
        searchInput?.focus();
        if (!allProblems.length || allProblemsVersion !== getCatalogVersion()) {
            await loadProblems();
        } else {
            renderList();
        }
    }

    function close() {
        if (!isOpen) return;
        isOpen = false;
        loadSeq += 1;
        document.removeEventListener('keydown', onKeydown, true);
        trap?.deactivate();
        if (host) {
            host.hidden = true;
            host.dataset.open = 'false';
        }
        setBackgroundInert(false);
        if (!bodyWasLocked) document.body.classList.remove('cn-modal-open');
        bodyWasLocked = false;
        setModal('drawer', false);
        if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
        lastFocus = null;
    }

    function refresh() {
        if (!host) return;
        titleEl.textContent = t('Danh sách bài tập', 'Problem list');
        closeBtn.setAttribute('aria-label', t('Đóng danh sách bài', 'Close problem list'));
        searchInput.placeholder = t('Tìm theo mã, tên hoặc tag…', 'Search by ID, title or tag…');
        searchInput.setAttribute('aria-label', t('Tìm trong danh sách bài', 'Search in problem list'));
        tracksRowEl?.setAttribute('aria-label', t('Chủ đề', 'Tracks'));
        for (const tr of TRACKS) {
            const btn = trackBtns.get(tr.id);
            if (btn) btn.textContent = t(tr.vi, tr.en);
        }
        if (isOpen) {
            const retryFocused = document.activeElement?.getAttribute('data-action') === 'retry-catalog';
            if (lastLoadError) renderLoadError(lastLoadError, { focusRetry: retryFocused });
            else renderList();
        }
    }

    function dispose() {
        close();
        loadSeq += 1;
        trap?.deactivate();
        trap = null;
        host?.remove();
        host = null;
        panel = null;
        searchInput = null;
        listEl = null;
        tracksRowEl = null;
        trackBtns = new Map();
        inertedSiblings = new Map();
    }

    return {
        open,
        close,
        toggle: () => (isOpen ? close() : open()),
        isOpen: () => isOpen,
        refresh,
        dispose,
    };
}
