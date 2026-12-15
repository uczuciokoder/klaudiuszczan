/**
 * Warstwa UX: Name ID, kolorowanie i podświetlanie UID, czas relatywny,
 * ukrywanie postów/wątków, menu kontekstowe posta, ustawienia boardów w menu,
 * powiadomienia .haze, Page Loader, pływający dock oraz filtr katalogu.
 */
import {
  bgHeaders,
  el,
  extractVisibleText,
  formatFullDate,
  formatRelativeTime,
  getPageContext,
  pluralPL,
} from '../core/dom';
import { reactMascot } from '../core/mascotReact';
import { NAME_IDS } from '../core/nameids';
import {
  type BoardPrefSetting,
  getPrefs,
  makeEntryKey,
  updatePrefs,
} from '../core/storage';
import { EVENTS, type NotifyMapJSON } from '../core/types';
import { switchTheme } from './theme';

let activeUid = '';

/**
 * Deterministyczny 32-bitowy hash FNV-1a tekstu UID.
 */
const fnv1aHash = (uidText: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < uidText.length; i++) {
    hash ^= uidText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
};

/**
 * Wyznacza deterministyczne przezwisko oraz kolory HSL dla danego ID.
 */
/**
 * Jasność (HSL, nasycenie 70%) tła plakietki ID: 42%, a dla jasnych odcieni niżej, aż biały
 * tekst ma kontrast 4,5:1. Musi liczyć to samo co uidBadgeLightness w internal/templates/nameids.go.
 */
const uidBadgeLightness = (hue: number): number => {
  const contrast = (h: number, s: number, l: number): number => {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = h / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0, g = 0, b = 0;
    if (hp < 1) [r, g] = [c, x];
    else if (hp < 2) [r, g] = [x, c];
    else if (hp < 3) [g, b] = [c, x];
    else if (hp < 4) [g, b] = [x, c];
    else if (hp < 5) [r, b] = [x, c];
    else [r, b] = [c, x];
    const m = l - c / 2;
    const lin = (v: number): number => {
      const w = v + m;
      return w <= 0.03928 ? w / 12.92 : Math.pow((w + 0.055) / 1.055, 2.4);
    };
    return 1.05 / (0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) + 0.05);
  };
  let l = 42;
  while (l > 22 && contrast(hue, 0.7, l / 100) < 4.5) l -= 2;
  return l;
};

const getUidVisualMeta = (
  uidText: string
): { nickname: string; badgeBg: string; softBg: string; softBorder: string } => {
  const hash = fnv1aHash(uidText);
  const hue = hash % 360;
  const nickname =
    NAME_IDS.length > 0 ? NAME_IDS[hash % NAME_IDS.length] : uidText;
  return {
    nickname,
    badgeBg: `hsl(${hue}, 70%, ${uidBadgeLightness(hue)}%)`,
    softBg: `hsla(${hue}, 70%, 50%, 0.18)`,
    softBorder: `hsla(${hue}, 65%, 42%, 0.55)`,
  };
};

/**
 * Odczytuje i zapamiętuje surowe ID z elementu .posteruid (np. z "(ID: abc123)").
 */
const extractRawUid = (uidEl: HTMLElement): string => {
  if (uidEl.dataset.uid) return uidEl.dataset.uid;
  const raw = (uidEl.textContent ?? '').trim();
  const match = raw.match(/ID:\s*([^)\s]+)/i);
  const uid = match
    ? match[1].trim()
    : raw.replace(/^\(ID:\s*|\)$/g, '').trim() || raw;
  if (uid) {
    uidEl.dataset.uid = uid;
  }
  return uid;
};

const applyUidHighlightState = (): void => {
  const posts = document.querySelectorAll<HTMLElement>('.post');
  for (const post of posts) {
    const uidEl = post.querySelector<HTMLElement>('.posteruid');
    const uid = uidEl?.dataset.uid ?? '';
    post.classList.toggle('uidHighlight', activeUid !== '' && uid === activeUid);
  }
  // Wybrane ID: posty tej osoby zostają normalne, wszystkie pozostałe są przygaszone (CSS).
  document.documentElement.classList.toggle('uid-focus', activeUid !== '');
};

/**
 * Licznik postów z danym ID (obok plakietki): sama liczba w kolorze plakietki, jak na starej
 * Mitsubie; kliknięcie działa jak kliknięcie w ID.
 */
const syncUidCount = (uidEl: HTMLElement, isOpPost: boolean): void => {
  const count = uidEl.nextElementSibling;
  if (!(count instanceof HTMLElement) || !count.classList.contains('uidPostCount')) return;
  const badge = uidEl.querySelector<HTMLElement>('.nameIdBadge.colored');
  const hue = uidEl.dataset.hue;
  const color = isOpPost
    ? ''
    : badge?.style.backgroundColor || (hue ? `hsl(${hue}, 70%, ${uidBadgeLightness(Number(hue))}%)` : '');
  count.style.backgroundColor = color;
  count.classList.toggle('isOp', isOpPost);
  if (count.dataset.uidBound !== '1') {
    count.dataset.uidBound = '1';
    count.addEventListener('click', (e) => {
      e.stopPropagation();
      uidEl.click();
    });
  }
};

// Kliknięcie / tapnięcie poza w pełni widocznymi postami wybranego ID przywraca zwykły widok.
let uidFocusOutsideBound = false;
const bindUidFocusOutside = (): void => {
  if (uidFocusOutsideBound) return;
  uidFocusOutsideBound = true;
  document.addEventListener('click', (e) => {
    if (activeUid === '') return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('.post.uidHighlight, .postPreview')) return;
    activeUid = '';
    applyUidHighlightState();
  });
};

const bindUidClick = (uidEl: HTMLElement): void => {
  bindUidFocusOutside();
  if (uidEl.dataset.uidBound === '1') return;
  uidEl.dataset.uidBound = '1';
  uidEl.addEventListener('click', (e) => {
    if (!getPrefs().uidHighlight) return;
    e.stopPropagation();
    const clickedUid = uidEl.dataset.uid ?? '';
    activeUid = activeUid === clickedUid ? '' : clickedUid;
    applyUidHighlightState();
  });
};

const renderSingleUidElement = (
  uidEl: HTMLElement,
  isOpPost: boolean
): string => {
  const uid = extractRawUid(uidEl);
  if (!uid) return '';

  const prefs = getPrefs();

  if (isOpPost) {
    uidEl.style.backgroundColor = '';
    uidEl.style.borderColor = '';
    if (!uidEl.querySelector('.opIdBadge')) {
      uidEl.replaceChildren();
      uidEl.appendChild(el('span', { class: 'opIdBadge' }, 'OP'));
    }
    uidEl.title = prefs.uidHighlight
      ? 'OP (kliknij, aby podświetlić posty OP)'
      : 'OP';
    bindUidClick(uidEl);
    return uid;
  }

  const hasSsrMarkup =
    uidEl.querySelector('.nameIdBadge') !== null &&
    uidEl.querySelector('.rawUidPlain') !== null;

  if (hasSsrMarkup) {
    uidEl.style.backgroundColor = '';
    uidEl.style.borderColor = '';
    if (prefs.nameIds) {
      uidEl.title = prefs.uidHighlight
        ? `ID: ${uid} (kliknij, aby podświetlić posty)`
        : `ID: ${uid}`;
    } else {
      uidEl.title = prefs.uidHighlight
        ? 'Kliknij, aby podświetlić posty tego ID'
        : '';
    }
    bindUidClick(uidEl);
    return uid;
  }

  const meta = getUidVisualMeta(uid);
  uidEl.replaceChildren();

  if (prefs.nameIds) {
    uidEl.style.backgroundColor = '';
    uidEl.style.borderColor = '';

    const badge = el(
      'span',
      {
        class: prefs.uidHighlight ? 'nameIdBadge colored' : 'nameIdBadge',
        title: `ID: ${uid}`,
      },
      meta.nickname
    );
    if (prefs.uidHighlight) {
      badge.style.backgroundColor = meta.badgeBg;
    }
    uidEl.appendChild(badge);

    if (prefs.showRawIdInParens) {
      uidEl.appendChild(document.createTextNode(` (${uid})`));
    }
    uidEl.title = prefs.uidHighlight
      ? `ID: ${uid} (kliknij, aby podświetlić posty)`
      : `ID: ${uid}`;
  } else {
    uidEl.textContent = `(ID: ${uid})`;

    if (prefs.uidHighlight) {
      uidEl.style.backgroundColor = meta.softBg;
      uidEl.style.borderColor = meta.softBorder;
      uidEl.title = 'Kliknij, aby podświetlić posty tego ID';
    } else {
      uidEl.style.backgroundColor = '';
      uidEl.style.borderColor = '';
      uidEl.title = '';
    }
  }

  bindUidClick(uidEl);
  return uid;
};

/**
 * Podgląd cytowania posta spoza strony (pobranego z API) — renderPostElement wstawia surowe
 * „(ID: …)”, a dymek nie jest w wątku, więc zwykłe przetwarzanie go pomija. Tu zamieniamy ID
 * na przezwisko/kolor tak jak w postach na stronie.
 */
export const decoratePreviewUids = (root: ParentNode): void => {
  for (const uidEl of root.querySelectorAll<HTMLElement>('.posteruid')) {
    renderSingleUidElement(uidEl, uidEl.querySelector('.opIdBadge') !== null);
  }
};

