import { FontFamily, LineHeight, OverallTheme } from '@/shared/utils/styles'

export type Keybindings = 'none' | 'default' | 'vim' | 'emacs'
export type PdfViewer = 'pdfjs' | 'native'

export type RefProviderSettings = {
  enabled: boolean
  disablePersonalLibrary: boolean
  groups: { id: string }[]
}

export type UserSettings = {
  pdfViewer: PdfViewer
  autoComplete: boolean
  autoPairDelimiters: boolean
  symbolPaletteAutoImport: boolean
  symbolPaletteMathDelimiters: 'auto' | 'dollar' | 'paren' | 'none'
  syntaxValidation: boolean
  previewTabs: boolean
  editorTheme: string
  editorLightTheme: string
  editorDarkTheme: string
  overallTheme: OverallTheme
  mode: Keybindings
  fontSize: number
  fontFamily: FontFamily
  lineHeight: LineHeight
  mathPreview: boolean
  referencePreview: boolean
  referencesSearchMode: 'advanced' | 'simple'
  breadcrumbs: boolean
  editorTabs: boolean
  nonBlinkingCursor: boolean
  darkModePdf: boolean
  floatingMenu: boolean
  zotero: RefProviderSettings
  mendeley: RefProviderSettings
  papers: RefProviderSettings
}
