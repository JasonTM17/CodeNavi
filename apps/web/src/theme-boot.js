(function () {
  // Mirrors apps/web/src/core/ui/theme.mjs: valid light/dark only, then system preference.
  function normalizeTheme(value) {
    return value === 'dark' || value === 'light' ? value : null;
  }
  function resolveTheme() {
    var stored = null;
    try { stored = localStorage.getItem('codenavi.theme'); } catch (e) { /* storage blocked */ }
    var theme = normalizeTheme(stored);
    if (theme) return theme;
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) { /* matchMedia unavailable */ }
    return 'light';
  }
  var theme = resolveTheme();
  var skin = null;
  try { skin = localStorage.getItem('codenavi.skin'); } catch (e) { /* storage blocked */ }
  // Only the two public skin values are accepted; theme and skin stay independent.
  if (skin !== 'soft' && skin !== 'sketch') skin = 'soft';
  var root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.skin = skin;
  root.classList.add(theme === 'dark' ? 'cn-theme-dark' : 'cn-theme-light');
  root.classList.add(skin === 'sketch' ? 'cn-skin-sketch' : 'cn-skin-soft');
  root.style.colorScheme = theme;
})();