const processThreadUids = (threadEl: HTMLElement): void => {
  const opUidEl = threadEl.querySelector<HTMLElement>('.opContainer .posteruid');
  const opUid = opUidEl ? extractRawUid(opUidEl) : '';
  const uidEls = threadEl.querySelectorAll<HTMLElement>('.posteruid');
  const uniqueUids = new Set<string>();

  for (const uidEl of uidEls) {
    const rawUid = extractRawUid(uidEl);
    const isOpPost =
      uidEl.closest('.opContainer') !== null ||
      (opUid !== '' && rawUid === opUid);
    const uid = renderSingleUidElement(uidEl, isOpPost);
    syncUidCount(uidEl, isOpPost);
    if (uid) uniqueUids.add(uid);
  }

  const ctx = getPageContext();
  if (!ctx.isThreadPage) return;

  const opInfo = threadEl.querySelector<HTMLElement>('.opContainer .postInfo');
  if (!opInfo || uniqueUids.size === 0) return;

  const repls = threadEl.querySelectorAll('.postContainer').length;
  const uniqCount = uniqueUids.size;
  const sfr = (repls / uniqCount).toFixed(2);

  let statsEl = opInfo.querySelector<HTMLElement>('.threadStats');
  if (!statsEl) {
    statsEl = el('span', { class: 'threadStats' });
    opInfo.appendChild(statsEl);
  }
  statsEl.textContent = `[ ${repls} repls / ${uniqCount} uniq IDs / ${sfr} SFR ]`;
};

const processUidElements = (root: ParentNode): void => {
  const threads = new Set<HTMLElement>();

  if (root instanceof Element) {
    if (root.classList.contains('thread')) {
      threads.add(root as HTMLElement);
    } else {
      const parentThread = root.closest<HTMLElement>('.thread');
      if (parentThread) {
        threads.add(parentThread);
      }
    }
  }

  const nestedThreads = root.querySelectorAll<HTMLElement>('.thread');
  for (const t of nestedThreads) {
    threads.add(t);
  }

  if (threads.size > 0) {
    for (const threadEl of threads) {
      processThreadUids(threadEl);
    }
    return;
  }

  const looseUids = root.querySelectorAll<HTMLElement>('.posteruid');
  for (const uidEl of looseUids) {
    const isOpPost = uidEl.closest('.opContainer') !== null;
    renderSingleUidElement(uidEl, isOpPost);
    syncUidCount(uidEl, isOpPost);
  }
};

const renderSingleTimeElement = (
  timeEl: HTMLElement,
  useRelative: boolean
): void => {
  if (!timeEl.dataset.origTime) {
    timeEl.dataset.origTime = timeEl.textContent ?? '';
  }
  const rawSec = parseInt(timeEl.dataset.raw ?? '', 10);
  if (!Number.isFinite(rawSec) || rawSec <= 0) return;

  const fullDate = timeEl.dataset.origTime || formatFullDate(rawSec);
  if (useRelative && timeEl.dataset.forceFull !== '1') {
    timeEl.textContent = formatRelativeTime(rawSec);
    timeEl.title = `${fullDate} (kliknij, aby przełączyć)`;
    timeEl.style.cursor = 'pointer';
  } else {
    timeEl.textContent = fullDate;
    if (useRelative) {
      timeEl.title = `${formatRelativeTime(rawSec)} (kliknij, aby przełączyć)`;
      timeEl.style.cursor = 'pointer';
    } else {
      timeEl.removeAttribute('title');
      timeEl.style.cursor = '';
    }
  }
};

const processRelativeTimes = (root: ParentNode): void => {
  const useRelative = getPrefs().relativeTime;
  const timeEls = root.querySelectorAll<HTMLElement>('.dateTime[data-raw]');

  for (const timeEl of timeEls) {
    if (timeEl.dataset.timeBound !== '1') {
      timeEl.dataset.timeBound = '1';
      timeEl.addEventListener('click', () => {
        if (!getPrefs().relativeTime) return;
        timeEl.dataset.forceFull =
          timeEl.dataset.forceFull === '1' ? '0' : '1';
        renderSingleTimeElement(timeEl, true);
      });
    }
    renderSingleTimeElement(timeEl, useRelative);
  }
};

const resolvePostBoardAndId = (
  postContainer: HTMLElement
): { board: string; id: number; isOP: boolean } => {
  const isOP = postContainer.classList.contains('opContainer');
  const idStr = postContainer.id.startsWith('pc')
    ? postContainer.id.slice(2)
    : '';
  const id = parseInt(idStr, 10) || 0;
  const threadEl = postContainer.closest<HTMLElement>('.thread');
  const boardInput = document.querySelector<HTMLInputElement>(
    '#postform input[name="board"], #delform input[name="board"]'
  );
  const board = threadEl?.dataset.board || boardInput?.value || '';
  return { board, id, isOP };
};

const extractThreadTeaser = (postContainer: HTMLElement, id: number): string => {
  const subj = postContainer.querySelector('.subject')?.textContent?.trim();
  const msgEl = postContainer.querySelector<HTMLElement>('.postMessage');
  const msg = extractVisibleText(msgEl).replace(/\s+/g, ' ').trim();
  const combined = [subj, msg].filter(Boolean).join(' — ').replace(/\s+/g, ' ');
  if (!combined) return `Wątek #${id}`;
  return combined.length > 80 ? `${combined.slice(0, 77)}...` : combined;
};

/** Klucz ukrycia wszystkich postów danego ID w wątku ("board:wątek:ID"); '' gdy post nie ma ID. */
const uidKeyForContainer = (postContainer: HTMLElement, board: string): string => {
  const uid = postContainer.querySelector<HTMLElement>('.postInfo .posteruid')?.dataset.uid ?? '';
  const threadEl = postContainer.closest<HTMLElement>('.thread');
  const tid = threadEl?.id.startsWith('t') ? threadEl.id.slice(1) : '';
  if (!uid || !tid || !board) return '';
  return `${board}:${tid}:${uid}`;
};

const containersWithUidKey = (postContainer: HTMLElement, uidKey: string): HTMLElement[] => {
  const scope = postContainer.closest<HTMLElement>('.thread') ?? document;
  return Array.from(scope.querySelectorAll<HTMLElement>('.postContainer')).filter((c) => {
    const { board } = resolvePostBoardAndId(c);
    return uidKeyForContainer(c, board) === uidKey;
  });
};

const toggleUidHidden = (postContainer: HTMLElement, uidKey: string): void => {
  const current = getPrefs();
  if (current.hiddenUids[uidKey]) {
    delete current.hiddenUids[uidKey];
  } else {
    current.hiddenUids[uidKey] = true;
    reactMascot('hide');
  }
  updatePrefs({ hiddenUids: current.hiddenUids });
  for (const c of containersWithUidKey(postContainer, uidKey)) {
    syncHiddenStateOnContainer(c);
  }
};

const syncHiddenStateOnContainer = (postContainer: HTMLElement): void => {
  const { board, id, isOP } = resolvePostBoardAndId(postContainer);
  if (!board || id <= 0) return;

  const key = makeEntryKey(board, id);
  const prefs = getPrefs();
  postContainer.classList.toggle('thumbHidden', Boolean(prefs.hiddenThumbs[key]));
  const target = isOP
    ? postContainer.closest<HTMLElement>('.thread') ?? postContainer
    : postContainer;
  const hiddenClass = isOP ? 'hiddenThread' : 'hiddenPost';

  const enabled = prefs.enableHiddenThreads;
  // Ukrycie po ID dotyczy odpowiedzi — OP z tym ID zostaje (inaczej zniknąłby cały wątek).
  const uidKey = isOP ? '' : uidKeyForContainer(postContainer, board);
  const hiddenByUid = enabled && uidKey !== '' && Boolean(prefs.hiddenUids[uidKey]);
  const isHidden =
    enabled &&
    (isOP
      ? Boolean(prefs.hiddenThreads[key])
      : Boolean(prefs.hiddenPosts[key]) || hiddenByUid);

  const hardHide = isOP && isHidden && prefs.hardThreadHiding;
  target.classList.toggle(hiddenClass, isHidden && !hardHide);
  target.classList.toggle('hardHiddenThread', hardHide);

  const nextHr =
    isOP && target.nextElementSibling?.tagName === 'HR'
      ? (target.nextElementSibling as HTMLElement)
      : null;
  if (nextHr && nextHr.dataset.hiddenByThread === '1') {
    nextHr.style.display = hardHide ? 'none' : '';
  } else if (nextHr && hardHide) {
    nextHr.dataset.hiddenByThread = '1';
    nextHr.style.display = 'none';
  }

  let existingPlaceholder = target.querySelector<HTMLElement>(
    ':scope > .hiddenPlaceholder'
  );
  const placeholderReason = hiddenByUid ? 'uid' : 'entry';
  if (existingPlaceholder && existingPlaceholder.dataset.reason !== placeholderReason) {
    existingPlaceholder.remove();
    existingPlaceholder = null;
  }

  if (isHidden && !hardHide && !existingPlaceholder && hiddenByUid) {
    const uid = uidKey.slice(uidKey.lastIndexOf(':') + 1);
    const showAllBtn = el(
      'button',
      { type: 'button', class: 'inlineActionBtn' },
      '[Pokaż posty tego ID]'
    );
    showAllBtn.addEventListener('click', () => toggleUidHidden(postContainer, uidKey));
    target.prepend(
      el(
        'div',
        { class: 'hiddenPlaceholder', 'data-reason': 'uid' },
        `Ukryty post #${id} (ID: ${uid}) `,
        showAllBtn
      )
    );
  } else if (isHidden && !hardHide && !existingPlaceholder) {
    const label = isOP ? `Ukryty wątek #${id}` : `Ukryty post #${id}`;
    const showBtn = el(
      'button',
      { type: 'button', class: 'inlineActionBtn' },
      '[Pokaż]'
    );
    showBtn.addEventListener('click', () => {
      const current = getPrefs();
      if (isOP) {
        delete current.hiddenThreads[key];
        delete current.hiddenThreadTitles[key];
        updatePrefs({
          hiddenThreads: current.hiddenThreads,
          hiddenThreadTitles: current.hiddenThreadTitles,
        });
      } else {
        delete current.hiddenPosts[key];
        delete current.hiddenPostThreads[key];
        updatePrefs({ hiddenPosts: current.hiddenPosts, hiddenPostThreads: current.hiddenPostThreads });
      }
      syncHiddenStateOnContainer(postContainer);
    });
    const placeholder = el(
      'div',
      { class: 'hiddenPlaceholder', 'data-reason': 'entry' },
      `${label} `,
      showBtn
    );
    target.prepend(placeholder);
  } else if ((!isHidden || hardHide) && existingPlaceholder) {
    existingPlaceholder.remove();
  }
};

