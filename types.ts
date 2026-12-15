/**
 * Wspólne typy danych JSON API oraz zdarzeń frontendu Mutsuba.
 */

export interface AttachmentJSON {
  id: number;
  board: string;
  post_id: number;
  position: number;
  kind: string;
  storage_key: string;
  thumb_key: string;
  orig_filename: string;
  embed_url?: string;
  embed_title?: string;
  embed_author?: string;
  embed_duration?: string;
  md5_hash?: string;
  filesize_bytes: number;
  width: number;
  height: number;
  duration_ms?: number;
  thumb_width: number;
  thumb_height: number;
  mimetype: string;
  is_spoiler: boolean;
  is_deleted: boolean;
}

export interface PostJSON {
  board: string;
  no: number;
  resto?: number;
  created_at: string;
  last_bumped_at: string;
  name: string;
  trip?: string;
  strip?: string;
  id?: string;
  email?: string;
  sub?: string;
  com: string;
  com_html?: string;
  special_prefix?: string;
  mod_note?: string;
  sticky?: boolean;
  antibump?: boolean;
  closed?: boolean;
  capcode?: string;
  capcode_icon?: string;
  op?: boolean;
  files?: AttachmentJSON[];
  poll?: { question?: string; options: string[]; ends_at: string };
}

export interface ThreadJSON {
  posts: PostJSON[];
  deleted_ids?: number[];
}

export type NotifyMapJSON = Record<string, number>;

export interface PostSubmitResponseJSON {
  statusCode: number;
  message?: string;
  board?: string;
  resto?: number;
  postid?: number;
  returnHref?: string;
}

export interface PageContext {
  board: string;
  threadId: number;
  isThreadPage: boolean;
  isBoardPage: boolean;
  isCatalogPage: boolean;
}

export const EVENTS = {
  THREAD_REFRESH: 'mutsuba:thread-refresh',
  POSTS_ADDED: 'mutsuba:posts-added',
  /** Porcja (chunk) długiego wątku wróciła do DOM po wyładowaniu — detail: { nodes } */
  CHUNK_RESTORED: 'mutsuba:chunk-restored',
  PREFS_CHANGED: 'mutsuba:prefs-changed',
  WATCHER_UPDATED: 'mutsuba:watcher-updated',
  /** Własny post przyjęty przez serwer — detail: { board, threadId, postId, subject } */
  OWN_POST_SENT: 'mutsuba:own-post-sent',
} as const;
