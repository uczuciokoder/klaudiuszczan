/**
 * Wspólne narzędzia DOM, formatowania oraz style dynamiczne wstrzykiwane w trybie JS.
 */
import type { PageContext } from './types';

export type DomChild = Node | string | null | undefined | false;

/**
 * Bezpiecznie tworzy element HTML z atrybutami i dziećmi (bez innerHTML).
 */
export const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | undefined>,
  ...children: DomChild[]
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === false) continue;
      if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string') {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
};

/**
 * Wykrywa aktualny kontekst strony (board, numer wątku, widok katalogu/wątku).
 */
export const getPageContext = (): PageContext => {
  const boardInput = document.querySelector<HTMLInputElement>(
    '#postform input[name="board"], #delform input[name="board"]'
  );
  const restoInput = document.querySelector<HTMLInputElement>(
    '#postform input[name="resto"]'
  );
  const threads = document.querySelectorAll<HTMLElement>('.board > .thread');
  const hasPagelist = document.querySelector('.pagelist') !== null;
  const isCatalogPage =
    document.querySelector('#threads.extended-small') !== null;

  let board = boardInput?.value.trim() ?? '';
  let threadId = restoInput ? parseInt(restoInput.value, 10) || 0 : 0;

  if (threads.length === 1 && !hasPagelist && !isCatalogPage) {
    const tEl = threads[0];
    if (!board && tEl.dataset.board) {
      board = tEl.dataset.board;
    }
    if (!threadId && tEl.id.startsWith('t')) {
      threadId = parseInt(tEl.id.slice(1), 10) || 0;
    }
  }

  if (!board) {
    const m = window.location.pathname.match(/^\/([a-zA-Z0-9_]+)\//);
    if (m && m[1] !== 'mod' && m[1] !== 'styles' && m[1] !== 'js') {
      board = m[1];
    }
  }

  if (!threadId) {
    const m = window.location.pathname.match(/\/res\/(\d+)(?:-\d+)?\.html$/);
    if (m) {
      threadId = parseInt(m[1], 10) || 0;
    }
  }

  const isThreadPage =
    threads.length === 1 && !hasPagelist && !isCatalogPage && threadId > 0;
  const isBoardPage =
    !isThreadPage && !isCatalogPage && document.querySelector('.board') !== null;

  return {
    board,
    threadId,
    isThreadPage,
    isBoardPage,
    isCatalogPage,
  };
};

/**
 * Formatuje rozmiar pliku czytelnie dla człowieka.
 */
export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(bytes))} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
};

/**
 * Formatuje czas trwania wideo z milisekund (np. "1m05s" lub "42s").
 */
