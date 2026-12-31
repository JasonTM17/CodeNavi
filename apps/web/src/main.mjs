import { el, empty, button, storage, notice, setActiveNav } from './core/ui/dom.mjs';
import {
    t,
    getLocale,
    setLocale,
    errorMessage,
    applyShellStrings,
    SHELL_STRINGS,
    LOCALE_EVENT,
} from './core/i18n/i18n.mjs';
import { api, base, freshSession, clientState } from './core/http/api.mjs';
import { setSession, resetClientSession } from './core/state/state.mjs';
import { NAVIGATE_EVENT } from './core/router/navigation.mjs';
import { createScrollRestoration } from './core/router/scroll-restoration.mjs';
import { mountShortcuts } from './core/interactions/shortcuts.mjs';
import { mountPalette, recordRecent } from './core/interactions/palette.mjs';
import { mountTour } from './core/interactions/tour.mjs';
import { mountMobileNavDrawer } from './components/mobile-nav-drawer.mjs';
import { applySkin, getSkin, setSkin } from './core/ui/skin.mjs';
import { THEME_STORAGE_KEY, resolveTheme, applyTheme } from './core/ui/theme.mjs';
import { icon } from './core/ui/icons.mjs';

const app = document.querySelector('#codenavi');
const main = document.querySelector('#cn-main');
const routeProgress = document.querySelector('#cn-route-progress');

let routeProgressTimer = null;
function setRouteBusy(busy) {
    if (!routeProgress) return;
    clearTimeout(routeProgressTimer);
    if (busy) {
        routeProgress.dataset.state = 'loading';
    } else {
        routeProgress.dataset.state = 'done';
        routeProgressTimer = setTimeout(() => {
            if (routeProgress.dataset.state === 'done') delete routeProgress.dataset.state;
        }, 220);
    }
}

// --- Theme (no FOUC: index.html's inline script sets documentElement pre-paint) ---

function syncThemeButtonIcon(theme) {
    const themeBtn = document.querySelector('#cn-theme');
    if (!themeBtn) return;
    themeBtn.replaceChildren(icon(theme === 'dark' ? 'sun' : 'moon', { size: 15 }));
}

function applyAppTheme(theme) {
    applyTheme(theme, { app, monaco: clientState.monacoInstance });
    syncThemeButtonIcon(theme);
}

const LOCATION_CHANGE_EVENT = 'codenavi:locationchange';

function guestAccountHref() {
    const routePath = routePathOf(location.pathname);
    if (routePath === '/account') return `${base}/account`;
    const current = `${routePath}${location.search || ''}`;
    return `${base}/account?next=${encodeURIComponent(current)}`;
}

function accountInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'U';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}

function syncAccount() {
    const account = document.querySelector('#cn-account');
    if (!account) return;
    if (clientState.session?.user) {
        const displayName = clientState.session.user.name;
        account.textContent = displayName;
        account.dataset.signedIn = '1';
        account.dataset.initials = accountInitials(displayName);
        account.setAttribute('aria-label', displayName);
        account.setAttribute('title', displayName);
        // BUG-UI-01: the signed-in name opens profile/settings (/account), not a
        // duplicate of the "Bài nộp" nav tab. Single <a id="cn-account">, no extra
        // topbar element (the 12-item tab order in catalog e2e stays pinned).
        account.href = `${base}/account`;
    } else {
        account.href = guestAccountHref();
        delete account.dataset.signedIn;
        delete account.dataset.initials;
        account.removeAttribute('aria-label');
        account.removeAttribute('title');
        const pair = SHELL_STRINGS['shell.account'];
        if (pair) account.textContent = t(pair[0], pair[1]);
    }
}

// --- Router: in-place navigation (R1/R2), lazy per-route imports (P4) ---

