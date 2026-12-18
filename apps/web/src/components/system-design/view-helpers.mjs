import { CONFIG_LABELS, TIER_LABELS } from '../../domain/sysdesign/labels.mjs';

export const CANVAS_W = 820;
export const CANVAS_H = 420;
export const NODE_W = 158;
export const NODE_H = 74;
export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2.5;

export const clamp = (min, max, v) => Math.max(min, Math.min(max, v));

/** Shared localization and geometry helpers for the System Design views. */
export function createSysDesignViewHelpers(t) {
    const cfgLabel = (key) => {
        const pair = CONFIG_LABELS[key];
        return pair ? t(pair.vi, pair.en) : key;
    };
    const tierLabelOf = (tid) => {
        const pair = TIER_LABELS[tid];
        return pair ? t(pair.vi, pair.en) : tid;
    };
    return { cfgLabel, tierLabelOf };
}
