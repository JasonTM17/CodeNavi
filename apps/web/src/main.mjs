import { el, empty, button, storage, notice, setActiveNav } from './core/dom.mjs';
import {
    t,
    getLocale,
    setLocale,
    errorMessage,
    applyShellStrings,
    SHELL_STRINGS,
    LOCALE_EVENT,
} from './core/i18n.mjs';
import { api, base, freshSession, clientState } from './core/api.mjs';
import { setSession } from './core/state.mjs';
import { mountShortcuts } from './core/shortcuts.mjs';
import { mountPalette, recordRecent } from './core/palette.mjs';
import { mountTour } from './core/tour.mjs';
import { applySkin, getSkin, setSkin } from './core/skin.mjs';

const app = document.querySelector('#codenavi');
const main = document.querySelector('#cn-main');

// --- Theme (no FOUC: index.html's inline script sets documentElement pre-paint) ---

function resolveTheme() {
    const stored = storage.get('codenavi.theme');
    if (stored === 'dark' || stored === 'light') return stored;
    return typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
}

function applyTheme(theme) {
    app.dataset.theme = theme;
    // Mirror to <html> for phase-01 CSS (page backdrop, color-scheme).
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('cn-theme-dark', theme === 'dark');
    document.documentElement.classList.toggle('cn-theme-light', theme === 'light');
    document.documentElement.style.colorScheme = theme;
    document.querySelector('#cn-theme')?.setAttribute('aria-pressed', String(theme === 'dark'));
    if (clientState.monacoInstance?.editor?.setTheme) {
        clientState.monacoInstance.editor.setTheme(theme === 'dark' ? 'vs-dark' : 'vs');
    }
}

function syncAccount() {
    const account = document.querySelector('#cn-account');
    if (!account) return;
    if (clientState.session?.user) {
        account.textContent = clientState.session.user.name;
        account.href = `${base}/history`;
    } else {
        account.href = `${base}/account`;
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
        load: (m) =>
            import('./features/workspace/workspace-view.mjs').then((mod) =>
                mod.renderWorkspaceView(main, app, Number(m[1])),
            ),
    },
    {
        pattern: /^\/contests\/([a-f0-9-]{36})$/,
        nav: 'contests',
        title: 'Contest — CodeNavi',
        load: (m) =>
            import('./features/contests/contest-view.mjs').then((mod) =>
                mod.renderContestDetailView(main, m[1]),
            ),
    },
    {
        pattern: /^\/contests$/,
        nav: 'contests',
        title: 'Contest — CodeNavi',
        load: () => import('./features/contests/contest-view.mjs').then((mod) => mod.renderContestListView(main)),
    },
    {
        pattern: /^\/leaderboard$/,
        nav: 'leaderboard',
        title: () => t('Xếp hạng — CodeNavi', 'Leaderboard — CodeNavi'),
        load: () => import('./features/leaderboard/leaderboard-view.mjs').then((mod) => mod.renderLeaderboardView(main)),
    },
    {
        pattern: /^\/history$/,
        nav: 'history',
        title: () => t('Lịch sử bài nộp — CodeNavi', 'Submissions — CodeNavi'),
        load: () => import('./features/history/history-view.mjs').then((mod) => mod.renderHistoryView(main)),
    },
    {
        pattern: /^\/account$/,
        nav: null,
        title: () => t('Tài khoản — CodeNavi', 'Account — CodeNavi'),
        load: () => import('./features/auth/auth-view.mjs').then((mod) => mod.renderAuthView(main)),
    },
    {
        pattern: /^\/author$/,
        nav: 'author',
        title: () => t('Biên soạn — CodeNavi', 'Authoring — CodeNavi'),
        load: () => import('./features/authoring/author-view.mjs').then((mod) => mod.renderAuthorView(main)),
    },
    {
        pattern: /^\/game$/,
        nav: 'contests',
        title: () => t('Chiến dịch System Design — CodeNavi', 'System Design campaign — CodeNavi'),
        load: () => import('./features/game/game-view.mjs').then((mod) => mod.renderGameMapView(main)),
    },
    {
        pattern: /^\/game\/level\/(\d+)$/,
        nav: 'contests',
        title: () => t('Giữ hệ thống không sập — CodeNavi', 'Keep it standing — CodeNavi'),
        load: (m) => import('./features/game/level-view.mjs').then((mod) => mod.renderGameLevelView(main, m[1])),
    },
    {
        pattern: /^\/?$/,
        nav: 'practice',
        title: 'CodeNavi',
        load: () => import('./features/catalog/catalog-view.mjs').then((mod) => mod.renderCatalogView(main)),
    },
];

/** Trailing-slash normalization; everything is relative to `base`. */
function routePathOf(pathname) {
    let route = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
    if (!route.startsWith('/')) route = `/${route}`;
    if (route.length > 1 && route.endsWith('/')) route = route.slice(0, -1);
    return route;
}

let currentView = null;
let renderSeq = 0;
let booted = false;

