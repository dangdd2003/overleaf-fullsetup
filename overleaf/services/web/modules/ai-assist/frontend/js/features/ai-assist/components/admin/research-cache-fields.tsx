import { useTranslation } from 'react-i18next'
import OLCol from '@/shared/components/ol/ol-col'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLRow from '@/shared/components/ol/ol-row'
import { WEB_SEARCH_DEFAULTS } from '../../providers/types'

type CacheKey = keyof typeof WEB_SEARCH_DEFAULTS

const fieldKeys: ReadonlyArray<{
  key: CacheKey
  tKey: string
  defaultLabel: string
}> = [
  {
    key: 'cacheHours',
    tKey: 'ai_assist_admin_research_cache_hours',
    defaultLabel: 'Cache duration (hours)',
  },
  {
    key: 'maxCachedSearches',
    tKey: 'ai_assist_admin_research_cache_max_searches',
    defaultLabel: 'Maximum cached searches',
  },
  {
    key: 'maxCachedPages',
    tKey: 'ai_assist_admin_research_cache_max_pages',
    defaultLabel: 'Maximum cached pages',
  },
]

export default function ResearchCacheFields({
  values,
  onChange,
}: {
  values: Record<CacheKey, string>
  onChange: (key: CacheKey, value: string) => void
}) {
  const { t } = useTranslation()
  return (
    <fieldset className="mt-4">
      <legend className="h6">
        {t('ai_assist_admin_research_cache_title', 'Research cache')}
      </legend>
      <p className="text-muted">
        {t(
          'ai_assist_admin_research_cache_desc',
          'Leave fields blank to use deployment defaults. Set the duration to 0 to disable caching.'
        )}
      </p>
      <OLRow>
        {fieldKeys.map(({ key, tKey, defaultLabel }) => {
          const { min, max, value } = WEB_SEARCH_DEFAULTS[key]
          const id = `web-cache-${key}`
          return (
            <OLCol key={key} xs={12} md={4}>
              <OLFormGroup controlId={id}>
                <OLFormLabel>{t(tKey, defaultLabel)}</OLFormLabel>
                <OLFormControl
                  type="number"
                  min={min}
                  max={max}
                  value={values[key]}
                  placeholder={String(value)}
                  aria-describedby={`${id}-help`}
                  onChange={event => onChange(key, event.target.value)}
                />
                <OLFormText id={`${id}-help`}>
                  {t(
                    'ai_assist_admin_research_cache_help',
                    '__min__–__max__; default: __default__.',
                    { min, max, default: value }
                  )}
                </OLFormText>
              </OLFormGroup>
            </OLCol>
          )
        })}
      </OLRow>
    </fieldset>
  )
}
