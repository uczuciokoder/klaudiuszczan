/**
 * Boczny panel moderatora (SSR + fallback JS) oraz szybkie akcje moderacyjne
 * na żywych boardach i w wątkach (w tym edycja inline i GeoIP).
 */
import { el, ensureNavIconLink, extractVisibleText } from '../core/dom';
import { DURATION_PRESETS, REASON_PRESETS } from '../core/modPresets';
import { getPrefs, updatePrefs } from '../core/storage';
import { EVENTS } from '../core/types';

interface ModBoardInfo {
  short: string;
  name: string;
}

interface SidebarStats {
  ActiveBans?: number;
  OpenReports?: number;
  OpenAppeals?: number;
  BanRequests?: number;
  TotalPosts?: number;
}

interface SidebarCounts {
  reports?: number;
  requests?: number;
  appeals?: number;
}

interface SidebarActorInfo {
  username?: string;
  group?: string;
  group_name?: string;
  groupName?: string;
  group_id?: number;
  groupId?: number;
  permissions?: Record<string, boolean> | string[];
}

interface SidebarStateResponse {
  authenticated?: boolean;
  username?: string;
  group?: string;
  group_name?: string;
  groupName?: string;
  group_id?: number;
  groupId?: number;
  csrf_token?: string;
  csrfToken?: string;
  can_view_ip?: boolean;
  permissions?: Record<string, boolean> | string[];
  reports_count?: number;
  requests_count?: number;
  appeals_count?: number;
  stats?: SidebarStats;
  counts?: SidebarCounts;
  boards?: ModBoardInfo[];
  actor?: SidebarActorInfo;
}

interface SidebarNavLinkSpec {
  href: string;
  label: string;
  perm?: string;
  count?: number;
}

const MOD_NAV_GROUPS_KEY = 'modNavGroups';

const hasPermission = (
  state: SidebarStateResponse,
  perm: string | undefined
): boolean => {
  if (!perm) return true;
  const groupId =
    state.groupId ?? state.group_id ?? state.actor?.groupId ?? state.actor?.group_id ?? 0;
  if (groupId === 3) return true;

  const perms = state.permissions ?? state.actor?.permissions;
  if (!perms) return false;

  if (Array.isArray(perms)) {
    if (perms.includes('*') || perms.includes(perm)) return true;
    const parts = perm.split('.');
    for (let i = parts.length - 1; i >= 1; i--) {
      const prefix = parts.slice(0, i).join('.');
      if (perms.includes(prefix) || perms.includes(`${prefix}.*`)) return true;
    }
    return false;
  }

  if (perms['*'] === true || perms[perm] === true) return true;
  const parts = perm.split('.');
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('.');
    if (perms[prefix] === true || perms[`${prefix}.*`] === true) {
      return true;
    }
  }
  return false;
};

const getCsrfToken = (state: SidebarStateResponse): string =>
  state.csrfToken ?? state.csrf_token ?? '';

const extractIpMap = (raw: unknown): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const source =
    obj.ips && typeof obj.ips === 'object' && !Array.isArray(obj.ips)
      ? (obj.ips as Record<string, unknown>)
      : obj;

  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(source)) {
    if (typeof val === 'string') {
      result[key] = val;
    } else if (
      val &&
      typeof val === 'object' &&
      typeof (val as Record<string, unknown>).ip === 'string'
    ) {
      result[key] = (val as Record<string, unknown>).ip as string;
    }
  }
  return result;
};

// Posty przepuszczone tylko dzięki whiteliście: numer → co by je zatrzymało (/mod/board-ips).
const extractWhitelistMap = (raw: unknown): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const wl = (raw as Record<string, unknown>).whitelist;
  if (!wl || typeof wl !== 'object' || Array.isArray(wl)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(wl as Record<string, unknown>)) {
    if (typeof val === 'string' && val !== '') out[key] = val;
  }
  return out;
};

// Posty, których autor nie przedstawił odcisku przeglądarki (/mod/board-ips → nofp) albo wysłał
// podmienione ciasteczko kfp (→ fptampered).
const extractNoFpSet = (raw: unknown, key: 'nofp' | 'fptampered' = 'nofp'): Set<string> => {
  const out = new Set<string>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const list = (raw as Record<string, unknown>)[key];
  if (!Array.isArray(list)) return out;
  for (const v of list) {
    if (typeof v === 'number' && v > 0) out.add(String(v));
  }
  return out;
};

// Tyle ID postów przyjmuje jedno zapytanie /mod/board-ips (limit po stronie serwera).
const IP_LOOKUP_BATCH = 200;

const postModAction = async (
  endpoint: string,
  csrfToken: string,
  params: Record<string, string> | URLSearchParams
): Promise<Response> => {
  const body =
    params instanceof URLSearchParams
      ? new URLSearchParams(params)
      : new URLSearchParams(params);
  body.set('csrf_token', csrfToken);

  return fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-CSRF-Token': csrfToken,
    },
    body,
  });
};

const setSidebarCollapsedState = (collapsed: boolean): void => {
  document.documentElement.classList.toggle('mod-sidebar-collapsed', collapsed);
  document.body.classList.toggle('mod-sidebar-collapsed', collapsed);
  const sidebar = document.getElementById('live-mod-sidebar');
  if (collapsed) {
    document.body.classList.remove('mod-sidebar-open');
    sidebar?.classList.remove('open');
  } else if (window.innerWidth <= 1000) {
    document.body.classList.add('mod-sidebar-open');
    sidebar?.classList.add('open');
  }
  updatePrefs({ modSidebarCollapsed: collapsed });
};

const toggleSidebarCollapsedState = (): void => {
  if (window.innerWidth <= 1000) {
    const sidebar = document.getElementById('live-mod-sidebar');
    const isOpen =
      document.body.classList.contains('mod-sidebar-open') ||
      sidebar?.classList.contains('open') === true;
    setSidebarCollapsedState(isOpen);
    return;
  }
  const currentlyCollapsed =
    document.documentElement.classList.contains('mod-sidebar-collapsed') ||
    document.body.classList.contains('mod-sidebar-collapsed');
  setSidebarCollapsedState(!currentlyCollapsed);
};

/**
 * Zapamiętuje stan rozwinięcia zwijanych sekcji <details class="mod-nav-group"> w localStorage.
 */
export const bindModNavGroups = (root: ParentNode = document): void => {
  let saved: Record<string, boolean> = {};
  try {
    const raw = window.localStorage.getItem(MOD_NAV_GROUPS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        saved = parsed as Record<string, boolean>;
      }
    }
  } catch {
    saved = {};
  }

  const groups = root.querySelectorAll<HTMLDetailsElement>('.mod-nav-group');
  groups.forEach((details, idx) => {
    if (details.dataset.groupBound === '1') return;
    details.dataset.groupBound = '1';
    const key =
      details.dataset.modGroup ||
      details.dataset.group ||
      details.querySelector('summary')?.textContent?.trim() ||
      `group_${idx}`;

    if (typeof saved[key] === 'boolean') {
      details.open = saved[key];
    }

    details.addEventListener('toggle', () => {
      saved[key] = details.open;
      try {
        window.localStorage.setItem(MOD_NAV_GROUPS_KEY, JSON.stringify(saved));
      } catch {
        // Ignorujemy błąd storage.
      }
    });
  });
};

