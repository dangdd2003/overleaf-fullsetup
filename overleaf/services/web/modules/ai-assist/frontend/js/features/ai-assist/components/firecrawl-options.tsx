import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  FirecrawlScrapeOptions,
  FirecrawlSearchOptions,
} from '../providers/types'

/**
 * The Firecrawl options as the form edits them: text as typed, and '' for "use
 * the API's default". firecrawlOptionsFromDraft turns it back into the stored
 * options, leaving out everything left at the default. Firecrawl Cloud and
 * self-hosted instances share them, except the proxy and zero data retention,
 * which only Cloud has.
 */
export type FirecrawlDraft = {
  maxResults: string
  developer: boolean
  pdf: boolean
  timeRange: '' | 'hour' | 'day' | 'week' | 'month' | 'year'
  sortByDate: boolean
  includeDomains: string
  excludeDomains: string
  country: string
  location: string
  safeSearch: boolean
  scrapeResults: boolean
  searchTimeout: string
  sources: '' | 'web' | 'news' | 'both'
  highlights: boolean
  onlyMainContent: boolean
  onlyCleanContent: boolean
  maxAge: string
  pdfMode: '' | 'auto' | 'fast' | 'ocr'
  scrapeCountry: string
  languages: string
  includeTags: string
  excludeTags: string
  waitFor: string
  scrapeTimeout: string
  mobile: boolean
  blockAds: boolean
  proxy: '' | 'auto' | 'basic' | 'enhanced'
  zeroDataRetention: boolean
}

type FlagKey = {
  [K in keyof FirecrawlDraft]: FirecrawlDraft[K] extends boolean ? K : never
}[keyof FirecrawlDraft]

type StringKey<T> = {
  [K in keyof T]: T[K] extends string ? K : never
}[keyof T]

export function draftFromFirecrawl(config?: {
  search?: FirecrawlSearchOptions
  scrape?: FirecrawlScrapeOptions
}): FirecrawlDraft {
  const search = config?.search ?? {}
  const scrape = config?.scrape ?? {}
  const number = (value?: number) => (value === undefined ? '' : String(value))
  return {
    maxResults: number(search.maxResults),
    developer: search.categories?.includes('developer') ?? false,
    pdf: search.categories?.includes('pdf') ?? false,
    timeRange: search.timeRange ?? '',
    sortByDate: search.sortByDate ?? false,
    includeDomains: (search.includeDomains ?? []).join(', '),
    excludeDomains: (search.excludeDomains ?? []).join(', '),
    country: search.country ?? '',
    location: search.location ?? '',
    safeSearch: search.safeSearch ?? false,
    scrapeResults: search.scrapeResults ?? false,
    searchTimeout: number(search.timeout),
    sources: search.sources?.includes('web')
      ? search.sources.includes('news') ? 'both' : 'web'
      : search.sources?.includes('news') ? 'news' : '',
    highlights: search.highlights ?? true,
    onlyMainContent: scrape.onlyMainContent ?? true,
    onlyCleanContent: scrape.onlyCleanContent ?? false,
    maxAge: number(scrape.maxAge),
    pdfMode: scrape.pdfMode ?? '',
    scrapeCountry: scrape.country ?? '',
    languages: (scrape.languages ?? []).join(', '),
    includeTags: (scrape.includeTags ?? []).join(', '),
    excludeTags: (scrape.excludeTags ?? []).join(', '),
    waitFor: number(scrape.waitFor),
    scrapeTimeout: number(scrape.timeout),
    mobile: scrape.mobile ?? false,
    blockAds: scrape.blockAds ?? true,
    proxy: scrape.proxy ?? '',
    zeroDataRetention: scrape.zeroDataRetention ?? false,
  }
}

