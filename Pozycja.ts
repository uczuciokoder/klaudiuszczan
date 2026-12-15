// Adapter należący do forum. Moduł nie jest częścią odtwarzacza.
// Umieść obok karalinka-state.d.ts. Nie zmienia zapisu mutsuba_mascot_pose.
import type { KaralinkaElement, KaralinkaState, KaralinkaStockings } from './karalinka-state'

const key = 'mutsuba_mascot_stockings'
let inMemory: KaralinkaStockings = [0, 0]
let lastStored = ''
let storageUnavailable = false

function valid(pair: unknown): pair is KaralinkaStockings {
  return Array.isArray(pair) && pair.length === 2 &&
    pair.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
}

// Wywołaj przed document.body.append(el).
export function restoreStockings(el: KaralinkaElement): void {
  if (!storageUnavailable) {
    try {
      const raw = window.localStorage.getItem(key)
      const value: unknown = raw === null ? null : JSON.parse(raw)
      inMemory = valid(value) ? value : [0, 0]
    } catch (error) {
      if (error instanceof SyntaxError) inMemory = [0, 0]
      else storageUnavailable = true
    }
  }
  lastStored = JSON.stringify(inMemory)
  el.setAttribute('stockings', inMemory.join(','))
}

// W onK3dState przekaż ev.detail. Częste zdarzenia związane z FPS
// i wyborem animacji nie powinny powodować kolejnych zapisów.
export function rememberStockings(state: KaralinkaState): void {
  if (state.status !== 'ready' || !valid(state.stockings)) return
  const next = JSON.stringify(state.stockings)
  if (next === lastStored) return
  lastStored = next
  inMemory = [state.stockings[0], state.stockings[1]]
  if (!storageUnavailable) {
    try { window.localStorage.setItem(key, next) }
    catch { storageUnavailable = true }
  }
}

