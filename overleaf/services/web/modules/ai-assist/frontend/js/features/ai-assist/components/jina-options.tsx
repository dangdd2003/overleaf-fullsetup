import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  JinaProviderConfig,
  JinaReadOptions,
  JinaSearchOptions,
} from '../providers/types'

/**
 * The Jina options as the form edits them: text as typed, and '' for "use the
 * API's default". jinaOptionsFromDraft turns it back into the stored options,
 * leaving out everything left at the default.
 */
export type JinaDraft = {
  maxResults: string
  includeContent: boolean
  type: '' | 'news'
  country: string
  language: string
  location: string
  includeDomains: string
  engine: '' | 'browser' | 'direct' | 'cf-browser-rendering'
  timeout: string
  targetSelector: string
  removeSelector: string
  retainImages: '' | 'none' | 'alt'
  withGeneratedAlt: boolean
  withIframe: boolean
  withShadowDom: boolean
  respondWith: '' | 'readerlm-v2'
  proxy: string
  locale: string
  noCache: boolean
  dnt: boolean
  tokenBudget: string
  waitForSelector: string
  cacheTolerance: string
}

type FlagKey = {
  [K in keyof JinaDraft]: JinaDraft[K] extends boolean ? K : never
}[keyof JinaDraft]

type StringKey<T> = {
  [K in keyof T]: T[K] extends string ? K : never
}[keyof T]

