/**
 * Ankiety w postach: kreator w formularzu posta, wyświetlanie, głosowanie i wyniki.
 *
 * Strony boardów i wątków są w cache, więc w HTML jest tylko treść ankiety (.pollBox);
 * stan dla tego wyborcy (czy głosował, wyniki) przychodzi z /poll/results — jednym
 * zapytaniem dla wszystkich ankiet na stronie. Wyniki widać po oddaniu głosu albo po
 * zakończeniu ankiety (żeby nie podbijać odpowiedzi, która akurat wygrywa).
 */
import { bgHeaders, el } from '../core/dom';
import { EVENTS } from '../core/types';
import { getTurnstileToken } from './posting';

interface PollOptionJSON {
  text: string;
  votes: number;
}

interface PollResultsJSON {
  board: string;
  post: number;
  question?: string;
  options: PollOptionJSON[];
  total: number;
  voted: number;
  ended: boolean;
  ends_at: string;
  show_results: boolean;
}

interface VoteResponseJSON {
  ok: boolean;
  message?: string;
  poll?: PollResultsJSON;
  turnstile_site_key?: string;
}

/** Ankieta z JSON-u posta (renderPostElement) — ta sama budowa co w post_partial.html. */
export interface PostPollJSON {
  question?: string;
  options: string[];
  ends_at: string;
}

const MAX_OPTIONS = 10;
const MAX_OPTION_CHARS = 80;
const MAX_QUESTION_CHARS = 200;

const pluralGlos = (n: number): string => {
  const d = n % 10;
  const h = n % 100;
  if (n === 1) return 'głos';
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return 'głosy';
  return 'głosów';
};

