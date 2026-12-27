import { svgEl } from '../../core/ui/dom.mjs';
import { componentIconSvg } from '../../components/system-design/node-shapes.mjs';

/**
 * Hand-drawn-inspired mini architecture schematics displayed on each World card
 * on `/codenavi/game`. Uses CSS classes bound to Design System tokens so both
 * Light/Dark and Soft/Sketch themes render cleanly without hardcoded colors.
 */

function nodeBox(x, y, w, h, cls = '') {
    return svgEl('rect', {
        x: String(x),
        y: String(y),
        width: String(w),
        height: String(h),
        rx: '4',
        class: `cn-wd-box${cls ? ` ${cls}` : ''}`,
    });
}

function miniCylinder(cx, topY, w, h, cls = '') {
    const rx = w / 2;
    const ry = 5;
    const x1 = cx - rx;
    const x2 = cx + rx;
    const botY = topY + h;
    return svgEl('g', { class: `cn-wd-cyl${cls ? ` ${cls}` : ''}` }, [
        svgEl('path', {
            d: `M${x1} ${topY + ry} C${x1} ${topY - 1} ${x2} ${topY - 1} ${x2} ${topY + ry} L${x2} ${botY - ry} C${x2} ${botY + 1} ${x1} ${botY + 1} ${x1} ${botY - ry} Z`,
            class: 'cn-wd-box-fill',
        }),
        svgEl('path', {
            d: `M${x1} ${topY + ry} C${x1} ${topY + ry * 2} ${x2} ${topY + ry * 2} ${x2} ${topY + ry}`,
            class: 'cn-wd-crease',
        }),
    ]);
}

function miniUsers(x, y) {
    return svgEl('g', { class: 'cn-wd-users' }, [
        svgEl('circle', { cx: String(x + 12), cy: String(y - 4), r: '4', class: 'cn-wd-head' }),
        svgEl('circle', { cx: String(x + 21), cy: String(y - 5), r: '4.5', class: 'cn-wd-head' }),
        svgEl('circle', { cx: String(x + 30), cy: String(y - 4), r: '4', class: 'cn-wd-head' }),
        svgEl('rect', { x: String(x), y: String(y), width: '42', height: '24', rx: '9', class: 'cn-wd-box is-edge' }),
        svgEl('line', { x1: String(x + 12), y1: String(y + 12), x2: String(x + 30), y2: String(y + 12), class: 'cn-wd-glyph' }),
    ]);
}

function miniTrapezoid(x, y, w, h, cls = 'is-edge') {
    return svgEl('path', {
        d: `M${x + 6} ${y} L${x + w - 6} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`,
        class: `cn-wd-box ${cls}`,
    });
}

function miniHex(x, y, w, h, cls = 'is-ai') {
    const my = y + h / 2;
    return svgEl('path', {
        d: `M${x + 9} ${y} L${x + w - 9} ${y} L${x + w} ${my} L${x + w - 9} ${y + h} L${x + 9} ${y + h} L${x} ${my} Z`,
        class: `cn-wd-box ${cls}`,
    });
}

function edge(d, cls = '') {
    return svgEl('path', { d, class: `cn-wd-edge${cls ? ` ${cls}` : ''}` });
}

