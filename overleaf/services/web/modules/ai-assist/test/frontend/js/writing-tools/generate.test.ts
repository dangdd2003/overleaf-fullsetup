import { expect } from 'chai'
import {
  contextEchoes,
  generate,
  WritingProgress,
} from '../../../../frontend/js/features/ai-assist/writing-tools/generate'
import { WritingRequest } from '../../../../frontend/js/features/ai-assist/writing-tools/prompt'
import { StreamingClient } from '../../../../frontend/js/features/ai-assist/writing-tools/run-writing-tool'
import {
  ChatRequest,
  ProviderSettings,
} from '../../../../frontend/js/features/ai-assist/providers/types'

const SETTINGS: ProviderSettings = {
  type: 'anthropic',
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'k',
  model: 'claude',
}

const REQUEST: WritingRequest = {
  action: 'rephrase',
  selection: 'As shown in \\cite{a,b}, the method is fast.',
  before: 'We evaluate three baselines on the benchmark suite.\n',
  after: '\nThe ablation study in Section 4 confirms this result.',
  macros: [],
}

/** Answers each call with the next reply, recording every request. */
function scripted(...replies: string[]) {
  const requests: ChatRequest[] = []
  const client: StreamingClient = {
    async *streamChat(request) {
      requests.push(request)
      const reply = replies[requests.length - 1]
      if (reply === undefined) throw new Error('unexpected call')
      yield { type: 'text', text: reply }
      yield { type: 'done' }
    },
  }
  return { client, requests }
}

function run(
  client: StreamingClient,
  request: Partial<WritingRequest> = {},
  original = ` ${REQUEST.selection}\n`
) {
  const progress: WritingProgress[] = []
  return generate({
    request: { ...REQUEST, ...request },
    original,
    settings: SETTINGS,
    client,
    onProgress: p => progress.push(p),
  }).then(outcome => ({ outcome, progress }))
}

