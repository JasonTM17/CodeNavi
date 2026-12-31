// Phase 01 / BUG-UI-20 — leaf DOM builders (zero imports on purpose).
//
// el()/svgEl() plus the tag/attribute allowlist they enforce. Splitting the
// builders out of dom.mjs keeps that module under the 600-LOC ceiling without
// creating an import cycle: element.mjs imports nothing, dom.mjs imports it and
// re-exports the same names, so every `from 'core/ui/dom.mjs'` call site keeps
// working unchanged.

export const SVG_NS = 'http://www.w3.org/2000/svg';

const BLOCKED_EL_KEYS = new Set(['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'srcdoc', 'style']);
const BLOCKED_EL_LOOKUP = new Set([...BLOCKED_EL_KEYS].map((key) => key.toLowerCase()));
const BLOCKED_TAGS = new Set(['script', 'style', 'foreignobject', 'object', 'embed', 'iframe', 'base', 'meta']);
const URL_ATTR_KEYS = new Set(['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'data', 'poster']);
const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|webp|gif);base64,/;

function isSafeUrl(raw) {
    const cleaned = String(raw ?? '').replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
    if (!cleaned || cleaned.startsWith('#') || RASTER_DATA_URL.test(cleaned)) return true;
    if (cleaned.startsWith('http://') || cleaned.startsWith('https://')) return true;
    return cleaned.startsWith('/') && !cleaned.startsWith('//') && !cleaned.includes('\\');
}

function isUnsafeUrlAttr(key, value) {
    const normalized = String(key).toLowerCase();
    if (!URL_ATTR_KEYS.has(normalized)) return false;
    if (normalized !== 'srcset') return !isSafeUrl(value);
    return String(value ?? '').split(',').map((part) => part.trim()).filter(Boolean)
        .some((part) => !isSafeUrl(part.split(/\s+/)[0]));
}

function assertSafeTag(tag) {
    if (!BLOCKED_TAGS.has(String(tag ?? '').toLowerCase())) return;
    throw Object.assign(new Error(`Unsafe tag blocked: ${tag}`), { code: 'UNSAFE_TAG' });
}

export function el(tag, props = {}, children = []) {
    assertSafeTag(tag);
    const n = document.createElement(tag);
    const signal = props && typeof props === 'object' ? props.signal : undefined;
    for (const [key, value] of Object.entries(props)) {
        if (key === 'signal' || value === undefined || value === null) continue;
        const normalizedKey = String(key).toLowerCase();
        if (BLOCKED_EL_LOOKUP.has(normalizedKey)) continue;
        if (key === 'text') n.textContent = value;
        else if (key === 'class') n.className = value;
        else if (normalizedKey.startsWith('on')) {
            if (typeof value === 'function') n.addEventListener(normalizedKey.slice(2), value, signal ? { signal } : undefined);
        } else if (isUnsafeUrlAttr(key, value)) continue;
        else if (key in n && !normalizedKey.startsWith('aria')) n[key] = value;
        else n.setAttribute(key, value);
    }
    const list = Array.isArray(children) ? children : [children];
    n.append(...list.filter(Boolean));
    return n;
}

export function svgEl(tag, attrs = {}, children = []) {
    assertSafeTag(tag);
    const n = document.createElementNS(SVG_NS, tag);
    const signal = attrs && typeof attrs === 'object' ? attrs.signal : undefined;
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'signal' || v === undefined || v === null) continue;
        const normalizedKey = String(k).toLowerCase();
        if (BLOCKED_EL_LOOKUP.has(normalizedKey)) continue;
        if (k === 'text') n.textContent = String(v);
        else if (normalizedKey.startsWith('on')) {
            if (typeof v === 'function') n.addEventListener(normalizedKey.slice(2), v, signal ? { signal } : undefined);
        } else if (isUnsafeUrlAttr(k, v)) continue;
        else n.setAttribute(k, String(v));
    }
    const list = Array.isArray(children) ? children : [children];
    if (list.length) n.append(...list.filter(Boolean));
    return n;
}