const toggleEntryHidden = (postContainer: HTMLElement): void => {
  const { board, id, isOP } = resolvePostBoardAndId(postContainer);
  if (!board || id <= 0) return;
  const key = makeEntryKey(board, id);
  const current = getPrefs();
  if (isOP) {
    if (current.hiddenThreads[key]) {
      delete current.hiddenThreads[key];
      delete current.hiddenThreadTitles[key];
    } else {
      current.hiddenThreads[key] = true;
      current.hiddenThreadTitles[key] = extractThreadTeaser(postContainer, id);
      reactMascot('hide');
    }
    updatePrefs({
      hiddenThreads: current.hiddenThreads,
      hiddenThreadTitles: current.hiddenThreadTitles,
    });
  } else {
    if (current.hiddenPosts[key]) {
      delete current.hiddenPosts[key];
      delete current.hiddenPostThreads[key];
    } else {
      current.hiddenPosts[key] = true;
      reactMascot('hide');
      const threadEl = postContainer.closest<HTMLElement>('.thread');
      const tid = threadEl?.id.startsWith('t') ? parseInt(threadEl.id.slice(1), 10) : 0;
      if (tid > 0) current.hiddenPostThreads[key] = tid;
    }
    updatePrefs({ hiddenPosts: current.hiddenPosts, hiddenPostThreads: current.hiddenPostThreads });
  }
  syncHiddenStateOnContainer(postContainer);
};

/**
 * Kontenery postów w root — także sam root, gdy jest postem (doczytane posty przychodzą
 * w zdarzeniu POSTS_ADDED jako pojedyncze .postContainer, a querySelectorAll ich nie obejmuje).
 */
const postContainersIn = (root: ParentNode): HTMLElement[] => {
  const found = Array.from(root.querySelectorAll<HTMLElement>('.postContainer'));
  if (root instanceof HTMLElement && root.matches('.postContainer')) found.unshift(root);
  return found;
};

const attachHideButtons = (root: ParentNode): void => {
  const enableHidden = getPrefs().enableHiddenThreads;
  document.documentElement.classList.toggle('hide-buttons-disabled', !enableHidden);
  const containers = postContainersIn(root);
  for (const container of containers) {
    const postInfo = container.querySelector<HTMLElement>('.postInfo');
    if (postInfo) {
      let btn = postInfo.querySelector<HTMLButtonElement>('.hideEntryBtn');
      if (enableHidden && !btn) {
        const { board, id, isOP } = resolvePostBoardAndId(container);
        if (board && id > 0) {
          btn = el(
            'button',
            {
              type: 'button',
              class: 'inlineActionBtn hideEntryBtn',
              title: isOP ? 'Ukryj cały wątek' : 'Ukryj ten post',
            },
            '[Ukryj]'
          );
          postInfo.appendChild(document.createTextNode(' '));
          postInfo.appendChild(btn);
        }
      }
      if (btn) {
        btn.style.display = enableHidden ? '' : 'none';
        if (btn.dataset.hideBound !== '1') {
          btn.dataset.hideBound = '1';
          btn.addEventListener('click', () => {
            toggleEntryHidden(container);
          });
        }
      }
    }
    syncHiddenStateOnContainer(container);
  }
};

// Menu kontekstowe posta (☰ zamiast checkboxów usuwania) + wskaźniki zaznaczenia
const DELETION_CHECK_SELECTOR =
  'input.deletionCheck, input[type="checkbox"][name^="del%"], input[type="checkbox"][name="del[]"]';

let openContextMenu: HTMLElement | null = null;
let openContextTrigger: HTMLElement | null = null;
let openContextAtMs = 0;
let openContextScrollY = 0;
let openContextWidth = 0;
let contextListenersBound = false;
let selectionListenersBound = false;

const updateSelectedSummary = (): void => {
  const checkedCount = Array.from(
    document.querySelectorAll<HTMLInputElement>(DELETION_CHECK_SELECTOR)
  ).filter((cb) => cb.checked).length;

  const delForms = document.querySelectorAll<HTMLElement>('.deleteform');
  for (const formBox of delForms) {
    let statusEl = formBox.querySelector<HTMLElement>('.delSelectedStatus');
    if (checkedCount === 0) {
      if (statusEl) {
        statusEl.hidden = true;
      }
      continue;
    }

    if (!statusEl) {
      const countEl = el('span', { class: 'delSelectedCount' });
      const clearBtn = el(
        'button',
        {
          type: 'button',
          class: 'inlineActionBtn delClearSelectionBtn',
          title: 'Odznacz wszystkie zaznaczone posty i wątki',
        },
        '[Wyczyść]'
      );
      clearBtn.addEventListener('click', () => {
        const allChecks = document.querySelectorAll<HTMLInputElement>(
          DELETION_CHECK_SELECTOR
        );
        for (const cb of allChecks) {
          if (cb.checked) {
            cb.checked = false;
            syncSelectionForCheckbox(cb);
          }
        }
        updateSelectedSummary();
      });
      statusEl = el(
        'span',
        { class: 'delSelectedStatus' },
        countEl,
        document.createTextNode(' '),
        clearBtn
      );
      formBox.insertBefore(statusEl, formBox.firstChild);
    }

    const countSpan = statusEl.querySelector<HTMLElement>('.delSelectedCount');
    if (countSpan) {
      countSpan.textContent = `Zaznaczono: ${checkedCount}`;
    }
    statusEl.hidden = false;
  }
};

const syncSelectionForCheckbox = (chk: HTMLInputElement): void => {
  const checked = chk.checked;
  const container = chk.closest<HTMLElement>('.postContainer');
  if (container) {
    container.classList.toggle('post-selected', checked);
    const ctxBtn = container.querySelector<HTMLButtonElement>('.postContextBtn');
    if (ctxBtn) {
      ctxBtn.classList.toggle('is-selected', checked);
      ctxBtn.setAttribute('aria-pressed', checked ? 'true' : 'false');
    }

    const postInfo =
      chk.closest<HTMLElement>('.postInfo') ??
      container.querySelector<HTMLElement>('.postInfo');
    if (postInfo) {
      const existingBadge =
        postInfo.querySelector<HTMLButtonElement>('.postSelectedBadge');
      // Bez menu ☰ zaznaczenie widać w samym checkboksie — plakietka byłaby powtórzeniem.
      if (checked && getPrefs().postContextMenu) {
        if (!existingBadge) {
          const badge = el(
            'button',
            {
              type: 'button',
              class: 'postSelectedBadge',
              title: 'Zaznaczony do grupowego raportu lub usunięcia (kliknij, aby odznaczyć)',
            },
            '✓ Zaznaczony'
          );
          badge.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            setDeletionChecked(chk, false);
          });
          const ctxWrap = postInfo.querySelector<HTMLElement>('.postContextWrap');
          const anchorEl = ctxWrap ?? chk;
          anchorEl.insertAdjacentElement('afterend', badge);
        }
      } else if (existingBadge) {
        existingBadge.remove();
      }
    }
  }

  const row = chk.closest<HTMLElement>('tr.thread');
  if (row) {
    row.classList.toggle('post-selected', checked);
  }
};

const setDeletionChecked = (chk: HTMLInputElement, checked: boolean): void => {
  chk.checked = checked;
  syncSelectionForCheckbox(chk);
  updateSelectedSummary();
  updateMultiSelectBar();
};

const ensureSelectionGlobalListeners = (): void => {
  if (selectionListenersBound) return;
  selectionListenersBound = true;
  document.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') {
      return;
    }
    if (!target.matches(DELETION_CHECK_SELECTOR)) return;
    syncSelectionForCheckbox(target);
    updateSelectedSummary();
    updateMultiSelectBar();
  });
  document.addEventListener('reset', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLFormElement) || target.id !== 'delform') return;
    window.requestAnimationFrame(() => syncPostSelectionState(document));
  });
  window.addEventListener('pageshow', () => {
    syncPostSelectionState(document);
  });
};

const syncPostSelectionState = (root: ParentNode = document): void => {
  ensureSelectionGlobalListeners();
  const checkboxes = root.querySelectorAll<HTMLInputElement>(DELETION_CHECK_SELECTOR);
  for (const chk of checkboxes) {
    syncSelectionForCheckbox(chk);
  }
  updateSelectedSummary();
};

