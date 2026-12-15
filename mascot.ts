/**
 * Maskotka Karalinka w prawym dolnym rogu widoku boardu i wątku (tylko desktop).
 *
 * Domyślnie model 3D (komponent <karalinka-3d> z projektu karalinka-3d: Three.js + dekoder
 * meshopt w jednym skrypcie, jeden model dla wszystkich jakości). Do pierwszej klatki modelu
 * pokazujemy przezroczysty obraz startowy. Gdy 3D nie ruszy (brak WebGL 2, błąd pobrania,
 * za słaby sprzęt), raz przechodzimy na dawny film WebM — bez zmiany wyboru w ustawieniach.
 *
 * Film WebM (VP9) z kanałem alfa w trzech rozdzielczościach (360, 576 i 768 px): bierzemy
 * najmniejszą, która pokrywa szerokość z ustawień razy gęstość pikseli ekranu.
 */
import {
  effectiveMascotOutfit,
  getPrefs,
  updatePrefs,
  type MascotOutfit,
  type MascotQuality,
} from '../core/storage';
import { MASCOT_REACT_EVENT, type MascotReaction } from '../core/mascotReact';
import { EVENTS } from '../core/types';
import { rememberStockings, restoreStockings } from './Pozycja';
import type { KaralinkaClip, KaralinkaElement, KaralinkaManifest, KaralinkaState } from './karalinka-state';

// Taniec z obrotem tyłem (dwa klipy H3 576x1024 sklejone bez zamrożeń, Real-ESRGAN anime do 756x1344,
// klucz zieleni + ToonOut + PyMatting) - jedna animacja dla wszystkich stylów.
// Poprzednie wersje zostają w img/mascot: zielona 768 maskotka_z768_d7df68e7fd / _hd_523c615432 / _full_74e0650343,
// zielona 576 maskotka_zielona_384c7a3d98 / _hd_e152320f91,
// ciemna maskotka_ciemna_8fc3f94114 / _hd_989e88ec9c, jasna maskotka_jasna_0d8238c008 / _hd_5f83d47051.
interface MascotSet {
  sd: string;
  hd: string;
  full?: string;
}
const GREEN: MascotSet = {
  sd: '/img/mascot/maskotka_obrot_023d67a687.webm',
  hd: '/img/mascot/maskotka_obrot_hd_7ff255ffa5.webm',
  full: '/img/mascot/maskotka_obrot_full_36db7b0d89.webm',
};
const VIDEOS: { dark: MascotSet; light: MascotSet } = { dark: GREEN, light: GREEN };
/** Powyżej tylu pikseli urządzenia wersja 360 px byłaby wyraźnie rozciągnięta. */
const SD_MAX_DEVICE_PX = 400;
/** Powyżej tylu bierzemy 768 px (jeśli jest), poniżej 576 px. */
const HD_MAX_DEVICE_PX = 640;
/** Podgląd rozmiaru z suwaka w ustawieniach (detail: szerokość w px CSS). */
export const MASCOT_PREVIEW_EVENT = 'mutsuba:mascot-preview';
/** Zmiana stanu maskotki (tryb, profil 3D, powód przejścia na film) — dla karty ustawień. */
export const MASCOT_STATE_EVENT = 'mutsuba:mascot-state';
/** Manifest zasobów 3D pod stałym adresem (rewalidowany); pliki w nim mają hash w nazwie. */
const MANIFEST_URL = '/img/mascot/karalinka.json';
const ROOT_ID = 'mutsuba-mascot';
/** Najmniejsza szerokość okna (px CSS). Było 1100 — laptop 1366 px ze skalowaniem 125%
    (1093 px) albo okno z panelem bocznym przeglądarki nie pokazywał maskotki. */
const MIN_VIEWPORT_PX = 1000;
const DESKTOP_QUERY = `(min-width: ${MIN_VIEWPORT_PX}px) and (hover: hover) and (pointer: fine)`;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
/** Tyle czekamy, aż skrypt odtwarzacza zarejestruje <karalinka-3d>. */
const DEFINE_TIMEOUT_MS = 15_000;