export function draftFromJina(config?: JinaProviderConfig): JinaDraft {
  const search = config?.search ?? {}
  const read = config?.read ?? {}
  const number = (value?: number) => (value === undefined ? '' : String(value))
  return {
    maxResults: number(search.maxResults),
    includeContent: search.includeContent ?? false,
    type: search.type ?? '',
    country: search.country ?? '',
    language: search.language ?? '',
    location: search.location ?? '',
    includeDomains: (search.includeDomains ?? []).join(', '),
    engine: read.engine ?? '',
    timeout: number(read.timeout),
    targetSelector: read.targetSelector ?? '',
    removeSelector: read.removeSelector ?? '',
    retainImages: read.retainImages ?? '',
    withGeneratedAlt: read.withGeneratedAlt ?? false,
    withIframe: read.withIframe ?? false,
    withShadowDom: read.withShadowDom ?? false,
    respondWith: read.respondWith ?? '',
    proxy: read.proxy ?? '',
    locale: read.locale ?? '',
    noCache: read.noCache ?? false,
    dnt: read.dnt ?? false,
    tokenBudget: number(read.tokenBudget),
    waitForSelector: read.waitForSelector ?? '',
    cacheTolerance: number(read.cacheTolerance),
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

function inRange(raw: string, min: number, max: number) {
  const parsed = Math.trunc(Number(raw))
  return raw.trim() && Number.isFinite(parsed)
    ? Math.min(max, Math.max(min, parsed))
    : undefined
}

/** Leaves out what is hidden in the form, such as options Jina ignores together. */
export function jinaOptionsFromDraft(draft: JinaDraft): {
  search?: JinaSearchOptions
  read?: JinaReadOptions
} {
  const search = withoutEmpty({
    maxResults: inRange(draft.maxResults, 1, 20),
    includeContent: draft.includeContent,
    type: draft.type || undefined,
    country: draft.country.trim().toLowerCase(),
    language: draft.language.trim().toLowerCase(),
    location: draft.location.trim(),
    includeDomains: domains(draft.includeDomains),
  }) as JinaSearchOptions
  const read = withoutEmpty({
    engine: draft.engine || undefined,
    timeout: inRange(draft.timeout, 1, 180),
    targetSelector: draft.targetSelector.trim(),
    removeSelector: draft.removeSelector.trim(),
    retainImages: draft.retainImages || undefined,
    withGeneratedAlt: draft.respondWith ? undefined : draft.withGeneratedAlt,
    withIframe: draft.withIframe,
    withShadowDom: draft.withShadowDom,
    respondWith: draft.respondWith || undefined,
    proxy: draft.proxy.trim().toLowerCase(),
    locale: draft.locale.trim(),
    noCache: draft.noCache,
    dnt: draft.dnt,
    tokenBudget: inRange(draft.tokenBudget, 1, Number.MAX_SAFE_INTEGER),
    waitForSelector: draft.waitForSelector.trim(),
    cacheTolerance: draft.noCache
      ? undefined
      : inRange(draft.cacheTolerance, 0, Number.MAX_SAFE_INTEGER),
  }) as JinaReadOptions
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  }
}

type Choice = { value: string; label: string }

/**
 * The options in the order Jina's reference lists them: the Search API's
 * parameters, then the Reader API's headers.
 */
export default function JinaOptions({
  draft,
  onChange,
}: {
  draft: JinaDraft
  onChange: (next: JinaDraft) => void
}) {
  const { t } = useTranslation()
  const setFlag = (key: FlagKey, value: boolean) =>
    onChange({ ...draft, [key]: value })
  const setText = (key: StringKey<JinaDraft>, value: string) =>
    onChange({ ...draft, [key]: value })

  const id = (key: keyof JinaDraft) => `ai-web-search-jina-${key}`

  const toggle = (key: FlagKey, label: string, description: string) => (
    <ToggleSetting
      id={id(key)}
      label={label}
      description={description}
      checked={draft[key]}
      onChange={value => setFlag(key, value)}
    />
  )

  const dropdown = (
    key: StringKey<JinaDraft>,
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
      value={draft[key]}
      onChange={value => setText(key, value)}
    />
  )

  const text = (
    key: StringKey<JinaDraft>,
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
      value={draft[key]}
      onChange={value => setText(key, value)}
      {...extra}
    />
  )

  return (
    <>
      <ApiHeading
        title={t('ai_assist_ws_api_search', 'Search API')}
        description={t(
          'ai_assist_ws_api_search_desc',
          'Used for every web_search. Blank fields use the default each one names.'
        )}
      />
      <SettingsGroup title={t('ai_assist_ws_group_essentials', 'Essentials')}>
        {text(
          'maxResults',
          t('ai_assist_ws_max_results', 'Max results'),
          t(
            'ai_assist_ws_jina_max_results_desc',
            'Results per search, from 1 to 20. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 20 }
        )}
        {toggle(
          'includeContent',
          t('ai_assist_ws_include_page_content', 'Include page content'),
          t(
            'ai_assist_ws_jina_include_content_desc',
            "Read each result's page and choose snippets from it. Slower and uses more tokens."
          )
        )}
        {dropdown(
          'type',
          t('ai_assist_ws_jina_result_type', 'Result type'),
          t(
            'ai_assist_ws_jina_result_type_desc',
            'News returns only news articles and uses more tokens.'
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_web_default', 'Web (default)'),
            },
            { value: 'news', label: t('ai_assist_ws_opt_news', 'News') },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_region', 'Region')}>
        {text(
          'country',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_jina_country_desc',
            'Two-letter country code for results, such as us or gb.'
          ),
          'us'
        )}
        {text(
          'language',
          t('ai_assist_ws_language', 'Language'),
          t(
            'ai_assist_ws_jina_language_desc',
            'Language code for results, such as en or zh-cn.'
          ),
          'en'
        )}
        {text(
          'location',
          t('ai_assist_ws_location', 'Location'),
          t(
            'ai_assist_ws_jina_location_desc',
            'Search as if from this place, such as Berlin.'
          ),
          'Berlin',
          { wide: true }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_domains', 'Domains')}>
        {text(
          'includeDomains',
          t('ai_assist_ws_only_these_domains', 'Only these domains'),
          t(
            'ai_assist_ws_jina_domains_desc',
            'Return results from these domains only, separated by commas.'
          ),
          'arxiv.org, ctan.org',
          { wide: true }
        )}
      </SettingsGroup>

      <ApiHeading
        title={t('ai_assist_ws_api_reader', 'Reader API')}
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
            'ai_assist_ws_jina_engine_desc',
            "Browser runs the page's JavaScript first. Direct reads the HTML only and is faster."
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_auto_default', 'Auto (default)'),
            },
            {
              value: 'browser',
              label: t('ai_assist_ws_opt_browser', 'Browser'),
            },
            { value: 'direct', label: t('ai_assist_ws_opt_direct', 'Direct') },
            {
              value: 'cf-browser-rendering',
              label: t('ai_assist_ws_opt_cloudflare', 'Cloudflare'),
            },
          ]
        )}
        {text(
          'timeout',
          t('ai_assist_ws_timeout', 'Timeout'),
          t(
            'ai_assist_ws_jina_timeout_desc',
            'Seconds to wait for the page to load, from 1 to 180.'
          ),
          t('ai_assist_ws_auto', 'Auto'),
          { type: 'number', min: 1, max: 180 }
        )}
        {text(
          'tokenBudget',
          t('ai_assist_ws_token_budget', 'Token budget'),
          t(
            'ai_assist_ws_jina_token_budget_desc',
            'Most tokens a page may use; longer pages fail.'
          ),
          t('ai_assist_ws_none', 'None'),
          { type: 'number', min: 1 }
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
          'main, article',
          { wide: true }
        )}
        {text(
          'removeSelector',
          t('ai_assist_remove', 'Remove'),
          t(
            'ai_assist_ws_jina_remove_selector_desc',
            'CSS selectors of the parts to strip, such as nav or footer.'
          ),
          'nav, footer, .sidebar',
          { wide: true }
        )}
        {text(
          'waitForSelector',
          t('ai_assist_ws_wait_for', 'Wait for'),
          t(
            'ai_assist_ws_jina_wait_for_desc',
            'CSS selectors to wait for before reading the page.'
          ),
          '#content',
          { wide: true }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_media', 'Media')}>
        {dropdown(
          'retainImages',
          t('ai_assist_ws_images', 'Images'),
          t(
            'ai_assist_ws_jina_images_desc',
            'Keep images in the page text, keep only their alt text, or remove them.'
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_keep_default', 'Keep (default)'),
            },
            {
              value: 'alt',
              label: t('ai_assist_ws_opt_alt_text_only', 'Alt text only'),
            },
            { value: 'none', label: t('ai_assist_remove', 'Remove') },
          ]
        )}
        {!draft.respondWith &&
          toggle(
            'withGeneratedAlt',
            t(
              'ai_assist_ws_generate_image_descriptions',
              'Generate image descriptions'
            ),
            t(
              'ai_assist_ws_jina_generated_alt_desc',
              'Describe images that have no alt text.'
            )
          )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_advanced', 'Advanced')}>
        {toggle(
          'noCache',
          t('ai_assist_ws_bypass_cache', 'Bypass cache'),
          t(
            'ai_assist_ws_jina_bypass_cache_desc',
            "Always read a fresh copy instead of Jina's cached one."
          )
        )}
        {!draft.noCache &&
          text(
            'cacheTolerance',
            t('ai_assist_ws_max_cache_age', 'Max cache age'),
            t(
              'ai_assist_ws_jina_cache_age_desc',
              'Seconds a cached copy may be old.'
            ),
            '3600',
            { type: 'number', min: 0 }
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
            'ai_assist_ws_jina_processing_desc',
            'ReaderLM-v2 converts pages to Markdown with a language model.'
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
            'ai_assist_ws_jina_dnt_desc',
            'Ask Jina not to cache or log the request.'
          )
        )}
      </SettingsGroup>
    </>
  )
}
