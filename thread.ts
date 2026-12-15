/**
 * Auto-odświeżanie wątku (ETag + since), bezpieczne renderowanie postów przez DOM,
 * budowanie .backlinks oraz dymki podglądu cytowań (.postPreview).
 */
import {
  bgHeaders,
  el,
  formatBytes,
  formatDurationMs,
  formatFullDate,
  getPageContext,
  isSafeUrl,
  pluralPL,
} from '../core/dom';
import { FULL_THREAD_COOKIE, getCookie, getPrefs } from '../core/storage';
import { bindMediaInPreview, keepsPlayingOffscreen } from './media';
import { decoratePreviewUids } from './ux';
import { initPollsInPreview, renderPollBox } from './poll';
import {
  type AttachmentJSON,
  EVENTS,
  type PostJSON,
  type ThreadJSON,
} from '../core/types';

// Cache postów pobranych leniwie dla dymków podglądu (null oznacza 404/brak posta).
const previewPostCache = new Map<string, PostJSON | null>();
const inflightPostFetches = new Map<string, Promise<PostJSON | null>>();

// Indeks postów bieżącego wątku (zachowuje podgląd i backlinki nawet po wyładowaniu chunków z DOM).
interface IndexedPostEntry {
  board: string;
  postEl: HTMLElement;
}
const indexedPostMap = new Map<string, IndexedPostEntry>();

const postCacheKey = (board: string, postId: number): string =>
  `${board}:${postId}`;

const indexPostContainer = (container: HTMLElement, board: string): void => {
  if (!board) return;
  const postEl = container.classList.contains('post')
    ? container
    : container.querySelector<HTMLElement>('.post[id^="p"]');
  if (!postEl || !postEl.id.startsWith('p')) return;
  const postId = parseInt(postEl.id.slice(1), 10);
  if (postId > 0) {
    indexedPostMap.set(postCacheKey(board, postId), { board, postEl });
  }
};

const indexThreadPosts = (threadEl: HTMLElement, fallbackBoard: string): void => {
  const board = threadEl.dataset.board || fallbackBoard;
  if (!board) return;
  const containers = threadEl.querySelectorAll<HTMLElement>('.postContainer');
  for (const container of containers) {
    indexPostContainer(container, board);
  }
};

/**
 * Bezpiecznie parsuje i renderuje linię tekstu posta (linki, cytowania >>ID, podstawowe BBCode).
 */
const appendFormattedInline = (
  parent: HTMLElement,
  text: string,
  board: string,
  threadId: number
): void => {
  // Rozbijamy na tokeny BBCode lub czysty tekst w jednym lekkim przebiegu.
  const bbRegex = /\[(b|i|u|s|spoiler|code)\]([\s\S]*?)\[\/\1\]/gi;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  const appendPlainTokens = (chunk: string): void => {
    const tokenRe = /(>>>\/[a-zA-Z0-9_]+\/[1-9]\d{0,8}|>>[1-9]\d{0,8}|https?:\/\/[^\s<>"'\)\]]+)/g;
    let cursor = 0;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRe.exec(chunk)) !== null) {
      if (tm.index > cursor) {
        parent.appendChild(document.createTextNode(chunk.slice(cursor, tm.index)));
      }
      const token = tm[0];
      if (token.startsWith('>>>/')) {
        const m = token.match(/^>>>\/([a-zA-Z0-9_]+)\/(\d+)$/);
        if (m) {
          const targetBoard = m[1];
          const targetId = parseInt(m[2], 10);
          parent.appendChild(
            el(
              'a',
              {
                href: `/${encodeURIComponent(targetBoard)}/res/${targetId}.html#p${targetId}`,
                class: 'quotelink cross',
              },
              token
            )
          );
        } else {
          parent.appendChild(document.createTextNode(token));
        }
      } else if (token.startsWith('>>')) {
        const targetId = parseInt(token.slice(2), 10);
        const inDom = document.getElementById(`p${targetId}`) !== null;
        const isOp =
          document
            .getElementById(`pc${targetId}`)
            ?.classList.contains('opContainer') ?? false;
        const href = inDom
          ? `#p${targetId}`
          : `/${encodeURIComponent(board)}/res/${threadId}.html#p${targetId}`;
        parent.appendChild(
          el(
            'a',
            { href, class: 'quotelink' },
            isOp ? `${token} (OP)` : token
          )
        );
      } else if (isSafeUrl(token)) {
        parent.appendChild(
          el(
            'a',
            { href: token, target: '_blank', rel: 'noreferrer noopener' },
            token
          )
        );
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      cursor = tokenRe.lastIndex;
    }
    if (cursor < chunk.length) {
      parent.appendChild(document.createTextNode(chunk.slice(cursor)));
    }
  };

  while ((match = bbRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      appendPlainTokens(text.slice(lastIdx, match.index));
    }
    const tag = match[1].toLowerCase();
    const inner = match[2];
    if (tag === 'code') {
      parent.appendChild(el('code', undefined, inner));
    } else {
      const wrapperTag =
        tag === 'b'
          ? 'strong'
          : tag === 'i'
          ? 'em'
          : tag === 'u'
          ? 'u'
          : 's';
      const wrapper = el(wrapperTag);
      appendFormattedInline(wrapper, inner, board, threadId);
      parent.appendChild(wrapper);
    }
    lastIdx = bbRegex.lastIndex;
  }

  if (lastIdx < text.length) {
    appendPlainTokens(text.slice(lastIdx));
  }
};

const appendSafeRenderedHtml = (blockquote: HTMLElement, rawHtml: string): void => {
  const doc = new DOMParser().parseFromString(
    `<!DOCTYPE html><html><body><div>${rawHtml}</div></body></html>`,
    'text/html'
  );
  const wrapper = doc.body.firstElementChild;
  if (!wrapper) return;
  // Usuwamy potencjalne elementy <script>, gdyby wystąpiły przy trybie raw.
  for (const script of Array.from(wrapper.querySelectorAll('script'))) {
    script.remove();
  }
  while (wrapper.firstChild) {
    blockquote.appendChild(document.adoptNode(wrapper.firstChild));
  }
};

const renderCommentInto = (
  blockquote: HTMLElement,
  rawComment: string,
  board: string,
  threadId: number,
  comHtml?: string
): void => {
  if (comHtml && comHtml.trim() !== '') {
    appendSafeRenderedHtml(blockquote, comHtml);
    return;
  }
  const clean = rawComment.replace(/\r/g, '');
  const lines = clean.split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === '') {
      blockquote.appendChild(document.createElement('br'));
      continue;
    }
    if (line.startsWith('>') && !line.startsWith('>>')) {
      blockquote.appendChild(el('span', { class: 'quote' }, line));
      blockquote.appendChild(document.createElement('br'));
      continue;
    }
    appendFormattedInline(blockquote, line, board, threadId);
    blockquote.appendChild(document.createElement('br'));
  }
};

const mediaURL = (key: string): string => `/${key.replace(/^\/+/, '')}`;

const EMBED_SAFE_ID_RE = /^[A-Za-z0-9_-]{3,40}$/;
const YOUTUBE_VIDEO_RE = /^[A-Za-z0-9_-]{6,40}$/;

const buildEmbedIframeSrc = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase().replace(/^(www\.|m\.)+/, '');
    const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      let vid = '';
      if (parsed.pathname === '/watch') {
        vid = (parsed.searchParams.get('v') ?? '').split('?', 1)[0] ?? '';
      } else if (
        parts.length >= 2 &&
        (parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live')
      ) {
        vid = parts[1] ?? '';
      }
      if (YOUTUBE_VIDEO_RE.test(vid)) {
        return `https://www.youtube.com/embed/${encodeURIComponent(vid)}`;
      }
    } else if (host === 'youtu.be') {
      const vid = parts[0] ?? '';
      if (YOUTUBE_VIDEO_RE.test(vid)) {
        return `https://www.youtube.com/embed/${encodeURIComponent(vid)}`;
      }
    } else if (host === 'vimeo.com') {
      const vid = parts[0] ?? '';
      if (/^[0-9]{1,20}$/.test(vid)) {
        return `https://player.vimeo.com/video/${vid}`;
      }
    } else if (host === 'dailymotion.com' && parts[0] === 'video') {
      const vid = (parts[1] ?? '').split('_', 1)[0] ?? '';
      if (EMBED_SAFE_ID_RE.test(vid)) {
        return `https://geo.dailymotion.com/player.html?video=${encodeURIComponent(vid)}`;
      }
    } else if (host === 'dai.ly') {
      const vid = parts[0] ?? '';
      if (EMBED_SAFE_ID_RE.test(vid)) {
        return `https://geo.dailymotion.com/player.html?video=${encodeURIComponent(vid)}`;
      }
    } else if (host === 'pornhub.com' && parsed.pathname === '/view_video.php') {
      const vid = parsed.searchParams.get('viewkey') ?? '';
      if (EMBED_SAFE_ID_RE.test(vid)) {
        return `https://www.pornhub.com/embed/${encodeURIComponent(vid)}`;
      }
    }
  } catch {
    return '';
  }
  return '';
};