let width = getPrefs().mascotWidth;

// ---------------------------------------------------------------------------------------------
// Warunki wyświetlania

// Safari nie obsługuje przezroczystości w WebM VP9 (pokazałby czarny prostokąt).
const isSafari = (): boolean => {
  const ua = navigator.userAgent;
  return /safari/i.test(ua) && !/chrome|chromium|crios|fxios|edg|opr|android/i.test(ua);
};

const saveData = (): boolean =>
  Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);

const isBoardView = (): boolean =>
  !window.location.pathname.startsWith('/mod') && document.getElementById('delform') !== null;

/** Wspólne warunki dla 3D i filmu (bez ograniczeń kodeka). */
const canShowAny = (): boolean =>
  getPrefs().showMascot &&
  isBoardView() &&
  window.matchMedia(DESKTOP_QUERY).matches &&
  !window.matchMedia(REDUCED_MOTION_QUERY).matches &&
  !saveData();

/** Film wymaga przezroczystego WebM — tego nie ma Safari. */
const videoAvailable = (): boolean => !isSafari();

/**
 * Dlaczego maskotki teraz nie widać mimo włączonej opcji (do opisu w ustawieniach);
 * null, gdy nic jej nie blokuje.
 */
export const mascotHiddenReason = (variant = getPrefs().mascotVariant): string | null => {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    return 'Maskotka jest tylko na komputerze z myszą (tu przeglądarka zgłasza ekran dotykowy).';
  }
  if (window.innerWidth < MIN_VIEWPORT_PX) {
    return `Okno jest za wąskie: ${window.innerWidth} px, potrzeba co najmniej ${MIN_VIEWPORT_PX} px. Poszerz okno albo zmniejsz powiększenie strony (Ctrl −).`;
  }
  if (window.matchMedia(REDUCED_MOTION_QUERY).matches) {
    return 'System ma włączone ograniczanie animacji (Windows: Ustawienia → Ułatwienia dostępu → Efekty wizualne → Efekty animacji).';
  }
  if (saveData()) return 'Przeglądarka ma włączone oszczędzanie danych.';
  if (variant === 'video' && !videoAvailable()) {
    return 'Safari nie obsługuje przezroczystych filmów — wybierz wersję 3D.';
  }
  if (!isBoardView()) return 'Maskotka pokazuje się na stronach boardów i wątków.';
  return null;
};

// ---------------------------------------------------------------------------------------------
// Stan dla ustawień

export interface MascotRuntime {
  /** Co faktycznie jest teraz na ekranie. */
  mode: 'off' | '3d' | 'video' | 'poster';
  /** Ostatni stan komponentu 3D (null przed pierwszym zdarzeniem albo przy filmie). */
  state: KaralinkaState | null;
  /** Dlaczego na tej stronie przeszliśmy z 3D na film ('' — nie przeszliśmy). */
  fallbackReason: string;
  /** Odtwarzacz umie zmieniać strój (null — jeszcze nie wiadomo; false — starszy odtwarzacz). */
  outfitSupported: boolean | null;
  /** Komunikat po nieudanej zmianie stroju ('' — brak błędu). */
  outfitError: string;
}

const runtime: MascotRuntime = { mode: 'off', state: null, fallbackReason: '', outfitSupported: null, outfitError: '' };

export const getMascotRuntime = (): MascotRuntime => ({ ...runtime });

const emitState = (): void => {
  window.dispatchEvent(new CustomEvent(MASCOT_STATE_EVENT, { detail: getMascotRuntime() }));
};

const setMode = (mode: MascotRuntime['mode']): void => {
  if (runtime.mode === mode) return;
  runtime.mode = mode;
  emitState();
};

// ---------------------------------------------------------------------------------------------
// Film WebM

let videoRoot: HTMLDivElement | null = null;
let video: HTMLVideoElement | null = null;
let canvas: HTMLCanvasElement | null = null;

