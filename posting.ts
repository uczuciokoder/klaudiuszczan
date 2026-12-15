/**
 * Obsługa formularza postowania: zwijanie #postform, przywracanie hasła/nicku,
 * pasek BBCode, Ctrl+Enter, upload XHR z postępem oraz okno Quick Reply.
 */
import { el, getPageContext } from '../core/dom';
import { getCookie, getPrefs, recordOwnPost, setCookie, setPrefs } from '../core/storage';
import { EVENTS, type PostSubmitResponseJSON } from '../core/types';

const BBCODE_BUTTONS: ReadonlyArray<{ label: string; open: string; close: string; title: string }> = [
  { label: 'B', open: '[b]', close: '[/b]', title: 'Pogrubienie' },
  { label: 'I', open: '[i]', close: '[/i]', title: 'Kursywa' },
  { label: 'U', open: '[u]', close: '[/u]', title: 'Podkreślenie' },
  { label: 'S', open: '[s]', close: '[/s]', title: 'Przekreślenie' },
  { label: 'Spoiler', open: '[spoiler]', close: '[/spoiler]', title: 'Spoiler' },
  { label: 'Code', open: '[code]', close: '[/code]', title: 'Kod' },
];

// Skróty BBCode. Na Macu Option (Alt) wpisuje polskie litery (Option+S = ś, Option+A = ą),
// więc tam skrótem jest Control, który nie wpisuje żadnych znaków. Na Windows/Linux jest to
// lewy Alt; AltGr (Ctrl+Alt na Windows, AltGraph na Linuksie) zostaje dla polskich liter.
const BBCODE_SHORTCUT_KEYS: Readonly<Record<string, string>> = {
  KeyB: 'b',
  KeyI: 'i',
  KeyU: 'u',
  KeyS: 's',
};

