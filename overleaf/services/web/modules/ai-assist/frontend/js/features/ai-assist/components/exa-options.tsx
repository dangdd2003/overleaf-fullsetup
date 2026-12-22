import { useTranslation } from 'react-i18next'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  ExaLivecrawl,
  ExaProviderConfig,
  ExaReadOptions,
  ExaSearchCategory,
  ExaSearchOptions,
  ExaSearchType,
} from '../providers/types'

/**
 * The Exa options as the form edits them: text as typed, and '' for "use the
 * API's default". exaOptionsFromDraft turns it back into stored options.
 */
export type ExaDraft = {
  // Search options
  maxResults: string
  type: '' | ExaSearchType
  category: '' | ExaSearchCategory
  includeDomains: string
  excludeDomains: string
  startPublishedDate: string
  endPublishedDate: string
  includeText: string
  excludeText: string
  moderation: boolean
  includeContent: boolean
  maxCharacters: string
  includeHtmlTags: boolean
  highlights: boolean
  numSentences: string
  highlightsPerUrl: string
  highlightsQuery: string
  summary: boolean
  summaryQuery: string
  livecrawl: '' | ExaLivecrawl
  livecrawlTimeout: string
  subpages: string
  subpageTarget: string

  // Read options
  readMaxCharacters: string
  readIncludeHtmlTags: boolean
  readHighlights: boolean
  readNumSentences: string
  readHighlightsPerUrl: string
  readHighlightsQuery: string
  readSummary: boolean
  readSummaryQuery: string
  readLivecrawl: '' | ExaLivecrawl
  readLivecrawlTimeout: string
  readSubpages: string
  readSubpageTarget: string
}

type FlagKey = {
  [K in keyof ExaDraft]: ExaDraft[K] extends boolean ? K : never
}[keyof ExaDraft]

type StringKey<T> = {
  [K in keyof T]: T[K] extends string ? K : never
}[keyof T]

export function draftFromExa(config?: ExaProviderConfig): ExaDraft {
  const search = config?.search ?? {}
  const read = config?.read ?? {}
  const number = (value?: number) => (value === undefined ? '' : String(value))
  const strings = (list?: string[]) => (list ?? []).join(', ')

  return {
    maxResults: number(search.maxResults),
    type: search.type ?? '',
    category: search.category ?? '',
    includeDomains: strings(search.includeDomains),
    excludeDomains: strings(search.excludeDomains),
    startPublishedDate: search.startPublishedDate ?? '',
    endPublishedDate: search.endPublishedDate ?? '',
    includeText: strings(search.includeText),
    excludeText: strings(search.excludeText),
    moderation: search.moderation ?? false,
    includeContent: search.includeContent ?? false,
    maxCharacters: number(search.maxCharacters),
    includeHtmlTags: search.includeHtmlTags ?? false,
    highlights: search.highlights ?? false,
    numSentences: number(search.numSentences),
    highlightsPerUrl: number(search.highlightsPerUrl),
    highlightsQuery: search.highlightsQuery ?? '',
    summary: search.summary ?? false,
    summaryQuery: search.summaryQuery ?? '',
    livecrawl: search.livecrawl ?? '',
    livecrawlTimeout: number(search.livecrawlTimeout),
    subpages: number(search.subpages),
    subpageTarget: search.subpageTarget ?? '',

    readMaxCharacters: number(read.maxCharacters),
    readIncludeHtmlTags: read.includeHtmlTags ?? false,
    readHighlights: read.highlights ?? false,
    readNumSentences: number(read.numSentences),
    readHighlightsPerUrl: number(read.highlightsPerUrl),
    readHighlightsQuery: read.highlightsQuery ?? '',
    readSummary: read.summary ?? false,
    readSummaryQuery: read.summaryQuery ?? '',
    readLivecrawl: read.livecrawl ?? '',
    readLivecrawlTimeout: number(read.livecrawlTimeout),
    readSubpages: number(read.subpages),
    readSubpageTarget: read.subpageTarget ?? '',
  }
}