const isDarkTheme = (): boolean =>
  getComputedStyle(document.documentElement).colorScheme.includes('dark');

const pickSource = (): void => {
  if (!video) return;
  const set = isDarkTheme() ? VIDEOS.dark : VIDEOS.light;
  const need = width * (window.devicePixelRatio || 1);
  const src = need <= SD_MAX_DEVICE_PX ? set.sd : need <= HD_MAX_DEVICE_PX || !set.full ? set.hd : set.full;
  if (video.getAttribute('src') === src) return;
  // Po podmianie (inny styl, większy rozmiar) zachowujemy fazę tańca.
  const t = video.currentTime;
  video.setAttribute('src', src);
  if (t > 0) video.currentTime = t;
  if (document.visibilityState === 'visible') void video.play().catch(() => undefined);
};

// Wideo nie trafia do DOM: klatki rysujemy na <canvas>. Dzięki temu przeglądarki nie doklejają do
// niego własnych przycisków (np. Opera: popout i "przewiń/restart" po najechaniu na film).
const drawLoop = (): void => {
  if (!video || !canvas) return;
  const v = video;
  const c = canvas;
  const ctx = c.getContext('2d');
  if (!ctx) return;
  const draw = (): void => {
    if (video !== v) return; // zniszczona albo podmieniona
    if (v.videoWidth && (c.width !== v.videoWidth || c.height !== v.videoHeight)) {
      c.width = v.videoWidth;
      c.height = v.videoHeight;
    }
    if (v.readyState >= 2) {
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(v, 0, 0, c.width, c.height);
    }
    if ('requestVideoFrameCallback' in v) v.requestVideoFrameCallback(draw);
    else requestAnimationFrame(draw);
  };
  draw();
};

const buildVideo = (): void => {
  if (videoRoot) return;
  video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.autoplay = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.addEventListener('error', () => {
    destroyVideo();
    setMode('off');
  });

  canvas = document.createElement('canvas');
  canvas.className = 'mascotCanvas';
  canvas.width = 360;
  canvas.height = 640;
  canvas.setAttribute('aria-hidden', 'true');

  videoRoot = document.createElement('div');
  videoRoot.id = ROOT_ID;
  videoRoot.className = 'mascot';
  videoRoot.append(canvas);
  document.body.appendChild(videoRoot);
  applyWidth(width);
  drawLoop();
  setMode('video');
};

const destroyVideo = (): void => {
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  videoRoot?.remove();
  videoRoot = null;
  video = null;
  canvas = null;
};

// ---------------------------------------------------------------------------------------------
// Model 3D

let manifestPromise: Promise<KaralinkaManifest> | null = null;
let playerPromise: Promise<void> | null = null;
/** Numer bieżącego montowania — spóźnione odpowiedzi poprzedniego nie włączą 3D ponownie. */
let mountSeq = 0;
let mounting = false;
let k3d: KaralinkaElement | null = null;

// Ostatnia pętla ustawiona kliknięciem (Taniec, Rytm albo Spoczynek) przetrwa odświeżenie
// i przejście do innej strony. Krótkie reakcje (Powitanie, Obrót…) wracają do pętli, więc ich
// nie zapisujemy.
const POSE_KEY = 'mutsuba_mascot_pose';
type MascotLoop = 'Revue' | 'Dance' | 'Idle';
const isLoop = (clip: unknown): clip is MascotLoop =>
  clip === 'Revue' || clip === 'Dance' || clip === 'Idle';
