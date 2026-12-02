import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import '@fontsource-variable/jetbrains-mono/wght.css';
import '@fontsource/dseg7-classic/400.css';
import { createRoot } from 'react-dom/client';
import App from './App';
import { FolderStartup } from './components/shell/FolderStartup';
import './styles/tokens.css';
import './styles/theme-light.css';
import './styles/dashboard.css';
// 仪表横向滚动带：只作用于 .ticker 容器，不改 .pod-grid 基线
import './styles/ticker.css';
import './styles/integration.css';
// 液体玻璃材质层最后加载：覆盖上方的扁平底 / 卡片样式
import './styles/glass.css';
import './styles/settings-glass.css';
import './styles/wallet.css';
import './styles/agent-detail.css';
import './styles/folder-window.css';
import './styles/folder-startup.css';

/** 可安全裁切涟漪的玻璃表面（避免裁掉内部控件的键盘焦点描边）。
 *  点击表盘时 closest() 回落到 .agent-pod，由卡片级涟漪承接。 */
const RIPPLE_SURFACES = '.agent-pod, .icon-button, .refresh-button, .save-button, .sw-btn, .sw-close, .sw-segment, .wallet-card, .wallet-more-card, .agent-stage__back, .wallet-card__plus';

/**
 * 点击反馈：一层短涟漪 + 回弹由 CSS :active 承担。
 * 全局委托注入 span，避免改动每个组件；减少动态偏好下完全不注入。
 */
function installGlassRipple(): void {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const surface = target.closest(RIPPLE_SURFACES);
    if (!(surface instanceof HTMLElement)) return;

    const rect = surface.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.1;
    const ripple = document.createElement('span');
    ripple.className = 'glass-ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${event.clientY - rect.top - size / 2}px`;
    surface.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  });
}

installGlassRipple();

/** 环境光 sheen 在标签页隐藏时暂停，避免后台空转。 */
function installSheenPause(): void {
  const sync = () => document.documentElement.classList.toggle('is-page-hidden', document.hidden);
  document.addEventListener('visibilitychange', sync);
  sync();
}

installSheenPause();

// /settings 也走 App：由它在主仪表台之上叠加玻璃设置浮层
const app = <App />;
createRoot(document.getElementById('root')!).render(document.documentElement.hasAttribute('data-folder-startup')
  ? <FolderStartup>{app}</FolderStartup>
  : app);