export function buildWorldDiagramSvg(worldId) {
    const id = String(worldId || '');
    let children = [];

    if (id === 'world-1-surge') {
        children = [
            miniUsers(18, 46),
            edge('M60 58 C78 58 76 58 92 58'),
            miniTrapezoid(92, 43, 44, 30, 'is-edge'),
            edge('M136 58 C154 58 152 34 172 34'),
            edge('M136 58 C154 58 152 80 172 80'),
            nodeBox(172, 20, 48, 28, 'is-compute'),
            nodeBox(172, 66, 48, 28, 'is-compute'),
            edge('M220 34 L244 34'),
            nodeBox(244, 20, 44, 28, 'is-cache'),
            edge('M288 34 C308 34 300 66 308 70', 'is-dash'),
            edge('M220 80 L306 80', 'is-hot'),
            miniCylinder(332, 54, 52, 42, 'is-hot'),
        ];
    } else if (id === 'world-2-bottleneck') {
        children = [
            miniUsers(14, 46),
            edge('M56 58 L76 58'),
            miniTrapezoid(76, 43, 38, 30, 'is-edge'),
            edge('M114 58 L134 58'),
            nodeBox(134, 44, 44, 28, 'is-compute'),
            edge('M178 58 L198 58'),
            svgEl('rect', { x: '198', y: '44', width: '50', height: '28', rx: '12', class: 'cn-wd-box is-cache' }),
            edge('M248 58 C272 58 268 24 294 24', 'is-hot'),
            edge('M248 58 L294 58', 'is-hot'),
            edge('M248 58 C272 58 268 92 294 92', 'is-hot'),
            miniCylinder(320, 9, 50, 30, 'is-db'),
            miniCylinder(320, 43, 50, 30, 'is-db'),
            miniCylinder(320, 77, 50, 30, 'is-db'),
        ];
    } else if (id === 'world-3-chaos') {
        children = [
            miniUsers(18, 46),
            edge('M60 58 L86 58'),
            miniTrapezoid(86, 42, 44, 32, 'is-edge'),
            edge('M130 58 C154 58 156 32 180 32'),
            edge('M130 58 C154 58 156 84 180 84', 'is-dash is-ok'),
            svgEl('rect', { x: '170', y: '10', width: '196', height: '42', rx: '6', class: 'cn-wd-zone' }),
            svgEl('rect', { x: '170', y: '62', width: '196', height: '42', rx: '6', class: 'cn-wd-zone is-standby' }),
            nodeBox(182, 18, 48, 26, 'is-compute'),
            edge('M230 31 L276 31'),
            miniCylinder(306, 15, 48, 32, 'is-db'),
            nodeBox(182, 70, 48, 26, 'is-compute is-dashed'),
            edge('M230 83 L276 83', 'is-dash is-ok'),
            miniCylinder(306, 67, 48, 32, 'is-ok'),
        ];
    } else if (id === 'world-4-ai') {
        children = [
            miniUsers(16, 46),
            edge('M58 58 L82 58', 'is-ok'),
            nodeBox(82, 44, 46, 28, 'is-compute'),
            edge('M128 58 C150 58 148 24 172 24', 'is-ok'),
            edge('M128 58 L172 58', 'is-ok'),
            edge('M128 58 C150 58 148 90 172 90', 'is-ok'),
            nodeBox(172, 12, 48, 24, 'is-cache'),
            miniHex(172, 43, 52, 30, 'is-ai'),
            miniCylinder(196, 75, 48, 30, 'is-db'),
            edge('M224 58 C258 58 256 32 292 32', 'is-dash is-ai'),
            edge('M224 58 C258 58 256 84 292 84', 'is-dash is-ai'),
            nodeBox(292, 18, 60, 28, 'is-ai is-dashed'),
            nodeBox(292, 70, 60, 28, 'is-ai is-dashed'),
        ];
    } else if (id === 'algo-1-foundations') {
        const heights = [26, 50, 18, 66, 40, 74, 30, 54];
        children = [
            svgEl('line', { x1: '28', y1: '95', x2: '352', y2: '95', class: 'cn-wd-edge' }),
            ...heights.map((height, index) =>
                svgEl('rect', {
                    x: String(40 + index * 38),
                    y: String(95 - height),
                    width: '22',
                    height: String(height),
                    rx: '3',
                    class: `cn-wd-box ${index === 3 ? 'is-cache' : index === 5 ? 'is-ok' : 'is-compute'}`,
                }),
            ),
            edge('M101 29 C128 4 190 4 231 21', 'is-dash is-ok'),
        ];
    } else if (id === 'algo-2-advanced') {
        children = [
            edge('M70 58 L146 30', 'is-ok'),
            edge('M70 58 L146 86', 'is-dash'),
            edge('M190 30 L262 48', 'is-ok'),
            edge('M190 86 C220 86 234 68 262 52', 'is-dash'),
            edge('M282 50 L322 30', 'is-dash is-ai'),
            nodeBox(28, 44, 56, 28, 'is-edge'),
            nodeBox(128, 16, 62, 28, 'is-compute'),
            nodeBox(128, 72, 62, 28, 'is-compute is-dashed'),
            miniHex(240, 34, 60, 30, 'is-ok'),
            nodeBox(312, 16, 48, 28, 'is-ai'),
            nodeBox(312, 72, 48, 28, 'is-ai is-dashed'),
        ];
    } else if (id === 'sql-1-analytics') {
        const cellRows = [0, 1, 2];
        children = [
            ...cellRows.flatMap((row) =>
                [0, 1, 2, 3].map((col) =>
                    svgEl('rect', {
                        x: String(40 + col * 56),
                        y: String(22 + row * 26),
                        width: '46',
                        height: '18',
                        rx: '3',
                        class: `cn-wd-box ${row === 0 ? 'is-cache' : col === 3 ? 'is-ok' : 'is-edge'}`,
                    }),
                ),
            ),
            edge('M272 58 L302 58', 'is-dash is-ok'),
            miniCylinder(330, 40, 54, 36, 'is-db'),
        ];
    } else if (id === 'sql-2-advanced') {
        children = [
            nodeBox(34, 20, 84, 22, 'is-cache'),
            nodeBox(54, 48, 74, 22, 'is-compute'),
            nodeBox(74, 76, 64, 22, 'is-ai'),
            edge('M124 31 C168 31 172 48 184 58', 'is-dash'),
            edge('M134 59 C160 59 166 58 184 58', 'is-dash'),
            edge('M144 87 C170 87 170 68 184 60', 'is-dash'),
            nodeBox(190, 44, 66, 28, 'is-ok'),
            edge('M256 58 L290 58', 'is-ok'),
            nodeBox(294, 42, 62, 32, 'is-ai'),
        ];
    } else {
        // Design Pattern worlds schematic: Client -> Interface -> 2 Concrete implementations
        children = [
            nodeBox(28, 44, 62, 28, 'is-compute'),
            edge('M90 58 L138 58'),
            nodeBox(138, 38, 86, 40, 'is-ai'),
            edge('M224 58 C252 58 252 28 282 28', 'is-dash'),
            edge('M224 58 C252 58 252 84 282 84', 'is-dash'),
            nodeBox(282, 14, 72, 28, 'is-ok'),
            nodeBox(282, 70, 72, 28, 'is-cache'),
        ];
    }

    return svgEl(
        'svg',
        {
            class: 'cn-game-world-diagram-svg',
            viewBox: '0 0 380 116',
            'aria-hidden': 'true',
        },
        children,
    );
}