describe('writing tools: generate', function () {
  it('returns a clean rewrite with the selection whitespace put back', async function () {
    const { client, requests } = scripted(
      '<rewrite>The method is fast, as \\cite{a,b} show.</rewrite>'
    )
    const { outcome, progress } = await run(client)
    expect(outcome).to.deep.equal({
      kind: 'rewrite',
      text: ' The method is fast, as \\cite{a,b} show.\n',
      warnings: [],
    })
    expect(requests).to.have.length(1)
    expect(progress.at(-1)).to.deep.equal({
      stage: 'writing',
      text: 'The method is fast, as \\cite{a,b} show.',
      options: [],
    })
  })

  it('reports an unchanged result instead of an empty diff', async function () {
    const { client } = scripted(`<rewrite>\n${REQUEST.selection}\n</rewrite>`)
    expect((await run(client)).outcome).to.deep.equal({ kind: 'unchanged' })
  })

  it('repairs a dropped citation in a second turn', async function () {
    const first = '<rewrite>The method is fast \\cite{a}.</rewrite>'
    const { client, requests } = scripted(
      first,
      '<rewrite>The method is fast \\cite{a,b}.</rewrite>'
    )
    const { outcome, progress } = await run(client)
    expect(outcome).to.deep.equal({
      kind: 'rewrite',
      text: ' The method is fast \\cite{a,b}.\n',
      warnings: [],
    })
    expect(requests).to.have.length(2)
    const messages = requests[1].messages
    expect(messages[1]).to.deep.equal({ role: 'assistant', content: first })
    expect(messages[2].content).to.include('\\cite{b} was dropped')
    expect(progress.some(p => p.stage === 'repairing')).to.equal(true)
  })

  it('keeps the first version when the repair is no better', async function () {
    const { client } = scripted(
      '<rewrite>The method is fast \\cite{a}.</rewrite>',
      '<rewrite>The method is fast.</rewrite>'
    )
    const { outcome } = await run(client)
    expect(outcome).to.deep.equal({
      kind: 'rewrite',
      text: ' The method is fast \\cite{a}.\n',
      warnings: [{ kind: 'droppedKey', message: '\\cite{b} was dropped' }],
    })
  })

  it('does not repair an added key, which may be intended', async function () {
    const { client, requests } = scripted(
      '<rewrite>As shown in \\cite{a,b,c}, the method is fast.</rewrite>'
    )
    const { outcome } = await run(client)
    expect(requests).to.have.length(1)
    expect(outcome.kind === 'rewrite' && outcome.warnings).to.deep.equal([
      { kind: 'addedKey', message: '\\cite{c} was added' },
    ])
  })

  it('never repairs against the author’s own instruction', async function () {
    const { client, requests } = scripted(
      '<rewrite>The method is fast \\cite{a}.</rewrite>'
    )
    await run(client, {
      rephrase: {
        level: 'medium',
        style: null,
        length: null,
        prompt: 'drop the second citation',
      },
    })
    expect(requests).to.have.length(1)
  })

  it('cuts the following text a result copied, without a repair', async function () {
    const { client, requests } = scripted(
      '<rewrite>The method is fast \\cite{a,b}.\nThe ablation study in Section 4 confirms this result.</rewrite>'
    )
    const { outcome } = await run(client)
    expect(requests).to.have.length(1)
    expect(outcome).to.deep.equal({
      kind: 'rewrite',
      text: ' The method is fast \\cite{a,b}.\n',
      warnings: [],
    })
  })

  it('cuts a short paragraph and list copied after a one line join', async function () {
    const selection = 'It works. It is fast.'
    const { client } = scripted(
      '<rewrite>It works and is fast.\n\nUses:\n\n- tests\n- docs</rewrite>'
    )
    const { outcome } = await run(
      client,
      {
        action: 'shorten',
        selection,
        before: '',
        after: '\n\nUses:\n\n- tests\n- docs\n',
      },
      selection
    )
    expect(outcome).to.deep.equal({
      kind: 'rewrite',
      text: 'It works and is fast.',
      warnings: [],
    })
  })

  it('cuts the preceding text a result started with', async function () {
    const before = 'We evaluate three baselines on the benchmark suite.\n'
    const { client } = scripted(
      `<rewrite>${before}The method is fast \\cite{a,b}.</rewrite>`
    )
    const { outcome } = await run(client)
    expect(outcome.kind === 'rewrite' && outcome.text).to.equal(
      ' The method is fast \\cite{a,b}.\n'
    )
  })

  it('retries synonyms once after a long explanation', async function () {
    const { client, requests } = scripted(
      'The word you selected refers to a set of parts that work together as a whole.',
      '<synonyms><s>framework</s></synonyms>'
    )
    const { outcome } = await run(
      client,
      { action: 'synonyms', selection: 'system' },
      'system'
    )
    expect(requests).to.have.length(2)
    expect(outcome).to.deep.equal({ kind: 'synonyms', options: ['framework'] })
  })

  it('ends empty after the retry, and on a refusal', async function () {
    const request = { action: 'synonyms' as const, selection: 'system' }
    const twice = scripted('', '')
    expect((await run(twice.client, request, 'system')).outcome).to.deep.equal({
      kind: 'empty',
    })
    expect(twice.requests).to.have.length(2)
    const refusal = scripted('<cannot>A long explanation of why.</cannot>')
    expect((await run(refusal.client, request, 'system')).outcome).to.deep.equal(
      { kind: 'empty' }
    )
  })

  it('proposes no change when no synonym differs from the selection', async function () {
    const { client, requests } = scripted(
      '<rewrite>Rain</rewrite>',
      '<rewrite>rain</rewrite>'
    )
    const { outcome } = await run(
      client,
      { action: 'synonyms', selection: 'Rain' },
      'Rain'
    )
    expect(requests).to.have.length(2)
    expect(outcome).to.deep.equal({ kind: 'unchanged' })
  })

  it('keeps the first version when the repair call fails', async function () {
    const { client } = scripted('<rewrite>The method is fast \\cite{a}.</rewrite>')
    const { outcome } = await run(client)
    expect(outcome.kind).to.equal('rewrite')
  })

  it('passes cannot through', async function () {
    const { client } = scripted('<cannot>The selection holds only math.</cannot>')
    expect((await run(client)).outcome).to.deep.equal({
      kind: 'cannot',
      reason: 'The selection holds only math.',
    })
  })

  it('filters synonyms already shown or equal to the selection', async function () {
    const { client } = scripted(
      '<synonyms><s>Fast</s><s>rapid</s><s>swift</s></synonyms>'
    )
    const { outcome } = await run(
      client,
      { action: 'synonyms', selection: 'fast', previous: ['rapid'] },
      'fast'
    )
    expect(outcome).to.deep.equal({ kind: 'synonyms', options: ['swift'] })
  })

  it('warns when a translation needs a script the document cannot typeset', async function () {
    const { client } = scripted('<rewrite>如 \\cite{a,b} 所示，该方法很快。</rewrite>')
    const outcome = await generate({
      request: { ...REQUEST, action: 'translate', targetLanguage: 'Chinese (Simplified)' },
      original: REQUEST.selection,
      doc: '\\documentclass{article}\n\\begin{document}\nx\n\\end{document}',
      settings: SETTINGS,
      client,
      onProgress: () => {},
    })
    expect(outcome.kind === 'rewrite' && outcome.warnings.map(w => w.kind)).to.deep.equal([
      'script',
    ])
  })
})

