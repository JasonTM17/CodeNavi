/**
 * Pure token + component contract model for Phase 27 and Phase 28.
 *
 * Pure ESM domain leaf: zero node:* imports, zero DOM access, zero fetch, zero
 * clock/random reads and no side effects on import. Callers pass CSS/TS/Kotlin
 * source text and JSON data explicitly so Node audits and clean-tree tests
 * always evaluate the exact same committed inputs.
 */

export const TOKEN_LAYERS = Object.freeze(['primitive', 'semantic', 'component-variant']);
export const STATE_KEYS = Object.freeze(['error', 'warning', 'success', 'pending']);

export const WCAG_FLOORS = Object.freeze({
    text: 4.5,
    interactive: 3,
    separatorHairline: 1.1,
});

export const TOKEN_FILE_CASCADE = Object.freeze([
    'apps/web/src/styles/design-system/tokens/primitives.css',
    'apps/web/src/styles/design-system/tokens/themes.css',
    'apps/web/src/styles/design-system/tokens/skins.css',
    'apps/web/src/styles/design-system/tokens/base.css',
]);

export const SEMANTIC_STATES = Object.freeze([
    Object.freeze({
        state: 'error',
        labelVi: 'Lỗi',
        textToken: '--danger-ink',
        surfaceToken: '--danger-soft',
        accentToken: '--danger',
        evidenceSelector: '.cn-verdict.WA',
        extraEvidenceSelector: '.cn-field-error',
        owner: 'Design System · semantic status tokens (themes.css)',
    }),
    Object.freeze({
        state: 'warning',
        labelVi: 'Cảnh báo',
        textToken: '--warn',
        surfaceToken: '--warn-soft',
        accentToken: '--warn',
        evidenceSelector: '.cn-verdict.TLE',
        owner: 'Design System · semantic status tokens (themes.css)',
    }),
    Object.freeze({
        state: 'success',
        labelVi: 'Thành công',
        textToken: '--ok',
        surfaceToken: '--ok-soft',
        accentToken: '--ok',
        evidenceSelector: '.cn-verdict.AC',
        owner: 'Design System · semantic status tokens (themes.css)',
    }),
    Object.freeze({
        state: 'pending',
        labelVi: 'Chờ / đang chấm',
        textToken: '--accent-ink',
        surfaceToken: '--soft',
        accentToken: '--accent',
        evidenceSelector: '.cn-verdict.is-pending',
        owner: 'Design System · semantic accent/status tokens (themes.css)',
    }),
]);

export const CONTRAST_PAIR_SPECS = Object.freeze([
    ...[
        ['text', 'bg', 'chữ thân bài trên nền trang'],
        ['text', 'panel', 'chữ thân bài trên panel'],
        ['muted', 'bg', 'chữ phụ trên nền trang'],
        ['muted', 'panel', 'chữ phụ trên panel'],
        ['accent', 'bg', 'nhãn nhấn trên nền trang'],
        ['accent', 'panel', 'nhãn nhấn trên panel'],
        ['accent-ink', 'bg', 'chữ accent-ink trên nền trang'],
        ['accent-ink', 'panel', 'chữ accent-ink trên panel'],
        ['on-accent', 'accent', 'nhãn nút chính trên nền accent'],
        ['on-danger', 'danger', 'nhãn nút nguy hiểm trên nền danger'],
    ].map(([fg, bg, usageVi]) => Object.freeze({
        id: `text-${fg}-on-${bg}`,
        category: 'text',
        fgToken: `--${fg}`,
        bgToken: `--${bg}`,
        floor: WCAG_FLOORS.text,
        thresholdStandard: 'WCAG 2.1 SC 1.4.3 AA',
        usageVi,
    })),
    ...[
        ['line-strong', 'bg', 3, 'viền control (line-strong) trên nền trang'],
        ['line-strong', 'panel', 3, 'viền control (line-strong) trên panel'],
        ['line', 'panel', 1.1, 'đường hairline phân cách (sàn hiển thị, không phải chuẩn AA 3:1)'],
    ].map(([fg, bg, floor, usageVi]) => Object.freeze({
        id: `border-${fg}-on-${bg}`,
        category: 'border',
        fgToken: `--${fg}`,
        bgToken: `--${bg}`,
        floor,
        thresholdStandard: floor === 3 ? 'WCAG 2.1 SC 1.4.11 AA' : 'hairline visibility floor (theo convention contrast-tokens.test.mjs)',
        usageVi,
    })),
    ...[
        ['accent', 'panel', 'viền focus :focus-visible trên panel'],
        ['accent', 'bg', 'viền focus :focus-visible trên nền trang'],
        ['on-accent', 'accent', 'viền focus nút primary (on-accent) so với nền fill nút accent'],
        ['game-focus-ring', 'game-bg', 'vòng focus game trên nền game-bg'],
        ['game-focus-ring', 'game-surface', 'vòng focus game trên game-surface'],
    ].map(([fg, bg, usageVi]) => Object.freeze({
        id: `focus-${fg}-on-${bg}`,
        category: 'focus',
        fgToken: `--${fg}`,
        bgToken: `--${bg}`,
        floor: WCAG_FLOORS.interactive,
        thresholdStandard: 'WCAG 2.1 SC 1.4.11 non-text contrast',
        usageVi,
    })),
    ...['syn-kw', 'syn-str', 'syn-num', 'syn-cmt', 'syn-fn', 'syn-type'].flatMap((token) => [
        Object.freeze({
            id: `code-${token}-on-panel`,
            category: 'code',
            fgToken: `--${token}`,
            bgToken: '--panel',
            floor: WCAG_FLOORS.text,
            thresholdStandard: 'WCAG 2.1 SC 1.4.3 AA',
            usageVi: `syntax ${token} trên nền panel (cặp worst-case theo contrast-tokens.test.mjs)`,
        }),
        Object.freeze({
            id: `code-${token}-on-editor-bg`,
            category: 'code',
            fgToken: `--${token}`,
            bgToken: '--editor-bg',
            floor: WCAG_FLOORS.text,
            thresholdStandard: 'WCAG 2.1 SC 1.4.3 AA',
            usageVi: `syntax ${token} trên nền stage thật --editor-bg`,
        }),
    ]),
]);

const KOTLIN_TOKEN_MAP = Object.freeze({
    '--bg': 'BG',
    '--panel': 'PANEL',
    '--text': 'TEXT',
    '--muted': 'MUTED',
    '--accent': 'ACCENT',
    '--on-accent': 'ON_ACCENT',
    '--accent-2': 'ACCENT_2',
    '--soft': 'SOFT',
    '--line-strong': 'LINE_STRONG',
    '--line': 'LINE',
    '--danger': 'DANGER',
    '--on-danger': 'ON_DANGER',
});

const LAYER_OWNER = Object.freeze({
    primitive: 'Design System · nền tảng scale (primitives.css)',
    semantic: 'Design System · bảng màu ngữ nghĩa (themes.css + skins.css aliases)',
    'component-variant': 'Design System + Game Studio UI · biến thể bề mặt/component (themes.css, skins.css, primitives.css .cn-app)',
});

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function parseAlpha(raw) {
    if (raw === undefined || raw === '') return 1;
    const text = String(raw).trim();
    if (text.endsWith('%')) return clamp(parseFloat(text) / 100, 0, 1);
    return clamp(Number.parseFloat(text), 0, 1);
}

function parseChannel(raw) {
    const text = String(raw).trim();
    if (text.endsWith('%')) return clamp((parseFloat(text) / 100) * 255, 0, 255);
    return clamp(Number.parseFloat(text), 0, 255);
}

/** Parse opaque or alpha CSS colours used by tokens and Chromium getComputedStyle. */
export function parseCssColor(input) {
    if (input && typeof input === 'object' && 'r' in input) {
        return { r: input.r, g: input.g, b: input.b, a: input.a === undefined ? 1 : input.a };
    }
    const text = String(input ?? '').trim().toLowerCase();
    if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    if (text.startsWith('#')) {
        const hex = text.slice(1);
        if (!/^[0-9a-f]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) {
            throw new Error(`Invalid hex colour: ${input}`);
        }
        const ex = (s) => (s.length === 1 ? s + s : s);
        if (hex.length <= 4) {
            return {
                r: parseInt(ex(hex[0]), 16),
                g: parseInt(ex(hex[1]), 16),
                b: parseInt(ex(hex[2]), 16),
                a: hex.length === 4 ? parseInt(ex(hex[3]), 16) / 255 : 1,
            };
        }
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
    }
    const fn = /^([a-z-]+)\((.*)\)$/s.exec(text);
    if (!fn) throw new Error(`Unsupported CSS colour: ${input}`);
    const name = fn[1];
    const body = fn[2];
    const slash = body.indexOf('/');
    const main = slash === -1 ? body : body.slice(0, slash);
    const alphaPart = slash === -1 ? undefined : body.slice(slash + 1).trim();
    const parts = main.trim().split(/[\s,]+/).filter(Boolean);
    if (name === 'rgb' || name === 'rgba') {
        if (parts.length < 3) throw new Error(`Malformed rgb colour: ${input}`);
        return {
            r: parseChannel(parts[0]),
            g: parseChannel(parts[1]),
            b: parseChannel(parts[2]),
            a: alphaPart !== undefined ? parseAlpha(alphaPart) : parts[3] !== undefined ? parseAlpha(parts[3]) : 1,
        };
    }
    if (name === 'color' && parts[0] === 'srgb' && parts.length >= 4) {
        return {
            r: clamp(parseFloat(parts[1]), 0, 1) * 255,
            g: clamp(parseFloat(parts[2]), 0, 1) * 255,
            b: clamp(parseFloat(parts[3]), 0, 1) * 255,
            a: alphaPart !== undefined ? parseAlpha(alphaPart) : 1,
        };
    }
    throw new Error(`Unsupported CSS colour format: ${input}`);
}

