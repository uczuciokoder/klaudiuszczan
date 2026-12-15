/**
 * Obecność online: licznik „Liczba online” liczy tylko prawdziwą aktywność. Automatyczne
 * zapytania w tle są oznaczone (bgHeaders) i serwer ich nie liczy, a otwarta karta zgłasza
 * obecność (/presence) najwyżej raz na minutę i tylko wtedy, gdy jest widoczna i ktoś
 * w ostatnich minutach ruszał myszą, przewijał, pisał albo dotykał ekranu.
 */
const PING_EVERY_MS = 60_000;
const ACTIVE_FOR_MS = 3 * 60_000;

let lastActivity = Date.now(); // wczytanie strony to aktywność
let lastPing = Date.now(); // samo wczytanie strony serwer już policzył

const ping = (): void => {
  lastPing = Date.now();
  // p = oglądana strona — panel /mod/online pokazuje ją zamiast samego „/presence”.
  const page = encodeURIComponent(location.pathname + location.search);
  void fetch(`/presence?p=${page}`, { credentials: 'same-origin', cache: 'no-store' }).catch(() => {});
};

const markActive = (): void => {
  const now = Date.now();
  lastActivity = now;
  // Powrót po przerwie: zgłoś się od razu, a nie dopiero przy następnym takcie.
  if (!document.hidden && now - lastPing >= PING_EVERY_MS) ping();
};

let lastMove = 0;
const onMove = (): void => {
  const now = Date.now();
  if (now - lastMove < 5000) return;
  lastMove = now;
  markActive();
};

export const initPresence = (): void => {
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const) {
    window.addEventListener(ev, markActive, { passive: true, capture: true });
  }
  window.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) markActive();
  });
  window.setInterval(() => {
    const now = Date.now();
    if (document.hidden || now - lastActivity > ACTIVE_FOR_MS || now - lastPing < PING_EVERY_MS - 2000) return;
    ping();
  }, 15_000);
};
