/**
 * Punkt wejścia warstwy progresywnego UX dla Mutsuba (Zero jQuery, Zero eval).
 */
import { initDevMark } from './core/devmark';
import { ensureRuntimeStyles } from './core/dom';
import { initAjaxForms } from './ui/ajaxForms';
import { getPrefs, syncFullThreadCookie } from './core/storage';
import { initMascot } from './ui/mascot';
import { initMedia } from './ui/media';
import { initPollsModule } from './ui/poll';
import { initPresence } from './ui/presence';
import { initModSidebar } from './ui/modSidebar';
import { initPosting } from './ui/posting';
import { initThemeAndSettings } from './ui/theme';
import { initThread } from './ui/thread';
import { initUX } from './ui/ux';
import { initWatcher } from './ui/watcher';
import { initNewPosts } from './ui/newPosts';

const safeRun = (name: string, fn: () => void): void => {
  try {
    fn();
  } catch (err) {
    console.error(`[Mutsuba] Błąd inicjalizacji modułu "${name}":`, err);
  }
};

const maybeLoadModScript = (): void => {
  if (!window.location.pathname.startsWith('/mod')) return;
  if (document.querySelector('script[src*="/js/mod.js"]')) return;
  const script = document.createElement('script');
  script.type = 'module';
  script.src = '/js/mod.js';
  document.head.appendChild(script);
};

const initBannerImages = (): void => {
  const imgs = document.querySelectorAll<HTMLImageElement>('.boardBannerImg');
  for (const img of imgs) {
    if (img.complete) {
      if (img.naturalWidth > 0) img.classList.add('is-loaded');
      continue;
    }
    img.addEventListener(
      'load',
      () => {
        if (img.naturalWidth > 0) img.classList.add('is-loaded');
      },
      { once: true }
    );
  }
};

// Starsze Safari na iOS przybliżają dwoma palcami mimo user-scalable=no i touch-action:
// blokujemy ich gesty (gesturestart/gesturechange istnieją tylko w WebKit).
const blockPinchZoom = (): void => {
  const stop = (e: Event): void => e.preventDefault();
  document.addEventListener('gesturestart', stop, { passive: false });
  document.addEventListener('gesturechange', stop, { passive: false });
};

const initMutsuba = (): void => {
  document.documentElement.dataset.js = '1';
  safeRun('blockPinchZoom', blockPinchZoom);

  safeRun('bannerImages', initBannerImages);
  safeRun('runtimeStyles', ensureRuntimeStyles);
  safeRun('fullThreadCookie', () => syncFullThreadCookie(getPrefs()));
  safeRun('themeAndSettings', initThemeAndSettings);
  safeRun('ux', initUX);
  safeRun('posting', initPosting);
  safeRun('ajaxForms', initAjaxForms);
  safeRun('thread', initThread);
  safeRun('newPosts', initNewPosts);
  safeRun('media', initMedia);
  safeRun('polls', initPollsModule);
  safeRun('presence', initPresence);
  safeRun('watcher', initWatcher);
  safeRun('mascot', initMascot);
  safeRun('modSidebar', () => {
    void initModSidebar();
  });
  safeRun('modLoader', maybeLoadModScript);
  safeRun('devMark', () => {
    void initDevMark();
  });
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMutsuba, { once: true });
} else {
  initMutsuba();
}