// L1 view contract: the router calls dispose() on the outgoing view before
// swapping. Views may also expose refresh() for in-place locale changes; a
// refresh must preserve expensive state such as a canvas or editor instance.
function disposeCurrentView() {
    if (currentView && typeof currentView.dispose === 'function') {
        try {
            currentView.dispose();
        } catch (e) {
            console.error(e);
        }
    }
    currentView = null;
}

function renderRouteError(e) {
    main.replaceChildren(
        empty(
            t('Không mở được không gian học tập', 'Unable to open the workspace'),
            errorMessage(e),
        ),
        button(t('Thử lại', 'Retry'), () => renderCurrentRoute().catch(renderRouteError)),
    );
}

async function renderCurrentRoute() {
    const seq = ++renderSeq;
    const routePath = routePathOf(location.pathname);
    const route = routes.find((r) => r.pattern.test(routePath));
    disposeCurrentView();
    notice('');
    setActiveNav(null);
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
        const view = await route.load(route.pattern.exec(routePath));
        if (seq !== renderSeq) return; // superseded by a newer navigation
        currentView = view && typeof view === 'object' ? view : null;
        setActiveNav(route.nav);
        if (typeof route.record === 'function') {
            try {
                route.record(route.pattern.exec(routePath));
            } catch (e) {
                console.error(e);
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
    const url = new URL(target, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search && url.hash === location.hash) return;
    history.pushState(null, '', url.pathname + url.search + url.hash);
    renderCurrentRoute().catch(renderRouteError);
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
    if (url.pathname === location.pathname && url.search === location.search) return;
    history.pushState(null, '', url.pathname + url.search + url.hash);
    renderCurrentRoute().catch(renderRouteError);
}

async function boot() {
    applyTheme(resolveTheme());
    applySkin(getSkin());
    document.documentElement.lang = getLocale();

    const skinSelect = document.querySelector('#cn-skin');
    if (skinSelect) {
        skinSelect.value = getSkin();
        skinSelect.addEventListener('change', () => setSkin(skinSelect.value));
    }

    document.querySelector('#cn-theme')?.addEventListener('click', () => {
        const next = app.dataset.theme === 'dark' ? 'light' : 'dark';
        storage.set('codenavi.theme', next);
        applyTheme(next);
    });

    const localeSelect = document.querySelector('#cn-locale');
    if (localeSelect) {
        localeSelect.value = getLocale();
        localeSelect.addEventListener('change', () => setLocale(localeSelect.value));
    }
    applyShellStrings(document);
    syncAccount();

    // Session must be established before other API calls: parallel first-boot
    // requests would otherwise race to create different guest sessions/cookies.
    const session = await api('/session');
    setSession(session);
    syncAccount();
    const capabilities = await api('/capabilities');
    clientState.capabilities = capabilities.capabilities || [];
    syncAccount();

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) freshSession(main).catch((e) => notice(errorMessage(e), true));
    });
    document.addEventListener('click', onClickNavigate);
    window.addEventListener('popstate', () => renderCurrentRoute().catch(renderRouteError));

    // Phase 07 global chrome: shortcut registry + "?" map, Ctrl+K palette, onboarding tour.
    // All mounts are idempotent and return { dispose }; they live for the page lifetime.
    const cmdkButton = document.querySelector('#cn-cmdk');
    const syncCmdkLabel = () =>
        cmdkButton?.setAttribute('aria-label', t('Mở bảng lệnh (Ctrl+K)', 'Open command palette (Ctrl+K)'));
    mountShortcuts({ navigate });
    const palette = mountPalette({
        navigate,
        toggleTheme: () => {
            const next = app.dataset.theme === 'dark' ? 'light' : 'dark';
            storage.set('codenavi.theme', next);
            applyTheme(next);
        },
    });
    const tour = mountTour({ navigate });
    // Idea 15: the topbar ⌘K-styled button opens the palette pre-filled with the catalog query.
    cmdkButton?.addEventListener('click', () => {
        palette.open(new URLSearchParams(location.search).get('q') || '');
    });
    syncCmdkLabel();

    // R4: locale switch re-renders in place — no reload. A view with refresh()
    // owns its expensive state and updates copy without being reconstructed.
    window.addEventListener(LOCALE_EVENT, () => {
        applyShellStrings(document);
        syncAccount();
        syncCmdkLabel();
        if (!booted) return;
        if (currentView && typeof currentView.refresh === 'function') {
            try {
                currentView.refresh();
            } catch (e) {
                console.error(e);
                renderCurrentRoute().catch(renderRouteError);
            }
        } else {
            renderCurrentRoute().catch(renderRouteError);
        }
    });

    await renderCurrentRoute();
    booted = true;
    // Onboarding tour: only for a signed-in account with zero submissions.
    tour.start();
}

boot().catch((e) => {
    main.replaceChildren(
        empty(
            t('Không mở được không gian học tập', 'Unable to open the workspace'),
            errorMessage(e),
        ),
        button(t('Thử lại', 'Retry'), () => location.reload()),
    );
});
