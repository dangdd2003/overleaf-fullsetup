import customLocalStorage from '@/infrastructure/local-storage'
import getMeta from '@/utils/meta'
import type { MaskedEdit } from './edits'
import type { MaskedText } from './masked-text'
import { blockKey } from './preferences'
import { normalizeForCheck } from './semantic'

/**
 * What this browser remembers about the author's answers, across reloads:
 * - accepted changes, so a later suggestion that would undo one (A→B
 *   accepted, then B→A suggested) is not shown: models flip-flop;
 * - how often each change was dismissed, so one dismissed `DISMISS_LIMIT`
 *   times, on any sentence, is not suggested again;
 * - per project, what was dismissed and the text around it, so it stays
 *   dismissed there however the sentence is cut or edited.
 * The blocked list in the settings stays the explicit, editable way to hide one.
 */

export const MEMORY_KEY = 'ai-assist:language-suggestions:answers'
export const DISMISS_LIMIT = 3
const MAX_ACCEPTED = 300
const MAX_DISMISSED = 500
export const DISMISSED_HERE_KEY = 'ai-assist:language-suggestions:dismissed-here'
export const MAX_DISMISSED_HERE = 200
/** How much of the text on each side tells one place from another. */
const AROUND = 16

type Stored = { v: 1; accepted: string[]; dismissed: Array<[string, number]> }

let accepted: string[] | null = null
let acceptedSet: Set<string> | null = null
let dismissed: Map<string, number> | null = null
/** [before, removed, added, after] */
type Change = [string, string, string, string]
let here: Change[] | null = null

function readStored(): Stored | null {
  try {
    const v = customLocalStorage.getItem(MEMORY_KEY) as Stored | null
    return v?.v === 1 ? v : null
  } catch {
    return null
  }
}

function load() {
  if (accepted && dismissed) return
  const stored = readStored()
  accepted = stored && Array.isArray(stored.accepted)
    ? stored.accepted.filter(key => typeof key === 'string')
    : []
  acceptedSet = new Set(accepted)
  dismissed = new Map(
    stored && Array.isArray(stored.dismissed)
      ? stored.dismissed.filter(
          entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number'
        )
      : []
  )
}

function save() {
  try {
    customLocalStorage.setItem(MEMORY_KEY, {
      v: 1,
      accepted: accepted!.slice(-MAX_ACCEPTED),
      dismissed: [...dismissed!].slice(-MAX_DISMISSED),
    } satisfies Stored)
  } catch {}
}

/** For tests, and when another tab changed it. */
export function forgetAnswers() {
  accepted = null
  acceptedSet = null
  dismissed = null
  here = null
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (
      event.key === null ||
      event.key === MEMORY_KEY ||
      event.key.startsWith(DISMISSED_HERE_KEY)
    ) {
      forgetAnswers()
    }
  })
}

export function noteAccepted(edits: MaskedEdit[]) {
  if (edits.length === 0) return
  load()
  for (const edit of edits) {
    const key = blockKey(edit.original, edit.insert)
    accepted = accepted!.filter(other => other !== key)
    accepted.push(key)
  }
  acceptedSet = new Set(accepted)
  save()
}

export function noteDismissed(edits: MaskedEdit[]) {
  if (edits.length === 0) return
  load()
  for (const edit of edits) {
    const key = blockKey(edit.original, edit.insert)
    const count = (dismissed!.get(key) ?? 0) + 1
    dismissed!.delete(key)
    dismissed!.set(key, count)
  }
  save()
}

/** It would undo a change the author accepted. */
export function undoesAccepted(edit: MaskedEdit): boolean {
  load()
  return Boolean(acceptedSet?.has(blockKey(edit.insert, edit.original)))
}

/** The author keeps dismissing this exact change. */
export function dismissedOften(edit: MaskedEdit): boolean {
  load()
  return (dismissed!.get(blockKey(edit.original, edit.insert)) ?? 0) >= DISMISS_LIMIT
}

function hereKey() {
  return `${DISMISSED_HERE_KEY}:${getMeta('ol-project_id') ?? ''}`
}

function dismissals(): Change[] {
  if (here) return here
  let stored: unknown = null
  try {
    stored = customLocalStorage.getItem(hereKey())
  } catch {}
  here = Array.isArray(stored)
    ? stored.filter(
        (entry): entry is Change =>
          Array.isArray(entry) && entry.length === 4 && entry.every(v => typeof v === 'string')
      )
    : []
  return here
}

/**
 * What an edit changes in its sentence, cut down to the characters that
 * differ: the same for any edit with that net result, however wide.
 */
function netChange(masked: MaskedText, edit: MaskedEdit): Change {
  // Placeholders are numbered per sentence, so a different cut renumbers them
  const plain = (text: string) =>
    normalizeForCheck(text.replace(/\[\[([MCRX])\d+\]\]/g, '[[$1]]')).text
  const before = plain(masked.text)
  const after = plain(masked.text.slice(0, edit.from) + edit.insert + masked.text.slice(edit.to))
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) start++
  let end = 0
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++
  }
  return [
    before.slice(Math.max(0, start - AROUND), start),
    before.slice(start, before.length - end),
    after.slice(start, after.length - end),
    before.slice(before.length - end, before.length - end + AROUND),
  ]
}

export function noteDismissedHere(masked: MaskedText, edits: MaskedEdit[]) {
  if (edits.length === 0) return
  here = [...dismissals(), ...edits.map(edit => netChange(masked, edit))].slice(-MAX_DISMISSED_HERE)
  try {
    customLocalStorage.setItem(hereKey(), here)
  } catch {}
}

/** The author dismissed this change at this place in this project. */
export function dismissedHere(masked: MaskedText, edit: MaskedEdit): boolean {
  if (dismissals().length === 0) return false
  const [before, removed, added, after] = netChange(masked, edit)
  return dismissals().some(([wasBefore, wasRemoved, wasAdded, wasAfter]) => {
    if (removed !== wasRemoved || added !== wasAdded) return false
    // A sentence cut elsewhere has less text on one side
    if (!(before.endsWith(wasBefore) || wasBefore.endsWith(before))) return false
    if (!(after.startsWith(wasAfter) || wasAfter.startsWith(after))) return false
    const shared =
      Math.min(before.length, wasBefore.length) + Math.min(after.length, wasAfter.length)
    return shared >= Math.min(AROUND, wasBefore.length + wasAfter.length)
  })
}
