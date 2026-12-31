import { starGlyphs } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';
import { computeTopologyCost } from '../../domain/sysdesign/topology.mjs';
import { analyzeTopologyPreflight, extractWaveFaults } from '../../domain/sysdesign/preflight.mjs';

/**
 * Extracted header, budget meter, SLA pills, inline game HUD, preflight bar,
 * and incoming wave strip for the System Design workbench.
 */
export function createSysDesignHeaderControls({
    t,
    getLocale,
    isGameLayout,
    spec,
    sla,
    hardBudget,
    silverBudget,
    goldBudget,
    maxP99,
    minAvail,
    allowedSet,
    publicWaves,
    bestStars,
    getTopology,
    getLastPreview,
    briefSummaryStatusSlot,
    onFocusNode,
    onAddNode,
}) {
    const budgetFill = el('div', { class: 'cn-sd-budget-fill' });
    const budgetText = el('span', { class: 'cn-sd-budget-text' });
    const budgetStarBadge = el('span', { class: 'cn-sd-star-badge' });
    const goldPct = Math.min(98, Math.max(5, (goldBudget / Math.max(1, hardBudget)) * 100));
    const silverPct = Math.min(99, Math.max(goldPct + 2, (silverBudget / Math.max(1, hardBudget)) * 100));

    const budgetTitle = el('strong', { text: t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter') });
    const goldMarker = el('span', {
        class: 'cn-sd-marker gold',
        title: t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
        text: `★★★ $${goldBudget}`,
    });
    const silverMarker = el('span', {
        class: 'cn-sd-marker silver',
        title: t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`),
        text: `★★☆ $${silverBudget}`,
    });
    const goldTick = el('span', { class: 'cn-sd-budget-tick gold', 'aria-hidden': 'true' });
    goldTick.style.left = `${goldPct}%`;
    const silverTick = el('span', { class: 'cn-sd-budget-tick', 'aria-hidden': 'true' });
    silverTick.style.left = `${silverPct}%`;
    const budgetBar = el(
        'div',
        { class: 'cn-sd-budget-bar', role: 'region', 'aria-label': t('Ngân sách hàng tháng', 'Monthly budget') },
        [
            el('div', { class: 'cn-sd-budget-head' }, [budgetTitle, budgetText, budgetStarBadge]),
            el('div', { class: 'cn-sd-budget-track' }, [
                budgetFill,
                goldTick,
                silverTick,
            ]),
            el('div', { class: 'cn-sd-budget-legend' }, [goldMarker, silverMarker]),
        ],
    );

    const slaP95Pill = el('span', { class: 'cn-sd-sla-pill' });
    const slaP99Pill = el('span', { class: 'cn-sd-sla-pill' });
    const slaErrorPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaAvailPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaCapPill = el('span', { class: 'cn-sd-sla-pill' });
    const slaStrip = el('div', { class: 'cn-sd-sla-pills' }, [
        slaP95Pill,
        slaP99Pill,
        slaErrorPill,
        slaAvailPill,
        slaCapPill,
    ]);

    const preflightStrip = el('div', {
        class: 'cn-sd-preflight',
        role: 'region',
        'aria-label': t('Kiểm tra nhanh kiến trúc', 'Architecture preflight check'),
    });

    const worldBest = el('span', {
        class: 'cn-sd-best-stars',
        text: `${t('Kỷ lục:', 'Best:')} ${starGlyphs(bestStars || 0)}`,
    });

    const peakWaveRps = publicWaves.length
        ? Math.max(...publicWaves.map((w) => Number(w?.rps ?? w?.peakRps ?? 0) || 0))
        : 0;
    const inlineTrafficText = el('span', {
        class: 'cn-sd-hud-traffic',
        title: t('Lưu lượng đỉnh từ đợt công khai', 'Peak traffic from public waves'),
        text: peakWaveRps > 0 ? `${Math.round(peakWaveRps).toLocaleString('en-US')} RPS` : '',
        hidden: peakWaveRps <= 0,
    });
    const inlineBudgetFill = el('span', { class: 'cn-sd-hud-budget-fill' });
    const inlineBudgetText = el('span', { class: 'cn-sd-hud-budget-text' });
    const inlineTrafficLabel = el('span', { class: 'cn-sd-hud-label', text: 'Traffic' });
    const inlineBudgetLabel = el('span', { class: 'cn-sd-hud-label', text: 'Cost' });
    const inlineGoldTick = el('span', {
        class: 'cn-sd-hud-tick is-gold',
        title: t(`Gold ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
    });
    const inlineSilverTick = el('span', {
        class: 'cn-sd-hud-tick is-silver',
        title: t(`Silver ★★ ≤ $${silverBudget}`, `Silver ★★ ≤ $${silverBudget}`),
    });
    const inlineHud = el(
        'div',
        {
            class: 'cn-sd-hud-inline',
            role: 'group',
            'aria-label': t('Lưu lượng và ngân sách', 'Traffic and budget'),
        },
        [
            el('div', { class: 'cn-sd-hud-traffic-group' }, [inlineTrafficLabel, inlineTrafficText]),
            el('div', { class: 'cn-sd-hud-budget' }, [
                el('div', { class: 'cn-sd-hud-budget-head' }, [inlineBudgetLabel, inlineBudgetText]),
                el('div', { class: 'cn-sd-hud-budget-track' }, [
                    inlineBudgetFill,
                    inlineGoldTick,
                    inlineSilverTick,
                ]),
            ]),
        ],
    );

    const waveStrip = el('div', {
        class: 'cn-sd-wave-strip',
        role: 'region',
        'aria-label': t('Các đợt lưu lượng mô phỏng', 'Simulated traffic waves'),
        hidden: publicWaves.length === 0,
    });

    let currentPreflight = analyzeTopologyPreflight(getTopology(), {
        sla,
        publicWaves,
        allowedComponents: [...allowedSet],
    });

    function renderSlaStrip(preview = getLastPreview()) {
        const s = preview?.summary;
        const setPill = (node, metric, value, ok = null) => {
            const prefix = ok === true ? '✓ ' : ok === false ? '✗ ' : '';
            node.replaceChildren(
                el('span', { text: `${prefix}${metric}` }),
                el('span', { text: value }),
            );
            node.className = `cn-sd-sla-pill${ok === true ? ' is-pass' : ok === false ? ' is-fail' : ''}`;
        };
        if (!s || !preview) {
            setPill(slaP95Pill, 'p95', `≤ ${sla.maxP95Ms ?? '-'}ms`);
            setPill(slaP99Pill, 'p99', `≤ ${maxP99}ms`);
            setPill(slaErrorPill, t('Lỗi', 'Err'), `≤ ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`);
            setPill(slaAvailPill, t('Khả dụng', 'Avail'), `≥ ${(minAvail * 100).toFixed(1)}%`);
            setPill(slaCapPill, t('Ngân sách', 'Budget'), `≤ $${hardBudget}/${t('tháng', 'mo')}`);
            return;
        }
        const p95 = Math.round(Number(s.p95LatencyMs ?? 0));
        const p99 = Math.round(Number(s.p99LatencyMs ?? 0));
        const errPct = (Number(s.errorRate ?? 0) * 100).toFixed(1);
        const availPct = (Number(s.availability ?? 1) * 100).toFixed(2);
        const cost = Number(preview.monthlyCostUsd ?? computeTopologyCost(getTopology()));
        setPill(slaP95Pill, 'p95', `${p95}/${sla.maxP95Ms ?? '-'}ms`, !Number.isFinite(sla.maxP95Ms) || p95 <= sla.maxP95Ms);
        setPill(slaP99Pill, 'p99', `${p99}/${maxP99}ms`, !Number.isFinite(maxP99) || p99 <= maxP99);
        setPill(
            slaErrorPill,
            t('Lỗi', 'Err'),
            `${errPct}/${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`,
            Number(s.errorRate ?? 0) <= (sla.maxErrorRate ?? 0.01),
        );
        setPill(
            slaAvailPill,
            t('Khả dụng', 'Avail'),
            `${availPct}/${(minAvail * 100).toFixed(1)}%`,
            Number(s.availability ?? 1) >= minAvail,
        );
        setPill(slaCapPill, t('Chi phí', 'Cost'), `$${cost}/$${hardBudget}`, cost <= hardBudget);
    }

    function updateBriefSummaryStatus() {
        if (!briefSummaryStatusSlot) return;
        const p95Cap = Number.isFinite(sla.maxP95Ms) ? `p95 ≤ ${sla.maxP95Ms}ms` : '';
        const errCap = `${t('Lỗi', 'Err')} ≤ ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`;
        const summaryMetrics = [p95Cap, errCap, `${t('Trần', 'Cap')} $${hardBudget}`].filter(Boolean).join(' · ');
        const warnCount = (currentPreflight?.issues || []).filter(
            (i) => i.severity === 'error' || i.severity === 'warn',
        ).length;
        const nodes = [el('span', { class: 'cn-game-brief-metrics', text: summaryMetrics })];
        if (warnCount > 0) {
            nodes.push(
                el('span', {
                    class: 'cn-game-brief-alert-chip is-warn',
                    text: t(`⚠ ${warnCount} lưu ý`, `⚠ ${warnCount} checks`),
                }),
            );
        } else {
            nodes.push(
                el('span', {
                    class: 'cn-game-brief-alert-chip is-ok',
                    text: t('✓ Sẵn sàng', '✓ Ready'),
                }),
            );
        }
        briefSummaryStatusSlot.replaceChildren(...nodes);
    }

    function renderPreflightStrip() {
        currentPreflight = analyzeTopologyPreflight(getTopology(), {
            sla,
            publicWaves,
            allowedComponents: [...allowedSet],
        });
        preflightStrip.setAttribute('aria-label', t('Kiểm tra nhanh kiến trúc', 'Architecture preflight check'));
        updateBriefSummaryStatus();
        const issues = currentPreflight.issues.slice(0, 3);
        if (!issues.length) {
            const label = currentPreflight.underGold
                ? t('✓ Sẵn sàng chạy · trong ngưỡng ★★★ Vàng', '✓ Ready to run · within ★★★ Gold budget')
                : t('✓ Cấu trúc hợp lệ · sẵn sàng chạy', '✓ Valid structure · ready to run');
            preflightStrip.replaceChildren(el('span', { class: 'cn-sd-preflight-item is-ok', text: label }));
            return;
        }
        preflightStrip.replaceChildren(
            ...issues.map((issue) => {
                const text = t(issue.title.vi, issue.title.en);
                const detail = t(issue.detail.vi, issue.detail.en);
                const cls = `cn-sd-preflight-item is-${issue.severity}`;
                if (issue.nodeId) {
                    return el('button', {
                        type: 'button',
                        class: `${cls} is-clickable`,
                        title: detail,
                        'data-preflight-id': issue.id,
                        text: `${issue.severity === 'error' ? '✕' : issue.severity === 'warn' ? '⚠' : 'i'} ${text}`,
                        onclick: () => onFocusNode(issue.nodeId),
                    });
                }
                if (issue.suggestedComponent && allowedSet.has(issue.suggestedComponent)) {
                    return el('button', {
                        type: 'button',
                        class: `${cls} is-clickable`,
                        title: detail,
                        'data-preflight-id': issue.id,
                        text: `+ ${text}`,
                        onclick: () => onAddNode(issue.suggestedComponent),
                    });
                }
                return el('span', {
                    class: cls,
                    title: detail,
                    'data-preflight-id': issue.id,
                    text: `${issue.severity === 'error' ? '✕' : issue.severity === 'warn' ? '⚠' : 'i'} ${text}`,
                });
            }),
        );
    }

    function updateBudget(overrideTotalUsd) {
        const infraUsd = computeTopologyCost(getTopology());
        const totalUsd = Number.isFinite(overrideTotalUsd) ? overrideTotalUsd : infraUsd;
        const pct = Math.min(100, Math.round((totalUsd / Math.max(1, hardBudget)) * 100));
        budgetFill.style.width = `${pct}%`;
        budgetFill.className = 'cn-sd-budget-fill';
        let starLabel = t('★★★ Vàng', '★★★ Gold');
        if (totalUsd > hardBudget) {
            budgetFill.classList.add('over');
            starLabel = t('Vượt ngân sách', 'Over budget');
        } else if (totalUsd > silverBudget) {
            budgetFill.classList.add('bronze');
            starLabel = t('★☆☆ Cứng', '★☆☆ Hard');
        } else if (totalUsd > goldBudget) {
            budgetFill.classList.add('silver');
            starLabel = t('★★☆ Bạc', '★★☆ Silver');
        } else {
            budgetFill.classList.add('gold');
        }
        const aiExtra =
            Number.isFinite(overrideTotalUsd) && overrideTotalUsd > infraUsd + 0.01
                ? ` (${t('hạ tầng', 'infra')} $${infraUsd} + AI $${Math.round((overrideTotalUsd - infraUsd) * 100) / 100})`
                : '';
        budgetText.textContent = `$${totalUsd} / $${hardBudget}${aiExtra}`;
        budgetStarBadge.textContent = starLabel;
        inlineBudgetText.textContent = `$${totalUsd}/$${hardBudget}`;
        inlineBudgetFill.style.width = `${pct}%`;
        inlineBudgetFill.className = `cn-sd-hud-budget-fill${
            totalUsd > hardBudget
                ? ' over'
                : totalUsd > silverBudget
                  ? ' bronze'
                  : totalUsd > goldBudget
                    ? ' silver'
                    : ' gold'
        }`;
    }

    function renderWaveStrip() {
        waveStrip.hidden = publicWaves.length === 0;
        if (!publicWaves.length) {
            waveStrip.replaceChildren();
            return;
        }
        waveStrip.setAttribute('aria-label', t('Các đợt lưu lượng mô phỏng', 'Simulated traffic waves'));
        const peakRps = Math.max(...publicWaves.map((w) => Number(w?.rps ?? w?.peakRps ?? 0) || 0));
        const chips = publicWaves.slice(0, 5).map((wave, idx) => {
            const rps = Math.round(Number(wave?.rps ?? wave?.peakRps ?? 0) || 0);
            const parts = [];
            if (Number(wave?.readRatio) > 0) parts.push(`${Math.round(Number(wave.readRatio) * 100)}% ${t('đọc', 'R')}`);
            if (Number(wave?.staticRatio) > 0) parts.push(`${Math.round(Number(wave.staticRatio) * 100)}% ${t('tĩnh', 'S')}`);
            if (Number(wave?.aiRatio) > 0) parts.push(`${Math.round(Number(wave.aiRatio) * 100)}% AI`);
            if (Number(wave?.botRatio) > 0) parts.push(`${Math.round(Number(wave.botRatio) * 100)}% bot`);
            const faults = extractWaveFaults(wave, getLocale());
            return el('div', { class: `cn-sd-wave-chip${faults.length ? ' has-fault' : ''}` }, [
                el('span', { class: 'cn-sd-wave-name', text: wave?.title || wave?.name || `W${idx + 1}` }),
                el('strong', { class: 'cn-sd-wave-rps', text: `${rps.toLocaleString('en-US')} RPS` }),
                parts.length ? el('span', { class: 'cn-sd-wave-meta', text: parts.join(' · ') }) : null,
                faults.length ? el('span', { class: 'cn-sd-wave-fault', text: faults.join(', ') }) : null,
            ]);
        });
        waveStrip.replaceChildren(
            el('div', { class: 'cn-sd-wave-head' }, [
                el('span', { class: 'cn-sd-wave-label', text: t('Đợt lưu lượng sắp tới', 'Incoming traffic waves') }),
                el('span', {
                    class: 'cn-sd-wave-peak',
                    text: `${t('Đỉnh', 'Peak')}: ${peakRps.toLocaleString('en-US')} RPS`,
                }),
            ]),
            el('div', { class: 'cn-sd-wave-list' }, chips),
        );
    }

    function createWorldHeader(ragPanel) {
        if (isGameLayout) {
            return el('div', { class: 'cn-sd-header is-game-compact', hidden: true }, [ragPanel]);
        }
        return el('div', { class: 'cn-sd-header' }, [
            el('div', { class: 'cn-sd-world-row' }, [
                el('span', { class: 'cn-sd-world-pill', text: spec.worldTitle || spec.world || 'System Design' }),
                slaStrip,
                worldBest,
            ]),
            budgetBar,
            preflightStrip,
            ragPanel,
        ]);
    }

    function refreshLabels() {
        budgetTitle.textContent = t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter');
        budgetBar.setAttribute('aria-label', t('Ngân sách hàng tháng', 'Monthly budget'));
        goldMarker.title = t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`);
        silverMarker.title = t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`);
        worldBest.textContent = `${t('Kỷ lục:', 'Best:')} ${starGlyphs(bestStars || 0)}`;
        inlineTrafficLabel.textContent = 'Traffic';
        inlineBudgetLabel.textContent = 'Cost';
        inlineHud.setAttribute('aria-label', t('Lưu lượng và ngân sách', 'Traffic and budget'));
        renderSlaStrip(getLastPreview());
        renderPreflightStrip();
        renderWaveStrip();
    }

    return {
        slaStrip,
        preflightStrip,
        inlineHud,
        waveStrip,
        createWorldHeader,
        renderSlaStrip,
        renderPreflightStrip,
        updateBudget,
        renderWaveStrip,
        refreshLabels,
        getOrphanIds: () => currentPreflight.orphanNodeIds,
    };
}