const injectModMenuTrigger = (): void => {
  const menu = document.getElementById('menu');
  if (!menu) return;

  const btn = ensureNavIconLink(
    'mutsuba-mod-sidebar-btn',
    '#mod-sidebar',
    'Panel moderatora (pokaż / ukryj)',
    'Panel mod',
    'mod'
  );

  if (btn.dataset.toggleBound === '1') return;
  btn.dataset.toggleBound = '1';
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    toggleSidebarCollapsedState();
  });
};

const bindExistingSidebarControls = (sidebar: HTMLElement): void => {
  document.body.classList.add('has-mod-sidebar');
  const collapsed = getPrefs().modSidebarCollapsed;
  document.documentElement.classList.toggle('mod-sidebar-collapsed', collapsed);
  document.body.classList.toggle('mod-sidebar-collapsed', collapsed);

  const collapseBtns = sidebar.querySelectorAll<HTMLElement>(
    '[data-mod-sidebar-toggle], .mod-sidebar-collapse-btn, .live-mod-collapse'
  );
  for (const cbtn of collapseBtns) {
    if (cbtn.dataset.toggleBound === '1') continue;
    cbtn.dataset.toggleBound = '1';
    cbtn.addEventListener('click', (e) => {
      e.preventDefault();
      toggleSidebarCollapsedState();
    });
  }

  bindModNavGroups(sidebar);
};

const renderLiveModSidebarFallback = (state: SidebarStateResponse): void => {
  const existing = document.getElementById('live-mod-sidebar');
  if (existing) {
    bindExistingSidebarControls(existing);
    return;
  }

  const username = state.username ?? state.actor?.username ?? 'Moderator';
  const groupName =
    state.groupName ??
    state.group_name ??
    state.group ??
    state.actor?.groupName ??
    state.actor?.group_name ??
    state.actor?.group ??
    '';
  const csrfToken = getCsrfToken(state);

  const reportsCount =
    state.stats?.OpenReports ?? state.counts?.reports ?? state.reports_count ?? 0;
  const requestsCount =
    state.stats?.BanRequests ?? state.counts?.requests ?? state.requests_count ?? 0;
  const appealsCount =
    state.stats?.OpenAppeals ?? state.counts?.appeals ?? state.appeals_count ?? 0;

  const collapseBtn = el(
    'button',
    {
      type: 'button',
      class: 'mutsubaBtn mod-sidebar-collapse-btn',
      title: 'Zwiń panel moderatora',
    },
    '«'
  );

  const logoutForm = el(
    'form',
    { method: 'post', action: '/mod/logout', class: 'inline-form' },
    el('input', { type: 'hidden', name: 'csrf_token', value: csrfToken }),
    el('button', { type: 'submit', class: 'mutsubaBtn' }, 'Wyloguj')
  );

  const header = el(
    'div',
    { class: 'live-mod-header' },
    el(
      'span',
      undefined,
      el('strong', undefined, username),
      groupName ? ` (${groupName})` : null
    ),
    collapseBtn
  );

  const navLinks: SidebarNavLinkSpec[] = [
    { href: '/mod/dashboard', label: 'Pulpit' },
    { href: '/mod/recent', label: 'Ostatnie posty', perm: 'recent.posts' },
    {
      href: '/mod/trash',
      label: 'Archiwum / Kosz',
      perm: 'trash.pruned.view|trash.staff.view|trash.ai.view',
    },
    {
      href: '/mod/reports',
      label: 'Zgłoszenia',
      perm: 'reports.view',
      count: reportsCount,
    },
    {
      href: '/mod/requests',
      label: 'Wnioski o bany',
      perm: 'requests.view',
      count: requestsCount,
    },
    {
      href: '/mod/appeals',
      label: 'Odwołania',
      perm: 'appeals.view',
      count: appealsCount,
    },
    { href: '/mod/bans', label: 'Bany', perm: 'bans.view' },
    { href: '/mod/rangebans', label: 'Rangebany', perm: 'range.view' },
    { href: '/mod/warnings', label: 'Ostrzeżenia', perm: 'warnings.view' },
    { href: '/mod/whitelist', label: 'Biała lista', perm: 'whitelist.view' },
    { href: '/mod/ipnotes', label: 'Notatki IP', perm: 'ipnotes.view' },
    { href: '/mod/boards', label: 'Deski (Boardy)', perm: 'boards.view' },
    { href: '/mod/config', label: 'Konfiguracja', perm: 'config.view' },
    { href: '/mod/spamfilter', label: 'Spamfilter', perm: 'spamfilter.view' },
    { href: '/mod/wordfilter', label: 'Wordfilter', perm: 'wordfilter.view' },
    { href: '/mod/users', label: 'Załoga', perm: 'users.view' },
    { href: '/mod/log', label: 'Rejestr aktywności', perm: 'logs.view' },
    {
      href: '/mod/password',
      label: 'Zmiana hasła',
      perm: 'user.change_password',
    },
  ];

  const navList = el('ul');
  for (const item of navLinks) {
    // perm może wymieniać kilka uprawnień rozdzielonych „|” (wystarczy jedno z nich)
    if (item.perm && !item.perm.split('|').some((p) => hasPermission(state, p))) continue;
    const badge =
      typeof item.count === 'number' && item.count > 0
        ? el('span', { class: 'modCountBadge' }, String(item.count))
        : null;
    navList.appendChild(
      el('li', undefined, el('a', { href: item.href }, item.label, badge))
    );
  }

  const modGroup = el(
    'details',
    { class: 'mod-nav-group', 'data-group': 'mod', open: true },
    el('summary', undefined, 'Moderacja'),
    navList
  );

  const sidebarChildren: Array<Node | null> = [
    header,
    el('div', { style: 'margin-bottom:8px;' }, logoutForm),
    modGroup,
  ];

  const boards = Array.isArray(state.boards) ? state.boards : [];
  if (boards.length > 0) {
    const boardList = el('ul', { class: 'mod-nav-boards' });
    for (const b of boards) {
      if (!b.short) continue;
      boardList.appendChild(
        el(
          'li',
          undefined,
          el(
            'a',
            { href: `/${encodeURIComponent(b.short)}/` },
            `/${b.short}/ - ${b.name || b.short}`
          )
        )
      );
    }
    sidebarChildren.push(
      el(
        'details',
        { class: 'mod-nav-group', 'data-group': 'boards', open: true },
        el('summary', undefined, 'Boardy'),
        boardList
      )
    );
  }

  const sidebar = el(
    'aside',
    { id: 'live-mod-sidebar', 'aria-label': 'Panel moderatora' },
    ...sidebarChildren
  );

  document.body.appendChild(sidebar);
  bindExistingSidebarControls(sidebar);
};

