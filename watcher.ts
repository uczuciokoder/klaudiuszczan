/**
 * Obserwowanie wątków: przycisk [Obserwuj], panel #thread-watcher i odpytywanie /notify.json (ETag).
 */
import { bgHeaders, el, ensureNavIconLink, extractVisibleText, getPageContext } from '../core/dom';
import { reactMascot } from '../core/mascotReact';
import {
  getPrefs,
  isOwnPost,
  makeEntryKey,
  updatePrefs,
  type WatchedThread,
} from '../core/storage';
import { EVENTS, type NotifyMapJSON, type ThreadJSON } from '../core/types';

let notifyETag = '';
let lastBoardMaxIds: NotifyMapJSON = {};
const threadETags = new Map<string, string>();
const unreadCounts = new Map<string, number>();
const firstUnreadPostIds = new Map<string, number>();
/** Liczba postów wątku (z OP) z ostatniego sprawdzenia — do wyboru skróconego widoku. */
const threadTotals = new Map<string, number>();
/** Liczba nowych postów, które cytują Twój post (wysłany z tej przeglądarki). */
const youCounts = new Map<string, number>();

/** Czy treść posta cytuje własny post: >>123 (ten board) albo >>>/board/123. */
const quotesOwnPost = (com: string, board: string): boolean => {
  for (const m of com.matchAll(/>>>\/([^/\s]+)\/(\d+)/g)) {
    if (isOwnPost(m[1], parseInt(m[2], 10))) return true;
  }
  for (const m of com.matchAll(/(?:^|[^>])>>(\d+)/g)) {
    if (isOwnPost(board, parseInt(m[1], 10))) return true;
  }
  return false;
};

// Duży wątek z obserwatora otwieramy w skróconym widoku (-50/-100/-200: OP + ostatnie N
// odpowiedzi), najmniejszym, który obejmuje wszystkie nowe posty i kilka wcześniejszych dla
// kontekstu. Starsze posty i tak można doczytać przyciskiem w wątku.
const SHORT_VIEWS = [50, 100, 200];
const SHORT_VIEW_MIN_TOTAL = 60;
const UNREAD_CONTEXT_POSTS = 5;

const watchedThreadHref = (board: string, id: number, unread: number, firstUnreadId: number, total: number): string => {
  const base = `/${encodeURIComponent(board)}/res/${id}`;
  const anchor = unread > 0 && firstUnreadId > 0 ? `#p${firstUnreadId}` : '';
  if (total < SHORT_VIEW_MIN_TOTAL) return `${base}.html${anchor}`;
  const need = unread > 0 ? unread + UNREAD_CONTEXT_POSTS : 0;
  const n = SHORT_VIEWS.find((v) => v >= need);
  if (n) return `${base}-${n}.html${anchor}`;
  // Ponad 200 nowych: widok od pierwszego nieprzeczytanego posta.
  return `${base}.html?from=${firstUnreadId}${anchor}`;
};

let watcherPanel: HTMLElement | null = null;
let watcherList: HTMLUListElement | null = null;
let watcherNavBadge: HTMLAnchorElement | null = null;
let watcherTitleEl: HTMLElement | null = null;
let watcherCollapseBtn: HTMLButtonElement | null = null;

const isMobileWatcherViewport = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(max-width: 720px)').matches;

const syncWatcherCollapseIcon = (): void => {
  if (!watcherCollapseBtn) return;
  const collapsed = watcherPanel?.classList.contains('collapsed') ?? false;
  if (isMobileWatcherViewport()) {
    watcherCollapseBtn.textContent = collapsed ? '▲' : '▼';
    watcherCollapseBtn.title = collapsed ? 'Rozwiń szufladę' : 'Zwiń szufladę';
  } else {
    watcherCollapseBtn.textContent = collapsed ? '+' : '−';
    watcherCollapseBtn.title = 'Zwiń / Rozwiń';
  }
};

const isCorruptedWatchedTitle = (title: string): boolean =>
  /@keyframes|\{[^}]*\}|background\s*:/i.test(title);

const getThreadTitleFromDOM = (threadEl: HTMLElement, tid: number): string => {
  const subj = threadEl
    .querySelector('.opContainer .subject')
    ?.textContent?.trim();
  if (subj) return subj;
  const msgEl = threadEl.querySelector<HTMLElement>('.opContainer .postMessage');
  const msg = extractVisibleText(msgEl).replace(/\s+/g, ' ').trim();
  if (msg) return msg.slice(0, 48);
  return `Wątek #${tid}`;
};