const closeActiveContextMenu = (): void => {
  if (openContextMenu) {
    openContextMenu.remove();
    openContextMenu = null;
  }
  openContextTrigger = null;
};

const submitDelFormAction = (
  delForm: HTMLFormElement,
  action: 'report' | 'delete'
): void => {
  const submitBtn =
    action === 'report'
      ? (delForm.querySelector<HTMLInputElement | HTMLButtonElement>(
          'input[name="report"], button[name="report"]'
        ) ??
        document.querySelector<HTMLInputElement | HTMLButtonElement>(
          '.deleteform input[name="report"], .deleteform button[name="report"]'
        ))
      : (delForm.querySelector<HTMLInputElement | HTMLButtonElement>(
          '#delFdelete, input[name="delete"], button[name="delete"]'
        ) ??
        document.querySelector<HTMLInputElement | HTMLButtonElement>(
          '.deleteform #delFdelete, .deleteform input[name="delete"], .deleteform button[name="delete"]'
        ));

  if (
    submitBtn &&
    submitBtn.form === delForm &&
    typeof delForm.requestSubmit === 'function'
  ) {
    try {
      delForm.requestSubmit(submitBtn);
      return;
    } catch {
      // Fallback poniżej, jeśli przeglądarka odrzuci ukryty submitter.
    }
  }

  for (const prev of delForm.querySelectorAll('input[data-ctx-action="1"]')) {
    prev.remove();
  }
  const actionInput = el('input', {
    type: 'hidden',
    name: action,
    value: action === 'report' ? 'Raportuj' : 'Usuń',
    'data-ctx-action': '1',
  });
  delForm.appendChild(actionInput);
  // requestSubmit wywołuje zdarzenie submit, więc formularz idzie w tle (ajaxForms.ts).
  if (typeof delForm.requestSubmit === 'function') {
    delForm.requestSubmit();
  } else {
    delForm.submit();
  }
  actionInput.remove();
};


/** Zgłasza wszystkie zaznaczone posty (pyta o powód). */
const reportSelectedPosts = (): void => {
  const delForm = document.getElementById('delform') as HTMLFormElement | null;
  if (!delForm) return;
  const reasonInput =
    delForm.querySelector<HTMLInputElement>('input[name="reason"]') ??
    document.querySelector<HTMLInputElement>('.deleteform input[name="reason"]');
  const reason = window.prompt('Podaj powód zgłoszenia:', reasonInput?.value ?? '');
  if (reason === null) return;
  if (reasonInput) reasonInput.value = reason;
  submitDelFormAction(delForm, 'report');
};

/** Usuwa wszystkie zaznaczone posty (pyta o hasło, jeśli puste — poza zalogowaną załogą, która usuwa bez hasła). */
const deleteSelectedPosts = (): void => {
  const delForm = document.getElementById('delform') as HTMLFormElement | null;
  if (!delForm) return;
  const pwdInput =
    (document.getElementById('delFormKey') as HTMLInputElement | null) ??
    document.querySelector<HTMLInputElement>('.deleteform input[name="delkey"]');
  const staff =
    document.body.classList.contains('has-mod-sidebar') || document.getElementById('live-mod-sidebar') !== null;
  if (pwdInput && !pwdInput.value.trim() && !staff) {
    const entered = window.prompt('Podaj hasło do usunięcia posta:', '');
    if (entered === null) return;
    pwdInput.value = entered;
  }
  submitDelFormAction(delForm, 'delete');
};

// --- Tryb "Zaznacz wiele": kliknięcie w treść posta zaznacza / odznacza go ---
let multiSelectBar: HTMLElement | null = null;
let multiSelectListenersBound = false;

const isMultiSelectActive = (): boolean =>
  document.documentElement.classList.contains('multi-select-mode');

const countSelectedPosts = (): number =>
  Array.from(document.querySelectorAll<HTMLInputElement>(DELETION_CHECK_SELECTOR)).filter(
    (cb) => cb.checked
  ).length;

const updateMultiSelectBar = (): void => {
  const countEl = multiSelectBar?.querySelector<HTMLElement>('.multiSelectCount');
  if (countEl) countEl.textContent = `Zaznaczono: ${countSelectedPosts()}`;
};

const exitMultiSelect = (): void => {
  document.documentElement.classList.remove('multi-select-mode');
  multiSelectBar?.remove();
  multiSelectBar = null;
};

const deletionCheckOf = (container: HTMLElement): HTMLInputElement | null =>
  container.querySelector<HTMLInputElement>(
    '.postInfo input[type="checkbox"][name^="del%"], .postInfo input.deletionCheck'
  );

const ensureMultiSelectListeners = (): void => {
  if (multiSelectListenersBound) return;
  multiSelectListenersBound = true;
  document.addEventListener('click', (e) => {
    if (!isMultiSelectActive()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    // Linki, przyciski, pola, pliki i menu działają normalnie.
    if (
      target.closest(
        'a, button, input, textarea, select, label, video, audio, iframe, .file, .postContextMenu, .multiSelectBar'
      )
    ) {
      return;
    }
    const container = target.closest<HTMLElement>('.postContainer');
    if (!container) return;
    if ((window.getSelection()?.toString() ?? '') !== '') return;
    const chk = deletionCheckOf(container);
    if (!chk) return;
    e.preventDefault();
    setDeletionChecked(chk, !chk.checked);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isMultiSelectActive()) exitMultiSelect();
  });
};

const enterMultiSelect = (): void => {
  ensureMultiSelectListeners();
  document.documentElement.classList.add('multi-select-mode');
  if (!multiSelectBar) {
    const reportBtn = el('button', { type: 'button', class: 'mutsubaBtn' }, 'Zgłoś zaznaczone');
    reportBtn.addEventListener('click', () => {
      if (countSelectedPosts() === 0) return;
      reportSelectedPosts();
    });
    const deleteBtn = el('button', { type: 'button', class: 'mutsubaBtn' }, 'Usuń zaznaczone');
    deleteBtn.addEventListener('click', () => {
      if (countSelectedPosts() === 0) return;
      deleteSelectedPosts();
    });
    const doneBtn = el('button', { type: 'button', class: 'mutsubaBtn' }, 'Zakończ');
    doneBtn.addEventListener('click', exitMultiSelect);
    multiSelectBar = el(
      'div',
      { class: 'multiSelectBar', role: 'status' },
      el('strong', { class: 'multiSelectCount' }, ''),
      el('span', { class: 'multiSelectHint' }, 'Klikaj w treść postów, aby je zaznaczyć (Esc kończy).'),
      reportBtn,
      deleteBtn,
      doneBtn
    );
    document.body.appendChild(multiSelectBar);
  }
  updateMultiSelectBar();
};

