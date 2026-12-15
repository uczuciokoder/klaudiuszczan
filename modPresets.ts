/**
 * Współdzielone presety czasu i powodów banów używane w panelu /mod/* oraz modalu szybkiego bana.
 */

export interface DurationPreset {
  label: string;
  human: string;
  seconds: number;
}

export const DURATION_PRESETS: ReadonlyArray<DurationPreset> = [
  { label: '1h', human: '1h', seconds: 3600 },
  { label: '6h', human: '6h', seconds: 21600 },
  { label: '12h', human: '12h', seconds: 43200 },
  { label: '1d', human: '1d', seconds: 86400 },
  { label: '3d', human: '3d', seconds: 259200 },
  { label: '1w', human: '1w', seconds: 604800 },
  { label: '30d', human: '30d', seconds: 2592000 },
  { label: 'never', human: 'never', seconds: 0 },
];

export interface ReasonPreset {
  label: string;
  reason: string;
  expires: string;
  appeal: string;
}

export const REASON_PRESETS: ReadonlyArray<ReasonPreset> = [
  { label: 'Atencja', reason: 'atencja; dawanie atencji', expires: '3d', appeal: '1h' },
  { label: 'Avatar', reason: 'avatarciotyzm', expires: '1d', appeal: '1h' },
  { label: 'Białorycerz', reason: 'białorycerz', expires: '7d', appeal: '1h' },
  { label: 'Emotki', reason: 'Twoje emotki lądują gdzie?', expires: '12h', appeal: '1h' },
  { label: 'Fem', reason: 'fematencja', expires: '1w', appeal: '1h' },
  { label: 'Forsowanie', reason: 'forsowanie', expires: '3d', appeal: '1h' },
  { label: 'Implikator', reason: 'implikator', expires: '6h', appeal: '1h' },
  { label: 'Napływ', reason: 'napływ', expires: '1d', appeal: '1h' },
  { label: 'Normal', reason: 'normalciotyzm', expires: '1d', appeal: '1h' },
  { label: 'Proxy', reason: 'proxy', expires: '30d', appeal: 'never' },
  { label: 'Raid', reason: 'raid', expires: '12h', appeal: 'never' },
  { label: 'Rak', reason: 'rak', expires: '3d', appeal: '1h' },
  { label: 'Ruchający', reason: 'ruchający rak', expires: '1w', appeal: '1h' },
  { label: 'Spam', reason: 'spam', expires: '6h', appeal: 'never' },
  { label: 'TikTok', reason: 'tiktoczki', expires: '6h', appeal: 'never' },
  { label: 'Discord', reason: 'Discord ->', expires: '3d', appeal: '1h' },
  { label: 'Wykop', reason: 'Wykop ->', expires: '3d', appeal: '1h' },
  { label: '/fz/', reason: '/fz/ ->', expires: '1d', appeal: '1h' },
  { label: '/g/', reason: '/g/ ->', expires: '1h', appeal: '1s' },
  { label: '/p/', reason: '/p/ ->', expires: '12h', appeal: '1h' },
  { label: '/s/', reason: '/s/ ->', expires: '1h', appeal: '1s' },
];
