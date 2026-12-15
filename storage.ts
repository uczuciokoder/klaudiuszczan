/**
 * Typowany wrapper na localStorage ('mutsuba_prefs') oraz pomocniki ciasteczek.
 */

export interface WatchedThread {
  board: string;
  id: number;
  title: string;
  lastKnownCount: number;
  lastReadPostId?: number;
}

export interface BoardPrefSetting {
  order: number;
  link: boolean;
  notify: boolean;
  over: boolean;
  lastNotifyId: number;
}

export interface FloatingBoxPos {
  left: number;
  top: number;
}

export type BoardWidthMode = 'full' | '1150' | '1360';

export interface MutsubaPrefs {
  autoUpdate: boolean;
  updateIntervalSec: number;
  lightbox: boolean;
  relativeTime: boolean;
  uidHighlight: boolean;
  rememberPwd: boolean;
  showPostPreview: boolean;
  stackedPostPreviews: boolean;
  autoPauseMedia: boolean;
  domOffloading: boolean;
  boardWidth: BoardWidthMode;
  /** Użytkownik sam wybrał szerokość w ustawieniach (bez tego obowiązuje domyślna). */
  boardWidthChosen: boolean;
  /** Użytkownik sam przełączył Image Preview w ustawieniach (bez tego obowiązuje domyślna). */
  imagePreviewChosen: boolean;
  nameIds: boolean;
  showRawIdInParens: boolean;
  floatingDock: boolean;
  /** Usuń obramowania wokół postów (domyślnie wyłączone — ramki widać). */
  noPostBorders: boolean;
  /** Maskotka Karalinka w prawym dolnym rogu (tylko desktop). */
  showMascot: boolean;
  /** Szerokość maskotki w px CSS (MASCOT_WIDTH_MIN..MASCOT_WIDTH_MAX). */
  mascotWidth: number;
  /** Rodzaj maskotki: model 3D (domyślnie) albo dawny film WebM. */
  mascotVariant: MascotVariant;
  /** Jakość modelu 3D: auto (odtwarzacz sam dobiera), oszczędna albo wysoka. */
  mascotQuality: MascotQuality;
  /** Karalinka reaguje krótkim gestem na akcje (ukrycie, wysłanie posta, odpowiedź do mnie…). */
  mascotReactions: boolean;
  /** Strój modelu 3D wybrany świadomie przez użytkownika; brak = DEFAULT_MASCOT_OUTFIT. */
  mascotOutfit?: MascotOutfit;
  postFormOpen: boolean;
  modSidebarCollapsed: boolean;
  dockCollapsed: boolean;
  pinMenu: boolean;
  pageLoader: boolean;
  enableHiddenThreads: boolean;
  hardThreadHiding: boolean;
  enableWatcher: boolean;
  /** Po założeniu wątku dodaj go do obserwowanych. */
  autoWatchOwnThreads: boolean;
  /** Po odpowiedzi w cudzym wątku dodaj ten wątek do obserwowanych. */
  autoWatchReplies: boolean;
  watcherPanelHidden: boolean;
  watcherFixed: boolean;
  watcherPos: FloatingBoxPos | null;
  qrPos: FloatingBoxPos | null;
  imageExpanderRES: boolean;
  imagePreview: boolean;
  enableFastReply: boolean;
  qrKeepOpen: boolean;
  mobileMenuRight: boolean;
  compactTileMenu: boolean;
  twoColumnView: boolean;
  postContextMenu: boolean;
  antifloodIndicator: boolean;
  /** Linia "Nowe posty" przed pierwszym nieprzeczytanym postem w wątku. */
  markNewPosts: boolean;
  /** Ikonka przy cytowaniach Twoich postów (odpowiedzi do Ciebie). */
  markRepliesToYou: boolean;
  userCss: string;
  userJs: string;
  userJsEnabled: boolean;
  boardSettings: Record<string, BoardPrefSetting>;
  hiddenThreads: Record<string, boolean>;
  hiddenThreadTitles: Record<string, string>;
  hiddenPosts: Record<string, boolean>;
  /** Numer wątku ukrytego posta (klucz jak w hiddenPosts) — do sprzątania po usuniętych wątkach. */
  hiddenPostThreads: Record<string, number>;
  hiddenThumbs: Record<string, boolean>;
  /** Ukryte ID posterów w wątku: klucz "board:wątek:ID". */
  hiddenUids: Record<string, boolean>;
  watchedThreads: Record<string, WatchedThread>;
}

