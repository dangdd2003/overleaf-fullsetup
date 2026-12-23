import { expect } from 'chai'
import sinon from 'sinon'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import CreditRequestsTable from '../../../../frontend/js/features/ai-assist/components/admin/credit-requests-table'
import type { CreditRequestRow } from '../../../../frontend/js/features/ai-assist/components/admin/types'

const listUrl = '/admin/ai/api/credit-requests?status=pending'
const requestUrl = (id: string, action: 'approve' | 'decline') =>
  `/admin/ai/api/credit-requests/${id}/${action}`

const createdAt = '2026-01-05T10:00:00Z'
const request: CreditRequestRow = {
  id: 'req-1',
  reason: 'Need more credits for my thesis',
  status: 'pending',
  credits: null,
  createdAt,
  decidedAt: null,
  userId: '000000000000000000000001',
  email: 'ann@example.com',
  name: '',
  usage: { allowance: 50, bonus: 0, used: 12.4, topUpRemaining: 3, remaining: 40 },
}

function renderTable() {
  const onFlash = sinon.spy()
  const onDecided = sinon.spy()
  const onPendingCountChange = sinon.spy()
  const view = render(
    <CreditRequestsTable
      onFlash={onFlash}
      onDecided={onDecided}
      onPendingCountChange={onPendingCountChange}
    />
  )
  return { ...view, onFlash, onDecided, onPendingCountChange }
}

async function openApprove(row: HTMLElement) {
  fireEvent.click(within(row).getByRole('button', { name: 'Approve' }))
  return within(await screen.findByRole('dialog'))
}

describe('Admin credit requests table', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(listUrl, { requests: [request], pendingCount: 1, page: 1, limit: 20, total: 1 })
  })
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('shows the user, reason, date and usage of each request', async function () {
    const { container, onPendingCountChange } = renderTable()
    expect(await screen.findByText('ann@example.com')).to.exist
    expect(screen.getAllByText('Need more credits for my thesis')).to.not.be.empty
    expect(container.querySelector(`time[datetime="${createdAt}"]`)).to.exist
    expect(screen.getAllByText('12 / 50 monthly, 3 wallet').length).to.be.above(0)
    await waitFor(() => expect(onPendingCountChange.calledWith(1)).to.equal(true))
  })

  it('shows a reason containing HTML as plain text, without creating an image', async function () {
    const reason = '<img src=x onerror=alert(1)>'
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(listUrl, {
      requests: [{ ...request, reason }], pendingCount: 1, page: 1, limit: 20, total: 1,
    })
    const { container } = renderTable()
    expect((await screen.findAllByText(reason)).length).to.be.above(0)
    expect(container.querySelector('img')).to.equal(null)
  })

  it('shows the pending count as a badge next to the title', async function () {
    renderTable()
    const badge = await screen.findByText('1')
    expect(badge.closest('table')).to.equal(null)
    expect(badge.parentElement!.parentElement!.textContent).to.contain('Credit requests 1')
  })

  it('approves only a positive whole number of credits and posts them', async function () {
    fetchMock.post(requestUrl('req-1', 'approve'), { request: { ...request, status: 'approved' } })
    const { onFlash } = renderTable()
    const row = (await screen.findByText('ann@example.com')).closest('tr')!
    const dialog = await openApprove(row)
    const submit = dialog.getByRole('button', { name: 'Approve' })
    const input = dialog.getByLabelText('Credits to grant')
    expect(submit.hasAttribute('disabled')).to.equal(true)
    for (const value of ['0', '-2', '1.5']) {
      fireEvent.change(input, { target: { value } })
      expect(submit.hasAttribute('disabled')).to.equal(true)
    }
    fireEvent.change(input, { target: { value: '25' } })
    expect(submit.hasAttribute('disabled')).to.equal(false)
    fireEvent.click(submit)
    await waitFor(() => expect(onFlash.calledWith('success')).to.equal(true))
    const [, options] = fetchMock.callHistory.lastCall(requestUrl('req-1', 'approve'))!.args as [string, { body: string }]
    expect(JSON.parse(options.body)).to.deep.equal({ credits: 25 })
  })

  it('asks before declining, then posts the decline', async function () {
    fetchMock.post(requestUrl('req-1', 'decline'), { request: { ...request, status: 'declined' } })
    const { onFlash } = renderTable()
    const row = (await screen.findByText('ann@example.com')).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: 'Decline' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('Decline the credit request from ann@example.com?')).to.exist
    expect(fetchMock.callHistory.calls(requestUrl('req-1', 'decline'))).to.have.length(0)
    fireEvent.click(dialog.getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(onFlash.calledWith('success')).to.equal(true))
    expect(fetchMock.callHistory.calls(requestUrl('req-1', 'decline'))).to.have.length(1)
  })

  it('closes the dialog and reloads the list when the request was already decided', async function () {
    fetchMock.post(requestUrl('req-1', 'approve'), {
      status: 409,
      body: { code: 'creditRequestClosed', error: 'This request is closed' },
    })
    const { onFlash, onDecided } = renderTable()
    const row = (await screen.findByText('ann@example.com')).closest('tr')!
    const dialog = await openApprove(row)
    fireEvent.change(dialog.getByLabelText('Credits to grant'), { target: { value: '5' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).to.equal(null))
    expect(onFlash.calledWith('error', 'This request was already decided. The list has been refreshed.')).to.equal(true)
    expect(onDecided.called).to.equal(true)
    await waitFor(() => expect(fetchMock.callHistory.calls(listUrl)).to.have.length(2))
  })
})
