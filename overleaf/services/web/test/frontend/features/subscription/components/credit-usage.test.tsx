import { expect } from 'chai'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import fetchMock from 'fetch-mock'
import i18n from 'i18next'
import { CreditUsage, EditorCreditUsage } from '../../../../../frontend/js/features/subscription/components/shared/credit-usage'
import { SidebarLowerSection } from '../../../../../frontend/js/shared/components/sidebar/sidebar-lower-section'
import { formatCreditDeadline } from '../../../../../frontend/js/features/subscription/util/credit-balance'

const balance = {
  allowance: 100, bonus: 0, used: 10, monthlyRemaining: 90,
  topUpRemaining: 5, remaining: 95, cycleStart: '2026-01-01T00:00:00Z',
  cycleEnd: '2026-02-01T00:00:00Z', topUpNextExpiry: '2027-01-01T12:00:00Z',
  topUpLotsCount: 1, request: null,
}

const accountBalance = {
  allowance: 900, bonus: 100, used: 130, monthlyRemaining: 870,
  topUpRemaining: 500, remaining: 1370, asOf: '2026-01-01T00:00:00Z',
  cycleStart: '2026-01-01T00:00:00Z', cycleEnd: '2026-02-01T00:00:00Z',
  topUpNextExpiry: '2026-01-15T00:00:00Z', topUpLotsCount: 1,
}

function valueOf(label: string) {
  return screen.getByText(label).nextElementSibling?.textContent
}

function openAccount() {
  fireEvent.click(screen.getByRole('menuitem', { name: 'Account' }))
}

describe('<CreditUsage />', function () {
  it('shows the monthly, wallet and total balances', function () {
    render(<CreditUsage balance={balance} loading={false} />)
    expect(screen.getByRole('heading', { name: 'AI Credits' })).to.exist
    expect(valueOf('Monthly remaining')).to.equal('90')
    expect(valueOf('Top-up wallet')).to.equal('5')
    expect(valueOf('Total available')).to.equal('95')
    expect(screen.getByRole('meter', { name: 'Monthly allowance' }).getAttribute('aria-valuetext'))
      .to.equal('10 of 100 credits used')
    expect(screen.getByText(/^Next expiry /)).to.exist
  })

  it('says that the monthly credits wait for a confirmed email', function () {
    const held = { ...balance, allowance: 0, used: 0, monthlyRemaining: 0, remaining: 5 }
    const { rerender } = render(<CreditUsage balance={held} loading={false} />)
    expect(screen.queryByText(/Confirm your email address/)).to.equal(null)
    rerender(<CreditUsage balance={{ ...held, emailConfirmationRequired: true }} loading={false} />)
    expect(screen.getByText(/Confirm your email address to unlock your AI credits/)).to.exist
  })

  it('shows parts that add up to the shown total', function () {
    const { container } = render(
      <CreditUsage
        loading={false}
        balance={{
          ...balance,
          allowance: 6000,
          used: 1367.6,
          monthlyRemaining: 4632.4,
          topUpRemaining: 194.4,
          remaining: 4826.8,
        }}
      />
    )
    // 6,000 - 1,367 + 194 = 4,827
    expect(container.textContent).to.include('1,367 of 6,000 credits used')
    expect(container.textContent).to.include('4,633')
    expect(container.textContent).to.include('4,827')
  })

  it('shows zero when no credits are left', function () {
    render(
      <CreditUsage
        balance={{ ...balance, allowance: 0, used: 0, monthlyRemaining: 0, topUpRemaining: 0, remaining: 0, topUpNextExpiry: null }}
        loading={false}
      />
    )
    expect(valueOf('Monthly remaining')).to.equal('0')
    expect(valueOf('Top-up wallet')).to.equal('0')
    expect(valueOf('Total available')).to.equal('0')
    expect(screen.queryByRole('meter')).to.equal(null)
  })

  it('shows a load error when the balance could not be loaded', function () {
    render(<CreditUsage balance={null} loading={false} />)
    expect(screen.getByRole('alert').textContent).to.equal('Could not load credit usage.')
  })

  it('shows a spinner while loading', function () {
    render(<CreditUsage balance={null} loading />)
    expect(screen.getByRole('status')).to.exist
    expect(screen.queryByRole('alert')).to.equal(null)
  })

  it('offers the request button under the balance in the editor', function () {
    render(<EditorCreditUsage balance={balance} loading={false} />)
    expect(screen.getByRole('heading', { name: 'AI Credits' })).to.exist
    expect(screen.getByRole('button', { name: 'Request more credits' })).to.exist
  })

  it('shows the usage and an unlimited total, but no meter or request button, without a limit', function () {
    const unlimited = { ...balance, allowance: null, monthlyRemaining: null, remaining: null }
    render(<EditorCreditUsage balance={unlimited} loading={false} />)
    expect(screen.getByRole('heading', { name: 'AI Credits' })).to.exist
    expect(screen.queryByRole('meter')).to.equal(null)
    expect(screen.getByText('10 of ∞ credits used')).to.exist
    expect(valueOf('Monthly remaining')).to.equal('Unlimited')
    expect(valueOf('Total available')).to.equal('Unlimited')
    expect(screen.queryByRole('button', { name: 'Request more credits' })).to.equal(null)
  })
})