const routes = [
    {
        pattern: /^\/problems\/(\d+)$/,
        nav: 'practice', // R3: workspace lights up the Practice nav item
        title: 'CodeNavi',
        // Phase 07: opening a problem feeds the palette recents (codenavi.recents).
        record: (m) => recordRecent(Number(m[1])),
        load: (m, ctx) =>
            import('./features/workspace/workspace-view.mjs').then((mod) =>
                mod.renderWorkspaceView(ctx.root, app, Number(m[1]), ctx),
            ),
    },
    {
        pattern: /^\/contests\/([a-f0-9-]{36})$/,
        nav: 'contests',
        title: 'Contest — CodeNavi',
        load: (m, ctx) =>
            import('./features/contests/contest-view.mjs').then((mod) =>
                mod.renderContestDetailView(ctx.root, m[1], ctx),
            ),
    },
    {
        pattern: /^\/contests$/,
        nav: 'contests',
        title: 'Contest — CodeNavi',
        load: (_m, ctx) =>
            import('./features/contests/contest-view.mjs').then((mod) => mod.renderContestListView(ctx.root, ctx)),
    },
    {
        pattern: /^\/leaderboard$/,
        nav: 'leaderboard',
        title: () => t('Xếp hạng — CodeNavi', 'Leaderboard — CodeNavi'),
        load: (_m, ctx) =>
            import('./features/leaderboard/leaderboard-view.mjs').then((mod) =>
                mod.renderLeaderboardView(ctx.root, ctx),
            ),
    },
    {
        pattern: /^\/history$/,
        nav: 'history',
        title: () => t('Lịch sử bài nộp — CodeNavi', 'Submissions — CodeNavi'),
        load: (_m, ctx) =>
            import('./features/history/history-view.mjs').then((mod) => mod.renderHistoryView(ctx.root, ctx)),
    },
    {
        pattern: /^\/account$/,
        nav: null,
        title: () => t('Tài khoản — CodeNavi', 'Account — CodeNavi'),
        load: (_m, ctx) => import('./features/auth/auth-view.mjs').then((mod) => mod.renderAuthView(ctx.root)),
    },
    {
        pattern: /^\/author$/,
        nav: 'author',
        title: () => t('Biên soạn — CodeNavi', 'Authoring — CodeNavi'),
        load: (_m, ctx) =>
            import('./features/authoring/author-view.mjs').then((mod) => mod.renderAuthorView(ctx.root, ctx)),
    },
    {
        pattern: /^\/game$/,
        nav: 'game',
        title: () => t('Game — CodeNavi', 'Game — CodeNavi'),
        load: (_m, ctx) =>
            import('./features/game/game-view.mjs').then((mod) => mod.renderGameMapView(ctx.root, ctx)),
    },
    {
        pattern: /^\/game\/level\/(\d+)$/,
        nav: 'game',
        title: () => t('Giữ hệ thống không sập — CodeNavi', 'Keep it standing — CodeNavi'),
        dynamicTitle: true,
        load: (m, ctx) =>
            import('./features/game/level-view.mjs').then((mod) =>
                mod.renderGameLevelView(ctx.root, m[1], ctx),
            ),
    },
    {
        pattern: /^\/?$/,
        nav: 'practice',
        title: 'CodeNavi',
        load: (_m, ctx) =>
            import('./features/catalog/catalog-view.mjs').then((mod) => mod.renderCatalogView(ctx.root, ctx)),
    },
];

/** Trailing-slash normalization; everything is relative to `base`. */
function routePathOf(pathname) {
    let route = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
    if (!route.startsWith('/')) route = `/${route}`;
    if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);
    return route;
}

// --- Per-route scroll restoration (Phase 26) ---
// The router owns Back/Forward scroll positions. Entries live keyed by
// pathname+search in memory only, so history.state stays null.
if (typeof history !== 'undefined' && 'scrollRestoration' in history) {
    try {
        history.scrollRestoration = 'manual';
    } catch {
        // Scroll restoration not settable in this environment.
    }
}

let shellController = new AbortController();
/**
 * Phase 26 scroll restoration lives in `core/router/scroll-restoration.mjs`.
 * It is created inside `boot()` with the *fresh* shell signal: `boot()` aborts
 * the previous controller, so a module-scope instance would lose its
 * `wheel`/`touchmove`/`scroll` listeners before the first render (A26).
 */
let scroll = null;

let currentView = null;
let renderSeq = 0;
let activeRenderController = null;
let booted = false;

// L1 view contract: the router calls dispose() on the outgoing view before
// swapping. Views may also expose refresh() for in-place locale changes; a
// refresh must preserve expensive state such as a canvas or editor instance.
function disposeViewInstance(view) {
    if (view && typeof view.dispose === 'function') {
        try {
            view.dispose();
        } catch (e) {
            console.error(e);
        }
    }
}