const openPostContextMenu = (btn: HTMLButtonElement): void => {
  const alreadyHere = openContextMenu !== null && openContextTrigger === btn;
  closeActiveContextMenu();
  if (alreadyHere) return;

  const postInfo = btn.closest<HTMLElement>('.postInfo');
  const rawDelChk =
    postInfo?.querySelector<HTMLInputElement>(
      'input[type="checkbox"][name^="del%"], input.deletionCheck'
    ) ?? null;

  let container = btn.closest<HTMLElement>('.postContainer');
  let board = '';
  let id = 0;
  let isOP = false;

  if (container) {
    const resolved = resolvePostBoardAndId(container);
    board = resolved.board;
    id = resolved.id;
    isOP = resolved.isOP;
  } else if (rawDelChk?.name.startsWith('del%')) {
    const parts = rawDelChk.name.split('%');
    board = parts[1] ?? '';
    id = parseInt(parts[2] ?? '', 10) || 0;
    if (id > 0) {
      container = document.getElementById(`pc${id}`);
      isOP = container?.classList.contains('opContainer') ?? false;
    }
  }

  const realDelChk =
    (container?.querySelector<HTMLInputElement>(
      '.postInfo input[type="checkbox"][name^="del%"], .postInfo input.deletionCheck'
    ) ?? rawDelChk);
  if (!realDelChk) return;

  const key = board && id > 0 ? makeEntryKey(board, id) : '';
  const curPrefs = getPrefs();
  const isHidden = key
    ? isOP
      ? Boolean(curPrefs.hiddenThreads[key])
      : Boolean(curPrefs.hiddenPosts[key])
    : false;

  const toggleCheckBtn = el(
    'button',
    { type: 'button' },
    realDelChk.checked ? 'Odznacz' : 'Zaznacz'
  );
  toggleCheckBtn.addEventListener('click', () => {
    setDeletionChecked(realDelChk, !realDelChk.checked);
    closeActiveContextMenu();
  });

  const toggleHideBtn = container
    ? el('button', { type: 'button' }, isHidden ? 'Pokaż' : 'Ukryj')
    : null;
  if (toggleHideBtn && container) {
    const targetContainer = container;
    toggleHideBtn.addEventListener('click', () => {
      toggleEntryHidden(targetContainer);
      closeActiveContextMenu();
    });
  }

  // Ukrywanie miniaturek plików tylko w tym poście (zapamiętywane w prefs).
  const hasThumbs = Boolean(
    container?.querySelector('.fileThumb, .fileEmbed, .expandedMediaWrap')
  );
  const thumbHidden = key ? Boolean(curPrefs.hiddenThumbs[key]) : false;
  const toggleThumbBtn =
    container && key && (hasThumbs || thumbHidden)
      ? el(
          'button',
          { type: 'button' },
          thumbHidden ? 'Pokaż miniaturkę' : 'Ukryj miniaturkę'
        )
      : null;
  if (toggleThumbBtn && container) {
    const targetContainer = container;
    toggleThumbBtn.addEventListener('click', () => {
      const current = getPrefs();
      if (current.hiddenThumbs[key]) {
        delete current.hiddenThumbs[key];
      } else {
        current.hiddenThumbs[key] = true;
        for (const media of targetContainer.querySelectorAll<HTMLMediaElement>(
          'video, audio'
        )) {
          media.pause();
        }
      }
      updatePrefs({ hiddenThumbs: current.hiddenThumbs });
      syncHiddenStateOnContainer(targetContainer);
      closeActiveContextMenu();
    });
  }

  const multiBtn = el(
    'button',
    { type: 'button' },
    isMultiSelectActive() ? 'Zakończ zaznaczanie' : 'Zaznacz wiele'
  );
  multiBtn.addEventListener('click', () => {
    closeActiveContextMenu();
    if (isMultiSelectActive()) {
      exitMultiSelect();
      return;
    }
    setDeletionChecked(realDelChk, true);
    enterMultiSelect();
  });

  // Ukrycie wszystkich postów z tym samym ID w wątku.
  const uidKey = container && board ? uidKeyForContainer(container, board) : '';
  let toggleUidBtn: HTMLButtonElement | null = null;
  if (container && uidKey && curPrefs.enableHiddenThreads) {
    const uidHidden = Boolean(curPrefs.hiddenUids[uidKey]);
    // OP z tym ID nie jest ukrywany, więc liczymy tylko odpowiedzi.
    const sameUid = containersWithUidKey(container, uidKey).filter(
      (c) => !c.classList.contains('opContainer')
    ).length;
    toggleUidBtn = el(
      'button',
      { type: 'button' },
      uidHidden ? 'Pokaż posty tego ID' : `Ukryj posty tego ID (${sameUid})`
    );
    const targetContainer = container;
    toggleUidBtn.addEventListener('click', () => {
      closeActiveContextMenu();
      toggleUidHidden(targetContainer, uidKey);
    });
  }

  const reportBtn = el('button', { type: 'button' }, 'Raportuj');
  reportBtn.addEventListener('click', () => {
    closeActiveContextMenu();
    setDeletionChecked(realDelChk, true);
    reportSelectedPosts();
  });

  const deleteBtn = el('button', { type: 'button' }, 'Usuń');
  deleteBtn.addEventListener('click', () => {
    closeActiveContextMenu();
    setDeletionChecked(realDelChk, true);
    deleteSelectedPosts();
  });

  const menu = el(
    'div',
    { class: 'postContextMenu', role: 'menu' },
    toggleCheckBtn,
    multiBtn,
    toggleHideBtn,
    toggleUidBtn,
    toggleThumbBtn,
    reportBtn,
    deleteBtn
  );
  document.body.appendChild(menu);
  const btnRect = btn.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let top = btnRect.bottom + 2;
  if (top + menuRect.height > window.innerHeight - 8) {
    top = Math.max(8, btnRect.top - menuRect.height - 2);
  }
  const left = Math.max(
    8,
    Math.min(btnRect.left, window.innerWidth - menuRect.width - 8)
  );
  menu.style.top = `${Math.round(top)}px`;
  menu.style.left = `${Math.round(left)}px`;
  openContextMenu = menu;
  openContextTrigger = btn;
  openContextAtMs = performance.now();
  openContextScrollY = window.scrollY;
  openContextWidth = window.innerWidth;
};

const ensureContextMenuGlobalListeners = (): void => {
  if (contextListenersBound) return;
  contextListenersBound = true;
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const triggerBtn = target?.closest<HTMLButtonElement>('.postContextBtn');
    if (triggerBtn) {
      e.preventDefault();
      e.stopPropagation();
      openPostContextMenu(triggerBtn);
      return;
    }
    if (!openContextMenu) return;
    if (target?.closest('.postContextMenu')) {
      return;
    }
    closeActiveContextMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeActiveContextMenu();
  });
  window.addEventListener(
    'scroll',
    () => {
      if (!openContextMenu) return;
      // Na mobile dotyk lub chowanie paska adresu potrafi wywołać drobny scroll zaraz po tapnięciu.
      if (performance.now() - openContextAtMs < 260) return;
      if (Math.abs(window.scrollY - openContextScrollY) < 28) return;
      closeActiveContextMenu();
    },
    { passive: true }
  );
  window.addEventListener('resize', () => {
    if (!openContextMenu) return;
    if (Math.abs(window.innerWidth - openContextWidth) < 2) return;
    closeActiveContextMenu();
  });
};

const syncPostContextMenus = (root: ParentNode = document): void => {
  ensureContextMenuGlobalListeners();
  const enabled = getPrefs().postContextMenu;
  document.documentElement.classList.toggle('post-context-menu', enabled);
  if (!enabled) return;

  const containers = postContainersIn(root);

  for (const container of containers) {
    const postInfo = container.querySelector<HTMLElement>('.postInfo');
    if (!postInfo) continue;
    const delChk = postInfo.querySelector<HTMLInputElement>(
      'input[type="checkbox"][name^="del%"], input.deletionCheck'
    );
    if (!delChk) continue;

    let wrap = postInfo.querySelector<HTMLElement>('.postContextWrap');
    let btn = wrap?.querySelector<HTMLButtonElement>('.postContextBtn') ?? null;
    if (!wrap || !btn) {
      btn = el(
        'button',
        {
          type: 'button',
          class: 'postContextBtn',
          title: 'Menu posta',
          'aria-label': 'Menu posta',
        },
        '☰'
      );
      wrap = el('span', { class: 'postContextWrap' }, btn);
      delChk.insertAdjacentElement('afterend', wrap);
    }
    btn.classList.toggle('is-selected', delChk.checked);
    btn.setAttribute('aria-pressed', delChk.checked ? 'true' : 'false');
    btn.dataset.ctxBound = '1';
  }
};

// Zarządzanie paskiem boardów (#menu), powiadomieniami (/notify.json -> .haze) i overboardem (/*/)
interface MenuGroupSnapshot {
  groupEl: HTMLElement;
  titleEl: HTMLElement | null;
  links: HTMLAnchorElement[];
}

let menuSnapshot: MenuGroupSnapshot[] | null = null;
let notifyTimerId: number | null = null;

const captureMenuSnapshot = (): MenuGroupSnapshot[] => {
  if (menuSnapshot) return menuSnapshot;
  const groups = Array.from(
    document.querySelectorAll<HTMLElement>('#menu .navGroup')
  );
  menuSnapshot = groups.map((groupEl) => ({
    groupEl,
    titleEl: groupEl.querySelector<HTMLElement>('.navGroupTitle'),
    links: Array.from(groupEl.querySelectorAll<HTMLAnchorElement>('a[data-short]')),
  }));
  return menuSnapshot;
};

const bindMenuBoardClickAck = (link: HTMLAnchorElement, short: string): void => {
  if (link.dataset.notifyAckBound === '1') return;
  link.dataset.notifyAckBound = '1';
  link.addEventListener('click', () => {
    const latestId = parseInt(link.dataset.latestNotifyId ?? '0', 10) || 0;
    if (latestId <= 0) return;
    const prefs = getPrefs();
    const cur = prefs.boardSettings[short] ?? {
      order: 0,
      link: true,
      notify: true,
      over: true,
      lastNotifyId: 0,
    };
    if (latestId > cur.lastNotifyId) {
      prefs.boardSettings[short] = { ...cur, lastNotifyId: latestId };
      updatePrefs({ boardSettings: prefs.boardSettings });
    }
    const haze = link.querySelector(':scope > .haze');
    if (haze) {
      haze.remove();
    }
  });
};

const applyMenuBoardSettings = (): void => {
  const snapshot = captureMenuSnapshot();
  if (snapshot.length === 0) return;

  const prefs = getPrefs();
  const settings = prefs.boardSettings;
  if (Object.keys(settings).length === 0) {
    for (const group of snapshot) {
      for (const link of group.links) {
        const short = (link.dataset.short ?? '').trim();
        if (short) bindMenuBoardClickAck(link, short);
      }
    }
    return;
  }

  snapshot.forEach((group, gIdx) => {
    const orderedLinks = group.links
      .map((a, idx) => {
        const short = (a.dataset.short ?? '').trim();
        const cfg: BoardPrefSetting | undefined = settings[short];
        return {
          a,
          short,
          visible: cfg ? cfg.link : true,
          order: cfg ? cfg.order : gIdx * 1000 + idx,
          idx,
        };
      })
      .sort((x, y) => x.order - y.order || x.idx - y.idx);

    const visibleItems = orderedLinks.filter((it) => it.visible);
    group.groupEl.replaceChildren();
    if (visibleItems.length === 0) {
      group.groupEl.hidden = true;
      group.groupEl.style.display = 'none';
      return;
    }
    group.groupEl.hidden = false;
    group.groupEl.style.display = '';
    if (group.titleEl) {
      group.groupEl.appendChild(group.titleEl);
      group.groupEl.appendChild(document.createTextNode(' '));
    }
    group.groupEl.appendChild(el('span', { class: 'navBrackets' }, '[ '));
    visibleItems.forEach((it) => {
      it.a.hidden = false;
      it.a.style.display = '';
      bindMenuBoardClickAck(it.a, it.short);
      group.groupEl.appendChild(it.a);
    });
    group.groupEl.appendChild(el('span', { class: 'navBrackets' }, ' ]'));
  });
};

