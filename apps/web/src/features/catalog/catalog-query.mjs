import { problemTrack, filterCatalogItems } from '../../core/state/state.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';

/**
 * Pure catalog query, filtering, sorting, and snapshot aggregation helpers.
 * Zero DOM, fetch, editor, canvas, or judge dependencies.
 */

export const DIFF_ORDER = Object.freeze({ easy: 1, medium: 2, hard: 3 });

/** Multi-field fuzzy match across problemId, bilingual title, and tags. */
export function matchesCatalogQuery(p, qText) {
    const tokens = String(qText || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;
    const enTitle = displayProblemTitle(p.title, 'en');
    const haystack = `${p.problemId ?? ''} ${p.title ?? ''} ${enTitle} ${(p.tags || []).join(' ')}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}

export function sortCatalogItems(items, sortKey = 'id', sortDir = 'asc') {
    if (sortKey === 'id' && sortDir === 'asc') return items;
    const dir = sortDir === 'desc' ? -1 : 1;
    return [...items].sort((a, b) => {
        if (sortKey === 'difficulty') {
            return (
                ((DIFF_ORDER[a.difficulty] || 0) - (DIFF_ORDER[b.difficulty] || 0)) * dir ||
                Number(a.problemId) - Number(b.problemId)
            );
        }
        if (sortKey === 'title') {
            return String(a.title || '').localeCompare(String(b.title || '')) * dir;
        }
        return (Number(a.problemId) - Number(b.problemId)) * dir;
    });
}

export function filterCatalogSnapshot(items, filters = {}) {
    const savedOnly = Boolean(filters.savedOnly);
    const qText = filters.q ?? '';
    return filterCatalogItems(items, {
        track: filters.track || '',
        mode: filters.mode || '',
        difficulty: filters.difficulty || '',
        progress: filters.progress || '',
        runtime: filters.runtime || '',
        tag: filters.tag || '',
    }).filter((p) => (!savedOnly || p.bookmarked) && matchesCatalogQuery(p, qText));
}

export function computeCatalogTrackCounts(allItems) {
    const list = Array.isArray(allItems) ? allItems : [];
    const counts = { '': list.length, algorithm: 0, sql: 0, system_design: 0, design_pattern: 0 };
    const solved = { '': 0, algorithm: 0, sql: 0, system_design: 0, design_pattern: 0 };
    for (const item of list) {
        const tr = problemTrack(item.mode);
        counts[tr] = (counts[tr] || 0) + 1;
        if (item.progress === 'solved') {
            solved[''] += 1;
            solved[tr] = (solved[tr] || 0) + 1;
        }
    }
    return { counts, solved };
}
