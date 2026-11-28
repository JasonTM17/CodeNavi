import { el, svgEl } from '../../core/dom.mjs';

const RULE_KIND_LABELS = Object.freeze({
    require_declarations: { vi: 'Khai báo lớp / interface', en: 'Required Declarations' },
    forbid_type_dispatch: { vi: 'Cấm rẽ nhánh kiểu / chuỗi', en: 'No Type/String Dispatch' },
    forbid_concrete_coupling: { vi: 'Tách phụ thuộc lớp cụ thể', en: 'Decoupled From Concretes' },
    require_delegation: { vi: 'Ủy quyền qua abstraction', en: 'Abstraction Delegation' },
    require_encapsulation: { vi: 'Đóng gói thuộc tính', en: 'Field Encapsulation' },
});

const REASON_HINTS = Object.freeze({
    ALL_PATTERN_CHECKS_PASSED: {
        vi: 'Kiến trúc và hành vi đạt chuẩn mẫu thiết kế (kể cả kiểm thử mở rộng OCP).',
        en: 'Structure, behavioral parity, and OCP extensibility checks all passed.',
    },
    ANTI_PATTERN_TYPE_SWITCH_DETECTED: {
        vi: 'Phát hiện rẽ nhánh if/switch trên kiểu hoặc chuỗi; hãy đưa logic vào đa hình.',
        en: 'Detected conditional type/string branching; delegate behavior polymorphically.',
    },
    TIGHT_CONCRETE_COUPLING: {
        vi: 'Lớp điều phối đang phụ thuộc trực tiếp vào lớp cụ thể; hãy phụ thuộc qua interface/abstract.',
        en: 'Orchestrator references concrete classes directly; depend on the abstraction instead.',
    },
    MISSING_COMPOSITION_DELEGATION: {
        vi: 'Thiếu ủy quyền gọi phương thức sang collaborator abstraction.',
        en: 'Missing delegation call to collaborator abstraction.',
    },
    MISSING_REQUIRED_DECLARATION: {
        vi: 'Thiếu lớp, interface hoặc phương thức bắt buộc theo bản thiết kế.',
        en: 'Required class, interface, or method declaration is missing.',
    },
    BROKEN_ENCAPSULATION: {
        vi: 'Thuộc tính nội bộ cần được đóng gói (private / _prefix).',
        en: 'Internal state fields must be encapsulated cleanly.',
    },
    OCP_EXTENSION_PROBE_FAILED: {
        vi: 'Bài kiểm thử mở rộng Phase C (Open/Closed Principle) thất bại khi gắn lớp mới.',
        en: 'Phase C Open/Closed extension probe failed when plugging a new collaborator.',
    },
});

