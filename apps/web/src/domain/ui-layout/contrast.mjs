/**
 * TC-27 pure WCAG 2.2 colour contrast and alpha-compositing helpers.
 *
 * Browser-safe and environment-pure: no node:* imports, no DOM access, no
 * network calls and no side effects on import. Used by both Node tests and the
 * in-page Chromium audit (via dynamic import from the virtual origin) so Node
 * and Chromium always apply the exact same sRGB math.
 *
 * Channels are returned as floats in [0, 255] and alpha in [0, 1].
 */

export const AA_TEXT_MIN = 4.5;
export const AA_INTERACTIVE_MIN = 3.0;

export const WEB_THEMES = Object.freeze(['light', 'dark']);
export const WEB_SKINS = Object.freeze(['soft', 'sketch']);
export const UI_LANGUAGES = Object.freeze(['vi', 'en']);

/** The 8 web combinations: light/dark x soft/sketch x vi/en. */
export function webCombinations() {
    const out = [];
    for (const theme of WEB_THEMES) {
        for (const skin of WEB_SKINS) {
            for (const lang of UI_LANGUAGES) {
                out.push(Object.freeze({ id: `${theme}-${skin}-${lang}`, theme, skin, lang }));
            }
        }
    }
    return out;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function parseAlpha(raw) {
    if (raw === undefined) return 1;
    const text = String(raw).trim();
    if (text.endsWith('%')) return clamp(parseFloat(text) / 100, 0, 1);
    return clamp(Number.parseFloat(text), 0, 1);
}

function parseChannel255(raw) {
    const text = String(raw).trim();
    if (text.endsWith('%')) return clamp((parseFloat(text) / 100) * 255, 0, 255);
    return clamp(Number.parseFloat(text), 0, 255);
}

function unitOrPercent(raw, scale) {
    const text = String(raw).trim();
    if (text.endsWith('%')) return clamp(parseFloat(text) / 100, 0, 1) * scale;
    return clamp(Number.parseFloat(text), 0, scale);
}

function linearToSrgb(channel) {
    const c = clamp(channel, 0, 1);
    const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return clamp(encoded * 255, 0, 255);
}

/** OKLab -> sRGB (Bjorn Ottosson matrices), channels returned in [0, 255]. */
function oklabToSrgb(L, a, b) {
    const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const r = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
    const bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
    return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(bl)];
}

function splitComponents(body) {
    const slash = body.indexOf('/');
    const main = slash === -1 ? body : body.slice(0, slash);
    const alphaPart = slash === -1 ? undefined : body.slice(slash + 1).trim();
    const tokens = main.trim().split(/[\s,]+/).filter(Boolean);
    return { tokens, alphaPart: alphaPart === '' ? undefined : alphaPart };
}

/**
 * Parse computed or authored CSS colours:
 * - hex #rgb / #rgba / #rrggbb / #rrggbbaa
 * - rgb() / rgba() with commas, spaces, percentages
 * - color(srgb r g b [/ a]) (what Chromium emits for color-mix(in srgb, ...))
 * - oklab(L a b [/ a]) and oklch(L C H [/ a]) (Chromium CSS Color 4 fallbacks)
 * - 'transparent'
 */
