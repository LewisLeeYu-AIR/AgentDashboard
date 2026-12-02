import { useLayoutEffect, useState, type ReactNode } from 'react';
import brandMark from '../../assets/brand-mark.png';

export function FolderStartup({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(true);

  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer = window.setTimeout(finish, 2500);

    function finish() {
      root.removeAttribute('data-folder-startup');
      setActive(false);
    }

    function start() {
      if (motion.matches) {
        finish();
      } else if (root.dataset.folderStartup === 'shown') {
        root.dataset.folderStartup = 'playing';
        // Recover if animationend is lost while the window is hidden.
        window.clearTimeout(timer);
        timer = window.setTimeout(finish, 2100);
      }
    }

    function onAnimationEnd(event: AnimationEvent) {
      if (event.animationName === 'folder-startup-open') finish();
    }

    window.addEventListener('folder-startup-show', start);
    motion.addEventListener('change', start);
    root.addEventListener('animationend', onAnimationEnd);
    start();

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('folder-startup-show', start);
      motion.removeEventListener('change', start);
      root.removeEventListener('animationend', onAnimationEnd);
    };
  }, [active]);

  return (
    <>
      <div className="folder-startup-content" inert={active}>{children}</div>
      {active && (
        <div className="wallet-brand-icon folder-startup-logo" aria-hidden="true">
          {(['inner', 'middle', 'outer'] as const).map(arc => (
            <img key={arc} className={`folder-startup-arc folder-startup-arc--${arc}`} src={brandMark} alt="" />
          ))}
        </div>
      )}
    </>
  );
}
