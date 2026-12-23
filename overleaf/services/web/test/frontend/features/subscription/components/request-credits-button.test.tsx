import { expect } from 'chai'
import { fireEvent, render, screen, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import RequestCreditsButton from '../../../../../frontend/js/features/subscription/components/shared/request-credits-button'

const REQUESTS = '/ai-assist/credits/requests'
const cycleStart = '2026-01-01T00:00:00Z'

function balance(request: Record<string, unknown> | null = null) {
  return {
    allowance: 100, bonus: 0, used: 100, monthlyRemaining: 0,
    topUpRemaining: 0, remaining: 0, cycleStart, cycleEnd: '2026-02-01T00:00:00Z',
    topUpNextExpiry: null, topUpLotsCount: 0, request,
  }
}

const pendingRequest = {
  id: 'req-1', reason: 'Need more', status: 'pending', credits: null,
  createdAt: '2026-01-05T10:00:00Z', decidedAt: null,
}

async function openModal() {
  fireEvent.click(screen.getByRole('button', { name: 'Request more credits' }))
  const dialog = within(await screen.findByRole('dialog'))
  const send = await dialog.findByRole('button', { name: 'Send request' })
  return { dialog, send, input: dialog.getByLabelText('Why do you need more credits?') as HTMLTextAreaElement }
}

describe('<RequestCreditsButton />', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/ai-assist/credits', balance())
  })
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('opens the request modal', async function () {
    render(<RequestCreditsButton />)
    await openModal()
    expect(screen.getByRole('dialog', { name: 'Request more credits' })).to.exist
  })

  it('keeps Send disabled for an empty or blank reason', async function () {
    render(<RequestCreditsButton />)
    const { send, input } = await openModal()
    expect(send.hasAttribute('disabled')).to.equal(true)
    fireEvent.change(input, { target: { value: '   ' } })
    expect(send.hasAttribute('disabled')).to.equal(true)
    fireEvent.change(input, { target: { value: 'Need more' } })
    expect(send.hasAttribute('disabled')).to.equal(false)
  })

  it('limits the reason to 500 characters', async function () {
    render(<RequestCreditsButton />)
    const { input } = await openModal()
    expect(input.getAttribute('maxlength')).to.equal('500')
  })

  it('posts the trimmed reason, then shows the pending state without the form', async function () {
    fetchMock.removeRoutes()
    fetchMock.get('/ai-assist/credits', balance())
    fetchMock.post(REQUESTS, { request: pendingRequest })
    render(<RequestCreditsButton />)
    const { dialog, send, input } = await openModal()
    fireEvent.change(input, { target: { value: '  Need more  ' } })
    fireEvent.click(send)

    expect(await dialog.findByText('Your request for more credits is waiting for an admin.')).to.exist
    const call = fetchMock.callHistory.lastCall(REQUESTS)!
    expect(JSON.parse(String((call.options as { body: string }).body))).to.deep.equal({ reason: 'Need more' })
    expect(dialog.queryByLabelText('Why do you need more credits?')).to.equal(null)
    expect(dialog.queryByRole('button', { name: 'Send request' })).to.equal(null)
    expect(dialog.getByRole('button', { name: 'Close' })).to.exist
  })

  it('shows the message when a request is already pending', async function () {
    fetchMock.post(REQUESTS, { status: 409, body: { code: 'creditRequestPending' } })
    render(<RequestCreditsButton />)
    const { dialog, send, input } = await openModal()
    fireEvent.change(input, { target: { value: 'Need more' } })
    fireEvent.click(send)
    expect(await dialog.findByText('Your request for more credits is waiting for an admin.')).to.exist
  })

  it('shows the message when the requests are rate limited', async function () {
    fetchMock.post(REQUESTS, { status: 429, body: { error: 'Too many requests' } })
    render(<RequestCreditsButton />)
    const { dialog, send, input } = await openModal()
    fireEvent.change(input, { target: { value: 'Need more' } })
    fireEvent.click(send)
    expect(await dialog.findByText('Too many attempts. Please wait for a while and try again.')).to.exist
  })

  it('shows an approved answer to the last request', async function () {
    fetchMock.removeRoutes()
    fetchMock.get('/ai-assist/credits', balance({
      ...pendingRequest, status: 'approved', credits: 200, decidedAt: '2026-01-06T00:00:00Z',
    }))
    render(<RequestCreditsButton />)
    const { dialog, send } = await openModal()
    expect(dialog.getByText(/^Your last request was approved: 200 credits added on /)).to.exist
    expect(send).to.exist
  })

  it('shows a declined answer to the last request', async function () {
    fetchMock.removeRoutes()
    fetchMock.get('/ai-assist/credits', balance({
      ...pendingRequest, status: 'declined', decidedAt: '2026-01-06T00:00:00Z',
    }))
    render(<RequestCreditsButton />)
    const { dialog } = await openModal()
    expect(dialog.getByText(/^Your last request was declined on /)).to.exist
  })
})
