// Phase 07 — Ctrl+K / Ctrl+Shift+P command palette (benchmark ideas 1 + 15).
//
// Overlay-only (never pushes layout — anti-pattern 5), built with el() like the
// rest of apps/web/src (zero HTML-string assignment), fuzzy subsequence matching
// over problems + static actions + recents (localStorage codenavi.recents, max 8). Never fires while typing:
// the global registry skips editable targets, and the palette registers itself
// as a modal so every other global binding stays inert while it is open.
import { el, storage, toast } from '../ui/dom.mjs';
import { t, getLocale, setLocale, MODE_LABELS, LOCALE_EVENT, errorMessage } from '../i18n/i18n.mjs';
import { fetchAllProblems } from '../http/catalog-cache.mjs';
import { recommendNextProblem } from '../../domain/recommendations.mjs';
import { registerShortcut, setModal, anyModalOpen, isEditableTarget } from './shortcuts.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll } from '../ui/overlay.mjs';

const RECENTS_KEY = 'codenavi.recents';
const RECENTS_MAX = 8;
const VISIBLE_MAX = 12;

let host = null;
let input = null;
let listEl = null;
let isOpen = false;
let lastFocus = null;
let staticCmds = [];
let problemCmds = [];
let recentCmds = [];
let activeIndex = 0;
let visible = [];
let problemsError = false;
let unregisters = [];
let mounted = null;
let panelEl = null;
let titleEl = null;
let footEl = null;
let focusTrap = null;
let inertHandle = null;
let scrollLockHandle = null;

// --- recents (localStorage codenavi.recents, additive key) -------------------

