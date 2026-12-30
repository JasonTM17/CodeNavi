// Phase 29 pure accessibility model: focus order, skip links, accessible names,
// error announcements, non-color status encoding, non-drag keyboard placement,
// canonical keymap table for tab/modal/editor/studio, table cell navigation and
// polling live-region throttling.
//
// Pure module: zero DOM globals, zero I/O, zero imports. All inputs are plain
// descriptors collected by callers (tests, audits or UI adapters).

export const KEYMAP_SURFACES = Object.freeze(['tab', 'modal', 'editor', 'studio']);
export const TAB_ACTIVATION_MODE = 'automatic';
export const EDITOR_ESCAPE_GUIDANCE = 'Nhấn Tab ngay để thoát khỏi trình soạn thảo. Nhấn phím khác để tiếp tục gõ.';
export const EDITOR_DEFAULT_GUIDANCE = 'Trong trình soạn thảo: Tab thụt đầu dòng; Ctrl+Enter chạy/nộp; Escape rồi Tab ngay để thoát editor.';

function normText(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function clampIndex(index, count) {
    if (count <= 0) return -1;
    if (index < 0) return 0;
    if (index >= count) return count - 1;
    return index;
}

/** Wrap-around index used by roving tabindex lists and modal candidate lists. */
export function nextRovingIndex(count, currentIndex, delta, wrap = true) {
    if (!Number.isFinite(count) || count <= 0) return -1;
    const raw = (Number.isInteger(currentIndex) ? currentIndex : 0) + delta;
    if (wrap) return ((raw % count) + count) % count;
    return clampIndex(raw, count);
}

/**
 * Whether a descriptor participates in sequential keyboard navigation (Tab).
 * Browser semantics: positive tabindex comes first, tabindex="-1" is excluded,
 * disabled/hidden/inert/display:none/visibility:hidden are skipped. aria-hidden
 * alone does NOT remove native tabbability (it is a separate conformance flag).
 */
export function isSequentialFocusable(desc = {}) {
    return sequentialSkipReason(desc) === null;
}

export function sequentialSkipReason(desc = {}) {
    if (!desc || desc.id === undefined || desc.id === null) return 'missing-id';
    if (desc.disabled === true) return 'disabled';
    if (desc.hidden === true || desc.hiddenAttr === true) return 'hidden';
    if (desc.ancestorHidden === true || desc.display === 'none') return 'display-none';
    if (desc.visibility === 'hidden' || desc.visibility === 'collapse') return 'visibility-hidden';
    if (desc.inert === true || desc.ancestorInert === true) return 'inert';
    if (desc.tagName && String(desc.tagName).toUpperCase() === 'INPUT' && String(desc.type || '').toLowerCase() === 'hidden') {
        return 'input-type-hidden';
    }
    const tabIndex = desc.tabIndex;
    if (typeof tabIndex === 'number' && tabIndex < 0) return 'negative-tabindex';
    if (typeof tabIndex !== 'number' && desc.focusableNatively === false) return 'not-natively-focusable';
    return null;
}

/**
 * Sequential focus order per HTML spec: positive tabindex ascending (ties by DOM
 * order), then tabindex=0 / implicit focusables in DOM order. Also reports
 * `matchesDomOrder` (true when no positive tabindex perturbs reading order).
 */
export function computeFocusOrder(descriptors = []) {
    const list = Array.isArray(descriptors) ? descriptors : [];
    const skipped = [];
    const eligible = [];
    list.forEach((desc, domIndex) => {
        const reason = sequentialSkipReason(desc);
        if (reason) skipped.push({ id: desc?.id ?? null, reason });
        else eligible.push({ id: desc.id, domIndex, tabIndex: typeof desc.tabIndex === 'number' ? desc.tabIndex : 0 });
    });
    const sorted = [...eligible].sort((a, b) => {
        const posA = a.tabIndex > 0 ? a.tabIndex : Number.MAX_SAFE_INTEGER;
        const posB = b.tabIndex > 0 ? b.tabIndex : Number.MAX_SAFE_INTEGER;
        if (posA !== posB) return posA - posB;
        return a.domIndex - b.domIndex;
    });
    const positiveTabIndexCount = eligible.filter((e) => e.tabIndex > 0).length;
    const domOnlyOrder = eligible.map((e) => e.id);
    const order = sorted.map((e) => e.id);
    return {
        order,
        skipped,
        eligibleCount: eligible.length,
        positiveTabIndexCount,
        matchesDomOrder: positiveTabIndexCount === 0 && order.join('\u0000') === domOnlyOrder.join('\u0000'),
    };
}

/** Heading outline check: h1 present, levels increase by at most 1 (no skipped level). */
export function checkHeadingsHierarchy(headings = []) {
    const levels = headings.map((h) => Number(typeof h === 'object' ? h.level : h));
    const skippedLevelPairs = [];
    for (let i = 1; i < levels.length; i += 1) {
        if (Number.isFinite(levels[i]) && Number.isFinite(levels[i - 1]) && levels[i] > levels[i - 1] + 1) {
            skippedLevelPairs.push({ fromIndex: i - 1, fromLevel: levels[i - 1], toIndex: i, toLevel: levels[i] });
        }
    }
    const h1Count = levels.filter((l) => l === 1).length;
    return {
        levels,
        h1Count,
        skippedLevelPairs,
        ok: h1Count >= 1 && skippedLevelPairs.length === 0 && levels.every((l) => l >= 1 && l <= 6),
    };
}

/**
 * Skip-link contract: same-page fragment target that exists uniquely, is a main
 * landmark (or explicitly allowed target), is programmatically focusable, link is
 * first Tab stop and becomes visible on focus, and next Tab lands inside main.
 */
export function validateSkipLink({ href = '', target = null, targetMatchCount = 1, firstTabStop = false, visibleOnFocus = false, nextFocusInsideMain = false } = {}) {
    const fragment = typeof href === 'string' && href.startsWith('#') && href.length > 1 ? href.slice(1) : null;
    const targetId = target?.id ?? null;
    const checks = {
        fragmentHref: Boolean(fragment),
        targetExists: Boolean(target && targetId !== null && fragment === targetId),
        targetUnique: targetMatchCount === 1,
        mainLandmark: Boolean(target?.isMainLandmark === true || String(target?.tagName || '').toUpperCase() === 'MAIN' || target?.role === 'main'),
        programmaticFocusable: Boolean(target && (target.tabIndex === -1 || (target.tabIndex === 0 && target.focusableNatively !== false) || (target.focusableNatively === true && typeof target.tabIndex !== 'number'))),
        firstTabStop: firstTabStop === true,
        visibleOnFocus: visibleOnFocus === true,
        nextFocusInsideMain: nextFocusInsideMain === true,
    };
    return { ok: Object.values(checks).every(Boolean), checks };
}

/**
 * Accessible name computation per practical precedence: aria-label > aria-labelledby
 * resolved text > explicit label text > non-hidden text content > title > svgTitle.
 */
export function computeAccessibleName(desc = {}) {
    const ariaLabel = normText(desc.ariaLabel);
    if (ariaLabel) return { name: ariaLabel, source: 'aria-label' };
    const labelledBy = Array.isArray(desc.ariaLabelledByTexts) ? normText(desc.ariaLabelledByTexts.join(' ')) : '';
    if (labelledBy) return { name: labelledBy, source: 'aria-labelledby' };
    const labelText = normText(desc.labelText);
    if (labelText) return { name: labelText, source: 'label' };
    const text = normText(desc.visibleTextContent ?? desc.textContent);
    if (text) return { name: text, source: 'text' };
    const title = normText(desc.title);
    if (title) return { name: title, source: 'title' };
    const svgTitle = normText(desc.svgTitle);
    if (svgTitle) return { name: svgTitle, source: 'svg-title' };
    return { name: '', source: 'none' };
}

/** Icon-only button accessible-name audit: flags icon-only controls lacking a name. */
export function checkIconAccessibleName(items = []) {
    const results = (Array.isArray(items) ? items : []).map((item) => {
        const { name, source } = computeAccessibleName(item);
        const iconOnlyUnnamed = Boolean(item?.isIconOnly) && name.length === 0;
        return { id: item?.id ?? null, isIconOnly: Boolean(item?.isIconOnly), name, source, ok: name.length > 0, iconOnlyUnnamed };
    });
    const iconOnlyUnnamedCount = results.filter((r) => r.iconOnlyUnnamed).length;
    const iconOnlyCount = results.filter((r) => r.isIconOnly).length;
    return { results, iconOnlyCount, iconOnlyUnnamedCount, ok: results.every((r) => r.ok) };
}

/** Validation error announcement contract: aria-invalid + aria-describedby + alert/live. */
export function validateErrorAnnouncement(desc = {}) {
    const describedByTokens = String(desc.ariaDescribedBy || '').split(/\s+/).filter(Boolean);
    const targets = Array.isArray(desc.describedTargets) ? desc.describedTargets : [];
    const resolvedErrorTargets = describedByTokens.filter((token) =>
        targets.some((t) => t && t.id === token && normText(t.text).length > 0),
    );
    const errorRole = desc.errorRole ?? null;
    const errorLive = desc.errorAriaLive ?? null;
    const statusLive = desc.statusAriaLive ?? null;
    const hasLiveRegion = errorRole === 'alert' || errorLive === 'assertive' || errorLive === 'polite' || statusLive === 'polite' || statusLive === 'assertive';
    const checks = {
        ariaInvalidTrue: desc.ariaInvalid === 'true',
        hasDescribedBy: describedByTokens.length > 0,
        describedByResolvesNonEmptyText: resolvedErrorTargets.length > 0,
        liveOrAlertPresent: hasLiveRegion,
        errorTextNonEmpty: normText(desc.errorText).length > 0,
    };
    return { ok: Object.values(checks).every(Boolean), checks, resolvedDescribedIds: resolvedErrorTargets };
}

/**
 * Non-color status encoding: every badge carries a non-color channel (text label
 * or symbol glyph) and distinct statuses have pairwise-distinct non-color
 * signatures so stripping color still distinguishes every verdict.
 */
export function checkNonColorStatusEncoding(items = []) {
    const rows = (Array.isArray(items) ? items : []).map((item) => {
        const textLabel = normText(item?.textLabel ?? item?.textContent);
        const symbolGlyph = normText(item?.symbolGlyph);
        const hasNonColor = textLabel.length > 0 || symbolGlyph.length > 0;
        return {
            id: item?.id ?? item?.statusCode ?? null,
            statusCode: item?.statusCode ?? null,
            textLabel,
            symbolGlyph,
            hasNonColor,
            signature: `${textLabel}|${symbolGlyph}`,
        };
    });
    const signatures = new Set(rows.map((r) => r.signature));
    return {
        items: rows,
        allHaveNonColorChannel: rows.length > 0 && rows.every((r) => r.hasNonColor),
        signaturesDistinct: signatures.size === rows.length && rows.length > 0,
        ok: rows.length > 0 && rows.every((r) => r.hasNonColor) && signatures.size === rows.length,
    };
}

// Canonical keymap table for tab, modal, editor and studio. Activation mode for
// tabs is `automatic` (Arrow keys move focus AND select immediately, wrapping).
export const KEYMAP_TABLE = Object.freeze([
    { surface: 'tab', key: 'Tab', action: 'leaveTablist', preventDefault: false, descriptionVi: 'Vào tab đang chọn (tabindex=0) và Tab tiếp ra khỏi tablist tới panel/điều khiển kế tiếp.' },
    { surface: 'tab', key: 'ArrowRight', action: 'moveTabNext', preventDefault: true, descriptionVi: 'Tab kế tiếp theo vòng (wrap), chuyển focus và kích hoạt ngay (automatic).' },
    { surface: 'tab', key: 'ArrowLeft', action: 'moveTabPrev', preventDefault: true, descriptionVi: 'Tab trước đó theo vòng (wrap), chuyển focus và kích hoạt ngay (automatic).' },
    { surface: 'tab', key: 'Home', action: 'firstTab', preventDefault: true, descriptionVi: 'Về tab đầu tiên và kích hoạt.' },
    { surface: 'tab', key: 'End', action: 'lastTab', preventDefault: true, descriptionVi: 'Tới tab cuối cùng và kích hoạt.' },
    { surface: 'tab', key: 'Enter/Space', action: 'activateTab', preventDefault: true, descriptionVi: 'Kích hoạt tab đang focus (idempotent ở automatic).' },
    { surface: 'modal', key: 'Tab', action: 'trapTabForward', preventDefault: true, descriptionVi: 'Giữ focus trong dialog, cuối vòng quay về phần tử đầu.' },
    { surface: 'modal', key: 'Shift+Tab', action: 'trapTabBackward', preventDefault: true, descriptionVi: 'Giữ focus trong dialog theo chiều ngược, đầu vòng quay về phần tử cuối.' },
    { surface: 'modal', key: 'Escape', action: 'closeModalAndRestoreFocus', preventDefault: true, descriptionVi: 'Đóng dialog đúng 1 lần, gỡ inert nền và trả focus về nút mở đúng 1 lần.' },
    { surface: 'editor', key: 'Tab', action: 'indentCode', preventDefault: true, descriptionVi: 'Khi chưa bật cờ thoát: thụt đầu dòng và giữ focus trong editor.' },
    { surface: 'editor', key: 'Shift+Tab', action: 'outdentOrExitWhenArmed', preventDefault: true, descriptionVi: 'Thụt lùi khi đang gõ; nếu vừa Escape thì thoát editor lùi về phần tử trước.' },
    { surface: 'editor', key: 'Escape', action: 'armEditorExit', preventDefault: true, descriptionVi: 'Bật cờ thoát, hiện hướng dẫn thoát và thông báo polite: nhấn Tab ngay để thoát editor.' },
    { surface: 'editor', key: 'Tab (sau Escape)', action: 'exitEditorNext', preventDefault: true, descriptionVi: 'Thoát editor tới phần tử focus được kế tiếp bên ngoài editor (WCAG 2.1.2, không kẹt).' },
    { surface: 'editor', key: 'Control+Enter', action: 'submitOrRun', preventDefault: true, descriptionVi: 'Chạy/nộp bài trực tiếp từ editor (chord tách biệt với Tab thụt đầu dòng).' },
    { surface: 'editor', key: 'Printable/Arrow/Backspace', action: 'disarmEditorExit', preventDefault: false, descriptionVi: 'Gõ phím khác sau Escape hủy cờ thoát để tránh thoát ngoài ý muốn.' },
    { surface: 'studio', key: 'g', action: 'focusStudioGraph', preventDefault: true, descriptionVi: 'Khi không đang gõ trong ô nhập: đưa focus vào vùng sơ đồ studio.' },
    { surface: 'studio', key: 'Enter/Space (trên nút nguồn)', action: 'selectSourceForPlacement', preventDefault: true, descriptionVi: 'Chọn nguồn tạo cạnh không kéo thả, mở bộ chọn đích và đọc hướng dẫn.' },
    { surface: 'studio', key: 'ArrowRight/ArrowLeft/Tab (đang chọn đích)', action: 'moveTargetCandidate', preventDefault: true, descriptionVi: 'Duyệt đích; thông báo mô tả đích TRƯỚC khi đặt (aria-live polite).' },
    { surface: 'studio', key: 'Enter/Space (đích)', action: 'confirmPlacement', preventDefault: true, descriptionVi: 'Đặt cạnh đã chọn, thông báo kết quả SAU khi đặt và trả focus về nút nguồn.' },
    { surface: 'studio', key: 'Escape (đang chọn đích)', action: 'cancelPlacement', preventDefault: true, descriptionVi: 'Hủy đặt cạnh, không đổi đồ thị và trả focus về nút nguồn đúng 1 lần.' },
    { surface: 'studio', key: 'Control+z / Meta+z', action: 'undoPlacement', preventDefault: true, descriptionVi: 'Hoàn tác lần đặt cạnh gần nhất (undoable history).' },
]);

function keyEventFields(input = {}) {
    return {
        key: String(input.key ?? ''),
        ctrlKey: input.ctrlKey === true,
        metaKey: input.metaKey === true,
        shiftKey: input.shiftKey === true,
        altKey: input.altKey === true,
    };
}

/** Pure key resolver shared by the keymap table and DOM adapters in tests/audits. */
export function resolveKeymapAction(surface, keyInput = {}, state = {}) {
    const { key, ctrlKey, metaKey, shiftKey, altKey } = keyEventFields(keyInput);
    const mod = ctrlKey || metaKey;

    if (surface === 'tab') {
        if (key === 'Tab') return { action: 'leaveTablist', preventDefault: false };
        if (!mod && !altKey && key === 'ArrowRight') return { action: 'moveTabNext', delta: 1, select: true, preventDefault: true };
        if (!mod && !altKey && key === 'ArrowLeft') return { action: 'moveTabPrev', delta: -1, select: true, preventDefault: true };
        if (!mod && !altKey && key === 'Home') return { action: 'firstTab', select: true, preventDefault: true };
        if (!mod && !altKey && key === 'End') return { action: 'lastTab', select: true, preventDefault: true };
        if (!mod && !altKey && (key === 'Enter' || key === ' ')) return { action: 'activateTab', preventDefault: true };
        return { action: 'none', preventDefault: false };
    }

    if (surface === 'modal') {
        if (key === 'Tab' && !mod && !altKey) return { action: shiftKey ? 'trapTabBackward' : 'trapTabForward', direction: shiftKey ? -1 : 1, preventDefault: false };
        if (key === 'Escape' && !mod && !altKey) return { action: 'closeModalAndRestoreFocus', restoreFocusCount: 1, preventDefault: true };
        return { action: 'none', preventDefault: false };
    }

    if (surface === 'editor') {
        if (key === 'Enter' && mod && !altKey) {
            return { action: 'submitOrRun', chord: mod && ctrlKey ? 'Control+Enter' : 'Meta+Enter', exitArmed: false, preventDefault: true };
        }
        if (key === 'Escape' && !mod && !altKey) {
            return { action: 'armEditorExit', exitArmed: true, showExitGuidance: true, announcement: EDITOR_ESCAPE_GUIDANCE, preventDefault: true };
        }
        if (key === 'Tab' && !mod && !altKey) {
            if (state.exitArmed === true) {
                return {
                    action: shiftKey ? 'exitEditorPrev' : 'exitEditorNext',
                    exitArmed: false,
                    direction: shiftKey ? -1 : 1,
                    announcement: 'Đã thoát trình soạn thảo.',
                    preventDefault: true,
                };
            }
            return { action: shiftKey ? 'outdentCode' : 'indentCode', exitArmed: false, preventDefault: true };
        }
        return { action: 'disarmEditorExit', exitArmed: false, preventDefault: false };
    }

    if (surface === 'studio') {
        const phase = state.phase === 'picking' ? 'picking' : 'idle';
        if (!mod && !altKey && !shiftKey && (key === 'g' || key === 'G')) {
            return { action: 'focusStudioGraph', preventDefault: true };
        }
        if (key === 'z' && mod && !altKey) return { action: 'undoPlacement', preventDefault: true };
        if (phase === 'picking') {
            if (!mod && !altKey && (key === 'ArrowRight' || key === 'ArrowDown' || (key === 'Tab' && !shiftKey))) {
                return { action: 'moveTargetCandidate', delta: 1, announceBeforeDrop: true, preventDefault: true };
            }
            if (!mod && !altKey && (key === 'ArrowLeft' || key === 'ArrowUp' || (key === 'Tab' && shiftKey))) {
                return { action: 'moveTargetCandidate', delta: -1, announceBeforeDrop: true, preventDefault: true };
            }
            if (!mod && !altKey && (key === 'Enter' || key === ' ')) {
                return { action: 'confirmPlacement', announceAfterDrop: true, preventDefault: true };
            }
            if (!mod && !altKey && key === 'Escape') {
                return { action: 'cancelPlacement', returnFocusToSource: true, preventDefault: true };
            }
            return { action: 'none', preventDefault: false };
        }
        if (!mod && !altKey && (key === 'Enter' || key === ' ')) {
            return { action: 'selectSourceForPlacement', preventDefault: true };
        }
        if (!mod && !altKey && !shiftKey && (key === 'w' || key === 'W')) {
            return { action: 'toggleWireTool', preventDefault: true };
        }
        if (!mod && !altKey && key === 'Escape') return { action: 'clearStudioSelection', preventDefault: false };
        return { action: 'none', preventDefault: false };
    }

    return { action: 'none', preventDefault: false };
}

export function formatStudioInstruction(sourceLabel) {
    return `Đã chọn nguồn ${normText(sourceLabel)}. Dùng mũi tên hoặc Tab chọn đích, Enter để đặt, Escape để hủy.`;
}

export function formatTargetBeforeDrop(targetLabel, position, total) {
    return `Đích ${position}/${total}: ${normText(targetLabel)}. Mô tả trước khi đặt — nhấn Enter để đặt cạnh, Escape để hủy.`;
}

export function formatPlacementAfterDrop(sourceLabel, targetLabel, verb = 'đã đặt cạnh') {
    return `Kết quả sau khi đặt: ${verb} từ ${normText(sourceLabel)} đến ${normText(targetLabel)}.`;
}

/**
 * Pure non-drag placement session reducer. Never performs DOM mutations; returns
 * `{ state, announcements, effects }` so adapters can apply DOM/ARIA updates and
 * tests can assert exact announcement-before-drop and result-after-drop order.
 */
export function createKeyboardPlacementSession({ sourceId = null, sourceLabel = '', candidates = [] } = {}) {
    return {
        phase: sourceId ? 'picking' : 'idle',
        sourceId,
        sourceLabel: normText(sourceLabel || sourceId || ''),
        candidateIndex: 0,
        candidates: candidates.map((c) => ({ id: c.id, label: normText(c.label || c.id) })),
        placedEdges: [],
        announcementSeq: 0,
        lastAnnouncement: '',
    };
}

export function reduceKeyboardPlacement(current, event = {}) {
    const prev = current || createKeyboardPlacementSession();
    const base = {
        ...prev,
        candidates: prev.candidates.map((c) => ({ ...c })),
        placedEdges: prev.placedEdges.map((e) => ({ ...e })),
    };
    const announcements = [];
    const effects = [];
    const pushAnnounce = (kind, text, flags = {}) => {
        base.announcementSeq += 1;
        base.lastAnnouncement = text;
        announcements.push({ seq: base.announcementSeq, kind, text, ...flags });
    };

    let actionDesc;
    if (event.type === 'SELECT_SOURCE') {
        actionDesc = { action: 'selectSourceForPlacement', preventDefault: true };
        base.sourceId = event.sourceId;
        base.sourceLabel = normText(event.sourceLabel || event.sourceId);
        base.candidates = (event.candidates || []).map((c) => ({ id: c.id, label: normText(c.label || c.id) }));
        base.candidateIndex = 0;
    } else if (event.type === 'UNDO') {
        actionDesc = { action: 'undoPlacement', preventDefault: true };
    } else {
        actionDesc = resolveKeymapAction('studio', event.keyInput || { key: event.key }, base);
    }

    switch (actionDesc.action) {
        case 'selectSourceForPlacement': {
            if (!base.sourceId) break;
            base.phase = 'picking';
            base.candidateIndex = 0;
            pushAnnounce('instruction', formatStudioInstruction(base.sourceLabel), { beforeDrop: true });
            const first = base.candidates[0];
            if (first) {
                pushAnnounce('target-before-drop', formatTargetBeforeDrop(first.label, 1, base.candidates.length), { beforeDrop: true });
                effects.push({ type: 'FOCUS_CANDIDATE', candidateId: first.id });
            }
            break;
        }
        case 'moveTargetCandidate': {
            if (base.phase !== 'picking' || base.candidates.length === 0) break;
            base.candidateIndex = nextRovingIndex(base.candidates.length, base.candidateIndex, actionDesc.delta, true);
            const target = base.candidates[base.candidateIndex];
            pushAnnounce('target-before-drop', formatTargetBeforeDrop(target.label, base.candidateIndex + 1, base.candidates.length), { beforeDrop: true });
            effects.push({ type: 'FOCUS_CANDIDATE', candidateId: target.id });
            break;
        }
        case 'confirmPlacement': {
            if (base.phase !== 'picking' || base.candidates.length === 0) break;
            const target = base.candidates[base.candidateIndex];
            const edge = { from: base.sourceId, to: target.id, kind: 'sync' };
            base.placedEdges.push(edge);
            pushAnnounce('placement-after-drop', formatPlacementAfterDrop(base.sourceLabel, target.label), { afterDrop: true });
            effects.push({ type: 'PLACE_EDGE', edge, returnFocusTo: base.sourceId });
            base.phase = 'idle';
            break;
        }
        case 'cancelPlacement': {
            if (base.phase !== 'picking') break;
            base.phase = 'idle';
            pushAnnounce('placement-cancelled', `Đã hủy đặt cạnh từ ${base.sourceLabel}. Focus quay lại nút nguồn.`, { cancelled: true });
            effects.push({ type: 'CANCEL_PLACEMENT', returnFocusTo: base.sourceId });
            break;
        }
        case 'undoPlacement': {
            const removed = base.placedEdges.pop() || null;
            pushAnnounce('undo', removed ? `Đã hoàn tác cạnh từ ${removed.from} đến ${removed.to}.` : 'Không có cạnh nào để hoàn tác.', { undo: true });
            effects.push({ type: 'UNDO_PLACEMENT', removed });
            break;
        }
        default:
            break;
    }

    return { state: base, announcements, effects };
}

/**
 * Polling live-region policy: announce ONLY meaningful lifecycle/verdict changes
 * (`queued` initial -> `running` -> terminal `AC`/`WA`/etc). Intermediate percent
 * ticks and repeated identical poll snapshots never re-announce.
 */
export function isTerminalJudgeStatus(status) {
    return ['finished', 'judged', 'done', 'completed'].includes(String(status || '').toLowerCase()) ||
        ['AC', 'WA', 'CE', 'TLE', 'MLE', 'RE', 'SE'].includes(String(status || ''));
}

export function pollSampleSignature(sample = {}) {
    const status = String(sample.status || '').toLowerCase();
    const verdict = sample.verdict ? String(sample.verdict) : '';
    if (isTerminalJudgeStatus(status) || verdict) return `terminal:${verdict || sample.text || status}`;
    if (status === 'running') return 'phase:running';
    if (status === 'queued' || status === 'pending') return 'phase:queued';
    return `other:${status}:${verdict}`;
}

export function shouldAnnouncePoll(previous, current) {
    if (!current) return false;
    const nextSig = pollSampleSignature(current);
    if (!previous) return true;
    const prevSig = pollSampleSignature(previous);
    return nextSig !== prevSig;
}

export function reducePollAnnouncement(state = { lastSignature: null, announcements: [] }, sample = {}) {
    const prevSample = state.lastSample || null;
    const sig = pollSampleSignature(sample);
    const announce = !state.lastSignature || (sig !== state.lastSignature && shouldAnnouncePoll(prevSample, sample));
    const message = announce
        ? (sample.announcementText || (sig.startsWith('terminal:') ? `Kết quả chấm: ${sample.verdict || sample.text}` : sig === 'phase:running' ? 'Bắt đầu chấm bài.' : 'Bài nộp đang xếp hàng.'))
        : (state.lastMessage || '');
    return {
        state: {
            lastSignature: sig,
            lastMessage: message,
            announcements: announce ? [...(state.announcements || []), message] : [...(state.announcements || [])],
        },
        announce,
        message,
    };
}

/** Roving cell navigation inside a grid/table with Arrow keys, Home, End. */
export function moveTableCell(position, key, { rowCount, colCount } = {}) {
    let row = Number(position?.row ?? 0);
    let col = Number(position?.col ?? 0);
    const keyName = typeof key === 'string' ? key : key?.key;
    if (keyName === 'ArrowRight') col += 1;
    else if (keyName === 'ArrowLeft') col -= 1;
    else if (keyName === 'ArrowDown') row += 1;
    else if (keyName === 'ArrowUp') row -= 1;
    else if (keyName === 'Home') col = 0;
    else if (keyName === 'End') col = Math.max(0, colCount - 1);
    else return { row, col, handled: false };
    return { row: clampIndex(row, rowCount), col: clampIndex(col, colCount), handled: true };
}
