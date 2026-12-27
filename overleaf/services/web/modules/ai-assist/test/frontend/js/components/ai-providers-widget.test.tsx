import { expect } from 'chai'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import AiProvidersWidget from '../../../../frontend/js/features/ai-assist/components/ai-providers-widget'

function setMeta(enabled: boolean, preference: boolean) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML =
    '<meta name="ol-csrfToken" content="csrf-token-123">' +
    `<meta name="ol-aiAssistEnabled" data-type="boolean"${enabled ? ' content=""' : ''}>` +
    `<meta name="ol-showAiFeatures" data-type="boolean"${preference ? ' content=""' : ''}>`
}

describe('AI account settings', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    setMeta(true, false)
    fetchMock.get('/ai-assist/connectors', { connectors: [] })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('is hidden when the instance feature is disabled', function () {
    setMeta(false, false)
    const { container } = render(<AiProvidersWidget />)
    expect(container.textContent).to.equal('')
  })

  it('renders the official enable/disable AI features toggle', function () {
    render(<AiProvidersWidget />)
    // The heading is in the row, so the button is centred against both
    expect(
      screen
        .getByRole('heading', { name: 'AI features' })
        .closest('.unboxed-setting-description')
    ).to.exist
    expect(
      screen.getByText(
        /this setting controls overleaf ai, including ai assistant and error assist\./i
      )
    ).to.exist
    const learnMoreLink = screen.getByRole('link', {
      name: /learn more about ai/i,
    }) as HTMLAnchorElement
    expect(learnMoreLink.getAttribute('href')).to.equal(
      'https://docs.overleaf.com/integrations-and-add-ons/ai-features'
    )
    const enableBtn = screen.getByRole('button', {
      name: /enable ai features/i,
    })
    expect(enableBtn).to.exist
    expect(enableBtn.className).to.include('btn-secondary')
    expect(enableBtn.className).to.not.include('btn-danger-ghost')
    expect(screen.queryByText(/credits remaining/i)).to.equal(null)
    expect(screen.queryByRole('button', { name: /add provider/i })).to.equal(
      null
    )
    expect(fetchMock.callHistory.calls('/ai-assist/credits')).to.have.length(0)
  })

  for (const preference of [true, false]) {
    it(`shows the connectors with AI features ${preference ? 'on' : 'off'}`, async function () {
      setMeta(true, preference)
      render(<AiProvidersWidget />)
      expect(await screen.findByTestId('connectors-empty')).to.exist
      expect(screen.getByRole('button', { name: /add custom connector/i })).to
        .exist
    })
  }

  it('updates only after the server saves the preference', async function () {
    fetchMock.post('/user/settings', 200)
    render(<AiProvidersWidget />)
    fireEvent.click(screen.getByRole('button', { name: /enable ai features/i }))
    const disableBtn = await screen.findByRole('button', {
      name: /disable ai features/i,
    })
    expect(disableBtn).to.exist
    expect(disableBtn.className).to.include('btn-danger-ghost')
    expect(disableBtn.className).to.not.include('btn-secondary')
    const body = JSON.parse(
      fetchMock.callHistory.lastCall('/user/settings')?.options.body as string
    )
    expect(body).to.deep.equal({ aiFeatures: { enabled: true } })
  })

  it('keeps the previous state and reports a failed save', async function () {
    fetchMock.post('/user/settings', 500)
    render(<AiProvidersWidget />)
    fireEvent.click(screen.getByRole('button', { name: /enable ai features/i }))
    await waitFor(
      () =>
        expect(screen.getByText(/ai features couldn’t be toggled/i)).to.exist
    )
    expect(screen.getByRole('button', { name: /enable ai features/i })).to.exist
  })
})
