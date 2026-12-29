// Phase 07 — Ctrl+K / Ctrl+Shift+P command palette (benchmark ideas 1 + 15).
//
// Overlay-only (never pushes layout — anti-pattern 5), built with el() like the
// rest of apps/web/src (zero HTML-string assignment), fuzzy subsequence matching
// over problems + static actions + recents (localStorage codenavi.recents, max 8). Never fires while typing:
// the global registry skips editable targets, and the palette registers itself
// as a modal so every other global binding stays inert while it is open.
import { el, storage, toast } from '../ui/dom.mjs';
import { icon } from '../ui/icons.mjs';
import { t, getLocale, setLocale, MODE_LABELS, LOCALE_EVENT, errorMessage } from '../i18n/i18n.mjs';
import { fetchAllProblems } from '../http/catalog-cache.mjs';
import { recommendNextProblem } from '../../domain/recommendations.mjs';
import { registerShortcut, setModal, anyModalOpen, isEditableTarget, openShortcutHelp } from './shortcuts.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll } from '../ui/overlay.mjs';
import { highlightSegments, parsePaletteQuery, scoreCommandQuery } from './command-search.mjs';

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
let metaEl = null;
let focusTrap = null;
let inertHandle = null;
let scrollLockHandle = null;
let problemRequestSeq = 0;
let problemsLoading = false;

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

// --- command sources ----------------------------------------------------------

const NAV_KEYS = {
    '': ['G', 'P'],
    contests: ['G', 'C'],
    leaderboard: ['G', 'L'],
    history: ['G', 'H'],
    author: ['G', 'A'],
};

