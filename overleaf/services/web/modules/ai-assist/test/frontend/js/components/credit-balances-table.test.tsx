import { expect } from 'chai'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import fetchMock from 'fetch-mock'
import CreditBalancesTable from '../../../../frontend/js/features/ai-assist/components/admin/credit-balances-table'
import CreditHistoryModal from '../../../../frontend/js/features/ai-assist/components/admin/credit-history-modal'
import { formatCycleDate } from '../../../../frontend/js/features/ai-assist/components/admin/types'

const endpoint = '/admin/ai/api/credits'
const users = Array.from({ length: 21 }, (_, i) => ({
  userId: String(i + 1).padStart(24, '0'),
  email: `reader${i + 1}@example.com`,
  name: '',
  used: 0,
  allowance: 50,
  customAllowance: null,
  bonus: 0,
  monthlyRemaining: 50,
  topUpRemaining: 0,
  topUpNextExpiry: null,
  topUpLotsCount: 0,
  remaining: 50,
  cycleStart: '2026-12-01T00:00:00Z',
  cycleEnd: '2027-01-01T00:00:00Z',
}))
const rowBox = (i: number) =>
  screen.getByRole('checkbox', {
    name: `Select user ${users[i].email}`,
  }) as HTMLInputElement

describe('Admin credit balance table', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`${endpoint}?page=1&limit=20`, {
      users: users.slice(0, 20),
      page: 1,
      limit: 20,
      total: users.length,
    })
    fetchMock.get(`${endpoint}?page=2&limit=20`, {
      users: users.slice(20),
      page: 2,
      limit: 20,
      total: users.length,
    })
  })
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('translates the ledger and wallet labels in the history dialog', async function () {
    fetchMock.get(`${endpoint}/${users[0].userId}/history`, {
      entries: [{ id: 'entry', type: 'usage_settlement', bucket: 'cycle', amount: -2 }],
      lots: [{ lotId: 'lot', source: 'admin_grant', initial: 5, remaining: 2 }],
    })
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    const row = (await screen.findByText(users[0].email)).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: 'View history' }))
    const modal = within(await screen.findByRole('dialog'))
    expect(await modal.findByText('Usage')).to.exist
    expect(modal.getAllByText('Monthly allowance')).to.have.length(2)
    expect(modal.getAllByText('Admin grant')).to.have.length(2)
  })

  it('wraps a long history title and formats dates in the selected locale', async function () {
    const user = { ...users[0], email: `${'long'.repeat(40)}@example.com` }
    fetchMock.get(`${endpoint}/${user.userId}/history`, { entries: [], lots: [] })
    render(<CreditHistoryModal user={user} onHide={() => {}} />)
    const dialog = await screen.findByRole('dialog')
    const title = within(dialog).getByText(new RegExp(user.email.replace('.', '\\.')))
    expect(title.style.overflowWrap).to.equal('anywhere')
    expect(title.style.minWidth).to.equal('0')
    const date = '2027-01-01T00:00:00Z'
    expect(formatCycleDate(date, 'vi')).to.equal(new Date(date).toLocaleString('vi', {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }))
  })

  it('shows fractional balances as the same whole figures as the user pages', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`${endpoint}?page=1&limit=20`, {
      users: [
        {
          ...users[0],
          allowance: 6000,
          used: 7.177,
          monthlyRemaining: 5992.823,
          remaining: 5992.823,
        },
      ],
      page: 1,
      limit: 20,
      total: 1,
    })
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    const row = (await screen.findByText(users[0].email)).closest('tr')!
    expect(row.textContent).to.include('7 / 6,000')
    expect(row.textContent).to.include('5,993')
    expect(row.textContent).not.to.include('7.177')
  })

  it('shows a plan without a monthly limit as unlimited', async function () {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`${endpoint}?page=1&limit=20`, {
      users: [{ ...users[0], allowance: null, used: 7, monthlyRemaining: null, remaining: null }],
      page: 1,
      limit: 20,
      total: 1,
    })
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    const row = (await screen.findByText(users[0].email)).closest('tr')!
    expect(row.textContent).to.include('7 / Unlimited')
  })

  it('opens the more-actions menu in the clicked user’s action cell', async function () {
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    await screen.findByText(users[0].email)
    for (const i of [0, 19]) {
      const row = screen.getByRole('checkbox', { name: `Select user ${users[i].email}` }).closest('tr')!
      const toggle = within(row).getByRole('button', { name: 'More actions' })
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).to.equal('true')
      const menu = await within(row).findByRole('menu')
      expect(menu.closest('td')).to.equal(toggle.closest('td'))
      expect(within(menu).getByRole('menuitem', { name: 'Deduct credits' })).to.exist
      expect(within(menu).getByRole('menuitem', { name: 'Reset monthly usage' })).to.exist
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).to.equal('false')
    }
  })

  it('confirms grants across pages, and keeps only unconfirmed recipients selected', async function () {
    const messages: string[] = []
    const first = `${endpoint}/${users[0].userId}/adjust`
    const last = `${endpoint}/${users[20].userId}/adjust`
    fetchMock.post(first, { balance: {} })
    fetchMock.post(last, {
      status: 400,
      body: { error: 'Credit adjustment rejected' },
    })
    render(
      <CreditBalancesTable
        refreshKey={0}
        onFlash={(_type, message) => messages.push(message)}
      />
    )
    await screen.findByText(users[0].email)
    fireEvent.click(rowBox(0))
    const header = screen.getByRole('checkbox', {
      name: 'Select all users on this page',
    }) as HTMLInputElement
    expect(header.indeterminate).to.equal(true)
    fireEvent.click(screen.getByRole('button', { name: 'Go to last page' }))
    await screen.findByText(users[20].email)
    fireEvent.click(header)
    expect(rowBox(20).checked).to.equal(true)
    fireEvent.click(screen.getByRole('button', { name: 'Grant credits' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getByText('each of the 2 selected users')).to.exist
    fireEvent.change(dialog.getByLabelText('Credits to grant per user'), {
      target: { value: '25' },
    })
    expect(fetchMock.callHistory.calls(first)).to.have.length(0)
    fireEvent.click(dialog.getByRole('button', { name: 'Grant credits' }))
    await waitFor(() =>
      expect(messages[0]).to.contain('1 of 2 credit adjustments confirmed')
    )
    expect(messages[0]).to.contain(users[20].email)
    expect(fetchMock.callHistory.calls(first)).to.have.length(1)
    expect(fetchMock.callHistory.calls(last)).to.have.length(1)
    await waitFor(() => expect(rowBox(20).disabled).to.equal(false))
    expect(rowBox(20).checked).to.equal(true)
    fireEvent.click(screen.getByRole('button', { name: 'Go to first page' }))
    await screen.findByText(users[0].email)
    expect(rowBox(0).checked).to.equal(false)
  })

  it('shows each user’s own next reset instead of a site-wide reset', async function () {
    const second = { ...users[1], cycleEnd: '2027-01-19T11:00:00.000Z' }
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`${endpoint}?page=1&limit=20`, {
      users: [users[0], second],
      page: 1,
      limit: 20,
      total: 2,
    })
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    for (const user of [users[0], second]) {
      const row = (await screen.findByText(user.email)).closest('tr')
      expect(row?.querySelector('time')?.dateTime).to.equal(user.cycleEnd)
    }
    expect(screen.queryByText(/^Cycle resets/)).to.equal(null)
  })

  it('keeps the users in place during refresh', async function () {
    const page = { users: users.slice(0, 20), page: 1, limit: 20, total: users.length }
    let refreshing = false
    let finishUsers!: () => void
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get(`${endpoint}?page=1&limit=20`, () =>
      refreshing
        ? new Promise<typeof page>(resolve => {
            finishUsers = () => resolve(page)
          })
        : page
    )
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    const user = await screen.findByText(users[0].email)
    refreshing = true
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(finishUsers).to.be.a('function'))
    try {
      expect(screen.getByText(users[0].email)).to.equal(user)
    } finally {
      await act(async () => {
        finishUsers()
      })
    }
  })

  it('clears selection and resets pagination when filtering', async function () {
    fetchMock.get(`${endpoint}?page=1&limit=20&q=missing`, {
      users: [],
      page: 1,
      limit: 20,
      total: 0,
    })
    render(<CreditBalancesTable refreshKey={0} onFlash={() => {}} />)
    await screen.findByText(users[0].email)
    fireEvent.click(screen.getByRole('button', { name: 'Go to last page' }))
    await screen.findByText(users[20].email)
    fireEvent.click(rowBox(20))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search by email or user ID…' }), {
      target: { value: 'missing' },
    })
    expect(screen.queryByText('Deselect all')).to.equal(null)
    expect(await screen.findByText('No matching users found.')).to.exist
    expect(screen.queryByText(users[20].email)).to.equal(null)
  })
})