const readPose = (): MascotLoop => {
  try {
    const v = window.localStorage.getItem(POSE_KEY);
    return isLoop(v) ? v : 'Revue';
  } catch {
    return 'Revue';
  }
};
const savePose = (clip: MascotLoop): void => {
  try {
    if (window.localStorage.getItem(POSE_KEY) !== clip) window.localStorage.setItem(POSE_KEY, clip);
  } catch {
    // Bez magazynu po prostu zaczynamy od tańca.
  }
};
// Krótkie reakcje na akcje użytkownika. Klip sam wraca do ustawionej pętli, więc pozy nie ruszamy.
const REACTION_CLIP: Record<MascotReaction, KaralinkaClip> = {
  hide: 'Guard',
  reply: 'Hello',
  thread: 'Twirl',
  quoted: 'Heart',
  watch: 'Joy',
  report: 'Joy',
};
/** Najmniej tyle między reakcjami (seria ukryć nie zamienia się w ciągłą animację). */
const REACTION_GAP_MS = 4000;
/** Reakcja z poprzedniej strony (np. założony wątek przenosi do nowej strony) — tyle jest ważna. */
const PENDING_REACTION_KEY = 'mutsuba_mascot_react';
const PENDING_REACTION_TTL_MS = 10000;
let lastReactionAt = 0;

const reactionsEnabled = (): boolean => {
  const p = getPrefs();
  return p.showMascot && p.mascotVariant === '3d' && p.mascotReactions;
};

/**
 * Karalinka odpoczywa: przykucnięcie po bezczynności albo przerwa w tańcu (v113+; w przerwie clip
 * dalej wskazuje taniec). Starszy odtwarzacz nie ma tych pól — wtedy zawsze stoi.
 */
const isResting = (st: Partial<Pick<KaralinkaState, 'danceBreak' | 'restPose'>>): boolean =>
  Boolean(st.danceBreak) || (st.restPose !== undefined && st.restPose !== 'standing');

const playReaction = (el: KaralinkaElement, kind: MascotReaction): boolean => {
  const st = el.state;
  if (st.status !== 'ready' || st.paused || !isLoop(st.clip)) return false;
  // Reakcja przerwałaby odpoczynek (i anulowała powrót do tańca): pomijamy ją jako obsłużoną,
  // bez odkładania na następną stronę.
  if (isResting(st)) return true;
  const now = Date.now();
  if (now - lastReactionAt < REACTION_GAP_MS) return true; // zbyt wcześnie: pomijamy, nie odkładamy
  lastReactionAt = now;
  el.play(REACTION_CLIP[kind]);
  return true;
};

const onMascotReact = (ev: Event): void => {
  const kind = (ev as CustomEvent<MascotReaction>).detail;
  if (!(kind in REACTION_CLIP) || !reactionsEnabled()) return;
  if (k3d && playReaction(k3d, kind)) return;
  // Model jeszcze się nie załadował albo zaraz zmieni się strona: zagramy po starcie.
  try {
    sessionStorage.setItem(PENDING_REACTION_KEY, JSON.stringify({ kind, at: Date.now() }));
  } catch {
    // bez sessionStorage reakcja przepada
  }
};

const playPendingReaction = (el: KaralinkaElement): void => {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PENDING_REACTION_KEY);
    if (raw) sessionStorage.removeItem(PENDING_REACTION_KEY);
  } catch {
    return;
  }
  if (!raw || !reactionsEnabled()) return;
  try {
    const { kind, at } = JSON.parse(raw) as { kind: MascotReaction; at: number };
    if (kind in REACTION_CLIP && Date.now() - at < PENDING_REACTION_TTL_MS) playReaction(el, kind);
  } catch {
    // uszkodzony wpis
  }
};

const onOwnPostSent = (ev: Event): void => {
  const d = (ev as CustomEvent<{ threadId?: number; postId?: number }>).detail;
  const newThread = Boolean(d?.postId && d.threadId === d.postId);
  window.dispatchEvent(new CustomEvent<MascotReaction>(MASCOT_REACT_EVENT, { detail: newThread ? 'thread' : 'reply' }));
};

// Obsługa odtwarzacza v108 na czas zmiany wydania lub jej wycofania.
let pendingLoop: MascotLoop | null = null;
let k3dEvents: AbortController | null = null;
let poster: HTMLImageElement | null = null;
/** Po przejściu awaryjnym zostajemy przy filmie do końca tej strony (bez pętli prób). */
let fallenBack = false;
/** Strój, o który ostatnio poprosiliśmy, i ostatni potwierdzony przez odtwarzacz. */
let requestedOutfit: MascotOutfit | null = null;
let confirmedOutfit: MascotOutfit | null = null;