interface PostModTarget {
  container: HTMLElement;
  postInfo: HTMLElement;
  board: string;
  postId: number;
  isOP: boolean;
}

const resolvePostBoard = (container: HTMLElement): string => {
  const threadEl = container.closest<HTMLElement>('.thread');
  if (threadEl?.dataset.board) return threadEl.dataset.board;
  const boardInput = document.querySelector<HTMLInputElement>(
    '#postform input[name="board"], #delform input[name="board"]'
  );
  return boardInput?.value.trim() ?? '';
};

const showGeoIpPopover = async (
  anchorBtn: HTMLElement,
  ip: string
): Promise<void> => {
  const existing = document.getElementById('mod-geoip-popup');
  if (existing) existing.remove();

  const popup = el(
    'div',
    { id: 'mod-geoip-popup', class: 'postPreview', style: 'padding:8px 10px;' },
    `Pobieranie GeoIP dla ${ip}...`
  );
  const rect = anchorBtn.getBoundingClientRect();
  popup.style.top = `${Math.min(window.innerHeight - 100, rect.bottom + 4)}px`;
  popup.style.left = `${Math.min(window.innerWidth - 260, Math.max(8, rect.left))}px`;
  document.body.appendChild(popup);

  const closeOnOutside = (ev: MouseEvent): void => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (t === anchorBtn || t?.closest('#mod-geoip-popup')) return;
    popup.remove();
    document.removeEventListener('click', closeOnOutside);
  };
  window.setTimeout(() => document.addEventListener('click', closeOnOutside), 0);

  try {
    const res = await fetch(`/mod/geoip?ip=${encodeURIComponent(ip)}`, {
      credentials: 'same-origin',
    });
    if (!res.ok) {
      popup.textContent = `Błąd GeoIP (${res.status})`;
      return;
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const parts: string[] = [];
    if (raw.country_name || raw.country) {
      parts.push(
        `Kraj: ${String(raw.country_name || raw.country)}${
          raw.country_code ? ` (${String(raw.country_code)})` : ''
        }`
      );
    }
    if (raw.city) parts.push(`Miasto: ${String(raw.city)}`);
    if (raw.asn || raw.org || raw.isp) {
      parts.push(`ASN/ISP: ${String(raw.asn || raw.org || raw.isp)}`);
    }
    if (parts.length === 0) {
      parts.push(JSON.stringify(raw));
    }
    popup.replaceChildren(
      el('strong', undefined, `GeoIP: ${ip}`),
      el('div', { style: 'margin-top:4px;font-size:8.5pt;' }, parts.join(' | '))
    );
  } catch {
    popup.textContent = 'Błąd połączenia przy pobieraniu GeoIP';
  }
};

const openInlinePostEditor = async (
  container: HTMLElement,
  postInfo: HTMLElement,
  board: string,
  postId: number,
  csrfToken: string
): Promise<void> => {
  const postEl = container.querySelector<HTMLElement>('.post') ?? container;
  const existing = postEl.querySelector<HTMLElement>('.mod-inline-edit');
  if (existing) {
    existing.remove();
    return;
  }

  const msgEl = postEl.querySelector<HTMLElement>('.postMessage');
  const formWrap = el(
    'form',
    { class: 'mod-inline-edit' },
    el('div', { class: 'mutedText' }, `Ładowanie posta #${postId}...`)
  );
  if (msgEl) {
    msgEl.insertAdjacentElement('afterend', formWrap);
  } else {
    postEl.appendChild(formWrap);
  }

  let subjectVal =
    postInfo.querySelector('.subject')?.textContent?.trim() ?? '';
  let commentVal = '';
  let modNoteVal =
    msgEl?.querySelector('.modNote')?.textContent?.trim() ?? '';
  let rawHtmlVal = false;

  try {
    const res = await fetch(
      `/mod/post/api-get?board=${encodeURIComponent(board)}&id=${postId}`,
      { credentials: 'same-origin' }
    );
    if (!res.ok) {
      formWrap.textContent = `Błąd ładowania posta (${res.status}).`;
      return;
    }
    const json = (await res.json()) as Record<string, unknown>;
    const src =
      json.post && typeof json.post === 'object' && !Array.isArray(json.post)
        ? (json.post as Record<string, unknown>)
        : json;
    subjectVal = typeof src.subject === 'string' ? src.subject : subjectVal;
    commentVal = typeof src.comment === 'string' ? src.comment : '';
    modNoteVal = typeof src.mod_note === 'string' ? src.mod_note : modNoteVal;
    rawHtmlVal = src.raw_html === true;
  } catch {
    formWrap.textContent = 'Błąd połączenia podczas pobierania posta.';
    return;
  }

  const subjectInput = el('input', {
    type: 'text',
    name: 'subject',
    value: subjectVal,
    placeholder: 'Temat',
  });
  const commentArea = el('textarea', {
    name: 'comment',
    class: 'mod-inline-edit',
    rows: 5,
    placeholder: 'Treść komentarza...',
  });
  commentArea.value = commentVal;
  const modNoteInput = el('input', {
    type: 'text',
    name: 'mod_note',
    value: modNoteVal,
    placeholder: 'Notatka moderatora (czerwona)',
  });
  const rawHtmlChk = el('input', {
    type: 'checkbox',
    name: 'raw_html',
    checked: rawHtmlVal ? true : undefined,
  });
  const statusSpan = el('span', { class: 'mutedText' });
  const saveBtn = el(
    'button',
    { type: 'submit', class: 'mutsubaBtn', style: 'font-weight:700;' },
    'Zapisz'
  );
  const cancelBtn = el(
    'button',
    { type: 'button', class: 'mutsubaBtn' },
    'Anuluj'
  );

  cancelBtn.addEventListener('click', () => formWrap.remove());

  formWrap.replaceChildren(
    el('div', { class: 'mod-inline-edit-row' }, el('strong', undefined, 'Temat:'), subjectInput),
    commentArea,
    el('div', { class: 'mod-inline-edit-row' }, el('strong', undefined, 'Notatka:'), modNoteInput),
    el(
      'div',
      { class: 'mod-inline-edit-row' },
      el('label', undefined, rawHtmlChk, ' Raw HTML'),
      saveBtn,
      cancelBtn,
      statusSpan
    )
  );

  formWrap.addEventListener('submit', async (e) => {
    e.preventDefault();
    saveBtn.disabled = true;
    statusSpan.textContent = 'Zapisywanie...';
    try {
      const res = await postModAction('/mod/post/api-update', csrfToken, {
        board,
        id: String(postId),
        subject: subjectInput.value,
        comment: commentArea.value,
        mod_note: modNoteInput.value,
        raw_html: rawHtmlChk.checked ? '1' : '0',
      });
      if (!res.ok) {
        statusSpan.textContent = `Błąd zapisu (${res.status})`;
        saveBtn.disabled = false;
        return;
      }

      let updatedPayload: Record<string, unknown> | null = null;
      try {
        updatedPayload = (await res.json()) as Record<string, unknown>;
      } catch {
        updatedPayload = null;
      }

      // Aktualizacja tematu w .postInfo bez przeładowania strony
      let subjEl = postInfo.querySelector<HTMLElement>('.subject');
      if (subjectInput.value.trim()) {
        if (!subjEl) {
          subjEl = el('span', { class: 'subject' }, subjectInput.value.trim());
          const nameBlock = postInfo.querySelector('.nameBlock');
          if (nameBlock) {
            postInfo.insertBefore(subjEl, nameBlock);
            postInfo.insertBefore(document.createTextNode(' '), nameBlock);
          } else {
            postInfo.prepend(subjEl);
          }
        } else {
          subjEl.textContent = subjectInput.value.trim();
        }
      } else if (subjEl) {
        subjEl.remove();
      }

      // Aktualizacja komentarza i mod_note w .postMessage
      if (msgEl) {
        const renderedHtml =
          typeof updatedPayload?.rendered_comment === 'string'
            ? updatedPayload.rendered_comment
            : typeof updatedPayload?.html === 'string'
            ? updatedPayload.html
            : '';
        const specialPrefix = msgEl.querySelector('.specialPrefix');

        if (renderedHtml) {
          const parsedDoc = new DOMParser().parseFromString(
            renderedHtml,
            'text/html'
          );
          msgEl.replaceChildren();
          if (specialPrefix) msgEl.appendChild(specialPrefix);
          for (const node of Array.from(parsedDoc.body.childNodes)) {
            msgEl.appendChild(document.importNode(node, true));
          }
        } else {
          msgEl.replaceChildren();
          if (specialPrefix) msgEl.appendChild(specialPrefix);
          const lines = commentArea.value.replace(/\r/g, '').split('\n');
          lines.forEach((line, idx) => {
            if (line.startsWith('>') && !line.startsWith('>>')) {
              msgEl.appendChild(el('span', { class: 'quote' }, line));
            } else if (line) {
              msgEl.appendChild(document.createTextNode(line));
            }
            if (idx < lines.length - 1) {
              msgEl.appendChild(document.createElement('br'));
            }
          });
        }

        const trimmedNote = modNoteInput.value.trim();
        const existingNote = msgEl.querySelector('.modNote');
        if (trimmedNote && !existingNote) {
          msgEl.appendChild(el('div', { class: 'modNote' }, trimmedNote));
        } else if (!trimmedNote && existingNote) {
          existingNote.remove();
        } else if (trimmedNote && existingNote) {
          existingNote.textContent = trimmedNote;
        }
      }

      formWrap.remove();
    } catch {
      statusSpan.textContent = 'Błąd połączenia';
      saveBtn.disabled = false;
    }
  });
};

