/**
 * Oznaczanie nowych postów i odpowiedzi do użytkownika:
 *  - linia "Nowe posty" przed pierwszym nieprzeczytanym postem w wątku (na podstawie
 *    najwyższego posta widzianego przy poprzedniej wizycie oraz postów dochodzących na żywo),
 *  - subtelna ikonka przy cytowaniu posta wysłanego z tej przeglądarki.
 * Oba oznaczenia można wyłączyć w ustawieniach — działa to od razu (klasy na <html>).
 */
import { el, getPageContext } from '../core/dom';
import { reactMascot } from '../core/mascotReact';
import {
  getLastSeenPost,
  getPrefs,
  isOwnPost,
  setLastSeenPost,
} from '../core/storage';
import { EVENTS } from '../core/types';

const DIVIDER_CLASS = 'newPostsDivider';
const YOU_MARK_CLASS = 'youMark';
const YOU_MARK_TITLE = 'Odpowiedź na Twój post';

export const applyNewPostsPrefs = (): void => {
  const prefs = getPrefs();
  const root = document.documentElement;
  root.classList.toggle('no-new-posts-divider', !prefs.markNewPosts);
  root.classList.toggle('no-you-marks', !prefs.markRepliesToYou);
};

const postIdOf = (container: Element): number => {
  const m = container.id.match(/^pc(\d+)$/);
  return m ? parseInt(m[1], 10) : 0;
};

