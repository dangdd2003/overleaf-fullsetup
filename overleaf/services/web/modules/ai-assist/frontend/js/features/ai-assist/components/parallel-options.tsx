import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  ParallelExtractOptions,
  ParallelProviderConfig,
  ParallelSearchMode,
  ParallelSearchOptions,
} from '../providers/types'

/**
 * The Parallel options as the form edits them: text as typed, and '' for "use the
 * API's default". parallelOptionsFromDraft turns it back into stored options.
 * See https://docs.parallel.ai/search/search-quickstart and https://docs.parallel.ai/extract
 */
export type ParallelDraft = {
  // Search options
  maxResults: string
  mode: '' | ParallelSearchMode
  location: string
  includeDomains: string
  excludeDomains: string
  afterDate: string
  maxCharsTotal: string
  maxCharsPerResult: string
  maxAgeSeconds: string
  timeoutSeconds: string
  disableCacheFallback: boolean

  // Extract / Read options
  readFullContent: boolean
  readMaxCharsPerResult: string
  readMaxAgeSeconds: string
  readTimeoutSeconds: string
  readDisableCacheFallback: boolean
}

type FlagKey = {
  [K in keyof ParallelDraft]: ParallelDraft[K] extends boolean ? K : never
}[keyof ParallelDraft]

type StringKey<T> = {
  [K in keyof T]: T[K] extends string ? K : never
}[keyof T]

export function draftFromParallel(
  config?: ParallelProviderConfig
): ParallelDraft {
  const search = config?.search ?? {}
  const read = config?.read ?? {}
  const number = (value?: number) => (value === undefined ? '' : String(value))
  const strings = (list?: string[]) => (list ?? []).join(', ')

  return {
    maxResults: number(search.maxResults),
    mode: search.mode ?? '',
    location: search.location ?? '',
    includeDomains: strings(search.includeDomains),
    excludeDomains: strings(search.excludeDomains),
    afterDate: search.afterDate ?? '',
    maxCharsTotal: number(search.maxCharsTotal),
    maxCharsPerResult: number(search.maxCharsPerResult),
    maxAgeSeconds: number(search.maxAgeSeconds),
    timeoutSeconds: number(search.timeoutSeconds),
    disableCacheFallback: search.disableCacheFallback ?? false,

    readFullContent: read.fullContent ?? true,
    readMaxCharsPerResult: number(read.maxCharsPerResult),
    readMaxAgeSeconds: number(read.maxAgeSeconds),
    readTimeoutSeconds: number(read.timeoutSeconds),
    readDisableCacheFallback: read.disableCacheFallback ?? false,
  }
}

function commaSeparated(text: string) {
  return text
    .split(/[\s,]+/)
    .map(item => item.trim())
    .filter(Boolean)
}

function withoutEmpty<T extends object>(object: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) =>
        value !== undefined &&
        value !== '' &&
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

function inFloat(raw: string, min: number, max: number) {
  const parsed = Number(raw.trim())
  return raw.trim() && Number.isFinite(parsed)
    ? Math.min(max, Math.max(min, parsed))
    : undefined
}

function cleanDate(raw: string) {
  const text = raw.trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined
}

export function parallelOptionsFromDraft(draft: ParallelDraft): {
  search?: ParallelSearchOptions
  read?: ParallelExtractOptions
} {
  const search = withoutEmpty({
    maxResults: inRange(draft.maxResults, 1, 20),
    mode: draft.mode || undefined,
    location: draft.location.trim().toLowerCase().slice(0, 2) || undefined,
    includeDomains: commaSeparated(draft.includeDomains),
    excludeDomains: commaSeparated(draft.excludeDomains),
    afterDate: cleanDate(draft.afterDate),
    maxCharsTotal: inRange(draft.maxCharsTotal, 1, 10000000),
    maxCharsPerResult: inRange(draft.maxCharsPerResult, 1, 1000000),
    maxAgeSeconds: inRange(draft.maxAgeSeconds, 600, 31536000),
    timeoutSeconds: inFloat(draft.timeoutSeconds, 1, 120),
    disableCacheFallback: draft.disableCacheFallback ? true : undefined,
  }) as ParallelSearchOptions

  const read = withoutEmpty({
    fullContent: draft.readFullContent === false ? false : undefined,
    maxCharsPerResult: inRange(draft.readMaxCharsPerResult, 1, 1000000),
    maxAgeSeconds: inRange(draft.readMaxAgeSeconds, 600, 31536000),
    timeoutSeconds: inFloat(draft.readTimeoutSeconds, 1, 120),
    disableCacheFallback: draft.readDisableCacheFallback ? true : undefined,
  }) as ParallelExtractOptions

  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  }
}

type Choice = { value: string; label: string }

