/**
 * Single pure mode-to-track mapping table shared by web domain and core state.
 * Zero DOM, fetch, storage, or internal imports.
 */

export const TRACK_IDS = Object.freeze(['algorithm', 'sql', 'system_design', 'design_pattern']);

export const ALGORITHM_MODES = Object.freeze(['stdin_stdout', 'function', 'class_sequence']);

export const MODE_TO_TRACK = Object.freeze({
    stdin_stdout: 'algorithm',
    function: 'algorithm',
    class_sequence: 'algorithm',
    sql_query: 'sql',
    system_design: 'system_design',
    design_pattern: 'design_pattern',
});

/** Return the track ID only for known modes; never coerces unknown/legacy modes into a valid track. */
export function strictTrackForMode(mode) {
    return Object.hasOwn(MODE_TO_TRACK, mode) ? MODE_TO_TRACK[mode] : null;
}

/** Return the track ID with the existing `'algorithm'` fallback for legacy callers (`modeTrack`/`problemTrack`). */
export function trackForMode(mode) {
    return strictTrackForMode(mode) ?? 'algorithm';
}
