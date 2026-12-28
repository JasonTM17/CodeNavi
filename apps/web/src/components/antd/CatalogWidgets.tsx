import React, { useRef } from 'react';
import { Button, Card, Progress, Segmented, Tag } from 'antd';
import {
    ApartmentOutlined,
    AppstoreOutlined,
    ClusterOutlined,
    CodeOutlined,
    DatabaseOutlined,
    FireOutlined,
    RightOutlined,
    RocketOutlined,
    StarFilled,
    StarOutlined,
} from '@ant-design/icons';

export interface StudyPlanItem {
    id: string;
    title: string;
    tagline: string;
    badge: string;
    count: number;
    solved: number;
    launchHref?: string;
    launchLabel?: string;
}

export interface StudyPlansWidgetProps {
    locale?: 'vi' | 'en';
    heading: string;
    subheading: string;
    activeTrack: string;
    plans: StudyPlanItem[];
    onSelect: (trackId: string) => void;
}

function StudyPlanEmblem({ id }: { id: string }) {
    if (id === 'algorithm') {
        return (
            <svg viewBox="0 0 36 28" width="36" height="28" fill="none" aria-hidden="true" className="cn-plan-svg">
                <line x1="8" y1="8" x2="18" y2="20" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.6" />
                <line x1="28" y1="8" x2="18" y2="20" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.6" />
                <line x1="8" y1="8" x2="28" y2="8" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2" strokeOpacity="0.5" />
                <circle cx="8" cy="8" r="3.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.5" />
                <circle cx="28" cy="8" r="3.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.5" />
                <circle cx="18" cy="20" r="3.5" fill="currentColor" fillOpacity="0.32" stroke="currentColor" strokeWidth="1.5" />
            </svg>
        );
    }
    if (id === 'sql') {
        return (
            <svg viewBox="0 0 36 28" width="36" height="28" fill="none" aria-hidden="true" className="cn-plan-svg">
                <ellipse cx="18" cy="7" rx="11" ry="3.5" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeWidth="1.5" />
                <path d="M7 7v14c0 1.93 4.92 3.5 11 3.5s11-1.57 11-3.5V7" stroke="currentColor" strokeWidth="1.5" />
                <path d="M7 14c0 1.93 4.92 3.5 11 3.5s11-1.57 11-3.5" stroke="currentColor" strokeWidth="1.3" strokeOpacity="0.7" />
            </svg>
        );
    }
    if (id === 'system_design') {
        return (
            <svg viewBox="0 0 36 28" width="36" height="28" fill="none" aria-hidden="true" className="cn-plan-svg">
                <line x1="10" y1="14" x2="21" y2="6.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.6" />
                <line x1="10" y1="14" x2="21" y2="14" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.6" />
                <line x1="10" y1="14" x2="21" y2="21.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.6" />
                <rect x="3" y="10" width="8" height="8" rx="2" fill="currentColor" fillOpacity="0.25" stroke="currentColor" strokeWidth="1.5" />
                <rect x="21" y="3" width="11" height="6" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
                <rect x="21" y="11" width="11" height="6" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
                <rect x="21" y="19" width="11" height="6" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
            </svg>
        );
    }
    return (
        <svg viewBox="0 0 36 28" width="36" height="28" fill="none" aria-hidden="true" className="cn-plan-svg">
            <rect x="11" y="3" width="14" height="7" rx="1.5" fill="currentColor" fillOpacity="0.24" stroke="currentColor" strokeWidth="1.5" />
            <line x1="18" y1="10" x2="18" y2="14.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.7" />
            <line x1="9" y1="14.5" x2="27" y2="14.5" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.7" />
            <line x1="9" y1="14.5" x2="9" y2="18" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.7" />
            <line x1="27" y1="14.5" x2="27" y2="18" stroke="currentColor" strokeWidth="1.4" strokeOpacity="0.7" />
            <rect x="3" y="18" width="12" height="7" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
            <rect x="21" y="18" width="12" height="7" rx="1.5" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" />
        </svg>
    );
}

