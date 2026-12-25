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
