import { render, screen, fireEvent } from '@testing-library/react'
import { expect } from 'chai'
import sinon from 'sinon'
import IntegrationsPanel from '@/features/integrations-panel/integrations-panel'
import { RailProvider, useRailContext } from '@/features/ide-react/context/rail-context'
import { ProjectContext } from '@/shared/context/project-context'
import { EditorContext } from '@/shared/context/editor-context'

// The modals are rendered by the editor, not by the panel, so a probe reads
// which one a row asked to open.
function ActiveModalProbe() {
  const { activeModal } = useRailContext()
  return <div data-testid="active-modal">{activeModal ?? ''}</div>
}

const gitRow = () =>
  screen.getByRole('button', { name: /Git clone this project\./ })
const googleDriveRow = () =>
  screen.getByRole('button', { name: /Synchronize with Google Drive/ })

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
      <ProjectContext.Provider value={mockProjectContextValue}>
        <EditorContext.Provider value={{ isProjectOwner: true } as any}>
          <RailProvider>
            <IntegrationsPanel />
            <ActiveModalProbe />
          </RailProvider>
        </EditorContext.Provider>
      </ProjectContext.Provider>
    )
  }

  beforeEach(function () {
    window.metaAttributesCache.set('ol-gitBridgeEnabled', true)
    window.metaAttributesCache.set('ol-googleDriveSyncEnabled', true)
  })

  afterEach(function () {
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

  it('renders Google Drive row when googleDriveSyncEnabled is true', function () {
    renderPanel()

    expect(screen.getByText('Integrations')).to.exist
    expect(screen.getByText('Google Drive')).to.exist
    expect(googleDriveRow()).to.exist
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
      screen.queryByRole('button', { name: /Synchronize with Google Drive/ })
    ).to.not.exist
  })

  it('still shows Git when a site admin turned it off', function () {
    window.metaAttributesCache.set('ol-gitBridgeAccess', false)
    window.metaAttributesCache.set('ol-gitBridgeTurnedOffByAdmin', true)
    renderPanel()

    expect(gitRow()).to.exist
  })

  it('opens the Git modal when the Git row is clicked', function () {
    renderPanel()

    expect(screen.getByTestId('active-modal').textContent).to.equal('')
    fireEvent.click(gitRow())
    expect(screen.getByTestId('active-modal').textContent).to.equal('git-bridge')
  })

  it('opens the Google Drive modal when the Google Drive row is clicked', function () {
    renderPanel()

    fireEvent.click(googleDriveRow())
    expect(screen.getByTestId('active-modal').textContent).to.equal(
      'google-drive'
    )
  })
})