describe('Account credit usage', function () {
  beforeEach(function () {
    window.metaAttributesCache.set('ol-aiAssistEnabled', true)
    window.metaAttributesCache.set('ol-navbar', {
      sessionUser: { email: 'test@example.com' },
      items: [],
    })
  })

  afterEach(function () {
    window.metaAttributesCache.delete('ol-aiAssistEnabled')
    window.metaAttributesCache.delete('ol-navbar')
    fetchMock.removeRoutes().clearHistory()
  })

  it('shows the total usage and an infinity icon without a monthly limit', async function () {
    fetchMock.get('/ai-assist/credits', {
      ...balance, allowance: null, used: 1234.4, monthlyRemaining: null,
      topUpRemaining: 0, topUpNextExpiry: null, remaining: null,
    })
    render(<SidebarLowerSection />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Account' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Usage Unlimited' }))
    const dialog = await screen.findByRole('dialog', { name: 'Usage' })
    const view = within(dialog)
    expect(view.getByText('1,234 of ∞ credits used')).to.exist
    // The monthly credits and the total
    expect(view.getAllByText('Unlimited')).to.have.length(2)
    expect(view.queryByText('Top-up wallet')).to.be.null
    expect(view.queryByRole('meter')).to.be.null
    expect(dialog.textContent).not.to.include('%')
    expect(view.queryByRole('button', { name: 'Request more credits' })).to.be.null
  })

  it('previews monthly usage and shares the balance with the modal', async function () {
    fetchMock.get('/ai-assist/credits', accountBalance)
    render(<SidebarLowerSection />)
    expect(fetchMock.callHistory.called('/ai-assist/credits')).to.be.false
    openAccount()
    const item = await screen.findByRole('menuitem', { name: 'Usage 13%' })
    fireEvent.click(item)
    const dialog = await screen.findByRole('dialog', { name: 'Usage' })
    expect(dialog.querySelector('.modal-dialog-centered')).to.be.null
    const view = within(dialog)
    const request = view.getByRole('button', { name: 'Request more credits' })
    expect(request.closest('.modal-footer')).to.exist
    expect(view.getByText('13% used')).to.exist
    expect(view.getByText('130 of 1,000 credits used')).to.exist
    expect(view.getByText(`Resets ${formatCreditDeadline(accountBalance.cycleEnd)}`))
      .to.exist
    expect(
      view.getByText(
        `Next expiry ${formatCreditDeadline(accountBalance.topUpNextExpiry)}`
      )
    ).to.exist
    expect(view.getByText('500')).to.exist
    expect(view.getByText('1,370')).to.exist
    expect(fetchMock.callHistory.calls('/ai-assist/credits')).to.have.length(1)
    fireEvent.click(view.getByRole('button', { name: 'Close dialog' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).to.be.null)
  })

  it('shows seven sources and separates spend share from allowance and pending charges', async function () {
    fetchMock.get('/ai-assist/credits', {
      ...accountBalance,
      used: 1000,
      monthlyRemaining: 0,
      remaining: 500,
      featureUsage: {
        pending: 4,
        unattributed: 50, // Ignore residual amounts returned by an older server.
        features: {
          chat: { requests: 9, credits: 750 },
          'suggest-fix': { requests: 3, credits: 124.999 },
          completion: { requests: 15, credits: 0.001 },
          language: { requests: 0, credits: 0 },
          writing: { requests: 0, credits: 0 },
          texgpt: { requests: 0, credits: 0 },
          generators: { requests: 2, credits: 325 },
        },
      },
    })
    render(<SidebarLowerSection />)
    openAccount()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Usage 100%' }))
    const table = within(await screen.findByRole('table', { name: 'Usage by feature' }))
    expect(table.getAllByRole('rowheader')).to.have.length(8)
    expect(table.getByRole('row', { name: 'Chatbot 9 750 63%' })).to.exist
    expect(table.getByRole('row', { name: 'Error Assist 3 125 10%' })).to.exist
    expect(table.getByRole('row', { name: 'Inline Completion 15 0 <1%' })).to.exist
    expect(table.getByRole('row', { name: 'Equation & Table Generation 2 325 27%' })).to.exist
    expect(screen.queryByText(/Unattributed usage|Other usage/)).to.be.null
    expect(table.getByRole('row', { name: 'Feature total 29 1,200 100%' })).to.exist
    expect(screen.getByText('Pending charges')).to.exist
  })

  it('rounds credit balances to the nearest whole credit', async function () {
    fetchMock.get('/ai-assist/credits', {
      ...accountBalance, allowance: 770, used: 0.6, monthlyRemaining: 869.4,
      topUpRemaining: 2.5, remaining: 871.9,
    })
    render(<SidebarLowerSection />)
    openAccount()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Usage 0%' }))
    const view = within(await screen.findByRole('dialog', { name: 'Usage' }))
    expect(view.getByText('1 of 870 credits used')).to.exist
    expect(view.getByText('869')).to.exist
    expect(view.getByText('3')).to.exist
    expect(view.getByText('872')).to.exist
  })

  it('groups whole credits using the active locale', async function () {
    const language = i18n.language
    const german = i18n.getResourceBundle('de', 'translation')
    try {
      i18n.addResourceBundle('de', 'translation', i18n.getResourceBundle(language, 'translation'))
      await i18n.changeLanguage('de')
      const { container } = render(<CreditUsage loading={false} balance={{
        ...accountBalance, used: 1234.6, monthlyRemaining: 0,
        topUpRemaining: 12345.4, remaining: 12345.4,
      }} />)
      expect(container.textContent).to.include('1.235')
      expect(container.textContent).to.include('12.345')
      expect(container.textContent).not.to.match(/\d,\d/)
    } finally {
      await i18n.changeLanguage(language)
      i18n.removeResourceBundle('de', 'translation')
      if (german) i18n.addResourceBundle('de', 'translation', german)
    }
  })

  it('refreshes the preview when the menu reopens and caps usage at 100%', async function () {
    let used = 0
    fetchMock.get('/ai-assist/credits', () => ({ ...accountBalance, used }))
    render(<SidebarLowerSection />)
    openAccount()
    expect(await screen.findByText('0%')).to.exist
    openAccount()
    used = 1100
    openAccount()
    expect(await screen.findByText('100%')).to.exist
  })

  it('does not show a made-up percentage when the allowance is zero', async function () {
    fetchMock.get('/ai-assist/credits', {
      ...accountBalance,
      allowance: 0,
      bonus: 0,
      used: 0,
    })
    render(<SidebarLowerSection />)
    openAccount()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usage' }))
    const dialog = await screen.findByRole('dialog', { name: 'Usage' })
    expect(await within(dialog).findByRole('heading', { name: 'AI Credits' })).to.exist
    expect(screen.queryByRole('meter')).to.be.null
  })

  it('reports a failed request instead of displaying a zero balance', async function () {
    fetchMock.get('/ai-assist/credits', 500)
    render(<SidebarLowerSection />)
    openAccount()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Usage' }))
    expect(await screen.findByText('Could not load credit usage.')).to.exist
    expect(screen.queryByText('0%')).to.be.null
  })

  it('hides usage and makes no balance request with AI Assist disabled', function () {
    window.metaAttributesCache.set('ol-aiAssistEnabled', false)
    render(<SidebarLowerSection />)
    openAccount()
    expect(screen.queryByText('Usage')).to.be.null
    expect(fetchMock.callHistory.called('/ai-assist/credits')).to.be.false
  })
})
