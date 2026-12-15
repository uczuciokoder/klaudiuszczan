/**
 * Rozpoznawanie przeglądarki na potrzeby blokad dostępu (ochrona przed nadużyciami):
 *  - odcisk przeglądarki: skrót stałych cech urządzenia; skrypt wysyła go do POST /kfp, a serwer
 *    zapisuje podpisaną postać w ciasteczku „kfp” (zapisuje ją przy postach i porównuje z blokadami;
 *    wartość wymyślona bez serwera się nie liczy),
 *  - kopia znacznika blokady (ciasteczko „ksid”) w localStorage i IndexedDB: po wyczyszczeniu
 *    samych ciasteczek znacznik wraca.
 * Gdy po ustawieniu ciasteczka serwer odpowie 403 (blokada), strona przeładowuje się na komunikat.
 */

const FP_COOKIE = 'kfp';
const MARK_COOKIE = 'ksid';
const MARK_KEY = 'mutsuba_sv';
const IDB_NAME = 'mutsuba';
const IDB_STORE = 'kv';
const COOKIE_AGE = 400 * 24 * 3600;

const readCookie = (name: string): string => {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : '';
};

const writeCookie = (name: string, value: string, maxAge = COOKIE_AGE): void => {
  const secure = location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; samesite=lax${secure}`;
};

const idb = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

const idbGet = async (key: string): Promise<string> => {
  const db = await idb();
  if (!db) return '';
  return new Promise((resolve) => {
    try {
      const r = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      r.onsuccess = () => resolve(typeof r.result === 'string' ? r.result : '');
      r.onerror = () => resolve('');
    } catch {
      resolve('');
    }
  });
};

const idbSet = async (key: string, value: string | null): Promise<void> => {
  const db = await idb();
  if (!db) return;
  try {
    const st = db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE);
    if (value === null) st.delete(key);
    else st.put(value, key);
  } catch {
    /* brak IndexedDB (np. tryb prywatny) */
  }
};

/** Zapisuje kopię znacznika blokady (wywoływane ze strony „Brak dostępu”). */
export const storeMark = async (token: string): Promise<void> => {
  try {
    localStorage.setItem(MARK_KEY, token);
  } catch {
    /* ignore */
  }
  await idbSet(MARK_KEY, token);
};

const clearMark = async (): Promise<void> => {
  try {
    localStorage.removeItem(MARK_KEY);
  } catch {
    /* ignore */
  }
  await idbSet(MARK_KEY, null);
};

const sha256Hex = async (s: string): Promise<string> => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
};

// Rysunku canvas celowo nie używamy: Firefox (okna prywatne, ochrona przed odciskami) i Brave
// dodają do niego losowy szum, więc odcisk zmieniałby się przy każdej sesji.
const webglSig = (): string => {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl') || c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return '';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const params = [gl.MAX_TEXTURE_SIZE, gl.MAX_RENDERBUFFER_SIZE, gl.MAX_VERTEX_ATTRIBS, gl.MAX_VARYING_VECTORS]
      .map((p) => String(gl.getParameter(p)))
      .join(',');
    return `${vendor}|${renderer}|${params}|${(gl.getSupportedExtensions() || []).length}`;
  } catch {
    return '';
  }
};

const FONTS = [
  'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Candara', 'Comic Sans MS', 'Consolas', 'Constantia',
  'Corbel', 'Courier New', 'DejaVu Sans', 'Droid Sans', 'Franklin Gothic Medium', 'Garamond', 'Georgia',
  'Helvetica Neue', 'Impact', 'Liberation Sans', 'Lucida Console', 'Lucida Grande', 'Menlo', 'Monaco',
  'Noto Sans', 'Palatino Linotype', 'Roboto', 'Segoe UI', 'SF Pro Text', 'Tahoma', 'Trebuchet MS',
  'Ubuntu', 'Verdana', 'Wingdings',
];

const fontSig = (): string => {
  try {
    const g = document.createElement('canvas').getContext('2d');
    if (!g) return '';
    const text = 'mmmmmmmmlli10OQ@#ŻŹ';
    const width = (font: string): number => {
      g.font = `72px ${font}`;
      return g.measureText(text).width;
    };
    const base = ['monospace', 'sans-serif', 'serif'].map(width);
    // Czcionki ładowane przez samą stronę (@font-face) zależą od chwili pomiaru i stanu pamięci
    // podręcznej — pomijamy je, inaczej odcisk zmieniałby się między wczytaniami.
    const webFonts = new Set<string>();
    document.fonts?.forEach((f) => webFonts.add(f.family.replace(/['"]/g, '').toLowerCase()));
    return FONTS.filter((f) => !webFonts.has(f.toLowerCase())).filter((f) => ['monospace', 'sans-serif', 'serif'].some((b, i) => width(`'${f}', ${b}`) !== base[i]))
      .join(',');
  } catch {
    return '';
  }
};

/** Odcisk przeglądarki i jego jakość: „h” — bogaty (komputer z WebGL i wykrytymi czcionkami), „l” — ubogi. */
export const computeFingerprint = async (): Promise<string> => {
  const n = navigator as Navigator & { deviceMemory?: number };
  const webgl = webglSig();
  const fonts = fontSig();
  const parts = [
    n.userAgent,
    (n.languages || [n.language]).join(','),
    Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    `${screen.width}x${screen.height}x${screen.colorDepth}@${window.devicePixelRatio}`,
    String(n.hardwareConcurrency || 0),
    String(n.deviceMemory || 0),
    String(n.maxTouchPoints || 0),
    n.platform || '',
    webgl,
    fonts,
  ];
  const hash = (await sha256Hex(parts.join('␞'))).slice(0, 32);
  const mobile = (n.maxTouchPoints || 0) > 0 && Math.min(screen.width, screen.height) < 900;
  const rich = !mobile && webgl !== '' && fonts !== '';
  return `${hash}.${rich ? 'h' : 'l'}`;
};

/** Czy serwer blokuje teraz tę przeglądarkę (po ustawieniu nowych ciasteczek). */
const blockedNow = async (): Promise<boolean> => {
  try {
    const res = await fetch(location.pathname + location.search, { method: 'HEAD', cache: 'no-store', credentials: 'same-origin' });
    return res.status === 403;
  } catch {
    return false;
  }
};

/** Ciasteczko kfp ma już podpisaną postać tego odcisku: "<odcisk>.<h|l>.<czas>.<podpis>". */
const hasSignedFP = (fp: string): boolean => {
  const v = readCookie(FP_COOKIE);
  return v.startsWith(`${fp}.`) && v.split('.').length === 4;
};

// Po odmowie (limit nowych odcisków na łącze) nie pytamy przy każdej stronie: przerwa 15 min.
const FP_RETRY_KEY = 'mutsuba_kfp_retry';

/** Prosi serwer o podpisanie odcisku; true, gdy ciasteczko się zmieniło. */
const requestSignedFP = async (fp: string): Promise<boolean> => {
  if (hasSignedFP(fp)) return false;
  try {
    if (Number(sessionStorage.getItem(FP_RETRY_KEY) || 0) > Date.now()) return false;
  } catch {
    /* ignore */
  }
  try {
    const res = await fetch('/kfp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: new URLSearchParams({ fp }),
    });
    if (res.status === 429) {
      try {
        sessionStorage.setItem(FP_RETRY_KEY, String(Date.now() + 15 * 60 * 1000));
      } catch {
        /* ignore */
      }
      return false;
    }
    return res.ok && hasSignedFP(fp);
  } catch {
    return false;
  }
};

/**
 * Ciasteczko pierwszej wizyty (kfv) — serwer nadaje je tylko na prośbę skryptu strony. Jest HttpOnly
 * (skrypt go nie widzi), więc pytamy raz na sesję; serwer zachowuje datę z ważnego ciasteczka.
 */
const FIRST_SEEN_KEY = 'mutsuba_kfv_sent';
const ensureFirstSeen = (): void => {
  if (location.pathname.startsWith('/mod')) return;
  try {
    if (sessionStorage.getItem(FIRST_SEEN_KEY)) return;
  } catch {
    /* bez sessionStorage pytamy przy każdej stronie */
  }
  void fetch('/kfv', { method: 'POST', credentials: 'same-origin', keepalive: true })
    .then((res) => {
      if (res.ok) sessionStorage.setItem(FIRST_SEEN_KEY, '1');
    })
    .catch(() => undefined);
};

export const initDevMark = async (): Promise<void> => {
  ensureFirstSeen();
  if (!window.crypto?.subtle || location.pathname.startsWith('/mod')) return;
  let changed = false;

  let mark = '';
  try {
    mark = localStorage.getItem(MARK_KEY) || '';
  } catch {
    /* ignore */
  }
  if (!mark) mark = await idbGet(MARK_KEY);
  if (mark) {
    // Ciasteczko HttpOnly z serwera ma pierwszeństwo — zapis z JS go nie nadpisze.
    writeCookie(MARK_COOKIE, mark);
    changed = true;
  }

  const fp = await computeFingerprint();
  if (await requestSignedFP(fp)) changed = true;

  if (!changed) return;
  if (await blockedNow()) {
    location.reload();
  } else if (mark) {
    // Blokada już nie działa (zdjęta albo wygasła) — kopia znacznika jest zbędna.
    await clearMark();
  }
};
