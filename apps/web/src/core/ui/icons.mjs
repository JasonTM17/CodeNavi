import { svgEl } from './dom.mjs';

/**
 * Single-family, uniform-stroke inline SVG icon helper (1.75px rounded Lucide-style).
 * Built purely with createElementNS — zero HTML strings, inherits currentColor.
 */
const ICON_PATHS = Object.freeze({
    search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm20 20-3.5-3.5' }]],
    grid: [
        ['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }],
        ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }],
        ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }],
        ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }],
    ],
    checkCircle: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'm8.5 12.5 2.5 2.5 4.8-5.5' }]],
    check: [['path', { d: 'm5 12.5 4.5 4.5L19 7.5' }]],
    clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3.2 1.8' }]],
    star: [
        [
            'path',
            {
                d: 'm12 3.4 2.6 5.3 5.9.9-4.3 4.2 1 5.9-5.2-2.7-5.2 2.7 1-5.9-4.3-4.2 5.9-.9Z',
            },
        ],
    ],
    starFill: [
        [
            'path',
            {
                d: 'm12 3.4 2.6 5.3 5.9.9-4.3 4.2 1 5.9-5.2-2.7-5.2 2.7 1-5.9-4.3-4.2 5.9-.9Z',
                fill: 'currentColor',
            },
        ],
    ],
    flame: [
        [
            'path',
            {
                d: 'M12 21c3.8 0 6.5-2.6 6.5-6.2 0-2.9-1.8-5-3.4-6.7-.5 1.7-1.4 2.7-2.6 3.1.2-2.7-1-5.6-3-7.7-.2 2.8-1.3 4.6-2.8 6.4-1 1.2-1.7 2.8-1.7 4.9C5 18.4 8.2 21 12 21Z',
            },
        ],
    ],
    list: [
        ['path', { d: 'M4 6h16' }],
        ['path', { d: 'M4 12h16' }],
        ['path', { d: 'M4 18h16' }],
    ],
    chevronLeft: [['path', { d: 'm15 6-6 6 6 6' }]],
    chevronRight: [['path', { d: 'm9 6 6 6-6 6' }]],
    shuffle: [
        ['path', { d: 'm16 3 4 4-4 4' }],
        ['path', { d: 'M4 7h4c3 0 5 10 8 10h4' }],
        ['path', { d: 'm16 13 4 4-4 4' }],
        ['path', { d: 'M4 17h4c1.2 0 2.2-.8 3-2' }],
        ['path', { d: 'M13.5 9c.8-1.2 1.8-2 3-2H20' }],
    ],
    rotateCcw: [
        ['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }],
        ['path', { d: 'M3 3v5h5' }],
    ],
    copy: [
        ['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
        ['path', { d: 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1' }],
    ],
    history: [
        ['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }],
        ['path', { d: 'M3 3v5h5' }],
        ['path', { d: 'M12 7v5l3 2' }],
    ],
    play: [['path', { d: 'M7 5.5v13l11-6.5Z', fill: 'currentColor' }]],
    pause: [
        ['rect', { x: 6, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor' }],
        ['rect', { x: 14, y: 5, width: 4, height: 14, rx: 1, fill: 'currentColor' }],
    ],
    sun: [
        ['circle', { cx: 12, cy: 12, r: 4 }],
        ['path', { d: 'M12 2v2M12 20v2m-7.1-14.9 1.4 1.4M17.7 17.7l1.4 1.4M2 12h2m16 0h2m-4.3-6.5 1.4-1.4M4.9 19.1l1.4-1.4' }],
    ],
    moon: [['path', { d: 'M20 14.2A8 8 0 1 1 9.8 4a6.4 6.4 0 0 0 10.2 10.2Z' }]],
    code: [['path', { d: 'm8 8-4 4 4 4m8-8 4 4-4 4m-3-11-2 14' }]],
    maximize: [
        ['path', { d: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7' }],
    ],
    sliders: [
        ['path', { d: 'M4 6h16M4 12h16M4 18h16' }],
        ['circle', { cx: 8, cy: 6, r: 2 }],
        ['circle', { cx: 16, cy: 12, r: 2 }],
        ['circle', { cx: 10, cy: 18, r: 2 }],
    ],
    alertTriangle: [
        ['path', { d: 'M10.3 4.3 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0Z' }],
        ['path', { d: 'M12 9v4M12 17h.01' }],
    ],
    x: [['path', { d: 'M18 6 6 18M6 6l12 12' }]],
    layers: [
        ['path', { d: 'm12 3 9 5-9 5-9-5 9-5Z' }],
        ['path', { d: 'm3 12 9 5 9-5' }],
        ['path', { d: 'm3 16.5 9 5 9-5' }],
    ],
    mail: [
        ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }],
        ['path', { d: 'm3.5 7 8.5 6 8.5-6' }],
    ],
    lock: [
        ['rect', { x: 4.5, y: 10.5, width: 15, height: 10, rx: 2 }],
        ['path', { d: 'M8 10.5V7a4 4 0 0 1 8 0v3.5' }],
        ['path', { d: 'M12 14.5v2.5' }],
    ],
    shield: [
        ['path', { d: 'M12 3 4.5 6v5.2c0 4.5 3 8.2 7.5 9.8 4.5-1.6 7.5-5.3 7.5-9.8V6L12 3Z' }],
        ['path', { d: 'm9 12 2.1 2.1L15.2 10' }],
    ],
    eye: [
        ['path', { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z' }],
        ['circle', { cx: 12, cy: 12, r: 3 }],
    ],
    eyeOff: [
        ['path', { d: 'M3 3l18 18' }],
        ['path', { d: 'M10.6 6.1A10.6 10.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16.5 16.5 0 0 1-3.3 3.9' }],
        ['path', { d: 'M6.5 7.7A16.6 16.6 0 0 0 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.4 4.1-.9' }],
        ['path', { d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' }],
    ],
    gamepad: [
        ['rect', { x: 2.5, y: 6.5, width: 19, height: 11, rx: 4.5 }],
        ['path', { d: 'M8 10v4M6 12h4' }],
        ['circle', { cx: 15.5, cy: 11, r: 0.75, fill: 'currentColor' }],
        ['circle', { cx: 17.5, cy: 13, r: 0.75, fill: 'currentColor' }],
    ],
    trophy: [
        ['path', { d: 'M7 4h10v5a5 5 0 0 1-10 0V4Z' }],
        ['path', { d: 'M7 6H4.5a2 2 0 0 0 0 4H7M17 6h2.5a2 2 0 0 1 0 4H17' }],
        ['path', { d: 'M12 14v4M8.5 20h7' }],
    ],
    barChart: [
        ['path', { d: 'M4 20h16' }],
        ['path', { d: 'M7 20v-7M12 20V6M17 20v-10' }],
    ],
    edit: [
        ['path', { d: 'M12 20h9' }],
        ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }],
    ],
    user: [
        ['circle', { cx: 12, cy: 8, r: 4 }],
        ['path', { d: 'M4.5 20a7.5 7.5 0 0 1 15 0' }],
    ],
    sparkles: [
        ['path', { d: 'm12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z' }],
        ['path', { d: 'm19 3 .7 1.8L21.5 5.5l-1.8.7L19 8l-.7-1.8L16.5 5.5l1.8-.7L19 3Z' }],
    ],
    keyboard: [
        ['rect', { x: 2.5, y: 5.5, width: 19, height: 13, rx: 2.5 }],
        ['path', { d: 'M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14.5h9' }],
    ],
    globe: [
        ['circle', { cx: 12, cy: 12, r: 9 }],
        ['path', { d: 'M3 12h18' }],
        ['ellipse', { cx: 12, cy: 12, rx: 4, ry: 9 }],
    ],
    fileText: [
        ['path', { d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z' }],
        ['path', { d: 'M14 3v5h5M9 13h6M9 17h4' }],
    ],
    bookOpen: [
        ['path', { d: 'M2.5 5.5h6a3.5 3.5 0 0 1 3.5 3.5v11a2.5 2.5 0 0 0-2.5-2.5h-7Z' }],
        ['path', { d: 'M21.5 5.5h-6A3.5 3.5 0 0 0 12 9v11a2.5 2.5 0 0 1 2.5-2.5h7Z' }],
    ],
    send: [
        ['path', { d: 'm21.5 3.5-9.5 17-3.2-6.8L2 10.5Z' }],
        ['path', { d: 'M21.5 3.5 8.8 13.7' }],
    ],
    database: [
        ['ellipse', { cx: 12, cy: 5.5, rx: 8, ry: 3 }],
        ['path', { d: 'M4 5.5v13c0 1.66 3.58 3 8 3s8-1.34 8-3v-13' }],
        ['path', { d: 'M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3' }],
    ],
    coffee: [
        ['path', { d: 'M17 8h1.5a3 3 0 0 1 0 6H17' }],
        ['path', { d: 'M4 8h13v7a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8Z' }],
        ['path', { d: 'M7 3.5v2M11 3.5v2M15 3.5v2' }],
    ],
    volume2: [
        ['path', { d: 'M11 5 6 9H3v6h3l5 4V5Z' }],
        ['path', { d: 'M15.5 8.5a5 5 0 0 1 0 7' }],
        ['path', { d: 'M18.5 5.5a9 9 0 0 1 0 13' }],
    ],
    volumeX: [
        ['path', { d: 'M11 5 6 9H3v6h3l5 4V5Z' }],
        ['path', { d: 'm22 9-6 6M16 9l6 6' }],
    ],
});

/** Render a crisp geometric icon SVG element. Never throws for unknown names. */
export function icon(name, { size = 15, className = '' } = {}) {
    const shapes = ICON_PATHS[name];
    const svg = svgEl('svg', {
        class: `cn-icon${className ? ` ${className}` : ''}`,
        viewBox: '0 0 24 24',
        width: String(size),
        height: String(size),
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.8',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        focusable: 'false',
    });
    if (!shapes) return svg;
    for (const [tag, attrs] of shapes) {
        svg.append(svgEl(tag, attrs));
    }
    return svg;
}

export function iconNames() {
    return Object.keys(ICON_PATHS);
}
