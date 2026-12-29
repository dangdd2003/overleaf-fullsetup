import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import AdminUserFeaturesTab from '../../frontend/js/components/account/admin-user-features-tab'

const endpoint = '/admin/users/api/users/u1/features'

const makeUser = (overrides: Record<string, unknown> = {}) => ({
  _id: 'u1',
  features: {
    collaborators: 5,
    compileTimeout: 60,
    trackChanges: true,
    versioning: true,
    symbolPalette: false,
    gitBridge: true,
    googleDrive: true,
    ai: false,
  },
  adminFeatures: { ai: false },
  ...overrides,
})

function renderTab(
  props: Partial<React.ComponentProps<typeof AdminUserFeaturesTab>> = {}
) {
  const callbacks = {
    onUserUpdated: sinon.spy(),
    onError: sinon.spy(),
    onSuccess: sinon.spy(),
  }
  const utils = render(
    <AdminUserFeaturesTab
      user={makeUser()}
      driveEnabled
      aiEnabled
      {...callbacks}
      {...props}
    />
  )
  return { ...utils, ...callbacks }
}

const input = (id: string) =>
  document.getElementById(`admin-user-feature-${id}`) as HTMLInputElement

const saveButton = () => screen.getByRole('button', { name: 'Save' })

describe('admin user features tab', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  it('shows the Google Drive and AI switches only when they are enabled', function () {
    const { rerender } = renderTab({ driveEnabled: false, aiEnabled: false })
    expect(input('googleDrive')).to.not.exist
    expect(input('ai')).to.not.exist

    rerender(
      <AdminUserFeaturesTab
        user={makeUser()}
          driveEnabled
        aiEnabled
        onUserUpdated={sinon.spy()}
        onError={sinon.spy()}
        onSuccess={sinon.spy()}
      />
    )
    expect(input('googleDrive')).to.exist
    expect(input('ai')).to.exist
  })

  it('switches automatic version labels, and hides the switch without AI', async function () {
    const user = makeUser({
      features: { ...makeUser().features, autoVersionLabels: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return {
        features: { ...user.features, autoVersionLabels: false },
        adminFeatures: { autoVersionLabels: false },
      }
    })
    const { unmount } = renderTab({ user, aiEnabled: false })
    expect(input('autoVersionLabels')).to.not.exist
    unmount()

    const { onSuccess } = renderTab({ user })
    expect(input('autoVersionLabels').checked).to.be.true
    fireEvent.click(input('autoVersionLabels'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSuccess.calledOnce).to.be.true)
    expect(body).to.deep.equal({ autoVersionLabels: false })
    expect(input('autoVersionLabels').checked).to.be.false
  })

  it('only shows the GitHub sync override when enabled and uses effective access', async function () {
    const user = makeUser({
      features: { ...makeUser().features, githubSync: false },
      adminFeatures: { githubSync: false },
    })
    const { rerender } = renderTab({ user })
    expect(input('githubSync')).to.not.exist
    rerender(
      <AdminUserFeaturesTab
        user={user}
          driveEnabled={false}
        aiEnabled={false}
        githubSyncEnabled
        onUserUpdated={sinon.spy()}
        onError={sinon.spy()}
        onSuccess={sinon.spy()}
      />
    )
    expect(input('githubSync').checked).to.be.false
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: { ...user.features, githubSync: true }, adminFeatures: {} }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
    await waitFor(() => expect(body).to.deep.equal({ githubSync: null }))
    await waitFor(() => expect(input('githubSync').checked).to.be.true)
  })

  it('shows enabled sync providers with their effective access', function () {
    const user = makeUser({ features: { ...makeUser().features, gitlabSync: false, giteaSync: true, dropboxSync: false, nextcloudSync: true } })
    const { rerender } = renderTab({ user })
    for (const key of ['gitlabSync', 'giteaSync', 'dropboxSync', 'nextcloudSync']) expect(input(key)).to.not.exist
    rerender(<AdminUserFeaturesTab user={user} driveEnabled={false} aiEnabled={false}
      gitlabSyncEnabled giteaSyncEnabled dropboxSyncEnabled nextcloudSyncEnabled
      onUserUpdated={sinon.spy()} onError={sinon.spy()} onSuccess={sinon.spy()} />)
    expect(input('gitlabSync').checked).to.be.false
    expect(input('giteaSync').checked).to.be.true
    expect(input('dropboxSync').checked).to.be.false
    expect(input('nextcloudSync').checked).to.be.true
  })

  it('switches document conversion and bulk import when they are enabled', async function () {
    const user = makeUser({
      features: {
        ...makeUser().features,
        pandocConversions: true,
        bulkImport: false,
      },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('pandocConversions')).to.not.exist
    expect(input('bulkImport')).to.not.exist
    unmount()

    renderTab({ user, pandocConversionsEnabled: true, bulkImportEnabled: true })
    expect(input('pandocConversions').checked).to.be.true
    expect(input('bulkImport').checked).to.be.false
    fireEvent.click(input('pandocConversions'))
    fireEvent.click(input('bulkImport'))
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(body).to.deep.equal({ pandocConversions: false, bulkImport: true })
    )
  })

  it('sets template publishing and storage when the gallery is on', async function () {
    const user = makeUser({
      features: {
        ...makeUser().features,
        templatePublishing: true,
        templateStorage: 10,
      },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('templatePublishing')).to.not.exist
    expect(input('templateStorage')).to.not.exist
    unmount()

    renderTab({ user, templateGalleryEnabled: true })
    expect(input('templatePublishing').checked).to.be.true
    expect(input('templateStorage').value).to.equal('10')
    fireEvent.click(input('templatePublishing'))
    for (const value of ['0', '10241', '']) {
      fireEvent.change(input('templateStorage'), { target: { value } })
      expect((saveButton() as HTMLButtonElement).disabled).to.be.true
    }
    fireEvent.change(input('templateStorage'), { target: { value: '25' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(body).to.deep.equal({
        templatePublishing: false,
        templateStorage: 25,
      })
    )
  })

  it('switches the Python runner when it is enabled', async function () {
    const user = makeUser({
      features: { ...makeUser().features, pythonRunner: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('pythonRunner')).to.not.exist
    unmount()

    renderTab({ user, pythonRunnerEnabled: true })
    expect(input('pythonRunner').checked).to.be.true
    fireEvent.click(input('pythonRunner'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ pythonRunner: false }))
  })

  it('always shows the cross-references switch, on by default', async function () {
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: makeUser().features, adminFeatures: {} }
    })
    renderTab()
    expect(input('crossReferences').checked).to.be.true
    fireEvent.click(input('crossReferences'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ crossReferences: false }))
  })

  it('switches current page compile when it is enabled', async function () {
    const user = makeUser({
      features: { ...makeUser().features, currentPageCompile: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('currentPageCompile')).to.not.exist
    unmount()

    renderTab({ user, currentPageCompileEnabled: true })
    expect(input('currentPageCompile').checked).to.be.true
    fireEvent.click(input('currentPageCompile'))
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(body).to.deep.equal({ currentPageCompile: false })
    )
  })

  it('switches PhiTeX when it is enabled', async function () {
    const user = makeUser({
      features: { ...makeUser().features, phitex: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('phitex')).to.not.exist
    unmount()

    renderTab({ user, phitexEnabled: true })
    expect(input('phitex').checked).to.be.true
    fireEvent.click(input('phitex'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ phitex: false }))
  })

  it('switches Typst when it is enabled', async function () {
    const user = makeUser({
      features: { ...makeUser().features, typst: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('typst')).to.not.exist
    unmount()

    renderTab({ user, typstEnabled: true })
    expect(input('typst').checked).to.be.true
    fireEvent.click(input('typst'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ typst: false }))
  })

  it('switches offline editing when it is enabled, and shows an unset one as off', async function () {
    const user = makeUser({
      features: { ...makeUser().features, offlineMode: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('offlineMode')).to.not.exist
    unmount()
    const { unmount: unmountUnset } = renderTab({ offlineEditingEnabled: true })
    expect(input('offlineMode').checked).to.be.false
    unmountUnset()

    renderTab({ user, offlineEditingEnabled: true })
    expect(input('offlineMode').checked).to.be.true
    fireEvent.click(input('offlineMode'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ offlineMode: false }))
  })

  it('switches the References features when they are enabled', async function () {
    const user = makeUser({
      features: { ...makeUser().features, library: true, librarySync: false },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    const { unmount } = renderTab({ user })
    expect(input('library')).to.not.exist
    unmount()

    const { unmount: unmountWithoutManagers } = renderTab({
      user,
      referencesEnabled: true,
    })
    expect(input('library').checked).to.be.true
    expect(input('librarySync')).to.not.exist
    unmountWithoutManagers()

    renderTab({ user, referencesEnabled: true, referenceManagersEnabled: true })
    expect(input('librarySync').checked).to.be.false
    fireEvent.click(input('library'))
    fireEvent.click(input('librarySync'))
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(body).to.deep.equal({ library: false, librarySync: true })
    )
  })

  it('shows the Git and MCP switches only when they are on site-wide', function () {
    renderTab()
    expect(input('gitBridge')).to.be.null
    expect(input('mcp')).to.be.null
    cleanup()
    renderTab({ gitBridgeEnabled: true, mcpEnabled: true })
    expect(input('gitBridge')).to.exist
    expect(input('mcp')).to.exist
  })

  it('shows the admin override and the default for each key', function () {
    renderTab({ gitBridgeEnabled: true })
    // ai is overridden by the admin, the other nine rows use the default
    expect(screen.getAllByText('Admin override')).to.have.length(1)
    expect(screen.getAllByText('Default')).to.have.length(9)
    expect(input('ai').checked).to.be.false
    expect(input('trackChanges').checked).to.be.true
  })

  it('sends only the changed keys when saving', async function () {
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return {
        success: true,
        features: { ...makeUser().features, trackChanges: false, collaborators: 10 },
        adminFeatures: { ai: false },
      }
    })
    const { onUserUpdated, onSuccess } = renderTab()

    fireEvent.click(input('trackChanges'))
    fireEvent.change(input('collaborators'), { target: { value: '10' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onSuccess.calledOnce).to.be.true)
    expect(body).to.deep.equal({ trackChanges: false, collaborators: 10 })
    expect(onSuccess.firstCall.args[0]).to.equal('Features updated.')
    const updated = onUserUpdated.firstCall.args[0]
    expect(updated.features.collaborators).to.equal(10)
    expect(updated.features.trackChanges).to.be.false
  })

  it('sends a key as null when it is set back to the default', async function () {
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return {
        success: true,
        features: { ...makeUser().features, ai: true },
        adminFeatures: {},
      }
    })
    const { onUserUpdated } = renderTab()

    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))

    await waitFor(() => expect(onUserUpdated.calledOnce).to.be.true)
    expect(body).to.deep.equal({ ai: null })
    expect(input('ai').checked).to.be.true
  })

  it('shows only the tool groups the site offers', function () {
    renderTab({
      user: makeUser({
        features: { ...makeUser().features, editingTools: true, tagTools: false },
      }),
    })
    expect(input('editingTools').checked).to.be.true
    expect(input('tagTools').checked).to.be.false
    expect(input('webTools')).to.be.null
  })

  it('saves a clicked tool group even when it shows the same value', async function () {
    const user = makeUser({
      features: { ...makeUser().features, editingTools: true },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: { editingTools: true } }
    })
    const { onSuccess } = renderTab({ user })
    fireEvent.click(input('editingTools'))
    fireEvent.click(input('editingTools'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSuccess.calledOnce).to.be.true)
    expect(body).to.deep.equal({ editingTools: true })
    expect((saveButton() as HTMLButtonElement).disabled).to.be.true
  })

  it('saves a switch when the site has no compile timeout', async function () {
    const user = makeUser({
      features: { ...makeUser().features, compileTimeout: -1 },
    })
    let body: unknown
    fetchMock.post(endpoint, ({ options }) => {
      body = JSON.parse(options.body as string)
      return { features: user.features, adminFeatures: {} }
    })
    renderTab({ user })
    fireEvent.click(input('trackChanges'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(body).to.deep.equal({ trackChanges: false }))
  })

  it('shows what a saved switch changed in other rows, and keeps unsaved edits', async function () {
    const user = makeUser({
      features: { ...makeUser().features, mcp: false, tagTools: false },
    })
    let answer: (value: unknown) => void = () => {}
    fetchMock.post(endpoint, () => new Promise<any>(resolve => (answer = resolve)))
    const { onUserUpdated } = renderTab({ user, mcpEnabled: true })
    fireEvent.click(input('mcp'))
    fireEvent.click(saveButton())
    fireEvent.click(input('trackChanges'))
    answer({
      features: { ...user.features, mcp: true, tagTools: true },
      adminFeatures: { mcp: true },
    })
    await waitFor(() => expect(onUserUpdated.calledOnce).to.be.true)
    await waitFor(() => expect(input('tagTools').checked).to.be.true)
    expect(input('trackChanges').checked).to.be.false
  })

  it('blocks saving an invalid collaborator limit or compile timeout', function () {
    fetchMock.post(endpoint, { success: true, features: {}, adminFeatures: {} })
    renderTab()

    fireEvent.change(input('collaborators'), { target: { value: '0' } })
    expect((saveButton() as HTMLButtonElement).disabled).to.be.true

    fireEvent.change(input('collaborators'), { target: { value: '-1' } })
    fireEvent.change(input('compileTimeout'), { target: { value: '700' } })
    expect((saveButton() as HTMLButtonElement).disabled).to.be.true

    fireEvent.change(input('compileTimeout'), { target: { value: '600' } })
    expect((saveButton() as HTMLButtonElement).disabled).to.be.false
    expect(fetchMock.callHistory.called(endpoint)).to.be.false
  })

  it('maps backend errors to a message', async function () {
    fetchMock.post(endpoint, {
      status: 400,
      body: { error: 'invalid_collaborators' },
    })
    const { onError, onSuccess } = renderTab()

    fireEvent.change(input('collaborators'), { target: { value: '3' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(onError.calledOnce).to.be.true)
    expect(onError.firstCall.args[0]).to.equal(
      'Collaborator limit must be -1 (unlimited) or a whole number of at least 1.'
    )
    expect(onSuccess.called).to.be.false
  })
})
