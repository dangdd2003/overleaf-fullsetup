import { ChangeEvent, ReactNode } from 'react'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormFeedback from '@/shared/components/ol/ol-form-feedback'
import Setting from '@/features/ide-settings/components/setting'
import type { McpHeader } from '../providers/types'
import { MASKED_SECRET } from './admin/types'

/**
 * Settings that hold several values are edited as text, one value per line,
 * so that a whole list can be pasted at once. Commas separate values too.
 */

const DOT = MASKED_SECRET[0]
const SAVED_LINE = new RegExp(`^${MASKED_SECRET} \\((\\d+)\\)$`)
/** A saved key in the text. The server takes it as `••••••••#<index>`. */
const SAVED_KEY = new RegExp(`(${MASKED_SECRET} \\(\\d+\\))`, 'g')

export function splitLines(text: string): string[] {
  const lines = text
    // What is typed next to a saved key is another key
    .replace(SAVED_KEY, '\n$1\n')
    .split(/[\n,]+/)
    .map(line => line.trim())
    .filter(Boolean)
  return [...new Set(lines)]
}

export function keysToText(keys: string[]): string {
  return keys
    .map((key, index) =>
      key === MASKED_SECRET ? `${MASKED_SECRET} (${index + 1})` : key
    )
    .join('\n')
}

export function keysFromText(text: string): string[] {
  return splitLines(text).map(line =>
    line.replace(
      SAVED_LINE,
      (_, number) => `${MASKED_SECRET}#${Number(number) - 1}`
    )
  )
}

/** A saved key that was partly deleted is neither the old key nor a new one. */
export function isBrokenKey(key: string): boolean {
  if (/^\(\d+\)$/.test(key)) return true
  return key.includes(DOT) && !new RegExp(`^${MASKED_SECRET}#\\d+$`).test(key)
}

/** A comma may be part of a header's value, unless another header follows. */
export function splitHeaderLines(text: string): string[] {
  return text
    .split(/\n|,(?=\s*[\w-]+\s*:(?!\/\/))/)
    .map(line => line.trim())
    .filter(Boolean)
}

export function headersToText(headers: McpHeader[]): string {
  return headers.map(({ key, value }) => `${key}: ${value}`).join('\n')
}

export function headersFromText(text: string): McpHeader[] {
  return splitHeaderLines(text).map(line => {
    const colon = line.indexOf(':')
    if (colon === -1) return { key: line, value: '' }
    const value = line.slice(colon + 1).trim()
    // What is typed after a saved value replaces it
    const typed =
      value !== MASKED_SECRET && value.startsWith(MASKED_SECRET)
        ? value.slice(MASKED_SECRET.length).trim()
        : value
    return {
      key: line.slice(0, colon).trim(),
      value: typed !== MASKED_SECRET && typed.includes(DOT) ? '' : typed,
    }
  })
}

export function isBrokenHeader({ key, value }: McpHeader): boolean {
  return !key || !value
}

/** A box for several values, which grows and shrinks with them. */
export function LinesSetting({
  id,
  label,
  description,
  count,
  text,
  placeholder,
  invalid = false,
  error,
  split = splitLines,
  onChange,
}: {
  id: string
  label: string
  description: ReactNode
  /** How many values were understood. */
  count?: string
  text: string
  placeholder: string
  invalid?: boolean
  error?: string
  split?: (text: string) => string[]
  onChange: (text: string) => void
}) {
  return (
    <div>
      <Setting controlId={id} label={label} description={description}>
        {count && <span className="ide-setting-description">{count}</span>}
      </Setting>
      <OLFormControl
        as="textarea"
        id={id}
        size="sm"
        className="web-search-lines"
        rows={Math.max(2, text.split('\n').length)}
        autoComplete="off"
        spellCheck={false}
        isInvalid={invalid || Boolean(error)}
        value={text}
        placeholder={placeholder}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          const { inputType } = event.nativeEvent as InputEvent
          const next = event.target.value
          onChange(
            inputType === 'insertFromPaste' ? split(next).join('\n') : next
          )
        }}
      />
      {error && <OLFormFeedback type="invalid">{error}</OLFormFeedback>}
    </div>
  )
}
