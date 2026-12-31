/**
 * System Design workbench AI/RAG readiness panel, quick-repair helpers,
 * guide popover content, and simulation-labs view wiring.
 * Split from ./workbench.mjs (P10 / OVL-07).
 */
import { el } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { estimateRagReadiness } from '../../domain/sysdesign/rag.mjs';
import {
    mountSimulationLabs,
    renderTickTableHtml,
} from './simulation-labs-view.mjs';

export const WORKBENCH_SIMULATION_LABS = Object.freeze({
    mountSimulationLabs,
    renderTickTableHtml,
});

function wireTargets({ topology, type, appId, reachable }) {
    if (!appId) return [];
    return topology.nodes
        .filter((node) => node.type === type && !reachable.has(String(node.id)))
        .map((node) => String(node.id))
        .filter((nodeId) => !topology.edges.some((e) => String(e.from) === appId && String(e.to) === nodeId));
}

export function wireExistingTypeFromApp({
    topology,
    type,
    appId,
    reachable,
    pushHistory = null,
    addEdge = null,
    emitChange = null,
    renderAll = null,
}) {
    const targets = wireTargets({ topology, type, appId, reachable });
    if (!targets.length) return false;
    if (typeof addEdge === 'function') {
        let recorded = false;
        let changed = false;
        for (const nodeId of targets) {
            if (addEdge(appId, nodeId, 'sync', { recordHistory: !recorded })) {
                changed = true;
                recorded = true;
            }
        }
        return changed;
    }
    pushHistory?.();
    for (const nodeId of targets) topology.edges.push({ from: appId, to: nodeId });
    emitChange?.();
    renderAll?.();
    return true;
}

export function repairRedisConfigAndWire({
    topology,
    appId,
    reachable,
    semanticCache = false,
    singleflightLock = false,
    pushHistory = null,
    addEdge = null,
    emitChange = null,
    renderAll = null,
} = {}) {
    const configChanges = [];
    for (const node of topology.nodes) {
        if (node.type !== 'redis_cache') continue;
        const prevConfig = node.config && typeof node.config === 'object' ? node.config : {};
        const nextConfig = { ...prevConfig };
        let configChanged = false;
        if (semanticCache && nextConfig.semanticCache !== true) {
            nextConfig.semanticCache = true;
            configChanged = true;
        }
        if (singleflightLock && nextConfig.singleflightLock !== true) {
            nextConfig.singleflightLock = true;
            configChanged = true;
        }
        if (configChanged) configChanges.push({ node, config: nextConfig });
    }
    const edgeTargets = wireTargets({ topology, type: 'redis_cache', appId, reachable });
    if (!configChanges.length && !edgeTargets.length) return false;
    let recorded = false;
    if (configChanges.length) {
        pushHistory?.();
        recorded = true;
        for (const change of configChanges) change.node.config = change.config;
    }
    if (typeof addEdge !== 'function') {
        if (edgeTargets.length) {
            if (!recorded) pushHistory?.();
            for (const nodeId of edgeTargets) topology.edges.push({ from: appId, to: nodeId });
        }
        emitChange?.();
        renderAll?.();
        return true;
    }
    let edgeAdded = false;
    for (const nodeId of edgeTargets) {
        if (addEdge(appId, nodeId, 'sync', { recordHistory: !recorded })) {
            edgeAdded = true;
            recorded = true;
        }
    }
    if (!edgeAdded && configChanges.length) {
        emitChange?.();
        renderAll?.();
    }
    return configChanges.length > 0 || edgeAdded;
}