const openQuickBanModal = (opts: {
  board: string;
  postId: number;
  ip: string;
  deletePostDefault: boolean;
  csrfToken: string;
  container: HTMLElement;
  isOP: boolean;
  boards: ModBoardInfo[];
}): void => {
  document.getElementById('mod-quick-ban-dialog')?.remove();

  const fullFormHref = `/mod/bans?b=${encodeURIComponent(opts.board)}&p=${opts.postId}${
    opts.deletePostDefault ? '&d=1' : ''
  }`;

  const copiedPostText = extractVisibleText(
    opts.container.querySelector<HTMLElement>('.postMessage')
  )
    .replace(/\s+/g, ' ')
    .trim();

  const ipInput = el('input', {
    type: 'text',
    name: 'ip',
    value: opts.ip,
    placeholder: 'Adres IP',
    required: true,
    style: 'width:100%;',
  });
  const expiresInput = el('input', {
    type: 'text',
    name: 'expires',
    value: '1d',
    placeholder: 'np. 1h, 1d, 7d, never',
    style: 'width:100%;',
  });
  const appealInput = el('input', {
    type: 'text',
    name: 'appeal',
    value: '0',
    placeholder: '0 = od razu, never = bez odwołania',
    title: 'np. 1h, 1d; 0 = od razu, never = bez możliwości odwołania',
    style: 'width:100%;',
  });
  const reasonInput = el('input', {
    type: 'text',
    name: 'reason',
    placeholder: 'Powód bana (widoczny dla zbanowanego)',
    required: true,
    style: 'width:100%;',
  });
  const copyMsgChk = el('input', { type: 'checkbox', checked: true });
  const noteInput = el('textarea', {
    name: 'note',
    rows: 3,
    placeholder: 'Notatka załogi (wewnętrzna)',
    style: 'width:100%;min-height:58px;resize:vertical;',
  });
  noteInput.value = copiedPostText;

  copyMsgChk.addEventListener('change', () => {
    if (copyMsgChk.checked) {
      if (!noteInput.value.trim()) {
        noteInput.value = copiedPostText;
      }
    } else if (noteInput.value.trim() === copiedPostText) {
      noteInput.value = '';
    }
  });

  const allBoardsChk = el('input', { type: 'checkbox', checked: true });
  const boardCheckboxes: HTMLInputElement[] = [];
  const availableBoards: ModBoardInfo[] =
    opts.boards.length > 0 ? opts.boards : [{ short: opts.board, name: opts.board }];
  const boardsGrid = el('div', {
    class: 'mod-board-matrix-grid',
    style: 'max-height:110px;overflow-y:auto;padding:4px 0;',
  });
  for (const b of availableBoards) {
    const cb = el('input', {
      type: 'checkbox',
      value: b.short,
      checked: b.short === opts.board ? true : undefined,
    });
    boardCheckboxes.push(cb);
    boardsGrid.appendChild(
      el('label', undefined, cb, ` /${b.short}/ - ${b.name}`)
    );
  }

  const syncBoardsGridVisibility = (): void => {
    boardsGrid.style.display = allBoardsChk.checked ? 'none' : 'grid';
  };
  allBoardsChk.addEventListener('change', syncBoardsGridVisibility);
  syncBoardsGridVisibility();

  const makeBoardPresetBtn = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = el('button', { type: 'button', class: 'modPresetBtn' }, label);
    b.addEventListener('click', onClick);
    return b;
  };
  const boardPresetBar = el(
    'div',
    { class: 'mod-board-matrix-actions mod-preset-bar' },
    el('label', { class: 'chkRow' }, allBoardsChk, ' Wszystkie boardy (*)'),
    makeBoardPresetBtn(`Tylko /${opts.board}/`, () => {
      allBoardsChk.checked = false;
      syncBoardsGridVisibility();
      for (const cb of boardCheckboxes) cb.checked = cb.value === opts.board;
    }),
    makeBoardPresetBtn('Wszystkie (odznacz All)', () => {
      allBoardsChk.checked = false;
      syncBoardsGridVisibility();
      for (const cb of boardCheckboxes) cb.checked = true;
    }),
    makeBoardPresetBtn('Poza 4/ i kara/', () => {
      allBoardsChk.checked = false;
      syncBoardsGridVisibility();
      for (const cb of boardCheckboxes) {
        const v = cb.value.toLowerCase();
        cb.checked = v !== '4' && v !== 'kara';
      }
    }),
    makeBoardPresetBtn('Toggle all', () => {
      allBoardsChk.checked = false;
      syncBoardsGridVisibility();
      for (const cb of boardCheckboxes) cb.checked = !cb.checked;
    })
  );

  const deletePostChk = el('input', {
    type: 'checkbox',
    checked: opts.deletePostDefault ? true : undefined,
  });
  const appendPostChk = el('input', {
    type: 'checkbox',
    checked: opts.deletePostDefault ? undefined : true,
  });
  const appendTextInput = el('input', {
    type: 'text',
    value: '(USER WAS BANNED FOR THIS POST)',
    style: 'width:100%;margin-top:4px;',
  });

  const durationPresets = DURATION_PRESETS.map((p) => {
    const b = el('button', { type: 'button', class: 'modPresetBtn' }, p.label);
    b.addEventListener('click', () => {
      expiresInput.value = p.human;
    });
    return b;
  });

  const reasonPresets = REASON_PRESETS.map((p) => {
    const b = el('button', { type: 'button', class: 'modPresetBtn', title: p.reason }, p.label);
    b.addEventListener('click', () => {
      reasonInput.value = p.reason;
      expiresInput.value = p.expires;
      appealInput.value = p.appeal;
    });
    return b;
  });

  const statusBox = el('div', { style: 'font-size:8.5pt;min-height:16px;' });
  const submitBtn = el('button', { type: 'submit', class: 'mutsubaBtn' }, 'Zbanuj');
  const cancelBtn = el('button', { type: 'button', class: 'mutsubaBtn' }, 'Anuluj');
  const closeTopBtn = el(
    'button',
    { type: 'button', class: 'qrCloseBtn', 'aria-label': 'Zamknij' },
    '×'
  );

  const form = el(
    'form',
    { class: 'settingsBody' },
    el('label', undefined, el('strong', undefined, 'Adres IP:'), ipInput),
    el(
      'div',
      undefined,
      el('label', undefined, el('strong', undefined, 'Czas trwania:'), expiresInput),
      el('div', { class: 'mod-preset-bar' }, ...durationPresets)
    ),
    el('label', undefined, el('strong', undefined, 'Odwołanie możliwe po:'), appealInput),
    el(
      'div',
      undefined,
      el('label', undefined, el('strong', undefined, 'Powód (publiczny):'), reasonInput),
      el('div', { class: 'mod-preset-bar mod-reason-presets' }, ...reasonPresets)
    ),
    el(
      'div',
      undefined,
      el(
        'div',
        { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;' },
        el('strong', undefined, 'Notatka załogi (wewn.):'),
        el('label', { class: 'chkRow' }, copyMsgChk, ' Copy Message z posta')
      ),
      noteInput
    ),
    el(
      'div',
      { class: 'mod-board-matrix', style: 'margin:0;padding:6px 8px;' },
      el('strong', undefined, 'Boardy:'),
      boardPresetBar,
      boardsGrid
    ),
    el('label', { class: 'chkRow' }, deletePostChk, ' Usuń ten post'),
    el('label', { class: 'chkRow' }, appendPostChk, ' Dopisz informację do posta'),
    appendTextInput,
    statusBox,
    el(
      'div',
      { class: 'settingsFooter', style: 'padding:6px 0 0;' },
      el('a', { href: fullFormHref, style: 'margin-right:auto;font-size:8.5pt;' }, 'Pełny formularz →'),
      cancelBtn,
      submitBtn
    )
  );

  const dialog = el(
    'dialog',
    { id: 'mod-quick-ban-dialog', class: 'modQuickBanDialog', style: 'width:min(540px, calc(100vw - 24px));' },
    el(
      'div',
      { class: 'settingsHeader' },
      `Szybki ban — /${opts.board}/ #${opts.postId}`,
      closeTopBtn
    ),
    form
  );

  const closeModal = (): void => {
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    }
    dialog.remove();
  };

  closeTopBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closeModal();
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ipInput.value.trim() || !reasonInput.value.trim()) {
      statusBox.textContent = 'Podaj IP oraz powód bana.';
      statusBox.style.color = '#a82222';
      return;
    }
    submitBtn.disabled = true;
    statusBox.textContent = 'Zapisywanie bana...';
    statusBox.style.color = 'var(--text-muted)';

    const params = new URLSearchParams();
    params.set('ip', ipInput.value.trim());
    params.set('reason', reasonInput.value.trim());
    params.set('note', noteInput.value.trim());
    params.set('expires', expiresInput.value.trim() || '1d');
    params.set('appeal', appealInput.value.trim() || '0');
    params.set('post_board', opts.board);
    params.set('post_id', String(opts.postId));
    params.set('boards_csv_mode', '1');
    if (allBoardsChk.checked) {
      params.set('all_boards_flag', '1');
    } else {
      const selected = boardCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value);
      if (selected.length === 0) {
        statusBox.textContent = 'Wybierz co najmniej jeden board lub Wszystkie boardy (*).';
        statusBox.style.color = '#a82222';
        submitBtn.disabled = false;
        return;
      }
      for (const bShort of selected) {
        params.append('boards_cb', bShort);
      }
    }
    if (deletePostChk.checked) {
      params.set('delete_post', '1');
    }
    if (appendPostChk.checked) {
      params.set('append_post', '1');
      params.set(
        'append_text',
        appendTextInput.value.trim() || '(USER WAS BANNED FOR THIS POST)'
      );
    }

    try {
      const res = await postModAction('/mod/bans', opts.csrfToken, params);
      if (!res.ok || res.url.includes('error=')) {
        statusBox.textContent = `Nie udało się dodać bana (HTTP ${res.status}).`;
        statusBox.style.color = '#a82222';
        return;
      }

      if (deletePostChk.checked) {
        if (opts.isOP) {
          opts.container.closest('.thread')?.remove();
        } else {
          opts.container.remove();
        }
      } else if (appendPostChk.checked) {
        const msg = opts.container.querySelector('.postMessage');
        if (msg) {
          const noteSpan = el(
            'div',
            { class: 'modnote' },
            params.get('append_text') || '(USER WAS BANNED FOR THIS POST)'
          );
          msg.insertAdjacentElement('afterend', noteSpan);
        }
      }
      closeModal();
    } catch {
      statusBox.textContent = 'Błąd połączenia podczas wysyłania bana.';
      statusBox.style.color = '#a82222';
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.body.appendChild(dialog);
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  reasonInput.focus();
};