const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(
  (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    navigator.userAgent
);

const bbShortcutLabel = (code: string): string =>
  `${IS_MAC ? '⌃' : 'Alt+'}${code.replace('Key', '')}`;

/** Zwraca tag BBCode dla skrótu klawiszowego albo null, gdy to nie nasz skrót. */
const bbcodeTagForShortcut = (e: KeyboardEvent): string | null => {
  const tag = BBCODE_SHORTCUT_KEYS[e.code];
  if (!tag || e.shiftKey || e.metaKey || e.repeat) return null;
  if (e.getModifierState && e.getModifierState('AltGraph')) return null;
  if (IS_MAC) {
    return e.ctrlKey && !e.altKey ? tag : null;
  }
  return e.altKey && !e.ctrlKey ? tag : null;
};

const insertTextAtCursor = (
  textarea: HTMLTextAreaElement,
  prefix: string,
  suffix = ''
): void => {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const selected = textarea.value.slice(start, end);
  const replacement = `${prefix}${selected}${suffix}`;
  textarea.setRangeText(replacement, start, end, 'end');
  if (suffix && selected.length === 0) {
    const caret = start + prefix.length;
    textarea.setSelectionRange(caret, caret);
  }
  textarea.focus();
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
};

const parseMaxChars = (): number => {
  const formAttr = document
    .getElementById('postform')
    ?.getAttribute('data-max-chars');
  if (formAttr) {
    const parsed = parseInt(formAttr, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const rulesText = document.querySelector('#postform .rules')?.textContent ?? '';
  const m = rulesText.match(/Maksymalna długość komentarza:\s*(\d+)/i);
  return m ? parseInt(m[1], 10) || 0 : 0;
};

const attachBBCodeBar = (textarea: HTMLTextAreaElement, maxChars: number): void => {
  if (textarea.dataset.bbBound === '1') return;
  textarea.dataset.bbBound = '1';

  const prev = textarea.previousElementSibling;
  const existingBar = prev?.classList.contains('bbcodeBar')
    ? (prev as HTMLElement)
    : null;

  let counter: HTMLSpanElement;
  if (existingBar) {
    const specByTag = new Map(
      BBCODE_BUTTONS.map((s) => [s.open.slice(1, -1).toLowerCase(), s])
    );
    const btns = existingBar.querySelectorAll<HTMLButtonElement>('button[data-bb]');
    for (const btn of btns) {
      const spec = specByTag.get((btn.dataset.bb ?? '').toLowerCase());
      if (!spec) continue;
      btn.addEventListener('click', () => {
        insertTextAtCursor(textarea, spec.open, spec.close);
      });
    }
    let foundCounter = existingBar.querySelector<HTMLSpanElement>('.charCounter');
    if (!foundCounter) {
      foundCounter = el('span', { class: 'charCounter' });
      existingBar.appendChild(foundCounter);
    }
    counter = foundCounter;
  } else {
    const bar = el('div', { class: 'bbcodeBar' });
    for (const spec of BBCODE_BUTTONS) {
      const btn = el(
        'button',
        { type: 'button', class: 'bbcodeBtn', title: spec.title },
        spec.label
      );
      btn.addEventListener('click', () => {
        insertTextAtCursor(textarea, spec.open, spec.close);
      });
      bar.appendChild(btn);
    }
    counter = el('span', { class: 'charCounter' });
    bar.appendChild(counter);
    textarea.parentElement?.insertBefore(bar, textarea);
  }

  const updateCounter = (): void => {
    const len = textarea.value.length;
    counter.textContent = maxChars > 0 ? `${len}/${maxChars}` : `${len} zn.`;
    counter.classList.toggle('overLimit', maxChars > 0 && len > maxChars);
  };
  textarea.addEventListener('input', updateCounter);
  updateCounter();

  // Podpowiedź skrótu w tytułach przycisków B / I / U / S.
  const barEl = textarea.previousElementSibling?.classList.contains('bbcodeBar')
    ? textarea.previousElementSibling
    : null;
  if (barEl) {
    for (const [code, tag] of Object.entries(BBCODE_SHORTCUT_KEYS)) {
      const spec = BBCODE_BUTTONS.find((b) => b.open === `[${tag}]`);
      const btn =
        barEl.querySelector<HTMLButtonElement>(`button[data-bb="${tag}"]`) ??
        Array.from(barEl.querySelectorAll<HTMLButtonElement>('button.bbcodeBtn')).find(
          (b) => b.textContent === spec?.label
        );
      if (btn && spec) btn.title = `${spec.title} (${bbShortcutLabel(code)})`;
    }
  }

  textarea.addEventListener('keydown', (e) => {
    const bbTag = bbcodeTagForShortcut(e);
    if (bbTag) {
      e.preventDefault();
      insertTextAtCursor(textarea, `[${bbTag}]`, `[/${bbTag}]`);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      const form = textarea.closest('form');
      if (form) {
        if (typeof form.requestSubmit === 'function') {
          form.requestSubmit();
        } else {
          form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        }
      }
    }
  });
};

const restoreSavedCredentials = (): void => {
  if (!getPrefs().rememberPwd) return;

  const savedPwd = getCookie('password');
  const savedName = getCookie('mitsuba_name');

  const postPwd = document.getElementById('postDelKey') as HTMLInputElement | null;
  const delPwd = document.getElementById('delFormKey') as HTMLInputElement | null;
  const nameInput = document.querySelector<HTMLInputElement>('#postform input[name="name"]');

  if (savedPwd) {
    if (postPwd && !postPwd.value) postPwd.value = savedPwd;
    if (delPwd && !delPwd.value) delPwd.value = savedPwd;
  }
  if (savedName && nameInput && !nameInput.value) {
    nameInput.value = savedName;
  }

  if (postPwd && delPwd) {
    postPwd.addEventListener('input', () => {
      delPwd.value = postPwd.value;
    });
    delPwd.addEventListener('input', () => {
      postPwd.value = delPwd.value;
    });
  }
};

const persistCredentialsFromForm = (form: HTMLFormElement): void => {
  if (!getPrefs().rememberPwd) return;
  const pwdEl = form.querySelector<HTMLInputElement>('input[name="delkey"]');
  const nameEl = form.querySelector<HTMLInputElement>('input[name="name"]');
  if (pwdEl && pwdEl.value) {
    setCookie('password', pwdEl.value);
    const delPwd = document.getElementById('delFormKey') as HTMLInputElement | null;
    if (delPwd) delPwd.value = pwdEl.value;
  }
  if (nameEl) {
    setCookie('mitsuba_name', nameEl.value);
  }
};

const LAST_POST_KEY = 'lastPostTime';
const LAST_THREAD_KEY = 'lastThreadTime';

const recordPostTimestamp = (form: HTMLFormElement): void => {
  try {
    const now = String(Date.now());
    window.localStorage.setItem(LAST_POST_KEY, now);
    const restoVal =
      form.querySelector<HTMLInputElement>('input[name="resto"]')?.value.trim() ?? '';
    if (!restoVal || restoVal === '0') {
      window.localStorage.setItem(LAST_THREAD_KEY, now);
    }
  } catch {
    // Ignorujemy błąd storage.
  }
};

const readStoredTimestamp = (key: string): number => {
  try {
    const raw = window.localStorage.getItem(key);
    const num = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
};

const isStaffLoggedIn = (): boolean =>
  document.body.classList.contains('has-mod-sidebar') ||
  document.getElementById('live-mod-sidebar') !== null;

const updateFormCooldownButtons = (mainForm: HTMLFormElement): void => {
  const ctx = getPageContext();
  const isOverboard =
    ctx.board === '*' || window.location.pathname.startsWith('/*/');
  const cooldownPost =
    parseInt(mainForm.dataset.cooldownPost ?? '0', 10) || 0;
  const cooldownThread =
    parseInt(mainForm.dataset.cooldownThread ?? '0', 10) || 0;

  const forms: HTMLFormElement[] = [mainForm];
  if (qrForm) forms.push(qrForm);

  const active =
    getPrefs().antifloodIndicator &&
    !isOverboard &&
    !isStaffLoggedIn() &&
    (cooldownPost > 0 || cooldownThread > 0);

  const now = Date.now();
  const lastPost = readStoredTimestamp(LAST_POST_KEY);
  const lastThread = readStoredTimestamp(LAST_THREAD_KEY);

  for (const form of forms) {
    const restoVal =
      form.querySelector<HTMLInputElement>('input[name="resto"]')?.value.trim() ?? '';
    const isReply = restoVal !== '' && restoVal !== '0';

    let remSec = 0;
    if (active) {
      const remPost =
        cooldownPost > 0 && lastPost > 0
          ? cooldownPost - Math.floor((now - lastPost) / 1000)
          : 0;
      const remThread =
        !isReply && cooldownThread > 0 && lastThread > 0
          ? cooldownThread - Math.floor((now - lastThread) / 1000)
          : 0;
      remSec = Math.max(0, remPost, remThread);
    }

    const btns = form.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      'button[type="submit"], input[type="submit"]'
    );
    for (const btn of btns) {
      const isInput = btn instanceof HTMLInputElement;
      if (!btn.dataset.origLabel) {
        btn.dataset.origLabel = isInput
          ? btn.value
          : btn.textContent?.trim() || 'Wyślij';
      }
      const orig = btn.dataset.origLabel;
      const nextLabel = remSec > 0 ? `${orig} (${remSec}s)` : orig;
      if (isInput) {
        if (btn.value !== nextLabel) btn.value = nextLabel;
      } else if (btn.textContent !== nextLabel) {
        btn.textContent = nextLabel;
      }
    }
  }
};

const showFormError = (
  errorBox: HTMLElement,
  statusCode: number,
  httpStatus: number,
  message: string
): void => {
  errorBox.replaceChildren();
  errorBox.style.display = 'block';

  const code = statusCode || httpStatus;
  let prefix = `Błąd (${code}): `;
  if (code === 403) prefix = 'Brak dostępu / Odrzucono (403): ';
  else if (code === 498) prefix = 'Ostrzeżenie (498): ';
  else if (code === 499) prefix = 'Twoje IP jest zbanowane (499): ';
  else if (code === 666) prefix = 'Wykryto VPN / Proxy (666): ';
  else if (code === 301) prefix = 'Nieprawidłowa CAPTCHA (301): ';

  errorBox.appendChild(el('strong', undefined, prefix));
  errorBox.appendChild(document.createTextNode(message));

  if (code === 499) {
    errorBox.appendChild(document.createTextNode(' '));
    errorBox.appendChild(
      el('a', { href: '/banned' }, 'Zobacz szczegóły bana / Odwołanie')
    );
  } else if (code === 301) {
    const captchaInput = errorBox
      .closest('form')
      ?.querySelector<HTMLInputElement>('input[name="captcha"]');
    if (captchaInput) {
      captchaInput.value = '';
      captchaInput.focus();
    }
  }
};

const ensureFormFeedbackUI = (
  form: HTMLFormElement
): { progressWrap: HTMLElement; progressBar: HTMLProgressElement; progressText: HTMLElement; errorBox: HTMLElement } => {
  let errorBox = form.querySelector<HTMLElement>('.formError');
  if (!errorBox) {
    errorBox = el('div', { class: 'formError', style: 'display:none;', role: 'alert' });
    form.prepend(errorBox);
  }

  let progressWrap = form.querySelector<HTMLElement>('.uploadProgress');
  let progressBar: HTMLProgressElement;
  let progressText: HTMLElement;
  if (!progressWrap) {
    progressBar = el('progress', { value: 0, max: 100 });
    progressText = el('span', undefined, '0%');
    progressWrap = el('div', { class: 'uploadProgress' }, progressBar, progressText);
    form.appendChild(progressWrap);
  } else {
    progressBar = progressWrap.querySelector('progress') as HTMLProgressElement;
    progressText = progressWrap.querySelector('span') as HTMLElement;
  }

  return { progressWrap, progressBar, progressText, errorBox };
};

/**
 * Status wysyłania posta. W formularzu z przyciskiem „Wybierz plik” postęp jest rysowany na
 * tym przycisku (wypełnienie od lewej + „Wysyłanie… 42%”); w formularzach bez pola pliku
 * (np. textboard) zostaje mała pigułka z paskiem pod formularzem.
 */
interface SendStatus {
  show: (text: string, pct?: number) => void;
  hide: () => void;
}

const sendStatusFor = (
  form: HTMLFormElement,
  progressWrap: HTMLElement,
  progressBar: HTMLProgressElement,
  progressText: HTMLElement
): SendStatus => {
  const btn = form.querySelector<HTMLButtonElement>('.filePickBtn');
  const label = btn?.querySelector<HTMLElement>('.filePickLabel');
  if (!btn || !label) {
    return {
      show: (text, pct) => {
        if (pct !== undefined) progressBar.value = pct;
        progressText.textContent = text;
        progressWrap.classList.add('active');
      },
      hide: () => progressWrap.classList.remove('active'),
    };
  }
  return {
    show: (text, pct) => {
      if (!btn.classList.contains('isUploading')) {
        btn.dataset.prevLabel = label.textContent ?? '';
        btn.classList.add('isUploading');
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
      }
      btn.style.setProperty('--upload-pct', `${pct ?? 0}%`);
      label.textContent = text;
    },
    hide: () => {
      if (!btn.classList.contains('isUploading')) return;
      btn.classList.remove('isUploading');
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.style.removeProperty('--upload-pct');
      label.textContent = btn.dataset.prevLabel ?? 'Wybierz plik';
      delete btn.dataset.prevLabel;
    },
  };
};

const formatServerBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(bytes))} B`;
  }
  const units = ['K', 'M', 'G'];
  let val = bytes;
  let idx = -1;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(2)}${units[idx]}`;
};

