// Shared modal/overlay helpers (palette, shortcut map, tour, drawer/contest).
// Keeps Tab/Shift+Tab inside the dialog root, makes the app shell inert while
// a modal layer is open, and locks background scroll through `body.cn-modal-open`.
// Helpers restore only what they changed; callers keep owning Escape handling
// and focus restoration.

const MODAL_BODY_CLASS = 'cn-modal-open';

export const FOCUSABLE_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    'summary',
    'audio[controls]',
    'video[controls]',
    '[contenteditable]:not([contenteditable="false"])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

function computedStyleReader(node) {
    const view = node?.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === 'function') {
        return (target) => view.getComputedStyle(target);
    }
    if (typeof globalThis.getComputedStyle === 'function') {
        return (target) => globalThis.getComputedStyle(target);
    }
    return null;
}

function isStyleHidden(node) {
    const getStyle = computedStyleReader(node);
    if (!getStyle) return false;
    for (let current = node; current; current = current.parentElement || null) {
        let style;
        try {
            style = getStyle(current);
        } catch {
            continue;
        }
        if (!style) continue;
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
            return true;
        }
    }
    return false;
}

function isFocusable(node) {
    if (!node || node.disabled || node.hidden) return false;
    if (node.inert === true) return false;
    if (typeof node.getAttribute === 'function') {
        if (node.getAttribute('aria-hidden') === 'true') return false;
        if (node.getAttribute('tabindex') === '-1') return false;
        if (node.getAttribute('contenteditable') === 'false') return false;
        const inertAttr = node.getAttribute('inert');
        if (inertAttr !== null && inertAttr !== undefined) return false;
    }
    if (typeof node.checkVisibility === 'function') {
        try {
            if (node.checkVisibility() === false) return false;
        } catch {}
    }
    if (typeof node.closest === 'function') {
        if (node.closest('[hidden]')) return false;
        if (node.closest('[inert]')) return false;
        if (node.closest('[aria-hidden="true"]')) return false;
    }
    if (isStyleHidden(node)) return false;
    return true;
}

/** Focusable descendants of root in DOM order. */
export function focusableWithin(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusable);
}

/** Pure wrap-around helper: next focus index when tabbing through `count` items. */
export function nextFocusIndex(count, currentIndex, backwards = false) {
    if (!Number.isFinite(count) || count <= 0) return -1;
    if (currentIndex < 0 || currentIndex >= count) return backwards ? count - 1 : 0;
    return backwards ? (currentIndex - 1 + count) % count : (currentIndex + 1) % count;
}

/**
 * Create a Tab trap for `root`.
 * - scope: 'document' (default for true modals) catches Tab even if focus
 *   escaped to body; 'root' only traps while focus is inside the root (used
 *   for the non-modal onboarding bubble).
 */
export function createFocusTrap(root, { scope = 'document', signal = null } = {}) {
    let active = false;
    let listenerTarget = null;
    let trapController = null;

    const onKeydown = (event) => {
        if (!active || event.key !== 'Tab' || event.defaultPrevented) return;
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        const items = focusableWithin(root);
        if (!items.length) {
            if (root && typeof root.focus === 'function') {
                event.preventDefault();
                root.focus({ preventScroll: true });
            }
            return;
        }
        const doc = (root && root.ownerDocument) || (typeof document !== 'undefined' ? document : null);
        const current = doc ? doc.activeElement : null;
        const idx = items.indexOf(current);
        const first = items[0];
        const last = items[items.length - 1];
        if (idx === -1) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus({ preventScroll: true });
            return;
        }
        const next = nextFocusIndex(items.length, idx, event.shiftKey);
        if (event.shiftKey ? idx === 0 : idx === items.length - 1) {
            event.preventDefault();
            items[next].focus({ preventScroll: true });
        }
    };

    const deactivate = () => {
        if (!active) return;
        active = false;
        trapController?.abort();
        trapController = null;
        listenerTarget?.removeEventListener?.('keydown', onKeydown);
        listenerTarget = null;
    };

    return {
        activate() {
            if (active || signal?.aborted) return;
            active = true;
            trapController = new AbortController();
            if (scope === 'root') {
                listenerTarget = root;
            } else {
                listenerTarget = (root && root.ownerDocument) || (typeof document !== 'undefined' ? document : null);
            }
            listenerTarget?.addEventListener?.('keydown', onKeydown, { signal: trapController.signal });
            signal?.addEventListener?.('abort', deactivate, { once: true, signal: trapController.signal });
        },
        deactivate,
        isActive: () => active,
        handleKeydown: onKeydown,
    };
}