function commaSeparated(text: string) {
  return text
    .split(/[\n,]+/)
    .map(item => item.trim())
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

export function exaOptionsFromDraft(draft: ExaDraft): {
  search?: ExaSearchOptions
  read?: ExaReadOptions
} {
  const search = withoutEmpty({
    maxResults: inRange(draft.maxResults, 1, 100),
    type: draft.type || undefined,
    category: draft.category || undefined,
    includeDomains: commaSeparated(draft.includeDomains),
    excludeDomains: commaSeparated(draft.excludeDomains),
    startPublishedDate: draft.startPublishedDate.trim() || undefined,
    endPublishedDate: draft.endPublishedDate.trim() || undefined,
    includeText: commaSeparated(draft.includeText),
    excludeText: commaSeparated(draft.excludeText),
    moderation: draft.moderation,
    includeContent: draft.includeContent,
    maxCharacters: draft.includeContent
      ? inRange(draft.maxCharacters, 100, 100000)
      : undefined,
    includeHtmlTags: draft.includeContent ? draft.includeHtmlTags : undefined,
    highlights: draft.highlights,
    numSentences: draft.highlights
      ? inRange(draft.numSentences, 1, 10)
      : undefined,
    highlightsPerUrl: draft.highlights
      ? inRange(draft.highlightsPerUrl, 1, 10)
      : undefined,
    highlightsQuery: draft.highlights
      ? draft.highlightsQuery.trim() || undefined
      : undefined,
    summary: draft.summary,
    summaryQuery: draft.summary
      ? draft.summaryQuery.trim() || undefined
      : undefined,
    livecrawl: draft.livecrawl || undefined,
    livecrawlTimeout: draft.livecrawl
      ? inRange(draft.livecrawlTimeout, 1000, 60000)
      : undefined,
    subpages: inRange(draft.subpages, 1, 10),
    subpageTarget: draft.subpageTarget.trim() || undefined,
  }) as ExaSearchOptions

  const read = withoutEmpty({
    maxCharacters: inRange(draft.readMaxCharacters, 100, 100000),
    includeHtmlTags: draft.readIncludeHtmlTags,
    highlights: draft.readHighlights,
    numSentences: draft.readHighlights
      ? inRange(draft.readNumSentences, 1, 10)
      : undefined,
    highlightsPerUrl: draft.readHighlights
      ? inRange(draft.readHighlightsPerUrl, 1, 10)
      : undefined,
    highlightsQuery: draft.readHighlights
      ? draft.readHighlightsQuery.trim() || undefined
      : undefined,
    summary: draft.readSummary,
    summaryQuery: draft.readSummary
      ? draft.readSummaryQuery.trim() || undefined
      : undefined,
    livecrawl: draft.readLivecrawl || undefined,
    livecrawlTimeout: draft.readLivecrawl
      ? inRange(draft.readLivecrawlTimeout, 1000, 60000)
      : undefined,
    subpages: inRange(draft.readSubpages, 1, 10),
    subpageTarget: draft.readSubpageTarget.trim() || undefined,
  }) as ExaReadOptions

  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  }
}

type Choice = { value: string; label: string }

const LIVECRAWL_OPTIONS: Choice[] = [
  { value: '', label: 'Auto (default)' },
  { value: 'always', label: 'Always crawl live' },
  { value: 'fallback', label: 'Fallback to live crawl' },
  { value: 'never', label: 'Never crawl live (cache only)' },
]