const bindQuickBanLink = (
  link: HTMLAnchorElement,
  opts: {
    board: string;
    postId: number;
    ip: string;
    deletePostDefault: boolean;
    csrfToken: string;
    container: HTMLElement;
    isOP: boolean;
    boards: ModBoardInfo[];
  }
): void => {
  link.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    openQuickBanModal(opts);
  });
};

const attachPostModActionsBar = (
  target: PostModTarget,
  ip: string,
  state: SidebarStateResponse,
  whitelistPass = '',
  noFP = false,
  fpTampered = false
): void => {
  const { container, postInfo, board, postId, isOP } = target;
  if (postInfo.querySelector('.postModActions')) return;

  const csrfToken = getCsrfToken(state);
  const actionsWrap = el('span', { class: 'postModActions' });

  if (ip && ip !== '[ukryto]') {
    actionsWrap.appendChild(
      el(
        'a',
        {
          href: `/mod/recent?ip=${encodeURIComponent(ip)}`,
          class: 'modIpLink',
          title: `Ostatnie posty z IP ${ip}`,
        },
        ip
      )
    );
    if (whitelistPass) {
      actionsWrap.appendChild(
        el(
          'a',
          {
            href: '/mod/whitelist',
            class: 'modWlBadge',
            title: `Post przeszedł tylko dzięki whiteliście. Bez niej zatrzymałby go: ${whitelistPass}`,
          },
          'WL'
        )
      );
    }
    if (fpTampered) {
      actionsWrap.appendChild(
        el(
          'span',
          {
            class: 'modNoFpBadge modFpTamperedBadge',
            title:
              'Post wysłano z podmienionym ciasteczkiem kfp (np. dodatek losujący odcisk przed wysłaniem). ' +
              (noFP
                ? 'Przeglądarka nie miała jeszcze kopii HttpOnly, więc prawdziwego odcisku przy tym poście nie ma.'
                : 'Prawdziwy odcisk zapisano z kopii HttpOnly, której dodatek nie może zmienić.'),
          },
          'podrobiony FP'
        )
      );
    }
    if (!noFP) {
      actionsWrap.appendChild(
        el(
          'a',
          {
            href: `/mod/search/fp?board=${encodeURIComponent(board)}&id=${postId}`,
            class: 'modQuickBtn',
            title: 'Szukaj postów z tym samym odciskiem przeglądarki i adresów IP, z których pisano',
          },
          '[SBF]'
        )
      );
    }
    if (noFP && !fpTampered) {
      actionsWrap.appendChild(
        el(
          'span',
          {
            class: 'modNoFpBadge',
            title:
              'Przeglądarka nie przedstawiła odcisku: ciasteczko kfp zablokowane lub usunięte albo wyłączony JavaScript. ' +
              'Blokada dostępu po odcisku nie obejmie tej osoby; zostają IP, podsieć, hasło do usuwania i znacznik.',
          },
          'bez FP'
        )
      );
    }
    actionsWrap.appendChild(
      el(
        'a',
        {
          href: `/mod/info?ip=${encodeURIComponent(ip)}`,
          class: 'modQuickBtn',
          title: `Informacje o IP ${ip}`,
        },
        '[N]'
      )
    );
    const geoBtn = el(
      'button',
      {
        type: 'button',
        class: 'modQuickBtn',
        title: `GeoIP dla ${ip}`,
      },
      '[C]'
    );
    geoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void showGeoIpPopover(geoBtn, ip);
    });
    actionsWrap.appendChild(geoBtn);
  }

  if (hasPermission(state, 'bans.add')) {
      const banLink = el(
        'a',
        {
          href: `/mod/bans?b=${encodeURIComponent(board)}&p=${postId}`,
          class: 'modQuickBtn',
          title: `Szybki ban autora posta #${postId} (Ctrl+klik = pełny formularz)`,
        },
        '[B]'
      );
      bindQuickBanLink(banLink, {
        board,
        postId,
        ip,
        deletePostDefault: false,
        csrfToken,
        container,
        isOP,
        boards: state.boards ?? [],
      });
      actionsWrap.appendChild(banLink);
    } else if (hasPermission(state, 'bans.add.request')) {
      const reqBtn = el(
        'button',
        {
          type: 'button',
          class: 'modQuickBtn',
          title: 'Wyślij wniosek o bana (Janitor)',
        },
        '[B]'
      );
      reqBtn.addEventListener('click', async () => {
        const reason = window.prompt(
          `Podaj powód wniosku o bana dla /${board}/ #${postId}:`
        );
        if (reason === null) return;
        if (!reason.trim()) {
          window.location.href = `/mod/recent?board=${encodeURIComponent(board)}`;
          return;
        }
        reqBtn.disabled = true;
        try {
          const res = await postModAction('/mod/requests', csrfToken, {
            board,
            post_id: String(postId),
            reason: reason.trim(),
          });
          if (res.ok) {
            reqBtn.textContent = '[B✓]';
          }
        } finally {
          reqBtn.disabled = false;
        }
      });
      actionsWrap.appendChild(reqBtn);
    }

    if (hasPermission(state, 'shadowbans.manage')) {
      actionsWrap.appendChild(
        el(
          'a',
          {
            href: `/mod/shadowbans?b=${encodeURIComponent(board)}&p=${postId}`,
            class: 'modQuickBtn',
            title: `Shadowban autora posta #${postId}: dalej postuje, ale jego posty widzi tylko on`,
          },
          '[SB]'
        )
      );
    }

    // Blokada dostępu do całej strony — tylko administratorzy (grupa 3), uprawnienia nie da się nadać.
    const groupId =
      state.groupId ?? state.group_id ?? state.actor?.groupId ?? state.actor?.group_id ?? 0;
    if (groupId === 3) {
      actionsWrap.appendChild(
        el(
          'a',
          {
            href: `/mod/access?b=${encodeURIComponent(board)}&p=${postId}`,
            class: 'modQuickBtn',
            title: `Zablokuj autorowi posta #${postId} dostęp do całej strony (IP, hasło, ciasteczko)`,
          },
          '[BLOK]'
        )
      );
    }

    const isPostProtected = postInfo.querySelector('.protectBadge') !== null;
    const isThreadProtected =
      isPostProtected ||
      container.closest('.thread')?.querySelector('.opContainer .protectBadge') !== null;
    const canDeleteHere =
      !isThreadProtected || hasPermission(state, 'post.protect_delete');

    if (
      canDeleteHere &&
      hasPermission(state, 'bans.add') &&
      hasPermission(state, 'post.delete.single')
    ) {
      const banDelLink = el(
        'a',
        {
          href: `/mod/bans?b=${encodeURIComponent(board)}&p=${postId}&d=1`,
          class: 'modQuickBtn',
          title: 'Szybki ban i usunięcie posta (Ctrl+klik = pełny formularz)',
        },
        '[&]'
      );
      bindQuickBanLink(banDelLink, {
        board,
        postId,
        ip,
        deletePostDefault: true,
        csrfToken,
        container,
        isOP,
        boards: state.boards ?? [],
      });
      actionsWrap.appendChild(banDelLink);
    }

  if (hasPermission(state, 'post.delete.single')) {
    if (canDeleteHere) {
      const delBtn = el(
        'button',
        { type: 'button', class: 'modQuickBtn', title: 'Usuń post' },
        '[D]'
      );
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(`Usunąć post /${board}/ #${postId}?`)) return;
        delBtn.disabled = true;
        try {
          const res = await postModAction('/mod/post/delete', csrfToken, {
            board,
            id: String(postId),
          });
          if (res.ok) {
            if (isOP) {
              container.closest('.thread')?.remove();
            } else {
              container.remove();
            }
          } else if (res.status === 403) {
            window.alert(
              'Ten post lub wątek jest chroniony przed usunięciem (tylko administrator może go usunąć).'
            );
          }
        } finally {
          delBtn.disabled = false;
        }
      });
      actionsWrap.appendChild(delBtn);

      if (container.querySelector('.file')) {
        const delFileBtn = el(
          'button',
          { type: 'button', class: 'modQuickBtn', title: 'Usuń tylko plik' },
          '[F]'
        );
        delFileBtn.addEventListener('click', async () => {
          if (!window.confirm(`Usunąć plik z posta /${board}/ #${postId}?`)) return;
          delFileBtn.disabled = true;
          try {
            const res = await postModAction('/mod/post/delete', csrfToken, {
              board,
              id: String(postId),
              only_file: '1',
            });
            if (res.ok) {
              window.location.reload();
            } else if (res.status === 403) {
              window.alert(
                'Ten post lub wątek jest chroniony przed usunięciem (tylko administrator może go usunąć).'
              );
            }
          } finally {
            delFileBtn.disabled = false;
          }
        });
        actionsWrap.appendChild(delFileBtn);
      }
    }

    const clearPassBtn = el(
      'button',
      {
        type: 'button',
        class: 'modQuickBtn',
        title: 'Wyczyść hasło posta',
      },
      '[PASS]'
    );
    clearPassBtn.addEventListener('click', async () => {
      if (!window.confirm(`Wyczyścić hasło posta /${board}/ #${postId}?`)) return;
      clearPassBtn.disabled = true;
      try {
        const res = await postModAction('/mod/post/clear-password', csrfToken, {
          board,
          id: String(postId),
        });
        if (res.ok) {
          clearPassBtn.textContent = '[PASS✓]';
        }
      } finally {
        clearPassBtn.disabled = false;
      }
    });
    actionsWrap.appendChild(clearPassBtn);
  }

  if (hasPermission(state, 'post.protect_delete')) {
    const protBtn = el(
      'button',
      {
        type: 'button',
        class: 'modQuickBtn',
        title: isPostProtected
          ? 'Odblokuj usuwanie dla moderatorów'
          : 'Zablokuj usuwanie dla moderatorów (tylko Admin)',
        style: isPostProtected ? 'font-weight:700;text-decoration:underline;' : undefined,
      },
      isPostProtected ? '[P✓]' : '[P]'
    );
    protBtn.addEventListener('click', async () => {
      protBtn.disabled = true;
      try {
        const res = await postModAction('/mod/post/protect', csrfToken, {
          board,
          id: String(postId),
          protected: isPostProtected ? '0' : '1',
        });
        if (res.ok) {
          window.location.reload();
        }
      } finally {
        protBtn.disabled = false;
      }
    });
    actionsWrap.appendChild(protBtn);
  }

  if (hasPermission(state, 'search.ip')) {
    actionsWrap.appendChild(
      el(
        'a',
        {
          href: `/mod/search/password?board=${encodeURIComponent(
            board
          )}&id=${postId}`,
          class: 'modQuickBtn',
          title: 'Szukaj postów po tym samym haśle',
        },
        '[SBP]'
      )
    );
  }

  // Tylko prawdziwy plik ma MD5 (linki, embedy i usunięte pliki — nie).
  if (container.querySelector('.file .fileText[id^="fT"]') && hasPermission(state, 'spamfilter.add')) {
    actionsWrap.appendChild(
      el(
        'a',
        {
          href: `/mod/spamfilter?b=${encodeURIComponent(board)}&p=${postId}`,
          class: 'modQuickBtn',
          title: 'Dodaj regułę spamfiltra na MD5 tego pliku',
        },
        '[MD5]'
      )
    );
  }

  // Wzór „podobny obrazek” z miniatury pliku (obrazek albo klatka filmu).
  if (container.querySelector('.file img') && hasPermission(state, 'spamfilter.add')) {
    actionsWrap.appendChild(
      el(
        'a',
        {
          href: `/mod/spamfilter?b=${encodeURIComponent(board)}&p=${postId}&img=1`,
          class: 'modQuickBtn',
          title: 'Dodaj regułę spamfiltra blokującą ten obrazek i jego przerobione wersje',
        },
        '[OBR]'
      )
    );
  }

  if (hasPermission(state, 'post.edit')) {
    const editBtn = el(
      'button',
      {
        type: 'button',
        class: 'modQuickBtn',
        title: 'Edytuj post inline',
      },
      '[E]'
    );
    editBtn.addEventListener('click', () => {
      void openInlinePostEditor(container, postInfo, board, postId, csrfToken);
    });
    actionsWrap.appendChild(editBtn);
  }

  if (isOP) {
    const isSticky = postInfo.querySelector('.stickyBadge') !== null;
    const isLocked = postInfo.querySelector('.lockedBadge') !== null;
    const isAntibump = postInfo.querySelector('.antibumpBadge') !== null;

    const createFlagBtn = (
      flagKey: 'sticky' | 'locked' | 'antibump',
      label: string,
      active: boolean,
      title: string
    ): HTMLButtonElement => {
      const btn = el(
        'button',
        {
          type: 'button',
          class: 'modQuickBtn',
          title,
          style: active ? 'font-weight:700;text-decoration:underline;' : undefined,
        },
        label
      );
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const payload: Record<string, string> = {
            board,
            thread_id: String(postId),
          };
          if (flagKey === 'sticky' ? !isSticky : isSticky) {
            payload.sticky = '1';
          }
          if (flagKey === 'locked' ? !isLocked : isLocked) {
            payload.locked = '1';
          }
          if (flagKey === 'antibump' ? !isAntibump : isAntibump) {
            payload.antibump = '1';
          }
          const res = await postModAction('/mod/thread/flags', csrfToken, payload);
          if (res.ok) {
            window.location.reload();
          }
        } finally {
          btn.disabled = false;
        }
      });
      return btn;
    };

    if (hasPermission(state, 'post.sticky')) {
      actionsWrap.appendChild(
        createFlagBtn('sticky', '[S]', isSticky, 'Przełącz przypięcie (Sticky)')
      );
    }
    if (hasPermission(state, 'post.closed')) {
      actionsWrap.appendChild(
        createFlagBtn('locked', '[L]', isLocked, 'Przełącz zamknięcie (Locked)')
      );
    }
    if (hasPermission(state, 'post.antibump')) {
      actionsWrap.appendChild(
        createFlagBtn('antibump', '[A]', isAntibump, 'Przełącz Antibump')
      );
    }
    if (hasPermission(state, 'thread.move')) {
      const moveBtn = el(
        'button',
        {
          type: 'button',
          class: 'modQuickBtn',
          title: 'Przenieś wątek na inny board',
        },
        '[MV]'
      );
      moveBtn.addEventListener('click', async () => {
        const dst = window.prompt(
          `Przenieś wątek /${board}/ #${postId} na deskę (wpisz skrót np. b):`
        );
        if (!dst || !dst.trim()) return;
        moveBtn.disabled = true;
        try {
          const res = await postModAction('/mod/thread/move', csrfToken, {
            src_board: board,
            dst_board: dst.trim(),
            thread_id: String(postId),
          });
          if (res.ok) {
            window.location.reload();
          }
        } finally {
          moveBtn.disabled = false;
        }
      });
      actionsWrap.appendChild(moveBtn);
    }
  }

  if (actionsWrap.childNodes.length > 0) {
    // Ekrany dotykowe: przyciski moderatora schowane za przełącznikiem ⚙ (CSS
    // @media (pointer: coarse)) — przy cytowaniu i przewijaniu łatwo było trafić w [B]/[D].
    const toggle = el(
      'button',
      {
        type: 'button',
        class: 'modBarToggle',
        'aria-expanded': 'false',
        title: 'Pokaż akcje moderatora',
        'aria-label': 'Pokaż akcje moderatora',
      },
      '⚙▸'
    );
    toggle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = actionsWrap.classList.toggle('modBarOpen');
      toggle.setAttribute('aria-expanded', String(open));
      toggle.title = open ? 'Schowaj akcje moderatora' : 'Pokaż akcje moderatora';
      toggle.textContent = open ? '⚙▾' : '⚙▸';
    });
    const ipLink = actionsWrap.querySelector('.modIpLink');
    if (ipLink) {
      ipLink.after(toggle);
    } else {
      actionsWrap.prepend(toggle);
    }
    postInfo.appendChild(actionsWrap);
  }
};

