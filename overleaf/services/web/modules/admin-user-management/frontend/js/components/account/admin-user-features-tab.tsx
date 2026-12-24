import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLBadge from '@/shared/components/ol/ol-badge'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormSwitch from '@/shared/components/ol/ol-form-switch'
import { postJSON } from '@/infrastructure/fetch-json'

// Groups of AI assistant and MCP tools, in display order
const TOOL_GROUPS = [
  'readingTools',
  'editingTools',
  'compileTools',
  'pdfTools',
  'settingsTools',
  'collaboratorTools',
  'webTools',
  'connectorTools',
  'projectTools',
  'tagTools',
] as const
type ToolGroupKey = (typeof TOOL_GROUPS)[number]
type SwitchKey =
  | 'trackChanges'
  | 'versioning'
  | 'symbolPalette'
  | 'offlineMode'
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
  | 'fastCompile'
  | 'library'
  | 'visualBibEditor'
  | 'citeAutocomplete'
  | 'referencePicker'
  | 'accountLinking'
  | 'linkedBibFiles'
  | 'librarySync'
  | 'liveReferenceSearch'
  | 'ai'
  | 'autoVersionLabels'
  | 'mcp'
  | ToolGroupKey
type NumberKey = 'collaborators' | 'compileTimeout'
type Form = Record<SwitchKey, boolean> & Record<NumberKey, string>

export function featureLabels(
  t: ReturnType<typeof useTranslation>['t']
): Record<SwitchKey | NumberKey, string> {
  return {
    trackChanges: t('track_changes', 'Track changes'),
    versioning: t('full_project_history', 'Full project history'),
    symbolPalette: t('symbol_palette', 'Symbol palette'),
    offlineMode: t('offline_editing', 'Offline editing'),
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
    fastCompile: t('fast_compile', 'Fast compile'),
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
    autoVersionLabels: t(
      'automatic_version_labels',
      'Automatic version labels'
    ),
    mcp: t('personal_access_token_scope_mcp', 'AI assistant (MCP)'),
    readingTools: t('ai_reading_tools', 'AI reading tools'),
    editingTools: t('ai_editing_tools', 'AI file editing tools'),
    compileTools: t('ai_compile_tools', 'AI compile tools'),
    pdfTools: t('ai_pdf_tools', 'AI PDF tools'),
    settingsTools: t('ai_settings_tools', 'AI settings tools'),
    collaboratorTools: t('ai_collaborator_tools', 'AI collaborator tools'),
    webTools: t('ai_web_tools', 'AI web tools'),
    connectorTools: t('ai_connector_tools', 'AI connector tools'),
    projectTools: t('mcp_project_tools', 'MCP project tools'),
    tagTools: t('mcp_tag_tools', 'MCP tag tools'),
    collaborators: t('collaborators_per_project', 'Collaborators per project'),
    compileTimeout: t('compile_timeout', 'Compile timeout'),
  }
}

function toolGroupHints(
  t: ReturnType<typeof useTranslation>['t']
): Record<ToolGroupKey, string> {
  return {
    readingTools: t(
      'ai_reading_tools_hint',
      'Listing, reading and searching files, in the AI assistant and over MCP; listing projects and downloading, over MCP. Edits and suggested changes over MCP that read the file first need it too.'
    ),
    editingTools: t(
      'ai_editing_tools_hint',
      'Editing and creating files, in the AI assistant and over MCP; fixing compile errors with AI; moving, deleting and uploading files, over MCP'
    ),
    compileTools: t(
      'ai_compile_tools_hint',
      'Compiling and reading the log, in the AI assistant and over MCP; counting words, over MCP'
    ),
    pdfTools: t(
      'ai_pdf_tools_hint',
      'Viewing, searching and comparing the compiled PDF, in the AI assistant and over MCP; downloading it, over MCP. The AI assistant needs the compile tools for this.'
    ),
    settingsTools: t(
      'ai_settings_tools_hint',
      'Project, editor and appearance settings, in the AI assistant; changing project settings and the project name, over MCP'
    ),
    collaboratorTools: t(
      'ai_collaborator_tools_hint',
      'Comments, tracked changes and history, in the AI assistant and over MCP'
    ),
    webTools: t(
      'ai_web_tools_hint',
      'Web search and opening web pages, in the AI assistant'
    ),
    connectorTools: t(
      'ai_connector_tools_hint',
      'Adding connectors and using their tools, in the AI assistant'
    ),
    projectTools: t(
      'mcp_project_tools_hint',
      'Creating, copying, archiving, trashing, restoring and deleting projects, over MCP'
    ),
    tagTools: t(
      'mcp_tag_tools_hint',
      'Listing, creating, changing and deleting project tags, over MCP'
    ),
  }
}