const GLYPH_SHAPES = Object.freeze({
    crown: [['path', { d: 'M4 8l3.2 8h9.6L20 8l-3.4 4.2L12 7l-4.6 5.2L4 8Z' }], ['path', { d: 'M7.2 19h9.6' }]],
    target: [['circle', { cx: 12, cy: 12, r: 8.5 }], ['circle', { cx: 12, cy: 12, r: 4.5 }], ['circle', { cx: 12, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }]],
    bulb: [['path', { d: 'M9 18h6M10 21h4' }], ['path', { d: 'M12 3a6 6 0 0 0-3.5 10.9c.7.5 1 1.2 1 2.1h5c0-.9.3-1.6 1-2.1A6 6 0 0 0 12 3Z' }]],
    globe: [['circle', { cx: 12, cy: 12, r: 8.5 }], ['path', { d: 'M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5Z' }]],
    devices: [['rect', { x: 2.5, y: 4, width: 14, height: 10, rx: 1.8 }], ['path', { d: 'M6 18h7M9.5 14v4' }], ['rect', { x: 16.5, y: 9, width: 5, height: 11, rx: 1.4 }]],
    chevronUp: [['path', { d: 'm6 14 6-6 6 6' }]],
    chevronDown: [['path', { d: 'm6 10 6 6 6-6' }]],
    layers: [['path', { d: 'm12 3 9 5-9 5-9-5 9-5Z' }], ['path', { d: 'm3 12 9 5 9-5' }], ['path', { d: 'm3 16.5 9 5 9-5' }]],
    code: [['path', { d: 'm8 8-4 4 4 4m8-8 4 4-4 4m-3-11-2 14' }]],
    branch: [['circle', { cx: 6, cy: 5, r: 2.2 }], ['circle', { cx: 18, cy: 5, r: 2.2 }], ['circle', { cx: 12, cy: 19, r: 2.2 }], ['path', { d: 'M6 7.2c0 5 4.5 5.4 6 9.6M18 7.2c0 5-4.5 5.4-6 9.6' }]],
    factory: [['path', { d: 'M3 20V9l5 3V9l5 3V4h8v16H3Z' }], ['path', { d: 'M7 16h2m4 0h2' }]],
    window: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }], ['path', { d: 'M3 9h18M9 9v11' }]],
    bolt: [['path', { d: 'M13 2.5 4.5 13.5H12l-1 8 8.5-11H12l1-8Z' }]],
});