const hydratePostIPsAndActions = async (
  root: ParentNode,
  state: SidebarStateResponse
): Promise<void> => {
  const canViewIp =
    state.can_view_ip !== undefined
      ? state.can_view_ip
      : hasPermission(state, 'post.viewip');

  const containers: HTMLElement[] = [];
  if (root instanceof HTMLElement && root.classList.contains('postContainer')) {
    containers.push(root);
  }
  const nested = root.querySelectorAll<HTMLElement>('.postContainer');
  for (const c of nested) {
    containers.push(c);
  }
  if (containers.length === 0) return;

  const byBoard = new Map<string, PostModTarget[]>();
  for (const container of containers) {
    const postInfo = container.querySelector<HTMLElement>('.postInfo');
    if (!postInfo || postInfo.querySelector('.postModActions')) continue;

    const idStr = container.id.startsWith('pc') ? container.id.slice(2) : '';
    const postId = parseInt(idStr, 10) || 0;
    const board = resolvePostBoard(container);
    if (!board || postId <= 0) continue;

    const list = byBoard.get(board) ?? [];
    list.push({
      container,
      postInfo,
      board,
      postId,
      isOP: container.classList.contains('opContainer'),
    });
    byBoard.set(board, list);
  }

  if (byBoard.size === 0) return;

  await Promise.all(
    Array.from(byBoard.entries()).map(async ([board, targets]) => {
      const ipMap: Record<string, string> = {};
      const wlMap: Record<string, string> = {};
      const noFp = new Set<string>();
      const fpTampered = new Set<string>();
      if (canViewIp) {
        // Serwer zwraca IP najwyżej dla 200 postów na zapytanie: dzielimy na partie,
        // inaczej w długim wątku IP znikały od 201. posta.
        const ids = targets.map((t) => t.postId);
        const chunks: number[][] = [];
        for (let i = 0; i < ids.length; i += IP_LOOKUP_BATCH) {
          chunks.push(ids.slice(i, i + IP_LOOKUP_BATCH));
        }
        await Promise.all(
          chunks.map(async (chunk) => {
            try {
              const res = await fetch(
                `/mod/board-ips?board=${encodeURIComponent(board)}&ids=${encodeURIComponent(
                  chunk.join(',')
                )}`,
                { credentials: 'same-origin' }
              );
              if (res.ok) {
                const json: unknown = await res.json();
                Object.assign(ipMap, extractIpMap(json));
                Object.assign(wlMap, extractWhitelistMap(json));
                for (const id of extractNoFpSet(json)) noFp.add(id);
                for (const id of extractNoFpSet(json, 'fptampered')) fpTampered.add(id);
              }
            } catch {
              // W razie błędu pobierania IP nadal renderujemy akcje bez IP.
            }
          })
        );
      }

      for (const target of targets) {
        const ip = canViewIp ? ipMap[String(target.postId)] ?? '' : '';
        attachPostModActionsBar(
          target,
          ip,
          state,
          wlMap[String(target.postId)] ?? '',
          noFp.has(String(target.postId)),
          fpTampered.has(String(target.postId))
        );
      }
    })
  );
};

