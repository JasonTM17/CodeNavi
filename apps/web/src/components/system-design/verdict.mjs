/**
 * Phase 06 split: SysDesign simulation results (verdict banners, KPIs,
 * timeline player + sparklines, wave table, AI/RAG insights). Rendering only —
 * all topology state lives in ./workbench.mjs and is passed in through the ctx object.
 */
import { el, svgEl, showTable, selfCleaningInterval } from '../../core/ui/dom.mjs';
import { starGlyphs } from '../../core/state/state.mjs';
import { computeTopologyCost } from '../../domain/sysdesign/topology.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { diagnoseSysDesignReason, reasonLabel } from '../../domain/sysdesign/diagnoses.mjs';
import { estimateRagReadiness, recommendRagActions } from '../../domain/sysdesign/rag.mjs';

const NEXT_STEPS = Object.freeze({
    TOKEN_BUDGET_BLOWOUT: {
        vi: 'Bật semanticCache trên Redis (bớt 52% lời gọi AI) và tieredRouting trên llm_router ($0.95/1M token).',
        en: 'Enable semanticCache on Redis (cuts 52% of AI calls) and tieredRouting on llm_router ($0.95/1M tokens).',
    },
    TOKEN_CAPACITY_SATURATED: {
        vi: 'Nâng tier hoặc thêm replica llm_router; bật tieredRouting để giảm 30% nhu cầu token và semanticCache để bớt 52% lời gọi.',
        en: 'Raise llm_router tier or replicas; enable tieredRouting to cut token demand by 30% and semanticCache to cut 52% of calls.',
    },
    CONTEXT_BUDGET_TRUNCATED: {
        vi: 'Tăng maxTokensPerReq (hoặc bỏ trống để không giới hạn) đủ ngữ cảnh RAG, hoặc rút gọn ngữ cảnh.',
        en: 'Raise maxTokensPerReq (or leave unset for no cap) to fit RAG context, or shorten the context.',
    },
    VECTOR_INDEX_MISSING: {
        vi: 'Thêm vector_db và nối từ app_server để tránh quét toàn bảng.',
        en: 'Add vector_db and wire it from app_server to avoid full-table scans.',
    },
    LLM_ROUTER_MISSING: {
        vi: 'Thêm llm_router và nối từ app_server cho lưu lượng AI.',
        en: 'Add llm_router and wire it from app_server for AI traffic.',
    },
    BOT_FLOOD_UNMITIGATED: {
        vi: 'Thêm guardrail_waf (và rate limit ở api_gateway) để chặn bot/prompt flood.',
        en: 'Add guardrail_waf (and rate limiting at api_gateway) to block bot/prompt floods.',
    },
    SLA_LATENCY_EXCEEDED: {
        vi: 'Giảm tải nút nghẽn bằng cache, replica hoặc nâng tier.',
        en: 'Offload the bottleneck with caching, replicas, or a higher tier.',
    },
    SLA_ERROR_RATE_EXCEEDED: {
        vi: 'Kiểm tra nút quá tải hoặc kết nối bị đứt; thêm replica/cache.',
        en: 'Inspect overloaded nodes or missing edges; add replicas or caching.',
    },
    SLA_THROUGHPUT_BELOW_TARGET: {
        vi: 'Tăng công suất nút nghẽn để đạt thông lượng SLO.',
        en: 'Increase capacity on the bottleneck to meet the throughput SLO.',
    },
    BUDGET_EXCEEDED: {
        vi: 'Giảm tier/replica hoặc tối ưu cache/tieredRouting để về trong ngân sách.',
        en: 'Reduce tiers/replicas or optimize cache/tieredRouting to fit the budget.',
    },
    SPOF_DURING_FAILOVER: {
        vi: 'Bật standbyMultiAz hoặc chạy ít nhất 2 replica cho thành phần thiết yếu.',
        en: 'Enable standbyMultiAz or run at least 2 replicas for critical components.',
    },
    CACHE_STAMPEDE_OVERLOAD: {
        vi: 'Bật singleflightLock trên redis_cache để chống dồn cache.',
        en: 'Enable singleflightLock on redis_cache to absorb cache stampedes.',
    },
    CONN_POOL_EXHAUSTED: {
        vi: 'Thêm pgbouncer_pooler hoặc giảm dbPoolSize trên app_server.',
        en: 'Add pgbouncer_pooler or lower dbPoolSize on app_server.',
    },
    QUEUE_BACKLOG_OVERFLOW: {
        vi: 'Tăng worker_pool hoặc queueMaxDepth để thoát backlog.',
        en: 'Scale worker_pool or raise queueMaxDepth to drain the backlog.',
    },
    HOT_SHARD_SKEW: {
        vi: 'Chuyển shardKeyQuality sang balanced.',
        en: 'Switch shardKeyQuality to balanced.',
    },
    DB_WRITE_IOPS_SATURATED: {
        vi: 'Đệm ghi qua message_queue + worker_pool hoặc dùng sharded_db.',
        en: 'Buffer writes with message_queue + worker_pool or use sharded_db.',
    },
    RETRY_STORM_CASCADE: {
        vi: 'Chuyển retryPolicy sang exponential_backoff và bật circuitBreaker.',
        en: 'Switch retryPolicy to exponential_backoff and enable circuitBreaker.',
    },
    REPLICA_LAG_STALE_READS: {
        vi: 'Giảm replicaLagMs hoặc hạ readReplicaRatio.',
        en: 'Lower replicaLagMs or readReplicaRatio.',
    },
    NODE_UNHEALTHY_OUTAGE: {
        vi: 'Chạy ít nhất 2 replica để health-check loại bỏ nút lỗi an toàn.',
        en: 'Run at least 2 replicas so health checks can drain a failed node safely.',
    },
    DEPLOY_ROLLOUT_DOWNTIME: {
        vi: 'Chạy ít nhất 2 replica để triển khai không downtime.',
        en: 'Run at least 2 replicas for zero-downtime rollouts.',
    },
    ORIGIN_BANDWIDTH_EXHAUSTED: {
        vi: 'Thêm dns_cdn + object_storage để offload nội dung tĩnh khỏi origin.',
        en: 'Add dns_cdn + object_storage to offload static media from origin.',
    },
});

