/**
 * Obsługa mediów: rozwijanie inline obrazków i wideo, przycisk rozwijania wszystkich obrazów oraz Lightbox.
 */
import { el, isSafeUrl } from '../core/dom';
import { getPrefs } from '../core/storage';
import { EVENTS } from '../core/types';
import { bindTouchZoom } from './touchZoom';

interface MediaItem {
  url: string;
  isVideo: boolean;
  filename: string;
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv)(?:[?#].*)?$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:[?#].*)?$/i;

// Głośność wideo wspólna dla wszystkich odtwarzaczy (inline, podgląd, Lightbox).
const VOLUME_KEY = 'mutsuba_video_volume';

const readStoredVolume = (): { volume: number; muted: boolean } | null => {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return null;
    const v = (raw as { volume?: unknown }).volume;
    const m = (raw as { muted?: unknown }).muted;
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    return { volume: Math.min(1, Math.max(0, v)), muted: m === true };
  } catch {
    return null;
  }
};

const applyStoredVolume = (video: HTMLVideoElement): void => {
  const stored = readStoredVolume();
  if (!stored) return;
  video.volume = stored.volume;
  video.muted = stored.muted;
};

const initVolumeMemory = (): void => {
  // volumechange nie bubbluje — łapiemy w fazie capture z całego dokumentu.
  document.addEventListener(
    'volumechange',
    (e) => {
      const video = e.target;
      if (!(video instanceof HTMLVideoElement)) return;
      try {
        localStorage.setItem(
          VOLUME_KEY,
          JSON.stringify({ volume: video.volume, muted: video.muted })
        );
      } catch {
        /* brak miejsca / tryb prywatny */
      }
    },
    true
  );
};

/** Ile ms bez dotyku, zanim pasek odtwarzacza w podglądzie zostanie odświeżony (telefon). */
const PREVIEW_CONTROLS_RESET_MS = 3500;

const isVideoThumb = (thumb: HTMLAnchorElement): boolean =>
  thumb.classList.contains('video') || VIDEO_EXT_RE.test(thumb.href);

const collectAllMediaItems = (): MediaItem[] => {
  const thumbs = document.querySelectorAll<HTMLAnchorElement>('.fileThumb');
  const items: MediaItem[] = [];
  for (const thumb of thumbs) {
    const url = thumb.getAttribute('href') ?? '';
    if (!url || !isSafeUrl(url)) continue;
    const isVideo = isVideoThumb(thumb);
    if (!isVideo && !IMAGE_EXT_RE.test(url) && !thumb.querySelector('img')) {
      continue;
    }
    const fileBox = thumb.closest('.file');
    const filename =
      fileBox?.querySelector('.fileText a')?.textContent?.trim() ?? 'Załącznik';
    items.push({ url, isVideo, filename });
  }
  return items;
};

let lbOverlay: HTMLElement | null = null;
let lbStage: HTMLElement | null = null;
let lbCaption: HTMLElement | null = null;
let lbItems: MediaItem[] = [];
let lbIndex = 0;
let lbZoom = 1;
let lbPanX = 0;
let lbPanY = 0;

const updateLightboxTransform = (): void => {
  if (!lbStage) return;
  if (lbZoom <= 1) {
    lbPanX = 0;
    lbPanY = 0;
  }
  const media = lbStage.querySelector<HTMLElement>('img, video');
  if (media) {
    media.style.transform = `translate(${lbPanX.toFixed(1)}px, ${lbPanY.toFixed(1)}px) scale(${lbZoom.toFixed(3)})`;
  }
  if (lbCaption && lbItems[lbIndex]) {
    const item = lbItems[lbIndex];
    lbCaption.textContent = `${lbIndex + 1}/${lbItems.length} — ${
      item.filename
    } (${Math.round(lbZoom * 100)}%)`;
  }
};

const pauseAllInlineVideos = (): void => {
  const videos = document.querySelectorAll<HTMLVideoElement>('video.expandedVideo');
  for (const video of videos) {
    if (!video.paused) {
      video.pause();
    }
  }
};

const renderLightboxItem = (): void => {
  if (!lbStage || lbItems.length === 0) return;
  pauseAllInlineVideos();
  lbZoom = 1;
  lbStage.replaceChildren();
  const item = lbItems[lbIndex];
  if (item.isVideo) {
    const video = el('video', {
      src: item.url,
      controls: true,
      autoplay: true,
      loop: true,
      playsinline: true,
    });
    applyStoredVolume(video);
    lbStage.appendChild(video);
  } else {
    const img = el('img', { src: item.url, alt: item.filename });
    img.addEventListener('click', (e) => {
      e.stopPropagation();
      lbZoom = e.shiftKey ? (lbZoom >= 3.9 ? 1 : 4) : lbZoom > 1 ? 1 : 2;
      updateLightboxTransform();
    });
    lbStage.appendChild(img);
  }
  updateLightboxTransform();
};

const closeLightbox = (): void => {
  if (!lbOverlay) return;
  lbOverlay.classList.remove('open');
  if (lbStage) {
    const v = lbStage.querySelector('video');
    if (v) v.pause();
    lbStage.replaceChildren();
  }
};

const stepLightbox = (delta: number): void => {
  if (lbItems.length === 0) return;
  lbIndex = (lbIndex + delta + lbItems.length) % lbItems.length;
  renderLightboxItem();
};

const ensureLightbox = (): void => {
  if (lbOverlay) return;

  lbCaption = el('span');
  const zoom4Btn = el('button', { type: 'button' }, '4x');
  const resetBtn = el('button', { type: 'button' }, '1:1');
  const closeBtn = el('button', { type: 'button' }, 'Zamknij (ESC)');
  const prevBtn = el(
    'button',
    { type: 'button', class: 'lbNavBtn lbPrev', 'aria-label': 'Poprzedni' },
    '‹'
  );
  const nextBtn = el(
    'button',
    { type: 'button', class: 'lbNavBtn lbNext', 'aria-label': 'Następny' },
    '›'
  );
  lbStage = el('div', { class: 'lbStage' });

  lbOverlay = el(
    'div',
    { id: 'mutsuba-lightbox', role: 'dialog', 'aria-modal': 'true' },
    el('div', { class: 'lbToolbar' }, lbCaption, zoom4Btn, resetBtn, closeBtn),
    prevBtn,
    lbStage,
    nextBtn
  );

  zoom4Btn.addEventListener('click', () => {
    lbZoom = lbZoom >= 3.9 ? 1 : 4;
    updateLightboxTransform();
  });
  resetBtn.addEventListener('click', () => {
    lbZoom = 1;
    updateLightboxTransform();
  });
  closeBtn.addEventListener('click', closeLightbox);
  prevBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    stepLightbox(-1);
  });
  nextBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    stepLightbox(1);
  });

  lbStage.addEventListener('click', (e) => {
    if (e.target === lbStage) closeLightbox();
  });

  // Telefon: dwa palce przybliżają, jeden przesuwa przybliżony obraz;
  // bez przybliżenia przesunięcie w bok przełącza na poprzedni/następny plik.
  const lbMedia = (): HTMLElement | null => lbStage?.querySelector<HTMLElement>('img, video') ?? null;
  bindTouchZoom(lbStage, {
    canPan: (_x, y) => {
      const v = lbStage?.querySelector('video');
      if (!v) return true;
      return v.getBoundingClientRect().bottom - y > PREVIEW_VIDEO_CONTROLS_GUARD_PX;
    },
    onStart: () => {
      const m = lbMedia();
      if (m) m.style.transition = 'none';
    },
    onPinch: (ratio, cx, cy) => {
      const m = lbMedia();
      if (!m) return;
      const z = lbZoom;
      const nz = Math.min(8, Math.max(1, z * ratio));
      const r = m.getBoundingClientRect();
      const k = 1 - nz / z;
      lbPanX += (cx - (r.left + r.width / 2)) * k;
      lbPanY += (cy - (r.top + r.height / 2)) * k;
      lbZoom = nz;
      updateLightboxTransform();
    },
    onPan: (dx, dy) => {
      if (lbZoom <= 1) return;
      lbPanX += dx;
      lbPanY += dy;
      updateLightboxTransform();
    },
    onEnd: (moved, totalDx, totalDy) => {
      const m = lbMedia();
      if (m) m.style.transition = '';
      if (moved && lbZoom <= 1.01 && Math.abs(totalDx) > 60 && Math.abs(totalDx) > Math.abs(totalDy) * 1.5) {
        stepLightbox(totalDx < 0 ? 1 : -1);
      }
    },
  });

  lbOverlay.addEventListener(
    'wheel',
    (e) => {
      if (!lbOverlay?.classList.contains('open')) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.25 : -0.25;
      lbZoom = Math.min(6, Math.max(0.5, lbZoom + step));
      updateLightboxTransform();
    },
    { passive: false }
  );

  document.addEventListener('keydown', (e) => {
    if (!lbOverlay?.classList.contains('open')) return;
    if (e.key === 'Escape') {
      closeLightbox();
    } else if (e.key === 'ArrowLeft') {
      stepLightbox(-1);
    } else if (e.key === 'ArrowRight') {
      stepLightbox(1);
    } else if (e.key === 'Shift') {
      lbZoom = lbZoom >= 3.9 ? 1 : 4;
      updateLightboxTransform();
    }
  });

  document.body.appendChild(lbOverlay);
};

