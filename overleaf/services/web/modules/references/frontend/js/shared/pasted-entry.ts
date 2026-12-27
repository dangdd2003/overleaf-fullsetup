import type { RawFields } from './format'

export type PastedEntry = {
  type: string
  key: string
  fields: RawFields
  // The text ended or went wrong before the entry was closed
  unclosed?: boolean
}

export type ParseResult = {
  entries: PastedEntry[]
  errors: string[]
}
