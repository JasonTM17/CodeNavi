export const SKIN_STORAGE_KEY = 'codenavi.skin';
export const SKIN_EVENT = 'codenavi:skin';
export const SKINS = Object.freeze(['soft', 'sketch']);

export function normalizeSkin(value) {
    return SKINS.includes(value) ? value : 'soft';
}

/** Storage is an injected port so blocked privacy modes and Node tests are safe. */
export function readStoredSkin(storageLike) {
    try {
        const store = storageLike ?? globalThis.localStorage;
        return normalizeSkin(store?.getItem(SKIN_STORAGE_KEY));
    } catch {
        return 'soft';
    }
}

let currentSkin = readStoredSkin();

export function getSkin() {
    return currentSkin;
}

/** Apply only the orthogonal attribute/class axis; feature code never branches on it. */
export function applySkin(value, { root, app } = {}) {
    const skin = normalizeSkin(value);
    const html = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
    const shell = app ?? (typeof document !== 'undefined' ? document.querySelector('#codenavi') : null);
    for (const target of [html, shell]) {
        if (!target) continue;
        target.dataset.skin = skin;
        target.classList.toggle('cn-skin-soft', skin === 'soft');
        target.classList.toggle('cn-skin-sketch', skin === 'sketch');
    }
    return skin;
}

export function setSkin(value, { storageLike, root, app, eventTarget } = {}) {
    currentSkin = normalizeSkin(value);
    try {
        const store = storageLike ?? globalThis.localStorage;
        store?.setItem(SKIN_STORAGE_KEY, currentSkin);
    } catch {
        // The in-memory choice still works when storage is blocked.
    }
    applySkin(currentSkin, { root, app });
    const target = eventTarget ?? (typeof window !== 'undefined' ? window : null);
    if (target && typeof target.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
        target.dispatchEvent(new CustomEvent(SKIN_EVENT, { detail: { skin: currentSkin } }));
    }
    return currentSkin;
}