interface FileLimitConfig {
  maxBytes: number;
  allExtensions: boolean;
  allowedExts: string[];
  ignoreSizeLimit: boolean;
}

const getBoardFileLimitConfig = (form: HTMLFormElement): FileLimitConfig => {
  const source =
    (document.getElementById('postform') as HTMLFormElement | null) ?? form;
  const maxRaw = parseInt(source.dataset.maxFilesize ?? '0', 10);
  const maxBytes = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : 0;
  const allExtensions = source.dataset.allExtensions === '1';
  const allowedRaw = (source.dataset.allowedExtensions ?? '').trim();
  const allowedExts = allowedRaw
    ? allowedRaw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];
  const ignoreSizeLimit = source.dataset.ignoreSizelimit === '1';
  return { maxBytes, allExtensions, allowedExts, ignoreSizeLimit };
};

const isAllowedFileExtension = (ext: string, allowedExts: string[]): boolean => {
  if (!ext) return false;
  if (allowedExts.includes(ext)) return true;
  if (ext === 'jpeg' && allowedExts.includes('jpg')) return true;
  if (ext === 'jpg' && allowedExts.includes('jpeg')) return true;
  return false;
};

/** Element, obok którego (w jego rodzicu) siedzi pole pliku — natywne lub opakowane w .filePicker. */
const fileInputAnchor = (fileInput: HTMLInputElement): HTMLElement =>
  fileInput.closest<HTMLElement>('.filePicker') ?? fileInput;

/** Kontener, w którym siedzi info o pliku: pod wierszem .fileRow (plik + wysyłka) albo obok pola. */
const fileInfoHost = (fileInput: HTMLInputElement): HTMLElement | null => {
  const parent = fileInputAnchor(fileInput).parentElement;
  if (parent?.classList.contains('fileRow')) return parent.parentElement;
  return parent;
};

const findFileInfoBox = (fileInput: HTMLInputElement): HTMLElement | null =>
  fileInfoHost(fileInput)?.querySelector<HTMLElement>(':scope > .fileValidationInfo') ?? null;

const shortenFileName = (name: string, max = 34): string => {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : '';
  return `${name.slice(0, max - ext.length - 1)}…${ext}`;
};

/**
 * Zastępuje natywne pole pliku przyciskiem "Wybierz plik", który po wyborze pokazuje nazwę
 * pliku, oraz przyciskiem "×" do odłączenia pliku bez przeładowania strony.
 * Pole input zostaje w formularzu (ukryte), więc FormData i walidacja działają jak dotąd.
 */
const enhanceFileInput = (fileInput: HTMLInputElement): void => {
  if (fileInput.dataset.filePickerBound === '1') return;
  fileInput.dataset.filePickerBound = '1';
  // Formularze z szablonu mają przycisk wyrenderowany przez serwer (bez mignięcia natywnego
  // pola przy ładowaniu); QR i inne formularze z JS dostają go tutaj.
  let wrap = fileInput.closest<HTMLElement>('.filePicker');
  let pickBtn = wrap?.querySelector<HTMLButtonElement>('.filePickBtn') ?? null;
  let pickLabel = pickBtn?.querySelector<HTMLElement>('.filePickLabel') ?? null;
  let clearBtn = wrap?.querySelector<HTMLButtonElement>('.fileClearBtn') ?? null;
  if (!wrap || !pickBtn || !pickLabel || !clearBtn) {
    pickLabel = el('span', { class: 'filePickLabel' }, 'Wybierz plik');
    pickBtn = el('button', { type: 'button', class: 'filePickBtn' }, pickLabel);
    clearBtn = el(
      'button',
      { type: 'button', class: 'fileClearBtn', title: 'Odłącz wybrany plik', 'aria-label': 'Odłącz wybrany plik', hidden: true },
      '×'
    );
    wrap = el('span', { class: 'filePicker' });
    fileInput.insertAdjacentElement('beforebegin', wrap);
    wrap.append(pickBtn, clearBtn, fileInput);
  }
  fileInput.classList.add('fileInputHidden');
  fileInput.tabIndex = -1;
  if (fileInput.title) pickBtn.title = fileInput.title;

  const sync = (): void => {
    const file = fileInput.files?.[0];
    if (file) {
      pickLabel.textContent = shortenFileName(file.name);
      pickBtn.title = file.name;
      wrap.classList.add('hasFile');
      clearBtn.hidden = false;
    } else {
      pickLabel.textContent = 'Wybierz plik';
      pickBtn.title = fileInput.title || '';
      wrap.classList.remove('hasFile');
      clearBtn.hidden = true;
    }
  };

  pickBtn.addEventListener('click', () => fileInput.click());
  clearBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  fileInput.addEventListener('change', sync);

  // Przeciąganie pliku na przycisk (natywne pole jest ukryte, więc przejmujemy drop).
  pickBtn.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    wrap.classList.add('isDragOver');
  });
  pickBtn.addEventListener('dragleave', () => wrap.classList.remove('isDragOver'));
  pickBtn.addEventListener('drop', (e) => {
    wrap.classList.remove('isDragOver');
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    fileInput.files = files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
  });
  sync();
};

