/**
 * Obsługa przełącznika motywów, własnego CSS/JS użytkownika, układów strony
 * oraz 6-zakładkowego modalu <dialog id="settings-dialog">.
 */
import { el, ensureNavIconLink } from '../core/dom';
import {
  MASCOT_WIDTH_MAX,
  MASCOT_WIDTH_MIN,
  pickMascotQuality,
  pickMascotOutfit,
  effectiveMascotOutfit,
  type BoardPrefSetting,
  type BoardWidthMode,
  clearHiddenEntries,
  getPrefs,
  type MutsubaPrefs,
  resetPrefs,
  updatePrefs,
} from '../core/storage';
import { EVENTS } from '../core/types';
import {
  MASCOT_PREVIEW_EVENT,
  MASCOT_STATE_EVENT,
  getMascotRuntime,
  mascotHiddenReason,
  retestMascot3d,
} from './mascot';

const USER_CSS_ID = 'mutsuba-user-css';
const DIALOG_ID = 'settings-dialog';

let executedUserJs = '';

/**
 * Bezpiecznie wstrzykuje własny CSS użytkownika do <style id="mutsuba-user-css">.
 */
export const applyUserCss = (rawCss: string): void => {
  let styleEl = document.getElementById(USER_CSS_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = USER_CSS_ID;
    document.head.appendChild(styleEl);
  }
  const sanitized = rawCss
    .replace(/<\/style/gi, '')
    .replace(/@import\s+[^;]+;?/gi, '/* zablokowany @import */');
  styleEl.textContent = sanitized;
};

/**
 * Bezpiecznie wykonuje własny kod JS użytkownika (tylko po wyraźnej zgodzie).
 */
export const applyUserJs = (prefs: MutsubaPrefs, force = false): void => {
  if (!prefs.userJsEnabled) {
    executedUserJs = '';
    return;
  }
  const code = prefs.userJs.trim();
  if (!code) {
    executedUserJs = '';
    return;
  }
  if (!force && executedUserJs === code) return;
  try {
    const fn = new Function(code);
    fn();
    executedUserJs = code;
  } catch (err) {
    console.error('[Mutsuba] Błąd wykonania własnego JS:', err);
  }
};

/**
 * Aplikuje klasy szerokości boardu oraz układu na elemencie <html> i <body>.
 */
export const applyBoardWidth = (boardWidth: BoardWidthMode): void => {
  const targets = [document.documentElement, document.body].filter(Boolean);
  for (const node of targets) {
    node.classList.toggle('centered-1150', boardWidth === '1150');
    node.classList.toggle('centered-1360', boardWidth === '1360');
  }
};

/**
 * Aplikuje wszystkie klasy preferencji układu na <html> i <body> od pierwszej klatki.
 */
export const applyLayoutClasses = (prefs: MutsubaPrefs): void => {
  applyBoardWidth(prefs.boardWidth);
  const root = document.documentElement;
  root.classList.toggle('unpinned-menu', !prefs.pinMenu);
  root.classList.toggle('mobile-menu-right', prefs.mobileMenuRight);
  root.classList.toggle('compact-tile-menu', prefs.compactTileMenu);
  root.classList.toggle('two-column-view', prefs.twoColumnView);
  root.classList.toggle('mod-sidebar-collapsed', prefs.modSidebarCollapsed);
  if (!window.location.pathname.startsWith('/mod')) {
    root.classList.toggle('floating-dock', prefs.floatingDock);
  }
  root.classList.toggle('watcher-hidden', !prefs.enableWatcher);
  // Page loader dokleja kolejne strony boardu, więc lista stron na dole jest zbędna.
  root.classList.toggle('page-loader', prefs.pageLoader);
  root.classList.toggle('hide-buttons-disabled', !prefs.enableHiddenThreads);
  root.classList.toggle('uid-raw-mode', !prefs.nameIds);
  root.classList.toggle('uid-no-color', !prefs.uidHighlight);
  root.classList.toggle('uid-show-raw-parens', prefs.showRawIdInParens);
  root.classList.toggle('no-post-borders', prefs.noPostBorders);
  if (document.body) {
    document.body.classList.toggle(
      'mod-sidebar-collapsed',
      prefs.modSidebarCollapsed
    );
  }
};

/**
 * Przełącza arkusz motywu natychmiastowo i zapisuje wybór w tle przez POST /set-theme.
 */
export const switchTheme = async (slug: string): Promise<void> => {
  const safeSlug = slug.trim();
  if (!safeSlug) return;

  const href = `/styles/themes/${encodeURIComponent(safeSlug)}.css`;
  let link = document.getElementById('theme-css') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.id = 'theme-css';
    link.rel = 'stylesheet';
    document.head.appendChild(link);
  }
  link.href = href;

  for (const sel of [
    document.getElementById('stylechanger') as HTMLSelectElement | null,
    document.getElementById('mobile-stylechanger') as HTMLSelectElement | null,
  ]) {
    if (sel && sel.value !== safeSlug) {
      sel.value = safeSlug;
    }
  }

  try {
    await fetch('/set-theme', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      },
      body: new URLSearchParams({ theme: safeSlug }),
      credentials: 'same-origin',
    });
  } catch {
    // Błąd sieci nie cofa lokalnego podglądu stylu.
  }
};

const bindStyleChanger = (): void => {
  const selects = [
    document.getElementById('stylechanger') as HTMLSelectElement | null,
    document.getElementById('mobile-stylechanger') as HTMLSelectElement | null,
  ].filter((el): el is HTMLSelectElement => el !== null);

  // Strony z cache Redis mają w <select> zaszyte "selected" z pierwszego renderu,
  // a serwer podmienia tylko <link id="theme-css">. Wybór ustawiamy z faktycznego CSS.
  const themeHref = (document.getElementById('theme-css') as HTMLLinkElement | null)?.getAttribute('href') ?? '';
  const activeSlug = /\/([^/?#]+)\.css(?:[?#].*)?$/.exec(themeHref)?.[1] ?? '';

  for (const select of selects) {
    if (activeSlug && Array.from(select.options).some((o) => o.value === activeSlug)) {
      select.value = activeSlug;
    }
    if (select.dataset.themeBound === '1') continue;
    select.dataset.themeBound = '1';

    select.addEventListener('change', () => {
      void switchTheme(select.value);
    });

    const form = select.closest('form');
    if (form && form.dataset.themeFormBound !== '1') {
      form.dataset.themeFormBound = '1';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        void switchTheme(select.value);
      });
    }
  }
};