const renderAttachmentNode = (
  att: AttachmentJSON,
  postId: number,
  idx: number
): HTMLElement => {
  const wrap = el('div', { class: 'file', id: `f${postId}_${idx}` });

  if (att.is_deleted) {
    wrap.appendChild(
      el(
        'div',
        { class: 'fileInfo' },
        el(
          'span',
          { class: 'fileText' },
          att.orig_filename
            ? `Plik usunięty (${att.orig_filename})`
            : 'Plik usunięty'
        )
      )
    );
    wrap.appendChild(el('div', { class: 'deletedThumb' }, '[Usunięty plik]'));
    return wrap;
  }

  if (att.kind === 'embed' || att.kind === 'url') {
    const href = att.embed_url && isSafeUrl(att.embed_url) ? att.embed_url : '#';
    const embedSrc =
      att.kind === 'embed' && att.embed_url ? buildEmbedIframeSrc(att.embed_url) : '';
    const label =
      att.kind === 'embed'
        ? att.embed_title || att.embed_url || 'Embed'
        : att.orig_filename || att.embed_url || 'Link';
    const fileInfo = el(
      'div',
      { class: 'fileInfo' },
      el(
        'span',
        { class: 'fileText' },
        att.kind === 'embed' ? 'Embed: ' : 'Link: ',
        el('a', { href, rel: 'noreferrer', target: '_blank' }, label)
      )
    );
    if (embedSrc) {
      fileInfo.appendChild(document.createTextNode(' '));
      fileInfo.appendChild(
        el(
          'button',
          {
            type: 'button',
            class: 'inlineActionBtn embedToggleBtn',
            title: 'Powiększ / zmniejsz odtwarzacz',
          },
          '[Powiększ]'
        )
      );
    }
    wrap.appendChild(fileInfo);
    if (embedSrc) {
      wrap.appendChild(
        el(
          'div',
          { class: 'fileEmbed' },
          el('iframe', {
            src: embedSrc,
            title: att.embed_title || 'Osadzone wideo',
            loading: 'lazy',
            referrerpolicy: 'strict-origin-when-cross-origin',
            allow:
              'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen',
            allowfullscreen: 'allowfullscreen',
          })
        )
      );
    }
    return wrap;
  }

  const fileUrl = mediaURL(att.storage_key);
  const metaParts: string[] = [formatBytes(att.filesize_bytes)];
  if (att.width > 0 && att.height > 0) {
    metaParts.push(`${att.width}x${att.height}`);
  }
  if (att.duration_ms && att.duration_ms > 0) {
    metaParts.push(formatDurationMs(att.duration_ms));
  }

  wrap.appendChild(
    el(
      'div',
      { class: 'fileInfo' },
      el(
        'span',
        { class: 'fileText', id: `fT${postId}_${idx}` },
        'Plik: ',
        el(
          'a',
          att.is_spoiler
            ? { href: fileUrl, download: true, class: 'spoilerFileName' }
            : { href: fileUrl, download: att.orig_filename || true },
          att.is_spoiler ? 'Spoiler' : att.orig_filename || 'plik'
        ),
        ` (${metaParts.join(', ')})`
      )
    )
  );

  if (att.kind === 'audio') {
    // Okładka z metadanych pliku (miniatura) nad odtwarzaczem — jak w post_partial.html.
    const cover =
      att.thumb_key && !att.is_spoiler
        ? el('img', {
            class: 'audioCover',
            src: mediaURL(att.thumb_key),
            alt: 'Okładka',
            width: att.thumb_width > 0 ? att.thumb_width : undefined,
            height: att.thumb_height > 0 ? att.thumb_height : undefined,
            decoding: 'async',
          })
        : null;
    wrap.appendChild(
      el('div', { class: 'fileAudio' }, cover, el('audio', { controls: true, preload: 'metadata', src: fileUrl }))
    );
  } else if (att.thumb_key) {
    const thumbClass = att.kind === 'video' ? 'fileThumb video' : 'fileThumb';
    const thumbContent = att.is_spoiler
      ? el('span', { class: 'spoilerThumb' }, '[SPOILER]')
      : el('img', {
          src: mediaURL(att.thumb_key),
          alt: 'Miniatura',
          width: att.thumb_width > 0 ? att.thumb_width : undefined,
          height: att.thumb_height > 0 ? att.thumb_height : undefined,
          // Bez loading=lazy: przy szybkim przewijaniu miniatury „doskakiwały” z opóźnieniem.
          decoding: 'async',
        });
    wrap.appendChild(
      el(
        'a',
        {
          class: thumbClass,
          href: fileUrl,
          target: '_blank',
          'data-ext':
            att.kind === 'video'
              ? (att.storage_key.split('/').pop()?.split('.').pop() ?? '').toUpperCase() || undefined
              : undefined,
        },
        thumbContent
      )
    );
  }

  return wrap;
};

// Liczba postów z danego ID w całym wątku: mapa z serwera (#uidCounts), zwiększana
// przy postach dochodzących na żywo. null = brak liczników (board bez ID, widok okna).
let uidCounts: Record<string, number> | null | undefined;

const getUidCounts = (): Record<string, number> | null => {
  if (uidCounts !== undefined) return uidCounts;
  uidCounts = null;
  const raw = document.getElementById('uidCounts')?.textContent;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') uidCounts = parsed as Record<string, number>;
    } catch {
      uidCounts = null;
    }
  }
  return uidCounts;
};

/** Znacznik sage: ikonka filiżanki (jak w szablonie post_partial.html), podpis w dymku. */
const SAGE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.5 3.5c-.7.9-.7 1.8 0 2.7M11 2.8c-.7.9-.7 1.8 0 2.7M14.5 3.5c-.7.9-.7 1.8 0 2.7"/><path d="M4 9h13v3.5a5.5 5.5 0 0 1-5.5 5.5h-2A5.5 5.5 0 0 1 4 12.5z"/><path d="M17 10.5h1.3a2.3 2.3 0 0 1 0 4.6h-1.8"/><path d="M2.5 21h17"/></svg>';
const sageIcon = (): HTMLElement => {
  const span = el('span', { class: 'sageTag', title: 'sage', role: 'img', 'aria-label': 'sage' });
  span.innerHTML = SAGE_SVG;
  return span;
};

const uidCountLabel = (n: number): string => String(n);
const uidCountTitle = (n: number): string => `${n} ${pluralPL(n, 'post', 'posty', 'postów')} z tym ID w wątku`;

const uidCountSpan = (uid: string): HTMLElement | null => {
  const counts = getUidCounts();
  if (!counts) return null;
  const n = counts[uid] ?? 0;
  return el(
    'span',
    { class: 'uidPostCount', 'data-uid': uid, 'data-count': String(n), title: uidCountTitle(n) },
    uidCountLabel(n)
  );
};

/** Zwiększa licznik ID po poście, który doszedł na żywo, i odświeża wszystkie etykiety. */
const bumpUidCount = (uid: string): void => {
  const counts = getUidCounts();
  if (!counts || !uid) return;
  const n = (counts[uid] ?? 0) + 1;
  counts[uid] = n;
  for (const s of document.querySelectorAll<HTMLElement>('.uidPostCount')) {
    if (s.dataset.uid !== uid) continue;
    s.dataset.count = String(n);
    s.textContent = uidCountLabel(n);
    s.title = uidCountTitle(n);
  }
};

/**
 * Renderuje obiekt PostJSON do bezpiecznego węzła DOM zgodnego z post_partial.html.
 */
export const renderPostElement = (
  p: PostJSON,
  fallbackThreadId = 0,
  opPosterId = ''
): HTMLElement => {
  const isOP = !p.resto || p.resto === 0 || p.resto === p.no;
  const isOpAuthor = isOP || (opPosterId !== '' && p.id === opPosterId);
  const tid = p.resto && p.resto > 0 ? p.resto : fallbackThreadId || p.no;
  const unixSec = Math.floor(new Date(p.created_at).getTime() / 1000) || 0;
  const fullDate = unixSec > 0 ? formatFullDate(unixSec) : p.created_at;

  const nameNode =
    p.email && p.email !== 'sage'
      ? el(
          'a',
          { href: `mailto:${p.email}`, class: 'useremail' },
          el('span', { class: 'name' }, p.name || 'Anonim')
        )
      : el('span', { class: 'name' }, p.name || 'Anonim');

  const nameBlock = el(
    'span',
    { class: 'nameBlock' },
    nameNode,
    p.trip ? el('span', { class: 'postertrip' }, `!${p.trip}`) : null,
    p.strip ? el('span', { class: 'postertrip' }, `!!${p.strip}`) : null,
    p.id
      ? el(
          'span',
          { class: 'posteruid', 'data-uid': p.id },
          isOpAuthor ? el('span', { class: 'opIdBadge' }, 'OP') : `(ID: ${p.id})`
        )
      : null,
    p.id ? uidCountSpan(p.id) : null,
    p.capcode
      ? (() => {
          const rawIcon = (p.capcode_icon ?? '').trim();
          const iconSrc = rawIcon
            ? rawIcon.startsWith('http://') || rawIcon.startsWith('https://')
              ? rawIcon
              : `/${rawIcon.replace(/^\.\//, '').replace(/^\/+/, '')}`
            : '';
          const safeIconSrc = iconSrc && isSafeUrl(iconSrc) ? iconSrc : '';
          return el(
            'span',
            { class: 'commentpostername' },
            el(
              'span',
              { class: 'capcode', 'data-capcode': p.capcode },
              `## ${p.capcode}`
            ),
            safeIconSrc ? ' ' : null,
            safeIconSrc
              ? el('img', {
                  src: safeIconSrc,
                  alt: p.capcode,
                  class: 'capcodeIcon',
                })
              : null
          );
        })()
      : null,
    p.op ? el('b', { class: 'opsign' }, '[ OP ]') : null,
    p.email === 'sage' ? sageIcon() : null
  );

  const postInfo = el(
    'div',
    { class: 'postInfo', id: `pi${p.no}` },
    el('input', {
      type: 'checkbox',
      class: 'deletionCheck',
      name: `del%${p.board}%${p.no}`,
      value: 'delete',
      'aria-label': `Zaznacz post ${p.no}`,
    }),
    el(
      'span',
      { class: 'postContextWrap' },
      el(
        'button',
        {
          type: 'button',
          class: 'postContextBtn',
          title: 'Menu posta',
          'aria-label': 'Menu posta',
        },
        '☰'
      )
    ),
    ' ',
    p.sub ? el('span', { class: 'subject' }, p.sub) : null,
    p.sub ? ' ' : null,
    nameBlock,
    ' ',
    el('span', { class: 'dateTime', 'data-raw': unixSec }, fullDate),
    ' ',
    el(
      'span',
      { class: 'postNum' },
      el(
        'span',
        { class: 'postNoWrap' },
        el(
          'a',
          {
            href: `/${encodeURIComponent(p.board)}/res/${tid}.html#p${p.no}`,
            title: 'Link do posta',
          },
          'No. '
        ),
        el(
          'a',
          {
            href: `/${encodeURIComponent(p.board)}/res/${tid}.html#q${p.no}`,
            class: 'quotePost',
            id: `z${p.no}`,
            title: 'Cytuj post',
          },
          String(p.no)
        )
      ),
      ' ',
      el(
        'button',
        {
          type: 'button',
          class: 'replyNoQuoteBtn',
          title: 'Szybka odpowiedź bez cytowania',
          'aria-label': 'Szybka odpowiedź bez cytowania',
        },
        '>>'
      )
    )
  );

  const attachments = (p.files ?? []).map((att, idx) =>
    renderAttachmentNode(att, p.no, idx)
  );

  const msgClass =
    attachments.length > 0 ? 'postMessage postwImage' : 'postMessage';
  const blockquote = el('blockquote', { class: msgClass, id: `m${p.no}` });
  if (p.special_prefix) {
    blockquote.appendChild(el('div', { class: 'specialPrefix' }, p.special_prefix));
  }
  renderCommentInto(blockquote, p.com || '', p.board, tid, p.com_html);
  if (p.poll && p.poll.options?.length) {
    blockquote.appendChild(renderPollBox(p.board, p.no, p.poll));
  }
  if (p.mod_note) {
    blockquote.appendChild(el('div', { class: 'modNote' }, p.mod_note));
  }

  const postDiv = el(
    'div',
    { id: `p${p.no}`, class: `post ${isOP ? 'op' : 'reply'}` },
    postInfo,
    ...attachments,
    blockquote
  );

  return el(
    'div',
    {
      class: `postContainer ${isOP ? 'opContainer' : 'replyContainer'}`,
      id: `pc${p.no}`,
    },
    postDiv
  );
};

/**
 * Buduje linki zwrotne (.backlinks) w .postInfo dla cytowań >>ID na bieżącej stronie.
 */
