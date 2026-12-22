import { expect } from 'chai'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Tooltip } from 'bootstrap'
import TimeAgo from '../../../frontend/js/components/shared/time-ago'
import { DetailStatusBadge } from '../../../frontend/js/components/shared/sync-status'
import { setupTimestampTooltips } from '../../../frontend/js/features/gallery-page/timestamp-tooltips'

describe('template gallery tooltips', function () {
  afterEach(function () {
    cleanup()
    document.body.innerHTML = ''
  })

  it('shows the exact date on keyboard focus without a native title', async function () {
    render(<TimeAgo value="2024-01-01T00:00:00Z" />)
    const trigger = screen.getByText(/ago/)
    expect(trigger.hasAttribute('title')).to.equal(false)
    fireEvent.focus(trigger)
    expect(await screen.findByRole('tooltip')).to.exist
  })

  it('shows failure details on keyboard focus', async function () {
    render(<DetailStatusBadge status="failed" title="Fetch failed" />)
    const trigger = screen.getByText(/failed/i).parentElement!
    expect(trigger.hasAttribute('title')).to.equal(false)
    fireEvent.focus(trigger)
    expect((await screen.findByRole('tooltip')).textContent).to.equal(
      'Fetch failed',
    )
  })

  for (const initialized of [false, true]) {
    it(`sets timestamp content when tooltip is ${initialized ? 'already' : 'not yet'} initialized`, function () {
      const element = document.createElement('span')
      element.dataset.timestampForTitle = '1704067200'
      document.body.appendChild(element)
      if (initialized) new Tooltip(element)
      setupTimestampTooltips()
      expect(element.hasAttribute('title')).to.equal(false)
      expect(element.getAttribute('data-bs-original-title')).to.be.a('string')
        .and.not.empty
      expect(Tooltip.getInstance(element)).to.exist
      Tooltip.getInstance(element)?.dispose()
    })
  }
})