export function StudyPlansWidget({
    locale = 'vi',
    heading,
    subheading,
    activeTrack,
    plans,
    onSelect,
}: StudyPlansWidgetProps) {
    return (
        <section className="cn-study-plans-wrap" aria-label={heading}>
            <div className="cn-study-plans">
                {plans.map((plan) => {
                    const isActive = activeTrack === plan.id;
                    const progressText = `${plan.solved}/${plan.count}`;
                    return (
                        <div
                            key={plan.id}
                            role="button"
                            tabIndex={0}
                            className={`cn-plan-card${isActive ? ' is-active' : ''}`}
                            data-plan={plan.id}
                            data-pillar={plan.id}
                            aria-pressed={isActive}
                            onClick={(e) => {
                                if ((e.target as Element | null)?.closest?.('.cn-plan-launch')) return;
                                onSelect(isActive ? '' : plan.id);
                            }}
                            onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    onSelect(isActive ? '' : plan.id);
                                }
                            }}
                        >
                            <div className="cn-plan-top">
                                <span className={`cn-plan-emblem is-${plan.id}`}>
                                    <StudyPlanEmblem id={plan.id} />
                                </span>
                                <span className="cn-plan-badge">{progressText}</span>
                            </div>
                            <div className="cn-plan-copy">
                                <span className="cn-plan-title">{plan.title}</span>
                                <span className="cn-plan-tagline">{plan.tagline}</span>
                            </div>
                            <div className="cn-plan-foot">
                                <span className="cn-plan-meter" aria-hidden="true">
                                    {Array.from({ length: plan.count }, (_, index) => (
                                        <span key={index} className={index < plan.solved ? 'is-solved' : undefined} />
                                    ))}
                                </span>
                                {plan.launchHref ? (
                                    <a
                                        className="cn-plan-launch"
                                        href={plan.launchHref}
                                    >
                                        {plan.launchLabel || (locale === 'en' ? 'Play →' : 'Chơi →')}
                                    </a>
                                ) : null}
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

export interface TrackPrepItem {
    id: string;
    label: string;
    subtitle?: string;
    count: number;
    solved: number;
}

export interface TrackPrepKitProps {
    locale?: 'vi' | 'en';
    ariaLabel: string;
    tracks: TrackPrepItem[];
    activeTrack: string;
    onSelect: (trackId: string) => void;
}

function trackIcon(id: string) {
    switch (id) {
        case 'algorithm':
            return <CodeOutlined />;
        case 'sql':
            return <DatabaseOutlined />;
        case 'system_design':
            return <ClusterOutlined />;
        case 'design_pattern':
            return <ApartmentOutlined />;
        default:
            return <AppstoreOutlined />;
    }
}

export function TrackPrepKit({
    ariaLabel,
    tracks,
    activeTrack,
    onSelect,
}: TrackPrepKitProps) {
    const refs = useRef<Array<HTMLButtonElement | null>>([]);

    const handleKeyDown = (event: React.KeyboardEvent, idx: number) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        let next = -1;
        if (event.key === 'ArrowRight') next = (idx + 1) % tracks.length;
        else if (event.key === 'ArrowLeft') next = (idx - 1 + tracks.length) % tracks.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tracks.length - 1;
        if (next < 0) return;
        event.preventDefault();
        const target = tracks[next];
        if (!target) return;
        onSelect(target.id);
        refs.current[next]?.focus();
    };

    return (
        <div className="cn-track-tabs" role="tablist" aria-label={ariaLabel}>
            {tracks.map((tr, idx) => {
                const isActive = tr.id === activeTrack;
                const pillarKey = tr.id || 'all';
                return (
                    <button
                        key={pillarKey}
                        ref={(el) => {
                            refs.current[idx] = el;
                        }}
                        type="button"
                        role="tab"
                        id={`cn-catalog-tab-${pillarKey}`}
                        className={`cn-track-tab${isActive ? ' active' : ''}`}
                        aria-selected={isActive}
                        aria-controls="cn-catalog-results"
                        tabIndex={isActive ? 0 : -1}
                        data-track={pillarKey}
                        data-pillar={pillarKey}
                        onClick={() => onSelect(tr.id)}
                        onKeyDown={(e) => handleKeyDown(e, idx)}
                    >
                        <span className="cn-track-icon" aria-hidden="true">
                            {trackIcon(tr.id)}
                        </span>
                        <span className="cn-track-label">{tr.label}</span>
                        <span className="cn-track-count">{tr.count}</span>
                    </button>
                );
            })}
        </div>
    );
}

export interface TopTagItem {
    label: string;
    count: number;
    active: boolean;
}

export interface CatalogQuickControlsProps {
    locale?: 'vi' | 'en';
    difficulty: string;
    savedOnly: boolean;
    savedLabel: string;
    difficultyAriaLabel: string;
    tagsAriaLabel: string;
    difficultyOptions: Array<{ value: string; label: string }>;
    topTags: TopTagItem[];
    showTags?: boolean;
    onDifficultyChange: (val: string) => void;
    onSavedToggle: () => void;
    onTagClick: (label: string, currentlyActive: boolean) => void;
}

export function CatalogQuickControls({
    difficulty,
    savedOnly,
    savedLabel,
    difficultyAriaLabel,
    tagsAriaLabel,
    difficultyOptions,
    topTags,
    showTags = false,
    onDifficultyChange,
    onSavedToggle,
    onTagClick,
}: CatalogQuickControlsProps) {

    return (
        <div className="cn-antd-quick-controls">
            <div className="cn-diff-controls">
                <div role="group" aria-label={difficultyAriaLabel} className="cn-antd-seg-wrap">
                    <Segmented
                        size="small"
                        value={difficulty}
                        options={difficultyOptions.map((o) => ({
                            value: o.value,
                            label: (
                                <span className="cn-seg-diff-label">
                                    {o.label}
                                </span>
                            ),
                        }))}
                        onChange={(val) => onDifficultyChange(String(val))}
                    />
                </div>
                <Button
                    size="small"
                    type={savedOnly ? 'primary' : 'default'}
                    ghost={false}
                    className={`cn-saved-toggle${savedOnly ? ' active' : ''}`}
                    aria-pressed={savedOnly}
                    icon={savedOnly ? <StarFilled /> : <StarOutlined />}
                    onClick={onSavedToggle}
                >
                    {savedLabel}
                </Button>
            </div>
            {showTags && topTags.length > 0 && (
                <div className="cn-top-tags" role="group" aria-label={tagsAriaLabel}>
                    {topTags.map((tag) => (
                        <Tag
                            key={tag.label}
                            bordered={false}
                            className={`cn-antd-topic-tag${tag.active ? ' is-active' : ''}`}
                            role="button"
                            tabIndex={0}
                            aria-pressed={tag.active}
                            onClick={() => onTagClick(tag.label, tag.active)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    onTagClick(tag.label, tag.active);
                                }
                            }}
                        >
                            <span>{tag.label}</span>
                            <span className="cn-topic-count">{tag.count}</span>
                        </Tag>
                    ))}
                </div>
            )}
        </div>
    );
}

