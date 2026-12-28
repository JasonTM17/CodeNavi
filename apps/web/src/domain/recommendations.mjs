import { getLocale, t } from '../core/i18n/i18n.mjs';
import { problemTrack } from '../core/state/state.mjs';

/**
 * Pure, deterministic study recommendations derived only from catalog item
 * fields (`progress`, `bookmarked`, `bestStars`, `tags`, `mode`, `difficulty`).
 * No DOM, no fetch, no storage: safe to run in Node tests and in the browser.
 */

export const RECOMMENDATION_LIMIT = 3;

/** Format a recommendation's localized reason with fallback to `reasonKey`. */
export function formatRecommendationReason(rec, locale) {
    const reason = rec?.reason;
    if (reason && typeof reason === 'object') {
        const active = locale || getLocale();
        return reason[active] || reason.vi || reason.en || String(rec?.reasonKey || '');
    }
    return String(reason || rec?.reasonKey || '');
}

const TRACK_IDS = ['algorithm', 'sql', 'system_design', 'design_pattern'];
const DIFFICULTY_RANK = { easy: 0, medium: 1, hard: 2 };

const SCORE = {
    'continue-attempt': 1000,
    bookmarked: 900,
    'same-track': 800,
    'related-tag': 700,
    'weakest-track': 600,
    'next-challenge': 500,
    starter: 100,
};

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function trackLabel(track) {
    if (track === 'algorithm') return t('Thuật toán', 'Algorithms');
    if (track === 'sql') return t('SQL Lab', 'SQL Lab');
    if (track === 'system_design') return t('System Design', 'System Design');
    if (track === 'design_pattern') return t('Design Pattern Studio', 'Design Pattern Studio');
    return track;
}

function normalizeDifficulty(value) {
    return Object.hasOwn(DIFFICULTY_RANK, value) ? value : 'medium';
}

function normalizeTags(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const tags = [];
    for (const raw of value) {
        if (typeof raw !== 'string') continue;
        const tag = raw.trim();
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push(tag);
    }
    return tags;
}

function normalizeStars(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return clamp(Math.trunc(value), 0, 3);
}

/** Validate, normalize, dedupe and deterministically sort catalog items. */
function sanitizeItems(items) {
    if (!Array.isArray(items)) return [];
    const byId = new Map();
    for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const problemId = raw.problemId;
        if (!Number.isSafeInteger(problemId) || problemId <= 0) continue;
        if (typeof raw.title !== 'string' || !raw.title.trim()) continue;
        if (byId.has(problemId)) continue;
        const mode =
            typeof raw.mode === 'string' && raw.mode.trim() ? raw.mode : 'stdin_stdout';
        byId.set(problemId, {
            problemId,
            title: raw.title.trim(),
            mode,
            difficulty: normalizeDifficulty(raw.difficulty),
            track: problemTrack(mode),
            progress: typeof raw.progress === 'string' ? raw.progress : null,
            bookmarked: raw.bookmarked === true,
            bestStars: normalizeStars(raw.bestStars),
            tags: normalizeTags(raw.tags),
        });
    }
    return [...byId.values()].sort((a, b) => a.problemId - b.problemId);
}

function ratioOf(solved, total) {
    if (!total) return 0;
    const ratio = solved / total;
    if (!Number.isFinite(ratio)) return 0;
    return Math.round(clamp(ratio, 0, 1) * 100) / 100;
}

/**
 * Per-track progress over valid catalog items:
 * `{ algorithm, sql, system_design, design_pattern }` each with
 * `{ total, solved, attempted, ratio }`.
 */
export function trackProgress(items) {
    const result = {};
    for (const track of TRACK_IDS) {
        result[track] = { total: 0, solved: 0, attempted: 0, ratio: 0 };
    }
    for (const item of sanitizeItems(items)) {
        const entry = result[item.track];
        if (!entry) continue;
        entry.total += 1;
        if (item.progress === 'solved') entry.solved += 1;
        else if (item.progress === 'attempted') entry.attempted += 1;
    }
    for (const track of TRACK_IDS) {
        const entry = result[track];
        entry.ratio = ratioOf(entry.solved, entry.total);
    }
    return result;
}