const STORAGE_KEY = 'mutsuba_prefs';

export const DEFAULT_PREFS: MutsubaPrefs = {
  autoUpdate: true,
  updateIntervalSec: 15,
  lightbox: true,
  relativeTime: false,
  uidHighlight: true,
  rememberPwd: true,
  showPostPreview: true,
  stackedPostPreviews: true,
  autoPauseMedia: true,
  domOffloading: true,
  boardWidth: 'full',
  boardWidthChosen: false,
  imagePreviewChosen: false,
  nameIds: true,
  showRawIdInParens: false,
  floatingDock: true,
  noPostBorders: false,
  showMascot: true,
  mascotWidth: 220,
  mascotVariant: '3d',
  mascotQuality: 'auto',
  mascotReactions: true,
  postFormOpen: false,
  modSidebarCollapsed: false,
  dockCollapsed: false,
  pinMenu: true,
  pageLoader: true,
  enableHiddenThreads: true,
  hardThreadHiding: false,
  enableWatcher: true,
  autoWatchOwnThreads: false,
  autoWatchReplies: false,
  watcherPanelHidden: false,
  watcherFixed: true,
  watcherPos: null,
  qrPos: null,
  imageExpanderRES: true,
  imagePreview: true,
  enableFastReply: true,
  qrKeepOpen: false,
  mobileMenuRight: false,
  compactTileMenu: false,
  twoColumnView: false,
  postContextMenu: true,
  antifloodIndicator: true,
  markNewPosts: true,
  markRepliesToYou: true,
  userCss: '',
  userJs: '',
  userJsEnabled: false,
  boardSettings: {},
  hiddenThreads: {},
  hiddenThreadTitles: {},
  hiddenPosts: {},
  hiddenPostThreads: {},
  hiddenThumbs: {},
  hiddenUids: {},
  watchedThreads: {},
};

const createFreshDefaults = (): MutsubaPrefs => ({
  ...DEFAULT_PREFS,
  boardSettings: {},
  hiddenThreads: {},
  hiddenThreadTitles: {},
  hiddenPosts: {},
  hiddenPostThreads: {},
  hiddenThumbs: {},
  hiddenUids: {},
  watchedThreads: {},
});

const isRecord = (val: unknown): val is Record<string, unknown> =>
  typeof val === 'object' && val !== null && !Array.isArray(val);

const sanitizeBoolMap = (raw: unknown): Record<string, boolean> => {
  if (!isRecord(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === true) {
      out[k] = true;
    }
  }
  return out;
};

const sanitizeIdMap = (raw: unknown): Record<string, number> => {
  if (!isRecord(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isInteger(v) && v > 0) {
      out[k] = v;
    }
  }
  return out;
};

const sanitizeStringMap = (raw: unknown): Record<string, string> => {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.trim() !== '') {
      out[k] = v;
    }
  }
  return out;
};

const sanitizeBoardSettingsMap = (
  raw: unknown
): Record<string, BoardPrefSetting> => {
  if (!isRecord(raw)) return {};
  const out: Record<string, BoardPrefSetting> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isRecord(v) || !k) continue;
    const order =
      typeof v.order === 'number' && Number.isFinite(v.order)
        ? Math.floor(v.order)
        : 0;
    const lastNotifyId =
      typeof v.lastNotifyId === 'number' && Number.isFinite(v.lastNotifyId)
        ? Math.max(0, Math.floor(v.lastNotifyId))
        : 0;
    out[k] = {
      order,
      link: typeof v.link === 'boolean' ? v.link : true,
      notify: typeof v.notify === 'boolean' ? v.notify : k !== '*',
      over: typeof v.over === 'boolean' ? v.over : true,
      lastNotifyId,
    };
  }
  return out;
};

