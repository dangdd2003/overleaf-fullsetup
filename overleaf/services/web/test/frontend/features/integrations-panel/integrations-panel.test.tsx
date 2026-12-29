import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import IntegrationsPanel from '@/features/integrations-panel/integrations-panel'
import { RailProvider, useRailContext } from '@/features/ide-react/context/rail-context'
import { ProjectContext } from '@/shared/context/project-context'
import { EditorContext } from '@/shared/context/editor-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'

// The modals are rendered by the editor, not by the panel, so a probe reads
// which one a row asked to open.
function ActiveModalProbe() {
  const { activeModal } = useRailContext()
  return <div data-testid="active-modal">{activeModal ?? ''}</div>
}

const gitRow = () =>
  screen.getByRole('button', { name: /Git clone this project\./ })
// The shared sync card renders once its status request has answered
const googleDriveRow = () =>
  screen.findByRole('button', { name: /Sync this project with a Google Drive folder\./ })

describe('<IntegrationsPanel />', function () {
  const projectId = '60f1b4a9e1b2c3d4e5f6g7h8'
  const mockProjectContextValue: any = {
    projectId,
    project: {
      _id: projectId,
      name: 'Sample Project',
      features: {},
    },
    joinProject: sinon.stub(),
    updateProject: sinon.stub(),
    joinedOnce: true,
    projectSnapshot: {} as any,
    tags: [],
    features: {},
    name: 'Sample Project',
  }

  function renderPanel() {
    return render(
      <SplitTestProvider>
        <ProjectContext.Provider value={mockProjectContextValue}>
          <EditorContext.Provider value={{ isProjectOwner: true } as any}>
            <RailProvider>
              <IntegrationsPanel />
              <ActiveModalProbe />
            </RailProvider>
          </EditorContext.Provider>
        </ProjectContext.Provider>
      </SplitTestProvider>
    )
  }

  function mockDriveStatus() {
    fetchMock
      .removeRoutes()
      .get(`/project/${projectId}/google-drive/status`, { linked: false })
  }

  beforeEach(function () {
    window.metaAttributesCache.set('ol-project_id', projectId)
    mockDriveStatus()
    window.metaAttributesCache.set('ol-gitBridgeEnabled', true)
    window.metaAttributesCache.set('ol-googleDriveSyncEnabled', true)
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-project_id')
    window.metaAttributesCache.delete('ol-gitBridgeEnabled')
    window.metaAttributesCache.delete('ol-googleDriveSyncEnabled')
    window.metaAttributesCache.delete('ol-gitBridgeAccess')
    window.metaAttributesCache.delete('ol-gitBridgeTurnedOffByAdmin')
    sinon.restore()
  })

  it('renders Integrations header and Git row when gitBridgeEnabled is true', function () {
    renderPanel()

    expect(screen.getByText('Integrations')).to.exist
    expect(screen.getByText('Git')).to.exist
    expect(gitRow()).to.exist
  })

  it('lists the integrations in order', async function () {
    const flags = ['github', 'gitlab', 'gitea', 'dropbox', 'nextcloud'].map(
      name => `ol-${name}SyncEnabled` as const
    )
    flags.forEach(flag => window.metaAttributesCache.set(flag as any, true))
    const settings = window.metaAttributesCache.get('ol-ExposedSettings')
    window.metaAttributesCache.set('ol-ExposedSettings', {
      ...settings,
      references: {
        accountLinking: true,
        providers: { zotero: true, mendeley: true },
        linked: {},
      },
    } as any)
    fetchMock.get('*', { linked: false })
    const { container } = renderPanel()
    await googleDriveRow()
    await waitFor(() =>
      expect(
        [...container.querySelectorAll('.integrations-panel-card-title')].map(
          title => title.textContent
        )
      ).to.deep.equal([
        'GitHub',
        'Git',
        'GitLab',
        'Gitea',
        'Dropbox',
        'Nextcloud',
        'Google Drive',
        'Zotero',
        'Mendeley',
      ])
    )
    flags.forEach(flag => window.metaAttributesCache.delete(flag as any))
    window.metaAttributesCache.set('ol-ExposedSettings', settings)
  })

  it('renders Google Drive row when googleDriveSyncEnabled is true', async function () {
    renderPanel()

    expect(screen.getByText('Integrations')).to.exist
    expect(await googleDriveRow()).to.exist
    expect(screen.getByText('Google Drive')).to.exist
  })

  it('does not render Git row when gitBridgeEnabled is false', function () {
    window.metaAttributesCache.set('ol-gitBridgeEnabled', false)
    renderPanel()

    expect(screen.queryByText('Git')).to.not.exist
    expect(
      screen.queryByRole('button', { name: /Git clone this project\./ })
    ).to.not.exist
  })

  it('does not render Google Drive row when googleDriveSyncEnabled is false', function () {
    window.metaAttributesCache.set('ol-googleDriveSyncEnabled', false)
    renderPanel()

    expect(screen.queryByText('Google Drive')).to.not.exist
    expect(
      screen.queryByRole('button', { name: /Sync this project with a Google Drive folder\./ })
    ).to.not.exist
  })

  it('still shows Git when a site admin turned it off', function () {
    window.metaAttributesCache.set('ol-gitBridgeAccess', false)
    window.metaAttributesCache.set('ol-gitBridgeTurnedOffByAdmin', true)
    renderPanel()

    expect(gitRow()).to.exist
  })

  it('opens the Git modal when the Git row is clicked', async function () {
    renderPanel()

    expect(screen.getByTestId('active-modal').textContent).to.equal('')
    fireEvent.click(gitRow())
    expect(screen.getByTestId('active-modal').textContent).to.equal('git-bridge')
  })

  it('does not open a rail modal for the Google Drive row', async function () {
    renderPanel()

    fireEvent.click(await googleDriveRow())
    expect(screen.getByTestId('active-modal').textContent).to.equal('')
  })
})