const getCurrentDomPostCount = (threadEl: HTMLElement): number => {
  const domCount = threadEl.querySelectorAll('.postContainer').length;
  const summaryText = threadEl.querySelector('.summary')?.textContent ?? '';
  const m = summaryText.match(/Pominięto\s+(\d+)/i);
  const omitted = m ? parseInt(m[1], 10) || 0 : 0;
  return domCount + omitted;
};

const getMaxDomPostId = (threadEl: HTMLElement): number => {
  let maxId = 0;
  for (const post of threadEl.querySelectorAll<HTMLElement>('.post[id^="p"]')) {
    const id = parseInt(post.id.slice(1), 10) || 0;
    if (id > maxId) maxId = id;
  }
  return maxId;
};

const getDefaultWatcherTop = (): number => {
  const menuWrap = document.getElementById('menu-wrapper');
  if (!menuWrap) return 76;
  const rect = menuWrap.getBoundingClientRect();
  return Math.max(48, Math.round(rect.bottom + 8));
};

// Najniższa dozwolona krawędź górna — pod przypiętym (sticky/fixed) górnym menu,
// żeby nie dało się schować nagłówka watchera pod navbarem.
const getMinWatcherTop = (): number => {
  const menuWrap = document.getElementById('menu-wrapper');
  if (!menuWrap || document.documentElement.classList.contains('menu-tiles-open')) {
    return 8;
  }
  const cs = window.getComputedStyle(menuWrap);
  if (cs.display === 'none' || (cs.position !== 'sticky' && cs.position !== 'fixed')) {
    return 8;
  }
  const stuckTop = parseFloat(cs.top) || 0;
  return Math.max(8, Math.round(stuckTop + menuWrap.offsetHeight + 4));
};

const clampFixedPos = (
  left: number,
  top: number,
  box?: HTMLElement | null
): { left: number; top: number } => {
  const w = box?.offsetWidth || 260;
  const minT = getMinWatcherTop();
  const h = Math.min(box?.offsetHeight || 120, window.innerHeight - 16);
  const maxL = Math.max(8, window.innerWidth - w - 16);
  const maxT = Math.max(minT, window.innerHeight - h - 8);
  return {
    left: Math.max(8, Math.min(maxL, Math.round(left))),
    top: Math.max(minT, Math.min(maxT, Math.round(top))),
  };
};

const applyWatcherPosition = (box: HTMLElement): void => {
  if (isMobileWatcherViewport()) {
    box.classList.remove('watcher-unpinned');
    box.style.left = '';
    box.style.top = '';
    box.style.right = '';
    return;
  }
  const prefs = getPrefs();
  const fixed = prefs.watcherFixed !== false;
  box.classList.toggle('watcher-unpinned', !fixed);
  if (prefs.watcherPos) {
    box.style.right = 'auto';
    if (fixed) {
      const clamped = clampFixedPos(prefs.watcherPos.left, prefs.watcherPos.top, box);
      box.style.left = `${clamped.left}px`;
      box.style.top = `${clamped.top}px`;
    } else {
      box.style.left = `${Math.max(8, Math.round(prefs.watcherPos.left))}px`;
      box.style.top = `${Math.max(getMinWatcherTop(), Math.round(prefs.watcherPos.top))}px`;
    }
  } else {
    box.style.left = '';
    box.style.right = '';
    box.style.top = `${getDefaultWatcherTop()}px`;
  }
};

/* Rozmiar okienka na desktopie: przeglądarka daje uchwyt (CSS resize), a my zapamiętujemy
   ustawioną szerokość i wysokość. Zapisujemy tylko po przeciągnięciu uchwytu (inline style
   ustawia wtedy przeglądarka), a nie przy zmianie wysokości od samej listy wątków. */
const WATCHER_SIZE_KEY = 'mutsuba_watcher_size';