export function readRecents() {
    try {
        const raw = storage.get(RECENTS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        return arr
            .filter((x) => x && x.kind === 'problem' && x.id !== undefined && x.id !== null)
            .slice(0, RECENTS_MAX);
    } catch {
        return [];
    }
}

/** Most-recent-first, deduped by problem id, capped at RECENTS_MAX. */
export function recordRecent(problemId, title) {
    const id = Number(problemId);
    const list = readRecents().filter((r) => String(r.id) !== String(id));
    const entry = { kind: 'problem', id: Number.isSafeInteger(id) ? id : String(problemId) };
    if (title) entry.title = String(title);
    list.unshift(entry);
    storage.set(RECENTS_KEY, JSON.stringify(list.slice(0, RECENTS_MAX)));
}

// --- fuzzy subsequence scoring ------------------------------------------------

function fuzzyScore(query, text) {
    const q = String(query || '').toLowerCase().trim();
    const s = String(text || '').toLowerCase();
    if (!q) return 0;
    if (!s) return -1;
    let qi = 0;
    let score = 0;
    let streak = 0;
    for (let si = 0; si < s.length && qi < q.length; si++) {
        if (s[si] === q[qi]) {
            qi++;
            streak++;
            const wordStart = si === 0 || /[\s\-_#./]/.test(s[si - 1]);
            score += 1 + streak * 2 + (wordStart ? 4 : 0);
        } else {
            streak = 0;
        }
    }
    if (qi < q.length) return -1;
    return score - s.length * 0.01;
}

function scoreCommand(cmd, q) {
    return Math.max(
        fuzzyScore(q, cmd.label),
        fuzzyScore(q, cmd.keywords || ''),
        cmd.problemId !== undefined ? fuzzyScore(q, `#${cmd.problemId}`) : -1,
        fuzzyScore(q, String(cmd.problemId ?? '')),
    );
}

// --- command sources ----------------------------------------------------------

function buildStaticCommands({ navigate, toggleTheme }) {
    const cmds = [];
    const navs = [
        ['', t('Luyện tập — kho bài tập', 'Practice — problem catalog'), 'practice catalog problems kho bài'],
        ['game', t('Chiến dịch System Design (Game)', 'System Design campaign (Game)'), 'game campaign map bản đồ chiến dịch'],
        ['contests', t('Contest', 'Contests'), 'contest cuộc thi'],
        ['leaderboard', t('Xếp hạng', 'Leaderboard'), 'leaderboard rank bảng xếp hạng'],
        ['history', t('Bài nộp', 'Submissions'), 'history submissions lịch sử bài nộp'],
        ['author', t('Biên soạn đề', 'Authoring'), 'author biên soạn đề soạn đề'],
    ];
    for (const [path, label, keywords] of navs) {
        cmds.push({ kind: 'nav', id: `nav-${path || 'practice'}`, label, keywords, run: () => navigate(path) });
    }
    cmds.push({
        kind: 'action',
        id: 'recommended-problem',
        label: t('Mở bài tập được đề xuất', 'Open recommended problem'),
        keywords: 'recommend suggestion đề xuất gợi ý next tiếp theo',
        run: async () => {
            try {
                let currentProblemId = null;
                if (typeof location !== 'undefined') {
                    const match = /\/problems\/(\d+)/.exec(location.pathname || '');
                    if (match) currentProblemId = Number(match[1]);
                }
                const items = await fetchAllProblems();
                const rec = recommendNextProblem(items, currentProblemId);
                if (rec && rec.problemId !== undefined && rec.problemId !== null) {
                    recordRecent(rec.problemId, rec.title);
                    navigate(`problems/${rec.problemId}`);
                } else {
                    toast(t('Chưa có đề xuất mới.', 'No new recommendation yet.'));
                }
            } catch (e) {
                toast(errorMessage(e), { kind: 'error' });
            }
        },
    });
    cmds.push({
        kind: 'action',
        id: 'random-problem',
        label: t('Chọn bài ngẫu nhiên', 'Pick a random problem'),
        keywords: 'random pick one ngẫu nhiên',
        run: async () => {
            try {
                const list = problemCmds.length
                    ? problemCmds
                    : (await fetchAllProblems()).map((p) => problemToCommand(p, navigate));
                if (!list.length) return;
                const pick = list[Math.floor(Math.random() * list.length)];
                pick.run();
            } catch (e) {
                toast(errorMessage(e), { kind: 'error' });
            }
        },
    });
    cmds.push({
        kind: 'action',
        id: 'toggle-theme',
        label: t('Đổi giao diện sáng / tối', 'Toggle light / dark theme'),
        keywords: 'theme dark light giao diện sáng tối',
        run: () => toggleTheme?.(),
    });
    cmds.push({
        kind: 'action',
        id: 'switch-locale',
        label: t('Chuyển ngôn ngữ VI ⇄ EN', 'Switch language VI ⇄ EN'),
        keywords: 'locale language ngôn ngữ vi en english',
        run: () => setLocale(getLocale() === 'vi' ? 'en' : 'vi'),
    });
    // Workspace actions only exist while the workspace view is mounted; the
    // registry is read at open time so the palette stays loosely coupled.
    const ws = window.__codenavi?.workspace;
    if (ws) {
        cmds.push({
            kind: 'ws',
            id: 'ws-run',
            label: t('Chạy bài hiện tại', 'Run current problem'),
            keywords: 'run chạy mẫu samples ctrl enter',
            run: () => ws.run?.(),
        });
        cmds.push({
            kind: 'ws',
            id: 'ws-submit',
            label: t('Nộp bài hiện tại', 'Submit current problem'),
            keywords: 'submit nộp bài ctrl shift enter',
            run: () => ws.submit?.(),
        });
        cmds.push({
            kind: 'ws',
            id: 'ws-reset',
            label: t('Đặt lại bản nháp về đề bài', 'Reset draft to the statement'),
            keywords: 'reset draft đặt lại',
            run: () => ws.reset?.(),
        });
        const tabs = [
            ['problem', t('Chuyển sang tab Đề bài', 'Switch to Problem tab')],
            ['arch', t('Chuyển sang tab Kiến trúc / UML', 'Switch to Architecture / UML tab')],
            ['editorial', t('Chuyển sang tab Lời giải', 'Switch to Editorial tab')],
            ['history', t('Chuyển sang tab Lịch sử', 'Switch to History tab')],
        ];
        for (const [tabId, label] of tabs) {
            cmds.push({
                kind: 'ws',
                id: `ws-tab-${tabId}`,
                label,
                keywords: `tab ${tabId} workspace left`,
                run: () => ws.switchLeftTab?.(tabId),
            });
        }
    }
    return cmds;
}

function problemToCommand(p, navigate, { recent = false } = {}) {
    const id = p.problemId ?? p.id;
    return {
        kind: 'problem',
        recent,
        problemId: id,
        title: p.title,
        label: `#${id}${p.title ? ` ${p.title}` : ''}`,
        keywords: [p.mode, p.difficulty, ...(Array.isArray(p.tags) ? p.tags : [])].filter(Boolean).join(' '),
        hint: MODE_LABELS[p.mode] || p.mode || '',
        run: () => {
            recordRecent(id, p.title);
            navigate(`problems/${id}`);
        },
    };
}

function buildRecentCommands(navigate) {
    return readRecents().map((r) =>
        problemToCommand({ problemId: r.id, title: r.title, mode: '' }, navigate, { recent: true }),
    );
}

// --- rendering ----------------------------------------------------------------

const KIND_LABELS = () => ({
    problem: t('Bài tập', 'Problem'),
    nav: t('Điều hướng', 'Go to'),
    action: t('Hành động', 'Action'),
    ws: t('Workspace', 'Workspace'),
});

function currentItems(q) {
    if (!q) {
        return [...recentCmds.slice(0, 5), ...staticCmds].slice(0, VISIBLE_MAX);
    }
    return [...recentCmds, ...staticCmds, ...problemCmds]
        .map((c) => ({ c, s: scoreCommand(c, q) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, VISIBLE_MAX)
        .map((x) => x.c);
}

function renderList() {
    if (!listEl) return;
    const q = input?.value.trim() || '';
    visible = currentItems(q);
    if (activeIndex >= visible.length) activeIndex = Math.max(0, visible.length - 1);
    const kinds = KIND_LABELS();
    const nodes = visible.map((cmd, i) => {
        const item = el(
            'div',
            {
                class: `cn-palette-item${i === activeIndex ? ' active' : ''}`,
                role: 'option',
                id: `cn-palette-opt-${i}`,
                'aria-selected': String(i === activeIndex),
                onmouseenter: () => {
                    activeIndex = i;
                    paintActive();
                },
                onclick: () => {
                    void runCommand(cmd);
                },
            },
            [
                el('span', { class: `cn-palette-kind cn-palette-kind-${cmd.kind}`, text: kinds[cmd.kind] || cmd.kind }),
                el('span', { class: 'cn-palette-label', text: cmd.label }),
                cmd.hint ? el('span', { class: 'cn-palette-hint', text: cmd.hint }) : null,
            ],
        );
        return item;
    });
    if (problemsError) {
        nodes.push(
            el('div', {
                class: 'cn-palette-error',
                role: 'alert',
                text: t(
                    'Không tải được danh sách bài. Mở lại bảng lệnh để thử lại.',
                    'Could not load problems. Reopen the palette to retry.',
                ),
            }),
        );
    }
    if (!nodes.length) {
        listEl.replaceChildren(
            el('div', { class: 'cn-palette-empty', text: t('Không có kết quả phù hợp', 'No matching results') }),
        );
        input?.removeAttribute('aria-activedescendant');
        return;
    }
    listEl.replaceChildren(...nodes);
    if (visible.length) input?.setAttribute('aria-activedescendant', `cn-palette-opt-${activeIndex}`);
    else input?.removeAttribute('aria-activedescendant');
}

function paintActive() {
    if (!listEl) return;
    const items = [...listEl.querySelectorAll('.cn-palette-item')];
    items.forEach((node, i) => {
        node.classList.toggle('active', i === activeIndex);
        node.setAttribute('aria-selected', String(i === activeIndex));
    });
    input?.setAttribute('aria-activedescendant', visible.length ? `cn-palette-opt-${activeIndex}` : '');
    const active = items[activeIndex];
    active?.scrollIntoView({ block: 'nearest' });
}

async function runCommand(cmd) {
    if (!cmd) return;
    try {
        close();
        await cmd.run?.();
    } catch (e) {
        console.error(e);
        try {
            toast(errorMessage(e), { kind: 'error' });
        } catch {}
    }
}

function refresh() {
    renderList();
}

/** Recompute all locale-dependent text of the overlay (labels, placeholder, footer, list). */
function applyLabels() {
    if (input) {
        input.setAttribute('aria-label', t('Tìm lệnh hoặc bài tập…', 'Search commands or problems…'));
        input.setAttribute('placeholder', t('Tìm lệnh hoặc bài tập… (gõ để lọc)', 'Type to filter commands or problems…'));
    }
    if (titleEl) titleEl.textContent = t('Bảng lệnh', 'Command palette');
    panelEl?.setAttribute('aria-label', t('Bảng lệnh', 'Command palette'));
    footEl?.replaceChildren(
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: '↑↓' }), ' ', t('chọn', 'choose')]),
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: '↵' }), ' ', t('thực thi', 'run')]),
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: 'esc' }), ' ', t('đóng', 'close')]),
    );
    if (isOpen) renderList();
}