function pickMatchedTag(candidateTags, contextTags) {
    const contextKeys = new Set(contextTags.map((tag) => tag.toLowerCase()));
    const matches = candidateTags.filter((tag) => contextKeys.has(tag.toLowerCase()));
    if (!matches.length) return null;
    matches.sort((a, b) => {
        const lower = a.toLowerCase().localeCompare(b.toLowerCase());
        return lower !== 0 ? lower : a.localeCompare(b);
    });
    return matches[0];
}

function weakestTrackOf(progress, hasActivity) {
    if (!hasActivity) return null;
    let weakest = null;
    let weakestRatio = Infinity;
    for (const track of TRACK_IDS) {
        const entry = progress[track];
        if (!entry || entry.total <= 0) continue;
        if (entry.solved >= entry.total) continue;
        const ratio = entry.solved / entry.total;
        if (ratio < weakestRatio) {
            weakestRatio = ratio;
            weakest = track;
        }
    }
    return weakest;
}

function buildReason(reasonKey, ctx) {
    const track = ctx.track ? trackLabel(ctx.track) : '';
    switch (reasonKey) {
        case 'continue-attempt':
            return t('Đang làm dở — hoàn thành nốt', 'In progress — finish it');
        case 'bookmarked':
            return t('Bạn đã đánh dấu bài này', 'You bookmarked this problem');
        case 'same-track':
            return t(
                `Tiếp tục mạch ${track} sau bài #${ctx.problemId}`,
                `Keep going in ${track} after problem #${ctx.problemId}`,
            );
        case 'related-tag':
            return t(
                `Cùng chủ đề ${ctx.tag} với bài #${ctx.problemId}`,
                `Same topic ${ctx.tag} as problem #${ctx.problemId}`,
            );
        case 'weakest-track':
            return t(
                `Củng cố ${track}: mới giải ${ctx.solved}/${ctx.total}`,
                `Reinforce ${track}: solved ${ctx.solved}/${ctx.total}`,
            );
        case 'next-challenge':
            return t(
                `Thử thách tiếp theo trong ${track} sau khi giải bài Cơ bản`,
                `Next challenge in ${track} after solving an Easy problem`,
            );
        case 'starter':
            return t('Bài khởi đầu phù hợp để làm quen', 'Good starter problem to get going');
        case 'polish-stars':
            return t(
                `Tối ưu thêm sao cho bài đã giải (hiện ${ctx.stars}/3 sao)`,
                `Polish a solved problem for more stars (currently ${ctx.stars}/3)`,
            );
        default:
            return '';
    }
}

function recommendPolish(items, currentProblemId, limit) {
    return items
        .filter(
            (item) =>
                item.problemId !== currentProblemId &&
                item.track === 'system_design' &&
                item.progress === 'solved' &&
                item.bestStars < 3,
        )
        .sort((a, b) => {
            if (a.bestStars !== b.bestStars) return a.bestStars - b.bestStars;
            const difficulty = DIFFICULTY_RANK[a.difficulty] - DIFFICULTY_RANK[b.difficulty];
            if (difficulty !== 0) return difficulty;
            return a.problemId - b.problemId;
        })
        .slice(0, limit)
        .map((item) => ({
            problemId: item.problemId,
            title: item.title,
            mode: item.mode,
            difficulty: item.difficulty,
            track: item.track,
            progress: item.progress,
            bookmarked: item.bookmarked,
            reasonKey: 'polish-stars',
            reason: buildReason('polish-stars', { stars: item.bestStars }),
            tags: [...item.tags],
        }));
}

/**
 * Deterministically recommend up to `limit` problems with honest, localized
 * explanations. Never mutates `items`.
 */
