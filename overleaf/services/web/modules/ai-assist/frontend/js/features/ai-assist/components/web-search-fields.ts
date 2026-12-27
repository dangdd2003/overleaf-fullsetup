import type { TFunction } from 'i18next'
import type { WebSearchProviderType } from '../providers/types'
import {
  checkOption,
  checkUrl,
  WEB_SEARCH_FORMATS,
  WEB_SEARCH_URLS,
} from '../../../../../shared/web-search-formats.mjs'

/**
 * Every option of every web search provider, as data: what a field is called,
 * which control it has and when it applies. The form, reading a saved
 * configuration and building one to save all follow from this list, so adding
 * an option means adding one entry here (and its server side).
 */

export type FieldValue = string | boolean
export type SectionValues = Record<string, FieldValue>
type Choice = { value: string; label: string }

type FieldBase = {
  key: string
  label: string
  description: string
  /** A field that does not apply is not shown, and not saved. */
  when?: (values: SectionValues) => boolean
}

export type WebSearchField = FieldBase &
  (
    | {
        kind: 'number'
        min: number
        max?: number
        placeholder: string
        /** Whole numbers only, unless set. */
        decimals?: boolean
      }
    | { kind: 'text'; placeholder: string; wide?: boolean }
    /** Several values, one per line. Commas separate them too. */
    | { kind: 'list'; placeholder: string; separator: 'comma' | 'space' }
    /** `defaultOn`: the API has it on, so only turning it off is saved. */
    | { kind: 'toggle'; defaultOn?: boolean }
    /** The '' choice is the API's default and is not saved. */
    | { kind: 'select'; options: Choice[]; stores?: 'number' | 'list' }
    | { kind: 'date' }
  )

export type WebSearchTab = 'connection' | 'search' | 'read'

export type WebSearchSection = {
  provider?: WebSearchProviderType
  tab: WebSearchTab
  /** Where the options live in the provider's configuration, null for its root. */
  configKey: 'search' | 'scrape' | 'extract' | 'read' | null
  description?: string
  groups: { title: string; fields: WebSearchField[] }[]
}

/** The countries Tavily's Search API can boost, as its reference lists them. */
const TAVILY_COUNTRIES =
  'afghanistan,albania,algeria,andorra,angola,argentina,armenia,australia,austria,azerbaijan,bahamas,bahrain,bangladesh,barbados,belarus,belgium,belize,benin,bhutan,bolivia,bosnia and herzegovina,botswana,brazil,brunei,bulgaria,burkina faso,burundi,cambodia,cameroon,canada,cape verde,central african republic,chad,chile,china,colombia,comoros,congo,costa rica,croatia,cuba,cyprus,czech republic,denmark,djibouti,dominican republic,ecuador,egypt,el salvador,equatorial guinea,eritrea,estonia,ethiopia,fiji,finland,france,gabon,gambia,georgia,germany,ghana,greece,guatemala,guinea,haiti,honduras,hungary,iceland,india,indonesia,iran,iraq,ireland,israel,italy,jamaica,japan,jordan,kazakhstan,kenya,kuwait,kyrgyzstan,latvia,lebanon,lesotho,liberia,libya,liechtenstein,lithuania,luxembourg,madagascar,malawi,malaysia,maldives,mali,malta,mauritania,mauritius,mexico,moldova,monaco,mongolia,montenegro,morocco,mozambique,myanmar,namibia,nepal,netherlands,new zealand,nicaragua,niger,nigeria,north korea,north macedonia,norway,oman,pakistan,panama,papua new guinea,paraguay,peru,philippines,poland,portugal,qatar,romania,russia,rwanda,saudi arabia,senegal,serbia,singapore,slovakia,slovenia,somalia,south africa,south korea,south sudan,spain,sri lanka,sudan,sweden,switzerland,syria,taiwan,tajikistan,tanzania,thailand,togo,trinidad and tobago,tunisia,turkey,turkmenistan,uganda,ukraine,united arab emirates,united kingdom,united states,uruguay,uzbekistan,venezuela,vietnam,yemen,zambia,zimbabwe'.split(
    ','
  )

const EXA_SECTIONS =
  'header, navigation, banner, body, sidebar, footer, metadata'

export function webSearchSections(
  t: TFunction,
  type: WebSearchProviderType
): WebSearchSection[] {
  return providerSections(t, type).map(section => ({
    ...section,
    provider: type,
  }))
}

