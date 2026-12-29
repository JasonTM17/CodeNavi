import { el, svgEl } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { edgeKeyOf, nodeMonthlyCost } from '../../domain/sysdesign/topology.mjs';
import {
    CONFIG_HELP,
    EDGE_KINDS,
    EDGE_KIND_META,
    RETRY_OPTION_LABELS,
    SHARD_QUALITY_LABELS,
} from '../../domain/sysdesign/labels.mjs';
import { RAG_TIERED_TOKEN_FACTOR } from '../../domain/sysdesign/rag.mjs';
import { componentIconSvg } from './node-shapes.mjs';

const fmtInt = (value) => Math.round(Number.isFinite(value) ? value : 0).toLocaleString('en-US');

// Only these component types read `config.standbyMultiAz` in the simulator's
// azFactorFor() failover path; exposing the paid toggle elsewhere would mislead.
const MULTI_AZ_TYPES = new Set([
    'load_balancer',
    'app_server',
    'worker_pool',
    'redis_cache',
    'message_queue',
    'primary_db',
    'sharded_db',
    'vector_db',
    'llm_router',
]);

/** Shorter, single-language captions for the verbose/mixed config help entries. */
const CONCISE_HELP = Object.freeze({
    retryPolicy: {
        vi: 'Không thử lại; lùi theo mũ an toàn khi lỗi; thử ngay dễ khuếch đại lỗi.',
        en: 'No retry; exponential backoff recovers safely; immediate retry amplifies errors.',
    },
    circuitBreaker: {
        vi: 'Lỗi downstream trên 35% sẽ giảm khuếch đại retry về 1× để chặn bão retry.',
        en: 'Downstream errors above 35% cap retry amplification at 1× to stop a retry storm.',
    },
    shardKeyQuality: {
        vi: 'Cân bằng chia đều tải; khóa nóng dồn tải vào một shard.',
        en: 'Balanced spreads load evenly; a hot key rams traffic into one shard.',
    },
});

function wireSwatch(kind) {
    return svgEl('svg', {
        viewBox: '0 0 32 10',
        width: '32',
        height: '10',
        class: `cn-sd-wire-swatch is-kind-${kind}`,
        'aria-hidden': 'true',
    }, [
        svgEl('line', { x1: '1', y1: '5', x2: '26', y2: '5', class: 'cn-sd-wire-swatch-line' }),
        svgEl('polygon', { points: '25,2 31,5 25,8', class: 'cn-sd-wire-swatch-head' }),
    ]);
}