function shouldInertNode(node, host, overlayRoot) {
    if (!node) return false;
    if (node === host || node === overlayRoot) return false;
    if (node.id === 'cn-toasts') return false;
    if (node.tagName === 'SCRIPT') return false;
    return true;
}

/**
 * Make the rest of the app shell inert while an overlay owned by `host` is open.
 * Mirrors the contest modal/pattern drawer: when #cn-overlay-root sits inside
 * #codenavi, every sibling app-shell child is inerted (overlay root, toasts and
 * scripts excluded); otherwise the app root itself is inerted, with the body as
 * a fallback. Prior inert state is saved and restored idempotently.
 * @returns {{ restore: () => void }}
 */
export function setBackgroundInert(host = null) {
    const doc = host?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return { restore() {} };
    const overlayRoot = typeof doc.querySelector === 'function' ? doc.querySelector('#cn-overlay-root') : null;
    const app = typeof doc.querySelector === 'function' ? doc.querySelector('#codenavi') : null;
    const targets = [];
    if (app && overlayRoot && typeof app.contains === 'function' && app.contains(overlayRoot)) {
        for (const node of Array.from(app.children || [])) {
            if (shouldInertNode(node, host, overlayRoot)) targets.push(node);
        }
    } else if (app) {
        if (shouldInertNode(app, host, overlayRoot)) targets.push(app);
    } else if (doc.body) {
        const root = overlayRoot || doc.body;
        for (const node of Array.from(doc.body.children || [])) {
            if (shouldInertNode(node, host, root)) targets.push(node);
        }
    }
    const entries = [];
    for (const node of targets) {
        entries.push({ node, wasInert: Boolean(node.inert) });
        node.inert = true;
    }
    let restored = false;
    return {
        restore() {
            if (restored) return;
            restored = true;
            for (const { node, wasInert } of entries) {
                node.inert = wasInert;
                if (
                    !wasInert &&
                    typeof node.removeAttribute === 'function' &&
                    typeof node.hasAttribute === 'function' &&
                    node.hasAttribute('inert')
                ) {
                    node.removeAttribute('inert');
                }
            }
            entries.length = 0;
        },
    };
}

/**
 * Lock background scroll with body.cn-modal-open, remembering whether the body
 * was already locked by another layer so restore is safe and idempotent.
 * @returns {{ restore: () => void }}
 */
export function lockBackgroundScroll(body = null) {
    const target = body || (typeof document !== 'undefined' ? document.body : null);
    if (!target || !target.classList) return { restore() {} };
    const wasLocked = target.classList.contains(MODAL_BODY_CLASS);
    target.classList.add(MODAL_BODY_CLASS);
    let restored = false;
    return {
        restore() {
            if (restored) return;
            restored = true;
            if (!wasLocked) target.classList.remove(MODAL_BODY_CLASS);
        },
    };
}

let tooltipSeq = 0;

function appendDescribedBy(node, id) {
    if (!node || typeof node.getAttribute !== 'function' || typeof node.setAttribute !== 'function') return () => {};
    const prev = node.getAttribute('aria-describedby');
    const tokens = prev ? prev.split(/\s+/).filter(Boolean) : [];
    if (!tokens.includes(id)) {
        tokens.push(id);
        node.setAttribute('aria-describedby', tokens.join(' '));
    }
    return () => {
        const current = node.getAttribute('aria-describedby');
        if (!current) return;
        const nextTokens = current.split(/\s+/).filter((tok) => tok && tok !== id);
        if (nextTokens.length) node.setAttribute('aria-describedby', nextTokens.join(' '));
        else if (typeof node.removeAttribute === 'function') node.removeAttribute('aria-describedby');
    };
}

