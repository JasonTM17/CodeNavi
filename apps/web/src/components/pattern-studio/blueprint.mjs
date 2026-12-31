import { el, svgEl, selfCleaningInterval } from '../../core/ui/dom.mjs';
// Shared translator from core/i18n/i18n.mjs (same contract as the former single-file module).
import { t, getLocale } from '../../core/i18n/i18n.mjs';
import { gameTopicLabel } from '../../core/i18n/strings/game.mjs';

const reducedMotion = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

const clamp = (min, max, v) => Math.max(min, Math.min(max, v));
const pickText = (value, locale) => {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object') return '';
    return String(value[locale === 'en' ? 'en' : 'vi'] ?? value.vi ?? value.en ?? '');
};
// BUG-UI-08: the glyph lives in a decorative marker span so the browser's own
// disc is the only bullet (no `• •` / `• +` / `• -` doubling), and the <li> text
// node stays unprefixed for both first render and locale refresh.
const markerContent = (glyph, text) => [
    el('span', { class: 'cn-ps-marker', 'aria-hidden': 'true', text: glyph }),
    text,
];
const markerItem = (glyph, text) => el('li', {}, markerContent(glyph, text));

export function createPatternBlueprint(problem, getLocaleFn) {
    const dp = problem.designPattern || {};
    const localeOf = () => (typeof getLocaleFn === 'function' ? getLocaleFn() : getLocale());
    const familyText = () => {
        const family = dp.patternFamily || '';
        return family ? gameTopicLabel(family, localeOf()) : '';
    };

    const umlNodes = Array.isArray(dp.umlGraph?.nodes) ? dp.umlGraph.nodes : [];
    const umlEdges = Array.isArray(dp.umlGraph?.edges) ? dp.umlGraph.edges : [];
    const steps = Array.isArray(dp.sequenceSteps) ? dp.sequenceSteps : [];

    let activeStep = 0;
    let playing = false;
    let disposed = false;
    let stopPlay = null;
    let selectedUmlId = umlNodes[0]?.id || null;
    // UML view transform {x, y, scale} applied to the world <g> (wheel zoom + drag pan).
    const umlView = { x: 0, y: 0, scale: 1 };
    let edgePulse = null;

    const anti = dp.antiPattern || {};
    const tradeoffs = dp.tradeoffs || {};
    const smellBadge = el('span', { class: 'cn-ps-card-badge smell', text: t('Mùi Anti-Pattern', 'Anti-Pattern Smell') });
    const smellTitle = el('h3', { text: pickText(anti.name, localeOf()) || t('Rẽ nhánh nguyên khối', 'Monolithic Branching') });
    const cleanBadge = el('span', {
        class: 'cn-ps-card-badge clean',
        text: `${pickText(dp.patternName, localeOf()) || t('Mẫu thiết kế', 'Pattern')} · ${familyText()}`,
    });
    const smellSmell = el('p', { text: pickText(anti.smell, localeOf()) });
    const symptomSource = Array.isArray(anti.symptoms) ? anti.symptoms : [];
    const symptomList = symptomSource.length
        ? el('ul', { class: 'cn-ps-list symptoms' }, symptomSource.map((s) => markerItem('•', pickText(s, localeOf()))))
        : null;
    const tradeoffTitle = el('h3', { text: t('Khi nào áp dụng & Đánh đổi', 'When to Use & Trade-offs') });
    const whenToUse = el('p', { text: pickText(tradeoffs.whenToUse, localeOf()) });
    if (!pickText(tradeoffs.whenToUse, localeOf())) whenToUse.hidden = true;
    const prosList = Array.isArray(tradeoffs.pros) && tradeoffs.pros.length
        ? el('ul', { class: 'cn-ps-list pros' }, tradeoffs.pros.map((p) => markerItem('+', pickText(p, localeOf()))))
        : null;
    const consList = Array.isArray(tradeoffs.cons) && tradeoffs.cons.length
        ? el('ul', { class: 'cn-ps-list cons' }, tradeoffs.cons.map((c) => markerItem('−', pickText(c, localeOf()))))
        : null;
    const cardsRow = el('div', { class: 'cn-ps-cards' }, [
        el('div', { class: 'cn-ps-card smell' }, [
            smellBadge,
            smellTitle,
            smellSmell,
            symptomList,
        ]),
        el('div', { class: 'cn-ps-card clean' }, [
            cleanBadge,
            tradeoffTitle,
            whenToUse,
            prosList,
            consList,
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
            if (disposed || !umlBox.isConnected) return;
            const svg = umlBox.querySelector('svg.cn-ps-uml-svg');
            if (!svg) return;
            ev.preventDefault();
            const p = umlEventPoint(svg, ev);
            umlZoomAt(p.x, p.y, umlView.scale * Math.exp(-ev.deltaY * 0.0022));
        },
        { passive: false },
    );

    // Drag empty UML space to pan.
    let activeDragCleanup = null;
    umlBox.addEventListener('pointerdown', (ev) => {
        if (disposed || !umlBox.isConnected) return;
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
            if (disposed || !umlBox.isConnected) { onUp(); return; }
            umlView.x = origX + (moveEv.clientX - startX) * toVbX;
            umlView.y = origY + (moveEv.clientY - startY) * toVbY;
            applyUmlView();
        };
        const onUp = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            if (activeDragCleanup === onUp) activeDragCleanup = null;
        };
        activeDragCleanup?.();
        activeDragCleanup = onUp;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    });

    // Re-fit the viewBox to the real container width once the box is laid out
    // (first render happens before attachment, when clientWidth is 0).
    let resizeObserver = null;
    let lastUmlWidth = -1;
    let lastUmlHeight = -1;
    let umlResizeRaf = 0;
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
            if (!umlBox.isConnected) {
                resizeObserver?.disconnect();
                resizeObserver = null;
                return;
            }
            const w = umlBox.clientWidth;
            const h = umlBox.clientHeight;
            if (w === lastUmlWidth && h === lastUmlHeight) return;
            lastUmlWidth = w;
            lastUmlHeight = h;
            if (umlResizeRaf) return;
            umlResizeRaf = requestAnimationFrame(() => {
                umlResizeRaf = 0;
                if (umlBox.isConnected) renderUml();
            });
        });
        resizeObserver.observe(umlBox);
    }

    function renderUml() {
        if (edgePulse) {
            try { edgePulse.cancel(); } catch {}
            edgePulse = null;
        }
        const focusedNodeId =
            typeof document !== 'undefined' &&
            document.activeElement &&
            typeof umlBox.contains === 'function' &&
            umlBox.contains(document.activeElement)
                ? document.activeElement.closest?.('.cn-ps-uml-node')?.getAttribute('data-uml-node') || null
                : null;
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

        const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'cn-ps-uml-svg', role: 'group', 'aria-label': t('Sơ đồ lớp UML', 'UML Collaborator Diagram') });
        const defs = svgEl('defs');
        const solidArrow = svgEl('marker', { id: 'cn-uml-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' });
        solidArrow.append(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'currentColor' }));
        const hollowArrow = svgEl('marker', { id: 'cn-uml-impl', viewBox: '0 0 12 12', refX: '11', refY: '6', markerWidth: '8', markerHeight: '8', orient: 'auto-start-reverse' });
        hollowArrow.append(svgEl('path', { d: 'M 1 1 L 11 6 L 1 11 z', fill: 'var(--panel)', stroke: 'currentColor', 'stroke-width': '1.5' }));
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
            const labelText = edge.kind || 'uses';
            const lx = (x1 + x2) / 2;
            const ly = (y1 + y2) / 2;
            const lw = Math.max(28, labelText.length * 5.8 + 10);
            worldG.append(
                svgEl('rect', {
                    x: (lx - lw / 2).toFixed(1),
                    y: (ly - 8).toFixed(1),
                    width: lw.toFixed(1),
                    height: '14',
                    rx: '4',
                    class: 'cn-ps-uml-edge-label-bg',
                }),
            );
            const lbl = svgEl('text', {
                x: lx.toFixed(1),
                y: (ly + 2).toFixed(1),
                'text-anchor': 'middle',
                class: 'cn-ps-uml-edge-label',
            });
            lbl.textContent = labelText;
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
                if (disposed || !umlBox.isConnected) return;
                selectedUmlId = node.id;
                renderUml();
            });
            g.addEventListener('keydown', (ev) => {
                if (disposed || !umlBox.isConnected) return;
                if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    selectedUmlId = node.id;
                    renderUml();
                }
            });
            worldG.append(g);
        }

        umlBox.replaceChildren(svg);
        applyUmlView();
        if (focusedNodeId && umlBox.isConnected !== false) {
            const nextFocus = Array.from(umlBox.querySelectorAll('.cn-ps-uml-node')).find(
                (node) => node.getAttribute('data-uml-node') === focusedNodeId,
            );
            if (nextFocus && typeof nextFocus.focus === 'function') {
                try {
                    nextFocus.focus({ preventScroll: true });
                } catch {
                    nextFocus.focus();
                }
            }
        }
        const selNode = umlNodes.find((n) => n.id === selectedUmlId);
        if (selNode) {
            const rels = umlEdges
                .filter((e) => e.from === selNode.id || e.to === selNode.id)
                .map((e) => `${e.from} —[${e.kind}]→ ${e.to}`);
            umlDetail.textContent = `${selNode.label || selNode.id} (${selNode.stereotype || 'class'}): ${rels.length ? rels.join(' · ') : t('Nút độc lập', 'Standalone participant')}`;
        }
    }

    const seqContainer = el('div', { class: 'cn-ps-seq' });
    const seqHeading = el('h3', { text: t('Chuỗi gọi tương tác (Call-Flow Sequence)', 'Call-Flow Sequence Stepper') });
    const umlHeading = el('h3', { text: t('Sơ đồ cộng tác UML', 'UML Collaborator Diagram') });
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
            seqHeading,
            el('div', { class: 'cn-ps-seq-controls' }, [prevBtn, playBtn, nextBtn]),
        ]),
        stepPills,
        stepReadout,
    );

    function syncStaticLabels() {
        smellBadge.textContent = t('Mùi Anti-Pattern', 'Anti-Pattern Smell');
        smellTitle.textContent = pickText(anti.name, localeOf()) || t('Rẽ nhánh nguyên khối', 'Monolithic Branching');
        smellSmell.textContent = pickText(anti.smell, localeOf());
        if (symptomList) {
            [...symptomList.children].forEach((node, index) => {
                node.replaceChildren(...markerContent('•', pickText(symptomSource[index], localeOf())));
            });
        }
        cleanBadge.textContent = `${pickText(dp.patternName, localeOf()) || t('Mẫu thiết kế', 'Pattern')} · ${familyText()}`;
        tradeoffTitle.textContent = t('Khi nào áp dụng & Đánh đổi', 'When to Use & Trade-offs');
        const whenText = pickText(tradeoffs.whenToUse, localeOf());
        whenToUse.textContent = whenText;
        whenToUse.hidden = !whenText;
        if (prosList) {
            const nextPros = Array.isArray(tradeoffs.pros) ? tradeoffs.pros : [];
            if (prosList.children.length === nextPros.length) {
                [...prosList.children].forEach((node, index) => {
                    node.replaceChildren(...markerContent('+', pickText(nextPros[index], localeOf())));
                });
            }
        }
        if (consList) {
            const nextCons = Array.isArray(tradeoffs.cons) ? tradeoffs.cons : [];
            if (consList.children.length === nextCons.length) {
                [...consList.children].forEach((node, index) => {
                    node.replaceChildren(...markerContent('−', pickText(nextCons[index], localeOf())));
                });
            }
        }
        umlHeading.textContent = t('Sơ đồ cộng tác UML', 'UML Collaborator Diagram');
        seqHeading.textContent = t('Chuỗi gọi tương tác (Call-Flow Sequence)', 'Call-Flow Sequence Stepper');
        prevBtn.textContent = t('← Bước trước', '← Prev');
        nextBtn.textContent = t('Bước sau →', 'Next →');
        playBtn.textContent = playing ? t('⏸ Tạm dừng', '⏸ Pause') : t('▶ Phát', '▶ Play');
    }

    renderSequence();
    renderUml();

    const explorer = el('div', { class: 'cn-ps-explorer' }, [
        el('div', { class: 'cn-ps-uml-section' }, [
            umlHeading,
            umlBox,
            umlDetail,
        ]),
        seqContainer,
        cardsRow,
    ]);
    // Preserve the element return shape used by workspace-view while exposing
    // explicit cleanup for callers that dispose tab content.
    explorer.dispose = () => {
        disposed = true;
        activeDragCleanup?.();
        activeDragCleanup = null;
        if (umlResizeRaf) {
            cancelAnimationFrame(umlResizeRaf);
            umlResizeRaf = 0;
        }
        resizeObserver?.disconnect();
        resizeObserver = null;
        stopPlay?.();
        stopPlay = null;
        playing = false;
        if (edgePulse) {
            try { edgePulse.cancel(); } catch {}
            edgePulse = null;
        }
    };
    explorer.refresh = () => {
        syncStaticLabels();
        renderSequence();
        renderUml();
    };
    return explorer;
}