export const openLightboxForUrl = (targetUrl: string): void => {
  closeImagePreview();
  pauseAllInlineVideos();
  ensureLightbox();
  lbItems = collectAllMediaItems();
  const idx = lbItems.findIndex((it) => it.url === targetUrl);
  lbIndex = idx >= 0 ? idx : 0;
  if (lbItems.length === 0) return;
  lbOverlay?.classList.add('open');
  renderLightboxItem();
};

/** Ikonka przycisku Lightbox (galeria: duże zdjęcie między mniejszymi); to samo co w post_partial.html. */
const LIGHTBOX_ICON_SVG =
  '<svg viewBox="0 0 34 14" aria-hidden="true" focusable="false"><rect x="1" y="3.5" width="7" height="7" rx="1" opacity=".55"/><rect x="26" y="3.5" width="7" height="7" rx="1" opacity=".55"/><rect x="10" y="1" width="14" height="12" rx="1.5"/><path d="M12 11l3.5-4 2.5 2.5 1.5-1.5 3 3"/><circle cx="20" cy="4.6" r="1.1" class="lbDot"/></svg>';

// Tryb Image Preview ze starej Mitsuby (pływające okno z zoomem kółkiem i przeciąganiem)
const PREVIEW_SCROLL_SPEED = 80;
const PREVIEW_VIDEO_CONTROLS_GUARD_PX = 48;

let previewBg: HTMLElement | null = null;
let previewWin: HTMLElement | null = null;
let previewImg: HTMLImageElement | null = null;
let previewVideo: HTMLVideoElement | null = null;
let previewDragShield: HTMLElement | null = null;
let previewOpen = false;
let previewIsVideo = false;
let previewWidth = 0;
let previewHeight = 0;
let previewGreaterDim: 'width' | 'height' = 'width';
let previewMinGreaterDim = 200;
let previewPosX = 0;
let previewPosY = 0;
let previewBorderThickness = 3;
let previewMoveMode = false;
let previewDragOffsetX = 0;
let previewDragOffsetY = 0;
let previewDownX = 0;
let previewDownY = 0;
let previewDidDrag = false;
let previewHasUserTransformed = false;
let previewActiveUrl = '';