const initWatcherResize = (box: HTMLElement): void => {
  if (isMobileWatcherViewport()) return;
  try {
    const saved = JSON.parse(localStorage.getItem(WATCHER_SIZE_KEY) ?? 'null') as { w?: number; h?: number } | null;
    if (saved && Number.isFinite(saved.w) && Number.isFinite(saved.h)) {
      box.style.width = `${Math.round(saved.w!)}px`;
      box.style.height = `${Math.round(saved.h!)}px`;
      box.classList.add('watcher-sized');
    }
  } catch {
    /* brak localStorage */
  }
  let lastSaved = `${box.style.width}|${box.style.height}`;
  let saveTimer = 0;
  const saveIfUserResized = (): void => {
    if (isMobileWatcherViewport() || box.classList.contains('collapsed')) return;
    const now = `${box.style.width}|${box.style.height}`;
    if (!box.style.width || now === lastSaved) return;
    lastSaved = now;
    box.classList.add('watcher-sized');
    try {
      localStorage.setItem(WATCHER_SIZE_KEY, JSON.stringify({ w: box.offsetWidth, h: box.offsetHeight }));
    } catch {
      /* brak localStorage */
    }
  };
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(saveIfUserResized, 300);
    }).observe(box);
  }
  window.addEventListener('pointerup', saveIfUserResized);
  // Podwójne kliknięcie nagłówka przywraca domyślny rozmiar.
  box.querySelector('.watcherHeader')?.addEventListener('dblclick', (e) => {
    if (e.target instanceof Element && e.target.closest('button')) return;
    box.style.width = '';
    box.style.height = '';
    lastSaved = '|';
    box.classList.remove('watcher-sized');
    try {
      localStorage.removeItem(WATCHER_SIZE_KEY);
    } catch {
      /* brak localStorage */
    }
  });
};

const makeDraggable = (box: HTMLElement, handle: HTMLElement): void => {
  let dragging = false;
  let moved = false;
  let isUnpinned = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let curLeft = 0;
  let curTop = 0;

  handle.addEventListener('mousedown', (e) => {
    if (isMobileWatcherViewport()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('button')) return;
    dragging = true;
    moved = false;
    isUnpinned = box.classList.contains('watcher-unpinned');
    const rect = box.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origLeft = isUnpinned ? rect.left + window.scrollX : rect.left;
    origTop = isUnpinned ? rect.top + window.scrollY : rect.top;
    curLeft = Math.round(origLeft);
    curTop = Math.round(origTop);
    box.style.right = 'auto';
    box.style.left = `${curLeft}px`;
    box.style.top = `${curTop}px`;
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    moved = true;
    if (isUnpinned) {
      const maxX = Math.max(8, document.documentElement.scrollWidth - 100);
      curLeft = Math.max(8, Math.min(maxX, Math.round(origLeft + (e.clientX - startX))));
      curTop = Math.max(getMinWatcherTop(), Math.round(origTop + (e.clientY - startY)));
    } else {
      const clamped = clampFixedPos(
        origLeft + (e.clientX - startX),
        origTop + (e.clientY - startY),
        box
      );
      curLeft = clamped.left;
      curTop = clamped.top;
    }
    box.style.left = `${curLeft}px`;
    box.style.top = `${curTop}px`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    if (moved) {
      updatePrefs({ watcherPos: { left: curLeft, top: curTop } });
    }
  });
};

const updateNavBadge = (): void => {
  const watched = Object.values(getPrefs().watchedThreads);
  let totalUnread = 0;
  for (const w of watched) {
    totalUnread += unreadCounts.get(makeEntryKey(w.board, w.id)) ?? 0;
  }
  const label =
    totalUnread > 0
      ? `Obserwowane (${watched.length} / +${totalUnread})`
      : `Obserwowane (${watched.length})`;
  if (watcherNavBadge) {
    // Ikona + licznik: "2" albo "2 / +5" przy nieprzeczytanych; pełny opis w tooltipie.
    const countEl = watcherNavBadge.querySelector<HTMLElement>('.navIconCount');
    if (countEl) {
      countEl.textContent =
        totalUnread > 0 ? `${watched.length} / +${totalUnread}` : String(watched.length);
      countEl.hidden = watched.length === 0;
      countEl.classList.toggle('hasUnread', totalUnread > 0);
    }
    watcherNavBadge.title =
      totalUnread > 0
        ? `Obserwowane wątki: ${watched.length}, nowe posty: ${totalUnread} (pokaż / ukryj)`
        : `Obserwowane wątki: ${watched.length} (pokaż / ukryj)`;
  }
  if (watcherTitleEl) {
    watcherTitleEl.textContent = label;
  }
};