function list(text: string) {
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

/** Leaves out what is hidden in the form, such as options Firecrawl refuses together. */
export function firecrawlOptionsFromDraft(
  draft: FirecrawlDraft,
  { cloud }: { cloud: boolean }
): { search?: FirecrawlSearchOptions; scrape?: FirecrawlScrapeOptions } {
  const includeDomains = list(draft.includeDomains)
  const categories = (['developer', 'pdf'] as const).filter(
    category => draft[category]
  )
  const search = withoutEmpty({
    maxResults: inRange(draft.maxResults, 1, 100),
    categories,
    timeRange: draft.timeRange || undefined,
    sortByDate: draft.sortByDate || undefined,
    includeDomains,
    excludeDomains:
      includeDomains.length > 0 ? undefined : list(draft.excludeDomains),
    country: draft.country.trim().toUpperCase(),
    location: draft.location.trim(),
    safeSearch: draft.safeSearch || undefined,
    scrapeResults: draft.scrapeResults || undefined,
    timeout: inRange(draft.searchTimeout, 1000, 300000),
    sources: draft.sources === 'both' ? ['web', 'news'] : draft.sources ? [draft.sources] : undefined,
    highlights: draft.highlights ? undefined : false,
  }) as FirecrawlSearchOptions
  const scrape = withoutEmpty({
    onlyMainContent: draft.onlyMainContent ? undefined : false,
    onlyCleanContent: draft.onlyCleanContent || undefined,
    maxAge: inRange(draft.maxAge, 0, Number.MAX_SAFE_INTEGER),
    pdfMode: draft.pdfMode || undefined,
    country: draft.scrapeCountry.trim().toUpperCase(),
    languages: list(draft.languages),
    includeTags: list(draft.includeTags),
    excludeTags: list(draft.excludeTags),
    waitFor: inRange(draft.waitFor, 0, 60000),
    timeout: inRange(draft.scrapeTimeout, 1000, 300000),
    mobile: draft.mobile || undefined,
    blockAds: draft.blockAds ? undefined : false,
    proxy: cloud ? draft.proxy || undefined : undefined,
    zeroDataRetention: cloud ? draft.zeroDataRetention || undefined : undefined,
  }) as FirecrawlScrapeOptions
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(scrape).length > 0 ? { scrape } : {}),
  }
}

type Choice = { value: string; label: string }

/**
 * The options in the order Firecrawl's reference lists them: the Search API's
 * parameters, then the Scrape API's.
 */
