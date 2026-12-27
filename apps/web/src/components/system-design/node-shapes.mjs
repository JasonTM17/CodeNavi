import { svgEl } from '../../core/ui/dom.mjs';

/** Pure SVG component icons and unique architectural node silhouettes (zero emojis, zero static inline styles). */

const SHAPE_BY_TYPE = Object.freeze({
    client_ingress: 'ingress',
    dns_cdn: 'trapezoid',
    guardrail_waf: 'trapezoid',
    api_gateway: 'trapezoid',
    load_balancer: 'trapezoid',
    app_server: 'server',
    worker_pool: 'server',
    redis_cache: 'capsule',
    message_queue: 'capsule',
    pgbouncer_pooler: 'capsule',
    primary_db: 'cylinder',
    read_replica: 'cylinder',
    sharded_db: 'cylinder',
    search_index: 'cylinder',
    object_storage: 'cylinder',
    vector_db: 'cylinder',
    llm_router: 'hexagon',
});

export function componentShapeOf(type) {
    return Object.hasOwn(SHAPE_BY_TYPE, type) ? SHAPE_BY_TYPE[type] : 'server';
}

function p(d, extra = {}) {
    return svgEl('path', { d, ...extra });
}

function c(cx, cy, r, extra = {}) {
    return svgEl('circle', { cx: String(cx), cy: String(cy), r: String(r), ...extra });
}

function rct(x, y, width, height, rx = 0, extra = {}) {
    return svgEl('rect', {
        x: String(x),
        y: String(y),
        width: String(width),
        height: String(height),
        ...(rx ? { rx: String(rx) } : {}),
        ...extra,
    });
}

function elps(cx, cy, rx, ry, extra = {}) {
    return svgEl('ellipse', { cx: String(cx), cy: String(cy), rx: String(rx), ry: String(ry), ...extra });
}

function ln(x1, y1, x2, y2, extra = {}) {
    return svgEl('line', { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2), ...extra });
}

/** Crisp 16×16 stroke icon for each of the 17 System Design components. */
export function componentIconSvg(type, size = 15) {
    let shapes = [];
    switch (type) {
        case 'client_ingress':
            shapes = [
                c(6.2, 6, 2.2),
                p('M2.5 13c0-2 1.6-3.3 3.7-3.3S9.9 11 9.9 13'),
                c(11.3, 6.6, 1.7),
                p('M10.5 9.8c1.7.1 3 1.2 3 2.9'),
            ];
            break;
        case 'dns_cdn':
            shapes = [
                c(8, 8, 5.5),
                elps(8, 8, 2.4, 5.5),
                ln(2.6, 6.2, 13.4, 6.2),
                ln(2.6, 9.8, 13.4, 9.8),
            ];
            break;
        case 'guardrail_waf':
            shapes = [
                p('M8 2.2L13 4.2V7.8C13 11 10.8 13.2 8 14C5.2 13.2 3 11 3 7.8V4.2Z'),
                p('M6 8.2L7.5 9.7L10.4 6.6'),
            ];
            break;
        case 'api_gateway':
            shapes = [
                p('M3 13V4.2A1.2 1.2 0 0 1 4.2 3H11.8A1.2 1.2 0 0 1 13 4.2V13'),
                ln(2, 13, 14, 13),
                p('M6 13V8.2H10V13'),
                c(8, 5.6, 0.8),
            ];
            break;
        case 'load_balancer':
            shapes = [
                ln(3, 8, 6.6, 8),
                p('M6.6 8C8.6 8 9.2 4.5 12.6 4.5'),
                p('M6.6 8C8.6 8 9.2 11.5 12.6 11.5'),
                p('M11 3L12.9 4.5L11 6'),
                p('M11 10L12.9 11.5L11 13'),
            ];
            break;
        case 'app_server':
            shapes = [
                rct(2.5, 3, 11, 4.2, 1.2),
                rct(2.5, 8.8, 11, 4.2, 1.2),
                c(5, 5.1, 0.7, { fill: 'currentColor', stroke: 'none' }),
                c(5, 10.9, 0.7, { fill: 'currentColor', stroke: 'none' }),
                ln(7.5, 5.1, 11.3, 5.1),
                ln(7.5, 10.9, 11.3, 10.9),
            ];
            break;
        case 'worker_pool':
            shapes = [
                c(8, 8, 2.3),
                p('M8 2.4V4M8 12V13.6M2.4 8H4M12 8H13.6M4 4L5.2 5.2M10.8 10.8L12 12M12 4L10.8 5.2M5.2 10.8L4 12'),
            ];
            break;
        case 'redis_cache':
            shapes = [p('M9.1 2L3.5 9H7.7L6.9 14L12.5 7H8.3Z')];
            break;
        case 'message_queue':
            shapes = [
                rct(2.5, 4, 11, 8, 1.6),
                ln(5.5, 4, 5.5, 12),
                ln(8.5, 4, 8.5, 12),
                ln(11.5, 4, 11.5, 12),
            ];
            break;
        case 'pgbouncer_pooler':
            shapes = [
                p('M2.5 4.2H6.5L8 7.5L9.5 4.2H13.5'),
                p('M5.2 8.2L8 10.8L10.8 8.2'),
                ln(8, 10.8, 8, 13.8),
            ];
            break;
        case 'primary_db':
            shapes = [
                elps(8, 4.4, 5, 1.9),
                p('M3 4.4V11.6C3 12.65 5.24 13.5 8 13.5C10.76 13.5 13 12.65 13 11.6V4.4'),
                p('M3 8C3 9.05 5.24 9.9 8 9.9C10.76 9.9 13 9.05 13 8'),
            ];
            break;
        case 'read_replica':
            shapes = [
                elps(6.8, 4.2, 4, 1.5),
                p('M2.8 4.2V10.8C2.8 11.6 4.6 12.3 6.8 12.3'),
                p('M10.8 4.2V6.6'),
                elps(10.2, 8.4, 3.2, 1.2),
                p('M7 8.4V12.4C7 13.06 8.43 13.6 10.2 13.6C11.97 13.6 13.4 13.06 13.4 12.4V8.4'),
            ];
            break;
        case 'sharded_db':
            shapes = [
                rct(2.5, 2.5, 4.8, 4.8, 1),
                rct(8.7, 2.5, 4.8, 4.8, 1),
                rct(2.5, 8.7, 4.8, 4.8, 1),
                rct(8.7, 8.7, 4.8, 4.8, 1),
            ];
            break;
        case 'search_index':
            shapes = [c(7.1, 7.1, 4.2), ln(10.2, 10.2, 13.6, 13.6)];
            break;
        case 'object_storage':
            shapes = [
                p('M8 2.2L13 4.9V11.1L8 13.8L3 11.1V4.9Z'),
                p('M3 4.9L8 7.6L13 4.9'),
                ln(8, 7.6, 8, 13.8),
            ];
            break;
        case 'vector_db':
            shapes = [
                c(8, 3.5, 1.5),
                c(3.5, 11.5, 1.5),
                c(12.5, 11.5, 1.5),
                ln(7.2, 4.8, 4.3, 10.1),
                ln(8.8, 4.8, 11.7, 10.1),
                ln(5, 11.5, 11, 11.5),
            ];
            break;
        case 'llm_router':
            shapes = [
                p('M8 2.2L13 5.1V10.9L8 13.8L3 10.9V5.1Z'),
                c(8, 8, 1.7),
                ln(8, 4.2, 8, 6.3),
                ln(8, 9.7, 8, 11.8),
            ];
            break;
        default:
            shapes = [rct(3, 3, 10, 10, 2), c(8, 8, 2)];
            break;
    }
    return svgEl(
        'svg',
        {
            class: 'cn-sd-comp-svg',
            viewBox: '0 0 16 16',
            width: String(size),
            height: String(size),
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.6',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
        },
        shapes,
    );
}

