import { el } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { REASON_HINTS, RULE_KIND_LABELS } from './labels.mjs';

export function renderPatternVerdict(container, record, _problem, _getLocale, extraNodes = []) {
    const dp = record.designPatternPreview;
    if (!dp) return false;

    const nodes = [];
    const reasonText = REASON_HINTS[record.reasonCode];
    if (reasonText) {
        nodes.push(el('p', { class: 'cn-ps-reason-hint', text: t(reasonText.vi, reasonText.en) }));
    }

    const checks = Array.isArray(dp.structuralChecks) ? dp.structuralChecks : [];
    if (checks.length > 0) {
        nodes.push(
            el('div', { class: 'cn-ps-verdict-section' }, [
                el('h3', { text: t('Kiểm tra cấu trúc AST (Structural Checks)', 'Structural AST Checks') }),
                el('ul', { class: 'cn-ps-rule-list' }, checks.map((c) => {
                    const kindLabel = RULE_KIND_LABELS[c.kind]
                        ? t(RULE_KIND_LABELS[c.kind].vi, RULE_KIND_LABELS[c.kind].en)
                        : c.kind;
                    return el('li', { class: `cn-ps-rule ${c.passed ? 'pass' : 'fail'}`, 'data-rule-id': c.ruleId }, [
                        el('span', { class: 'cn-ps-rule-icon', text: c.passed ? '✓' : '✕', 'aria-hidden': 'true' }),
                        el('div', { class: 'cn-ps-rule-body' }, [
                            el('div', { class: 'cn-ps-rule-head' }, [
                                el('code', { text: c.ruleId }),
                                el('span', { class: 'cn-tag', text: kindLabel }),
                            ]),
                            c.message ? el('p', { class: 'cn-result-meta', text: c.message }) : null,
                        ]),
                    ]);
                })),
            ]),
        );
    }

    const phases = dp.phases || {};
    const phaseEntries = [
        ['phaseA', t('Phase A: Hành vi chức năng', 'Phase A: Functional Parity'), phases.phaseA],
        ['phaseB', t('Phase B: Bất biến mẫu thiết kế', 'Phase B: Pattern Invariant'), phases.phaseB],
        ...(record.purpose === 'submit' && phases.phaseC
            ? [['phaseC', t('Phase C: Thử nghiệm mở rộng OCP', 'Phase C: OCP Plug-in Probe'), phases.phaseC]]
            : []),
    ].filter(([, , p]) => Boolean(p));

    if (phaseEntries.length > 0) {
        nodes.push(
            el('div', { class: 'cn-ps-phases-grid' }, phaseEntries.map(([key, title, p]) =>
                el('div', { class: `cn-ps-phase-card ${p.passed ? 'pass' : 'fail'}`, 'data-phase': key }, [
                    el('div', { class: 'cn-ps-phase-head' }, [
                        el('strong', { text: title }),
                        el('span', { class: `cn-verdict ${p.passed ? 'AC' : 'WA'}`, text: p.passed ? 'PASS' : 'FAIL' }),
                    ]),
                    el('div', { class: 'cn-result-meta', text: `${p.passedCount ?? 0}/${p.totalCount ?? 0}${p.reasonCode ? ` · ${p.reasonCode}` : ''}` }),
                ]),
            )),
        );
    }

    const metrics = dp.metrics || {};
    const metricBadges = [];
    if (Number.isFinite(metrics.interfaceCount)) metricBadges.push(t(`Giao diện: ${metrics.interfaceCount}`, `Interfaces: ${metrics.interfaceCount}`));
    if (Number.isFinite(metrics.cyclomaticComplexity)) metricBadges.push(t(`Độ phức tạp: ${metrics.cyclomaticComplexity}`, `Complexity: ${metrics.cyclomaticComplexity}`));
    if (Number.isFinite(metrics.couplingScore)) metricBadges.push(t(`Liên kết: ${metrics.couplingScore}`, `Coupling: ${metrics.couplingScore}`));
    if (Number.isFinite(metrics.branchCount)) metricBadges.push(t(`Số nhánh: ${metrics.branchCount}`, `Branches: ${metrics.branchCount}`));
    if (dp.behavioralSummary?.extensionPointsVerified !== undefined) {
        metricBadges.push(
            dp.behavioralSummary.extensionPointsVerified
                ? t('OCP xác minh: Có', 'OCP Verified: Yes')
                : t('OCP xác minh: Không', 'OCP Verified: No'),
        );
    }
    if (metricBadges.length) {
        nodes.push(
            el('div', { class: 'cn-tags' }, metricBadges.map((b) => el('span', { class: 'cn-tag', text: b }))),
        );
    }

    container.append(...nodes, ...extraNodes.filter(Boolean));
    return true;
}
