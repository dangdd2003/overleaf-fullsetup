import { useTranslation } from 'react-i18next'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import { ApiHeading, SettingsGroup, TextSetting } from './web-search-settings'
import {
  TinyfishDomainType,
  TinyfishProviderConfig,
  TinyfishSearchOptions,
} from '../providers/types'

/**
 * The TinyFish options as the form edits them: text as typed, and '' for "use
 * the API's default". tinyfishOptionsFromDraft turns it back into stored options.
 * See https://docs.tinyfish.ai/search-api/reference
 */
type TinyfishDraft = {
  maxResults: string
  domainType: '' | TinyfishDomainType
  location: string
  language: string
  includeDomains: string
  excludeDomains: string
  recencyMinutes: string
  afterDate: string
  beforeDate: string
  pubYearMin: string
  pubYearMax: string
}

export function draftFromTinyfish(
  config?: TinyfishProviderConfig
): TinyfishDraft {
  const search = config?.search ?? {}
  const number = (value?: number) => (value === undefined ? '' : String(value))
  return {
    maxResults: number(search.maxResults),
    domainType: search.domainType ?? '',
    location: search.location ?? '',
    language: search.language ?? '',
    includeDomains: (search.includeDomains ?? []).join(', '),
    excludeDomains: (search.excludeDomains ?? []).join(', '),
    recencyMinutes: number(search.recencyMinutes),
    afterDate: search.afterDate ?? '',
    beforeDate: search.beforeDate ?? '',
    pubYearMin: number(search.pubYearMin),
    pubYearMax: number(search.pubYearMax),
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

function cleanDate(raw: string) {
  const text = raw.trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined
}

export function tinyfishOptionsFromDraft(draft: TinyfishDraft): {
  search?: TinyfishSearchOptions
} {
  const isPaper = draft.domainType === 'research_paper'
  const recencyMinutes = !isPaper
    ? inRange(draft.recencyMinutes, 1, 5256000)
    : undefined
  const search = withoutEmpty({
    maxResults: inRange(draft.maxResults, 1, 20),
    domainType: draft.domainType || undefined,
    location: draft.location.trim().toUpperCase().slice(0, 2) || undefined,
    language: draft.language.trim().toLowerCase().slice(0, 5) || undefined,
    includeDomains: domains(draft.includeDomains),
    excludeDomains: domains(draft.excludeDomains),
    ...(isPaper
      ? {
          pubYearMin: inRange(draft.pubYearMin, 0, 9999),
          pubYearMax: inRange(draft.pubYearMax, 0, 9999),
        }
      : {
          recencyMinutes,
          afterDate: recencyMinutes ? undefined : cleanDate(draft.afterDate),
          beforeDate: recencyMinutes ? undefined : cleanDate(draft.beforeDate),
        }),
  }) as TinyfishSearchOptions
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
  }
}

type Choice = { value: string; label: string }

export default function TinyfishOptions({
  draft,
  onChange,
}: {
  draft: TinyfishDraft
  onChange: (next: TinyfishDraft) => void
}) {
  const { t } = useTranslation()
  const set = <K extends keyof TinyfishDraft>(
    key: K,
    value: TinyfishDraft[K]
  ) => onChange({ ...draft, [key]: value })

  const id = (key: keyof TinyfishDraft) => `ai-web-search-tinyfish-${key}`

  const dropdown = (
    key: keyof TinyfishDraft,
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
      onChange={value => set(key, value as TinyfishDraft[typeof key])}
    />
  )

  const text = (
    key: keyof TinyfishDraft,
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
      value={draft[key] as string}
      onChange={value => set(key, value as TinyfishDraft[typeof key])}
      {...extra}
    />
  )

  const isPaper = draft.domainType === 'research_paper'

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
            'ai_assist_ws_tinyfish_max_results_desc',
            'Number of results to keep, from 1 to 20. Default 10.'
          ),
          '10',
          { type: 'number', min: 1, max: 20 }
        )}
        {dropdown(
          'domainType',
          t('ai_assist_ws_tinyfish_content_type', 'Content type'),
          t(
            'ai_assist_ws_tinyfish_content_type_desc',
            'Web, news articles with publisher and date, or research papers with authors and citations.'
          ),
          [
            { value: '', label: t('ai_assist_ws_opt_web_default', 'Web (default)') },
            { value: 'web', label: t('ai_assist_ws_opt_web', 'Web') },
            { value: 'news', label: t('ai_assist_ws_opt_news', 'News') },
            {
              value: 'research_paper',
              label: t('ai_assist_ws_opt_research_papers', 'Research papers'),
            },
          ]
        )}
        {text(
          'location',
          t('ai_assist_ws_country', 'Country'),
          t(
            'ai_assist_ws_tinyfish_country_desc',
            'Two-letter country code for geo-targeting, e.g. US. Blank uses API default.'
          ),
          'US'
        )}
        {text(
          'language',
          t('ai_assist_ws_language', 'Language'),
          t(
            'ai_assist_ws_tinyfish_language_desc',
            'Result language code, e.g. en. Blank uses API default.'
          ),
          'en'
        )}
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
      </SettingsGroup>

      {isPaper ? (
        <SettingsGroup
          title={t(
            'ai_assist_ws_tinyfish_pub_years',
            'Publication years (research papers only)'
          )}
        >
          {text(
            'pubYearMin',
            t('ai_assist_ws_tinyfish_earliest_year', 'Earliest year'),
            t(
              'ai_assist_ws_tinyfish_earliest_year_desc',
              'Only papers from this year on (0–9999).'
            ),
            '2019',
            { type: 'number', min: 0, max: 9999 }
          )}
          {text(
            'pubYearMax',
            t('ai_assist_ws_tinyfish_latest_year', 'Latest year'),
            t(
              'ai_assist_ws_tinyfish_latest_year_desc',
              'Only papers up to this year (0–9999).'
            ),
            '2026',
            { type: 'number', min: 0, max: 9999 }
          )}
        </SettingsGroup>
      ) : (
        <SettingsGroup
          title={t(
            'ai_assist_ws_tinyfish_freshness_group',
            'Freshness (web and news only)'
          )}
        >
          {text(
            'recencyMinutes',
            t('ai_assist_ws_tinyfish_freshness_minutes', 'Freshness (minutes)'),
            t(
              'ai_assist_ws_tinyfish_freshness_minutes_desc',
              'Only results from the last N minutes (1–5256000). Takes precedence over dates below.'
            ),
            '60',
            { type: 'number', min: 1, max: 5256000 }
          )}
          {text(
            'afterDate',
            t('ai_assist_ws_tinyfish_after_date', 'After date'),
            t(
              'ai_assist_ws_tinyfish_after_date_desc',
              'Only results after this date (YYYY-MM-DD). Ignored when freshness is set.'
            ),
            '2026-01-01',
            { wide: true }
          )}
          {text(
            'beforeDate',
            t('ai_assist_ws_tinyfish_before_date', 'Before date'),
            t(
              'ai_assist_ws_tinyfish_before_date_desc',
              'Only results before this date (YYYY-MM-DD). Ignored when freshness is set.'
            ),
            '2026-10-09',
            { wide: true }
          )}
        </SettingsGroup>
      )}
    </>
  )
}