const applyPreviewGeometry = (): void => {
  if (!previewWin) return;
  const mediaEl = previewIsVideo ? previewVideo : previewImg;
  if (mediaEl) {
    mediaEl.style.width = `${Math.round(previewWidth)}px`;
    mediaEl.style.height = `${Math.round(previewHeight)}px`;
  }
  previewWin.style.marginLeft = `${Math.round(previewPosX)}px`;
  previewWin.style.marginTop = `${Math.round(previewPosY)}px`;
};

const setPreviewMoveMode = (active: boolean): void => {
  previewMoveMode = active;
  if (previewWin) {
    previewWin.classList.toggle('is-dragging', active);
    previewWin.style.cursor = active ? 'all-scroll' : 'auto';
  }
};

const closeImagePreview = (): void => {
  if (!previewOpen) return;
  previewOpen = false;
  previewActiveUrl = '';
  previewDidDrag = false;
  setPreviewMoveMode(false);
  if (previewDragShield) previewDragShield.style.display = 'none';
  if (previewWin) previewWin.style.display = 'none';
  if (previewBg) previewBg.style.display = 'none';
  if (previewImg) {
    previewImg.style.display = 'none';
    previewImg.removeAttribute('src');
  }
  if (previewVideo) {
    if (!previewVideo.paused) {
      previewVideo.pause();
    }
    previewVideo.style.display = 'none';
    previewVideo.removeAttribute('src');
    previewVideo.load();
  }
};

const resetImagePreviewWindow = (
  natWidth: number,
  natHeight: number,
  isVideo: boolean
): void => {
  if (!previewWin || !previewBg) return;
  previewIsVideo = isVideo;
  if (previewImg) previewImg.style.display = isVideo ? 'none' : 'block';
  if (previewVideo) previewVideo.style.display = isVideo ? 'block' : 'none';
  if (previewDragShield) previewDragShield.style.display = isVideo ? 'block' : 'none';

  previewWin.style.display = 'block';
  previewBg.style.display = 'block';

  previewBorderThickness =
    parseInt(window.getComputedStyle(previewWin).borderTopWidth, 10) || 3;

  const safeW = natWidth > 0 ? natWidth : 640;
  const safeH = natHeight > 0 ? natHeight : 480;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = document.documentElement.clientHeight || window.innerHeight;

  let w = safeW;
  let h = safeH;
  previewGreaterDim = w >= h ? 'width' : 'height';

  if (w >= vw) {
    w = Math.max(120, vw - 2 * previewBorderThickness);
    h = (w * safeH) / safeW;
  }
  if (h > vh) {
    h = Math.max(120, vh - 2 * previewBorderThickness);
    w = (h * safeW) / safeH;
  }

  previewMinGreaterDim = Math.min(200, Math.max(w, h));
  previewWidth = w;
  previewHeight = h;
  previewPosX = vw / 2 - w / 2 - previewBorderThickness;
  previewPosY = vh / 2 - h / 2 - previewBorderThickness;
  setPreviewMoveMode(false);
  applyPreviewGeometry();
};

const parseDimensionsFromFileBox = (
  fileBox: HTMLElement | null,
  thumb: HTMLAnchorElement
): { width: number; height: number; exact: boolean } => {
  const fileText = fileBox?.querySelector('.fileText')?.textContent ?? '';
  const match = /\b(\d+)\s*x\s*(\d+)\b/.exec(fileText);
  if (match) {
    const w = parseInt(match[1], 10);
    const h = parseInt(match[2], 10);
    if (w > 0 && h > 0) {
      return { width: w, height: h, exact: true };
    }
  }
  const thumbImg = thumb.querySelector('img');
  if (thumbImg) {
    const tw = thumbImg.naturalWidth || thumbImg.width || 0;
    const th = thumbImg.naturalHeight || thumbImg.height || 0;
    if (tw > 0 && th > 0) {
      return { width: tw, height: th, exact: false };
    }
  }
  return { width: 640, height: 480, exact: false };
};