export function parseCssColor(input) {
    if (input && typeof input === 'object' && 'r' in input && 'g' in input && 'b' in input) {
        return { r: input.r, g: input.g, b: input.b, a: input.a === undefined ? 1 : input.a };
    }
    const text = String(input ?? '').trim();
    if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

    if (text.startsWith('#')) {
        const hex = text.slice(1);
        if (!/^[0-9a-fA-F]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) {
            throw new Error(`Invalid hex colour: ${text}`);
        }
        const expand = (s) => (s.length === 1 ? s + s : s);
        if (hex.length <= 4) {
            return {
                r: parseInt(expand(hex[0]), 16),
                g: parseInt(expand(hex[1]), 16),
                b: parseInt(expand(hex[2]), 16),
                a: hex.length === 4 ? parseInt(expand(hex[3]), 16) / 255 : 1,
            };
        }
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
    }

    const fn = /^([a-zA-Z-]+)\((.*)\)$/s.exec(text);
    if (!fn) throw new Error(`Unsupported CSS colour format: ${text}`);
    const name = fn[1].toLowerCase();
    const { tokens, alphaPart } = splitComponents(fn[2]);
    const a = parseAlpha(alphaPart);

    if (name === 'rgb' || name === 'rgba') {
        if (tokens.length < 3) throw new Error(`Malformed rgb() colour: ${text}`);
        return {
            r: parseChannel255(tokens[0]),
            g: parseChannel255(tokens[1]),
            b: parseChannel255(tokens[2]),
            a: alphaPart !== undefined ? a : parseAlpha(tokens[3]),
        };
    }

    if (name === 'color') {
        const space = tokens.shift()?.toLowerCase();
        if (space !== 'srgb' || tokens.length < 3) {
            throw new Error(`Only color(srgb ...) is supported, got: ${text}`);
        }
        const channel = (t) => unitOrPercent(t, 1) * 255;
        return {
            r: channel(tokens[0]),
            g: channel(tokens[1]),
            b: channel(tokens[2]),
            a: alphaPart !== undefined ? a : parseAlpha(tokens[3]),
        };
    }

    if (name === 'oklab' || name === 'oklch') {
        if (tokens.length < 3) throw new Error(`Malformed ${name}() colour: ${text}`);
        const L = unitOrPercent(tokens[0], 1);
        let aVal;
        let bVal;
        if (name === 'oklab') {
            // Percentage offsets around 0 map to +/-0.4 in OKLab.
            aVal = String(tokens[1]).endsWith('%') ? (parseFloat(tokens[1]) / 100) * 0.4 : Number.parseFloat(tokens[1]);
            bVal = String(tokens[2]).endsWith('%') ? (parseFloat(tokens[2]) / 100) * 0.4 : Number.parseFloat(tokens[2]);
        } else {
            const C = String(tokens[1]).endsWith('%') ? (parseFloat(tokens[1]) / 100) * 0.4 : Number.parseFloat(tokens[1]);
            const H = (parseFloat(tokens[2]) * Math.PI) / 180;
            aVal = C * Math.cos(H);
            bVal = C * Math.sin(H);
        }
        const [r, g, b] = oklabToSrgb(L, aVal, bVal);
        return { r, g, b, a: alphaPart !== undefined ? a : parseAlpha(tokens[3]) };
    }

    throw new Error(`Unsupported CSS colour function ${name}(): ${text}`);
}

/** Porter-Duff source-over compositing: out = fg*a + bg*(1-a) (for opaque bg). */
export function compositeColor(foreground, background) {
    const fg = parseCssColor(foreground);
    const bg = parseCssColor(background);
    const outA = fg.a + bg.a * (1 - fg.a);
    if (outA === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
        r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / outA,
        g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / outA,
        b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / outA,
        a: outA,
    };
}

/**
 * Resolve the effective background of stacked translucent layers.
 * `layers` are ordered from the element's own background outward (ancestors);
 * they are composited bottom-up over an opaque white base if nothing opaque.
 */
export function compositeBackgroundLayers(layers) {
    const list = Array.isArray(layers) ? layers : [layers];
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const layer = parseCssColor(list[i]);
        if (layer.a <= 0) continue;
        acc = compositeColor(layer, acc);
    }
    return acc;
}

/** WCAG 2.2 relative luminance using the exact sRGB transfer function. */
export function relativeLuminance(color) {
    const c = parseCssColor(color);
    const linear = (channel) => {
        const v = channel / 255;
        return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}

/** WCAG contrast ratio (L1 + 0.05) / (L2 + 0.05); fg is composited over bg first. */
export function contrastRatio(foreground, background) {
    const bg = parseCssColor(background);
    const solidFg = compositeColor(foreground, bg);
    const l1 = relativeLuminance(solidFg);
    const l2 = relativeLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export function roundRatio(ratio) {
    return Math.round(ratio * 100) / 100;
}

const hexByte = (v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0').toUpperCase();

/** Normalize any CSS colour to opaque #RRGGBB (composited over bg if translucent). */
export function toHexRgb(color, background = { r: 255, g: 255, b: 255, a: 1 }) {
    const c = compositeColor(color, background);
    return `#${hexByte(c.r)}${hexByte(c.g)}${hexByte(c.b)}`;
}

/** Parse Compose ARGB (#AARRGGBB) into CSS channel values for contrastRatio(). */
export function parseComposeArgb(input) {
    const text = String(input ?? '').trim();
    const m = /^#([0-9a-fA-F]{8})$/.exec(text);
    if (!m) throw new Error(`Expected 8-digit #AARRGGBB Compose colour, got: ${text}`);
    const h = m[1];
    return {
        a: parseInt(h.slice(0, 2), 16) / 255,
        r: parseInt(h.slice(2, 4), 16),
        g: parseInt(h.slice(4, 6), 16),
        b: parseInt(h.slice(6, 8), 16),
    };
}

/** Normalize any CSS colour to Compose-friendly #AARRGGBB (Color(0xAARRGGBB)). */
export function toComposeArgb(color) {
    const c = parseCssColor(color);
    return `#${hexByte(c.a * 255)}${hexByte(c.r)}${hexByte(c.g)}${hexByte(c.b)}`;
}