export interface DifficultyBucket {
    label: string;
    key: 'easy' | 'medium' | 'hard';
    solved: number;
    total: number;
}

export interface SidebarKpi {
    label: string;
    value: string;
    suffix?: string;
}

export interface SidebarRecItem {
    problemId: number;
    title: string;
    difficulty: string;
    difficultyLabel: string;
    modeLabel: string;
    pillar?: string;
    reason: string;
    href: string;
}

export interface SidebarCampaignCard {
    badge: string;
    title: string;
    subtitle: string;
    ctaLabel: string;
    href: string;
}

export interface HeatmapCell {
    dateKey: string;
    count: number;
    accepted: number;
    level: number;
    isToday?: boolean;
}

export interface SidebarHeatmapData {
    title: string;
    streakLabel: string;
    summaryLabel: string;
    emptyHint: string;
    lessLabel: string;
    moreLabel: string;
    signedIn: boolean;
    totalSubmissions: number;
    activeDays: number;
    currentStreak: number;
    cells: HeatmapCell[];
}

export interface CatalogSidebarProps {
    locale?: 'vi' | 'en';
    progressTitle: string;
    progressAriaLabel: string;
    kpiAriaLabel: string;
    solvedTotal: number;
    totalCount: number;
    buckets: DifficultyBucket[];
    kpis: SidebarKpi[];
    heatmap?: SidebarHeatmapData;
    recTitle: string;
    recSub: string;
    recommendations: SidebarRecItem[];
    campaign?: SidebarCampaignCard;
    onPrefetch: (problemId: number) => void;
}

