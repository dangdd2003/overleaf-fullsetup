export type TypstParam = {
  name: string
  /** Types it takes, as the documentation of Typst names them. */
  types?: string[]
  /** The strings or keywords it takes, as they are written: `"a4"`, `auto`. */
  values?: string[]
  /** Given by its place, not as `name: value`. */
  positional?: true
}

export type TypstName = {
  name: string
  kind: 'function' | 'type' | 'module' | 'constant'
  /** One short sentence, shown next to the list. */
  info?: string
  params?: TypstParam[]
  /** Whether #set and #show take it. */
  element?: true
  /** What follows a dot, such as `calc.abs` or `table.cell`. */
  members?: TypstName[]
}