export const formatDurationMs = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m${String(s).padStart(2, '0')}s`;
};

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Formatuje timestamp (sekundy Unix) do formatu spójnego z SSR ("DD/MM/YYYY(Day)HH:MM:SS").
 */
let siteDateFormatter: Intl.DateTimeFormat | null | undefined;

/**
 * Formatter w strefie czasowej serwera (meta[name="site-timezone"]), tak by
 * dynamicznie wstawiane posty miały ten sam czas co SSR niezależnie od strefy
 * przeglądarki (np. Firefox z resistFingerprinting wymusza UTC).
 */
const getSiteDateFormatter = (): Intl.DateTimeFormat | null => {
  if (siteDateFormatter !== undefined) return siteDateFormatter;
  siteDateFormatter = null;
  const tz = document
    .querySelector<HTMLMetaElement>('meta[name="site-timezone"]')
    ?.content?.trim();
  if (tz) {
    try {
      siteDateFormatter = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      siteDateFormatter = null;
    }
  }
  return siteDateFormatter;
};

/**
 * Formatuje timestamp (sekundy Unix) do formatu spójnego z SSR ("DD/MM/YYYY(Day)HH:MM:SS").
 */
export const formatFullDate = (unixSec: number): string => {
  const d = new Date(unixSec * 1000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const fmt = getSiteDateFormatter();
  if (fmt) {
    const parts: Record<string, string> = {};
    for (const part of fmt.formatToParts(d)) parts[part.type] = part.value;
    return `${parts.day}/${parts.month}/${parts.year}(${parts.weekday})${parts.hour}:${parts.minute}:${parts.second}`;
  }
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}(${
    DAYS_SHORT[d.getDay()]
  })${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

export const pluralPL = (
  n: number,
  one: string,
  few: string,
  many: string
): string => {
  const abs = Math.abs(n);
  if (abs === 1) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few;
  }
  return many;
};

/**
 * Przelicza timestamp (sekundy Unix) na polski opis relatywnego czasu.
 */
export const formatRelativeTime = (unixSec: number): string => {
  const diff = Math.floor(Date.now() / 1000) - unixSec;
  if (diff < 10) return 'przed chwilą';
  if (diff < 60) return `${diff} sek. temu`;
  const min = Math.floor(diff / 60);
  if (min < 60) return `${min} min temu`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} godz. temu`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ${days === 1 ? 'dzień' : 'dni'} temu`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} mies. temu`;
  const years = Math.floor(months / 12);
  return `${years} ${years === 1 ? 'rok' : 'lat'} temu`;
};

/**
 * Wydobywa widoczny tekst z elementu, pomijając zawartość znaczników <style> i <script>.
 */
export const extractVisibleText = (root: HTMLElement | null): string => {
  if (!root) return '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (parent && parent.closest('style, script, noscript, template')) {
      continue;
    }
    const text = node.nodeValue ?? '';
    if (text) parts.push(text);
  }
  return parts.join('').trim();
};

/**
 * Waliduje bezpieczny URL do media/linku (tylko ścieżki względne lub http/https).
 */
