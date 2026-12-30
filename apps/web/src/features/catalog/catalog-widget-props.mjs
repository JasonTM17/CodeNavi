/**
 * Catalog widget prop builders (StudyPlans, TrackPrepKit, QuickControls, Sidebar,
 * recommendations, difficulty buckets, KPI cards). Split from ./catalog-view.mjs (P11 / OVL-07).
 */
import { TRACKS, problemTrack } from '../../core/state/state.mjs';
import { t, getLocale, MODE_LABELS } from '../../core/i18n/i18n.mjs';
import { displayProblemTitle } from '../../core/i18n/strings/problem-titles.mjs';
import { recommendProblems, formatRecommendationReason } from '../../domain/recommendations.mjs';
import { computeCatalogTrackCounts as computeTrackCounts } from './catalog-query.mjs';

export const WORLD_LABELS = Object.freeze({
    'world-1-surge': ['Nền tảng', 'Foundations'],
    'world-2-bottleneck': ['Hệ thống tải cao', 'High-Traffic Systems'],
    'world-3-chaos': ['Chaos & đa vùng AZ', 'Chaos & Multi-AZ'],
    'world-4-ai': ['AI / RAG & Quản trị token', 'AI / RAG & Token Governance'],
});

export const TRACK_SUBTITLES = Object.freeze({
    '': ['4 trụ cột', 'All 4 tracks'],
    algorithm: ['DP · Graph · Tree', 'DP · Graph · Tree'],
    sql: ['Window · CTE · Cohort', 'Window · CTE · Cohort'],
    system_design: ['SLO · Chaos · RAG', 'SLO · Chaos · RAG'],
    design_pattern: ['GoF · SOLID · AST', 'GoF · SOLID · AST'],
});

export function worldLabel(world) {
    const pair = WORLD_LABELS[world];
    return pair ? t(pair[0], pair[1]) : String(world || '');
}

export function buildStudyPlansProps({ catalogSnapshotLoaded, catalogSnapshot, activeTrack, base, onSelect }) {
    const hasSnapshot = catalogSnapshotLoaded && catalogSnapshot.length > 0;
    const { counts, solved } = hasSnapshot ? computeTrackCounts(catalogSnapshot) : { counts: null, solved: null };
    const fallback = { algorithm: 32, sql: 32, system_design: 20, design_pattern: 15 };
    return {
        locale: getLocale(),
        heading: t('Lộ trình luyện tập', 'Study Plans'),
        subheading: '',
        activeTrack,
        plans: [
            { id: 'algorithm', title: t('Thuật toán', 'Algorithms'), tagline: t('DP · Graph · Tree', 'DP · Graph · Tree'), badge: `${counts ? counts.algorithm : fallback.algorithm}`, count: counts ? counts.algorithm : fallback.algorithm, solved: solved ? solved.algorithm : 0 },
            { id: 'sql', title: t('Thực hành SQL', 'SQL Lab'), tagline: t('Window · CTE · Cohort', 'Window · CTE · Cohort'), badge: `${counts ? counts.sql : fallback.sql}`, count: counts ? counts.sql : fallback.sql, solved: solved ? solved.sql : 0 },
            { id: 'system_design', title: t('Game thiết kế', 'SysDesign Game'), tagline: t('SLO · Chaos · RAG', 'SLO · Chaos · RAG'), badge: `${counts ? counts.system_design : fallback.system_design}`, count: counts ? counts.system_design : fallback.system_design, solved: solved ? solved.system_design : 0, launchHref: `${base}/game`, launchLabel: t('Chơi →', 'Play →') },
            { id: 'design_pattern', title: t('Mẫu thiết kế', 'Design Patterns'), tagline: t('GoF · SOLID · AST', 'GoF · SOLID · AST'), badge: `${counts ? counts.design_pattern : fallback.design_pattern}`, count: counts ? counts.design_pattern : fallback.design_pattern, solved: solved ? solved.design_pattern : 0 },
        ],
        onSelect: (trackId) => { onSelect(TRACKS.find((item) => item.id === trackId) || TRACKS[0]); },
    };
}

