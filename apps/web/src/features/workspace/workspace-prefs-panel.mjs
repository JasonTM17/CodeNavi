/**
 * Workspace editor-preferences adapter (phase 2 / BUG-UI-02).
 *
 * Bridges `domain/editor-settings.mjs` (the source of truth for bounds and the
 * self-hosted allowlist) and the presentational `createEditorSettingsPopover`.
 * Every popover change merges into the whole settings object, persists through
 * the injected `storage` adapter, then applies live to Monaco (options + model
 * tabSize), the fallback gutter and the plain-textarea editor. No direct
 * browser-storage API access: only the injected adapter is used.
 */
import { storage as domStorage } from '../../core/ui/dom.mjs';
import { t } from '../../core/i18n/i18n.mjs';
import {
    DEFAULTS,
    FONT_FAMILIES,
    FONT_FAMILY_STACKS,
    loadSettings,
    normaliseSettings,
    saveSettings,
} from '../../domain/editor-settings.mjs';
import { applyEditorTabSize } from '../../components/code-editor-viewport.mjs';
import { createEditorSettingsPopover } from './editor-settings-popover.mjs';

function fontStackOf(id) {
    const family = FONT_FAMILIES.includes(id) ? id : DEFAULTS.fontFamily;
    return FONT_FAMILY_STACKS[family] || FONT_FAMILY_STACKS[DEFAULTS.fontFamily];
}

/**
 * The fallback gutter renders through a child `pre` whose CSS shorthand pins
 * `--font-mono` and `tab-size: 4`. Override the stack on the surface so the
 * transparent textarea, the highlight overlay and the gutter stay aligned.
 */
function syncGutterTypography(gutter, fontFamily, tabSize) {
    const surface = gutter?.surface;
    if (!surface) return;
    surface.style?.setProperty?.('--font-mono', fontStackOf(fontFamily));
    const highlight = surface.querySelector?.('.cn-editor-highlight');
    if (highlight?.style) highlight.style.tabSize = String(tabSize);
}

/** Guarded access to an injected view getter: a broken getter must not break the editor. */
function read(getter) {
    try {
        return getter?.() ?? null;
    } catch {
        return null;
    }
}

export function createWorkspacePrefsPanel({
    storage = domStorage,
    ownerKey = 'guest',
    settings = null,
    getMonacoRef = () => null,
    getEditorGutter = () => null,
    getTextarea = () => null,
    onRelabel = null,
    attrTx = null,
    tx = null,
} = {}) {
    const owner = String(ownerKey || 'guest');
    const loaded = settings && typeof settings === 'object' ? settings : loadSettings(storage, owner).settings;
    // The domain validates the three editable fields; extra caller/UI keys
    // (theme, panelHeight, minimap, zen, ...) stay untouched in the merge.
    const validated = normaliseSettings(loaded).settings;
    let current = Object.freeze({
        ...loaded,
        fontSize: validated.fontSize,
        tabSize: validated.tabSize,
        fontFamily: validated.fontFamily,
    });

    const bindAttr = typeof attrTx === 'function'
        ? attrTx
        : (node, name, vi, en) => {
            node.setAttribute(name, vi);
            if (typeof onRelabel === 'function') onRelabel(() => node.setAttribute(name, t(vi, en)));
            return node;
        };
    const bindText = typeof tx === 'function'
        ? tx
        : (node, vi, en) => {
            node.textContent = vi;
            if (typeof onRelabel === 'function') onRelabel(() => { node.textContent = t(vi, en); });
            return node;
        };

    function applyAll() {
        const { fontSize, tabSize, fontFamily } = current;
        const monaco = read(getMonacoRef);
        const gutter = read(getEditorGutter);
        const textarea = read(getTextarea);
        if (monaco?.instance) {
            monaco.instance.updateOptions?.({ fontSize, fontFamily: fontStackOf(fontFamily) });
            const model = monaco.instance.getModel?.();
            if (model?.updateOptions) model.updateOptions({ tabSize });
            else if (textarea?.style) applyEditorTabSize(textarea, tabSize);
        } else if (textarea?.style) {
            textarea.style.fontSize = `${fontSize}px`;
            textarea.style.fontFamily = fontStackOf(fontFamily);
            applyEditorTabSize(textarea, tabSize);
        }
        syncGutterTypography(gutter, fontFamily, tabSize);
        if (typeof gutter?.setFontSize === 'function') gutter.setFontSize(fontSize);
    }

    const popover = createEditorSettingsPopover({
        settings: current,
        allowlistFonts: FONT_FAMILIES,
        onChange: (next) => {
            current = Object.freeze({
                ...current,
                fontSize: next.fontSize,
                tabSize: next.tabSize,
                // A hostile family never reaches the editor or storage.
                fontFamily: FONT_FAMILIES.includes(next.fontFamily) ? next.fontFamily : DEFAULTS.fontFamily,
            });
            try {
                const saved = saveSettings(storage, owner, current);
                if (saved?.settings) current = Object.freeze({ ...current, ...saved.settings });
            } catch {
                // Persistence failure (blocked quota, forbidden extra key) must
                // not break the live preview: the in-memory value stays.
            }
            applyAll();
        },
    });

    bindText(popover.trigger, 'Cài đặt', 'Settings');
    bindAttr(popover.trigger, 'aria-label', 'Cài đặt trình soạn thảo', 'Editor settings');
    bindAttr(popover.trigger, 'title', 'Cài đặt trình soạn thảo', 'Editor settings');
    // The trigger wrapper's `position: relative` and the panel's absolute
    // placement are owned by `workspace-ide.css` (`[data-role='editor-settings-popover']`).

    applyAll();

    return {
        trigger: popover.trigger,
        element: popover.element,
        popover,
        current: () => current,
        applyAll,
        dispose() {
            popover.dispose();
        },
    };
}
