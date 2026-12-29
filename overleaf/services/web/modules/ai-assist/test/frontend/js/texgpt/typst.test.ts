import { expect } from 'chai'
import { LanguageSupport } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { TypstLanguage } from '@/features/source-editor/languages/typst/typst-language'
import { generateTexGpt } from '../../../../frontend/js/features/ai-assist/texgpt/generate'
import { texGptExtension } from '../../../../frontend/js/features/ai-assist/texgpt/target'
import { buildRequestMessage } from '../../../../frontend/js/features/ai-assist/texgpt/prompt'
import { newBlock } from '../../../../frontend/js/features/ai-assist/texgpt/generators'
import { flattenDocument } from '../../../../frontend/js/features/ai-assist/texgpt/project-text'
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

const run = (client: StreamingClient) =>
  generateTexGpt({
    messages: [{ role: 'user', content: '<request>\nx\n</request>' }],
    loaded: new Set(),
    docClass: null,
    settings: {
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude',
    },
    client,
    onProgress: () => {},
  })

describe('texgpt: Typst', function () {
  let view: EditorView

  beforeEach(function () {
    view = new EditorView({
      state: EditorState.create({
        extensions: [new LanguageSupport(TypstLanguage), texGptExtension()],
      }),
    })
  })

  afterEach(function () {
    view.destroy()
  })

  it('asks for Typst and takes its reply, a raw block included', async function () {
    const code = 'Run:\n```sh\nmake\n```'
    const { client, requests } = scripted(`<typst>${code}</typst>`)
    const outcome = await run(client)
    expect(requests[0].system).to.include('Typst editor')
    expect(outcome).to.deep.include({
      kind: 'latex',
      text: code,
      packages: [],
    })
  })

  it('has a LaTeX reply repaired', async function () {
    const { client, requests } = scripted(
      '<latex>\\textbf{a}</latex>',
      '<typst>*a*</typst>'
    )
    const outcome = await run(client)
    expect(requests).to.have.length(2)
    expect(outcome).to.deep.include({ kind: 'latex', text: '*a*' })
  })

  it('tells the empty-line request, which keeps its own system prompt', function () {
    const message = buildRequestMessage({
      prompt: 'a table',
      before: '',
      after: '',
      docClass: null,
      macros: [],
      packages: [],
    })
    expect(message).to.include('write Typst')
  })

  it('writes generator blocks and reads the document as Typst', function () {
    expect(newBlock('title', 'A study', null)).to.equal('= A study')
    expect(
      flattenDocument({
        openPath: 'main.typ',
        rootPath: 'main.typ',
        docs: {
          'main.typ': '50% done // note\n#include "a.typ"',
          'a.typ': 'Part two',
        },
      } as any)
    ).to.equal('50% done \nPart two')
    expect(
      flattenDocument({
        openPath: 'chapters/main.typ',
        rootPath: 'chapters/main.typ',
        docs: {
          'chapters/main.typ': '#include "../a.typ"',
          'a.typ': 'Part two',
        },
      } as any)
    ).to.equal('Part two')
  })
})