const createCheckboxRow = (
  name: keyof MutsubaPrefs,
  label: string,
  checked: boolean
): { row: HTMLLabelElement; input: HTMLInputElement } => {
  const input = el('input', {
    type: 'checkbox',
    name,
    checked: checked ? true : undefined,
  });
  const row = el('label', { class: 'chkRow' }, input, label);
  return { row, input };
};

interface MenuBoardEntry {
  short: string;
  title: string;
  defaultOrder: number;
}

const readMenuBoards = (): MenuBoardEntry[] => {
  const links = document.querySelectorAll<HTMLAnchorElement>(
    '#menu .navGroup a[data-short]'
  );
  const seen = new Set<string>();
  const list: MenuBoardEntry[] = [];
  let idx = 0;
  for (const a of links) {
    const short = (a.dataset.short ?? '').trim();
    if (!short || seen.has(short)) continue;
    seen.add(short);
    list.push({
      short,
      title: (a.getAttribute('title') || a.textContent || short).trim(),
      defaultOrder: idx++,
    });
  }
  return list;
};

type SettingsTabId = 'general' | 'mascot' | 'boards' | 'css' | 'js' | 'hidden';

// Przeciąganie wiersza tabeli boardów za uchwyt (pointer events — mysz i dotyk).
const bindBoardRowDrag = (
  tbody: HTMLElement,
  tr: HTMLTableRowElement,
  handle: HTMLElement
): void => {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Bez setPointerCapture: przenoszenie wiersza w DOM zrywa capture, więc
    // ruch i puszczenie śledzimy na window.
    const pointerId = e.pointerId;
    tr.classList.add('isDragging');
    const scrollWrap = tbody.closest<HTMLElement>('.boardsTableWrap');

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      ev.preventDefault();
      const rows = Array.from(tbody.children) as HTMLElement[];
      for (const row of rows) {
        if (row === tr) continue;
        const r = row.getBoundingClientRect();
        if (ev.clientY < r.top || ev.clientY > r.bottom) continue;
        const after = ev.clientY > r.top + r.height / 2;
        if (after && row.nextElementSibling !== tr) {
          tbody.insertBefore(tr, row.nextElementSibling);
        } else if (!after && row.previousElementSibling !== tr) {
          tbody.insertBefore(tr, row);
        }
        break;
      }
      // Autoprzewijanie przy krawędziach przewijanej tabeli.
      if (scrollWrap) {
        const w = scrollWrap.getBoundingClientRect();
        if (ev.clientY < w.top + 24) scrollWrap.scrollTop -= 12;
        else if (ev.clientY > w.bottom - 24) scrollWrap.scrollTop += 12;
      }
    };
    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      tr.classList.remove('isDragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });
};