function buildStaticCommands({ navigate, toggleTheme }) {
    const cmds = [];
    const navs = [
        ['', t('Luyện tập — kho bài tập', 'Practice — problem catalog'), 'practice catalog problems kho bài'],
        ['game', t('Chiến dịch Game', 'Game campaign'), 'game campaign map bản đồ chiến dịch'],
        ['contests', t('Contest', 'Contests'), 'contest cuộc thi'],
        ['leaderboard', t('Xếp hạng', 'Leaderboard'), 'leaderboard rank bảng xếp hạng'],
        ['history', t('Bài nộp', 'Submissions'), 'history submissions lịch sử bài nộp'],
        ['author', t('Biên soạn đề', 'Authoring'), 'author biên soạn đề soạn đề'],
        ['account', t('Tài khoản', 'Account'), 'account tài khoản đăng nhập login email mật khẩu'],
    ];
    for (const [path, label, keywords] of navs) {
        cmds.push({
            kind: 'nav',
            id: `nav-${path || 'practice'}`,
            label,
            keywords,
            keys: NAV_KEYS[path] || null,
            run: () => navigate(path),
        });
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
        id: 'shortcut-help',
        label: t('Mở bảng phím tắt', 'Open the keyboard shortcut map'),
        keywords: 'shortcut keyboard help phím tắt trợ giúp ?',
        keys: ['?'],
        run: () => openShortcutHelp(),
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
        const tabKeys = { problem: ['1'], arch: ['2'], editorial: ['3'], history: ['4'] };
        for (const [tabId, label] of tabs) {
            cmds.push({
                kind: 'ws',
                id: `ws-tab-${tabId}`,
                label,
                keywords: `tab ${tabId} workspace left`,
                keys: tabKeys[tabId] || null,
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
        mode: p.mode || '',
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

function rankedEntries(pool, term) {
    return pool
        .map((cmd) => {
            const match = scoreCommandQuery(cmd, term);
            return match ? { cmd, ...match } : null;
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score)
        .slice(0, VISIBLE_MAX);
}

function entriesOf(cmds, term) {
    return cmds.map((cmd) => {
        const match = term ? scoreCommandQuery(cmd, term) : null;
        return { cmd, labelIndices: match?.labelIndices || [] };
    });
}

function resolvePaletteState(raw) {
    const { scope, term } = parsePaletteQuery(raw);
    const sectionTitles = {
        recent: t('Gần đây', 'Recent'),
        actions: t('Thao tác', 'Actions'),
        nav: t('Điều hướng', 'Navigation'),
        problems: t('Kho bài tập', 'Problem bank'),
    };
    if (term) {
        const pools = {
            commands: staticCmds,
            problems: problemCmds,
            recent: recentCmds,
            all: [...recentCmds, ...staticCmds, ...problemCmds],
        };
        const items = rankedEntries(pools[scope] || pools.all, term);
        return { scope, term, groups: [{ key: 'results', title: null, items }] };
    }
    if (scope === 'commands') {
        const actions = staticCmds.filter((cmd) => cmd.kind !== 'nav');
        const nav = staticCmds.filter((cmd) => cmd.kind === 'nav');
        return {
            scope,
            term,
            groups: [
                { key: 'actions', title: sectionTitles.actions, items: entriesOf(actions, term) },
                { key: 'nav', title: sectionTitles.nav, items: entriesOf(nav, term) },
            ],
        };
    }
    if (scope === 'problems') {
        return {
            scope,
            term,
            groups: [{ key: 'problems', title: sectionTitles.problems, items: entriesOf(problemCmds.slice(0, VISIBLE_MAX), term) }],
        };
    }
    if (scope === 'recent') {
        return {
            scope,
            term,
            groups: [{ key: 'recent', title: sectionTitles.recent, items: entriesOf(recentCmds.slice(0, VISIBLE_MAX), term) }],
        };
    }
    const recents = recentCmds.slice(0, 4);
    const actions = staticCmds.filter((cmd) => cmd.kind !== 'nav');
    const nav = staticCmds.filter((cmd) => cmd.kind === 'nav');
    const groups = [];
    if (recents.length) groups.push({ key: 'recent', title: sectionTitles.recent, items: entriesOf(recents, term) });
    groups.push(
        { key: 'actions', title: sectionTitles.actions, items: entriesOf(actions, term) },
        { key: 'nav', title: sectionTitles.nav, items: entriesOf(nav, term) },
    );
    return { scope, term, groups };
}

function labelNode(cmd, labelIndices) {
    const segments = highlightSegments(cmd.label, labelIndices);
    if (!segments.some((segment) => segment.match)) {
        return el('span', { class: 'cn-palette-label', text: cmd.label });
    }
    const node = el('span', { class: 'cn-palette-label' });
    for (const segment of segments) {
        if (segment.match) node.append(el('span', { class: 'cn-command-match', text: segment.text }));
        else node.append(document.createTextNode(segment.text));
    }
    return node;
}

const CMD_ICONS = Object.freeze({
    'nav-practice': 'code',
    'nav-game': 'gamepad',
    'nav-contests': 'trophy',
    'nav-leaderboard': 'barChart',
    'nav-history': 'history',
    'nav-author': 'edit',
    'nav-account': 'user',
    'recommended-problem': 'sparkles',
    'random-problem': 'shuffle',
    'shortcut-help': 'keyboard',
    'switch-locale': 'globe',
    'ws-run': 'play',
    'ws-submit': 'send',
    'ws-reset': 'rotateCcw',
    'ws-tab-problem': 'fileText',
    'ws-tab-arch': 'layers',
    'ws-tab-editorial': 'bookOpen',
    'ws-tab-history': 'history',
});

const MODE_ICONS = Object.freeze({
    algo: 'code',
    algorithm: 'code',
    sql: 'database',
    sysdesign: 'layers',
    system_design: 'layers',
    'system-design': 'layers',
    design_pattern: 'shield',
    'design-pattern': 'shield',
    pattern: 'shield',
});

function commandIconNode(cmd) {
    if (cmd.id === 'toggle-theme') {
        const isDark = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark';
        return icon(isDark ? 'sun' : 'moon', { size: 15 });
    }
    if (cmd.id && CMD_ICONS[cmd.id]) return icon(CMD_ICONS[cmd.id], { size: 15 });
    if (cmd.kind === 'problem') {
        const modeKey = String(cmd.mode || '').toLowerCase();
        return icon(MODE_ICONS[modeKey] || (cmd.recent ? 'clock' : 'list'), { size: 15 });
    }
    if (cmd.kind === 'action') return icon('sliders', { size: 15 });
    if (cmd.kind === 'nav') return icon('grid', { size: 15 });
    if (cmd.kind === 'ws') return icon('code', { size: 15 });
    return icon('search', { size: 15 });
}

function itemNode(cmd, index, labelIndices) {
    const hintText = cmd.recent
        ? [cmd.hint, t('Gần đây', 'Recent')].filter(Boolean).join(' · ')
        : cmd.hint;
    return el(
        'div',
        {
            class: `cn-palette-item${index === activeIndex ? ' active' : ''}`,
            role: 'option',
            id: `cn-palette-opt-${index}`,
            'aria-selected': String(index === activeIndex),
            onmouseenter: () => {
                activeIndex = index;
                paintActive();
            },
            onclick: () => {
                void runCommand(cmd);
            },
        },
        [
            el('span', { class: `cn-palette-kind cn-palette-kind-${cmd.kind}`, 'aria-hidden': 'true' }, [commandIconNode(cmd)]),
            labelNode(cmd, labelIndices),
            hintText ? el('span', { class: 'cn-palette-hint', text: hintText }) : null,
            cmd.keys?.length
                ? el(
                    'span',
                    { class: 'cn-palette-keys' },
                    cmd.keys.map((key) => el('kbd', { class: 'cn-kbd', text: key })),
                )
                : null,
        ],
    );
}

function updateMeta(scope, term, count) {
    if (!metaEl) return;
    if (problemsLoading && !problemCmds.length && (scope === 'all' || scope === 'problems')) {
        metaEl.textContent = t('Đang tải…', 'Loading…');
        return;
    }
    if (!term && scope === 'all') {
        metaEl.textContent = t(`${count} mục`, `${count} items`);
    } else {
        metaEl.textContent = t(`${count} kết quả`, `${count} results`);
    }
}

function clearQuery() {
    if (!input) return;
    input.value = '';
    input.focus();
    activeIndex = 0;
    refresh();
}

function setScope(scope) {
    if (!input) return;
    input.value = scope;
    input.focus();
    input.setSelectionRange?.(scope.length, scope.length);
    activeIndex = 0;
    refresh();
}

function renderList() {
    if (!listEl) return;
    const raw = input?.value || '';
    const { scope, term, groups } = resolvePaletteState(raw);
    visible = groups.flatMap((group) => group.items.map((entry) => entry.cmd));
    if (activeIndex >= visible.length) activeIndex = Math.max(0, visible.length - 1);
    if (activeIndex < 0) activeIndex = 0;
    const nodes = [];
    let optionIndex = 0;
    for (const group of groups) {
        if (!group.items.length) continue;
        if (group.title) {
            nodes.push(
                el('div', { class: 'cn-palette-section', role: 'presentation' }, [
                    el('span', { class: 'cn-palette-section-title', text: group.title }),
                ]),
            );
        }
        for (const entry of group.items) {
            nodes.push(itemNode(entry.cmd, optionIndex, term ? entry.labelIndices : []));
            optionIndex++;
        }
    }
    if (problemsLoading && !problemCmds.length && (scope === 'all' || scope === 'problems')) {
        nodes.push(
            el('div', { class: 'cn-palette-loading', role: 'status' }, [
                el('span', { class: 'cn-command-spinner', 'aria-hidden': 'true' }),
                el('span', { text: t('Đang tải kho bài tập…', 'Loading the problem bank…') }),
            ]),
        );
    }
    if (problemsError) {
        nodes.push(
            el('div', { class: 'cn-palette-error', role: 'alert' }, [
                el('span', { text: t('Không tải được danh sách bài.', 'Could not load the problem bank.') }),
                el('button', {
                    type: 'button',
                    class: 'cn-command-action',
                    text: t('Thử lại', 'Retry'),
                    onclick: (event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        loadProblems();
                    },
                }),
            ]),
        );
    }
    const loadingProblems = problemsLoading && !problemCmds.length && (scope === 'all' || scope === 'problems');
    if (!visible.length && !loadingProblems && !(problemsError && (scope === 'all' || scope === 'problems'))) {
        const empty = el('div', { class: 'cn-palette-empty', role: 'status' }, [
            icon('search', { size: 22 }),
            el('strong', { text: t('Không có kết quả phù hợp', 'No matching results') }),
            el('p', {
                text: t(
                    'Thử từ khóa khác, hoặc dùng > cho lệnh, # cho bài tập, @ cho gần đây.',
                    'Try another term, or use > for commands, # for problems, @ for recent.',
                ),
            }),
        ]);
        if (raw.trim()) {
            empty.append(
                el('div', { class: 'cn-palette-empty-actions' }, [
                    el('button', {
                        type: 'button',
                        class: 'cn-command-action',
                        text: t('Xoá tìm kiếm', 'Clear search'),
                        onclick: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            clearQuery();
                        },
                    }),
                    el('button', {
                        type: 'button',
                        class: 'cn-command-action',
                        text: t('Xem mọi lệnh (>)', 'Browse all commands (>)'),
                        onclick: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setScope('>');
                        },
                    }),
                ]),
            );
        }
        nodes.push(empty);
    }
    listEl.replaceChildren(...nodes);
    listEl.toggleAttribute('aria-busy', problemsLoading);
    if (visible.length) input?.setAttribute('aria-activedescendant', `cn-palette-opt-${activeIndex}`);
    else input?.removeAttribute('aria-activedescendant');
    updateMeta(scope, term, visible.length);
}

function loadProblems() {
    const requestId = ++problemRequestSeq;
    problemsLoading = true;
    problemsError = false;
    if (isOpen) refresh();
    const opts = mounted?.opts || {};
    // Problems come from the shared session/TTL catalog cache; a failed fetch
    // clears the cache so reopening the palette (or Retry) retries naturally.
    fetchAllProblems()
        .then((all) => {
            if (!isOpen || requestId !== problemRequestSeq) return;
            problemsLoading = false;
            problemsError = false;
            problemCmds = all.map((p) => problemToCommand(p, opts.navigate || (() => {})));
            // Enrich recents with cached titles/modes when available.
            const byId = new Map(problemCmds.map((c) => [String(c.problemId), c]));
            for (const rc of recentCmds) {
                const hit = byId.get(String(rc.problemId));
                if (hit) {
                    rc.title = hit.title;
                    rc.label = hit.label;
                    rc.keywords = hit.keywords;
                    rc.hint = hit.hint;
                    rc.mode = hit.mode;
                }
            }
            refresh();
        })
        .catch(() => {
            if (!isOpen || requestId !== problemRequestSeq) return;
            problemsLoading = false;
            problemsError = true;
            refresh();
        });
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
        el('span', { class: 'cn-palette-scopes' }, [
            el('span', {}, [el('kbd', { class: 'cn-kbd', text: '>' }), ' ', t('lệnh', 'commands')]),
            el('span', {}, [el('kbd', { class: 'cn-kbd', text: '#' }), ' ', t('bài', 'problems')]),
            el('span', {}, [el('kbd', { class: 'cn-kbd', text: '@' }), ' ', t('gần đây', 'recent')]),
        ]),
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
    activeIndex = 0;
    loadProblems();
    renderList();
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
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End' || e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault();
        e.stopPropagation();
        if (!visible.length) return;
        if (e.key === 'Home') activeIndex = 0;
        else if (e.key === 'End') activeIndex = visible.length - 1;
        else {
            const step = e.key === 'PageDown' ? 6 : e.key === 'PageUp' ? -6 : e.key === 'ArrowDown' ? 1 : -1;
            activeIndex = (activeIndex + step + visible.length) % visible.length;
        }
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
    listEl = el('div', { class: 'cn-palette-list', role: 'listbox', id: 'cn-palette-list', 'aria-label': t('Kết quả', 'Results') });
    metaEl = el('span', { class: 'cn-palette-meta', role: 'status', 'aria-live': 'polite' });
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
        [
            titleEl,
            el('div', { class: 'cn-palette-inputrow' }, [
                el('span', { class: 'cn-palette-search-icon', 'aria-hidden': 'true' }, [icon('search', { size: 16 })]),
                input,
                metaEl,
            ]),
            listEl,
            footEl,
        ],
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
            metaEl = null;
            problemsLoading = false;
            problemsError = false;
            problemRequestSeq++;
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