const OUTFIT_ERROR_TEXT = 'Nie udało się pobrać wybranego stroju, Karalinka została w poprzednim.';

/** Nieudana zmiana stroju: odtwarzacz zostaje przy poprzednim, przywracamy też wybór w ustawieniach. */
const outfitFailed = (): void => {
  runtime.outfitError = OUTFIT_ERROR_TEXT;
  const back = confirmedOutfit;
  requestedOutfit = back;
  if (back && getPrefs().mascotOutfit !== undefined && getPrefs().mascotOutfit !== back) {
    updatePrefs({ mascotOutfit: back });
  }
  emitState();
};

/** Przebiera działający model bez tworzenia go od nowa i bez restartu klipu. */
const dressK3d = (el: KaralinkaElement, outfit: MascotOutfit): void => {
  if (typeof el.dress !== 'function') {
    runtime.outfitSupported = false;
    emitState();
    return;
  }
  if (requestedOutfit === outfit) return;
  requestedOutfit = outfit;
  runtime.outfitError = '';
  el.dress(outfit).then(
    (ok) => {
      if (!ok && k3d === el && requestedOutfit === outfit) outfitFailed();
    },
    () => {
      if (k3d === el && requestedOutfit === outfit) outfitFailed();
    }
  );
};

const loadManifest = (): Promise<KaralinkaManifest> => {
  manifestPromise ??= fetch(MANIFEST_URL, { cache: 'no-cache', credentials: 'same-origin' })
    .then((res) => {
      if (!res.ok) throw new Error(`manifest ${res.status}`);
      return res.json() as Promise<KaralinkaManifest>;
    })
    .catch((err: unknown) => {
      manifestPromise = null; // przy następnej stronie spróbujemy znowu
      throw err;
    });
  return manifestPromise;
};

