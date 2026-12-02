import { useEffect, useState } from 'react';
import { applyTheme, currentTheme, saveTheme, storedTheme, type Theme } from '../../lib/theme';

export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => currentTheme());

  useEffect(() => {
    // 没有手动选择时继续跟随系统；一旦切换过就以 localStorage 为准
    if (storedTheme() !== null) return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => {
      if (storedTheme() !== null) return;
      const next: Theme = media.matches ? 'light' : 'dark';
      applyTheme(next);
      setTheme(next);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const next: Theme = theme === 'dark' ? 'light' : 'dark';
  const label = next === 'light' ? '切换到浅色模式' : '切换到深色模式';

  const toggle = () => {
    saveTheme(next);
    applyTheme(next);
    setTheme(next);
  };

  return (
    <button
      className="icon-button theme-toggle"
      type="button"
      role="switch"
      aria-checked={theme === 'light'}
      data-theme-mode={theme}
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      <ThemeIcon kind={theme === 'light' ? 'sun' : 'moon'} />
    </button>
  );
}

function ThemeIcon({ kind }: { kind: 'sun' | 'moon' }) {
  // 按实际渲染的视觉重心对齐到 viewBox 中心：月牙本身偏左下，太阳几乎已居中。
  const center = kind === 'moon' ? 'translate(2.87 -2.68)' : 'translate(0.1 0.1)';
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <g transform={center}>
        {kind === 'sun' ? (
          <>
            <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />
            <path
              d="M12 2.4v2.4M12 19.2v2.4M2.4 12h2.4M19.2 12h2.4M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </>
        ) : (
          <path d="M20.1 14.9A8.4 8.4 0 1 1 9.1 3.9a6.6 6.6 0 0 0 11 11Z" fill="currentColor" stroke="none" />
        )}
      </g>
    </svg>
  );
}
