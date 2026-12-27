import { ACTION_NOTICE_MS } from '@/shared/utils/action-notice'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON, putJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormSwitch from '@/shared/components/ol/ol-form-switch'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { OLToast } from '@/shared/components/ol/ol-toast'
import { OLToastContainer } from '@/shared/components/ol/ol-toast-container'
import {
  ActionIcon,
  AdminBadge,
  AdminSection,
  AdminTable,
  EmptyRow,
  ListSearch,
  ListToolbar,
  RowActions,
  useCompactTable,
} from '@/shared/components/admin-panel'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import { SiteIcon } from '../agent/site-icon'
import {
  getWebSearchLabel,
  TextSetting,
  WEB_SEARCH_CREDENTIALS,
  WEB_SEARCH_LINKS,
  webSearchCredentialCount,
  webSearchCredentials,
} from '../web-search-settings'
import { numberError } from '../web-search-fields'
import ConfirmActionModal from './confirm-action-modal'
import { extractApiError } from './types'
import WebProviderModal, { type WebProviderConfig } from './web-provider-modal'
import { CheckResult, failedReport } from './web-search-checks'
import {
  testWebSearch,
  type ProviderHealthReport,
} from '../../providers/server-client'
import {
  type MultiWebSearchSettings,
  WEB_SEARCH_DEFAULTS,
  type WebSearchProviderType,
  type WebSearchRotationStrategy,
} from '../../providers/types'

type WebToolsResponse = {
  webSearch: MultiWebSearchSettings | null
  webToolsEnabled: boolean
  /** The providers that the server's environment settings turn on. */
  serverProviders: { type: WebSearchProviderType; credentials: number }[]
  secretsUnreadable: boolean
}

/** Whose providers: the ones saved here, or the server's own. */
type Source = 'custom' | 'server'
type RowKey = `${Source}:${WebSearchProviderType}`

type CacheKey = keyof typeof WEB_SEARCH_DEFAULTS
const CACHE_LABELS: Record<CacheKey, { key: string; defaultValue: string }> = {
  cacheHours: {
    key: 'ai_assist_admin_research_cache_hours',
    defaultValue: 'Cache duration (hours)',
  },
  maxCachedSearches: {
    key: 'ai_assist_admin_research_cache_max_searches',
    defaultValue: 'Maximum cached searches',
  },
  maxCachedPages: {
    key: 'ai_assist_admin_research_cache_max_pages',
    defaultValue: 'Maximum cached pages',
  },
}
const CACHE_KEYS = Object.keys(CACHE_LABELS) as CacheKey[]

const PROVIDERS = Object.keys(WEB_SEARCH_CREDENTIALS) as WebSearchProviderType[]
/** These only search; this server reads the pages they find itself. */
const SEARCH_ONLY: WebSearchProviderType[] = [
  'searxng',
  'langsearch',
  'tinyfish',
]

const API = '/admin/ai/api/web-tools'

function behaviorOf(settings: MultiWebSearchSettings | null) {
  return {
    rotationStrategy: settings?.rotationStrategy ?? ('round-robin' as const),
    primaryProvider: settings?.primaryProvider,
    academicSearch: settings?.academicSearch === true,
    cache: Object.fromEntries(
      CACHE_KEYS.map(key => [key, settings?.[key]?.toString() ?? ''])
    ) as Record<CacheKey, string>,
  }
}

function SettingRows({ children }: { children: ReactNode }) {
  return (
    <ul className="list-group list-group-flush border rounded">{children}</ul>
  )
}

function SettingRow({ children }: { children: ReactNode }) {
  return <li className="list-group-item d-block py-2 px-3">{children}</li>
}

