import type { RawFields } from './format'

export type PastedEntry = {
  type: string
  key: string
  fields: RawFields
}

export type ParseResult = {
  entries: PastedEntry[]
  errors: string[]
}
