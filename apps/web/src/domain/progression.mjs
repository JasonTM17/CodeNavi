import { t } from '../core/i18n/i18n.mjs';

/**
 * Browser mirror of apps/api/src/domain/progression.cjs, limited to what the UI renders.
 * The server spine is authoritative: this module never decides a verdict, it labels and
 * positions one. `tests/api/progression-parity.test.ts` asserts both sides agree on the
 * same shared fixture, because there is no bundler here to share the source file.
 */

export const TIMEZONE = 'Asia/Ho_Chi_Minh';

export const TITLE_RANKS = Object.freeze([
    { id: 'bronze', minStars: 0, label: () => t('Đồng', 'Bronze') },
    { id: 'silver', minStars: 20, label: () => t('Bạc', 'Silver') },
    { id: 'gold', minStars: 45, label: () => t('Vàng', 'Gold') },
    { id: 'platinum', minStars: 75, label: () => t('Bạch kim', 'Platinum') },
    { id: 'diamond', minStars: 110, label: () => t('Kim cương', 'Diamond') },
    { id: 'master', minStars: 150, label: () => t('Cao thủ', 'Master') },
    { id: 'grandmaster', minStars: 185, label: () => t('Đại kiện tướng', 'Grandmaster') },
]);

export const SOLUTION_HINT_TIER = 'solution';
export const SOLUTION_TIER_STAR_CAP = 1;
export const WORLD_UNLOCK_RATIO = 0.7;

const partsFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

export function dayKeyOf(value) {
    const date = value instanceof Date ? value : new Date(value ?? '');
    if (!Number.isFinite(+date)) return null;
    const parts = {};
    for (const part of partsFormatter.formatToParts(date)) {
        if (part.type === 'year' || part.type === 'month' || part.type === 'day') parts[part.type] = part.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}`;
}

export function effectiveStars(engineStars, hintTiers = []) {
    const stars = Number.isSafeInteger(engineStars) ? Math.max(0, Math.min(3, engineStars)) : 0;
    if (hintTiers.includes(SOLUTION_HINT_TIER)) return Math.min(stars, SOLUTION_TIER_STAR_CAP);
    return stars;
}

export function titleRankOf(totalStars) {
    let rank = TITLE_RANKS[0];
    for (const candidate of TITLE_RANKS) if (totalStars >= candidate.minStars) rank = candidate;
    return rank;
}

export function rankProgressOf(totalStars) {
    const stars = Number.isFinite(Number(totalStars)) ? Math.max(0, Math.floor(Number(totalStars))) : 0;
    const rank = titleRankOf(stars);
    const index = TITLE_RANKS.findIndex((candidate) => candidate.id === rank.id);
    const next = TITLE_RANKS[index + 1] || null;
    if (!next) {
        return {
            rank: rank.id,
            minStars: rank.minStars,
            nextRank: null,
            nextMinStars: null,
            starsToNext: 0,
            percent: 100,
        };
    }
    const span = next.minStars - rank.minStars;
    const into = Math.max(0, Math.min(span, stars - rank.minStars));
    return {
        rank: rank.id,
        minStars: rank.minStars,
        nextRank: next.id,
        nextMinStars: next.minStars,
        starsToNext: Math.max(0, next.minStars - stars),
        percent: Math.round((into / span) * 100),
    };
}

/** Cost warning shown before a player confirms a hint, so the star cap is never a surprise. */
export function hintTierNotice(tier, engineStars) {
    if (tier !== SOLUTION_HINT_TIER) return t('Xem gợi ý không trừ sao.', 'Reading hints costs no stars.');
    return engineStars > SOLUTION_TIER_STAR_CAP
        ? t('Level này sẽ chỉ tính 1 sao cho danh hiệu và huy hiệu.', 'This level will count as 1 star for titles and badges.')
        : t('Xem gợi ý không trừ sao.', 'Reading hints costs no stars.');
}