const ensureImagePreview = (): void => {
  if (previewWin && previewBg) return;

  previewBg = el('div', { id: 'imagePreviewBg', style: 'display:none;' });
  previewImg = el('img', {
    alt: 'Podgląd obrazu',
    draggable: false,
    style: 'display:none;',
  });
  previewVideo = el('video', {
    id: 'imagePreviewPlayer',
    controls: true,
    autoplay: true,
    loop: true,
    playsinline: true,
    draggable: false,
    style: 'display:none;',
  });
  previewDragShield = el('div', {
    class: 'imagePreviewDragShield',
    'aria-hidden': 'true',
    style: 'display:none;',
  });
  // Bez przycisku zamykania: podgląd zamyka kliknięcie poza nim, dwuklik / podwójne
  // tapnięcie na nim albo ESC.
  previewWin = el(
    'div',
    { id: 'imagePreview', style: 'display:none;', title: 'Zamknij: kliknij obok, dwuklik albo ESC' },
    previewImg,
    previewVideo,
    previewDragShield
  );

  previewBg.addEventListener('click', () => {
    closeImagePreview();
  });

  previewWin.addEventListener('dragstart', (e) => {
    e.preventDefault();
  });

  previewDragShield.addEventListener('click', (e) => {
    if (previewDidDrag) {
      previewDidDrag = false;
      e.preventDefault();
      return;
    }
    if (previewIsVideo && previewVideo) {
      if (previewVideo.paused) {
        void previewVideo.play().catch(() => {});
      } else {
        previewVideo.pause();
      }
    }
  });

  previewWin.addEventListener(
    'wheel',
    (e) => {
      if (!previewOpen || !previewWin || previewWidth <= 0 || previewHeight <= 0) {
        return;
      }
      e.preventDefault();

      // Przewijanie w bok (touchpad, odchylane kółko) przesuwa okno zamiast przybliżać —
      // wcześniej deltaY = 0 dawało zawsze „przybliż”, więc w bok nie dało się go ruszyć.
      // Shift+kółko w Firefoksie/Chrome też przychodzi jako deltaX: to nadal szybki zoom.
      const lineK = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      if (!e.shiftKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        previewHasUserTransformed = true;
        previewPosX -= e.deltaX * lineK;
        applyPreviewGeometry();
        return;
      }
      const zoomDelta = e.deltaY !== 0 ? e.deltaY : e.deltaX;
      if (zoomDelta === 0) return;
      previewHasUserTransformed = true;

      const dir = zoomDelta > 0 ? -1 : 1;
      const oldW = previewWidth;
      const oldH = previewHeight;
      const scaleFactor =
        oldW > window.innerWidth ? oldW / window.innerWidth : 1;
      const deltaW =
        dir * scaleFactor * PREVIEW_SCROLL_SPEED * (e.shiftKey ? 4 : 1);
      const newW = oldW + deltaW;
      const newH = oldH + deltaW * (oldH / oldW);

      const nextGreater = previewGreaterDim === 'width' ? newW : newH;
      if (dir === -1 && nextGreater < previewMinGreaterDim) {
        return;
      }

      const rect = previewWin.getBoundingClientRect();
      const localX = Math.max(
        0,
        Math.min(oldW, e.clientX - rect.left - previewBorderThickness)
      );
      const localY = Math.max(
        0,
        Math.min(oldH, e.clientY - rect.top - previewBorderThickness)
      );

      const shiftX = (newW - oldW) * (localX / oldW);
      const shiftY = (newH - oldH) * (localY / oldH);

      previewWidth = newW;
      previewHeight = newH;
      previewPosX -= shiftX;
      previewPosY -= shiftY;

      if (previewMoveMode) {
        previewDragOffsetX += shiftX;
        previewDragOffsetY += shiftY;
      }

      applyPreviewGeometry();
    },
    { passive: false }
  );

  // Telefon: dwa palce przybliżają okno podglądu wokół środka gestu, jeden przesuwa.
  const inVideoControls = (y: number): boolean => {
    if (!previewIsVideo || !previewWin) return false;
    const rect = previewWin.getBoundingClientRect();
    return rect.bottom - previewBorderThickness - y <= PREVIEW_VIDEO_CONTROLS_GUARD_PX;
  };
  bindTouchZoom(previewWin, {
    canPan: (_x, y, target) => {
      const t = target instanceof Element ? target : null;
      return !t?.closest('.imagePreviewCloseBtn') && !inVideoControls(y);
    },
    // Podwójne tapnięcie zamyka podgląd (jak dwuklik myszą; przycisku zamykania już nie ma).
    onDoubleTap: () => closeImagePreview(),
    onPinch: (ratio, cx, cy) => {
      if (!previewOpen || !previewWin || previewWidth <= 0 || previewHeight <= 0) return;
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const oldW = previewWidth;
      const oldH = previewHeight;
      let newW = oldW * ratio;
      const maxW = Math.max(vw, oldW) * 8;
      if (newW > maxW) newW = maxW;
      let newH = (newW * oldH) / oldW;
      const greater = previewGreaterDim === 'width' ? newW : newH;
      if (greater < previewMinGreaterDim) {
        const k = previewMinGreaterDim / greater;
        newW *= k;
        newH *= k;
      }
      const localX = cx - previewPosX - previewBorderThickness;
      const localY = cy - previewPosY - previewBorderThickness;
      previewPosX -= (newW - oldW) * (localX / oldW);
      previewPosY -= (newH - oldH) * (localY / oldH);
      previewWidth = newW;
      previewHeight = newH;
      previewHasUserTransformed = true;
      applyPreviewGeometry();
    },
    onPan: (dx, dy) => {
      if (!previewOpen) return;
      previewPosX += dx;
      previewPosY += dy;
      previewHasUserTransformed = true;
      applyPreviewGeometry();
    },
  });

  // Prawy klik na filmiku: warstwa do przeciągania na chwilę przepuszcza kursor, żeby
  // menu kontekstowe było menu odtwarzacza (prędkość, pętla, pełny ekran), a nie pustego diva.
  let shieldRestoreTimer = 0;
  const restoreShield = (): void => {
    window.clearTimeout(shieldRestoreTimer);
    if (previewDragShield) previewDragShield.style.pointerEvents = '';
  };
  previewDragShield.addEventListener('mousedown', (e) => {
    if (e.button !== 2 || !previewDragShield) return;
    previewDragShield.style.pointerEvents = 'none';
    window.clearTimeout(shieldRestoreTimer);
    shieldRestoreTimer = window.setTimeout(restoreShield, 1500);
  });
  previewWin.addEventListener('contextmenu', () => {
    window.clearTimeout(shieldRestoreTimer);
    shieldRestoreTimer = window.setTimeout(restoreShield, 0);
  });

  // Stuknięcie palcem generuje też mousedown/dblclick — te obsługuje już kod dotykowy
  // (bindTouchZoom), a przeciąganie myszą zablokowałoby odtwarzaczowi chowanie paska.
  let previewTouchAt = 0;
  previewWin.addEventListener('touchstart', () => {
    previewTouchAt = Date.now();
  }, { passive: true, capture: true });
  const fromTouch = (): boolean => Date.now() - previewTouchAt < 1000;

  // Chrome na Androidzie traktuje stuknięcie jak ruch myszy i zostawia „kursor” nad paskiem
  // odtwarzacza — wtedy pasek potrafi nie zniknąć. Po kilku sekundach bez dotyku, gdy film
  // leci, chowamy pasek sami (zdejmując controls).
  let controlsResetTimer = 0;
  const scheduleControlsReset = (): void => {
    window.clearTimeout(controlsResetTimer);
    controlsResetTimer = window.setTimeout(() => {
      const v = previewVideo;
      if (!previewOpen || !previewIsVideo || !v || v.paused || v.ended || v.seeking) return;
      if (document.fullscreenElement) return;
      // Samo zdjęcie atrybutu chowa pasek; przywrócenie go od razu na Androidzie pokazuje
      // pasek z powrotem, więc wraca dopiero przy następnym stuknięciu w film.
      // Bez paska Chrome dokłada w rogu własny przycisk Chromecasta — na ten czas go wyłączamy.
      v.disableRemotePlayback = true;
      v.controls = false;
    }, PREVIEW_CONTROLS_RESET_MS);
  };
  // Stuknięcie w film bez paska: pokazujemy pasek, jak zrobiłby to odtwarzacz. Po obsłużeniu
  // kliknięcia (setTimeout), żeby to samo stuknięcie nie schowało go od razu z powrotem.
  previewWin.addEventListener('click', () => {
    const v = previewVideo;
    if (!previewIsVideo || !v || v.controls) return;
    window.setTimeout(() => {
      v.controls = true;
      v.disableRemotePlayback = false;
    }, 0);
  });
  previewWin.addEventListener('touchstart', () => window.clearTimeout(controlsResetTimer), { passive: true });
  previewWin.addEventListener('touchend', (e) => {
    if (previewIsVideo && e.touches.length === 0) scheduleControlsReset();
  }, { passive: true });
  // Stuknięcia w samą oś czasu przeglądarka potrafi zatrzymać w odtwarzaczu (strona nie dostaje
  // ani touchend, ani pointerup) — wtedy sygnałem jest samo przewinięcie filmu. Zapętlenie też
  // zgłasza seeked, ale to nie interakcja: pomijamy przeskok z końca na początek.
  let lastPreviewTime = 0;
  let loopSeek = false;
  previewVideo.addEventListener('timeupdate', () => {
    if (previewVideo) lastPreviewTime = previewVideo.currentTime;
  });
  previewVideo.addEventListener('seeking', () => {
    const v = previewVideo;
    loopSeek = Boolean(v && v.currentTime < 0.5 && v.duration > 0 && lastPreviewTime > v.duration - 1);
  });
  previewVideo.addEventListener('seeked', () => {
    if (previewOpen && previewIsVideo && !loopSeek && isTouchDevice()) scheduleControlsReset();
  });

  previewWin.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !previewWin) return;
    if (fromTouch()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('.imagePreviewCloseBtn')) return;

    const onShield = Boolean(target?.closest('.imagePreviewDragShield'));
    if (previewIsVideo && !onShield) {
      const rect = previewWin.getBoundingClientRect();
      const localY = e.clientY - rect.top - previewBorderThickness;
      const contentH = rect.height - 2 * previewBorderThickness;
      if (contentH - localY <= PREVIEW_VIDEO_CONTROLS_GUARD_PX) {
        return;
      }
    }

    e.preventDefault();
    previewDownX = e.clientX;
    previewDownY = e.clientY;
    previewDidDrag = false;
    previewDragOffsetX = e.clientX - previewPosX - previewBorderThickness;
    previewDragOffsetY = e.clientY - previewPosY - previewBorderThickness;
    setPreviewMoveMode(true);
  });

  previewWin.addEventListener('dblclick', (e) => {
    if (fromTouch()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('.imagePreviewCloseBtn')) return;
    const onShield = Boolean(target?.closest('.imagePreviewDragShield'));
    if (previewIsVideo && previewWin && !onShield) {
      const rect = previewWin.getBoundingClientRect();
      const localY = e.clientY - rect.top - previewBorderThickness;
      const contentH = rect.height - 2 * previewBorderThickness;
      if (contentH - localY <= PREVIEW_VIDEO_CONTROLS_GUARD_PX) {
        return;
      }
    }
    e.preventDefault();
    closeImagePreview();
  });

  window.addEventListener('mousemove', (e) => {
    if (!previewMoveMode || !previewOpen) return;
    if (
      !previewDidDrag &&
      (Math.abs(e.clientX - previewDownX) > 4 ||
        Math.abs(e.clientY - previewDownY) > 4)
    ) {
      previewDidDrag = true;
    }
    previewHasUserTransformed = true;
    previewPosX = e.clientX - previewDragOffsetX - previewBorderThickness;
    previewPosY = e.clientY - previewDragOffsetY - previewBorderThickness;
    applyPreviewGeometry();
  });

  window.addEventListener('mouseup', () => {
    if (!previewMoveMode) return;
    setPreviewMoveMode(false);
  });

  window.addEventListener('blur', () => {
    if (!previewMoveMode) return;
    setPreviewMoveMode(false);
  });

  document.addEventListener('keydown', (e) => {
    if (previewOpen && e.key === 'Escape') {
      closeImagePreview();
    }
  });

  previewImg.addEventListener('load', () => {
    if (!previewOpen || previewIsVideo || !previewImg) return;
    if (previewActiveUrl && previewImg.getAttribute('src') !== previewActiveUrl) {
      return;
    }
    if (previewHasUserTransformed) return;
    const nw = previewImg.naturalWidth;
    const nh = previewImg.naturalHeight;
    if (nw > 0 && nh > 0) {
      resetImagePreviewWindow(nw, nh, false);
    }
  });

  previewVideo.addEventListener('loadedmetadata', () => {
    if (!previewOpen || !previewIsVideo || !previewVideo) return;
    if (previewActiveUrl && previewVideo.getAttribute('src') !== previewActiveUrl) {
      return;
    }
    if (previewHasUserTransformed) return;
    const vw = previewVideo.videoWidth;
    const vh = previewVideo.videoHeight;
    if (vw > 0 && vh > 0) {
      resetImagePreviewWindow(vw, vh, true);
    }
  });

  document.body.appendChild(previewBg);
  document.body.appendChild(previewWin);
};