function providerSections(
  t: TFunction,
  type: WebSearchProviderType
): WebSearchSection[] {
  // ---- choices, groups and fields that several providers share ----

  const opt = (value: string, label: string): Choice => ({ value, label })
  const byDefault = opt('', t('ai_assist_ws_opt_default', 'Default'))
  const offByDefault = opt('', t('ai_assist_ws_opt_off_default', 'Off (default)'))
  const autoByDefault = opt(
    '',
    t('ai_assist_ws_opt_auto_default', 'Auto (default)')
  )
  const keepByDefault = opt(
    '',
    t('ai_assist_ws_opt_keep_default', 'Keep (default)')
  )
  const anyTime = opt(
    '',
    t('ai_assist_ws_opt_any_time_default', 'Any time (default)')
  )
  const pastHour = opt('hour', t('ai_assist_ws_opt_past_hour', 'Past hour'))
  const pastDays = [
    opt('day', t('ai_assist_ws_opt_past_day', 'Past day')),
    opt('week', t('ai_assist_ws_opt_past_week', 'Past week')),
    opt('month', t('ai_assist_ws_opt_past_month', 'Past month')),
    opt('year', t('ai_assist_ws_opt_past_year', 'Past year')),
  ]
  const lengths = [
    opt('', t('ai_assist_ws_opt_medium_default', 'Medium (default)')),
    opt('short', t('ai_assist_ws_opt_short', 'Short')),
    opt('long', t('ai_assist_ws_opt_long', 'Long')),
  ]
  const textOnly = opt('text', t('ai_assist_ws_opt_text_only', 'Text only'))
  const remove = opt('none', t('ai_assist_remove', 'Remove'))
  const none = t('ai_assist_ws_none', 'None')
  const unlimited = t('ai_assist_ws_unlimited', 'Unlimited')

  const groups = {
    essentials: t('ai_assist_ws_group_essentials', 'Essentials'),
    parameters: t('ai_assist_ws_group_search_parameters', 'Search parameters'),
    content: t('ai_assist_ws_group_content', 'Content'),
    selection: t('ai_assist_ws_group_content_selection', 'Content selection'),
    dates: t('ai_assist_ws_group_dates', 'Dates'),
    region: t('ai_assist_ws_group_region_language', 'Region and language'),
    domains: t('ai_assist_ws_group_domains', 'Domains'),
    media: t('ai_assist_ws_group_media', 'Media'),
    timing: t('ai_assist_ws_group_timing_cache', 'Timing & cache'),
    browser: t('ai_assist_ws_group_browser', 'Browser'),
    advanced: t('ai_assist_ws_group_advanced', 'Advanced'),
  }

  const searchDescription = t(
    'ai_assist_ws_api_search_desc',
    'Used for every web_search. Blank fields use the default each one names.'
  )
  const readDescription = t(
    'ai_assist_ws_api_read_page_desc',
    'Used when web_fetch reads a page.'
  )

  const maxResults = (max: number, initial = max): WebSearchField => ({
    key: 'maxResults',
    kind: 'number',
    label: t('ai_assist_ws_max_results', 'Max results'),
    description: t(
      'ai_assist_ws_max_results_range_desc',
      'Results per search, from 1 to __max__. Default __default__.',
      { max, default: initial }
    ),
    min: 1,
    max,
    placeholder: String(initial),
  })
  const includeDomains: WebSearchField = {
    key: 'includeDomains',
    kind: 'list',
    separator: 'space',
    label: t('ai_assist_ws_only_these_domains', 'Only these domains'),
    description: t(
      'ai_assist_ws_only_these_domains_desc',
      'Return results from these domains, separated by commas.'
    ),
    placeholder: 'arxiv.org, ctan.org',
  }
  const excludeDomains: WebSearchField = {
    key: 'excludeDomains',
    kind: 'list',
    separator: 'space',
    label: t('ai_assist_ws_never_these_domains', 'Never these domains'),
    description: t(
      'ai_assist_ws_never_these_domains_desc',
      'Leave out results from these domains, separated by commas.'
    ),
    placeholder: 'pinterest.com',
  }
  const country = (description: string, placeholder = 'us'): WebSearchField => ({
    key: 'country',
    kind: 'text',
    label: t('ai_assist_ws_country', 'Country'),
    description,
    placeholder,
  })
  const language = (description: string): WebSearchField => ({
    key: 'language',
    kind: 'text',
    label: t('ai_assist_ws_language', 'Language'),
    description,
    placeholder: 'en',
  })
  const location = (
    description: string,
    placeholder: string
  ): WebSearchField => ({
    key: 'location',
    kind: 'text',
    wide: true,
    label: t('ai_assist_ws_location', 'Location'),
    description,
    placeholder,
  })
  const safeSearch: WebSearchField = {
    key: 'safeSearch',
    kind: 'toggle',
    label: t('ai_assist_ws_safe_search', 'Safe search'),
    description: t(
      'ai_assist_ws_safe_search_off_desc',
      'Filter out explicit results. Off by default.'
    ),
  }
  const timeRange = (
    options: Choice[],
    key = 'timeRange'
  ): WebSearchField => ({
    key,
    kind: 'select',
    label: t('ai_assist_ws_time_range', 'Time range'),
    description: t(
      'ai_assist_ws_time_range_desc',
      'Only results from this window.'
    ),
    options: [anyTime, ...options],
  })
  const startDate: WebSearchField = {
    key: 'startDate',
    kind: 'date',
    label: t('ai_assist_ws_tavily_start_date', 'Start date'),
    description: t(
      'ai_assist_ws_tavily_start_date_desc',
      'Only results published or updated after this date.'
    ),
  }
  const endDate: WebSearchField = {
    key: 'endDate',
    kind: 'date',
    label: t('ai_assist_ws_tavily_end_date', 'End date'),
    description: t(
      'ai_assist_ws_tavily_end_date_desc',
      'Only results published or updated before this date.'
    ),
  }
  const noDates = (values: SectionValues) =>
    !values.startDate && !values.endDate
  const seconds = (
    key: string,
    min: number,
    max: number,
    placeholder: string,
    decimals = false
  ): WebSearchField => ({
    key,
    kind: 'number',
    label: t('ai_assist_ws_timeout', 'Timeout'),
    description: t(
      'ai_assist_ws_timeout_seconds_range_desc',
      'Seconds to wait for an answer, from __min__ to __max__.',
      { min, max }
    ),
    min,
    max,
    placeholder,
    decimals,
  })
  const cacheHours: WebSearchField = {
    key: 'maxAgeHours',
    kind: 'number',
    label: t('ai_assist_ws_max_cache_age', 'Max cache age'),
    description: t(
      'ai_assist_ws_cache_age_hours_desc',
      'Hours a cached copy may be old, up to 720. 0 always reads the page live, -1 uses cached copies only.'
    ),
    min: -1,
    max: 720,
    placeholder: t('ai_assist_ws_auto', 'Auto'),
  }
  const pageCharacters = (min: number, max: number) => ({
    kind: 'number' as const,
    label: t('ai_assist_ws_max_chars_per_page', 'Max characters per page'),
    description: t(
      'ai_assist_ws_page_characters_range_desc',
      'Most characters to keep of each page, from __min__ to __max__.',
      { min, max }
    ),
    min,
    max,
    placeholder: unlimited,
  })
  const highlights: WebSearchField = {
    key: 'highlights',
    kind: 'toggle',
    label: t('ai_assist_ws_firecrawl_highlights', 'Highlights'),
    description: t(
      'ai_assist_ws_highlights_desc',
      'Use the passages that match the search as snippets.'
    ),
  }
  const highlightCharacters = (
    max: number,
    when: (values: SectionValues) => boolean
  ): WebSearchField => ({
    key: 'highlightCharacters',
    kind: 'number',
    label: t('ai_assist_ws_highlight_length', 'Highlight length'),
    description: t(
      'ai_assist_ws_highlight_length_desc',
      'Most characters of highlights per page, from 100 to __max__.',
      { max }
    ),
    min: 100,
    max,
    placeholder: t('ai_assist_ws_auto', 'Auto'),
    when,
  })
  const targetSelector: WebSearchField = {
    key: 'targetSelector',
    kind: 'text',
    wide: true,
    label: t('ai_assist_ws_read_only', 'Read only'),
    description: t(
      'ai_assist_ws_read_only_desc',
      'CSS selectors of the parts to extract, such as main or article.'
    ),
    placeholder: 'main, article',
  }
  const removeSelector: WebSearchField = {
    key: 'removeSelector',
    kind: 'text',
    wide: true,
    label: t('ai_assist_remove', 'Remove'),
    description: t(
      'ai_assist_ws_jina_remove_selector_desc',
      'CSS selectors of the parts to strip, such as nav or footer.'
    ),
    placeholder: 'nav, footer, .sidebar',
  }
  const waitForSelector: WebSearchField = {
    key: 'waitForSelector',
    kind: 'text',
    wide: true,
    label: t('ai_assist_ws_wait_for', 'Wait for'),
    description: t(
      'ai_assist_ws_jina_wait_for_desc',
      'CSS selectors to wait for before reading the page.'
    ),
    placeholder: '#content',
  }
  const readWhen = (key: string, options: Choice[]): WebSearchField => ({
    key,
    kind: 'select',
    label: t('ai_assist_ws_read_when', 'Read the page when'),
    description: t(
      'ai_assist_ws_read_when_desc',
      'Waiting longer is slower, but catches content that loads late.'
    ),
    options: [autoByDefault, ...options],
  })
  const htmlReady = t('ai_assist_ws_opt_html_ready', 'Its HTML is ready')
  const allLoaded = t('ai_assist_ws_opt_all_loaded', 'Everything has loaded')
  const iframes: WebSearchField = {
    key: 'withIframe',
    kind: 'toggle',
    label: t('ai_assist_ws_include_iframes', 'Include iframes'),
    description: t(
      'ai_assist_ws_include_iframes_desc',
      'Also extract content inside iframes.'
    ),
  }
  const shadowDom: WebSearchField = {
    key: 'withShadowDom',
    kind: 'toggle',
    label: t('ai_assist_ws_include_shadow_dom', 'Include Shadow DOM'),
    description: t(
      'ai_assist_ws_include_shadow_dom_desc',
      'Also extract content inside Shadow DOM.'
    ),
  }
  const processing = (description: string): WebSearchField => ({
    key: 'respondWith',
    kind: 'select',
    label: t('ai_assist_ws_processing', 'Processing'),
    description,
    options: [byDefault, opt('readerlm-v2', 'ReaderLM-v2')],
  })
  const locale: WebSearchField = {
    key: 'locale',
    kind: 'text',
    label: t('ai_assist_ws_browser_locale', 'Browser locale'),
    description: t(
      'ai_assist_ws_browser_locale_desc',
      'The locale the page is read in, such as en-US.'
    ),
    placeholder: 'en-US',
  }

  // ---- the options of each provider ----

  switch (type) {
    case 'searxng':
      return [
        {
          tab: 'search',
          configKey: null,
          description: searchDescription,
          groups: [
            {
              title: groups.parameters,
              fields: [
                {
                  key: 'defaultCategories',
                  kind: 'text',
                  wide: true,
                  label: t(
                    'ai_assist_ws_searxng_default_categories',
                    'Default categories'
                  ),
                  description: t(
                    'ai_assist_ws_searxng_default_categories_desc',
                    'Used when the assistant does not pick any, separated by commas.'
                  ),
                  placeholder: 'general, science',
                },
                {
                  key: 'engines',
                  kind: 'text',
                  wide: true,
                  label: t('ai_assist_ws_searxng_engines', 'Engines'),
                  description: t(
                    'ai_assist_ws_searxng_engines_desc',
                    "Search only these engines, separated by commas. Blank keeps the instance's own choice."
                  ),
                  placeholder: 'google, arxiv',
                },
                {
                  key: 'defaultLanguage',
                  kind: 'text',
                  label: t(
                    'ai_assist_ws_searxng_default_language',
                    'Default language'
                  ),
                  description: t(
                    'ai_assist_ws_searxng_default_language_desc',
                    'A language code such as en, or all. Used when the assistant does not pick one.'
                  ),
                  placeholder: 'en',
                },
                {
                  key: 'timeRange',
                  kind: 'select',
                  label: t('ai_assist_ws_time_range', 'Time range'),
                  description: t(
                    'ai_assist_ws_searxng_time_range_desc',
                    'Only results from this window, on engines that support it.'
                  ),
                  options: [anyTime, ...pastDays],
                },
                {
                  key: 'safeSearch',
                  kind: 'select',
                  stores: 'number',
                  label: t('ai_assist_ws_safe_search', 'Safe search'),
                  description: t(
                    'ai_assist_ws_searxng_safe_search_desc',
                    'Filter explicit results, on engines that support it.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_instance_default', 'Instance default')
                    ),
                    opt('0', t('ai_assist_ws_opt_off', 'Off')),
                    opt('1', t('ai_assist_ws_opt_moderate', 'Moderate')),
                    opt('2', t('ai_assist_ws_opt_strict', 'Strict')),
                  ],
                },
              ],
            },
          ],
        },
      ]

    case 'ollama':
      return [
        {
          tab: 'search',
          configKey: null,
          description: searchDescription,
          groups: [{ title: groups.parameters, fields: [maxResults(10)] }],
        },
      ]

    case 'websearchapi':
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: t(
            'ai_assist_ws_websearchapi_search_api_desc',
            'Used for every web_search. Blank fields use the default each one names, and a filter the assistant sets for one search wins over yours.'
          ),
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(100),
                {
                  key: 'sortBy',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_websearchapi_sort_by',
                    'Sort results by'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_sort_by_desc',
                    'Most relevant first, or newest first.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_relevance_default',
                        'Relevance (default)'
                      )
                    ),
                    opt('date', t('ai_assist_ws_opt_date', 'Date')),
                  ],
                },
                timeRange([pastHour, ...pastDays], 'timeframe'),
                safeSearch,
              ],
            },
            {
              title: groups.content,
              fields: [
                {
                  key: 'includeContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_include_content_desc',
                    "Extract each result's main text and choose snippets from it. 2 provider credits per search instead of 1."
                  ),
                },
                {
                  key: 'contentLength',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_websearchapi_content_length',
                    'Content length'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_content_length_desc',
                    'How much text to extract from each result.'
                  ),
                  options: lengths,
                  when: values => values.includeContent === true,
                },
                {
                  key: 'includeAnswer',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_generate_answer',
                    'Generate an answer'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_generate_answer_desc',
                    'Add an AI-written answer based on the results. +1 provider credit per search.'
                  ),
                },
                {
                  key: 'answerLength',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_websearchapi_answer_length',
                    'Answer length'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_answer_length_desc',
                    'How long the generated answer is.'
                  ),
                  options: lengths,
                  when: values => values.includeAnswer === true,
                },
              ],
            },
            {
              title: groups.region,
              fields: [
                country(
                  t(
                    'ai_assist_ws_websearchapi_country_desc',
                    'Two-letter country code for results, such as us, uk or ca. Default us.'
                  )
                ),
                language(
                  t(
                    'ai_assist_ws_websearchapi_language_desc',
                    'Two-letter language code for results, such as en, fr or es. Default en.'
                  )
                ),
              ],
            },
            {
              title: groups.domains,
              fields: [
                includeDomains,
                excludeDomains,
                {
                  key: 'siteSearch',
                  kind: 'text',
                  wide: true,
                  label: t(
                    'ai_assist_ws_websearchapi_only_this_site',
                    'Only this site'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_only_this_site_desc',
                    'Search a single website only.'
                  ),
                  placeholder: 'ctan.org',
                },
              ],
            },
            {
              title: groups.advanced,
              fields: [
                {
                  key: 'exactTerms',
                  kind: 'text',
                  wide: true,
                  label: t(
                    'ai_assist_ws_websearchapi_exact_phrase',
                    'Exact phrase'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_exact_phrase_desc',
                    'Only pages containing this exact word or phrase.'
                  ),
                  placeholder: 'LaTeX',
                },
                {
                  key: 'excludeTerms',
                  kind: 'text',
                  wide: true,
                  label: t(
                    'ai_assist_ws_websearchapi_without_words',
                    'Without words'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_without_words_desc',
                    'Leave out pages containing these words.'
                  ),
                  placeholder: 'forum',
                },
                {
                  key: 'fileType',
                  kind: 'text',
                  label: t('ai_assist_ws_websearchapi_file_type', 'File type'),
                  description: t(
                    'ai_assist_ws_websearchapi_file_type_desc',
                    'Only files of this type, such as pdf.'
                  ),
                  placeholder: 'pdf',
                },
              ],
            },
          ],
        },
        {
          tab: 'read',
          configKey: 'scrape',
          description: readDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                {
                  key: 'method',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_websearchapi_method',
                    'Loading method'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_method_desc',
                    'Auto opens a browser only when a page comes back empty. A browser runs JavaScript and costs more provider credits.'
                  ),
                  options: [
                    autoByDefault,
                    opt(
                      'no-browser',
                      t('ai_assist_ws_opt_no_browser', 'Without a browser')
                    ),
                    opt('browser', t('ai_assist_ws_opt_browser', 'Browser')),
                  ],
                },
                {
                  key: 'engine',
                  kind: 'select',
                  label: t('ai_assist_ws_engine', 'Engine'),
                  description: t(
                    'ai_assist_ws_websearchapi_engine_desc',
                    "Direct reads the page's HTML (1 provider credit). Browser runs the page's JavaScript first (2 provider credits). Cloudflare uses Cloudflare's browser rendering."
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_direct_default', 'Direct (default)')
                    ),
                    opt('browser', t('ai_assist_ws_opt_browser', 'Browser')),
                    opt(
                      'cf-browser-rendering',
                      t('ai_assist_ws_opt_cloudflare', 'Cloudflare')
                    ),
                  ],
                },
                {
                  key: 'tokenBudget',
                  kind: 'number',
                  label: t('ai_assist_ws_token_budget', 'Token budget'),
                  description: t(
                    'ai_assist_ws_websearchapi_token_budget_desc',
                    'Most tokens a page may return, from 100 to 1000000.'
                  ),
                  min: 100,
                  max: 1_000_000,
                  placeholder: none,
                },
              ],
            },
            {
              title: groups.timing,
              fields: [
                seconds('timeout', 5, 120, '10'),
                readWhen('waitUntil', [
                  opt('domcontentloaded', htmlReady),
                  opt('load', allLoaded),
                  opt(
                    'networkidle2',
                    t(
                      'ai_assist_ws_opt_network_almost_idle',
                      'The network is almost idle'
                    )
                  ),
                  opt(
                    'networkidle0',
                    t('ai_assist_ws_opt_network_idle', 'The network is idle')
                  ),
                ]),
                {
                  key: 'waitMs',
                  kind: 'number',
                  label: t('ai_assist_ws_extra_wait', 'Extra wait'),
                  description: t(
                    'ai_assist_ws_extra_wait_desc',
                    'Milliseconds to wait after the page has loaded, up to __max__.',
                    { max: 35_000 }
                  ),
                  min: 0,
                  max: 35_000,
                  placeholder: '0',
                },
                waitForSelector,
                {
                  key: 'noCache',
                  kind: 'toggle',
                  label: t('ai_assist_ws_bypass_cache', 'Bypass cache'),
                  description: t(
                    'ai_assist_ws_websearchapi_bypass_cache_desc',
                    "Always read a fresh copy instead of WebSearchAPI.ai's cached one."
                  ),
                },
              ],
            },
            {
              title: groups.selection,
              fields: [targetSelector, removeSelector, iframes, shadowDom],
            },
            {
              title: groups.media,
              fields: [
                {
                  key: 'retainImages',
                  kind: 'select',
                  label: t('ai_assist_ws_images', 'Images'),
                  description: t(
                    'ai_assist_ws_websearchapi_images_desc',
                    'Keep images in the page text, or remove them all.'
                  ),
                  options: [
                    byDefault,
                    opt('all', t('ai_assist_ws_opt_keep', 'Keep')),
                    remove,
                  ],
                },
                {
                  key: 'withGeneratedAlt',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_generate_image_descriptions',
                    'Generate image descriptions'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_generated_alt_desc',
                    'Describe images with AI-written alt text. +1 provider credit per page.'
                  ),
                },
              ],
            },
            {
              title: groups.browser,
              fields: [
                {
                  key: 'device',
                  kind: 'select',
                  label: t('ai_assist_ws_device', 'Device'),
                  description: t(
                    'ai_assist_ws_device_desc',
                    'The kind of device pages are read as.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_desktop_default', 'Desktop (default)')
                    ),
                    opt('mobile', t('ai_assist_ws_firecrawl_mobile', 'Mobile')),
                    opt('tablet', t('ai_assist_ws_opt_tablet', 'Tablet')),
                  ],
                },
                {
                  key: 'blockResources',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t(
                    'ai_assist_ws_websearchapi_block_resources',
                    'Skip images, styles and fonts'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_block_resources_desc',
                    'Pages load faster without them. On by default.'
                  ),
                },
                locale,
                {
                  key: 'proxy',
                  kind: 'text',
                  label: t('ai_assist_ws_proxy_location', 'Proxy location'),
                  description: t(
                    'ai_assist_ws_proxy_country_desc',
                    'Two-letter code of the country pages are read from, such as us.'
                  ),
                  placeholder: 'us',
                },
                {
                  key: 'premiumProxy',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_websearchapi_premium_proxy',
                    'Premium proxy'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_premium_proxy_desc',
                    'Read pages through home and mobile addresses, which are blocked less often. Costs more provider credits.'
                  ),
                },
                {
                  key: 'proxyRegion',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_websearchapi_proxy_region',
                    'Proxy region'
                  ),
                  description: t(
                    'ai_assist_ws_websearchapi_proxy_region_desc',
                    'The continent pages are read from.'
                  ),
                  options: [
                    opt('', t('ai_assist_ws_opt_any_default', 'Any (default)')),
                    opt('africa', t('ai_assist_ws_opt_africa', 'Africa')),
                    opt('asia', t('ai_assist_ws_opt_asia', 'Asia')),
                    opt('europe', t('ai_assist_ws_opt_europe', 'Europe')),
                    opt(
                      'northamerica',
                      t('ai_assist_ws_opt_north_america', 'North America')
                    ),
                    opt('oceania', t('ai_assist_ws_opt_oceania', 'Oceania')),
                    opt(
                      'southamerica',
                      t('ai_assist_ws_opt_south_america', 'South America')
                    ),
                  ],
                  when: values => values.premiumProxy === true,
                },
              ],
            },
            {
              title: groups.advanced,
              fields: [
                processing(
                  t(
                    'ai_assist_ws_websearchapi_processing_desc',
                    'ReaderLM-v2 converts pages with an enhanced model.'
                  )
                ),
                {
                  key: 'dnt',
                  kind: 'toggle',
                  label: t('ai_assist_ws_do_not_track', 'Do Not Track'),
                  description: t(
                    'ai_assist_ws_websearchapi_dnt_desc',
                    'Send the Do Not Track header.'
                  ),
                },
              ],
            },
          ],
        },
      ]

    case 'tavily': {
      const quick = (values: SectionValues) =>
        values.searchDepth === 'fast' || values.searchDepth === 'ultra-fast'
      const publishedDates: WebSearchField = {
        key: 'includePublishedDate',
        kind: 'toggle',
        label: t(
          'ai_assist_ws_tavily_include_published_dates',
          'Include published dates'
        ),
        description: t(
          'ai_assist_ws_tavily_include_published_dates_desc',
          'Show when each result was published or last updated.'
        ),
      }
      return [
        {
          tab: 'connection',
          configKey: null,
          groups: [
            {
              title: groups.advanced,
              fields: [
                {
                  key: 'projectId',
                  kind: 'text',
                  wide: true,
                  label: t('ai_assist_ws_tavily_project_id', 'Project ID'),
                  description: t(
                    'ai_assist_ws_tavily_project_id_desc',
                    'Files usage under this Tavily project.'
                  ),
                  placeholder: none,
                },
              ],
            },
          ],
        },
        {
          tab: 'search',
          configKey: 'search',
          description: t(
            'ai_assist_ws_tavily_search_api_desc',
            'Used for every web_search. Blank fields use the default each one names, and a time filter the assistant sets for one search wins over yours.'
          ),
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(20),
                {
                  key: 'searchDepth',
                  kind: 'select',
                  label: t('ai_assist_ws_tavily_search_depth', 'Search depth'),
                  description: t(
                    'ai_assist_ws_tavily_search_depth_desc',
                    'Advanced is the most relevant and costs 2 provider credits; the others cost 1.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_basic_default', 'Basic (default)')
                    ),
                    opt('advanced', t('ai_assist_ws_opt_advanced', 'Advanced')),
                    opt('fast', t('ai_assist_ws_opt_fast', 'Fast')),
                    opt(
                      'ultra-fast',
                      t('ai_assist_ws_opt_ultra_fast', 'Ultra-fast')
                    ),
                  ],
                },
                {
                  key: 'chunksPerSource',
                  kind: 'select',
                  stores: 'number',
                  label: t(
                    'ai_assist_ws_tavily_snippets_per_result',
                    'Snippets per result'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_snippets_per_result_desc',
                    'How many short passages each result brings back.'
                  ),
                  options: [
                    opt('', t('ai_assist_ws_opt_3_default', '3 (default)')),
                    opt('2', '2'),
                    opt('1', '1'),
                  ],
                  when: values => values.searchDepth !== 'ultra-fast',
                },
                {
                  key: 'topic',
                  kind: 'select',
                  label: t('ai_assist_ws_tavily_topic', 'Topic'),
                  description: t(
                    'ai_assist_ws_tavily_topic_desc',
                    'News and finance search mainstream news and financial sources.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_general_default', 'General (default)')
                    ),
                    opt('news', t('ai_assist_ws_opt_news', 'News')),
                    opt('finance', t('ai_assist_ws_opt_finance', 'Finance')),
                  ],
                },
                {
                  key: 'autoParameters',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_tavily_auto_parameters',
                    'Auto parameters'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_auto_parameters_desc',
                    'Let Tavily tune the search to each query, which can cost 2 provider credits.'
                  ),
                },
                {
                  key: 'exactMatch',
                  kind: 'toggle',
                  label: t('ai_assist_ws_tavily_exact_match', 'Exact match'),
                  description: t(
                    'ai_assist_ws_tavily_exact_match_desc',
                    'Only return results containing the quoted phrases of a query.'
                  ),
                },
              ],
            },
            {
              title: groups.content,
              fields: [
                {
                  key: 'includeAnswer',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_generate_answer',
                    'Generate an answer'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_generate_answer_desc',
                    'Add an AI-written answer based on the results.'
                  ),
                  options: [
                    offByDefault,
                    opt('basic', t('ai_assist_ws_opt_basic', 'Basic')),
                    opt('advanced', t('ai_assist_ws_opt_advanced', 'Advanced')),
                  ],
                },
                {
                  key: 'includeRawContent',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_include_content_desc',
                    "Get each result's full page text and choose snippets from it."
                  ),
                  options: [
                    offByDefault,
                    opt('markdown', t('ai_assist_ws_opt_markdown', 'Markdown')),
                    opt('text', t('ai_assist_ws_opt_plain_text', 'Plain text')),
                  ],
                },
                cacheHours,
              ],
            },
            {
              title: groups.dates,
              fields: [
                {
                  key: 'timeRange',
                  kind: 'select',
                  label: t('ai_assist_ws_time_range', 'Time range'),
                  description: t(
                    'ai_assist_ws_tavily_time_range_desc',
                    'Only results published or updated in this window.'
                  ),
                  options: [anyTime, ...pastDays],
                },
                startDate,
                endDate,
                publishedDates,
                {
                  key: 'filterByPublishedDate',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_tavily_drop_undated',
                    'Drop undated results'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_drop_undated_desc',
                    'Remove results outside the date window, including ones with no date.'
                  ),
                },
              ],
            },
            {
              title: groups.region,
              fields: [
                {
                  key: 'country',
                  kind: 'select',
                  label: t('ai_assist_ws_country', 'Country'),
                  description: t(
                    'ai_assist_ws_tavily_country_desc',
                    'Boost results from this country.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_none_default', 'None (default)')
                    ),
                    ...TAVILY_COUNTRIES.map(name =>
                      opt(
                        name,
                        name.replace(/\b\w/g, letter => letter.toUpperCase())
                      )
                    ),
                  ],
                  when: values => !values.topic,
                },
                language(
                  t(
                    'ai_assist_ws_tavily_language_desc',
                    'Boost results in this language, such as en, fr or zh-cn.'
                  )
                ),
                {
                  key: 'filterByLanguage',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_tavily_only_this_language',
                    'Only this language'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_only_this_language_desc',
                    'Remove results in other languages instead of ranking them lower.'
                  ),
                  when: values => Boolean(String(values.language).trim()),
                },
                { ...safeSearch, when: values => !quick(values) },
              ],
            },
            {
              title: groups.domains,
              fields: [
                includeDomains,
                {
                  key: 'includeDomainsMode',
                  kind: 'select',
                  label: t('ai_assist_ws_tavily_domain_mode', 'Domain mode'),
                  description: t(
                    'ai_assist_ws_tavily_domain_mode_desc',
                    'Prefer also searches the rest of the web.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_restrict_default',
                        'Restrict (default)'
                      )
                    ),
                    opt('prefer', t('ai_assist_ws_opt_prefer', 'Prefer')),
                  ],
                  when: values => Boolean(String(values.includeDomains).trim()),
                },
                excludeDomains,
              ],
            },
          ],
        },
        {
          tab: 'read',
          configKey: 'extract',
          description: readDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                {
                  key: 'extractDepth',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_tavily_extract_depth',
                    'Extract depth'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_extract_depth_desc',
                    'Advanced also reads tables and embedded content, at 2 provider credits per 5 pages.'
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_basic_default', 'Basic (default)')
                    ),
                    opt('advanced', t('ai_assist_ws_opt_advanced', 'Advanced')),
                  ],
                },
                {
                  key: 'format',
                  kind: 'select',
                  label: t('ai_assist_ws_tavily_format', 'Format'),
                  description: t(
                    'ai_assist_ws_tavily_format_desc',
                    'The format of the page text the assistant reads.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_markdown_default',
                        'Markdown (default)'
                      )
                    ),
                    opt('text', t('ai_assist_ws_opt_plain_text', 'Plain text')),
                  ],
                },
                {
                  key: 'timeout',
                  kind: 'number',
                  decimals: true,
                  label: t('ai_assist_ws_timeout', 'Timeout'),
                  description: t(
                    'ai_assist_ws_tavily_timeout_desc',
                    'Seconds to wait for a page, from 1 to 60. Default 10, or 30 for advanced.'
                  ),
                  min: 1,
                  max: 60,
                  placeholder: '10',
                },
                publishedDates,
              ],
            },
          ],
        },
      ]
    }

    case 'firecrawl':
    case 'firecrawlSelfHosted': {
      // A self-hosted instance refuses or ignores what only the cloud has
      const cloud = (...fields: WebSearchField[]) =>
        type === 'firecrawl' ? fields : []
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(100),
                {
                  key: 'sources',
                  kind: 'select',
                  stores: 'list',
                  label: t('ai_assist_ws_firecrawl_sources', 'Sources'),
                  description: t(
                    'ai_assist_ws_firecrawl_sources_desc',
                    'Choose which sources to search.'
                  ),
                  options: [
                    byDefault,
                    opt('web', t('ai_assist_ws_opt_web', 'Web')),
                    opt('news', t('ai_assist_ws_opt_news', 'News')),
                    opt(
                      'web,news',
                      t('ai_assist_ws_opt_web_and_news', 'Web and news')
                    ),
                  ],
                },
                {
                  key: 'categories',
                  kind: 'select',
                  stores: 'list',
                  label: t(
                    'ai_assist_ws_exa_category_filter',
                    'Category filter'
                  ),
                  description: t(
                    'ai_assist_ws_exa_category_filter_desc',
                    'Narrow results to specific categories of web pages.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_all_categories_default',
                        'All categories (default)'
                      )
                    ),
                    opt(
                      'developer',
                      t(
                        'ai_assist_ws_opt_code_and_docs',
                        'Code and documentation'
                      )
                    ),
                    opt(
                      'gov',
                      t('ai_assist_ws_opt_government', 'Government sites')
                    ),
                    opt(
                      'research',
                      t('ai_assist_ws_opt_research_papers', 'Research papers')
                    ),
                    opt(
                      'pdf',
                      t('ai_assist_ws_opt_pdf_documents', 'PDF documents')
                    ),
                    opt(
                      'research,pdf',
                      t(
                        'ai_assist_ws_opt_research_and_pdf',
                        'Research papers and PDFs'
                      )
                    ),
                  ],
                },
                {
                  key: 'timeout',
                  kind: 'number',
                  label: t('ai_assist_ws_timeout', 'Timeout'),
                  description: t(
                    'ai_assist_ws_firecrawl_search_timeout_desc',
                    'Milliseconds to wait for a search, from 1000 to 300000. Default 60000.'
                  ),
                  min: 1000,
                  max: 300_000,
                  placeholder: '60000',
                },
              ],
            },
            {
              title: groups.content,
              fields: [
                {
                  key: 'scrapeResults',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_include_content_desc',
                    "Get each result's page as Markdown and choose snippets from it."
                  ),
                },
                {
                  key: 'highlights',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t('ai_assist_ws_firecrawl_highlights', 'Highlights'),
                  description: t(
                    'ai_assist_ws_firecrawl_highlights_desc',
                    'Snippets that match the query instead of page descriptions. On by default.'
                  ),
                },
                ...cloud(
                  highlightCharacters(
                    20_000,
                    values => values.highlights === true
                  ),
                  {
                    key: 'ignoreInvalidUrls',
                    kind: 'toggle',
                    label: t(
                      'ai_assist_ws_firecrawl_readable_only',
                      'Readable pages only'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_readable_only_desc',
                      'Leave out results that Firecrawl cannot read.'
                    ),
                  },
                  {
                    key: 'retention',
                    kind: 'select',
                    label: t(
                      'ai_assist_ws_firecrawl_zero_data_retention',
                      'Zero data retention'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_search_retention_desc',
                      'Firecrawl keeps no data from searches. Must be enabled for your team and costs more provider credits.'
                    ),
                    options: [
                      offByDefault,
                      opt(
                        'anon',
                        t('ai_assist_ws_opt_anonymized', 'Anonymized')
                      ),
                      opt('zdr', t('ai_assist_ws_opt_end_to_end', 'End to end')),
                    ],
                  }
                ),
              ],
            },
            {
              title: groups.dates,
              fields: [
                { ...timeRange([pastHour, ...pastDays]), when: noDates },
                {
                  key: 'sortByDate',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_firecrawl_newest_first',
                    'Newest first'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_newest_first_desc',
                    'Sort results by date.'
                  ),
                  when: noDates,
                },
                startDate,
                endDate,
              ],
            },
            {
              title: groups.region,
              fields: [
                country(
                  t(
                    'ai_assist_ws_firecrawl_country_desc',
                    'A two-letter country code such as US or DE. Default US.'
                  ),
                  'US'
                ),
                location(
                  t(
                    'ai_assist_ws_firecrawl_location_desc',
                    'Search as if from this place, such as Germany.'
                  ),
                  'Germany'
                ),
                safeSearch,
              ],
            },
            { title: groups.domains, fields: [includeDomains, excludeDomains] },
          ],
        },
        {
          tab: 'read',
          configKey: 'scrape',
          description: t(
            'ai_assist_ws_firecrawl_scrape_api_desc',
            'Used when web_fetch reads a page, and for page content in searches.'
          ),
          groups: [
            {
              title: groups.timing,
              fields: [
                {
                  key: 'waitFor',
                  kind: 'number',
                  label: t('ai_assist_ws_wait_for', 'Wait for'),
                  description: t(
                    'ai_assist_ws_firecrawl_wait_for_desc',
                    'Milliseconds to let the page load before reading it. Default 0.'
                  ),
                  min: 0,
                  max: 60_000,
                  placeholder: '0',
                },
                {
                  key: 'timeout',
                  kind: 'number',
                  label: t('ai_assist_ws_timeout', 'Timeout'),
                  description: t(
                    'ai_assist_ws_firecrawl_scrape_timeout_desc',
                    'Milliseconds to wait for a page, from 1000 to 300000. Default 60000.'
                  ),
                  min: 1000,
                  max: 300_000,
                  placeholder: '60000',
                },
                {
                  key: 'maxAge',
                  kind: 'number',
                  label: t('ai_assist_ws_max_cache_age', 'Max cache age'),
                  description: t(
                    'ai_assist_ws_firecrawl_max_cache_age_desc',
                    'Milliseconds a cached copy may be old. Default 172800000 (2 days).'
                  ),
                  min: 0,
                  placeholder: '172800000',
                },
                ...cloud(
                  {
                    key: 'storeInCache',
                    kind: 'toggle',
                    defaultOn: true,
                    label: t(
                      'ai_assist_ws_firecrawl_store_in_cache',
                      'Store pages in the cache'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_store_in_cache_desc',
                      'Let Firecrawl keep a copy of the pages it reads. On by default.'
                    ),
                  },
                  {
                    key: 'lockdown',
                    kind: 'toggle',
                    label: t(
                      'ai_assist_ws_firecrawl_lockdown',
                      'Cached pages only'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_lockdown_desc',
                      'Never contact the website. Reading a page that Firecrawl has not saved fails.'
                    ),
                  }
                ),
              ],
            },
            {
              title: groups.selection,
              fields: [
                {
                  key: 'onlyMainContent',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t(
                    'ai_assist_ws_firecrawl_main_content_only',
                    'Main content only'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_main_content_only_desc',
                    'Leave out headers, navigation, footers and sidebars.'
                  ),
                },
                {
                  key: 'onlyCleanContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_firecrawl_clean_content',
                    'Clean content'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_clean_content_desc',
                    'Remove leftover boilerplate with an extra AI pass. Beta.'
                  ),
                },
                {
                  key: 'includeTags',
                  kind: 'list',
                  separator: 'comma',
                  label: t(
                    'ai_assist_ws_firecrawl_only_these_tags',
                    'Only these tags'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_only_these_tags_desc',
                    'Read only these HTML tags or selectors, separated by commas.'
                  ),
                  placeholder: 'article, main',
                },
                {
                  key: 'excludeTags',
                  kind: 'list',
                  separator: 'comma',
                  label: t(
                    'ai_assist_ws_firecrawl_never_these_tags',
                    'Never these tags'
                  ),
                  description: t(
                    'ai_assist_ws_firecrawl_never_these_tags_desc',
                    'Leave out these HTML tags or selectors, separated by commas.'
                  ),
                  placeholder: 'nav, .sidebar',
                },
                ...cloud(
                  {
                    key: 'includeLinks',
                    kind: 'toggle',
                    defaultOn: true,
                    label: t('ai_assist_ws_keep_links', 'Keep links'),
                    description: t(
                      'ai_assist_ws_keep_links_desc',
                      'Keep links in the page text. On by default.'
                    ),
                  },
                  {
                    key: 'includeImages',
                    kind: 'toggle',
                    defaultOn: true,
                    label: t('ai_assist_ws_keep_images', 'Keep images'),
                    description: t(
                      'ai_assist_ws_keep_images_desc',
                      'Keep images in the page text. On by default.'
                    ),
                  },
                  {
                    key: 'includeFrames',
                    kind: 'select',
                    label: t('ai_assist_ws_include_iframes', 'Include iframes'),
                    description: t(
                      'ai_assist_ws_include_iframes_desc',
                      'Also extract content inside iframes.'
                    ),
                    options: [
                      offByDefault,
                      opt(
                        'auto',
                        t(
                          'ai_assist_ws_opt_frames_content',
                          'Only ones with content'
                        )
                      ),
                      opt('all', t('ai_assist_ws_opt_all', 'All')),
                    ],
                  }
                ),
                {
                  key: 'pdfMode',
                  kind: 'select',
                  label: t('ai_assist_ws_firecrawl_pdf_parsing', 'PDF parsing'),
                  description: t(
                    'ai_assist_ws_firecrawl_pdf_parsing_desc',
                    'How text is read from PDFs.'
                  ),
                  options: [
                    byDefault,
                    opt('auto', t('ai_assist_ws_auto', 'Auto')),
                    opt(
                      'fast',
                      t(
                        'ai_assist_ws_opt_fast_embedded_pdf',
                        'Fast, embedded text only'
                      )
                    ),
                    opt(
                      'ocr',
                      t('ai_assist_ws_opt_ocr_every_page', 'OCR every page')
                    ),
                  ],
                },
                {
                  key: 'pdfMaxPages',
                  kind: 'number',
                  label: t('ai_assist_ws_firecrawl_pdf_pages', 'PDF pages'),
                  description: t(
                    'ai_assist_ws_firecrawl_pdf_pages_desc',
                    'Most pages to read of one PDF, from 1 to 10000.'
                  ),
                  min: 1,
                  max: 10_000,
                  placeholder: unlimited,
                },
              ],
            },
            {
              title: groups.browser,
              fields: [
                country(
                  t(
                    'ai_assist_ws_firecrawl_scrape_country_desc',
                    'Read pages from this country, such as US or DE. Default US.'
                  ),
                  'US'
                ),
                {
                  key: 'languages',
                  kind: 'list',
                  separator: 'space',
                  label: t('ai_assist_ws_firecrawl_languages', 'Languages'),
                  description: t(
                    'ai_assist_ws_firecrawl_languages_desc',
                    'Preferred page languages in order, separated by commas.'
                  ),
                  placeholder: 'en-US, de',
                },
                {
                  key: 'mobile',
                  kind: 'toggle',
                  label: t('ai_assist_ws_firecrawl_mobile', 'Mobile'),
                  description: t(
                    'ai_assist_ws_firecrawl_mobile_desc',
                    'Read pages as a mobile device.'
                  ),
                },
                {
                  key: 'blockAds',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t('ai_assist_ws_firecrawl_block_ads', 'Block ads'),
                  description: t(
                    'ai_assist_ws_firecrawl_block_ads_desc',
                    'Block ads and cookie pop-ups. On by default.'
                  ),
                },
                ...cloud(
                  {
                    key: 'dismissCookies',
                    kind: 'toggle',
                    label: t(
                      'ai_assist_ws_firecrawl_dismiss_cookies',
                      'Close cookie banners'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_dismiss_cookies_desc',
                      'Close cookie consent banners before reading the page.'
                    ),
                  },
                  {
                    key: 'dismissPopups',
                    kind: 'toggle',
                    label: t(
                      'ai_assist_ws_firecrawl_dismiss_popups',
                      'Close pop-ups'
                    ),
                    description: t(
                      'ai_assist_ws_firecrawl_dismiss_popups_desc',
                      'Close newsletter and other pop-ups before reading the page.'
                    ),
                  },
                  {
                    key: 'proxy',
                    kind: 'select',
                    label: t('ai_assist_ws_firecrawl_proxy', 'Proxy'),
                    description: t(
                      'ai_assist_ws_firecrawl_proxy_desc',
                      'Enhanced is slower but gets past stronger bot protection.'
                    ),
                    options: [
                      byDefault,
                      opt('auto', t('ai_assist_ws_auto', 'Auto')),
                      opt('basic', t('ai_assist_ws_opt_basic', 'Basic')),
                      opt(
                        'enhanced',
                        t('ai_assist_ws_opt_enhanced', 'Enhanced')
                      ),
                    ],
                  }
                ),
              ],
            },
            ...(type === 'firecrawl'
              ? [
                  {
                    title: t(
                      'ai_assist_ws_group_privacy',
                      'Privacy and safety'
                    ),
                    fields: cloud(
                      {
                        key: 'zeroDataRetention',
                        kind: 'toggle',
                        label: t(
                          'ai_assist_ws_firecrawl_zero_data_retention',
                          'Zero data retention'
                        ),
                        description: t(
                          'ai_assist_ws_firecrawl_zero_data_retention_desc',
                          'Firecrawl keeps no data from the request. Must be enabled for your team.'
                        ),
                      },
                      {
                        key: 'redactPII',
                        kind: 'toggle',
                        label: t(
                          'ai_assist_ws_firecrawl_redact_pii',
                          'Remove personal data'
                        ),
                        description: t(
                          'ai_assist_ws_firecrawl_redact_pii_desc',
                          'Take names, emails and other personal data out of the page text.'
                        ),
                      },
                      {
                        key: 'checkPromptInjection',
                        kind: 'toggle',
                        label: t(
                          'ai_assist_ws_firecrawl_prompt_injection',
                          'Check for prompt injection'
                        ),
                        description: t(
                          'ai_assist_ws_firecrawl_prompt_injection_desc',
                          'Refuse pages that try to give the assistant instructions. +4 provider credits per page.'
                        ),
                      }
                    ),
                  },
                ]
              : []),
          ],
        },
      ]
    }

    case 'jina':
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(20),
                {
                  key: 'provider',
                  kind: 'select',
                  label: t('ai_assist_ws_jina_search_engine', 'Search engine'),
                  description: t(
                    'ai_assist_ws_jina_search_engine_desc',
                    'The engine Jina gets the results from.'
                  ),
                  options: [
                    byDefault,
                    opt('google', 'Google'),
                    opt('bing', 'Bing'),
                    opt('reader', 'Jina Reader'),
                  ],
                },
                {
                  key: 'type',
                  kind: 'select',
                  label: t('ai_assist_ws_jina_result_type', 'Result type'),
                  description: t(
                    'ai_assist_ws_jina_result_type_desc',
                    'News returns only news articles and uses more tokens.'
                  ),
                  options: [
                    opt('', t('ai_assist_ws_opt_web_default', 'Web (default)')),
                    opt('news', t('ai_assist_ws_opt_news', 'News')),
                  ],
                },
                {
                  key: 'includeContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_jina_include_content_desc',
                    "Read each result's page and choose snippets from it. Slower and uses more tokens."
                  ),
                },
                {
                  key: 'fallback',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_jina_fallback',
                    'Shorten searches that find nothing'
                  ),
                  description: t(
                    'ai_assist_ws_jina_fallback_desc',
                    'Search again with a shorter query when there are no results.'
                  ),
                },
                {
                  key: 'fileType',
                  kind: 'text',
                  label: t('ai_assist_ws_websearchapi_file_type', 'File type'),
                  description: t(
                    'ai_assist_ws_websearchapi_file_type_desc',
                    'Only files of this type, such as pdf.'
                  ),
                  placeholder: 'pdf',
                },
              ],
            },
            {
              title: groups.region,
              fields: [
                country(
                  t(
                    'ai_assist_ws_jina_country_desc',
                    'Two-letter country code for results, such as us or gb.'
                  )
                ),
                language(
                  t(
                    'ai_assist_ws_jina_language_desc',
                    'Language code for results, such as en or zh-cn.'
                  )
                ),
                location(
                  t(
                    'ai_assist_ws_jina_location_desc',
                    'Search as if from this place, such as Berlin.'
                  ),
                  'Berlin'
                ),
              ],
            },
            { title: groups.domains, fields: [includeDomains] },
          ],
        },
        {
          tab: 'read',
          configKey: 'read',
          description: readDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                {
                  key: 'engine',
                  kind: 'select',
                  label: t('ai_assist_ws_engine', 'Engine'),
                  description: t(
                    'ai_assist_ws_jina_engine_desc',
                    "Browser runs the page's JavaScript first. Direct reads the HTML only and is faster."
                  ),
                  options: [
                    autoByDefault,
                    opt('browser', t('ai_assist_ws_opt_browser', 'Browser')),
                    opt('direct', t('ai_assist_ws_opt_direct', 'Direct')),
                    opt(
                      'cf-browser-rendering',
                      t('ai_assist_ws_opt_cloudflare', 'Cloudflare')
                    ),
                  ],
                },
                {
                  key: 'preset',
                  kind: 'select',
                  label: t('ai_assist_ws_jina_preset', 'Preset'),
                  description: t(
                    'ai_assist_ws_jina_preset_desc',
                    "Jina's ready-made settings for one purpose. What you set here wins over them."
                  ),
                  options: [
                    opt(
                      '',
                      t('ai_assist_ws_opt_none_default', 'None (default)')
                    ),
                    opt('reader', 'Reader'),
                    opt('index', 'Index'),
                    opt('research', 'Research'),
                    opt('agent', 'Agent'),
                    opt('spider', 'Spider'),
                  ],
                },
                {
                  key: 'maxTokens',
                  kind: 'number',
                  label: t('ai_assist_ws_jina_max_tokens', 'Max tokens'),
                  description: t(
                    'ai_assist_ws_jina_max_tokens_desc',
                    'Most tokens to keep of a page; longer pages are cut.'
                  ),
                  min: 1,
                  placeholder: unlimited,
                },
                {
                  key: 'tokenBudget',
                  kind: 'number',
                  label: t('ai_assist_ws_token_budget', 'Token budget'),
                  description: t(
                    'ai_assist_ws_jina_token_budget_desc',
                    'Most tokens a page may use; longer pages fail.'
                  ),
                  min: 1,
                  placeholder: none,
                },
              ],
            },
            {
              title: groups.timing,
              fields: [
                {
                  key: 'timeout',
                  kind: 'number',
                  label: t('ai_assist_ws_timeout', 'Timeout'),
                  description: t(
                    'ai_assist_ws_jina_timeout_desc',
                    'Seconds to wait for the page to load, from 1 to 180.'
                  ),
                  min: 1,
                  max: 180,
                  placeholder: t('ai_assist_ws_auto', 'Auto'),
                },
                readWhen('respondTiming', [
                  opt('html', htmlReady),
                  opt(
                    'visible-content',
                    t('ai_assist_ws_opt_text_visible', 'Its text is visible')
                  ),
                  opt(
                    'mutation-idle',
                    t('ai_assist_ws_opt_stops_changing', 'It stops changing')
                  ),
                  opt('resource-idle', allLoaded),
                ]),
                waitForSelector,
                {
                  key: 'noCache',
                  kind: 'toggle',
                  label: t('ai_assist_ws_bypass_cache', 'Bypass cache'),
                  description: t(
                    'ai_assist_ws_jina_bypass_cache_desc',
                    "Always read a fresh copy instead of Jina's cached one."
                  ),
                },
                {
                  key: 'cacheTolerance',
                  kind: 'number',
                  label: t('ai_assist_ws_max_cache_age', 'Max cache age'),
                  description: t(
                    'ai_assist_ws_jina_cache_age_desc',
                    'Seconds a cached copy may be old.'
                  ),
                  min: 0,
                  placeholder: '3600',
                  when: values => values.noCache !== true,
                },
              ],
            },
            {
              title: groups.selection,
              fields: [
                targetSelector,
                removeSelector,
                {
                  key: 'removeOverlay',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_jina_remove_overlay',
                    'Remove overlays'
                  ),
                  description: t(
                    'ai_assist_ws_jina_remove_overlay_desc',
                    'Remove pop-ups and banners that cover the page.'
                  ),
                },
                iframes,
                shadowDom,
              ],
            },
            {
              title: groups.media,
              fields: [
                {
                  key: 'retainLinks',
                  kind: 'select',
                  label: t('ai_assist_ws_links', 'Links'),
                  description: t(
                    'ai_assist_ws_jina_links_desc',
                    'Keep links in the page text, keep only their text, or remove them.'
                  ),
                  options: [keepByDefault, textOnly, remove],
                },
                {
                  key: 'retainImages',
                  kind: 'select',
                  label: t('ai_assist_ws_images', 'Images'),
                  description: t(
                    'ai_assist_ws_jina_images_desc',
                    'Keep images in the page text, keep only their alt text, or remove them.'
                  ),
                  options: [
                    keepByDefault,
                    opt(
                      'alt',
                      t('ai_assist_ws_opt_alt_text_only', 'Alt text only')
                    ),
                    remove,
                  ],
                },
                {
                  key: 'retainMedia',
                  kind: 'select',
                  label: t('ai_assist_ws_jina_media', 'Video and audio'),
                  description: t(
                    'ai_assist_ws_jina_media_desc',
                    'Keep links to videos and audio, keep only their names, or remove them.'
                  ),
                  options: [keepByDefault, textOnly, remove],
                },
                {
                  key: 'withGeneratedAlt',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_generate_image_descriptions',
                    'Generate image descriptions'
                  ),
                  description: t(
                    'ai_assist_ws_jina_generated_alt_desc',
                    'Describe images that have no alt text.'
                  ),
                  when: values => !values.respondWith,
                },
              ],
            },
            {
              title: groups.advanced,
              fields: [
                processing(
                  t(
                    'ai_assist_ws_jina_processing_desc',
                    'ReaderLM-v2 converts pages to Markdown with a language model.'
                  )
                ),
                {
                  key: 'proxy',
                  kind: 'text',
                  label: t('ai_assist_ws_proxy_location', 'Proxy location'),
                  description: t(
                    'ai_assist_ws_proxy_location_desc',
                    'auto, none, or a two-letter country code such as us.'
                  ),
                  placeholder: 'auto',
                },
                locale,
                {
                  key: 'robotsTxt',
                  kind: 'toggle',
                  label: t('ai_assist_ws_jina_robots', 'Follow robots.txt'),
                  description: t(
                    'ai_assist_ws_jina_robots_desc',
                    'Do not read pages that the website closes to robots.'
                  ),
                },
                {
                  key: 'dnt',
                  kind: 'toggle',
                  label: t('ai_assist_ws_do_not_track', 'Do Not Track'),
                  description: t(
                    'ai_assist_ws_jina_dnt_desc',
                    'Ask Jina not to cache or log the request.'
                  ),
                },
              ],
            },
          ],
        },
      ]

    case 'langsearch':
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(50),
                highlights,
                {
                  key: 'includeContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_include_content_desc',
                    "Get each result's full page text and choose snippets from it."
                  ),
                },
                {
                  key: 'maxCharacters',
                  ...pageCharacters(100, 100_000),
                  when: values => values.includeContent === true,
                },
              ],
            },
            {
              title: groups.dates,
              fields: [
                {
                  key: 'freshness',
                  kind: 'select',
                  label: t('ai_assist_ws_time_range', 'Time range'),
                  description: t(
                    'ai_assist_ws_time_range_desc',
                    'Only results from this window.'
                  ),
                  options: [
                    anyTime,
                    opt('oneDay', pastDays[0].label),
                    opt('oneWeek', pastDays[1].label),
                    opt('oneMonth', pastDays[2].label),
                    opt('oneYear', pastDays[3].label),
                  ],
                  when: values => !values.startDate,
                },
                startDate,
                { ...endDate, when: values => Boolean(values.startDate) },
              ],
            },
            { title: groups.domains, fields: [includeDomains, excludeDomains] },
          ],
        },
      ]

    case 'exa': {
      const deep = (values: SectionValues) =>
        String(values.type).startsWith('deep')
      const people = (values: SectionValues) => values.category === 'people'
      const dated = (values: SectionValues) =>
        !people(values) && values.category !== 'company'
      /** What a page returns, the same for searches and page reads. */
      const contents = (
        text: (values: SectionValues) => boolean,
        highlighted: (values: SectionValues) => boolean
      ): WebSearchField[] => [
        { key: 'maxCharacters', ...pageCharacters(100, 1_000_000), when: text },
        {
          key: 'verbosity',
          kind: 'select',
          label: t('ai_assist_ws_exa_verbosity', 'Level of detail'),
          description: t(
            'ai_assist_ws_exa_verbosity_desc',
            'How much of what surrounds the main text is kept.'
          ),
          options: [
            byDefault,
            opt(
              'compact',
              t('ai_assist_ws_opt_main_text_only', 'Main text only')
            ),
            opt('standard', t('ai_assist_ws_opt_standard', 'Standard')),
            opt('full', t('ai_assist_ws_opt_whole_page', 'Whole page')),
          ],
          when: text,
        },
        {
          key: 'linkStyle',
          kind: 'select',
          label: t('ai_assist_ws_links', 'Links'),
          description: t(
            'ai_assist_ws_exa_links_desc',
            'Whether links stay in the page text, and how they are written.'
          ),
          options: [
            opt('', t('ai_assist_ws_opt_remove_default', 'Remove (default)')),
            opt('full', t('ai_assist_ws_opt_links_inline', 'Next to the text')),
            opt(
              'citation',
              t('ai_assist_ws_opt_links_numbered', 'Numbered, listed at the end')
            ),
          ],
          when: text,
        },
        {
          key: 'includeSections',
          kind: 'list',
          separator: 'space',
          label: t('ai_assist_ws_exa_only_sections', 'Only these page parts'),
          description: t(
            'ai_assist_ws_exa_sections_desc',
            'Separated by commas: __sections__.',
            { sections: EXA_SECTIONS }
          ),
          placeholder: 'body',
          when: text,
        },
        {
          key: 'excludeSections',
          kind: 'list',
          separator: 'space',
          label: t('ai_assist_ws_exa_never_sections', 'Never these page parts'),
          description: t(
            'ai_assist_ws_exa_sections_desc',
            'Separated by commas: __sections__.',
            { sections: EXA_SECTIONS }
          ),
          placeholder: 'navigation, footer',
          when: text,
        },
        {
          key: 'includeHtmlTags',
          kind: 'toggle',
          label: t('ai_assist_ws_exa_include_html_tags', 'Include HTML tags'),
          description: t(
            'ai_assist_ws_exa_include_html_tags_desc',
            'Preserve HTML tags in the extracted text.'
          ),
          when: text,
        },
        highlightCharacters(1_000_000, highlighted),
        {
          key: 'highlightsQuery',
          kind: 'text',
          wide: true,
          label: t('ai_assist_ws_exa_highlights_query', 'Highlights query'),
          description: t(
            'ai_assist_ws_exa_highlights_query_override_desc',
            'Optional custom query to guide sentence highlight extraction.'
          ),
          placeholder: t('ai_assist_ws_exa_key_points_placeholder', 'Key points'),
          when: highlighted,
        },
        {
          key: 'summary',
          kind: 'toggle',
          label: t('ai_assist_ws_exa_generate_summary', 'Generate summary'),
          description: t(
            'ai_assist_ws_exa_summary_desc',
            'Add an AI summary of each page.'
          ),
        },
        {
          key: 'summaryQuery',
          kind: 'text',
          wide: true,
          label: t('ai_assist_ws_exa_summary_query', 'Summary query'),
          description: t(
            'ai_assist_ws_exa_summary_query_desc',
            'Custom prompt or question to guide page summary.'
          ),
          placeholder: t(
            'ai_assist_ws_exa_summary_focus_placeholder',
            'Summary focus'
          ),
          when: values => values.summary === true,
        },
      ]
      const freshness: WebSearchField[] = [
        cacheHours,
        {
          key: 'livecrawlTimeout',
          kind: 'number',
          label: t('ai_assist_ws_timeout', 'Timeout'),
          description: t(
            'ai_assist_ws_exa_live_timeout_desc',
            'Milliseconds to wait for a page that is read live, from 1000 to 90000. Default 10000.'
          ),
          min: 1000,
          max: 90_000,
          placeholder: '10000',
        },
      ]
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(100),
                {
                  key: 'type',
                  kind: 'select',
                  label: t('ai_assist_ws_exa_search_type', 'Search type'),
                  description: t(
                    'ai_assist_ws_exa_search_type_speed_desc',
                    'Instant and fast answer sooner. Deep types search several times, take longer and cost more.'
                  ),
                  options: [
                    autoByDefault,
                    opt('instant', t('ai_assist_ws_opt_instant', 'Instant')),
                    opt('fast', t('ai_assist_ws_opt_fast', 'Fast')),
                    opt('lite', t('ai_assist_ws_opt_lite', 'Lite')),
                    opt(
                      'deep-lite',
                      t('ai_assist_ws_opt_deep_lite', 'Deep, lite')
                    ),
                    opt('deep', t('ai_assist_ws_opt_deep', 'Deep')),
                    opt(
                      'deep-reasoning',
                      t('ai_assist_ws_opt_deep_reasoning', 'Deep, with reasoning')
                    ),
                  ],
                },
                {
                  key: 'systemPrompt',
                  kind: 'text',
                  wide: true,
                  label: t('ai_assist_ws_exa_instructions', 'Instructions'),
                  description: t(
                    'ai_assist_ws_exa_instructions_desc',
                    'What a deep search should prefer or avoid.'
                  ),
                  placeholder: t(
                    'ai_assist_ws_exa_instructions_placeholder',
                    'Prefer primary sources'
                  ),
                  when: deep,
                },
                {
                  key: 'category',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_exa_category_filter',
                    'Category filter'
                  ),
                  description: t(
                    'ai_assist_ws_exa_category_filter_desc',
                    'Narrow results to specific categories of web pages.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_all_categories_default',
                        'All categories (default)'
                      )
                    ),
                    opt(
                      'publication',
                      t('ai_assist_ws_opt_research_papers', 'Research papers')
                    ),
                    opt(
                      'news',
                      t('ai_assist_ws_opt_news_articles', 'News articles')
                    ),
                    opt(
                      'company',
                      t('ai_assist_ws_opt_companies', 'Companies')
                    ),
                    opt('people', t('ai_assist_ws_opt_people', 'People')),
                    opt(
                      'personal site',
                      t('ai_assist_ws_opt_personal_sites', 'Personal sites')
                    ),
                    opt(
                      'financial report',
                      t(
                        'ai_assist_ws_opt_financial_reports',
                        'Financial reports'
                      )
                    ),
                  ],
                },
                {
                  ...country(
                    t(
                      'ai_assist_ws_jina_country_desc',
                      'Two-letter country code for results, such as us or gb.'
                    )
                  ),
                  key: 'userLocation',
                },
                {
                  key: 'moderation',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_exa_content_moderation',
                    'Content moderation'
                  ),
                  description: t(
                    'ai_assist_ws_exa_content_moderation_desc',
                    'Filter out unsafe or adult content from search results.'
                  ),
                },
              ],
            },
            {
              title: groups.dates,
              fields: [
                { ...startDate, key: 'startPublishedDate', when: dated },
                { ...endDate, key: 'endPublishedDate', when: dated },
              ],
            },
            {
              title: t(
                'ai_assist_ws_group_domain_text_filters',
                'Domain and text filters'
              ),
              fields: [
                includeDomains,
                { ...excludeDomains, when: values => !people(values) },
                {
                  key: 'includeText',
                  kind: 'list',
                  separator: 'comma',
                  label: t(
                    'ai_assist_ws_exa_include_text',
                    'Include text phrases'
                  ),
                  description: t(
                    'ai_assist_ws_exa_include_text_desc',
                    'Must contain these text strings, separated by commas.'
                  ),
                  placeholder: 'siunitx, latex',
                },
                {
                  key: 'excludeText',
                  kind: 'list',
                  separator: 'comma',
                  label: t(
                    'ai_assist_ws_exa_exclude_text',
                    'Exclude text phrases'
                  ),
                  description: t(
                    'ai_assist_ws_exa_exclude_text_desc',
                    'Must not contain these text strings, separated by commas.'
                  ),
                  placeholder: 'advertisement',
                },
              ],
            },
            {
              title: groups.content,
              fields: [
                {
                  key: 'includeContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_include_content_desc',
                    "Get each result's full page text and choose snippets from it."
                  ),
                },
                highlights,
                ...contents(
                  values => values.includeContent === true,
                  values => values.highlights === true
                ),
              ],
            },
            { title: groups.timing, fields: freshness },
          ],
        },
        {
          tab: 'read',
          configKey: 'read',
          description: readDescription,
          groups: [
            {
              title: groups.content,
              fields: [
                {
                  key: 'fullText',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t(
                    'ai_assist_ws_parallel_full_page_content',
                    'Full page content'
                  ),
                  description: t(
                    'ai_assist_ws_exa_full_text_desc',
                    'Turn off to read only the key passages or the summary.'
                  ),
                },
                {
                  ...highlights,
                  description: t(
                    'ai_assist_ws_exa_read_highlights_desc',
                    'Extract key sentence highlights from the page.'
                  ),
                  when: values => values.fullText !== true,
                },
                ...contents(
                  values => values.fullText === true,
                  values => values.fullText !== true
                ),
              ],
            },
            { title: groups.timing, fields: freshness },
            {
              title: groups.advanced,
              fields: [
                {
                  key: 'subpages',
                  kind: 'number',
                  label: t('ai_assist_ws_exa_subpages', 'Subpages'),
                  description: t(
                    'ai_assist_ws_exa_subpages_range_desc',
                    'Also read pages linked from this one, from 1 to 100.'
                  ),
                  min: 1,
                  max: 100,
                  placeholder: none,
                },
                {
                  key: 'subpageTarget',
                  kind: 'text',
                  wide: true,
                  label: t(
                    'ai_assist_ws_exa_subpage_target_keyword',
                    'Subpage target keyword'
                  ),
                  description: t(
                    'ai_assist_ws_exa_subpage_target_keyword_desc',
                    'Keyword guiding which subpages to crawl (e.g. docs, pricing).'
                  ),
                  placeholder: 'docs',
                  when: values => Boolean(values.subpages),
                },
              ],
            },
          ],
        },
      ]
    }

    case 'tinyfish': {
      const paper = (values: SectionValues) =>
        values.domainType === 'research_paper'
      const byDate = (values: SectionValues) =>
        !paper(values) && !values.recencyMinutes
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(20),
                {
                  key: 'domainType',
                  kind: 'select',
                  label: t('ai_assist_ws_tinyfish_content_type', 'Content type'),
                  description: t(
                    'ai_assist_ws_tinyfish_content_type_desc',
                    'Web, news articles with publisher and date, or research papers with authors and citations.'
                  ),
                  options: [
                    opt('', t('ai_assist_ws_opt_web_default', 'Web (default)')),
                    opt('news', t('ai_assist_ws_opt_news', 'News')),
                    opt(
                      'research_paper',
                      t('ai_assist_ws_opt_research_papers', 'Research papers')
                    ),
                  ],
                },
                {
                  key: 'includeContent',
                  kind: 'toggle',
                  label: t(
                    'ai_assist_ws_include_page_content',
                    'Include page content'
                  ),
                  description: t(
                    'ai_assist_ws_tavily_include_content_desc',
                    "Get each result's full page text and choose snippets from it."
                  ),
                },
              ],
            },
            {
              title: groups.dates,
              fields: [
                {
                  key: 'recencyMinutes',
                  kind: 'number',
                  label: t(
                    'ai_assist_ws_tinyfish_freshness_minutes',
                    'Freshness (minutes)'
                  ),
                  description: t(
                    'ai_assist_ws_tinyfish_recent_minutes_desc',
                    'Only results from the last minutes, from 1 to 5256000. Takes the place of the dates.'
                  ),
                  min: 1,
                  max: 5_256_000,
                  placeholder: '60',
                  when: values => !paper(values),
                },
                { ...startDate, key: 'afterDate', when: byDate },
                { ...endDate, key: 'beforeDate', when: byDate },
                {
                  key: 'pubYearMin',
                  kind: 'number',
                  label: t(
                    'ai_assist_ws_tinyfish_earliest_year',
                    'Earliest year'
                  ),
                  description: t(
                    'ai_assist_ws_tinyfish_earliest_year_desc',
                    'Only papers from this year on (0–9999).'
                  ),
                  min: 0,
                  max: 9999,
                  placeholder: '2019',
                  when: paper,
                },
                {
                  key: 'pubYearMax',
                  kind: 'number',
                  label: t('ai_assist_ws_tinyfish_latest_year', 'Latest year'),
                  description: t(
                    'ai_assist_ws_tinyfish_latest_year_desc',
                    'Only papers up to this year (0–9999).'
                  ),
                  min: 0,
                  max: 9999,
                  placeholder: '2026',
                  when: paper,
                },
              ],
            },
            {
              title: groups.region,
              fields: [
                {
                  ...country(
                    t(
                      'ai_assist_ws_tinyfish_country_desc',
                      'Two-letter country code for geo-targeting, e.g. US. Blank uses API default.'
                    ),
                    'US'
                  ),
                  key: 'location',
                },
                language(
                  t(
                    'ai_assist_ws_tinyfish_language_desc',
                    'Result language code, e.g. en. Blank uses API default.'
                  )
                ),
              ],
            },
            { title: groups.domains, fields: [includeDomains, excludeDomains] },
          ],
        },
      ]
    }

    case 'parallel': {
      const cache = (disableLabel: string): WebSearchField[] => [
        seconds('timeoutSeconds', 1, 120, t('ai_assist_ws_auto', 'Auto')),
        {
          key: 'maxAgeSeconds',
          kind: 'number',
          label: t('ai_assist_ws_max_cache_age', 'Max cache age'),
          description: t(
            'ai_assist_ws_parallel_max_cache_age_desc',
            'Seconds a cached page copy may be kept (minimum 600).'
          ),
          min: 600,
          max: 31_536_000,
          placeholder: '86400',
        },
        {
          key: 'disableCacheFallback',
          kind: 'toggle',
          label: t(
            'ai_assist_ws_parallel_disable_cache_fallback',
            'Disable cache fallback'
          ),
          description: disableLabel,
        },
      ]
      return [
        {
          tab: 'search',
          configKey: 'search',
          description: searchDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                maxResults(20),
                {
                  key: 'mode',
                  kind: 'select',
                  label: t('ai_assist_ws_parallel_mode', 'Search mode'),
                  description: t(
                    'ai_assist_ws_parallel_mode_desc',
                    'Search speed and depth mode. Fast (~700ms) is recommended for agents.'
                  ),
                  options: [
                    opt(
                      '',
                      t(
                        'ai_assist_ws_opt_advanced_default',
                        'Advanced (default)'
                      )
                    ),
                    opt('turbo', t('ai_assist_ws_opt_turbo', 'Turbo (~300ms)')),
                    opt(
                      'basic',
                      t('ai_assist_ws_opt_basic_500ms', 'Basic (~500ms)')
                    ),
                    opt(
                      'fast',
                      t('ai_assist_ws_opt_fast_700ms', 'Fast (~700ms)')
                    ),
                  ],
                },
                {
                  key: 'maxCharsTotal',
                  kind: 'number',
                  label: t(
                    'ai_assist_ws_parallel_total_chars',
                    'Total characters'
                  ),
                  description: t(
                    'ai_assist_ws_parallel_total_chars_desc',
                    'Maximum combined characters across all returned excerpts.'
                  ),
                  min: 1,
                  max: 10_000_000,
                  placeholder: unlimited,
                },
                {
                  ...country(
                    t(
                      'ai_assist_ws_parallel_country_desc',
                      'Two-letter country code for geo-targeting, such as us or gb.'
                    )
                  ),
                  key: 'location',
                },
                { ...startDate, key: 'afterDate' },
              ],
            },
            { title: groups.domains, fields: [includeDomains, excludeDomains] },
            {
              title: groups.timing,
              fields: cache(
                t(
                  'ai_assist_ws_parallel_disable_cache_fallback_desc',
                  'Require real-time live fetches only; fail if live crawl fails rather than returning cached copy.'
                )
              ),
            },
          ],
        },
        {
          tab: 'read',
          configKey: 'read',
          description: readDescription,
          groups: [
            {
              title: groups.essentials,
              fields: [
                {
                  key: 'mode',
                  kind: 'select',
                  label: t(
                    'ai_assist_ws_parallel_read_mode',
                    'Extraction mode'
                  ),
                  description: t(
                    'ai_assist_ws_parallel_read_mode_desc',
                    'Fast answers sooner. Advanced also reads complex pages.'
                  ),
                  options: [
                    byDefault,
                    opt('fast', t('ai_assist_ws_opt_fast', 'Fast')),
                    opt('advanced', t('ai_assist_ws_opt_advanced', 'Advanced')),
                  ],
                },
                {
                  key: 'fullContent',
                  kind: 'toggle',
                  defaultOn: true,
                  label: t(
                    'ai_assist_ws_parallel_full_page_content',
                    'Full page content'
                  ),
                  description: t(
                    'ai_assist_ws_parallel_full_page_content_desc',
                    'Extract full markdown content of the page. Turn off to retrieve excerpts only.'
                  ),
                },
                { key: 'maxCharsPerResult', ...pageCharacters(1, 1_000_000) },
              ],
            },
            {
              title: groups.timing,
              fields: cache(
                t(
                  'ai_assist_ws_parallel_disable_cache_fallback_extract_desc',
                  'Require real-time live extraction only without cached fallback.'
                )
              ),
            },
          ],
        },
      ]
    }

    case 'mcp':
      return [
        {
          tab: 'connection',
          configKey: null,
          groups: [
            {
              title: groups.advanced,
              fields: [seconds('timeoutSeconds', 1, 120, '30')],
            },
          ],
        },
        {
          tab: 'search',
          configKey: null,
          description: searchDescription,
          groups: [
            {
              title: groups.parameters,
              fields: [
                {
                  key: 'searchTool',
                  kind: 'text',
                  wide: true,
                  label: t('ai_assist_ws_mcp_search_tool', 'Search tool'),
                  description: t(
                    'ai_assist_ws_mcp_search_tool_desc',
                    'The name of the server tool that searches. Blank finds it automatically.'
                  ),
                  placeholder: t('ai_assist_ws_auto', 'Auto'),
                },
                maxResults(50, 10),
              ],
            },
          ],
        },
        {
          tab: 'read',
          configKey: null,
          description: readDescription,
          groups: [
            {
              title: groups.parameters,
              fields: [
                {
                  key: 'readTool',
                  kind: 'text',
                  wide: true,
                  label: t('ai_assist_ws_mcp_read_tool', 'Page reading tool'),
                  description: t(
                    'ai_assist_ws_mcp_read_tool_desc',
                    'The name of the server tool that reads a page. Blank finds it automatically.'
                  ),
                  placeholder: t('ai_assist_ws_auto', 'Auto'),
                },
              ],
            },
          ],
        },
      ]
  }
}

