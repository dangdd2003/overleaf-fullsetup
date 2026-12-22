import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  WebsearchapiProviderConfig,
  WebsearchapiScrapeOptions,
  WebsearchapiSearchOptions,
} from '../providers/types'

/**
 * The WebSearchAPI.ai options as the form edits them: text as typed, and ''
 * for "use the API's default". websearchapiOptionsFromDraft turns it back into
 * the stored options, leaving out everything left at the default.
 */
export type WebsearchapiDraft = {
  maxResults: string
  country: string
  language: string
  sortBy: '' | 'relevance' | 'date'
  safeSearch: boolean
  includeDomains: string
  excludeDomains: string
  includeContent: boolean
  contentLength: '' | 'short' | 'medium' | 'long'
  includeAnswer: boolean
  answerLength: '' | 'short' | 'medium' | 'long'
  timeframe: '' | 'day' | 'week' | 'month' | 'year'
  siteSearch: string
  exactTerms: string
  excludeTerms: string
  fileType: string
  engine: '' | 'direct' | 'browser' | 'cf-browser-rendering'
  timeout: string
  tokenBudget: string
  retainImages: '' | 'all' | 'none'
  targetSelector: string
  removeSelector: string
  respondWith: '' | 'default' | 'readerlm-v2'
  proxy: string
  locale: string
  withGeneratedAlt: boolean
  withIframe: boolean
  withShadowDom: boolean
  noCache: boolean
  dnt: boolean
}

type FlagKey = {
  [K in keyof WebsearchapiDraft]: WebsearchapiDraft[K] extends boolean
    ? K
    : never
}[keyof WebsearchapiDraft]

export function draftFromWebsearchapi(
  config?: WebsearchapiProviderConfig
): WebsearchapiDraft {
  const search = config?.search ?? {}
  const scrape = config?.scrape ?? {}
  return {
    maxResults:
      search.maxResults === undefined ? '' : String(search.maxResults),
    country: search.country ?? '',
    language: search.language ?? '',
    sortBy: search.sortBy ?? '',
    safeSearch: search.safeSearch ?? true,
    includeDomains: (search.includeDomains ?? []).join(', '),
    excludeDomains: (search.excludeDomains ?? []).join(', '),
    includeContent: search.includeContent ?? false,
    contentLength: search.contentLength ?? '',
    includeAnswer: search.includeAnswer ?? false,
    answerLength: search.answerLength ?? '',
    timeframe: search.timeframe ?? '',
    siteSearch: search.siteSearch ?? '',
    exactTerms: search.exactTerms ?? '',
    excludeTerms: search.excludeTerms ?? '',
    fileType: search.fileType ?? '',
    engine: scrape.engine ?? '',
    timeout: scrape.timeout === undefined ? '' : String(scrape.timeout),
    tokenBudget:
      scrape.tokenBudget === undefined ? '' : String(scrape.tokenBudget),
    retainImages: scrape.retainImages ?? '',
    targetSelector: scrape.targetSelector ?? '',
    removeSelector: scrape.removeSelector ?? '',
    respondWith: scrape.respondWith ?? '',
    proxy: scrape.proxy ?? '',
    locale: scrape.locale ?? '',
    withGeneratedAlt: scrape.withGeneratedAlt ?? false,
    withIframe: scrape.withIframe ?? false,
    withShadowDom: scrape.withShadowDom ?? false,
    noCache: scrape.noCache ?? false,
    dnt: scrape.dnt ?? false,
  }
}

function domains(text: string) {
  return text
    .split(/[\s,]+/)
    .map(domain => domain.trim())
    .filter(Boolean)
}

function withoutEmpty<T extends object>(object: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) =>
        value !== undefined &&
        value !== '' &&
        value !== false &&
        !(Array.isArray(value) && value.length === 0)
    )
  ) as Partial<T>
}