export function renderRagReadinessPanel({
    ragPanel,
    topology,
    publicWaves,
    allowedSet,
    t,
    findReachableAppServerId,
    reachableNodeIds,
    addNode,
    pushHistory = () => {},
    addEdge = null,
    emitChange,
    renderAll,
}) {
    const readiness = estimateRagReadiness({
        topology,
        waves: publicWaves,
        allowedComponents: [...allowedSet],
        catalog: CATALOG_BY_TYPE,
    });
    ragPanel.hidden = !readiness.isAiWorkload;
    ragPanel.setAttribute('aria-label', t('Sẵn sàng AI / RAG', 'AI / RAG Readiness'));
    if (!readiness.isAiWorkload) {
        ragPanel.replaceChildren();
        return;
    }
    const m = readiness.metrics;
    const fmtInt = (value) => Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');
    const fmtRps = (value) => (Math.round((Number.isFinite(value) ? value : 0) * 10) / 10).toLocaleString('en-US');
    const title = el('h3', { class: 'cn-sd-rag-title', text: t('Sẵn sàng AI / RAG', 'AI / RAG Readiness') });
    const metrics = el('div', { class: 'cn-sd-rag-metrics' }, [
        el('span', { class: 'cn-sd-rag-metric', text: t('Ước tính theo đợt công khai', 'Public-wave estimate') }),
        el('span', { class: 'cn-sd-rag-metric', text: `${t('AI hiệu dụng', 'Effective AI')}: ${fmtRps(m.effectiveLlmRps)} RPS` }),
        el('span', { class: 'cn-sd-rag-metric', text: `${t('Token', 'Tokens')}: ${fmtInt(m.tokenDemandPerSec)} / ${fmtInt(m.tokenCapacityPerSec)} ${t('token/s', 'tok/s')}` }),
        el('span', { class: 'cn-sd-rag-metric', text: `${t('Cache ngữ nghĩa', 'Semantic cache')}: ${m.semanticHit > 0 ? t('BẬT (-52%)', 'ON (-52%)') : t('TẮT', 'OFF')}` }),
        el('span', { class: 'cn-sd-rag-metric', text: `${t('Định tuyến tầng', 'Tiered routing')}: ${m.tieredFactor < 1 ? t('BẬT (×0.70)', 'ON (×0.70)') : t('TẮT', 'OFF')}` }),
    ]);

    const checks = el('ul', { class: 'cn-sd-rag-checks' }, readiness.checks.map((check) => {
        let quickAdd = null;
        if (!check.ok) {
            if (check.id === 'vector_db' || check.id === 'llm_router') {
                const type = check.id;
                const hasNode = topology.nodes.some((n) => n.type === type);
                if (!hasNode && allowedSet.has(type)) {
                    quickAdd = el('button', {
                        type: 'button',
                        class: 'cn-button small',
                        'data-rag-add': type,
                        text: type === 'vector_db' ? t('+ Thêm Vector DB', '+ Add Vector DB') : t('+ Thêm LLM Router', '+ Add LLM Router'),
                        onclick: () => addNode(type, { wireFromApp: true }),
                    });
                } else if (hasNode && findReachableAppServerId()) {
                    quickAdd = el('button', {
                        type: 'button',
                        class: 'cn-button small',
                        'data-rag-add': type,
                        text: type === 'vector_db' ? t('+ Nối Vector DB', '+ Wire Vector DB') : t('+ Nối LLM Router', '+ Wire LLM Router'),
                        onclick: () => {
                            wireExistingTypeFromApp({
                                topology, type, appId: findReachableAppServerId(), reachable: reachableNodeIds(),
                                pushHistory, addEdge, emitChange, renderAll,
                            });
                        },
                    });
                }
            } else if (check.id === 'semantic_cache' && allowedSet.has('redis_cache')) {
                const hasRedis = topology.nodes.some((n) => n.type === 'redis_cache');
                quickAdd = !hasRedis
                    ? el('button', {
                          type: 'button',
                          class: 'cn-button small',
                          'data-rag-add': 'redis_cache',
                          text: t('+ Thêm Redis (semanticCache)', '+ Add Redis (semanticCache)'),
                          onclick: () => addNode('redis_cache', { config: { semanticCache: true, singleflightLock: true }, wireFromApp: true }),
                      })
                    : el('button', {
                          type: 'button',
                          class: 'cn-button small',
                          'data-rag-add': 'redis_cache',
                          text: t('+ Bật semanticCache & nối Redis', '+ Enable semanticCache & wire Redis'),
                          onclick: () => {
                              repairRedisConfigAndWire({
                                  topology, appId: findReachableAppServerId(), reachable: reachableNodeIds(),
                                  semanticCache: true, singleflightLock: true,
                                  pushHistory, addEdge, emitChange, renderAll,
                              });
                          },
                      });
            } else if (check.id === 'singleflight_lock' && allowedSet.has('redis_cache')) {
                const semanticCheck = readiness.checks.find((entry) => entry.id === 'semantic_cache');
                if (semanticCheck?.ok && topology.nodes.some((n) => n.type === 'redis_cache')) {
                    quickAdd = el('button', {
                        type: 'button',
                        class: 'cn-button small',
                        'data-rag-add': 'singleflight_lock',
                        text: t('+ Bật singleflightLock', '+ Enable singleflightLock'),
                        onclick: () => {
                            repairRedisConfigAndWire({
                                topology, appId: findReachableAppServerId(), reachable: reachableNodeIds(), singleflightLock: true,
                                pushHistory, addEdge, emitChange, renderAll,
                            });
                        },
                    });
                }
            }
        }
        return el('li', { class: `cn-sd-rag-check ${check.ok ? 'ok' : 'warn'}`, 'data-check': check.id }, [
            el('span', { class: 'cn-sd-rag-icon', 'aria-hidden': 'true', text: check.ok ? '✓' : check.required ? '!' : 'i' }),
            el('div', { class: 'cn-sd-rag-check-body' }, [
                el('div', { class: 'cn-sd-rag-check-row' }, [
                    el('span', { class: 'cn-sd-rag-check-label', text: t(check.label.vi, check.label.en) }),
                    quickAdd,
                ].filter(Boolean)),
                el('span', { class: 'cn-sd-rag-check-detail', text: t(check.detail.vi, check.detail.en) }),
            ]),
        ]);
    }));

    ragPanel.replaceChildren(title, metrics, checks);
}