function positionTooltip(target, tip, placement) {
    const view = target?.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!view || typeof target?.getBoundingClientRect !== 'function' || typeof tip?.getBoundingClientRect !== 'function') {
        return;
    }
    const vw = Number(view.innerWidth) || 0;
    const vh = Number(view.innerHeight) || 0;
    if (vw <= 0 || vh <= 0) return;
    const edge = 8;
    const gap = 8;
    const tr = target.getBoundingClientRect();
    const br = tip.getBoundingClientRect();
    const bw = br.width || tip.offsetWidth || 0;
    const bh = br.height || tip.offsetHeight || 0;
    const centerX = tr.left + tr.width / 2 - bw / 2;
    const centerY = tr.top + tr.height / 2 - bh / 2;
    const coords = {
        top: [centerX, tr.top - bh - gap],
        bottom: [centerX, tr.bottom + gap],
        left: [tr.left - bw - gap, centerY],
        right: [tr.right + gap, centerY],
    };
    const [rawX, rawY] = coords[placement] || coords.top;
    let resolvedPlacement = Object.hasOwn(coords, placement) ? placement : 'top';
    let x = rawX;
    let y = rawY;
    if (resolvedPlacement === 'top' && y < edge && tr.bottom + gap + bh <= vh - edge) {
        resolvedPlacement = 'bottom';
        y = tr.bottom + gap;
    } else if (resolvedPlacement === 'bottom' && y + bh > vh - edge && tr.top - gap - bh >= edge) {
        resolvedPlacement = 'top';
        y = tr.top - bh - gap;
    } else if (resolvedPlacement === 'left' && x < edge && tr.right + gap + bw <= vw - edge) {
        resolvedPlacement = 'right';
        x = tr.right + gap;
    } else if (resolvedPlacement === 'right' && x + bw > vw - edge && tr.left - gap - bw >= edge) {
        resolvedPlacement = 'left';
        x = tr.left - bw - gap;
    }
    x = Math.max(edge, Math.min(Math.max(edge, vw - bw - edge), x));
    y = Math.max(edge, Math.min(Math.max(edge, vh - bh - edge), y));
    if (tip.dataset) tip.dataset.placement = resolvedPlacement;
    if (tip.style) {
        tip.style.left = `${Math.round(x)}px`;
        tip.style.top = `${Math.round(y)}px`;
    }
}

const TOOLTIP_CLOSE_DELAY_MS = 120;

/**
 * Attach an accessible tooltip bubble (`role="tooltip"`) to `target`.
 * Supports pointer hover, keyboard focus, hoverability over the bubble across the
 * trigger-to-bubble gap (WCAG 1.4.13), and Escape dismissal while keeping
 * `aria-describedby` linked to the tooltip id.
 * Call `dispose()` to tear down timers, listeners, ARIA linkage, and DOM node.
 */