/**
 * Architectural node silhouette backdrop drawn behind node text inside `.cn-sd-node`.
 * All fills and strokes come purely from CSS rules in system-design.css so Light/Dark
 * and Soft/Sketch switch seamlessly without JS.
 */
export function nodeShapeBackdropSvg(shape) {
    if (shape === 'trapezoid') {
        return svgEl(
            'svg',
            {
                class: 'cn-sd-node-shape-svg',
                viewBox: '0 0 152 68',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
            },
            [p('M10 2 L142 2 L150 66 L2 66 Z', { class: 'cn-sd-shape-frame' })],
        );
    }
    if (shape === 'cylinder') {
        return svgEl(
            'svg',
            {
                class: 'cn-sd-node-shape-svg',
                viewBox: '0 0 152 68',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
            },
            [
                p('M2 8.5 C2 4 35.6 1.5 76 1.5 C116.4 1.5 150 4 150 8.5 L150 59.5 C150 64 116.4 66.5 76 66.5 C35.6 66.5 2 64 2 59.5 Z', {
                    class: 'cn-sd-shape-frame',
                }),
                p('M2 8.5 C2 13 35.6 15.5 76 15.5 C116.4 15.5 150 13 150 8.5', {
                    class: 'cn-sd-shape-crease',
                    fill: 'none',
                }),
            ],
        );
    }
    if (shape === 'hexagon') {
        return svgEl(
            'svg',
            {
                class: 'cn-sd-node-shape-svg',
                viewBox: '0 0 152 68',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
            },
            [p('M14 2 L138 2 L150 34 L138 66 L14 66 L2 34 Z', { class: 'cn-sd-shape-frame' })],
        );
    }
    if (shape === 'ingress') {
        return svgEl(
            'svg',
            {
                class: 'cn-sd-node-shape-heads',
                viewBox: '0 0 72 16',
                width: '72',
                height: '16',
                'aria-hidden': 'true',
            },
            [
                c(20, 10, 5.5, { class: 'cn-sd-ingress-head' }),
                c(36, 8, 6.5, { class: 'cn-sd-ingress-head' }),
                c(52, 10, 5.5, { class: 'cn-sd-ingress-head' }),
            ],
        );
    }
    if (shape === 'server') {
        return svgEl(
            'svg',
            {
                class: 'cn-sd-node-shape-leds',
                viewBox: '0 0 6 24',
                width: '6',
                height: '24',
                'aria-hidden': 'true',
            },
            [
                c(3, 4, 1.8, { class: 'cn-sd-server-led' }),
                c(3, 12, 1.8, { class: 'cn-sd-server-led' }),
                c(3, 20, 1.8, { class: 'cn-sd-server-led' }),
            ],
        );
    }
    return null;
}
