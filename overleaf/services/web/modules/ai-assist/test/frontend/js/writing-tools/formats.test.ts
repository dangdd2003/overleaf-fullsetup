import { expect } from 'chai'
import sinon from 'sinon'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { openDocName } from '@/features/source-editor/extensions/doc-name'
import { generate } from '../../../../frontend/js/features/ai-assist/writing-tools/generate'
import {
  openWritingSession,
  writingSessionField,
  writingToolsExtension,
} from '../../../../frontend/js/features/ai-assist/writing-tools/extension'
import { writingMenu } from '../../../../frontend/js/features/ai-assist/writing-tools/selection-shape'
import {
  WRITING_TOOLS_SYSTEM_MARKDOWN,
  WRITING_TOOLS_SYSTEM_TEXT,
  WritingRequest,
} from '../../../../frontend/js/features/ai-assist/writing-tools/prompt'
import { checkMarkdown } from '../../../../frontend/js/features/ai-assist/writing-tools/markdown'
import { StreamingClient } from '../../../../frontend/js/features/ai-assist/writing-tools/run-writing-tool'
import { Scheduler } from '../../../../frontend/js/features/ai-assist/language-suggestions/scheduler'
import { SuggestionCache } from '../../../../frontend/js/features/ai-assist/language-suggestions/cache'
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

const SELECTION = 'As [@doe] shows, see [the page](https://a.org) for $x$.'

const REQUEST: WritingRequest = {
  action: 'rephrase',
  selection: SELECTION,
  before: '',
  after: '',
  macros: [],
}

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

const run = (client: StreamingClient, original = SELECTION) =>
  generate({
    request: { ...REQUEST, selection: original },
    original,
    settings: SETTINGS,
    client,
    onProgress: () => {},
  })

describe('writing tools: formats', function () {
  let view: EditorView | null = null

  const open = (name: string, doc = SELECTION) => {
    view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [openDocName.of(name), writingToolsExtension()],
      }),
      parent: document.body,
    })
    return view
  }

  afterEach(function () {
    view?.destroy()
    view = null
  })

  for (const name of ['main.py', 'refs.bib']) {
    it(`offers and sends nothing in ${name}`, async function () {
      const editor = open(name)
      editor.dispatch({
        effects: openWritingSession.of({ from: 0, to: 10, action: 'rephrase' }),
      })
      expect(editor.state.field(writingSessionField)).to.equal(null)
      expect(writingMenu(SELECTION).actions).to.deep.equal([])
      const { client, requests } = scripted()
      expect((await run(client)).kind).to.equal('cannot')
      expect(requests).to.have.length(0)
    })

    it(`checks no language in ${name}`, function () {
      const clock = sinon.useFakeTimers()
      const check = sinon.spy()
      const lookup = sinon.spy()
      const scheduler = new Scheduler({
        format: () => (name.endsWith('py') ? 'code' : 'bib'),
        getDoc: () => 'The results shows a gain.',
        getOnScreen: () => [{ from: 0, to: 25 }],
        getNearby: () => [],
        getCursor: () => 0,
        isActive: () => true,
        resolve: () => ({
          model: {
            slot: 'fast',
            model: 'tiny',
            storedType: 'openai',
            settings: SETTINGS,
          },
          variant: 'en-US',
          style: false,
        }),
        deliver: units => expect(units).to.deep.equal([]),
        onStatus: () => {},
        cache: new SuggestionCache(),
        shared: { lookup, store: async () => {} },
        check,
      })
      scheduler.schedule(0)
      clock.tick(5000)
      scheduler.destroy()
      clock.restore()
      expect(check.called).to.equal(false)
      expect(lookup.called).to.equal(false)
    })
  }

  it('uses the Markdown prompt and repairs a dropped link', async function () {
    open('notes.md')
    const { client, requests } = scripted(
      '<rewrite>As [@doe] shows, see the page for $x$.</rewrite>',
      '<rewrite>[@doe] shows it: see [the page](https://a.org) for $x$.</rewrite>'
    )
    const outcome = await run(client)
    expect(requests[0].system).to.equal(WRITING_TOOLS_SYSTEM_MARKDOWN)
    expect(requests).to.have.length(2)
    expect(outcome).to.deep.include({ kind: 'rewrite', warnings: [] })
  })

  it('checks plain text only for copied context', async function () {
    open('notes.txt')
    const { client, requests } = scripted('<rewrite>It is 5% faster.</rewrite>')
    const outcome = await run(client, 'It is faster by 5%.')
    expect(requests[0].system).to.equal(WRITING_TOOLS_SYSTEM_TEXT)
    expect(outcome).to.deep.include({ kind: 'rewrite', warnings: [] })
  })

  it('names what a Markdown rewrite lost', function () {
    const original =
      '---\ntitle: A\n---\n\n## Head {#sec}\n\n```r\nx <- 1\n```\n\n[@a; see @b] \\@ref(fig:x) $y$'
    expect(checkMarkdown(original, original)).to.deep.equal([])
    expect(
      checkMarkdown(original, original.replace('[@a; see @b]', '[@a; voir @b]'))
    ).to.deep.equal([])
    const kinds = checkMarkdown(original, 'Head [@a] $z$').map(w => w.kind)
    expect(kinds).to.include.members(['environment', 'droppedKey', 'math'])
  })
  it('lets the alternative text of an image be rewritten', function () {
    expect(
      checkMarkdown('![A red cat](cat.png)', '![Un chat roux](cat.png)')
    ).to.deep.equal([])
    expect(
      checkMarkdown('![A red cat](cat.png)', '![A red cat](dog.png)')
    ).to.have.length(2)
  })

})
