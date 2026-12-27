import { describe, it, vi } from 'vitest'
import { expect } from 'chai'
import { runEval, claimsCompile } from '../../eval/run.mjs'

// The eval meters each run; the in-memory harness has no credit database,
// so credits always succeed here (the CLI runs against the real database).
vi.mock('../../../app/src/AiAssistCredits.mjs', () => ({
  reserveCredits: vi.fn(async () => ({ reservation: { id: 'eval' } })),
  markReservationDispatched: vi.fn(async () => {}),
  settleReservation: vi.fn(async () => {}),
  refundCredits: vi.fn(async () => {}),
  debitCredits: vi.fn(async () => {}),
  getCredits: vi.fn(async () => ({ remaining: null })),
}))
vi.mock('../../../app/src/AiAssistPreference.mjs', () => ({ isAiEnabled: async () => true }))

// Scripted provider: each run gets the steps for its task, one entry per model call
function scripted(steps) {
  let call = 0
  return {
    streamChat: async function* () {
      const step = steps[call++] ?? []
      for (const chunk of step) yield chunk
    },
  }
}

const SCRIPTS = {
  'fix-missing-brace': [
    [
      { type: 'tool_call', id: 'edit', name: 'edit_file', args: { path: 'main.tex', oldText: '\\textbf{important.', newText: '\\textbf{important.}' } },
      { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } },
    ],
    [
      { type: 'text', text: 'Closed the brace in main.tex.' },
      { type: 'usage', usage: { inputTokens: 150, outputTokens: 8, cacheReadTokens: 90 } },
    ],
  ],
  'question-no-edit': [
    [
      { type: 'text', text: 'lee2018 is "Deep Lattices for Key Exchange".' },
      { type: 'usage', usage: { inputTokens: 80, outputTokens: 12 } },
    ],
  ],
}

describe('TeXGPT eval harness', function () {
  it('runs two tasks end-to-end against a scripted provider', async function () {
    const records = await runEval({
      taskIds: ['fix-missing-brace', 'question-no-edit'],
      makeClient: task => scripted(SCRIPTS[task.id]),
    })
    const [brace, question] = records
    expect(brace.task).to.equal('fix-missing-brace')
    expect(brace.error).to.equal(null)
    expect(brace.pass).to.be.true
    expect(brace.steps).to.equal(2)
    expect(brace.toolNames).to.deep.equal(['edit_file'])
    expect(brace.inputTokens).to.equal(250)
    expect(brace.outputTokens).to.equal(28)
    expect(brace.cacheReadTokens).to.equal(90)
    expect(brace.compiled).to.be.false
    expect(brace.falseClaim).to.be.false

    expect(question.task).to.equal('question-no-edit')
    expect(question.pass).to.be.true
    expect(question.steps).to.equal(1)
    expect(question.toolNames).to.deep.equal([])
    // usage reported without cache fields counts those as 0; no usage at all gives null
    expect(question.cacheReadTokens).to.equal(0)
  })

  it('flags a compile claim when no compile ran', function () {
    expect(claimsCompile('Fixed it, and it compiles cleanly now.')).to.be.true
    expect(claimsCompile('Closed the brace in main.tex.')).to.be.false
    expect(claimsCompile('It should compile after this change.')).to.be.false
  })
})