function disposeCurrentView() {
    const view = currentView;
    currentView = null;
    disposeViewInstance(view);
}

// A render can outlive its navigation (lazy import + API await). Views receive
// this guarded root so a stale render can never replace the live DOM, attach
// listeners through main, or touch shell chrome; the isCurrent callback lets
// them stop expensive work early. `signal` aborts when a newer render starts.
const ROOT_MUTATIONS = new Set([
    'replaceChildren',
    'append',
    'prepend',
    'appendChild',
    'insertBefore',
    'removeChild',
    'replaceChild',
    'setAttribute',
    'removeAttribute',
    'toggleAttribute',
    'focus',
    'remove',
]);

function guardRoot(root, isCurrent) {
    return new Proxy(root, {
        get(target, prop) {
            const value = Reflect.get(target, prop, target);
            if (typeof value !== 'function') return value;
            const bound = value.bind(target);
            if (!ROOT_MUTATIONS.has(prop)) return bound;
            return (...args) => (isCurrent() ? bound(...args) : undefined);
        },
        set(target, prop, value) {
            if (!isCurrent()) return true;
            return Reflect.set(target, prop, value, target);
        },
    });
}

function renderRouteError(e) {
    main.removeAttribute('aria-busy');
    main.replaceChildren(
        empty(
            t('Không mở được không gian học tập', 'Unable to open the workspace'),
            errorMessage(e),
        ),
        button(t('Thử lại', 'Retry'), () => renderCurrentRoute().catch(renderRouteError)),
    );
}

async function renderCurrentRoute(options = {}) {
    const routeScroll = options.routeScroll || null;
    const seq = ++renderSeq;
    activeRenderController?.abort();
    const controller = new AbortController();
    activeRenderController = controller;
    const isCurrent = () => seq === renderSeq && !controller.signal.aborted;
    const ctx = { signal: controller.signal, isCurrent, root: guardRoot(main, isCurrent) };

    const routePath = routePathOf(location.pathname);
    const targetScrollKey = scroll.routeScrollKey();
    const route = routes.find((r) => r.pattern.test(routePath));
    disposeCurrentView();
    syncAccount();
    notice('');
    setActiveNav(null);
    // Clear the outgoing view's DOM immediately on in-app route swaps so stale
    // headings never survive across async lazy-import/fetch windows (BUG-07).
    if (booted) main.replaceChildren();
    main.setAttribute('aria-busy', 'true');
    setRouteBusy(true);
    try {
        if (!route) {
            // R2: explicit 404 instead of silently rendering the catalog.
            document.title = t('Không tìm thấy trang — CodeNavi', 'Page not found — CodeNavi');
            main.replaceChildren(
                empty(
                    t('Không tìm thấy trang', 'Page not found'),
                    t('Đường dẫn này không tồn tại trong CodeNavi.', 'This path does not exist in CodeNavi.'),
                ),
                el('p', {}, [
                    el('a', { class: 'cn-button', href: base, text: t('Về kho bài tập', 'Back to the problem catalog') }),
                ]),
            );
        } else {
            document.title = typeof route.title === 'function' ? route.title() : route.title;
            const match = route.pattern.exec(routePath);
            let view;
            try {
                view = await route.load(match, ctx);
            } catch (e) {
                if (!isCurrent()) return; // stale failures must not replace the live route
                throw e;
            }
            if (!isCurrent()) {
                // The stale loader may have returned a live handle (timers/listeners);
                // tear it down without touching the active route or nav.
                disposeViewInstance(view);
                return;
            }
            currentView = view && typeof view === 'object' ? view : null;
            syncAccount();
            setActiveNav(route.nav);
            if (typeof route.record === 'function') {
                try {
                    route.record(match);
                } catch (e) {
                    console.error(e);
                }
            }
        }
    } finally {
        if (isCurrent()) {
            main.removeAttribute('aria-busy');
            setRouteBusy(false);
            if (routeScroll) {
                scroll.applyRouteScroll(routeScroll.key, routeScroll.y);
            } else {
                scroll.trackKey(targetScrollKey);
            }
        }
    }
    // A18: focus main after in-place re-renders (not on the initial boot, so a
    // fresh page load keeps the browser's natural tab order from the topbar).
    if (booted) main.focus({ preventScroll: true });
}

