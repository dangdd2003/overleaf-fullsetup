import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import AdminUserAiTab from '../../frontend/js/components/ai/admin-user-ai-tab'

const ai = '/admin/users/api/users/u1/ai'
const balance = {
  allowance: 100,
  customAllowance: null,
  bonus: 0,
  used: 10,
  monthlyRemaining: 90,
  topUpRemaining: 5,
  remaining: 95,
  cycleEnd: '2026-02-01T00:00:00.000Z',
}

describe('admin user AI tab: adjustments and history', function () {
  beforeEach(function () {
    fetchMock.get(ai, { balance })
    fetchMock.get(`${ai}/history?limit=20`, {
      lots: [],
      entries: [
        {
          id: 'e1',
          type: 'admin_deduct',
          bucket: 'topup',
          amount: -3,
          feature: null,
          model: null,
          note: 'correction',
          createdAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    })
  })
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  function adjustBody() {
    const [, opts] = fetchMock.callHistory.lastCall(`${ai}/adjust`)!.args as any
    return JSON.parse(opts.body)
  }

  it('renders balance and credit history', async function () {
    render(<AdminUserAiTab userId="u1" userEmail="a@example.com" isSelf={false} />)
    await screen.findByText('10 / 100')
    expect(screen.getByText('correction')).to.exist
    expect(screen.getByText('Admin deduction')).to.exist
  })

  it('sends the deduct body with the chosen bucket and note', async function () {
    fetchMock.post(`${ai}/adjust`, { balance })
    render(<AdminUserAiTab userId="u1" userEmail="a@example.com" isSelf={false} />)
    await screen.findByText('10 / 100')
    fireEvent.click(screen.getByRole('button', { name: 'Deduct credits' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByRole('spinbutton'), { target: { value: '3' } })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' support ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deduct credits' }))
    await screen.findByText('AI credits updated.')
    expect(adjustBody()).to.deep.equal({ action: 'deduct', amount: 3, bucket: 'topup', note: 'support' })
  })

  it('sends only the reset action', async function () {
    fetchMock.post(`${ai}/adjust`, { balance })
    render(<AdminUserAiTab userId="u1" userEmail="a@example.com" isSelf={false} />)
    await screen.findByText('10 / 100')
    fireEvent.click(screen.getByRole('button', { name: 'Reset credits' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset credits' }))
    await screen.findByText('AI credits updated.')
    expect(adjustBody()).to.deep.equal({ action: 'reset' })
  })

  it('maps a 400 cannot_change_own_account response to the own-account message', async function () {
    fetchMock.post(`${ai}/adjust`, { status: 400, body: { error: 'cannot_change_own_account' } })
    render(<AdminUserAiTab userId="u1" userEmail="a@example.com" isSelf={false} />)
    await screen.findByText('10 / 100')
    fireEvent.click(screen.getByRole('button', { name: 'Reset credits' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset credits' }))
    await waitFor(() =>
      expect(screen.getByText('You cannot change AI credits on your own account.')).to.exist
    )
  })
})