describe('writing tools: context echo', function () {
  it('keeps the environment a result opens and closes next to the same one', async function () {
    const selection = 'First point. Second point.'
    const list =
      '\\begin{itemize}\n\\item First point.\n\\item Second point.\n\\end{itemize}'
    // The second reply answers the repair turn an added list asks for
    const { client } = scripted(
      `<rewrite>${list}</rewrite>`,
      `<rewrite>${list}</rewrite>`
    )
    const { outcome } = await run(
      client,
      {
        action: 'split',
        selection,
        before: '\\begin{itemize}\n',
        after: '\n\\end{itemize}\n',
      },
      selection
    )
    expect(outcome.kind === 'rewrite' && outcome.text).to.equal(list)
    expect(
      outcome.kind === 'rewrite' && outcome.warnings.map(w => w.kind)
    ).to.not.include('context')
  })

  it('keeps a closing brace the result needs', function () {
    const result = '\\footnote{\nA note.\n}'
    expect(contextEchoes('A note.', result, '', '\n}\n')).to.deep.equal([])
  })

  it('keeps a closing bracket the result needs', function () {
    for (const result of ['#quote[\nA note.\n]', '\\[\nx = 1\n\\]']) {
      const closer = result.slice(result.lastIndexOf('\n'))
      expect(contextEchoes('A note.', result, '', `${closer}\n`)).to.deep.equal(
        []
      )
    }
  })

  it('still cuts a stray \\end copied from after the selection', async function () {
    const selection = 'First point.'
    const { client } = scripted(
      '<rewrite>The first point.\n\\end{itemize}</rewrite>'
    )
    const { outcome } = await run(
      client,
      { selection, before: '\\item ', after: '\n\\end{itemize}\n' },
      selection
    )
    expect(outcome.kind === 'rewrite' && outcome.text).to.equal(
      'The first point.'
    )
  })

  it('finds context copied into the result, not context the selection has', function () {
    const after = 'The ablation study in Section 4 confirms this result.'
    expect(contextEchoes('A.', `B. ${after}`, '', after)).to.have.length(1)
    expect(contextEchoes(`A. ${after}`, `B. ${after}`, '', after)).to.deep.equal([])
    expect(contextEchoes('A.', 'B.', '', 'short')).to.deep.equal([])
  })

  it('finds a true overrun at either end', function () {
    const next = 'The ablation study in Section 4 confirms this result.'
    expect(
      contextEchoes('A.', `B. ${next.slice(0, 40)}`, '', next)
    ).to.have.length(1)
    expect(contextEchoes('A.', `${next} B.`, next, '')).to.have.length(1)
    expect(
      contextEchoes('A.', 'B.\n\n- one\n- two', '', '\n\n- one\n- two\n')
    ).to.have.length(1)
    expect(
      contextEchoes('A.', `B.\n\n${next} Reworded.`, '', `\n\n${next}`)
    ).to.have.length(1)
  })

  it('accepts a joined phrase that also occurs further on', function () {
    const after = '\nthe error of the proposed estimator is bounded.'
    expect(
      contextEchoes(
        'We show it. The error is bounded.',
        'We show that the error of the proposed estimator is bounded, as claimed.',
        '',
        after
      )
    ).to.deep.equal([])
    expect(contextEchoes('A.', 'It is done.', '', ' done.')).to.deep.equal([])
  })
})
