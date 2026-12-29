/**
 * Node-safe lazy bridge to the bundled Ant Design v5 widget suite served from
 * `/codenavi/assets/antd-ui.js` (`apps/web/dist/antd-ui.js`).
 */

const BUNDLE_URL = '/codenavi/assets/antd-ui.js';

let bundlePromise = null;

function loadAntdBundle() {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
        return Promise.resolve(null);
    }
    if (!bundlePromise) {
        bundlePromise = import(BUNDLE_URL).catch((err) => {
            bundlePromise = null;
            console.error('Failed to load Ant Design UI bundle:', err);
            return null;
        });
    }
    return bundlePromise;
}

/**
 * Mount a real Ant Design v5 widget inside `container`.
 * Safe to call synchronously: updates issued before the lazy bundle finishes
 * loading are queued and applied immediately on mount, and dispose() cancels
 * pending mounts cleanly.
 */
export function mountAntdWidget(container, widgetName, initialProps = {}) {
    if (!container || typeof document === 'undefined') {
        return {
            update() {},
            dispose() {},
        };
    }

    let handle = null;
    let disposed = false;
    let pendingProps = initialProps;

    loadAntdBundle().then((mod) => {
        if (disposed) return;
        if (!mod || typeof mod.mountWidget !== 'function') {
            if (!container.hasChildNodes() && typeof container.setAttribute === 'function') {
                const isEn = document.documentElement?.lang === 'en';
                const note = document.createElement('div');
                note.className = 'cn-widget-fallback';
                note.setAttribute('role', 'status');
                note.textContent = isEn
                    ? 'Interactive panel unavailable. Reload the page to retry.'
                    : 'Không tải được tiện ích giao diện. Tải lại trang để thử lại.';
                container.append(note);
            }
            return;
        }
        if (!container.isConnected && !container.parentNode) {
            // Container may not be attached yet; React createRoot still works on detached DOM nodes.
        }
        try {
            handle = mod.mountWidget(container, widgetName, pendingProps);
        } catch (err) {
            console.error(`Failed to mount Ant Design widget "${widgetName}":`, err);
        }
    });

    return {
        update(nextProps) {
            pendingProps = nextProps;
            if (disposed || !handle) return;
            handle.update(nextProps);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            const current = handle;
            handle = null;
            if (current) current.unmount();
        },
    };
}