// ---- saved configuration to form and back ----

type Config = Record<string, unknown>
/** The values of a form, by the section they are saved in ('' for the root). */
export type WebSearchDraft = Record<string, SectionValues>

/** What Exa's old options mean now, as the server reads them too. */
function upgradeExa(options: Config): Config {
  const { livecrawl, numSentences, ...rest } = options
  return {
    ...(livecrawl === 'always' ? { maxAgeHours: 0 } : {}),
    ...(livecrawl === 'never' ? { maxAgeHours: -1 } : {}),
    ...(typeof numSentences === 'number'
      ? { highlightCharacters: numSentences * 1333 }
      : {}),
    ...rest,
    ...(rest.category === 'research paper' ? { category: 'publication' } : {}),
    ...(rest.category === 'linkedin profile' ? { category: 'people' } : {}),
  }
}

function fieldFromConfig(field: WebSearchField, saved: unknown): FieldValue {
  switch (field.kind) {
    case 'toggle':
      return typeof saved === 'boolean' ? saved : field.defaultOn === true
    case 'select': {
      const has = (value: string) =>
        field.options.some(option => option.value === value)
      if (!Array.isArray(saved)) {
        return saved !== undefined && has(String(saved)) ? String(saved) : ''
      }
      const joined = field.options.find(
        ({ value }) =>
          value.split(',').sort().join() === [...saved].sort().join()
      )
      return joined?.value ?? saved.find(value => has(value)) ?? ''
    }
    case 'list':
      return Array.isArray(saved) ? saved.join('\n') : ''
    case 'date':
      return typeof saved === 'string' ? saved.slice(0, 10) : ''
    default:
      return saved === undefined || saved === null ? '' : String(saved)
  }
}