export function CatalogSidebar({
    locale = 'vi',
    progressTitle,
    progressAriaLabel,
    kpiAriaLabel,
    solvedTotal,
    totalCount,
    buckets,
    kpis,
    heatmap,
    recTitle,
    recSub,
    recommendations,
    campaign,
    onPrefetch,
}: CatalogSidebarProps) {
    const pct = totalCount > 0 ? Math.round((solvedTotal / totalCount) * 100) : 0;

    const bucketColor = (key: 'easy' | 'medium' | 'hard') =>
        ({ easy: 'var(--ok)', medium: 'var(--warn)', hard: 'var(--danger-ink)' })[key];
    const trailColor = 'var(--line)';

    return (
        <div className="cn-antd-sidebar-stack">
            <Card
                size="small"
                className="cn-antd-progress-card"
                title={<span className="cn-side-card-title">{progressTitle}</span>}
                aria-label={progressAriaLabel}
            >
                <div className="cn-catalog-progress">
                    <div className="cn-donut-wrap">
                        <Progress
                            type="dashboard"
                            size={96}
                            strokeWidth={8}
                            percent={pct}
                            strokeColor="var(--accent)"
                            trailColor={trailColor}
                            format={() => (
                                <span className="cn-antd-donut-text">
                                    <strong>{solvedTotal}</strong>
                                    <span>/ {totalCount}</span>
                                </span>
                            )}
                        />
                    </div>
                    <div className="cn-progress-legend">
                        {buckets.map((b) => {
                            const barPct = b.total > 0 ? Math.round((b.solved / b.total) * 100) : 0;
                            return (
                                <div className="cn-diff-meter" key={b.key}>
                                    <div className="cn-diff-meter-top">
                                        <span className={`cn-diff-meter-label is-${b.key}`}>
                                            {b.label}
                                        </span>
                                        <strong>
                                            {b.solved}/{b.total}
                                        </strong>
                                    </div>
                                    <Progress
                                        percent={barPct}
                                        showInfo={false}
                                        size={['100%', 5]}
                                        strokeColor={bucketColor(b.key)}
                                        trailColor={trailColor}
                                    />
                                </div>
                            );
                        })}
                    </div>
                </div>
                <div className="cn-kpi-grid" role="group" aria-label={kpiAriaLabel}>
                    {kpis.map((item) => (
                        <div className="cn-kpi-card" key={item.label}>
                            <div className="cn-kpi-copy">
                                <span>{item.label}</span>
                                <div className="cn-kpi-value-row">
                                    <strong>{item.value}</strong>
                                    {item.suffix ? (
                                        <span className="cn-kpi-suffix">{item.suffix}</span>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </Card>

            {heatmap && heatmap.cells.length > 0 && (
                <Card
                    size="small"
                    className="cn-antd-heatmap-card"
                    title={<span className="cn-side-card-title">{heatmap.title}</span>}
                    extra={
                        <span className={`cn-hm-streak${heatmap.currentStreak > 0 ? ' is-lit' : ''}`}>
                            {heatmap.streakLabel}
                        </span>
                    }
                >
                    <div
                        className="cn-hm-grid"
                        role="img"
                        aria-label={`${heatmap.title}: ${heatmap.summaryLabel}`}
                    >
                        {heatmap.cells.map((cell) => {
                            const tip =
                                locale === 'en'
                                    ? `${cell.dateKey}: ${cell.count} submission(s)${cell.accepted ? ` · ${cell.accepted} AC` : ''}`
                                    : `${cell.dateKey}: ${cell.count} bài nộp${cell.accepted ? ` · ${cell.accepted} AC` : ''}`;
                            return (
                                <span
                                    key={cell.dateKey}
                                    className={`cn-hm-cell lv-${Math.max(0, Math.min(4, cell.level))}${cell.isToday ? ' is-today' : ''}`}
                                    title={tip}
                                    aria-hidden="true"
                                />
                            );
                        })}
                    </div>
                    <div className="cn-hm-footer">
                        <span className="cn-hm-summary">
                            {!heatmap.signedIn && heatmap.totalSubmissions === 0
                                ? heatmap.emptyHint
                                : heatmap.summaryLabel}
                        </span>
                        <div className="cn-hm-legend" aria-hidden="true">
                            <span>{heatmap.lessLabel}</span>
                            <span className="cn-hm-cell lv-0" />
                            <span className="cn-hm-cell lv-1" />
                            <span className="cn-hm-cell lv-2" />
                            <span className="cn-hm-cell lv-3" />
                            <span className="cn-hm-cell lv-4" />
                            <span>{heatmap.moreLabel}</span>
                        </div>
                    </div>
                </Card>
            )}

            {recommendations.length > 0 && (
                <section className="cn-rec-section" aria-labelledby="cn-rec-title">
                    <Card
                        size="small"
                        className="cn-antd-rec-card"
                        title={
                            <div className="cn-rec-head-inline">
                                <span className="cn-rec-icon" aria-hidden="true">
                                    <FireOutlined />
                                </span>
                                <h2 id="cn-rec-title" className="cn-rec-heading">
                                    {recTitle}
                                </h2>
                            </div>
                        }
                    >
                        <p className="cn-rec-sub">{recSub}</p>
                        <div className="cn-rec-list">
                            {recommendations.map((rec) => (
                                <a
                                    key={rec.problemId}
                                    className="cn-rec-card"
                                    data-rec-problem={String(rec.problemId)}
                                    data-pillar={rec.pillar || 'algorithm'}
                                    href={rec.href}
                                    onPointerEnter={() => onPrefetch(rec.problemId)}
                                    onFocus={() => onPrefetch(rec.problemId)}
                                >
                                    <div className="cn-rec-card-top">
                                        <span className={`cn-difficulty ${rec.difficulty}`}>
                                            {rec.difficultyLabel}
                                        </span>
                                        {rec.modeLabel ? (
                                            <span className="cn-rec-mode">{rec.modeLabel}</span>
                                        ) : null}
                                        <span className="cn-rec-arrow" aria-hidden="true">
                                            <RightOutlined />
                                        </span>
                                    </div>
                                    <span className="cn-rec-title">
                                        {`${rec.problemId}. ${rec.title}`}
                                    </span>
                                    <span className="cn-rec-reason">{rec.reason}</span>
                                </a>
                            ))}
                        </div>
                    </Card>
                </section>
            )}

            {campaign && (
                <Card size="small" className="cn-antd-campaign-card">
                    <div className="cn-campaign-card-body">
                        <div className="cn-campaign-card-head">
                            <span className="cn-campaign-icon" aria-hidden="true">
                                <RocketOutlined />
                            </span>
                            <span className="cn-campaign-badge">{campaign.badge}</span>
                        </div>
                        <h3 className="cn-campaign-title">{campaign.title}</h3>
                        <p className="cn-campaign-sub">{campaign.subtitle}</p>
                        <Button
                            type="primary"
                            block
                            size="middle"
                            href={campaign.href}
                            icon={<RocketOutlined />}
                            className="cn-campaign-cta"
                        >
                            {campaign.ctaLabel}
                        </Button>
                    </div>
                </Card>
            )}
        </div>
    );
}