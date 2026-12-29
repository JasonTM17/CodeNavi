import { el } from '../../core/ui/dom.mjs';

/**
 * Mode-aware problem metadata strip renderer for the Practice Workspace.
 * System Design problems display SLA targets, budget tiers, and public peak
 * traffic instead of irrelevant compiler CPU/memory limits.
 */
export function buildWorkspaceSpecItems({ problem, modeLabel, t }) {
    const items = [];
    const pushItem = (label, value) => {
        items.push(
            el('span', { class: 'cn-work-spec-item' }, [
                el('span', { class: 'cn-work-spec-label', text: label }),
                el('strong', { text: value }),
            ]),
        );
    };

    if (problem?.mode === 'system_design') {
        const sd = problem.systemDesign || {};
        const sla = sd.sla || {};
        if (Number.isFinite(sla.maxP95Ms)) {
            const errSuffix = Number.isFinite(sla.maxErrorRate)
                ? ` · ${t('Lỗi', 'Err')} ≤ ${(sla.maxErrorRate * 100).toFixed(1)}%`
                : '';
            pushItem('SLA:', `p95 ≤ ${sla.maxP95Ms}ms${errSuffix}`);
        }
        const hardBudget = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd);
        const goldBudget = Number(sla.goldBudgetUsd);
        if (Number.isFinite(hardBudget) && hardBudget > 0) {
            const budgetText =
                Number.isFinite(goldBudget) && goldBudget > 0
                    ? `Gold $${goldBudget} · ${t('Trần', 'Cap')} $${hardBudget}/${t('tháng', 'mo')}`
                    : `≤ $${hardBudget}/${t('tháng', 'mo')}`;
            pushItem(t('Ngân sách:', 'Budget:'), budgetText);
        }
        const waves = Array.isArray(sd.publicWaves) ? sd.publicWaves : [];
        const peakRps = waves.length
            ? Math.max(...waves.map((w) => Number(w?.rps ?? w?.peakRps ?? 0) || 0))
            : 0;
        if (peakRps > 0) {
            const waveSuffix =
                waves.length > 1
                    ? ` (${waves.length} ${t('đợt', 'waves')})`
                    : '';
            pushItem(t('Lưu lượng:', 'Traffic:'), `${Math.round(peakRps).toLocaleString('en-US')} RPS${waveSuffix}`);
        }
        pushItem(t('Chế độ:', 'Track:'), modeLabel);
        return items;
    }

    if (Number.isFinite(problem?.limits?.cpuMs)) {
        const secs = problem.limits.cpuMs / 1000;
        const timeText =
            secs >= 1
                ? `${secs % 1 === 0 ? secs.toFixed(0) : secs.toFixed(1)}s`
                : `${problem.limits.cpuMs}ms`;
        pushItem(t('Thời gian:', 'Time:'), timeText);
    }
    if (Number.isFinite(problem?.limits?.memoryMb)) {
        pushItem(t('Bộ nhớ:', 'Memory:'), `${problem.limits.memoryMb} MB`);
    }
    pushItem(t('Chế độ:', 'Track:'), modeLabel);
    return items;
}

export function buildWorkspaceSpecStrip({ problem, modeLabel, historyHref, t }) {
    return el('div', { class: 'cn-work-spec-strip' }, [
        el('div', { class: 'cn-work-spec-meta' }, buildWorkspaceSpecItems({ problem, modeLabel, t })),
        el('a', {
            class: 'cn-work-spec-link',
            href: historyHref,
            text: t('Lịch sử bài này →', 'My submissions →'),
        }),
    ]);
}
