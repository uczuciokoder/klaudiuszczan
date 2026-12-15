/**
 * Reakcje Karalinki na zdarzenia forum. Moduły zgłaszają zdarzenie, a maskotka (ui/mascot.ts)
 * sama decyduje, czy i jaki krótki klip zagrać — bez importu maskotki w każdym module.
 */
export type MascotReaction =
  | 'hide' // ukrycie posta, wątku albo ID
  | 'reply' // wysłana odpowiedź
  | 'thread' // założony wątek
  | 'quoted' // ktoś odpowiedział na mój post
  | 'watch' // wątek dodany do obserwowanych
  | 'report'; // wysłane zgłoszenie

export const MASCOT_REACT_EVENT = 'mutsuba:mascot-react';

export const reactMascot = (kind: MascotReaction): void => {
  window.dispatchEvent(new CustomEvent<MascotReaction>(MASCOT_REACT_EVENT, { detail: kind }));
};