export function websearchapiOptionsFromDraft(draft: WebsearchapiDraft): {
  search?: WebsearchapiSearchOptions
  scrape?: WebsearchapiScrapeOptions
} {
  const timeout = Math.trunc(Number(draft.timeout))
  const maxResults = Math.trunc(Number(draft.maxResults))
  const tokenBudget = Math.trunc(Number(draft.tokenBudget))
  const search = withoutEmpty({
    maxResults:
      draft.maxResults.trim() && Number.isFinite(maxResults)
        ? Math.min(20, Math.max(1, maxResults))
        : undefined,
    country: draft.country.trim().toLowerCase(),
    language: draft.language.trim().toLowerCase(),
    sortBy: draft.sortBy || undefined,
    includeDomains: domains(draft.includeDomains),
    excludeDomains: domains(draft.excludeDomains),
    includeContent: draft.includeContent,
    contentLength: draft.includeContent ? draft.contentLength : '',
    includeAnswer: draft.includeAnswer,
    answerLength: draft.includeAnswer ? draft.answerLength : '',
    timeframe: draft.timeframe || undefined,
    siteSearch: draft.siteSearch.trim().toLowerCase(),
    exactTerms: draft.exactTerms.trim(),
    excludeTerms: draft.excludeTerms.trim(),
    fileType: draft.fileType.trim().replace(/^\./, '').toLowerCase(),
  }) as WebsearchapiSearchOptions
  // On is the API's default, so only turning it off is worth sending
  if (!draft.safeSearch) search.safeSearch = false
  const scrape = withoutEmpty({
    engine: draft.engine || undefined,
    timeout:
      draft.timeout.trim() && Number.isFinite(timeout)
        ? Math.min(120, Math.max(1, timeout))
        : undefined,
    tokenBudget:
      draft.tokenBudget.trim() && Number.isFinite(tokenBudget)
        ? Math.min(1000000, Math.max(100, tokenBudget))
        : undefined,
    retainImages: draft.retainImages || undefined,
    targetSelector: draft.targetSelector.trim(),
    removeSelector: draft.removeSelector.trim(),
    respondWith: draft.respondWith || undefined,
    proxy: draft.proxy.trim().toLowerCase(),
    locale: draft.locale.trim(),
    withGeneratedAlt: draft.withGeneratedAlt,
    withIframe: draft.withIframe,
    withShadowDom: draft.withShadowDom,
    noCache: draft.noCache,
    dnt: draft.dnt,
  }) as WebsearchapiScrapeOptions
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(scrape).length > 0 ? { scrape } : {}),
  }
}

type Choice = { value: string; label: string }

const LENGTHS: Choice[] = [
  { value: '', label: 'Medium (default)' },
  { value: 'short', label: 'Short' },
  { value: 'long', label: 'Long' },
]

/**
 * The options in the order the WebSearchAPI.ai reference lists them: the
 * Search API's content, search, domain and advanced parameters, then the
 * Scraper API's essential, timing, content selection, media and advanced ones.
 */