const sanitizeWatchedMap = (raw: unknown): Record<string, WatchedThread> => {
  if (!isRecord(raw)) return {};
  const out: Record<string, WatchedThread> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!isRecord(v)) continue;
    const board = typeof v.board === 'string' ? v.board : '';
    const id = typeof v.id === 'number' && Number.isFinite(v.id) ? v.id : 0;
    const title = typeof v.title === 'string' ? v.title : '';
    const lastKnownCount =
      typeof v.lastKnownCount === 'number' && Number.isFinite(v.lastKnownCount)
        ? Math.max(0, Math.floor(v.lastKnownCount))
        : 0;
    const lastReadPostId =
      typeof v.lastReadPostId === 'number' && Number.isFinite(v.lastReadPostId) && v.lastReadPostId > 0
        ? Math.floor(v.lastReadPostId)
        : undefined;
    if (board && id > 0) {
      out[k] = lastReadPostId
        ? { board, id, title, lastKnownCount, lastReadPostId }
        : { board, id, title, lastKnownCount };
    }
  }
  return out;
};

const sanitizeFloatingPos = (raw: unknown): FloatingBoxPos | null => {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.left === 'number' &&
    Number.isFinite(raw.left) &&
    typeof raw.top === 'number' &&
    Number.isFinite(raw.top)
  ) {
    return { left: Math.round(raw.left), top: Math.round(raw.top) };
  }
  return null;
};

/**
 * Tworzy klucz identyfikujący wątek lub post w mapach preferencji (np. "b:123").
 */
export const makeEntryKey = (board: string, id: number | string): string =>
  `${board}:${id}`;

/**
 * Odczytuje i waliduje preferencje użytkownika z localStorage.
 */