export function buildTrackProps({ catalogSnapshotLoaded, catalogSnapshot, activeTrack, onSelect }) {
    const hasSnapshot = catalogSnapshotLoaded && catalogSnapshot.length > 0;
    const { counts, solved } = hasSnapshot ? computeTrackCounts(catalogSnapshot) : { counts: null, solved: null };
    return {
        locale: getLocale(),
        ariaLabel: t('Chọn chủ đề luyện tập', 'Practice tracks'),
        activeTrack,
        tracks: TRACKS.map((tr) => {
            const subPair = TRACK_SUBTITLES[tr.id] || ['', ''];
            return { id: tr.id, label: t(tr.vi, tr.en), subtitle: t(subPair[0], subPair[1]), count: counts ? (counts[tr.id] ?? 0) : tr.count, solved: solved ? (solved[tr.id] ?? 0) : 0 };
        }),
        onSelect: (trackId) => {
            const tr = TRACKS.find((item) => item.id === trackId);
            if (tr) onSelect(tr);
        },
    };
}

export function buildQuickProps({ selectedDifficulty, savedOnly, lastTopTags, advancedOpen, onDifficultyChange, onSavedToggle, onTagClick }) {
    return {
        locale: getLocale(),
        difficulty: selectedDifficulty || '',
        savedOnly,
        savedLabel: t('Đã lưu', 'Saved'),
        difficultyAriaLabel: t('Lọc nhanh theo độ khó', 'Quick difficulty filter'),
        tagsAriaLabel: t('Chủ đề phổ biến', 'Popular tags'),
        difficultyOptions: [
            { value: '', label: t('Tất cả', 'All') },
            { value: 'easy', label: t('Cơ bản', 'Easy') },
            { value: 'medium', label: t('Trung bình', 'Medium') },
            { value: 'hard', label: t('Nâng cao', 'Hard') },
        ],
        topTags: lastTopTags,
        showTags: advancedOpen,
        onDifficultyChange,
        onSavedToggle,
        onTagClick,
    };
}

export function buildSidebarProps({ lastSidebarSolved, lastSidebarTotal, lastSidebarBuckets, lastSidebarKpis, heatmapModel, signedIn, lastRecs, base, onPrefetch }) {
    return {
        locale: getLocale(),
        progressTitle: t('Tiến độ luyện tập', 'Practice progress'),
        progressAriaLabel: t('Tiến độ theo độ khó', 'Progress by difficulty'),
        kpiAriaLabel: t('Tổng quan tiến độ', 'Progress summary'),
        solvedTotal: lastSidebarSolved,
        totalCount: lastSidebarTotal,
        buckets: lastSidebarBuckets,
        kpis: lastSidebarKpis,
        heatmap: {
            title: t('Lịch hoạt động (12 tuần)', 'Activity (12 weeks)'),
            streakLabel: heatmapModel.streak.current > 0 ? t(`Chuỗi ${heatmapModel.streak.current} ngày`, `${heatmapModel.streak.current}d streak`) : t('0 ngày liên tiếp', '0d streak'),
            summaryLabel: t(
                `${heatmapModel.activeDays} ngày · ${heatmapModel.totalSubmissions} bài nộp`,
                `${heatmapModel.activeDays} active ${heatmapModel.activeDays === 1 ? 'day' : 'days'} · ${heatmapModel.totalSubmissions} ${heatmapModel.totalSubmissions === 1 ? 'sub' : 'subs'}`,
            ),
            emptyHint: t('Đăng nhập & nộp bài để lên chuỗi ngày', 'Sign in & submit to build your streak'),
            lessLabel: t('Ít', 'Less'),
            moreLabel: t('Nhiều', 'More'),
            signedIn,
            totalSubmissions: heatmapModel.totalSubmissions,
            activeDays: heatmapModel.activeDays,
            currentStreak: heatmapModel.streak.current,
            cells: heatmapModel.cells,
        },
        recTitle: t('Đề xuất cho bạn', 'Recommended for you'),
        recSub: t('Dựa trên tiến độ, bookmark và các bài bạn đang làm dở.', 'Based on your progress, bookmarks and in-progress problems.'),
        recommendations: lastRecs,
        campaign: {
            badge: t('Phòng thực hành Game', 'Interactive Lab'),
            title: t('Game kiến trúc & mẫu mã', 'GonnaCrash Campaign'),
            subtitle: t('Xử lý sự cố tải cao, Chaos đa vùng AZ, AI/RAG & refactor mẫu thiết kế theo thời gian thực.', 'Survive traffic surges, multi-AZ chaos, AI/RAG governance & live Design Pattern refactors.'),
            ctaLabel: t('Mở bản đồ Game', 'Launch Campaign Map'),
            href: `${base}/game`,
        },
        onPrefetch,
    };
}