const validateSelectedFile = (form: HTMLFormElement): string | null => {
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"][name="upfile"]');
  if (!fileInput) return null;

  let infoBox = findFileInfoBox(fileInput);
  if (!infoBox && fileInput.parentElement) {
    infoBox = el('div', { class: 'fileValidationInfo', style: 'display:none;' });
    const anchor = fileInputAnchor(fileInput);
    // W wierszu .fileRow (plik + przycisk wysyłki) info ląduje pod całym wierszem.
    const row = anchor.parentElement?.classList.contains('fileRow') ? anchor.parentElement : null;
    (row ?? anchor).insertAdjacentElement('afterend', infoBox);
  }

  const file = fileInput.files?.[0];
  if (!file) {
    if (infoBox) {
      infoBox.style.display = 'none';
      infoBox.textContent = '';
      infoBox.classList.remove('isError');
    }
    return null;
  }

  const cfg = getBoardFileLimitConfig(form);
  const dotIdx = file.name.lastIndexOf('.');
  const ext = dotIdx > 0 ? file.name.slice(dotIdx + 1).toLowerCase() : '';
  const sizeLabel = formatServerBytes(file.size);
  const limitLabel = cfg.maxBytes > 0 ? formatServerBytes(cfg.maxBytes) : '';

  if (!cfg.allExtensions && cfg.allowedExts.length > 0 && !isAllowedFileExtension(ext, cfg.allowedExts)) {
    const extDisplay = ext ? `.${ext}` : '(brak rozszerzenia)';
    const msg = `Niedozwolony typ pliku ${extDisplay}. Dozwolone: ${cfg.allowedExts.join(', ')}.`;
    if (infoBox) {
      infoBox.style.display = 'block';
      infoBox.classList.add('isError');
      infoBox.textContent = `${msg} Rozmiar wg serwera: ${sizeLabel}.`;
    }
    return msg;
  }

  if (!cfg.ignoreSizeLimit && cfg.maxBytes > 0 && file.size > cfg.maxBytes) {
    const msg = `Plik jest za duży: ${sizeLabel} (limit: ${limitLabel}).`;
    if (infoBox) {
      infoBox.style.display = 'block';
      infoBox.classList.add('isError');
      infoBox.textContent = msg;
    }
    return msg;
  }

  if (infoBox) {
    infoBox.style.display = 'block';
    infoBox.classList.remove('isError');
    infoBox.textContent = limitLabel
      ? `Rozmiar pliku: ${sizeLabel} (maks. ${limitLabel})`
      : `Rozmiar pliku: ${sizeLabel}`;
  }
  return null;
};

const PASTE_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

/** Zwraca pierwszy plik ze schowka (np. "Kopiuj obraz" w przeglądarce, zrzut ekranu). */
const getClipboardFile = (data: DataTransfer | null): File | null => {
  if (!data) return null;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file') continue;
    const f = item.getAsFile();
    if (f) return f;
  }
  return data.files?.[0] ?? null;
};

/** Nadaje wklejonemu plikowi nazwę z rozszerzeniem, gdy schowek jej nie dostarcza. */
const normalizePastedFile = (file: File): File => {
  const hasExt = /\.[a-z0-9]{2,5}$/i.test(file.name);
  if (file.name && hasExt) return file;
  const ext = PASTE_MIME_EXT[file.type] ?? file.type.split('/')[1] ?? 'bin';
  return new File([file], `wklejony-${Date.now()}.${ext}`, {
    type: file.type,
    lastModified: Date.now(),
  });
};

/**
 * Pozwala załączyć plik wklejając go ze schowka (Ctrl+V) w dowolnym polu formularza.
 * Zwykły tekst wkleja się normalnie — przechwytujemy tylko schowek zawierający plik.
 */
const attachClipboardPaste = (form: HTMLFormElement, fileInput: HTMLInputElement): void => {
  if (!fileInput.title) {
    fileInput.title = 'Możesz też wkleić obraz ze schowka (Ctrl+V) w polu treści posta';
  }
  form.addEventListener('paste', (e: ClipboardEvent) => {
    const raw = getClipboardFile(e.clipboardData);
    if (!raw) return;
    if (typeof DataTransfer === 'undefined') return;
    e.preventDefault();
    const file = normalizePastedFile(raw);
    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    const infoBox = findFileInfoBox(fileInput);
    if (infoBox && !infoBox.classList.contains('isError')) {
      infoBox.textContent = `Wklejono ze schowka: ${file.name}. ${infoBox.textContent ?? ''}`.trim();
    }
  });
};

const attachFileInputValidator = (form: HTMLFormElement): void => {
  const fileInput = form.querySelector<HTMLInputElement>('input[type="file"][name="upfile"]');
  if (!fileInput || fileInput.dataset.fileValidatorBound === '1') return;
  fileInput.dataset.fileValidatorBound = '1';
  enhanceFileInput(fileInput);
  attachClipboardPaste(form, fileInput);
  fileInput.addEventListener('change', () => {
    const err = validateSelectedFile(form);
    const errorBox = form.querySelector<HTMLElement>('.formError');
    if (errorBox && errorBox.dataset.fileError === '1') {
      if (err) {
        showFormError(errorBox, 400, 400, err);
      } else {
        errorBox.style.display = 'none';
        errorBox.replaceChildren();
        delete errorBox.dataset.fileError;
      }
    }
  });
};

/**
 * Czy po wysłaniu zostajemy na bieżącym wątku (odświeżenie zamiast przejścia).
 * Serwer zwraca returnHref: wątek po zwykłej odpowiedzi, a stronę boardu przy "nonoko" —
 * wtedy trzeba przejść, nawet jeśli piszemy ze strony wątku.
 */
const staysOnCurrentThread = (returnHref: string | undefined): boolean => {
  const ctx = getPageContext();
  if (!ctx.isThreadPage) return false;
  if (!returnHref) return true;
  try {
    const path = decodeURIComponent(new URL(returnHref, window.location.origin).pathname);
    const prefix = `/${ctx.board}/res/${ctx.threadId}`;
    return path.startsWith(prefix) && /^[.-]/.test(path.slice(prefix.length));
  } catch {
    return true;
  }
};

interface PostCheck {
  limitMessage: string | null;
  turnstileSiteKey: string | null;
}

/**
 * Pyta serwer o bieżące warunki wysłania posta: limit pliku (strażnik uploadu obniża go
 * nowym użytkownikom przy zalewie) i to, czy wymagany jest token Cloudflare Turnstile.
 */
const fetchPostCheck = async (fileSize: number): Promise<PostCheck> => {
  const out: PostCheck = { limitMessage: null, turnstileSiteKey: null };
  try {
    const resp = await fetch('/upload-limit.json', { credentials: 'same-origin', cache: 'no-store' });
    if (!resp.ok) return out;
    const data = (await resp.json()) as {
      max_bytes?: number;
      message?: string;
      turnstile_site_key?: string;
    };
    if (typeof data.max_bytes === 'number' && data.max_bytes >= 0 && fileSize > data.max_bytes) {
      out.limitMessage = data.message || 'Plik jest chwilowo za duży.';
    }
    if (typeof data.turnstile_site_key === 'string' && data.turnstile_site_key) {
      out.turnstileSiteKey = data.turnstile_site_key;
    }
  } catch {
    // brak odpowiedzi: wysyłamy normalnie, serwer i tak sprawdzi
  }
  return out;
};