const openImagePreview = (
  fileBox: HTMLElement | null,
  thumb: HTMLAnchorElement
): void => {
  const url = thumb.getAttribute('href') ?? '';
  if (!url || !isSafeUrl(url)) return;
  pauseAllInlineVideos();
  ensureImagePreview();
  if (!previewImg || !previewVideo) return;

  const isVideo = isVideoThumb(thumb);
  const dims = parseDimensionsFromFileBox(fileBox, thumb);

  previewOpen = true;
  previewActiveUrl = url;
  previewHasUserTransformed = false;

  if (isVideo) {
    previewImg.style.display = 'none';
    previewImg.removeAttribute('src');
    applyStoredVolume(previewVideo);
    previewVideo.controls = true;
    previewVideo.disableRemotePlayback = false;
    previewVideo.src = url;
  } else {
    if (!previewVideo.paused) previewVideo.pause();
    previewVideo.style.display = 'none';
    previewVideo.removeAttribute('src');
    previewVideo.load();
    previewImg.src = url;
  }

  resetImagePreviewWindow(dims.width, dims.height, isVideo);
};

let videoPauseObserver: IntersectionObserver | null = null;
let videoUnloadObserver: IntersectionObserver | null = null;

const unobserveExpandedVideo = (video: HTMLVideoElement): void => {
  videoPauseObserver?.unobserve(video);
  videoUnloadObserver?.unobserve(video);
};

