export type NameType = 'label' | 'citation' | 'macro'

export type Name = {
  type: NameType
  name: string
  from: number
  to: number
  /** It is the source, such as a \label, and not a reference to it. */
  isDefinition?: boolean
  /** Typst's @name, which can also be a citation. */
  either?: boolean
  /** The file that a Typst document imports the name from. */
  module?: string
  /** Belongs to Typst or to a package, or can't change on its own. */
  isFixed?: boolean
}

export type Target =
  | {
      type: 'label'
      name: string
      path: string
      line: number
      column: number
      kind: 'equation' | 'figure' | 'table' | 'section' | 'other'
      title?: string
      text?: string
      math?: string
      mathLanguage?: 'typst'
      definitions?: string
    }
  | {
      type: 'citation'
      name: string
      path: string
      line: number
      column: number
      author?: string
      title?: string
      year?: string
    }

export type Place = { path: string; line: number; column: number }

export type Usages = {
  files: {
    path: string
    usages: {
      line: number
      column: number
      text: string
      offset: number
      isDefinition: boolean
    }[]
  }[]
  total: number
  fileCount: number
}

export type Problem = {
  type: 'label' | 'citation'
  problem: 'undefined' | 'duplicate'
  name: string
  from: number
  to: number
  path?: string
  line?: number
}

export type Problems = { length: number; problems: Problem[] }

export type Preview = {
  files: {
    docId: string
    path: string
    version: number
    count: number
    edits: { line: number; before: string; after: string }[]
  }[]
  total: number
}

export type RenameResult = {
  renamed: { path: string; count: number }[]
  skipped: { path: string }[]
}