export default function WebsearchapiOptions({
  draft,
  onChange,
}: {
  draft: WebsearchapiDraft
  onChange: (next: WebsearchapiDraft) => void
}) {
  const { t } = useTranslation()
  const lengths: Choice[] = [
    {
      value: '',
      label: t('ai_assist_ws_opt_medium_default', 'Medium (default)'),
    },
    { value: 'short', label: t('ai_assist_ws_opt_short', 'Short') },
    { value: 'long', label: t('ai_assist_ws_opt_long', 'Long') },
  ]
  const set = <K extends keyof WebsearchapiDraft>(
    key: K,
    value: WebsearchapiDraft[K]
  ) => onChange({ ...draft, [key]: value })

  const id = (key: keyof WebsearchapiDraft) =>
    `ai-web-search-websearchapi-${key}`

  const toggle = (key: FlagKey, label: string, description: string) => (
    <ToggleSetting
      id={id(key)}
      label={label}
      description={description}
      checked={draft[key]}
      onChange={value => set(key, value)}
    />
  )

  const dropdown = (
    key: Exclude<keyof WebsearchapiDraft, FlagKey>,
    label: string,
    description: string,
    options: Choice[]
  ) => (
    <DropdownSetting
      id={id(key)}
      label={label}
      description={description}
      width="wide"
      options={options}
      value={draft[key] as string}
      onChange={value => set(key, value as WebsearchapiDraft[typeof key])}
    />
  )

  const text = (
    key: Exclude<keyof WebsearchapiDraft, FlagKey>,
    label: string,
    description: string,
    placeholder: string,
    extra: { wide?: boolean; type?: 'number'; min?: number; max?: number } = {}
  ) => (
    <TextSetting
      id={id(key)}
      label={label}
      description={description}
      placeholder={placeholder}
      value={draft[key] as string}
      onChange={value => set(key, value as WebsearchapiDraft[typeof key])}
      {...extra}
    />
  )

  return (
    <>
      <ApiHeading
        title={t('ai_assist_ws_api_search', 'Search API')}
        description={t(
          'ai_assist_ws_websearchapi_search_api_desc',
          'Used for every web_search. Blank fields use the default each one names, and a filter the assistant sets for one search wins over yours.'
        )}
      />
      <SettingsGroup title={t('ai_assist_ws_group_essentials', 'Essentials')}>
        {text(
          'maxResults',
          t('ai_assist_ws_max_results', 'Max results'),
          t(
            'ai_assist_ws_websearchapi_max_results_desc',
            'Results per search, from 1 to 20. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 20 }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_content', 'Content')}>
        {toggle(
          'includeContent',
          t('ai_assist_ws_include_page_content', 'Include page content'),
          t(
            'ai_assist_ws_websearchapi_include_content_desc',
            "Extract each result's main text and choose snippets from it. 2 provider credits per search instead of 1."
          )
        )}
        {draft.includeContent &&
          dropdown(
            'contentLength',
            t('ai_assist_ws_websearchapi_content_length', 'Content length'),
            t(
              'ai_assist_ws_websearchapi_content_length_desc',
              'How much text to extract from each result.'
            ),
            lengths
          )}
        {toggle(
          'includeAnswer',
          t('ai_assist_ws_generate_answer', 'Generate an answer'),
          t(
            'ai_assist_ws_websearchapi_generate_answer_desc',
            'Add an AI-written answer based on the results. +1 provider credit per search.'
          )
        )}
        {draft.includeAnswer &&
          dropdown(
            'answerLength',
            t('ai_assist_ws_websearchapi_answer_length', 'Answer length'),
            t(
              'ai_assist_ws_websearchapi_answer_length_desc',
              'How long the generated answer is.'
            ),
            lengths
          )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_search', 'Search')}>
        {text(
          'country',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_websearchapi_country_desc',
            'Two-letter country code for results, such as us, uk or ca. Default us.'
          ),
          'us'
        )}
        {text(
          'language',
          t('ai_assist_ws_language', 'Language'),
          t(
            'ai_assist_ws_websearchapi_language_desc',
            'Two-letter language code for results, such as en, fr or es. Default en.'
          ),
          'en'
        )}
        {toggle(
          'safeSearch',
          t('ai_assist_ws_safe_search', 'Safe search'),
          t(
            'ai_assist_ws_safe_search_on_desc',
            'Filter out explicit results. On by default.'
          )
        )}
        {dropdown(
          'timeframe',
          t('ai_assist_ws_time_range', 'Time range'),
          t('ai_assist_ws_time_range_desc', 'Only results from this window.'),
          [
            {
              value: '',
              label: t(
                'ai_assist_ws_opt_any_time_default',
                'Any time (default)'
              ),
            },
            { value: 'day', label: t('ai_assist_ws_opt_past_day', 'Past day') },
            {
              value: 'week',
              label: t('ai_assist_ws_opt_past_week', 'Past week'),
            },
            {
              value: 'month',
              label: t('ai_assist_ws_opt_past_month', 'Past month'),
            },
            {
              value: 'year',
              label: t('ai_assist_ws_opt_past_year', 'Past year'),
            },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_domains', 'Domains')}>
        {text(
          'includeDomains',
          t('ai_assist_ws_only_these_domains', 'Only these domains'),
          t(
            'ai_assist_ws_websearchapi_domains_desc',
            'Return results from these domains only, separated by commas.'
          ),
          'arxiv.org, ctan.org',
          { wide: true }
        )}
        {text(
          'excludeDomains',
          t('ai_assist_ws_never_these_domains', 'Never these domains'),
          t(
            'ai_assist_ws_never_these_domains_desc',
            'Leave out results from these domains, separated by commas.'
          ),
          'pinterest.com',
          { wide: true }
        )}
        {text(
          'siteSearch',
          t('ai_assist_ws_websearchapi_only_this_site', 'Only this site'),
          t(
            'ai_assist_ws_websearchapi_only_this_site_desc',
            'Search a single website only.'
          ),
          'ctan.org',
          { wide: true }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_advanced', 'Advanced')}>
        {dropdown(
          'sortBy',
          t('ai_assist_ws_websearchapi_sort_by', 'Sort results by'),
          t(
            'ai_assist_ws_websearchapi_sort_by_desc',
            'Most relevant first, or newest first.'
          ),
          [
            {
              value: '',
              label: t(
                'ai_assist_ws_opt_relevance_default',
                'Relevance (default)'
              ),
            },
            { value: 'date', label: t('ai_assist_ws_opt_date', 'Date') },
          ]
        )}
        {text(
          'exactTerms',
          t('ai_assist_ws_websearchapi_exact_phrase', 'Exact phrase'),
          t(
            'ai_assist_ws_websearchapi_exact_phrase_desc',
            'Only pages containing this exact word or phrase.'
          ),
          'LaTeX',
          { wide: true }
        )}
        {text(
          'excludeTerms',
          t('ai_assist_ws_websearchapi_without_words', 'Without words'),
          t(
            'ai_assist_ws_websearchapi_without_words_desc',
            'Leave out pages containing these words.'
          ),
          'forum',
          { wide: true }
        )}
        {text(
          'fileType',
          t('ai_assist_ws_websearchapi_file_type', 'File type'),
          t(
            'ai_assist_ws_websearchapi_file_type_desc',
            'Only files of this type, such as pdf.'
          ),
          'pdf'
        )}
      </SettingsGroup>

      <ApiHeading
        title={t('ai_assist_ws_api_scraper', 'Scraper API')}
        description={t(
          'ai_assist_ws_api_read_page_desc',
          'Used when web_fetch reads a page.'
        )}
      />
      <SettingsGroup title={t('ai_assist_ws_group_essentials', 'Essentials')}>
        {dropdown(
          'engine',
          t('ai_assist_ws_engine', 'Engine'),
          t(
            'ai_assist_ws_websearchapi_engine_desc',
            "Direct reads the page's HTML (1 provider credit). Browser runs the page's JavaScript first (2 provider credits). Cloudflare uses Cloudflare's browser rendering."
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_direct_default', 'Direct (default)'),
            },
            {
              value: 'browser',
              label: t('ai_assist_ws_opt_browser', 'Browser'),
            },
            {
              value: 'cf-browser-rendering',
              label: t('ai_assist_ws_opt_cloudflare', 'Cloudflare'),
            },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_timing', 'Timing')}>
        {text(
          'timeout',
          t('ai_assist_ws_timeout', 'Timeout'),
          t(
            'ai_assist_ws_websearchapi_timeout_desc',
            'Seconds to wait for the page to load, from 1 to 120. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 120 }
        )}
        {text(
          'tokenBudget',
          t('ai_assist_ws_token_budget', 'Token budget'),
          t(
            'ai_assist_ws_websearchapi_token_budget_desc',
            'Most tokens a page may return, from 100 to 1000000.'
          ),
          t('ai_assist_ws_none', 'None'),
          { type: 'number', min: 100, max: 1000000 }
        )}
      </SettingsGroup>
      <SettingsGroup
        title={t('ai_assist_ws_group_content_selection', 'Content selection')}
      >
        {text(
          'targetSelector',
          t('ai_assist_ws_read_only', 'Read only'),
          t(
            'ai_assist_ws_read_only_desc',
            'CSS selectors of the parts to extract, such as main or article.'
          ),
          'main, article, .content',
          { wide: true }
        )}
        {text(
          'removeSelector',
          t('ai_assist_remove', 'Remove'),
          t(
            'ai_assist_ws_websearchapi_remove_selector_desc',
            'CSS selectors of the parts to strip, such as header, footer or nav.'
          ),
          'header, footer, nav, .ads',
          { wide: true }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_media', 'Media')}>
        {toggle(
          'withGeneratedAlt',
          t(
            'ai_assist_ws_generate_image_descriptions',
            'Generate image descriptions'
          ),
          t(
            'ai_assist_ws_websearchapi_generated_alt_desc',
            'Describe images with AI-written alt text. +1 provider credit per page.'
          )
        )}
        {dropdown(
          'retainImages',
          t('ai_assist_ws_images', 'Images'),
          t(
            'ai_assist_ws_websearchapi_images_desc',
            'Keep images in the page text, or remove them all.'
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_keep_default', 'Keep (default)'),
            },
            { value: 'none', label: t('ai_assist_remove', 'Remove') },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_advanced', 'Advanced')}>
        {toggle(
          'noCache',
          t('ai_assist_ws_bypass_cache', 'Bypass cache'),
          t(
            'ai_assist_ws_websearchapi_bypass_cache_desc',
            "Always read a fresh copy instead of WebSearchAPI.ai's cached one."
          )
        )}
        {toggle(
          'withIframe',
          t('ai_assist_ws_include_iframes', 'Include iframes'),
          t(
            'ai_assist_ws_include_iframes_desc',
            'Also extract content inside iframes.'
          )
        )}
        {toggle(
          'withShadowDom',
          t('ai_assist_ws_include_shadow_dom', 'Include Shadow DOM'),
          t(
            'ai_assist_ws_include_shadow_dom_desc',
            'Also extract content inside Shadow DOM.'
          )
        )}
        {dropdown(
          'respondWith',
          t('ai_assist_ws_processing', 'Processing'),
          t(
            'ai_assist_ws_websearchapi_processing_desc',
            'ReaderLM-v2 converts pages with an enhanced model.'
          ),
          [
            { value: '', label: t('ai_assist_ws_opt_default', 'Default') },
            { value: 'readerlm-v2', label: 'ReaderLM-v2' },
          ]
        )}
        {text(
          'proxy',
          t('ai_assist_ws_proxy_location', 'Proxy location'),
          t(
            'ai_assist_ws_proxy_location_desc',
            'auto, none, or a two-letter country code such as us.'
          ),
          'auto'
        )}
        {text(
          'locale',
          t('ai_assist_ws_browser_locale', 'Browser locale'),
          t(
            'ai_assist_ws_browser_locale_desc',
            'The locale the page is read in, such as en-US.'
          ),
          'en-US'
        )}
        {toggle(
          'dnt',
          t('ai_assist_ws_do_not_track', 'Do Not Track'),
          t(
            'ai_assist_ws_websearchapi_dnt_desc',
            'Send the Do Not Track header.'
          )
        )}
      </SettingsGroup>
    </>
  )
}