export default function FirecrawlOptions({
  idPrefix,
  cloud,
  draft,
  onChange,
}: {
  idPrefix: string
  cloud: boolean
  draft: FirecrawlDraft
  onChange: (next: FirecrawlDraft) => void
}) {
  const { t } = useTranslation()
  const setFlag = (key: FlagKey, value: boolean) =>
    onChange({ ...draft, [key]: value })
  const setText = (key: StringKey<FirecrawlDraft>, value: string) =>
    onChange({ ...draft, [key]: value })

  const id = (key: keyof FirecrawlDraft) => `${idPrefix}-${key}`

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
    key: StringKey<FirecrawlDraft>,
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
    key: StringKey<FirecrawlDraft>,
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
          t('ai_assist_ws_max_results', 'Max results'),
          t(
            'ai_assist_ws_firecrawl_max_results_desc',
            'Results per search, from 1 to 100. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 100 }
        )}
        {toggle(
          'scrapeResults',
          t('ai_assist_ws_include_page_content', 'Include page content'),
          t(
            'ai_assist_ws_firecrawl_include_content_desc',
            "Get each result's page as Markdown and choose snippets from it."
          )
        )}
        {text(
          'searchTimeout',
          t('ai_assist_ws_timeout', 'Timeout'),
          t(
            'ai_assist_ws_firecrawl_search_timeout_desc',
            'Milliseconds to wait for a search, from 1000 to 300000. Default 60000.'
          ),
          '60000',
          { type: 'number', min: 1000, max: 300000 }
        )}
        {toggle(
          'highlights',
          t('ai_assist_ws_firecrawl_highlights', 'Highlights'),
          t(
            'ai_assist_ws_firecrawl_highlights_desc',
            'Snippets that match the query instead of page descriptions. On by default.'
          )
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_categories', 'Categories')}>
        {toggle(
          'developer',
          t('ai_assist_ws_firecrawl_developer', 'Developer'),
          t(
            'ai_assist_ws_firecrawl_developer_desc',
            'Code repositories, issues and documentation sites.'
          )
        )}
        {toggle(
          'pdf',
          t('ai_assist_ws_firecrawl_pdf', 'PDF'),
          t('ai_assist_ws_firecrawl_pdf_desc', 'Only PDF documents.')
        )}
        {dropdown(
          'sources',
          t('ai_assist_ws_firecrawl_sources', 'Sources'),
          t(
            'ai_assist_ws_firecrawl_sources_desc',
            'Choose which sources to search.'
          ),
          [
            { value: '', label: t('ai_assist_ws_opt_default', 'Default') },
            { value: 'web', label: t('ai_assist_ws_opt_web', 'Web') },
            { value: 'news', label: t('ai_assist_ws_opt_news', 'News') },
            {
              value: 'both',
              label: t('ai_assist_ws_opt_web_and_news', 'Web and news'),
            },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_dates', 'Dates')}>
        {dropdown(
          'timeRange',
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
            { value: 'hour', label: t('ai_assist_ws_opt_past_hour', 'Past hour') },
            { value: 'day', label: t('ai_assist_ws_opt_past_day', 'Past day') },
            { value: 'week', label: t('ai_assist_ws_opt_past_week', 'Past week') },
            {
              value: 'month',
              label: t('ai_assist_ws_opt_past_month', 'Past month'),
            },
            { value: 'year', label: t('ai_assist_ws_opt_past_year', 'Past year') },
          ]
        )}
        {toggle(
          'sortByDate',
          t('ai_assist_ws_firecrawl_newest_first', 'Newest first'),
          t('ai_assist_ws_firecrawl_newest_first_desc', 'Sort results by date.')
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_region', 'Region')}>
        {text(
          'country',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_firecrawl_country_desc',
            'A two-letter country code such as US or DE. Default US.'
          ),
          'US'
        )}
        {text(
          'location',
          t('ai_assist_ws_location', 'Location'),
          t(
            'ai_assist_ws_firecrawl_location_desc',
            'Search as if from this place, such as Germany.'
          ),
          'Germany',
          { wide: true }
        )}
        {toggle(
          'safeSearch',
          t('ai_assist_ws_safe_search', 'Safe search'),
          t(
            'ai_assist_ws_safe_search_off_desc',
            'Filter out explicit results. Off by default.'
          )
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
        {list(draft.includeDomains).length === 0 &&
          text(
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

      <ApiHeading
        title={t('ai_assist_ws_api_scrape', 'Scrape API')}
        description={t(
          'ai_assist_ws_firecrawl_scrape_api_desc',
          'Used when web_fetch reads a page, and for page content in searches.'
        )}
      />
      <SettingsGroup title={t('ai_assist_ws_group_essentials', 'Essentials')}>
        {toggle(
          'onlyMainContent',
          t('ai_assist_ws_firecrawl_main_content_only', 'Main content only'),
          t(
            'ai_assist_ws_firecrawl_main_content_only_desc',
            'Leave out headers, navigation, footers and sidebars.'
          )
        )}
        {text(
          'waitFor',
          t('ai_assist_ws_wait_for', 'Wait for'),
          t(
            'ai_assist_ws_firecrawl_wait_for_desc',
            'Milliseconds to let the page load before reading it. Default 0.'
          ),
          '0',
          { type: 'number', min: 0, max: 60000 }
        )}
        {text(
          'scrapeTimeout',
          t('ai_assist_ws_timeout', 'Timeout'),
          t(
            'ai_assist_ws_firecrawl_scrape_timeout_desc',
            'Milliseconds to wait for a page, from 1000 to 300000. Default 60000.'
          ),
          '60000',
          { type: 'number', min: 1000, max: 300000 }
        )}
        {text(
          'maxAge',
          t('ai_assist_ws_max_cache_age', 'Max cache age'),
          t(
            'ai_assist_ws_firecrawl_max_cache_age_desc',
            'Milliseconds a cached copy may be old. Default 172800000 (2 days).'
          ),
          '172800000',
          { type: 'number', min: 0 }
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_page_parts', 'Page parts')}>
        {text(
          'includeTags',
          t('ai_assist_ws_firecrawl_only_these_tags', 'Only these tags'),
          t(
            'ai_assist_ws_firecrawl_only_these_tags_desc',
            'Read only these HTML tags or selectors, separated by commas.'
          ),
          'article, main',
          { wide: true }
        )}
        {text(
          'excludeTags',
          t('ai_assist_ws_firecrawl_never_these_tags', 'Never these tags'),
          t(
            'ai_assist_ws_firecrawl_never_these_tags_desc',
            'Leave out these HTML tags or selectors, separated by commas.'
          ),
          'nav, .sidebar',
          { wide: true }
        )}
        {toggle(
          'onlyCleanContent',
          t('ai_assist_ws_firecrawl_clean_content', 'Clean content'),
          t(
            'ai_assist_ws_firecrawl_clean_content_desc',
            'Remove leftover boilerplate with an extra AI pass. Beta.'
          )
        )}
        {dropdown(
          'pdfMode',
          t('ai_assist_ws_firecrawl_pdf_parsing', 'PDF parsing'),
          t(
            'ai_assist_ws_firecrawl_pdf_parsing_desc',
            'How text is read from PDFs.'
          ),
          [
            { value: '', label: t('ai_assist_ws_opt_default', 'Default') },
            { value: 'auto', label: t('ai_assist_ws_auto', 'Auto') },
            {
              value: 'fast',
              label: t(
                'ai_assist_ws_opt_fast_embedded_pdf',
                'Fast, embedded text only'
              ),
            },
            {
              value: 'ocr',
              label: t('ai_assist_ws_opt_ocr_every_page', 'OCR every page'),
            },
          ]
        )}
      </SettingsGroup>
      <SettingsGroup title={t('ai_assist_ws_group_browser', 'Browser')}>
        {text(
          'scrapeCountry',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_firecrawl_scrape_country_desc',
            'Read pages from this country, such as US or DE. Default US.'
          ),
          'US'
        )}
        {text(
          'languages',
          t('ai_assist_ws_firecrawl_languages', 'Languages'),
          t(
            'ai_assist_ws_firecrawl_languages_desc',
            'Preferred page languages in order, separated by commas.'
          ),
          'en-US, de',
          { wide: true }
        )}
        {toggle(
          'mobile',
          t('ai_assist_ws_firecrawl_mobile', 'Mobile'),
          t(
            'ai_assist_ws_firecrawl_mobile_desc',
            'Read pages as a mobile device.'
          )
        )}
        {toggle(
          'blockAds',
          t('ai_assist_ws_firecrawl_block_ads', 'Block ads'),
          t(
            'ai_assist_ws_firecrawl_block_ads_desc',
            'Block ads and cookie pop-ups. On by default.'
          )
        )}
        {cloud &&
          dropdown(
            'proxy',
            t('ai_assist_ws_firecrawl_proxy', 'Proxy'),
            t(
              'ai_assist_ws_firecrawl_proxy_desc',
              'Enhanced is slower but gets past stronger bot protection.'
            ),
            [
              { value: '', label: t('ai_assist_ws_opt_default', 'Default') },
              { value: 'auto', label: t('ai_assist_ws_auto', 'Auto') },
              { value: 'basic', label: t('ai_assist_ws_opt_basic', 'Basic') },
              {
                value: 'enhanced',
                label: t('ai_assist_ws_opt_enhanced', 'Enhanced'),
              },
            ]
          )}
        {cloud &&
          toggle(
            'zeroDataRetention',
            t(
              'ai_assist_ws_firecrawl_zero_data_retention',
              'Zero data retention'
            ),
            t(
              'ai_assist_ws_firecrawl_zero_data_retention_desc',
              'Firecrawl keeps no data from the request. Must be enabled for your team.'
            )
          )}
      </SettingsGroup>
    </>
  )
}