const applyOverboardFilter = (): void => {
  const ctx = getPageContext();
  const isOverboard =
    ctx.board === '*' || window.location.pathname.startsWith('/*/');
  if (!isOverboard) return;

  const settings = getPrefs().boardSettings;
  const threads = document.querySelectorAll<HTMLElement>('.board > .thread[data-board]');
  for (const threadEl of threads) {
    const b = (threadEl.dataset.board ?? '').trim();
    if (!b) continue;
    const hideOnOver = settings[b]?.over === false;
    threadEl.style.display = hideOnOver ? 'none' : '';
    const nextEl = threadEl.nextElementSibling;
    if (nextEl?.tagName === 'HR') {
      (nextEl as HTMLElement).style.display = hideOnOver ? 'none' : '';
    }
  }
};

const pollBoardNotifications = async (): Promise<void> => {
  const prefs = getPrefs();
  const menuBoards = new Set<string>();
  for (const a of document.querySelectorAll<HTMLAnchorElement>('#menu .navGroup a[data-short]')) {
    const s = (a.dataset.short ?? '').trim();
    if (s) menuBoards.add(s);
  }
  for (const s of Object.keys(prefs.boardSettings)) {
    menuBoards.add(s);
  }

  const notifyBoards: Array<[string, BoardPrefSetting]> = [];
  Array.from(menuBoards).forEach((short, idx) => {
    const existing = prefs.boardSettings[short];
    const notifyEnabled = existing ? existing.notify : short !== '*';
    if (!notifyEnabled) return;
    notifyBoards.push([
      short,
      existing ?? {
        order: idx,
        link: true,
        notify: true,
        over: true,
        lastNotifyId: 0,
      },
    ]);
  });

  // Usuń stare badge, jeśli użytkownik wyłączył notify
  const existingHazes = document.querySelectorAll<HTMLElement>('#menu .haze');
  if (notifyBoards.length === 0) {
    for (const h of existingHazes) h.remove();
    return;
  }

  try {
    const res = await fetch('/notify.json', { credentials: 'same-origin', headers: bgHeaders() });
    if (!res.ok) return;
    const notifyMap = (await res.json()) as NotifyMapJSON;
    const ctx = getPageContext();
    let changedPrefs = false;
    const nextBoardSettings = { ...prefs.boardSettings };

    for (const [short, cfg] of notifyBoards) {
      const latestId = notifyMap[short] ?? 0;
      const link = document.querySelector<HTMLAnchorElement>(
        `#menu .navGroup a[data-short="${CSS.escape(short)}"]`
      );
      if (link && latestId > 0) {
        link.dataset.latestNotifyId = String(latestId);
      }

      if (latestId > 0 && (cfg.lastNotifyId === 0 || ctx.board === short)) {
        if (latestId > cfg.lastNotifyId) {
          nextBoardSettings[short] = { ...cfg, lastNotifyId: latestId };
          changedPrefs = true;
        }
      }

      const effectiveLast = nextBoardSettings[short]?.lastNotifyId ?? cfg.lastNotifyId;
      const diff = latestId > effectiveLast && effectiveLast > 0 ? latestId - effectiveLast : 0;

      if (!link) continue;
      const existingHaze = link.querySelector<HTMLElement>(':scope > .haze');

      if (diff > 0) {
        const badgeText = diff > 99 ? '99' : String(diff);
        const titleText = `${diff} ${pluralPL(diff, 'nowy post', 'nowe posty', 'nowych postów')} na /${short}/`;
        if (existingHaze) {
          existingHaze.textContent = badgeText;
          existingHaze.title = titleText;
        } else {
          link.appendChild(
            el(
              'span',
              { class: 'haze', title: titleText },
              badgeText
            )
          );
        }
      } else if (existingHaze) {
        existingHaze.remove();
      }
    }

    if (changedPrefs) {
      updatePrefs({ boardSettings: nextBoardSettings });
    }
  } catch {
    // Cicha obsługa błędu sieci dla powiadomień.
  }
};

// Przycisk "przeczytane": wszystkie dymki .haze znikają, a liczenie zaczyna się od
// bieżącego najnowszego posta na każdym boardzie.
const resetAllHazes = async (): Promise<void> => {
  for (const h of document.querySelectorAll<HTMLElement>('#menu .haze')) h.remove();
  let notifyMap: NotifyMapJSON | null = null;
  try {
    const res = await fetch('/notify.json', { credentials: 'same-origin', cache: 'no-store', headers: bgHeaders() });
    if (res.ok) notifyMap = (await res.json()) as NotifyMapJSON;
  } catch {
    /* bez sieci: użyj ostatnich znanych numerów z linków */
  }
  const prefs = getPrefs();
  const next = { ...prefs.boardSettings };
  // Kolejność jak w pollBoardNotifications (najpierw linki menu), bo dla boardów bez
  // zapisanych ustawień indeks staje się domyślnym "order".
  const shorts = new Set<string>();
  const links = document.querySelectorAll<HTMLAnchorElement>('#menu .navGroup a[data-short]');
  links.forEach((a) => {
    const s = (a.dataset.short ?? '').trim();
    if (s) shorts.add(s);
  });
  for (const s of Object.keys(next)) shorts.add(s);
  let idx = -1;
  for (const short of shorts) {
    idx++;
    const link = document.querySelector<HTMLAnchorElement>(
      `#menu .navGroup a[data-short="${CSS.escape(short)}"]`
    );
    const latest =
      notifyMap?.[short] ?? (parseInt(link?.dataset.latestNotifyId ?? '0', 10) || 0);
    if (latest <= 0) continue;
    if (link) link.dataset.latestNotifyId = String(latest);
    const cur = next[short] ?? {
      order: idx,
      link: true,
      notify: short !== '*',
      over: true,
      lastNotifyId: 0,
    };
    next[short] = { ...cur, lastNotifyId: Math.max(cur.lastNotifyId, latest) };
  }
  updatePrefs({ boardSettings: next });
};

const initHazeResetButton = (): void => {
  const btn = document.getElementById('mutsuba-haze-reset-btn');
  if (!btn || btn.dataset.bound === '1') return;
  btn.dataset.bound = '1';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    void resetAllHazes();
  });
};

const syncBoardNotificationsTimer = (): void => {
  void pollBoardNotifications();
  if (notifyTimerId === null) {
    notifyTimerId = window.setInterval(() => {
      if (!document.hidden) {
        void pollBoardNotifications();
      }
    }, 30_000);
  }
};

// Page Loader (automatyczne doczytywanie kolejnych stron boardu po przewinięciu)
let pageLoaderBound = false;
let pageLoaderInFlight = false;
const loadedPageUrls = new Set<string>();

const tryLoadNextBoardPage = async (): Promise<void> => {
  if (!getPrefs().pageLoader || pageLoaderInFlight) return;
  const ctx = getPageContext();
  if (!ctx.isBoardPage) return;

  const nearBottom =
    window.innerHeight + window.scrollY >=
    document.documentElement.scrollHeight - 360;
  if (!nearBottom) return;

  const nextLink = document.querySelector<HTMLAnchorElement>('.pagelist .next a');
  const nextHref = nextLink?.getAttribute('href') ?? '';
  if (!nextHref || loadedPageUrls.has(nextHref)) return;

  const boardWrap = document.querySelector<HTMLElement>('.board');
  if (!boardWrap) return;

  pageLoaderInFlight = true;
  loadedPageUrls.add(nextHref);
  // Lista stron jest przy page loaderze ukryta — pokazujemy krótki napis na czas pobierania.
  let loadingNote = document.getElementById('pageLoaderNote');
  if (!loadingNote) {
    loadingNote = el('div', { id: 'pageLoaderNote', class: 'pageLoaderNote', role: 'status' }, 'Wczytywanie kolejnej strony…');
    boardWrap.after(loadingNote);
  }
  loadingNote.hidden = false;

  try {
    const res = await fetch(nextHref, { credentials: 'same-origin' });
    if (!res.ok) return;
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const fetchedBoard = doc.querySelector('.board');
    if (!fetchedBoard) return;

    const addedThreads: HTMLElement[] = [];
    const frag = document.createDocumentFragment();
    // Wątki przesuwają się między stronami (bumpy, nowe tematy) w czasie przewijania —
    // pomijamy te, które już są na stronie, razem z ich separatorem <hr>.
    const isAlreadyShown = (threadNode: Element): boolean => {
      if (!threadNode.id) return false;
      const existing = document.getElementById(threadNode.id);
      if (!existing || !existing.classList.contains('thread')) return false;
      const board = (threadNode as HTMLElement).dataset.board ?? '';
      return !board || (existing.dataset.board ?? '') === board;
    };
    let skipNextHr = false;
    for (const child of Array.from(fetchedBoard.children)) {
      if (child.classList.contains('thread')) {
        if (isAlreadyShown(child)) {
          skipNextHr = true;
          continue;
        }
        skipNextHr = false;
        const imported = document.importNode(child, true) as HTMLElement;
        frag.appendChild(imported);
        addedThreads.push(imported);
      } else if (child.tagName === 'HR') {
        if (skipNextHr) {
          skipNextHr = false;
          continue;
        }
        frag.appendChild(document.importNode(child, true));
      }
    }

    if (addedThreads.length > 0) {
      boardWrap.appendChild(frag);
      for (const th of addedThreads) {
        enhancePostsUX(th);
      }
      applyOverboardFilter();
      window.dispatchEvent(
        new CustomEvent(EVENTS.POSTS_ADDED, { detail: { nodes: addedThreads } })
      );
    }

    const curPagelist = document.querySelector('.pagelist');
    const newPagelist = doc.querySelector('.pagelist');
    if (curPagelist && newPagelist) {
      curPagelist.replaceWith(document.importNode(newPagelist, true));
    }
  } catch {
    loadedPageUrls.delete(nextHref);
  } finally {
    pageLoaderInFlight = false;
    const note = document.getElementById('pageLoaderNote');
    if (note) note.hidden = true;
  }
};

