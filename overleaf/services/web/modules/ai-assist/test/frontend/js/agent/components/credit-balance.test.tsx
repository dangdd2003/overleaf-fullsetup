import { expect } from 'chai'
import sinon from 'sinon'
import { createRef } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { CreditUsage } from '@/features/subscription/components/shared/credit-usage'
import { CreditBalanceMeter } from '../../../../../frontend/js/features/ai-assist/components/agent/credit-balance-meter'
import { CreditBalancePopover } from '../../../../../frontend/js/features/ai-assist/components/agent/credit-balance-popover'

const balance = {
  allowance: 1500, bonus: 0, used: 89.514,
  monthlyRemaining: 1410.486, topUpRemaining: 0, remaining: 1410.486,
  cycleStart: '2026-01-01', cycleEnd: '2026-02-01T12:00:00Z',
  topUpNextExpiry: '2027-01-01T12:00:00Z', topUpLotsCount: 1,
  request: null,
}

describe('chat credit control', function () {
  it('labels the meter with the formatted balance', function () {
    render(<CreditBalanceMeter balance={balance} open={false} onToggle={() => {}} />)
    expect(screen.getByRole('button', { name: '1,410 AI credits left' })).to.exist
    expect(screen.getByText('1,410')).to.exist
  })

  it('shows the same formatted balance on hover and in the accessible name', async function () {
    render(<CreditBalanceMeter balance={balance} open={false} onToggle={() => {}} />)
    const button = screen.getByRole('button', { name: '1,410 AI credits left' })
    fireEvent.mouseOver(button)
    expect((await screen.findByRole('tooltip')).textContent).to.equal('1,410 AI credits left')
  })

  it('shows an infinity icon, and nothing to request, without a monthly limit', function () {
    const unlimited = { ...balance, allowance: null, monthlyRemaining: null, remaining: null }
    render(<CreditBalanceMeter balance={unlimited} open={false} onToggle={() => {}} />)
    const button = screen.getByRole('button', { name: 'AI Credits: Unlimited' })
    expect(button.querySelector('.ai-assist-credit-meter-text svg')).to.exist
    expect(button.classList.contains('is-low')).to.equal(false)
    render(<CreditBalancePopover show balance={unlimited} targetRef={createRef()} onHide={() => {}} onRequestCredits={() => {}} />)
    expect(screen.getByText('90 of ∞ credits used')).to.exist
    expect(screen.queryByRole('meter')).to.equal(null)
    expect(screen.queryByRole('button', { name: 'Request more credits' })).to.equal(null)
  })

  it('shows the total usage in the Usage card without a monthly limit', function () {
    const unlimited = { ...balance, allowance: null, used: 1234.4, monthlyRemaining: null, remaining: null }
    const { container } = render(<CreditUsage balance={unlimited} loading={false} />)
    expect(screen.getByText('1,234 of ∞ credits used')).to.exist
    // The monthly credits and the total
    expect(screen.getAllByText('Unlimited')).to.have.length(2)
    expect(container.textContent).not.to.include('%')
  })

  it('renders both dates rather than interpolation placeholders', function () {
    render(<CreditBalancePopover show balance={balance} targetRef={createRef()} onHide={() => {}} onRequestCredits={() => {}} />)
    const shortDate = (value: string) => new Date(value).toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    })
    expect(screen.getByText(`Resets ${shortDate(balance.cycleEnd)}`)).to.exist
    expect(screen.getByText(`Next expiry ${shortDate(balance.topUpNextExpiry)}`)).to.exist
  })

  it('shows monthly usage with the same used-share meter as the Usage settings', function () {
    render(<CreditBalancePopover show balance={balance} targetRef={createRef()} onHide={() => {}} onRequestCredits={() => {}} />)
    expect(screen.getByRole('meter', { name: 'Monthly allowance' }).getAttribute('aria-valuetext')).to.equal('90 of 1,500 credits used')
    expect(screen.getByText('6% used')).to.exist
    expect(screen.getByText('1,410')).to.exist
  })

  it('requests more credits and closes the popover when the request button is clicked', function () {
    let requests = 0
    let hidden = 0
    render(
      <CreditBalancePopover
        show
        balance={balance}
        targetRef={createRef()}
        onHide={() => { hidden++ }}
        onRequestCredits={() => { requests++ }}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Request more credits' }))
    expect(hidden).to.equal(1)
    expect(requests).to.equal(1)
  })

  it('closes on Escape from anywhere, and keeps the key', function () {
    const onHide = sinon.stub()
    const reached = sinon.stub()
    window.addEventListener('keydown', reached)
    render(<CreditBalancePopover show balance={balance} targetRef={createRef()} onHide={onHide} onRequestCredits={() => {}} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    window.removeEventListener('keydown', reached)
    expect(onHide.calledOnce).to.equal(true)
    expect(reached.called).to.equal(false)
  })
})
