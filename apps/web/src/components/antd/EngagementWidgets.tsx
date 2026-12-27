import React, { useEffect, useState } from 'react';
import { Avatar, Button, Card, Input, Progress, Segmented, Select, Tag } from 'antd';
import {
    CheckCircleOutlined,
    FilterOutlined,
    PieChartOutlined,
    ReloadOutlined,
    SearchOutlined,
    StarFilled,
    ThunderboltOutlined,
    TrophyOutlined,
} from '@ant-design/icons';
import { useCodeNaviAppearance } from './theme-provider';

export interface HistoryQuickFiltersProps {
    locale?: 'vi' | 'en';
    verdictAriaLabel: string;
    purposeAriaLabel: string;
    verdictValue: string;
    purposeValue: string;
    verdictOptions: Array<{ value: string; label: string }>;
    purposeOptions: Array<{ value: string; label: string }>;
    onVerdictChange: (val: string) => void;
    onPurposeChange: (val: string) => void;
}

export function HistoryQuickFilters({
    verdictAriaLabel,
    purposeAriaLabel,
    verdictValue,
    purposeValue,
    verdictOptions,
    purposeOptions,
    onVerdictChange,
    onPurposeChange,
}: HistoryQuickFiltersProps) {
    return (
        <div className="cn-antd-history-filters">
            <div role="group" aria-label={verdictAriaLabel}>
                <Segmented
                    size="small"
                    value={verdictValue}
                    options={verdictOptions}
                    onChange={(val) => onVerdictChange(String(val))}
                />
            </div>
            <div role="group" aria-label={purposeAriaLabel}>
                <Segmented
                    size="small"
                    value={purposeValue}
                    options={purposeOptions}
                    onChange={(val) => onPurposeChange(String(val))}
                />
            </div>
        </div>
    );
}

export interface HistoryStatSlice {
    code: string;
    label: string;
    count: number;
    tone: 'ok' | 'danger' | 'warn' | 'accent' | 'muted';
}

export interface HistorySidebarPanelProps {
    locale?: 'vi' | 'en';
    problemQuery: string;
    verdictValues: string[];
    runtimeValue: string;
    purposeValue: string;
    verdictOptions: Array<{ value: string; label: string }>;
    runtimeOptions: Array<{ value: string; label: string }>;
    purposeOptions: Array<{ value: string; label: string }>;
    stats: HistoryStatSlice[];
    totalCount: number;
    acCount: number;
    hasActiveFilters: boolean;
    onProblemQuerySubmit: (value: string) => void;
    onVerdictsChange: (values: string[]) => void;
    onRuntimeChange: (value: string) => void;
    onPurposeChange: (value: string) => void;
    onToggleVerdictStat: (code: string) => void;
    onReset: () => void;
}

const STAT_TONE_COLOR: Record<HistoryStatSlice['tone'], string> = {
    ok: 'var(--ok)',
    danger: 'var(--danger)',
    warn: 'var(--warn)',
    accent: 'var(--accent)',
    muted: 'var(--muted)',
};

