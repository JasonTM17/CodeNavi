/**
 * Workspace window/document lifecycle hooks: pagehide flush, visibilitychange
 * paint/flush and bfcache `pageshow` resume. Split out so workspace-view.mjs
 * stays comfortably under the universal 600-LOC ceiling.
 */
export function bindWorkspaceLifecycle({ win, doc, live, onPagehide, onVisibility, onResume }) {
    if (!win || typeof win.addEventListener !== 'function' || !doc || typeof doc.addEventListener !== 'function') {
        return { dispose() {} };
    }
    const active = () => (typeof live === 'function' ? live() : true);
    const handlePagehide = () => { if (active()) onPagehide?.(); };
    const handleVisibility = () => { if (active()) onVisibility?.(); };
    const handlePageShow = (event) => { if (event?.persisted && active()) onResume?.(); };
    win.addEventListener('pagehide', handlePagehide);
    doc.addEventListener('visibilitychange', handleVisibility);
    win.addEventListener('pageshow', handlePageShow);
    let disposed = false;
    return {
        dispose() {
            if (disposed) return;
            disposed = true;
            win.removeEventListener('pagehide', handlePagehide);
            doc.removeEventListener('visibilitychange', handleVisibility);
            win.removeEventListener('pageshow', handlePageShow);
        },
    };
}
