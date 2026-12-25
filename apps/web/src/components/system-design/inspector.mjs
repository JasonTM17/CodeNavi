import { el } from '../../core/ui/dom.mjs';
import { CATALOG_BY_TYPE } from '../../domain/sysdesign/catalog.mjs';
import { nodeMonthlyCost } from '../../domain/sysdesign/topology.mjs';
import { RETRY_OPTION_LABELS, SHARD_QUALITY_LABELS } from '../../domain/sysdesign/labels.mjs';

/** Node inspector rendering and control events; topology mutations stay in the workbench. */
export function createSysDesignInspector({
    t,
    cfgLabel,
    tierLabelOf,
    getTopology,
    getSelectedNodeId,
    emitChange,
    renderCanvas,
    deleteNode,
    toggleEdge,
}) {
    const inspector = el('aside', {
        class: 'cn-sd-inspector',
        'aria-label': t('Cấu hình nút', 'Node inspector'),
    });

    function render() {
        inspector.setAttribute('aria-label', t('Cấu hình nút', 'Node inspector'));
        const topology = getTopology();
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
                    el('h3', { text: t('Thanh cấu hình nút', 'Node Inspector') }),
                    el('p', { text: t('Nhấp một nút trên sơ đồ để chỉnh tier, replicas và thông số.', 'Click a node on the canvas to configure its tier, replicas, and reliability settings.') }),
                ]),
            );
            return;
        }
        const def = CATALOG_BY_TYPE[node.type];
        const cfg = node.config || (node.config = {});
        const tier = node.tier || 't1_starter';
        const replicas = node.replicas ?? 1;
        const cost = nodeMonthlyCost(node);
        const capRps = (def?.tiers?.[tier]?.capacityRps || 0) * replicas;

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
            return el('option', {
                value: tid,
                selected: tier === tid,
                text: `${tierLabelOf(tid)} ($${specTier.monthlyCostUsd}/mo · ${specTier.capacityRps.toLocaleString()} RPS)`,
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
                    el('h3', { text: `${def.icon} ${node.id}` }),
                    el('span', { class: 'cn-result-meta', text: `${t(def.viTitle, def.title)} · $${cost}/mo · ${capRps.toLocaleString()} RPS` }),
                ]),
                el('button', {
                    type: 'button',
                    class: 'cn-button small danger',
                    text: t('Xóa nút', 'Delete'),
                    'data-focus-key': 'delete-node',
                    disabled: node.type === 'client_ingress' && topology.nodes.filter((n) => n.type === 'client_ingress').length <= 1,
                    onclick: () => deleteNode(node.id),
                }),
            ]),
            el('label', { class: 'cn-sd-field' }, [
                el('span', { text: t('Cấp tài nguyên (Tier)', 'Instance Tier') }),
                tierSelect,
            ]),
            node.type !== 'client_ingress'
                ? el('div', { class: 'cn-sd-field' }, [
                      el('span', { text: t('Số bản sao (Replicas 1..32)', 'Replicas (1..32)') }),
                      replicaControl,
                  ])
                : null,
        ];

        const addToggle = (label, key, defaultVal = false) => {
            const checked = cfg[key] ?? defaultVal;
            const input = el('input', {
                type: 'checkbox',
                checked,
                'aria-label': label,
                'data-focus-key': `toggle:${key}`,
                onchange: () => {
                    cfg[key] = input.checked;
                    mutate();
                },
            });
            controls.push(
                el('label', { class: 'cn-sd-toggle' }, [input, el('span', { text: label })]),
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
                'aria-label': label,
                'data-focus-key': `range:${key}`,
            });
            // P3: oninput updates only the readout + budget/draft; the full re-render
            // happens on `change` (pointer release / keyboard commit).
            input.addEventListener('input', () => {
                const num = Number(input.value);
                cfg[key] = num;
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
                        'aria-label': label,
                        'data-focus-key': `select:${key}`,
                        onchange: (e) => {
                            cfg[key] = parse(e.target.value);
                            mutate();
                        },
                    }, options.map(([k, txt]) => el('option', { value: String(k), text: txt, selected: String(k) === val }))),
                ]),
            );
        };

        if (node.type === 'app_server' || node.type === 'worker_pool') {
            addRange(cfgLabel('dbPoolSize'), 'dbPoolSize', 2, 160, 2, node.type === 'app_server' ? 20 : 10);
            addSelect(
                cfgLabel('retryPolicy'),
                'retryPolicy',
                [
                    ['none', t(RETRY_OPTION_LABELS.none.vi, RETRY_OPTION_LABELS.none.en)],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', t(RETRY_OPTION_LABELS.immediate.vi, RETRY_OPTION_LABELS.immediate.en)],
                ],
                node.type === 'app_server' ? 'none' : 'exponential_backoff',
            );
            addToggle(cfgLabel('circuitBreaker'), 'circuitBreaker', false);
        }
        if (node.type === 'redis_cache') {
            addToggle(cfgLabel('singleflightLock'), 'singleflightLock', false);
            addToggle(cfgLabel('semanticCache'), 'semanticCache', false);
            addRange(cfgLabel('ttlSeconds'), 'ttlSeconds', 10, 600, 10, 60, (v) => `${v}s`);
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
            addSelect(
                cfgLabel('retryPolicy'),
                'retryPolicy',
                [
                    ['none', t(RETRY_OPTION_LABELS.none.vi, RETRY_OPTION_LABELS.none.en)],
                    ['exponential_backoff', 'exponential_backoff'],
                    ['immediate', t(RETRY_OPTION_LABELS.immediate.vi, RETRY_OPTION_LABELS.immediate.en)],
                ],
                'exponential_backoff',
            );
            addToggle(cfgLabel('circuitBreaker'), 'circuitBreaker', true);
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
        if (def.supportsMultiAz) {
            addToggle(cfgLabel('standbyMultiAz'), 'standbyMultiAz', false);
        }

        const connected = topology.edges.filter((e) => e.from === node.id || e.to === node.id);
        controls.push(
            el('div', { class: 'cn-sd-edge-list' }, [
                el('span', { class: 'cn-sd-palette-label', text: t('Kết nối (Edges)', 'Connected Edges') }),
                connected.length
                    ? el('ul', {}, connected.map((e) =>
                          el('li', {}, [
                              el('span', { text: `${e.from} → ${e.to}` }),
                              el('button', {
                                  type: 'button',
                                  class: 'cn-button small',
                                  text: '×',
                                  'aria-label': `${t('Ngắt nối', 'Unwire')} ${e.from} → ${e.to}`,
                                  'data-focus-key': `edge:${e.from}->${e.to}`,
                                  onclick: () => toggleEdge(e.from, e.to),
                              }),
                          ]),
                      ))
                    : el('p', { class: 'cn-result-meta', text: t('Chưa nối cạnh nào.', 'No edges wired yet.') }),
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
