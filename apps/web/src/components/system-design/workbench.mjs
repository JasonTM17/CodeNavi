import { starGlyphs, stringifyJson } from '../../core/state/state.mjs';
import { el } from '../../core/ui/dom.mjs';
import {
    autoLayoutTopology,
    computeTopologyCost,
    nextNonOverlappingPos,
    normalizeTopology,
    validateLocalTopology,
} from '../../domain/sysdesign/topology.mjs';
import { SYSDESIGN_CATALOG, CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { estimateRagReadiness, requiredTokensPerReq } from '../../domain/sysdesign/rag.mjs';
import { createSysDesignResults } from './verdict.mjs';
import { createSysDesignCanvas } from './canvas.mjs';
import { createSysDesignInspector } from './inspector.mjs';
import { createSysDesignPalette } from './palette.mjs';
import {
    CANVAS_W,
    CANVAS_H,
    MIN_SCALE,
    MAX_SCALE,
    clamp,
    createSysDesignViewHelpers,
} from './view-helpers.mjs';

const TOPOLOGY_CHECK_LABELS = Object.freeze({
    INVALID_TOPOLOGY_SCHEMA: ['Cấu trúc topology không hợp lệ.', 'The topology schema is invalid.'],
    NODE_LIMIT_EXCEEDED: ['Quá nhiều nút trong sơ đồ.', 'Too many nodes in the topology.'],
    EDGE_LIMIT_EXCEEDED: ['Quá nhiều kết nối trong sơ đồ.', 'Too many edges in the topology.'],
    INVALID_NODE_ID: ['Mã nút không hợp lệ.', 'A node ID is invalid.'],
    DUPLICATE_NODE_ID: ['Có nút trùng mã.', 'Two nodes share the same ID.'],
    UNKNOWN_COMPONENT: ['Có linh kiện không tồn tại.', 'The topology contains an unknown component.'],
    DISALLOWED_COMPONENT: [
        'Có linh kiện không được phép trong bài này.',
        'The topology uses a component that is not allowed in this problem.',
    ],
    INVALID_EDGE: ['Có kết nối không hợp lệ.', 'The topology contains an invalid edge.'],
});

export function createSysDesignWorkbench({ problem, getLocale, onChange, onRun, onSubmit, storageKey }) {
    const spec = problem.systemDesign || {};
    const sla = spec.sla || {};
    const hardBudget = Number(sla.hardBudgetUsd ?? sla.maxMonthlyCostUsd ?? 1000);
    const silverBudget = Number(sla.silverBudgetUsd ?? Math.round(hardBudget * 0.85));
    const goldBudget = Number(sla.goldBudgetUsd ?? Math.round(hardBudget * 0.65));
    const maxP99 = Number(sla.maxP99Ms ?? Math.round((sla.maxP95Ms || 200) * 2.5));
    const minAvail = Number(sla.minAvailability ?? (1 - (sla.maxErrorRate ?? 0.01)));
    const allowedSet = new Set(
        Array.isArray(spec.allowedComponents) && spec.allowedComponents.length
            ? spec.allowedComponents.map((c) => (typeof c === 'string' ? c : (c?.type || c?.kind || c?.id))).filter(Boolean)
            : SYSDESIGN_CATALOG.map((c) => c.type),
    );
    const publicWaves = Array.isArray(spec.publicWaves) ? spec.publicWaves : [];

    const t = (vi, en) => (getLocale() === 'en' ? en : vi);
    const { cfgLabel, tierLabelOf } = createSysDesignViewHelpers(t);

    let topology = normalizeTopology(spec.starterTopology || { nodes: [{ id: 'ingress', type: 'client_ingress' }], edges: [] });
    let positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
    let selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
    let wiringFromId = null;
    let jsonOpen = false;
    let lastPreview = null;
    let activeVerdict = null;
    let disposed = false;

    const layoutStorageKey = storageKey ? `${storageKey}:layout` : null;
    // Existing codenavi.layout.* mechanism: node positions stay at `<key>:layout` (unchanged
    // format), the canvas view transform gets the additive sibling `<key>:layout:view`.
    const viewStorageKey = storageKey ? `${storageKey}:layout:view` : null;
    try {
        const savedLayout = layoutStorageKey ? localStorage.getItem(layoutStorageKey) : null;
        if (savedLayout) {
            const parsedLayout = JSON.parse(savedLayout);
            if (parsedLayout && typeof parsedLayout === 'object') {
                positions = { ...positions, ...parsedLayout };
            }
        }
    } catch {}

    // view = { x, y, scale } — CSS transform applied to both stage layers (origin 0 0).
    const view = { x: 0, y: 0, scale: 1 };
    try {
        const savedView = viewStorageKey ? localStorage.getItem(viewStorageKey) : null;
        if (savedView) {
            const parsedView = JSON.parse(savedView);
            if (parsedView && Number.isFinite(parsedView.x) && Number.isFinite(parsedView.y) && Number.isFinite(parsedView.scale)) {
                view.x = parsedView.x;
                view.y = parsedView.y;
                view.scale = clamp(MIN_SCALE, MAX_SCALE, parsedView.scale);
            }
        }
    } catch {}

    function persistLayout() {
        try {
            if (layoutStorageKey) localStorage.setItem(layoutStorageKey, JSON.stringify(positions));
        } catch {}
    }

    function persistView() {
        try {
            if (viewStorageKey) localStorage.setItem(viewStorageKey, JSON.stringify(view));
        } catch {}
    }

    const budgetFill = el('div', { class: 'cn-sd-budget-fill' });
    const budgetText = el('span', { class: 'cn-sd-budget-text' });
    const budgetStarBadge = el('span', { class: 'cn-sd-star-badge' });
    const goldPct = Math.min(98, Math.max(5, (goldBudget / Math.max(1, hardBudget)) * 100));
    const silverPct = Math.min(99, Math.max(goldPct + 2, (silverBudget / Math.max(1, hardBudget)) * 100));

    const budgetTitle = el('strong', { text: t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter') });
    const goldMarker = el('span', {
        class: 'cn-sd-marker gold',
        style: `left:${goldPct}%`,
        title: t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`),
        text: `★★★ $${goldBudget}`,
    });
    const silverMarker = el('span', {
        class: 'cn-sd-marker silver',
        style: `left:${silverPct}%`,
        title: t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`),
        text: `★★☆ $${silverBudget}`,
    });
    const budgetBar = el('div', { class: 'cn-sd-budget-bar', role: 'region', 'aria-label': t('Ngân sách hàng tháng', 'Monthly budget') }, [
        el('div', { class: 'cn-sd-budget-head' }, [budgetTitle, budgetText, budgetStarBadge]),
        el('div', { class: 'cn-sd-budget-track' }, [budgetFill, goldMarker, silverMarker]),
    ]);

    const slaErrorPill = el('span', {
        class: 'cn-sd-sla-pill',
        text: `${t('Lỗi ≤', 'Err ≤')} ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`,
    });
    const slaAvailPill = el('span', {
        class: 'cn-sd-sla-pill',
        text: `${t('Khả dụng ≥', 'Avail ≥')} ${(minAvail * 100).toFixed(1)}%`,
    });
    const slaCapPill = el('span', {
        class: 'cn-sd-sla-pill',
        text: `${t('Trần ≤', 'Cap ≤')} $${hardBudget}/${t('tháng', 'mo')}`,
    });
    const slaStrip = el('div', { class: 'cn-sd-sla-pills' }, [
        el('span', { class: 'cn-sd-sla-pill', text: `p95 ≤ ${sla.maxP95Ms ?? '-'}ms` }),
        el('span', { class: 'cn-sd-sla-pill', text: `p99 ≤ ${maxP99}ms` }),
        slaErrorPill,
        slaAvailPill,
        slaCapPill,
    ]);

    const ragPanel = el('section', {
        class: 'cn-sd-rag-panel',
        role: 'region',
        'aria-label': t('Sẵn sàng AI / RAG', 'AI / RAG Readiness'),
        hidden: true,
    });

    const worldBest = el('span', {
        class: 'cn-sd-best-stars',
        text: `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`,
    });
    const worldHeader = el('div', { class: 'cn-sd-header' }, [
        el('div', { class: 'cn-sd-world-row' }, [
            el('span', { class: 'cn-sd-world-pill', text: spec.worldTitle || spec.world || 'System Design' }),
            worldBest,
        ]),
        slaStrip,
        budgetBar,
        ragPanel,
    ]);

    let paletteSection = createSysDesignPalette({ t, allowedSet, addNode });

    const canvasView = createSysDesignCanvas({
        t,
        view,
        tierLabelOf,
        getTopology: () => topology,
        getPositions: () => positions,
        getSelectedNodeId: () => selectedNodeId,
        getWiringFromId: () => wiringFromId,
        setWiringFromId: (nodeId) => { wiringFromId = nodeId; },
        getLastPreview: () => lastPreview,
        getActiveVerdict: () => activeVerdict,
        setSelectedNodeId: (nodeId) => { selectedNodeId = nodeId; },
        isDisposed: () => disposed,
        getRoot: () => root,
        persistLayout,
        persistView,
        toggleEdge,
        renderAll,
        renderInspector,
    });
    const { wiringBanner, kbdHint, stage, applyView, refreshLabels: refreshCanvasLabels, renderCanvas } = canvasView;

    const jsonEditor = el('textarea', {
        class: 'cn-sd-json-area',
        spellcheck: false,
        'aria-label': t('Topology JSON', 'Topology JSON'),
        'aria-describedby': 'cn-sd-json-err',
    });
    // A11: JSON parse/schema errors are announced assertively and wired to the textarea.
    const jsonError = el('p', { class: 'cn-sd-json-err', hidden: true, role: 'alert', id: 'cn-sd-json-err' });
    const jsonApplyBtn = el('button', {
        type: 'button',
        class: 'cn-button small primary',
        text: t('Áp dụng JSON', 'Apply JSON'),
        onclick: () => applyRawJson(jsonEditor.value),
    });
    const jsonWrap = el('div', { class: 'cn-sd-json-wrap', hidden: true }, [
        jsonEditor,
        el('div', { class: 'cn-sd-json-actions' }, [jsonApplyBtn, jsonError]),
    ]);

    const autoLayoutBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: t('Sắp xếp tự động', 'Auto layout'),
        onclick: () => {
            positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            persistLayout();
            renderCanvas();
        },
    });
    const resetStarterBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        text: t('Khôi phục mẫu đầu', 'Reset starter'),
        onclick: () => {
            topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
            positions = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            wiringFromId = null;
            lastPreview = null;
            activeVerdict = null;
            persistLayout();
            emitChange();
            renderAll();
        },
    });
    const jsonToggleBtn = el('button', {
        type: 'button',
        class: 'cn-button small',
        'data-action': 'toggle-json',
        text: t('Xem Topology JSON', 'View Topology JSON'),
        title: t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard'),
        onclick: () => {
            jsonOpen = !jsonOpen;
            jsonWrap.hidden = !jsonOpen;
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
        },
    });
    const canvasToolbar = el('div', { class: 'cn-sd-toolbar' }, [autoLayoutBtn, resetStarterBtn, jsonToggleBtn]);

    const inspectorView = createSysDesignInspector({
        t,
        cfgLabel,
        tierLabelOf,
        getTopology: () => topology,
        getSelectedNodeId: () => selectedNodeId,
        getRequiredTokens: () => requiredTokensPerReq(publicWaves),
        emitChange,
        renderCanvas: () => renderCanvas(),
        deleteNode,
        toggleEdge,
    });
    const inspector = inspectorView.element;

    function renderInspector() {
        inspectorView.render();
    }

    const canvasAndInspector = el('div', { class: 'cn-sd-main-grid' }, [
        el('div', { class: 'cn-sd-canvas-col' }, [
            canvasToolbar,
            wiringBanner,
            kbdHint,
            stage,
            jsonWrap,
        ]),
        inspector,
    ]);

    const root = el('div', { class: 'cn-sd-workbench' }, [
        worldHeader,
        paletteSection,
        canvasAndInspector,
    ]);

    function renderRagPanel() {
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
            el('span', {
                class: 'cn-sd-rag-metric',
                text: t('Ước tính theo đợt công khai', 'Public-wave estimate'),
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('AI hiệu dụng', 'Effective AI')}: ${fmtRps(m.effectiveLlmRps)} RPS`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Token', 'Tokens')}: ${fmtInt(m.tokenDemandPerSec)} / ${fmtInt(m.tokenCapacityPerSec)} ${t('token/s', 'tok/s')}`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Cache ngữ nghĩa', 'Semantic cache')}: ${m.semanticHit > 0 ? t('BẬT (-52%)', 'ON (-52%)') : t('TẮT', 'OFF')}`,
            }),
            el('span', {
                class: 'cn-sd-rag-metric',
                text: `${t('Định tuyến tầng', 'Tiered routing')}: ${m.tieredFactor < 1 ? t('BẬT (×0.70)', 'ON (×0.70)') : t('TẮT', 'OFF')}`,
            }),
        ]);

        const checks = el('ul', { class: 'cn-sd-rag-checks' }, readiness.checks.map((check) => {
            let quickAdd = null;
            if (!check.ok) {
                if (check.id === 'vector_db' || check.id === 'llm_router') {
                    const type = check.id;
                    const hasNode = topology.nodes.some((n) => n.type === type);
                    if (!hasNode) {
                        if (allowedSet.has(type)) {
                            const labelText = type === 'vector_db'
                                ? t('+ Thêm Vector DB', '+ Add Vector DB')
                                : t('+ Thêm LLM Router', '+ Add LLM Router');
                            quickAdd = el('button', {
                                type: 'button',
                                class: 'cn-button small',
                                'data-rag-add': type,
                                text: labelText,
                                onclick: () => addNode(type, { wireFromApp: true }),
                            });
                        }
                    } else if (findReachableAppServerId()) {
                        const labelText = type === 'vector_db'
                            ? t('+ Nối Vector DB', '+ Wire Vector DB')
                            : t('+ Nối LLM Router', '+ Wire LLM Router');
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': type,
                            text: labelText,
                            onclick: () => {
                                if (wireExistingTypeFromApp(type)) {
                                    emitChange();
                                    renderAll();
                                }
                            },
                        });
                    }
                } else if (check.id === 'semantic_cache' && allowedSet.has('redis_cache')) {
                    const hasRedis = topology.nodes.some((n) => n.type === 'redis_cache');
                    if (!hasRedis) {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'redis_cache',
                            text: t('+ Thêm Redis (semanticCache)', '+ Add Redis (semanticCache)'),
                            onclick: () =>
                                addNode('redis_cache', {
                                    config: { semanticCache: true, singleflightLock: true },
                                    wireFromApp: true,
                                }),
                        });
                    } else {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'redis_cache',
                            text: t('+ Bật semanticCache & nối Redis', '+ Enable semanticCache & wire Redis'),
                            onclick: () => {
                                if (repairRedisConfigAndWire({ semanticCache: true, singleflightLock: true })) {
                                    emitChange();
                                    renderAll();
                                }
                            },
                        });
                    }
                } else if (check.id === 'singleflight_lock' && allowedSet.has('redis_cache')) {
                    const semanticCheck = readiness.checks.find((entry) => entry.id === 'semantic_cache');
                    if (semanticCheck?.ok && topology.nodes.some((n) => n.type === 'redis_cache')) {
                        quickAdd = el('button', {
                            type: 'button',
                            class: 'cn-button small',
                            'data-rag-add': 'singleflight_lock',
                            text: t('+ Bật singleflightLock', '+ Enable singleflightLock'),
                            onclick: () => {
                                if (repairRedisConfigAndWire({ singleflightLock: true })) {
                                    emitChange();
                                    renderAll();
                                }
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

    function emitChange() {
        updateBudget();
        renderRagPanel();
        if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
        onChange?.(stringifyJson(topology, 2));
    }

    function updateBudget(overrideTotalUsd) {
        const infraUsd = computeTopologyCost(topology);
        const totalUsd = Number.isFinite(overrideTotalUsd) ? overrideTotalUsd : infraUsd;
        const pct = Math.min(100, Math.round((totalUsd / Math.max(1, hardBudget)) * 100));
        budgetFill.style.width = `${pct}%`;
        budgetFill.className = 'cn-sd-budget-fill';
        let starLabel = t('★★★ Vàng', '★★★ Gold');
        if (totalUsd > hardBudget) {
            budgetFill.classList.add('over');
            starLabel = t('Vượt ngân sách', 'Over budget');
        } else if (totalUsd > silverBudget) {
            budgetFill.classList.add('bronze');
            starLabel = t('★☆☆ Cứng', '★☆☆ Hard');
        } else if (totalUsd > goldBudget) {
            budgetFill.classList.add('silver');
            starLabel = t('★★☆ Bạc', '★★☆ Silver');
        } else {
            budgetFill.classList.add('gold');
        }
        const aiExtra = Number.isFinite(overrideTotalUsd) && overrideTotalUsd > infraUsd + 0.01
            ? ` (${t('hạ tầng', 'infra')} $${infraUsd} + AI $${Math.round((overrideTotalUsd - infraUsd) * 100) / 100})`
            : '';
        budgetText.textContent = `$${totalUsd} / $${hardBudget}${aiExtra}`;
        budgetStarBadge.textContent = starLabel;
    }

    function reachableNodeIds() {
        const ids = new Set(topology.nodes.map((n) => String(n.id)));
        const starts = topology.nodes
            .filter((n) => n.type === 'client_ingress')
            .map((n) => String(n.id));
        if (starts.length === 0) return ids;
        const adj = new Map(topology.nodes.map((n) => [String(n.id), []]));
        for (const edge of topology.edges) {
            const from = String(edge.from);
            const to = String(edge.to);
            if (adj.has(from) && adj.has(to)) adj.get(from).push(to);
        }
        const seen = new Set(starts);
        const queue = [...starts];
        while (queue.length > 0) {
            const cur = queue.shift();
            for (const next of adj.get(cur) || []) {
                if (!seen.has(next)) {
                    seen.add(next);
                    queue.push(next);
                }
            }
        }
        return seen;
    }

    function findReachableAppServerId() {
        const reachable = reachableNodeIds();
        const apps = topology.nodes.filter((n) => n.type === 'app_server' && reachable.has(String(n.id)));
        const preferred = apps.find((n) => String(n.id) === 'app');
        if (preferred) return String(preferred.id);
        return apps.length > 0 ? String(apps[0].id) : null;
    }

    function addWireEdge(fromId, toId) {
        if (!fromId || !toId || fromId === toId) return;
        if (topology.edges.some((e) => String(e.from) === String(fromId) && String(e.to) === String(toId))) return;
        topology.edges.push({ from: fromId, to: toId });
    }

    function wireExistingTypeFromApp(type) {
        const appId = findReachableAppServerId();
        if (!appId) return false;
        const reachable = reachableNodeIds();
        let changed = false;
        for (const node of topology.nodes) {
            if (node.type !== type) continue;
            const nodeId = String(node.id);
            if (reachable.has(nodeId)) continue;
            if (!topology.edges.some((e) => String(e.from) === appId && String(e.to) === nodeId)) {
                topology.edges.push({ from: appId, to: nodeId });
                changed = true;
            }
        }
        return changed;
    }

    function repairRedisConfigAndWire({ semanticCache = false, singleflightLock = false } = {}) {
        const appId = findReachableAppServerId();
        let changed = false;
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
            if (configChanged) {
                node.config = nextConfig;
                changed = true;
            }
            if (appId) {
                const nodeId = String(node.id);
                const reachable = reachableNodeIds();
                if (
                    !reachable.has(nodeId) &&
                    !topology.edges.some((e) => String(e.from) === appId && String(e.to) === nodeId)
                ) {
                    topology.edges.push({ from: appId, to: nodeId });
                    changed = true;
                }
            }
        }
        return changed;
    }

    function addNode(type, options = {}) {
        if (!allowedSet.has(type)) return;
        const baseId = type.replace(/_(server|pooler|cache|queue|db|index|storage|router|balancer|gateway|waf|cdn|ingress)$/, '') || type;
        const existingIds = new Set(topology.nodes.map((n) => n.id));
        let idx = 1;
        let id = `${baseId}_${idx}`;
        while (existingIds.has(id)) {
            idx++;
            id = `${baseId}_${idx}`;
        }
        const def = CATALOG_BY_TYPE[type] || { defaultConfig: {}, category: '' };
        const configOverride =
            options && typeof options === 'object' && options.config && typeof options.config === 'object'
                ? options.config
                : null;
        const config = { ...(def.defaultConfig || {}), ...(configOverride || {}) };
        const newNode = {
            id,
            type,
            tier: 't1_starter',
            replicas: 1,
            ...(Object.keys(config).length ? { config } : {}),
        };
        topology.nodes.push(newNode);
        if (options && typeof options === 'object' && options.wireFromApp) {
            const appId = findReachableAppServerId();
            if (appId) addWireEdge(appId, id);
        }
        const preferredX = def.category === 'edge' ? 160 : def.category === 'compute' ? 360 : 580;
        positions[id] = nextNonOverlappingPos(positions, preferredX, 90, CANVAS_W, CANVAS_H);
        selectedNodeId = id;
        persistLayout();
        emitChange();
        renderAll();
    }

    function deleteNode(nodeId) {
        const node = topology.nodes.find((n) => n.id === nodeId);
        if (!node) return;
        const ingressCount = topology.nodes.filter((n) => n.type === 'client_ingress').length;
        if (node.type === 'client_ingress' && ingressCount <= 1) return;
        topology.nodes = topology.nodes.filter((n) => n.id !== nodeId);
        topology.edges = topology.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
        delete positions[nodeId];
        if (wiringFromId === nodeId) wiringFromId = null;
        if (selectedNodeId === nodeId) {
            selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
        }
        persistLayout();
        emitChange();
        renderAll();
    }

    function toggleEdge(fromId, toId) {
        if (!fromId || !toId || fromId === toId) return;
        const idx = topology.edges.findIndex((e) => e.from === fromId && e.to === toId);
        if (idx >= 0) topology.edges.splice(idx, 1);
        else topology.edges.push({ from: fromId, to: toId });
        wiringFromId = null;
        emitChange();
        renderAll();
    }

    function showJsonError(message) {
        jsonError.hidden = false;
        jsonError.textContent = message;
        jsonEditor.setAttribute('aria-invalid', 'true');
    }

    function clearJsonError() {
        jsonError.hidden = true;
        jsonEditor.removeAttribute('aria-invalid');
    }

    function applyRawJson(raw) {
        try {
            const parsed = JSON.parse(raw);
            const normalized = normalizeTopology(parsed);
            const check = validateLocalTopology(normalized, spec.allowedComponents);
            if (!check.valid) {
                const label = TOPOLOGY_CHECK_LABELS[check.code];
                showJsonError(
                    `${t('Lỗi cấu trúc:', 'Schema error:')} ${
                        label ? t(label[0], label[1]) : t('Sơ đồ chưa hợp lệ.', 'The topology is invalid.')
                    }`,
                );
                return false;
            }
            clearJsonError();
            topology = normalized;
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            emitChange();
            renderAll();
            return true;
        } catch {
            showJsonError(t('JSON không hợp lệ.', 'Malformed JSON.'));
            return false;
        }
    }

    function renderAll() {
        updateBudget(lastPreview?.monthlyCostUsd);
        renderRagPanel();
        renderCanvas();
        renderInspector();
    }

    /** Relabel localized chrome in place without resetting topology/layout/draft. */
    function refresh() {
        if (disposed) return;
        budgetTitle.textContent = t('Ngân sách hạ tầng hàng tháng', 'Monthly Budget Meter');
        budgetBar.setAttribute('aria-label', t('Ngân sách hàng tháng', 'Monthly budget'));
        goldMarker.title = t(`Vàng ★★★ ≤ $${goldBudget}`, `Gold ★★★ ≤ $${goldBudget}`);
        silverMarker.title = t(`Bạc ★★☆ ≤ $${silverBudget}`, `Silver ★★☆ ≤ $${silverBudget}`);
        slaErrorPill.textContent = `${t('Lỗi ≤', 'Err ≤')} ${((sla.maxErrorRate ?? 0.01) * 100).toFixed(1)}%`;
        slaAvailPill.textContent = `${t('Khả dụng ≥', 'Avail ≥')} ${(minAvail * 100).toFixed(1)}%`;
        slaCapPill.textContent = `${t('Trần ≤', 'Cap ≤')} $${hardBudget}/${t('tháng', 'mo')}`;
        worldBest.textContent = `${t('Kỷ lục:', 'Best:')} ${starGlyphs(problem.bestStars || 0)}`;
        autoLayoutBtn.textContent = t('Sắp xếp tự động', 'Auto layout');
        resetStarterBtn.textContent = t('Khôi phục mẫu đầu', 'Reset starter');
        jsonToggleBtn.textContent = t('Xem Topology JSON', 'View Topology JSON');
        jsonToggleBtn.title = t('Mở khung JSON để chỉnh topology bằng bàn phím', 'Open the JSON editor to edit the topology by keyboard');
        jsonEditor.setAttribute('aria-label', t('Topology JSON', 'Topology JSON'));
        jsonApplyBtn.textContent = t('Áp dụng JSON', 'Apply JSON');

        const active = document.activeElement;
        const activeComp =
            active && paletteSection.contains(active) ? active.getAttribute('data-component') : null;
        const nextPalette = createSysDesignPalette({ t, allowedSet, addNode });
        paletteSection.replaceWith(nextPalette);
        paletteSection = nextPalette;
        if (activeComp) {
            const match = Array.from(nextPalette.querySelectorAll('[data-component]')).find(
                (btn) => btn.getAttribute('data-component') === activeComp && !btn.disabled,
            );
            match?.focus({ preventScroll: true });
        }

        refreshCanvasLabels();
        updateBudget(lastPreview?.monthlyCostUsd);
        renderRagPanel();
        renderCanvas();
        renderInspector();
    }

    const results = createSysDesignResults({
        t,
        getLocale,
        getTopology: () => topology,
        setPreview: (preview, verdict) => {
            lastPreview = preview;
            activeVerdict = verdict;
        },
        refresh: () => {
            renderCanvas();
            renderInspector();
        },
        updateBudget,
        selectNode: (nodeId) => {
            selectedNodeId = nodeId;
            renderCanvas();
            renderInspector();
        },
        sla: {
            maxP95Ms: sla.maxP95Ms,
            minAvail,
            hardBudgetUsd: hardBudget,
            silverBudgetUsd: silverBudget,
            goldBudgetUsd: goldBudget,
        },
        getPublicWaves: () => publicWaves,
        getAllowedComponents: () => [...allowedSet],
    });

    root.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && e.target !== jsonEditor) {
            e.preventDefault();
            if (e.shiftKey) onSubmit?.();
            else onRun?.();
        }
    });

    applyView();
    renderAll();

    return {
        root,
        getValue: () => stringifyJson(topology, 2),
        setValue: (raw) => {
            try {
                const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
                topology = normalizeTopology(parsed);
            } catch {
                topology = normalizeTopology(spec.starterTopology || { nodes: [], edges: [] });
            }
            const auto = autoLayoutTopology(topology, CANVAS_W, CANVAS_H);
            const nextPos = {};
            for (const n of topology.nodes) nextPos[n.id] = positions[n.id] || auto[n.id] || { x: 80, y: 80 };
            positions = nextPos;
            if (!topology.nodes.some((n) => n.id === selectedNodeId)) {
                selectedNodeId = topology.nodes.find((n) => n.type !== 'client_ingress')?.id || topology.nodes[0]?.id || null;
            }
            lastPreview = null;
            activeVerdict = null;
            if (jsonOpen) jsonEditor.value = stringifyJson(topology, 2);
            renderAll();
        },
        layout: () => {
            applyView();
            renderCanvas();
        },
        refresh,
        renderSimulationResult: (container, record) => results.renderSimulationResult(container, record),
        dispose() {
            disposed = true;
            canvasView.dispose();
            results.dispose();
        },
    };
}
