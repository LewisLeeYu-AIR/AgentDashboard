const { contextBridge, ipcRenderer } = require('electron');
const returnToSource = () => ipcRenderer.send('agent-return', matchMedia('(prefers-reduced-motion: reduce)').matches);

contextBridge.exposeInMainWorld('isFolderWindow', true);
if (location.pathname === '/' && new URLSearchParams(location.search).has('folder-startup')) {
  ipcRenderer.once('folder-startup-show', () => {
    const root = document.documentElement;
    if (root.dataset.folderStartup !== 'waiting') return;
    root.dataset.folderStartup = 'shown';
    window.dispatchEvent(new Event('folder-startup-show'));
  });
}
if (location.pathname.startsWith('/agent/')) {
  contextBridge.exposeInMainWorld('returnToAgentSource', returnToSource);
  window.addEventListener('DOMContentLoaded', () => {
    const ready = () => {
      if (!document.querySelector('.agent-stage, .folder-start [role="alert"]')) return;
      observer.disconnect();
      ipcRenderer.send('agent-rendered');
    };
    const observer = new MutationObserver(ready);
    observer.observe(document.body, { childList: true, subtree: true });
    ready();
  });
}
window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement;
  const caption = document.createElement('div');
  caption.className = 'folder-caption';
  caption.setAttribute('role', 'group');
  caption.setAttribute('aria-label', '窗口控制');
  function addButton(action, label, path) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-button';
    button.title = label;
    button.setAttribute('aria-label', label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const glyph = document.createElementNS(svg.namespaceURI, 'path');
    glyph.setAttribute('d', path);
    svg.append(glyph);
    button.append(svg);
    button.onclick = (event) => {
      if (!event.isTrusted) return;
      if (action === 'close' && root.classList.contains('detail-window')) returnToSource();
      else ipcRenderer.send('folder-caption', action);
    };
    caption.append(button);
    return button;
  }
  addButton('minimize', '最小化', 'M4 10h12');
  const square = 'M5 5h10v10H5z';
  const maximize = addButton('maximize', '最大化', square);
  addButton('close', '关闭', 'M5 5l10 10M15 5L5 15');
  ipcRenderer.on('folder-maximized', (_event, maximized) => {
    root.toggleAttribute('data-folder-maximized', maximized);
    maximize.title = maximized ? '还原窗口' : '最大化';
    maximize.setAttribute('aria-label', maximize.title);
    maximize.querySelector('path').setAttribute('d', maximized ? 'M4 7h9v9H4z M7 7V4h9v9h-3' : square);
  });
  document.body.append(caption);

  const grips = document.createElement('div');
  grips.className = 'folder-resize';
  grips.setAttribute('aria-hidden', 'true');
  for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
    const grip = document.createElement('div');
    grip.dataset.edge = edge;
    grip.onpointerdown = (event) => {
      if (!event.isTrusted || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      ipcRenderer.send('folder-resize', 'start', edge);
    };
    grip.onpointermove = (event) => {
      if (grip.hasPointerCapture(event.pointerId)) ipcRenderer.send('folder-resize', 'move');
    };
    grip.onpointerup = (event) => {
      if (grip.hasPointerCapture(event.pointerId)) ipcRenderer.send('folder-resize', 'end');
    };
    grip.onlostpointercapture = () => ipcRenderer.send('folder-resize', 'cancel');
    grips.append(grip);
  }
  document.body.append(grips);
});