export function recommendProblems(
    items,
    { limit = RECOMMENDATION_LIMIT, currentProblemId = null } = {},
) {
    const safeLimit = clamp(
        Number.isSafeInteger(limit) ? limit : RECOMMENDATION_LIMIT,
        1,
        10,
    );
    const sanitized = sanitizeItems(items);
    if (!sanitized.length) return [];

    const currentId =
        Number.isSafeInteger(currentProblemId) && currentProblemId > 0
            ? currentProblemId
            : null;
    const currentItem =
        currentId !== null
            ? sanitized.find((item) => item.problemId === currentId) || null
            : null;

    const unsolved = sanitized.filter(
        (item) => item.problemId !== currentId && item.progress !== 'solved',
    );
    if (!unsolved.length) {
        return recommendPolish(sanitized, currentId, safeLimit);
    }

    const attempted = sanitized.filter((item) => item.progress === 'attempted');
    const contextItem = currentItem || (attempted.length === 1 ? attempted[0] : null);

    const progress = trackProgress(sanitized);
    const hasActivity = sanitized.some(
        (item) => item.progress === 'solved' || item.progress === 'attempted',
    );
    const weakestTrack = weakestTrackOf(progress, hasActivity);

    const easySolvedTracks = new Set(
        sanitized
            .filter((item) => item.progress === 'solved' && item.difficulty === 'easy')
            .map((item) => item.track),
    );

    const scored = [];
    for (const item of unsolved) {
        let reasonKey = null;
        let reasonCtx = null;
        let score = -Infinity;

        const consider = (key, ctx = null) => {
            if (SCORE[key] > score) {
                score = SCORE[key];
                reasonKey = key;
                reasonCtx = ctx;
            }
        };

        if (item.progress === 'attempted') {
            consider('continue-attempt');
        }
        if (item.bookmarked) {
            consider('bookmarked');
        }
        if (
            contextItem &&
            contextItem.problemId !== item.problemId &&
            contextItem.track === item.track
        ) {
            consider('same-track', {
                track: item.track,
                problemId: contextItem.problemId,
            });
        }
        if (contextItem && contextItem.problemId !== item.problemId) {
            const tag = pickMatchedTag(item.tags, contextItem.tags);
            if (tag) {
                consider('related-tag', { tag, problemId: contextItem.problemId });
            }
        }
        if (weakestTrack && item.track === weakestTrack) {
            const entry = progress[weakestTrack];
            consider('weakest-track', {
                track: item.track,
                solved: entry.solved,
                total: entry.total,
            });
        }
        if (
            easySolvedTracks.has(item.track) &&
            (item.difficulty === 'medium' || item.difficulty === 'hard')
        ) {
            consider('next-challenge', { track: item.track });
        }
        if (item.difficulty === 'easy') {
            consider('starter');
        }

        if (!reasonKey) continue;
        scored.push({
            item,
            reasonKey,
            reason: buildReason(reasonKey, reasonCtx || {}),
            score,
        });
    }

    scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const difficulty =
            DIFFICULTY_RANK[a.item.difficulty] - DIFFICULTY_RANK[b.item.difficulty];
        if (difficulty !== 0) return difficulty;
        return a.item.problemId - b.item.problemId;
    });

    const selected = [];
    const usedTracks = new Set();
    const selectedIds = new Set();

    const take = (entry) => {
        if (selected.length >= safeLimit) return;
        if (selectedIds.has(entry.item.problemId)) return;
        selected.push(entry);
        selectedIds.add(entry.item.problemId);
        usedTracks.add(entry.item.track);
    };

    // First pass: at most one recommendation per track.
    for (const entry of scored) {
        if (selected.length >= safeLimit) break;
        if (usedTracks.has(entry.item.track)) continue;
        take(entry);
    }
    // Fill remaining slots from the best remaining scored candidates.
    for (const entry of scored) {
        if (selected.length >= safeLimit) break;
        if (selectedIds.has(entry.item.problemId)) continue;
        take(entry);
    }

    return selected.map(({ item, reasonKey, reason }) => ({
        problemId: item.problemId,
        title: item.title,
        mode: item.mode,
        difficulty: item.difficulty,
        track: item.track,
        progress: item.progress,
        bookmarked: item.bookmarked,
        reasonKey,
        reason,
        tags: [...item.tags],
    }));
}

export function recommendNextProblem(items, currentProblemId = null, opts = {}) {
    return (
        recommendProblems(items, {
            ...(opts && typeof opts === 'object' ? opts : {}),
            limit: 1,
            currentProblemId,
        })[0] || null
    );
}

export function nextRecommendation(list) {
    return Array.isArray(list) && list.length ? list[0] : null;
}