export function tooltip(
    target,
    content,
    { placement = 'top', id = null, portal = null, closeDelay = TOOLTIP_CLOSE_DELAY_MS, signal = null } = {},
) {
    if (!target) throw new Error('tooltip target element is required');
    const doc = target.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') throw new Error('tooltip requires a document');
    tooltipSeq += 1;
    const tipId = id || `cn-tooltip-${tooltipSeq}`;
    const tip = doc.createElement('span');
    tip.className = 'cn-tooltip';
    tip.id = tipId;
    tip.setAttribute('role', 'tooltip');
    tip.setAttribute('data-placement', placement);
    tip.textContent = String(content ?? '');
    tip.hidden = true;

    const host =
        portal ||
        target.parentNode ||
        (typeof doc.querySelector === 'function' ? doc.querySelector('#cn-overlay-root') : null) ||
        doc.body;
    host?.append?.(tip);

    const unlinkDescribedBy = appendDescribedBy(target, tipId);
    const controller = new AbortController();
    let open = false;
    let disposed = false;
    let pointerOnTarget = false;
    let pointerOnTip = false;
    let targetFocused = false;
    let closeTimer = null;

    const cancelClose = () => {
        if (closeTimer !== null) {
            clearTimeout(closeTimer);
            closeTimer = null;
        }
    };

    const onEscape = (event) => {
        if (!open || event?.key !== 'Escape') return;
        event.preventDefault?.();
        event.stopPropagation?.();
        hide();
    };

    const show = () => {
        cancelClose();
        if (disposed || open) return;
        open = true;
        tip.hidden = false;
        positionTooltip(target, tip, placement);
        doc.addEventListener?.('keydown', onEscape, { capture: true, signal: controller.signal });
    };

    const hide = () => {
        cancelClose();
        if (!open) return;
        open = false;
        tip.hidden = true;
        doc.removeEventListener?.('keydown', onEscape, true);
    };

    const scheduleHide = () => {
        cancelClose();
        if (pointerOnTarget || pointerOnTip || targetFocused || !open) return;
        const delay = Number.isFinite(closeDelay) && closeDelay > 0 ? closeDelay : 0;
        if (delay === 0) {
            hide();
            return;
        }
        closeTimer = setTimeout(() => {
            closeTimer = null;
            if (!pointerOnTarget && !pointerOnTip && !targetFocused) hide();
        }, delay);
    };

    const onTargetEnter = () => {
        pointerOnTarget = true;
        show();
    };
    const onTargetLeave = (event) => {
        pointerOnTarget = false;
        if (event?.relatedTarget === tip) {
            pointerOnTip = true;
            cancelClose();
            return;
        }
        scheduleHide();
    };
    const onTipEnter = () => {
        pointerOnTip = true;
        show();
    };
    const onTipLeave = (event) => {
        pointerOnTip = false;
        if (event?.relatedTarget === target) {
            pointerOnTarget = true;
            cancelClose();
            return;
        }
        if (doc.activeElement === target) {
            targetFocused = true;
            cancelClose();
            return;
        }
        scheduleHide();
    };
    const onFocus = () => {
        targetFocused = true;
        show();
    };
    const onBlur = () => {
        targetFocused = false;
        if (pointerOnTarget || pointerOnTip) return;
        hide();
    };

    const dispose = () => {
        if (disposed) return;
        pointerOnTarget = false;
        pointerOnTip = false;
        targetFocused = false;
        hide();
        disposed = true;
        controller.abort();
        unlinkDescribedBy();
        target.removeEventListener?.('pointerenter', onTargetEnter);
        target.removeEventListener?.('pointerleave', onTargetLeave);
        target.removeEventListener?.('focus', onFocus);
        target.removeEventListener?.('blur', onBlur);
        tip.removeEventListener?.('pointerenter', onTipEnter);
        tip.removeEventListener?.('pointerleave', onTipLeave);
        tip.remove?.();
    };

    if (signal?.aborted) {
        dispose();
    } else {
        target.addEventListener?.('pointerenter', onTargetEnter, { signal: controller.signal });
        target.addEventListener?.('pointerleave', onTargetLeave, { signal: controller.signal });
        target.addEventListener?.('focus', onFocus, { signal: controller.signal });
        target.addEventListener?.('blur', onBlur, { signal: controller.signal });
        tip.addEventListener?.('pointerenter', onTipEnter, { signal: controller.signal });
        tip.addEventListener?.('pointerleave', onTipLeave, { signal: controller.signal });
        signal?.addEventListener?.('abort', dispose, { once: true, signal: controller.signal });
    }

    return {
        tip,
        id: tipId,
        show,
        hide,
        isOpen: () => open,
        dispose,
    };
}