export function HistorySidebarPanel({
    locale = 'vi',
    problemQuery,
    verdictValues,
    runtimeValue,
    purposeValue,
    verdictOptions,
    runtimeOptions,
    purposeOptions,
    stats,
    totalCount,
    acCount,
    hasActiveFilters,
    onProblemQuerySubmit,
    onVerdictsChange,
    onRuntimeChange,
    onPurposeChange,
    onToggleVerdictStat,
    onReset,
}: HistorySidebarPanelProps) {
    const [draftQuery, setDraftQuery] = useState(problemQuery);
    useEffect(() => {
        setDraftQuery(problemQuery);
    }, [problemQuery]);

    const en = locale === 'en';
    const radius = 50;
    const circumference = 2 * Math.PI * radius;
    const acRate = totalCount > 0 ? Math.round((acCount / totalCount) * 100) : 0;

    let offset = 0;
    const segments = stats
        .filter((s) => s.count > 0 && totalCount > 0)
        .map((s) => {
            const len = (s.count / totalCount) * circumference;
            const seg = { ...s, len, dashOffset: -offset };
            offset += len;
            return seg;
        });

    return (
        <div className="cn-history-sidebar-stack">
            <section
                className="cn-history-card"
                aria-label={en ? 'Filter submissions' : 'Bộ lọc bài nộp'}
            >
                <div className="cn-history-card-head">
                    <span className="cn-history-card-title">
                        <FilterOutlined />
                        {en ? 'Filter submissions' : 'Bộ lọc bài nộp'}
                    </span>
                    {hasActiveFilters ? (
                        <Button
                            type="link"
                            size="small"
                            icon={<ReloadOutlined />}
                            onClick={onReset}
                            className="cn-history-reset-btn"
                        >
                            {en ? 'Reset' : 'Xóa lọc'}
                        </Button>
                    ) : null}
                </div>
                <div className="cn-history-card-body">
                    <div className="cn-history-filter-group">
                        <label className="cn-history-filter-label" htmlFor="cn-hist-problem-q">
                            {en ? 'Problem ID' : 'Mã bài tập'}
                        </label>
                        <div className="cn-history-search-row">
                            <Input
                                id="cn-hist-problem-q"
                                size="small"
                                allowClear
                                prefix={<SearchOutlined />}
                                placeholder={en ? 'e.g. 8' : 'VD: 8'}
                                value={draftQuery}
                                onChange={(e) => {
                                    const next = e.target.value;
                                    setDraftQuery(next);
                                    if (!next.trim() && problemQuery) onProblemQuerySubmit('');
                                }}
                                onPressEnter={() => onProblemQuerySubmit(draftQuery.trim())}
                            />
                            <Button
                                size="small"
                                type="primary"
                                onClick={() => onProblemQuerySubmit(draftQuery.trim())}
                            >
                                {en ? 'Go' : 'Lọc'}
                            </Button>
                        </div>
                    </div>

                    <div className="cn-history-filter-group">
                        <span className="cn-history-filter-label">
                            {en ? 'Verdict (on page)' : 'Kết quả (trên trang)'}
                        </span>
                        <Select
                            mode="multiple"
                            size="small"
                            allowClear
                            maxTagCount="responsive"
                            style={{ width: '100%' }}
                            placeholder={en ? 'All verdicts' : 'Tất cả kết quả'}
                            aria-label={en ? 'Filter by verdict' : 'Lọc theo kết quả'}
                            value={verdictValues}
                            options={verdictOptions}
                            onChange={(vals) => onVerdictsChange(vals.map(String))}
                        />
                    </div>

                    <div className="cn-history-filter-group">
                        <span className="cn-history-filter-label">
                            {en ? 'Language / Runtime' : 'Ngôn ngữ / Môi trường'}
                        </span>
                        <Select
                            size="small"
                            allowClear
                            style={{ width: '100%' }}
                            placeholder={en ? 'All languages' : 'Tất cả ngôn ngữ'}
                            aria-label={en ? 'Filter by language' : 'Lọc theo ngôn ngữ'}
                            value={runtimeValue || undefined}
                            options={runtimeOptions}
                            onChange={(val) => onRuntimeChange(val ? String(val) : '')}
                        />
                    </div>

                    <div className="cn-history-filter-group">
                        <span className="cn-history-filter-label">
                            {en ? 'Run type' : 'Loại thực thi'}
                        </span>
                        <Segmented
                            block
                            size="small"
                            value={purposeValue}
                            options={purposeOptions}
                            onChange={(val) => onPurposeChange(String(val))}
                            aria-label={en ? 'Filter by run type' : 'Lọc theo loại thực thi'}
                        />
                    </div>
                </div>
            </section>

            <section
                className="cn-history-card"
                aria-label={en ? 'Verdict statistics' : 'Thống kê kết quả'}
            >
                <div className="cn-history-card-head">
                    <span className="cn-history-card-title">
                        <PieChartOutlined />
                        {en ? 'Statistics' : 'Thống kê kết quả'}
                    </span>
                    <span className="cn-history-card-meta">
                        {totalCount} {en ? 'rows' : 'bài'}
                    </span>
                </div>
                <div className="cn-history-card-body">
                    <div className="cn-history-donut-wrap">
                        <svg
                            className="cn-history-donut"
                            viewBox="0 0 132 132"
                            role="img"
                            aria-label={
                                en
                                    ? `Acceptance rate ${acRate} percent out of ${totalCount} submissions`
                                    : `Tỷ lệ AC ${acRate}% trên ${totalCount} bài nộp`
                            }
                        >
                            <circle
                                cx="66"
                                cy="66"
                                r={radius}
                                fill="none"
                                stroke="var(--line)"
                                strokeWidth="14"
                            />
                            {segments.map((seg) => (
                                <circle
                                    key={seg.code}
                                    cx="66"
                                    cy="66"
                                    r={radius}
                                    fill="none"
                                    stroke={STAT_TONE_COLOR[seg.tone]}
                                    strokeWidth="14"
                                    strokeLinecap="butt"
                                    strokeDasharray={`${seg.len} ${circumference}`}
                                    strokeDashoffset={seg.dashOffset}
                                    transform="rotate(-90 66 66)"
                                />
                            ))}
                        </svg>
                        <div className="cn-history-donut-center">
                            <strong>{acRate}%</strong>
                            <span>{en ? 'AC rate' : 'Tỷ lệ AC'}</span>
                        </div>
                    </div>

                    {stats.length > 0 ? (
                        <div className="cn-history-stat-legend">
                            {stats.map((s) => {
                                const active = verdictValues.includes(s.code);
                                const pct = totalCount > 0 ? Math.round((s.count / totalCount) * 100) : 0;
                                return (
                                    <button
                                        key={s.code}
                                        type="button"
                                        className={`cn-history-legend-btn${active ? ' is-active' : ''}`}
                                        onClick={() => onToggleVerdictStat(s.code)}
                                        aria-pressed={active}
                                        title={
                                            en
                                                ? `Filter by ${s.label}`
                                                : `Lọc theo ${s.label}`
                                        }
                                    >
                                        <span
                                            className="cn-history-legend-swatch"
                                            style={{ backgroundColor: STAT_TONE_COLOR[s.tone] }}
                                            aria-hidden="true"
                                        />
                                        <span className="cn-history-legend-code">{s.code}</span>
                                        <span className="cn-history-legend-val">
                                            {s.count} · {pct}%
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : null}
                </div>
            </section>
        </div>
    );
}

export interface StripStatItem {
    value: string;
    label: string;
}

export interface StripBadgeItem {
    id: string;
    label: string;
    hint: string;
    earned: boolean;
}

export interface ProfileStripWidgetProps {
    locale?: 'vi' | 'en';
    ariaLabel: string;
    title: string;
    userName: string;
    stats: StripStatItem[];
    badges: StripBadgeItem[];
}

function badgeIcon(id: string) {
    if (id.includes('star') || id.includes('sysdesign')) return <StarFilled />;
    if (id.includes('10') || id.includes('ten')) return <TrophyOutlined />;
    if (id.includes('easy') || id.includes('sweep')) return <ThunderboltOutlined />;
    return <CheckCircleOutlined />;
}

export function ProfileStripWidget({
    ariaLabel,
    title,
    userName,
    stats,
    badges,
}: ProfileStripWidgetProps) {
    return (
        <section className="cn-profile-strip-wrap" aria-label={ariaLabel}>
            <Card size="small" className="cn-card-flat cn-profile-strip">
                <div className="cn-antd-strip-inner">
                    <div className="cn-strip-title cn-profile-title">
                        <strong>{title}</strong>
                        <span className="cn-strip-label cn-profile-label">{userName}</span>
                    </div>
                    <div className="cn-strip-stats cn-profile-stats">
                        {stats.map((s) => (
                            <div className="cn-strip-stat cn-profile-stat" key={s.label}>
                                <strong>{s.value}</strong>
                                <span className="cn-strip-label cn-profile-label">{s.label}</span>
                            </div>
                        ))}
                    </div>
                    <div className="cn-strip-badges cn-tags cn-profile-badges">
                        {badges.map((badge) => (
                            <Tag
                                key={badge.id}
                                bordered={false}
                                icon={badgeIcon(badge.id)}
                                className={`cn-pill ${badge.earned ? 'is-gold' : 'is-muted'} cn-badge`}
                                title={badge.hint}
                                data-badge={badge.id}
                                data-earned={badge.earned ? 'true' : 'false'}
                                aria-disabled={!badge.earned ? 'true' : undefined}
                            >
                                {badge.label}
                            </Tag>
                        ))}
                    </div>
                </div>
            </Card>
        </section>
    );
}

export interface PodiumEntry {
    uid: number;
    rank: number;
    displayName: string;
    initial: string;
    solved: number;
    acceptanceRate: number;
    meta: string;
    isMe: boolean;
}

export interface LeaderboardPodiumWidgetProps {
    locale?: 'vi' | 'en';
    entries: PodiumEntry[];
}

export function LeaderboardPodiumWidget({ locale = 'vi', entries }: LeaderboardPodiumWidgetProps) {
    const { mode } = useCodeNaviAppearance();
    const isDark = mode === 'dark';
    const modifier = entries.length === 1 ? ' is-single' : entries.length === 2 ? ' is-pair' : '';
    const accent = 'var(--accent)';
    const trail = 'var(--line)';
    const rankColor = (idx: number) => {
        if (idx === 0) return '#fbbf24';
        if (idx === 1) return isDark ? '#cbd5e1' : '#475569';
        return isDark ? '#fdba74' : '#9a5400';
    };

    return (
        <ol className={`cn-leader-podium${modifier}`} aria-hidden="true">
            {entries.map((row, index) => (
                <li
                    key={row.uid}
                    className={`cn-podium-card is-rank-${index + 1}${row.isMe ? ' is-me' : ''}`}
                >
                    <div className="cn-podium-head">
                        <span className="cn-podium-rank" style={{ color: rankColor(index) }}>
                            {index === 0 ? <TrophyOutlined /> : null} #{row.rank}
                        </span>
                        <Avatar
                            shape="square"
                            size={36}
                            className="cn-antd-podium-avatar"
                            style={{
                                backgroundColor:
                                    index === 0
                                        ? '#fbbf24'
                                        : isDark
                                          ? '#1f2633'
                                          : '#e4e7ec',
                                color:
                                    index === 0
                                        ? '#1a1204'
                                        : isDark
                                          ? '#f1f5f9'
                                          : '#111827',
                                fontWeight: 700,
                            }}
                        >
                            {row.initial}
                        </Avatar>
                    </div>
                    <strong className="cn-podium-name">{row.displayName}</strong>
                    <div className="cn-podium-stat">
                        <strong>{row.solved}</strong>
                        <span>{locale === 'en' ? 'AC solved' : 'bài AC'}</span>
                    </div>
                    <span className="cn-podium-meta">{row.meta}</span>
                    <Progress
                        percent={Math.round(row.acceptanceRate)}
                        showInfo={false}
                        size={['100%', 3]}
                        strokeColor={accent}
                        trailColor={trail}
                    />
                </li>
            ))}
        </ol>
    );
}