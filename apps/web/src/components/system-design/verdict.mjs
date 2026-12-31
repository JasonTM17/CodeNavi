/**
 * Phase 06/P10 split: SysDesign simulation results orchestrator (verdict banners, KPIs,
 * timeline player + sparklines, wave table). Summary helpers live in ./sd-verdict-summary.mjs.
 */
import { el, svgEl, showTable, selfCleaningInterval } from '../../core/ui/dom.mjs';
import { starGlyphs } from '../../core/state/state.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { computeTopologyCost } from '../../domain/sysdesign/topology.mjs';
import { diagnoseSysDesignReason, reasonLabel } from '../../domain/sysdesign/diagnoses.mjs';
import { computeStarGap } from '../../domain/sysdesign/preflight.mjs';
import {
    friendlyVerdict,
    formatDelta,
    kpiItem,
    buildRagInsights,
    buildNodeHealthSection,
    buildCrashCoach,
} from './sd-verdict-summary.mjs';

export function createSysDesignResults(ctx) {
    const { t, getLocale, getTopology, setPreview, refresh, updateBudget, selectNode, onAddNode, sla } = ctx;
    const onTickChange = typeof ctx.onTickChange === 'function' ? ctx.onTickChange : () => {};
    const getPublicWaves = typeof ctx.getPublicWaves === 'function' ? ctx.getPublicWaves : () => [];
    const getAllowedComponents = typeof ctx.getAllowedComponents === 'function' ? ctx.getAllowedComponents : () => undefined;

    let stopPlayer = null;
    let previousRun = null;
    let lastMetricsSnapshot = null;
    let lastRecordKey = null;
    let runCount = 0;
    const reducedMotion = () =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
            : false;

    const locale = () => (getLocale() === 'en' ? 'en' : 'vi');

    function renderSimulationResult(container, record, options = {}) {
        stopPlayer?.();
        stopPlayer = null;
        onTickChange(null);

        const preview = record.systemDesignPreview;
        setPreview(preview || null, record.verdict || null);
        refresh();
        updateBudget(preview?.monthlyCostUsd);

        if (!preview) {
            const verdictText = friendlyVerdict(record, t);
            const reasonText = record.reasonCode ? reasonLabel(record.reasonCode, locale()) : '';
            container.replaceChildren(
                el('div', { class: 'cn-result-title', role: 'alert' }, [
                    el('span', { class: `cn-verdict ${record.verdict || ''}`, text: verdictText }),
                    reasonText
                        ? el('span', { class: 'cn-result-meta', text: reasonText, title: record.reasonCode || '' })
                        : null,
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
                const cost = preview.monthlyCostUsd ?? computeTopologyCost(topology);
                const gap = computeStarGap(cost, sla, stars);
                const gapText = gap
                    ? gap.nextTargetStars === 2
                        ? t(
                              `Tiết kiệm thêm $${gap.toSilverUsd}/tháng (≤ $${gap.silverBudgetUsd}) để đạt ★★☆ Bạc · -$${gap.toGoldUsd} cho ★★★ Vàng.`,
                              `Save $${gap.toSilverUsd}/mo (≤ $${gap.silverBudgetUsd}) for ★★☆ Silver · -$${gap.toGoldUsd} for ★★★ Gold.`,
                          )
                        : t(
                              `Tiết kiệm thêm $${gap.toGoldUsd}/tháng (≤ $${gap.goldBudgetUsd}) để đạt ★★★ Vàng!`,
                              `Save $${gap.toGoldUsd}/mo (≤ $${gap.goldBudgetUsd}) for ★★★ Gold!`,
                          )
                    : '';
                const hardCap = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
                const silverCap = Number(sla.silverBudgetUsd ?? Math.round(hardCap * 0.85));
                const goldCap = Number(sla.goldBudgetUsd ?? Math.round(hardCap * 0.65));
                const barMax = Math.max(hardCap * 1.15, cost * 1.05, 1);
                const pctOf = (v) => Math.max(0, Math.min(100, (v / barMax) * 100));
                const pinLeft = pctOf(cost);
                const gWidth = pctOf(goldCap);
                const sWidth = Math.max(0, pctOf(silverCap) - gWidth);
                const hWidth = Math.max(0, pctOf(hardCap) - gWidth - sWidth);
                const oWidth = Math.max(0, 100 - gWidth - sWidth - hWidth);
                const goldZone = el('span', { class: 'cn-sd-star-zone is-gold' });
                goldZone.style.width = `${gWidth.toFixed(1)}%`;
                const silverZone = el('span', { class: 'cn-sd-star-zone is-silver' });
                silverZone.style.width = `${sWidth.toFixed(1)}%`;
                const hardZone = el('span', { class: 'cn-sd-star-zone is-hard' });
                hardZone.style.width = `${hWidth.toFixed(1)}%`;
                const overZone = el('span', { class: 'cn-sd-star-zone is-over' });
                overZone.style.width = `${oWidth.toFixed(1)}%`;
                const starPin = el('span', { class: 'cn-sd-star-pin', text: `${t('Bạn', 'You')} · $${cost}` });
                starPin.style.left = `${pinLeft.toFixed(1)}%`;
                const starBar = el('div', { class: 'cn-sd-star-bar-wrap' }, [
                    el('div', { class: 'cn-sd-star-bar-head' }, [
                        el('span', { text: t('Chi phí / tháng so với mốc sao', 'Cost / month vs star cutoffs') }),
                        el('strong', { text: `$${cost}/${t('tháng', 'mo')}` }),
                    ]),
                    el('div', { class: 'cn-sd-star-bar-track' }, [
                        goldZone,
                        silverZone,
                        hardZone,
                        overZone,
                        starPin,
                    ]),
                    el('div', { class: 'cn-sd-star-bar-ticks' }, [
                        el('span', { class: 'is-gold', text: `$${goldCap} ★★★` }),
                        el('span', { class: 'is-silver', text: `$${silverCap} ★★` }),
                        el('span', { class: 'is-hard', text: `$${hardCap} ★` }),
                    ]),
                ]);
                const nextLevel = options?.nextLevel && options.nextLevel.href ? options.nextLevel : null;
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner survived', role: 'status' }, [
                        el('div', { class: 'cn-sd-stamp survived', text: `SURVIVED · ${starGlyphs(stars)}` }),
                        el('div', { class: 'cn-sd-verdict-copy' }, [
                            el('strong', {
                                text: stars === 3
                                    ? t('Hệ thống trụ vững — Đạt Gold Budget ★★★!', 'System Held — Gold Budget ★★★!')
                                    : stars === 2
                                      ? t('Hệ thống trụ vững — Đạt Silver Budget ★★!', 'System Held — Silver Budget ★★!')
                                      : t('Hệ thống trụ vững qua mọi đợt tải!', 'All Traffic Waves Survived!'),
                            }),
                            el('p', {
                                class: 'cn-result-meta',
                                text: `$${cost}/mo · ${record.purpose === 'run' ? t('Chạy (đợt công khai)', 'Run (public wave)') : t('Nộp (toàn bộ)', 'Submit (full suite)')}`,
                            }),
                            gapText ? el('p', { class: 'cn-sd-star-gap', text: gapText }) : null,
                            starBar,
                        ].filter(Boolean)),
                        nextLevel
                            ? el('a', {
                                  class: 'cn-button primary cn-sd-next-level-btn',
                                  href: nextLevel.href,
                                  text: t(`Màn tiếp theo → #${nextLevel.levelId}`, `Next level → #${nextLevel.levelId}`),
                              })
                            : null,
                    ].filter(Boolean)),
                );
            } else {
                const reason = record.reasonCode || preview.waves?.find((w) => !w.passed)?.reasonCode || 'SLA_LATENCY_EXCEEDED';
                const load = Array.isArray(preview.nodeLoad) ? preview.nodeLoad : [];
                const failing = load.find((node) => node.overloaded) || load.find((node) => node.nodeId === preview.bottleneckNodeId);
                const numeric = failing
                    ? t(
                          `${failing.nodeId}: nhận ${failing.peakRps} req/s, chịu được ${failing.capacityRps} req/s · rơi ${failing.droppedRpsTotal} req/s`,
                          `${failing.nodeId}: received ${failing.peakRps} req/s, capacity ${failing.capacityRps} req/s · dropped ${failing.droppedRpsTotal} req/s`,
                      )
                    : '';
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner crashed', role: 'alert' }, [
                        el('div', { class: 'cn-sd-stamp crashed', text: 'CRASHED' }),
                        el('div', {}, [
                            el('strong', { class: 'cn-sd-crash-title', text: reasonLabel(reason, locale()) }),
                            el('div', {}, [el('span', { class: 'cn-sd-reason-code', text: reason, title: diagnoseSysDesignReason(reason, getLocale()) })]),
                            numeric ? el('p', { class: 'cn-sd-crash-numbers', 'data-testid': 'crash-reason', text: numeric }) : null,
                            el('p', { text: diagnoseSysDesignReason(reason, getLocale()) }),
                            preview.bottleneckNodeId
                                ? el('div', { class: 'cn-sd-crash-actions' }, [
                                      el('button', { type: 'button', class: 'cn-button small danger', text: `${t('Nút sập đầu tiên:', 'First-Failing Node:')} ${preview.bottleneckNodeId}`, onclick: () => selectNode(preview.bottleneckNodeId) }),
                                      el('button', { type: 'button', class: 'cn-button small', 'data-action': 'fix-design', text: t('Sửa thiết kế ↑', 'Fix design ↑'), onclick: () => selectNode(preview.bottleneckNodeId) }),
                                  ])
                                : null,
                        ]),
                    ]),
                );
            }
            const companionMsg = typeof options?.companionText === 'string' ? options.companionText : '';
            const rescueDef = !isSurvived && options?.rescueType && typeof onAddNode === 'function' ? CATALOG_BY_TYPE[options.rescueType] : null;
            if (companionMsg || rescueDef || (!isSurvived && typeof options?.onOpenChill === 'function')) {
                const actRow = [
                    rescueDef ? el('button', {
                        type: 'button',
                        class: 'cn-button small cn-juice-rescue-btn',
                        text: `+ ${t('Thử thêm', 'Try adding')} ${t(rescueDef.viTitle, rescueDef.title)}`,
                        onclick: () => onAddNode(options.rescueType),
                    }) : null,
                    !isSurvived && typeof options?.onOpenChill === 'function' ? el('button', {
                        type: 'button',
                        class: 'cn-button small cn-juice-chill-link',
                        text: t('Thư giãn 60s · Sổ tay 200Lab', '60s Chill · 200Lab Guide'),
                        onclick: () => options.onOpenChill(options.crashStreak >= 2 ? 'relax' : 'guide'),
                    }) : null,
                ].filter(Boolean);
                nodes.push(el('div', { class: `cn-juice-companion${isSurvived ? ' is-win' : ''}`, role: 'note' }, [
                    companionMsg ? el('p', { class: 'cn-juice-companion-copy', text: companionMsg }) : null,
                    actRow.length ? el('div', { class: 'cn-juice-companion-actions' }, actRow) : null,
                ].filter(Boolean)));
            }
        }

        const summary = preview.summary || {};
        const currMetrics = {
            p95: Number(summary.p95LatencyMs ?? 0),
            p99: Number(summary.p99LatencyMs ?? 0),
            avail: Number((summary.availability ?? 1) * 100),
            throughput: Number(summary.throughputRps ?? 0),
            cacheHit: Number((summary.cacheHitRate ?? 0) * 100),
            cost: Number(preview.monthlyCostUsd ?? computeTopologyCost(topology)),
        };
        const recordKey = String(record._id || record.id || record.recordId || '') || `${record.lifecycle}:${currMetrics.p95}:${currMetrics.cost}:${runCount + 1}`;
        let comparedPrev = previousRun;
        if (record.lifecycle === 'finished' && recordKey !== lastRecordKey) {
            if (lastRecordKey !== null && lastMetricsSnapshot) {
                previousRun = lastMetricsSnapshot;
                comparedPrev = previousRun;
            }
            lastRecordKey = recordKey;
            lastMetricsSnapshot = currMetrics;
            runCount += 1;
        }
        if (comparedPrev && runCount >= 2) {
            nodes.push(
                el('div', { class: 'cn-sd-compare-bar', role: 'note' }, [
                    el('span', { text: t(`So sánh với lần chạy trước (#${runCount - 1} → #${runCount})`, `Compared to previous run (#${runCount - 1} → #${runCount})`) }),
                ]),
            );
        }
        const fmtMs = (raw) => {
            const n = Number(raw ?? 0);
            if (!Number.isFinite(n)) return '0 ms';
            return n >= 100 ? `${Math.round(n).toLocaleString('en-US')} ms` : `${Number(n.toFixed(1))} ms`;
        };
        nodes.push(
            el('div', { class: 'cn-sd-kpis', role: 'group', 'aria-label': t('Chỉ số mô phỏng', 'Simulation metrics') }, [
                kpiItem('p95', fmtMs(summary.p95LatencyMs), comparedPrev ? formatDelta(currMetrics.p95, comparedPrev.p95, { unit: ' ms', lowerIsBetter: true, decimals: 0 }) : null),
                kpiItem('p99', fmtMs(summary.p99LatencyMs), comparedPrev ? formatDelta(currMetrics.p99, comparedPrev.p99, { unit: ' ms', lowerIsBetter: true, decimals: 0 }) : null),
                kpiItem(t('Khả dụng', 'Avail'), `${currMetrics.avail.toFixed(2)}%`, comparedPrev ? formatDelta(currMetrics.avail, comparedPrev.avail, { unit: '%', lowerIsBetter: false, decimals: 2 }) : null),
                kpiItem(t('Thông lượng', 'Throughput'), `${Math.round(currMetrics.throughput)} RPS`, comparedPrev ? formatDelta(currMetrics.throughput, comparedPrev.throughput, { unit: ' RPS', lowerIsBetter: false, decimals: 0 }) : null),
                kpiItem(t('Trúng cache', 'Cache Hit'), `${Math.round(currMetrics.cacheHit)}%`, comparedPrev ? formatDelta(currMetrics.cacheHit, comparedPrev.cacheHit, { unit: '%', lowerIsBetter: false, decimals: 0 }) : null),
                kpiItem(t('Chi phí', 'Cost'), `$${currMetrics.cost}/mo`, comparedPrev ? formatDelta(currMetrics.cost, comparedPrev.cost, { prefix: '$', lowerIsBetter: true, decimals: 0, neutralUp: true }) : null),
            ]),
        );

        const ragInsights = buildRagInsights({
            preview,
            topology,
            record,
            isSurvived,
            waves: getPublicWaves(),
            allowedComponents: getAllowedComponents(),
            sla,
            t,
            locale: locale(),
        });
        if (ragInsights) {
            nodes.push(ragInsights);
        } else if (!isSurvived) {
            const coach = buildCrashCoach({ preview, record, t, locale: locale() });
            if (coach) nodes.push(coach);
        }

        const nodeHealth = buildNodeHealthSection({ preview, selectNode, t });
        if (nodeHealth) nodes.push(nodeHealth);

        const ticks = Array.isArray(preview.timeline) ? preview.timeline : [];
        if (ticks.length > 0) {
            const waveTitles = new Map(
                (Array.isArray(preview.waves) ? preview.waves : []).filter((w) => w && w.waveId).map((w) => [String(w.waveId), w.title || w.waveId]),
            );
            let curIdx = ticks.length - 1;
            let playing = false;
            let speed = 1;

            const tickReadout = el('div', { class: 'cn-sd-tick-readout', 'aria-live': 'polite', 'aria-atomic': 'true' });
            const slider = el('input', { type: 'range', min: '0', max: String(ticks.length - 1), value: String(curIdx), class: 'cn-sd-scrubber', 'aria-label': t('Thanh tua thời gian mô phỏng', 'Simulation timeline scrubber') });
            const prevBtn = el('button', { type: 'button', class: 'cn-button small', text: '⏮', 'aria-label': t('Tick trước', 'Previous tick'), title: t('Tick trước', 'Previous tick') });
            const playBtn = el('button', { type: 'button', class: 'cn-button small', text: t('▶ Phát', '▶ Play'), 'aria-pressed': 'false' });
            const nextBtn = el('button', { type: 'button', class: 'cn-button small', text: '⏭', 'aria-label': t('Tick kế tiếp', 'Next tick'), title: t('Tick kế tiếp', 'Next tick') });
            const speedBtn = el('button', { type: 'button', class: 'cn-button small', 'data-action': 'playback-speed', text: '1×', 'aria-label': t('Đổi tốc độ phát', 'Toggle playback speed'), title: t('Tốc độ phát 1× / 2×', 'Playback speed 1× / 2×') });

            const sparkWrap = el('div', { class: 'cn-sd-sparklines' });
            const chartConfigs = [
                { title: t('Lưu lượng (RPS)', 'Throughput (RPS)'), colorVar: '--info', val: (tk) => tk.deliveredRps ?? tk.rps ?? 0, max: Math.max(10, ...ticks.map((tk) => Math.max(tk.rps ?? 0, tk.deliveredRps ?? 0))), unit: 'RPS' },
                { title: t('Độ trễ p95 (ms)', 'p95 Latency (ms)'), colorVar: '--warn-viz', val: (tk) => tk.p95LatencyMs ?? 0, max: Math.max(sla.maxP95Ms || 100, ...ticks.map((tk) => tk.p95LatencyMs ?? 0)), threshold: sla.maxP95Ms, unit: 'ms' },
                { title: t('Khả dụng (%)', 'Availability (%)'), colorVar: '--ok-viz', val: (tk) => (1 - (tk.errorRate ?? 0)) * 100, max: 100, threshold: sla.minAvail * 100, unit: '%' },
            ];

            const cursors = [];
            for (const cfg of chartConfigs) {
                const w = 220;
                const h = 62;
                const initialVal = cfg.val(ticks[curIdx]);
                const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'cn-sd-spark', role: 'img', 'aria-label': `${cfg.title}: ${initialVal.toFixed(1)} ${cfg.unit}` });
                const pts = ticks.map((tk, i) => {
                    const x = ticks.length === 1 ? w / 2 : (i / (ticks.length - 1)) * (w - 8) + 4;
                    const norm = Math.max(0, Math.min(1, cfg.val(tk) / Math.max(1, cfg.max)));
                    const y = h - 6 - norm * (h - 14);
                    return `${x.toFixed(1)},${y.toFixed(1)}`;
                });
                if (Number.isFinite(cfg.threshold)) {
                    const ty = h - 6 - Math.max(0, Math.min(1, cfg.threshold / Math.max(1, cfg.max))) * (h - 14);
                    svg.append(svgEl('line', { x1: 0, y1: ty.toFixed(1), x2: w, y2: ty.toFixed(1), class: 'cn-sd-spark-threshold' }));
                }
                const poly = svgEl('polyline', { class: 'cn-sd-spark-line', points: pts.join(' ') });
                poly.style.stroke = `var(${cfg.colorVar})`;
                svg.append(poly);
                const cursor = svgEl('line', { x1: 0, y1: 0, x2: 0, y2: h, class: 'cn-sd-spark-cursor' });
                svg.append(cursor);
                cursors.push(cursor);
                const valText = el('small', { text: `${initialVal.toFixed(1)} ${cfg.unit}` });
                sparkWrap.append(el('div', { class: 'cn-sd-spark-card' }, [el('div', { class: 'cn-sd-spark-head' }, [el('span', { text: cfg.title }), valText]), svg]));
                cfg.valText = valText;
                cfg.svg = svg;
            }

            const stopPlayback = () => {
                playing = false;
                playBtn.textContent = t('▶ Phát', '▶ Play');
                playBtn.setAttribute('aria-pressed', 'false');
                stopPlayer?.();
                stopPlayer = null;
            };
            const syncTick = (idx) => {
                curIdx = Math.max(0, Math.min(ticks.length - 1, idx));
                slider.value = String(curIdx);
                const tk = ticks[curIdx];
                const x = ticks.length === 1 ? 110 : (curIdx / (ticks.length - 1)) * 212 + 4;
                cursors.forEach((c) => { c.setAttribute('x1', x.toFixed(1)); c.setAttribute('x2', x.toFixed(1)); });
                chartConfigs.forEach((cfg) => {
                    const valString = `${cfg.val(tk).toFixed(1)} ${cfg.unit}`;
                    cfg.valText.textContent = valString;
                    cfg.svg.setAttribute('aria-label', `${cfg.title}: ${valString}`);
                });
                const wTitle = waveTitles.get(String(tk.waveId || '')) || tk.waveId || t('đợt', 'wave');
                const readoutText = `${t('Tick', 'Tick')} ${tk.tick} (${wTitle}) · RPS ${Math.round(tk.deliveredRps ?? 0)}/${Math.round(tk.rps ?? 0)} · p95 ${Math.round(Number(tk.p95LatencyMs ?? 0))}ms · ${t('Lỗi', 'Err')} ${((tk.errorRate ?? 0) * 100).toFixed(1)}%${tk.circuitOpen ? ` · ${t('MẠCH NGẮT', 'CIRCUIT OPEN')}` : ''}`;
                tickReadout.textContent = readoutText;
                slider.setAttribute('aria-valuetext', readoutText);
                onTickChange(tk, { index: curIdx, total: ticks.length, playing, waveTitle: wTitle, onTogglePlay: togglePlay });
            };
            const startPlayback = () => {
                playing = true;
                playBtn.textContent = t('⏸ Tạm dừng', '⏸ Pause');
                playBtn.setAttribute('aria-pressed', 'true');
                stopPlayer?.();
                stopPlayer = null;
                if (curIdx >= ticks.length - 1) curIdx = -1;
                stopPlayer = selfCleaningInterval(() => {
                    if (curIdx >= ticks.length - 1) { stopPlayback(); syncTick(curIdx); return; }
                    syncTick(curIdx + 1);
                }, speed === 2 ? 110 : 210, container);
            };
            const togglePlay = () => {
                if (playing) { stopPlayback(); syncTick(curIdx); }
                else { startPlayback(); syncTick(curIdx < 0 ? 0 : curIdx); }
            };

            slider.addEventListener('input', () => { if (playing) stopPlayback(); syncTick(Number(slider.value)); });
            prevBtn.addEventListener('click', () => { if (playing) stopPlayback(); syncTick(curIdx - 1); });
            nextBtn.addEventListener('click', () => { if (playing) stopPlayback(); syncTick(curIdx + 1); });
            speedBtn.addEventListener('click', () => { speed = speed === 1 ? 2 : 1; speedBtn.textContent = `${speed}×`; if (playing) startPlayback(); });
            playBtn.addEventListener('click', togglePlay);
            if (ticks.length > 1 && !reducedMotion()) { curIdx = 0; startPlayback(); syncTick(0); }
            else syncTick(curIdx);

            nodes.push(el('div', { class: 'cn-sd-player' }, [el('div', { class: 'cn-sd-player-bar' }, [el('div', { class: 'cn-sd-player-controls' }, [prevBtn, playBtn, nextBtn, speedBtn]), slider]), tickReadout, sparkWrap]));
        }

        const waves = Array.isArray(preview.waves) ? preview.waves : [];
        if (waves.length > 0) {
            nodes.push(
                el('div', { class: 'cn-sd-waves' }, [
                    el('h3', { text: t('Chi tiết từng đợt tải (Waves)', 'Traffic Wave Breakdown') }),
                    showTable(
                        [t('Đợt tải', 'Wave'), t('Trạng thái', 'Status'), 'p95', t('Khả dụng', 'Avail'), t('Nguyên nhân', 'Reason')],
                        waves.map((w) => el('tr', {}, [
                            el('td', { text: w.title || w.waveId }),
                            el('td', {}, [el('span', { class: `cn-verdict ${w.passed ? 'AC' : 'WA'}`, text: w.passed ? 'PASS' : 'FAIL' })]),
                            el('td', { text: w.p95LatencyMs !== undefined ? fmtMs(w.p95LatencyMs) : '—' }),
                            el('td', { text: w.availability !== undefined ? `${(w.availability * 100).toFixed(2)}%` : '—' }),
                            w.reasonCode ? el('td', { text: reasonLabel(w.reasonCode, locale()), title: w.reasonCode }) : el('td', { text: '—' }),
                        ])),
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
            onTickChange(null);
        },
    };
}
