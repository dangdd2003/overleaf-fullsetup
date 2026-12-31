import { expect } from 'chai'
import { waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { LanguageSupport } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import customLocalStorage from '@/infrastructure/local-storage'
import { TypstLanguage } from '@/features/source-editor/languages/typst/typst-language'
import {
  writeFastSettings,
  writeSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import {
  inlineSuggestionEngine,
  suggestionField,
} from '../../../../frontend/js/features/ai-assist/inline-suggestion/engine'
import { inlinePopupExtension } from '../../../../frontend/js/features/ai-assist/inline-suggestion/popup-field'
import {
  forgetInlineSuggestionsPreferences,
  updateInlineSuggestionsPreferences,
} from '../../../../frontend/js/features/ai-assist/inline-suggestion/preferences'
import { completeAtCursor } from '../../../../frontend/js/features/ai-assist/completion/trigger'
import { typstCompletionFacts } from '../../../../frontend/js/features/ai-assist/completion/context'
import { detectCompletion } from '../../../../frontend/js/features/ai-assist/completion/detect'
import { cleanCompletion } from '../../../../frontend/js/features/ai-assist/completion/clean'
import { COMPLETION_SYSTEM_TYPST } from '../../../../frontend/js/features/ai-assist/completion/prompt'
import { resetCompletionRate } from '../../../../frontend/js/features/ai-assist/completion/rate'
import { typstProblems } from '../../../../frontend/js/features/ai-assist/writing-tools/typst'

const CHAT = '/ai-assist/providers/editor'

const state = (doc: string) =>
  EditorState.create({
    doc,
    extensions: [new LanguageSupport(TypstLanguage)],
  })

const kindAt = (doc: string) => {
  const pos = doc.indexOf('|')
  return detectCompletion(state(doc.replace('|', '')), pos, {
    automatic: false,
  }).kind
}

describe('completion: Typst', function () {
  beforeEach(function () {
    customLocalStorage.clear()
    forgetInlineSuggestionsPreferences()
    resetCompletionRate()
    const settings = {
      type: 'anthropic' as const,
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude',
    }
    writeSettings(settings)
    writeFastSettings(settings)
    customLocalStorage.setItem('ai-assist:consent', true)
    fetchMock.removeRoutes().clearHistory()
    fetchMock.put('/ai-assist/preferences', { preferences: null })
    fetchMock.put('/ai-assist/settings', {})
    updateInlineSuggestionsPreferences({ completionMode: 'manual' })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    forgetInlineSuggestionsPreferences()
    resetCompletionRate()
    document.body.innerHTML = ''
  })

  it('tells prose, math and code apart, and stays out of comments', function () {
    expect(kindAt('Our method|')).to.equal('prose')
    expect(kindAt('We have $x + |$')).to.equal('math')
    expect(kindAt('#let f(x) = {\n  x + |\n}')).to.equal('code')
    expect(kindAt('Text // a note|')).to.equal(null)
    expect(kindAt('As shown in @smi|')).to.equal(null)
    // `%` is not a comment in Typst
    expect(kindAt('A rise of 5% was|')).to.equal('prose')
  })

  it('cuts the reply before LaTeX and keeps a raw block', function () {
    const options = {
      kind: 'prose' as const,
      before: 'Our method',
      after: '',
      typst: true,
    }
    expect(cleanCompletion('is fast \\cite{x}', true, options).text).to.equal(
      ' is fast'
    )
    expect(
      cleanCompletion('a + b$ and more', true, { ...options, kind: 'math' })
        .text
    ).to.equal(' a + b')
  })

  it('takes a reference to a label for no citation', function () {
    const doc = '= Intro <intro>\n\nSee @intro and @smith.\n'
    const { labels, cites } = typstCompletionFacts(doc, doc.length)
    expect(labels).to.deep.equal(['intro'])
    expect(cites).to.deep.equal(['smith'])
  })

  it('asks for Typst', async function () {
    fetchMock.post(CHAT, {
      body:
        JSON.stringify({ type: 'text', text: 'works well.' }) +
        '\n' +
        JSON.stringify({ type: 'done' }) +
        '\n',
      headers: { 'Content-Type': 'application/x-ndjson' },
    })
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const doc = '= Intro <intro>\n\nOur method'
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.single(doc.length),
        extensions: [
          new LanguageSupport(TypstLanguage),
          inlineSuggestionEngine(),
          inlinePopupExtension(),
        ],
      }),
      parent,
    })
    expect(completeAtCursor(view)).to.equal(true)
    await waitFor(() =>
      expect(view.state.field(suggestionField)?.status).to.equal('ready')
    )
    const body = JSON.parse(
      String(fetchMock.callHistory.calls(CHAT)[0].options.body)
    )
    expect(body.request.system).to.equal(COMPLETION_SYSTEM_TYPST)
    expect(body.request.messages[0].content).to.include('intro')
    expect(body.request.messages[0].content).to.not.include('LaTeX')
    view.destroy()
  })

  it('cuts any LaTeX command, and a math left open with it', function () {
    const options = {
      kind: 'prose' as const,
      before: 'The mean',
      after: '',
      typst: true,
    }
    const clean = (reply: string, before = options.before) =>
      cleanCompletion(reply, true, { ...options, before }).text
    expect(clean('is $\\mu = 2$.')).to.equal(' is')
    expect(clean('is $mu$ and $x = \\sum_i x_i$.')).to.equal(' is $mu$ and')
    // Typst escapes, raw text and strings are not LaTeX
    expect(clean('costs \\$5 \\# \\u{41}.')).to.equal(' costs \\$5 \\# \\u{41}.')
    expect(clean('is `\\alpha` here.')).to.equal(' is `\\alpha` here.')
    expect(clean('is #raw("\\alpha") here.')).to.equal(
      ' is #raw("\\alpha") here.'
    )
    expect(clean('in C:\\Users\\name here.')).to.equal(
      ' in C:\\Users\\name here.'
    )
  })

  it('finds LaTeX commands in a result, not in raw text or strings', function () {
    const latex = 'This is a Typst file: write Typst, not LaTeX commands'
    for (const text of ['$\\mu$', '$ \\alpha + \\sum x $', 'a \\mu']) {
      expect(typstProblems('', text), text).to.include(latex)
    }
    for (const text of [
      '```tex\n\\alpha\n```',
      '#regex("\\alpha")',
      '`\\sum` \\\\ // \\mu',
      'C:\\Users\\me',
      'a \\\\ab',
    ]) {
      expect(typstProblems('', text), text).not.to.include(latex)
    }
  })

  it("turns a Markdown heading into Typst's", function () {
    const { text } = cleanCompletion('# Bees', true, { kind: 'block', before: 'Intro.\n\n', after: '', typst: true })
    expect(text.trim()).to.equal('= Bees')
  })
})