const renderWatcherList = (): void => {
  if (!watcherList) return;
  watcherList.replaceChildren();

  const watched = Object.entries(getPrefs().watchedThreads);
  if (watched.length === 0) {
    watcherList.appendChild(
      el('li', { class: 'mutedText' }, 'Brak obserwowanych wątków.')
    );
    updateNavBadge();
    return;
  }

  // Na górze wątki z odpowiedziami do Ciebie (więcej = wyżej), potem z nowymi postami,
  // na końcu reszta; w każdej grupie kolejność dodania.
  const rank = (key: string): number => {
    const you = youCounts.get(key) ?? 0;
    if (you > 0) return 2;
    return (unreadCounts.get(key) ?? 0) > 0 ? 1 : 0;
  };
  const ordered = watched
    .map((entry, idx) => ({ entry, idx }))
    .sort((a, b) =>
      rank(b.entry[0]) - rank(a.entry[0]) ||
      (youCounts.get(b.entry[0]) ?? 0) - (youCounts.get(a.entry[0]) ?? 0) ||
      a.idx - b.idx
    )
    .map((x) => x.entry);

  for (const [key, item] of ordered) {
    const unread = unreadCounts.get(key) ?? 0;
    const you = youCounts.get(key) ?? 0;
    const firstUnreadId = firstUnreadPostIds.get(key) ?? 0;
    const href = watchedThreadHref(item.board, item.id, unread, firstUnreadId, threadTotals.get(key) ?? 0);
    const link = el(
      'a',
      { href, title: `/${item.board}/ #${item.id}: ${item.title}` },
      `/${item.board}/ ${item.title || `#${item.id}`}`
    );
    link.addEventListener('click', () => {
      if (isMobileWatcherViewport() && watcherPanel) {
        watcherPanel.classList.add('collapsed');
        syncWatcherCollapseIcon();
      }
    });
    const unreadSpan =
      unread > 0
        ? el('span', { class: 'watcherUnread' }, `(+${unread})`)
        : null;
    const youSpan =
      you > 0
        ? el(
            'span',
            { class: 'watcherYou', title: `Odpowiedzi do Ciebie: ${you}` },
            `↩${you}`
          )
        : null;
    const removeBtn = el(
      'button',
      {
        type: 'button',
        class: 'inlineActionBtn',
        title: 'Usuń z obserwowanych',
      },
      '×'
    );
    removeBtn.addEventListener('click', () => {
      const prefs = getPrefs();
      delete prefs.watchedThreads[key];
      updatePrefs({ watchedThreads: prefs.watchedThreads });
      unreadCounts.delete(key);
      youCounts.delete(key);
      syncWatchButtons();
      renderWatcherList();
    });

    watcherList.appendChild(
      el('li', { class: you > 0 ? 'watcherItem hasYou' : 'watcherItem' }, link, youSpan, unreadSpan, removeBtn)
    );
  }

  updateNavBadge();
};