export default function WebToolsTab() {
  const { t } = useTranslation()
  const compact = useCompactTable()
  const [data, setData] = useState<WebToolsResponse | null>(null)
  const [behavior, setBehavior] = useState(() => behaviorOf(null))
  // The provider in the dialog, or 'new' to add one
  const [editing, setEditing] = useState<WebSearchProviderType | 'new' | null>(
    null
  )
  const [removing, setRemoving] = useState<WebSearchProviderType | null>(null)
  // Own providers were turned on, but there is none to save yet
  const [starting, setStarting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState<RowKey[]>([])
  const [checks, setChecks] = useState<
    Partial<Record<RowKey, ProviderHealthReport>>
  >({})
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inDialog = Boolean(editing || removing)

  const load = useCallback(async () => {
    setError(null)
    try {
      const loaded = await getJSON<WebToolsResponse>(API)
      setData(loaded)
      setBehavior(behaviorOf(loaded.webSearch))
    } catch (err: any) {
      setError(
        err?.message ||
          t(
            'ai_assist_admin_web_tools_load_error',
            'Failed to load web tools settings.'
          )
      )
    }
  }, [t])
  useEffect(() => {
    load()
  }, [load])

  const save = async (webSearch: MultiWebSearchSettings) => {
    setBusy(true)
    setError(null)
    try {
      const result = await putJSON<WebToolsResponse>(API, {
        body: { webSearch },
      })
      setData(result)
      setEditing(null)
      setRemoving(null)
      setStarting(false)
      return result
    } catch (err: any) {
      setError(
        extractApiError(
          err,
          t(
            'ai_assist_admin_web_tools_save_error',
            'Failed to save web tools settings.'
          )
        )
      )
      return null
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return error ? (
      <Notification
        type="error"
        content={error}
        action={
          <OLButton variant="secondary" onClick={load}>
            {t('ai_assist_retry', 'Retry')}
          </OLButton>
        }
      />
    ) : (
      <>
        <OLSpinner />
        <span className="visually-hidden">
          {t(
            'ai_assist_admin_web_tools_loading',
            'Loading web tools settings…'
          )}
        </span>
      </>
    )
  }

  const stored = data.webSearch
  const mode = stored?.sourceMode ?? 'server'
  const searchOn = data.webToolsEnabled && mode !== 'disabled'
  const ownProviders = searchOn && (mode === 'custom' || starting)
  const providers = stored?.providers ?? {}
  const added = PROVIDERS.filter(type => providers[type])
  const active = added.filter(type => providers[type]?.enabled)
  const available = PROVIDERS.filter(type => !providers[type])
  // The provider that is asked first, when the saved one is off or gone
  const firstProvider =
    behavior.primaryProvider && active.includes(behavior.primaryProvider)
      ? behavior.primaryProvider
      : active[0]
  // Saving greys out until something is changed, which also shows it was saved.
  // The first provider only counts where it is shown, and may differ from the
  // saved one without a choice being made: that one was removed or turned off.
  const saved = behaviorOf(stored)
  const behaviorChanged =
    JSON.stringify({ ...behavior, primaryProvider: undefined }) !==
      JSON.stringify({ ...saved, primaryProvider: undefined }) ||
    (behavior.rotationStrategy !== 'round-robin' &&
      firstProvider !== undefined &&
      firstProvider !== saved.primaryProvider)
  const cacheErrors = Object.fromEntries(
    CACHE_KEYS.map(key => [
      key,
      numberError(t, behavior.cache[key], WEB_SEARCH_DEFAULTS[key]),
    ])
  )
  const savedPrimary =
    stored?.rotationStrategy === 'provider-priority'
      ? stored.primaryProvider
      : undefined

  /** The settings with changes. Only the switches change what is used. */
  const changed = (
    changes: Partial<MultiWebSearchSettings>
  ): MultiWebSearchSettings => ({
    ...stored,
    providers,
    ...changes,
    sourceMode: starting ? 'custom' : mode,
  })

  const switchSearch = (on: boolean) => {
    const hasOwn = added.length > 0 || stored?.academicSearch === true
    // Unreadable keys have to be entered again before they can be used
    const resumed =
      stored?.resumeMode === 'server' || !hasOwn || data.secretsUnreadable
        ? 'server'
        : 'custom'
    setStarting(false)
    return save({
      ...stored,
      providers,
      sourceMode: on ? resumed : 'disabled',
      resumeMode: on || mode === 'disabled' ? undefined : mode,
    })
  }

  const switchOwnProviders = (on: boolean) => {
    if (on && added.length === 0 && !stored?.academicSearch) {
      setStarting(true)
    } else if (starting) {
      setStarting(false)
    } else {
      return save({
        ...stored,
        providers,
        sourceMode: on ? 'custom' : 'server',
      })
    }
  }

  const forgetCheck = (type: WebSearchProviderType) =>
    setChecks(previous => ({ ...previous, [`custom:${type}`]: undefined }))

  const saveProvider = async (
    type: WebSearchProviderType,
    config: WebProviderConfig
  ) => {
    if (await save(changed({ providers: { ...providers, [type]: config } }))) {
      forgetCheck(type)
    }
  }

  const removeProvider = async (type: WebSearchProviderType) => {
    const saved = await save(
      changed({
        providers: { ...providers, [type]: undefined },
        primaryProvider:
          stored?.primaryProvider === type
            ? undefined
            : stored?.primaryProvider,
      })
    )
    if (saved) forgetCheck(type)
  }

  const saveBehavior = async () => {
    const saved = await save(
      changed({
        rotationStrategy: behavior.rotationStrategy,
        primaryProvider: firstProvider,
        academicSearch: behavior.academicSearch || undefined,
        ...Object.fromEntries(
          CACHE_KEYS.map(key => {
            const text = behavior.cache[key].trim()
            return [key, text ? Number(text) : undefined]
          })
        ),
      })
    )
    if (saved) setBehavior(behaviorOf(saved.webSearch))
  }

  /** Tests one provider, or without a type all of them. */
  const test = async (source: Source, only?: WebSearchProviderType) => {
    const types = only
      ? [only]
      : source === 'server'
        ? data.serverProviders.map(({ type }) => type)
        : added
    const keys = types.map((type): RowKey => `${source}:${type}`)
    const show = (reportOf: (type: WebSearchProviderType) => object) =>
      setChecks(previous => ({
        ...previous,
        ...Object.fromEntries(
          types.map(type => [`${source}:${type}`, reportOf(type)])
        ),
      }))
    setTesting(previous => [...previous, ...keys])
    try {
      const { providers: reports = [] } = await testWebSearch(
        source === 'server'
          ? { sourceMode: 'server', providers: {} }
          : ({
              sourceMode: 'custom',
              providers: Object.fromEntries(
                types.map(type => [type, { ...providers[type], enabled: true }])
              ),
              primaryProvider: types[0],
              forTest: true,
            } as MultiWebSearchSettings),
        only
      )
      show(
        type =>
          reports.find(report => report.provider === type) ??
          failedReport(t, type)
      )
    } catch (err) {
      show(type => failedReport(t, type, err))
    } finally {
      setTesting(previous => previous.filter(key => !keys.includes(key)))
    }
  }

  const providerRow = (
    source: Source,
    type: WebSearchProviderType,
    credentialCount: number
  ) => {
    const own = source === 'custom'
    const name = getWebSearchLabel(t, type)
    const config = providers[type]
    const report = checks[`${source}:${type}`]
    const credentials = webSearchCredentialCount(t, type, credentialCount)
    const testingNow = testing.includes(`${source}:${type}`)
    const locked = busy || testingNow
    const lastTest = (
      <div aria-live="polite">
        {!testingNow && report ? (
          <CheckResult report={report} />
        ) : (
          <span className="admin-panel-muted">
            {testingNow
              ? t('ai_assist_ws_testing_search', 'Testing search…')
              : t('ai_assist_admin_web_tools_not_tested', 'Not tested')}
          </span>
        )}
      </div>
    )
    return (
      <tr key={type}>
        <td className="admin-panel-mobile-identity">
          <div className="d-flex flex-wrap align-items-center gap-2">
            <span className="d-flex align-items-center gap-2">
              <SiteIcon url={WEB_SEARCH_LINKS[type].icon} />
              {name}
            </span>
            {own && savedPrimary === type && config?.enabled && (
              <AdminBadge variant="info">{t('primary', 'Primary')}</AdminBadge>
            )}
          </div>
          {compact && (
            <>
              <div className="admin-panel-secondary">{credentials}</div>
              <div className="admin-panel-secondary">{lastTest}</div>
            </>
          )}
        </td>
        {!compact && (
          <>
            <td>{credentials}</td>
            <td>
              {SEARCH_ONLY.includes(type)
                ? t('ai_assist_ws_group_search', 'Search')
                : t(
                    'ai_assist_admin_web_tools_search_and_read',
                    'Search and page reading'
                  )}
            </td>
            <td>{lastTest}</td>
          </>
        )}
        {own && (
          <td>
            <OLFormSwitch
              id={`ai-web-provider-enabled-${type}`}
              label={t(
                'ai_assist_web_search_enable_provider',
                'Enable __name__',
                {
                  name,
                }
              )}
              checked={config?.enabled === true}
              disabled={locked}
              onChange={event =>
                save(
                  changed({
                    providers: {
                      ...providers,
                      [type]: { ...config, enabled: event.target.checked },
                    },
                  })
                )
              }
            />
          </td>
        )}
        <td className="admin-panel-cell-actions">
          <RowActions>
            {own && (
              <ActionIcon
                id={`ai-web-provider-edit-${type}`}
                icon="edit"
                label={t(
                  'ai_assist_web_search_configure_provider',
                  'Configure __name__',
                  { name }
                )}
                disabled={locked}
                onClick={() => {
                  setError(null)
                  setEditing(type)
                }}
              />
            )}
            <ActionIcon
              id={`ai-web-provider-test-${source}-${type}`}
              icon="monitor_heart"
              label={t(
                'ai_assist_admin_web_tools_test_provider',
                'Test __name__',
                {
                  name,
                }
              )}
              loading={testingNow}
              disabled={locked}
              onClick={() => test(source, type)}
            />
            {own && (
              <ActionIcon
                id={`ai-web-provider-remove-${type}`}
                icon="delete"
                label={t(
                  'ai_assist_web_search_remove_provider',
                  'Remove __name__',
                  {
                    name,
                  }
                )}
                danger
                disabled={locked}
                onClick={() => {
                  setError(null)
                  setRemoving(type)
                }}
              />
            )}
          </RowActions>
        </td>
      </tr>
    )
  }

  const providerTable = (
    source: Source,
    rows: { type: WebSearchProviderType; credentials: number }[],
    empty: string
  ) => {
    const own = source === 'custom'
    const title = own
      ? t('ai_assist_admin_web_tools_providers_title', 'Search providers')
      : t('ai_assist_admin_web_tools_server_title', 'Server search providers')
    const query = search.trim().toLowerCase()
    const shown = rows.filter(({ type }) =>
      getWebSearchLabel(t, type).toLowerCase().includes(query)
    )
    return (
      <AdminSection id={`ai-web-providers-${source}`} title={title}>
        <ListToolbar
          search={<ListSearch value={search} onChange={setSearch} />}
          actions={
            <>
              <OLButton
                variant="secondary"
                disabled={busy || testing.length > 0 || rows.length === 0}
                onClick={() => test(source)}
              >
                {t('ai_assist_admin_web_tools_test_all', 'Test all')}
              </OLButton>
              {own && (
                <OLButton
                  variant="primary"
                  leadingIcon="add"
                  disabled={busy || available.length === 0}
                  onClick={() => {
                    setError(null)
                    setEditing('new')
                  }}
                >
                  {t('ai_assist_ws_add_provider', 'Add search provider')}
                </OLButton>
              )}
            </>
          }
        />
        <AdminTable label={title} className="ai-admin-web-providers">
          <thead>
            <tr>
              <th scope="col">{t('provider', 'Provider')}</th>
              {!compact && (
                <>
                  <th scope="col">
                    {t(
                      'ai_assist_admin_web_tools_col_credentials',
                      'Credentials'
                    )}
                  </th>
                  <th scope="col">
                    {t('ai_assist_admin_web_tools_col_used_for', 'Used for')}
                  </th>
                  <th scope="col">
                    {t('ai_assist_admin_web_tools_col_last_test', 'Last test')}
                  </th>
                </>
              )}
              {own && <th scope="col">{t('enabled', 'Enabled')}</th>}
              <th scope="col" className="admin-panel-cell-actions">
                {t('ai_assist_admin_col_actions', 'Actions')}
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <EmptyRow colSpan={(compact ? 2 : 5) + (own ? 1 : 0)}>
                {rows.length === 0
                  ? empty
                  : t('no_search_results', 'No Search Results')}
              </EmptyRow>
            )}
            {shown.map(({ type, credentials }) =>
              providerRow(source, type, credentials)
            )}
          </tbody>
        </AdminTable>
      </AdminSection>
    )
  }

  const behaviorSection = (
    <AdminSection
      id="ai-web-behavior"
      title={t('ai_assist_admin_web_tools_behavior_title', 'Search behavior')}
    >
      <fieldset disabled={busy}>
        <SettingRows>
          <SettingRow>
            <DropdownSetting<WebSearchRotationStrategy>
              id="ai-web-search-strategy"
              label={t('ai_assist_ws_rotation_strategy', 'Rotation strategy')}
              description={t(
                'ai_assist_admin_web_tools_rotation_desc',
                'How searches are shared between the enabled providers. When one fails, the next one answers.'
              )}
              width="wide"
              options={[
                {
                  value: 'round-robin',
                  label: t(
                    'ai_assist_ws_strategy_round_robin',
                    'Round-robin (Cycle across active providers)'
                  ),
                },
                {
                  value: 'provider-priority',
                  label: t(
                    'ai_assist_ws_strategy_provider_priority',
                    'Provider priority (Use primary provider with fallback)'
                  ),
                },
                {
                  value: 'sticky',
                  label: t(
                    'ai_assist_ws_strategy_sticky',
                    'Sticky (Prefer the last successful provider)'
                  ),
                },
              ]}
              value={behavior.rotationStrategy}
              onChange={rotationStrategy =>
                setBehavior({ ...behavior, rotationStrategy })
              }
            />
          </SettingRow>
          {behavior.rotationStrategy !== 'round-robin' && firstProvider && (
            <SettingRow>
              <DropdownSetting<WebSearchProviderType>
                id="ai-web-search-primary"
                label={
                  behavior.rotationStrategy === 'sticky'
                    ? t('ai_assist_ws_initial_provider', 'Initial provider')
                    : t('ai_assist_ws_primary_provider', 'Primary provider')
                }
                description={t(
                  'ai_assist_admin_web_tools_primary_desc',
                  'The provider that is asked first.'
                )}
                width="wide"
                options={active.map(type => ({
                  value: type,
                  label: getWebSearchLabel(t, type),
                }))}
                value={firstProvider}
                onChange={primaryProvider =>
                  setBehavior({ ...behavior, primaryProvider })
                }
              />
            </SettingRow>
          )}
          <SettingRow>
            <ToggleSetting
              id="ai-web-academic-search"
              label={t('ai_assist_admin_web_tools_academic', 'Academic search')}
              description={t(
                'ai_assist_admin_web_tools_academic_desc',
                'Search public indexes of papers, which works without a search provider.'
              )}
              checked={behavior.academicSearch}
              onChange={academicSearch =>
                setBehavior({ ...behavior, academicSearch })
              }
            />
          </SettingRow>
          {CACHE_KEYS.map(key => {
            const { min, max, value } = WEB_SEARCH_DEFAULTS[key]
            return (
              <SettingRow key={key}>
                <TextSetting
                  id={`web-cache-${key}`}
                  label={t(
                    CACHE_LABELS[key].key,
                    CACHE_LABELS[key].defaultValue
                  )}
                  description={
                    key === 'cacheHours'
                      ? t(
                          'ai_assist_admin_web_tools_cache_hours_help',
                          '__min__–__max__; default: __default__. 0 turns the cache off.',
                          { min, max, default: value }
                        )
                      : t(
                          'ai_assist_admin_research_cache_help',
                          '__min__–__max__; default: __default__.',
                          { min, max, default: value }
                        )
                  }
                  inputMode="numeric"
                  error={cacheErrors[key]}
                  value={behavior.cache[key]}
                  placeholder={String(value)}
                  onChange={text =>
                    setBehavior({
                      ...behavior,
                      cache: { ...behavior.cache, [key]: text },
                    })
                  }
                />
              </SettingRow>
            )
          })}
        </SettingRows>
        <OLButton
          variant="primary"
          className="mt-3"
          // With nothing to search with, saving would only turn the
          // server settings off
          disabled={
            busy ||
            !behaviorChanged ||
            Object.values(cacheErrors).some(Boolean) ||
            (added.length === 0 &&
              !behavior.academicSearch &&
              !stored?.academicSearch)
          }
          onClick={saveBehavior}
        >
          {t('save', 'Save')}
        </OLButton>
      </fieldset>
    </AdminSection>
  )

  return (
    <div className="ai-admin-web-tools">
      <SettingRows>
        <SettingRow>
          <ToggleSetting
            id="ai-web-search-on"
            label={t('ai_assist_web_search', 'Web search')}
            description={
              data.webToolsEnabled
                ? t(
                    'ai_assist_admin_web_tools_search_desc',
                    'The assistant can search the web and read web pages. Applies to all users.'
                  )
                : t(
                    'ai_assist_admin_web_tools_off_by_server',
                    'Turned off on the server by the AI_ASSIST_WEB_TOOLS_ENABLED setting.'
                  )
            }
            checked={searchOn}
            disabled={busy || !data.webToolsEnabled}
            onChange={switchSearch}
          />
        </SettingRow>
        {searchOn && (
          <SettingRow>
            <ToggleSetting
              id="ai-web-own-providers"
              label={t(
                'ai_assist_admin_web_tools_own',
                'Use your own providers'
              )}
              description={undefined}
              checked={ownProviders}
              disabled={busy}
              onChange={switchOwnProviders}
            />
          </SettingRow>
        )}
      </SettingRows>
      {searchOn && data.secretsUnreadable && (
        <Notification
          type="error"
          className="mt-3"
          content={t(
            'ai_assist_saved_secret_unreadable',
            'A saved key can no longer be decrypted because the encryption secret changed. Enter the key again.'
          )}
        />
      )}
      {searchOn && (
        <div className="mt-4">
          {!ownProviders &&
            providerTable(
              'server',
              data.serverProviders,
              t(
                'ai_assist_admin_web_tools_server_empty',
                'No search provider is set up on the server.'
              )
            )}
          {(ownProviders || data.secretsUnreadable) &&
            providerTable(
              'custom',
              added.map(type => ({
                type,
                credentials: webSearchCredentials(type, providers[type]).length,
              })),
              starting
                ? t(
                    'ai_assist_admin_web_tools_empty_starting',
                    'Add a provider to start using your own. Until then, the server settings are used.'
                  )
                : t(
                    'ai_assist_admin_web_tools_empty',
                    'No search providers yet. Add one to let the assistant search the web.'
                  )
            )}
          {ownProviders && behaviorSection}
        </div>
      )}

      {editing && (
        <WebProviderModal
          type={editing === 'new' ? null : editing}
          choices={available}
          config={editing === 'new' ? undefined : providers[editing]}
          busy={busy}
          error={error}
          onSave={saveProvider}
          onHide={() => {
            setEditing(null)
            setError(null)
          }}
        />
      )}
      {error && !inDialog && (
        <OLToastContainer className="global-toasts">
          <OLToast
            key={error}
            type="error"
            content={error}
            isDismissible
            autoHide
            delay={ACTION_NOTICE_MS}
            onDismiss={() => setError(null)}
          />
        </OLToastContainer>
      )}
      <ConfirmActionModal
        show={removing !== null}
        title={t('ai_assist_web_search_remove_provider', 'Remove __name__', {
          name: removing ? getWebSearchLabel(t, removing) : '',
        })}
        body={
          <p className="mb-0">
            {t(
              'ai_assist_admin_web_tools_remove_body',
              'This deletes its settings and saved credentials. To keep them for later, turn the provider off instead.'
            )}
          </p>
        }
        confirmLabel={t('ai_assist_remove', 'Remove')}
        busy={busy}
        error={error}
        onConfirm={() => {
          if (removing) removeProvider(removing)
        }}
        onHide={() => {
          if (!busy) {
            setRemoving(null)
            setError(null)
          }
        }}
      />
    </div>
  )
}