interface TurnstileAPI {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(widgetId: string): void;
}

let turnstileLoading: Promise<TurnstileAPI> | null = null;

/** Ładuje skrypt Turnstile dopiero wtedy, gdy jest potrzebny. */
const loadTurnstile = (): Promise<TurnstileAPI> => {
  const w = window as unknown as { turnstile?: TurnstileAPI };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  if (!turnstileLoading) {
    turnstileLoading = new Promise<TurnstileAPI>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.onload = () => (w.turnstile ? resolve(w.turnstile) : reject(new Error('turnstile')));
      script.onerror = () => {
        turnstileLoading = null;
        reject(new Error('turnstile load'));
      };
      document.head.appendChild(script);
    });
  }
  return turnstileLoading;
};

/**
 * Zwraca świeży, jednorazowy token Turnstile. Widżet jest zwykle niewidoczny; pole do
 * kliknięcia pojawia się przy przycisku wysyłania tylko wtedy, gdy Cloudflare go wymaga.
 */
export const getTurnstileToken = async (form: HTMLElement, siteKey: string): Promise<string> => {
  const api = await loadTurnstile();
  let box = form.querySelector<HTMLElement>('.turnstileBox');
  if (!box) {
    box = document.createElement('div');
    box.className = 'turnstileBox';
    const submit = form.querySelector('button[type="submit"], input[type="submit"]');
    (submit?.parentElement ?? form).appendChild(box);
  }
  const prev = box.dataset.widgetId;
  if (prev) {
    try {
      api.remove(prev);
    } catch {
      // widżet już usunięty
    }
  }
  const container = box;
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('turnstile timeout')), 120000);
    container.dataset.widgetId = api.render(container, {
      sitekey: siteKey,
      appearance: 'interaction-only',
      language: 'pl',
      callback: (token: string) => {
        window.clearTimeout(timer);
        resolve(token);
      },
      'error-callback': () => {
        window.clearTimeout(timer);
        reject(new Error('turnstile error'));
      },
    });
  });
};

const submitFormViaXHR = (
  form: HTMLFormElement,
  onSuccess?: (resp: PostSubmitResponseJSON) => void,
  onBeforeError?: () => void
): void => {
  const { progressWrap, progressBar, progressText, errorBox } =
    ensureFormFeedbackUI(form);
  const status = sendStatusFor(form, progressWrap, progressBar, progressText);

  const fileError = validateSelectedFile(form);
  if (fileError) {
    errorBox.dataset.fileError = '1';
    onBeforeError?.();
    showFormError(errorBox, 400, 400, fileError);
    return;
  }
  delete errorBox.dataset.fileError;

  // Przed wysłaniem: aktualny limit pliku (żeby nie wysyłać na próżno dużego pliku przy
  // zalewie) i ewentualny token Turnstile, gdy serwer go teraz wymaga.
  if (form.dataset.postChecked !== '1') {
    if (form.dataset.postChecking === '1') return; // podwójne kliknięcie
    form.dataset.postChecking = '1';
    const fileInput = form.querySelector<HTMLInputElement>('input[type="file"]');
    const fileSize = Array.from(fileInput?.files ?? []).reduce((n, f) => n + f.size, 0);
    void (async () => {
      try {
        const check = await fetchPostCheck(fileSize);
        if (check.limitMessage) {
          onBeforeError?.();
          showFormError(errorBox, 413, 115, check.limitMessage);
          return;
        }
        let token = '';
        if (check.turnstileSiteKey) {
          status.show('Weryfikacja…');
          try {
            token = await getTurnstileToken(form, check.turnstileSiteKey);
          } catch {
            status.hide();
            onBeforeError?.();
            showFormError(
              errorBox,
              403,
              301,
              'Weryfikacja antybotowa (Cloudflare Turnstile) nie powiodła się — spróbuj ponownie.'
            );
            return;
          }
        }
        form.dataset.postChecked = '1';
        form.dataset.turnstileToken = token;
        try {
          submitFormViaXHR(form, onSuccess, onBeforeError);
        } finally {
          delete form.dataset.postChecked;
          delete form.dataset.turnstileToken;
        }
      } finally {
        delete form.dataset.postChecking;
      }
    })();
    return;
  }

  errorBox.style.display = 'none';
  errorBox.replaceChildren();

  const submitBtns = form.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
    'button[type="submit"], input[type="submit"]'
  );
  for (const b of submitBtns) b.disabled = true;

  const formData = new FormData(form);
  formData.set('format', 'json');
  if (form.dataset.turnstileToken) formData.set('cf-turnstile-response', form.dataset.turnstileToken);

  status.show('Wysyłanie… 0%', 0);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', form.getAttribute('action') || '/post', true);
  xhr.withCredentials = true;
  xhr.setRequestHeader('Accept', 'application/json');

  xhr.upload.onprogress = (ev) => {
    if (ev.lengthComputable && ev.total > 0) {
      const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
      status.show(pct >= 100 ? 'Przetwarzanie…' : `Wysyłanie… ${pct}%`, pct);
    }
  };

  const finish = (): void => {
    status.hide();
    for (const b of submitBtns) b.disabled = false;
  };

  xhr.onload = () => {
    finish();
    let payload: PostSubmitResponseJSON | null = null;
    try {
      payload = JSON.parse(xhr.responseText) as PostSubmitResponseJSON;
    } catch {
      payload = null;
    }

    if (xhr.status >= 200 && xhr.status < 300 && payload?.statusCode === 0) {
      persistCredentialsFromForm(form);
      recordPostTimestamp(form);
      const postedBoard =
        payload.board || form.querySelector<HTMLInputElement>('input[name="board"]')?.value || '';
      if (payload.postid) recordOwnPost(postedBoard, payload.postid);
      if (payload.postid && postedBoard) {
        // resto = 0 → nowy wątek (jego numer to numer posta). Obserwator sam decyduje, czy dodać.
        const subject = form.querySelector<HTMLInputElement>('input[name="sub"]')?.value.trim() ?? '';
        const comment = form.querySelector<HTMLTextAreaElement>('textarea[name="com"]')?.value ?? '';
        window.dispatchEvent(
          new CustomEvent(EVENTS.OWN_POST_SENT, {
            detail: {
              board: postedBoard,
              threadId: payload.resto && payload.resto > 0 ? payload.resto : payload.postid,
              postId: payload.postid,
              subject: subject || (payload.resto ? '' : comment.trim().slice(0, 60)),
            },
          })
        );
      }
      const comEl = form.querySelector<HTMLTextAreaElement>('textarea[name="com"]');
      const subEl = form.querySelector<HTMLInputElement>('input[name="sub"]');
      const fileEl = form.querySelector<HTMLInputElement>('input[type="file"]');
      const embedEl = form.querySelector<HTMLInputElement>('input[name="embed"]');
      const capEl = form.querySelector<HTMLInputElement>('input[name="captcha"]');
      if (comEl) {
        comEl.value = '';
        comEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (subEl) subEl.value = '';
      if (fileEl) {
        fileEl.value = '';
        fileEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (embedEl) embedEl.value = '';
      if (capEl) capEl.value = '';

      if (onSuccess) {
        onSuccess(payload);
      } else {
        if (staysOnCurrentThread(payload.returnHref)) {
          window.dispatchEvent(
            new CustomEvent(EVENTS.THREAD_REFRESH, {
              detail: { scrollToPostId: payload.postid ?? 0 },
            })
          );
        } else if (payload.returnHref) {
          window.location.href = payload.returnHref;
        } else {
          window.location.reload();
        }
      }
      return;
    }

    onBeforeError?.();
    const errCode = payload?.statusCode ?? xhr.status;
    const errMsg =
      payload?.message ||
      `Serwer zwrócił błąd HTTP ${xhr.status || 500}. Twój wpis został zachowany.`;
    showFormError(errorBox, errCode, xhr.status, errMsg);
  };

  xhr.onerror = () => {
    finish();
    onBeforeError?.();
    showFormError(
      errorBox,
      0,
      0,
      'Błąd połączenia sieciowego. Twój komentarz nie został utracony.'
    );
  };

  xhr.send(formData);
};

// Stan Quick Reply
let qrBox: HTMLElement | null = null;
let qrForm: HTMLFormElement | null = null;
let qrTitle: HTMLElement | null = null;
let qrBoardInput: HTMLInputElement | null = null;
let qrRestoInput: HTMLInputElement | null = null;
let qrComTextarea: HTMLTextAreaElement | null = null;
let qrEmbedRow: HTMLElement | null = null;
let qrEmbedInput: HTMLInputElement | null = null;

/**
 * Czy board docelowy QR przyjmuje embedy. Na stronie boardu/wątku decyduje główny formularz
 * (ma pole embed albo nie); na overboardzie — atrybut data-embeds wątku z boardu źródłowego.
 */
const qrTargetAllowsEmbed = (
  mainForm: HTMLFormElement | null,
  boardVal: string,
  threadId: string
): boolean => {
  const mainBoard = mainForm?.querySelector<HTMLInputElement>('input[name="board"]')?.value?.trim() ?? '';
  if (mainForm && mainBoard === boardVal) {
    return mainForm.querySelector('input[name="embed"]') !== null;
  }
  const threadEl = threadId ? document.getElementById(`t${threadId}`) : null;
  if (threadEl && (threadEl.dataset.board ?? '') === boardVal) {
    return threadEl.dataset.embeds === '1';
  }
  return false;
};

const syncQrEmbedRow = (mainForm: HTMLFormElement | null, boardVal: string, threadId: string): void => {
  if (!qrEmbedRow || !qrEmbedInput) return;
  const allowed = qrTargetAllowsEmbed(mainForm, boardVal, threadId);
  qrEmbedRow.hidden = !allowed;
  qrEmbedInput.disabled = !allowed;
  if (!allowed) qrEmbedInput.value = '';
};

const isMobileQrViewport = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(max-width: 720px)').matches;

const makeDraggable = (box: HTMLElement, handle: HTMLElement): void => {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;
  let curLeft = 0;
  let curTop = 0;

  handle.addEventListener('mousedown', (e) => {
    if (isMobileQrViewport()) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('button')) return;
    dragging = true;
    moved = false;
    const rect = box.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    curLeft = Math.round(origLeft);
    curTop = Math.round(origTop);
    box.style.right = 'auto';
    box.style.bottom = 'auto';
    box.style.left = `${curLeft}px`;
    box.style.top = `${curTop}px`;
    e.preventDefault();
  });

  const clampQrPos = (left: number, top: number): { left: number; top: number } => {
    const w = box.offsetWidth || 380;
    const h = Math.min(box.offsetHeight || 180, window.innerHeight - 16);
    const maxL = Math.max(8, window.innerWidth - w - 16);
    const maxT = Math.max(8, window.innerHeight - h - 8);
    return {
      left: Math.max(8, Math.min(maxL, Math.round(left))),
      top: Math.max(8, Math.min(maxT, Math.round(top))),
    };
  };

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    moved = true;
    const clamped = clampQrPos(origLeft + (e.clientX - startX), origTop + (e.clientY - startY));
    curLeft = clamped.left;
    curTop = clamped.top;
    box.style.left = `${curLeft}px`;
    box.style.top = `${curTop}px`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    if (moved) {
      setPrefs({ qrPos: { left: curLeft, top: curTop } });
    }
  });
};