export const buildBacklinks = (root: ParentNode = document): void => {
  const quoteLinks = root.querySelectorAll<HTMLAnchorElement>(
    '.postMessage a.quotelink:not(.cross)'
  );

  for (const link of quoteLinks) {
    const sourcePost = link.closest<HTMLElement>('.post');
    if (!sourcePost || !sourcePost.id.startsWith('p')) continue;
    const sourceId = sourcePost.id.slice(1);
    const sourceThread = sourcePost.closest<HTMLElement>('.thread');
    const sourceBoard = sourceThread?.dataset.board ?? '';

    const match = (link.textContent ?? '').match(/^>>(\d+)/);
    if (!match) continue;
    const targetId = match[1];
    const targetIdNum = parseInt(targetId, 10);

    let targetPost = document.getElementById(`p${targetId}`);
    let targetBoard = '';
    if (targetPost) {
      const targetThread = targetPost.closest<HTMLElement>('.thread');
      targetBoard = targetThread?.dataset.board ?? '';
    } else if (sourceBoard && targetIdNum > 0) {
      const indexed = indexedPostMap.get(postCacheKey(sourceBoard, targetIdNum));
      if (indexed) {
        targetPost = indexed.postEl;
        targetBoard = indexed.board;
      }
    }
    if (!targetPost) continue;

    // Upewniamy się, że w trybie overboardu nie mieszamy różnych boardów.
    if (sourceBoard && targetBoard && sourceBoard !== targetBoard) continue;

    let backlinksWrap = targetPost.querySelector<HTMLElement>(':scope > .backlinks');
    if (!backlinksWrap) {
      backlinksWrap = el('div', { class: 'backlinks' });
      targetPost.appendChild(backlinksWrap);
    }

    if (backlinksWrap.querySelector(`a[data-from="${sourceId}"]`)) continue;

    backlinksWrap.appendChild(
      el(
        'a',
        {
          href: `#p${sourceId}`,
          class: 'quotelink backlink',
          'data-from': sourceId,
        },
        `>>${sourceId}`
      )
    );
  }
};

// Zarządzanie dymkami podglądu cytowania (.postPreview) - pojedynczy lub inteligentny stos
interface PreviewStackEntry {
  level: number;
  key: string;
  box: HTMLElement;
  trigger: HTMLElement;
}

let previewStack: PreviewStackEntry[] = [];
let hidePreviewTimer: number | null = null;
// Ile czekamy z chowaniem podglądu po zjechaniu kursorem: z linku (żeby zdążyć wjechać na
// dymek obok linku i otworzyć w nim kolejny podgląd) i z samego dymka. Było 320/260 ms.
const PREVIEW_HIDE_FROM_LINK_MS = 90;
const PREVIEW_HIDE_FROM_BOX_MS = 60;

const cancelHidePreview = (): void => {
  if (hidePreviewTimer !== null) {
    window.clearTimeout(hidePreviewTimer);
    hidePreviewTimer = null;
  }
};

const removePreviewsFromLevel = (fromLevel: number): void => {
  if (fromLevel <= 0) {
    cancelHidePreview();
  }
  const kept: PreviewStackEntry[] = [];
  for (const entry of previewStack) {
    if (entry.level >= fromLevel) {
      entry.box.remove();
    } else {
      kept.push(entry);
    }
  }
  previewStack = kept;
};

const schedulePreviewCleanup = (delayMs = 320): void => {
  cancelHidePreview();
  hidePreviewTimer = window.setTimeout(() => {
    let keepLevel = -1;
    for (let i = previewStack.length - 1; i >= 0; i--) {
      const entry = previewStack[i];
      if (entry.box.matches(':hover')) {
        keepLevel = entry.level;
        break;
      }
      if (entry.trigger.matches(':hover')) {
        keepLevel = entry.level;
        break;
      }
    }
    if (keepLevel < 0) {
      removePreviewsFromLevel(0);
    } else {
      removePreviewsFromLevel(keepLevel + 1);
    }
  }, delayMs);
};

/**
 * Dolna krawędź rzędu, pod którym ma się otworzyć dymek, gdy obok linku w tej samej linii są
 * inne linki do postów (null — linku nikt nie sąsiaduje, dymek może stanąć obok).
 * Dla backlinków liczy się cały blok .backlinks, żeby dymek nie zasłonił też kolejnego rzędu.
 */
const rowBottomIfCrowded = (link: HTMLElement, anchorRect: DOMRect): number | null => {
  const scope =
    link.closest<HTMLElement>('.backlinks') ??
    link.closest<HTMLElement>('blockquote, .postMessage') ??
    link.parentElement;
  if (!scope) return null;
  const midY = (anchorRect.top + anchorRect.bottom) / 2;
  let crowded = false;
  for (const other of scope.querySelectorAll<HTMLElement>('a.quotelink, a.backlink')) {
    if (other === link) continue;
    const r = other.getBoundingClientRect();
    if (r.width === 0 || r.top > midY || r.bottom < midY) continue;
    crowded = true;
    break;
  }
  if (!crowded) return null;
  const wrap = link.closest<HTMLElement>('.backlinks');
  return wrap ? wrap.getBoundingClientRect().bottom : anchorRect.bottom;
};

const positionPreviewBox = (
  box: HTMLElement,
  anchorRect: DOMRect,
  _parentBox: HTMLElement | null,
  level: number,
  link?: HTMLElement
): void => {
  box.style.zIndex = String(120 + level);
  document.body.appendChild(box);
  const boxRect = box.getBoundingClientRect();
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - boxRect.width - margin);
  const maxTop = Math.max(margin, window.innerHeight - boxRect.height - margin);

  // Dymek obok linku (po prawej, a bez miejsca — po lewej), na wysokości linku: nie zasłania
  // linków w kolejnych liniach (np. kilka >>cytatów jeden pod drugim), a do dymka z
  // zagnieżdżonym podglądem wjeżdża się ruchem w bok. Gdy nie mieści się z żadnej strony
  // (wąskie okno, telefon) — jak dawniej, pod linkiem.
  const gap = 6;
  const fitsRight = anchorRect.right + gap + boxRect.width <= window.innerWidth - margin;
  const fitsLeft = anchorRect.left - gap - boxRect.width >= margin;
  let top: number;
  let left: number;
  // Kilka linków obok siebie w jednej linii (backlinki pod postem, kilka >>cytatów w wierszu):
  // dymek obok zasłaniałby sąsiednie linki, więc otwieramy go linijkę niżej — pod całym rzędem
  // backlinków albo pod wierszem z linkiem — wyrównany do lewej krawędzi linku.
  const below = link ? rowBottomIfCrowded(link, anchorRect) : null;
  if (below !== null) {
    left = anchorRect.left;
    top = below + 2;
    if (top > maxTop) {
      const rowTop = link?.closest<HTMLElement>('.backlinks')?.getBoundingClientRect().top ?? anchorRect.top;
      top = Math.max(margin, rowTop - boxRect.height - 2);
    }
  } else if (fitsRight || fitsLeft) {
    left = fitsRight ? anchorRect.right + gap : anchorRect.left - gap - boxRect.width;
    top = anchorRect.top - 4;
  } else {
    top = anchorRect.bottom + 2;
    left = anchorRect.left + (level > 0 ? 12 : 0);
    if (top > maxTop) {
      top = Math.max(margin, anchorRect.top - boxRect.height - 2);
    }
  }

  left = Math.max(margin, Math.min(maxLeft, Math.round(left)));
  top = Math.max(margin, Math.min(maxTop, Math.round(top)));
  box.style.top = `${top}px`;
  box.style.left = `${left}px`;
};

const parseQuoteTarget = (
  link: HTMLAnchorElement
): { board: string; threadId: number; postId: number } | null => {
  const ctx = getPageContext();
  const previewWrap = link.closest<HTMLElement>('.postPreview');
  const href = link.getAttribute('href') ?? '';
  const urlMatch = href.match(
    /^\/([^/]+)\/res\/(\d+)(?:-\d+)?\.html(?:#p(\d+))?/
  );
  if (urlMatch) {
    let board = urlMatch[1];
    try {
      board = decodeURIComponent(board);
    } catch {
      // Zachowaj surową wartość przy niepoprawnym kodowaniu procentowym.
    }
    const threadId = parseInt(urlMatch[2], 10);
    const postId = parseInt(urlMatch[3] || urlMatch[2], 10);
    return { board, threadId, postId };
  }

  const textMatch = (link.textContent ?? '').match(/^>>(\d+)/);
  if (textMatch) {
    const postId = parseInt(textMatch[1], 10);
    const threadEl = link.closest<HTMLElement>('.thread');
    const board =
      threadEl?.dataset.board || previewWrap?.dataset.board || ctx.board;
    const tidStr = threadEl?.id.startsWith('t') ? threadEl.id.slice(1) : '';
    const previewTid = parseInt(previewWrap?.dataset.threadId ?? '', 10) || 0;
    const threadId =
      parseInt(tidStr, 10) || previewTid || ctx.threadId || postId;
    if (board && postId > 0) return { board, threadId, postId };
  }

  return null;
};

const fetchPostForPreview = async (
  board: string,
  postId: number
): Promise<PostJSON | null> => {
  const key = postCacheKey(board, postId);
  const existing = inflightPostFetches.get(key);
  if (existing) return existing;

  const task = (async (): Promise<PostJSON | null> => {
    try {
      const res = await fetch(
        `/${encodeURIComponent(board)}/post/${postId}.json`,
        { credentials: 'same-origin' }
      );
      if (res.status === 404) {
        previewPostCache.set(key, null);
        return null;
      }
      if (!res.ok) return null;
      const data = (await res.json()) as PostJSON;
      previewPostCache.set(key, data);
      if (data.board && data.no > 0) {
        previewPostCache.set(postCacheKey(data.board, data.no), data);
      }
      return data;
    } catch {
      return null;
    } finally {
      inflightPostFetches.delete(key);
    }
  })();

  inflightPostFetches.set(key, task);
  return task;
};

// Podgląd po tapnięciu tylko na urządzeniach bez myszy. Wcześniej także każde okno do 1024 px
// szerokości — na komputerze (pół ekranu, mały laptop) podglądy nie działały po najechaniu.
/* Podświetlenie postów doczytanych na żywo gaśnie, gdy post faktycznie pojawi się na ekranie
   (przewinięcie w dół) przy widocznej karcie — wcześniej zostawało na zawsze. */
const FLASH_FADE_DELAY_MS = 1200;
let flashObserver: IntersectionObserver | null = null;
const flashPendingVisible = new Set<HTMLElement>();

const unflashSoon = (box: HTMLElement): void => {
  flashObserver?.unobserve(box);
  window.setTimeout(() => box.classList.remove('newPostFlash'), FLASH_FADE_DELAY_MS);
};

const observeNewPostFlash = (box: HTMLElement): void => {
  if (typeof IntersectionObserver === 'undefined') {
    window.setTimeout(() => box.classList.remove('newPostFlash'), 10000);
    return;
  }
  if (!flashObserver) {
    flashObserver = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          // Wysoki post (dłuższy niż ekran) nigdy nie będzie widoczny w 60% — wtedy wystarczy pół ekranu.
          const seen = en.intersectionRatio >= 0.6 || en.intersectionRect.height >= window.innerHeight * 0.5;
          if (!seen) continue;
          const box = en.target as HTMLElement;
          if (document.hidden) {
            flashPendingVisible.add(box);
          } else {
            unflashSoon(box);
          }
        }
      },
      { threshold: [0, 0.6, 1] }
    );
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      for (const box of flashPendingVisible) unflashSoon(box);
      flashPendingVisible.clear();
    });
  }
  flashObserver.observe(box);
};