const ensureWatcherPanel = (): HTMLElement => {
  if (watcherPanel) return watcherPanel;

  const isFixedInitial = getPrefs().watcherFixed !== false;
  const pinBtn = el(
    'button',
    {
      type: 'button',
      class: isFixedInitial ? 'qrCloseBtn watcherPinBtn active' : 'qrCloseBtn watcherPinBtn',
      title: isFixedInitial
        ? 'Przypięty do ekranu (kliknij, aby przypiąć na stałe do strony)'
        : 'Przypięty do strony (kliknij, aby przypiąć do ekranu)',
    },
    '📌'
  );
  const refreshBtn = el(
    'button',
    { type: 'button', class: 'qrCloseBtn', title: 'Sprawdź aktualizacje' },
    '↻'
  );
  const collapseBtn = el(
    'button',
    { type: 'button', class: 'qrCloseBtn', title: 'Zwiń / Rozwiń' },
    '−'
  );
  watcherCollapseBtn = collapseBtn;
  const hideBtn = el(
    'button',
    { type: 'button', class: 'qrCloseBtn watcherHideBtn', title: 'Ukryj obserwowane' },
    '✕'
  );
  watcherTitleEl = el('span', { class: 'watcherTitle' }, 'Obserwowane');
  const header = el(
    'div',
    { class: 'watcherHeader' },
    watcherTitleEl,
    el('span', { class: 'watcherActions' }, pinBtn, refreshBtn, collapseBtn, hideBtn)
  );

  watcherList = el('ul', { class: 'watcherList' });
  const body = el('div', { class: 'watcherBody' }, watcherList);

  watcherPanel = el('aside', { id: 'thread-watcher' }, header, body);
  if (isMobileWatcherViewport()) {
    watcherPanel.classList.add('collapsed');
  }
  syncWatcherCollapseIcon();
  makeDraggable(watcherPanel, header);
  initWatcherResize(watcherPanel);

  header.addEventListener('click', (e) => {
    if (!isMobileWatcherViewport() || !watcherPanel) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('button')) return;
    watcherPanel.classList.toggle('collapsed');
    syncWatcherCollapseIcon();
  });

  hideBtn.addEventListener('click', () => {
    updatePrefs({ watcherPanelHidden: true });
    syncWatcherVisibility();
  });

  pinBtn.addEventListener('click', () => {
    if (!watcherPanel) return;
    const currentlyFixed = !watcherPanel.classList.contains('watcher-unpinned');
    const nextFixed = !currentlyFixed;
    const rect = watcherPanel.getBoundingClientRect();

    let nextLeft: number;
    let nextTop: number;
    if (nextFixed) {
      const clamped = clampFixedPos(rect.left, rect.top, watcherPanel);
      nextLeft = clamped.left;
      nextTop = clamped.top;
    } else {
      nextLeft = Math.max(8, Math.round(rect.left + window.scrollX));
      nextTop = Math.max(8, Math.round(rect.top + window.scrollY));
    }

    watcherPanel.classList.toggle('watcher-unpinned', !nextFixed);
    watcherPanel.style.right = 'auto';
    watcherPanel.style.left = `${nextLeft}px`;
    watcherPanel.style.top = `${nextTop}px`;
    pinBtn.classList.toggle('active', nextFixed);
    pinBtn.title = nextFixed
      ? 'Przypięty do ekranu (kliknij, aby przypiąć na stałe do strony)'
      : 'Przypięty do strony (kliknij, aby przypiąć do ekranu)';
    updatePrefs({
      watcherFixed: nextFixed,
      watcherPos: { left: nextLeft, top: nextTop },
    });
  });

  collapseBtn.addEventListener('click', () => {
    watcherPanel?.classList.toggle('collapsed');
    syncWatcherCollapseIcon();
  });
  refreshBtn.addEventListener('click', () => {
    void pollWatchedThreads(true);
  });

  document.body.appendChild(watcherPanel);
  applyWatcherPosition(watcherPanel);
  renderWatcherList();
  return watcherPanel;
};

const syncWatchButtons = (): void => {
  const watched = getPrefs().watchedThreads;
  const buttons = document.querySelectorAll<HTMLButtonElement>('.watchThreadBtn');
  for (const btn of buttons) {
    const key = btn.dataset.watchKey ?? '';
    const isWatched = Boolean(watched[key]);
    btn.classList.toggle('is-watched', isWatched);
    if (!btn.querySelector('.watchLabelOff')) {
      btn.textContent = isWatched ? '[Nie obserwuj]' : '[Obserwuj]';
    }
  }
};

const toggleWatchThread = (
  board: string,
  id: number,
  title: string,
  knownCount: number,
  lastReadPostId: number
): void => {
  const key = makeEntryKey(board, id);
  const prefs = getPrefs();
  if (prefs.watchedThreads[key]) {
    delete prefs.watchedThreads[key];
    unreadCounts.delete(key);
    youCounts.delete(key);
    firstUnreadPostIds.delete(key);
  } else {
    const entry: WatchedThread = {
      board,
      id,
      title: title || `Wątek #${id}`,
      lastKnownCount: Math.max(1, knownCount),
      lastReadPostId: lastReadPostId > 0 ? lastReadPostId : id,
    };
    prefs.watchedThreads[key] = entry;
    unreadCounts.set(key, 0);
    youCounts.delete(key);
    firstUnreadPostIds.delete(key);
  }
  updatePrefs({
    watchedThreads: prefs.watchedThreads,
    watcherPanelHidden: false,
  });
  syncWatchButtons();
  ensureWatcherPanel();
  syncWatcherVisibility();
  renderWatcherList();
};