export function gameGlyphSvg(name, size = 18) {
    const shapes = GLYPH_SHAPES[name] || GLYPH_SHAPES.layers;
    return svgEl(
        'svg',
        {
            class: 'cn-game-glyph',
            viewBox: '0 0 24 24',
            width: String(size),
            height: String(size),
            fill: 'none',
            stroke: 'currentColor',
            'stroke-width': '1.8',
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            'aria-hidden': 'true',
        },
        shapes.map(([tag, attrs]) => svgEl(tag, attrs)),
    );
}

function wbWire(d, toneClass = '') {
    return svgEl('path', {
        d,
        class: `cn-wb-wire${toneClass ? ` ${toneClass}` : ''}`,
        fill: 'none',
    });
}

function wbTile(x, y, size, iconSpec, tone = 'a') {
    const pad = Math.round(size * 0.24);
    const inner = size - pad * 2;
    let glyph;
    if (iconSpec.kind === 'comp') {
        glyph = componentIconSvg(iconSpec.name, inner);
    } else {
        glyph = gameGlyphSvg(iconSpec.name, inner);
    }
    glyph.setAttribute('x', String(pad));
    glyph.setAttribute('y', String(pad));
    glyph.setAttribute('width', String(inner));
    glyph.setAttribute('height', String(inner));
    glyph.setAttribute('class', 'cn-wb-glyph');
    return svgEl('g', { class: `cn-wb-tile is-tone-${tone}`, transform: `translate(${x} ${y})` }, [
        svgEl('rect', { x: '0', y: '0', width: String(size), height: String(size), rx: String(Math.round(size * 0.26)), class: 'cn-wb-tile-box' }),
        glyph,
    ]);
}

function wbDot(x, y, r = 3.5, tone = 'a') {
    return svgEl('circle', { cx: String(x), cy: String(y), r: String(r), class: `cn-wb-dot is-tone-${tone}` });
}

const comp = (name) => ({ kind: 'comp', name });
const glyph = (name) => ({ kind: 'glyph', name });

/**
 * Wide illustrated world banner inspired by 200Lab's GonnaCrash world-art language:
 * rounded dark icon tiles with glowing category strokes linked by dashed curved wires
 * over a subtle dot grid. Pure vector SVG styled by Design System tokens.
 */