/** WCAG relative luminance with exact sRGB linearisation. */
export function relativeLuminance(color) {
    const c = parseCssColor(color);
    const lin = (channel) => {
        const v = channel / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** Composite foreground alpha over background (background composited over white if translucent). */
export function compositeOver(fg, bg) {
    const f = parseCssColor(fg);
    const b0 = parseCssColor(bg);
    const b = b0.a < 1 ? compositeOver(b0, { r: 255, g: 255, b: 255, a: 1 }) : b0;
    const a = f.a + b.a * (1 - f.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
        r: (f.r * f.a + b.r * b.a * (1 - f.a)) / a,
        g: (f.g * f.a + b.g * b.a * (1 - f.a)) / a,
        b: (f.b * f.a + b.b * b.a * (1 - f.a)) / a,
        a,
    };
}

export function contrastRatio(foreground, background) {
    const bg = compositeOver(background, { r: 255, g: 255, b: 255, a: 1 });
    const fg = compositeOver(foreground, bg);
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

export const roundRatio = (ratio) => Math.round(ratio * 100) / 100;

const hex2 = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');

/** Canonical lower-case #rrggbb (opaque) or #rrggbbaa (alpha < 1) key. */
export function normalizeColorKey(input) {
    const c = parseCssColor(input);
    const base = `${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
    if (c.a >= 0.999) return `#${base}`;
    return `#${base}${hex2(c.a * 255)}`;
}

export function toUpperHex6(input) {
    const key = normalizeColorKey(input);
    return key.slice(0, 7).toUpperCase();
}

export function parseComposeArgb(value) {
    const m = /^#([0-9a-fA-F]{8})$/.exec(String(value ?? '').trim());
    if (!m) throw new Error(`Expected #AARRGGBB, got ${value}`);
    const h = m[1];
    return {
        a: parseInt(h.slice(0, 2), 16) / 255,
        r: parseInt(h.slice(2, 4), 16),
        g: parseInt(h.slice(4, 6), 16),
        b: parseInt(h.slice(6, 8), 16),
    };
}

export function stripCssComments(css) {
    return String(css ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function collapse(text) {
    return String(text).replace(/\s+/g, ' ').trim();
}

/**
 * Parse CSS rules with brace-balanced blocks. Rules inside @media/@supports
 * are included with their atRule chain recorded in source order.
 */
export function parseCssRules(cssText) {
    const source = stripCssComments(cssText);
    const out = [];
    const walk = (text, atRules) => {
        let cursor = 0;
        while (cursor < text.length) {
            while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
            if (cursor >= text.length) break;
            const open = text.indexOf('{', cursor);
            if (open === -1) break;
            const header = collapse(text.slice(cursor, open));
            let depth = 0;
            let close = open;
            for (; close < text.length; close += 1) {
                if (text[close] === '{') depth += 1;
                else if (text[close] === '}') {
                    depth -= 1;
                    if (depth === 0) break;
                }
            }
            const body = text.slice(open + 1, close);
            if (header.startsWith('@media') || header.startsWith('@supports') || header.startsWith('@layer')) {
                walk(body, [...atRules, header]);
            } else if (!header.startsWith('@keyframes')) {
                const declarations = [];
                for (const rawDecl of body.split(';')) {
                    const colon = rawDecl.indexOf(':');
                    if (colon <= 0) continue;
                    const property = rawDecl.slice(0, colon).trim();
                    const value = rawDecl.slice(colon + 1).trim();
                    if (!property || !value || property.includes('{') || property.includes('}')) continue;
                    declarations.push({ property, value: collapse(value) });
                }
                out.push({
                    selector: header,
                    selectors: header.split(',').map((s) => collapse(s)).filter(Boolean),
                    declarations,
                    atRules: [...atRules],
                });
            }
            cursor = close + 1;
        }
    };
    walk(source, []);
    return out;
}

/** Balanced var() extraction that handles nested var() and commas in fallbacks. */
export function extractVarReferences(valueText) {
    const text = String(valueText ?? '');
    const out = [];
    for (let i = 0; i < text.length; i += 1) {
        if (!text.startsWith('var(', i)) continue;
        let depth = 1;
        let j = i + 4;
        let comma = -1;
        for (; j < text.length && depth > 0; j += 1) {
            const ch = text[j];
            if (ch === '(') depth += 1;
            else if (ch === ')') depth -= 1;
            else if (ch === ',' && depth === 1 && comma === -1) comma = j;
        }
        const end = depth === 0 ? j - 1 : text.length;
        const inner = text.slice(i + 4, end).trim();
        const nameMatch = /^(--[A-Za-z0-9_-]+)/.exec(inner);
        if (nameMatch) {
            out.push({
                name: nameMatch[1],
                fallback: comma >= 0 ? text.slice(comma + 1, end).trim() : null,
            });
        }
        i = i + 3;
    }
    return out;
}

function findVarCalls(text) {
    const calls = [];
    for (let i = 0; i < text.length; i += 1) {
        if (!text.startsWith('var(', i)) continue;
        let depth = 1;
        let j = i + 4;
        let comma = -1;
        for (; j < text.length && depth > 0; j += 1) {
            const ch = text[j];
            if (ch === '(') depth += 1;
            else if (ch === ')') depth -= 1;
            else if (ch === ',' && depth === 1 && comma === -1) comma = j;
        }
        const end = depth === 0 ? j - 1 : text.length;
        const inner = text.slice(i + 4, end).trim();
        const m = /^(--[A-Za-z0-9_-]+)/.exec(inner);
        if (m) {
            calls.push({
                start: i,
                end: depth === 0 ? j : text.length,
                name: m[1],
                fallback: comma >= 0 ? text.slice(comma + 1, end) : null,
            });
        }
        i = j > i + 4 ? j - 1 : i + 3;
    }
    return calls;
}

/** Recursively resolve var(--x, fallback) chains against a lookup Map/object. */
export function resolveCssValue(value, lookup, seen = new Set()) {
    const get = lookup instanceof Map ? (k) => lookup.get(k) : (k) => lookup?.[k];
    let text = String(value ?? '').trim();
    for (let pass = 0; pass < 32; pass += 1) {
        const calls = findVarCalls(text);
        if (!calls.length) return text.replace(/\s+/g, ' ').trim();
        let next = '';
        let cursor = 0;
        for (const call of calls) {
            next += text.slice(cursor, call.start);
            const target = get(call.name);
            if (target !== undefined && String(target).trim() !== '') {
                if (seen.has(call.name)) {
                    throw new Error(`Circular CSS variable reference involving ${call.name}`);
                }
                next += resolveCssValue(String(target), lookup, new Set([...seen, call.name]));
            } else if (call.fallback !== null && call.fallback.trim() !== '') {
                next += resolveCssValue(call.fallback, lookup, new Set(seen));
            } else {
                next += `var(${call.name})`;
            }
            cursor = call.end;
        }
        next += text.slice(cursor);
        next = next.replace(/\s+/g, ' ').trim();
        if (next === text) return next;
        text = next;
    }
    return text;
}

function rightmostCompound(selector) {
    let depth = 0;
    let lastBoundaryEnd = 0;
    for (let i = 0; i < selector.length; i += 1) {
        const ch = selector[i];
        if (ch === '[' || ch === '(') depth += 1;
        else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
        else if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '>' || ch === '+' || ch === '~')) {
            lastBoundaryEnd = i + 1;
        }
    }
    return selector.slice(lastBoundaryEnd).trim();
}

function selectorSpecificity(selector) {
    const noStrings = selector.replace(/\[[^\]]*\]/g, '[]');
    const ids = (noStrings.match(/#[\w-]+/g) || []).length;
    const classesAttrs =
        (noStrings.match(/\.[\w-]+/g) || []).length + (noStrings.match(/\[\]/g) || []).length;
    const withoutClasses = selector
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/#[\w-]+/g, ' ')
        .replace(/\.[\w-]+/g, ' ')
        .replace(/::[\w-]+(\([^)]*\))?/g, ' ')
        .replace(/:(?:not|is|where|has)\(|\)/g, ' ')
        .replace(/:not-[\w-]+|:(?:hover|focus-visible|focus|active|disabled|enabled|root|empty|first-child|last-child|nth-child\([^)]*\))/g, ' ');
    const types = (withoutClasses.match(/(?:^|[\s>+~,(])([a-zA-Z][\w-]*)/g) || []).map((s) => s.trim()).filter(Boolean).length;
    return [ids, classesAttrs, types];
}

function compareSpecificity(a, b) {
    for (let i = 0; i < 3; i += 1) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

/** Match a rule selector against <html data-theme data-skin> or .cn-app inside it. */
function matchTokenScopeSelector(selector, targetKind, theme, skin) {
    const rc = rightmostCompound(selector);
    if (targetKind === 'html') {
        if (!(rc === ':root' || (rc.startsWith('html') && !rc.includes('.cn-app')))) return null;
    } else if (!rc.includes('.cn-app')) {
        return null;
    }

    // Extract :not(...) inner expressions, then strip them for positive attribute matching.
    const notExprs = [];
    const cleaned = selector.replace(/:not\(([^()]*(?:\([^()]*\))?[^()]*)\)/g, (_, inner) => {
        notExprs.push(inner);
        return '';
    });
    const attrValues = (text, attr) => [...text.matchAll(new RegExp(`\\[${attr}=['"]?([a-zA-Z-]+)['"]?\\]`, 'g'))].map((m) => m[1]);
    for (const v of attrValues(cleaned, 'data-theme')) if (v !== theme) return null;
    for (const v of attrValues(cleaned, 'data-skin')) if (v !== skin) return null;
    for (const expr of notExprs) {
        for (const v of attrValues(expr, 'data-theme')) if (v === theme) return null;
        for (const v of attrValues(expr, 'data-skin')) if (v === skin) return null;
    }
    // :root pseudo-class on rightmost only applies to html target (already filtered above).
    return selectorSpecificity(selector);
}

const DEFAULT_SKIN_SCOPE = 'soft';

function isLightBaseSelector(selector) {
    return selector === ':root' || selector === '.cn-app' || /^html\[data-theme='light'\] \.cn-app$/.test(selector);
}

function isDarkAppSelector(selector) {
    if (!selector.includes("data-theme='dark'")) return false;
    if (selector.includes('[data-skin=')) return false;
    return !selector.includes(':not(');
}

function computeThemeRawTokens(tokenRulesByPath, theme, skin = DEFAULT_SKIN_SCOPE) {
    const htmlBest = new Map();
    const appBest = new Map();
    let order = 0;
    for (const { rules } of tokenRulesByPath) {
        for (const rule of rules) {
            for (const d of rule.declarations) {
                if (!d.property.startsWith('--')) continue;
                for (const selector of rule.selectors) {
                    order += 1;
                    const htmlSpec = matchTokenScopeSelector(selector, 'html', theme, skin);
                    if (htmlSpec) {
                        const prev = htmlBest.get(d.property);
                        if (!prev || compareSpecificity(htmlSpec, prev.spec) >= 0) {
                            htmlBest.set(d.property, { value: d.value, spec: htmlSpec, order });
                        }
                    }
                    const appSpec = matchTokenScopeSelector(selector, 'app', theme, skin);
                    if (appSpec) {
                        const prev = appBest.get(d.property);
                        if (!prev || compareSpecificity(appSpec, prev.spec) >= 0) {
                            appBest.set(d.property, { value: d.value, spec: appSpec, order });
                        }
                    }
                }
            }
        }
    }
    const merged = new Map();
    for (const [k, v] of htmlBest) merged.set(k, v.value);
    for (const [k, v] of appBest) merged.set(k, v.value);
    return merged;
}

const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function classifyToken(name, rawInPrimitivesRoot, resolvedLight, hasDarkOverride, scopes) {
    const nonGlobalScopes = scopes.filter((s) => !isLightBaseSelector(s) && !isDarkAppSelector(s));
    let group;
    let layer;
    if (
        name.startsWith('--game-') ||
        name.startsWith('--node-') ||
        name.startsWith('--surface-hero-') ||
        name.startsWith('--track-active-') ||
        name === '--editor-bg' ||
        name === '--focus-ring' ||
        name === '--canvas-grid' ||
        name === '--control-radius' ||
        (nonGlobalScopes.length > 0 && scopes.every((s) => !isLightBaseSelector(s)))
    ) {
        layer = 'component-variant';
        if (name.startsWith('--game-')) group = 'game-surface-variant';
        else if (name === '--focus-ring' || name === '--canvas-grid') group = 'component-effect-variant';
        else group = 'surface-control-variant';
    } else if (
        /^--space-\d+$/.test(name) ||
        /^--radius-(xs|sm|md|lg|xl|2xl|pill|app)$/.test(name) ||
        /^--text-(2xs|xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|hero)$/.test(name) ||
        /^--font-(heading|ui|mono)$/.test(name) ||
        /^--w-\d+$/.test(name) ||
        /^--dur-\d+$/.test(name) ||
        name === '--ease' ||
        name === '--ease-out' ||
        name === '--target-touch' ||
        name === '--tool-height' ||
        name === '--app-max' ||
        /^--z-(sticky|dropdown|drawer|modal|toast|tour)$/.test(name) ||
        name === '--editor-leading' ||
        name === '--cursor-row' ||
        name === '--editor-scroll' ||
        /^--hm-\d$/.test(name)
    ) {
        layer = 'primitive';
        if (/^--space-/.test(name)) group = 'space-scale';
        else if (/^--radius-/.test(name)) group = 'radius-scale';
        else if (/^--text-/.test(name)) group = 'type-scale';
        else if (/^--font-/.test(name)) group = 'font-family-scale';
        else if (/^--w-/.test(name)) group = 'font-weight-scale';
        else if (/^--dur-/.test(name) || name.startsWith('--ease')) group = 'motion-scale';
        else if (/^--hm-/.test(name)) group = 'heatmap-ramp';
        else group = 'layout-primitive';
    } else {
        layer = 'semantic';
        if (name.startsWith('--syn-')) group = 'syntax';
        else if (name.startsWith('--pillar-')) group = 'pillar-identity';
        else if (/^--(danger|ok|warn)/.test(name)) group = 'status';
        else if (/^--line/.test(name)) group = 'border';
        else if (name.startsWith('--shadow')) group = 'elevation-shadow';
        else if (name.startsWith('--sky') || name.startsWith('--info') || name.endsWith('-viz') || name === '--gold' || name.startsWith('--uml-')) group = 'dataviz-palette';
        else if (name.startsWith('--track') || name === '--control-radius' || name === '--font-display') group = 'skin-alias';
        else group = 'core-semantic-palette';
    }
    void rawInPrimitivesRoot;
    void resolvedLight;
    void hasDarkOverride;
    return { layer, group, owner: LAYER_OWNER[layer] };
}

function valueKindOf(value) {
    const v = String(value ?? '').trim();
    try {
        parseCssColor(v);
        return 'color';
    } catch {
        // not a plain colour
    }
    if (/^-?\d+(?:\.\d+)?(?:px|rem)$/.test(v)) return 'dimension';
    if (v.includes('px') || v.includes('rem')) {
        if (/^(0|-?\d)/.test(v) && !v.includes('cubic-bezier')) return 'shadow-or-dimension-list';
    }
    if (/^-?\d+(?:\.\d+)?$/.test(v)) return 'number';
    if (v.endsWith('ms') || v.endsWith('s')) return 'time';
    if (v.includes('sans-serif') || v.includes('monospace')) return 'font-family';
    return 'other';
}

function findRulesBySelector(rules, exactSelector) {
    return rules.filter((rule) => rule.selectors.includes(exactSelector) || rule.selector === exactSelector);
}

function ruleUsesToken(rule, propertyPrefix, tokenName) {
    if (!rule) return false;
    return rule.declarations.some(
        (d) => d.property.startsWith(propertyPrefix) && extractVarReferences(d.value).some((r) => r.name === tokenName),
    );
}

/** Parse Ant Design theme-provider.tsx dynamic token bindings from real source (empty when AntD is sunsetted). */
export function parseAntdThemeBindings(sourceText) {
    const source = stripCssComments(String(sourceText ?? '')).replace(/^\s*\/\/.*$/gm, '');
    if (!source.trim() || !source.includes('token: {')) {
        return { dynamic: [], staticValues: [], localBindings: [] };
    }
    const locals = {};
    for (const m of source.matchAll(/const\s+(\w+)\s*=\s*token\('([^']+)'\)/g)) {
        locals[m[1]] = `--${m[2]}`;
    }

    function extractObjectAfter(openBraceIndex) {
        let depth = 0;
        for (let i = openBraceIndex; i < source.length; i += 1) {
            if (source[i] === '{') depth += 1;
            else if (source[i] === '}') {
                depth -= 1;
                if (depth === 0) return { body: source.slice(openBraceIndex + 1, i), end: i };
            }
        }
        throw new Error('Unbalanced object literal in theme-provider.tsx');
    }

    function splitTopLevelEntries(body) {
        const parts = [];
        let start = 0;
        let depth = 0;
        let quote = null;
        for (let i = 0; i < body.length; i += 1) {
            const ch = body[i];
            if (quote) {
                if (ch === quote && body[i - 1] !== '\\') quote = null;
                continue;
            }
            if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
            if (ch === '{' || ch === '(' || ch === '[') depth += 1;
            else if (ch === '}' || ch === ')' || ch === ']') depth -= 1;
            else if (ch === ',' && depth === 0) {
                parts.push(body.slice(start, i));
                start = i + 1;
            }
        }
        parts.push(body.slice(start));
        return parts.map((p) => p.trim()).filter(Boolean);
    }

    function parseEntries(body, antdPrefix, into) {
        for (const entry of splitTopLevelEntries(body)) {
            const colon = entry.indexOf(':');
            if (colon <= 0) continue;
            const key = entry.slice(0, colon).trim();
            const rest = entry.slice(colon + 1).trim();
            if (key.startsWith("'") || key.startsWith('"')) continue;
            if (rest.startsWith('{')) {
                parseEntries(rest.slice(1, -1), `${antdPrefix}.${key}`, into);
                continue;
            }
            let cssToken = null;
            const direct = /^token\('([^']+)'\)$/.exec(rest);
            if (direct) cssToken = `--${direct[1]}`;
            else if (Object.prototype.hasOwnProperty.call(locals, rest)) cssToken = locals[rest];
            if (cssToken) {
                into.push({
                    antdTokenKey: key,
                    antdTokenPath: `${antdPrefix}.${key}`,
                    cssToken,
                    bindingExpression: rest,
                    cssTokenFromAdapter: true,
                });
            } else {
                staticAntdValues.push({ antdTokenKey: key, antdTokenPath: `${antdPrefix}.${key}`, expression: rest.replace(/\s+/g, ' ') });
            }
        }
    }

    const staticAntdValues = [];
    const tokenIdx = source.indexOf('\n            token: {');
    const tokenSearchFrom = tokenIdx >= 0 ? tokenIdx : source.indexOf('token: {');
    const tokenOpen = source.indexOf('{', tokenSearchFrom);
    const globalBody = extractObjectAfter(tokenOpen).body;
    const dynamic = [];
    parseEntries(globalBody, 'token', dynamic);

    const compIdx = source.indexOf('components: {');
    if (compIdx !== -1) {
        const compOpen = source.indexOf('{', compIdx);
        const compBody = extractObjectAfter(compOpen).body;
        for (const entry of splitTopLevelEntries(compBody)) {
            const colon = entry.indexOf(':');
            if (colon <= 0) continue;
            const compName = entry.slice(0, colon).trim();
            const rest = entry.slice(colon + 1).trim();
            if (!rest.startsWith('{')) continue;
            parseEntries(rest.slice(1, -1), `components.${compName}`, dynamic);
        }
    }

    dynamic.sort((a, b) => cmpCodepoint(a.antdTokenPath, b.antdTokenPath));
    staticAntdValues.sort((a, b) => cmpCodepoint(a.antdTokenPath, b.antdTokenPath));
    return {
        dynamic,
        staticValues: staticAntdValues,
        localBindings: Object.entries(locals).map(([name, cssToken]) => ({ localName: name, cssToken })).sort((a, b) => cmpCodepoint(a.localName, b.localName)),
    };
}

function parseKotlinTokens(themeTokensSource) {
    const constants = {};
    for (const m of String(themeTokensSource).matchAll(/const\s+val\s+(LIGHT|DARK)_HEX_(\w+)\s*=\s*0x([0-9A-Fa-f]+)L/g)) {
        constants[`${m[1]}_HEX_${m[2]}`] = `#${m[3].slice(-6).toUpperCase()}`;
    }
    const slots = {};
    for (const m of String(themeTokensSource).matchAll(/\b(background|surface|onBackground|onSurface|onSurfaceVariant|primary|onPrimary|secondary|surfaceVariant|outline|outlineVariant|error|onError)\s*=\s*Color\(DesignTokens\.(LIGHT|DARK)_HEX_(\w+)\)/g)) {
        const key = `${m[2]}_HEX_${m[3]}`;
        if (!slots[key]) slots[key] = m[1];
    }
    return { constants, slots };
}

function proposedKotlinConstantBase(cssToken) {
    return cssToken.replace(/^--/, '').toUpperCase().replace(/-/g, '_');
}

const USAGE_EXAMPLE_DEFS = Object.freeze([
    {
        inventoryGroups: ['status'],
        group: 'status-error',
        tokens: ['--danger-ink', '--danger-soft', '--danger'],
        selector: '.cn-field-error',
        expectedDecls: [{ property: 'color', token: '--danger-ink' }],
        rightVi: 'Dùng var(--danger-ink) cho chữ lỗi trên nền panel hoặc --danger-soft như .cn-field-error.',
        rightExtraRule: { selector: '.cn-verdict.WA', expectedDecls: [{ property: 'color', token: '--danger-ink' }, { property: 'background', token: '--danger-soft' }] },
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode màu hex chữ lỗi (color: #b01735) thay vì token ngữ nghĩa --danger-ink; hex trùng token sáng nhưng bỏ qua alias dark theme.',
        wrongCss: 'color: #b01735;',
    },
    {
        inventoryGroups: [],
        group: 'status-success',
        tokens: ['--ok', '--ok-soft'],
        selector: '.cn-verdict.AC',
        expectedDecls: [{ property: 'color', token: '--ok' }, { property: 'background', token: '--ok-soft' }],
        rightVi: 'Badge đạt dùng cặp var(--ok) trên var(--ok-soft) theo đúng quy tắc .cn-verdict.AC.',
        wrongKind: 'contrast-fail',
        wrongVi: 'Dùng token hairline --line làm màu chữ trạng thái trên --panel: tương phản rơi xuống dưới 4.5:1.',
        wrongFgToken: '--line',
        wrongBgToken: '--panel',
        wrongFloor: 4.5,
    },
    {
        inventoryGroups: [],
        group: 'status-warning',
        tokens: ['--warn', '--warn-soft'],
        selector: '.cn-verdict.TLE',
        expectedDecls: [{ property: 'color', token: '--warn' }, { property: 'background', token: '--warn-soft' }],
        rightVi: 'Trạng thái cảnh báo/TLE dùng --warn trên --warn-soft.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Thay cặp token ngữ nghĩa bằng literal hex #9a5400 hardcode trong selector component (hex này cũng trùng --pillar-sd trong inventory).',
        wrongCss: 'color: #9a5400;',
    },
    {
        inventoryGroups: [],
        group: 'status-pending',
        tokens: ['--accent-ink', '--soft'],
        selector: '.cn-verdict.is-pending',
        expectedDecls: [{ property: 'color', token: '--accent-ink' }, { property: 'background', token: '--soft' }],
        rightVi: 'Verdict đang chạy dùng lớp thật .is-pending với --accent-ink trên --soft và text trạng thái, không bịa phần trăm.',
        wrongKind: 'contrast-fail',
        wrongVi: 'Dùng chữ --line trên nền --soft cho trạng thái chờ làm chỉ báo chữ khó đọc.',
        wrongFgToken: '--line',
        wrongBgToken: '--soft',
        wrongFloor: 4.5,
    },
    {
        inventoryGroups: ['border'],
        group: 'border',
        tokens: ['--line-strong', '--line'],
        selector: '.cn-input',
        expectedDecls: [{ property: 'border', token: '--line-strong' }, { property: 'background-color', token: '--panel' }],
        rightVi: 'Viền ô nhập dùng var(--line-strong) trên nền --panel để đạt SC 1.4.11 (3:1).',
        wrongKind: 'contrast-fail',
        wrongVi: 'Lấy --line (hairline ~1.25:1) thay --line-strong làm viền nhận diện control duy nhất: thấp hơn 3:1.',
        wrongFgToken: '--line',
        wrongBgToken: '--panel',
        wrongFloor: 3,
    },
    {
        inventoryGroups: ['syntax'],
        group: 'syntax',
        tokens: ['--syn-kw', '--syn-str', '--syn-num', '--syn-cmt', '--syn-fn', '--syn-type'],
        selector: '.cn-hl-kw',
        expectedDecls: [{ property: 'color', token: '--syn-kw' }],
        rightVi: 'Highlight editor dùng class .cn-hl-* gắn token --syn-* (đạt 4.5:1 trên --editor-bg và --panel).',
        wrongKind: 'contrast-fail',
        wrongVi: 'Dùng màu hairline --line cho token từ khóa trong code trên --panel.',
        wrongFgToken: '--line',
        wrongBgToken: '--panel',
        wrongFloor: 4.5,
    },
    {
        inventoryGroups: [],
        group: 'accent-action',
        tokens: ['--accent', '--on-accent'],
        selector: '.cn-button.primary',
        expectedDecls: [{ property: 'background', token: '--accent' }, { property: 'color', token: '--on-accent' }],
        rightVi: 'Nút hành động chính ghép nền --accent với chữ --on-accent như .cn-button.primary.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode chữ trắng #ffffff trên nền accent thay vì var(--on-accent) (theme tối nền mint sáng cần chữ tối).',
        wrongCss: 'color: #ffffff;',
    },
    {
        inventoryGroups: ['core-semantic-palette'],
        group: 'core-semantic-palette',
        tokens: ['--accent', '--text', '--panel'],
        selector: '.cn-button.primary',
        expectedDecls: [{ property: 'background', token: '--accent' }],
        rightVi: 'Bề mặt và chữ dùng token semantic theo vai trò (như --accent cho nút chính, --text cho thân chữ).',
        wrongKind: 'primitive-layer-token',
        wrongToken: '--hm-4',
        rightSemanticToken: '--accent',
        wrongVi: 'Gọi thẳng token thang màu primitive --hm-4 (bậc ramp heatmap) làm nền nút chính thay vì semantic --accent — ràng buộc vào scale thô thay vì vai trò ngữ nghĩa.',
        wrongCss: 'background: var(--hm-4);',
    },
    {
        inventoryGroups: ['component-effect-variant'],
        group: 'focus',
        tokens: ['--accent', '--focus-ring'],
        selector: '.cn-app :focus-visible',
        expectedDecls: [{ property: 'outline', token: '--accent' }],
        rightVi: 'Chỉ báo bàn phím thật dùng outline var(--accent) trên :focus-visible; --focus-ring chỉ là lớp box-shadow phụ trợ.',
        wrongKind: 'invisible-focus-hex',
        wrongVi: 'Map nguyên hex #00000000 của --focus-ring trong JSON Android làm màu vòng focus duy nhất: alpha=0, tỉ lệ 1.00:1, mất chỉ báo.',
        wrongCss: 'outline-color: #00000000;',
        wrongColor: '#00000000',
        wrongBgToken: '--panel',
    },
    {
        inventoryGroups: ['game-surface-variant'],
        group: 'game-surface-variant',
        tokens: ['--game-surface', '--game-line-strong'],
        selector: '.cn-game',
        expectedDecls: [{ property: 'background-color', token: '--game-bg' }],
        rightVi: 'Trong phạm vi .cn-game dùng alias --bg/--panel hoặc --game-bg/--game-surface thay vì hardcode màu sáng.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode literal #ffffff cho .cn-game .cn-sd-star-pin thay vì token bề mặt theo theme (--panel); hồi quy từ lỗi cũ đã được dọn sạch (0 hex trùng palette ngoài file token).',
        wrongCss: 'background: #ffffff;',
    },
    {
        inventoryGroups: ['surface-control-variant'],
        group: 'surface-control-variant',
        tokens: ['--editor-bg', '--track-active-bg'],
        selector: '.cn-editor-stage',
        expectedDecls: [{ property: 'background', token: '--editor-bg' }],
        rightVi: 'Stage editor dùng biến thể bề mặt --editor-bg để khớp light/dark.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode #ffffff cho nền stage editor khiến dark theme vẫn sáng chói.',
        wrongCss: 'background: #ffffff;',
    },
    {
        inventoryGroups: ['space-scale'],
        group: 'space-scale',
        tokens: ['--space-3', '--space-4'],
        selector: '.cn-input',
        expectedDecls: [{ property: 'padding', token: '--space-3' }],
        rightVi: 'Khoảng cách control dùng scale var(--space-3) như padding của .cn-input.',
        wrongKind: 'hardcoded-dimension',
        wrongVi: 'Viết cứng padding 12px thay vì tham chiếu scale --space-3 (12px trùng nhiều token khác nhau trong inventory).',
        wrongCss: 'padding: 0 12px;',
    },
    {
        inventoryGroups: ['radius-scale'],
        group: 'radius-scale',
        tokens: ['--radius-sm'],
        selector: '.cn-input',
        expectedDecls: [{ property: 'border-radius', token: '--radius-sm' }],
        rightVi: 'Bo góc input dùng var(--radius-sm) để đồng bộ scale bo góc control.',
        wrongKind: 'hardcoded-dimension',
        wrongVi: 'Hardcode border-radius 7px nằm ngoài scale bo góc đã khai báo.',
        wrongCss: 'border-radius: 7px;',
    },
    {
        inventoryGroups: ['type-scale'],
        group: 'type-scale',
        tokens: ['--text-md'],
        selector: '.cn-input',
        expectedDecls: [{ property: 'font-size', token: '--text-md' }],
        rightVi: 'Cỡ chữ input dùng --text-md theo type scale thống nhất.',
        wrongKind: 'hardcoded-dimension',
        wrongVi: 'Hardcode font-size 13px thay vì gọi token cỡ chữ.',
        wrongCss: 'font-size: 13px;',
    },
    {
        inventoryGroups: ['font-family-scale'],
        group: 'font-family-scale',
        tokens: ['--font-mono', '--font-ui'],
        selector: '.cn-pre',
        expectedDecls: [{ property: 'font', token: '--font-mono' }],
        rightVi: 'Khối pre/code dùng --font-mono có sẵn chuỗi font dự phòng.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode font-family "Arial" cho code bỏ qua họ mono và fallback stack.',
        wrongCss: 'font-family: "Arial";',
    },
    {
        inventoryGroups: ['font-weight-scale'],
        group: 'font-weight-scale',
        tokens: ['--w-500'],
        selector: '.cn-button',
        expectedDecls: [{ property: 'font-weight', token: '--w-500' }],
        rightVi: 'Nhãn nút dùng bậc weight token --w-500 (nút .primary nâng lên --w-600).',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode font-weight 900 ngoài bảng weight token.',
        wrongCss: 'font-weight: 900;',
    },
    {
        inventoryGroups: ['motion-scale'],
        group: 'motion-scale',
        tokens: ['--dur-1', '--ease-out'],
        selector: '.cn-input',
        expectedDecls: [{ property: 'transition', token: '--dur-1' }],
        rightVi: 'Chuyển động viền input dùng thởi lượng token var(--dur-1).',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode transition 900ms chậm và không tôn trọng scale motion.',
        wrongCss: 'transition: all 900ms linear;',
    },
    {
        inventoryGroups: ['layout-primitive'],
        group: 'layout-primitive',
        tokens: ['--app-max'],
        selector: '.cn-history-section',
        expectedDecls: [{ property: 'max-width', token: '--app-max' }],
        rightVi: 'Giới hạn bề rộng layout dùng var(--app-max).',
        wrongKind: 'hardcoded-dimension',
        wrongVi: 'Hardcode max-width 1200px lệch khỏi layout token --app-max (1360px).',
        wrongCss: 'max-width: 1200px;',
    },
    {
        inventoryGroups: ['heatmap-ramp'],
        group: 'heatmap-ramp',
        tokens: ['--hm-0', '--hm-1', '--hm-2', '--hm-3', '--hm-4'],
        selector: '.cn-hm-cell.lv-1',
        expectedDecls: [{ property: 'background', token: '--hm-1' }],
        rightVi: 'Bậc màu heatmap chỉ dùng cho fill ô heatmap (.cn-hm-cell.lv-1) đúng vai trò ramp.',
        wrongKind: 'contrast-fail',
        wrongVi: 'Lấy bậc primitive --hm-1 (màu nền nhạt) làm màu chữ trên --panel thì tương phản thấp hơn nhiều so với 4.5:1.',
        wrongFgToken: '--hm-1',
        wrongBgToken: '--panel',
        wrongFloor: 4.5,
    },
    {
        inventoryGroups: ['elevation-shadow'],
        group: 'elevation-shadow',
        tokens: ['--shadow-2'],
        selector: '.cn-card',
        expectedDecls: [{ property: 'box-shadow', token: '--shadow-2' }],
        rightVi: 'Độ nổi card dùng bậc shadow token --shadow-2 (chỉ lớp nổi mới đổ bóng).',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode chuỗi box-shadow rgba thay vì token elevation.',
        wrongCss: 'box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);',
    },
    {
        inventoryGroups: ['pillar-identity'],
        group: 'pillar-identity',
        tokens: ['--pillar-sql', '--pillar-sql-soft'],
        selector: ".cn-app .cn-auth-pillars .cn-auth-pillar:nth-child(2) .cn-auth-pillar-icon",
        expectedDecls: [{ property: 'color', token: '--pillar-sql' }, { property: 'background', token: '--pillar-sql-soft' }],
        rightVi: 'Nhãn trụ cột SQL dùng cặp --pillar-sql trên --pillar-sql-soft đúng bộ token pillar.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Hardcode #1d4ed8 (hex lặp lại ở cả --pillar-sql và --syn-fn trong bản sáng) thay vì token pillar.',
        wrongCss: 'color: #1d4ed8;',
    },
    {
        inventoryGroups: ['skin-alias'],
        group: 'skin-alias',
        tokens: ['--track', '--font-display'],
        selector: ".cn-plan-card[data-plan='sql']",
        expectedDecls: [{ property: '--track', token: '--pillar-sql' }],
        rightVi: 'Alias theo skin/plan gán biến ngữ nghĩa (--track: var(--pillar-sql)) thay vì đổi palette.',
        wrongKind: 'hardcoded-literal',
        wrongVi: 'Gán alias skin bằng literal hex #1d4ed8 làm lộ token màu thô vào tầng alias.',
        wrongCss: '--track: #1d4ed8;',
    },
    {
        inventoryGroups: ['dataviz-palette'],
        group: 'dataviz-palette',
        tokens: ['--sky'],
        selector: '.cn-sd-comp-icon.is-ai',
        expectedDecls: [{ property: 'color', token: '--sky' }],
        rightVi: '--sky dùng cho icon/biểu đồ dữ liệu trực quan (.cn-sd-comp-icon.is-ai), không dùng làm chữ thân bài.',
        wrongKind: 'contrast-fail',
        wrongVi: 'Dùng màu data-viz sáng --sky làm màu chữ trên --panel không đạt tương phản chữ 4.5:1.',
        wrongFgToken: '--sky',
        wrongBgToken: '--panel',
        wrongFloor: 4.5,
    },
]);

function evaluateUsageExamples(cssRulesAll, resolvedByName, hardcodedInventory) {
    return USAGE_EXAMPLE_DEFS.map((def) => {
        const matchingMainRules = findRulesBySelector(cssRulesAll, def.selector);
        const mainRule = matchingMainRules[0] || null;
        const declChecks = def.expectedDecls.map((expected) => ({
            ...expected,
            matched: matchingMainRules.some((rule) => ruleUsesToken(rule, expected.property, expected.token)),
        }));
        const matchingExtraRules = def.rightExtraRule ? findRulesBySelector(cssRulesAll, def.rightExtraRule.selector) : [];
        const extraMatched = !def.rightExtraRule || matchingExtraRules.some((rule) =>
            def.rightExtraRule.expectedDecls.every((expected) => ruleUsesToken(rule, expected.property, expected.token)),
        );
        const rightVerified = matchingMainRules.length > 0 && declChecks.every((c) => c.matched) && extraMatched;

        let wrongVerified = false;
        let wrongMeasured = null;
        if (def.wrongKind === 'contrast-fail') {
            const fg = resolvedByName.get(def.wrongFgToken)?.resolvedLight;
            const bg = resolvedByName.get(def.wrongBgToken)?.resolvedLight;
            const ratio = contrastRatio(fg, bg);
            wrongMeasured = { ratio: roundRatio(ratio), ratioMilli: Math.round(ratio * 1000), floor: def.wrongFloor };
            wrongVerified = ratio < def.wrongFloor;
        } else if (def.wrongKind === 'invisible-focus-hex') {
            const ratio = contrastRatio(def.wrongColor, resolvedByName.get(def.wrongBgToken).resolvedLight);
            wrongMeasured = { ratio: roundRatio(ratio), floor: WCAG_FLOORS.interactive, alpha: parseCssColor(def.wrongColor).a };
            wrongVerified = ratio < WCAG_FLOORS.interactive;
        } else if (def.wrongKind === 'real-hardcoded-duplicate') {
            const found = hardcodedInventory.matchingTokenEntries.filter((entry) =>
                entry.selector.includes(def.wrongSelectorNeedle) && entry.property === def.wrongProperty,
            );
            wrongMeasured = { occurrences: found.map((f) => ({ file: f.file, selector: f.selector, literal: f.literal, matchingTokens: f.matchingTokens })) };
            wrongVerified = found.length > 0;
        } else if (def.wrongKind === 'primitive-layer-token') {
            const wrongEntry = resolvedByName.get(def.wrongToken);
            const rightEntry = resolvedByName.get(def.rightSemanticToken);
            wrongMeasured = {
                wrongTokenLayer: wrongEntry?.layer ?? null,
                rightTokenLayer: rightEntry?.layer ?? null,
                wrongToken: def.wrongToken,
                rightSemanticToken: def.rightSemanticToken,
            };
            wrongVerified = Boolean(wrongEntry && rightEntry && wrongEntry.layer === 'primitive' && rightEntry.layer === 'semantic');
        } else if (def.wrongKind === 'hardcoded-literal' || def.wrongKind === 'hardcoded-dimension') {
            wrongMeasured = { declaration: def.wrongCss, usesVarToken: /var\(/.test(def.wrongCss) };
            wrongVerified = !/var\(/.test(def.wrongCss);
        }

        return {
            inventoryGroups: [...def.inventoryGroups],
            group: def.group,
            tokens: [...def.tokens],
            right: {
                descriptionVi: def.rightVi,
                selector: def.selector,
                matchedSelector: mainRule?.selector ?? null,
                expectedDeclarations: declChecks,
                extraSelector: def.rightExtraRule?.selector ?? null,
                verifiedAgainstCss: rightVerified,
            },
            wrong: {
                descriptionVi: def.wrongVi,
                kind: def.wrongKind,
                declaration: def.wrongCss ?? null,
                measured: wrongMeasured,
                verifiedAsWrong: wrongVerified,
            },
        };
    });
}

/** Build CSS token inventory, 3-layer classification, duplicate inventories and mappings. */
export function buildTokenAnalysis(input) {
    const styleCssFiles = input.styleCssFiles || {};
    const sortedFileNames = Object.keys(styleCssFiles).sort();
    const tokenPaths = TOKEN_FILE_CASCADE.filter((p) => styleCssFiles[p] !== undefined);
    const tokenRulesByPath = tokenPaths.map((p) => ({ path: p, rules: parseCssRules(styleCssFiles[p]) }));
    const allCssRules = sortedFileNames.flatMap((file) => parseCssRules(styleCssFiles[file]).map((rule) => ({ ...rule, file })));
    const tokenCssRules = tokenRulesByPath.flatMap(({ path, rules }) => rules.map((rule) => ({ ...rule, file: path })));

    const lightRaw = computeThemeRawTokens(tokenRulesByPath, 'light', DEFAULT_SKIN_SCOPE);
    const darkRaw = computeThemeRawTokens(tokenRulesByPath, 'dark', DEFAULT_SKIN_SCOPE);
    const metaByToken = new Map();
    const touchMeta = (name) => {
        if (!metaByToken.has(name)) metaByToken.set(name, { scopes: new Set(), sourceFiles: new Set() });
        return metaByToken.get(name);
    };

    for (const { path, rules } of tokenRulesByPath) {
        for (const rule of rules) {
            for (const d of rule.declarations) {
                if (!d.property.startsWith('--')) continue;
                const meta = touchMeta(d.property);
                meta.sourceFiles.add(path);
                for (const s of rule.selectors) meta.scopes.add(s);
            }
        }
    }

    // Also allow custom properties declared outside token files to be counted separately as non-token declarations.
    const nonTokenCustomProperties = [];
    for (const rule of allCssRules) {
        if (rule.file.includes('/tokens/') || rule.file.endsWith('/tokens.css')) continue;
        for (const d of rule.declarations) {
            if (d.property.startsWith('--')) nonTokenCustomProperties.push({ file: rule.file, selector: rule.selector, property: d.property, value: d.value });
        }
    }

    const allNames = [...metaByToken.keys()].sort();
    const resolvedByName = new Map();
    for (const name of allNames) {
        const meta = metaByToken.get(name);
        const scopes = [...meta.scopes].sort();
        const cls = classifyToken(name, false, lightRaw.get(name), darkRaw.get(name) !== lightRaw.get(name), scopes);
        const resolvedLight = resolveCssValue(lightRaw.get(name) ?? '', lightRaw);
        const resolvedDark = resolveCssValue(darkRaw.get(name) ?? '', darkRaw);
        const refs = extractVarReferences(lightRaw.get(name) ?? '').map((r) => r.name);
        resolvedByName.set(name, {
            name,
            ...cls,
            rawLight: lightRaw.get(name) ?? '',
            rawDark: darkRaw.get(name) ?? '',
            resolvedLight,
            resolvedDark,
            valueKind: valueKindOf(resolvedLight),
            scopes,
            sourceFiles: [...meta.sourceFiles].sort(),
            tokenDependencies: [...new Set(refs)].sort(),
        });
    }

    // Consumer map across every stylesheet rule (non-token definitions and token definitions).
    const consumersByToken = new Map();
    for (const rule of allCssRules) {
        for (const d of rule.declarations) {
            const refs = extractVarReferences(d.value);
            for (const ref of refs) {
                if (!consumersByToken.has(ref.name)) {
                    consumersByToken.set(ref.name, { selectors: new Set(), files: new Set(), properties: new Set() });
                }
                const bucket = consumersByToken.get(ref.name);
                bucket.selectors.add(rule.selector);
                bucket.files.add(rule.file);
                bucket.properties.add(d.property);
            }
        }
    }

    for (const entry of resolvedByName.values()) {
        const c = consumersByToken.get(entry.name);
        entry.consumers = {
            selectorCount: c ? c.selectors.size : 0,
            selectors: c ? [...c.selectors].sort().slice(0, 12) : [],
            files: c ? [...c.files].sort() : [],
            cssProperties: c ? [...c.properties].sort() : [],
        };
        entry.usedByTokenCount = [...resolvedByName.values()].filter((other) => other.tokenDependencies.includes(entry.name)).length;
    }

    const layerSummary = TOKEN_LAYERS.map((layer) => {
        const tokens = [...resolvedByName.values()].filter((t) => t.layer === layer);
        const groupCounts = {};
        for (const t of tokens) groupCounts[t.group] = (groupCounts[t.group] || 0) + 1;
        return {
            layer,
            owner: LAYER_OWNER[layer],
            tokenCount: tokens.length,
            groups: Object.entries(groupCounts).map(([group, count]) => ({ group, count })).sort((a, b) => cmpCodepoint(a.group, b.group)),
            tokens: tokens.map((t) => t.name),
        };
    });

    function duplicateColorsFor(themeKey) {
        const buckets = new Map();
        for (const entry of resolvedByName.values()) {
            const kind = valueKindOf(entry[themeKey]);
            if (kind !== 'color') continue;
            const key = normalizeColorKey(entry[themeKey]);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(entry);
        }
        return [...buckets.entries()]
            .filter(([, list]) => list.length > 1)
            .map(([value, list]) => {
                const groups = [...new Set(list.map((t) => t.group))].sort();
                return {
                    value,
                    tokenCount: list.length,
                    tokens: list.map((t) => t.name).sort(),
                    groups,
                    crossGroup: groups.length > 1,
                    independentLiteralTokens: list.filter((t) => !t.tokenDependencies.length).map((t) => t.name).sort(),
                };
            })
            .sort((a, b) => cmpCodepoint(a.value, b.value));
    }

    const dimBuckets = new Map();
    for (const entry of resolvedByName.values()) {
        const m = /^(-?\d+(?:\.\d+)?)(px|rem)$/.exec(entry.resolvedLight.trim());
        if (!m) continue;
        const px = Number(m[1]) * (m[2] === 'rem' ? 16 : 1);
        const key = `${Number(px.toFixed(4))}px`;
        if (!dimBuckets.has(key)) dimBuckets.set(key, []);
        dimBuckets.get(key).push(entry);
    }
    const duplicateDimensions = [...dimBuckets.entries()]
        .filter(([, list]) => list.length > 1)
        .map(([normalizedPx, list]) => {
            const groups = [...new Set(list.map((t) => t.group))].sort();
            return {
                normalizedPx,
                values: [...new Set(list.map((t) => t.resolvedLight))].sort(),
                tokenCount: list.length,
                tokens: list.map((t) => t.name).sort(),
                groups,
                crossGroup: groups.length > 1,
            };
        })
        .sort((a, b) => parseFloat(a.normalizedPx) - parseFloat(b.normalizedPx));

    // Hex literals outside token files, cross-checked against resolved token colours.
    const lightColorTokensByHex = new Map();
    for (const entry of resolvedByName.values()) {
        if (valueKindOf(entry.resolvedLight) !== 'color') continue;
        const key = normalizeColorKey(entry.resolvedLight);
        if (!lightColorTokensByHex.has(key)) lightColorTokensByHex.set(key, []);
        lightColorTokensByHex.get(key).push(entry.name);
    }
    let totalHexDeclarationCount = 0;
    const allHexOutside = [];
    const hexRe = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b/g;
    for (const rule of allCssRules) {
        if (rule.file.includes('/tokens/') || rule.file.endsWith('/tokens.css')) continue;
        for (const d of rule.declarations) {
            for (const m of d.value.matchAll(hexRe)) {
                totalHexDeclarationCount += 1;
                const key = normalizeColorKey(m[0]);
                allHexOutside.push({
                    file: rule.file,
                    selector: rule.selector,
                    property: d.property,
                    literal: m[0].toLowerCase(),
                    normalized: key,
                    matchingTokens: [...(lightColorTokensByHex.get(key) || [])].sort(),
                });
            }
        }
    }
    const matchingTokenEntries = allHexOutside.filter((e) => e.matchingTokens.length > 0);
    const hardcodedInventory = {
        totalHexOccurrencesOutsideTokens: totalHexDeclarationCount,
        paletteMatchingOccurrenceCount: matchingTokenEntries.length,
        paletteMatchingTokenGroups: new Set(matchingTokenEntries.map((e) => e.normalized)).size,
        nonPaletteHexCount: allHexOutside.length - matchingTokenEntries.length,
        matchingTokenEntries,
        sampleNonPaletteHex: allHexOutside.filter((e) => !e.matchingTokens.length).slice(0, 10),
    };

    // Semantic state mappings verified against real CSS selectors and measured.
    const stateMappings = SEMANTIC_STATES.map((spec) => {
        const evRules = findRulesBySelector(allCssRules, spec.evidenceSelector);
        const evRule = evRules[0] || null;
        const extraRules = spec.extraEvidenceSelector ? findRulesBySelector(allCssRules, spec.extraEvidenceSelector) : [];
        const textOnSurfaceOk = evRules.some((rule) => ruleUsesToken(rule, 'color', spec.textToken) && ruleUsesToken(rule, 'background', spec.surfaceToken));
        const extraOk = !spec.extraEvidenceSelector || extraRules.some((rule) => ruleUsesToken(rule, 'color', spec.textToken));
        const themes = {};
        for (const [theme, key] of [['light', 'resolvedLight'], ['dark', 'resolvedDark']]) {
            const fg = resolvedByName.get(spec.textToken)[key];
            const bg = resolvedByName.get(spec.surfaceToken)[key];
            const panel = resolvedByName.get('--panel')[key];
            const accent = resolvedByName.get(spec.accentToken)[key];
            const rSoft = contrastRatio(fg, bg);
            const rPanel = contrastRatio(fg, panel);
            themes[theme] = {
                textValue: fg,
                surfaceValue: bg,
                accentValue: accent,
                textOnSoftRatio: roundRatio(rSoft),
                textOnSoftRatioMilli: Math.round(rSoft * 1000),
                textOnPanelRatio: roundRatio(rPanel),
                textOnPanelRatioMilli: Math.round(rPanel * 1000),
                floor: WCAG_FLOORS.text,
                pass: rSoft >= WCAG_FLOORS.text && rPanel >= WCAG_FLOORS.text,
            };
        }
        return {
            ...spec,
            verifiedAgainstCss: Boolean(evRule) && textOnSurfaceOk && extraOk,
            matchedEvidenceSelector: evRule?.selector ?? null,
            themes,
        };
    });

    // WCAG contrast pairs computed purely.
    const contrastPairs = CONTRAST_PAIR_SPECS.map((spec) => {
        const themes = {};
        for (const [theme, key] of [['light', 'resolvedLight'], ['dark', 'resolvedDark']]) {
            const fg = resolvedByName.get(spec.fgToken)?.[key];
            const bg = resolvedByName.get(spec.bgToken)?.[key];
            if (!fg || !bg) throw new Error(`Missing contrast token for ${spec.id}: ${spec.fgToken}/${spec.bgToken}`);
            const ratio = contrastRatio(fg, bg);
            themes[theme] = {
                fgValue: fg,
                bgValue: bg,
                ratio: roundRatio(ratio),
                ratioMilli: Math.round(ratio * 1000),
                rawRatio: ratio,
                pass: ratio >= spec.floor,
            };
        }
        return { ...spec, themes, passBothThemes: themes.light.pass && themes.dark.pass };
    });

    // Ant Design + Compose/Android name mapping.
    const antd = parseAntdThemeBindings(input.antdThemeSource || '');
    const kotlin = parseKotlinTokens(input.androidThemeTokensSource || '');
    const androidJson = input.androidComposeTokens || {};
    const lightJsonColors = androidJson.combinations?.['light-vi']?.colors || {};
    const darkJsonColors = androidJson.combinations?.['dark-vi']?.colors || {};

    function composeFieldsFor(cssToken) {
        const base = KOTLIN_TOKEN_MAP[cssToken];
        if (base) {
            const darkSuffix = base === 'MUTED' ? 'TEXT_MUTED' : base;
            const lightConst = `LIGHT_HEX_${base}`;
            const darkConst = `DARK_HEX_${darkSuffix}`;
            const expectedLight = toUpperHex6(resolvedByName.get(cssToken).resolvedLight);
            const expectedDark = toUpperHex6(resolvedByName.get(cssToken).resolvedDark);
            const kotlinHexMatch = kotlin.constants[lightConst] === expectedLight && kotlin.constants[darkConst] === expectedDark;
            const slot = kotlin.slots[lightConst] || null;
            if (kotlinHexMatch && slot) {
                return {
                    composeTokenStatus: 'existing',
                    composeTokenName: `MaterialTheme.colorScheme.${slot}`,
                    composeTokenNameLight: `DesignTokens.${lightConst}`,
                    composeTokenNameDark: `DesignTokens.${darkConst}`,
                    composeColorSchemeSlot: slot,
                    composeKotlinHexVerified: true,
                };
            }
        }
        const suffix = proposedKotlinConstantBase(cssToken);
        return {
            composeTokenStatus: 'proposed',
            composeTokenName: `DesignTokens.LIGHT_HEX_${suffix} / DARK_HEX_${suffix}`,
            composeTokenNameLight: `DesignTokens.LIGHT_HEX_${suffix}`,
            composeTokenNameDark: `DesignTokens.DARK_HEX_${suffix}`,
            composeColorSchemeSlot: null,
            composeKotlinHexVerified: null,
        };
    }

    const mappingMap = new Map();
    const addMappingRow = (cssToken, antdKey, antdPath, antdStatus, expression, noteVi) => {
        const entry = resolvedByName.get(cssToken);
        if (!entry) return;
        const key = `${cssToken}|${antdPath || 'unbound'}`;
        if (mappingMap.has(key)) return;
        const comp = composeFieldsFor(cssToken);
        mappingMap.set(key, {
            rowKey: key,
            cssToken,
            cssLayer: entry.layer,
            cssResolvedLight: entry.resolvedLight,
            cssResolvedDark: entry.resolvedDark,
            antdTokenKey: antdKey,
            antdTokenPath: antdPath || null,
            antdTokenStatus: antdStatus,
            antdBindingExpression: expression || null,
            ...comp,
            composeJsonKey: cssToken,
            composeJsonKeyPresentLight: Object.prototype.hasOwnProperty.call(lightJsonColors, cssToken),
            composeJsonKeyPresentDark: Object.prototype.hasOwnProperty.call(darkJsonColors, cssToken),
            composeJsonValueLight: lightJsonColors[cssToken] ?? null,
            composeJsonValueDark: darkJsonColors[cssToken] ?? null,
            noteVi: noteVi || '',
        });
    };

    for (const binding of antd.dynamic) {
        addMappingRow(
            binding.cssToken,
            binding.antdTokenKey,
            binding.antdTokenPath,
            'existing-consumed-by-adapter',
            binding.bindingExpression,
            'Key được theme-provider.tsx đọc trực tiếp từ getComputedStyle(.cn-app) hoặc map từ biến local đã đọc token.',
        );
    }
    const mappedCss = new Set([...mappingMap.values()].map((r) => r.cssToken));
    const supplementalCssTokens = new Set([
        ...Object.keys(KOTLIN_TOKEN_MAP),
        '--focus-ring',
        '--line-strong',
        '--danger-ink',
        '--danger-soft',
        '--ok-soft',
        '--warn-soft',
        '--soft',
        '--editor-bg',
        '--syn-kw',
        '--syn-str',
        '--syn-num',
        '--syn-cmt',
        '--syn-fn',
        '--syn-type',
    ]);
    for (const cssToken of [...supplementalCssTokens].sort()) {
        if (mappedCss.has(cssToken) && cssToken !== '--focus-ring') continue;
        const note = cssToken === '--focus-ring'
            ? 'CSS --focus-ring là chuỗi box-shadow, không phải màu; focus outline thật dùng --accent (AntD colorPrimary), còn JSON Android xuất #00000000.'
            : 'CSS token không được override trực tiếp trong theme-provider.tsx; AntD suy sinh token dẫn xuất từ các seed đã map.';
        addMappingRow(cssToken, null, null, 'not-overridden-in-adapter', null, note);
    }
    const nameMappings = [...mappingMap.values()].sort((a, b) => cmpCodepoint(a.rowKey, b.rowKey));

    // Android transparent focus token finding (UX34-F05) reported honestly.
    const jsonFocusValues = {};
    for (const [combo, entry] of Object.entries(androidJson.combinations || {})) {
        jsonFocusValues[combo] = entry.colors?.['--focus-ring'] ?? null;
    }
    const lightPanelArgb = lightJsonColors['--panel'];
    const darkPanelArgb = darkJsonColors['--panel'];
    const focusArgb = lightJsonColors['--focus-ring'];
    const focusAlpha = focusArgb ? parseComposeArgb(focusArgb).a : null;
    const focusLightRatio = focusArgb && lightPanelArgb ? contrastRatio(parseComposeArgb(focusArgb), parseComposeArgb(lightPanelArgb)) : null;
    const focusDarkRatio = focusArgb && darkPanelArgb ? contrastRatio(parseComposeArgb(focusArgb), parseComposeArgb(darkPanelArgb)) : null;
    const gameFocusLightArgb = lightJsonColors['--game-focus-ring'];
    const gameFocusDarkArgb = darkJsonColors['--game-focus-ring'];
    const androidFocusFinding = {
        findingId: 'UX34-F05',
        token: '--focus-ring',
        sourceJsonPath: 'infra/release/android-compose-tokens-v1.json',
        composeJsonValuesByCombination: jsonFocusValues,
        composeJsonAlpha: focusAlpha,
        composeJsonContrastVsLightPanel: focusLightRatio === null ? null : roundRatio(focusLightRatio),
        composeJsonContrastVsDarkPanel: focusDarkRatio === null ? null : roundRatio(focusDarkRatio),
        composeJsonFocusThreshold: WCAG_FLOORS.interactive,
        composeJsonFocusPasses3to1: Boolean(focusLightRatio !== null && focusDarkRatio !== null && focusLightRatio >= 3 && focusDarkRatio >= 3),
        kotlinFocusRingConstantPresent: Object.keys(kotlin.constants).some((k) => k.includes('FOCUS')),
        kotlinColorSchemeFocusSlotPresent: Object.keys(kotlin.slots).some((k) => kotlin.slots[k].toLowerCase().includes('focus')),
        proposedComposeKotlinTokenName: 'DesignTokens.LIGHT_HEX_ACCENT / DARK_HEX_ACCENT (hoặc hằng focus ring độc lập >= 3:1)',
        gameFocusRingJsonLight: gameFocusLightArgb || null,
        gameFocusRingJsonDark: gameFocusDarkArgb || null,
        gameFocusRingContrastVsGameBgLight: gameFocusLightArgb ? roundRatio(contrastRatio(parseComposeArgb(gameFocusLightArgb), parseComposeArgb(lightJsonColors['--game-bg']))) : null,
        gameFocusRingContrastVsGameBgDark: gameFocusDarkArgb ? roundRatio(contrastRatio(parseComposeArgb(gameFocusDarkArgb), parseComposeArgb(darkJsonColors['--game-bg']))) : null,
        cssFocusRingRawLight: resolvedByName.get('--focus-ring').rawLight,
        cssFocusRingResolvedLight: resolvedByName.get('--focus-ring').resolvedLight,
        rootCauseAndScopeVi:
            '--focus-ring trong CSS là box-shadow color-mix 32% accent (không phải màu phẳng). Bộ export android-compose-tokens-v1.json đo qua background-color của probe: giá trị rgba(0,0,0,0) vẫn được giữ vì định nghĩa CSS chứa chữ "transparent" trong color-mix, nên JSON ghi #00000000. ThemeTokens.kt đã bổ sung hằng độc lập LIGHT_HEX_FOCUS_RING (#047857) / DARK_HEX_FOCUS_RING (#6EE7B7) khớp outline :focus-visible của Web (--accent, owner sign-off #2=A ngày 2026-12-29); không được dùng #00000000 trong JSON làm vòng focus; runtime Compose/Android chưa chạy (NOT_RUN).',
    };

    // Usage examples per token group.
    const usageExamples = evaluateUsageExamples(allCssRules, resolvedByName, hardcodedInventory);
    const allInventoryGroups = [...new Set([...resolvedByName.values()].map((t) => t.group))].sort();
    const coveredGroupsSet = new Set(usageExamples.flatMap((u) => u.inventoryGroups));
    const missingUsageGroups = allInventoryGroups.filter((g) => !coveredGroupsSet.has(g));

    // Token handoff table (owner group -> representative tokens, value, usage, browser check ids).
    const handoffByGroup = new Map();
    for (const entry of resolvedByName.values()) {
        if (!handoffByGroup.has(entry.group)) handoffByGroup.set(entry.group, []);
        handoffByGroup.get(entry.group).push(entry);
    }
    const handoffTable = [...handoffByGroup.entries()]
        .map(([group, list]) => {
            const sorted = [...list].sort((a, b) => cmpCodepoint(a.name, b.name));
            return {
                group,
                layer: sorted[0].layer,
                owner: sorted[0].owner,
                tokenCount: sorted.length,
                tokens: sorted.map((t) => ({
                    name: t.name,
                    valueLight: t.resolvedLight,
                    valueDark: t.resolvedDark,
                    valueKind: t.valueKind,
                    consumerSelectorCount: t.consumers.selectorCount,
                    consumerSelectorsSample: t.consumers.selectors.slice(0, 5),
                    browserCheckCategories: [...new Set(
                        contrastPairs.filter((p) => p.fgToken === t.name || p.bgToken === t.name).map((p) => p.category),
                    )].sort(),
                })),
            };
        })
        .sort((a, b) => cmpCodepoint(a.group, b.group));

    const hardcodedDuplicates = duplicateColorsFor('resolvedLight');
    const darkDuplicates = duplicateColorsFor('resolvedDark');
    const unresolvedTokenValues = [...resolvedByName.values()]
        .filter((t) => t.resolvedLight.includes('var(') || t.resolvedDark.includes('var('))
        .map((t) => t.name);

    return {
        skinScope: DEFAULT_SKIN_SCOPE,
        tokenCount: allNames.length,
        layers: layerSummary,
        tokens: [...resolvedByName.values()],
        duplicateColors: { light: hardcodedDuplicates, dark: darkDuplicates },
        duplicateDimensions,
        hardcodedLiteralsOutsideTokens: hardcodedInventory,
        nonTokenCustomPropertyDeclarationCount: nonTokenCustomProperties.length,
        unresolvedTokenValues,
        stateMappings,
        contrastPairs,
        nameMappings,
        antdAdapter: {
            dynamicBindingCount: antd.dynamic.length,
            staticValueCount: antd.staticValues.length,
            localBindings: antd.localBindings,
            staticValues: antd.staticValues,
        },
        androidFocusFinding,
        usageExamples,
        usageGroupCoverage: {
            inventoryGroupCount: allInventoryGroups.length,
            coveredGroupCount: allInventoryGroups.length - missingUsageGroups.length,
            missingGroups: missingUsageGroups,
            allGroupsCovered: missingUsageGroups.length === 0,
        },
        handoffTable,
    };
}

/**
 * Real declared component metadata merged with states parsed from sample-gallery.mjs
 * `section(id, title, [states])` declarations. Coverage never uses gallery card count.
 */
const COMPONENT_META = Object.freeze({
    button: {
        label: 'Button',
        cssSelectors: ['.cn-button', '.cn-button.primary'],
        props: [
            { name: 'text', type: 'string', required: true, source: 'core/ui/dom.mjs button(text, action, primary = false)' },
            { name: 'action', type: '(event) => void (onclick)', required: true, source: 'dom.mjs button' },
            { name: 'primary', type: 'boolean', required: false, source: 'dom.mjs button default false' },
            { name: 'disabled', type: 'boolean native property', required: false, source: 'HTMLButtonElement.disabled' },
            { name: 'aria-busy', type: 'string boolean ARIA', required: false, source: 'gallery loading button aria-busy="true"' },
        ],
        events: [{ type: 'click', detailVi: 'button(text, action) gắn qua onclick/addEventListener; native disabled chặn click' }, { type: 'keydown:Enter/Space', detailVi: 'native button activation' }],
        pending: { applicable: true, declaredState: 'loading', domContract: 'aria-busy="true" + disabled trên .cn-button.primary (production level-view: nút Run/Submit disabled native + aria-busy="true" khi chạy; text chờ nằm ở .cn-game-status không live)', reasonVi: 'Nút đang gửi khóa thao tác lặp bằng disabled native, có aria-busy, và trạng thái chờ không ghi vào live region; chỉ kết quả cuối được thông báo một lần.' },
        error: { applicable: false, declaredState: null, domContract: 'dùng toast/notice bên ngoài hoặc nhãn hành động thử lại', reasonVi: 'Button không có state error riêng trong khai báo gallery; lỗi do feedback/notice hoặc hành động retry thể hiện.' },
        focusRecovery: { applicable: true, target: 'self-or-run-button', selector: '[data-action="game-run"]', ruleVi: 'Nút Run/Submit bị disabled native khi gửi nên focus tạm rơi về body; khi hoàn tất (lỗi hoặc thành công), level-view.mjs bật lại nút, gỡ aria-busy và khôi phục focus về đúng nút đã kích hoạt nếu focus còn ở body (không cướp focus người dùng đã chuyển đi); Enter hai lần vẫn chỉ 1 request.' },
    },
    input: {
        label: 'TextField / Input',
        cssSelectors: ['.cn-input', '.cn-field', '.cn-field-error'],
        props: [
            { name: 'type', type: 'text|email|...', required: false, source: 'HTMLInputElement.type; gallery dùng type="email" cho slot error' },
            { name: 'value', type: 'string', required: false, source: 'el("input", { value }) / input.value' },
            { name: 'disabled', type: 'boolean', required: false, source: 'HTMLInputElement.disabled' },
            { name: 'aria-invalid', type: '"true"|"false"', required: false, source: 'gallery error input aria-invalid="true"' },
            { name: 'class', type: 'string', required: true, source: 'cn-input' },
        ],
        events: [{ type: 'input', detailVi: 'gõ/fill cập nhật .value' }, { type: 'change', detailVi: 'commit khi blur' }, { type: 'focus', detailVi: 'focus control' }],
        pending: { applicable: false, declaredState: null, domContract: 'trạng thái pending thuộc nút submit hoặc live region', reasonVi: 'input.cn-input không có trạng thái loading native trong khai báo gallery.' },
        error: { applicable: true, declaredState: 'error', domContract: 'aria-invalid="true" + input:invalid + .cn-field-error có text + border/color token lỗi', reasonVi: 'Slot error gallery khai báo aria-invalid và text lỗi; native email checkValidity() = false.' },
        focusRecovery: { applicable: true, target: 'self-input', selector: 'input.cn-input', ruleVi: 'Khi sửa lỗi nhập và submit lại thành công, focus giữ/đưa về chính input lỗi vừa được validate lại; giá trị nháp không bị xóa.' },
    },
    select: {
        label: 'Select',
        cssSelectors: ['.cn-select'],
        props: [
            { name: 'options', type: 'Array<[value, label]>', required: true, source: 'dom.mjs select(options, value, label)' },
            { name: 'value', type: 'string', required: true, source: 'dom.mjs select selected option' },
            { name: 'label', type: 'string (aria-label)', required: true, source: 'dom.mjs select aria-label' },
            { name: 'disabled', type: 'boolean', required: false, source: 'HTMLSelectElement.disabled' },
        ],
        events: [{ type: 'change', detailVi: 'đổi option phát change' }, { type: 'input', detailVi: 'native select input event' }],
        pending: { applicable: false, declaredState: null, domContract: 'không có state loading khai báo trên select gallery', reasonVi: 'Gallery khai báo default/focus/disabled; trạng thái chờ tải runtime được thể hiện ngoài control hoặc disabled kèm nhãn.' },
        error: { applicable: false, declaredState: null, domContract: 'lỗi validate thuộc label.cn-field / notice bên ngoài', reasonVi: 'Gallery không khai báo error cho select.' },
        focusRecovery: { applicable: false, target: null, selector: 'select.cn-select', ruleVi: 'Focus tới select bằng Tab; gallery không khai báo chu trình error/retry riêng cho select.' },
    },
    tab: {
        label: 'Tabs (track tabs / tablist)',
        cssSelectors: ['.cn-track-tabs', '.cn-track-tab'],
        props: [
            { name: 'role', type: '"tablist" / "tab"', required: true, source: 'gallery tab section role="tablist"/role="tab"' },
            { name: 'aria-selected', type: '"true"|"false"', required: true, source: 'tab ARIA state' },
            { name: 'class.active', type: 'boolean class', required: false, source: '.cn-track-tab.active trong sample-gallery.mjs và problem-drawer.mjs' },
            { name: 'disabled', type: 'boolean', required: false, source: 'slot disabled gallery' },
        ],
        events: [{ type: 'click', detailVi: 'chọn tab' }, { type: 'keydown:ArrowRight/ArrowLeft', detailVi: 'chuyển tab (controller production problem-drawer dùng selectTrack + roving focus; controller tương đương gắn trên harness DOM)' }],
        pending: { applicable: false, declaredState: null, domContract: 'loading panel hiển thị bằng skeleton/panel state', reasonVi: 'Tab list không mang trạng thái pending riêng.' },
        error: { applicable: false, declaredState: null, domContract: 'panel nội dung đảm nhiệm error', reasonVi: 'Tab không khai báo state error.' },
        focusRecovery: { applicable: true, target: 'selected-tab', selector: '[role="tab"][aria-selected="true"]', ruleVi: 'Roving focus nằm trên tab đang được chọn sau ArrowRight/ArrowLeft (kiểm trên harness DOM gắn handler theo hợp đồng selectTrack).' },
    },
    dialog: {
        label: 'Dialog',
        cssSelectors: ['.cn-modal', '.cn-modal-close', '.cn-modal-body'],
        props: [
            { name: 'role', type: '"dialog"', required: true, source: 'sample-gallery.mjs openDialog' },
            { name: 'aria-modal', type: '"true"', required: true, source: 'sample-gallery.mjs openDialog' },
            { name: 'aria-labelledby', type: 'idref string', required: true, source: 'aria-labelledby="cn-ds-dialog-title"' },
            { name: 'onClose (callback close)', type: '() => void', required: true, source: 'openDialog(opener, root) trả close function' },
        ],
        events: [{ type: 'keydown:Escape', detailVi: 'sự kiện keydown Escape (capture phase) gọi close()' }, { type: 'click', detailVi: 'nút × và nút Đóng gọi close()' }],
        pending: { applicable: true, declaredState: 'loading', domContract: '.cn-skeleton với aria-label="Đang tải hộp thoại" trong slot loading', reasonVi: 'Gallery khai báo dialog loading bằng skeleton placeholder.' },
        error: { applicable: false, declaredState: null, domContract: 'nội dung lỗi đặt trong .cn-modal-body bằng .cn-notice.error', reasonVi: 'Khung dialog không khai báo biến thể error riêng.' },
        focusRecovery: { applicable: true, target: 'trigger-opener', selector: '[data-component="dialog"] [data-state="default"] .cn-button.primary', ruleVi: 'close() của openDialog trong sample-gallery.mjs hủy focus trap, restore inert/scroll lock, remove panel và gọi opener.focus(); Escape đóng và trả focus đúng opener 1 lần.' },
    },
    table: {
        label: 'Table',
        cssSelectors: ['.cn-table-wrap', '.cn-table'],
        props: [
            { name: 'headers', type: 'string[]', required: true, source: 'dom.mjs showTable(headers, rows, hiddenColumns = [])' },
            { name: 'rows', type: 'HTMLTableRowElement[]', required: true, source: 'dom.mjs showTable' },
            { name: 'hiddenColumns', type: 'number[]', required: false, source: 'dom.mjs showTable default []' },
        ],
        events: [{ type: 'scroll', detailVi: '.cn-table-wrap cuộn ngang khi bảng rộng hơn khung' }],
        pending: { applicable: true, declaredState: 'loading', domContract: '.cn-skeleton + .cn-skeleton-row thay thân bảng trong slot loading', reasonVi: 'Gallery khai báo table loading bằng skeleton.' },
        error: { applicable: false, declaredState: null, domContract: 'dùng empty/notice block kèm nút thử lại thay vì bảng lỗi', reasonVi: 'Không khai báo trạng thái error trên table gallery; lỗi tải dùng feedback block riêng.' },
        focusRecovery: { applicable: false, target: null, selector: '.cn-table-wrap', ruleVi: 'Khung bảng cuộn không tự chiếm focus; nút thử lại của feedback empty/retry giữ focus theo control kích hoạt.' },
    },
    toast: {
        label: 'Toast / Notice',
        cssSelectors: ['.cn-toasts', '.cn-toast', '.cn-notice'],
        props: [
            { name: 'message', type: 'string', required: true, source: 'dom.mjs toast(message, { kind, timeout }) và notice(message, error)' },
            { name: 'kind', type: '"info"|"success"|"error"', required: false, source: 'dom.mjs toast option kind mặc định "info"' },
            { name: 'timeout', type: 'number ms', required: false, source: 'dom.mjs TOAST_TIMEOUT = 4000, timeout 0 tắt auto-dismiss' },
            { name: 'error', type: 'boolean (notice)', required: false, source: 'dom.mjs notice(message, error = false)' },
        ],
        events: [{ type: 'click:.cn-toast-close', detailVi: 'gỡ toast item' }, { type: 'pointerenter/pointerleave', detailVi: 'pause/resume timer toast' }, { type: 'focusin/focusout', detailVi: 'pause/resume timer khi focus' }],
        pending: { applicable: false, declaredState: null, domContract: 'loading dùng skeleton/status riêng, không dùng toast lặp', reasonVi: 'Toast là phản hồi transient, không khai báo trạng thái loading lặp trong gallery.' },
        error: { applicable: true, declaredState: 'error', domContract: '.cn-toast.error với role="alert" aria-live="assertive" hoặc .cn-notice.error[role="alert"]', reasonVi: 'dom.mjs toast(kind:"error") và notice(error=true) đặt role alert thật.' },
        focusRecovery: { applicable: false, target: null, selector: '#cn-toasts', ruleVi: 'Toast xuất hiện không cướp focus và không modal nên không có bước trả focus bắt buộc; không yêu cầu focus vào toast khi mở.' },
    },
    skeleton: {
        label: 'Skeleton',
        cssSelectors: ['.cn-skeleton', '.cn-skeleton-row'],
        props: [
            { name: 'kind', type: '"block"|"list"|"table"', required: false, source: 'dom.mjs skeleton(kind = "block")' },
            { name: 'aria-busy', type: '"true"', required: false, source: 'gallery skeleton slot loading' },
        ],
        events: [],
        pending: { applicable: true, declaredState: 'loading', domContract: '.cn-skeleton với hàng .cn-skeleton-row (hoặc span role="status" trong dom.mjs skeleton)', reasonVi: 'Skeleton chính là biểu diễn trạng thái pending.' },
        error: { applicable: false, declaredState: null, domContract: 'khi lỗi thay skeleton bằng error feedback', reasonVi: 'Skeleton không tự biểu diễn lỗi; giữ skeleton sau lỗi sẽ gây hiểu nhầm đang tải mãi.' },
        focusRecovery: { applicable: false, target: null, selector: '.cn-skeleton', ruleVi: 'Skeleton không focusable và aria-hidden các hàng trang trí, không có focus recovery riêng.' },
    },
    tree: {
        label: 'Tree / drawer list',
        cssSelectors: ['.cn-drawer-list', '.cn-drawer-item', '.cn-drawer-item-title'],
        props: [
            { name: 'role', type: '"tree" / "treeitem"', required: true, source: 'sample-gallery.mjs treeItem và section tree' },
            { name: 'aria-selected', type: '"true"|"false"', required: true, source: 'treeItem(..., current)' },
            { name: 'class.is-current', type: 'boolean class', required: false, source: 'treeItem current class' },
            { name: 'title', type: 'string', required: true, source: '.cn-drawer-item-title' },
        ],
        events: [{ type: 'click', detailVi: 'chọn mục (harness handler mô phỏng chọn row trên class thật)' }],
        pending: { applicable: false, declaredState: null, domContract: 'panel/drawer loading dùng skeleton hoặc .cn-drawer-list được thay', reasonVi: 'Tree gallery khai báo default/selected/long-data, không khai báo loading.' },
        error: { applicable: false, declaredState: null, domContract: 'drawer lỗi thay list bằng thông báo lỗi + nút Thử lại (problem-drawer)', reasonVi: 'Lỗi tải danh sách thay toàn bộ vùng list, không gắn class error lên từng treeitem.' },
        focusRecovery: { applicable: false, target: null, selector: '[role="treeitem"]', ruleVi: 'Mục tree gallery không gắn tabindex trong slot tĩnh; kiểm thao tác chọn qua click trên DOM contract.' },
    },
    panel: {
        label: 'Panel / Drawer panel',
        cssSelectors: ['.cn-drawer-panel', '.cn-drawer-head', '.cn-drawer-list'],
        props: [
            { name: 'children', type: 'Node[]', required: true, source: 'panelPreview(children) trong sample-gallery.mjs' },
            { name: 'class.cn-drawer-panel', type: 'class bắt buộc', required: true, source: 'overlays.css .cn-drawer-panel' },
        ],
        events: [],
        pending: { applicable: true, declaredState: 'loading', domContract: '.cn-drawer-panel chứa .cn-skeleton-row trong .cn-drawer-list', reasonVi: 'Gallery khai báo panel loading bằng skeleton trong panel thật.' },
        error: { applicable: false, declaredState: null, domContract: 'nội dung lỗi render bên trong .cn-drawer-panel', reasonVi: 'Khung panel không có biến thể error riêng trong khai báo.' },
        focusRecovery: { applicable: false, target: null, selector: '.cn-drawer-panel', ruleVi: 'Panel tĩnh trong khung preview không modal; Drawer modal thật dùng focus trap và Esc trả focus opener (xem dialog/problem-drawer).' },
    },
    verdict: {
        label: 'Verdict badge',
        cssSelectors: ['.cn-verdict', '.cn-verdict.is-pending'],
        props: [
            { name: 'record.verdict', type: '"AC"|"WA"|"CE"|"RE"|"TLE"|"MLE"|"OLE"|"SE"|null', required: false, source: 'dom.mjs verdictBadge(record)' },
            { name: 'record.lifecycle', type: 'string', required: false, source: 'verdictBadge dùng lifecycle để tính is-pending' },
            { name: 'record.purpose / runKind / executionStatus', type: 'string|null', required: false, source: 'verdictBadge nhánh custom ungraded' },
            { name: 'record.stars', type: 'number', required: false, source: 'verdictBadge thêm starGlyphs khi r.stars' },
        ],
        events: [],
        pending: { applicable: true, declaredState: 'loading', domContract: 'verdictBadge({ lifecycle: "running" }) sinh class "cn-verdict is-pending" và text lifecycle, không có %', reasonVi: 'CSS .cn-verdict.is-pending dùng --accent-ink/--soft.' },
        error: { applicable: true, declaredState: 'verdict-error-mapped', domContract: '.cn-verdict.WA/.RE/.CE/.SE dùng --danger-ink trên --danger-soft (verdict thất bại cuối là error verdict, không phải aria-invalid)', reasonVi: 'Badge verdict ánh xạ trạng thái lỗi chấm qua mã verdict và token màu, kèm text mã rõ ràng.' },
        focusRecovery: { applicable: false, target: null, selector: '.cn-verdict', ruleVi: 'Badge verdict là nhãn tĩnh không focusable; focus thuộc nút Run/Submit đã thực hiện lệnh.' },
    },
    tooltip: {
        label: 'Tooltip',
        cssSelectors: ['.cn-tooltip', '.cn-ds-tooltip'],
        componentStatus: 'implemented',
        props: [
            { name: 'content', type: 'string', required: true, source: 'overlay.mjs tooltip(target, content, opts)' },
            { name: 'role', type: '"tooltip"', required: true, source: 'bubble mang role="tooltip" liên kết qua aria-describedby' },
            { name: 'placement', type: '"top"|"bottom"|"left"|"right"', required: false, source: 'tự đảo khi chạm mép viewport' },
        ],
        events: [
            { type: 'pointer:hover', detailVi: 'pointerenter mở bubble, pointerleave đóng (hỗ trợ hover vào bubble WCAG 1.4.13)' },
            { type: 'focus/blur', detailVi: 'focus bàn phím mở bubble và blur đóng' },
            { type: 'key:Escape', detailVi: 'Escape đóng tooltip khi đang mở' },
        ],
        pending: { applicable: false, declaredState: null, domContract: 'không có', reasonVi: 'Tooltip hiển thị mô tả tĩnh, không có trạng thái loading.' },
        error: { applicable: false, declaredState: null, domContract: 'không có', reasonVi: 'Tooltip hiển thị mô tả tĩnh, không có trạng thái error.' },
        focusRecovery: { applicable: true, target: 'trigger', selector: '.cn-ds-tooltip', ruleVi: 'Escape chỉ ẩn bubble .cn-tooltip; focus vẫn nằm nguyên trên trigger có aria-describedby.' },
    },
});

/** Parse the real `section('id', 'Title', [...])` declared states from gallery module source. */
export function parseGallerySectionDeclarations(sampleGallerySource) {
    const source = String(sampleGallerySource || '');
    const out = [];
    const re = /section\(\s*'([^']+)'\s*,\s*'([^']*)'\s*,\s*\[([^\]]*)\]/g;
    for (const m of source.matchAll(re)) {
        const states = [...m[3].matchAll(/'([^']+)'/g)].map((s) => s[1]);
        out.push({ id: m[1], title: m[2], states });
    }
    const sampleComponentsMatch = /export const SAMPLE_COMPONENTS = Object\.freeze\(\[([\s\S]*?)\]\)/.exec(source);
    const sampleComponents = sampleComponentsMatch ? [...sampleComponentsMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
    return { sections: out, sampleComponents };
}

const REPRO_SPECS = Object.freeze({
    'button:default': { op: 'click', selector: '.cn-button', expected: { eventType: 'click', eventCount: 1, propEquals: { disabled: false } } },
    'button:hover': { op: 'hover', selector: '.cn-button', expected: { pseudo: ':hover', backgroundChangedFromRest: true } },
    'button:focus': { op: 'tab-to', selector: '.cn-button', expected: { activeElementMatches: true, pseudo: ':focus-visible', outlineWidthAtLeastPx: 2 } },
    'button:active': { op: 'active-hold', selector: '.cn-button', expected: { pseudo: ':active' } },
    'button:selected': { op: 'click', selector: '.cn-button', expected: { attrEquals: { 'aria-pressed': 'true' } } },
    'button:disabled': { op: 'native-activate-attempt', selector: '.cn-button', expected: { propEquals: { disabled: true }, eventType: 'click', eventCount: 0 } },
    'button:loading': { op: 'native-activate-attempt', selector: '.cn-button', expected: { attrEquals: { 'aria-busy': 'true' }, propEquals: { disabled: true }, eventType: 'click', eventCount: 0 } },
    'input:default': { op: 'fill', selector: 'input.cn-input', value: 'CodeNavi', expected: { propEquals: { value: 'CodeNavi' }, eventType: 'input', minEventCount: 1 } },
    'input:focus': { op: 'tab-to', selector: 'input.cn-input', expected: { activeElementMatches: true, pseudo: ':focus-visible' } },
    'input:error': { op: 'fill', selector: 'input.cn-input', value: 'sai@', expected: { attrEquals: { 'aria-invalid': 'true' }, pseudo: ':invalid', textMinLengthOnSelector: { selector: '.cn-field-error', minLength: 5 } } },
    'input:disabled': { op: 'native-activate-attempt', selector: 'input.cn-input', expected: { propEquals: { disabled: true } } },
    'input:long-data': { op: 'fill', selector: 'input.cn-input', value: 'x'.repeat(160), expected: { valueLength: 160 } },
    'select:default': { op: 'select-option', selector: 'select.cn-select', value: 'python', expected: { propEquals: { value: 'python' }, eventType: 'change', eventCount: 1 } },
    'select:focus': { op: 'tab-to', selector: 'select.cn-select', expected: { activeElementMatches: true, pseudo: ':focus-visible' } },
    'select:disabled': { op: 'native-activate-attempt', selector: 'select.cn-select', expected: { propEquals: { disabled: true } } },
    'tab:default': { op: 'click', selector: '[role="tab"]:nth-child(1)', expected: { selectorCountEquals: { selector: '[role="tab"][aria-selected="true"]', count: 1 } } },
    'tab:selected': { op: 'key-on-selector', selector: '[role="tab"]:nth-child(1)', key: 'ArrowRight', expected: { attrEqualsOnSelector: { selector: '[role="tab"]:nth-child(2)', name: 'aria-selected', value: 'true' }, activeElementSelector: '[role="tab"]:nth-child(2)' } },
    'tab:disabled': { op: 'native-activate-attempt', selector: '[role="tab"]:nth-child(2)', expected: { propEqualsOnSelector: { selector: '[role="tab"]:nth-child(2)', name: 'disabled', value: true }, attrEqualsOnSelector: { selector: '[role="tab"]:nth-child(2)', name: 'aria-selected', value: 'false' } } },
    'dialog:default': { op: 'production-gallery-dialog', openSelector: '[data-component="dialog"] [data-state="default"] .cn-button.primary', expected: { productionDialogOpened: true, closedByEscape: true, focusReturnedToOpener: true, openerFocusEvents: 1 } },
    'dialog:loading': { op: 'render-only', expected: { attrEquals: { 'aria-label': 'Đang tải hộp thoại' }, classPresent: 'cn-skeleton' } },
    'table:default': { op: 'render-only', expected: { selectorCountAtLeast: { selector: 'tbody tr', min: 2 } } },
    'table:empty': { op: 'click', selector: '.cn-empty button', expected: { classPresent: 'cn-empty', eventType: 'click', eventCount: 1 } },
    'table:loading': { op: 'render-only', expected: { classPresent: 'cn-skeleton', selectorCountEquals: { selector: 'table', count: 0 } } },
    'table:long-data': { op: 'horizontal-scroll-check', selector: '.cn-table-wrap', expected: { scrollableHorizontally: true, overflowXIn: ['auto', 'scroll'] } },
    'toast:success': { op: 'production-gallery-toast', triggerSelector: '[data-component="toast"] [data-state="success"] .cn-button', toastSelector: '.cn-toast.success', expected: { toastAppeared: true, toastDismissed: true, liveStackPresent: true } },
    'toast:error': { op: 'production-gallery-toast', triggerSelector: '[data-component="toast"] [data-state="error"] .cn-button', toastSelector: '.cn-toast.error[role="alert"]', expected: { toastAppeared: true, toastDismissed: true, liveStackPresent: true } },
    'toast:offline': { op: 'render-only', expected: { attrEquals: { role: 'alert' }, classPresent: 'cn-notice' } },
    'toast:default': { op: 'render-only', expected: { attrEquals: { role: 'status' }, classPresent: 'cn-notice' } },
    'skeleton:loading': { op: 'render-only', expected: { selectorCountAtLeast: { selector: '.cn-skeleton-row', min: 3 } } },
    'skeleton:empty': { op: 'render-only', expected: { classPresent: 'cn-empty' } },
    'tree:default': { op: 'click', selector: '[role="treeitem"]:nth-child(1)', expected: { attrEquals: { 'aria-selected': 'true' } } },
    'tree:selected': { op: 'click', selector: '[role="treeitem"]:nth-child(1)', expected: { attrEquals: { 'aria-selected': 'true' }, classPresent: 'is-current' } },
    'tree:long-data': { op: 'render-only', expected: { cssPropertyEqualsOnSelector: { selector: '.cn-drawer-item-title', property: 'textOverflow', value: 'ellipsis' } } },
    'panel:default': { op: 'render-only', expected: { selectorCountAtLeast: { selector: '.cn-drawer-panel .cn-drawer-item', min: 2 } } },
    'panel:loading': { op: 'render-only', expected: { selectorCountAtLeast: { selector: '.cn-drawer-panel .cn-skeleton-row', min: 2 } } },
    'panel:long-data': { op: 'render-only', expected: { selectorCountAtLeast: { selector: '.cn-drawer-panel .cn-drawer-item', min: 14 } } },
    'verdict:default': { op: 'render-only', expected: { selectorTextsEqualSet: { selector: '.cn-verdict', values: ['AC', 'WA', 'CE', 'TLE', 'MLE', 'RE', 'SE'] } } },
    'verdict:loading': { op: 'render-only', expected: { classPresent: 'is-pending', textNotContains: '%' } },
    'tooltip:hover': { op: 'hover', selector: '.cn-ds-tooltip', expected: { pseudo: ':hover', attrNonEmpty: 'aria-describedby', selectorCountAtLeast: { selector: '[role="tooltip"]:not([hidden])', min: 1 } } },
    'tooltip:focus': { op: 'tab-to', selector: '.cn-ds-tooltip', expected: { activeElementMatches: true, pseudo: ':focus-visible', attrNonEmpty: 'aria-describedby', selectorCountAtLeast: { selector: '[role="tooltip"]:not([hidden])', min: 1 } } },
});

/** Component contract table built from real gallery state declarations. */
export function buildComponentContracts(input) {
    const { sections, sampleComponents } = parseGallerySectionDeclarations(input.sampleGallerySource);
    if (!sections.length) throw new Error('No section() declarations parsed from sample-gallery.mjs');
    if (sampleComponents.length !== sections.length) {
        throw new Error(`SAMPLE_COMPONENTS (${sampleComponents.length}) differs from section() count (${sections.length})`);
    }
    const reproKeysSeen = new Set();
    const components = sections.map((section) => {
        const meta = COMPONENT_META[section.id];
        if (!meta) throw new Error(`Missing component contract metadata for real gallery id ${section.id}`);
        const states = section.states.map((state) => {
            const key = `${section.id}:${state}`;
            const spec = REPRO_SPECS[key];
            if (!spec) throw new Error(`Missing reproduction descriptor for declared state ${key}`);
            reproKeysSeen.add(key);
            return { state, action: spec, bindingMode: spec.op.startsWith('production-gallery-') ? 'production-gallery-action' : 'real-dom-contract-renderer' };
        });
        return {
            id: section.id,
            label: meta.label,
            titleInGallery: section.title,
            componentStatus: meta.componentStatus || 'implemented',
            cssSelectors: [...meta.cssSelectors],
            props: meta.props.map((p) => ({ ...p })),
            events: meta.events.map((e) => ({ ...e })),
            pending: { ...meta.pending },
            error: { ...meta.error },
            focusRecovery: { ...meta.focusRecovery },
            states,
            declaredStateCount: states.length,
        };
    });
    const declaredStateCount = components.reduce((sum, c) => sum + c.states.length, 0);
    return {
        sourceOfDeclaredStates: 'sample-gallery.mjs section(id, title, [states]) state arrays (cross-checked against live DOM section.dataset.states)',
        componentTypeCount: components.length,
        sampleComponentIds: sampleComponents,
        declaredStateCount,
        galleryCardCountExcludedFromCoverage: true,
        reproductionDescriptorCount: Object.keys(REPRO_SPECS).length,
        unusedReproductionDescriptorKeys: Object.keys(REPRO_SPECS).filter((k) => !reproKeysSeen.has(k)).sort(),
        liveAnnouncementPolicy: {
            ruleVi: 'Trạng thái chờ chỉ hiển thị trực quan (text + aria-busy/disabled) và không ghi vào live region; chỉ trạng thái cuối được ghi đúng một lần vào live region role="status" aria-live="polite" aria-atomic="true".',
            productionExample: 'apps/web/src/features/game/level-view.mjs tách .cn-game-status (trực quan, không role/aria-live) khỏi .cn-game-status-live.cn-sr-only[role="status"][aria-live="polite"]; pending 0 mutation, final 1 batch/1 record.',
            chromeEvidence: 'tests/infra/design-tokens-components-tc27-28.test.mjs: production level-view error 503 + retry success; real screen reader (NVDA/VoiceOver/TalkBack) NOT_RUN.',
        },
        components,
    };
}

/** Top-level pure evidence builder consumed by infra/release/design-tokens-phase27-audit.mjs. */
export function buildTokenContractEvidence(input) {
    const tokenAnalysis = buildTokenAnalysis(input);
    const componentContracts = buildComponentContracts(input);
    return {
        schemaVersion: 1,
        auditId: 'tokens-comp-27-28',
        sourceScope: 'Committed CSS/token/theme-provider/Android Compose token sources read from caller-provided clean tree; LF normalized; no timestamps or randomness',
        humanApproval: {
            status: 'PENDING_HUMAN',
            checklistItem: 'Phase 27 item index 2: minh họa đã duyệt',
            humanReviewRunStatus: 'NOT_RUN',
            machineVerifiedParts: 'Chủ sở hữu, 3 lớp token, mẫu dùng đúng/sai đối chiếu CSS thật, bảng cặp màu WCAG đo bằng máy',
        },
        tokenAnalysis,
        componentContracts,
        boundaries: {
            screenReader: 'NOT_RUN (NVDA, VoiceOver, TalkBack chưa chạy)',
            physicalAndroidOrComposeRuntime: 'NOT_RUN (không chạy adb, emulator hay Compose runtime)',
            antdReactRuntimeMount: 'NOT_RUN trong audit này — ánh xạ AntD kiểm tĩnh từ theme-provider.tsx và CSS thật; Chromium đo CSS/DOM native + production level-view/dialog/toast/editor',
            externalNetworkSockets: 0,
            virtualOrigin: 'http://tokens2728.test',
        },
    };
}