export default function ParallelOptions({
  draft,
  onChange,
}: {
  draft: ParallelDraft
  onChange: (next: ParallelDraft) => void
}) {
  const { t } = useTranslation()
  const setFlag = (key: FlagKey, value: boolean) =>
    onChange({ ...draft, [key]: value })
  const setText = (key: StringKey<ParallelDraft>, value: string) =>
    onChange({ ...draft, [key]: value })

  const id = (key: keyof ParallelDraft) => `ai-web-search-parallel-${key}`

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
    key: StringKey<ParallelDraft>,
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
    key: StringKey<ParallelDraft>,
    label: string,
    description: string,
    placeholder: string,
    extra: {
      wide?: boolean
      type?: 'number'
      min?: number
      max?: number
    } = {}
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
          t('ai_assist_ws_results_per_search', 'Results per search'),
          t(
            'ai_assist_ws_parallel_max_results_desc',
            'Number of results to return, from 1 to 20. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 20 }
        )}
        {dropdown(
          'mode',
          t('ai_assist_ws_parallel_mode', 'Search mode'),
          t(
            'ai_assist_ws_parallel_mode_desc',
            'Search speed and depth mode. Fast (~700ms) is recommended for agents.'
          ),
          [
            {
              value: '',
              label: t(
                'ai_assist_ws_opt_advanced_default',
                'Advanced (default)'
              ),
            },
            {
              value: 'turbo',
              label: t('ai_assist_ws_opt_turbo', 'Turbo (~300ms)'),
            },
            {
              value: 'fast',
              label: t('ai_assist_ws_opt_fast_700ms', 'Fast (~700ms)'),
            },
            {
              value: 'basic',
              label: t('ai_assist_ws_opt_basic_500ms', 'Basic (~500ms)'),
            },
            {
              value: 'advanced',
              label: t('ai_assist_ws_opt_advanced', 'Advanced'),
            },
          ]
        )}
        {text(
          'location',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_parallel_country_desc',
            'Two-letter country code for geo-targeting, such as us or gb.'
          ),
          'us'
        )}
        {text(
          'afterDate',
          t('ai_assist_ws_parallel_published_after', 'Published after'),
          t(
            'ai_assist_ws_parallel_published_after_desc',
            'Only results published on or after this date (YYYY-MM-DD).'
          ),
          'YYYY-MM-DD'
        )}
        {text(
          'maxCharsTotal',
          t('ai_assist_ws_parallel_total_chars', 'Total characters'),
          t(
            'ai_assist_ws_parallel_total_chars_desc',
            'Maximum combined characters across all returned excerpts.'
          ),
          t('ai_assist_ws_unlimited', 'Unlimited'),
          { type: 'number', min: 1 }
        )}
        {text(
          'maxCharsPerResult',
          t('ai_assist_ws_parallel_chars_per_excerpt', 'Characters per excerpt'),
          t(
            'ai_assist_ws_parallel_chars_per_excerpt_desc',
            'Maximum character length for each returned excerpt.'
          ),
          t('ai_assist_ws_unlimited', 'Unlimited'),
          { type: 'number', min: 1 }
        )}
      </SettingsGroup>

      <SettingsGroup title={t('ai_assist_ws_group_domains', 'Domains')}>
        {text(
          'includeDomains',
          t('ai_assist_ws_only_these_domains', 'Only these domains'),
          t(
            'ai_assist_ws_only_these_domains_desc',
            'Return results from these domains, separated by commas.'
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
      </SettingsGroup>

      <SettingsGroup
        title={t('ai_assist_ws_group_timing_cache', 'Timing & cache')}
      >
        {text(
          'timeoutSeconds',
          t('ai_assist_ws_parallel_fetch_timeout', 'Fetch timeout'),
          t(
            'ai_assist_ws_parallel_fetch_timeout_desc',
            'Seconds to wait for real-time page fetches (1–120). Default 15.'
          ),
          '15',
          { type: 'number', min: 1, max: 120 }
        )}
        {text(
          'maxAgeSeconds',
          t('ai_assist_ws_max_cache_age', 'Max cache age'),
          t(
            'ai_assist_ws_parallel_max_cache_age_desc',
            'Seconds a cached page copy may be kept (minimum 600).'
          ),
          '86400',
          { type: 'number', min: 600 }
        )}
        {toggle(
          'disableCacheFallback',
          t(
            'ai_assist_ws_parallel_disable_cache_fallback',
            'Disable cache fallback'
          ),
          t(
            'ai_assist_ws_parallel_disable_cache_fallback_desc',
            'Require real-time live fetches only; fail if live crawl fails rather than returning cached copy.'
          )
        )}
      </SettingsGroup>

      <ApiHeading
        title={t('ai_assist_ws_api_extract', 'Extract API')}
        description={t(
          'ai_assist_ws_api_read_page_desc',
          'Used when web_fetch reads a page.'
        )}
      />
      <SettingsGroup title={t('ai_assist_ws_group_essentials', 'Essentials')}>
        {toggle(
          'readFullContent',
          t('ai_assist_ws_parallel_full_page_content', 'Full page content'),
          t(
            'ai_assist_ws_parallel_full_page_content_desc',
            'Extract full markdown content of the page. Turn off to retrieve excerpts only.'
          )
        )}
        {!draft.readFullContent &&
          text(
            'readMaxCharsPerResult',
            t(
              'ai_assist_ws_parallel_chars_per_excerpt',
              'Characters per excerpt'
            ),
            t(
              'ai_assist_ws_parallel_read_chars_desc',
              'Maximum characters per excerpt when full content is disabled.'
            ),
            t('ai_assist_ws_unlimited', 'Unlimited'),
            { type: 'number', min: 1 }
          )}
        {text(
          'readTimeoutSeconds',
          t('ai_assist_ws_timeout', 'Timeout'),
          t(
            'ai_assist_ws_parallel_read_timeout_desc',
            'Seconds to wait for page extraction (1–120). Default 30.'
          ),
          '30',
          { type: 'number', min: 1, max: 120 }
        )}
        {text(
          'readMaxAgeSeconds',
          t('ai_assist_ws_max_cache_age', 'Max cache age'),
          t(
            'ai_assist_ws_parallel_read_cache_age_desc',
            'Seconds a cached page extract may be kept (minimum 600).'
          ),
          '86400',
          { type: 'number', min: 600 }
        )}
        {toggle(
          'readDisableCacheFallback',
          t(
            'ai_assist_ws_parallel_disable_cache_fallback_extract',
            'Disable cache fallback for extraction'
          ),
          t(
            'ai_assist_ws_parallel_disable_cache_fallback_extract_desc',
            'Require real-time live extraction only without cached fallback.'
          )
        )}
      </SettingsGroup>
    </>
  )
}