const formatLeft = (endsAt: Date): string => {
  const ms = endsAt.getTime() - Date.now();
  if (ms <= 0) return 'zakończona';
  const min = Math.round(ms / 60000);
  if (min < 60) return `koniec za ${Math.max(1, min)} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `koniec za ${h} h`;
  return `koniec za ${Math.round(h / 24)} dni`;
};

/** Znacznik ankiety w poście — odpowiednik szablonu (dla postów budowanych w JS). */
export const renderPollBox = (boardShort: string, postNo: number, p: PostPollJSON): HTMLElement => {
  const box = el('div', {
    class: 'pollBox',
    'data-poll': `${boardShort}:${postNo}`,
    'data-ends': String(Math.floor(new Date(p.ends_at).getTime() / 1000)),
  });
  if (p.question) box.appendChild(el('div', { class: 'pollQuestion' }, p.question));
  const list = el('ol', { class: 'pollOptions' });
  p.options.forEach((text, i) => {
    list.appendChild(el('li', { class: 'pollOption', 'data-idx': String(i) }, el('span', { class: 'pollOptText' }, text)));
  });
  box.appendChild(list);
  box.appendChild(el('div', { class: 'pollMeta' }, 'Ankieta'));
  return box;
};

const optionTexts = (box: HTMLElement): string[] =>
  Array.from(box.querySelectorAll<HTMLElement>('.pollOption .pollOptText')).map((s) => s.textContent ?? '');

const setStatus = (box: HTMLElement, msg: string, isError = false): void => {
  let st = box.querySelector<HTMLElement>('.pollStatus');
  if (!st) {
    st = el('div', { class: 'pollStatus', role: 'status' });
    box.appendChild(st);
  }
  st.textContent = msg;
  st.classList.toggle('isError', isError);
  st.hidden = msg === '';
};

const renderState = (box: HTMLElement, res: PollResultsJSON): void => {
  const texts = res.options.map((o) => o.text);
  const list = box.querySelector<HTMLElement>('.pollOptions');
  if (!list) return;
  const canVote = !res.ended && res.voted < 0;
  box.classList.toggle('pollCanVote', canVote);
  box.classList.toggle('pollShowResults', res.show_results);
  box.classList.toggle('pollEnded', res.ended);
  box.dataset.ended = res.ended ? '1' : '';
  // Ten sam tryb co poprzednio (np. odświeżenie wyników) — aktualizujemy liczby na miejscu,
  // żeby paski przesuwały się płynnie, a przyciski i fokus zostały.
  const mode = `${canVote ? 'v' : 'r'}${res.show_results ? 's' : ''}${res.voted}:${texts.length}`;
  const sameMode = box.dataset.pollMode === mode && list.children.length === texts.length;
  box.dataset.pollMode = mode;
  if (sameMode) {
    Array.from(list.children).forEach((node, i) => {
      const li = node as HTMLElement;
      const votes = res.options[i]?.votes ?? 0;
      const pct = res.total > 0 ? Math.round((votes / res.total) * 100) : 0;
      if (res.show_results) {
        li.style.setProperty('--poll-pct', `${pct}%`);
        const pctEl = li.querySelector('.pollPct');
        if (pctEl) pctEl.textContent = `${pct}%`;
        li.title = `${votes} ${pluralGlos(votes)}`;
      }
    });
  } else {
  list.replaceChildren();
  texts.forEach((text, i) => {
    const votes = res.options[i]?.votes ?? 0;
    const pct = res.total > 0 ? Math.round((votes / res.total) * 100) : 0;
    const li = el('li', { class: 'pollOption', 'data-idx': String(i) });
    if (i === res.voted) li.classList.add('isMine');
    if (canVote) {
      const btn = el('button', { type: 'button', class: 'pollVoteBtn' }, el('span', { class: 'pollOptText' }, text));
      btn.addEventListener('click', () => void castVote(box, i));
      li.appendChild(btn);
    } else {
      li.appendChild(el('span', { class: 'pollOptText' }, text));
    }
    if (res.show_results) {
      li.style.setProperty('--poll-pct', `${pct}%`);
      li.appendChild(el('span', { class: 'pollPct' }, `${pct}%`));
      li.title = `${votes} ${pluralGlos(votes)}`;
    }
    list.appendChild(li);
  });
  }
  const meta = box.querySelector<HTMLElement>('.pollMeta') ?? el('div', { class: 'pollMeta' });
  const parts = [`${res.total} ${pluralGlos(res.total)}`, formatLeft(new Date(res.ends_at))];
  if (res.voted >= 0) parts.push('oddałeś głos');
  else if (!res.ended) parts.push('wyniki po oddaniu głosu');
  meta.textContent = `Ankieta · ${parts.join(' · ')}`;
  box.appendChild(meta);
};

const castVote = async (box: HTMLElement, idx: number, token = ''): Promise<void> => {
  const key = box.dataset.poll ?? '';
  const [boardShort, postNo] = key.split(':');
  if (!boardShort || !postNo || box.dataset.voting === '1') return;
  box.dataset.voting = '1';
  setStatus(box, 'Zapisywanie głosu…');
  try {
    const body = new URLSearchParams({ board: boardShort, post: postNo, option: String(idx) });
    if (token) body.set('cf-turnstile-response', token);
    const resp = await fetch('/poll/vote', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Mutsuba-Poll': '1' },
      body,
    });
    const data = (await resp.json().catch(() => null)) as VoteResponseJSON | null;
    if (data?.turnstile_site_key && !token) {
      box.dataset.voting = '';
      setStatus(box, 'Potwierdź, że nie jesteś botem…');
      const t = await getTurnstileToken(box, data.turnstile_site_key);
      await castVote(box, idx, t);
      return;
    }
    if (!resp.ok || !data?.ok || !data.poll) {
      setStatus(box, data?.message || 'Nie udało się oddać głosu.', true);
      return;
    }
    renderState(box, data.poll);
    setStatus(box, data.message ?? '');
  } catch {
    setStatus(box, 'Nie udało się oddać głosu — sprawdź połączenie.', true);
  } finally {
    box.dataset.voting = '';
  }
};

/** Pobiera stan wskazanych ankiet (po 60 w zapytaniu) i rysuje je we wszystkich boxach. */
const fetchAndRender = async (byKey: Map<string, HTMLElement[]>): Promise<void> => {
  const keys = Array.from(byKey.keys());
  for (let i = 0; i < keys.length; i += 60) {
    const chunk = keys.slice(i, i + 60);
    const qs = chunk.map((k) => `p=${encodeURIComponent(k)}`).join('&');
    try {
      const resp = await fetch(`/poll/results?${qs}`, { credentials: 'same-origin', headers: bgHeaders() });
      if (!resp.ok) continue;
      const data = (await resp.json()) as { polls?: PollResultsJSON[] };
      for (const res of data.polls ?? []) {
        for (const b of byKey.get(`${res.board}:${res.post}`) ?? []) {
          if (b.dataset.voting !== '1') renderState(b, res);
        }
      }
    } catch {
      // bez wyników ankieta zostaje jak była
    }
  }
};

// Odświeżanie na żywo: co REFRESH_MS pobieramy stan ankiet widocznych na ekranie
// (zakończonych już nie), tylko gdy karta jest na wierzchu.
const REFRESH_MS = 15000;
const visiblePolls = new Set<HTMLElement>();
let pollObserver: IntersectionObserver | null = null;
let refreshTimer = 0;

const refreshVisiblePolls = (): void => {
  if (document.hidden) return;
  const byKey = new Map<string, HTMLElement[]>();
  for (const b of visiblePolls) {
    if (!b.isConnected) {
      visiblePolls.delete(b);
      continue;
    }
    const k = b.dataset.poll ?? '';
    if (!k || b.dataset.ended === '1' || b.dataset.voting === '1') continue;
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
  }
  if (byKey.size > 0) void fetchAndRender(byKey);
};

const watchPoll = (box: HTMLElement): void => {
  if (!('IntersectionObserver' in window)) {
    visiblePolls.add(box);
  } else {
    pollObserver ??= new IntersectionObserver((entries) => {
      for (const e of entries) {
        const b = e.target as HTMLElement;
        if (e.isIntersecting) visiblePolls.add(b);
        else visiblePolls.delete(b);
      }
    });
    pollObserver.observe(box);
  }
  if (!refreshTimer) {
    refreshTimer = window.setInterval(refreshVisiblePolls, REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshVisiblePolls();
    });
  }
};

/** Pobiera stan wszystkich jeszcze nieobsłużonych ankiet w root (jedno zapytanie). */
export const initPolls = async (root: ParentNode = document): Promise<void> => {
  const boxes = Array.from(root.querySelectorAll<HTMLElement>('.pollBox:not([data-poll-bound])'));
  if (boxes.length === 0) return;
  const byKey = new Map<string, HTMLElement[]>();
  for (const b of boxes) {
    b.dataset.pollBound = '1';
    const k = b.dataset.poll ?? '';
    if (!k) continue;
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
  }
  await fetchAndRender(byKey);
  for (const b of boxes) watchPoll(b);
  // Ankiety, których serwer nie zwrócił (np. usunięty post) — zostają jako lista.
  for (const b of boxes) {
    if (!b.classList.contains('pollCanVote') && !b.classList.contains('pollShowResults') && !b.classList.contains('pollEnded')) {
      const texts = optionTexts(b);
      if (texts.length === 0) b.hidden = true;
    }
  }
};

/**
 * Ankiety w podglądzie posta: post z API ma surowy znacznik ankiety, a klon posta ze strony
 * ma skopiowany stan bez podpiętych przycisków — w obu przypadkach pobieramy stan od nowa.
 */
export const initPollsInPreview = (root: HTMLElement): void => {
  for (const b of root.querySelectorAll<HTMLElement>('.pollBox')) {
    delete b.dataset.pollBound;
    delete b.dataset.pollMode;
    delete b.dataset.voting;
  }
  void initPolls(root);
};

/** Kreator ankiety w głównym formularzu posta (pola poll_q, poll_opt × N, poll_dur). */
const initPollBuilder = (): void => {
  const form = document.getElementById('postform') as HTMLFormElement | null;
  if (!form || form.querySelector('.pollBuilderRow')) return;
  // Przełącznik siedzi w wierszu „Opcje” (obok Spoiler / [ OP ]); pola ankiety pokazują
  // się w osobnym wierszu pod nim dopiero po kliknięciu.
  const optionsRow = Array.from(form.querySelectorAll<HTMLTableRowElement>('tr')).find(
    (tr) => tr.querySelector('.formLabel')?.textContent?.trim() === 'Opcje'
  );
  const optionsCell = optionsRow?.cells[1];
  const anchorRow = optionsRow ?? form.querySelector('textarea[name="com"]')?.closest('tr');
  if (!anchorRow) return;

  const optsWrap = el('div', { class: 'pollBuilderOpts' });
  const addOpt = (): void => {
    if (optsWrap.children.length >= MAX_OPTIONS) return;
    const n = optsWrap.children.length + 1;
    const input = el('input', {
      type: 'text',
      class: 'board-input',
      name: 'poll_opt',
      maxlength: String(MAX_OPTION_CHARS),
      placeholder: `Odpowiedź ${n}`,
      autocomplete: 'off',
    });
    optsWrap.appendChild(input);
    addBtn.hidden = optsWrap.children.length >= MAX_OPTIONS;
  };
  const addBtn = el('button', { type: 'button', class: 'inlineActionBtn pollAddOpt' }, '[+ odpowiedź]');
  addBtn.addEventListener('click', addOpt);
  const question = el('input', {
    type: 'text',
    class: 'board-input',
    name: 'poll_q',
    maxlength: String(MAX_QUESTION_CHARS),
    placeholder: 'Pytanie (opcjonalnie)',
    autocomplete: 'off',
  });
  const dur = el('select', { name: 'poll_dur', class: 'pollDur', 'aria-label': 'Czas trwania ankiety' });
  for (const [v, label] of [['1h', '1 godzina'], ['6h', '6 godzin'], ['1d', '1 dzień'], ['3d', '3 dni'], ['7d', '7 dni']]) {
    dur.appendChild(el('option', { value: v }, label));
  }
  dur.value = '1d';
  const fields = el('div', { class: 'pollBuilderFields' }, question, optsWrap,
    el('div', { class: 'pollBuilderFoot' }, addBtn, el('label', {}, 'Czas: ', dur)));
  const toggle = el('button', { type: 'button', class: 'inlineActionBtn pollToggle', 'aria-expanded': 'false' }, '[Dodaj ankietę]');
  const row = el('tr', { class: 'pollBuilderRow' },
    el('td', { class: 'formLabel' }, 'Ankieta'),
    el('td', {}, optionsCell ? null : toggle, fields));
  // Bez wiersza „Opcje” (nietypowy formularz) przełącznik zostaje w wierszu ankiety.
  const collapsible: HTMLElement = optionsCell ? row : fields;
  let isOpen = false;
  const setOpen = (open: boolean): void => {
    isOpen = open;
    collapsible.hidden = !open;
    toggle.textContent = open ? '[Usuń ankietę]' : '[Dodaj ankietę]';
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    // Zamknięta ankieta nie wysyła pól (disabled), żeby nie dodać jej przypadkiem.
    for (const inp of fields.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) {
      inp.disabled = !open;
    }
    if (open && optsWrap.children.length === 0) {
      addOpt();
      addOpt();
    }
    if (!open) {
      optsWrap.replaceChildren();
      question.value = '';
      addBtn.hidden = false;
    }
  };
  toggle.addEventListener('click', () => setOpen(!isOpen));
  setOpen(false);

  optionsCell?.append(' ', toggle);
  anchorRow.after(row);

  // Po udanym wysłaniu posta formularz się czyści — ankieta też.
  window.addEventListener(EVENTS.OWN_POST_SENT, () => setOpen(false));
};

export const initPollsModule = (): void => {
  initPollBuilder();
  void initPolls(document);
  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const nodes = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail?.nodes ?? [];
    for (const n of nodes) void initPolls(n);
  });
};
