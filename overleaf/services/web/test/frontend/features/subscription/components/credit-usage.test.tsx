import { expect } from 'chai'
import { render, screen } from '@testing-library/react'
import { CreditUsage, EditorCreditUsage } from '../../../../../frontend/js/features/subscription/components/shared/credit-usage'

const balance = {
  allowance: 100, bonus: 0, used: 10, monthlyRemaining: 90,
  topUpRemaining: 5, remaining: 95, cycleStart: '2026-01-01T00:00:00Z',
  cycleEnd: '2026-02-01T00:00:00Z', topUpNextExpiry: '2027-01-01T12:00:00Z',
  topUpLotsCount: 1, request: null,
}

function valueOf(label: string) {
  return screen.getByText(label).nextElementSibling?.textContent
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

  it('shows no balance, meter or request button without a limit', function () {
    const unlimited = { ...balance, allowance: null, monthlyRemaining: null, remaining: null }
    render(<EditorCreditUsage balance={unlimited} loading={false} />)
    expect(screen.getByRole('heading', { name: 'AI Credits' })).to.exist
    expect(screen.queryByRole('meter')).to.equal(null)
    expect(screen.queryByText('Total available')).to.equal(null)
    expect(screen.queryByRole('button', { name: 'Request more credits' })).to.equal(null)
  })
})
