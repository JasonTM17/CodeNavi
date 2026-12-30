/**
 * SysDesign verdict summary helpers (RAG insights, node health breakdown, crash coach,
 * friendly verdict labels, KPI deltas). Split from ./verdict.mjs (P10 / OVL-07).
 */
import { el } from '../../core/ui/dom.mjs';
import { computeTopologyCost } from '../../domain/sysdesign/topology.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { diagnoseSysDesignReason, reasonLabel } from '../../domain/sysdesign/diagnoses.mjs';
import { estimateRagReadiness, recommendRagActions } from '../../domain/sysdesign/rag.mjs';
import { componentIconSvg } from './node-shapes.mjs';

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

export const formatInt = (value) => Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');
export const round3 = (value) => Math.round((Number.isFinite(value) ? value : 0) * 1000) / 1000;

export function friendlyVerdict(record, t) {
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

export function nextStepText(code, locale) {
    const entry = NEXT_STEPS[code];
    if (entry) return locale === 'en' ? entry.en : entry.vi;
    return diagnoseSysDesignReason(code, locale);
}

export function renderRagAction(action, { t, locale }) {
    const title = action.title?.[locale] || action.title?.vi || action.title?.en || '';
    const detail = action.detail?.[locale] || action.detail?.vi || action.detail?.en || '';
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

export function formatDelta(curr, prev, { unit = '', prefix = '', lowerIsBetter = false, decimals = 0, neutralUp = false } = {}) {
    if (!Number.isFinite(curr) || !Number.isFinite(prev)) return null;
    const diff = curr - prev;
    const threshold = decimals >= 2 ? 0.005 : decimals === 1 ? 0.05 : 0.5;
    if (Math.abs(diff) < threshold) return null;
    const absStr = decimals > 0 ? Math.abs(diff).toFixed(decimals) : String(Math.round(Math.abs(diff)));
    const sign = diff > 0 ? '+' : '−';
    const arrow = diff > 0 ? '↑' : '↓';
    const tone = lowerIsBetter
        ? (diff < 0 ? 'is-better' : neutralUp ? 'is-neutral' : 'is-worse')
        : (diff > 0 ? 'is-better' : 'is-worse');
    return { tone, text: `${sign}${prefix}${absStr}${unit} ${arrow}` };
}

export function kpiItem(label, value, delta = null) {
    return el('div', { class: 'cn-sd-kpi' }, [
        el('span', { text: label }),
        el('strong', { text: value }),
        delta ? el('small', { class: `cn-sd-kpi-delta ${delta.tone}`, text: delta.text }) : null,
    ].filter(Boolean));
}

export function buildRagInsights({ preview, topology, record, isSurvived, waves, allowedComponents, sla, t, locale }) {
    const readiness = estimateRagReadiness({
        topology,
        waves,
        allowedComponents,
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
            el('div', { class: 'cn-sd-rag-cost' }, [el('span', { text: t('Tổng (gồm AI)', 'Total (includes AI)') }), el('strong', { text: `$${totalCost}/mo` })]),
            el('div', { class: 'cn-sd-rag-cost' }, [el('span', { text: t('Hạ tầng', 'Infrastructure') }), el('strong', { text: `$${infraCost}/mo` })]),
            el('div', { class: 'cn-sd-rag-cost' }, [el('span', { text: t('Suy luận AI', 'AI inference') }), el('strong', { text: `$${aiCost}/mo` })]),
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
        const fill = el('div', { class: `cn-sd-rag-bar-fill${over ? ' over' : pct >= 75 ? ' warn' : ''}` });
        fill.style.width = `${Math.min(100, pct).toFixed(1)}%`;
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
            }, [fill]),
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
            el('span', { class: `cn-sd-rag-config-chip ${m.semanticHit > 0 ? 'on' : 'off'}`, text: `semanticCache: ${m.semanticHit > 0 ? t('BẬT', 'ON') : t('TẮT', 'OFF')}` }),
            el('span', { class: `cn-sd-rag-config-chip ${m.tieredFactor < 1 ? 'on' : 'off'}`, text: `tieredRouting: ${m.tieredFactor < 1 ? t('BẬT', 'ON') : t('TẮT', 'OFF')}` }),
            el('span', { class: `cn-sd-rag-config-chip ${capTooSmall ? 'warn' : 'off'}`, text: `maxTokensPerReq: ${capText} · ${t('cần', 'needs')} ${formatInt(m.requiredTokensPerReq)} token` }),
        ]),
    ]);

    const noCapacity = m.tokenCapacityPerSec <= 0 && m.tokenDemandPerSec > 0;
    const utilPct = noCapacity ? 100 : Math.max(0, m.utilization * 100);
    const tokenFill = el('div', { class: `cn-sd-rag-bar-fill${utilPct >= 100 ? ' over' : utilPct >= 75 ? ' warn' : ''}` });
    tokenFill.style.width = `${Math.min(100, utilPct).toFixed(1)}%`;
    const tokenSection = el('div', { class: 'cn-sd-rag-section' }, [
        el('span', { class: 'cn-sd-rag-section-title', text: t('Token: ước tính theo đợt công khai', 'Tokens: public-wave estimate') }),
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
        }, [tokenFill]),
    ]);

    const actions = recommendRagActions({ record, preview, topology, waves, allowedComponents, sla, catalog: CATALOG_BY_TYPE });
    const actionSteps = actions.length
        ? el('div', { class: 'cn-sd-next-steps' }, [
              el('h4', { text: t('Đề xuất tối ưu', 'Optimization suggestions') }),
              el('ul', { class: 'cn-sd-next-list' }, actions.map((action) => renderRagAction(action, { t, locale }))),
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
                  el('li', { text: `${reasonLabel(code, locale)}: ${nextStepText(code, locale)}` }),
              )),
          ])
        : null;

    return el('section', {
        class: 'cn-sd-rag-insights',
        role: 'region',
        'aria-label': t('Thông tin AI / RAG', 'AI / RAG insights'),
    }, [el('h3', { text: t('AI / RAG & Token', 'AI / RAG & Token') }), costSection, configSection, tokenSection, loadSection, actionSteps || fallbackSteps]);
}