type OptionRule = Parameters<typeof checkOption>[0]

const formatOf = (section: WebSearchSection, key: string) =>
  (section.provider &&
    (WEB_SEARCH_FORMATS as Record<string, Record<string, OptionRule>>)[
      section.provider
    ]?.[`${section.configKey ?? ''}.${key}`]) ||
  undefined

/** The typed entries of a list field. */
const listItems = (text: string, separator: 'comma' | 'space') =>
  text
    .split(separator === 'space' ? /[\s,]+/ : /[\n,]+/)
    .map(item => item.trim())
    .filter(Boolean)

/** Why a typed text or list cannot be kept. */
function formatError(
  t: TFunction,
  field: WebSearchField,
  value: FieldValue,
  rule: OptionRule
): string | undefined {
  const text = String(value).trim()
  if (!text) return undefined
  const checked = checkOption(
    rule,
    field.kind === 'list' ? listItems(text, field.separator) : text
  )
  // The server limits the characters of a list's entries taken together
  const { maxChars } = rule as { maxChars?: number }
  if (
    maxChars &&
    Array.isArray(checked.value) &&
    checked.value.join(',').length >= maxChars
  ) {
    return t(
      'ai_assist_ws_error_too_long',
      'Use at most __max__ characters.',
      { max: maxChars }
    )
  }
  switch (checked.error) {
    case 'too_long':
      return t(
        'ai_assist_ws_error_too_long',
        'Use at most __max__ characters.',
        { max: checked.max }
      )
    case 'too_many':
      return t('ai_assist_ws_error_too_many', 'Use at most __max__ entries.', {
        max: checked.max,
      })
    case 'format':
      return t(
        'ai_assist_ws_error_format',
        '“__value__” is not in the expected format.',
        { value: checked.value, interpolation: { escapeValue: false } }
      )
  }
}