const isMobileTapPreview = (): boolean =>
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(hover: none), (pointer: coarse)').matches;

const showPostPreview = async (
  link: HTMLAnchorElement,
  fromTap = false
): Promise<void> => {
  const prefs = getPrefs();
  if (!prefs.showPostPreview) return;

  const parentPreview = link.closest<HTMLElement>('.postPreview');
  if (parentPreview && !prefs.stackedPostPreviews) return;

  const target = parseQuoteTarget(link);
  if (!target) return;

  cancelHidePreview();
  const level = parentPreview
    ? (parseInt(parentPreview.dataset.previewLevel ?? '0', 10) || 0) + 1
    : 0;
  const targetKey = postCacheKey(target.board, target.postId);

  if (prefs.stackedPostPreviews && level > 0) {
    const existing = previewStack.find(
      (entry) => entry.key === targetKey && entry.level < level
    );
    if (existing) {
      existing.box.style.outline = '2px solid var(--link-hover)';
      window.setTimeout(() => {
        existing.box.style.outline = '';
      }, 450);
      return;
    }
  }

  const anchorRect = link.getBoundingClientRect();
  const ctx = getPageContext();
  const linkThreadBoard =
    link.closest<HTMLElement>('.thread')?.dataset.board ||
    parentPreview?.dataset.board ||
    ctx.board;

  let contentNode: HTMLElement | null = null;
  const domPost =
    (target.board === linkThreadBoard
      ? document.getElementById(`p${target.postId}`)
      : null) ??
    indexedPostMap.get(targetKey)?.postEl ??
    null;

  if (domPost) {
    const cloned = domPost.cloneNode(true) as HTMLElement;
    cloned.removeAttribute('id');
    contentNode = cloned;
  }

  if (!contentNode) {
    let cached: PostJSON | null | undefined;
    if (previewPostCache.has(targetKey)) {
      cached = previewPostCache.get(targetKey);
    } else {
      cached = await fetchPostForPreview(target.board, target.postId);
    }
    if (!cached) return;
    if (!fromTap && !link.matches(':hover')) return;
    const threadTid = cached.resto || target.threadId;
    const domOpUid =
      document.querySelector<HTMLElement>(
        `#t${threadTid} .opContainer .posteruid`
      )?.dataset.uid ?? '';
    const container = renderPostElement(cached, threadTid, domOpUid);
    contentNode = container.querySelector<HTMLElement>('.post') ?? container;
    decoratePreviewUids(contentNode);
  }

  // Miniatury w podglądzie mają działać jak w poście (podgląd obrazka / rozwinięcie / Lightbox).
  bindMediaInPreview(contentNode);
  initPollsInPreview(contentNode);
  removePreviewsFromLevel(prefs.stackedPostPreviews ? level : 0);
  const box = el(
    'div',
    {
      class: 'postPreview',
      'data-preview-level': String(level),
      'data-board': target.board,
      'data-thread-id': String(target.threadId),
    },
    contentNode
  );
  if (!fromTap && !isMobileTapPreview()) {
    box.addEventListener('mouseenter', cancelHidePreview);
    // Krótko: kursor przechodzący na zagnieżdżony podgląd albo z powrotem na link i tak
    // anuluje chowanie (mouseenter), a dłuższe czekanie było odczuwalne jako „zawieszenie”.
    box.addEventListener('mouseleave', () => schedulePreviewCleanup(PREVIEW_HIDE_FROM_BOX_MS));
  }
  previewStack.push({ level, key: targetKey, box, trigger: link });
  positionPreviewBox(box, anchorRect, parentPreview, level, link);
};

const bindPostPreviews = (): void => {
  document.addEventListener(
    'mouseenter',
    (e) => {
      if (isMobileTapPreview()) return;
      const target = e.target instanceof Element ? e.target : null;
      const link = target?.closest<HTMLAnchorElement>('a.quotelink');
      if (!link || link.classList.contains('unexisting-quotelink')) return;
      if (link.closest('.postPreview') && !getPrefs().stackedPostPreviews) return;
      void showPostPreview(link, false);
    },
    true
  );

  document.addEventListener(
    'mouseleave',
    (e) => {
      if (isMobileTapPreview()) return;
      const target = e.target instanceof Element ? e.target : null;
      const link = target?.closest<HTMLAnchorElement>('a.quotelink');
      if (!link) return;
      if (link.closest('.postPreview') && !getPrefs().stackedPostPreviews) {
        return;
      }
      // Bez zagnieżdżonych podglądów nie ma po co przechodzić na dymek — chowamy od razu.
      schedulePreviewCleanup(getPrefs().stackedPostPreviews ? PREVIEW_HIDE_FROM_LINK_MS : 0);
    },
    true
  );

  // Na mobile / ekranach dotykowych tap otwiera podgląd bez skoku kotwicy,
  // a tapnięcie poza dymkiem zamyka stos podglądów (wzór starej Mitsuby).
  document.addEventListener(
    'click',
    (e) => {
      if (!isMobileTapPreview()) return;
      const target = e.target instanceof Element ? e.target : null;
      const link = target?.closest<HTMLAnchorElement>('a.quotelink');
      if (link && !link.classList.contains('unexisting-quotelink')) {
        if (link.closest('.postPreview') && !getPrefs().stackedPostPreviews) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void showPostPreview(link, true);
        return;
      }
      if (previewStack.length > 0 && !target?.closest('.postPreview')) {
        removePreviewsFromLevel(0);
      }
    },
    true
  );
};

const OFFLOAD_THRESHOLD = 1000;
const BOARD_OFFLOAD_THRESHOLD = 150;
const CHUNK_SIZE = 100;
const OLDER_LOAD_LIMIT = 100;

interface ThreadChunkManager {
  readonly isActive: () => boolean;
  readonly isDisabledByUser: () => boolean;
  readonly registerChunkPosts: (chunk: HTMLElement, containers: HTMLElement[]) => void;
  readonly getLastChunkEl: () => HTMLElement | null;
  readonly nextChunkIndex: () => number;
  readonly observeChunk: (chunk: HTMLElement) => void;
  readonly restoreByPostId: (postId: number) => void;
  readonly activateFromReplies: (
    replies: HTMLElement[],
    options?: { keepLastMounted?: boolean; showBanner?: boolean; extraAttr?: string }
  ) => HTMLElement[];
  readonly restoreAllAndDisable: (byUser: boolean) => void;
  readonly destroy: () => void;
}

const createThreadChunkManager = (
  threadEl: HTMLElement,
  board: string
): ThreadChunkManager => {
  let chunkObserver: IntersectionObserver | null = null;
  let offloadingActive = false;
  let offloadingDisabledByUser = false;
  let offloadBannerEl: HTMLElement | null = null;
  let nextChunkIdx = 0;
  const offloadedChunks = new Map<HTMLElement, ChildNode[]>();
  const postIdToChunk = new Map<number, HTMLElement>();

  const extractReplyId = (container: HTMLElement): number => {
    if (container.id.startsWith('pc')) {
      return parseInt(container.id.slice(2), 10) || 0;
    }
    const postEl = container.querySelector<HTMLElement>('.post[id^="p"]');
    return postEl ? parseInt(postEl.id.slice(1), 10) || 0 : 0;
  };

  const getLastChunkEl = (): HTMLElement | null => {
    const chunks = threadEl.querySelectorAll<HTMLElement>(':scope > .post-chunk');
    return chunks.length > 0 ? chunks[chunks.length - 1] : null;
  };

  const isLastChunk = (chunk: HTMLElement): boolean => getLastChunkEl() === chunk;

  const restoreChunk = (chunk: HTMLElement): void => {
    const nodes = offloadedChunks.get(chunk);
    if (!nodes) return;
    const frag = document.createDocumentFragment();
    for (const node of nodes) {
      frag.appendChild(node);
    }
    chunk.appendChild(frag);
    offloadedChunks.delete(chunk);
    chunk.style.minHeight = '';
    chunk.classList.remove('postChunkPlaceholder');
    // Posty wyładowane przed inicjalizacją dodatków (np. paska moderatora) muszą je
    // dostać po powrocie do DOM.
    window.dispatchEvent(
      new CustomEvent(EVENTS.CHUNK_RESTORED, { detail: { nodes: [chunk] } })
    );
  };

  const offloadChunk = (chunk: HTMLElement): void => {
    if (offloadedChunks.has(chunk)) return;
    // Grające wideo (bez pływającego okna) zostaje w DOM, żeby nie przerwać odtwarzania.
    for (const v of chunk.querySelectorAll<HTMLVideoElement>('video.expandedVideo')) {
      if (keepsPlayingOffscreen(v)) return;
    }
    const h = chunk.offsetHeight;
    if (h <= 0) return;
    chunk.style.minHeight = `${h}px`;
    const nodes = Array.from(chunk.childNodes);
    offloadedChunks.set(chunk, nodes);
    chunk.replaceChildren();
    chunk.classList.add('postChunkPlaceholder');
  };

  const registerChunkPosts = (
    chunk: HTMLElement,
    containers: HTMLElement[]
  ): void => {
    for (const container of containers) {
      indexPostContainer(container, board);
      const id = extractReplyId(container);
      if (id > 0) {
        postIdToChunk.set(id, chunk);
      }
    }
  };

  let keepLastMountedFlag = true;

  const ensureChunkObserver = (): void => {
    if (chunkObserver || typeof IntersectionObserver === 'undefined') return;
    chunkObserver = new IntersectionObserver(
      (entries) => {
        if (!offloadingActive || !getPrefs().domOffloading) return;
        for (const entry of entries) {
          const chunk = entry.target as HTMLElement;
          if (entry.isIntersecting) {
            restoreChunk(chunk);
          } else if (!keepLastMountedFlag || !isLastChunk(chunk)) {
            offloadChunk(chunk);
          }
        }
      },
      { rootMargin: '2500px 0px' }
    );
  };

  // Wideo zatrzymane we fragmencie poza ekranem: ponowna obserwacja fragmentu, żeby
  // mógł zostać wyładowany jak pozostałe.
  const onVideoPause = (e: Event): void => {
    const chunk =
      e.target instanceof HTMLVideoElement ? e.target.closest<HTMLElement>('.post-chunk') : null;
    if (!chunk || !chunkObserver || !threadEl.contains(chunk) || offloadedChunks.has(chunk)) return;
    chunkObserver.unobserve(chunk);
    chunkObserver.observe(chunk);
  };
  document.addEventListener('pause', onVideoPause, true);

  const restoreAllAndDisable = (byUser: boolean): void => {
    if (chunkObserver) {
      chunkObserver.disconnect();
      chunkObserver = null;
    }
    const chunks = threadEl.querySelectorAll<HTMLElement>(':scope > .post-chunk');
    for (const chunk of chunks) {
      restoreChunk(chunk);
    }
    offloadBannerEl?.remove();
    offloadBannerEl = null;
    offloadingActive = false;
    if (byUser) {
      offloadingDisabledByUser = true;
    }
  };

  const ensureOffloadBanner = (): void => {
    if (offloadBannerEl) return;
    const loadAllBtn = el(
      'button',
      { type: 'button', class: 'mutsubaBtn' },
      '[Pokaż cały wątek naraz (np. do Ctrl+F)]'
    );
    loadAllBtn.addEventListener('click', () => {
      restoreAllAndDisable(true);
    });
    offloadBannerEl = el(
      'div',
      { class: 'offloadBanner' },
      el(
        'span',
        undefined,
        'Długi wątek: posty daleko poza ekranem są chwilowo chowane, żeby strona działała płynnie. Wracają, gdy do nich przewiniesz.'
      ),
      loadAllBtn
    );
    threadEl.insertAdjacentElement('afterend', offloadBannerEl);
  };

  const activateFromReplies = (
    replies: HTMLElement[],
    options?: { keepLastMounted?: boolean; showBanner?: boolean; extraAttr?: string }
  ): HTMLElement[] => {
    if (replies.length === 0 || typeof IntersectionObserver === 'undefined') {
      return [];
    }
    keepLastMountedFlag = options?.keepLastMounted ?? true;
    indexThreadPosts(threadEl, board);
    ensureChunkObserver();
    if (options?.showBanner) {
      ensureOffloadBanner();
    }

    const chunkEls: HTMLElement[] = [];
    for (let i = 0; i < replies.length; i += CHUNK_SIZE) {
      const batch = replies.slice(i, i + CHUNK_SIZE);
      const attrs: Record<string, string> = {
        class: 'post-chunk',
        'data-chunk': String(nextChunkIdx++),
      };
      if (options?.extraAttr) {
        attrs[options.extraAttr] = '1';
      }
      const chunk = el('section', attrs);
      for (const reply of batch) {
        chunk.appendChild(reply);
      }
      registerChunkPosts(chunk, batch);
      chunkEls.push(chunk);
    }

    offloadingActive = true;
    return chunkEls;
  };

  const observeChunk = (chunk: HTMLElement): void => {
    ensureChunkObserver();
    chunkObserver?.observe(chunk);
  };

  const restoreByPostId = (postId: number): void => {
    if (!offloadingActive) return;
    const chunk = postIdToChunk.get(postId);
    if (chunk && offloadedChunks.has(chunk)) {
      restoreChunk(chunk);
    }
  };

  const destroy = (): void => {
    document.removeEventListener('pause', onVideoPause, true);
    if (chunkObserver) {
      chunkObserver.disconnect();
      chunkObserver = null;
    }
    offloadedChunks.clear();
    postIdToChunk.clear();
    offloadBannerEl?.remove();
    offloadBannerEl = null;
    offloadingActive = false;
  };

  return {
    isActive: () => offloadingActive,
    isDisabledByUser: () => offloadingDisabledByUser,
    registerChunkPosts,
    getLastChunkEl,
    nextChunkIndex: () => nextChunkIdx++,
    observeChunk,
    restoreByPostId,
    activateFromReplies,
    restoreAllAndDisable,
    destroy,
  };
};