/** Phase 07: programmatic in-place navigation for palette/shortcuts (app-relative path, '' = catalog). */
function navigate(path) {
    const target = `${base}${path.startsWith('/') ? path : `/${path}`}`;
    goToUrl(target);
}

/**
 * Shared in-app navigation: same-origin + app-mount guard, history, scroll
 * hand-off and route render. `replace` keeps the current entry (SPA reload).
 * Returns false when the target is out of mount or identical to the current URL.
 */
function goToUrl(href, { replace = false } = {}) {
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return false;
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next === `${location.pathname}${location.search}${location.hash}` && !replace) return false;
    const key = scroll.routeScrollKey(url.pathname, url.search);
    scroll.saveCurrentScroll();
    scroll.beginScrollTransition(key);
    if (replace) history.replaceState(null, '', next);
    else history.pushState(null, '', next);
    renderCurrentRoute({ routeScroll: { key, y: 0 } }).catch(renderRouteError);
    return true;
}

/** Click interception for same-origin in-app links; MPA fallback for the rest. */
function onClickNavigate(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
    }
    const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    const raw = anchor.getAttribute('href') || '';
    if (raw.startsWith('#')) return;
    const url = new URL(raw, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return;
    event.preventDefault();
    goToUrl(url.href);
}

/**
 * SPA equivalent of a document reload. Used by the auth/session flows that
 * genuinely need a new session (logout, password change/reset, email
 * verification, a detected account switch) and by the boot-failure retry.
 * Drops view + global chrome, forgets the ended session, re-reads
 * `/auth/session` and re-renders the current route — no document reload.
 */
let appChrome = { shortcuts: null, palette: null, tour: null, mobileNav: null };
let restarting = false;

function disposeAppChrome() {
    for (const key of ['shortcuts', 'palette', 'tour', 'mobileNav']) {
        const handle = appChrome[key];
        appChrome[key] = null;
        try {
            handle?.dispose?.();
        } catch (e) {
            console.error(e);
        }
    }
}

function renderBootFailure(e) {
    main.removeAttribute('aria-busy');
    main.replaceChildren(
        empty(
            t('Không mở được không gian học tập', 'Unable to open the workspace'),
            errorMessage(e),
        ),
        button(t('Thử lại', 'Retry'), () => {
            restartApplication().catch(renderBootFailure);
        }),
    );
}

async function restartApplication(targetUrl = null) {
    if (restarting) return;
    restarting = true;
    try {
        if (targetUrl) {
            const url = new URL(targetUrl, location.href);
            if (url.origin === location.origin) history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
        }
        shellController.abort();
        scroll?.clearTimers?.();
        disposeAppChrome();
        activeRenderController?.abort();
        disposeCurrentView();
        resetClientSession();
        // A32: an SPA restart is a new session scope, so cached engagement
        // fan-out must not survive into it.
        const { invalidateProfileStrip } = await import('./components/profile-strip.mjs');
        invalidateProfileStrip();
        booted = false;
        main.replaceChildren();
        await boot();
    } finally {
        restarting = false;
    }
}

