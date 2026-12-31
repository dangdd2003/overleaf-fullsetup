import { expect } from 'chai'
import sinon from 'sinon'
import { act, render, screen } from '@testing-library/react'
import { AgentMessageView } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-message'

function renderUser(extra: Record<string, unknown>) {
  return render(
    <AgentMessageView
      entry={{ id: 'u0', role: 'user', text: 'explain this', ...extra }}
      pendingApprovalId={null}
      onDecision={() => {}}
    />
  )
}

describe('AgentMessageView sent message', function () {
  let clock: sinon.SinonFakeTimers | undefined

  afterEach(function () {
    clock?.restore()
    clock = undefined
  })

  it('shows the PDF text that was attached', function () {
    renderUser({ pdfSelections: [{ page: 3, text: 'the  main\ntheorem' }] })
    expect(screen.getByText('PDF p.3: "the main theorem"')).to.exist
  })

  it('keeps its age current with one timer, gone with the last message', function () {
    clock = sinon.useFakeTimers({
      now: Date.now(),
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })
    const first = renderUser({ createdAt: Date.now() })
    const second = renderUser({ createdAt: Date.now() })
    expect(clock.countTimers()).to.equal(1)

    act(() => {
      clock!.tick(120_000)
    })
    expect(screen.getAllByText('2 minutes ago')).to.have.length(2)

    first.unmount()
    second.unmount()
    expect(clock.countTimers()).to.equal(0)
  })
})