export function createPatternBlueprint(problem, getLocale) {
    const dp = problem.designPattern || {};
    const t = (vi, en) => (getLocale() === 'en' ? en : vi);

    const umlNodes = Array.isArray(dp.umlGraph?.nodes) ? dp.umlGraph.nodes : [];
    const umlEdges = Array.isArray(dp.umlGraph?.edges) ? dp.umlGraph.edges : [];
    const steps = Array.isArray(dp.sequenceSteps) ? dp.sequenceSteps : [];

    let activeStep = 0;
    let playing = false;
    let playTimer = null;
    let selectedUmlId = umlNodes[0]?.id || null;

    const anti = dp.antiPattern || {};
    const tradeoffs = dp.tradeoffs || {};
    const cardsRow = el('div', { class: 'cn-ps-cards' }, [
        el('div', { class: 'cn-ps-card smell' }, [
            el('span', { class: 'cn-ps-card-badge smell', text: t('Mùi Anti-Pattern', 'Anti-Pattern Smell') }),
            el('h4', { text: anti.name || 'Monolithic Branching' }),
            el('p', { text: anti.smell || '' }),
        ]),
        el('div', { class: 'cn-ps-card clean' }, [
            el('span', { class: 'cn-ps-card-badge clean', text: `${dp.patternName || 'Pattern'} · ${dp.patternFamily || ''}` }),
            el('h4', { text: t('Khi nào áp dụng & Đánh đổi', 'When to Use & Trade-offs') }),
            tradeoffs.whenToUse ? el('p', { text: tradeoffs.whenToUse }) : null,
            Array.isArray(tradeoffs.pros) && tradeoffs.pros.length
                ? el('ul', { class: 'cn-ps-list pros' }, tradeoffs.pros.map((p) => el('li', { text: `+ ${p}` })))
                : null,
            Array.isArray(tradeoffs.cons) && tradeoffs.cons.length
                ? el('ul', { class: 'cn-ps-list cons' }, tradeoffs.cons.map((c) => el('li', { text: `− ${c}` })))
                : null,
        ]),
    ]);

    const umlBox = el('div', { class: 'cn-ps-uml-box' });
    const umlDetail = el('div', { class: 'cn-ps-uml-detail' });

    function renderUml() {
        const boxW = 144;
        const boxH = 52;
        const gapX = 16;
        const topNodes = umlNodes.filter((n) => n.stereotype === 'interface' || n.stereotype === 'abstract');
        const bottomNodes = umlNodes.filter((n) => n.stereotype !== 'interface' && n.stereotype !== 'abstract');
        const rows = [topNodes, bottomNodes].filter((r) => r.length > 0);
        const maxCols = Math.max(1, ...rows.map((r) => r.length));
        const w = Math.max(560, maxCols * boxW + Math.max(0, maxCols - 1) * gapX + 28);
        const h = Math.max(190, rows.length * 105 + 24);
        const pos = new Map();

        rows.forEach((row, rIdx) => {
            const y = 24 + rIdx * 105;
            const totalW = row.length * boxW + (row.length - 1) * gapX;
            const startX = Math.max(14, (w - totalW) / 2);
            row.forEach((node, cIdx) => {
                pos.set(node.id, { x: startX + cIdx * (boxW + gapX), y });
            });
        });

        const currentStepObj = steps[activeStep];
        const activeFrom = currentStepObj?.from;
        const activeTo = currentStepObj?.to;

        const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'cn-ps-uml-svg', role: 'img', 'aria-label': t('Sơ đồ lớp UML', 'UML Collaborator Diagram') });
        const defs = svgEl('defs');
        const solidArrow = svgEl('marker', { id: 'cn-uml-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' });
        solidArrow.append(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'currentColor' }));
        const hollowArrow = svgEl('marker', { id: 'cn-uml-impl', viewBox: '0 0 12 12', refX: '11', refY: '6', markerWidth: '8', markerHeight: '8', orient: 'auto-start-reverse' });
        hollowArrow.append(svgEl('path', { d: 'M 1 1 L 11 6 L 1 11 z', fill: 'var(--panel, #fff)', stroke: 'currentColor', 'stroke-width': '1.5' }));
        defs.append(solidArrow, hollowArrow);
        svg.append(defs);

        for (const edge of umlEdges) {
            const fp = pos.get(edge.from);
            const tp = pos.get(edge.to);
            if (!fp || !tp) continue;
            const x1 = fp.x + boxW / 2;
            const y1 = fp.y > tp.y ? fp.y : fp.y + boxH;
            const x2 = tp.x + boxW / 2;
            const y2 = fp.y > tp.y ? tp.y + boxH : tp.y;
            const isHighlighted = (edge.from === selectedUmlId || edge.to === selectedUmlId)
                || (activeFrom && activeTo && ((edge.from === activeFrom && edge.to === activeTo) || (edge.from === activeTo && edge.to === activeFrom)));
            const isInherit = edge.kind === 'implements' || edge.kind === 'extends';
            const line = svgEl('line', {
                x1, y1, x2, y2,
                class: `cn-ps-uml-edge${isHighlighted ? ' active' : ''}`,
                'stroke-dasharray': edge.kind === 'implements' || edge.kind === 'uses' ? '5,4' : '',
                'marker-end': isInherit ? 'url(#cn-uml-impl)' : 'url(#cn-uml-arrow)',
            });
            svg.append(line);
            const lbl = svgEl('text', {
                x: ((x1 + x2) / 2 + 4).toFixed(1),
                y: ((y1 + y2) / 2 - 2).toFixed(1),
                class: 'cn-ps-uml-edge-label',
            });
            lbl.textContent = edge.kind || 'uses';
            svg.append(lbl);
        }

        for (const node of umlNodes) {
            const p = pos.get(node.id);
            if (!p) continue;
            const stereo = node.stereotype || 'concrete';
            const isStepActive = node.id === activeFrom || node.id === activeTo;
            const isSel = node.id === selectedUmlId;
            const g = svgEl('g', {
                class: `cn-ps-uml-node ${stereo}${isSel ? ' selected' : ''}${isStepActive ? ' step-active' : ''}`,
                transform: `translate(${p.x}, ${p.y})`,
                'data-uml-node': node.id,
            });
            g.append(svgEl('rect', { width: boxW, height: boxH, rx: 8, class: 'cn-ps-uml-box-rect' }));
            g.append(svgEl('rect', { width: boxW, height: 18, rx: 8, class: `cn-ps-uml-head-rect ${stereo}` }));
            const stText = svgEl('text', { x: boxW / 2, y: 13, 'text-anchor': 'middle', class: 'cn-ps-uml-stereo' });
            stText.textContent = stereo === 'concrete' ? '<<class>>' : `<<${stereo}>>`;
            const nameText = svgEl('text', { x: boxW / 2, y: 39, 'text-anchor': 'middle', class: 'cn-ps-uml-name' });
            nameText.textContent = node.label || node.id;
            g.append(stText, nameText);
            g.addEventListener('click', () => {
                selectedUmlId = node.id;
                renderUml();
            });
            svg.append(g);
        }

        umlBox.replaceChildren(svg);
        const selNode = umlNodes.find((n) => n.id === selectedUmlId);
        if (selNode) {
            const rels = umlEdges
                .filter((e) => e.from === selNode.id || e.to === selNode.id)
                .map((e) => `${e.from} —[${e.kind}]→ ${e.to}`);
            umlDetail.textContent = `${selNode.label || selNode.id} (${selNode.stereotype || 'class'}): ${rels.length ? rels.join(' · ') : t('Nút độc lập', 'Standalone participant')}`;
        }
    }

    const seqContainer = el('div', { class: 'cn-ps-seq' });
    const stepReadout = el('div', { class: 'cn-ps-seq-readout' });
    const stepPills = el('div', { class: 'cn-ps-seq-pills' });
    const prevBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: t('← Bước trước', '← Prev'),
        onclick: () => goStep(activeStep - 1),
    });
    const playBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: '▶ Play',
        onclick: () => {
            playing = !playing;
            playBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
            clearInterval(playTimer);
            if (playing && steps.length) {
                playTimer = setInterval(() => {
                    if (!seqContainer.isConnected) {
                        clearInterval(playTimer);
                        return;
                    }
                    goStep((activeStep + 1) % steps.length);
                }, 1100);
            }
        },
    });
    const nextBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: t('Bước sau →', 'Next →'),
        onclick: () => goStep(activeStep + 1),
    });

    function goStep(idx) {
        if (!steps.length) return;
        activeStep = Math.max(0, Math.min(steps.length - 1, idx));
        renderSequence();
        renderUml();
    }

    function renderSequence() {
        if (!steps.length) {
            seqContainer.hidden = true;
            return;
        }
        seqContainer.hidden = false;
        prevBtn.disabled = activeStep <= 0;
        nextBtn.disabled = activeStep >= steps.length - 1;
        const st = steps[activeStep];
        stepPills.replaceChildren(
            ...steps.map((s, idx) =>
                el('button', {
                    type: 'button',
                    class: `cn-ps-seq-step${idx === activeStep ? ' active' : ''}`,
                    'data-seq-step': String(idx + 1),
                    onclick: () => goStep(idx),
                }, [
                    el('span', { class: 'cn-ps-seq-num', text: `${s.step ?? idx + 1}` }),
                    el('span', { class: 'cn-ps-seq-flow', text: `${s.from} → ${s.to}` }),
                    el('code', { text: s.message }),
                ]),
            ),
        );
        stepReadout.textContent = t(
            `Bước ${activeStep + 1}/${steps.length}: ${st.from} gọi "${st.message}" tới ${st.to}.`,
            `Step ${activeStep + 1}/${steps.length}: ${st.from} invokes "${st.message}" on ${st.to}.`,
        );
    }

    seqContainer.append(
        el('div', { class: 'cn-ps-seq-head' }, [
            el('h4', { text: t('Chuỗi gọi tương tác (Call-Flow Sequence)', 'Call-Flow Sequence Stepper') }),
            el('div', { class: 'cn-ps-seq-controls' }, [prevBtn, playBtn, nextBtn]),
        ]),
        stepPills,
        stepReadout,
    );

    renderSequence();
    renderUml();

    return el('div', { class: 'cn-ps-explorer' }, [
        cardsRow,
        el('div', { class: 'cn-ps-uml-section' }, [
            el('h4', { text: t('Sơ đồ cộng tác UML', 'UML Collaborator Diagram') }),
            umlBox,
            umlDetail,
        ]),
        seqContainer,
    ]);
}

