import getMeta from '@/utils/meta'
import type { TranslateFn } from './pdf-tool-shared'

export function getSettingLabel(key: string, t: TranslateFn): string {
  switch (key) {
    case 'overallTheme':
      return t('ai_assist_setting_overall_theme', 'Overall Theme')
    case 'editorTheme':
      return t('ai_assist_setting_editor_theme', 'Editor Theme')
    case 'editorLightTheme':
      return t('ai_assist_setting_editor_light_theme', 'Editor Light Theme')
    case 'editorDarkTheme':
      return t('ai_assist_setting_editor_dark_theme', 'Editor Dark Theme')
    case 'darkModePdf':
      return t('ai_assist_setting_dark_mode_pdf', 'Dark Mode PDF')
    case 'fontSize':
      return t('ai_assist_setting_font_size', 'Font Size')
    case 'fontFamily':
      return t('ai_assist_setting_font_family', 'Font Family')
    case 'lineHeight':
      return t('ai_assist_setting_line_spacing', 'Line Spacing')
    case 'compiler':
      return t('ai_assist_setting_compiler_engine', 'Compiler Engine')
    case 'imageName':
      return t('ai_assist_setting_tex_live_version', 'TeX Live Version')
    case 'rootDocPath':
      return t('ai_assist_setting_root_document', 'Root Document')
    case 'rootDocId':
      return t('ai_assist_setting_root_doc_id', 'Root Doc ID')
    case 'draft':
      return t('ai_assist_setting_draft_mode', 'Draft Mode')
    case 'stopOnFirstError':
      return t('ai_assist_setting_stop_on_error', 'Stop on Error')
    case 'mode':
      return t('ai_assist_setting_keybinding_mode', 'Keybinding Mode')
    case 'autoComplete':
      return t('ai_assist_setting_auto_complete', 'Auto-complete')
    case 'autoPairDelimiters':
      return t('ai_assist_setting_auto_close_brackets', 'Auto-close Brackets')
    case 'syntaxValidation':
      return t('ai_assist_setting_syntax_validation', 'Syntax Validation')
    case 'pdfViewer':
      return t('ai_assist_setting_pdf_viewer', 'PDF Viewer')
    case 'mathPreview':
      return t('ai_assist_setting_math_preview', 'Math Preview')
    case 'breadcrumbs':
      return t('ai_assist_setting_breadcrumbs_bar', 'Breadcrumbs Bar')
    case 'editorTabs':
      return t('ai_assist_setting_editor_tabs', 'Editor Tabs')
    case 'spellCheckLanguage':
      return t('ai_assist_setting_spell_check_language', 'Spell-check Language')
    default:
      return key
  }
}

const COMPILERS: Record<string, string> = {
  pdflatex: 'pdfLaTeX',
  latex: 'LaTeX',
  xelatex: 'XeLaTeX',
  lualatex: 'LuaLaTeX',
  phitex: 'PhiTeX',
  typst: 'Typst',
}

const FONTS: Record<string, string> = {
  monaco: 'Monaco / Menlo / Consolas',
  lucida: 'Lucida / Source Code Pro',
  opendyslexicmono: 'OpenDyslexic Mono',
}

/** A setting's value, worded the way the settings window words it. */
export function formatSettingValue(
  key: string,
  value: unknown,
  t: TranslateFn
): string {
  if (typeof value === 'boolean') {
    return value ? t('enabled', 'Enabled') : t('disabled', 'Disabled')
  }
  const raw = String(value ?? '')
  switch (key) {
    case 'compiler':
      return COMPILERS[raw] ?? raw
    case 'imageName':
      return (
        getMeta('ol-imageNames')?.find(image => image.imageName === raw)
          ?.imageDesc ?? raw
      )
    case 'overallTheme':
      if (raw === 'system') return t('system_theme', 'System')
      return raw === 'light' || raw === 'light-'
        ? t('admin_stats_theme_light', 'Light')
        : t('admin_stats_theme_dark', 'Dark')
    case 'editorTheme':
    case 'editorLightTheme':
    case 'editorDarkTheme':
      return raw === 'overleaf' ? 'overleaf light' : raw.replace(/_/g, ' ')
    case 'fontSize':
      return `${raw}px`
    case 'fontFamily':
      return FONTS[raw] ?? raw
    case 'lineHeight':
      if (raw === 'compact') return t('compact', 'Compact')
      if (raw === 'normal') return t('normal', 'Normal')
      return raw === 'wide' || raw === 'spacious' ? t('wide', 'Wide') : raw
    case 'mode':
      if (raw === 'none' || raw === 'default') {
        return t('ai_assist_ws_none', 'None')
      }
      return raw.charAt(0).toUpperCase() + raw.slice(1)
    case 'pdfViewer':
      if (raw === 'native') return t('browser', 'Browser')
      return raw === 'pdfjs' ? t('overleaf', 'Overleaf') : raw
    case 'spellCheckLanguage':
      if (!raw) return t('off', 'Off')
      return (
        getMeta('ol-languages')?.find(language => language.code === raw)
          ?.name ?? raw
      )
    default:
      return raw
  }
}