/**
 * Opcje „Automatycznie obserwuj wątki, które zakładam / w których piszę”: po wysłaniu własnego
 * posta dodaje wątek do obserwowanych (już obserwowanego nie rusza — nie przestajemy obserwować).
 */
const autoWatchOwnPost = (ev: Event): void => {
  const prefs = getPrefs();
  if (!prefs.enableWatcher) return;
  const d = (ev as CustomEvent<{ board: string; threadId: number; postId: number; subject: string }>).detail;
  if (!d?.board || !(d.threadId > 0)) return;
  // Numer wątku równy numerowi posta = właśnie założony wątek.
  const newThread = d.threadId === d.postId;
  if (newThread ? !prefs.autoWatchOwnThreads : !prefs.autoWatchReplies) return;
  const key = makeEntryKey(d.board, d.threadId);
  if (prefs.watchedThreads[key]) return;
  const opSubject =
    document.querySelector<HTMLElement>(`#t${d.threadId} .opContainer .subject`)?.textContent?.trim() ?? '';
  const knownCount = document.querySelectorAll(`#t${d.threadId} .postContainer`).length;
  toggleWatchThread(d.board, d.threadId, opSubject || d.subject, Math.max(1, knownCount), d.postId);
};

const attachWatchButtons = (): void => {
  const threads = document.querySelectorAll<HTMLElement>('.board > .thread');
  const prefs = getPrefs();
  let healedTitles = false;

  for (const threadEl of threads) {
    const board = threadEl.dataset.board ?? '';
    const id = threadEl.id.startsWith('t')
      ? parseInt(threadEl.id.slice(1), 10) || 0
      : 0;
    if (!board || id <= 0) continue;

    const key = makeEntryKey(board, id);
    const existingEntry = prefs.watchedThreads[key];
    if (existingEntry && isCorruptedWatchedTitle(existingEntry.title)) {
      existingEntry.title = getThreadTitleFromDOM(threadEl, id);
      healedTitles = true;
    }

    const opInfo = threadEl.querySelector<HTMLElement>('.opContainer .postInfo');
    if (!opInfo) continue;

    let btn = opInfo.querySelector<HTMLButtonElement>('.watchThreadBtn');
    if (!btn) {
      btn = el(
        'button',
        {
          type: 'button',
          class: 'inlineActionBtn watchThreadBtn',
          'data-watch-key': key,
          title: 'Obserwuj ten wątek',
        },
        el('span', { class: 'watchLabelOff' }, '[Obserwuj]'),
        el('span', { class: 'watchLabelOn' }, '[Nie obserwuj]')
      );
      opInfo.appendChild(document.createTextNode(' '));
      opInfo.appendChild(btn);
    }

    if (btn.dataset.watchBound !== '1') {
      btn.dataset.watchBound = '1';
      btn.addEventListener('click', () => {
        const title = getThreadTitleFromDOM(threadEl, id);
        const count = getCurrentDomPostCount(threadEl);
        const maxId = getMaxDomPostId(threadEl);
        toggleWatchThread(board, id, title, count, maxId);
        // Tylko po kliknięciu (automatyczne obserwowanie po poście ma już swoją reakcję).
        if (getPrefs().watchedThreads[makeEntryKey(board, id)]) reactMascot('watch');
      });
    }
  }

  if (healedTitles) {
    updatePrefs({ watchedThreads: prefs.watchedThreads });
  }
  syncWatchButtons();
  document.getElementById('mutsuba-early-watch')?.remove();
};

const syncCurrentThreadCount = (): void => {
  const ctx = getPageContext();
  if (!ctx.isThreadPage) return;
  const threadEl = document.querySelector<HTMLElement>('.board > .thread');
  if (!threadEl) return;

  const key = makeEntryKey(ctx.board, ctx.threadId);
  const prefs = getPrefs();
  const entry = prefs.watchedThreads[key];
  if (!entry) return;

  let changed = false;
  if (isCorruptedWatchedTitle(entry.title)) {
    entry.title = getThreadTitleFromDOM(threadEl, ctx.threadId);
    changed = true;
  }
  const count = getCurrentDomPostCount(threadEl);
  if (count > entry.lastKnownCount) {
    entry.lastKnownCount = count;
    changed = true;
  }
  const maxPostId = getMaxDomPostId(threadEl);
  if (maxPostId > (entry.lastReadPostId ?? 0)) {
    entry.lastReadPostId = maxPostId;
    changed = true;
  }
  if (changed) {
    updatePrefs({ watchedThreads: prefs.watchedThreads });
  }
  unreadCounts.set(key, 0);
  youCounts.delete(key);
  firstUnreadPostIds.delete(key);
  renderWatcherList();
};