export function renderPatternVerdict(container, record, _problem, getLocale, extraNodes = []) {
    const t = (vi, en) => (getLocale() === 'en' ? en : vi);
    const dp = record.designPatternPreview;
    if (!dp) return false;

    const nodes = [];
    const reasonText = REASON_HINTS[record.reasonCode];
    if (reasonText) {
        nodes.push(el('p', { class: 'cn-ps-reason-hint', text: getLocale() === 'en' ? reasonText.en : reasonText.vi }));
    }

    const checks = Array.isArray(dp.structuralChecks) ? dp.structuralChecks : [];
    if (checks.length > 0) {
        nodes.push(
            el('div', { class: 'cn-ps-verdict-section' }, [
                el('h4', { text: t('Kiểm tra cấu trúc AST (Structural Checks)', 'Structural AST Checks') }),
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
    if (Number.isFinite(metrics.interfaceCount)) metricBadges.push(`Interfaces: ${metrics.interfaceCount}`);
    if (Number.isFinite(metrics.cyclomaticComplexity)) metricBadges.push(`Complexity: ${metrics.cyclomaticComplexity}`);
    if (Number.isFinite(metrics.couplingScore)) metricBadges.push(`Coupling: ${metrics.couplingScore}`);
    if (Number.isFinite(metrics.branchCount)) metricBadges.push(`Branches: ${metrics.branchCount}`);
    if (dp.behavioralSummary?.extensionPointsVerified !== undefined) {
        metricBadges.push(`OCP Verified: ${dp.behavioralSummary.extensionPointsVerified ? 'Yes' : 'No'}`);
    }
    if (metricBadges.length) {
        nodes.push(
            el('div', { class: 'cn-tags' }, metricBadges.map((b) => el('span', { class: 'cn-tag', text: b }))),
        );
    }

    container.append(...nodes, ...extraNodes.filter(Boolean));
    return true;
}