const releaseVideoElement = (video: HTMLVideoElement): void => {
  unobserveExpandedVideo(video);
  if (!video.paused) {
    video.pause();
  }
  video.removeAttribute('src');
  video.load();
};

/**
 * Bez pływającego okna (Image Preview) wideo rozwinięte w poście, które gra, nie jest
 * pauzowane ani zwalniane przy przewijaniu — użytkownik sam je włączył. Zatrzymane
 * wideo daleko poza ekranem nadal jest zwalniane (oszczędność pamięci).
 */
export const keepsPlayingOffscreen = (video: HTMLVideoElement): boolean =>
  !getPrefs().imagePreview && !video.paused && !video.ended;

const ensureVideoObservers = (): void => {
  if (typeof IntersectionObserver === 'undefined') return;

  if (!videoPauseObserver) {
    videoPauseObserver = new IntersectionObserver(
      (entries) => {
        if (!getPrefs().autoPauseMedia) return;
        for (const entry of entries) {
          if (entry.isIntersecting) continue;
          const video = entry.target as HTMLVideoElement;
          if (keepsPlayingOffscreen(video)) continue;
          if (!video.paused) {
            video.pause();
          }
        }
      },
      { rootMargin: '400px 0px' }
    );
  }

  if (!videoUnloadObserver) {
    videoUnloadObserver = new IntersectionObserver(
      (entries) => {
        if (!getPrefs().autoPauseMedia) return;
        for (const entry of entries) {
          if (entry.isIntersecting) continue;
          const video = entry.target as HTMLVideoElement;
          if (keepsPlayingOffscreen(video)) continue;
          const fileBox = video.closest<HTMLElement>('.file');
          if (fileBox) {
            collapseInlineMedia(fileBox);
          } else {
            releaseVideoElement(video);
          }
        }
      },
      { rootMargin: '1500px 0px' }
    );
  }
};

const observeExpandedVideo = (video: HTMLVideoElement): void => {
  ensureVideoObservers();
  videoPauseObserver?.observe(video);
  videoUnloadObserver?.observe(video);
  if (video.dataset.offscreenWatch === '1') return;
  video.dataset.offscreenWatch = '1';
  // Wideo zatrzymane poza ekranem: ponowna obserwacja od razu sprawdza jego położenie,
  // więc daleko poza ekranem zostanie zwolnione jak zwykle.
  video.addEventListener('pause', () => {
    if (!video.isConnected || !video.getAttribute('src')) return;
    unobserveExpandedVideo(video);
    videoPauseObserver?.observe(video);
    videoUnloadObserver?.observe(video);
  });
};

const collapseInlineMedia = (fileBox: HTMLElement): void => {
  const wrap = fileBox.querySelector<HTMLElement>('.expandedMediaWrap');
  const thumb = fileBox.querySelector<HTMLAnchorElement>('.fileThumb');
  if (wrap) {
    const vid = wrap.querySelector('video');
    if (vid) {
      releaseVideoElement(vid);
    }
    wrap.remove();
  }
  if (thumb) {
    thumb.style.display = '';
    thumb.dataset.expanded = '0';
  }
  const collapseBtn = fileBox.querySelector<HTMLElement>('.collapseMediaBtn');
  collapseBtn?.remove();
};