const buildSettingsDialog = (): HTMLDialogElement => {
  const existing = document.getElementById(
    DIALOG_ID
  ) as HTMLDialogElement | null;
  if (existing) return existing;

  const prefs = getPrefs();

  // --- Zakładka 1: Ogólne ---
  const cbPinMenu = createCheckboxRow(
    'pinMenu',
    'Przypięty górny pasek menu',
    prefs.pinMenu
  );
  const cbPageLoader = createCheckboxRow(
    'pageLoader',
    'Automatyczne doczytywanie stron (Page Loader)',
    prefs.pageLoader
  );
  const cbEnableHidden = createCheckboxRow(
    'enableHiddenThreads',
    'Włącz ukrywanie wątków i postów',
    prefs.enableHiddenThreads
  );
  const cbHardHiding = createCheckboxRow(
    'hardThreadHiding',
    'Twarde ukrywanie wątków (bez placeholdera)',
    prefs.hardThreadHiding
  );
  const cbEnableWatcher = createCheckboxRow(
    'enableWatcher',
    'Włącz obserwator wątków (Watcher)',
    prefs.enableWatcher
  );
  const cbAutoWatch = createCheckboxRow(
    'autoWatchOwnThreads',
    'Automatycznie obserwuj wątki, które zakładam',
    prefs.autoWatchOwnThreads
  );
  const cbAutoWatchReplies = createCheckboxRow(
    'autoWatchReplies',
    'Automatycznie obserwuj wątki, w których piszę',
    prefs.autoWatchReplies
  );
  const cbResExpander = createCheckboxRow(
    'imageExpanderRES',
    'RES drag-to-resize rozwiniętych obrazków',
    prefs.imageExpanderRES
  );
  const cbImagePreview = createCheckboxRow(
    'imagePreview',
    'Tryb Image Preview ze starej Mitsuby (pływające okno dla obrazów i wideo)',
    prefs.imagePreview
  );
  const cbFastReply = createCheckboxRow(
    'enableFastReply',
    'Szybka odpowiedź (Quick Reply) przy cytowaniu',
    prefs.enableFastReply
  );
  const cbMobileRight = createCheckboxRow(
    'mobileMenuRight',
    'Menu po prawej stronie na urządzeniach mobilnych',
    prefs.mobileMenuRight
  );
  const cbCompactTileMenu = createCheckboxRow(
    'compactTileMenu',
    'Menu jako przycisk ☰ i widok kafelkowy także na desktopie',
    prefs.compactTileMenu
  );
  const cbTwoColumnView = createCheckboxRow(
    'twoColumnView',
    'Widok dwukolumnowy na liście wątków',
    prefs.twoColumnView
  );
  const cbContextMenu = createCheckboxRow(
    'postContextMenu',
    'Menu kontekstowe posta (☰ zamiast checkboxów)',
    prefs.postContextMenu
  );
  const cbAntiflood = createCheckboxRow(
    'antifloodIndicator',
    'Wskaźnik odliczania antyflood na przycisku wysyłki',
    prefs.antifloodIndicator
  );
  const cbAutoUpdate = createCheckboxRow(
    'autoUpdate',
    'Automatyczne odświeżanie wątku',
    prefs.autoUpdate
  );
  const cbLightbox = createCheckboxRow(
    'lightbox',
    'Włącz Lightbox (Shift+klik lub przycisk)',
    prefs.lightbox
  );
  const cbRelTime = createCheckboxRow(
    'relativeTime',
    'Pokazuj czas względny (klik przełącza datę)',
    prefs.relativeTime
  );
  const cbUid = createCheckboxRow(
    'uidHighlight',
    'Koloruj i podświetlaj ID użytkowników',
    prefs.uidHighlight
  );
  const cbNameIds = createCheckboxRow(
    'nameIds',
    'Pokazuj Name ID (przezwiska) zamiast surowego ID',
    prefs.nameIds
  );
  const cbRawIdParens = createCheckboxRow(
    'showRawIdInParens',
    'Pokazuj surowe ID w nawiasie obok Name ID',
    prefs.showRawIdInParens
  );
  const cbFloatingDock = createCheckboxRow(
    'floatingDock',
    'Pływający dock (usuwanie i motyw) w rogu',
    prefs.floatingDock
  );
  const cbNoPostBorders = createCheckboxRow(
    'noPostBorders',
    'Usuń obramowania wokół postów',
    prefs.noPostBorders
  );
  const cbShowMascot = createCheckboxRow(
    'showMascot',
    'Włącz maskotkę Karalinkę',
    prefs.showMascot
  );
  const mascotSizeInput = el('input', {
    type: 'range',
    min: MASCOT_WIDTH_MIN,
    max: MASCOT_WIDTH_MAX,
    step: 10,
    value: prefs.mascotWidth,
    style: 'margin-left: 6px; vertical-align: middle;',
  });
  const mascotSizeValue = el('span', { class: 'mutedText', style: 'margin-left: 6px;' }, `${prefs.mascotWidth} px`);
  const mascotSizeRow = el(
    'label',
    { class: 'chkRow' },
    'Rozmiar Karalinki:',
    mascotSizeInput,
    mascotSizeValue
  );
  // Wyjaśnienie, czemu maskotki nie widać (wąskie okno, ograniczone animacje itd.).
  const mascotReasonNote = el('p', { class: 'mutedText mascotReasonNote', hidden: true });
  // Wersja 3D (domyślna) albo dawny film; jakość tylko dla 3D.
  const mascotVariant3d = el('input', {
    type: 'radio',
    name: 'mascotVariant',
    value: '3d',
    checked: prefs.mascotVariant === '3d' ? true : undefined,
  });
  const mascotVariantVideo = el('input', {
    type: 'radio',
    name: 'mascotVariant',
    value: 'video',
    checked: prefs.mascotVariant === 'video' ? true : undefined,
  });
  const mascotVariantRow = el(
    'div',
    { class: 'chkRow', style: 'grid-column: 1 / -1;' },
    'Wersja:',
    el('label', { style: 'margin-left: 6px;' }, mascotVariant3d, ' model 3D (reaguje na myszkę)'),
    el('label', { style: 'margin-left: 12px;' }, mascotVariantVideo, ' film (dawna wersja)')
  );
  const mascotQualitySelect = el(
    'select',
    { style: 'margin-left: 6px;' },
    el('option', { value: 'auto' }, 'Auto — dopasowana do komputera'),
    el('option', { value: 'economy' }, 'Oszczędna — dla słabszego sprzętu'),
    el('option', { value: 'high' }, 'Wysoka — najostrzejszy obraz, 60 kl./s')
  );
  mascotQualitySelect.value = prefs.mascotQuality;
  const mascotQualityRow = el(
    'label',
    { class: 'chkRow', style: 'grid-column: 1 / -1;' },
    'Jakość modelu 3D:',
    mascotQualitySelect
  );
  const mascotOutfitSelect = el(
    'select',
    { style: 'margin-left: 6px;' },
    el('option', { value: 'christmas' }, 'Świąteczny'),
    el('option', { value: 'classic' }, 'Klasyczny'),
    el('option', { value: 'summer' }, 'Letni')
  );
  mascotOutfitSelect.value = effectiveMascotOutfit(prefs);
  const mascotOutfitRow = el(
    'label',
    { class: 'chkRow', style: 'grid-column: 1 / -1;' },
    'Strój:',
    mascotOutfitSelect
  );
  const cbMascotReactions = createCheckboxRow(
    'mascotReactions',
    ' Karalinka reaguje na moje akcje (ukrycie posta, wysłanie, odpowiedź do mnie…)',
    prefs.mascotReactions
  );
  const selectedMascotVariant = (): '3d' | 'video' => (mascotVariantVideo.checked ? 'video' : '3d');
  const syncMascotControls = (): void => {
    mascotQualitySelect.disabled = !cbShowMascot.input.checked || selectedMascotVariant() === 'video';
    mascotOutfitSelect.disabled = !cbShowMascot.input.checked || selectedMascotVariant() === 'video';
    mascotVariant3d.disabled = !cbShowMascot.input.checked;
    mascotVariantVideo.disabled = !cbShowMascot.input.checked;
    cbMascotReactions.input.disabled = !cbShowMascot.input.checked || selectedMascotVariant() === 'video';
  };
  for (const input of [mascotVariant3d, mascotVariantVideo, cbShowMascot.input]) {
    input.addEventListener('change', () => {
      syncMascotControls();
      syncMascotReason();
    });
  }

  // Co maskotka robi teraz na tej stronie (profil 3D, powód przejścia na film) + ponowny test.
  const MASCOT_PROFILE_LABEL: Record<string, string> = {
    balanced: 'zrównoważony',
    reduced: 'obniżony',
    economy: 'oszczędny',
    high: 'wysoki',
  };
  const mascotStatusNote = el('p', { class: 'mutedText mascotReasonNote', hidden: true });
  const mascotRetestBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn', hidden: true, style: 'margin-left: 22px;' },
    'Sprawdź model 3D ponownie'
  );
  const renderMascotStatus = (): void => {
    const rt = getMascotRuntime();
    const st = rt.state;
    let text = '';
    let retest = false;
    if (rt.fallbackReason) {
      text = `Teraz: film zamiast modelu 3D. Powód: ${rt.fallbackReason}`;
      retest = true;
    } else if (rt.mode === 'poster' || (rt.mode === '3d' && st?.status === 'loading')) {
      text = 'Teraz: wczytywanie modelu 3D…';
    } else if (rt.mode === '3d' && st) {
      const profile = MASCOT_PROFILE_LABEL[st.profile] ?? st.profile;
      text = `Teraz: model 3D, profil ${profile}${st.targetFps ? `, do ${st.targetFps} kl./s` : ''}.`;
      if (st.reason) text += ` ${st.reason}`;
      retest = st.reasonCode.startsWith('slow');
    } else if (rt.mode === 'video') {
      text = 'Teraz: film.';
    }
    if (rt.outfitError) text += `${text ? ' ' : ''}${rt.outfitError}`;
    mascotStatusNote.textContent = text;
    mascotStatusNote.hidden = !text;
    // Starszy odtwarzacz (otwarta karta sprzed aktualizacji) nie umie zmienić stroju do odświeżenia.
    mascotOutfitRow.hidden = rt.outfitSupported === false;
    mascotRetestBtn.hidden = !retest;
  };
  mascotRetestBtn.addEventListener('click', () => retestMascot3d());
  window.addEventListener(MASCOT_STATE_EVENT, renderMascotStatus);
  renderMascotStatus();

  const syncMascotReason = (): void => {
    const reason = cbShowMascot.input.checked ? mascotHiddenReason(selectedMascotVariant()) : null;
    mascotReasonNote.textContent = reason ? `Teraz niewidoczna: ${reason}` : '';
    mascotReasonNote.hidden = !reason;
  };
  window.addEventListener('resize', syncMascotReason);
  syncMascotReason();
  syncMascotControls();
  mascotSizeInput.addEventListener('input', () => {
    const px = Number(mascotSizeInput.value);
    mascotSizeValue.textContent = `${px} px`;
    window.dispatchEvent(new CustomEvent(MASCOT_PREVIEW_EVENT, { detail: px }));
  });
  const cbRemember = createCheckboxRow(
    'rememberPwd',
    'Zapamiętuj hasło i nick w formularzach',
    prefs.rememberPwd
  );
  const cbPreview = createCheckboxRow(
    'showPostPreview',
    'Dymki podglądu cytowanych postów',
    prefs.showPostPreview
  );
  const cbStackedPreviews = createCheckboxRow(
    'stackedPostPreviews',
    'Kaskadowy podgląd cytatów w podglądzie (inteligentne stosy bez znikania poprzednich)',
    prefs.stackedPostPreviews
  );
  const cbAutoPauseMedia = createCheckboxRow(
    'autoPauseMedia',
    'Automatycznie pauzuj/zwalniaj wideo poza ekranem',
    prefs.autoPauseMedia
  );
  const cbDomOffloading = createCheckboxRow(
    'domOffloading',
    'W długich wątkach chowaj posty daleko poza ekranem, żeby strona działała płynnie (od 1000 postów, a po rozwinięciu [+] od 150)',
    prefs.domOffloading
  );
  const cbMarkNewPosts = createCheckboxRow(
    'markNewPosts',
    'Linia „Nowe posty” przed nieprzeczytanymi postami w wątku',
    prefs.markNewPosts
  );
  const cbMarkReplies = createCheckboxRow(
    'markRepliesToYou',
    'Ikonka przy odpowiedziach na Twoje posty',
    prefs.markRepliesToYou
  );

  const widthSelect = el(
    'select',
    { id: 'settingsBoardWidth', style: 'margin-left: 6px;' },
    el('option', { value: '1150' }, 'Wyśrodkowany 1150px'),
    el('option', { value: '1360' }, 'Szeroki 1360px'),
    el('option', { value: 'full' }, 'Pełna szerokość')
  );
  widthSelect.value = prefs.boardWidth;
  const widthRow = el(
    'label',
    { class: 'chkRow', style: 'grid-column: 1 / -1;' },
    'Szerokość boardu:',
    widthSelect
  );

  const intervalInput = el('input', {
    type: 'number',
    min: 5,
    max: 300,
    value: prefs.updateIntervalSec,
    style: 'width: 72px; margin-left: 6px;',
  });
  const intervalRow = el(
    'label',
    { class: 'chkRow' },
    'Auto-odświeżanie co (sek.):',
    intervalInput
  );

  // Opcje pogrupowane w kategorie z nagłówkami, żeby łatwiej było znaleźć daną opcję.
  const settingsSection = (
    title: string,
    ...rows: HTMLElement[]
  ): HTMLElement =>
    el(
      'section',
      { class: 'settingsSection' },
      el('h4', { class: 'settingsSectionTitle' }, title),
      el('div', { class: 'settingsGrid' }, ...rows)
    );

  const generalPanel = el(
    'div',
    { class: 'settingsTabPanel active', 'data-tab-panel': 'general' },
    settingsSection(
      'Wygląd i układ',
      widthRow,
      cbPinMenu.row,
      cbFloatingDock.row,
      cbNoPostBorders.row,
      cbTwoColumnView.row,
      cbCompactTileMenu.row,
      cbMobileRight.row
    ),
    settingsSection(
      'Czytanie wątków',
      cbAutoUpdate.row,
      intervalRow,
      cbPageLoader.row,
      cbMarkNewPosts.row,
      cbMarkReplies.row,
      cbRelTime.row,
      cbDomOffloading.row
    ),
    settingsSection(
      'Posty, cytaty i ID',
      cbPreview.row,
      cbStackedPreviews.row,
      cbContextMenu.row,
      cbUid.row,
      cbNameIds.row,
      cbRawIdParens.row
    ),
    settingsSection(
      'Obrazy i wideo',
      cbImagePreview.row,
      cbLightbox.row,
      cbResExpander.row,
      cbAutoPauseMedia.row
    ),
    settingsSection(
      'Pisanie postów',
      cbFastReply.row,
      cbRemember.row,
      cbAntiflood.row
    ),
    settingsSection(
      'Ukrywanie i obserwowanie',
      cbEnableHidden.row,
      cbHardHiding.row,
      cbEnableWatcher.row,
      cbAutoWatch.row,
      cbAutoWatchReplies.row
    )
  );

  // --- Zakładka: Maskotka ---
  const controlsList = el(
    'ul',
    { class: 'mascotControls' },
    ...[
      ['But', 'taniec; podczas tańca — spoczynek'],
      ['Zakolanówka albo rajstopy', 'rytm (kliknij znowu, żeby skończyć)'],
      ['Spódnica', 'obrót'],
      ['Twarz', 'powitanie'],
      ['Brzuch', 'radość'],
      ['Dół kurtki', 'serce'],
      ['Przód kurtki', 'zawstydzenie'],
      ['Czułek albo skrzydło', 'krótki ruch'],
      ['Przeciągnięcie lewym po stroju', 'łapanie materiału (rajstopy można rozciągnąć w bok)'],
      ['Przeciągnięcie prawym po postaci', 'obracanie'],
      ['Ruch myszy', 'Karalinka patrzy za kursorem'],
    ].map(([where, what]) => el('li', {}, el('strong', {}, where), ` — ${what}`))
  );
  // W karcie maskotki suwak i opisy zajmują całą szerokość siatki ustawień.
  for (const row of [mascotSizeRow, mascotReasonNote, mascotStatusNote]) row.style.gridColumn = '1 / -1';
  const mascotPanel = el(
    'div',
    { class: 'settingsTabPanel', 'data-tab-panel': 'mascot' },
    settingsSection(
      'Karalinka',
      cbShowMascot.row,
      mascotVariantRow,
      mascotQualityRow,
      mascotOutfitRow,
      cbMascotReactions.row,
      mascotSizeRow,
      mascotReasonNote,
      mascotStatusNote,
      el('div', { style: 'grid-column: 1 / -1;' }, mascotRetestBtn)
    ),
    el(
      'section',
      { class: 'settingsSection' },
      el('h4', { class: 'settingsSectionTitle' }, 'Sterowanie modelem 3D (lewy przycisk myszy)'),
      controlsList,
      el(
        'p',
        { class: 'mutedText' },
        'Linki i przyciski pod maskotką działają normalnie. Maskotka pokazuje się tylko na komputerze z myszą, w oknie szerokim na co najmniej 1000 px.'
      )
    )
  );

  // --- Zakładka 2: Boardy ---
  const boardsTbody = el('tbody');
  interface BoardRowState {
    short: string;
    title: string;
    linkInput: HTMLInputElement;
    notifyInput: HTMLInputElement;
    overInput: HTMLInputElement;
    tr: HTMLTableRowElement;
  }
  let boardRowStates: BoardRowState[] = [];

  const renderBoardsTable = (sourcePrefs: MutsubaPrefs): void => {
    boardsTbody.replaceChildren();
    boardRowStates = [];
    const menuBoards = readMenuBoards();
    const sorted = [...menuBoards].sort((a, b) => {
      const ao = sourcePrefs.boardSettings[a.short]?.order ?? a.defaultOrder;
      const bo = sourcePrefs.boardSettings[b.short]?.order ?? b.defaultOrder;
      return ao - bo || a.defaultOrder - b.defaultOrder;
    });

    for (const item of sorted) {
      const cfg = sourcePrefs.boardSettings[item.short];
      const linkInput = el('input', {
        type: 'checkbox',
        checked: (cfg?.link ?? true) ? true : undefined,
      });
      const notifyInput = el('input', {
        type: 'checkbox',
        checked: (cfg?.notify ?? item.short !== '*') ? true : undefined,
      });
      const overInput = el('input', {
        type: 'checkbox',
        checked: (cfg?.over ?? true) ? true : undefined,
      });

      const upBtn = el('button', { type: 'button', title: 'Wyżej' }, '↑');
      const downBtn = el('button', { type: 'button', title: 'Niżej' }, '↓');
      const dragHandle = el(
        'span',
        { class: 'boardDragHandle', title: 'Przeciągnij, aby zmienić kolejność', 'aria-hidden': 'true' },
        '⠿'
      );

      const tr = el(
        'tr',
        { 'data-board-short': item.short },
        el('td', undefined, el('strong', undefined, `/${item.short}/`), ` ${item.title}`),
        el('td', undefined, el('span', { class: 'boardOrderBtns' }, dragHandle, upBtn, downBtn)),
        el('td', undefined, linkInput),
        el('td', undefined, notifyInput),
        el('td', undefined, overInput)
      );

      upBtn.addEventListener('click', () => {
        const prev = tr.previousElementSibling;
        if (prev) {
          boardsTbody.insertBefore(tr, prev);
        }
      });
      downBtn.addEventListener('click', () => {
        const next = tr.nextElementSibling;
        if (next) {
          boardsTbody.insertBefore(next, tr);
        }
      });
      bindBoardRowDrag(boardsTbody, tr, dragHandle);

      boardsTbody.appendChild(tr);
      boardRowStates.push({
        short: item.short,
        title: item.title,
        linkInput,
        notifyInput,
        overInput,
        tr,
      });
    }
  };

  const boardsPanel = el(
    'div',
    { class: 'settingsTabPanel', 'data-tab-panel': 'boards' },
    el(
      'div',
      { class: 'mutedText', style: 'font-size:8.5pt;' },
      'Kolejność, widoczność w menu (Link), powiadomienia (/notify.json) oraz obecność na overboardzie (Over).'
    ),
    el(
      'div',
      { class: 'boardsTableWrap' },
      el(
        'table',
        { class: 'boardsTable' },
        el(
          'thead',
          undefined,
          el(
            'tr',
            undefined,
            el('th', undefined, 'Board'),
            el('th', undefined, 'Kolejność'),
            el('th', undefined, 'Link'),
            el('th', undefined, 'Notify'),
            el('th', undefined, 'Over')
          )
        ),
        boardsTbody
      )
    )
  );

  // --- Zakładka 3: Własny CSS ---
  const cssArea = el('textarea', {
    id: 'settingsUserCss',
    placeholder: '/* Własny CSS np. body { font-size: 10.5pt; } */',
  });
  cssArea.value = prefs.userCss;
  cssArea.addEventListener('input', () => {
    applyUserCss(cssArea.value);
  });

  const cssPanel = el(
    'div',
    { class: 'settingsTabPanel', 'data-tab-panel': 'css' },
    el('strong', undefined, 'Własny arkusz CSS (podgląd na żywo):'),
    cssArea
  );

  // --- Zakładka 4: Własny JS ---
  const cbUserJsEnabled = createCheckboxRow(
    'userJsEnabled',
    'Włącz wykonywanie własnego JavaScript (używaj wyłącznie zaufanego kodu)',
    prefs.userJsEnabled
  );
  const jsArea = el('textarea', {
    id: 'settingsUserJs',
    placeholder: '// Własny kod JS wykonywany przy starcie strony',
  });
  jsArea.value = prefs.userJs;

  const jsPanel = el(
    'div',
    { class: 'settingsTabPanel', 'data-tab-panel': 'js' },
    cbUserJsEnabled.row,
    jsArea
  );

  // --- Zakładka 5: Ukryte wątki ---
  /**
   * Sprząta listy ukrytych po wątkach, których już nie ma na boardzie (usunięte, wypadły z boardu):
   * ukryte wątki, ukryte posty z tych wątków i ukrycia po ID w tych wątkach.
   * Lista wątków boardu pochodzi z /{board}/threads.json; board, którego listy nie da się pobrać,
   * zostaje nietknięty. Za nieistniejący uznajemy tylko wątek o numerze niższym od najnowszego
   * na liście, żeby nieaktualna kopia listy nie usunęła wątku założonego przed chwilą.
   * Posty ukryte przed zapamiętywaniem numeru wątku sprawdzamy przez /{board}/post/{id}.json
   * (najwyżej PRUNE_POST_LOOKUPS na jedno otwarcie ustawień) i dopisujemy im numer wątku.
   */
  const PRUNE_POST_LOOKUPS = 40;
  const pruneMissingHiddenThreads = async (source: MutsubaPrefs): Promise<MutsubaPrefs | null> => {
    const parseKey = (key: string, parts: 2 | 3): { board: string; id: number } | null => {
      const bits = key.split(':');
      if (bits.length !== parts) return null;
      const id = Number(bits[1]);
      if (!/^[A-Za-z0-9_-]+$/.test(bits[0]) || !Number.isInteger(id) || id <= 0) return null;
      return { board: bits[0], id };
    };
    const boards = new Set<string>();
    for (const key of Object.keys(source.hiddenThreads)) boards.add(parseKey(key, 2)?.board ?? '');
    for (const key of Object.keys(source.hiddenPosts)) boards.add(parseKey(key, 2)?.board ?? '');
    for (const key of Object.keys(source.hiddenUids)) boards.add(parseKey(key, 3)?.board ?? '');
    boards.delete('');

    // board -> czy wątek o danym numerze na pewno już nie istnieje
    const threadGone = new Map<string, (id: number) => boolean>();
    await Promise.all(
      [...boards].map(async (board) => {
        try {
          const res = await fetch(`/${board}/threads.json`, { credentials: 'same-origin', cache: 'no-cache' });
          if (!res.ok) return;
          const pages = (await res.json()) as Array<{ threads?: Array<{ no?: number }> }>;
          if (!Array.isArray(pages)) return;
          const alive = new Set<number>();
          for (const page of pages) for (const t of page?.threads ?? []) if (typeof t?.no === 'number') alive.add(t.no);
          if (alive.size === 0) return;
          const newest = Math.max(...alive);
          threadGone.set(board, (id) => id < newest && !alive.has(id));
        } catch {
          // Brak sieci albo wyłączone API — ten board zostaje bez zmian.
        }
      })
    );
    if (threadGone.size === 0) return null;

    // Posty bez zapamiętanego wątku: dopytujemy API posta (404 = post albo wątek już nie istnieje).
    const learned: Record<string, number> = {};
    const missingPosts = new Set<string>();
    const unknown = Object.keys(source.hiddenPosts)
      .filter((key) => !source.hiddenPostThreads[key] && threadGone.has(parseKey(key, 2)?.board ?? ''))
      .slice(0, PRUNE_POST_LOOKUPS);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < unknown.length) {
        const key = unknown[next++];
        const ref = parseKey(key, 2);
        if (!ref) continue;
        try {
          const res = await fetch(`/${ref.board}/post/${ref.id}.json`, { credentials: 'same-origin' });
          if (res.status === 404) {
            missingPosts.add(key);
          } else if (res.ok) {
            const post = (await res.json()) as { resto?: number };
            learned[key] = typeof post?.resto === 'number' && post.resto > 0 ? post.resto : ref.id;
          }
        } catch {
          // Pominięty — spróbujemy przy następnym otwarciu ustawień.
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    const latest = getPrefs();
    const threads = { ...latest.hiddenThreads };
    const titles = { ...latest.hiddenThreadTitles };
    const posts = { ...latest.hiddenPosts };
    const postThreads = { ...latest.hiddenPostThreads, ...learned };
    const uids = { ...latest.hiddenUids };
    let changed = Object.keys(learned).length > 0;
    const gone = (board: string, threadId: number): boolean => threadGone.get(board)?.(threadId) ?? false;
    for (const key of Object.keys(threads)) {
      const ref = parseKey(key, 2);
      if (ref && gone(ref.board, ref.id)) {
        delete threads[key];
        delete titles[key];
        changed = true;
      }
    }
    for (const key of Object.keys(posts)) {
      const ref = parseKey(key, 2);
      const tid = postThreads[key];
      if (ref && (missingPosts.has(key) || (tid && gone(ref.board, tid)))) {
        delete posts[key];
        delete postThreads[key];
        changed = true;
      }
    }
    for (const key of Object.keys(postThreads)) if (!posts[key]) delete postThreads[key];
    for (const key of Object.keys(uids)) {
      const ref = parseKey(key, 3);
      if (ref && gone(ref.board, ref.id)) {
        delete uids[key];
        changed = true;
      }
    }
    if (!changed) return null;
    return updatePrefs({
      hiddenThreads: threads,
      hiddenThreadTitles: titles,
      hiddenPosts: posts,
      hiddenPostThreads: postThreads,
      hiddenUids: uids,
    });
  };

  const hiddenListWrap = el('div', {
    style: 'max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;',
  });
  const hiddenStatus = el('span', { class: 'mutedText' });
  let hiddenCheckboxes: Array<{ key: string; input: HTMLInputElement }> = [];

  const renderHiddenTab = (sourcePrefs: MutsubaPrefs): void => {
    hiddenListWrap.replaceChildren();
    hiddenCheckboxes = [];

    const threadKeys = Object.keys(sourcePrefs.hiddenThreads);
    const postCount = Object.keys(sourcePrefs.hiddenPosts).length;
    hiddenStatus.textContent = `Ukryte wątki: ${threadKeys.length}, ukryte posty: ${postCount}`;

    if (threadKeys.length === 0) {
      hiddenListWrap.appendChild(
        el('div', { class: 'mutedText' }, 'Brak ukrytych wątków.')
      );
      return;
    }

    for (const key of threadKeys) {
      const teaser = sourcePrefs.hiddenThreadTitles[key];
      const labelText = teaser ? `${key} — ${teaser}` : key;
      const chk = el('input', { type: 'checkbox', checked: true });
      hiddenCheckboxes.push({ key, input: chk });
      hiddenListWrap.appendChild(
        el('label', { class: 'chkRow' }, chk, labelText)
      );
    }
  };

  const clearHiddenBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn' },
    'Wyczyść wszystkie'
  );
  clearHiddenBtn.addEventListener('click', () => {
    const cleared = clearHiddenEntries();
    renderHiddenTab(cleared);
    window.dispatchEvent(new CustomEvent(EVENTS.PREFS_CHANGED, { detail: cleared }));
  });

  const hiddenPanel = el(
    'div',
    { class: 'settingsTabPanel', 'data-tab-panel': 'hidden' },
    el(
      'div',
      { class: 'mutedText', style: 'font-size:8.5pt;' },
      'Odznacz wątek i kliknij Zapisz, aby go odkryć.'
    ),
    el('div', { class: 'qrRow', style: 'justify-content:space-between;' }, hiddenStatus, clearHiddenBtn),
    hiddenListWrap
  );

  // --- Pasek zakładek ---
  const tabDefs: Array<{ id: SettingsTabId; label: string }> = [
    { id: 'general', label: 'Ogólne' },
    { id: 'mascot', label: 'Maskotka' },
    { id: 'boards', label: 'Boardy' },
    { id: 'css', label: 'Własny CSS' },
    { id: 'js', label: 'Własny JS' },
    { id: 'hidden', label: 'Ukryte wątki' },
  ];

  const panelsMap: Record<SettingsTabId, HTMLElement> = {
    general: generalPanel,
    mascot: mascotPanel,
    boards: boardsPanel,
    css: cssPanel,
    js: jsPanel,
    hidden: hiddenPanel,
  };
  const tabBtns: Record<SettingsTabId, HTMLButtonElement> = {} as Record<
    SettingsTabId,
    HTMLButtonElement
  >;

  const activateTab = (tabId: SettingsTabId): void => {
    for (const def of tabDefs) {
      tabBtns[def.id].classList.toggle('active', def.id === tabId);
      panelsMap[def.id].classList.toggle('active', def.id === tabId);
    }
  };

  const tabsBar = el('div', { class: 'settingsTabs' });
  for (const def of tabDefs) {
    const btn = el(
      'button',
      {
        type: 'button',
        class: def.id === 'general' ? 'settingsTabBtn active' : 'settingsTabBtn',
      },
      def.label
    );
    btn.addEventListener('click', () => activateTab(def.id));
    tabBtns[def.id] = btn;
    tabsBar.appendChild(btn);
  }

  const closeTopBtn = el(
    'button',
    { type: 'button', class: 'qrCloseBtn', 'aria-label': 'Zamknij' },
    '×'
  );
  const resetBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn' },
    'Resetuj domyślne'
  );
  const cancelBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn' },
    'Zamknij'
  );
  const saveBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn', style: 'font-weight:700;' },
    'Zapisz'
  );

  const bodyEl = el(
    'div',
    { class: 'settingsBody' },
    generalPanel,
    mascotPanel,
    boardsPanel,
    cssPanel,
    jsPanel,
    hiddenPanel
  );

  const dialog = el(
    'dialog',
    { id: DIALOG_ID },
    el(
      'div',
      { class: 'settingsHeader' },
      el('span', undefined, 'Ustawienia Mutsuba'),
      closeTopBtn
    ),
    tabsBar,
    bodyEl,
    el(
      'div',
      { class: 'settingsFooter' },
      resetBtn,
      el('span', { style: 'flex:1;' }),
      cancelBtn,
      saveBtn
    )
  );

  const syncInputsFromStorage = (source?: MutsubaPrefs): void => {
    const latest = source ?? getPrefs();
    widthSelect.value = latest.boardWidth;
    intervalInput.value = String(latest.updateIntervalSec);
    cbPinMenu.input.checked = latest.pinMenu;
    cbPageLoader.input.checked = latest.pageLoader;
    cbEnableHidden.input.checked = latest.enableHiddenThreads;
    cbHardHiding.input.checked = latest.hardThreadHiding;
    cbEnableWatcher.input.checked = latest.enableWatcher;
    cbAutoWatch.input.checked = latest.autoWatchOwnThreads;
    cbAutoWatchReplies.input.checked = latest.autoWatchReplies;
    cbResExpander.input.checked = latest.imageExpanderRES;
    cbImagePreview.input.checked = latest.imagePreview;
    cbFastReply.input.checked = latest.enableFastReply;
    cbMobileRight.input.checked = latest.mobileMenuRight;
    cbCompactTileMenu.input.checked = latest.compactTileMenu;
    cbTwoColumnView.input.checked = latest.twoColumnView;
    cbContextMenu.input.checked = latest.postContextMenu;
    cbAntiflood.input.checked = latest.antifloodIndicator;
    cbAutoUpdate.input.checked = latest.autoUpdate;
    cbLightbox.input.checked = latest.lightbox;
    cbRelTime.input.checked = latest.relativeTime;
    cbUid.input.checked = latest.uidHighlight;
    cbNameIds.input.checked = latest.nameIds;
    cbRawIdParens.input.checked = latest.showRawIdInParens;
    cbFloatingDock.input.checked = latest.floatingDock;
    cbNoPostBorders.input.checked = latest.noPostBorders;
    cbShowMascot.input.checked = latest.showMascot;
    mascotVariant3d.checked = latest.mascotVariant === '3d';
    mascotVariantVideo.checked = latest.mascotVariant === 'video';
    cbMascotReactions.input.checked = latest.mascotReactions;
    mascotQualitySelect.value = latest.mascotQuality;
    mascotOutfitSelect.value = effectiveMascotOutfit(latest);
    syncMascotControls();
    syncMascotReason();
    renderMascotStatus();
    mascotSizeInput.value = String(latest.mascotWidth);
    mascotSizeValue.textContent = `${latest.mascotWidth} px`;
    cbRemember.input.checked = latest.rememberPwd;
    cbPreview.input.checked = latest.showPostPreview;
    cbStackedPreviews.input.checked = latest.stackedPostPreviews;
    cbAutoPauseMedia.input.checked = latest.autoPauseMedia;
    cbDomOffloading.input.checked = latest.domOffloading;
    cbMarkNewPosts.input.checked = latest.markNewPosts;
    cbMarkReplies.input.checked = latest.markRepliesToYou;
    cssArea.value = latest.userCss;
    cbUserJsEnabled.input.checked = latest.userJsEnabled;
    jsArea.value = latest.userJs;
    renderBoardsTable(latest);
    renderHiddenTab(latest);
    void pruneMissingHiddenThreads(latest).then((pruned) => {
      if (!pruned) return;
      // Zachowaj odznaczenia zrobione w międzyczasie przez użytkownika.
      const unchecked = new Set(hiddenCheckboxes.filter((i) => !i.input.checked).map((i) => i.key));
      renderHiddenTab(pruned);
      for (const item of hiddenCheckboxes) if (unchecked.has(item.key)) item.input.checked = false;
      window.dispatchEvent(new CustomEvent(EVENTS.PREFS_CHANGED, { detail: pruned }));
    });
  };

  const closeDialog = (): void => {
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  };

  // Zamknięcie bez zapisu cofa podgląd rozmiaru maskotki do zapisanej wartości.
  dialog.addEventListener('close', () => {
    window.dispatchEvent(new CustomEvent(MASCOT_PREVIEW_EVENT, { detail: getPrefs().mascotWidth }));
  });

  closeTopBtn.addEventListener('click', closeDialog);
  cancelBtn.addEventListener('click', closeDialog);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeDialog();
  });

  resetBtn.addEventListener('click', () => {
    const defaults = resetPrefs();
    syncInputsFromStorage(defaults);
    applyLayoutClasses(defaults);
    applyUserCss(defaults.userCss);
    window.dispatchEvent(
      new CustomEvent(EVENTS.PREFS_CHANGED, { detail: defaults })
    );
  });

  saveBtn.addEventListener('click', () => {
    const current = getPrefs();
    const parsedInterval = parseInt(intervalInput.value, 10);
    const widthVal: BoardWidthMode =
      widthSelect.value === 'full' ||
      widthSelect.value === '1150' ||
      widthSelect.value === '1360'
        ? widthSelect.value
        : 'full';

    // Zapis kolejności i flag boardów na podstawie aktualnej kolejności w DOM tabeli
    const nextBoardSettings: Record<string, BoardPrefSetting> = {
      ...current.boardSettings,
    };
    const stateByShort = new Map(boardRowStates.map((s) => [s.short, s]));
    const rows = Array.from(boardsTbody.querySelectorAll<HTMLTableRowElement>('tr'));
    rows.forEach((tr, index) => {
      const short = tr.dataset.boardShort ?? '';
      const rowState = stateByShort.get(short);
      if (!short || !rowState) return;
      const prev = current.boardSettings[short];
      nextBoardSettings[short] = {
        order: index,
        link: rowState.linkInput.checked,
        notify: rowState.notifyInput.checked,
        over: rowState.overInput.checked,
        lastNotifyId: prev?.lastNotifyId ?? 0,
      };
    });

    // Zapis ukrytych wątków (odznaczone zostają odkryte)
    const nextHiddenThreads: Record<string, boolean> = {
      ...current.hiddenThreads,
    };
    const nextHiddenTitles: Record<string, string> = {
      ...current.hiddenThreadTitles,
    };
    for (const item of hiddenCheckboxes) {
      if (!item.input.checked) {
        delete nextHiddenThreads[item.key];
        delete nextHiddenTitles[item.key];
      }
    }

    const updated = updatePrefs({
      boardWidth: widthVal,
      boardWidthChosen: current.boardWidthChosen || widthVal !== current.boardWidth,
      pinMenu: cbPinMenu.input.checked,
      pageLoader: cbPageLoader.input.checked,
      enableHiddenThreads: cbEnableHidden.input.checked,
      hardThreadHiding: cbHardHiding.input.checked,
      enableWatcher: cbEnableWatcher.input.checked,
      autoWatchOwnThreads: cbAutoWatch.input.checked,
      autoWatchReplies: cbAutoWatchReplies.input.checked,
      imageExpanderRES: cbResExpander.input.checked,
      imagePreview: cbImagePreview.input.checked,
      imagePreviewChosen:
        current.imagePreviewChosen || cbImagePreview.input.checked !== current.imagePreview,
      enableFastReply: cbFastReply.input.checked,
      mobileMenuRight: cbMobileRight.input.checked,
      compactTileMenu: cbCompactTileMenu.input.checked,
      twoColumnView: cbTwoColumnView.input.checked,
      postContextMenu: cbContextMenu.input.checked,
      antifloodIndicator: cbAntiflood.input.checked,
      autoUpdate: cbAutoUpdate.input.checked,
      updateIntervalSec: Number.isFinite(parsedInterval) ? parsedInterval : 15,
      lightbox: cbLightbox.input.checked,
      relativeTime: cbRelTime.input.checked,
      uidHighlight: cbUid.input.checked,
      nameIds: cbNameIds.input.checked,
      showRawIdInParens: cbRawIdParens.input.checked,
      floatingDock: cbFloatingDock.input.checked,
      noPostBorders: cbNoPostBorders.input.checked,
      showMascot: cbShowMascot.input.checked,
      mascotWidth: Number(mascotSizeInput.value),
      mascotVariant: selectedMascotVariant(),
      mascotQuality: pickMascotQuality(mascotQualitySelect.value),
      mascotReactions: cbMascotReactions.input.checked,
      // Zapisujemy tylko świadomy wybór: bez niego zmiana domyślnego stroju obejmie też tę osobę.
      mascotOutfit:
        current.mascotOutfit !== undefined || mascotOutfitSelect.value !== effectiveMascotOutfit(current)
          ? (pickMascotOutfit(mascotOutfitSelect.value) ?? current.mascotOutfit)
          : undefined,
      rememberPwd: cbRemember.input.checked,
      showPostPreview: cbPreview.input.checked,
      stackedPostPreviews: cbStackedPreviews.input.checked,
      autoPauseMedia: cbAutoPauseMedia.input.checked,
      domOffloading: cbDomOffloading.input.checked,
      markNewPosts: cbMarkNewPosts.input.checked,
      markRepliesToYou: cbMarkReplies.input.checked,
      boardSettings: nextBoardSettings,
      hiddenThreads: nextHiddenThreads,
      hiddenThreadTitles: nextHiddenTitles,
      userCss: cssArea.value,
      userJsEnabled: cbUserJsEnabled.input.checked,
      userJs: jsArea.value,
    });

    applyLayoutClasses(updated);
    applyUserCss(updated.userCss);
    applyUserJs(updated, true);
    window.dispatchEvent(
      new CustomEvent(EVENTS.PREFS_CHANGED, { detail: updated })
    );
    closeDialog();
  });

  dialog.addEventListener('mutsuba:open-settings', () => {
    syncInputsFromStorage();
    activateTab('general');
    bodyEl.style.height = '';
    bodyEl.style.overflowY = '';
  });

  document.body.appendChild(dialog);
  return dialog;
};