export function renderGuidePopoverContent({ guidePopover, isGameLayout, t, onClose }) {
    guidePopover.setAttribute('aria-label', t('Hướng dẫn nhanh & phím tắt', 'Quick guide & shortcuts'));
    guidePopover.replaceChildren(
        el('div', { class: 'cn-sd-guide-head' }, [
            el('strong', { text: t('Cách chơi & Phím tắt', 'How to play & Shortcuts') }),
            el('button', {
                type: 'button',
                class: 'cn-sd-guide-close',
                'aria-label': t('Đóng hướng dẫn', 'Close guide'),
                text: '✕',
                onclick: onClose,
            }),
        ]),
        el('ol', { class: 'cn-sd-guide-steps' }, [
            el('li', { text: isGameLayout ? t('Kéo hoặc nhấp linh kiện trong bảng để đặt lên sơ đồ.', 'Drag or click a component in the Components panel to add it.') : t('Kéo hoặc nhấp linh kiện bên trái để đặt lên sơ đồ.', 'Drag or click components on the left to add them.') }),
            el('li', { text: t('Kéo từ chấm phải sang nút đích (hoặc bật Nối dây) để nối luồng.', 'Drag from the right port to a target node (or use Wire tool) to connect.') }),
            el('li', { text: t('Bấm Chạy để xem lưu lượng chạy và tìm nút sập đầu tiên.', 'Click Run to watch traffic flow and spot the first-failing node.') }),
            el('li', { text: t('Nâng tier, thêm cache/queue/replica trong ngân sách để đạt ★★★.', 'Scale tiers, add cache/queue/replicas within budget for ★★★.') }),
        ]),
        el('div', { class: 'cn-sd-guide-keys' }, [
            el('span', { text: `V · ${t('Chọn', 'Select')}` }),
            el('span', { text: `W · ${t('Nối dây', 'Wire')}` }),
            el('span', { text: `D · ${t('Nhân bản', 'Clone')}` }),
            el('span', { text: `F · ${t('Vừa khung', 'Fit')}` }),
            el('span', { text: `Ctrl + ${t('Cuộn', 'Scroll')} · Zoom` }),
            el('span', { text: `Ctrl+Z · ${t('Hoàn tác', 'Undo')}` }),
            el('span', { text: `Ctrl+Enter · ${t('Chạy', 'Run')}` }),
        ]),
    );
}
