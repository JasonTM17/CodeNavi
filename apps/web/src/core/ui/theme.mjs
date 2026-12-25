export const THEME_STORAGE_KEY = 'codenavi.theme';
export const THEMES = Object.freeze(['light', 'dark']);

/** Returns a public theme value, or null when the input is invalid. */
export function normalizeTheme(value) {
    return value === 'dark' || value === 'light' ? value : null;
}

/**
 * Valid stored dark/light wins; otherwise prefers-color-scheme is consulted.
 * Storage and matchMedia are injected ports so blocked privacy modes and Node
 * tests fail soft.
 */
export function resolveTheme({ storageLike, matchMediaLike } = {}) {
    let stored = null;
    try {
        const store = storageLike ?? globalThis.localStorage;
        stored = store?.getItem(THEME_STORAGE_KEY) ?? null;
    } catch {
        stored = null;
    }
    const normalized = normalizeTheme(stored);
    if (normalized) return normalized;

    try {
        const media =
            matchMediaLike ??
            (typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia : null);
        if (media && media('(prefers-color-scheme: dark)')?.matches) return 'dark';
    } catch {
        // matchMedia unavailable or blocked: fall through to light.
    }
    return 'light';
}

export function applyTheme(value, { app, root, monaco, document: doc } = {}) {
    const theme = normalizeTheme(value) ?? 'light';
    const docRef = doc ?? root?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const html = root ?? docRef?.documentElement ?? null;
    const shell = app ?? docRef?.querySelector?.('#codenavi') ?? null;

    if (shell) shell.dataset.theme = theme;
    if (html) {
        html.dataset.theme = theme;
        html.classList.toggle('cn-theme-dark', theme === 'dark');
        html.classList.toggle('cn-theme-light', theme === 'light');
        if (html.style) html.style.colorScheme = theme;
    }
    docRef?.querySelector?.('#cn-theme')?.setAttribute('aria-pressed', String(theme === 'dark'));
    if (typeof monaco?.editor?.setTheme === 'function') {
        monaco.editor.setTheme(theme === 'dark' ? 'vs-dark' : 'vs');
    }
    return theme;
}
