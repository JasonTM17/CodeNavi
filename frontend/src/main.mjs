import { empty, button, storage, notice } from './core/dom.mjs';
import { t, getLocale, setLocale, errorMessage } from './core/i18n.mjs';
import { api, base, freshSession, clientState } from './core/api.mjs';
import { renderCatalogView } from './features/catalog/catalog-view.mjs';
import { renderWorkspaceView } from './features/workspace/workspace-view.mjs';
import { renderHistoryView } from './features/history/history-view.mjs';
import { renderAuthorView } from './features/authoring/author-view.mjs';
import { renderContestDetailView, renderContestListView } from './features/contests/contest-view.mjs';
import { renderLeaderboardView } from './features/leaderboard/leaderboard-view.mjs';

const app = document.querySelector('#codenavi');
const main = document.querySelector('#cn-main');

async function boot() {
    app.dataset.theme = storage.get('codenavi.theme') || 'light';
    document.querySelector('#cn-theme')?.addEventListener('click', () => {
        app.dataset.theme = app.dataset.theme === 'dark' ? 'light' : 'dark';
        storage.set('codenavi.theme', app.dataset.theme);
        if (clientState.monacoInstance?.editor?.setTheme) {
            clientState.monacoInstance.editor.setTheme(
                app.dataset.theme === 'dark' ? 'vs-dark' : 'vs',
            );
        }
    });

    const localeSelect = document.querySelector('#cn-locale');
    if (localeSelect) {
        localeSelect.value = getLocale();
        localeSelect.addEventListener('change', () => {
            setLocale(localeSelect.value);
            location.reload();
        });
    }

    clientState.session = await api('/session');
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) freshSession(main).catch((e) => notice(errorMessage(e), true));
    });
    clientState.capabilities = (await api('/capabilities')).capabilities || [];

    const account = document.querySelector('#cn-account');
    if (account && clientState.session.user) {
        account.textContent = clientState.session.user.name;
        account.href = `${base}/history`;
    }
    if (getLocale() === 'en') {
        const navLabels = {
            practice: 'Practice',
            contests: 'Contests',
            leaderboard: 'Leaderboard',
            history: 'Submissions',
            author: 'Authoring',
        };
        document.querySelectorAll('.cn-nav a').forEach((n) => {
            const key = n.getAttribute('data-nav');
            if (key && navLabels[key]) n.textContent = navLabels[key];
        });
    }

    const route = location.pathname.slice(base.length);
    if (/^\/problems\/\d+$/.test(route)) {
        await renderWorkspaceView(main, app, Number(route.split('/')[2]));
    } else if (/^\/contests\/[a-f0-9-]{36}$/.test(route)) {
        await renderContestDetailView(main, route.split('/')[2]);
    } else if (route === '/contests') {
        await renderContestListView(main);
    } else if (route === '/leaderboard') {
        await renderLeaderboardView(main);
    } else if (route === '/history') {
        await renderHistoryView(main);
    } else if (route === '/author') {
        await renderAuthorView(main);
    } else {
        await renderCatalogView(main);
    }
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