const SWITCHES: SwitchKey[] = [
  'trackChanges',
  'versioning',
  'symbolPalette',
  'offlineMode',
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
  'fastCompile',
  'library',
  'visualBibEditor',
  'citeAutocomplete',
  'referencePicker',
  'accountLinking',
  'linkedBibFiles',
  'librarySync',
  'liveReferenceSearch',
  'ai',
  'autoVersionLabels',
  'mcp',
  ...TOOL_GROUPS,
]

// a switch left unset counts as on, but the editor needs
// offline editing to be set
const isOn = (features: Record<string, any>, key: string) =>
  key === 'offlineMode' ? features[key] === true : features[key] !== false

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
    offlineMode: isOn(f, 'offlineMode'),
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
    fastCompile: isOn(f, 'fastCompile'),
    library: isOn(f, 'library'),
    visualBibEditor: isOn(f, 'visualBibEditor'),
    citeAutocomplete: isOn(f, 'citeAutocomplete'),
    referencePicker: isOn(f, 'referencePicker'),
    accountLinking: isOn(f, 'accountLinking'),
    linkedBibFiles: isOn(f, 'linkedBibFiles'),
    librarySync: isOn(f, 'librarySync'),
    liveReferenceSearch: isOn(f, 'liveReferenceSearch'),
    ai: isOn(f, 'ai'),
    autoVersionLabels: isOn(f, 'autoVersionLabels'),
    mcp: isOn(f, 'mcp'),
    readingTools: isOn(f, 'readingTools'),
    editingTools: isOn(f, 'editingTools'),
    compileTools: isOn(f, 'compileTools'),
    pdfTools: isOn(f, 'pdfTools'),
    settingsTools: isOn(f, 'settingsTools'),
    collaboratorTools: isOn(f, 'collaboratorTools'),
    webTools: isOn(f, 'webTools'),
    connectorTools: isOn(f, 'connectorTools'),
    projectTools: isOn(f, 'projectTools'),
    tagTools: isOn(f, 'tagTools'),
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
  fastCompileEnabled = false,
  offlineEditingEnabled = false,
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
  fastCompileEnabled?: boolean
  offlineEditingEnabled?: boolean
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
  // The server reports a tool group only where the AI chat or MCP can offer it
  const toolGroups = TOOL_GROUPS.filter(key => features[key] !== undefined)
  const hints = toolGroupHints(t)
  const [form, setForm] = useState<Form>(() => formFrom(user))
  const [saving, setSaving] = useState(false)

  // The site's own timeout can be out of range; only a value the admin types is checked
  const timeoutValid =
    form.compileTimeout === String(features.compileTimeout ?? '') ||
    validCompileTimeout(form.compileTimeout)
  const validForm = validCollaborators(form.collaborators) && timeoutValid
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
      // Unsaved edits stay. Every other key shows the server's value: one
      // switch can change what another one shows
      const shown = formFrom(user)
      const fromServer = formFrom(updated)
      setForm(prev => {
        const next: Record<string, unknown> = { ...prev }
        for (const key of Object.keys(prev) as (keyof Form)[]) {
          if (Object.hasOwn(body, key) || prev[key] === shown[key]) {
            next[key] = fromServer[key]
          }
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

  const labels = featureLabels(t)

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
              {t('admin_stats_default', 'Default')}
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
          timeoutValid,
          t('admin_features_compile_timeout_hint', 'Seconds, from 1 to 600')
        ),
        ...(fastCompileEnabled ? [switchRow('fastCompile')] : []),
        switchRow('symbolPalette'),
        ...(offlineEditingEnabled
          ? [
              switchRow(
                'offlineMode',
                t(
                  'offline_editing_hint',
                  'Longer editing without a connection. When it is off, the editor pauses after 2 minutes offline.'
                )
              ),
            ]
          : []),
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
    ...(aiEnabled || toolGroups.length > 0
      ? [
          {
            title: t('ai_features', 'AI features'),
            rows: [
              ...(aiEnabled
                ? [switchRow('ai'), switchRow('autoVersionLabels')]
                : []),
              ...toolGroups.map(key => switchRow(key, hints[key])),
            ],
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
