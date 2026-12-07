(function () {
  var theme = null;
  try { theme = localStorage.getItem('codenavi.theme'); } catch (e) { /* storage blocked */ }
  if (theme !== 'dark' && theme !== 'light') {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  var root = document.documentElement;
  root.dataset.theme = theme;
  root.classList.add(theme === 'dark' ? 'cn-theme-dark' : 'cn-theme-light');
  root.style.colorScheme = theme;
})();
