/**
 * Pure placement helper for System Design node floating overlays
 * (quick-action toolbar and CRASHED stamp). Zero DOM or I/O dependencies.
 */

const ACTION_BAR_CLEARANCE = 40;
const CRASH_ACTION_CLEARANCE = 48;
const INGRESS_ACTION_CLEARANCE = 48;
const RIGHT_EDGE_MARGIN = 112;

/**
 * Compute safe overlay placement classes/offsets for a node card so floating
 * quick-action buttons ([wire][clone][x]) never cover the node title, the
 * CRASHED stamp, client ingress avatar heads, or clip against the top edge.
 */
export function computeNodeOverlayPlacement({
    pos,
    nodeW = 152,
    canvasW = 860,
    isCrashed = false,
    hasIngressHeads = false,
} = {}) {
    const x = Number.isFinite(pos?.x) ? pos.x : 0;
    const y = Number.isFinite(pos?.y) ? pos.y : 0;
    const neededTop = isCrashed
        ? CRASH_ACTION_CLEARANCE
        : hasIngressHeads
          ? INGRESS_ACTION_CLEARANCE
          : ACTION_BAR_CLEARANCE;
    const placeBelow = y < neededTop;
    const alignLeft = x + nodeW < RIGHT_EDGE_MARGIN || x > canvasW - nodeW - 4 && x < canvasW;
    return {
        placeBelow,
        alignLeft: Boolean(alignLeft && x < 24),
        isCrashedLift: Boolean(isCrashed && !placeBelow),
        isIngressLift: Boolean(hasIngressHeads && !placeBelow && !isCrashed),
    };
}

/**
 * Apply computed overlay placement classes onto a rendered node DOM element.
 * Safe to invoke on initial render as well as live during drag and keyboard nudge.
 */
export function applyNodeOverlayPlacement(card, opts) {
    if (!card?.classList) return;
    const placement = computeNodeOverlayPlacement(opts);
    card.classList.toggle('is-actions-below', placement.placeBelow);
    card.classList.toggle('is-actions-left', placement.alignLeft);
    card.classList.toggle('is-actions-crash-lift', placement.isCrashedLift);
    card.classList.toggle('is-actions-ingress-lift', placement.isIngressLift);
}