export function buildTopTags(allItems, activeTrack, currentTag) {
    const scoped = activeTrack ? allItems.filter((p) => problemTrack(p.mode) === activeTrack) : allItems;
    const freq = new Map();
    for (const p of scoped) {
        for (const raw of p.tags || []) {
            const label = String(raw || '').trim();
            if (!label) continue;
            const key = label.toLowerCase();
            const entry = freq.get(key) || { label, count: 0 };
            entry.count += 1;
            freq.set(key, entry);
        }
    }
    const currentLower = String(currentTag || '').trim().toLowerCase();
    return [...freq.values()]
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, 8)
        .map(({ label, count }) => ({ label, count, active: label.toLowerCase() === currentLower }));
}

export function buildRecommendationCards(catalogSnapshot, base) {
    let recs = [];
    try { recs = recommendProblems(catalogSnapshot, { limit: 3, currentProblemId: null }) || []; } catch { return []; }
    if (!Array.isArray(recs) || !recs.length) return [];
    const diffMap = { easy: t('Cơ bản', 'Easy'), medium: t('Trung bình', 'Medium'), hard: t('Nâng cao', 'Hard') };
    return recs.filter((rec) => rec?.problemId != null).map((rec) => ({
        problemId: rec.problemId,
        title: displayProblemTitle(rec.title ?? ''),
        difficulty: rec.difficulty || 'medium',
        difficultyLabel: diffMap[rec.difficulty] || String(rec.difficulty || ''),
        modeLabel: MODE_LABELS[rec.mode] || rec.mode || '',
        pillar: problemTrack(rec.mode),
        reason: formatRecommendationReason(rec, getLocale()),
        href: `${base}/problems/${rec.problemId}`,
    }));
}

export function buildDifficultySummary(sourceItems, activeTrack) {
    const scoped = activeTrack ? sourceItems.filter((p) => problemTrack(p.mode) === activeTrack) : sourceItems;
    const counts = { easy: { solved: 0, total: 0 }, medium: { solved: 0, total: 0 }, hard: { solved: 0, total: 0 } };
    for (const p of scoped) {
        if (!counts[p.difficulty]) continue;
        counts[p.difficulty].total += 1;
        if (p.progress === 'solved') counts[p.difficulty].solved += 1;
    }
    return {
        solvedTotal: counts.easy.solved + counts.medium.solved + counts.hard.solved,
        totalCount: scoped.length,
        buckets: [
            { label: t('Cơ bản', 'Easy'), key: 'easy', solved: counts.easy.solved, total: counts.easy.total },
            { label: t('Trung bình', 'Medium'), key: 'medium', solved: counts.medium.solved, total: counts.medium.total },
            { label: t('Nâng cao', 'Hard'), key: 'hard', solved: counts.hard.solved, total: counts.hard.total },
        ],
    };
}

export function buildKpiCards(items, totalCount, activeTrack, complete) {
    const solvedCount = items.filter((p) => p.progress === 'solved').length;
    const starsEarned = items.reduce((sum, p) => sum + (Number.isSafeInteger(p.bestStars) ? p.bestStars : 0), 0);
    const sysCount = items.filter((p) => p.mode === 'system_design').length;
    const trackMeta = TRACKS.find((tr) => tr.id === activeTrack) || TRACKS[0];
    return [
        { label: t('Số bài hiển thị', 'Visible problems'), value: String(totalCount) },
        { label: complete ? t('Đã giải', 'Solved') : t('Đã hoàn thành (trang)', 'Solved (page)'), value: String(solvedCount), suffix: `/ ${items.length}` },
        { label: t('Sao System Design', 'SysDesign stars'), value: String(starsEarned), suffix: sysCount ? `/ ${sysCount * 3}` : '★' },
        { label: t('Trụ cột đang chọn', 'Active track'), value: t(trackMeta.vi, trackMeta.en) },
    ];
}
