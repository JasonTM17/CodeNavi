/**
 * Workspace IDE shell state (Phase 2 / BUG-UI-16).
 *
 * The workspace route collapses the global topbar and the work header into one
 * 48px row, which is a shell-level layout decision rather than a view decision:
 * the class lives on `.cn-app` (`#codenavi`), so it must be removed again when
 * the route teardown happens. Ownership is deliberately tiny and idempotent so
 * a double teardown cannot strand every other route in IDE mode.
 */
export const IDE_SHELL_CLASS = 'cn-ide-shell';

export function bindIdeShellClass({ app, className = IDE_SHELL_CLASS } = {}) {
    if (!app || typeof app.classList?.add !== 'function') return { dispose() {} };
    const already = app.classList.contains(className);
    app.classList.add(className);
    let disposed = false;
    return {
        isActive: () => app.classList.contains(className),
        dispose() {
            if (disposed) return;
            disposed = true;
            if (!already) app.classList.remove(className);
        },
    };
}

/**
 * Mount the workspace IDE bar on the global topbar row (BUG-UI-16).
 *
 * The topbar outlives every view, so the bar is appended for this route only and
 * removed again on teardown; when no topbar exists (unit harnesses, embedded
 * renderers) the caller keeps the bar inside `#cn-main` instead.
 */
export function mountIdeBar({ app, bar, topbar = null, className = IDE_SHELL_CLASS } = {}) {
    const shell = bindIdeShellClass({ app, className });
    const host = topbar || (typeof document !== 'undefined' ? document.querySelector('.cn-topbar') : null);
    let mounted = false;
    if (host && bar) {
        host.append(bar);
        mounted = true;
    }
    // The global route links (practice/game/contests/leaderboard/history/author)
    // must stay reachable on this route: hiding them would strand a desktop
    // learner inside the workspace, so they move into the IDE bar's own nav
    // group (one 48px row, horizontal scroll) and return home on teardown.
    const navGroup = typeof bar?.querySelector === 'function' ? bar.querySelector('.cn-ide-nav') : null;
    const nav = host && typeof host.querySelector === 'function' ? host.querySelector('.cn-nav') : null;
    let navHome = null;
    if (nav && navGroup && nav.parentNode !== navGroup) {
        navHome = { parent: nav.parentNode, next: typeof nav.nextSibling === 'undefined' ? null : nav.nextSibling };
        navGroup.append(nav);
    }
    let disposed = false;
    return {
        topbar: host,
        mounted,
        dispose() {
            if (disposed) return;
            disposed = true;
            if (navHome && nav.parentNode === navGroup) {
                if (navHome.next && navHome.next.parentNode === navHome.parent) navHome.parent.insertBefore(nav, navHome.next);
                else navHome.parent.append(nav);
            }
            if (mounted && bar.parentNode === host) host.removeChild(bar);
            shell.dispose();
        },
    };
}