// Wątek usunięty (lub wypchnięty / przeniesiony) — serwer zwraca 404, więc znika z obserwowanych.
const dropGoneWatchedThread = (key: string): void => {
  const prefs = getPrefs();
  if (!prefs.watchedThreads[key]) return;
  delete prefs.watchedThreads[key];
  updatePrefs({ watchedThreads: prefs.watchedThreads });
  unreadCounts.delete(key);
  youCounts.delete(key);
  firstUnreadPostIds.delete(key);
  threadETags.delete(key);
  syncWatchButtons();
};

const checkSingleWatchedThread = async (
  key: string,
  entry: WatchedThread
): Promise<void> => {
  const headers: Record<string, string> = bgHeaders();
  const cachedETag = threadETags.get(key);
  if (cachedETag) headers['If-None-Match'] = cachedETag;

  try {
    const res = await fetch(
      `/${encodeURIComponent(entry.board)}/res/${entry.id}.json`,
      { headers, credentials: 'same-origin' }
    );
    if (res.status === 304) return;
    if (res.status === 404 || res.status === 410) {
      dropGoneWatchedThread(key);
      return;
    }
    if (!res.ok) return;

    const nextETag = res.headers.get('ETag');
    if (nextETag) threadETags.set(key, nextETag);

    const data = (await res.json()) as ThreadJSON;
    const posts = data.posts ?? [];
    const total = posts.length;
    let unread = 0;
    let firstUnreadId = 0;
    let unreadPosts: typeof posts = [];
    if (entry.lastReadPostId && entry.lastReadPostId > 0) {
      unreadPosts = posts.filter((p) => p.no > entry.lastReadPostId!);
      unread = unreadPosts.length;
      firstUnreadId = unreadPosts[0]?.no ?? 0;
    } else {
      unread = Math.max(0, total - entry.lastKnownCount);
      if (unread > 0) {
        const idx = Math.min(entry.lastKnownCount, Math.max(0, total - 1));
        firstUnreadId = posts[idx]?.no ?? 0;
        unreadPosts = posts.slice(idx);
      }
    }
    const board = entry.board;
    youCounts.set(
      key,
      unreadPosts.filter((p) => !isOwnPost(board, p.no) && quotesOwnPost(p.com ?? '', board)).length
    );
    unreadCounts.set(key, unread);
    threadTotals.set(key, total);
    if (firstUnreadId > 0) {
      firstUnreadPostIds.set(key, firstUnreadId);
    } else {
      firstUnreadPostIds.delete(key);
    }
  } catch {
    // Ignorujemy pojedynczy błąd sieci.
  }
};

const pollWatchedThreads = async (forceCheck = false): Promise<void> => {
  const watchedEntries = Object.entries(getPrefs().watchedThreads);
  if (watchedEntries.length === 0) return;

  try {
    const headers: Record<string, string> = bgHeaders();
    if (!forceCheck && notifyETag) {
      headers['If-None-Match'] = notifyETag;
    }
    const res = await fetch('/notify.json', { headers, credentials: 'same-origin' });
    if (res.status === 304 && !forceCheck) return;

    let changedBoards: Set<string> | null = null;
    if (res.ok) {
      const nextETag = res.headers.get('ETag');
      if (nextETag) notifyETag = nextETag;
      const notifyMap = (await res.json()) as NotifyMapJSON;
      changedBoards = new Set<string>();
      for (const [b, maxId] of Object.entries(notifyMap)) {
        if (forceCheck || lastBoardMaxIds[b] !== maxId) {
          changedBoards.add(b);
        }
      }
      lastBoardMaxIds = notifyMap;
    }

    const ctx = getPageContext();
    await Promise.all(
      watchedEntries.map(async ([key, entry]) => {
        if (ctx.isThreadPage && ctx.board === entry.board && ctx.threadId === entry.id) {
          return;
        }
        if (changedBoards && !changedBoards.has(entry.board) && !forceCheck) {
          return;
        }
        await checkSingleWatchedThread(key, entry);
      })
    );
    renderWatcherList();
  } catch {
    // Cicha obsługa błędu połączenia.
  }
};

