import { act, render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect } from 'chai'
import { ACTION_NOTICE_MS } from '@/shared/hooks/use-auto-dismiss'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import GitBridgeModal from '@/features/ide-react/components/modals/git-bridge-modal'
import { ProjectContext } from '@/shared/context/project-context'
import { RailProvider } from '@/features/ide-react/context/rail-context'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import type { ReactElement } from 'react'

const render = (ui: ReactElement) =>
  rtlRender(ui, { wrapper: SplitTestProvider })

describe('<GitBridgeModal />', function () {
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

  function renderModal(props = { show: true, onHide: sinon.stub() }) {
    return render(
      <ProjectContext.Provider value={mockProjectContextValue}>
        <RailProvider>
          <GitBridgeModal {...props} />
        </RailProvider>
      </ProjectContext.Provider>
    )
  }

  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/user/personal-access-tokens', [])
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache.delete('ol-gitBridgeAccess')
    window.metaAttributesCache.delete('ol-gitBridgeTurnedOffByAdmin')
    sinon.restore()
  })

  it('renders modal dialog with data-testid="git-bridge-modal" and title "Clone with Git"', async function () {
    renderModal()

    const modal = screen.getByTestId('git-bridge-modal')
    expect(modal).to.exist
    expect(screen.getByText('Clone with Git')).to.exist
    expect(
      document.getElementById('git-bridge-modal-title')!.textContent
    ).to.contain('Clone with Git')
  })

  it('displays the git clone command with project ID and a Copy button', async function () {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: sinon.stub().resolves() },
      configurable: true,
    })
    renderModal()

    const cloneCode = screen.getByText(new RegExp(`git clone .*\/git\/${projectId}`))
    expect(cloneCode).to.exist
    expect(cloneCode.textContent).to.include(`/git/${projectId}`)
    expect(cloneCode.textContent).to.match(/^git clone https?:\/\//)
    expect(
      screen.getByRole('button', { name: 'Copy' }).closest('.git-bridge-copy')
    ).to.equal(cloneCode.closest('.git-bridge-copy'))

    delete (navigator as any).clipboard
  })

  it('copies the clone command when the Copy button is clicked', async function () {
    const writeText = sinon.stub().resolves()
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderModal()

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))

    expect(writeText).to.have.been.calledOnce
    expect(writeText.firstCall.args[0]).to.match(
      new RegExp(`^git clone https?://.*/git/${projectId}$`)
    )

    delete (navigator as any).clipboard
  })

  it('says Git is not available when a site admin turned it off', async function () {
    window.metaAttributesCache.set('ol-gitBridgeAccess', false)
    window.metaAttributesCache.set('ol-gitBridgeTurnedOffByAdmin', true)
    renderModal()
    const generate = await screen.findByRole('button', { name: 'Generate token' }) as HTMLButtonElement
    expect(generate.disabled).to.be.true
    expect(screen.getByText('Git integration is not available for this account.')).to.exist
  })

  it('displays credentials instructions', async function () {
    renderModal()

    expect(screen.getByText('Credentials')).to.exist
    expect(
      screen.getByText(
        'Username is git, password is a Git Personal Access Token'
      )
    ).to.exist
    expect(screen.getByText('git')).to.exist
  })

  it('generates a token when "Generate token" button is clicked', async function () {
    const fakeToken = 'olp_abcdef1234567890abcdef1234567890'
    fetchMock.post('/user/personal-access-tokens', {
      token: fakeToken,
      tokenPrefix: 'olp_abcd',
      name: 'Token for project Sample Project',
    })

    renderModal()

    const generateBtn = screen.getByRole('button', { name: 'Generate token' })
    expect(generateBtn).to.exist

    fireEvent.click(generateBtn)

    await waitFor(() => {
      expect(
        screen.getByText(
          /You will only see this authentication token once so please copy it and keep it safe/
        )
      ).to.exist
    })

    const tokenCode = screen.getByText(fakeToken)
    expect(tokenCode).to.exist
    expect(tokenCode.textContent).to.equal(fakeToken)
  })

  it('shows a rate limit message when token creation is refused with 429', async function () {
    fetchMock.post('/user/personal-access-tokens', {
      status: 429,
      body: 'Rate limit reached, please try again later',
    })

    renderModal()

    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Generate token' }))
    })
    expect(screen.getByRole('alert').textContent).to.match(/Too many requests/)
    act(() => {
      clock.tick(ACTION_NOTICE_MS)
    })
    expect(screen.queryByRole('alert')).to.be.null
    expect(screen.queryByText(/Git authentication token/)).to.be.null
  })

  it('shows a generic error when token creation fails unexpectedly', async function () {
    fetchMock.post('/user/personal-access-tokens', { status: 500, body: {} })

    renderModal()

    fireEvent.click(screen.getByRole('button', { name: 'Generate token' }))

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).to.contain(
        'Sorry, something went wrong'
      )
    })
  })

  it('shows link to settings when user already has existing tokens', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/user/personal-access-tokens', [
      {
        _id: 'token-1',
        name: 'Existing Token',
        tokenPrefix: 'olp_1234',
        createdAt: new Date().toISOString(),
      },
    ])

    renderModal()

    await waitFor(() => {
      const settingsLink = screen.getByRole('link', {
        name: /Go to settings/,
      })
      expect(settingsLink).to.exist
      expect(settingsLink.getAttribute('href')).to.equal(
        '/user/settings#project-sync'
      )
    })
  })

  it('calls onHide when close button is clicked', async function () {
    const onHideStub = sinon.stub()
    renderModal({ show: true, onHide: onHideStub })

    const closeBtn = screen.getByRole('button', { name: 'Close dialog' })
    fireEvent.click(closeBtn)

    expect(onHideStub).to.have.been.calledOnce
  })

  it('calls onHide when the footer Close button is clicked', async function () {
    const onHideStub = sinon.stub()
    renderModal({ show: true, onHide: onHideStub })

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(onHideStub).to.have.been.calledOnce
  })

  it('clears generateError when the modal closes or reopens', async function () {
    fetchMock.post('/user/personal-access-tokens', { status: 500, body: {} })

    const { rerender } = renderModal({ show: true, onHide: sinon.stub() })

    fireEvent.click(screen.getByRole('button', { name: 'Generate token' }))

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).to.contain(
        'Sorry, something went wrong'
      )
    })

    rerender(
      <ProjectContext.Provider value={mockProjectContextValue}>
        <RailProvider>
          <GitBridgeModal show={false} onHide={sinon.stub()} />
        </RailProvider>
      </ProjectContext.Provider>
    )

    rerender(
      <ProjectContext.Provider value={mockProjectContextValue}>
        <RailProvider>
          <GitBridgeModal show={true} onHide={sinon.stub()} />
        </RailProvider>
      </ProjectContext.Provider>
    )

    await waitFor(() => {
      expect(screen.queryByRole('alert')).to.be.null
    })
  })
})
