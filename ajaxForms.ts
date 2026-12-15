/**
 * Formularze usuwania / zgłaszania postów i odwołania od bana wysyłane w tle
 * (format=json): błąd lub wynik pokazuje się w dymku na tej samej stronie,
 * zamiast przenosić na osobną stronę z komunikatem.
 */
import { el } from '../core/dom';
import { reactMascot } from '../core/mascotReact';

const TOAST_KEY = 'mutsuba:pendingToast';
let toastEl: HTMLElement | null = null;
let toastTimer = 0;

export const showToast = (message: string, kind: 'ok' | 'error' = 'ok'): void => {
  toastEl?.remove();
  window.clearTimeout(toastTimer);
  const node = el(
    'div',
    { class: `mutsubaToast ${kind === 'error' ? 'isError' : 'isOk'}`, role: 'status' },
    message
  );
  node.addEventListener('click', () => node.remove());
  document.body.appendChild(node);
  toastEl = node;
  toastTimer = window.setTimeout(() => node.remove(), kind === 'error' ? 9000 : 5000);
};

interface FormResponseJSON {
  statusCode?: number;
  message?: string;
  actionType?: string;
  realDeleted?: number;
  reported?: number;
}

const DELETION_CHECKS =
  'input.deletionCheck, input[type="checkbox"][name^="del%"], input[type="checkbox"][name="del[]"]';

const uncheckSelected = (form: HTMLFormElement): void => {
  for (const chk of document.querySelectorAll<HTMLInputElement>(DELETION_CHECKS)) {
    if (chk.form !== form || !chk.checked) continue;
    chk.checked = false;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
  }
};

/** Zaznaczone posty tego formularza (przed wysłaniem — po sukcesie znikają z widoku). */
const selectedChecks = (form: HTMLFormElement): HTMLInputElement[] =>
  Array.from(document.querySelectorAll<HTMLInputElement>(DELETION_CHECKS)).filter(
    (chk) => chk.form === form && chk.checked
  );

/**
 * Usuwa z widoku posty skasowane przez autora (bez przeładowania strony).
 * Zwraca adres do przejścia, gdy usunięto OP wątku otwartego na stronie wątku.
 */
const removeDeletedFromView = (checks: HTMLInputElement[], onlyFile: boolean): string | null => {
  let goTo: string | null = null;
  for (const chk of checks) {
    chk.checked = false;
    chk.dispatchEvent(new Event('change', { bubbles: true }));
    const container = chk.closest<HTMLElement>('.postContainer');
    if (!container) continue;
    if (onlyFile) {
      for (const f of container.querySelectorAll<HTMLElement>('.file')) f.remove();
      continue;
    }
    if (container.classList.contains('opContainer')) {
      const thread = container.closest<HTMLElement>('.thread');
      if (/\/res\//.test(window.location.pathname)) {
        const board = thread?.dataset.board || chk.name.split('%')[1] || '';
        goTo = board ? `/${encodeURIComponent(board)}/` : '/';
        continue;
      }
      if (thread) {
        const sep = thread.nextElementSibling;
        if (sep instanceof HTMLHRElement) sep.remove();
        thread.remove();
        continue;
      }
    }
    container.remove();
  }
  return goTo;
};

const isAjaxForm = (form: HTMLFormElement): 'usrform' | 'usrapp' | null => {
  const mode = form.querySelector<HTMLInputElement>('input[name="mode"]')?.value;
  if (form.id === 'delform' && mode === 'usrform') return 'usrform';
  if (mode === 'usrapp') return 'usrapp';
  return null;
};

const buildFormData = (form: HTMLFormElement, submitter: HTMLElement | null): FormData => {
  let fd: FormData;
  try {
    fd = submitter ? new FormData(form, submitter) : new FormData(form);
  } catch {
    fd = new FormData(form);
    if (
      (submitter instanceof HTMLInputElement || submitter instanceof HTMLButtonElement) &&
      submitter.name
    ) {
      fd.set(submitter.name, submitter.value);
    }
  }
  fd.set('format', 'json');
  return fd;
};

const handleSubmit = async (
  form: HTMLFormElement,
  kind: 'usrform' | 'usrapp',
  submitter: HTMLElement | null
): Promise<void> => {
  if (form.dataset.ajaxBusy === '1') return;
  form.dataset.ajaxBusy = '1';
  const fd = buildFormData(form, submitter);
  const checks = kind === 'usrform' ? selectedChecks(form) : [];
  const onlyFile = fd.get('onlyimgdel') === 'on' || fd.get('onlyimgdel') === '1';
  let payload: FormResponseJSON | null = null;
  let status = 0;
  try {
    const res = await fetch(form.getAttribute('action') || '/post', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      body: fd,
    });
    status = res.status;
    try {
      payload = (await res.json()) as FormResponseJSON;
    } catch {
      payload = null;
    }
  } catch {
    showToast('Brak połączenia z serwerem — spróbuj ponownie.', 'error');
    return;
  } finally {
    delete form.dataset.ajaxBusy;
  }

  if (!payload || payload.statusCode !== 0 || status < 200 || status >= 300) {
    showToast(payload?.message || `Serwer zwrócił błąd HTTP ${status || 500}.`, 'error');
    return;
  }

  if (kind === 'usrapp') {
    window.location.href = '/banned?appealed=1';
    return;
  }
  if (payload.actionType === 'report') {
    uncheckSelected(form);
    const n = payload.reported ?? 0;
    showToast(n > 0 ? `Zgłoszono postów: ${n}. Dziękujemy.` : 'Zgłoszenie przyjęte.');
    reactMascot('report');
    return;
  }
  const n = payload.realDeleted ?? 0;
  if (n > 0) {
    const goTo = removeDeletedFromView(checks, onlyFile);
    if (goTo) {
      try {
        sessionStorage.setItem(TOAST_KEY, 'Wątek usunięty.');
      } catch {
        /* brak sessionStorage */
      }
      window.location.href = goTo;
      return;
    }
    showToast(onlyFile ? `Usunięto pliki: ${n}.` : `Usunięto: ${n}.`);
  } else {
    showToast('Nic nie zostało usunięte.', 'error');
  }
};

export const initAjaxForms = (): void => {
  try {
    const pending = sessionStorage.getItem(TOAST_KEY);
    if (pending) {
      sessionStorage.removeItem(TOAST_KEY);
      showToast(pending);
    }
  } catch {
    /* brak sessionStorage */
  }

  document.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || e.defaultPrevented) return;
    const kind = isAjaxForm(form);
    if (!kind || typeof fetch !== 'function') return;
    e.preventDefault();
    void handleSubmit(form, kind, (e as SubmitEvent).submitter ?? null);
  });
};