const initPageLoader = (): void => {
  if (pageLoaderBound) return;
  const ctx = getPageContext();
  if (!ctx.isBoardPage) return;
  pageLoaderBound = true;
  window.addEventListener(
    'scroll',
    () => {
      void tryLoadNextBoardPage();
    },
    { passive: true }
  );
};

// Stan pływającego docka w prawym dolnym rogu
interface FloatingDockRefs {
  dock: HTMLElement;
  deleteForm: HTMLElement;
  originalDelParent: HTMLElement;
  originalDelNext: ChildNode | null;
  stylechangerDiv: HTMLElement;
  themeForm: HTMLFormElement;
  styleSelect: HTMLSelectElement;
  styleLabel: HTMLLabelElement | null;
  themeSubmitBtn: HTMLButtonElement | null;
}

let dockRefs: FloatingDockRefs | null = null;

const setDelControlsFormAttr = (
  deleteForm: HTMLElement,
  formId: string | null
): void => {
  const controls = deleteForm.querySelectorAll<
    HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement
  >('input, button, select, textarea');
  for (const ctrl of controls) {
    if (formId) {
      ctrl.setAttribute('form', formId);
    } else {
      ctrl.removeAttribute('form');
    }
  }
};

const syncFloatingDock = (): void => {
  if (window.location.pathname.startsWith('/mod')) return;

  const prefs = getPrefs();
  document.documentElement.classList.toggle('floating-dock', prefs.floatingDock);

  if (!prefs.floatingDock) {
    if (dockRefs) {
      const {
        dock,
        deleteForm,
        originalDelParent,
        originalDelNext,
        stylechangerDiv,
        themeForm,
        styleSelect,
        styleLabel,
        themeSubmitBtn,
      } = dockRefs;

      setDelControlsFormAttr(deleteForm, null);
      if (originalDelNext && originalDelNext.parentNode === originalDelParent) {
        originalDelParent.insertBefore(deleteForm, originalDelNext);
      } else {
        originalDelParent.appendChild(deleteForm);
      }

      if (styleLabel) themeForm.appendChild(styleLabel);
      themeForm.appendChild(styleSelect);
      if (themeSubmitBtn) {
        themeSubmitBtn.style.display = '';
        themeForm.appendChild(themeSubmitBtn);
      }
      stylechangerDiv.style.display = '';
      dock.remove();
      dockRefs = null;
    }
    return;
  }

  if (dockRefs) {
    const collapsed = prefs.dockCollapsed;
    dockRefs.dock.classList.toggle('collapsed', collapsed);
    const toggleBtn = dockRefs.dock.querySelector<HTMLButtonElement>('.dockToggleBtn');
    if (toggleBtn) {
      toggleBtn.textContent = collapsed ? '[+]' : '[–]';
      toggleBtn.title = collapsed ? 'Rozwiń dock' : 'Zwiń dock';
    }
    return;
  }

  const deleteForm = document.querySelector<HTMLElement>('.deleteform');
  const stylechangerDiv = document.getElementById('stylechangerDiv');
  const styleSelect = document.getElementById(
    'stylechanger'
  ) as HTMLSelectElement | null;
  const themeForm = styleSelect?.closest('form') as HTMLFormElement | null;
  const delFormEl = deleteForm?.closest('form') as HTMLFormElement | null;

  if (!deleteForm || !stylechangerDiv || !styleSelect || !themeForm || !delFormEl) {
    return;
  }

  const originalDelParent = deleteForm.parentElement;
  if (!originalDelParent) return;
  const originalDelNext = deleteForm.nextSibling;

  const styleLabel = themeForm.querySelector<HTMLLabelElement>(
    'label[for="stylechanger"]'
  );
  const themeSubmitBtn = themeForm.querySelector<HTMLButtonElement>(
    'button[type="submit"]'
  );

  const delFormId = delFormEl.id || 'delform';
  if (!delFormEl.id) delFormEl.id = delFormId;
  setDelControlsFormAttr(deleteForm, delFormId);

  // Bez przycisku "Zmień": select przełącza motyw od razu (theme.ts: bindStyleChanger).
  if (themeSubmitBtn) {
    themeSubmitBtn.style.display = 'none';
  }

  const themeWrap = el('div', { class: 'dockThemeWrap' });
  if (styleLabel) themeWrap.appendChild(styleLabel);
  themeWrap.appendChild(styleSelect);

  const toggleBtn = el(
    'button',
    {
      type: 'button',
      class: 'dockToggleBtn',
      title: prefs.dockCollapsed ? 'Rozwiń dock' : 'Zwiń dock',
    },
    prefs.dockCollapsed ? '[+]' : '[–]'
  );

  const header = el('div', { class: 'dockHeader' }, toggleBtn);
  const body = el('div', { class: 'dockBody' }, deleteForm, themeWrap);
  const dock = el(
    'div',
    {
      id: 'floating-dock',
      class: prefs.dockCollapsed ? 'floatingDock collapsed' : 'floatingDock',
    },
    header,
    body
  );

  toggleBtn.addEventListener('click', () => {
    const nextCollapsed = !dock.classList.contains('collapsed');
    dock.classList.toggle('collapsed', nextCollapsed);
    toggleBtn.textContent = nextCollapsed ? '[+]' : '[–]';
    toggleBtn.title = nextCollapsed ? 'Rozwiń dock' : 'Zwiń dock';
    updatePrefs({ dockCollapsed: nextCollapsed });
  });

  stylechangerDiv.style.display = 'none';
  document.body.appendChild(dock);

  dockRefs = {
    dock,
    deleteForm,
    originalDelParent,
    originalDelNext,
    stylechangerDiv,
    themeForm,
    styleSelect,
    styleLabel,
    themeSubmitBtn,
  };
};

const initCatalogFilter = (): void => {
  const threadsGrid = document.querySelector<HTMLElement>(
    '#threads.extended-small'
  );
  if (!threadsGrid) return;

  const controls = document.querySelector<HTMLElement>('.catalogControls');
  if (!controls || controls.querySelector('.catalogSearch')) return;

  const searchInput = el('input', {
    type: 'search',
    class: 'catalogSearch',
    placeholder: 'Filtruj katalog...',
    'aria-label': 'Filtruj wątki w katalogu',
  });

  const applyFilter = (): void => {
    const query = searchInput.value.trim().toLowerCase();
    const cards = threadsGrid.querySelectorAll<HTMLElement>('.catalogCard');
    for (const card of cards) {
      if (!query) {
        card.style.display = '';
        continue;
      }
      const teaser =
        card.querySelector('.teaser')?.textContent?.toLowerCase() ?? '';
      const meta = card.querySelector('.meta')?.textContent?.toLowerCase() ?? '';
      const match = teaser.includes(query) || meta.includes(query);
      card.style.display = match ? '' : 'none';
    }
  };

  searchInput.addEventListener('input', applyFilter);
  controls.appendChild(searchInput);
  initCatalogSize(threadsGrid, controls);
};

/* Suwak „Rozmiar kart” w katalogu: mniejsze karty = więcej kolumn (np. 2–3 na telefonie).
   Wybór zapamiętany w przeglądarce; bez wyboru działa domyślny rozmiar z CSS. */
const CATALOG_SIZE_KEY = 'mutsuba_catalog_card_px';
const CATALOG_SIZE_MIN = 100;
const CATALOG_SIZE_MAX = 320;

const applyCatalogSize = (grid: HTMLElement, px: number | null): void => {
  if (px === null) {
    grid.style.removeProperty('--catalog-card-min');
    grid.style.removeProperty('--catalog-thumb-max');
    return;
  }
  grid.style.setProperty('--catalog-card-min', `${px}px`);
  // Miniatura rośnie razem z kartą (padding karty ~22 px), w granicach 70–250 px.
  grid.style.setProperty('--catalog-thumb-max', `${Math.max(70, Math.min(250, px - 25))}px`);
};

const initCatalogSize = (grid: HTMLElement, controls: HTMLElement): void => {
  if (controls.querySelector('.catalogSizeCtl')) return;
  let stored: number | null = null;
  try {
    const v = Number(localStorage.getItem(CATALOG_SIZE_KEY));
    if (Number.isFinite(v) && v >= CATALOG_SIZE_MIN && v <= CATALOG_SIZE_MAX) stored = v;
  } catch {
    /* brak localStorage */
  }
  const current = (): number =>
    stored ?? (parseFloat(getComputedStyle(grid).getPropertyValue('--catalog-card-min')) || 175);
  const range = el('input', {
    type: 'range',
    min: String(CATALOG_SIZE_MIN),
    max: String(CATALOG_SIZE_MAX),
    step: '10',
    value: String(current()),
    'aria-label': 'Rozmiar kart katalogu',
    title: 'Mniejsze karty = więcej kolumn',
  });
  range.addEventListener('input', () => {
    stored = Number(range.value);
    applyCatalogSize(grid, stored);
    try {
      localStorage.setItem(CATALOG_SIZE_KEY, String(stored));
    } catch {
      /* brak localStorage */
    }
  });
  const reset = el('button', { type: 'button', class: 'inlineActionBtn', title: 'Domyślny rozmiar' }, '[domyślny]');
  reset.addEventListener('click', () => {
    stored = null;
    applyCatalogSize(grid, null);
    try {
      localStorage.removeItem(CATALOG_SIZE_KEY);
    } catch {
      /* brak localStorage */
    }
    range.value = String(current());
  });
  applyCatalogSize(grid, stored);
  controls.appendChild(el('label', { class: 'catalogSizeCtl' }, 'Rozmiar kart:', range, reset));
};

