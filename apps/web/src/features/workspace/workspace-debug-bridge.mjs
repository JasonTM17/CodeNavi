/**
 * `window.__codenavi.workspace` bridge (automation + smoke harnesses drive the
 * workspace through it). Extracted from `workspace-view.mjs` in Phase 2 so the
 * view keeps headroom under the 600-LOC ceiling; ownership stays one object per
 * view, and teardown deletes it only when it is still ours (a later view may
 * already have replaced it).
 */
export function publishWorkspaceActions(win, actions) {
    if (!win || typeof win !== 'object') return () => {};
    win.__codenavi = { ...(win.__codenavi || {}), workspace: actions };
    return () => {
        if (win.__codenavi && win.__codenavi.workspace === actions) delete win.__codenavi.workspace;
    };
}
