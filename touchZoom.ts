/**
 * Gesty dotykowe w podglądzie mediów: przybliżanie dwoma palcami i przesuwanie jednym.
 * Strona sama w sobie ma zablokowany zoom (viewport + touch-action), więc przybliżać
 * można tylko otwarty obrazek/filmik — element dostaje touch-action: none w CSS.
 */

export interface TouchZoomHandlers {
  /** ratio: zmiana skali od poprzedniego zdarzenia; (cx, cy): środek gestu w px okna. */
  onPinch: (ratio: number, cx: number, cy: number) => void;
  /** Przesunięcie od poprzedniego zdarzenia (jeden palec albo środek dwóch). */
  onPan: (dx: number, dy: number) => void;
  /** Czy jednym palcem można zacząć przesuwanie w tym miejscu (np. nie na pasku wideo). */
  canPan?: (x: number, y: number, target: EventTarget | null) => boolean;
  onStart?: () => void;
  /** Koniec gestu; moved = palec przesunął się (wtedy nie traktujemy tego jak stuknięcia). */
  onEnd?: (moved: boolean, totalDx: number, totalDy: number) => void;
  /** Podwójne tapnięcie jednym palcem (bez przesunięcia), w miejscu, gdzie wolno przesuwać. */
  onDoubleTap?: (x: number, y: number) => void;
}

const TAP_SLOP_PX = 6;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 30;

export const bindTouchZoom = (el: HTMLElement, h: TouchZoomHandlers): void => {
  let mode: 'none' | 'pan' | 'pinch' = 'none';
  let lastX = 0;
  let lastY = 0;
  let lastDist = 0;
  let startX = 0;
  let startY = 0;
  let moved = false;
  let pinched = false;
  let suppressClick = false;
  let lastTapAt = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const mid = (t: TouchList): { x: number; y: number; d: number } => {
    const a = t[0];
    const b = t[1];
    return {
      x: (a.clientX + b.clientX) / 2,
      y: (a.clientY + b.clientY) / 2,
      d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    };
  };

  const begin = (e: TouchEvent): void => {
    if (e.touches.length >= 2) {
      const m = mid(e.touches);
      if (mode === 'none') h.onStart?.();
      mode = 'pinch';
      pinched = true;
      lastX = m.x;
      lastY = m.y;
      lastDist = m.d || 1;
      moved = true;
      e.preventDefault();
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    if (h.canPan && !h.canPan(t.clientX, t.clientY, e.target)) {
      mode = 'none';
      return;
    }
    if (mode === 'none') {
      h.onStart?.();
      moved = false;
      pinched = false;
      startX = t.clientX;
      startY = t.clientY;
    }
    mode = 'pan';
    lastX = t.clientX;
    lastY = t.clientY;
  };

  el.addEventListener('touchstart', begin, { passive: false });

  el.addEventListener(
    'touchmove',
    (e) => {
      if (mode === 'pinch' && e.touches.length >= 2) {
        e.preventDefault();
        const m = mid(e.touches);
        if (m.d > 0 && lastDist > 0) h.onPinch(m.d / lastDist, m.x, m.y);
        h.onPan(m.x - lastX, m.y - lastY);
        lastX = m.x;
        lastY = m.y;
        lastDist = m.d;
        return;
      }
      if (mode === 'pan' && e.touches.length === 1) {
        const t = e.touches[0];
        if (!moved && Math.hypot(t.clientX - startX, t.clientY - startY) < TAP_SLOP_PX) return;
        e.preventDefault();
        moved = true;
        h.onPan(t.clientX - lastX, t.clientY - lastY);
        lastX = t.clientX;
        lastY = t.clientY;
      }
    },
    { passive: false }
  );

  const finish = (e: TouchEvent): void => {
    if (mode === 'none') return;
    if (e.touches.length > 0) {
      // Z dwóch palców został jeden — kontynuujemy jako przesuwanie od jego pozycji.
      const t = e.touches[0];
      mode = 'pan';
      lastX = t.clientX;
      lastY = t.clientY;
      return;
    }
    const wasMoved = moved;
    const wasPinch = pinched;
    mode = 'none';
    if (!wasMoved && !wasPinch && h.onDoubleTap) {
      const now = Date.now();
      if (now - lastTapAt < DOUBLE_TAP_MS && Math.hypot(startX - lastTapX, startY - lastTapY) < DOUBLE_TAP_PX) {
        lastTapAt = 0;
        h.onDoubleTap(startX, startY);
      } else {
        lastTapAt = now;
        lastTapX = startX;
        lastTapY = startY;
      }
    }
    if (wasMoved) suppressClick = true;
    // Przy geście dwoma palcami nie zgłaszamy przesunięcia (to nie było „przesunięcie w bok”).
    h.onEnd?.(wasMoved, pinched ? 0 : lastX - startX, pinched ? 0 : lastY - startY);
    pinched = false;
  };
  el.addEventListener('touchend', finish);
  el.addEventListener('touchcancel', finish);

  // Po przesunięciu/przybliżeniu przeglądarka może jeszcze wysłać click — nie zamykamy wtedy podglądu.
  el.addEventListener(
    'click',
    (e) => {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );
  el.addEventListener('touchstart', () => {
    suppressClick = false;
  }, { passive: true, capture: true });
};
