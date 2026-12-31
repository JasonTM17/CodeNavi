// Phase 07 — global keyboard shortcut registry + "?" shortcut-map overlay.
//
// Contract:
// - registerShortcut({ id, keys, when, run, describe }) adds a global binding.
//   `keys` entries look like 'ctrl+k', 'ctrl+shift+p', 'escape', '?', 'g', '1'.
//   `when(event)` is a guard; bindings that need "not while typing" use
//   isEditableTarget (input/textarea/select/contenteditable/Monaco).
// - Modal overlays (palette, shortcut map) register themselves via setModal()
//   so global bindings stay inert while an overlay owns the keyboard.
// - mountShortcuts({ navigate }) is idempotent and returns { dispose }.
import { el } from '../ui/dom.mjs';
import { icon } from '../ui/icons.mjs';
import { t, LOCALE_EVENT } from '../i18n/i18n.mjs';
import { createFocusTrap, setBackgroundInert, lockBackgroundScroll } from '../ui/overlay.mjs';
import {
    chipLabel,
    filterShortcutRows,
    fuzzyMatch,
    highlightSegments,
} from './command-search.mjs';
import { createHelpFocusScheduler } from './help-focus.mjs';

const bindings = [];
const modalKinds = new Set();
let host = null;
let modal = null;
let listEl = null;
let closeBtn = null;
let titleEl = null;
let searchEl = null;
let clearSearchBtn = null;
let filtersEl = null;
let countEl = null;
let footEl = null;
let focusTrap = null;
let helpOpen = false;
let helpQuery = '';
let helpGroup = 'all';
let lastFocus = null;
let inertHandle = null;
let scrollLockHandle = null;
let pendingGAt = 0;
let mounted = null;

// BUG-UI-07: one-frame-deferred entry focus, cancellable on close/dispose.
const helpFocus = createHelpFocusScheduler({    isOpen: () => helpOpen && Boolean(host),
    target: () => searchEl || modal,
});

const isMacPlatform =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);

const G_PREFIX_MS = 1200;