/** The value to save, or undefined to leave the choice to the API. */
function fieldToConfig(
  field: WebSearchField,
  value: FieldValue,
  rule?: OptionRule
): unknown {
  if (field.kind === 'toggle') {
    return value === (field.defaultOn === true) ? undefined : value
  }
  const text = String(value).trim()
  if (!text) return undefined
  switch (field.kind) {
    case 'number': {
      const parsed = field.decimals ? Number(text) : Math.trunc(Number(text))
      return Number.isFinite(parsed)
        ? Math.min(field.max ?? parsed, Math.max(field.min, parsed))
        : undefined
    }
    case 'list': {
      const items = listItems(text, field.separator)
      if (items.length === 0) return undefined
      return (rule && checkOption(rule, items).value) || items
    }
    case 'select':
      if (field.stores === 'number') return Number(text)
      return field.stores === 'list' ? text.split(',') : text
    case 'text':
      return (rule && checkOption(rule, text).value) || text
    default:
      return text
  }
}

const sectionFields = (section: WebSearchSection) =>
  section.groups.flatMap(group => group.fields)

/** What is wrong with a typed number. Nothing typed is the API's default. */
export function numberError(
  t: TFunction,
  value: string,
  { min, max, decimals }: { min: number; max?: number; decimals?: boolean }
): string | undefined {
  const text = value.trim()
  if (!text) return undefined
  const pattern = decimals ? /^-?\d+(\.\d+)?$/ : /^-?\d+$/
  const number = Number(text)
  if (pattern.test(text) && number >= min && number <= (max ?? number)) {
    return undefined
  }
  if (max === undefined) {
    return t(
      'ai_assist_ws_error_whole_min',
      'Enter a whole number of at least __min__.',
      { min }
    )
  }
  return decimals
    ? t(
        'ai_assist_ws_error_number_range',
        'Enter a number from __min__ to __max__.',
        { min, max }
      )
    : t(
        'ai_assist_ws_error_whole_range',
        'Enter a whole number from __min__ to __max__.',
        { min, max }
      )
}

