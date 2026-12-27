import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import AdminUserEmailsCard from '../../frontend/js/components/admin-user-emails-card'

const url = '/admin/users/api/users/user-1/emails'

function renderCard({ deleted = false }: { deleted?: boolean } = {}) {
  const props = {
    onUserUpdated: sinon.stub(),
    onError: sinon.stub(),
    onSuccess: sinon.stub(),
  }
  render(
    <AdminUserEmailsCard
      userId="user-1"
      primaryEmail="ada@example.com"
      emails={[
        { email: 'ada@home.example', confirmedAt: '2025-02-01T00:00:00Z' },
        { email: 'ada@example.com' },
      ]}
      deleted={deleted}
      {...props}
    />
  )
  return props
}

describe('<AdminUserEmailsCard />', function () {
  afterEach(function () {
    cleanup()
    fetchMock.removeRoutes().clearHistory()
  })

  it('lists the primary email first, without actions', function () {
    renderCard()
    const [, primary, secondary] = screen.getAllByRole('row')
    within(primary).getByText('ada@example.com')
    within(primary).getByText('Primary')
    within(primary).getByText('Unconfirmed')
    expect(within(primary).queryByRole('button')).to.equal(null)
    within(secondary).getByText('Confirmed')
    within(secondary).getByRole('button', { name: 'Remove' })
  })

  it('asks before it changes the primary email', async function () {
    fetchMock.post(`${url}/set-primary`, { success: true, user: { _id: 'u' } })
    const { onSuccess, onUserUpdated } = renderCard()

    fireEvent.click(screen.getByRole('button', { name: 'Make primary' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).to.contain('Make ada@home.example the primary')
    expect(fetchMock.callHistory.called()).to.equal(false)

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Change primary email' })
    )
    await fetchMock.callHistory.flush(true)
    expect(fetchMock.callHistory.lastCall()?.options?.body).to.equal(
      JSON.stringify({ email: 'ada@home.example' })
    )
    sinon.assert.calledOnce(onSuccess)
    sinon.assert.calledWith(onUserUpdated, { _id: 'u' })
  })

  it('explains that an email is taken and keeps the form open', async function () {
    fetchMock.post(`${url}/add`, {
      status: 409,
      body: { error: 'email_already_registered' },
    })
    const { onError } = renderCard()

    fireEvent.click(screen.getByRole('button', { name: 'Add another email' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: 'bob@example.com' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add new email' }))
    await fetchMock.callHistory.flush(true)
    await screen.findByDisplayValue('bob@example.com')
    sinon.assert.calledWithMatch(onError, /already associated/)
  })

  it('removes a secondary email and reports success', async function () {
    fetchMock.post(`${url}/remove`, { success: true, user: { _id: 'u' } })
    const { onSuccess, onUserUpdated } = renderCard()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await fetchMock.callHistory.flush(true)
    expect(fetchMock.callHistory.lastCall()?.options?.body).to.equal(
      JSON.stringify({ email: 'ada@home.example' })
    )
    sinon.assert.calledOnce(onSuccess)
    sinon.assert.calledWith(onUserUpdated, { _id: 'u' })
  })

  it('shows the translated fallback for an unmapped error code', async function () {
    fetchMock.post(`${url}/remove`, {
      status: 422,
      body: { error: 'cannot_remove_primary_email' },
    })
    const { onError } = renderCard()

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await fetchMock.callHistory.flush(true)
    sinon.assert.calledWith(onError, 'Failed to remove email')
  })

  it('offers remove but not make primary or add for a deleted account', function () {
    renderCard({ deleted: true })
    const [, , secondary] = screen.getAllByRole('row')
    within(secondary).getByRole('button', { name: 'Remove' })
    expect(screen.queryByRole('button', { name: 'Make primary' })).to.equal(
      null
    )
    expect(
      screen.queryByRole('button', { name: 'Add another email' })
    ).to.equal(null)
  })
})
