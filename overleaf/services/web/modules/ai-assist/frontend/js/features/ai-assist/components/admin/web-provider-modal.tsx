import { type FormEvent, Fragment, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormSelect from '@/shared/components/ol/ol-form-select'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import { SiteIcon } from '../agent/site-icon'
import McpOptions, { draftFromMcp, mcpOptionsFromDraft } from '../mcp-options'
import {
  headersFromText,
  isBrokenHeader,
  isBrokenKey,
  keysFromText,
  keysToText,
  LinesSetting,
  splitLines,
} from '../lines-setting'
import {
  checkCredentials,
  configFromDraft,
  draftErrors,
  draftFromConfig,
  webSearchSections,
  type WebSearchTab,
} from '../web-search-fields'
import {
  getWebSearchLabel,
  getWebSearchLinkLabel,
  getWebSearchNote,
  SettingsGroup,
  WEB_SEARCH_CREDENTIALS,
  WEB_SEARCH_LINKS,
  webSearchCredentialCount,
  webSearchCredentialNote,
  webSearchCredentials,
  WebSearchFields,
} from '../web-search-settings'
import {
  testWebSearch,
  type ProviderHealthReport,
} from '../../providers/server-client'
import type {
  McpProviderConfig,
  MultiWebSearchSettings,
  WebSearchProviderType,
} from '../../providers/types'
import { CheckResult, failedReport } from './web-search-checks'

export type WebProviderConfig = NonNullable<
  MultiWebSearchSettings['providers'][WebSearchProviderType]
>

function startingDraft(
  type: WebSearchProviderType,
  sections: ReturnType<typeof webSearchSections>,
  config?: WebProviderConfig
) {
  return {
    credentials: keysToText(webSearchCredentials(type, config)),
    mcp: draftFromMcp(
      type === 'mcp' ? (config as McpProviderConfig | undefined) : undefined
    ),
    options: draftFromConfig(type, sections, config),
  }
}

/** Adds a web search provider, or edits everything about a saved one. */
export default function WebProviderModal({
  type: editedType,
  choices,
  config,
  busy,
  error,
  onSave,
  onHide,
}: {
  /** The provider to edit, or null to choose a new one. */
  type: WebSearchProviderType | null
  choices: WebSearchProviderType[]
  config?: WebProviderConfig
  busy: boolean
  error: string | null
  onSave: (type: WebSearchProviderType, config: WebProviderConfig) => void
  onHide: () => void
}) {
  const { t } = useTranslation()
  const [type, setType] = useState(editedType)
  const [tab, setTab] = useState<WebSearchTab>('connection')
  const sections = useMemo(
    () => (type ? webSearchSections(t, type) : []),
    [t, type]
  )
  const [draft, setDraft] = useState(() =>
    type ? startingDraft(type, sections, config) : null
  )
  const [testing, setTesting] = useState(false)
  const [report, setReport] = useState<ProviderHealthReport | null>(null)

  const change = (changes: Partial<NonNullable<typeof draft>>) => {
    setReport(null)
    setDraft(previous => previous && { ...previous, ...changes })
  }
  const choose = (next: WebSearchProviderType | null) => {
    setReport(null)
    setType(next)
    setTab('connection')
    setDraft(next && startingDraft(next, webSearchSections(t, next)))
  }

  const credentials = keysFromText(draft?.credentials ?? '')
  const broken =
    type === 'mcp'
      ? headersFromText(draft?.mcp.headers ?? '').some(isBrokenHeader)
      : credentials.some(isBrokenKey)
  const addresses = type
    ? checkCredentials(
        t,
        type,
        type === 'mcp' ? splitLines(draft?.mcp.serverUrls ?? '') : credentials
      )
    : { values: [] }

  const errors = draft ? draftErrors(t, sections, draft.options) : {}

  function build(): WebProviderConfig | null {
    if (!type || !draft || broken || addresses.error) return null
    if (Object.keys(errors).length > 0) return null
    const built = {
      enabled: config?.enabled ?? true,
      ...(type === 'mcp' ? mcpOptionsFromDraft(draft.mcp) : {}),
      [WEB_SEARCH_CREDENTIALS[type].list]: addresses.values,
      ...configFromDraft(sections, draft.options),
    } as unknown as WebProviderConfig
    return webSearchCredentials(type, built).length > 0 ? built : null
  }
  const built = build()

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (type && built && !busy && !testing) onSave(type, built)
  }

  async function test() {
    if (!type || !built) return
    setReport(null)
    setTesting(true)
    try {
      const outcome = await testWebSearch({
        sourceMode: 'custom',
        providers: { [type]: { ...built, enabled: true } },
        primaryProvider: type,
        forTest: true,
      } as MultiWebSearchSettings)
      const found = outcome.providers?.find(entry => entry.provider === type)
      setReport(found ?? failedReport(t, type))
    } catch (err) {
      setReport(failedReport(t, type, err))
    } finally {
      setTesting(false)
    }
  }

  const tabs = [
    {
      key: 'connection' as const,
      label: t('ai_assist_ws_tab_connection', 'Connection'),
    },
    { key: 'search' as const, label: t('ai_assist_ws_group_search', 'Search') },
    {
      key: 'read' as const,
      label: t('ai_assist_ws_tab_page_reading', 'Page reading'),
    },
  ].filter(
    ({ key }) =>
      key === 'connection' || sections.some(section => section.tab === key)
  )

  const usesKeys = type && WEB_SEARCH_CREDENTIALS[type].list === 'apiKeys'

  return (
    <OLModal
      show
      onHide={() => {
        if (!busy) onHide()
      }}
      size="lg"
      scrollable
      className="ai-admin-web-provider-modal"
    >
      <OLModalHeader>
        <OLModalTitle className="d-flex align-items-center gap-2">
          {editedType ? (
            <>
              <SiteIcon url={WEB_SEARCH_LINKS[editedType].icon} />
              {getWebSearchLabel(t, editedType)}
            </>
          ) : (
            t('ai_assist_ws_add_provider', 'Add search provider')
          )}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <OLForm
          id="ai-web-provider-form"
          noValidate
          onSubmit={handleSubmit}
        >
          {!editedType && (
            <OLFormGroup controlId="ai-web-search-new-provider">
              <OLFormLabel>{t('provider', 'Provider')}</OLFormLabel>
              <OLFormSelect
                value={type ?? ''}
                disabled={busy || testing}
                onChange={event =>
                  choose((event.target.value || null) as typeof type)
                }
              >
                <option value="">
                  {t(
                    'ai_assist_ws_choose_provider_placeholder',
                    'Choose a provider to configure...'
                  )}
                </option>
                {choices.map(choice => (
                  <option key={choice} value={choice}>
                    {getWebSearchLabel(t, choice)}
                  </option>
                ))}
              </OLFormSelect>
            </OLFormGroup>
          )}
          {type && draft && (
            <>
              <p className="mb-1">{getWebSearchNote(t, type)}</p>
              <p>
                {WEB_SEARCH_LINKS[type].links.map(({ label, href }, index) => (
                  <Fragment key={label}>
                    {index > 0 ? ' · ' : null}
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {getWebSearchLinkLabel(t, label)}
                    </a>
                  </Fragment>
                ))}
              </p>
              <div className="ol-tabs">
                <div className="nav-tabs-container">
                  <ul className="nav nav-tabs align-left" role="tablist">
                    {tabs.map(({ key, label }) => (
                      <li key={key} role="presentation">
                        <button
                          type="button"
                          role="tab"
                          id={`ai-web-provider-tab-${key}`}
                          aria-controls="ai-web-provider-panel"
                          aria-selected={tab === key}
                          className={`nav-link ${tab === key ? 'active' : ''}`}
                          onClick={() => setTab(key)}
                        >
                          {label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
              <div
                id="ai-web-provider-panel"
                role="tabpanel"
                aria-labelledby={`ai-web-provider-tab-${tab}`}
              >
                <fieldset disabled={busy || testing}>
                  {tab === 'connection' && type === 'mcp' && (
                    <McpOptions
                      value={draft.mcp}
                      urlError={addresses.error}
                      onChange={mcp => change({ mcp })}
                    />
                  )}
                  {tab === 'connection' && type !== 'mcp' && (
                    <SettingsGroup
                      title={
                        usesKeys
                          ? t(
                              'ai_assist_ws_group_authentication',
                              'Authentication'
                            )
                          : t('ai_assist_ws_group_instances', 'Instances')
                      }
                    >
                      <LinesSetting
                        id={`ai-web-search-${type}-credentials`}
                        label={
                          usesKeys
                            ? t('ai_assist_ws_api_keys', 'API keys')
                            : t('ai_assist_ws_instance_urls', 'Instance URLs')
                        }
                        description={`${webSearchCredentialNote(t, type)} ${t(
                          'ai_assist_ws_lines_hint',
                          'One per line, or separated by commas.'
                        )}`}
                        count={webSearchCredentialCount(
                          t,
                          type,
                          credentials.length
                        )}
                        placeholder={WEB_SEARCH_CREDENTIALS[type].placeholder}
                        text={draft.credentials}
                        invalid={broken}
                        error={addresses.error}
                        onChange={text => change({ credentials: text })}
                      />
                    </SettingsGroup>
                  )}
                  {sections
                    .filter(section => section.tab === tab)
                    .map(section => {
                      const key = section.configKey ?? ''
                      return (
                        <Fragment key={key}>
                          {section.description && (
                            <p className="mt-3 mb-0">{section.description}</p>
                          )}
                          <WebSearchFields
                            idPrefix={`ai-web-search-${type}-${tab}`}
                            section={section}
                            values={draft.options[key]}
                            errors={errors}
                            onChange={(field, value) =>
                              change({
                                options: {
                                  ...draft.options,
                                  [key]: {
                                    ...draft.options[key],
                                    [field]: value,
                                  },
                                },
                              })
                            }
                          />
                        </Fragment>
                      )
                    })}
                </fieldset>
              </div>
            </>
          )}
        </OLForm>
      </OLModalBody>
      <OLModalFooter>
        {error && (
          <Notification type="error" content={error} className="w-100" />
        )}
        <OLButton
          variant="secondary"
          onClick={test}
          disabled={!built || busy || testing}
          isLoading={testing}
          loadingLabel={t('ai_assist_ws_testing_search', 'Testing search…')}
        >
          {t('ai_assist_ws_test_search', 'Test search')}
        </OLButton>
        <div className="ai-admin-web-provider-result" aria-live="polite">
          {report && <CheckResult report={report} />}
        </div>
        <OLButton variant="secondary" onClick={onHide} disabled={busy}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant="primary"
          type="submit"
          form="ai-web-provider-form"
          disabled={!built || busy || testing}
          isLoading={busy}
        >
          {t('save', 'Save')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
