import i18next, { type TFunction } from 'i18next'

/** Translate targets, A–Z. Names are what the model is told to translate into. */
export const LANGUAGES: string[] = [
  'Albanian',
  'Arabic',
  'Basque',
  'Bengali',
  'Bulgarian',
  'Catalan',
  'Chinese (Simplified)',
  'Chinese (Traditional)',
  'Croatian',
  'Czech',
  'Danish',
  'Dutch',
  'English',
  'Estonian',
  'Filipino',
  'Finnish',
  'French',
  'Galician',
  'German',
  'Greek',
  'Hebrew',
  'Hindi',
  'Hungarian',
  'Indonesian',
  'Italian',
  'Japanese',
  'Korean',
  'Latvian',
  'Lithuanian',
  'Malay',
  'Norwegian',
  'Persian',
  'Polish',
  'Portuguese',
  'Portuguese (Brazil)',
  'Romanian',
  'Russian',
  'Serbian',
  'Slovak',
  'Slovenian',
  'Spanish',
  'Swahili',
  'Swedish',
  'Tamil',
  'Thai',
  'Turkish',
  'Ukrainian',
  'Urdu',
  'Vietnamese',
]

export function localizeLanguage(
  language: string,
  t: TFunction = i18next.t.bind(i18next)
): string {
  switch (language) {
    case 'Albanian':
      return t('ai_assist_lang_sq', 'Albanian')
    case 'Arabic':
      return t('ai_assist_lang_ar', 'Arabic')
    case 'Basque':
      return t('ai_assist_lang_eu', 'Basque')
    case 'Bengali':
      return t('ai_assist_lang_bn', 'Bengali')
    case 'Bulgarian':
      return t('ai_assist_lang_bg', 'Bulgarian')
    case 'Catalan':
      return t('ai_assist_lang_ca', 'Catalan')
    case 'Chinese (Simplified)':
      return t('ai_assist_lang_zh_cn', 'Chinese (Simplified)')
    case 'Chinese (Traditional)':
      return t('ai_assist_lang_zh_tw', 'Chinese (Traditional)')
    case 'Croatian':
      return t('ai_assist_lang_hr', 'Croatian')
    case 'Czech':
      return t('ai_assist_lang_cs', 'Czech')
    case 'Danish':
      return t('ai_assist_lang_da', 'Danish')
    case 'Dutch':
      return t('ai_assist_lang_nl', 'Dutch')
    case 'English':
      return t('ai_assist_lang_en', 'English')
    case 'Estonian':
      return t('ai_assist_lang_et', 'Estonian')
    case 'Filipino':
      return t('ai_assist_lang_fil', 'Filipino')
    case 'Finnish':
      return t('ai_assist_lang_fi', 'Finnish')
    case 'French':
      return t('ai_assist_lang_fr', 'French')
    case 'Galician':
      return t('ai_assist_lang_gl', 'Galician')
    case 'German':
      return t('ai_assist_lang_de', 'German')
    case 'Greek':
      return t('ai_assist_lang_el', 'Greek')
    case 'Hebrew':
      return t('ai_assist_lang_he', 'Hebrew')
    case 'Hindi':
      return t('ai_assist_lang_hi', 'Hindi')
    case 'Hungarian':
      return t('ai_assist_lang_hu', 'Hungarian')
    case 'Indonesian':
      return t('ai_assist_lang_id', 'Indonesian')
    case 'Italian':
      return t('ai_assist_lang_it', 'Italian')
    case 'Japanese':
      return t('ai_assist_lang_ja', 'Japanese')
    case 'Korean':
      return t('ai_assist_lang_ko', 'Korean')
    case 'Latvian':
      return t('ai_assist_lang_lv', 'Latvian')
    case 'Lithuanian':
      return t('ai_assist_lang_lt', 'Lithuanian')
    case 'Malay':
      return t('ai_assist_lang_ms', 'Malay')
    case 'Norwegian':
      return t('ai_assist_lang_no', 'Norwegian')
    case 'Persian':
      return t('ai_assist_lang_fa', 'Persian')
    case 'Polish':
      return t('ai_assist_lang_pl', 'Polish')
    case 'Portuguese':
      return t('ai_assist_lang_pt', 'Portuguese')
    case 'Portuguese (Brazil)':
      return t('ai_assist_lang_pt_br', 'Portuguese (Brazil)')
    case 'Romanian':
      return t('ai_assist_lang_ro', 'Romanian')
    case 'Russian':
      return t('ai_assist_lang_ru', 'Russian')
    case 'Serbian':
      return t('ai_assist_lang_sr', 'Serbian')
    case 'Slovak':
      return t('ai_assist_lang_sk', 'Slovak')
    case 'Slovenian':
      return t('ai_assist_lang_sl', 'Slovenian')
    case 'Spanish':
      return t('ai_assist_lang_es', 'Spanish')
    case 'Swahili':
      return t('ai_assist_lang_sw', 'Swahili')
    case 'Swedish':
      return t('ai_assist_lang_sv', 'Swedish')
    case 'Tamil':
      return t('ai_assist_lang_ta', 'Tamil')
    case 'Thai':
      return t('ai_assist_lang_th', 'Thai')
    case 'Turkish':
      return t('ai_assist_lang_tr', 'Turkish')
    case 'Ukrainian':
      return t('ai_assist_lang_uk', 'Ukrainian')
    case 'Urdu':
      return t('ai_assist_lang_ur', 'Urdu')
    case 'Vietnamese':
      return t('ai_assist_lang_vi', 'Vietnamese')
    default:
      return language
  }
}

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

/**
 * The Translate list: recently used languages first (most recent on top),
 * then every other language A–Z, both filtered by the search text.
 */
export function orderLanguages(
  recent: string[],
  query: string
): { recent: string[]; others: string[] } {
  const needle = fold(query.trim())
  const matches = (language: string) =>
    !needle ||
    fold(language).includes(needle) ||
    fold(localizeLanguage(language)).includes(needle)
  const recentMatches = recent.filter(matches)
  return {
    recent: recentMatches,
    others: LANGUAGES.filter(
      language => !recent.includes(language) && matches(language)
    ),
  }
}
