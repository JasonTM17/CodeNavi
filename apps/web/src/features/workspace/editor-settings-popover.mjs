/**
 * Editor settings popover (phase 2, BUG-UI-02).
 * Presentational + delegation only: `domain/editor-settings.mjs` stays the
 * source of truth for bounds and the self-hosted allowlist. Renders `fontSize`
 * (11–24 stepper), `tabSize` (2/4/8) and `fontFamily` (allowlist-only select),
 * emits the complete `{ fontSize, tabSize, fontFamily }` on every real change
 * so the caller can live-preview and persist it, and performs no storage write.
 * Non-modal popover: `aria-expanded` trigger, `role="group"` panel, Escape
 * closes and refocuses the opener, arrows/Home/End rove focus inside.
 */
import { el, uid } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import { FONT_FAMILIES } from '../../domain/editor-settings.mjs';

const FONT_MIN = 11;
const FONT_MAX = 24;
const TAB_OPTIONS = Object.freeze([2, 4, 8]);
const ROVING_KEYS = Object.freeze(['ArrowDown', 'ArrowUp', 'Home', 'End']);
const FOCUSABLE_TAGS = Object.freeze(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A']);
const FONT_ID = /^[a-z0-9][a-z0-9._-]{0,31}$/i;

function clampFont(value) {
    const raw = Number(value);
    return Number.isFinite(raw) ? Math.min(FONT_MAX, Math.max(FONT_MIN, Math.round(raw))) : null;
}

function normaliseFonts(allowlist) {
    const source = Array.isArray(allowlist) && allowlist.length ? allowlist : FONT_FAMILIES;
    const seen = new Set();
    const out = [];
    for (const item of source) {
        const id = typeof item === 'string' ? item.trim() : typeof item?.id === 'string' ? item.id.trim() : '';
        if (!id || seen.has(id) || !FONT_ID.test(id)) continue;
        seen.add(id);
        const label = typeof item?.label === 'string' && item.label.trim() ? item.label.trim() : id;
        out.push(Object.freeze({ id, label }));
    }
    return out.length ? out : Object.freeze([{ id: FONT_FAMILIES[0], label: FONT_FAMILIES[0] }]);
}

function collectFocusable(root) {
    const out = [];
    const walk = (node) => {
        for (const child of node.children ?? []) {
            if (FOCUSABLE_TAGS.includes(String(child.tagName ?? '').toUpperCase())) {
                if (!child.disabled && !child.hidden) out.push(child);
            } else walk(child);
        }
    };
    walk(root);
    return out;
}

export function createEditorSettingsPopover({ settings, allowlistFonts, onChange = () => {} } = {}) {
    const controller = new AbortController();
    const signal = controller.signal;
    const panelId = uid('cn-ide-settings');
    const fonts = normaliseFonts(allowlistFonts);
    let fontSize = clampFont(settings?.fontSize) ?? 14;
    let tabSize = TAB_OPTIONS.includes(Number(settings?.tabSize)) ? Number(settings.tabSize) : 4;
    let fontFamily = fonts.some((font) => font.id === settings?.fontFamily) ? settings.fontFamily : fonts[0].id;
    let opened = false;
    let disposed = false;
    let opener = null;

    const fontInput = el('input', {
        type: 'number', class: 'cn-input', min: FONT_MIN, max: FONT_MAX, step: 1,
        'aria-label': t('Cỡ chữ trình soạn', 'Editor font size'),
    });
    const decButton = el('button', {
        type: 'button', class: 'cn-button small', 'data-action': 'editor-prefs-font-dec',
        'aria-label': t('Giảm cỡ chữ trình soạn thảo', 'Decrease editor font size'), text: '−',
    });
    const incButton = el('button', {
        type: 'button', class: 'cn-button small', 'data-action': 'editor-prefs-font-inc',
        'aria-label': t('Tăng cỡ chữ trình soạn thảo', 'Increase editor font size'), text: '+',
    });
    const segmentButtons = TAB_OPTIONS.map((size) => {
        const segment = el('button', {
            type: 'button', class: 'cn-button small', 'data-tab-size': size, 'aria-pressed': 'false',
            'aria-label': t(`Độ rộng tab ${size}`, `Tab size ${size}`), text: String(size),
        });
        segment.addEventListener('click', () => setTabSize(size), { signal });
        return segment;
    });
    const fontSelect = el('select', { class: 'cn-select', 'aria-label': t('Phông chữ trình soạn thảo', 'Editor font family') },
        fonts.map((font) => el('option', { value: font.id, text: font.label })));
    const panel = el('div', {
        class: 'cn-ide-popover', id: panelId, role: 'group',
        'aria-label': t('Cài đặt trình soạn', 'Editor settings'), hidden: true,
    }, [
        el('div', { class: 'cn-ide-popover-head', text: t('Cài đặt trình soạn', 'Editor settings') }),
        el('div', { class: 'cn-field' }, [
            el('span', { text: t('Cỡ chữ', 'Font size') }),
            el('div', { role: 'group', 'aria-label': t('Cỡ chữ', 'Font size') }, [decButton, fontInput, incButton]),
        ]),
        el('div', { class: 'cn-field' }, [
            el('span', { text: t('Độ rộng tab', 'Tab size') }),
            el('div', { role: 'group', 'aria-label': t('Độ rộng tab', 'Tab size') }, segmentButtons),
        ]),
        el('div', { class: 'cn-field' }, [
            el('span', { text: t('Phông chữ', 'Font family') }),
            fontSelect,
        ]),
    ]);
    const trigger = el('button', {
        type: 'button', class: 'cn-button small', 'data-action': 'open-editor-settings',
        'aria-expanded': 'false', 'aria-controls': panelId, text: t('Cài đặt', 'Settings'),
    });
    const element = el('span', { 'data-role': 'editor-settings-popover' }, [trigger, panel]);

    function paint() {
        fontInput.value = String(fontSize);
        decButton.disabled = fontSize <= FONT_MIN;
        incButton.disabled = fontSize >= FONT_MAX;
        for (const [index, size] of TAB_OPTIONS.entries()) {
            const on = size === tabSize;
            segmentButtons[index].setAttribute('aria-pressed', String(on));
            segmentButtons[index].classList.toggle('primary', on);
        }
        fontSelect.value = fontFamily;
    }
    function setFontSize(next) {
        const clamped = clampFont(next);
        if (clamped === null || clamped === fontSize) { paint(); return; }
        fontSize = clamped;
        paint();
        onChange({ fontSize, tabSize, fontFamily });
    }
    function setTabSize(size) {
        if (!TAB_OPTIONS.includes(size) || size === tabSize) { paint(); return; }
        tabSize = size;
        paint();
        onChange({ fontSize, tabSize, fontFamily });
    }
    function refresh(next) {
        if (next && typeof next === 'object') {
            const nextFont = clampFont(next.fontSize);
            if (nextFont !== null) fontSize = nextFont;
            if (TAB_OPTIONS.includes(Number(next.tabSize))) tabSize = Number(next.tabSize);
            if (typeof next.fontFamily === 'string') {
                const id = next.fontFamily.trim();
                if (fonts.some((font) => font.id === id)) fontFamily = id;
            }
        }
        paint();
    }
    function open() {
        if (disposed || opened) return;
        const active = typeof document === 'undefined' ? null : document.activeElement;
        const inBody = typeof document === 'undefined' || !document.body || active === document.body;
        opener = active && !inBody && typeof active.focus === 'function' ? active : trigger;
        opened = true;
        panel.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        collectFocusable(panel)[0]?.focus?.();
    }
    function close() {
        if (disposed || !opened) return;
        opened = false;
        panel.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        opener?.focus?.();
    }

    decButton.addEventListener('click', () => setFontSize(fontSize - 1), { signal });
    incButton.addEventListener('click', () => setFontSize(fontSize + 1), { signal });
    fontInput.addEventListener('change', () => setFontSize(fontInput.value), { signal });
    fontSelect.addEventListener('change', () => {
        const nextFamily = fonts.some((font) => font.id === fontSelect.value) ? fontSelect.value : fontFamily;
        if (nextFamily === fontFamily) { paint(); return; }
        fontFamily = nextFamily;
        paint();
        onChange({ fontSize, tabSize, fontFamily });
    }, { signal });
    trigger.addEventListener('click', () => (opened ? close() : open()), { signal });
    element.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault?.();
            close();
            return;
        }
        if (!ROVING_KEYS.includes(event.key) || !panel.contains(event.target)) return;
        const list = collectFocusable(panel);
        if (!list.length) return;
        const from = list.indexOf(event.target);
        let next = from;
        if (event.key === 'ArrowDown') next = from < 0 ? 0 : (from + 1) % list.length;
        else if (event.key === 'ArrowUp') next = from < 0 ? list.length - 1 : (from - 1 + list.length) % list.length;
        else if (event.key === 'Home') next = 0;
        else next = list.length - 1;
        event.preventDefault?.();
        for (const item of list) item.tabIndex = -1;
        list[next].tabIndex = 0;
        list[next].focus?.();
    }, { signal });

    function dispose() {
        if (disposed) return;
        disposed = true;
        controller.abort();
        opened = false;
        panel.hidden = true;
        trigger.disabled = true;
    }

    refresh(settings);
    return { element, trigger, panel, open, close, isOpen: () => opened, refresh, dispose };
}