const closeQuickReply = (): void => {
  if (qrBox) qrBox.style.display = 'none';
};

const openQuickReply = (
  targetThreadId?: number,
  targetBoard?: string
): HTMLTextAreaElement | null => {
  const mainForm = document.getElementById('postform') as HTMLFormElement | null;
  const boardVal =
    targetBoard?.trim() ||
    mainForm?.querySelector<HTMLInputElement>('input[name="board"]')?.value?.trim() ||
    '';
  if (!boardVal || boardVal === '*') return null;

  const mainResto =
    mainForm?.querySelector<HTMLInputElement>('input[name="resto"]')?.value ?? '';
  const resolvedResto =
    targetThreadId && targetThreadId > 0
      ? String(targetThreadId)
      : mainResto;

  if (!qrBox) {
    const closeBtn = el(
      'button',
      { type: 'button', class: 'qrCloseBtn', 'aria-label': 'Zamknij' },
      '×'
    );
    closeBtn.addEventListener('click', closeQuickReply);

    // 📌 — okno zostaje otwarte po wysłaniu posta (zapamiętywane w prefs).
    const keepOpenBtn = el('button', { type: 'button', class: 'qrCloseBtn qrKeepOpenBtn' }, '📌');
    const syncKeepOpenBtn = (): void => {
      const on = getPrefs().qrKeepOpen;
      keepOpenBtn.classList.toggle('active', on);
      keepOpenBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      keepOpenBtn.title = on
        ? 'Okno zostaje otwarte po wysłaniu (kliknij, aby zamykać po wysłaniu)'
        : 'Okno zamyka się po wysłaniu (kliknij, aby zostawało otwarte)';
    };
    syncKeepOpenBtn();
    keepOpenBtn.addEventListener('click', () => {
      setPrefs({ qrKeepOpen: !getPrefs().qrKeepOpen });
      syncKeepOpenBtn();
    });

    qrTitle = el('span', undefined, 'Szybka odpowiedź');
    const header = el(
      'div',
      { class: 'qrHeader' },
      qrTitle,
      el('span', { class: 'qrHeaderActions' }, keepOpenBtn, closeBtn)
    );

    const hasNameField = mainForm ? mainForm.querySelector('input[name="name"]') !== null : true;
    const hasFileField = mainForm ? mainForm.querySelector('input[name="upfile"]') !== null : true;
    const hasSpoiler = mainForm ? mainForm.querySelector('input[name="spoiler"]') !== null : true;
    const mainCaptchaId = mainForm?.querySelector<HTMLInputElement>('input[name="captcha_id"]') ?? null;
    const mainCaptchaImg = mainForm?.querySelector<HTMLImageElement>('.captchaImg') ?? null;

    const nameInput = hasNameField
      ? el('input', {
          type: 'text',
          name: 'name',
          placeholder:
            mainForm?.querySelector<HTMLInputElement>('input[name="name"]')?.placeholder ??
            'Imię',
        })
      : null;
    if (nameInput && getPrefs().rememberPwd) {
      nameInput.value = getCookie('mitsuba_name');
    }

    const emailInput = el('input', {
      type: 'text',
      name: 'email',
      placeholder: 'E-mail / sage',
    });
    const subInput = el('input', {
      type: 'text',
      name: 'sub',
      placeholder: 'Temat',
    });
    const submitBtn = el(
      'button',
      { type: 'submit', class: 'mutsubaBtn', style: 'font-weight:700;' },
      'Wyślij'
    );

    qrComTextarea = el('textarea', {
      name: 'com',
      rows: 5,
      placeholder: 'Komentarz (Ctrl+Enter wysyła)...',
    });
    const fileInput = hasFileField ? el('input', { type: 'file', name: 'upfile' }) : null;
    const spoilerChk = hasSpoiler
      ? el(
          'label',
          { style: 'font-size:8.5pt;' },
          el('input', { type: 'checkbox', name: 'spoiler', value: '1' }),
          ' Spoiler'
        )
      : null;
    const pwdInput = el('input', {
      type: 'text',
      class: 'postDelKeyInput',
      name: 'delkey',
      maxlength: 32,
      placeholder: 'Hasło',
      autocomplete: 'off',
      spellcheck: 'false',
      autocapitalize: 'off',
      autocorrect: 'off',
      'data-lpignore': 'true',
      'data-1p-ignore': 'true',
      'data-bwignore': 'true',
      'data-form-type': 'other',
      value: getPrefs().rememberPwd ? getCookie('password') : '',
    });

    // Pole embed tworzymy zawsze; widoczne jest tylko dla boardów z embedami (syncQrEmbedRow),
    // bo jedno okno QR służy na overboardzie do odpowiedzi w wątkach z różnych boardów.
    const mainEmbed = mainForm?.querySelector<HTMLInputElement>('input[name="embed"]') ?? null;
    const embedInput = el('input', {
      type: 'text',
      name: 'embed',
      placeholder: mainEmbed?.placeholder || 'Link YouTube / Vimeo / Dailymotion',
    });
    qrEmbedInput = embedInput;
    const opMarkChk = el(
      'label',
      { style: 'font-size:8.5pt;white-space:nowrap;' },
      el('input', { type: 'checkbox', name: 'OPcb', value: '1' }),
      ' [ OP ]'
    );

    // Zalogowany moderator dostaje w QR te same opcje co w pełnym formularzu (capcode,
    // raw HTML, fake ID...). Sticky/Locked dotyczą tylko nowych tematów — QR to odpowiedź.
    let modRow: HTMLElement | null = null;
    const mainModControls = mainForm?.querySelector<HTMLElement>('.modPostControls') ?? null;
    if (mainModControls) {
      modRow = el('div', { class: 'qrRow qrModRow' });
      for (const child of Array.from(mainModControls.children)) {
        if (child.querySelector('input[name="sticky"], input[name="locked"]')) continue;
        modRow.appendChild(child.cloneNode(true));
      }
      for (const inp of modRow.querySelectorAll<HTMLInputElement>('input[type="text"]')) inp.value = '';
      for (const chk of modRow.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) chk.checked = false;
      for (const sel of modRow.querySelectorAll<HTMLSelectElement>('select')) sel.selectedIndex = 0;
      if (modRow.childElementCount === 0) modRow = null;
    }

    qrBoardInput = el('input', { type: 'hidden', name: 'board', value: boardVal });
    qrRestoInput = el('input', { type: 'hidden', name: 'resto', value: resolvedResto });
    const qrChildren: Array<Node | string | false | null> = [
      el('input', { type: 'hidden', name: 'mode', value: 'regist' }),
      qrBoardInput,
      qrRestoInput,
      el('div', { class: 'qrRow' }, nameInput, emailInput),
      el('div', { class: 'qrRow' }, subInput, fileInput ? null : submitBtn),
      qrComTextarea,
      fileInput ? el('div', { class: 'qrRow fileRow' }, fileInput, submitBtn) : null,
      (qrEmbedRow = el('div', { class: 'qrRow qrEmbedRow' }, embedInput)),
      el('div', { class: 'qrRow' }, spoilerChk, opMarkChk, pwdInput),
      modRow,
    ];

    if (mainCaptchaId && mainCaptchaImg) {
      qrChildren.push(
        el(
          'div',
          { class: 'qrRow' },
          el('input', { type: 'hidden', name: 'captcha_id', value: mainCaptchaId.value }),
          el('img', { src: mainCaptchaImg.src, alt: 'CAPTCHA', height: 38 }),
          el('input', {
            type: 'text',
            name: 'captcha',
            placeholder: 'Kod CAPTCHA',
            autocomplete: 'off',
            required: true,
          })
        )
      );
    }

    qrForm = el(
      'form',
      {
        class: 'qrBody',
        action: mainForm?.getAttribute('action') || '/post',
        method: 'post',
        enctype: 'multipart/form-data',
      },
      ...qrChildren
    );

    attachBBCodeBar(qrComTextarea, parseMaxChars());
    attachFileInputValidator(qrForm);

    qrForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!qrForm) return;
      submitFormViaXHR(qrForm, (resp) => {
        if (!getPrefs().qrKeepOpen) closeQuickReply();
        if (staysOnCurrentThread(resp.returnHref)) {
          window.dispatchEvent(
            new CustomEvent(EVENTS.THREAD_REFRESH, {
              detail: { scrollToPostId: resp.postid ?? 0 },
            })
          );
        } else if (resp.returnHref) {
          window.location.href = resp.returnHref;
        }
      });
    });

    qrBox = el('div', { id: 'quickReplyBox' }, header, qrForm);
    makeDraggable(qrBox, header);
    document.body.appendChild(qrBox);
    if (!isMobileQrViewport()) {
      const savedPos = getPrefs().qrPos;
      if (savedPos) {
        const boxW = qrBox.offsetWidth || 380;
        const boxH = qrBox.offsetHeight || 220;
        const left = Math.max(
          8,
          Math.min(Math.max(8, window.innerWidth - boxW - 16), Math.round(savedPos.left))
        );
        const top = Math.max(
          8,
          Math.min(Math.max(8, window.innerHeight - boxH - 8), Math.round(savedPos.top))
        );
        qrBox.style.right = 'auto';
        qrBox.style.bottom = 'auto';
        qrBox.style.left = `${left}px`;
        qrBox.style.top = `${top}px`;
      }
    }
  } else {
    qrBox.style.display = '';
    if (isMobileQrViewport()) {
      qrBox.style.left = '';
      qrBox.style.top = '';
      qrBox.style.right = '';
      qrBox.style.bottom = '';
    }
    if (qrBoardInput) qrBoardInput.value = boardVal;
    if (qrRestoInput) qrRestoInput.value = resolvedResto;
  }

  syncQrEmbedRow(mainForm, boardVal, resolvedResto);

  if (qrTitle) {
    qrTitle.textContent = resolvedResto
      ? `Szybka odpowiedź: /${boardVal}/ #${resolvedResto}`
      : `Nowy temat (/${boardVal}/)`;
  }
  return qrComTextarea;
};

