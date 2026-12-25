import { el, difficulty, skeleton } from '../core/ui/dom.mjs';
import { t, MODE_LABELS } from '../core/i18n/i18n.mjs';
import { api, base } from '../core/http/api.mjs';
import { TRACKS, problemTrack } from '../core/state/state.mjs';
import { createFocusTrap } from '../core/ui/overlay.mjs';
import { setModal } from '../core/interactions/shortcuts.mjs';

const PAGE_CAP = 4;

/**
 * Cached problem-catalog fetch shared by the workspace Problem List drawer and
 * Prev/Next/Random navigation. Bounded to the same 4-page ceiling as catalog-view.
 */
let cachedCatalogPromise = null;
let catalogVersion = 0;

/** Drop the shared catalog cache after a mutation (submit/bookmark, etc.). */
export function invalidateCatalog() {
    cachedCatalogPromise = null;
    catalogVersion += 1;
}

export function fetchAllProblems({ force = false } = {}) {
    if (!force && cachedCatalogPromise) return cachedCatalogPromise;
    cachedCatalogPromise = (async () => {
        const first = await api('/problems?pageSize=200&page=1');
        const all = [...(Array.isArray(first.items) ? first.items : [])];
        const total = Number.isFinite(first.total) ? first.total : all.length;
        const pageSize = Number.isFinite(first.pageSize) && first.pageSize > 0 ? first.pageSize : 20;
        const pages = Math.min(PAGE_CAP, Math.max(1, Math.ceil(total / pageSize)));
        if (pages > 1 && all.length < total) {
            const rest = await Promise.all(
                Array.from({ length: pages - 1 }, (_, i) =>
                    api(`/problems?pageSize=200&page=${i + 2}`).catch(() => ({ items: [] })),
                ),
            );
            for (const pageData of rest) all.push(...(Array.isArray(pageData.items) ? pageData.items : []));
        }
        return all.sort((a, b) => Number(a.problemId) - Number(b.problemId));
    })().catch((err) => {
        cachedCatalogPromise = null;
        throw err;
    });
    return cachedCatalogPromise;
}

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

    function selectTrack(id, { focus = false } = {}) {
        activeTrack = id;
        for (const [tid, btn] of trackBtns.entries()) {
            const on = tid === activeTrack;
            btn.classList.toggle('active', on);
            btn.setAttribute('aria-selected', String(on));
            btn.setAttribute('tabindex', on ? '0' : '-1');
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
        titleEl = el('h2', { class: 'cn-drawer-title', text: t('Danh sách bài tập', 'Problem list') });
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
        listEl = el('div', { class: 'cn-drawer-list', id: 'cn-drawer-list' });
        footCount = el('span', { text: '' });
        panel = el(
            'div',
            {
                class: 'cn-drawer-panel',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-label': t('Danh sách bài tập', 'Problem list'),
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
            const hay = `${p.problemId ?? ''} ${p.title ?? ''} ${(p.tags || []).join(' ')}`.toLowerCase();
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
                        title: `${p.problemId}. ${p.title} (${MODE_LABELS[p.mode] || p.mode})`,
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
                        el('span', { class: 'cn-drawer-item-title', text: `${p.problemId}. ${p.title}` }),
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

    async function loadProblems() {
        if (!listEl) return;
        const seq = ++loadSeq;
        listEl.replaceChildren(skeleton('list'));
        const versionAtStart = catalogVersion;
        try {
            const items = await fetchAllProblems();
            if (!isOpen || seq !== loadSeq) return;
            allProblems = items;
            allProblemsVersion = versionAtStart === catalogVersion ? catalogVersion : -1;
            renderList();
        } catch {
            if (!isOpen || seq !== loadSeq) return;
            allProblemsVersion = -1;
            const retry = el('button', {
                type: 'button',
                class: 'cn-button small',
                text: t('Thử lại', 'Retry'),
                onclick: () => {
                    loadProblems().catch(() => {});
                },
            });
            listEl.replaceChildren(
                el('div', { class: 'cn-palette-empty' }, [
                    el('p', { text: t('Không tải được danh sách bài.', 'Could not load problem list.') }),
                    retry,
                ]),
            );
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
        setModal('drawer', true);
        trap?.activate();
        document.addEventListener('keydown', onKeydown, true);
        searchInput?.focus();
        if (!allProblems.length || allProblemsVersion !== catalogVersion) {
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
        setModal('drawer', false);
        if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
        lastFocus = null;
    }

    function refresh() {
        if (!host) return;
        titleEl.textContent = t('Danh sách bài tập', 'Problem list');
        panel.setAttribute('aria-label', t('Danh sách bài tập', 'Problem list'));
        closeBtn.setAttribute('aria-label', t('Đóng danh sách bài', 'Close problem list'));
        searchInput.placeholder = t('Tìm theo mã, tên hoặc tag…', 'Search by ID, title or tag…');
        searchInput.setAttribute('aria-label', t('Tìm trong danh sách bài', 'Search in problem list'));
        tracksRowEl?.setAttribute('aria-label', t('Chủ đề', 'Tracks'));
        for (const tr of TRACKS) {
            const btn = trackBtns.get(tr.id);
            if (btn) btn.textContent = t(tr.vi, tr.en);
        }
        if (isOpen) renderList();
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