export function buildWorldBannerSvg(worldId, pillar = 'system_design') {
    const id = String(worldId || '');
    const kids = [];

    if (id === 'world-1-surge') {
        kids.push(
            wbWire('M146 164 C196 164 204 92 262 92'),
            wbWire('M146 164 C196 164 204 236 262 236'),
            wbWire('M338 92 C382 92 390 72 432 72'),
            wbWire('M338 92 C382 92 390 164 432 164'),
            wbWire('M338 236 C382 236 390 256 432 256'),
            wbWire('M338 236 C382 236 390 164 432 164'),
            wbWire('M508 72 C552 72 562 108 604 108'),
            wbWire('M508 164 L604 164'),
            wbWire('M508 256 C552 256 562 220 604 220'),
            wbTile(66, 122, 80, comp('client_ingress'), 'b'),
            wbTile(262, 52, 76, comp('app_server'), 'a'),
            wbTile(262, 198, 76, comp('app_server'), 'a'),
            wbTile(432, 32, 76, comp('app_server'), 'a'),
            wbTile(432, 126, 76, comp('redis_cache'), 'c'),
            wbTile(432, 218, 76, comp('app_server'), 'a'),
            wbTile(604, 68, 88, glyph('bolt'), 'c'),
            wbTile(604, 178, 88, comp('primary_db'), 'd'),
            wbDot(196, 130), wbDot(384, 92), wbDot(556, 88, 3.5, 'd'),
        );
    } else if (id === 'world-2-bottleneck') {
        kids.push(
            wbWire('M152 164 C210 164 220 82 276 82', 'is-alt'),
            wbWire('M152 164 L276 164', 'is-alt'),
            wbWire('M152 164 C210 164 220 246 276 246', 'is-alt'),
            wbWire('M352 82 C430 82 470 60 548 60', 'is-alt'),
            wbWire('M352 164 C430 164 470 60 548 60', 'is-alt'),
            wbWire('M352 82 C430 82 470 164 548 164', 'is-alt'),
            wbWire('M352 164 L548 164', 'is-alt'),
            wbWire('M352 246 C430 246 470 268 548 268', 'is-alt'),
            wbWire('M352 164 C430 164 470 268 548 268', 'is-alt'),
            wbTile(66, 122, 80, comp('load_balancer'), 'a'),
            wbTile(276, 44, 76, comp('message_queue'), 'b'),
            wbTile(276, 126, 76, comp('message_queue'), 'b'),
            wbTile(276, 208, 76, comp('worker_pool'), 'b'),
            wbTile(548, 20, 80, comp('primary_db'), 'a'),
            wbTile(548, 124, 80, comp('read_replica'), 'a'),
            wbTile(548, 228, 80, comp('read_replica'), 'a'),
            wbTile(664, 84, 76, comp('read_replica'), 'a'),
            wbTile(664, 178, 76, comp('object_storage'), 'a'),
            wbDot(430, 72, 3.5, 'b'), wbDot(450, 164), wbDot(430, 250, 3.5, 'b'),
        );
    } else if (id === 'world-3-chaos') {
        kids.push(
            wbWire('M156 104 L266 104'), wbWire('M346 104 L452 104'), wbWire('M532 104 L616 104'),
            wbWire('M156 232 L266 232'), wbWire('M346 232 L452 232'), wbWire('M532 232 L616 232'),
            wbWire('M496 130 C496 166 300 166 300 202', 'is-alt'),
            wbWire('M300 204 C300 166 496 166 496 128', 'is-dash-soft'),
            wbTile(76, 68, 76, comp('load_balancer'), 'b'),
            wbTile(266, 66, 80, comp('app_server'), 'a'),
            wbTile(452, 62, 80, comp('primary_db'), 'c'),
            wbTile(616, 66, 80, comp('primary_db'), 'c'),
            wbTile(76, 196, 76, comp('load_balancer'), 'b'),
            wbTile(266, 194, 80, comp('app_server'), 'a'),
            wbTile(452, 190, 80, comp('object_storage'), 'd'),
            wbTile(616, 194, 80, comp('read_replica'), 'd'),
            wbTile(362, 130, 64, comp('guardrail_waf'), 'e'),
            wbDot(390, 176, 3.5, 'e'),
        );
    } else if (id === 'world-4-ai') {
        kids.push(
            wbWire('M152 164 C196 164 206 90 254 90'), wbWire('M152 164 L254 164'), wbWire('M152 164 C196 164 206 238 254 238'),
            wbWire('M330 90 C380 90 392 164 442 164'), wbWire('M330 164 L442 164'), wbWire('M330 238 C380 238 392 164 442 164'),
            wbWire('M522 164 C570 164 582 104 628 104'), wbWire('M522 164 C570 164 582 224 628 224'),
            wbTile(68, 122, 84, comp('client_ingress'), 'b'),
            wbTile(254, 50, 76, comp('redis_cache'), 'c'),
            wbTile(254, 126, 76, comp('vector_db'), 'd'),
            wbTile(254, 202, 76, comp('search_index'), 'd'),
            wbTile(442, 122, 80, comp('llm_router'), 'a'),
            wbTile(628, 64, 80, comp('guardrail_waf'), 'e'),
            wbTile(628, 184, 80, comp('app_server'), 'b'),
            wbDot(384, 114), wbDot(572, 92, 3.5, 'e'), wbDot(574, 224, 3.5, 'b'),
        );
    } else if (id.startsWith('patterns-')) {
        kids.push(
            wbWire('M182 108 C260 108 300 146 360 156'),
            wbWire('M392 84 L392 130'),
            wbWire('M392 198 L392 244'),
            wbWire('M424 156 C492 156 520 104 590 104', 'is-alt'),
            wbWire('M424 156 C492 156 520 210 590 210', 'is-alt'),
            wbTile(96, 64, 86, glyph('factory'), 'b'),
            wbTile(96, 186, 86, glyph('layers'), 'b'),
            wbTile(348, 120, 88, glyph('branch'), 'a'),
            wbTile(590, 60, 86, glyph('code'), 'd'),
            wbTile(590, 180, 86, comp('guardrail_waf'), 'c'),
            wbDot(282, 128), wbDot(500, 128, 3.5, 'b'), wbDot(500, 184, 3.5, 'b'),
        );
    } else if (id === 'algo-1-foundations') {
        kids.push(
            wbWire('M382 80 C360 118 310 120 286 136'), wbWire('M402 80 C424 118 474 120 498 136'),
            wbWire('M286 182 C264 212 232 218 212 232'), wbWire('M286 182 C308 212 340 218 360 232'),
            wbWire('M498 182 C476 212 444 218 424 232'), wbWire('M498 182 C520 212 552 218 572 232'),
            wbTile(358, 24, 68, glyph('code'), 'a'),
            wbTile(252, 130, 64, glyph('branch'), 'b'),
            wbTile(468, 130, 64, glyph('branch'), 'b'),
            wbTile(178, 228, 56, glyph('code'), 'd'),
            wbTile(332, 228, 56, glyph('code'), 'c'),
            wbTile(396, 228, 56, glyph('code'), 'c'),
            wbTile(550, 228, 56, glyph('code'), 'd'),
            wbTile(56, 130, 74, glyph('layers'), 'e'),
            wbWire('M130 166 L242 162', 'is-dash-soft'),
            wbDot(336, 108), wbDot(452, 108), wbDot(260, 214, 3, 'd'),
        );
    } else if (id === 'algo-2-advanced') {
        kids.push(
            wbWire('M156 110 L286 72'), wbWire('M156 190 L286 240'),
            wbWire('M352 72 L486 102', 'is-alt'), wbWire('M352 240 L486 210'),
            wbWire('M320 100 L320 204', 'is-dash-soft'),
            wbWire('M158 136 C230 164 410 164 486 156'),
            wbTile(74, 108, 80, glyph('code'), 'b'),
            wbTile(276, 36, 74, glyph('branch'), 'a'),
            wbTile(276, 208, 74, glyph('branch'), 'a'),
            wbTile(488, 70, 80, glyph('target'), 'e'),
            wbTile(488, 178, 80, glyph('layers'), 'd'),
            wbTile(640, 122, 72, glyph('bolt'), 'c'),
            wbDot(424, 88, 3.5, 'e'), wbDot(320, 152, 3.5, 'c'),
        );
    } else if (id === 'sql-1-analytics') {
        kids.push(
            wbWire('M172 96 C228 96 238 150 292 150'), wbWire('M172 232 C228 232 238 176 292 176'),
            wbWire('M376 164 L482 164'),
            wbWire('M566 164 L628 164'),
            wbTile(84, 52, 88, comp('primary_db'), 'a'),
            wbTile(84, 188, 88, comp('read_replica'), 'b'),
            wbTile(292, 118, 84, glyph('branch'), 'e'),
            wbTile(482, 108, 84, glyph('window'), 'c'),
            wbTile(628, 104, 92, glyph('layers'), 'd'),
            wbDot(230, 124), wbDot(428, 164), wbDot(596, 164, 3.5, 'd'),
        );
    } else {
        // sql-2-advanced: cohort / funnel / window pipeline
        kids.push(
            wbWire('M170 84 C222 84 226 140 276 150', 'is-alt'),
            wbWire('M170 164 L276 164', 'is-alt'),
            wbWire('M170 244 C222 244 226 188 276 178', 'is-alt'),
            wbWire('M360 164 L456 164'), wbWire('M540 164 L630 164'),
            wbTile(82, 42, 88, glyph('window'), 'b'),
            wbTile(82, 120, 88, glyph('layers'), 'b'),
            wbTile(82, 200, 88, glyph('code'), 'b'),
            wbTile(276, 120, 84, comp('message_queue'), 'a'),
            wbTile(456, 118, 84, glyph('target'), 'c'),
            wbTile(630, 118, 84, glyph('factory'), 'd'),
            wbDot(224, 104, 3.5, 'b'), wbDot(408, 164), wbDot(586, 164, 3.5, 'd'),
        );
    }

    return svgEl(
        'svg',
        { class: 'cn-wb-svg', viewBox: '0 0 784 328', 'aria-hidden': 'true' },
        kids,
    );
}
