import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormSwitch from '@/shared/components/ol/ol-form-switch'
import { postJSON } from '@/infrastructure/fetch-json'

type SwitchKey =
  | 'trackChanges'
  | 'versioning'
  | 'symbolPalette'
  | 'gitBridge'
  | 'googleDrive'
  | 'githubSync'
  | 'gitlabSync'
  | 'giteaSync'
  | 'dropboxSync'
  | 'nextcloudSync'
  | 'pandocConversions'
  | 'bulkImport'
  | 'pythonRunner'
  | 'library'
  | 'visualBibEditor'
  | 'citeAutocomplete'
  | 'referencePicker'
  | 'accountLinking'
  | 'linkedBibFiles'
  | 'librarySync'
  | 'liveReferenceSearch'
  | 'ai'
  | 'mcp'
type NumberKey = 'collaborators' | 'compileTimeout'
type Form = Record<SwitchKey, boolean> & Record<NumberKey, string>

const SWITCHES: SwitchKey[] = [
  'trackChanges',
  'versioning',
  'symbolPalette',
  'gitBridge',
  'googleDrive',
  'githubSync',
  'gitlabSync',
  'giteaSync',
  'dropboxSync',
  'nextcloudSync',
  'pandocConversions',
  'bulkImport',
  'pythonRunner',
  'library',
  'visualBibEditor',
  'citeAutocomplete',
  'referencePicker',
  'accountLinking',
  'linkedBibFiles',
  'librarySync',
  'liveReferenceSearch',
  'ai',
  'mcp',
]

// a switch left unset counts as on
const isOn = (features: Record<string, any>, key: string) =>
  features[key] !== false

// -1 is unlimited, otherwise at least 1
const validCollaborators = (value: string) =>
  /^-?\d+$/.test(value) && (Number(value) === -1 || Number(value) >= 1)
const validCompileTimeout = (value: string) =>
  /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 600

function formFrom(user: any): Form {
  const f = user.features ?? {}
  return {
    trackChanges: isOn(f, 'trackChanges'),
    versioning: isOn(f, 'versioning'),
    symbolPalette: isOn(f, 'symbolPalette'),
    gitBridge: isOn(f, 'gitBridge'),
    googleDrive: isOn(f, 'googleDrive'),
    githubSync: isOn(f, 'githubSync'),
    gitlabSync: isOn(f, 'gitlabSync'),
    giteaSync: isOn(f, 'giteaSync'),
    dropboxSync: isOn(f, 'dropboxSync'),
    nextcloudSync: isOn(f, 'nextcloudSync'),
    pandocConversions: isOn(f, 'pandocConversions'),
    bulkImport: isOn(f, 'bulkImport'),
    pythonRunner: isOn(f, 'pythonRunner'),
    library: isOn(f, 'library'),
    visualBibEditor: isOn(f, 'visualBibEditor'),
    citeAutocomplete: isOn(f, 'citeAutocomplete'),
    referencePicker: isOn(f, 'referencePicker'),
    accountLinking: isOn(f, 'accountLinking'),
    linkedBibFiles: isOn(f, 'linkedBibFiles'),
    librarySync: isOn(f, 'librarySync'),
    liveReferenceSearch: isOn(f, 'liveReferenceSearch'),
    ai: isOn(f, 'ai'),
    mcp: isOn(f, 'mcp'),
    collaborators: String(f.collaborators ?? ''),
    compileTimeout: String(f.compileTimeout ?? ''),
  }
}

// only the values that differ from the effective ones
function changesFrom(form: Form, features: Record<string, any>) {
  const body: Record<string, unknown> = {}
  for (const key of SWITCHES) {
    if (form[key] !== isOn(features, key)) body[key] = form[key]
  }
  if (
    validCollaborators(form.collaborators) &&
    Number(form.collaborators) !== features.collaborators
  ) {
    body.collaborators = Number(form.collaborators)
  }
  if (
    validCompileTimeout(form.compileTimeout) &&
    Number(form.compileTimeout) !== features.compileTimeout
  ) {
    body.compileTimeout = Number(form.compileTimeout)
  }
  return body
}