const isTouchDevice = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

/**
 * Telefon: rozwinięty w poście obrazek można przybliżać dwoma palcami w jego własnej ramce
 * (ramka ma stały rozmiar, obraz skaluje się w środku), więc strona dalej ma zablokowany
 * zoom. Przybliżony obraz przesuwa się jednym palcem; w 1× jeden palec przewija stronę.
 * Podwójne stuknięcie przybliżonego obrazu wraca do 1×.
 */
const bindInlinePinchZoom = (wrap: HTMLElement, img: HTMLImageElement): void => {
  let zoom = 1;
  let tx = 0;
  let ty = 0;
  wrap.classList.add('pinchZoomable');
  const clampPan = (): void => {
    const w = img.clientWidth;
    const h = img.clientHeight;
    tx = Math.min(0, Math.max(w - w * zoom, tx));
    ty = Math.min(0, Math.max(h - h * zoom, ty));
  };
  const apply = (): void => {
    if (zoom <= 1.01) {
      zoom = 1;
      tx = 0;
      ty = 0;
    }
    clampPan();
    img.style.transform = zoom === 1 ? '' : `translate(${tx.toFixed(1)}px, ${ty.toFixed(1)}px) scale(${zoom.toFixed(3)})`;
    wrap.classList.toggle('isZoomed', zoom > 1);
  };
  bindTouchZoom(wrap, {
    // W 1× jeden palec ma przewijać stronę — wtedy nie przejmujemy gestu.
    canPan: () => zoom > 1,
    onPinch: (ratio, cx, cy) => {
      const r = img.getBoundingClientRect();
      // Punkt pod palcami w układzie ramki (r to już przeskalowany obraz).
      const bx = r.left - tx;
      const by = r.top - ty;
      const px = cx - bx;
      const py = cy - by;
      const nz = Math.min(6, Math.max(1, zoom * ratio));
      tx = px - ((px - tx) / zoom) * nz;
      ty = py - ((py - ty) / zoom) * nz;
      zoom = nz;
      apply();
    },
    onPan: (dx, dy) => {
      if (zoom <= 1) return;
      tx += dx;
      ty += dy;
      apply();
    },
    onDoubleTap: () => {
      zoom = 1;
      apply();
    },
  });
};

const expandInlineMedia = (
  fileBox: HTMLElement,
  thumb: HTMLAnchorElement
): void => {
  const url = thumb.getAttribute('href') ?? '';
  if (!url || !isSafeUrl(url)) return;
  const isVideo = isVideoThumb(thumb);

  thumb.style.display = 'none';
  thumb.dataset.expanded = '1';

  const wrap = el('div', { class: 'expandedMediaWrap' });

  if (isVideo) {
    const video = el('video', {
      class: 'expandedVideo',
      src: url,
      controls: true,
      autoplay: true,
      loop: true,
      playsinline: true,
    });
    applyStoredVolume(video);
    wrap.appendChild(video);
    observeExpandedVideo(video);

    const fileInfo = fileBox.querySelector('.fileInfo');
    if (fileInfo && !fileInfo.querySelector('.collapseMediaBtn')) {
      const collapseBtn = el(
        'button',
        { type: 'button', class: 'inlineActionBtn collapseMediaBtn' },
        '[Zwiń wideo]'
      );
      collapseBtn.addEventListener('click', () => collapseInlineMedia(fileBox));
      fileInfo.appendChild(document.createTextNode(' '));
      fileInfo.appendChild(collapseBtn);
    }
  } else {
    const img = el('img', {
      src: url,
      alt: 'Rozwinięty obraz',
      draggable: false,
    });
    let didDrag = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startWidth = 0;

    const onMouseMove = (ev: MouseEvent): void => {
      if (!dragging) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        didDrag = true;
      }
      if (!didDrag) return;
      const nextWidth = Math.max(250, Math.round(startWidth + dx + dy * 0.5));
      img.style.maxWidth = 'none';
      img.style.width = `${nextWidth}px`;
      img.style.height = 'auto';
    };

    const onMouseUp = (): void => {
      if (!dragging) return;
      dragging = false;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    img.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !getPrefs().imageExpanderRES) return;
      e.preventDefault();
      dragging = true;
      didDrag = false;
      startX = e.clientX;
      startY = e.clientY;
      startWidth = img.getBoundingClientRect().width || img.naturalWidth || 250;
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    });

    img.addEventListener('dblclick', (e) => {
      e.preventDefault();
      collapseInlineMedia(fileBox);
    });

    img.addEventListener('click', (e) => {
      if (didDrag) {
        didDrag = false;
        e.preventDefault();
        return;
      }
      // Przybliżony palcami obrazek: stuknięcie go nie zwija (zwija dopiero po powrocie do 1×).
      if (wrap.classList.contains('isZoomed')) {
        e.preventDefault();
        return;
      }
      if (e.shiftKey && getPrefs().lightbox) {
        e.preventDefault();
        openLightboxForUrl(url);
        return;
      }
      collapseInlineMedia(fileBox);
    });
    if (isTouchDevice()) bindInlinePinchZoom(wrap, img);
    wrap.appendChild(img);
  }

  thumb.insertAdjacentElement('afterend', wrap);
};

/**
 * Obsługa miniatur w podglądzie posta (dymek po najechaniu na >>). Podgląd to kopia posta ze
 * strony (cloneNode kopiuje znaczniki „obsłużone”, ale nie same zdarzenia) albo post pobrany
 * z serwera — bez tego kliknięcie w miniaturę otwierało plik w nowej karcie.
 */