const MAX_EXPANDABLE_REPLIES = 1000;

const attachBoardThreadExpanders = (
  root: ParentNode,
  fallbackBoard: string
): void => {
  const summaries = root.querySelectorAll<HTMLElement>('.thread > .summary');
  for (const summaryEl of summaries) {
    const existingExpandBtn = summaryEl.querySelector<HTMLButtonElement>(
      '.threadExpanderLink'
    );
    if (existingExpandBtn && existingExpandBtn.dataset.expBound === '1') {
      continue;
    }
    const threadEl = summaryEl.closest<HTMLElement>('.thread');
    if (!threadEl) continue;
    // Rozwijanie ogromnych wątków (tysiące postów) zawiesza kartę — tam tylko link do wątku.
    const totalReplies = parseInt(summaryEl.dataset.total ?? '', 10) || 0;
    if (totalReplies > MAX_EXPANDABLE_REPLIES) {
      existingExpandBtn?.remove();
      continue;
    }

    const board = threadEl.dataset.board || fallbackBoard;
    const tid = threadEl.id.startsWith('t')
      ? parseInt(threadEl.id.slice(1), 10) || 0
      : 0;
    if (!board || tid <= 0) continue;

    let loading = false;
    let expanded = false;
    let boardChunkMgr: ThreadChunkManager | null = null;

    const toggleBtn =
      existingExpandBtn ??
      el(
        'button',
        {
          type: 'button',
          class: 'threadExpanderLink',
          title: 'Rozwiń cały wątek',
        },
        '[+]'
      );
    toggleBtn.dataset.expBound = '1';
    toggleBtn.dataset.expanded = '0';

    const syncButton = (isExpanded: boolean): void => {
      expanded = isExpanded;
      toggleBtn.dataset.expanded = isExpanded ? '1' : '0';
      toggleBtn.textContent = isExpanded ? '[-]' : '[+]';
      // Po rozwinięciu informacja „Pominięto N odpowiedzi” jest nieaktualna — zostaje samo [-].
      summaryEl.classList.toggle('isExpanded', isExpanded);
      toggleBtn.title = isExpanded
        ? 'Zwiń rozwinięte odpowiedzi'
        : 'Rozwiń cały wątek';
    };

    const collapseThread = (): void => {
      boardChunkMgr?.destroy();
      boardChunkMgr = null;
      const extraChunks = threadEl.querySelectorAll<HTMLElement>(
        ':scope > .post-chunk[data-expanded-chunk="1"]'
      );
      for (const ch of extraChunks) ch.remove();
      const extra = threadEl.querySelectorAll<HTMLElement>(
        ':scope > .replyContainer[data-expanded-reply="1"]'
      );
      for (const node of extra) node.remove();
      syncButton(false);
    };

    toggleBtn.addEventListener('click', async () => {
      if (loading) return;
      if (expanded) {
        collapseThread();
        return;
      }
      loading = true;
      toggleBtn.disabled = true;
      toggleBtn.textContent = '[...]';

      try {
        const res = await fetch(
          `/${encodeURIComponent(board)}/res/${tid}.json`,
          { credentials: 'same-origin' }
        );
        if (!res.ok) {
          syncButton(false);
          return;
        }
        const data = (await res.json()) as ThreadJSON;
        const posts = data.posts ?? [];
        const firstExistingReply = threadEl.querySelector<HTMLElement>(
          ':scope > .replyContainer'
        );
        const opUid =
          threadEl.querySelector<HTMLElement>('.opContainer .posteruid')
            ?.dataset.uid ?? '';

        const existingIds = new Set<number>();
        for (const elNode of threadEl.querySelectorAll<HTMLElement>('.postContainer')) {
          if (elNode.id.startsWith('pc')) {
            const id = parseInt(elNode.id.slice(2), 10) || 0;
            if (id > 0) existingIds.add(id);
          }
        }

        const addedNodes: HTMLElement[] = [];
        for (const p of posts) {
          if (p.no <= 0 || p.no === tid || existingIds.has(p.no)) continue;
          existingIds.add(p.no);
          previewPostCache.set(postCacheKey(p.board || board, p.no), p);
          const node = renderPostElement(p, tid, opUid);
          node.dataset.expandedReply = '1';
          indexPostContainer(node, p.board || board);
          addedNodes.push(node);
        }

        if (addedNodes.length > 0) {
          // Każdy post na swoje miejsce według numeru. Strona boardu pokazuje kilka ostatnich
          // odpowiedzi z chwili wczytania — posty napisane później muszą trafić ZA nie, a nie
          // (jak wcześniej) wszystkie przed pierwszą widoczną odpowiedzią.
          const replyId = (node: Element): number =>
            node.id.startsWith('pc') ? parseInt(node.id.slice(2), 10) || 0 : 0;
          const shownReplies = Array.from(
            threadEl.querySelectorAll<HTMLElement>(':scope > .replyContainer')
          ).filter((n) => replyId(n) > 0);
          const firstShownId = shownReplies.length > 0 ? replyId(shownReplies[0]) : Infinity;
          const older = addedNodes.filter((n) => replyId(n) < firstShownId);
          const newer = addedNodes.filter((n) => replyId(n) >= firstShownId);

          const frag = document.createDocumentFragment();
          const useChunking =
            getPrefs().domOffloading &&
            older.length >= BOARD_OFFLOAD_THRESHOLD &&
            typeof IntersectionObserver !== 'undefined';

          if (useChunking) {
            boardChunkMgr?.destroy();
            boardChunkMgr = createThreadChunkManager(threadEl, board);
            const chunks = boardChunkMgr.activateFromReplies(older, {
              keepLastMounted: false,
              showBanner: false,
              extraAttr: 'data-expanded-chunk',
            });
            for (const c of chunks) {
              frag.appendChild(c);
            }
            if (firstExistingReply) {
              threadEl.insertBefore(frag, firstExistingReply);
            } else {
              threadEl.appendChild(frag);
            }
            // Pierwszy chunk tuż pod OP zostawiamy zawsze zamontowany, starsze/dalsze oddajemy pod obserwator
            for (let i = 1; i < chunks.length; i++) {
              boardChunkMgr.observeChunk(chunks[i]);
            }
          } else {
            for (const node of older) {
              frag.appendChild(node);
            }
            if (firstExistingReply) {
              threadEl.insertBefore(frag, firstExistingReply);
            } else {
              threadEl.appendChild(frag);
            }
          }

          // Nowsze (napisane po wczytaniu strony) i ewentualne luki między widocznymi:
          // przed pierwszą widoczną odpowiedzią o większym numerze, inaczej na koniec.
          for (const node of newer) {
            const id = replyId(node);
            const next = shownReplies.find((n) => replyId(n) > id);
            if (next) {
              threadEl.insertBefore(node, next);
            } else {
              threadEl.appendChild(node);
            }
          }

          buildBacklinks(threadEl);
          window.dispatchEvent(
            new CustomEvent(EVENTS.POSTS_ADDED, { detail: { nodes: addedNodes } })
          );
        }

        syncButton(true);
      } catch {
        syncButton(false);
      } finally {
        loading = false;
        toggleBtn.disabled = false;
      }
    });

    if (!existingExpandBtn) {
      summaryEl.appendChild(toggleBtn);
    }
  }
};

/**
 * Inicjalizuje auto-odświeżanie w widoku wątku, doczytywanie starszych paczek,
 * chunked DOM offloading, rozwijanie wątków [+] na stronie boardu oraz backlinki.
 */