// --- open / close -------------------------------------------------------------

function open(prefill = '') {
    if (isOpen) {
        applyLabels();
        input?.focus();
        return;
    }
    isOpen = true;
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const opts = mounted?.opts || {};
    staticCmds = buildStaticCommands(opts);
    recentCmds = buildRecentCommands(opts.navigate || (() => {}));
    activeIndex = 0;
    if (host) {
        host.hidden = false;
        host.dataset.open = 'true';
    }
    applyLabels();
    setModal('palette', true);
    inertHandle = setBackgroundInert(host);
    scrollLockHandle = lockBackgroundScroll();
    focusTrap?.activate();
    if (input) {
        input.value = prefill || '';
        input.focus();
        input.select();
    }
    problemsError = false;
    renderList();
    // Problems come from the shared session/TTL catalog cache; a failed fetch
    // clears the cache so reopening the palette retries naturally.
    fetchAllProblems()
        .then((all) => {
            if (!isOpen) return;
            problemsError = false;
            problemCmds = all.map((p) => problemToCommand(p, opts.navigate || (() => {})));
            // Enrich recents with cached titles when available.
            const byId = new Map(problemCmds.map((c) => [String(c.problemId), c]));
            for (const rc of recentCmds) {
                const hit = byId.get(String(rc.problemId));
                if (hit && !rc.title) {
                    rc.title = hit.title;
                    rc.label = hit.label;
                }
            }
            refresh();
        })
        .catch(() => {
            /* palette still works with actions + recents */
            problemsError = true;
            if (isOpen) refresh();
        });
}

