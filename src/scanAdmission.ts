/**
 * How many browser scans the hosted process runs at once. Every one is its own
 * Chromium, on a single replica: past its capacity the edge answers 502 for
 * every call in flight, other callers' included.
 *
 * A slot is held by the tool call, not the HTTP connection, so a caller that
 * hangs up does not free the browser it left running.
 */
import { anonLimitClass, type ToolCall } from './anonGate.js'
import { aiFixLaunchesBrowser } from './contrastPalette.js'
import { scanHtmlNeedsEngine } from './scanHtmlGate.js'

export const SCAN_BUSY_RETRY_AFTER_S = 15

/** Whether this hosted call starts a Chromium. check_install asks the platform API instead. */
export function opensBrowser(call: ToolCall): boolean {
  if (call.name === 'visual_audit') return true
  if (call.name === 'generate_ai_fix') return aiFixLaunchesBrowser(call.args)
  if (call.name === 'check_install' || scanHtmlNeedsEngine([{ method: 'tools/call', params: { name: call.name, arguments: call.args } }])) return false
  return anonLimitClass(call) === 'heavy'
}

export interface Admitted {
  release: () => void
}

export interface Busy {
  busy: string
}

export function createScanSlots(limits: { total: number; perCaller: number }) {
  let running = 0
  const byCaller = new Map<string, number>()

  /** Why the next scan cannot start, or null. `caller` is absent where no one caller can be told apart. */
  const busy = (caller?: string): string | null => {
    const why =
      caller && (byCaller.get(caller) ?? 0) >= limits.perCaller
        ? `${limits.perCaller} page scans are already running for this account or network address, which is the most one caller can run at once`
        : running >= limits.total
          ? `The server is busy: ${limits.total} page scans are already running`
          : null
    return why && `${why}. Retry in ${SCAN_BUSY_RETRY_AFTER_S} seconds.`
  }

  return {
    busy,
    acquire(caller?: string): Admitted | Busy {
      const text = busy(caller)
      if (text) return { busy: text }
      running++
      if (caller) byCaller.set(caller, (byCaller.get(caller) ?? 0) + 1)
      return {
        release: () => {
          running--
          if (!caller) return
          const left = byCaller.get(caller)! - 1
          if (left) byCaller.set(caller, left)
          else byCaller.delete(caller)
        },
      }
    },
  }
}