const applyQuoteInsert = (
  mainForm: HTMLFormElement | null,
  postId: string,
  targetThreadId: number,
  expandMainForm: () => void,
  targetBoard?: string
): void => {
  if (getPrefs().enableFastReply) {
    const qrArea = openQuickReply(targetThreadId, targetBoard);
    if (qrArea) {
      insertTextAtCursor(qrArea, `>>${postId}\n`);
      return;
    }
  }

  if (!mainForm) return;
  expandMainForm();
  const mainArea = mainForm.querySelector<HTMLTextAreaElement>('textarea[name="com"]');
  if (mainArea) {
    mainArea.scrollIntoView({ behavior: 'smooth', block: 'center' });
    insertTextAtCursor(mainArea, `>>${postId}\n`);
  }
};

/** Przycisk „>>” przy numerze posta: szybka odpowiedź w tym wątku, ale bez cytowania posta. */
const bindReplyNoQuoteClicks = (expandMainForm: () => void): void => {
  document.addEventListener('click', (e) => {
    const rawTarget = e.target instanceof Element ? e.target : null;
    const btn = rawTarget?.closest<HTMLButtonElement>('button.replyNoQuoteBtn');
    if (!btn) return;
    e.preventDefault();
    const mainForm = document.getElementById('postform') as HTMLFormElement | null;
    const threadEl = btn.closest<HTMLElement>('.thread');
    const threadBoard = (threadEl?.dataset.board ?? '').trim();
    const tid = parseInt(threadEl?.id.startsWith('t') ? threadEl.id.slice(1) : '', 10) || 0;

    if (getPrefs().enableFastReply) {
      const qrArea = openQuickReply(tid, threadBoard || undefined);
      if (qrArea) {
        qrArea.focus();
        return;
      }
    }
    if (!mainForm) return;
    expandMainForm();
    const mainArea = mainForm.querySelector<HTMLTextAreaElement>('textarea[name="com"]');
    if (mainArea) {
      mainArea.scrollIntoView({ behavior: 'smooth', block: 'center' });
      mainArea.focus({ preventScroll: true });
    }
  });
};

