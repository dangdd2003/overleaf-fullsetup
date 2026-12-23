import { expect } from 'chai'
import { fireEvent, render, screen, within } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import AiCreditsExhaustedNotice from '../../../../frontend/js/features/ai-assist/components/ai-credits-exhausted-notice'

const balance = {
  allowance: 0, bonus: 0, used: 0, monthlyRemaining: 0, topUpRemaining: 0,
  topUpNextExpiry: null, topUpLotsCount: 0, remaining: 0, cycleStart: '2025-01-01T00:00:00Z',
  cycleEnd: '2025-02-01T00:00:00Z', request: null,
}

describe('AiCreditsExhaustedNotice', function () {
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('tells the user the credits are used up, and that the rest of the editor still works', function () {
    render(<AiCreditsExhaustedNotice />)
    expect(screen.getByText('AI credits exhausted')).to.exist
    expect(screen.getByText(
      'You have used all available AI credits for now. Editing, collaboration, and PDF compiling continue normally.'
    )).to.exist
  })

  it('opens the request modal from the notice', async function () {
    fetchMock.get('/ai-assist/credits', balance)
    render(<AiCreditsExhaustedNotice />)
    fireEvent.click(screen.getByRole('button', { name: 'Request more credits' }))
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByText('Why do you need more credits?')).to.exist
    expect((await dialog.findByRole('button', { name: 'Send request' })).hasAttribute('disabled')).to.equal(true)
  })
})