const ACTION_KIND_LABELS = Object.freeze({
    component: { vi: 'Linh kiện', en: 'Component' },
    wiring: { vi: 'Kết nối', en: 'Wiring' },
    config: { vi: 'Cấu hình', en: 'Config' },
    scale: { vi: 'Quy mô', en: 'Scale' },
    guardrail: { vi: 'Bảo vệ', en: 'Guardrail' },
    resilience: { vi: 'Dự phòng', en: 'Resilience' },
    cost: { vi: 'Chi phí', en: 'Cost' },
});

const ACTION_TARGET_LABELS = Object.freeze({
    component: { vi: 'linh kiện', en: 'component' },
    config: { vi: 'cấu hình', en: 'config' },
    node: { vi: 'nút', en: 'node' },
    link: { vi: 'kết nối', en: 'link' },
});

const formatInt = (value) => Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');
const round3 = (value) => Math.round((Number.isFinite(value) ? value : 0) * 1000) / 1000;

export function createSysDesignResults(ctx) {
    // ctx: { t, getLocale, getTopology, setPreview, refresh, updateBudget, selectNode, sla }
    const { t, getLocale, getTopology, setPreview, refresh, updateBudget, selectNode, sla } = ctx;
    const getPublicWaves = typeof ctx.getPublicWaves === 'function' ? ctx.getPublicWaves : () => [];
    const getAllowedComponents = typeof ctx.getAllowedComponents === 'function' ? ctx.getAllowedComponents : () => undefined;

    let stopPlayer = null;

    const locale = () => (getLocale() === 'en' ? 'en' : 'vi');

    function friendlyVerdict(record) {
        if (record.verdict === 'AC') return t('Đạt yêu cầu', 'Passed');
        if (record.verdict === 'WA') return t('Chưa đạt', 'Not passed');
        if (record.verdict === 'CE') return t('Lỗi cấu hình', 'Configuration error');
        const lifecycleLabels = {
            finished: t('Đã kết thúc', 'Finished'),
            running: t('Đang chạy', 'Running'),
            queued: t('Đang chờ', 'Queued'),
            pending: t('Đang chờ', 'Pending'),
            failed: t('Thất bại', 'Failed'),
            error: t('Lỗi', 'Error'),
        };
        return lifecycleLabels[record.lifecycle] || t('Chưa có kết quả mô phỏng', 'No simulation result');
    }

    function nextStepText(code) {
        const entry = NEXT_STEPS[code];
        if (entry) return locale() === 'en' ? entry.en : entry.vi;
        return diagnoseSysDesignReason(code, locale());
    }

    function renderRagAction(action) {
        const loc = locale();
        const title = action.title?.[loc] || action.title?.vi || action.title?.en || '';
        const detail = action.detail?.[loc] || action.detail?.vi || action.detail?.en || '';
        const kindLabel = ACTION_KIND_LABELS[action.kind]
            ? t(ACTION_KIND_LABELS[action.kind].vi, ACTION_KIND_LABELS[action.kind].en)
            : t('Gợi ý', 'Suggestion');
        const chips = [
            el('span', { class: `cn-sd-next-chip kind ${action.kind}`, text: kindLabel }),
            el('span', {
                class: `cn-sd-next-chip priority p${action.priority}`,
                text: t(`Ưu tiên ${action.priority}`, `Priority ${action.priority}`),
            }),
        ];
        if (action.target && action.target.value !== undefined && action.target.value !== null) {
            const targetLabel = ACTION_TARGET_LABELS[action.target.type];
            const typeText = targetLabel ? t(targetLabel.vi, targetLabel.en) : t('mục tiêu', 'target');
            chips.push(
                el('span', {
                    class: 'cn-sd-next-chip target',
                    text: `${typeText}: ${action.target.value}`,
                    title: `${action.target.type}: ${action.target.value}`,
                }),
            );
        }
        return el(
            'li',
            {
                class: 'cn-sd-next-item',
                'data-action-key': action.key,
                'data-kind': action.kind,
                'data-priority': String(action.priority),
            },
            [
                el('div', { class: 'cn-sd-next-chips' }, chips),
                el('strong', { class: 'cn-sd-next-title', text: title }),
                el('p', { class: 'cn-sd-next-detail', text: detail }),
            ],
        );
    }

    function kpiItem(label, value) {
        return el('div', { class: 'cn-sd-kpi' }, [
            el('span', { text: label }),
            el('strong', { text: value }),
        ]);
    }

    function buildRagInsights(preview, topology, record, isSurvived) {
        const ragWaves = getPublicWaves();
        const ragAllowedComponents = getAllowedComponents();
        const readiness = estimateRagReadiness({
            topology,
            waves: ragWaves,
            allowedComponents: ragAllowedComponents,
            catalog: CATALOG_BY_TYPE,
        });
        if (!readiness.isAiWorkload) return null;
        const m = readiness.metrics;

        const infraCost = round3(computeTopologyCost(topology));
        const totalCost = round3(Number.isFinite(preview.monthlyCostUsd) ? preview.monthlyCostUsd : infraCost);
        const aiCost = Math.max(0, round3(totalCost - infraCost));
        const costSection = el('div', { class: 'cn-sd-rag-section' }, [
            el('span', { class: 'cn-sd-rag-section-title', text: t('Chi phí tháng (gồm AI)', 'Monthly cost (includes AI)') }),
            el('div', { class: 'cn-sd-rag-costs' }, [
                el('div', { class: 'cn-sd-rag-cost' }, [
                    el('span', { text: t('Tổng (gồm AI)', 'Total (includes AI)') }),
                    el('strong', { text: `$${totalCost}/mo` }),
                ]),
                el('div', { class: 'cn-sd-rag-cost' }, [
                    el('span', { text: t('Hạ tầng', 'Infrastructure') }),
                    el('strong', { text: `$${infraCost}/mo` }),
                ]),
                el('div', { class: 'cn-sd-rag-cost' }, [
                    el('span', { text: t('Suy luận AI', 'AI inference') }),
                    el('strong', { text: `$${aiCost}/mo` }),
                ]),
            ]),
        ]);

        const load = Array.isArray(preview.nodeLoad) ? preview.nodeLoad : [];
        const aiLoad = load.filter((node) => node.type === 'llm_router' || node.type === 'vector_db');
        const loadRows = aiLoad.map((node) => {
            const cap = Number(node.capacityRps) || 0;
            const peak = Number(node.peakRps) || 0;
            const rawUtil = Number(node.peakUtilization);
            const util = Number.isFinite(rawUtil) ? rawUtil : cap > 0 ? peak / cap : 0;
            const pct = Math.max(0, util * 100);
            const over = util >= 1 || node.overloaded === true;
            const pctText = `${Math.round(pct)}%`;
            return el('div', { class: 'cn-sd-rag-load-row' }, [
                el('div', { class: 'cn-sd-rag-load-head' }, [
                    el('strong', { text: `${node.nodeId} · ${node.type}` }),
                    el('span', {
                        class: 'cn-sd-rag-load-meta',
                        text: `${formatInt(peak)} / ${formatInt(cap)} RPS · ${pctText} · ${t('rơi', 'dropped')} ${formatInt(node.droppedRpsTotal)}`,
                    }),
                ]),
                el('div', {
                    class: 'cn-sd-rag-bar',
                    role: 'progressbar',
                    'aria-label': `${node.nodeId} ${t('tải', 'load')}`,
                    'aria-valuemin': '0',
                    'aria-valuemax': String(Math.max(100, Math.round(pct))),
                    'aria-valuenow': String(Math.round(pct)),
                    'aria-valuetext': pctText,
                }, [
                    el('div', {
                        class: `cn-sd-rag-bar-fill${over ? ' over' : pct >= 75 ? ' warn' : ''}`,
                        style: `width:${Math.min(100, pct).toFixed(1)}%`,
                    }),
                ]),
            ]);
        });
        const loadSection = el('div', { class: 'cn-sd-rag-section' }, [
            el('span', { class: 'cn-sd-rag-section-title', text: t('Tải đỉnh nút AI', 'Peak AI node load') }),
            el('div', { class: 'cn-sd-rag-load-list' }, loadRows.length
                ? loadRows
                : [el('p', { class: 'cn-sd-rag-load-meta', text: t('Chưa có dữ liệu tải AI từ mô phỏng.', 'No AI load data from simulation yet.') })]),
        ]);

        const routerNodes = (Array.isArray(topology?.nodes) ? topology.nodes : []).filter((node) => node.type === 'llm_router');
        const caps = routerNodes
            .map((node) => node.config?.maxTokensPerReq)
            .filter((value) => value !== undefined && value !== null && Number.isFinite(Number(value)))
            .map(Number);
        const capTooSmall = caps.some((cap) => cap < m.requiredTokensPerReq);
        const capText = caps.length === 0
            ? t('Không đặt (không giới hạn)', 'Unset (no cap)')
            : `${[...new Set(caps)].map((cap) => formatInt(cap)).join(' / ')} token`;
        const configSection = el('div', { class: 'cn-sd-rag-section' }, [
            el('span', { class: 'cn-sd-rag-section-title', text: t('Cấu hình AI', 'AI configuration') }),
            el('div', { class: 'cn-sd-rag-config' }, [
                el('span', {
                    class: `cn-sd-rag-config-chip ${m.semanticHit > 0 ? 'on' : 'off'}`,
                    text: `semanticCache: ${m.semanticHit > 0 ? t('BẬT', 'ON') : t('TẮT', 'OFF')}`,
                }),
                el('span', {
                    class: `cn-sd-rag-config-chip ${m.tieredFactor < 1 ? 'on' : 'off'}`,
                    text: `tieredRouting: ${m.tieredFactor < 1 ? t('BẬT', 'ON') : t('TẮT', 'OFF')}`,
                }),
                el('span', {
                    class: `cn-sd-rag-config-chip ${capTooSmall ? 'warn' : 'off'}`,
                    text: `maxTokensPerReq: ${capText} · ${t('cần', 'needs')} ${formatInt(m.requiredTokensPerReq)} token`,
                }),
            ]),
        ]);

        const noCapacity = m.tokenCapacityPerSec <= 0 && m.tokenDemandPerSec > 0;
        const utilPct = noCapacity ? 100 : Math.max(0, m.utilization * 100);
        const tokenSection = el('div', { class: 'cn-sd-rag-section' }, [
            el('span', {
                class: 'cn-sd-rag-section-title',
                text: t('Token: ước tính theo đợt công khai', 'Tokens: public-wave estimate'),
            }),
            el('p', {
                class: 'cn-sd-rag-load-meta',
                text: `${formatInt(m.tokenDemandPerSec)} / ${formatInt(m.tokenCapacityPerSec)} ${t('token/s', 'tok/s')} · ${formatInt(m.effectiveLlmRps)} ${t('AI RPS hiệu dụng', 'effective AI RPS')} · ${Math.round(utilPct)}%`,
            }),
            el('div', {
                class: 'cn-sd-rag-bar',
                role: 'progressbar',
                'aria-label': t('Công suất token so với nhu cầu ước tính', 'Token capacity vs estimated demand'),
                'aria-valuemin': '0',
                'aria-valuemax': String(Math.max(100, Math.round(utilPct))),
                'aria-valuenow': String(Math.round(utilPct)),
                'aria-valuetext': `${Math.round(utilPct)}%`,
            }, [
                el('div', {
                    class: `cn-sd-rag-bar-fill${utilPct >= 100 ? ' over' : utilPct >= 75 ? ' warn' : ''}`,
                    style: `width:${Math.min(100, utilPct).toFixed(1)}%`,
                }),
            ]),
        ]);

        const actions = recommendRagActions({
            record,
            preview,
            topology,
            waves: ragWaves,
            allowedComponents: ragAllowedComponents,
            sla,
            catalog: CATALOG_BY_TYPE,
        });
        const actionSteps = actions.length
            ? el('div', { class: 'cn-sd-next-steps' }, [
                  el('h4', { text: t('Đề xuất tối ưu', 'Optimization suggestions') }),
                  el('ul', { class: 'cn-sd-next-list' }, actions.map((action) => renderRagAction(action))),
              ])
            : null;

        const codes = [];
        const addCode = (code) => {
            if (!code || code === 'SLO_MET' || code === 'SLO_AND_BUDGET_MET' || codes.includes(code)) return;
            codes.push(code);
        };
        if (!isSurvived) addCode(record.reasonCode || (Array.isArray(preview.waves) ? preview.waves.find((w) => !w.passed)?.reasonCode : null));
        if (Array.isArray(preview.waves)) {
            for (const wave of preview.waves) {
                if (wave && !wave.passed) addCode(wave.reasonCode);
            }
        }
        const fallbackSteps = !actionSteps && codes.length
            ? el('div', { class: 'cn-sd-next-steps' }, [
                  el('h4', { text: t('Bước tiếp theo', 'Next steps') }),
                  el('ul', { class: 'cn-sd-next-fallback' }, codes.map((code) =>
                      el('li', { text: `${reasonLabel(code, locale())}: ${nextStepText(code)}` }),
                  )),
              ])
            : null;
        const nextSteps = actionSteps || fallbackSteps;

        return el('section', {
            class: 'cn-sd-rag-insights',
            role: 'region',
            'aria-label': t('Thông tin AI / RAG', 'AI / RAG insights'),
        }, [el('h3', { text: t('AI / RAG & Token', 'AI / RAG & Token') }), costSection, configSection, tokenSection, loadSection, nextSteps]);
    }

    function renderSimulationResult(container, record) {
        stopPlayer?.();
        stopPlayer = null;

        const preview = record.systemDesignPreview;
        setPreview(preview || null, record.verdict || null);
        refresh();
        updateBudget(preview?.monthlyCostUsd);

        if (!preview) {
            const verdictText = friendlyVerdict(record);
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
                nodes.push(
                    el('div', { class: 'cn-sd-verdict-banner survived', role: 'status' }, [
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
                    el('div', { class: 'cn-sd-verdict-banner crashed', role: 'alert' }, [
                        el('div', { class: 'cn-sd-stamp crashed', text: 'CRASHED' }),
                        el('div', {}, [
                            el('strong', { class: 'cn-sd-crash-title', text: reasonLabel(reason, locale()) }),
                            el('div', {}, [
                                el('span', {
                                    class: 'cn-sd-reason-code',
                                    text: reason,
                                    title: diagnoseSysDesignReason(reason, getLocale()),
                                }),
                            ]),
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
            el('div', {
                class: 'cn-sd-kpis',
                role: 'group',
                'aria-label': t('Chỉ số mô phỏng', 'Simulation metrics'),
            }, [
                kpiItem('p95', `${summary.p95LatencyMs ?? 0} ms`),
                kpiItem('p99', `${summary.p99LatencyMs ?? 0} ms`),
                kpiItem(t('Khả dụng', 'Avail'), `${((summary.availability ?? 1) * 100).toFixed(2)}%`),
                kpiItem(t('Thông lượng', 'Throughput'), `${Math.round(summary.throughputRps ?? 0)} RPS`),
                kpiItem(t('Trúng cache', 'Cache Hit'), `${Math.round((summary.cacheHitRate ?? 0) * 100)}%`),
                kpiItem(t('Chi phí', 'Cost'), `$${preview.monthlyCostUsd ?? computeTopologyCost(topology)}/mo`),
            ]),
        );

        const ragInsights = buildRagInsights(preview, topology, record, isSurvived);
        if (ragInsights) nodes.push(ragInsights);

        const ticks = Array.isArray(preview.timeline) ? preview.timeline : [];
        if (ticks.length > 0) {
            let curIdx = ticks.length - 1;
            let playing = false;

            const tickReadout = el('div', {
                class: 'cn-sd-tick-readout',
                'aria-live': 'polite',
                'aria-atomic': 'true',
            });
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
                const initialVal = cfg.val(ticks[curIdx]);
                const svg = svgEl('svg', {
                    viewBox: `0 0 ${w} ${h}`,
                    class: 'cn-sd-spark',
                    role: 'img',
                    'aria-label': `${cfg.title}: ${initialVal.toFixed(1)} ${cfg.unit}`,
                });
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
                        class: 'cn-sd-spark-threshold',
                    });
                    svg.append(thr);
                }
                const poly = svgEl('polyline', {
                    class: 'cn-sd-spark-line',
                    points: pts.join(' '),
                });
                poly.style.stroke = `var(${cfg.colorVar})`;
                svg.append(poly);
                const cursor = svgEl('line', { x1: 0, y1: 0, x2: 0, y2: h, class: 'cn-sd-spark-cursor' });
                svg.append(cursor);
                cursors.push(cursor);
                const valText = el('small', { text: `${initialVal.toFixed(1)} ${cfg.unit}` });
                sparkWrap.append(
                    el('div', { class: 'cn-sd-spark-card' }, [
                        el('div', { class: 'cn-sd-spark-head' }, [el('span', { text: cfg.title }), valText]),
                        svg,
                    ]),
                );
                cfg.valText = valText;
                cfg.svg = svg;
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
                    const valString = `${cfg.val(tk).toFixed(1)} ${cfg.unit}`;
                    cfg.valText.textContent = valString;
                    cfg.svg.setAttribute('aria-label', `${cfg.title}: ${valString}`);
                });
                const readoutText = `${t('Tick', 'Tick')} ${tk.tick} (${tk.waveId || t('đợt', 'wave')}) · RPS ${Math.round(tk.deliveredRps ?? 0)}/${Math.round(tk.rps ?? 0)} · p95 ${tk.p95LatencyMs ?? 0}ms · ${t('Lỗi', 'Err')} ${((tk.errorRate ?? 0) * 100).toFixed(1)}%${tk.circuitOpen ? ` · ${t('MẠCH NGẮT', 'CIRCUIT OPEN')}` : ''}`;
                tickReadout.textContent = readoutText;
                slider.setAttribute('aria-valuetext', readoutText);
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
                    el('h3', { text: t('Chi tiết từng đợt tải (Waves)', 'Traffic Wave Breakdown') }),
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
                                w.reasonCode
                                    ? el('td', { text: reasonLabel(w.reasonCode, locale()), title: w.reasonCode })
                                    : el('td', { text: '—' }),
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
