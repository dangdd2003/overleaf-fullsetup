import { expect } from 'chai'
import { LanguageSupport } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { TypstLanguage } from '@/features/source-editor/languages/typst/typst-language'
import { generate } from '../../../../frontend/js/features/ai-assist/writing-tools/generate'
import { writingToolsExtension } from '../../../../frontend/js/features/ai-assist/writing-tools/extension'
import { StreamingClient } from '../../../../frontend/js/features/ai-assist/writing-tools/run-writing-tool'
import { ChatRequest } from '../../../../frontend/js/features/ai-assist/providers/types'

function scripted(...replies: string[]) {
  const requests: ChatRequest[] = []
  const client: StreamingClient = {
    async *streamChat(request) {
      requests.push(request)
      yield { type: 'text', text: replies[requests.length - 1] }
      yield { type: 'done' }
    },
  }
  return { client, requests }
}

const SELECTION = 'As shown in @smith, $x^2$ is is fast.'

const run = (client: StreamingClient) =>
  generate({
    request: {
      action: 'rephrase',
      selection: SELECTION,
      before: '',
      after: '',
      macros: [],
    },
    original: SELECTION,
    settings: {
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude',
    },
    client,
    onProgress: () => {},
  })

describe('writing tools: Typst', function () {
  let view: EditorView

  beforeEach(function () {
    view = new EditorView({
      state: EditorState.create({
        extensions: [
          new LanguageSupport(TypstLanguage),
          writingToolsExtension(),
        ],
      }),
    })
  })

  afterEach(function () {
    view.destroy()
  })

  it('asks for Typst', async function () {
    const { client, requests } = scripted(
      '<rewrite>As shown in @smith, $x^2$ is fast.</rewrite>'
    )
    const outcome = await run(client)
    expect(requests[0].system).to.include('Typst editor')
    expect(requests[0].system).to.not.include('LaTeX editor')
    expect(outcome).to.deep.include({ kind: 'rewrite', warnings: [] })
  })

  it('has a LaTeX reply repaired, and flags a dropped reference', async function () {
    const { client, requests } = scripted(
      '<rewrite>As shown in \\cite{smith}, $x^2$ is fast.</rewrite>',
      '<rewrite>$x^2$ is fast.</rewrite>'
    )
    const outcome = (await run(client)) as any
    expect(requests).to.have.length(2)
    expect(outcome.warnings.map((w: any) => w.kind)).to.include('droppedKey')
  })
})