export const getPrefs = (): MutsubaPrefs => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createFreshDefaults();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return createFreshDefaults();
    }

    const intervalRaw = parsed.updateIntervalSec;
    const updateIntervalSec =
      typeof intervalRaw === 'number' && Number.isFinite(intervalRaw)
        ? Math.min(300, Math.max(5, Math.round(intervalRaw)))
        : DEFAULT_PREFS.updateIntervalSec;

    // Dawniej zapisywaliśmy cały obiekt z domyślnym '1150', więc zapisana wartość bez
    // znacznika wyboru nie świadczy o decyzji użytkownika — wtedy obowiązuje domyślna.
    const boardWidthChosen = parsed.boardWidthChosen === true;
    const imagePreviewChosen = parsed.imagePreviewChosen === true;
    const boardWidth: BoardWidthMode =
      boardWidthChosen &&
      (parsed.boardWidth === 'full' ||
        parsed.boardWidth === '1150' ||
        parsed.boardWidth === '1360')
        ? parsed.boardWidth
        : DEFAULT_PREFS.boardWidth;

    const pickBool = (key: keyof MutsubaPrefs, fallback: boolean): boolean =>
      typeof parsed[key] === 'boolean' ? (parsed[key] as boolean) : fallback;

    return {
      autoUpdate: pickBool('autoUpdate', DEFAULT_PREFS.autoUpdate),
      updateIntervalSec,
      lightbox: pickBool('lightbox', DEFAULT_PREFS.lightbox),
      relativeTime: pickBool('relativeTime', DEFAULT_PREFS.relativeTime),
      uidHighlight: pickBool('uidHighlight', DEFAULT_PREFS.uidHighlight),
      rememberPwd: pickBool('rememberPwd', DEFAULT_PREFS.rememberPwd),
      showPostPreview: pickBool('showPostPreview', DEFAULT_PREFS.showPostPreview),
      stackedPostPreviews: pickBool(
        'stackedPostPreviews',
        DEFAULT_PREFS.stackedPostPreviews
      ),
      autoPauseMedia: pickBool('autoPauseMedia', DEFAULT_PREFS.autoPauseMedia),
      domOffloading: pickBool('domOffloading', DEFAULT_PREFS.domOffloading),
      boardWidth,
      boardWidthChosen,
      imagePreviewChosen,
      nameIds: pickBool('nameIds', DEFAULT_PREFS.nameIds),
      showRawIdInParens: pickBool('showRawIdInParens', DEFAULT_PREFS.showRawIdInParens),
      floatingDock: pickBool('floatingDock', DEFAULT_PREFS.floatingDock),
      noPostBorders: pickBool('noPostBorders', DEFAULT_PREFS.noPostBorders),
      showMascot: pickBool('showMascot', DEFAULT_PREFS.showMascot),
      mascotWidth: clampMascotWidth(parsed.mascotWidth),
      mascotVariant: parsed.mascotVariant === 'video' ? 'video' : '3d',
      mascotQuality: pickMascotQuality(parsed.mascotQuality),
      mascotReactions: pickBool('mascotReactions', DEFAULT_PREFS.mascotReactions),
      mascotOutfit: pickMascotOutfit(parsed.mascotOutfit) ?? undefined,
      postFormOpen: pickBool('postFormOpen', DEFAULT_PREFS.postFormOpen),
      modSidebarCollapsed: pickBool(
        'modSidebarCollapsed',
        DEFAULT_PREFS.modSidebarCollapsed
      ),
      dockCollapsed: pickBool('dockCollapsed', DEFAULT_PREFS.dockCollapsed),
      pinMenu: pickBool('pinMenu', DEFAULT_PREFS.pinMenu),
      pageLoader: pickBool('pageLoader', DEFAULT_PREFS.pageLoader),
      enableHiddenThreads: pickBool(
        'enableHiddenThreads',
        DEFAULT_PREFS.enableHiddenThreads
      ),
      hardThreadHiding: pickBool(
        'hardThreadHiding',
        DEFAULT_PREFS.hardThreadHiding
      ),
      enableWatcher: pickBool('enableWatcher', DEFAULT_PREFS.enableWatcher),
      autoWatchOwnThreads: pickBool('autoWatchOwnThreads', DEFAULT_PREFS.autoWatchOwnThreads),
      // Dawniej jedna opcja obejmowała oba przypadki: kto ją miał włączoną, ma teraz obie.
      autoWatchReplies: pickBool(
        'autoWatchReplies',
        pickBool('autoWatchOwnThreads', DEFAULT_PREFS.autoWatchReplies)
      ),
      watcherPanelHidden: pickBool(
        'watcherPanelHidden',
        DEFAULT_PREFS.watcherPanelHidden
      ),
      watcherFixed: pickBool('watcherFixed', DEFAULT_PREFS.watcherFixed),
      watcherPos: sanitizeFloatingPos(parsed.watcherPos),
      qrPos: sanitizeFloatingPos(parsed.qrPos),
      imageExpanderRES: pickBool(
        'imageExpanderRES',
        DEFAULT_PREFS.imageExpanderRES
      ),
      // Jak przy szerokości: zapisane false bez znacznika wyboru to stara wartość domyślna.
      imagePreview: imagePreviewChosen
        ? pickBool('imagePreview', DEFAULT_PREFS.imagePreview)
        : DEFAULT_PREFS.imagePreview,
      enableFastReply: pickBool(
        'enableFastReply',
        DEFAULT_PREFS.enableFastReply
      ),
      qrKeepOpen: pickBool('qrKeepOpen', DEFAULT_PREFS.qrKeepOpen),
      mobileMenuRight: pickBool(
        'mobileMenuRight',
        DEFAULT_PREFS.mobileMenuRight
      ),
      compactTileMenu: pickBool(
        'compactTileMenu',
        DEFAULT_PREFS.compactTileMenu
      ),
      twoColumnView: pickBool('twoColumnView', DEFAULT_PREFS.twoColumnView),
      postContextMenu: pickBool(
        'postContextMenu',
        DEFAULT_PREFS.postContextMenu
      ),
      antifloodIndicator: pickBool(
        'antifloodIndicator',
        DEFAULT_PREFS.antifloodIndicator
      ),
      markNewPosts: pickBool('markNewPosts', DEFAULT_PREFS.markNewPosts),
      markRepliesToYou: pickBool('markRepliesToYou', DEFAULT_PREFS.markRepliesToYou),
      userCss:
        typeof parsed.userCss === 'string'
          ? parsed.userCss
          : DEFAULT_PREFS.userCss,
      userJs:
        typeof parsed.userJs === 'string'
          ? parsed.userJs
          : DEFAULT_PREFS.userJs,
      userJsEnabled: pickBool('userJsEnabled', DEFAULT_PREFS.userJsEnabled),
      boardSettings: sanitizeBoardSettingsMap(parsed.boardSettings),
      hiddenThreads: sanitizeBoolMap(parsed.hiddenThreads),
      hiddenThreadTitles: sanitizeStringMap(parsed.hiddenThreadTitles),
      hiddenPosts: sanitizeBoolMap(parsed.hiddenPosts),
      hiddenPostThreads: sanitizeIdMap(parsed.hiddenPostThreads),
      hiddenThumbs: sanitizeBoolMap(parsed.hiddenThumbs),
      hiddenUids: sanitizeBoolMap(parsed.hiddenUids),
      watchedThreads: sanitizeWatchedMap(parsed.watchedThreads),
    };
  } catch {
    return createFreshDefaults();
  }
};