/**
 * The typed credentials as they are saved, and what is wrong with them: only
 * the providers set up by addresses have something to check here.
 */
export function checkCredentials(
  t: TFunction,
  type: WebSearchProviderType,
  entries: string[]
): { values: string[]; error?: string } {
  const rule = (WEB_SEARCH_URLS as Record<string, { bare: boolean }>)[type]
  if (!rule) return { values: entries }
  const checked = entries.map(entry => checkUrl(rule, entry))
  const bad = checked.find(result => result.error)
  return {
    values: checked.map((result, index) => result.value ?? entries[index]),
    error: !bad
      ? undefined
      : bad.error === 'extras'
        ? t(
            'ai_assist_ws_error_url_extras',
            'Remove the user name, password, query or fragment from the URL.'
          )
        : t(
            'ai_assist_admin_error_base_url_invalid',
            'Enter a valid http:// or https:// URL.'
          ),
  }
}

/** Options that are the two ends of a range. */
const RANGES = [
  ['startDate', 'endDate'],
  ['startPublishedDate', 'endPublishedDate'],
  ['afterDate', 'beforeDate'],
  ['pubYearMin', 'pubYearMax'],
]

/** What keeps a form from being saved, by `section.field`. */
export function draftErrors(
  t: TFunction,
  sections: WebSearchSection[],
  draft: WebSearchDraft
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const section of sections) {
    const key = section.configKey ?? ''
    const values = draft[key]
    const shown = sectionFields(section).filter(
      field => field.when?.(values) ?? true
    )
    for (const field of shown) {
      const rule = formatOf(section, field.key)
      const error =
        field.kind === 'number'
          ? numberError(t, String(values[field.key]), field)
          : rule && formatError(t, field, values[field.key], rule)
      if (error) errors[`${key}.${field.key}`] = error
    }
    for (const [from, to] of RANGES) {
      const end = shown.find(field => field.key === to)
      if (!end || !shown.some(field => field.key === from)) continue
      const first = String(values[from]).trim()
      const last = String(values[to]).trim()
      if (!first || !last) continue
      // Dates are YYYY-MM-DD, so they order as text
      if (end.kind === 'date' && first > last) {
        errors[`${key}.${to}`] = t(
          'ai_assist_ws_error_date_range',
          'The end date is before the start date.'
        )
      } else if (end.kind === 'number' && Number(first) > Number(last)) {
        errors[`${key}.${to}`] ??= t(
          'ai_assist_ws_error_year_range',
          'The last year is before the first year.'
        )
      }
    }
  }
  return errors
}