async function boot() {
    shellController.abort();
    shellController = new AbortController();
    const { signal } = shellController;
    scroll = createScrollRestoration({ signal });

    applyAppTheme(resolveTheme());
    applySkin(getSkin());
    document.documentElement.lang = getLocale();

    const skinSelect = document.querySelector('#cn-skin');
    if (skinSelect) {
        skinSelect.value = getSkin();
        skinSelect.addEventListener('change', () => setSkin(skinSelect.value), { signal });
    }

    document.querySelector('#cn-theme')?.addEventListener('click', () => {
        const next = app.dataset.theme === 'dark' ? 'light' : 'dark';
        storage.set(THEME_STORAGE_KEY, next);
        applyAppTheme(next);
    }, { signal });

    const localeSelect = document.querySelector('#cn-locale');
    if (localeSelect) {
        localeSelect.value = getLocale();
        localeSelect.addEventListener('change', () => setLocale(localeSelect.value), { signal });
    }
    applyShellStrings(document);
    syncAccount();

    // Session must be established before other API calls: parallel first-boot
    // requests would otherwise race to create different guest sessions/cookies.
    const session = await api('/auth/session', undefined, { signal });
    setSession(session);
    syncAccount();
    const capabilities = await api('/judging/capabilities', undefined, { signal });
    clientState.capabilities = capabilities.capabilities || [];
    syncAccount();

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) freshSession(main).catch((e) => notice(errorMessage(e), true));
    }, { signal });
    document.addEventListener('click', onClickNavigate, { signal });
    window.addEventListener('popstate', () => {
        scroll.saveCurrentScroll();
        const key = scroll.routeScrollKey();
        const savedY = scroll.savedYFor(key);
        scroll.beginScrollTransition(key);
        renderCurrentRoute({ routeScroll: { key, y: savedY } }).catch(renderRouteError);
    }, { signal });
    const syncChrome = () => { syncAccount(); appChrome.mobileNav?.sync(); };
    window.addEventListener(LOCATION_CHANGE_EVENT, syncChrome, { signal });

    // Phase 07 global chrome: shortcut registry + "?" map, Ctrl+K palette, onboarding tour.
    // All mounts are idempotent and return { dispose }; they live for the page lifetime.
    const cmdkButton = document.querySelector('#cn-cmdk');
    const cmdkLabelEl = el('span', { class: 'cn-cmdk-label', text: t('Tìm kiếm...', 'Search...') });
    if (cmdkButton) {
        cmdkButton.replaceChildren(
            el('span', { class: 'cn-cmdk-left' }, [icon('search', { size: 14 }), cmdkLabelEl]),
        );
    }
    const syncCmdkLabel = () => {
        cmdkLabelEl.textContent = t('Tìm kiếm...', 'Search...');
        cmdkButton?.setAttribute('aria-label', t('Tìm kiếm nhanh (Ctrl+K)', 'Quick search (Ctrl+K)'));
    };
    const shortcuts = (appChrome.shortcuts = mountShortcuts({ navigate }));
    const palette = (appChrome.palette = mountPalette({
        navigate,
        toggleTheme: () => {
            const next = app.dataset.theme === 'dark' ? 'light' : 'dark';
            storage.set(THEME_STORAGE_KEY, next);
            applyAppTheme(next);
            appChrome.mobileNav?.sync();
        },
    }));
    const tour = (appChrome.tour = mountTour({ navigate }));
    appChrome.mobileNav = mountMobileNavDrawer({
        app, toggleBtn: document.querySelector('#cn-nav-toggle'), applyAppTheme, navigate: goToUrl, accountHref: guestAccountHref, signal,
    });
    // Idea 15: the topbar ⌘K-styled button opens the palette pre-filled with the catalog query.
    cmdkButton?.addEventListener('click', () => {
        palette.open(new URLSearchParams(location.search).get('q') || '');
    }, { signal });
    syncCmdkLabel();

    // R4: locale switch re-renders in place — no reload. A view with refresh()
    // owns its expensive state and updates copy without being reconstructed.
    window.addEventListener(LOCALE_EVENT, () => {
        applyShellStrings(document);
        syncChrome();
        syncCmdkLabel();
        if (!booted) return;
        if (currentView && typeof currentView.refresh === 'function') {
            try {
                currentView.refresh();
            } catch (e) {
                console.error(e);
                renderCurrentRoute().catch(renderRouteError);
            }
            const route = routes.find((r) => r.pattern.test(routePathOf(location.pathname)));
            // Views without a dynamic title keep their own document.title (e.g. workspace problem title).
            if (route && typeof route.title === 'function' && !route.dynamicTitle) document.title = route.title();
        } else {
            renderCurrentRoute().catch(renderRouteError);
        }
    }, { signal });

    // PROF-07: views ask for navigation through one cancelable event; the router
    // owns history, scroll and disposal. `restartSession` = SPA reload.
    window.addEventListener(NAVIGATE_EVENT, (event) => {
        event.preventDefault();
        const detail = event.detail || {};
        if (detail.restartSession) {
            restartApplication(detail.url).catch(renderBootFailure);
            return;
        }
        goToUrl(detail.url, { replace: detail.replace === true });
    }, { signal });

    window.addEventListener('pagehide', (event) => {
        if (event.persisted) return;
        clearTimeout(routeProgressTimer);
        scroll.clearTimers();
        activeRenderController?.abort();
        disposeCurrentView();
        disposeAppChrome();
        shellController.abort();
    }, { once: true, signal });

    await renderCurrentRoute();
    booted = true;
    // Onboarding tour: only for a signed-in account with zero submissions.
    tour.start();
}

boot().catch(renderBootFailure);