/**
 * IDE draft-history popover (phase 2, BUG-UI-02). Presentational + delegation
 * only: rendering, the sync-ring label, the non-modal `aria-expanded` trigger
 * contract and the keyboard/focus loop live here; history data (autosave ring,
 * checkpoints, retention, owner scoping) and diff rows stay in
 * `domain/ide-history.mjs` / the controller. No `diffVersions` call, no storage,
 * no history edit: `onRestore(versionId)` is a request, not a success claim.
 *
 * `refresh({ status: 'saving'|'synced'|'local'|'paused', versions: [...] })`;
 * unknown status renders `—` with `data-status="unknown"`. `getDiff(versionId)`
 * returns `{ kind: 'add'|'del'|'ctx', text }` rows (or `{ rows }`); `getCurrent()`
 * feeds `onCheckpoint({ name, source })`.
 */
import { el, uid } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';

const RING_LABELS = Object.freeze({
    saving: ['Đang lưu…', 'Saving…'],
    synced: ['Đã đồng bộ', 'Synced'],
    local: ['Chỉ lưu trên máy', 'Device only'],
    paused: ['Tạm dừng đồng bộ (429)', 'Sync paused (429)'],
});
const ROVING_KEYS = Object.freeze(['ArrowDown', 'ArrowUp', 'Home', 'End']);
const FOCUSABLE_TAGS = Object.freeze(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);

function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '—';
    if (value < 1024) return `${Math.round(value)} B`;
    if (value < 1048576) return `${Math.round(value / 1024)} KiB`;
    return `${(value / 1048576).toFixed(1)} MiB`;
}
const diffRows = (diff) => (Array.isArray(diff) ? diff : Array.isArray(diff?.rows) ? diff.rows : []);
function collectFocusable(root) {
    const out = [];
    const walk = (node) => {
        for (const child of node.children ?? []) {
            if (FOCUSABLE_TAGS.includes(String(child.tagName ?? '').toUpperCase())) {
                if (!child.disabled && !child.hidden) out.push(child);
            } else walk(child);
        }
    };
    walk(root);
    return out;
}

