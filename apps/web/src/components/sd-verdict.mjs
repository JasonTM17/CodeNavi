/**
 * Phase 06 split: SysDesign simulation results (verdict banners, KPIs,
 * timeline player + sparklines, wave table). Rendering only — all topology
 * state lives in apps/web/src/components/system-design/workbench.mjs and is passed in through the ctx object.
 */
import { el, svgEl, showTable, selfCleaningInterval } from '../core/dom.mjs';
import { starGlyphs } from '../core/state.mjs';
import { computeTopologyCost } from '../domain/sysdesign/topology.mjs';
import { diagnoseSysDesignReason } from '../domain/sysdesign/diagnoses.mjs';

export function createSysDesignResults(ctx) {
    // ctx: { t, getLocale, getTopology, setPreview, refresh, updateBudget, selectNode, sla }
    const { t, getLocale, getTopology, setPreview, refresh, updateBudget, selectNode, sla } = ctx;

    let stopPlayer = null;

    function kpiItem(label, value) {
        return el('div', { class: 'cn-sd-kpi' }, [
            el('span', { text: label }),
            el('strong', { text: value }),
        ]);
    }

    function renderSimulationResult(container, record) {
        stopPlayer?.();
        stopPlayer = null;

        const preview = record.systemDesignPreview;
        setPreview(preview || null, record.verdict || null);
        refresh();
        updateBudget(preview?.monthlyCostUsd);

        if (!preview) {
            container.replaceChildren(
                el('div', { class: 'cn-result-title' }, [
                    el('span', { class: `cn-verdict ${record.verdict || ''}`, text: record.verdict || record.lifecycle }),
                    el('span', { class: 'cn-result-meta', text: record.reasonCode || '' }),
                ]),
            );
            return;
        }

        const topology = getTopology();
        const nodes = [];
        const isSurvived = record.verdict === 'AC' || preview.sloMet === true;
        if (record.lifecycle === 'finished') {
            if (isSurvived) {
                const stars = preview.stars ?? record.stars ?? 1;
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner survived' }, [
                        el('div', { class: 'cn-sd-stamp survived', text: `SURVIVED · ${starGlyphs(stars)}` }),
                        el('div', {}, [
                            el('strong', {
                                text: stars === 3
                                    ? t('Đạt chuẩn Gold Budget!', 'Gold Budget Achieved!')
                                    : stars === 2
                                      ? t('Đạt chuẩn Silver Budget!', 'Silver Budget Achieved!')
                                      : t('Vượt qua mọi đợt tải!', 'All Traffic Waves Survived!'),
                            }),
                            el('p', {
                                class: 'cn-result-meta',
                                text: `$${preview.monthlyCostUsd ?? computeTopologyCost(topology)}/mo · ${
                                    record.purpose === 'run'
                                        ? t('Chạy (đợt công khai)', 'Run (public wave)')
                                        : t('Nộp (toàn bộ)', 'Submit (full suite)')
                                }`,
                            }),
                        ]),
                    ]),
                );
            } else {
                const reason = record.reasonCode || preview.waves?.find((w) => !w.passed)?.reasonCode || 'SLA_LATENCY_EXCEEDED';
                // The numbers come from the engine's per-node load, not from decoration: a player
                // has to see "received 600 req/s against a 500 req/s ceiling" to know what to fix.
                const load = Array.isArray(preview.nodeLoad) ? preview.nodeLoad : [];
                const failing = load.find((node) => node.overloaded) || load.find((node) => node.nodeId === preview.bottleneckNodeId);
                const numeric = failing
                    ? t(
                          `${failing.nodeId}: nhận ${failing.peakRps} req/s, chịu được ${failing.capacityRps} req/s · rơi ${failing.droppedRpsTotal} req/s`,
                          `${failing.nodeId}: received ${failing.peakRps} req/s, capacity ${failing.capacityRps} req/s · dropped ${failing.droppedRpsTotal} req/s`,
                      )
                    : '';
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner crashed' }, [
                        el('div', { class: 'cn-sd-stamp crashed', text: 'CRASHED' }),
                        el('div', {}, [
                            el('strong', { text: reason }),
                            numeric ? el('p', { class: 'cn-sd-crash-numbers', 'data-testid': 'crash-reason', text: numeric }) : null,
                            el('p', { text: diagnoseSysDesignReason(reason, getLocale()) }),
                            preview.bottleneckNodeId
                                ? el('button', {
                                      type: 'button',
                                      class: 'cn-button small danger',
                                      text: `${t('Nút sập đầu tiên:', 'First-Failing Node:')} ${preview.bottleneckNodeId}`,
                                      onclick: () => selectNode(preview.bottleneckNodeId),
                                  })
                                : null,
                        ]),
                    ]),
                );
            }
        }

        const summary = preview.summary || {};
        nodes.push(
            el('div', { class: 'cn-sd-kpis' }, [
                kpiItem('p95', `${summary.p95LatencyMs ?? 0} ms`),
                kpiItem('p99', `${summary.p99LatencyMs ?? 0} ms`),
                kpiItem(t('Khả dụng', 'Avail'), `${((summary.availability ?? 1) * 100).toFixed(2)}%`),
                kpiItem(t('Thông lượng', 'Throughput'), `${Math.round(summary.throughputRps ?? 0)} RPS`),
                kpiItem(t('Trúng cache', 'Cache Hit'), `${Math.round((summary.cacheHitRate ?? 0) * 100)}%`),
                kpiItem(t('Chi phí', 'Cost'), `$${preview.monthlyCostUsd ?? computeTopologyCost(topology)}/mo`),
            ]),
        );

        const ticks = Array.isArray(preview.timeline) ? preview.timeline : [];
        if (ticks.length > 0) {
            let curIdx = ticks.length - 1;
            let playing = false;

            const tickReadout = el('div', { class: 'cn-sd-tick-readout' });
            const slider = el('input', {
                type: 'range',
                min: '0',
                max: String(ticks.length - 1),
                value: String(curIdx),
                class: 'cn-sd-scrubber',
                'aria-label': t('Thanh tua thời gian mô phỏng', 'Simulation timeline scrubber'),
            });
            const playBtn = el('button', {
                type: 'button',
                class: 'cn-button small',
                text: t('▶ Phát', '▶ Play'),
                'aria-pressed': 'false',
            });

            const sparkWrap = el('div', { class: 'cn-sd-sparklines' });
            // D-viz colors come from tokens.css CSS vars (resolved by the browser, theme-aware).
            const chartConfigs = [
                {
                    title: t('Lưu lượng (RPS)', 'Throughput (RPS)'),
                    colorVar: '--info',
                    val: (tk) => tk.deliveredRps ?? tk.rps ?? 0,
                    max: Math.max(10, ...ticks.map((tk) => Math.max(tk.rps ?? 0, tk.deliveredRps ?? 0))),
                    unit: 'RPS',
                },
                {
                    title: t('Độ trễ p95 (ms)', 'p95 Latency (ms)'),
                    colorVar: '--warn-viz',
                    val: (tk) => tk.p95LatencyMs ?? 0,
                    max: Math.max(sla.maxP95Ms || 100, ...ticks.map((tk) => tk.p95LatencyMs ?? 0)),
                    threshold: sla.maxP95Ms,
                    unit: 'ms',
                },
                {
                    title: t('Khả dụng (%)', 'Availability (%)'),
                    colorVar: '--ok-viz',
                    val: (tk) => (1 - (tk.errorRate ?? 0)) * 100,
                    max: 100,
                    threshold: sla.minAvail * 100,
                    unit: '%',
                },
            ];

            const cursors = [];
            for (const cfg of chartConfigs) {
                const w = 220;
                const h = 62;
                const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'cn-sd-spark' });
                const pts = ticks.map((tk, i) => {
                    const x = ticks.length === 1 ? w / 2 : (i / (ticks.length - 1)) * (w - 8) + 4;
                    const norm = Math.max(0, Math.min(1, cfg.val(tk) / Math.max(1, cfg.max)));
                    const y = h - 6 - norm * (h - 14);
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                });
                if (Number.isFinite(cfg.threshold)) {
                    const ty = h - 6 - Math.max(0, Math.min(1, cfg.threshold / Math.max(1, cfg.max))) * (h - 14);
                    const thr = svgEl('line', {
                        x1: 0,
                        y1: ty.toFixed(1),
                        x2: w,
                        y2: ty.toFixed(1),
                        'stroke-dasharray': '3,3',
                        'stroke-width': '1',
                    });
                    thr.style.stroke = 'var(--danger-viz)';
                    svg.append(thr);
                }
                const poly = svgEl('polyline', {
                    fill: 'none',
                    'stroke-width': '2',
                    points: pts.join(' '),
                });
                poly.style.stroke = `var(${cfg.colorVar})`;
                svg.append(poly);
                const cursor = svgEl('line', { x1: 0, y1: 0, x2: 0, y2: h, stroke: 'currentColor', 'stroke-width': '1.5', opacity: '0.6' });
                svg.append(cursor);
                cursors.push(cursor);
                const latest = ticks[curIdx];
                const valText = el('small', { text: `${cfg.val(latest).toFixed(1)} ${cfg.unit}` });
                sparkWrap.append(
                    el('div', { class: 'cn-sd-spark-card' }, [
                        el('div', { class: 'cn-sd-spark-head' }, [el('span', { text: cfg.title }), valText]),
                        svg,
                    ]),
                );
                cfg.valText = valText;
            }

            const syncTick = (idx) => {
                curIdx = Math.max(0, Math.min(ticks.length - 1, idx));
                slider.value = String(curIdx);
                const tk = ticks[curIdx];
                const x = ticks.length === 1 ? 110 : (curIdx / (ticks.length - 1)) * 212 + 4;
                cursors.forEach((c) => {
                    c.setAttribute('x1', x.toFixed(1));
                    c.setAttribute('x2', x.toFixed(1));
                });
                chartConfigs.forEach((cfg) => {
                    cfg.valText.textContent = `${cfg.val(tk).toFixed(1)} ${cfg.unit}`;
                });
                tickReadout.textContent = `${t('Tick', 'Tick')} ${tk.tick} (${tk.waveId || t('đợt', 'wave')}) · RPS ${Math.round(tk.deliveredRps ?? 0)}/${Math.round(tk.rps ?? 0)} · p95 ${tk.p95LatencyMs ?? 0}ms · ${t('Lỗi', 'Err')} ${((tk.errorRate ?? 0) * 100).toFixed(1)}%${tk.circuitOpen ? ` · ${t('MẠCH NGẮT', 'CIRCUIT OPEN')}` : ''}`;
            };

            slider.addEventListener('input', () => syncTick(Number(slider.value)));
            playBtn.addEventListener('click', () => {
                playing = !playing;
                playBtn.textContent = playing ? t('⏸ Tạm dừng', '⏸ Pause') : t('▶ Phát', '▶ Play');
                playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
                stopPlayer?.();
                stopPlayer = null;
                if (playing) {
                    if (curIdx >= ticks.length - 1) curIdx = -1;
                    // L1: self-cleaning interval — stops itself once the result box leaves the DOM.
                    stopPlayer = selfCleaningInterval(() => {
                        if (curIdx >= ticks.length - 1) {
                            playing = false;
                            playBtn.textContent = t('▶ Phát', '▶ Play');
                            playBtn.setAttribute('aria-pressed', 'false');
                            stopPlayer?.();
                            stopPlayer = null;
                            return;
                        }
                        syncTick(curIdx + 1);
                    }, 220, container);
                }
            });
            syncTick(curIdx);

            nodes.push(
                el('div', { class: 'cn-sd-player' }, [
                    el('div', { class: 'cn-sd-player-bar' }, [playBtn, slider]),
                    tickReadout,
                    sparkWrap,
                ]),
            );
        }

        const waves = Array.isArray(preview.waves) ? preview.waves : [];
        if (waves.length > 0) {
            // D8: wave table via the shared showTable helper.
            nodes.push(
                el('div', { class: 'cn-sd-waves' }, [
                    el('h4', { text: t('Chi tiết từng đợt tải (Waves)', 'Traffic Wave Breakdown') }),
                    showTable(
                        [t('Đợt tải', 'Wave'), t('Trạng thái', 'Status'), 'p95', t('Khả dụng', 'Avail'), t('Nguyên nhân', 'Reason')],
                        waves.map((w) =>
                            el('tr', {}, [
                                el('td', { text: w.title || w.waveId }),
                                el('td', {}, [
                                    el('span', {
                                        class: `cn-verdict ${w.passed ? 'AC' : 'WA'}`,
                                        text: w.passed ? 'PASS' : 'FAIL',
                                    }),
                                ]),
                                el('td', { text: w.p95LatencyMs !== undefined ? `${w.p95LatencyMs} ms` : '—' }),
                                el('td', { text: w.availability !== undefined ? `${(w.availability * 100).toFixed(2)}%` : '—' }),
                                el('td', { text: w.reasonCode || '—' }),
                            ]),
                        ),
                    ),
                ]),
            );
        }

        container.replaceChildren(...nodes);
    }

    return {
        renderSimulationResult,
        dispose() {
            stopPlayer?.();
            stopPlayer = null;
        },
    };
}