/** Dodaje ikonkę przy cytowaniach własnych postów w podanym fragmencie DOM. */
const markRepliesToYou = (root: ParentNode, defaultBoard: string): boolean => {
  let found = false;
  const links = root.querySelectorAll<HTMLAnchorElement>('.postMessage a.quotelink');
  for (const link of links) {
    if (link.dataset.youChecked === '1') continue;
    link.dataset.youChecked = '1';
    const m = (link.getAttribute('href') ?? '').match(/^\/([^/]+)\/res\/\d+\.html#p(\d+)$/);
    if (!m) continue;
    const board = decodeURIComponent(m[1]) || defaultBoard;
    const quotedId = parseInt(m[2], 10);
    if (!isOwnPost(board, quotedId)) continue;
    // Cytowanie samego siebie nie jest "odpowiedzią do Ciebie".
    const container = link.closest('.postContainer');
    const containerBoard =
      container?.closest<HTMLElement>('.thread')?.dataset.board || defaultBoard;
    if (container && isOwnPost(containerBoard, postIdOf(container))) continue;
    const mark = el('span', {
      class: YOU_MARK_CLASS,
      title: YOU_MARK_TITLE,
      'aria-label': YOU_MARK_TITLE,
      role: 'img',
    });
    link.after(mark);
    container?.classList.add('quotesYou');
    found = true;
  }
  return found;
};

export const initNewPosts = (): void => {
  applyNewPostsPrefs();
  window.addEventListener(EVENTS.PREFS_CHANGED, applyNewPostsPrefs);

  const ctx = getPageContext();
  const board = ctx.board;

  markRepliesToYou(document, board);
  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const nodes = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail?.nodes ?? [];
    let quoted = false;
    for (const n of nodes) if (markRepliesToYou(n, board)) quoted = true;
    // Tylko nowe posty, które właśnie przyszły (nie przy wczytaniu strony).
    if (quoted) reactMascot('quoted');
  });
  window.addEventListener(EVENTS.CHUNK_RESTORED, (ev) => {
    const nodes = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail?.nodes ?? [];
    for (const n of nodes) markRepliesToYou(n, board);
  });

  if (!ctx.isThreadPage || !board || ctx.threadId <= 0) return;
  const threadEl = document.querySelector<HTMLElement>('.board > .thread');
  if (!threadEl) return;
  const threadId = ctx.threadId;

  // Najwyższy widziany post: z poprzedniej wizyty + to, co użytkownik zobaczył teraz.
  const previousSeen = getLastSeenPost(board, threadId);
  let maxSeen = previousSeen;
  let divider: HTMLElement | null = null;

  const replyContainers = (): HTMLElement[] =>
    Array.from(threadEl.querySelectorAll<HTMLElement>('.replyContainer'));

  const placeDividerBefore = (container: HTMLElement): void => {
    if (!divider) {
      divider = el(
        'div',
        { class: DIVIDER_CLASS, role: 'separator', 'aria-label': 'Nowe posty' },
        el('span', { class: 'newPostsDividerLabel' }, 'Nowe posty')
      );
    }
    container.before(divider);
  };

  /** Pierwszy post o numerze > afterId, który nie jest własny. */
  const firstUnseenIn = (containers: HTMLElement[], afterId: number): HTMLElement | null => {
    for (const c of containers) {
      const id = postIdOf(c);
      if (id > afterId && !isOwnPost(board, id)) return c;
    }
    return null;
  };

  // Przy wejściu: linia przed pierwszym postem nowszym niż przy ostatniej wizycie.
  if (previousSeen > 0) {
    const first = firstUnseenIn(replyContainers(), previousSeen);
    if (first) placeDividerBefore(first);
  }

  let saveTimer: number | null = null;
  const scheduleSave = (): void => {
    if (saveTimer !== null) return;
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      setLastSeenPost(board, threadId, maxSeen);
    }, 1000);
  };
  const flushSave = (): void => {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    setLastSeenPost(board, threadId, maxSeen);
  };
  window.addEventListener('pagehide', flushSave);

  // Post jest "widziany", gdy pojawił się na ekranie w widocznej karcie.
  const visibleNow = new Set<HTMLElement>();
  const markSeen = (c: HTMLElement): void => {
    const id = postIdOf(c);
    if (id > maxSeen) {
      maxSeen = id;
      scheduleSave();
    }
  };
  const io =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            for (const en of entries) {
              const c = en.target as HTMLElement;
              if (en.isIntersecting) {
                visibleNow.add(c);
                if (document.visibilityState === 'visible') markSeen(c);
              } else {
                visibleNow.delete(c);
              }
            }
          },
          { threshold: 0.4 }
        )
      : null;
  const observe = (nodes: Iterable<HTMLElement>): void => {
    if (!io) return;
    for (const n of nodes) {
      if (n.classList.contains('replyContainer')) io.observe(n);
    }
  };
  observe(replyContainers());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    for (const c of visibleNow) {
      if (c.isConnected) markSeen(c);
    }
  });
  window.addEventListener(EVENTS.CHUNK_RESTORED, (ev) => {
    const nodes = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail?.nodes ?? [];
    for (const n of nodes) observe(n.querySelectorAll<HTMLElement>('.replyContainer'));
  });

  // Posty dochodzące na żywo: jeśli wszystko za obecną linią zostało już przeczytane
  // (albo linii nie ma), przesuń ją przed pierwszy nowy, jeszcze niewidziany post.
  window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
    const detail = (ev as CustomEvent<{ nodes?: HTMLElement[]; live?: boolean }>).detail;
    const nodes = detail?.nodes ?? [];
    observe(nodes);
    if (!detail?.live || nodes.length === 0) return;
    // Czytelnik patrzy na koniec wątku w aktywnej karcie — widzi nowe posty na bieżąco.
    const nearBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    if (document.hasFocus() && document.visibilityState === 'visible' && nearBottom) return;
    const first = firstUnseenIn(nodes, maxSeen);
    if (!first) return;
    const current = divider as HTMLElement | null;
    if (current?.isConnected) {
      const afterDivider = current.nextElementSibling;
      const afterId = afterDivider ? postIdOf(afterDivider) : 0;
      // Linia wskazuje jeszcze nieprzeczytane posty — zostaje tam, gdzie jest.
      if (afterId > maxSeen) return;
    }
    placeDividerBefore(first);
  });
};