export function draftFromConfig(
  type: WebSearchProviderType,
  sections: WebSearchSection[],
  config: object = {}
): WebSearchDraft {
  const draft: WebSearchDraft = {}
  for (const section of sections) {
    const key = section.configKey ?? ''
    const stored = ((section.configKey
      ? (config as Config)[section.configKey]
      : config) ?? {}) as Config
    const saved = type === 'exa' ? upgradeExa(stored) : stored
    draft[key] ??= {}
    for (const field of sectionFields(section)) {
      draft[key][field.key] = fieldFromConfig(field, saved[field.key])
    }
  }
  return draft
}

/** The options to save: only what is shown and differs from the API's default. */
export function configFromDraft(
  sections: WebSearchSection[],
  draft: WebSearchDraft
): Config {
  const config: Config = {}
  for (const section of sections) {
    const values = draft[section.configKey ?? '']
    const options = Object.fromEntries(
      sectionFields(section)
        .filter(field => field.when?.(values) ?? true)
        .map(field => [
          field.key,
          fieldToConfig(
            field,
            values[field.key],
            formatOf(section, field.key)
          ),
        ])
        .filter(([, value]) => value !== undefined)
    )
    if (!section.configKey) Object.assign(config, options)
    else if (Object.keys(options).length > 0) {
      config[section.configKey] = options
    }
  }
  return config
}