export const bindMediaInPreview = (root: HTMLElement): void => {
  for (const n of root.querySelectorAll<HTMLElement>('[data-media-bound], [data-lb-bound], [data-embed-bound]')) {
    delete n.dataset.mediaBound;
    delete n.dataset.lbBound;
    delete n.dataset.embedBound;
  }
  bindThumbElements(root);
};

const bindThumbElements = (root: ParentNode): void => {
  const thumbs = root.querySelectorAll<HTMLAnchorElement>('.fileThumb');
  for (const thumb of thumbs) {
    if (thumb.dataset.mediaBound === '1') continue;
    thumb.dataset.mediaBound = '1';

    const url = thumb.getAttribute('href') ?? '';
    if (!url || !isSafeUrl(url)) continue;

    const fileBox = thumb.closest<HTMLElement>('.file');
    const fileInfo = fileBox?.querySelector<HTMLElement>('.fileInfo');
    if (fileInfo) {
      let lbBtn = fileInfo.querySelector<HTMLButtonElement>('.lightboxTriggerBtn');
      if (!lbBtn) {
        lbBtn = el(
          'button',
          {
            type: 'button',
            class: 'inlineActionBtn lightboxTriggerBtn',
            title: 'Otwórz w Lightbox (Shift+klik)',
            'aria-label': 'Otwórz w Lightbox',
          }
        );
        lbBtn.innerHTML = LIGHTBOX_ICON_SVG;
        fileInfo.appendChild(document.createTextNode(' '));
        fileInfo.appendChild(lbBtn);
      }
      if (lbBtn.dataset.lbBound !== '1') {
        lbBtn.dataset.lbBound = '1';
        lbBtn.addEventListener('click', () => {
          if (getPrefs().lightbox) openLightboxForUrl(url);
        });
      }
    }

    thumb.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.button !== 0) return;
      e.preventDefault();

      if (e.shiftKey && getPrefs().lightbox) {
        openLightboxForUrl(url);
        return;
      }

      if (getPrefs().imagePreview) {
        openImagePreview(fileBox, thumb);
        return;
      }

      if (!fileBox) return;
      if (thumb.dataset.expanded === '1') {
        collapseInlineMedia(fileBox);
      } else {
        expandInlineMedia(fileBox, thumb);
      }
    });
  }

  const embedBtns = root.querySelectorAll<HTMLButtonElement>('.embedToggleBtn');
  for (const btn of embedBtns) {
    if (btn.dataset.embedBound === '1') continue;
    btn.dataset.embedBound = '1';
    btn.addEventListener('click', () => {
      const fileBox = btn.closest<HTMLElement>('.file');
      if (!fileBox) return;
      const expanded = fileBox.classList.toggle('embed-expanded');
      btn.textContent = expanded ? '[Zmniejsz]' : '[Powiększ]';
    });
  }
};

const injectExpandAllButton = (): void => {
  const navLinks = document.querySelector<HTMLElement>('.navLinks');
  if (!navLinks) return;

  const hasThumbs = document.querySelector('.fileThumb') !== null;
  let btn = navLinks.querySelector<HTMLButtonElement>('.expandAllMediaBtn');
  if (btn) {
    const wrap = btn.closest<HTMLElement>('.expandAllMediaWrap');
    if (!hasThumbs) {
      if (wrap) wrap.style.display = 'none';
      else btn.style.display = 'none';
      return;
    }
    if (btn.dataset.mediaExpandBound === '1') return;
    btn.dataset.mediaExpandBound = '1';
  } else {
    if (!hasThumbs) return;
    btn = el(
      'button',
      {
        type: 'button',
        class: 'inlineActionBtn expandAllMediaBtn',
        'data-media-expand-bound': '1',
      },
      'Rozwiń wszystkie obrazy'
    );
    const wrap = el('span', { class: 'expandAllMediaWrap' }, '[', btn, ']');
    navLinks.appendChild(document.createTextNode(' '));
    navLinks.appendChild(wrap);
  }

  let allExpanded = false;
  btn.addEventListener('click', () => {
    const thumbs = document.querySelectorAll<HTMLAnchorElement>('.fileThumb');
    allExpanded = !allExpanded;
    for (const thumb of thumbs) {
      if (isVideoThumb(thumb)) continue;
      const fileBox = thumb.closest<HTMLElement>('.file');
      if (!fileBox) continue;
      if (allExpanded && thumb.dataset.expanded !== '1') {
        expandInlineMedia(fileBox, thumb);
      } else if (!allExpanded && thumb.dataset.expanded === '1') {
        collapseInlineMedia(fileBox);
      }
    }
    btn.textContent = allExpanded
      ? 'Zwiń wszystkie obrazy'
      : 'Rozwiń wszystkie obrazy';
  });
};

/**
 * Inicjalizuje obsługę mediów na stronie oraz dla nowo dodanych postów.
 */
export const initMedia = (): void => {
  initVolumeMemory();
  const applyLightboxPref = (): void => {
    const enabled = getPrefs().lightbox;
    document.documentElement.classList.toggle('lightbox-disabled', !enabled);
    if (!enabled) closeLightbox();
  };
  applyLightboxPref();
  bindThumbElements(document);
  injectExpandAllButton();

  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const detail = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail;
    if (detail?.nodes) {
      for (const node of detail.nodes) {
        bindThumbElements(node);
      }
    } else {
      bindThumbElements(document);
    }
  });

  window.addEventListener(EVENTS.PREFS_CHANGED, () => {
    if (!getPrefs().imagePreview) {
      closeImagePreview();
    }
    applyLightboxPref();
  });
};