export default function ExaOptions({
  draft,
  onChange,
}: {
  draft: ExaDraft
  onChange: (next: ExaDraft) => void
}) {
  const { t } = useTranslation()
  const livecrawlOptions: Choice[] = [
    { value: '', label: t('ai_assist_ws_opt_auto_default', 'Auto (default)') },
    {
      value: 'always',
      label: t('ai_assist_ws_exa_livecrawl_always', 'Always crawl live'),
    },
    {
      value: 'fallback',
      label: t('ai_assist_ws_exa_livecrawl_fallback', 'Fallback to live crawl'),
    },
    {
      value: 'never',
      label: t(
        'ai_assist_ws_exa_livecrawl_never',
        'Never crawl live (cache only)'
      ),
    },
  ]
  const setFlag = (key: FlagKey, value: boolean) =>
    onChange({ ...draft, [key]: value })
  const setText = (key: StringKey<ExaDraft>, value: string) =>
    onChange({ ...draft, [key]: value })

  const id = (key: keyof ExaDraft) => `ai-web-search-exa-${key}`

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
    key: StringKey<ExaDraft>,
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
    key: StringKey<ExaDraft>,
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
      <SettingsGroup
        title={t('ai_assist_ws_group_search_parameters', 'Search parameters')}
      >
        {text(
          'maxResults',
          t('ai_assist_ws_results_per_search', 'Results per search'),
          t(
            'ai_assist_ws_exa_max_results_desc',
            'Number of results to return, from 1 to 100. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 100 }
        )}
        {dropdown(
          'type',
          t('ai_assist_ws_exa_search_type', 'Search type'),
          t(
            'ai_assist_ws_exa_search_type_desc',
            'Neural (embeddings-based), keyword (exact lexical), auto, fast, or deep.'
          ),
          [
            {
              value: '',
              label: t('ai_assist_ws_opt_auto_default', 'Auto (default)'),
            },
            {
              value: 'neural',
              label: t('ai_assist_ws_opt_neural', 'Neural (Semantic)'),
            },
            {
              value: 'keyword',
              label: t('ai_assist_ws_opt_keyword', 'Keyword (Lexical)'),
            },
            { value: 'fast', label: t('ai_assist_ws_opt_fast', 'Fast') },
            { value: 'deep', label: t('ai_assist_ws_opt_deep', 'Deep') },
          ]
        )}
        {dropdown(
          'category',
          t('ai_assist_ws_exa_category_filter', 'Category filter'),
          t(
            'ai_assist_ws_exa_category_filter_desc',
            'Narrow results to specific categories of web pages.'
          ),
          [
            {
              value: '',
              label: t(
                'ai_assist_ws_opt_all_categories_default',
                'All categories (default)'
              ),
            },
            {
              value: 'research paper',
              label: t('ai_assist_ws_opt_research_papers', 'Research papers'),
            },
            {
              value: 'company',
              label: t('ai_assist_ws_opt_companies', 'Companies'),
            },
            {
              value: 'news',
              label: t('ai_assist_ws_opt_news_articles', 'News articles'),
            },
            {
              value: 'pdf',
              label: t('ai_assist_ws_opt_pdf_documents', 'PDF documents'),
            },
            {
              value: 'github',
              label: t('ai_assist_ws_opt_github_repos', 'GitHub repositories'),
            },
            { value: 'tweet', label: t('ai_assist_ws_opt_tweets', 'Tweets') },
            {
              value: 'personal site',
              label: t('ai_assist_ws_opt_personal_sites', 'Personal sites'),
            },
            {
              value: 'linkedin profile',
              label: t(
                'ai_assist_ws_opt_linkedin_profiles',
                'LinkedIn profiles'
              ),
            },
            {
              value: 'financial report',
              label: t(
                'ai_assist_ws_opt_financial_reports',
                'Financial reports'
              ),
            },
          ]
        )}
        {toggle(
          'moderation',
          t('ai_assist_ws_exa_content_moderation', 'Content moderation'),
          t(
            'ai_assist_ws_exa_content_moderation_desc',
            'Filter out unsafe or adult content from search results.'
          )
        )}
      </SettingsGroup>

      <SettingsGroup title={t('ai_assist_ws_group_date_filters', 'Date filters')}>
        {text(
          'startPublishedDate',
          t('ai_assist_ws_exa_start_published_date', 'Start published date'),
          t(
            'ai_assist_ws_exa_start_published_date_desc',
            'Only results published after this date (ISO 8601 format, e.g. 2025-01-01T00:00:00.000Z).'
          ),
          'YYYY-MM-DD',
          { wide: true }
        )}
        {text(
          'endPublishedDate',
          t('ai_assist_ws_exa_end_published_date', 'End published date'),
          t(
            'ai_assist_ws_exa_end_published_date_desc',
            'Only results published before this date (ISO 8601 format).'
          ),
          'YYYY-MM-DD',
          { wide: true }
        )}
      </SettingsGroup>

      <SettingsGroup
        title={t(
          'ai_assist_ws_group_domain_text_filters',
          'Domain and text filters'
        )}
      >
        {text(
          'includeDomains',
          t('ai_assist_ws_include_domains', 'Include domains'),
          t(
            'ai_assist_ws_include_domains_desc',
            'Only return results from these domains, separated by commas.'
          ),
          'arxiv.org, nature.com',
          { wide: true }
        )}
        {text(
          'excludeDomains',
          t('ai_assist_ws_exclude_domains', 'Exclude domains'),
          t(
            'ai_assist_ws_exclude_domains_desc',
            'Exclude results from these domains, separated by commas.'
          ),
          'pinterest.com',
          { wide: true }
        )}
        {text(
          'includeText',
          t('ai_assist_ws_exa_include_text', 'Include text phrases'),
          t(
            'ai_assist_ws_exa_include_text_desc',
            'Must contain these text strings, separated by commas.'
          ),
          'siunitx, latex',
          { wide: true }
        )}
        {text(
          'excludeText',
          t('ai_assist_ws_exa_exclude_text', 'Exclude text phrases'),
          t(
            'ai_assist_ws_exa_exclude_text_desc',
            'Must not contain these text strings, separated by commas.'
          ),
          'advertisement',
          { wide: true }
        )}
      </SettingsGroup>

      <SettingsGroup
        title={t('ai_assist_ws_group_content_extraction', 'Content extraction')}
      >
        {toggle(
          'includeContent',
          t('ai_assist_ws_exa_extract_webpage_text', 'Extract webpage text'),
          t(
            'ai_assist_ws_exa_extract_webpage_text_desc',
            'Retrieve webpage text directly with search results.'
          )
        )}
        {draft.includeContent &&
          text(
            'maxCharacters',
            t('ai_assist_ws_max_chars_per_page', 'Max characters per page'),
            t(
              'ai_assist_ws_max_chars_per_page_desc',
              'Maximum characters of page text to extract per result (100–100,000).'
            ),
            t('ai_assist_ws_unlimited', 'Unlimited'),
            { type: 'number', min: 100, max: 100000 }
          )}
        {draft.includeContent &&
          toggle(
            'includeHtmlTags',
            t('ai_assist_ws_exa_include_html_tags', 'Include HTML tags'),
            t(
              'ai_assist_ws_exa_include_html_tags_desc',
              'Preserve HTML tags in the extracted text.'
            )
          )}
        {toggle(
          'highlights',
          t(
            'ai_assist_ws_exa_extract_sentence_highlights',
            'Extract sentence highlights'
          ),
          t(
            'ai_assist_ws_exa_extract_sentence_highlights_desc',
            'Extract the most relevant sentences matching the search query.'
          )
        )}
        {draft.highlights &&
          text(
            'numSentences',
            t('ai_assist_ws_exa_sentences_per_highlight', 'Sentences per highlight'),
            t(
              'ai_assist_ws_exa_sentences_per_highlight_desc',
              'Number of sentences in each highlight (1–10). Default 1.'
            ),
            '1',
            { type: 'number', min: 1, max: 10 }
          )}
        {draft.highlights &&
          text(
            'highlightsPerUrl',
            t('ai_assist_ws_exa_highlights_per_url', 'Highlights per URL'),
            t(
              'ai_assist_ws_exa_highlights_per_url_desc',
              'Number of highlights to extract per result (1–10). Default 1.'
            ),
            '1',
            { type: 'number', min: 1, max: 10 }
          )}
        {draft.highlights &&
          text(
            'highlightsQuery',
            t(
              'ai_assist_ws_exa_highlights_query_override',
              'Highlights query override'
            ),
            t(
              'ai_assist_ws_exa_highlights_query_override_desc',
              'Optional custom query to guide sentence highlight extraction.'
            ),
            t(
              'ai_assist_ws_exa_highlights_query_placeholder',
              'Custom highlights focus'
            ),
            { wide: true }
          )}
        {toggle(
          'summary',
          t('ai_assist_ws_exa_generate_summary', 'Generate summary'),
          t(
            'ai_assist_ws_exa_generate_summary_desc',
            'Generate an AI summary for each result.'
          )
        )}
        {draft.summary &&
          text(
            'summaryQuery',
            t(
              'ai_assist_ws_exa_summary_query_override',
              'Summary query override'
            ),
            t(
              'ai_assist_ws_exa_summary_query_override_desc',
              'Optional custom query to guide summary generation.'
            ),
            t(
              'ai_assist_ws_exa_summary_query_placeholder',
              'Custom summary prompt'
            ),
            { wide: true }
          )}
        {dropdown(
          'livecrawl',
          t('ai_assist_ws_exa_livecrawl_mode', 'Livecrawl mode'),
          t(
            'ai_assist_ws_exa_livecrawl_mode_desc',
            'Fetch live web pages rather than Exa cache.'
          ),
          livecrawlOptions
        )}
        {draft.livecrawl &&
          text(
            'livecrawlTimeout',
            t('ai_assist_ws_exa_livecrawl_timeout', 'Livecrawl timeout (ms)'),
            t(
              'ai_assist_ws_exa_livecrawl_timeout_desc',
              'Maximum time in milliseconds for live crawling (1,000–60,000).'
            ),
            '10000',
            { type: 'number', min: 1000, max: 60000 }
          )}
        {text(
          'subpages',
          t('ai_assist_ws_exa_subpages_per_result', 'Subpages per result'),
          t(
            'ai_assist_ws_exa_subpages_per_result_desc',
            'Crawl and extract subpages linked from each result (1–10).'
          ),
          t('ai_assist_ws_none', 'None'),
          { type: 'number', min: 1, max: 10 }
        )}
        {draft.subpages &&
          text(
            'subpageTarget',
            t(
              'ai_assist_ws_exa_subpage_target_keyword',
              'Subpage target keyword'
            ),
            t(
              'ai_assist_ws_exa_subpage_target_keyword_desc',
              'Keyword guiding which subpages to crawl (e.g. docs, pricing).'
            ),
            'docs',
            { wide: true }
          )}
      </SettingsGroup>

      <ApiHeading
        title={t('ai_assist_ws_api_exa_reader', 'Reader (Contents) API')}
        description={t(
          'ai_assist_ws_exa_reader_desc',
          'Used when web_fetch reads a page via Exa.'
        )}
      />
      <SettingsGroup
        title={t(
          'ai_assist_ws_group_extraction_settings',
          'Extraction settings'
        )}
      >
        {text(
          'readMaxCharacters',
          t('ai_assist_ws_exa_max_characters', 'Max characters'),
          t(
            'ai_assist_ws_exa_read_max_chars_desc',
            'Maximum characters of page text to extract (100–100,000).'
          ),
          t('ai_assist_ws_unlimited', 'Unlimited'),
          { type: 'number', min: 100, max: 100000 }
        )}
        {toggle(
          'readIncludeHtmlTags',
          t('ai_assist_ws_exa_include_html_tags', 'Include HTML tags'),
          t(
            'ai_assist_ws_exa_read_html_tags_desc',
            'Preserve HTML tags in the extracted page text.'
          )
        )}
        {toggle(
          'readHighlights',
          t(
            'ai_assist_ws_exa_extract_sentence_highlights',
            'Extract sentence highlights'
          ),
          t(
            'ai_assist_ws_exa_read_highlights_desc',
            'Extract key sentence highlights from the page.'
          )
        )}
        {draft.readHighlights &&
          text(
            'readNumSentences',
            t('ai_assist_ws_exa_sentences_per_highlight', 'Sentences per highlight'),
            t(
              'ai_assist_ws_exa_sentences_per_highlight_desc',
              'Number of sentences in each highlight (1–10). Default 1.'
            ),
            '1',
            { type: 'number', min: 1, max: 10 }
          )}
        {draft.readHighlights &&
          text(
            'readHighlightsPerUrl',
            t('ai_assist_ws_exa_highlights_count', 'Highlights count'),
            t(
              'ai_assist_ws_exa_highlights_count_desc',
              'Number of highlights to return (1–10). Default 1.'
            ),
            '1',
            { type: 'number', min: 1, max: 10 }
          )}
        {draft.readHighlights &&
          text(
            'readHighlightsQuery',
            t('ai_assist_ws_exa_highlights_query', 'Highlights query'),
            t(
              'ai_assist_ws_exa_highlights_query_desc',
              'Query guiding sentence highlight selection.'
            ),
            t('ai_assist_ws_exa_key_points_placeholder', 'Key points'),
            { wide: true }
          )}
        {toggle(
          'readSummary',
          t('ai_assist_ws_exa_generate_summary', 'Generate summary'),
          t(
            'ai_assist_ws_exa_read_summary_desc',
            'Generate an AI summary of the read page.'
          )
        )}
        {draft.readSummary &&
          text(
            'readSummaryQuery',
            t('ai_assist_ws_exa_summary_query', 'Summary query'),
            t(
              'ai_assist_ws_exa_summary_query_desc',
              'Custom prompt or question to guide page summary.'
            ),
            t('ai_assist_ws_exa_summary_focus_placeholder', 'Summary focus'),
            { wide: true }
          )}
        {dropdown(
          'readLivecrawl',
          t('ai_assist_ws_exa_livecrawl_mode', 'Livecrawl mode'),
          t(
            'ai_assist_ws_exa_livecrawl_mode_desc',
            'Fetch live web pages rather than Exa cache.'
          ),
          livecrawlOptions
        )}
        {draft.readLivecrawl &&
          text(
            'readLivecrawlTimeout',
            t('ai_assist_ws_exa_livecrawl_timeout', 'Livecrawl timeout (ms)'),
            t(
              'ai_assist_ws_exa_livecrawl_timeout_desc',
              'Maximum time in milliseconds for live crawling (1,000–60,000).'
            ),
            '10000',
            { type: 'number', min: 1000, max: 60000 }
          )}
        {text(
          'readSubpages',
          t('ai_assist_ws_exa_subpages', 'Subpages'),
          t(
            'ai_assist_ws_exa_read_subpages_desc',
            'Crawl and extract subpages linked from the URL (1–10).'
          ),
          t('ai_assist_ws_none', 'None'),
          { type: 'number', min: 1, max: 10 }
        )}
        {draft.readSubpages &&
          text(
            'readSubpageTarget',
            t(
              'ai_assist_ws_exa_subpage_target_keyword',
              'Subpage target keyword'
            ),
            t(
              'ai_assist_ws_exa_read_subpage_target_desc',
              'Keyword guiding which subpages to crawl (e.g. docs, api).'
            ),
            'docs',
            { wide: true }
          )}
      </SettingsGroup>
    </>
  )
}