/**
 * Inicjalizuje boczny panel moderatora (SSR lub fallback) i paski akcji moderacyjnych na żywych boardach.
 */
export const initModSidebar = async (): Promise<void> => {
  if (window.location.pathname.startsWith('/mod')) {
    const ssrSidebar = document.getElementById('live-mod-sidebar');
    if (ssrSidebar) {
      injectModMenuTrigger();
      bindExistingSidebarControls(ssrSidebar);
    } else {
      bindModNavGroups(document);
    }
    return;
  }

  const ssrSidebar = document.getElementById('live-mod-sidebar');
  if (ssrSidebar) {
    injectModMenuTrigger();
    bindExistingSidebarControls(ssrSidebar);
  }

  let state: SidebarStateResponse;
  try {
    const res = await fetch('/mod/sidebar-state', {
      credentials: 'same-origin',
    });
    if (!res.ok) return;
    state = (await res.json()) as SidebarStateResponse;
  } catch {
    return;
  }

  if (!state || state.authenticated !== true) return;

  injectModMenuTrigger();
  if (ssrSidebar) {
    bindExistingSidebarControls(ssrSidebar);
  } else {
    renderLiveModSidebarFallback(state);
  }

  await hydratePostIPsAndActions(document, state);

  // Długie wątki wyładowują porcje postów z DOM — po przywróceniu dociągamy IP i akcje.
  window.addEventListener(EVENTS.CHUNK_RESTORED, (ev) => {
    const detail = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail;
    for (const node of detail?.nodes ?? []) {
      void hydratePostIPsAndActions(node, state);
    }
  });

  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const detail = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail;
    if (detail?.nodes) {
      for (const node of detail.nodes) {
        void hydratePostIPsAndActions(node, state);
      }
    } else {
      void hydratePostIPsAndActions(document, state);
    }
  });
};