export const initThread = (): void => {
  buildBacklinks(document);
  bindPostPreviews();

  const ctx = getPageContext();
  if (ctx.isBoardPage) {
    attachBoardThreadExpanders(document, ctx.board);
    window.addEventListener(EVENTS.POSTS_ADDED, (ev) => {
      const detail = (ev as CustomEvent<{ nodes?: HTMLElement[] }>).detail;
      if (detail?.nodes) {
        for (const node of detail.nodes) {
          buildBacklinks(node);
          attachBoardThreadExpanders(node, ctx.board);
        }
      } else {
        attachBoardThreadExpanders(document, ctx.board);
      }
    });
    return;
  }
  if (!ctx.isThreadPage) return;

  const threadEl = document.querySelector<HTMLElement>('.board > .thread');
  if (!threadEl) return;

  indexThreadPosts(threadEl, ctx.board);

  const baseTitle = document.title;
  const opUid =
    threadEl.querySelector<HTMLElement>('.opContainer .posteruid')?.dataset.uid ??
    '';
  let unreadCount = 0;
  let lastETag = '';
  let timerId: number | null = null;
  let inFlight = false;
  let lastCheckAt = Date.now();
  let pendingRefreshScrollId = 0;
  let pendingRefreshQueued = false;

  const chunkMgr = createThreadChunkManager(threadEl, ctx.board);

  const maybeActivateChunking = (): void => {
    if (
      chunkMgr.isDisabledByUser() ||
      chunkMgr.isActive() ||
      !getPrefs().domOffloading
    ) {
      return;
    }
    if (typeof IntersectionObserver === 'undefined') return;

    const replies = Array.from(
      threadEl.querySelectorAll<HTMLElement>(':scope > .replyContainer')
    );
    if (replies.length < OFFLOAD_THRESHOLD) return;

    const insertAnchor = replies[0].previousElementSibling;
    const chunkEls = chunkMgr.activateFromReplies(replies, {
      keepLastMounted: true,
      showBanner: true,
    });
    const frag = document.createDocumentFragment();
    for (const c of chunkEls) {
      frag.appendChild(c);
    }

    if (insertAnchor) {
      insertAnchor.after(frag);
    } else {
      threadEl.appendChild(frag);
    }

    // Ostatni (najnowszy) chunk zostaje zawsze zamontowany i nie jest wyładowywany.
    for (let i = 0; i < chunkEls.length - 1; i++) {
      chunkMgr.observeChunk(chunkEls[i]);
    }
  };

  threadEl.addEventListener('click', (e) => {
    if (!chunkMgr.isActive()) return;
    const target = e.target instanceof Element ? e.target : null;
    const link = target?.closest<HTMLAnchorElement>('a[href*="#p"]');
    if (!link) return;
    const m = (link.getAttribute('href') ?? '').match(/#p(\d+)$/);
    if (!m) return;
    const targetId = parseInt(m[1], 10);
    chunkMgr.restoreByPostId(targetId);
  });

  document.addEventListener('keydown', (e) => {
    if (
      chunkMgr.isActive() &&
      (e.ctrlKey || e.metaKey) &&
      e.key.toLowerCase() === 'f'
    ) {
      chunkMgr.restoreAllAndDisable(true);
    }
  });

  maybeActivateChunking();

  const updateTabTitle = (): void => {
    document.title = unreadCount > 0 ? `(${unreadCount}) ${baseTitle}` : baseTitle;
  };

  const resetUnreadIfBottomOrFocused = (): void => {
    if (unreadCount === 0) return;
    const nearBottom =
      window.innerHeight + window.scrollY >=
      document.documentElement.scrollHeight - 120;
    if (document.hasFocus() && nearBottom) {
      unreadCount = 0;
      updateTabTitle();
    }
  };

  window.addEventListener('scroll', resetUnreadIfBottomOrFocused, { passive: true });
  window.addEventListener('focus', resetUnreadIfBottomOrFocused);

  const getLastPostId = (): number => {
    const posts = threadEl.querySelectorAll<HTMLElement>('.post[id^="p"]');
    let maxId = ctx.threadId;
    for (const post of posts) {
      const id = parseInt(post.id.slice(1), 10);
      if (id > maxId) maxId = id;
    }
    return maxId;
  };

  const getOldestReplyId = (): number => {
    let minId = Infinity;
    const posts = threadEl.querySelectorAll<HTMLElement>('.post.reply[id^="p"]');
    for (const post of posts) {
      const id = parseInt(post.id.slice(1), 10);
      if (id > 0 && id < minId) minId = id;
    }
    const oldestInIndex = Array.from(indexedPostMap.entries());
    for (const [k] of oldestInIndex) {
      if (!k.startsWith(`${ctx.board}:`)) continue;
      const id = parseInt(k.slice(ctx.board.length + 1), 10) || 0;
      if (id > 0 && id !== ctx.threadId && id < minId) minId = id;
    }
    return Number.isFinite(minId) ? minId : 0;
  };

  // Ogromne wątki renderowane są częściowo: końcówka (domyślnie) albo okno od wskazanego
  // posta (?from=ID). Reszta doczytuje się przy przewijaniu. Odnośnik lub kotwica do
  // niewczytanego posta otwiera okno zaczynające się od tego posta.
  const isPartialView = threadEl.dataset.partial === '1';
  let newerBar = isPartialView
    ? document.querySelector<HTMLElement>('.loadNewerBar')
    : null;
  // Chowanie postów wyłączone: serwer (ciasteczko fullthread) da pełny wątek. Strona
  // wczytana jeszcze przed ustawieniem ciasteczka ładuje się raz ponownie w całości.
  if (isPartialView && !getPrefs().domOffloading && getCookie(FULL_THREAD_COOKIE) === '1') {
    const full = new URL(window.location.href);
    full.searchParams.delete('from');
    window.location.replace(full.toString());
    return;
  }
  if (isPartialView) {
    const threadPath = window.location.pathname;
    const goToWindow = (postId: number): void => {
      const target = new URL(threadPath, window.location.href);
      target.searchParams.set('from', String(postId));
      target.hash = `p${postId}`;
      window.location.assign(target.toString());
    };
    const isNotLoadedPost = (postId: number): boolean => {
      if (postId <= 0 || postId === ctx.threadId) return false;
      if (document.getElementById(`p${postId}`)) return false;
      if (indexedPostMap.has(postCacheKey(ctx.board, postId))) return false;
      const oldest = getOldestReplyId();
      return (oldest > 0 && postId < oldest) || (newerBar !== null && postId > getLastPostId());
    };

    const hashMatch = window.location.hash.match(/^#p(\d+)$/);
    if (hashMatch && isNotLoadedPost(parseInt(hashMatch[1], 10))) {
      goToWindow(parseInt(hashMatch[1], 10));
    }

    threadEl.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href*="#p"]') : null;
      if (!link) return;
      const url = new URL(link.href, window.location.href);
      if (url.pathname !== threadPath) return;
      const m = url.hash.match(/^#p(\d+)$/);
      if (!m) return;
      const postId = parseInt(m[1], 10);
      if (!isNotLoadedPost(postId)) return;
      e.preventDefault();
      goToWindow(postId);
    });
  }

  /**
   * Wywołuje load, gdy target zbliży się do widoku (po uzbrojeniu przez przewijanie
   * użytkownika); po każdej porcji sprawdza ponownie. load zwraca, czy są kolejne porcje.
   */
  // Śledzenie aktywnego dotyku / przewijania: wstawianie treści nad ekranem w trakcie gestu
  // lub bezwładności na mobilnych przeglądarkach (szczególnie Safari) gubi korektę scrolla.
  let activeTouches = 0;
  let lastScrollAt = 0;
  window.addEventListener('touchstart', (e) => { activeTouches = e.touches.length; }, { passive: true });
  window.addEventListener('touchend', (e) => { activeTouches = e.touches.length; lastScrollAt = performance.now(); }, { passive: true });
  window.addEventListener('touchcancel', (e) => { activeTouches = e.touches.length; }, { passive: true });
  // Kierunek ostatniego przewinięcia przez użytkownika (korekty programowe go nie zmieniają).
  let trackedScrollY = window.scrollY;
  let lastScrollWasUp = false;
  window.addEventListener(
    'scroll',
    () => {
      lastScrollAt = performance.now();
      const y = window.scrollY;
      if (y < trackedScrollY) lastScrollWasUp = true;
      else if (y > trackedScrollY) lastScrollWasUp = false;
      trackedScrollY = y;
    },
    { passive: true }
  );
  // OP na ekranie = czytelnik jest na górze wątku, a nie czyta odpowiedzi w górę.
  const isOpOnScreen = (): boolean => {
    const op = threadEl.querySelector<HTMLElement>(':scope > .opContainer, :scope > .postContainer');
    if (!op) return false;
    const r = op.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  };
  const scrollByProgrammatic = (dy: number): void => {
    window.scrollBy(0, dy);
    trackedScrollY = window.scrollY;
  };
  const waitForScrollIdle = async (): Promise<void> => {
    const IDLE_MS = 200;
    for (;;) {
      const quietFor = performance.now() - lastScrollAt;
      if (activeTouches === 0 && quietFor >= IDLE_MS) return;
      await new Promise((r) => setTimeout(r, Math.max(50, IDLE_MS - quietFor)));
    }
  };

  const autoLoadWhenNear = (
    target: HTMLElement,
    direction: 'up' | 'down',
    load: () => Promise<boolean>
  ): void => {
    if (typeof IntersectionObserver === 'undefined') return;
    const margin = 1500;
    let busy = false;
    // Uzbrajamy się dopiero, gdy pasek raz znajdzie się daleko od ekranu — żeby zaraz po
    // wejściu (pasek starszych tuż pod OP) nie przesuwać treści bez akcji użytkownika.
    let armed = false;
    const isNear = (): boolean => {
      if (!target.isConnected || target.offsetParent === null) return false;
      const r = target.getBoundingClientRect();
      return r.bottom > -margin && r.top < window.innerHeight + margin;
    };
    // Starsze posty doczytujemy sami tylko, gdy czytelnik przewija w górę i nie stoi na samej
    // górze strony — np. po [Góra] (skok na OP) nie ładujemy w pętli tysięcy postów pod spodem.
    // Gdy widać OP, nic nie doczytujemy w górę — wstawka pod OP przesuwałaby czytany fragment
    // albo (z korektą) wyrzucała w głąb wątku. Do tego służy przycisk nad odpowiedziami.
    const canAutoLoad = (): boolean =>
      isNear() &&
      (direction === 'down' || (lastScrollWasUp && window.scrollY > 0 && !isOpOnScreen()));
    const run = async (force = false): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        // Doczytuj dopóki pasek jest blisko ekranu i są jeszcze posty.
        let first = force;
        while (first ? isNear() : canAutoLoad()) {
          first = false;
          const barTopBefore = target.getBoundingClientRect().top;
          const more = await load();
          // Wstawka nie była nad ekranem (pasek nie odjechał w górę) — dalsze porcje dopiero
          // po kolejnym ruchu użytkownika, inaczej pętla wczytałaby cały wątek pod widocznym OP.
          const stayedInPlace = Math.abs(target.getBoundingClientRect().top - barTopBefore) < 50;
          if (more && direction === 'up' && stayedInPlace) {
            lastScrollWasUp = false;
            break;
          }
          if (!more) {
            io.disconnect();
            break;
          }
          await new Promise((r) => window.requestAnimationFrame(() => r(null)));
        }
      } finally {
        busy = false;
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        const near = entries.some((en) => en.isIntersecting);
        if (!near) {
          armed = true;
          return;
        }
        if (armed) void run();
      },
      { rootMargin: `${margin}px 0px` }
    );
    io.observe(target);
    if (direction === 'up') {
      // IO nie odpala ponownie, póki pasek nie wyjdzie poza margines — sprawdzamy też przy
      // przewijaniu (np. zmiana kierunku w pobliżu paska).
      let scheduled = false;
      window.addEventListener(
        'scroll',
        () => {
          if (scheduled || !armed || busy) return;
          scheduled = true;
          window.requestAnimationFrame(() => {
            scheduled = false;
            if (canAutoLoad()) void run();
          });
        },
        { passive: true }
      );
    }
    const wantSign = direction === 'up' ? -1 : 1;
    // Dotyk uzbraja tylko doczytywanie w dół (doklejanie na końcu niczego nie przesuwa).
    // Starsze posty wstawiane nad ekranem na telefonie uzbrajamy wyłącznie przez oddalenie
    // paska od ekranu — gest palca bywa niejednoznaczny (drgnięcie na starcie, odbicie).
    const armEvents =
      direction === 'up'
        ? (['wheel', 'keydown'] as const)
        : (['wheel', 'touchmove', 'keydown'] as const);
    const armByUser = (e: Event): void => {
      if (armed) return;
      if (e instanceof WheelEvent && Math.sign(e.deltaY) !== wantSign) return;
      if (e instanceof KeyboardEvent) {
        const keys = direction === 'up' ? ['ArrowUp', 'PageUp', 'Home'] : ['ArrowDown', 'PageDown', 'End', ' '];
        if (!keys.includes(e.key)) return;
      }
      armed = true;
      for (const t of armEvents) {
        window.removeEventListener(t, armByUser);
      }
      if (isNear()) void run();
    };
    for (const t of armEvents) {
      window.addEventListener(t, armByUser, { passive: true });
    }
  };

  // Doczytywanie starszych paczek (?before=<id>&limit=100) gdy istnieje .summary z pominiętymi postami
  const summaryEl = threadEl.querySelector<HTMLElement>('.summary');
  const omittedAttr = summaryEl?.dataset.omitted;
  const hasOmitted =
    summaryEl !== null &&
    (omittedAttr === undefined || (parseInt(omittedAttr, 10) || 0) > 0);

  if (summaryEl && hasOmitted) {
    const loadOlderBtn = el(
      'button',
      { type: 'button', class: 'mutsubaBtn loadOlderBtn' },
      '[Załaduj wcześniejsze 100 postów]'
    );
    const loadOlderStatus = el('span', { class: 'mutedText' }, '');
    const loadOlderBar = el(
      'span',
      { class: 'loadOlderBar' },
      loadOlderBtn,
      loadOlderStatus
    );
    summaryEl.appendChild(loadOlderBar);

    let loadingOlder = false;
    // Dotychczasowy pierwszy post zostaje w miejscu (czytamy dalej od tego samego miejsca).
    // Wyjątek: auto-doczytywanie, gdy w chwili wstawiania widać już OP — wtedy nie przesuwamy.
    const loadOlder = async (keepPosition: boolean): Promise<void> => {
      if (loadingOlder) return;
      const beforeId = getOldestReplyId();
      if (beforeId <= 0) {
        loadOlderBtn.style.display = 'none';
        return;
      }

      loadingOlder = true;
      loadOlderBtn.disabled = true;
      loadOlderStatus.textContent = 'Ładowanie...';

      try {
        const url = `/${encodeURIComponent(ctx.board)}/res/${ctx.threadId}.json?before=${beforeId}&limit=${OLDER_LOAD_LIMIT}`;
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) {
          loadOlderStatus.textContent = `Błąd (${res.status})`;
          return;
        }

        const data = (await res.json()) as ThreadJSON;
        const posts = data.posts ?? [];
        const addedNodes: HTMLElement[] = [];
        const frag = document.createDocumentFragment();

        for (const p of posts) {
          const postBoard = p.board || ctx.board;
          if (
            p.no <= 0 ||
            p.no === ctx.threadId ||
            document.getElementById(`pc${p.no}`) ||
            indexedPostMap.has(postCacheKey(postBoard, p.no))
          ) {
            continue;
          }
          previewPostCache.set(postCacheKey(postBoard, p.no), p);
          const postNode = renderPostElement(p, ctx.threadId, opUid);
          indexPostContainer(postNode, postBoard);
          frag.appendChild(postNode);
          addedNodes.push(postNode);
        }

        if (addedNodes.length > 0) {
          await waitForScrollIdle();
          const firstReplyOrChunk = threadEl.querySelector<HTMLElement>(
            ':scope > .post-chunk, :scope > .replyContainer'
          );
          // Kompensujemy przesunięcie sami, względem pierwszego dotychczasowego posta.
          // Natywne scroll anchoring (Chrome/Firefox, Android) wyłączamy na czas wstawiania,
          // bo razem z ręcznym scrollBy dawało podwójną korektę i skok daleko w dół.
          const rootStyle = document.documentElement.style;
          const prevAnchor = rootStyle.overflowAnchor;
          rootStyle.overflowAnchor = 'none';
          const anchorTopBefore = firstReplyOrChunk
            ? firstReplyOrChunk.getBoundingClientRect().top
            : 0;
          const oldScrollHeight = document.documentElement.scrollHeight;

          if (chunkMgr.isActive()) {
            const olderChunk = el('section', {
              class: 'post-chunk',
              'data-chunk': `older-${chunkMgr.nextChunkIndex()}`,
            });
            olderChunk.appendChild(frag);
            chunkMgr.registerChunkPosts(olderChunk, addedNodes);
            if (firstReplyOrChunk) {
              threadEl.insertBefore(olderChunk, firstReplyOrChunk);
            } else {
              threadEl.appendChild(olderChunk);
            }
            chunkMgr.observeChunk(olderChunk);
          } else if (firstReplyOrChunk) {
            threadEl.insertBefore(frag, firstReplyOrChunk);
          } else {
            threadEl.appendChild(frag);
          }

          buildBacklinks(threadEl);
          window.dispatchEvent(
            new CustomEvent(EVENTS.POSTS_ADDED, { detail: { nodes: addedNodes } })
          );

          // Auto-doczytywanie: jeśli czytelnik zdążył dojechać do OP, zostawiamy go przy OP.
          const delta = !firstReplyOrChunk || (!keepPosition && isOpOnScreen())
            ? 0
            : firstReplyOrChunk.isConnected
              ? firstReplyOrChunk.getBoundingClientRect().top - anchorTopBefore
              : document.documentElement.scrollHeight - oldScrollHeight;
          if (delta !== 0) {
            scrollByProgrammatic(delta);
          }
          window.requestAnimationFrame(() => {
            rootStyle.overflowAnchor = prevAnchor;
          });
        }

        if (posts.length < OLDER_LOAD_LIMIT) {
          loadOlderBtn.style.display = 'none';
          loadOlderStatus.textContent =
            addedNodes.length > 0
              ? 'Załadowano wszystkie starsze posty.'
              : 'Brak starszych postów.';
        } else {
          loadOlderStatus.textContent = `Załadowano ${addedNodes.length} ${pluralPL(
            addedNodes.length,
            'starszy post',
            'starsze posty',
            'starszych postów'
          )}`;
        }

        if (!chunkMgr.isActive()) {
          maybeActivateChunking();
        }
      } catch {
        loadOlderStatus.textContent = 'Błąd połączenia';
      } finally {
        loadingOlder = false;
        loadOlderBtn.disabled = false;
      }
    };
    loadOlderBtn.addEventListener('click', () => {
      void loadOlder(true);
    });

    // W widoku częściowym starsze posty doczytują się same przy przewijaniu w górę.
    if (isPartialView) {
      autoLoadWhenNear(loadOlderBar, 'up', async () => {
        await loadOlder(false);
        const failed = /Błąd/.test(loadOlderStatus.textContent ?? '');
        return !failed && loadOlderBtn.style.display !== 'none';
      });
    }
  }

  const refreshBtn = el('button', { type: 'button', class: 'mutsubaBtn' }, 'Odśwież');
  const autoCheckbox = el('input', {
    type: 'checkbox',
    checked: getPrefs().autoUpdate ? true : undefined,
  });
  const statusSpan = el('span', { class: 'mutedText' }, '');
  const controls = el(
    'div',
    { class: 'threadControls' },
    refreshBtn,
    el('label', undefined, autoCheckbox, ' Auto-odświeżanie'),
    statusSpan
  );

  threadEl.insertAdjacentElement('afterend', controls);

  const appendReplyNode = (postNode: HTMLElement): void => {
    indexPostContainer(postNode, ctx.board);
    if (!chunkMgr.isActive()) {
      threadEl.appendChild(postNode);
      return;
    }

    let lastChunk = chunkMgr.getLastChunkEl();
    if (
      !lastChunk ||
      lastChunk.querySelectorAll(':scope > .replyContainer').length >= CHUNK_SIZE
    ) {
      if (lastChunk) {
        chunkMgr.observeChunk(lastChunk);
      }
      lastChunk = el('section', {
        class: 'post-chunk',
        'data-chunk': String(chunkMgr.nextChunkIndex()),
      });
      threadEl.appendChild(lastChunk);
    }
    lastChunk.appendChild(postNode);
    chunkMgr.registerChunkPosts(lastChunk, [postNode]);
  };

  // Widok okna (?from=ID): nowsze odpowiedzi doczytują się porcjami przy przewijaniu w dół.
  const NEWER_LOAD_LIMIT = 100;
  let loadingNewer = false;
  const loadNewer = async (): Promise<boolean> => {
    if (!newerBar || loadingNewer) return newerBar !== null;
    loadingNewer = true;
    const bar = newerBar;
    try {
      const afterId = getLastPostId();
      const res = await fetch(
        `/${encodeURIComponent(ctx.board)}/res/${ctx.threadId}.json?after=${afterId}&limit=${NEWER_LOAD_LIMIT}`,
        { credentials: 'same-origin' }
      );
      if (!res.ok) {
        statusSpan.textContent = `Błąd doczytywania (${res.status})`;
        return false;
      }
      const data = (await res.json()) as ThreadJSON;
      const posts = data.posts ?? [];
      const addedNodes: HTMLElement[] = [];
      for (const p of posts) {
        if (p.no <= afterId || document.getElementById(`pc${p.no}`)) continue;
        previewPostCache.set(postCacheKey(p.board || ctx.board, p.no), p);
        const postNode = renderPostElement(p, ctx.threadId, opUid);
        appendReplyNode(postNode);
        addedNodes.push(postNode);
      }
      if (addedNodes.length > 0) {
        buildBacklinks(threadEl);
        window.dispatchEvent(
          new CustomEvent(EVENTS.POSTS_ADDED, { detail: { nodes: addedNodes } })
        );
        if (!chunkMgr.isActive()) {
          maybeActivateChunking();
        }
      }
      const remaining = Math.max(0, (parseInt(bar.dataset.newer ?? '0', 10) || 0) - addedNodes.length);
      if (posts.length < NEWER_LOAD_LIMIT || remaining === 0) {
        bar.remove();
        newerBar = null;
        statusSpan.textContent = 'Wczytano wątek do końca';
        return false;
      }
      bar.dataset.newer = String(remaining);
      bar.firstChild!.textContent = `Pozostało ${remaining} ${pluralPL(
        remaining,
        'nowsza odpowiedź',
        'nowsze odpowiedzi',
        'nowszych odpowiedzi'
      )} — doczytają się przy przewijaniu. `;
      return true;
    } catch {
      statusSpan.textContent = 'Błąd połączenia';
      return false;
    } finally {
      loadingNewer = false;
    }
  };
  if (newerBar) {
    autoLoadWhenNear(newerBar, 'down', loadNewer);
  }

  const resolveFallbackPostId = (targetId: number): number => {
    if (document.getElementById(`p${targetId}`)) return targetId;
    let bestId = 0;
    for (const [k] of indexedPostMap.entries()) {
      if (!k.startsWith(`${ctx.board}:`)) continue;
      const id = parseInt(k.slice(ctx.board.length + 1), 10) || 0;
      if (id >= targetId && (bestId === 0 || id < bestId)) {
        bestId = id;
      }
    }
    return bestId;
  };

  const focusAndHighlightPost = (
    postId: number,
    block: ScrollLogicalPosition = 'center'
  ): void => {
    if (postId <= 0) return;
    const resolvedId = resolveFallbackPostId(postId);
    if (resolvedId <= 0) return;
    chunkMgr.restoreByPostId(resolvedId);
    const postBox = document.getElementById(`p${resolvedId}`);
    if (!postBox) return;
    for (const prev of document.querySelectorAll('.post.highlight')) {
      prev.classList.remove('highlight');
    }
    postBox.classList.add('highlight');

    // Natychmiastowe przewinięcie + korekta po wyrenderowaniu/przeliczeniu content-visibility i chunków,
    // żeby smooth scroll w wielotysięcznych wątkach nie zatrzymał się po zmianie wysokości kontenerów.
    const alignToPost = (): void => {
      const elBox = document.getElementById(`p${resolvedId}`);
      if (!elBox) return;
      elBox.scrollIntoView({ behavior: 'auto', block });
    };
    alignToPost();
    window.requestAnimationFrame(() => {
      alignToPost();
      window.setTimeout(alignToPost, 90);
    });
  };

  const scrollToHashPost = (): void => {
    const m = window.location.hash.match(/^#p(\d+)$/);
    if (!m) return;
    const targetId = parseInt(m[1], 10);
    if (targetId > 0) {
      focusAndHighlightPost(targetId, 'start');
    }
  };
  scrollToHashPost();
  window.addEventListener('hashchange', scrollToHashPost);

  // Chwilowe błędy (restart serwera przy wdrożeniu trwa 1–4 s): przy auto-odświeżaniu
  // komunikat dopiero po kilku nieudanych próbach z rzędu, ręczne „Odśwież” pokazuje od razu.
  let transientFailures = 0;
  const TRANSIENT_STATUSES = new Set([502, 503, 504]);
  const TRANSIENT_SILENT_TRIES = 3;
  const noteTransientFailure = (manual: boolean, text: string): void => {
    transientFailures++;
    if (manual) {
      statusSpan.textContent = text;
    } else if (transientFailures >= TRANSIENT_SILENT_TRIES) {
      statusSpan.textContent = 'Serwer chwilowo niedostępny — ponawiam…';
    }
  };

  const fetchUpdates = async (manual = false, scrollToPostId = 0): Promise<void> => {
    if (newerBar) {
      // Widok okna nie sięga jeszcze końca wątku — "since" ściągnąłby tysiące postów.
      if (scrollToPostId > 0) {
        // Po własnym poście przejdź do najnowszej części wątku.
        const target = new URL(window.location.pathname, window.location.href);
        target.hash = `p${scrollToPostId}`;
        window.location.assign(target.toString());
      } else if (manual) {
        void loadNewer();
      }
      return;
    }
    if (inFlight) {
      if (manual || scrollToPostId > 0) {
        pendingRefreshQueued = true;
        if (scrollToPostId > 0) pendingRefreshScrollId = scrollToPostId;
      }
      return;
    }
    inFlight = true;
    lastCheckAt = Date.now();
    const sinceId = getLastPostId();
    let succeeded = false;
    if (manual) statusSpan.textContent = 'Sprawdzanie...';

    try {
      const headers: Record<string, string> = manual ? {} : bgHeaders();
      if (lastETag) headers['If-None-Match'] = lastETag;

      const url = `/${encodeURIComponent(ctx.board)}/res/${ctx.threadId}.json?since=${sinceId}`;
      const res = await fetch(url, { headers, credentials: 'same-origin' });

      if (res.status === 304) {
        succeeded = true;
        if (manual) statusSpan.textContent = 'Brak nowych postów';
        if (scrollToPostId > 0) focusAndHighlightPost(scrollToPostId);
        return;
      }
      if (res.status === 404) {
        autoCheckbox.checked = false;
        if (timerId !== null) {
          window.clearInterval(timerId);
          timerId = null;
        }
        statusSpan.textContent = 'Wątek usunięty (404)';
        return;
      }
      if (!res.ok) {
        // 502/503/504: serwer chwilowo niedostępny (np. kilkusekundowy restart przy
        // wdrożeniu) — przy auto-odświeżaniu ponawiamy po cichu przy następnym sprawdzeniu.
        if (TRANSIENT_STATUSES.has(res.status)) {
          noteTransientFailure(manual, `Błąd (${res.status})`);
        } else {
          statusSpan.textContent = `Błąd (${res.status})`;
        }
        return;
      }
      succeeded = true;

      const nextETag = res.headers.get('ETag');
      if (nextETag) lastETag = nextETag;

      const data = (await res.json()) as ThreadJSON;
      let markedDeleted = 0;
      for (const delId of data.deleted_ids ?? []) {
        const domContainer =
          document.getElementById(`pc${delId}`) ??
          indexedPostMap
            .get(postCacheKey(ctx.board, delId))
            ?.postEl.closest<HTMLElement>('.postContainer') ??
          null;
        if (!domContainer || domContainer.classList.contains('deletedPostLive')) {
          continue;
        }
        domContainer.classList.add('deletedPostLive');
        const postInfo = domContainer.querySelector<HTMLElement>('.postInfo');
        if (postInfo && !postInfo.querySelector('.deletedPostBadge')) {
          postInfo.appendChild(
            el('span', { class: 'deletedPostBadge' }, '[Usunięty]')
          );
        }
        markedDeleted++;
      }

      const addedNodes: HTMLElement[] = [];

      for (const p of data.posts ?? []) {
        if (p.no <= sinceId || document.getElementById(`pc${p.no}`)) continue;
        const postNode = renderPostElement(p, ctx.threadId, opUid);
        const postBox = postNode.querySelector<HTMLElement>('.post');
        if (postBox) {
          postBox.classList.add('newPostFlash');
          observeNewPostFlash(postBox);
        }
        appendReplyNode(postNode);
        addedNodes.push(postNode);
        if (p.id) bumpUidCount(p.id);
      }

      if (addedNodes.length > 0) {
        buildBacklinks(threadEl);
        // live: posty, które pojawiły się w wątku na żywo (auto-odświeżanie / Odśwież).
        window.dispatchEvent(
          new CustomEvent(EVENTS.POSTS_ADDED, { detail: { nodes: addedNodes, live: true } })
        );
        if (!chunkMgr.isActive()) {
          maybeActivateChunking();
        }
        if (scrollToPostId > 0) {
          focusAndHighlightPost(scrollToPostId);
        } else {
          const nearBottom =
            window.innerHeight + window.scrollY >=
            document.documentElement.scrollHeight - 120;
          if (!document.hasFocus() || !nearBottom) {
            unreadCount += addedNodes.length;
            updateTabTitle();
          }
        }
        statusSpan.textContent =
          markedDeleted > 0
            ? `Dodano ${addedNodes.length} nowych, ${markedDeleted} usuniętych`
            : `Dodano ${addedNodes.length} nowych`;
      } else {
        if (scrollToPostId > 0) {
          focusAndHighlightPost(scrollToPostId);
        }
        if (markedDeleted > 0) {
          statusSpan.textContent = `Oznaczono ${markedDeleted} ${pluralPL(
            markedDeleted,
            'usunięty post',
            'usunięte posty',
            'usuniętych postów'
          )}`;
        } else {
          statusSpan.textContent = 'Brak nowych postów';
        }
      }
    } catch {
      noteTransientFailure(manual, 'Błąd połączenia');
    } finally {
      inFlight = false;
      if (succeeded) {
        // Po udanym sprawdzeniu nie zostawiamy starego komunikatu o błędzie.
        if (transientFailures > 0 && /^(Błąd|Serwer chwilowo)/.test(statusSpan.textContent ?? '')) {
          statusSpan.textContent = '';
        }
        transientFailures = 0;
      }
      if (pendingRefreshQueued) {
        const nextScrollId = pendingRefreshScrollId;
        pendingRefreshQueued = false;
        pendingRefreshScrollId = 0;
        lastETag = '';
        void fetchUpdates(true, nextScrollId);
      }
    }
  };

  const resetTimer = (): void => {
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    if (!autoCheckbox.checked) return;
    const intervalMs = Math.max(5, getPrefs().updateIntervalSec) * 1000;
    // Odświeżamy także w kartach w tle — licznik nowych postów w tytule karty ma
    // informować, że coś się pojawiło. Przeglądarka i tak spowalnia timery w tle.
    timerId = window.setInterval(() => {
      void fetchUpdates(false);
    }, intervalMs);
  };

  // Po powrocie do karty (np. zamrożonej przez przeglądarkę) sprawdź od razu.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !autoCheckbox.checked) return;
    const intervalMs = Math.max(5, getPrefs().updateIntervalSec) * 1000;
    if (Date.now() - lastCheckAt >= intervalMs) {
      void fetchUpdates(false);
      resetTimer();
    }
  });

  refreshBtn.addEventListener('click', () => {
    void fetchUpdates(true);
  });

  autoCheckbox.addEventListener('change', resetTimer);

  window.addEventListener(EVENTS.THREAD_REFRESH, (ev) => {
    const detail = (ev as CustomEvent<{ scrollToPostId?: number }>).detail;
    lastETag = '';
    void fetchUpdates(true, detail?.scrollToPostId ?? 0);
  });

  window.addEventListener(EVENTS.PREFS_CHANGED, () => {
    const prefs = getPrefs();
    autoCheckbox.checked = prefs.autoUpdate;
    resetTimer();
    if (!prefs.domOffloading && chunkMgr.isActive()) {
      chunkMgr.restoreAllAndDisable(false);
    } else if (
      prefs.domOffloading &&
      !chunkMgr.isActive() &&
      !chunkMgr.isDisabledByUser()
    ) {
      maybeActivateChunking();
    }
  });

  resetTimer();
};
