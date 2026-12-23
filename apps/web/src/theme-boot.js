(function () {
  var theme = null;
  var skin = null;
  try { theme = localStorage.getItem('codenavi.theme'); } catch (e) { /* storage blocked */ }
  try { skin = localStorage.getItem('codenavi.skin'); } catch (e) { /* storage blocked */ }
  if (theme !== 'dark' && theme !== 'light') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  // Only the two public skin values are accepted; theme and skin stay independent.
  if (skin !== 'soft' && skin !== 'sketch') skin = 'soft';
  var root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.skin = skin;
  root.classList.add(theme === 'dark' ? 'cn-theme-dark' : 'cn-theme-light');
  root.classList.add(skin === 'sketch' ? 'cn-skin-sketch' : 'cn-skin-soft');
  root.style.colorScheme = theme;
})();