const bindQuotePostClicks = (expandMainForm: () => void): void => {
  document.addEventListener('click', (e) => {
    const rawTarget = e.target instanceof Element ? e.target : null;
    const target = rawTarget?.closest<HTMLAnchorElement>('a.quotePost');
    if (!target) return;

    const mainForm = document.getElementById('postform') as HTMLFormElement | null;
    const threadEl = target.closest<HTMLElement>('.thread');
    const threadBoard = (threadEl?.dataset.board ?? '').trim();
    const tidStr = threadEl?.id.startsWith('t') ? threadEl.id.slice(1) : '';
    const tid = parseInt(tidStr, 10) || 0;

    if (!mainForm) {
      if (!getPrefs().enableFastReply || !threadBoard || threadBoard === '*' || tid <= 0) {
        return;
      }
    }

    e.preventDefault();
    const postId = target.textContent?.trim() ?? '';
    if (!postId) return;

    applyQuoteInsert(mainForm, postId, tid, expandMainForm, threadBoard);
  });
};

/**
 * Inicjalizuje obsługę formularza #postform, Quick Reply, licznika antyflood oraz cytowań No.<id>.
 */
export const initPosting = (): void => {
  restoreSavedCredentials();

  const mainForm = document.getElementById('postform') as HTMLFormElement | null;
  if (!mainForm) {
    // Na overboardzie (/*/) nie ma #postform, ale cytowanie posta ma otwierać Quick Reply.
    bindQuotePostClicks(() => {});
    bindReplyNoQuoteClicks(() => {});
    return;
  }

  const isReplyMode = mainForm.querySelector('input[name="resto"]') !== null;
  const existingWrap = document.getElementById('postFormToggleWrap');
  let toggleBtn = existingWrap?.querySelector<HTMLButtonElement>('.postFormToggleBtn') ?? null;
  if (!toggleBtn) {
    toggleBtn = el(
      'button',
      { type: 'button', class: 'postFormToggleBtn' },
      isReplyMode ? '[ Odpowiedz w temacie ]' : '[ Utwórz temat ]'
    );
    const toggleWrap = el('div', { class: 'postFormToggleWrap', id: 'postFormToggleWrap' }, toggleBtn);
    mainForm.parentElement?.insertBefore(toggleWrap, mainForm);
  }

  const hasCssLabels = toggleBtn.querySelector('.toggleLabelOpen') !== null;

  const setCollapsed = (collapsed: boolean, persist = false): void => {
    mainForm.classList.toggle('isCollapsed', collapsed);
    document.documentElement.classList.toggle('postform-collapsed', collapsed);
    if (!hasCssLabels) {
      toggleBtn.textContent = collapsed
        ? isReplyMode
          ? '[ Odpowiedz w temacie ]'
          : '[ Utwórz temat ]'
        : '[-] Ukryj formularz';
    }
    if (persist) {
      setPrefs({ postFormOpen: !collapsed });
    }
  };

  setCollapsed(!getPrefs().postFormOpen, false);

  toggleBtn.addEventListener('click', () => {
    const currentlyCollapsed = mainForm.classList.contains('isCollapsed');
    setCollapsed(!currentlyCollapsed, true);
    if (currentlyCollapsed) {
      mainForm.querySelector<HTMLTextAreaElement>('textarea[name="com"]')?.focus();
    }
  });

  const mainTextarea = mainForm.querySelector<HTMLTextAreaElement>('textarea[name="com"]');
  if (mainTextarea) {
    attachBBCodeBar(mainTextarea, parseMaxChars());
  }
  attachFileInputValidator(mainForm);

  mainForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitFormViaXHR(mainForm, undefined, () => setCollapsed(false));
  });

  const expandMainForm = (): void => setCollapsed(false, false);
  bindQuotePostClicks(expandMainForm);
  bindReplyNoQuoteClicks(expandMainForm);

  // Obsługa #q<id> w URL hash przy załadowaniu strony
  const hashMatch = window.location.hash.match(/^#q(\d+)$/);
  if (hashMatch) {
    const quotedId = hashMatch[1];
    const ctx = getPageContext();
    applyQuoteInsert(mainForm, quotedId, ctx.threadId, expandMainForm);
  }

  // Wskaźnik odliczania antyflood na przycisku wysyłki
  updateFormCooldownButtons(mainForm);
  window.setInterval(() => updateFormCooldownButtons(mainForm), 1000);
  window.addEventListener(EVENTS.PREFS_CHANGED, () =>
    updateFormCooldownButtons(mainForm)
  );
};