const lockSettingsBodyHeightFromGeneral = (dialog: HTMLDialogElement): void => {
  const bodyEl = dialog.querySelector<HTMLElement>('.settingsBody');
  if (!bodyEl) return;
  window.requestAnimationFrame(() => {
    const maxH = Math.max(240, Math.round(window.innerHeight * 0.72));
    const targetH = Math.min(maxH, Math.max(bodyEl.offsetHeight, bodyEl.scrollHeight));
    if (targetH > 120) {
      bodyEl.style.height = `${targetH}px`;
      bodyEl.style.overflowY = 'auto';
    }
  });
};

const injectSettingsTrigger = (): void => {
  const menu = document.getElementById('menu');
  if (!menu) return;

  const btn = ensureNavIconLink('mutsuba-settings-btn', '#settings', 'Ustawienia', 'Ustawienia', 'settings');

  if (btn.dataset.settingsBound === '1') return;
  btn.dataset.settingsBound = '1';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    const dialog = buildSettingsDialog();
    dialog.dispatchEvent(new CustomEvent('mutsuba:open-settings'));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    lockSettingsBodyHeightFromGeneral(dialog);
  });
};

/**
 * Inicjalizuje przełącznik motywów, własny CSS/JS, klasy układu oraz modal ustawień.
 */
export const initThemeAndSettings = (): void => {
  const prefs = getPrefs();
  applyLayoutClasses(prefs);
  applyUserCss(prefs.userCss);
  applyUserJs(prefs);
  bindStyleChanger();
  injectSettingsTrigger();

  window.addEventListener(EVENTS.PREFS_CHANGED, () => {
    const latest = getPrefs();
    applyLayoutClasses(latest);
    applyUserCss(latest.userCss);
  });
};
