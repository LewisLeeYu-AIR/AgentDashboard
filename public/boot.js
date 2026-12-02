(function () {
  if (window.isFolderWindow) document.documentElement.classList.add('folder-window');
  if (window.isFolderWindow && location.pathname.startsWith('/agent/')) document.documentElement.classList.add('detail-window');
  if (window.isFolderWindow && ['/overview', '/settings'].includes(location.pathname)) document.documentElement.classList.add('overview-window');
  if (window.isFolderWindow && location.pathname === '/') {
    var url = new URL(location.href);
    if (url.searchParams.has('folder-startup')) {
      url.searchParams.delete('folder-startup');
      history.replaceState(history.state, '', url);
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document.documentElement.dataset.folderStartup = 'waiting';
      }
    }
  }
  var theme = 'dark';
  try {
    var saved = localStorage.getItem('agentdash-theme');
    theme = saved === 'light' || saved === 'dark'
      ? saved
      : (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  } catch (error) {
    theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.dataset.theme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#F3F8FF' : '#090909');
})();