export const isSafeUrl = (raw: string): boolean => {
  if (raw.startsWith('/') && !raw.startsWith('//')) return true;
  try {
    const parsed = new URL(raw, window.location.origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Wstrzykuje style uzupełniające dla dynamicznych widgetów JS (zgodne z base.css, bez nadpisywania layoutu SSR).
 */
export const ensureRuntimeStyles = (): void => {
  if (document.getElementById('mutsuba-runtime-css')) return;
  const style = document.createElement('style');
  style.id = 'mutsuba-runtime-css';
  style.textContent = `
.uploadProgress { display: none; margin-top: 4px; font-size: 8.5pt; align-items: center; gap: 6px; }
.uploadProgress.active { display: flex; }
.uploadProgress progress { width: 150px; height: 12px; }
.formError {
  margin: 6px 0; padding: 6px 10px; border: 1px solid #cc0000;
  background: #fdecea; color: #8a0000; font-size: 9pt; border-radius: 2px;
}
.formError a { color: #8a0000; font-weight: 700; text-decoration: underline; }
#quickReplyBox {
  position: fixed; right: 16px; bottom: 16px; z-index: 850;
  width: 390px; min-width: 320px; min-height: 255px;
  max-width: calc(100vw - 16px); max-height: calc(100vh - 16px);
  resize: both; overflow: hidden; display: flex; flex-direction: column;
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--bg-reply), var(--bg-reply));
  border: 1px solid var(--box-border);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25); border-radius: 3px;
}
#quickReplyBox input[type="text"],
#quickReplyBox input[type="password"],
#quickReplyBox input.postDelKeyInput,
#quickReplyBox textarea,
#quickReplyBox select {
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--bg-reply), var(--bg-reply));
  color: var(--text-main);
}
#quickReplyBox button:not(.qrCloseBtn),
#quickReplyBox input[type="submit"],
#quickReplyBox .mutsubaBtn {
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--form-label-bg), var(--form-label-bg));
  color: var(--form-label-text);
}
.qrHeader {
  display: flex; justify-content: space-between; align-items: center;
  padding: 4px 8px; cursor: move; font-weight: 700; font-size: 9pt;
  background: var(--box-header-bg); color: var(--box-header-text);
  user-select: none;
}
.qrCloseBtn {
  background: transparent; border: 0; color: inherit; cursor: pointer;
  font-weight: 700; font-size: 11pt; line-height: 1; padding: 0 4px;
}
.qrHeaderActions { display: inline-flex; align-items: center; gap: 2px; }
.qrKeepOpenBtn { font-size: 9pt; opacity: 0.4; filter: grayscale(1); }
.qrKeepOpenBtn:hover { opacity: 0.75; }
.qrKeepOpenBtn.active { opacity: 1; filter: none; }
.qrBody { padding: 6px 8px; display: flex; flex-direction: column; gap: 5px; flex: 1; min-height: 0; overflow: hidden; }
.qrRow { display: flex; gap: 4px; align-items: center; }
.qrRow[hidden] { display: none; }
.qrRow input[type="text"], .qrRow input[type="password"], .qrRow input.postDelKeyInput { flex: 1; min-width: 0; font-size: 9pt; padding: 2px 4px; }
.qrBody .bbcodeBar { max-width: none; width: 100%; }
.qrBody textarea { width: 100%; flex: 1 1 auto; min-height: 85px; resize: none; box-sizing: border-box; font-family: inherit; font-size: 9.5pt; padding: 4px; }
.postPreview .post {
  margin: 0; border: 0; display: block;
  background-color: transparent; background-image: none;
}
.post.newPostFlash { background-color: var(--bg-newpost); transition: background-color 1.2s ease; }
.expandedMediaWrap { display: block; margin: 4px 0; }
.expandedMediaWrap img, .expandedMediaWrap video { max-width: 100%; height: auto; display: block; cursor: pointer; }
#mutsuba-lightbox {
  position: fixed; inset: 0; z-index: 200; background: rgba(0, 0, 0, 0.88);
  display: none; flex-direction: column; align-items: center; justify-content: center;
  color: #ffffff;
}
#mutsuba-lightbox.open { display: flex; }
.lbToolbar {
  position: fixed; top: 10px; right: 14px; z-index: 205;
  display: flex; gap: 6px; align-items: center; background: rgba(20, 20, 20, 0.78);
  padding: 5px 10px; border-radius: 4px; font-size: 9pt;
}
.lbToolbar button { cursor: pointer; padding: 2px 8px; }
.lbStage {
  flex: 1; width: 100%; display: flex; align-items: center; justify-content: center;
  overflow: hidden; padding: 40px 24px;
}
.lbStage img, .lbStage video {
  max-width: 92vw; max-height: 86vh; transition: transform 0.1s ease-out;
  transform-origin: center center;
}
.lbNavBtn {
  position: fixed; top: 50%; transform: translateY(-50%); z-index: 204;
  background: rgba(20, 20, 20, 0.68); color: #ffffff; border: 1px solid rgba(255,255,255,0.25);
  font-size: 18pt; padding: 8px 12px; cursor: pointer; border-radius: 4px;
}
.lbPrev { left: 12px; }
.lbNext { right: 12px; }
#thread-watcher.watcher-unpinned { position: absolute; }
#thread-watcher .watcherPinBtn.active { text-decoration: underline; opacity: 1; }
#thread-watcher.collapsed .watcherBody { display: none; }
.watcherHeader { cursor: move; user-select: none; }
.watcherBody { max-height: 260px; overflow-y: auto; padding: 4px 6px; }
.watcherList { list-style: none; margin: 0; padding: 0; }
.watcherItem a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.watcherUnread { font-weight: 700; color: var(--link-hover); margin-left: 4px; }
.settingsTabs {
  display: flex; flex-wrap: wrap; gap: 4px;
  padding: 6px 12px 0;
  background: var(--bg-reply);
  border-bottom: 1px solid var(--border-reply);
}
/* Aktywna zakładka ma tło treści okna (--box-bg) i "przechodzi" w nią bez
   kreski; nieaktywne mają kolor nagłówka okna. */
.settingsTabBtn {
  cursor: pointer;
  padding: 5px 10px;
  font-size: 9pt;
  background: var(--box-header-bg);
  color: var(--box-header-text);
  border: 1px solid var(--border-reply);
  border-bottom: 0;
  border-radius: 3px 3px 0 0;
  margin-bottom: -1px;
  position: relative;
}
.settingsTabBtn:hover { background: var(--bg-highlight); color: var(--text-main); }
.settingsTabBtn.active,
.settingsTabBtn.active:hover {
  background: var(--box-bg);
  color: var(--text-main);
  font-weight: 700;
  border-bottom: 1px solid var(--box-bg);
}
.settingsTabPanel { display: none; flex-direction: column; gap: 8px; }
.settingsTabPanel.active { display: flex; }
.settingsTabPanel[data-tab-panel="general"].active::after { content: ''; display: block; flex: 0 0 calc(1em - 8px); }
.settingsBody label.chkRow { display: flex; align-items: center; gap: 6px; cursor: pointer; }
.settingsGrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 6px 12px; }
.settingsSection { display: flex; flex-direction: column; gap: 6px; }
.settingsSection + .settingsSection { margin-top: 6px; }
.settingsSectionTitle { margin: 0; padding-bottom: 3px; font-size: 9pt; font-weight: 700; color: var(--subject-color, inherit); border-bottom: 1px solid var(--border-reply); }
.settingsFooter { display: flex; justify-content: flex-end; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--border-reply); }
.boardsTableWrap { max-height: 320px; overflow-y: auto; border: 1px solid var(--border-reply); border-radius: 3px; }
.boardsTable { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
.boardsTable th, .boardsTable td {
  padding: 4px 6px; border-bottom: 1px solid var(--border-reply); text-align: left; vertical-align: middle;
}
.boardsTable th {
  position: sticky; top: 0; z-index: 1;
  background: var(--box-header-bg); color: var(--box-header-text); font-weight: 700;
}
.boardsTable tr:nth-child(even) td { background: rgba(0, 0, 0, 0.03); }
.boardsTable .boardOrderBtns { display: inline-flex; gap: 3px; align-items: center; }
.boardsTable .boardDragHandle {
  cursor: grab; touch-action: none; user-select: none;
  padding: 0 4px; font-size: 11pt; line-height: 1; opacity: 0.6;
}
.boardsTable .boardDragHandle:hover { opacity: 1; }
.boardsTable tr.isDragging td { background: var(--bg-highlight); }
.boardsTable tr.isDragging .boardDragHandle { cursor: grabbing; opacity: 1; }
.boardsTable .boardOrderBtns button { padding: 1px 5px; font-size: 8pt; }
.modPresetGroup { display: inline-flex; gap: 4px; margin-left: 6px; flex-wrap: wrap; vertical-align: middle; }
.modIpClickable { cursor: pointer; text-decoration: underline dotted; }
.modIpAction { margin-left: 4px; font-size: 8pt; cursor: pointer; }
.nameIdBadge.colored {
  color: #ffffff;
  border-color: rgba(0, 0, 0, 0.22);
  text-shadow: 0 0 4px rgba(0, 0, 0, 0.85);
}
.postContextMenu {
  position: fixed;
  z-index: 960;
  min-width: 155px;
  padding: 4px 0;
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--box-bg), var(--box-bg));
  color: var(--text-main);
  border: 1px solid var(--box-border);
  border-radius: 4px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
  display: flex;
  flex-direction: column;
}
.modQuickBanDialog {
  width: min(440px, calc(100vw - 24px));
  max-height: 88vh;
  overflow: auto;
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--box-bg), var(--box-bg));
  color: var(--text-main);
  border: 2px solid var(--box-border);
  border-radius: 5px;
  padding: 0;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
}
.modQuickBanDialog::backdrop { background: rgba(0, 0, 0, 0.52); }
.modQuickBanDialog .settingsBody input[type="text"],
.modQuickBanDialog .settingsBody textarea,
.modQuickBanDialog .settingsBody select {
  background-color: var(--bg-page);
  background-image: linear-gradient(var(--bg-reply), var(--bg-reply));
  color: var(--text-main);
  border: 1px solid var(--border-reply);
  padding: 4px 6px;
}
.postContextMenu button {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  color: var(--text-main);
  border: 0;
  border-radius: 0;
  padding: 5px 10px;
  font-size: 8.5pt;
  font-weight: 400;
  cursor: pointer;
}
.postContextMenu button:hover { background: var(--bg-highlight); }
/* Ekrany dotykowe: przyciski menu posta na wysokość palca (ok. 44 px), większy tekst
   i linie oddzielające, żeby łatwo trafić we właściwą pozycję. */
@media (pointer: coarse), (max-width: 720px) {
  .postContextMenu {
    min-width: min(240px, calc(100vw - 16px));
    padding: 2px 0;
    border-radius: 8px;
  }
  .postContextMenu button {
    min-height: 44px;
    padding: 10px 16px;
    font-size: 12pt;
    line-height: 1.3;
  }
  .postContextMenu button + button { border-top: 1px solid var(--box-border); }
}
.postModActions .modIpLink { font-family: monospace; font-weight: 700; }
.postModActions .modQuickBtn {
  background: transparent;
  border: 0;
  padding: 0 2px;
  color: var(--link-color);
  cursor: pointer;
  font-size: 8pt;
  font-family: inherit;
}
.postModActions .modQuickBtn:hover { color: var(--link-hover); text-decoration: underline; }
.mutsubaToast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 10050;
  max-width: min(560px, calc(100vw - 32px));
  padding: 10px 16px;
  border-radius: 6px;
  border: 1px solid var(--border-color, #888);
  background: var(--bg-post, #222);
  color: var(--text-color, inherit);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  font-size: 10pt;
  cursor: pointer;
}
.mutsubaToast.isError { border-color: #c0392b; border-left-width: 4px; }
.mutsubaToast.isOk { border-color: #2e8b57; border-left-width: 4px; }
`;
  document.head.appendChild(style);
};

// Ikony przycisków górnego paska (te same co w layout.html; tu jako zapas, gdy
// szablon nie wyrenderował danego przycisku).
const NAV_ICON_PATHS: Record<string, string> = {
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  watcher: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  mod: '<path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
};

/** Tworzy przycisk-ikonę górnego paska i dokleja go do .navUtility. */
export const ensureNavIconLink = (
  id: string,
  href: string,
  title: string,
  label: string,
  icon: keyof typeof NAV_ICON_PATHS,
  withCount = false
): HTMLAnchorElement => {
  const existing = document.getElementById(id) as HTMLAnchorElement | null;
  if (existing) return existing;
  const a = el('a', { href, id, class: 'navIconBtn', title, 'aria-label': label });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'navIcon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = NAV_ICON_PATHS[icon] ?? '';
  a.appendChild(svg);
  a.appendChild(el('span', { class: 'navIconLabel' }, label));
  if (withCount) a.appendChild(el('span', { class: 'navIconCount', hidden: true }));
  const menu = document.getElementById('menu');
  const host = menu?.querySelector('.navUtility') ?? menu;
  host?.appendChild(a);
  return a;
};

/**
 * Nagłówek automatycznych zapytań w tle (odświeżanie, notify.json, ankiety). Serwer nie liczy
 * ich jako obecności online — porzucona karta nie wisi w liczniku bez końca.
 */
export const BG_REQUEST_HEADER = 'X-Mutsuba-Bg';
export const bgHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  ...extra,
  [BG_REQUEST_HEADER]: '1',
});