export default function AdminUserFeaturesTab({
  user,
  isSelf,
  driveEnabled,
  githubSyncEnabled = false,
  gitlabSyncEnabled = false,
  giteaSyncEnabled = false,
  dropboxSyncEnabled = false,
  nextcloudSyncEnabled = false,
  pandocConversionsEnabled = false,
  bulkImportEnabled = false,
  pythonRunnerEnabled = false,
  gitBridgeEnabled = false,
  mcpEnabled = false,
  referencesEnabled = false,
  referenceManagersEnabled = false,
  aiEnabled,
  onUserUpdated,
  onError,
  onSuccess,
}: {
  user: any
  isSelf: boolean
  driveEnabled: boolean
  githubSyncEnabled?: boolean
  gitlabSyncEnabled?: boolean
  giteaSyncEnabled?: boolean
  dropboxSyncEnabled?: boolean
  nextcloudSyncEnabled?: boolean
  pandocConversionsEnabled?: boolean
  bulkImportEnabled?: boolean
  pythonRunnerEnabled?: boolean
  gitBridgeEnabled?: boolean
  mcpEnabled?: boolean
  referencesEnabled?: boolean
  referenceManagersEnabled?: boolean
  aiEnabled: boolean
  onUserUpdated: (user: any) => void
  onError: (msg: string) => void
  onSuccess: (msg: string) => void
}) {
  const { t } = useTranslation()
  const features: Record<string, any> = user.features ?? {}
  const adminFeatures: Record<string, any> = user.adminFeatures ?? {}
  const [form, setForm] = useState<Form>(() => formFrom(user))
  const [saving, setSaving] = useState(false)

  const validForm =
    validCollaborators(form.collaborators) &&
    validCompileTimeout(form.compileTimeout)
  const body = changesFrom(form, features)
  const dirty = Object.keys(body).length > 0

  const submit = async (body: Record<string, unknown>) => {
    setSaving(true)
    try {
      const res = await postJSON<{
        features: Record<string, any>
        adminFeatures: Record<string, any>
      }>(`/admin/users/api/users/${user._id}/features`, { body })
      const updated = {
        ...user,
        features: res.features,
        adminFeatures: res.adminFeatures,
      }
      // the keys sent now show the server's values; other edits stay
      const fromServer = formFrom(updated)
      setForm(prev => {
        const next: Record<string, unknown> = { ...prev }
        for (const key of Object.keys(body)) {
          next[key] = fromServer[key as keyof Form]
        }
        return next as Form
      })
      onUserUpdated(updated)
      onSuccess(t('admin_features_saved', 'Features updated.'))
    } catch (err: any) {
      onError(errorMessage(err?.data?.error, t))
    } finally {
      setSaving(false)
    }
  }

  const useDefault = (key: string) => submit({ [key]: null })

  const setSwitch = (key: SwitchKey, checked: boolean) =>
    setForm(prev => ({ ...prev, [key]: checked }))
  const setNumber = (key: NumberKey, value: string) =>
    setForm(prev => ({ ...prev, [key]: value }))

  const labels: Record<SwitchKey | NumberKey, string> = {
    trackChanges: t('track_changes', 'Track changes'),
    versioning: t('full_project_history', 'Full project history'),
    symbolPalette: t('symbol_palette', 'Symbol palette'),
    gitBridge: t('git_integration', 'Git integration'),
    googleDrive: t('google_drive', 'Google Drive'),
    githubSync: t('github', 'GitHub'),
    gitlabSync: t('gitlab', 'GitLab'),
    giteaSync: t('gitea', 'Gitea'),
    dropboxSync: t('dropbox', 'Dropbox'),
    nextcloudSync: t('nextcloud', 'Nextcloud'),
    pandocConversions: t('document_conversion', 'Document conversion'),
    bulkImport: t('bulk_project_import', 'Bulk project import'),
    pythonRunner: t('python_runner', 'Python runner'),
    library: t('my_library', 'My Library'),
    visualBibEditor: t('visual_bib_editor', 'Visual .bib editor'),
    citeAutocomplete: t(
      'cite_autocomplete_with_library',
      'Citation suggestions from your library'
    ),
    referencePicker: t('reference_search', 'Advanced reference search'),
    accountLinking: t('reference_manager_linking', 'Zotero and Mendeley linking'),
    linkedBibFiles: t(
      'linked_bib_files',
      'Zotero and Mendeley .bib files in projects'
    ),
    librarySync: t('reference_sync', 'Reference manager sync'),
    liveReferenceSearch: t(
      'live_reference_search',
      'Live search in reference managers'
    ),
    ai: t('ai_features', 'AI features'),
    mcp: t('personal_access_token_scope_mcp', 'AI assistant (MCP)'),
    collaborators: t('collaborators_per_project', 'Collaborators per project'),
    compileTimeout: t('compile_timeout', 'Compile timeout'),
  }

  const row = (
    key: string,
    control: ReactNode,
    hint?: string
  ): ReactNode => {
    const overridden = adminFeatures[key] != null
    return (
      <li
        key={key}
        className="list-group-item d-flex justify-content-between align-items-center flex-wrap gap-2 py-2 px-3"
      >
        <div>
          <span className="small fw-semibold">{labels[key as SwitchKey | NumberKey]}</span>
          {hint ? <div className="small text-muted">{hint}</div> : null}
        </div>
        <div className="d-flex align-items-center gap-2 flex-wrap">
          {control}
          {overridden ? (
            <>
              <OLBadge bg="info">
                {t('admin_feature_overridden', 'Admin override')}
              </OLBadge>
              <OLButton
                variant="secondary"
                size="sm"
                onClick={() => useDefault(key)}
                disabled={saving}
              >
                {t('restore_defaults', 'Restore defaults')}
              </OLButton>
            </>
          ) : (
            <span className="small text-muted">
              {t('default', 'Default')}
            </span>
          )}
        </div>
      </li>
    )
  }

  const switchRow = (key: SwitchKey, hint?: string) =>
    row(
      key,
      <OLFormSwitch
        id={`admin-user-feature-${key}`}
        label={labels[key]}
        checked={form[key]}
        onChange={event => setSwitch(key, event.target.checked)}
      />,
      hint
    )

  const numberRow = (key: NumberKey, valid: boolean, hint: string) =>
    row(
      key,
      <OLFormControl
        id={`admin-user-feature-${key}`}
        aria-label={labels[key]}
        type="number"
        inputMode="numeric"
        size="sm"
        style={{ width: '8rem' }}
        isInvalid={!valid}
        value={form[key]}
        onChange={event => setNumber(key, event.target.value)}
      />,
      hint
    )

  const sections: { title: string; rows: ReactNode[] }[] = [
    {
      title: t('collaboration', 'Collaboration'),
      rows: [
        numberRow(
          'collaborators',
          validCollaborators(form.collaborators),
          t(
            'admin_features_collaborators_hint',
            '-1 for unlimited, or a whole number of at least 1'
          )
        ),
        switchRow('trackChanges'),
        switchRow('versioning'),
      ],
    },
    {
      title: t('editor', 'Editor'),
      rows: [
        numberRow(
          'compileTimeout',
          validCompileTimeout(form.compileTimeout),
          t('admin_features_compile_timeout_hint', 'Seconds, from 1 to 600')
        ),
        switchRow('symbolPalette'),
        ...(pythonRunnerEnabled
          ? [
              switchRow(
                'pythonRunner',
                `+ ${t('plans_feat_python_code_tools', 'Python code completion, linting and formatting')}`
              ),
            ]
          : []),
      ],
    },
    {
      title: t('integrations', 'Integrations'),
      rows: [
        ...(gitBridgeEnabled ? [switchRow('gitBridge')] : []),
        ...(mcpEnabled ? [switchRow('mcp')] : []),
        ...(driveEnabled ? [switchRow('googleDrive')] : []),
        ...(githubSyncEnabled ? [switchRow('githubSync')] : []),
        ...(gitlabSyncEnabled ? [switchRow('gitlabSync')] : []),
        ...(giteaSyncEnabled ? [switchRow('giteaSync')] : []),
        ...(dropboxSyncEnabled ? [switchRow('dropboxSync')] : []),
        ...(nextcloudSyncEnabled ? [switchRow('nextcloudSync')] : []),
        ...(pandocConversionsEnabled ? [switchRow('pandocConversions')] : []),
        ...(bulkImportEnabled ? [switchRow('bulkImport')] : []),
      ],
    },
    ...(referencesEnabled
      ? [
          {
            title: t('references', 'References'),
            rows: [
              switchRow('library'),
              switchRow('visualBibEditor'),
              switchRow('citeAutocomplete'),
              switchRow('referencePicker'),
              ...(referenceManagersEnabled
                ? [
                    switchRow('accountLinking'),
                    switchRow('linkedBibFiles'),
                    switchRow('librarySync'),
                    switchRow('liveReferenceSearch'),
                  ]
                : []),
            ],
          },
        ]
      : []),
    ...(aiEnabled
      ? [
          {
            title: t('ai_features', 'AI features'),
            rows: [switchRow('ai')],
          },
        ]
      : []),
  ]

  return (
    <fieldset disabled={isSelf}>
      {isSelf ? (
        <div className="alert alert-info small">
          {t(
            'admin_features_self_disabled',
            'You cannot change the feature settings of your own account.'
          )}
        </div>
      ) : null}

      {sections.map(section => (
        <section key={section.title} className="mb-3">
          <h3 className="h5 mb-2">{section.title}</h3>
          <ul className="list-group list-group-flush border rounded">
            {section.rows}
          </ul>
        </section>
      ))}

      <div className="d-flex justify-content-center">
        <OLButton
          variant="primary"
          onClick={() => submit(body)}
          disabled={!dirty || !validForm || saving || isSelf}
          isLoading={saving}
          loadingLabel={t('saving', 'Saving...')}
        >
          {t('save', 'Save')}
        </OLButton>
      </div>
    </fieldset>
  )
}

function errorMessage(code: string | undefined, t: TFunction) {
  switch (code) {
    case 'invalid_collaborators':
      return t(
        'admin_features_invalid_collaborators',
        'Collaborator limit must be -1 (unlimited) or a whole number of at least 1.'
      )
    case 'invalid_compile_timeout':
      return t(
        'admin_features_invalid_compile_timeout',
        'Compile timeout must be a whole number of seconds from 1 to 600.'
      )
    case 'cannot_change_own_account':
      return t(
        'admin_features_self_disabled',
        'You cannot change the feature settings of your own account.'
      )
    default:
      return t('generic_something_went_wrong', 'Something went wrong, please try again.')
  }
}
