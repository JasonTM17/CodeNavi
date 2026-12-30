/**
 * System Design wire (edge) inspector panel (split from ./inspector.mjs).
 */
import { el, svgEl } from '../../core/ui/dom.mjs';
import { edgeKeyOf } from '../../domain/sysdesign/topology.mjs';
import { EDGE_KINDS, EDGE_KIND_META } from '../../domain/sysdesign/labels.mjs';
import { componentIconSvg } from './node-shapes.mjs';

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

export function renderEdgeInspector({
    inspector,
    topology,
    edgeKey,
    t,
    updateEdge,
    reverseEdge,
    deleteEdgeByKey,
    selectNodeById,
}) {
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