/** Ładuje skrypt odtwarzacza raz na stronę i czeka na rejestrację <karalinka-3d>. */
const loadPlayer = (url: string): Promise<void> => {
  playerPromise ??= new Promise<void>((resolve, reject) => {
    if (!('customElements' in window)) {
      reject(new Error('custom elements'));
      return;
    }
    if (customElements.get('karalinka-3d')) {
      resolve();
      return;
    }
    const timer = window.setTimeout(() => reject(new Error('define timeout')), DEFINE_TIMEOUT_MS);
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.addEventListener('error', () => {
      window.clearTimeout(timer);
      reject(new Error('player script'));
    });
    document.head.appendChild(script);
    void customElements.whenDefined('karalinka-3d').then(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
  return playerPromise;
};

/** Czekamy, aż strona się wyrenderuje i przeglądarka złapie oddech — maskotka nie jest pilna. */
const afterPageRendered = (): Promise<void> =>
  new Promise((resolve) => {
    const idle = (): void => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(() => resolve(), { timeout: 2000 });
      else setTimeout(resolve, 200);
    };
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  });

const showPoster = (url: string): void => {
  if (poster) return;
  const img = document.createElement('img');
  img.className = 'mascot mascot3d mascotPoster';
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  img.decoding = 'async';
  img.addEventListener('error', () => {
    img.hidden = true;
  });
  img.src = url;
  img.style.setProperty('--mascot-w', `${width}px`);
  poster = img;
  document.body.appendChild(img);
};

const removePoster = (): void => {
  poster?.remove();
  poster = null;
};

/** Usuwa element 3D (i jego odbiornik); obraz startowy zostawia, gdy keepPoster. */
const destroy3d = (keepPoster = false): void => {
  mountSeq++;
  mounting = false;
  if (k3d?.status === 'ready') k3d.flushStockings?.();
  k3dEvents?.abort();
  k3dEvents = null;
  k3d?.remove();
  k3d = null;
  if (!keepPoster) removePoster();
};

const REASON_TEXT: Record<string, string> = {
  script: 'Nie udało się wczytać odtwarzacza 3D.',
  manifest: 'Nie udało się pobrać listy plików modelu 3D.',
};

/** Jednorazowe przejście z 3D na film (bez zmiany preferencji). */
const fallBackToVideo = (reason: string): void => {
  fallenBack = true;
  runtime.fallbackReason = reason;
  if (videoAvailable()) {
    destroy3d();
    buildVideo();
  } else {
    // Bez przezroczystego filmu (Safari) zostaje sam obraz Karalinki.
    destroy3d(true);
    if (poster) poster.hidden = false;
    runtime.mode = poster ? 'poster' : 'off';
  }
  emitState();
};

const onK3dState = (ev: CustomEvent<KaralinkaState>): void => {
  const d = ev.detail;
  // W rajstopach nie ma zakolanówek: zapisane położenie ściągaczy zostaje na powrót do innych strojów.
  if (d.wardrobe?.hosiery !== 'tights') rememberStockings(d);
  runtime.state = d;
  if (poster) poster.hidden = d.status === 'ready' || d.status === 'off';
  if (d.fallback) {
    fallBackToVideo(d.reason || d.message || 'Model 3D nie działa na tym urządzeniu.');
    return;
  }
  runtime.mode = d.status === 'off' ? 'off' : '3d';
  if (d.status === 'ready') {
    const el = ev.currentTarget as KaralinkaElement | null;
    if (runtime.outfitSupported === null && el) runtime.outfitSupported = typeof el.dress === 'function';
    if (!d.dressing && d.outfit !== undefined) {
      if (d.outfitError) {
        if (requestedOutfit && d.outfit !== requestedOutfit) outfitFailed();
      } else if (d.outfit === requestedOutfit) {
        confirmedOutfit = requestedOutfit;
        runtime.outfitError = '';
      }
    }
    if (pendingLoop && el) {
      const loop = pendingLoop;
      pendingLoop = null;
      if (d.clip !== loop) el.play(loop);
    } else if (isLoop(d.clip)) {
      savePose(d.clip);
      if (el) playPendingReaction(el);
    }
  }
  emitState();
};

const mount3d = async (quality: MascotQuality, retest = false): Promise<void> => {
  const outfit = effectiveMascotOutfit(getPrefs());
  if (k3d) {
    if (k3d.quality !== quality) k3d.quality = quality; // w miejscu: bez nowego pobrania
    dressK3d(k3d, outfit);
    applyWidth(width);
    return;
  }
  if (mounting) return;
  mounting = true;
  const seq = ++mountSeq;
  let manifest: KaralinkaManifest;
  try {
    manifest = await loadManifest();
  } catch {
    if (seq === mountSeq) fallBackToVideo(REASON_TEXT.manifest);
    return;
  }
  if (seq !== mountSeq) return;
  // Obraz startowy w tym samym stroju, w którym wystartuje model (bez przeskoku z klasycznego).
  showPoster(outfit === 'christmas' ? (manifest.posters?.christmas?.url ?? manifest.poster.url) : manifest.poster.url);
  setMode('poster');
  await afterPageRendered();
  if (seq !== mountSeq) return;
  try {
    await loadPlayer(manifest.player.url);
  } catch {
    if (seq === mountSeq) fallBackToVideo(REASON_TEXT.script);
    return;
  }
  if (seq !== mountSeq) return;

  const model = manifest.models[manifest.qualities[quality]?.model ?? manifest.qualities.auto.model];
  const el = document.createElement('karalinka-3d');
  el.className = 'mascot mascot3d';
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('version', manifest.version);
  el.setAttribute('src', model.url);
  const pose = readPose();
  const supportsStockings = typeof el.flushStockings === 'function';
  if (supportsStockings) restoreStockings(el);
  pendingLoop = !supportsStockings && pose === 'Dance' ? 'Dance' : null;
  el.setAttribute('start', pendingLoop ? 'Revue' : pose);
  el.setAttribute('quality', quality);
  // Bez atrybutu odtwarzacz zakłada strój klasyczny.
  el.setAttribute('outfit', outfit);
  requestedOutfit = outfit;
  confirmedOutfit = null;
  runtime.outfitError = '';
  el.setAttribute('width', String(width));
  el.style.setProperty('--mascot-w', `${width}px`);
  if (retest) el.setAttribute('disabled', '');
  const events = new AbortController();
  // Odbiornik przed wstawieniem: przy zapamiętanej decyzji „film” zdarzenie przychodzi już w append.
  el.addEventListener('karalinka-state', onK3dState, { signal: events.signal });
  k3d = el;
  k3dEvents = events;
  mounting = false;
  document.body.append(el);
  if (!el.isConnected || k3d !== el) return; // przejście awaryjne już podczas append
  if (retest) {
    el.retest();
    el.removeAttribute('disabled');
  }
};

/**
 * Ponowny test 3D (przycisk w ustawieniach po przejściu na film albo obniżeniu jakości):
 * czyści decyzję automatyki i uruchamia model od nowa.
 */
export const retestMascot3d = (): void => {
  fallenBack = false;
  runtime.fallbackReason = '';
  runtime.state = null;
  if (k3d) {
    k3d.retest();
    emitState();
    return;
  }
  destroyVideo();
  destroy3d();
  if (canShowAny() && getPrefs().mascotVariant === '3d') void mount3d(getPrefs().mascotQuality, true);
  emitState();
};

// ---------------------------------------------------------------------------------------------
// Wspólne

const applyWidth = (px: number): void => {
  width = px;
  for (const node of [videoRoot, poster, k3d]) node?.style.setProperty('--mascot-w', `${px}px`);
  k3d?.setAttribute('width', String(Math.min(480, Math.max(120, Math.round(px)))));
  pickSource();
};

const destroyAll = (): void => {
  destroyVideo();
  destroy3d();
  runtime.state = null;
  setMode('off');
};

const sync = (): void => {
  const prefs = getPrefs();
  width = prefs.mascotWidth;
  if (!canShowAny()) {
    destroyAll();
    return;
  }
  const want3d = prefs.mascotVariant === '3d' && !fallenBack;
  if (want3d) {
    destroyVideo();
    if (document.visibilityState === 'visible') void mount3d(prefs.mascotQuality);
    // W ukrytej karcie montujemy dopiero po jej pokazaniu (visibilitychange).
    return;
  }
  // Film: wybrany w ustawieniach albo po przejściu awaryjnym. Bez żadnych zasobów 3D.
  if (prefs.mascotVariant === 'video') destroy3d();
  if (videoAvailable()) {
    if (!poster || prefs.mascotVariant === 'video') removePoster();
    buildVideo();
    applyWidth(width);
  } else if (prefs.mascotVariant === 'video') {
    destroyVideo();
    setMode('off');
  }
};

const watchThemeLink = (): void => {
  const link = document.getElementById('theme-css') as HTMLLinkElement | null;
  if (!link) return;
  // Zmiana href w switchTheme ładuje nowy arkusz; "load" przychodzi po każdej podmianie.
  link.addEventListener('load', () => pickSource());
};

export const initMascot = (): void => {
  if (!isBoardView()) return;
  sync();
  watchThemeLink();
  window.addEventListener(EVENTS.PREFS_CHANGED, sync);
  window.addEventListener(MASCOT_REACT_EVENT, onMascotReact);
  window.addEventListener(EVENTS.OWN_POST_SENT, onOwnPostSent);
  window.matchMedia(DESKTOP_QUERY).addEventListener('change', sync);
  window.matchMedia(REDUCED_MOTION_QUERY).addEventListener('change', sync);
  window.addEventListener(MASCOT_PREVIEW_EVENT, (e) => {
    const px = (e as CustomEvent<number>).detail;
    if (typeof px === 'number' && Number.isFinite(px)) applyWidth(px);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !k3d && !mounting && !videoRoot) sync();
    if (!video) return;
    if (document.visibilityState === 'visible') void video.play().catch(() => undefined);
    else video.pause();
  });
};