/** True when the event target is a text-entry surface (never fire there). */
export function isEditableTarget(target) {
    if (!(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(target.closest('.monaco-editor'));
}

/** Mark a modal overlay kind as open (palette, shortcuts) so globals stay inert. */
export function setModal(kind, open) {
    if (open) modalKinds.add(kind);
    else modalKinds.delete(kind);
}

export function anyModalOpen() {
    return modalKinds.size > 0;
}

/** Open the shortcut map from another surface (e.g. a command palette action). */
export function openShortcutHelp() {
    mounted?.openHelp();
}

/** Register a global binding. Returns an unregister function. */
export function registerShortcut(def) {
    bindings.push(def);
    return () => {
        const i = bindings.indexOf(def);
        if (i >= 0) bindings.splice(i, 1);
    };
}

function keyMatches(e, spec) {
    const parts = String(spec).split('+');
    const key = parts[parts.length - 1];
    const mods = parts.slice(0, -1);
    const ctrl = e.ctrlKey || e.metaKey;
    if (mods.includes('ctrl') !== ctrl) return false;
    if (!mods.includes('alt') && e.altKey) return false;
    if (mods.includes('alt') && !e.altKey) return false;
    const k = String(e.key || '').toLowerCase();
    if (key === '?') return k === '?'; // '?' arrives with shift held; ignore shift here
    if (mods.includes('shift') !== e.shiftKey) return false;
    return k === key;
}

function onKeydown(e) {
    if (e.defaultPrevented) return;
    if (pendingGAt && Date.now() - pendingGAt > G_PREFIX_MS) pendingGAt = 0;
    let matched = false;
    // Most recently registered bindings win, so overlay-scoped Esc handlers
    // (palette, tour) are consulted before the base navigation bindings.
    for (let i = bindings.length - 1; i >= 0; i--) {
        const b = bindings[i];
        if (!b.keys.some((k) => keyMatches(e, k))) continue;
        if (b.when && !b.when(e)) continue;
        e.preventDefault();
        matched = true;
        if (b.id !== 'g-prefix') pendingGAt = 0;
        try {
            b.run(e);
        } catch (err) {
            console.error(err);
        }
        return;
    }
    if (!matched) pendingGAt = 0;
}

// --- "?" shortcut-map overlay ------------------------------------------------

const GROUP_ORDER = ['palette', 'nav', 'workspace', 'studio'];
const GROUP_TITLES = () => ({
    palette: t('Bảng lệnh', 'Command palette'),
    nav: t('Điều hướng', 'Navigation'),
    workspace: t('Không gian làm việc', 'Workspace'),
    studio: t('Studio', 'Studio'),
});

function kbdChip(label) {
    return el('kbd', { class: 'cn-kbd', text: chipLabel(label, isMacPlatform) });
}

function filterChoices() {
    const titles = GROUP_TITLES();
    return [
        ['all', t('Tất cả', 'All')],
        ...GROUP_ORDER.map((key) => [key, titles[key]]),
    ];
}

function syncFilters() {
    if (!filtersEl) return;
    for (const button of filtersEl.querySelectorAll('.cn-shortcut-filter')) {
        button.setAttribute('aria-pressed', String(button.dataset.group === helpGroup));
    }
}

function renderFilters() {
    if (!filtersEl) return;
    filtersEl.replaceChildren(
        ...filterChoices().map(([key, label]) =>
            el('button', {
                type: 'button',
                class: 'cn-shortcut-filter',
                'data-group': key,
                'aria-pressed': String(key === helpGroup),
                text: label,
                onclick: () => {
                    helpGroup = key;
                    syncFilters();
                    renderHelp();
                },
            }),
        ),
    );
}

function shortcutLabel(text) {
    const node = el('span', { class: 'cn-shortcut-label' });
    const match = helpQuery.trim() ? fuzzyMatch(helpQuery, text) : null;
    const segments = match ? highlightSegments(text, match.indices) : [{ text, match: false }];
    if (!segments.some((segment) => segment.match)) {
        node.textContent = text;
        return node;
    }
    for (const segment of segments) {
        if (segment.match) node.append(el('span', { class: 'cn-command-match', text: segment.text }));
        else node.append(document.createTextNode(segment.text));
    }
    return node;
}

function describeRows() {
    const rows = [];
    for (const b of bindings) {
        if (b.describe) rows.push(b.describe);
    }
    // Editor- and studio-scoped keys are owned by those views; listed for reference.
    rows.push({
        group: 'workspace',
        chips: [['Ctrl', 'Enter']],
        vi: 'Chạy mẫu (khi đang ở trong trình soạn thảo)',
        en: 'Run samples (while focused in the editor)',
    });
    rows.push({
        group: 'workspace',
        chips: [['Ctrl', '⇧', 'Enter']],
        vi: 'Nộp bài (khi đang ở trong trình soạn thảo)',
        en: 'Submit (while focused in the editor)',
    });
    rows.push({
        group: 'palette',
        chips: [['↑'], ['↓']],
        vi: 'Di chuyển giữa các kết quả trong bảng lệnh',
        en: 'Move through the command palette results',
    });
    rows.push({
        group: 'nav',
        chips: [['/']],
        vi: 'Tập trung ô tìm kiếm trong kho bài tập',
        en: 'Focus the catalog search field',
    });
    rows.push({
        group: 'studio',
        chips: [['←'], ['→']],
        vi: 'Chuyển bước trước/sau trong stepper của Studio',
        en: 'Previous/next step in the Studio stepper',
    });
    return rows;
}

function renderHelp() {
    if (!listEl) return;
    const titles = GROUP_TITLES();
    const allRows = describeRows();
    const rows = filterShortcutRows(allRows, {
        query: helpQuery,
        group: helpGroup,
        groupTitles: titles,
    });
    const groups = new Map(GROUP_ORDER.map((g) => [g, []]));
    for (const row of rows) {
        if (!groups.has(row.group)) groups.set(row.group, []);
        groups.get(row.group).push(row);
    }
    const nodes = [];
    let rendered = 0;
    for (const key of GROUP_ORDER) {
        const groupRows = groups.get(key) || [];
        if (!groupRows.length) continue;
        rendered += groupRows.length;
        nodes.push(
            el('section', { class: 'cn-shortcut-group' }, [
                el('h3', { class: 'cn-shortcut-group-title' }, [
                    el('span', { text: titles[key] }),
                    el('span', { class: 'cn-shortcut-group-count', text: String(groupRows.length) }),
                ]),
                ...groupRows.map((row) =>
                    el('div', { class: 'cn-shortcut-row' }, [
                        el(
                            'span',
                            { class: 'cn-shortcut-keys' },
                            row.chips.flatMap((alt, i) => [
                                i > 0 ? el('span', { class: 'cn-shortcut-or', text: '/' }) : null,
                                ...alt.map(kbdChip),
                            ]),
                        ),
                        shortcutLabel(t(row.vi, row.en)),
                    ]),
                ),
            ]),
        );
    }
    if (!rendered) {
        nodes.push(
            el('div', { class: 'cn-shortcut-empty', role: 'status' }, [
                icon('search', { size: 22 }),
                el('strong', { text: t('Không tìm thấy phím tắt', 'No matching shortcuts') }),
                el('p', { text: t('Thử từ khóa khác hoặc xoá bộ lọc.', 'Try another term or clear the filters.') }),
                el('button', {
                    type: 'button',
                    class: 'cn-command-action',
                    text: t('Xoá bộ lọc', 'Clear filters'),
                    onclick: () => {
                        helpQuery = '';
                        helpGroup = 'all';
                        if (searchEl) {
                            searchEl.value = '';
                            searchEl.focus();
                        }
                        syncFilters();
                        renderHelp();
                    },
                }),
            ]),
        );
    }
    listEl.replaceChildren(...nodes);
    if (countEl) {
        countEl.textContent =
            rows.length === allRows.length
                ? t(`${rows.length} phím tắt`, `${rows.length} shortcuts`)
                : t(`${rows.length}/${allRows.length} phím tắt`, `${rows.length}/${allRows.length} shortcuts`);
    }
    if (clearSearchBtn) clearSearchBtn.hidden = !helpQuery;
}

function applyLabels() {
    modal?.setAttribute('aria-label', t('Bản đồ phím tắt', 'Keyboard shortcuts'));
    if (titleEl) titleEl.textContent = t('Phím tắt', 'Keyboard shortcuts');
    closeBtn?.setAttribute('aria-label', t('Đóng', 'Close'));
    if (searchEl) {
        searchEl.setAttribute('aria-label', t('Tìm phím tắt', 'Search shortcuts'));
        searchEl.setAttribute('placeholder', t('Tìm phím hoặc hành động…', 'Search keys or actions…'));
    }
    if (clearSearchBtn) clearSearchBtn.setAttribute('aria-label', t('Xoá tìm kiếm', 'Clear search'));
    if (filtersEl) filtersEl.setAttribute('aria-label', t('Lọc theo nhóm', 'Filter by group'));
    renderFilters();
    if (footEl) {
        countEl = el('span', { class: 'cn-shortcuts-count', role: 'status', 'aria-live': 'polite' });
        footEl.replaceChildren(
            countEl,
            el('span', { class: 'cn-shortcuts-hint' }, [
                el('kbd', { class: 'cn-kbd', text: '?' }),
                ' ',
                t('mở lại', 'reopen'),
                ' · ',
                el('kbd', { class: 'cn-kbd', text: 'Esc' }),
                ' ',
                t('đóng', 'close'),
            ]),
        );
    }
    if (helpOpen) renderHelp();
}

// BUG-UI-07: one-frame-deferred entry focus (seam: ./help-focus.mjs).
export { scheduleHelpFocus, createHelpFocusScheduler, frameHelp, cancelHelpFrame } from './help-focus.mjs';

function openHelp() {
    if (helpOpen) return;
    helpOpen = true;
    helpQuery = '';
    helpGroup = 'all';
    if (searchEl) searchEl.value = '';
    lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (host) {
        host.hidden = false;
        host.dataset.open = 'true';
    }
    applyLabels();
    setModal('shortcuts', true);
    inertHandle = setBackgroundInert(host);
    scrollLockHandle = lockBackgroundScroll();
    focusTrap?.activate();
    renderHelp();
    helpFocus.schedule();
}

function closeHelp() {
    helpFocus.cancel();
    if (!helpOpen) return;
    helpOpen = false;
    focusTrap?.deactivate();
    if (host) {
        host.hidden = true;
        host.dataset.open = 'false';
    }
    setModal('shortcuts', false);
    inertHandle?.restore();
    inertHandle = null;
    scrollLockHandle?.restore();
    scrollLockHandle = null;
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
}

const NAV_SEQUENCES = [
    ['p', 'practice', 'Đi tới Luyện tập (kho bài tập)', 'Go to Practice (problem catalog)'],
    ['c', 'contests', 'Đi tới Contest', 'Go to Contests'],
    ['l', 'leaderboard', 'Đi tới Xếp hạng', 'Go to Leaderboard'],
    ['h', 'history', 'Đi tới Bài nộp', 'Go to Submissions'],
    ['a', 'author', 'Đi tới Biên soạn đề', 'Go to Authoring'],
];

const WORKSPACE_TABS = [
    ['1', 'problem', 'Tab Đề bài', 'Problem tab'],
    ['2', 'arch', 'Tab Kiến trúc / UML', 'Architecture / UML tab'],
    ['3', 'editorial', 'Tab Lời giải', 'Editorial tab'],
    ['4', 'history', 'Tab Lịch sử', 'History tab'],
];

/**
 * Mount the global keydown listener and the "?" shortcut map.
 * Idempotent: returns the same controller on repeat calls.
 * @param {{ navigate: (path: string) => void }} opts
 */
export function mountShortcuts({ navigate }) {
    if (mounted) return mounted;

    const overlayRoot = document.querySelector('#cn-overlay-root') || document.body;
    host = el('div', {
        id: 'cn-shortcuts',
        class: 'cn-overlay cn-shortcuts-overlay',
        hidden: true,
        'data-open': 'false',
    });
    closeBtn = el('button', {
        type: 'button',
        class: 'cn-modal-close',
        text: '✕',
        'aria-label': t('Đóng', 'Close'),
        onclick: () => closeHelp(),
    });
    titleEl = el('h2', {
        id: 'cn-shortcuts-title',
        class: 'cn-modal-title',
        text: t('Phím tắt', 'Keyboard shortcuts'),
    });
    searchEl = el('input', {
        class: 'cn-shortcut-search',
        type: 'text',
        role: 'searchbox',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-label': t('Tìm phím tắt', 'Search shortcuts'),
        placeholder: t('Tìm phím hoặc hành động…', 'Search keys or actions…'),
        oninput: () => {
            helpQuery = searchEl.value || '';
            if (clearSearchBtn) clearSearchBtn.hidden = !helpQuery;
            renderHelp();
        },
    });
    clearSearchBtn = el(
        'button',
        {
            type: 'button',
            class: 'cn-shortcut-clear',
            hidden: true,
            'aria-label': t('Xoá tìm kiếm', 'Clear search'),
            onclick: () => {
                helpQuery = '';
                searchEl.value = '';
                searchEl.focus();
                clearSearchBtn.hidden = true;
                renderHelp();
            },
        },
        [icon('x', { size: 14 })],
    );
    filtersEl = el('div', {
        class: 'cn-shortcut-filters',
        role: 'group',
        'aria-label': t('Lọc theo nhóm', 'Filter by group'),
    });
    footEl = el('div', { class: 'cn-shortcuts-foot' });
    modal = el(
        'div',
        {
            class: 'cn-modal cn-shortcuts-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'cn-shortcuts-title',
            'aria-describedby': 'cn-shortcuts-subtitle',
            'aria-label': t('Bản đồ phím tắt', 'Keyboard shortcuts'),
            tabindex: '-1',
        },
        [
            el('div', { class: 'cn-modal-head cn-shortcuts-head' }, [
                el('div', { class: 'cn-shortcuts-heading' }, [
                    titleEl,
                    el('p', {
                        id: 'cn-shortcuts-subtitle',
                        class: 'cn-shortcuts-sub',
                        text: t(
                            'Tra cứu nhanh mọi phím tắt toàn cục',
                            'Quick reference for every global shortcut',
                        ),
                    }),
                ]),
                closeBtn,
            ]),
            el('div', { class: 'cn-shortcut-searchbar' }, [
                el('span', { class: 'cn-shortcut-search-icon', 'aria-hidden': 'true' }, [icon('search', { size: 15 })]),
                searchEl,
                clearSearchBtn,
            ]),
            filtersEl,
            (listEl = el('div', { class: 'cn-shortcuts-body' })),
            footEl,
        ],
    );
    focusTrap = createFocusTrap(modal, { scope: 'document' });
    host.append(el('div', { class: 'cn-backdrop', onclick: () => closeHelp() }), modal);
    overlayRoot.append(host);
    const onLocaleChange = () => applyLabels();
    window.addEventListener(LOCALE_EVENT, onLocaleChange);

    const unregisters = [];
    const base = (def) => unregisters.push(registerShortcut(def));

    base({
        id: 'help-toggle',
        keys: ['?'],
        when: (e) => !isEditableTarget(e.target) && (!anyModalOpen() || helpOpen),
        run: () => (helpOpen ? closeHelp() : openHelp()),
        describe: {
            group: 'palette',
            chips: [['?']],
            vi: 'Mở / đóng bản đồ phím tắt này',
            en: 'Open / close this shortcut map',
        },
    });
    base({
        id: 'help-close',
        keys: ['escape'],
        when: () => helpOpen,
        run: () => closeHelp(),
        describe: {
            group: 'palette',
            chips: [['Esc']],
            vi: 'Đóng hộp thoại đang mở',
            en: 'Close the open dialog',
        },
    });
    base({
        id: 'g-prefix',
        keys: ['g'],
        when: (e) => !anyModalOpen() && !isEditableTarget(e.target),
        run: () => {
            pendingGAt = Date.now();
        },
    });
    for (const [key, nav, vi, en] of NAV_SEQUENCES) {
        base({
            id: `g-nav-${key}`,
            keys: [key],
            when: (e) =>
                Boolean(pendingGAt) &&
                Date.now() - pendingGAt <= G_PREFIX_MS &&
                !anyModalOpen() &&
                !isEditableTarget(e.target),
            // `navigate` takes app-relative paths ('' = catalog); main.mjs prepends base.
            run: () => navigate(nav === 'practice' ? '' : nav),
            describe: { group: 'nav', chips: [['g', key.toUpperCase()]], vi, en },
        });
    }
    for (const [digit, tabId, vi, en] of WORKSPACE_TABS) {
        base({
            id: `ws-tab-${digit}`,
            keys: [digit],
            when: (e) =>
                !anyModalOpen() &&
                !isEditableTarget(e.target) &&
                Boolean(window.__codenavi?.workspace?.switchLeftTab),
            run: () => window.__codenavi.workspace.switchLeftTab(tabId),
            describe: { group: 'workspace', chips: [[digit]], vi, en },
        });
    }

    document.addEventListener('keydown', onKeydown);

    const api = {
        openHelp,
        closeHelp,
        isHelpOpen: () => helpOpen,
        dispose() {
            closeHelp();
            inertHandle?.restore();
            inertHandle = null;
            scrollLockHandle?.restore();
            scrollLockHandle = null;
            document.removeEventListener('keydown', onKeydown);
            window.removeEventListener(LOCALE_EVENT, onLocaleChange);
            focusTrap?.deactivate();
            focusTrap = null;
            for (const fn of unregisters.splice(0)) fn();
            setModal('shortcuts', false);
            helpOpen = false;
            pendingGAt = 0;
            host?.remove();
            host = null;
            modal = null;
            listEl = null;
            closeBtn = null;
            titleEl = null;
            searchEl = null;
            clearSearchBtn = null;
            filtersEl = null;
            countEl = null;
            footEl = null;
            helpQuery = '';
            helpGroup = 'all';
            mounted = null;
        },
    };
    mounted = api;
    return api;
}
