/**
 * Workspace draft-history adapter (phase 2 / BUG-UI-02).
 *
 * Live bridge between `domain/ide-history.mjs` (autosave ring, named checkpoints,
 * immutable submitted copies, retention and owner isolation) and the
 * presentational `createIdeHistoryPopover`. Every write replaces the immutable
 * history value; nothing here touches the editor or storage. `onRestore` only
 * forwards the selected snapshot to the caller, which owns confirmation and the
 * actual editor write.
 */
import { formatDateTime } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import {
    MAX_DIFF_LINES,
    createHistory,
    diffVersions,
    listEntries,
    recordAutosave,
    recordSubmitted,
    saveCheckpoint,
    selectEntry,
} from '../../domain/ide-history.mjs';
import { createIdeHistoryPopover } from './ide-history-popover.mjs';

const CONTEXT_LINES = 3;

function splitLines(text) {
    return String(text ?? '').replace(/\r\n/g, '\n').split('\n');
}

/** One history entry projected onto the popover row contract (real values only). */
function versionOf(entry) {
    const version = {
        id: entry.id,
        layer: entry.layer,
        at: entry.createdAt,
        runtime: entry.scope.runtimeId,
        bytes: entry.bytes,
    };
    if (entry.name) version.name = entry.name;
    return version;
}

/**
 * Unified add/del/ctx rows from the real deterministic `diffVersions` output,
 * with a small unchanged window around each hunk and a hard MAX_DIFF_LINES cap.
 */
function mapDiff(currentSource, versionSource) {
    const left = splitLines(currentSource);
    const diff = diffVersions(currentSource, versionSource);
    const rows = [];
    let cursor = 1;
    for (const hunk of diff.hunks) {
        for (let line = Math.max(cursor, hunk.fromStart - CONTEXT_LINES); line < hunk.fromStart; line += 1) {
            rows.push({ kind: 'ctx', text: left[line - 1] ?? '' });
        }
        for (const row of hunk.rows) rows.push({ kind: row.type === 'del' ? 'del' : 'add', text: row.text });
        cursor = hunk.fromStart + hunk.fromCount;
    }
    for (let line = cursor; line < Math.min(cursor + CONTEXT_LINES, left.length + 1); line += 1) {
        rows.push({ kind: 'ctx', text: left[line - 1] ?? '' });
    }
    return rows.slice(0, MAX_DIFF_LINES);
}

export function createWorkspaceHistoryPanel({
    owner = 'guest',
    scope,
    getSource = () => '',
    getStatus = () => 'unknown',
    onRestore = () => {},
    onRelabel = null,
    attrTx = null,
    tx = null,
    now = () => Date.now(),
} = {}) {
    const ownerKey = String(owner || 'guest');
    let history = createHistory(ownerKey);
    let activeScope = scope;

    const bindAttr = typeof attrTx === 'function'
        ? attrTx
        : (node, name, vi, en) => {
            node.setAttribute(name, vi);
            if (typeof onRelabel === 'function') onRelabel(() => node.setAttribute(name, t(vi, en)));
            return node;
        };
    const bindText = typeof tx === 'function'
        ? tx
        : (node, vi, en) => {
            node.textContent = vi;
            if (typeof onRelabel === 'function') onRelabel(() => { node.textContent = t(vi, en); });
            return node;
        };

    function sourceNow() {
        try {
            return String(getSource?.() ?? '');
        } catch {
            return '';
        }
    }

    function statusNow() {
        try {
            const value = getStatus?.();
            return typeof value === 'string' && value ? value : 'unknown';
        } catch {
            return 'unknown';
        }
    }

    function buildVersions() {
        const entries = (layer) => listEntries(history, { owner: ownerKey, scope: activeScope, layer });
        return [...entries('manual'), ...entries('submitted'), ...entries('autosave')]
            .map(versionOf)
            .sort((left, right) => right.at - left.at);
    }

    function refresh() {
        let versions = [];
        try {
            versions = buildVersions();
        } catch {
            // An invalid scope never invents rows: it renders the empty list.
            versions = [];
        }
        popover.refresh({ status: statusNow(), versions });
    }

    function getDiff(versionId) {
        const entry = selectEntry(history, { owner: ownerKey, entryId: versionId });
        if (!entry) return [];
        return mapDiff(sourceNow(), entry.source);
    }

    function restoreById(versionId) {
        const entry = selectEntry(history, { owner: ownerKey, entryId: versionId });
        if (!entry) return;
        // The caller confirms and writes the editor; this adapter never does.
        onRestore(entry.source, entry);
    }

    function checkpoint({ name, source }) {
        if (!name || typeof source !== 'string') return;
        try {
            history = saveCheckpoint(history, {
                owner: ownerKey,
                scope: activeScope,
                name,
                source,
                now: now(),
            });
            refresh();
        } catch {
            // Invalid name/size/owner leaves the immutable history untouched.
        }
    }

    const popover = createIdeHistoryPopover({
        getCurrent: () => sourceNow(),
        canCheckpoint: () => true,
        getDiff,
        onRestore: restoreById,
        onCheckpoint: checkpoint,
        formatDateTime,
        onOpenChange: (open) => {
            if (open) refresh();
        },
    });

    bindText(popover.trigger, 'Lịch sử nháp', 'Draft history');
    bindAttr(popover.trigger, 'aria-label', 'Lịch sử nháp', 'Draft history');
    bindAttr(popover.trigger, 'title', 'Lịch sử nháp', 'Draft history');

    function commit(next) {
        if (next === history) return;
        history = next;
        if (popover.isOpen()) refresh();
    }

    return {
        trigger: popover.trigger,
        element: popover.element,
        popover,
        getHistory: () => history,
        noteEdit({ source, digest } = {}) {
            try {
                commit(recordAutosave(history, {
                    owner: ownerKey,
                    scope: activeScope,
                    source,
                    now: now(),
                    sourceDigest: digest,
                }));
            } catch {
                // Owner/scope/size failure records nothing.
            }
        },
        noteSubmitted({ source, recordId, generation, customTestsDigest = null } = {}) {
            try {
                commit(recordSubmitted(history, {
                    owner: ownerKey,
                    scope: activeScope,
                    source,
                    recordId,
                    generation,
                    customTestsDigest,
                    now: now(),
                }));
            } catch {
                // Conflicts and invalid records never rewrite a submitted copy.
            }
        },
        setScope(nextScope) {
            if (nextScope && typeof nextScope === 'object') activeScope = nextScope;
            refresh();
        },
        refresh,
        dispose() {
            popover.dispose();
        },
    };
}