const injectWatcherMenuTrigger = (): void => {
  const menu = document.getElementById('menu');
  if (!menu) return;

  const btn = ensureNavIconLink(
    'mutsuba-watcher-btn',
    '#watcher',
    'Obserwowane wątki (pokaż / ukryj)',
    'Obserwowane',
    'watcher',
    true
  );

  watcherNavBadge = btn;
  if (btn.dataset.watcherBound === '1') return;
  btn.dataset.watcherBound = '1';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const panel = ensureWatcherPanel();
    const currentlyHidden =
      panel.style.display === 'none' ||
      document.documentElement.classList.contains('watcher-panel-hidden');
    const nextHidden = !currentlyHidden;
    updatePrefs({ watcherPanelHidden: nextHidden });
    if (!nextHidden && isMobileWatcherViewport()) {
      panel.classList.remove('collapsed');
    }
    syncWatcherCollapseIcon();
    syncWatcherVisibility();
  });
};

const syncWatcherVisibility = (): void => {
  const prefs = getPrefs();
  const enabled = prefs.enableWatcher;
  const panelHidden = prefs.watcherPanelHidden;
  document.documentElement.classList.toggle('watcher-hidden', !enabled);
  document.documentElement.classList.toggle('watcher-panel-hidden', panelHidden);
  document.documentElement.classList.toggle(
    'watcher-has-panel',
    Boolean(watcherPanel && enabled && !panelHidden)
  );
  if (watcherPanel) {
    watcherPanel.style.display = enabled && !panelHidden ? '' : 'none';
  }
  if (watcherNavBadge) {
    const wrap = watcherNavBadge.closest<HTMLElement>('.watcherNavWrap');
    if (wrap) {
      wrap.style.display = enabled ? '' : 'none';
    } else {
      watcherNavBadge.style.display = enabled ? '' : 'none';
    }
  }
  const buttons = document.querySelectorAll<HTMLButtonElement>('.watchThreadBtn');
  for (const btn of buttons) {
    btn.style.display = enabled ? '' : 'none';
  }
};

/**
 * Inicjalizuje przycisk [Obserwuj] oraz panel #thread-watcher.
 */
export const initWatcher = (): void => {
  if (window.location.pathname.startsWith('/mod')) {
    return;
  }

  injectWatcherMenuTrigger();
  window.addEventListener(EVENTS.OWN_POST_SENT, autoWatchOwnPost);
  attachWatchButtons();
  syncCurrentThreadCount();

  if (getPrefs().enableWatcher && Object.keys(getPrefs().watchedThreads).length > 0) {
    ensureWatcherPanel();
    void pollWatchedThreads(true);
  } else {
    updateNavBadge();
  }
  syncWatcherVisibility();

  window.addEventListener(EVENTS.POSTS_ADDED, () => {
    attachWatchButtons();
    syncCurrentThreadCount();
    syncWatcherVisibility();
  });

  window.addEventListener(EVENTS.PREFS_CHANGED, () => {
    const prefs = getPrefs();
    if (prefs.enableWatcher && Object.keys(prefs.watchedThreads).length > 0) {
      ensureWatcherPanel();
    }
    syncWatcherVisibility();
  });

  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(max-width: 720px)');
    const handleViewportChange = (): void => {
      if (!watcherPanel) return;
      if (mq.matches) {
        watcherPanel.classList.add('collapsed');
      } else {
        watcherPanel.classList.remove('collapsed');
      }
      applyWatcherPosition(watcherPanel);
      syncWatcherCollapseIcon();
    };
    mq.addEventListener('change', handleViewportChange);
  }

  // Co 30 s sprawdzamy tylko boardy z nowymi postami (/notify.json). Usunięcie wątku nie
  // zmienia /notify.json, więc co 5 minut sprawdzamy wszystkie obserwowane wątki.
  let pollTick = 0;
  window.setInterval(() => {
    if (
      getPrefs().enableWatcher &&
      !document.hidden &&
      Object.keys(getPrefs().watchedThreads).length > 0
    ) {
      pollTick++;
      void pollWatchedThreads(pollTick % 10 === 0);
    }
  }, 30_000);
};