// --- Własne posty i ostatnio widziane posty w wątkach (osobne klucze, z limitem) ---

const OWN_POSTS_KEY = 'mutsuba_own_posts';
const LAST_SEEN_KEY = 'mutsuba_last_seen';
const OWN_POSTS_LIMIT = 2000;
const LAST_SEEN_LIMIT = 500;

const readNumberMap = (key: string): Record<string, number> => {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
};

/** Zapisuje mapę, zostawiając `limit` wpisów o największej wartości (np. najnowszy czas). */
const writeNumberMap = (key: string, map: Record<string, number>, limit: number): void => {
  let entries = Object.entries(map);
  if (entries.length > limit) {
    entries = entries.sort((a, b) => b[1] - a[1]).slice(0, limit);
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // brak miejsca / tryb prywatny
  }
};

const postKey = (board: string, id: number): string => `${board}:${id}`;

let ownPostsCache: Record<string, number> | null = null;
const ownPosts = (): Record<string, number> => {
  if (!ownPostsCache) ownPostsCache = readNumberMap(OWN_POSTS_KEY);
  return ownPostsCache;
};

if (typeof window !== 'undefined') {
  // Inne karty mogą dopisać własny post — odświeżamy pamięć podręczną.
  window.addEventListener('storage', (e) => {
    if (e.key === OWN_POSTS_KEY) ownPostsCache = null;
  });
}

/** Zapamiętuje post wysłany z tej przeglądarki. */
export const recordOwnPost = (board: string, id: number): void => {
  if (!board || id <= 0) return;
  const map = { ...readNumberMap(OWN_POSTS_KEY), [postKey(board, id)]: Date.now() };
  writeNumberMap(OWN_POSTS_KEY, map, OWN_POSTS_LIMIT);
  ownPostsCache = map;
};

export const isOwnPost = (board: string, id: number): boolean =>
  Object.prototype.hasOwnProperty.call(ownPosts(), postKey(board, id));

/** Mapa wątek -> [najwyższy widziany post, czas zapisu]; przycinamy najdawniej odwiedzane. */
const readLastSeenMap = (): Record<string, [number, number]> => {
  try {
    const raw = window.localStorage.getItem(LAST_SEEN_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, [number, number]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number') {
        out[k] = [v[0], v[1]];
      }
    }
    return out;
  } catch {
    return {};
  }
};

/** Najwyższy numer posta widziany w danym wątku (0 = brak danych). */
export const getLastSeenPost = (board: string, threadId: number): number =>
  readLastSeenMap()[postKey(board, threadId)]?.[0] ?? 0;

export const setLastSeenPost = (board: string, threadId: number, postId: number): void => {
  const map = readLastSeenMap();
  const k = postKey(board, threadId);
  if ((map[k]?.[0] ?? 0) >= postId) return;
  map[k] = [postId, Date.now()];
  let entries = Object.entries(map);
  if (entries.length > LAST_SEEN_LIMIT) {
    entries = entries.sort((a, b) => b[1][1] - a[1][1]).slice(0, LAST_SEEN_LIMIT);
  }
  try {
    window.localStorage.setItem(LAST_SEEN_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // brak miejsca / tryb prywatny
  }
};

/**
 * Zapisuje kompletny obiekt preferencji w localStorage.
 */
export const savePrefs = (prefs: MutsubaPrefs): void => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Tryb prywatny lub przekroczony limit storage - ignorujemy bezpiecznie.
  }
  syncFullThreadCookie(prefs);
};

/**
 * Aktualizuje wybrane pola preferencji i zwraca nowy stan.
 */