/** Node & Wire (Edge) inspector rendering and control events; topology mutations stay in the workbench. */
export function createSysDesignInspector({
    t,
    cfgLabel,
    tierLabelOf,
    getTopology,
    getSelectedNodeId,
    getSelectedEdgeKey = () => null,
    getRequiredTokens = () => 1500,
    emitChange,
    renderCanvas,
    deleteNode,
    duplicateNode = () => {},
    startWireFromNode = () => {},
    selectNodeById = () => {},
    selectEdgeByKey = () => {},
    updateEdge = () => {},
    reverseEdge = () => {},
    deleteEdgeByKey = () => {},
    toggleEdge,
}) {
    const inspector = el('aside', {
        class: 'cn-sd-inspector',
        'aria-label': t('Cấu hình nút', 'Node inspector'),
    });

    function renderEdgeInspector(topology, edgeKey) {
        const edge = topology.edges.find((e) => edgeKeyOf(e) === edgeKey);
        if (!edge) return false;
        const kind = EDGE_KINDS.includes(edge.kind) ? edge.kind : 'sync';
        const meta = EDGE_KIND_META[kind] || EDGE_KIND_META.sync;
        const fromNode = topology.nodes.find((n) => n.id === edge.from);
        const toNode = topology.nodes.find((n) => n.id === edge.to);
        const weight = Number.isFinite(Number(edge.weight)) ? Number(edge.weight) : 1;

        inspector.setAttribute('aria-label', t('Cấu hình đường dây', 'Wire inspector'));

        const weightReadout = el('strong', { text: `${weight.toFixed(1)}×` });
        const weightInput = el('input', {
            type: 'range',
            min: '0.1',
            max: '5.0',
            step: '0.1',
            value: String(weight),
            'aria-label': t('Trọng số lưu lượng (weight)', 'Traffic weight'),
            'data-focus-key': 'edge-weight',
        });
        weightInput.addEventListener('input', () => {
            weightReadout.textContent = `${Number(weightInput.value).toFixed(1)}×`;
        });
        weightInput.addEventListener('change', () => {
            const val = Number(weightInput.value);
            updateEdge(edgeKey, { weight: Math.abs(val - 1) < 0.01 ? undefined : val });
        });

        const kindButtons = EDGE_KINDS.map((k) => {
            const kMeta = EDGE_KIND_META[k];
            const active = k === kind;
            return el('button', {
                type: 'button',
                class: `cn-sd-kind-btn is-kind-${k}${active ? ' active' : ''}`,
                'data-edge-kind-option': k,
                'aria-pressed': String(active),
                onclick: () => {
                    if (k !== kind) updateEdge(edgeKey, { kind: k });
                },
            }, [
                wireSwatch(k),
                el('span', { class: 'cn-sd-kind-btn-label', text: t(kMeta.vi, kMeta.en) }),
            ]);
        });

        inspector.replaceChildren(
            el('div', { class: 'cn-sd-insp-head' }, [
                el('div', {}, [
                    el('h3', { text: t('Đường dây kết nối', 'Wire connection') }),
                    el('span', { class: 'cn-sd-insp-edge-meta' }, [
                        componentIconSvg(fromNode?.type || 'app_server', 12),
                        el('span', { text: `${edge.from} → ` }),
                        componentIconSvg(toNode?.type || 'app_server', 12),
                        el('span', { text: edge.to }),
                    ]),
                ]),
                el('button', {
                    type: 'button',
                    class: 'cn-button small danger',
                    'data-action': 'delete-edge',
                    text: t('Xóa dây', 'Delete'),
                    onclick: () => deleteEdgeByKey(edgeKey),
                }),
            ]),
            el('div', { class: 'cn-sd-field' }, [
                el('span', { text: t('Loại đường dây', 'Wire type') }),
                el('div', { class: 'cn-sd-kind-grid', role: 'group', 'aria-label': t('Chọn loại đường dây', 'Select wire type') }, kindButtons),
                el('p', {
                    class: 'cn-sd-kind-desc',
                    text: t(meta.descVi, meta.descEn),
                }),
            ]),
            el('label', { class: 'cn-sd-field' }, [
                el('span', { class: 'cn-sd-range-head' }, [
                    el('span', { text: t('Trọng số lưu lượng', 'Traffic weight') }),
                    weightReadout,
                ]),
                weightInput,
                el('small', {
                    class: 'cn-sd-help',
                    text: t(
                        'Điều chỉnh tỉ trọng phân phối khi một nút có nhiều đường ra (0.1× – 5.0×).',
                        'Adjusts relative routing share when a node has multiple outgoing edges (0.1× – 5.0×).',
                    ),
                }),
            ]),
            el('div', { class: 'cn-sd-wire-actions' }, [
                el('button', {
                    type: 'button',
                    class: 'cn-button small',
                    'data-action': 'reverse-edge',
                    text: t('⇄ Đảo chiều', '⇄ Reverse'),
                    onclick: () => reverseEdge(edgeKey),
                }),
                el('button', {
                    type: 'button',
                    class: 'cn-button small',
                    text: `${t('Tới', 'Go to')} ${edge.from}`,
                    onclick: () => selectNodeById(edge.from),
                }),
                el('button', {
                    type: 'button',
                    class: 'cn-button small',
                    text: `${t('Tới', 'Go to')} ${edge.to}`,
                    onclick: () => selectNodeById(edge.to),
                }),
            ]),
        );
        return true;
    }

    function render() {
        const topology = getTopology();
        const selectedEdgeKey = getSelectedEdgeKey();
        if (selectedEdgeKey && renderEdgeInspector(topology, selectedEdgeKey)) {
            return;
        }
        inspector.setAttribute('aria-label', t('Cấu hình nút', 'Node inspector'));
        const selectedNodeId = getSelectedNodeId();
        const node = topology.nodes.find((n) => n.id === selectedNodeId);
        // Mutations re-render the panel; preserve keyboard focus on the equivalent control.
        const previousActive = typeof document !== 'undefined' ? document.activeElement : null;
        const restoreKey =
            previousActive && inspector.contains(previousActive)
                ? previousActive.getAttribute?.('data-focus-key') ||
                  previousActive.closest?.('[data-focus-key]')?.getAttribute('data-focus-key') ||
                  null
                : null;
        if (!node) {
            inspector.replaceChildren(
                el('div', { class: 'cn-sd-inspector-empty' }, [
                    el('h3', { text: t('Thanh cấu hình', 'Inspector') }),
                    el('p', {
                        text: t(
                            'Nhấp một khối để chỉnh tier, replicas, thông số — hoặc nhấp một đường dây để đổi loại (Sync, Async, Read, Write, Static, Failover).',
                            'Click a block to tune tier, replicas & reliability — or click a wire to change its type (Sync, Async, Read, Write, Static, Failover).',
                        ),
                    }),
                ]),
            );
            return;
        }
        const def = CATALOG_BY_TYPE[node.type];
        // Selecting a node must not mutate the submitted topology.
        const cfg = node.config ?? {};
        const setConfig = (key, value) => {
            cfg[key] = value;
            node.config = cfg;
        };
        const tier = node.tier || 't1_starter';
        const replicas = node.replicas ?? 1;
        const cost = nodeMonthlyCost(node);
        const capRps = (def?.tiers?.[tier]?.capacityRps || 0) * replicas;

        const helpId = (key) => `cn-sd-help-${node.id}-${key}`.replace(/[^a-zA-Z0-9_-]/g, '-');
        const helpTextFor = (key) => {
            const entry = CONCISE_HELP[key] || CONFIG_HELP[key];
            return entry ? t(entry.vi, entry.en) : '';
        };
        const describedBy = (key) => (CONFIG_HELP[key] ? { 'aria-describedby': helpId(key) } : {});
        const helpNode = (key) => {
            const text = helpTextFor(key);
            return text ? el('small', { class: 'cn-sd-help', id: helpId(key), title: key, text }) : null;
        };

        const mutate = () => {
            emitChange();
            renderCanvas();
            render();
        };

        const tierSelect = el('select', {
            class: 'cn-select',
            'aria-label': t('Cấu hình tier', 'Node tier'),
            'data-focus-key': 'tier',
            onchange: (e) => {
                node.tier = e.target.value;
                mutate();
            },
        }, ['t1_starter', 't2_standard', 't3_scale', 't4_enterprise'].map((tid) => {
            const specTier = def.tiers[tid];
            const tokenCap = Number(specTier.tokenCapacityPerSec);
            const tokenPart = Number.isFinite(tokenCap) && tokenCap > 0
                ? ` · ${fmtInt(tokenCap)} ${t('token/s', 'tok/s')}`
                : '';
            return el('option', {
                value: tid,
                selected: tier === tid,
                text: `${tierLabelOf(tid)} ($${specTier.monthlyCostUsd}/mo · ${fmtInt(specTier.capacityRps)} RPS${tokenPart})`,
            });
        }));

        const minusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Giảm replica', 'Decrease replicas'),
            'data-focus-key': 'replicas-minus',
            'data-focus-fallback': 'replicas-plus',
            text: '−',
            disabled: replicas <= 1 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.max(1, replicas - 1);
                mutate();
            },
        });
        const plusBtn = el('button', {
            type: 'button',
            class: 'cn-button small',
            'aria-label': t('Tăng replica', 'Increase replicas'),
            'data-focus-key': 'replicas-plus',
            'data-focus-fallback': 'replicas-minus',
            text: '+',
            disabled: replicas >= 32 || node.type === 'client_ingress',
            onclick: () => {
                node.replicas = Math.min(32, replicas + 1);
                mutate();
            },
        });
        const replicaControl = el('div', { class: 'cn-sd-stepper' }, [
            minusBtn,
            el('span', { class: 'cn-sd-stepper-val', text: String(replicas), 'data-testid': 'replica-count' }),
            plusBtn,
        ]);

        const controls = [
            el('div', { class: 'cn-sd-insp-head' }, [
                el('div', {}, [
                    el('h3', { class: 'cn-sd-insp-node-title' }, [
                        el('span', { class: `cn-sd-comp-icon is-${def.category}`, 'aria-hidden': 'true' }, [
                            componentIconSvg(node.type, 14),
                        ]),
                        el('span', { class: 'cn-sd-insp-node-name', text: t(def.viTitle, def.title) }),
                        el('span', { class: 'cn-sd-insp-node-id', text: node.id }),
                    ]),
                    el('span', { class: 'cn-result-meta', text: `$${cost}/mo · ${capRps.toLocaleString()} RPS` }),
                ]),
                el('div', { class: 'cn-sd-insp-head-actions' }, [
                    node.type !== 'client_ingress'
                        ? el('button', {
                              type: 'button',
                              class: 'cn-button small',
                              'data-action': 'duplicate-node',
                              title: t('Nhân bản khối này', 'Duplicate this block'),
                              text: t('Nhân bản', 'Clone'),
                              'data-focus-key': 'duplicate-node',
                              onclick: () => duplicateNode(node.id),
                          })
                        : null,
                    el('button', {
                        type: 'button',
                        class: 'cn-button small danger',
                        text: t('Xóa nút', 'Delete'),
                        'data-focus-key': 'delete-node',
                        disabled: node.type === 'client_ingress' && topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1,
                        onclick: () => deleteNode(node.id),
                    }),
                ].filter(Boolean)),
            ]),
            el('label', { class: 'cn-sd-field' }, [
                el('span', { text: t('Cấp tài nguyên', 'Instance tier') }),
                tierSelect,
            ]),
            node.type !== 'client_ingress'
                ? el('div', { class: 'cn-sd-field' }, [
                      el('span', { text: t('Số bản sao (1–32)', 'Replicas (1–32)') }),
                      replicaControl,
                  ])
                : null,
        ];

        const addToggle = (label, key, defaultVal = false) => {
            const checked = cfg[key] ?? defaultVal;
            const input = el('input', {
                type: 'checkbox',
                checked,
                'aria-label': `${label} (${key})`,
                ...describedBy(key),
                'data-focus-key': `toggle:${key}`,
                onchange: () => {
                    setConfig(key, input.checked);
                    mutate();
                },
            });
            const labelEl = el('label', { class: 'cn-sd-toggle' }, [input, el('span', { text: label })]);
            const help = helpNode(key);
            controls.push(
                help
                    ? el('div', { class: 'cn-sd-config-block' }, [labelEl, help])
                    : labelEl,
            );
        };

        const addRange = (label, key, min, max, step, defaultVal, format = (v) => String(v)) => {
            const val = cfg[key] ?? defaultVal;
            const readout = el('strong', { text: format(val) });
            const input = el('input', {
                type: 'range',
                min: String(min),
                max: String(max),
                step: String(step),
                value: String(val),
                'aria-label': `${label} (${key})`,
                ...describedBy(key),
                'data-focus-key': `range:${key}`,
            });
            // P3: oninput updates only the readout + budget/draft; the full re-render
            // happens on `change` (pointer release / keyboard commit).
            input.addEventListener('input', () => {
                const num = Number(input.value);
                setConfig(key, num);
                readout.textContent = format(num);
                emitChange();
            });
            input.addEventListener('change', () => {
                mutate();
            });
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { class: 'cn-sd-range-head' }, [el('span', { text: label }), readout]),
                    input,
                    helpNode(key),
                ]),
            );
        };

        const addSelect = (label, key, options, defaultVal, parse = (v) => v) => {
            const val = String(cfg[key] ?? defaultVal);
            controls.push(
                el('label', { class: 'cn-sd-field' }, [
                    el('span', { text: label }),
                    el('select', {
                        class: 'cn-select',
                        'aria-label': `${label} (${key})`,
                        ...describedBy(key),
                        'data-focus-key': `select:${key}`,
                        onchange: (e) => {
                            setConfig(key, parse(e.target.value));
                            mutate();
                        },
                    }, options.map(([k, txt]) => el('option', { value: String(k), text: txt, selected: String(k) === val }))),
                    helpNode(key),
                ]),
            );
        };

        const retryOptions = [
            ['none', t(RETRY_OPTION_LABELS.none.vi, RETRY_OPTION_LABELS.none.en)],
            ['exponential_backoff', t(RETRY_OPTION_LABELS.exponential_backoff.vi, RETRY_OPTION_LABELS.exponential_backoff.en)],
            ['immediate', t(RETRY_OPTION_LABELS.immediate.vi, RETRY_OPTION_LABELS.immediate.en)],
        ];

        if (node.type === 'app_server' || node.type === 'worker_pool') {
            addRange(cfgLabel('dbPoolSize'), 'dbPoolSize', 2, 160, 2, node.type === 'app_server' ? 20 : 10);
            if (node.type === 'app_server') {
                // Retry policy and circuit breaker are only read from app_server by the simulator.
                addSelect(cfgLabel('retryPolicy'), 'retryPolicy', retryOptions, 'none');
                addToggle(cfgLabel('circuitBreaker'), 'circuitBreaker', false);
            } else {
                controls.push(
                    el('p', {
                        class: 'cn-sd-insp-note',
                        text: t(
                            'Retry và circuit breaker được cấu hình ở app_server.',
                            'Retry and circuit breaker are configured on app_server.',
                        ),
                    }),
                );
            }
        }
        if (node.type === 'redis_cache') {
            addToggle(cfgLabel('singleflightLock'), 'singleflightLock', false);
            addToggle(cfgLabel('semanticCache'), 'semanticCache', false);
            addRange(cfgLabel('ttlSeconds'), 'ttlSeconds', 10, 600, 10, 60, (v) => `${v}s`);
            const semanticOn = cfg.semanticCache === true;
            controls.push(
                el('p', {
                    class: 'cn-sd-insp-summary',
                    'data-testid': 'semantic-cache-cost',
                    text: semanticOn
                        ? t(
                              `semanticCache đang bật: +$45/tháng mỗi nút · tổng $${cost}/tháng`,
                              `semanticCache on: +$45/mo per node · total $${cost}/mo`,
                          )
                        : t(
                              `semanticCache thêm +$45/tháng mỗi nút · hiện $${cost}/tháng`,
                              `semanticCache adds +$45/mo per node · current $${cost}/mo`,
                          ),
                }),
            );
        }
        if (node.type === 'sharded_db') {
            addSelect(
                cfgLabel('shardCount'),
                'shardCount',
                [2, 4, 8, 16].map((n) => [n, t(`${n} shard`, `${n} shards`)]),
                4,
                Number,
            );
            addSelect(
                cfgLabel('shardKeyQuality'),
                'shardKeyQuality',
                [
                    ['balanced', t(SHARD_QUALITY_LABELS.balanced.vi, SHARD_QUALITY_LABELS.balanced.en)],
                    ['poor_hot_key', t(SHARD_QUALITY_LABELS.poor_hot_key.vi, SHARD_QUALITY_LABELS.poor_hot_key.en)],
                ],
                'balanced',
            );
        }
        if (node.type === 'llm_router') {
            addToggle(cfgLabel('tieredRouting'), 'tieredRouting', false);
            addRange(cfgLabel('maxTokensPerReq'), 'maxTokensPerReq', 300, 4000, 100, 1500);
            // Retry/circuit breaker physics is read from app_server only; llm_router keeps
            // those keys allowed in backend config but exposes no dead controls.
            const tierSpec = def.tiers[tier] || def.tiers.t1_starter;
            const tokenPerNode = Number(tierSpec.tokenCapacityPerSec) || 0;
            const tokenTotal = tokenPerNode * replicas;
            const required = Math.max(1, Number(getRequiredTokens()) || 1500);
            const tieredOn = cfg.tieredRouting === true;
            const requestCap = tokenTotal > 0
                ? tokenTotal / (required * (tieredOn ? RAG_TIERED_TOKEN_FACTOR : 1))
                : 0;
            controls.push(
                el('p', {
                    class: 'cn-sd-insp-summary',
                    'data-testid': 'llm-token-summary',
                    text: t(
                        `Công suất token: ${fmtInt(tokenTotal)} token/s · ~${fmtInt(requestCap)} req/s @ ${fmtInt(required)} token/req${tieredOn ? ' · tieredRouting ×0.70' : ''}`,
                        `Token capacity: ${fmtInt(tokenTotal)} tok/s · ~${fmtInt(requestCap)} req/s @ ${fmtInt(required)} tok/req${tieredOn ? ' · tieredRouting ×0.70' : ''}`,
                    ),
                }),
            );
            controls.push(
                el('p', {
                    class: 'cn-sd-insp-note',
                    text: t(
                        'Retry và circuit breaker được cấu hình ở app_server.',
                        'Retry and circuit breaker are configured on app_server.',
                    ),
                }),
            );
        }
        if (node.type === 'vector_db') {
            controls.push(
                el('p', {
                    class: 'cn-sd-insp-summary',
                    'data-testid': 'vector-tier-summary',
                    text: t(
                        `Vector DB ${tierLabelOf(tier)}: ${fmtInt(capRps)} truy vấn/s · $${cost}/tháng`,
                        `Vector DB ${tierLabelOf(tier)}: ${fmtInt(capRps)} queries/s · $${cost}/mo`,
                    ),
                }),
            );
        }
        if (node.type === 'dns_cdn') {
            addRange(cfgLabel('staticOffloadRatio'), 'staticOffloadRatio', 0.5, 0.98, 0.02, 0.92, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'guardrail_waf') {
            addRange(cfgLabel('botBlockRatio'), 'botBlockRatio', 0.5, 0.99, 0.01, 0.94, (v) => `${Math.round(v * 100)}%`);
        }
        if (node.type === 'api_gateway') {
            addRange(cfgLabel('rateLimitRps'), 'rateLimitRps', 0, 50000, 250, 0);
        }
        if (node.type === 'message_queue') {
            addRange(cfgLabel('queueMaxDepth'), 'queueMaxDepth', 5000, 200000, 5000, 50000);
        }
        if (node.type === 'read_replica') {
            addRange(cfgLabel('readReplicaRatio'), 'readReplicaRatio', 0.2, 0.95, 0.05, 0.85, (v) => `${Math.round(v * 100)}%`);
            addRange(cfgLabel('replicaLagMs'), 'replicaLagMs', 0, 2000, 100, 0, (v) => `${v} ms`);
        }
        if (MULTI_AZ_TYPES.has(node.type)) {
            addToggle(cfgLabel('standbyMultiAz'), 'standbyMultiAz', false);
        }

        const connected = topology.edges.filter((e) => e.from === node.id || e.to === node.id);
        controls.push(
            el('div', { class: 'cn-sd-edge-list' }, [
                el('div', { class: 'cn-sd-edge-list-head' }, [
                    el('span', { class: 'cn-sd-palette-label', text: t('Kết nối', 'Connections') }),
                    el('button', {
                        type: 'button',
                        class: 'cn-button small',
                        'data-action': 'start-wire-from-node',
                        text: t('+ Nối dây', '+ Wire'),
                        onclick: () => startWireFromNode(node.id),
                    }),
                ]),
                connected.length
                    ? el('ul', {}, connected.map((e) => {
                          const eKind = EDGE_KINDS.includes(e.kind) ? e.kind : 'sync';
                          const eMeta = EDGE_KIND_META[eKind] || EDGE_KIND_META.sync;
                          const eKey = edgeKeyOf(e);
                          return el('li', {}, [
                              el('button', {
                                  type: 'button',
                                  class: 'cn-sd-edge-row-btn',
                                  title: t('Nhấp để chỉnh loại đường dây', 'Click to edit wire type'),
                                  onclick: () => selectEdgeByKey(eKey),
                              }, [
                                  el('span', { class: 'cn-sd-edge-row-label', text: `${e.from} → ${e.to}` }),
                                  el('span', { class: `cn-sd-edge-chip is-kind-${eKind}`, text: t(eMeta.shortVi, eMeta.shortEn) }),
                              ]),
                              el('button', {
                                  type: 'button',
                                  class: 'cn-button small',
                                  text: '×',
                                  'aria-label': `${t('Ngắt nối', 'Unwire')} ${e.from} → ${e.to}`,
                                  'data-focus-key': `edge:${e.from}->${e.to}`,
                                  onclick: () => toggleEdge(e.from, e.to, eKind),
                              }),
                          ]);
                      }))
                    : el('p', { class: 'cn-result-meta', text: t('Chưa nối cạnh nào. Kéo từ chấm phải hoặc nhấn + Nối dây.', 'No edges wired yet. Drag from the right port or click + Wire.') }),
            ]),
        );

        inspector.replaceChildren(...controls.filter(Boolean));
        if (restoreKey) {
            const candidates = Array.from(inspector.querySelectorAll('[data-focus-key]'));
            let target = candidates.find((n) => n.getAttribute('data-focus-key') === restoreKey) || null;
            if (target?.disabled) {
                const fallbackKey = target.getAttribute('data-focus-fallback');
                target =
                    (fallbackKey && candidates.find((n) => n.getAttribute('data-focus-key') === fallbackKey && !n.disabled)) ||
                    null;
            }
            if (target && !target.disabled && typeof target.focus === 'function') {
                target.focus({ preventScroll: true });
            }
        }
    }

    return { element: inspector, render };
}
