// Pre-paint theme bootstrap (no FOUC): mirrors resolveTheme() in main.mjs.
(function () {
    var theme = null;
    try {
        theme = localStorage.getItem('codenavi.theme');
    } catch (e) {
        // Storage may be blocked; fall back to the system preference.
    }
    if (theme !== 'dark' && theme !== 'light') {
        theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.add(theme === 'dark' ? 'cn-theme-dark' : 'cn-theme-light');
    root.style.colorScheme = theme;
})();