export function createIdeHistoryPopover({
    getCurrent = () => '',
    canCheckpoint = () => true,
    getDiff = () => [],
    onRestore = () => {},
    onCheckpoint = () => {},
    onOpenChange = () => {},
    formatDateTime = (value) => String(value ?? ''),
} = {}) {
    const controller = new AbortController();
    const panelId = uid('cn-ide-history');
    const signal = controller.signal;
    const diffEntries = [];
    let state = Object.freeze({ status: 'unknown', versions: Object.freeze([]) });
    let opened = false;
    let disposed = false;
    let opener = null;

    const canCreateNow = () => {
        try {
            return Boolean(canCheckpoint());
        } catch {
            return false;
        }
    };
    const statusLabel = el('span', { 'data-role': 'ring-status', 'aria-live': 'polite', text: '—' });
    const nameInput = el('input', {
        type: 'text', class: 'cn-input', maxlength: 40,
        placeholder: t('Tên checkpoint', 'Checkpoint name'),
        'aria-label': t('Tên checkpoint', 'Checkpoint name'),
    });
    const createButton = el('button', {
        type: 'button', class: 'cn-button small', 'data-action': 'history-checkpoint',
        text: t('Tạo checkpoint', 'Create checkpoint'),
    });
    const body = el('div', { 'data-role': 'history-body' });
    const panel = el('div', {
        class: 'cn-ide-popover',
        id: panelId,
        role: 'group',
        'aria-label': t('Lịch sử nháp', 'Draft history'),
        hidden: true,
    }, [
        el('div', { class: 'cn-ide-popover-head' }, [
            el('strong', { text: t('Lịch sử nháp', 'Draft history') }),
            statusLabel,
        ]),
        el('div', { class: 'cn-ide-popover-row' }, [nameInput, createButton]),
        body,
    ]);
    const trigger = el('button', {
        type: 'button', class: 'cn-button small', 'data-action': 'open-history',
        'aria-expanded': 'false', 'aria-controls': panelId,
        text: t('Lịch sử nháp', 'Draft history'),
    });
    const element = el('span', { 'data-role': 'ide-history-popover' }, [trigger, panel]);

    function syncCreateButton() {
        createButton.disabled = !String(nameInput.value ?? '').trim() || !canCreateNow();
    }
    function renderStatus() {
        const labels = RING_LABELS[state.status];
        statusLabel.textContent = labels ? t(labels[0], labels[1]) : '—';
        statusLabel.setAttribute('data-status', labels ? state.status : 'unknown');
    }
    function diffRow(row) {
        const kind = row?.kind === 'add' || row?.kind === 'del' ? row.kind : 'ctx';
        return el('span', {
            class: `cn-diff-line is-${kind === 'ctx' ? 'same' : kind}`,
            'data-kind': kind,
            text: String(row?.text ?? ''),
        });
    }
    function buildRow(version, index) {
        const id = String(version?.id ?? `version-${index}`);
        const meta = [version?.layer, version?.runtime].filter(Boolean).join(' · ');
        const diffButton = el('button', {
            type: 'button',
            class: 'cn-button small',
            'data-action': 'history-diff',
            'data-version-id': id,
            'aria-expanded': 'false',
            text: t('Xem khác biệt', 'View diff'),
        });
        const restoreButton = el('button', {
            type: 'button',
            class: 'cn-button small cn-ide-popover-danger',
            'data-action': 'history-restore',
            'data-version-id': id,
            text: t('Khôi phục', 'Restore'),
        });
        const host = el('div', { 'data-role': 'diff', 'data-version-id': id, hidden: true });
        const entry = { host, button: diffButton, filled: false };
        diffEntries.push(entry);
        diffButton.addEventListener('click', () => {
            for (const other of diffEntries) {
                if (other === entry) continue;
                other.host.hidden = true;
                other.button.setAttribute('aria-expanded', 'false');
            }
            if (host.hidden && !entry.filled) {
                entry.filled = true;
                try {
                    const rows = diffRows(getDiff(id));
                    host.replaceChildren(...(rows.length ? rows.map(diffRow) : [
                        el('div', { class: 'cn-ide-popover-empty', text: t('Không có thay đổi.', 'No changes.') }),
                    ]));
                } catch {
                    host.replaceChildren(el('div', {
                        class: 'cn-ide-popover-empty',
                        text: t('Không thể tính khác biệt.', 'Diff unavailable.'),
                    }));
                }
            }
            host.hidden = !host.hidden;
            diffButton.setAttribute('aria-expanded', String(!host.hidden));
        }, { signal });
        restoreButton.addEventListener('click', () => onRestore(id), { signal });
        const row = el('div', { class: 'cn-ide-popover-row', 'data-version-id': id }, [
            version?.name ? el('strong', { text: String(version.name) }) : null,
            el('span', { class: 'cn-muted', text: `${formatDateTime(version?.at)}${meta ? ` · ${meta}` : ''}` }),
            el('span', { class: 'cn-muted', text: formatBytes(version?.bytes) }),
            diffButton,
            restoreButton,
        ]);
        return [row, host];
    }
    function renderVersions() {
        const versions = Array.isArray(state.versions) ? state.versions : [];
        diffEntries.length = 0;
        if (!versions.length) {
            body.replaceChildren(
                el('div', { class: 'cn-ide-popover-empty', text: t('Chưa có bản lưu nào.', 'No saved versions yet.') }),
            );
            return;
        }
        body.replaceChildren(...versions.flatMap(buildRow));
    }
    function render() {
        renderStatus();
        syncCreateButton();
        renderVersions();
    }
    function open() {
        if (disposed || opened) return;
        const active = typeof document === 'undefined' ? null : document.activeElement;
        const inBody = typeof document === 'undefined' || !document.body || active === document.body;
        opener = active && !inBody && typeof active.focus === 'function' ? active : trigger;
        opened = true;
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        onOpenChange(true);
        collectFocusable(panel)[0]?.focus?.();
    }
    function close() {
        if (disposed || !opened) return;
        opened = false;
        panel.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        onOpenChange(false);
        opener?.focus?.();
    }

    createButton.addEventListener('click', () => {
        const name = String(nameInput.value ?? '').trim();
        if (!name || !canCreateNow()) return;
        onCheckpoint({ name, source: getCurrent() });
        nameInput.value = '';
        syncCreateButton();
    }, { signal });
    nameInput.addEventListener('input', syncCreateButton, { signal });
    trigger.addEventListener('click', () => (opened ? close() : open()), { signal });
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault?.();
            close();
            return;
        }
        if (!ROVING_KEYS.includes(event.key) || !panel.contains(event.target)) return;
        const list = collectFocusable(panel);
        if (!list.length) return;
        const from = list.indexOf(event.target);
        let next = from;
        if (event.key === 'ArrowDown') next = from < 0 ? 0 : (from + 1) % list.length;
        else if (event.key === 'ArrowUp') next = from < 0 ? list.length - 1 : (from - 1 + list.length) % list.length;
        else if (event.key === 'Home') next = 0;
        else next = list.length - 1;
        event.preventDefault?.();
        for (const item of list) item.tabIndex = -1;
        list[next].tabIndex = 0;
        list[next].focus?.();
    }, { signal });

    function refresh(next) {
        if (next && typeof next === 'object') {
            state = Object.freeze({
                status: next.status ?? state.status,
                versions: Array.isArray(next.versions) ? next.versions : state.versions,
            });
        }
        render();
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        controller.abort();
        opened = false;
        panel.hidden = true;
        trigger.disabled = true;
    }

    render();
    return { element, trigger, panel, open, close, isOpen: () => opened, refresh, dispose };
}
