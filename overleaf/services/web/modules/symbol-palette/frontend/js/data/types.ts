export const SYMBOL_CATEGORIES = [
  { id: 'Greek', translationKey: 'category_greek' },
  { id: 'Arrows', translationKey: 'category_arrows' },
  { id: 'Operators', translationKey: 'category_operators' },
  { id: 'Relations', translationKey: 'category_relations' },
  { id: 'Logic & Sets', translationKey: 'category_logic_and_sets' },
  { id: 'Delimiters & Accents', translationKey: 'category_delimiters_and_accents' },
  { id: 'Templates', translationKey: 'category_templates' },
  { id: 'Dingbats & Teaching', translationKey: 'category_dingbats_and_teaching' },
  { id: 'Phonetics / IPA', translationKey: 'category_phonetics_ipa' },
  { id: 'Text & Misc', translationKey: 'category_text_and_misc' },
] as const

export type SymbolCategory = (typeof SYMBOL_CATEGORIES)[number]['id']

export type SymbolEngine = 'unicode' | 'any'

export type TexAtomClass =
  | 'mathord'
  | 'mathop'
  | 'mathbin'
  | 'mathrel'
  | 'mathopen'
  | 'mathclose'
  | 'mathpunct'
  | 'mathaccent'
  | 'mathfence'
  | 'mathalpha'

export interface SymbolEntry {
  id: string // e.g. "amssymb:varnothing" or "latex:alpha"
  cmd: string // e.g. "\\varnothing"
  snippet?: string // e.g. "\\frac{$1}{$2}"
  katexCmd?: string // e.g. "\\frac{a}{b}" for rendering argument-taking commands/accents in KaTeX
  glyph?: string // Unicode glyph if available, e.g. "∅"
  codepoint?: string // e.g. "U+2205"
  katex: boolean // Validated via katex.__parse + katex.renderToString at build time
  category: SymbolCategory
  texClass?: TexAtomClass
  pkg?: string // Required package, e.g. "amssymb", "stmaryrd"
  engine?: SymbolEngine // 'unicode' for XeLaTeX/LuaLaTeX-only packages (e.g. unicode-math); 'any' otherwise
  safeAutoImport: boolean // False for MnSymbol, fdsymbol, stix, txfonts, unicode-math, etc.
  mode: 'math' | 'text' | 'both'
  name: string // Official English description
  aliases: string[] // Search keywords
  domains?: string[] // Optional discipline tags e.g. ['calculus', 'logic', 'physics']
  tier: 1 | 2 | 3 // 1 = core/frequent STEM, 2 = standard STEM, 3 = specialized
  customMacro?: {
    definition: string
    arity: number
    hasOptionalArg?: boolean
  }
}

/** Legacy payload compatibility for older tests/callers */
export type LegacySymbolPayload = {
  command: string
  character?: string
  package?: string
}

export type SymbolWithCharacter = SymbolEntry | LegacySymbolPayload