function close() {
    if (!isOpen) return;
    isOpen = false;
    focusTrap?.deactivate();
    if (host) {
        host.hidden = true;
        host.dataset.open = 'false';
    }
    setModal('palette', false);
    inertHandle?.restore();
    inertHandle = null;
    scrollLockHandle?.restore();
    scrollLockHandle = null;
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
}

function onInputKeydown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (!visible.length) return;
        activeIndex =
            e.key === 'ArrowDown'
                ? (activeIndex + 1) % visible.length
                : (activeIndex - 1 + visible.length) % visible.length;
        paintActive();
    } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void runCommand(visible[activeIndex]);
    } else if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        e.stopPropagation();
        close();
    }
}

/**
 * Mount the palette overlay and register Ctrl+K / Ctrl+Shift+P.
 * Idempotent. opts: { navigate, toggleTheme }.
 */
export function mountPalette(opts) {
    if (mounted) return mounted.api;

    const overlayRoot = document.querySelector('#cn-overlay-root') || document.body;
    input = el('input', {
        class: 'cn-palette-input',
        type: 'text',
        role: 'combobox',
        'aria-expanded': 'true',
        'aria-controls': 'cn-palette-list',
        'aria-autocomplete': 'list',
        'aria-label': t('Tìm lệnh hoặc bài tập…', 'Search commands or problems…'),
        placeholder: t('Tìm lệnh hoặc bài tập… (gõ để lọc)', 'Type to filter commands or problems…'),
        autocomplete: 'off',
        spellcheck: 'false',
        oninput: () => {
            activeIndex = 0;
            refresh();
        },
        onkeydown: onInputKeydown,
    });
    listEl = el('div', { class: 'cn-palette-list', role: 'listbox', id: 'cn-palette-list' });
    titleEl = el('h2', {
        id: 'cn-palette-title',
        class: 'cn-sr-only',
        text: t('Bảng lệnh', 'Command palette'),
    });
    footEl = el('div', { class: 'cn-palette-foot' }, [
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: '↑↓' }), ' ', t('chọn', 'choose')]),
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: '↵' }), ' ', t('thực thi', 'run')]),
        el('span', {}, [el('kbd', { class: 'cn-kbd', text: 'esc' }), ' ', t('đóng', 'close')]),
    ]);
    host = el('div', {
        id: 'cn-palette',
        class: 'cn-overlay cn-palette-overlay',
        hidden: true,
        'data-open': 'false',
    });
    panelEl = el(
        'div',
        {
            class: 'cn-modal cn-palette-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'cn-palette-title',
            'aria-label': t('Bảng lệnh', 'Command palette'),
        },
        [titleEl, el('div', { class: 'cn-palette-inputrow' }, [input]), listEl, footEl],
    );
    focusTrap = createFocusTrap(panelEl, { scope: 'document' });
    host.append(el('div', { class: 'cn-backdrop', onclick: () => close() }), panelEl);
    overlayRoot.append(host);
    const onLocaleChange = () => applyLabels();
    window.addEventListener(LOCALE_EVENT, onLocaleChange);

    unregisters.push(
        registerShortcut({
            id: 'open-palette',
            keys: ['ctrl+k', 'ctrl+shift+p'],
            when: (e) => !anyModalOpen() && !isEditableTarget(e.target),
            run: () => open(''),
            describe: {
                group: 'palette',
                chips: [
                    ['Ctrl', 'K'],
                    ['Ctrl', '⇧', 'P'],
                ],
                vi: 'Mở bảng lệnh (tìm bài tập, điều hướng, hành động)',
                en: 'Open the command palette (problems, navigation, actions)',
            },
        }),
    );
    // Esc closes even when focus is not inside the palette input (e.g. after mouse use).
    unregisters.push(
        registerShortcut({
            id: 'close-palette',
            keys: ['escape'],
            when: () => isOpen,
            run: () => close(),
        }),
    );

    const api = {
        open,
        close,
        isOpen: () => isOpen,
        dispose() {
            close();
            inertHandle?.restore();
            inertHandle = null;
            scrollLockHandle?.restore();
            scrollLockHandle = null;
            focusTrap?.deactivate();
            focusTrap = null;
            window.removeEventListener(LOCALE_EVENT, onLocaleChange);
            for (const fn of unregisters.splice(0)) fn();
            host?.remove();
            host = null;
            input = null;
            listEl = null;
            panelEl = null;
            titleEl = null;
            footEl = null;
            staticCmds = [];
            problemCmds = [];
            recentCmds = [];
            visible = [];
            mounted = null;
        },
    };
    mounted = { api, opts };
    return api;
}
