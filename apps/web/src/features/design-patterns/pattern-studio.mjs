import { el, svgEl, selfCleaningInterval } from '../../core/dom.mjs';
// D9: use the shared translator from core/i18n.mjs instead of a local shim.
import { t } from '../../core/i18n.mjs';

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

const reducedMotion = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

const clamp = (min, max, v) => Math.max(min, Math.min(max, v));

export function createPatternBlueprint(problem, _getLocale) {
    const dp = problem.designPattern || {};

    const umlNodes = Array.isArray(dp.umlGraph?.nodes) ? dp.umlGraph.nodes : [];
    const umlEdges = Array.isArray(dp.umlGraph?.edges) ? dp.umlGraph.edges : [];
    const steps = Array.isArray(dp.sequenceSteps) ? dp.sequenceSteps : [];

    let activeStep = 0;
    let playing = false;
    let stopPlay = null;
    let selectedUmlId = umlNodes[0]?.id || null;
    // UML view transform {x, y, scale} applied to the world <g> (wheel zoom + drag pan).
    const umlView = { x: 0, y: 0, scale: 1 };
    let edgePulse = null;

    const anti = dp.antiPattern || {};
    const tradeoffs = dp.tradeoffs || {};
    const cardsRow = el('div', { class: 'cn-ps-cards' }, [
        el('div', { class: 'cn-ps-card smell' }, [
            el('span', { class: 'cn-ps-card-badge smell', text: t('Mùi Anti-Pattern', 'Anti-Pattern Smell') }),
            el('h4', { text: anti.name || t('Rẽ nhánh nguyên khối', 'Monolithic Branching') }),
            el('p', { text: anti.smell || '' }),
        ]),
        el('div', { class: 'cn-ps-card clean' }, [
            el('span', { class: 'cn-ps-card-badge clean', text: `${dp.patternName || t('Mẫu thiết kế', 'Pattern')} · ${dp.patternFamily || ''}` }),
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

    function applyUmlView() {
        const worldG = umlBox.querySelector('.cn-ps-uml-world');
        if (worldG) {
            worldG.setAttribute('transform', `translate(${umlView.x.toFixed(2)}, ${umlView.y.toFixed(2)}) scale(${umlView.scale})`);
        }
    }

    function umlEventPoint(svg, ev) {
        const rect = svg.getBoundingClientRect();
        const pt = svg.createSVGPoint();
        pt.x = ev.clientX - rect.left;
        pt.y = ev.clientY - rect.top;
        const ctm = svg.getScreenCTM();
        if (!ctm) return { x: 0, y: 0 };
        const loc = pt.matrixTransform(ctm.inverse());
        return { x: loc.x, y: loc.y };
    }

    function umlZoomAt(vx, vy, nextScale) {
        const s2 = clamp(0.4, 3, nextScale);
        if (s2 === umlView.scale) return;
        const k = s2 / umlView.scale;
        umlView.x = vx - (vx - umlView.x) * k;
        umlView.y = vy - (vy - umlView.y) * k;
        umlView.scale = s2;
        applyUmlView();
    }

    // Idea 18: wheel zoom at cursor over the UML diagram.
    umlBox.addEventListener(
        'wheel',
        (ev) => {
            const svg = umlBox.querySelector('svg.cn-ps-uml-svg');
            if (!svg) return;
            ev.preventDefault();
            const p = umlEventPoint(svg, ev);
            umlZoomAt(p.x, p.y, umlView.scale * Math.exp(-ev.deltaY * 0.0022));
        },
        { passive: false },
    );

    // Drag empty UML space to pan.
    umlBox.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (ev.target.closest('.cn-ps-uml-node')) return;
        const svg = umlBox.querySelector('svg.cn-ps-uml-svg');
        if (!svg) return;
        const vb = svg.viewBox.baseVal;
        const rect = svg.getBoundingClientRect();
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origX = umlView.x;
        const origY = umlView.y;
        const toVbX = vb.width / Math.max(1, rect.width);
        const toVbY = vb.height / Math.max(1, rect.height);
        const onMove = (moveEv) => {
            umlView.x = origX + (moveEv.clientX - startX) * toVbX;
            umlView.y = origY + (moveEv.clientY - startY) * toVbY;
            applyUmlView();
        };
        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    });

    // Re-fit the viewBox to the real container width once the box is laid out
    // (first render happens before attachment, when clientWidth is 0).
    if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
            if (umlBox.isConnected) renderUml();
        });
        ro.observe(umlBox);
    }

    function renderUml() {
        if (edgePulse) {
            try { edgePulse.cancel(); } catch {}
            edgePulse = null;
        }
        const boxW = 144;
        const boxH = 52;
        const gapX = 16;
        const topNodes = umlNodes.filter((n) => n.stereotype === 'interface' || n.stereotype === 'abstract');
        const bottomNodes = umlNodes.filter((n) => n.stereotype !== 'interface' && n.stereotype !== 'abstract');
        const rows = [topNodes, bottomNodes].filter((r) => r.length > 0);
        const maxCols = Math.max(1, ...rows.map((r) => r.length));
        const needed = maxCols * boxW + Math.max(0, maxCols - 1) * gapX + 28;
        // Fit the container: no fixed 560px min-width (overflow risk at 390px) — the SVG
        // scales its viewBox to the box width, and wheel zoom/pan explores beyond it.
        const avail = umlBox.clientWidth > 0 ? umlBox.clientWidth : 0;
        const w = Math.max(280, needed, avail);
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

        const worldG = svgEl('g', { class: 'cn-ps-uml-world' });
        svg.append(worldG);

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
            const isStepEdge = Boolean(activeFrom && activeTo && ((edge.from === activeFrom && edge.to === activeTo) || (edge.from === activeTo && edge.to === activeFrom)));
            const isInherit = edge.kind === 'implements' || edge.kind === 'extends';
            const line = svgEl('line', {
                x1, y1, x2, y2,
                class: `cn-ps-uml-edge${isHighlighted ? ' active' : ''}`,
                'stroke-dasharray': edge.kind === 'implements' || edge.kind === 'uses' ? '5,4' : '',
                'marker-end': isInherit ? 'url(#cn-uml-impl)' : 'url(#cn-uml-arrow)',
            });
            worldG.append(line);
            // Pulse the active call-flow edge (skipped under prefers-reduced-motion).
            if (isStepEdge && isHighlighted && !reducedMotion() && typeof line.animate === 'function') {
                try {
                    edgePulse = line.animate(
                        [{ strokeWidth: '2.3px' }, { strokeWidth: '5.5px' }, { strokeWidth: '2.3px' }],
                        { duration: 1100, iterations: Infinity },
                    );
                } catch {}
            }
            const lbl = svgEl('text', {
                x: ((x1 + x2) / 2 + 4).toFixed(1),
                y: ((y1 + y2) / 2 - 2).toFixed(1),
                class: 'cn-ps-uml-edge-label',
            });
            lbl.textContent = edge.kind || 'uses';
            worldG.append(lbl);
        }

        for (const node of umlNodes) {
            const p = pos.get(node.id);
            if (!p) continue;
            const stereo = node.stereotype || 'concrete';
            const isStepActive = node.id === activeFrom || node.id === activeTo;
            const isSel = node.id === selectedUmlId;
            // A17: UML <g> nodes are keyboard-activatable.
            const g = svgEl('g', {
                class: `cn-ps-uml-node ${stereo}${isSel ? ' selected' : ''}${isStepActive ? ' step-active' : ''}`,
                transform: `translate(${p.x}, ${p.y})`,
                'data-uml-node': node.id,
                tabindex: '0',
                role: 'button',
                'aria-label': `${node.label || node.id} (${stereo})`,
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
            g.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    selectedUmlId = node.id;
                    renderUml();
                }
            });
            worldG.append(g);
        }

        applyUmlView();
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
    const stepReadout = el('div', { class: 'cn-ps-seq-readout', 'aria-live': 'polite' });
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
        text: t('▶ Phát', '▶ Play'),
        'aria-pressed': 'false',
        onclick: () => {
            playing = !playing;
            playBtn.textContent = playing ? t('⏸ Tạm dừng', '⏸ Pause') : t('▶ Phát', '▶ Play');
            playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
            stopPlay?.();
            stopPlay = null;
            if (playing && steps.length) {
                // L1: self-cleaning interval — stops once the studio leaves the DOM.
                stopPlay = selfCleaningInterval(() => {
                    goStep((activeStep + 1) % steps.length);
                }, 1100, seqContainer);
            }
        },
    });
    const nextBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: t('Bước sau →', 'Next →'),
        onclick: () => goStep(activeStep + 1),
    });

    // Arrow-key stepper: Left/Right (plus Home/End) step the sequence while any
    // stepper control (prev/next/play buttons or step pills) is focused.
    seqContainer.addEventListener('keydown', (ev) => {
        if (!ev.target.closest('button')) return;
        if (ev.key === 'ArrowRight') {
            ev.preventDefault();
            goStep(activeStep + 1);
        } else if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            goStep(activeStep - 1);
        } else if (ev.key === 'Home') {
            ev.preventDefault();
            goStep(0);
        } else if (ev.key === 'End') {
            ev.preventDefault();
            goStep(steps.length - 1);
        }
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
                    'aria-label': t(
                        `Bước ${s.step ?? idx + 1}: ${s.from} → ${s.to}${s.message ? `, ${s.message}` : ''}`,
                        `Step ${s.step ?? idx + 1}: ${s.from} → ${s.to}${s.message ? `, ${s.message}` : ''}`,
                    ),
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
