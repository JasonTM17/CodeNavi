import React from 'react';
import { Avatar, Card, Progress, Segmented, Tag } from 'antd';
import {
    CheckCircleOutlined,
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