export type MascotVariant = '3d' | 'video';
export type MascotQuality = 'auto' | 'economy' | 'high';
export type MascotOutfit = 'christmas' | 'classic' | 'summer';

/**
 * Strój dla osób, które nie wybrały go same. Zmiana tej stałej (np. po świętach) przebiera
 * wszystkich bez zapisanego wyboru, a świadomych wyborów nie rusza.
 */
export const DEFAULT_MASCOT_OUTFIT: MascotOutfit = 'christmas';

/** Strój z dowolnej wartości; nieznany = null (traktowany jak brak wyboru). */
export const pickMascotOutfit = (raw: unknown): MascotOutfit | null =>
  raw === 'christmas' || raw === 'classic' || raw === 'summer' ? raw : null;

/** Strój, w którym Karalinka ma się pokazać. */
export const effectiveMascotOutfit = (prefs: { mascotOutfit?: MascotOutfit }): MascotOutfit =>
  prefs.mascotOutfit ?? DEFAULT_MASCOT_OUTFIT;

/** Jakość modelu z dowolnej wartości; nieznana = auto. */
export const pickMascotQuality = (raw: unknown): MascotQuality =>
  raw === 'economy' || raw === 'high' ? raw : 'auto';

export const MASCOT_WIDTH_MIN = 120;
export const MASCOT_WIDTH_MAX = 480;

/** Szerokość maskotki z dowolnej wartości: liczba w zakresie, inaczej domyślna. */
export const clampMascotWidth = (raw: unknown): number =>
  typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(MASCOT_WIDTH_MAX, Math.max(MASCOT_WIDTH_MIN, Math.round(raw)))
    : DEFAULT_PREFS.mascotWidth;

export const updatePrefs = (partial: Partial<MutsubaPrefs>): MutsubaPrefs => {
  const current = getPrefs();
  const next: MutsubaPrefs = {
    ...current,
    ...partial,
    updateIntervalSec:
      typeof partial.updateIntervalSec === 'number' &&
      Number.isFinite(partial.updateIntervalSec)
        ? Math.min(300, Math.max(5, Math.round(partial.updateIntervalSec)))
        : current.updateIntervalSec,
    mascotWidth:
      partial.mascotWidth === undefined ? current.mascotWidth : clampMascotWidth(partial.mascotWidth),
  };
  savePrefs(next);
  return next;
};

/**
 * Alias dla updatePrefs zapisujący wybrane pola preferencji w localStorage.
 */
export const setPrefs = updatePrefs;

/**
 * Przywraca wszystkie preferencje do wartości domyślnych i zapisuje je w localStorage.
 */
export const resetPrefs = (): MutsubaPrefs => {
  const fresh = createFreshDefaults();
  savePrefs(fresh);
  return fresh;
};

/**
 * Czyści wszystkie ukryte wątki i posty.
 */
export const clearHiddenEntries = (): MutsubaPrefs =>
  updatePrefs({ hiddenThreads: {}, hiddenThreadTitles: {}, hiddenPosts: {}, hiddenPostThreads: {}, hiddenThumbs: {}, hiddenUids: {} });

/**
 * Odczytuje wartość ciasteczka po nazwie.
 */
export const getCookie = (name: string): string => {
  const prefix = `${encodeURIComponent(name)}=`;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return '';
};

/**
 * Zapisuje ciasteczko po stronie przeglądarki na określoną liczbę dni.
 */
export const setCookie = (name: string, value: string, days = 256): void => {
  const maxAge = Math.max(0, Math.floor(days * 86400));
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(
    value
  )}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
};

/** Ciasteczko, po którym serwer renderuje ogromne wątki w całości (bez ucinania do końcówki). */
export const FULL_THREAD_COOKIE = 'fullthread';

/**
 * Wyłączone chowanie postów (domOffloading) = użytkownik chce pełnych wątków:
 * serwer czyta ciasteczko i nie ucina wątków powyżej 1000 odpowiedzi.
 */
export const syncFullThreadCookie = (prefs: MutsubaPrefs): void => {
  const want = !prefs.domOffloading;
  if (want === (getCookie(FULL_THREAD_COOKIE) === '1')) return;
  setCookie(FULL_THREAD_COOKIE, want ? '1' : '', want ? 256 : 0);
};