export function buildNodeHealthSection({ preview, selectNode, t }) {
    const raw = Array.isArray(preview?.nodeLoad) ? preview.nodeLoad : [];
    if (!raw.length) return null;
    const rowsData = raw
        .filter((n) => n && (n.type !== 'client_ingress' || Number(n.peakUtilization) >= 0.05))
        .slice()
        .sort((a, b) => {
            const du = (Number(b.peakUtilization) || 0) - (Number(a.peakUtilization) || 0);
            if (Math.abs(du) > 0.001) return du;
            return (Number(b.peakRps) || 0) - (Number(a.peakRps) || 0);
        });
    if (!rowsData.length) return null;

    const rows = rowsData.map((node) => {
        const def = CATALOG_BY_TYPE[node.type] || { icon: '⚙', title: node.type, viTitle: node.type };
        const cap = Number(node.capacityRps) || 0;
        const peak = Number(node.peakRps) || 0;
        const rawUtil = Number(node.peakUtilization);
        const util = Number.isFinite(rawUtil) ? rawUtil : cap > 0 ? peak / cap : 0;
        const pct = Math.max(0, Math.round(util * 100));
        const over = util >= 1 || node.overloaded === true;
        const state = over ? ' over' : pct >= 75 ? ' warn' : '';
        const dropped = Number(node.droppedRpsTotal) || 0;
        const metaText = `${formatInt(peak)} / ${formatInt(cap)} RPS · ${pct}%${dropped > 0 ? ` · ${t('rơi', 'drop')} ${formatInt(dropped)}` : ''}`;
        const healthFill = el('div', { class: `cn-sd-rag-bar-fill${state}` });
        healthFill.style.width = `${Math.min(100, pct).toFixed(1)}%`;
        return el('button', {
            type: 'button',
            class: `cn-sd-health-row${over ? ' is-over' : pct >= 75 ? ' is-warn' : ''}`,
            'data-health-node': node.nodeId,
            onclick: () => selectNode(node.nodeId),
        }, [
            el('div', { class: 'cn-sd-health-head' }, [
                el('span', { class: 'cn-sd-health-name' }, [componentIconSvg(node.type, 13), el('span', { text: node.nodeId })]),
                el('span', { class: 'cn-sd-health-type', text: t(def.viTitle, def.title) }),
                el('span', { class: 'cn-sd-health-meta', text: metaText }),
            ]),
            el('div', {
                class: 'cn-sd-rag-bar',
                role: 'progressbar',
                'aria-label': `${node.nodeId} ${t('tải', 'load')}`,
                'aria-valuemin': '0',
                'aria-valuemax': String(Math.max(100, pct)),
                'aria-valuenow': String(pct),
                'aria-valuetext': `${pct}%`,
            }, [healthFill]),
        ]);
    });

    return el('section', {
        class: 'cn-sd-node-health',
        role: 'region',
        'aria-label': t('Tải từng thành phần', 'Per-node load breakdown'),
    }, [
        el('div', { class: 'cn-sd-node-health-head' }, [
            el('h3', { text: t('Tải từng thành phần', 'Per-node load breakdown') }),
            el('span', { class: 'cn-result-meta', text: t('Nhấp một nút để nhảy tới trên sơ đồ', 'Click a node to focus on canvas') }),
        ]),
        el('div', { class: 'cn-sd-health-grid' }, rows),
    ]);
}

export function buildCrashCoach({ preview, record, t, locale }) {
    const codes = [];
    const addCode = (code) => {
        if (!code || code === 'SLO_MET' || code === 'SLO_AND_BUDGET_MET' || codes.includes(code)) return;
        codes.push(code);
    };
    addCode(record.reasonCode);
    if (Array.isArray(preview?.waves)) {
        for (const wave of preview.waves) {
            if (wave && !wave.passed) addCode(wave.reasonCode);
        }
    }
    if (!codes.length) return null;
    return el('section', {
        class: 'cn-sd-next-steps cn-sd-coach',
        role: 'region',
        'aria-label': t('Hướng dẫn khắc phục', 'Fix Playbook'),
    }, [
        el('h4', { text: t('Hướng dẫn khắc phục', 'Fix Playbook') }),
        el('ul', { class: 'cn-sd-next-list' }, codes.slice(0, 4).map((code) =>
            el('li', { class: 'cn-sd-next-item', 'data-reason-code': code }, [
                el('strong', { class: 'cn-sd-next-title', text: reasonLabel(code, locale) }),
                el('p', { class: 'cn-sd-next-detail', text: nextStepText(code, locale) }),
            ]),
        )),
    ]);
}