/* ---------------------------------------------------------
   Ukrywanie wątków w katalogu — współdzieli prefs.hiddenThreads
   (i hiddenThreadTitles) z widokiem boardu, więc wątek ukryty
   w jednym miejscu jest ukryty także w drugim.
   --------------------------------------------------------- */

let catalogRevealHidden = false;

const getCatalogCardKey = (card: HTMLElement): string | null => {
  const board = card.dataset.board ?? '';
  const id = parseInt(card.dataset.threadId ?? '', 10);
  if (!board || !Number.isFinite(id) || id <= 0) return null;
  return makeEntryKey(board, id);
};

const extractCatalogTeaser = (card: HTMLElement): string => {
  const id = card.dataset.threadId ?? '';
  const text = (card.querySelector('.teaser')?.textContent ?? '')
    .replace(/\s+/g, ' ')
    .replace(/^(.*?):\s/, '$1 — ')
    .trim();
  if (!text) return `Wątek #${id}`;
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

const setCatalogThreadHidden = (card: HTMLElement, hidden: boolean): void => {
  const key = getCatalogCardKey(card);
  if (!key) return;
  const current = getPrefs();
  if (hidden) {
    current.hiddenThreads[key] = true;
    current.hiddenThreadTitles[key] = extractCatalogTeaser(card);
    reactMascot('hide');
  } else {
    delete current.hiddenThreads[key];
    delete current.hiddenThreadTitles[key];
  }
  updatePrefs({
    hiddenThreads: current.hiddenThreads,
    hiddenThreadTitles: current.hiddenThreadTitles,
  });
  syncCatalogHiding();
};

const ensureCatalogCardControls = (card: HTMLElement): void => {
  const meta = card.querySelector<HTMLElement>('.meta');
  if (meta && !meta.querySelector('.hideEntryBtn')) {
    const btn = el(
      'button',
      { type: 'button', class: 'inlineActionBtn hideEntryBtn', title: 'Ukryj wątek' },
      '[Ukryj]'
    );
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      setCatalogThreadHidden(card, true);
    });
    meta.append(' ', btn);
  }
  if (!card.querySelector(':scope > .hiddenPlaceholder')) {
    const showBtn = el(
      'button',
      { type: 'button', class: 'inlineActionBtn' },
      '[Pokaż]'
    );
    showBtn.addEventListener('click', (e) => {
      e.preventDefault();
      setCatalogThreadHidden(card, false);
    });
    card.prepend(
      el(
        'div',
        { class: 'hiddenPlaceholder' },
        `Ukryty wątek #${card.dataset.threadId ?? ''} `,
        showBtn
      )
    );
  }
};

/** Synchronizuje karty katalogu z prefs.hiddenThreads oraz licznik ukrytych. */
const syncCatalogHiding = (): void => {
  const grid = document.querySelector<HTMLElement>('#threads.extended-small');
  if (!grid) return;
  const prefs = getPrefs();
  const enabled = prefs.enableHiddenThreads;
  let hiddenCount = 0;

  for (const card of grid.querySelectorAll<HTMLElement>('.catalogCard')) {
    const key = getCatalogCardKey(card);
    if (!key) continue;
    if (enabled) ensureCatalogCardControls(card);
    const isHidden = enabled && Boolean(prefs.hiddenThreads[key]);
    if (isHidden) hiddenCount++;
    const hard = isHidden && prefs.hardThreadHiding && !catalogRevealHidden;
    card.classList.toggle('catalogCardHidden', isHidden && !hard);
    card.classList.toggle('hardHiddenThread', hard);
  }

  const controls = document.querySelector<HTMLElement>('.catalogControls');
  if (!controls) return;
  let toggle = controls.querySelector<HTMLElement>('.catalogHiddenToggle');
  if (!enabled || hiddenCount === 0 || !prefs.hardThreadHiding) {
    if (!enabled || hiddenCount === 0) catalogRevealHidden = false;
    toggle?.remove();
    if (enabled && hiddenCount > 0 && !prefs.hardThreadHiding) {
      // Przy miękkim ukrywaniu karty są widoczne jako zwinięte — wystarczy licznik.
      toggle = el('span', { class: 'catalogHiddenToggle' }, `Ukryte: ${hiddenCount}`);
      controls.querySelector('.catalogSearch')?.before(toggle);
    }
    return;
  }
  if (!toggle || toggle.tagName !== 'BUTTON') {
    toggle?.remove();
    toggle = el('button', { type: 'button', class: 'inlineActionBtn catalogHiddenToggle' });
    toggle.addEventListener('click', () => {
      catalogRevealHidden = !catalogRevealHidden;
      syncCatalogHiding();
    });
    controls.querySelector('.catalogSearch')?.before(toggle);
  }
  toggle.textContent = catalogRevealHidden
    ? `[Schowaj ukryte (${hiddenCount})]`
    : `[Pokaż ukryte (${hiddenCount})]`;
};

const initCatalogHiding = (): void => {
  if (!document.querySelector('#threads.extended-small .catalogCard')) return;
  // JS przejmuje ukrywanie — usuń wczesny CSS, by przełącznik podglądu działał.
  document.getElementById('mutsuba-early-hide')?.remove();
  syncCatalogHiding();
};

/**
 * Przetwarza nowo dodane posty (np. po auto-update lub page loaderze).
 */
export const enhancePostsUX = (
  root: ParentNode = document,
  skipUidPass = false
): void => {
  if (!skipUidPass) {
    processUidElements(root);
  }
  processRelativeTimes(root);
  attachHideButtons(root);
  syncPostContextMenus(root);
  syncPostSelectionState(root);
};

const initTileMenu = (): void => {
  const openBtn = document.getElementById('open') as HTMLButtonElement | null;
  const closeBtn = document.getElementById('menu-close') as HTMLButtonElement | null;
  const wrapper = document.getElementById('menu-wrapper');
  const menu = document.getElementById('menu');
  if (!wrapper || !menu) return;

  const setMenuOpen = (open: boolean): void => {
    document.documentElement.classList.toggle('menu-tiles-open', open);
    openBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  openBtn?.addEventListener('click', () => {
    const isOpen = document.documentElement.classList.contains('menu-tiles-open');
    setMenuOpen(!isOpen);
  });

  closeBtn?.addEventListener('click', () => {
    setMenuOpen(false);
  });

  wrapper.addEventListener('click', (e) => {
    if (!document.documentElement.classList.contains('menu-tiles-open')) return;
    if (e.target === wrapper || e.target === menu) {
      setMenuOpen(false);
    }
  });

  menu.addEventListener('click', (e) => {
    if (!document.documentElement.classList.contains('menu-tiles-open')) return;
    const target = e.target instanceof Element ? e.target : null;
    const link = target?.closest('a');
    // "Przeczytane" działa w miejscu — menu zostaje otwarte, żeby było widać efekt.
    if (link && link.id !== 'mutsuba-haze-reset-btn') {
      setMenuOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      document.documentElement.classList.contains('menu-tiles-open')
    ) {
      setMenuOpen(false);
    }
  });
};

/**
 * Inicjalizuje funkcje UX na całej stronie.
 */
export const initUX = (): void => {
  initTileMenu();
  applyMenuBoardSettings();
  applyOverboardFilter();
  enhancePostsUX(document);
  initCatalogFilter();
  initCatalogHiding();
  syncFloatingDock();
  syncBoardNotificationsTimer();
  initHazeResetButton();
  initPageLoader();

  window.setInterval(() => {
    if (getPrefs().relativeTime) {
      processRelativeTimes(document);
    }
  }, 60_000);

  // Długi wątek chowa posty daleko poza ekranem i oddaje je przy przewijaniu. Posty schowane
  // w chwili ukrycia ID (albo posta) wracały w starym stanie — widoczne aż do odświeżenia
  // strony. Po powrocie liczymy ukrycie (i podświetlenie ID) od nowa.
  window.addEventListener(EVENTS.CHUNK_RESTORED, (ev) => {
    const nodes = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail?.nodes ?? [];
    for (const node of nodes) attachHideButtons(node);
    applyUidHighlightState();
  });

  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const detail = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail;
    if (detail?.nodes) {
      const threads = new Set<HTMLElement>();
      for (const node of detail.nodes) {
        enhancePostsUX(node, true);
        if (node.classList.contains('thread')) {
          threads.add(node);
        } else {
          const parentThread = node.closest<HTMLElement>('.thread');
          if (parentThread) {
            threads.add(parentThread);
          } else {
            processUidElements(node);
          }
        }
      }
      for (const threadEl of threads) {
        processThreadUids(threadEl);
      }
      applyUidHighlightState();
    } else {
      enhancePostsUX(document);
    }
  });

  window.addEventListener(EVENTS.PREFS_CHANGED, () => {
    document.getElementById('mutsuba-early-hide')?.remove();
    if (!getPrefs().uidHighlight) {
      activeUid = '';
    }
    applyMenuBoardSettings();
    applyOverboardFilter();
    enhancePostsUX(document);
    syncCatalogHiding();
    applyUidHighlightState();
    syncFloatingDock();
    void pollBoardNotifications();
  });
};
