import { expect } from 'chai'
import { waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import customLocalStorage from '@/infrastructure/local-storage'
import { openDocName } from '@/features/source-editor/extensions/doc-name'
import {
  writeFastSettings,
  writeSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import {
  inlineSuggestionEngine,
  suggestionField,
} from '../../../../frontend/js/features/ai-assist/inline-suggestion/engine'
import {
  inlinePopupExtension,
  inlinePopupField,
} from '../../../../frontend/js/features/ai-assist/inline-suggestion/popup-field'
import {
  forgetInlineSuggestionsPreferences,
  updateInlineSuggestionsPreferences,
} from '../../../../frontend/js/features/ai-assist/inline-suggestion/preferences'
import { completeAtCursor } from '../../../../frontend/js/features/ai-assist/completion/trigger'
import { detectCompletion } from '../../../../frontend/js/features/ai-assist/completion/detect'
import {
  cleanPlain,
  plainRequest,
  plainSystem,
} from '../../../../frontend/js/features/ai-assist/completion/plain'
import { completionWindow } from '../../../../frontend/js/features/ai-assist/completion/context'
import { COMPLETION_SYSTEM } from '../../../../frontend/js/features/ai-assist/completion/prompt'
import { resetCompletionRate } from '../../../../frontend/js/features/ai-assist/completion/rate'
import { openPromptOnSpace } from '../../../../frontend/js/features/ai-assist/empty-line-prompt/trigger'
import { hintLineAt } from '../../../../frontend/js/features/ai-assist/empty-line-prompt/hint'

const CHAT = '/ai-assist/providers/editor'

/** A state of the file `name`, the cursor at `|` (else at the end). */
function stateOf(name: string, marked: string) {
  const at = marked.indexOf('|')
  const doc = at === -1 ? marked : marked.slice(0, at) + marked.slice(at + 1)
  return EditorState.create({
    doc,
    selection: EditorSelection.single(at === -1 ? doc.length : at),
    extensions: [
      openDocName.of(name),
      inlineSuggestionEngine(),
      inlinePopupExtension(),
    ],
  })
}

function detect(name: string, marked: string, automatic = false) {
  const state = stateOf(name, marked)
  return detectCompletion(state, state.selection.main.head, { automatic })
}

function request(name: string, marked: string) {
  const state = stateOf(name, marked)
  const pos = state.selection.main.head
  return plainRequest(state, {
    pos,
    kind: detectCompletion(state, pos, { automatic: false }).kind!,
    window: completionWindow(state.doc.toString(), pos),
  })
}

describe('completion outside LaTeX and Typst', function () {
  beforeEach(function () {
    document.body.innerHTML = ''
    customLocalStorage.clear()
    forgetInlineSuggestionsPreferences()
    resetCompletionRate()
    fetchMock.removeRoutes().clearHistory()
    fetchMock.put('/ai-assist/preferences', { preferences: null })
    updateInlineSuggestionsPreferences({
      completionMode: 'manual',
      emptyLineShortcut: true,
    })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    forgetInlineSuggestionsPreferences()
  })

  it('runs at the end of a line, in comments too, with the right kind', function () {
    expect(detect('a.py', '# compute the mean of |').kind).to.equal('code')
    expect(detect('a.py', 'print(value, |)').kind).to.equal('code')
    expect(detect('a.py', 'x = | + total').reason).to.equal(
      'text after the cursor'
    )
    expect(detect('a.bib', '@article{k,\n  title = {|},').kind).to.equal('code')
    expect(detect('a.md', 'A 50% share of the |').kind).to.equal('prose')
    expect(detect('a.txt', 'Some words here.\n|').kind).to.equal('block')
    expect(detect('a.md', 'As shown by [@smi|]').kind).to.equal(null)
    expect(detect('a.md', 'As shown by @smith. |').kind).to.equal('prose')
  })

  it('keeps the restraint of Automatic', function () {
    expect(detect('a.py', 'x = 1', true).reason).to.equal('too little text')
    expect(detect('a.py', 'import numpy as np\n|', true).reason).to.equal(
      'empty line'
    )
    updateInlineSuggestionsPreferences({ emptyLineShortcut: false })
    expect(detect('a.md', 'A paragraph of text.\n\n|', true).kind).to.equal(null)
    expect(detect('a.md', '## A heading of text\n|', true).kind).to.equal(null)
    expect(detect('a.md', 'A paragraph of text.\n|', true).kind).to.equal(
      'block'
    )
    expect(detect('a.md', '---\ntitle: A long title|\n---', true).kind).to.equal(
      null
    )
    expect(detect('a.py', 'def mean(values):\n    |', true).kind).to.equal(
      'code'
    )
  })

  it('.Rnw and .Rtex stay with LaTeX', function () {
    expect(detect('a.Rnw', 'text % a comment |').reason).to.equal('comment')
    expect(detect('a.Rtex', 'text % a comment |').reason).to.equal('comment')
  })

  it('takes a first `---` before a blank line as a rule', function () {
    const py = request('a.md', '---\n\nWe show that the method|')
    expect(py.content).to.include('Markdown prose')
  })

  it('tells the model the format, and nothing of LaTeX', function () {
    const py = request('fit.py', '\\documentclass{a}\ndef fit(x):\n    |')
    expect(py.system).to.equal(plainSystem('code', 'Python'))
    expect(py.system).to.include('Write Python.')
    expect(py.content).to.include('<document file="fit.py" format="code" />')
    expect(py.content).not.to.include('class=')
    expect(request('a.bib', '@book{k,|').system).to.include('NEVER invent')
    expect(request('a.md', 'Some text |').system).to.include('Pandoc')
    expect(request('a.txt', 'Some text |').system).to.include('plain text')
    for (const format of ['markdown', 'bib', 'code', 'text'] as const) {
      const system = plainSystem(format, 'Lua')
      expect(system).to.equal(plainSystem(format, 'Lua'))
      expect(system.length).to.be.below(COMPLETION_SYSTEM.length * 0.7)
    }
  })

  it('knows prose, a fenced block and front matter in Markdown', function () {
    expect(
      request('a.Rmd', 'Intro\n\n```{r, echo=FALSE}\nx <- |').content
    ).to.include('fenced r block')
    expect(request('a.qmd', '```python\n1\n```\nThen we |').content).to.include(
      'Markdown prose'
    )
    expect(request('a.md', '---\ntitle: |\n---\n').content).to.include(
      'YAML front matter'
    )
    expect(request('a.md', '---\ntitle: x\n---\nThen we |').content).to.include(
      'Markdown prose'
    )
  })

  it('cleans code keeping its indentation', function () {
    const options = {
      format: 'code',
      kind: 'code',
      before: 'def f(x):\n    ',
      after: '',
    } as const
    const clean = (reply: string) => cleanPlain(reply, true, options).text
    expect(clean('```python\n    y = x\n    return y\n```')).to.equal(
      'y = x\n    return y'
    )
    expect(clean('if x:\n        return 1\n\n    return 0')).to.equal(
      'if x:\n        return 1\n\n    return 0'
    )
    expect(
      cleanPlain('\n    return 1', true, { ...options, before: 'def f():' }).text
    ).to.equal('\n    return 1')
    expect(cleanPlain('```pyt', false, options).text).to.equal('')
    expect(
      cleanPlain('a, b)<cursor/>', true, {
        ...options,
        before: 'f(',
        after: ')',
      }).text
    ).to.equal('a, b')
  })

  it('joins a half-typed word and parts finished ones in prose', function () {
    const join = (before: string, reply: string, done = true) =>
      before +
      cleanPlain(reply, done, {
        format: 'markdown',
        kind: 'prose',
        before,
        after: '',
      }).text
    // The reply begins with the last word, as the task asks
    expect(join('The exper', 'experiment')).to.equal('The experiment')
    expect(join('Then exper', 'experiment runs.')).to.equal(
      'Then experiment runs.'
    )
    expect(join('We ran the exper', 'the experiment')).to.equal(
      'We ran the experiment'
    )
    expect(join('The', 'The experiment')).to.equal('The experiment')
    expect(join('See the', ' theory.')).to.equal('See the theory.')
    expect(join('Our method', 'outperforms it.')).to.equal(
      'Our method outperforms it.'
    )
    // Still arriving: the reply may yet be the word itself
    expect(join('The exper', 'exp', false)).to.equal('The exper')
    // Scripts written without spaces get none
    expect(join('我们研究', '这个问题。')).to.equal('我们研究这个问题。')
  })

  it('asks prose to begin with the last word', function () {
    expect(request('a.md', 'We ran the exper|').content).to.include(
      'Begin your reply with "exper"'
    )
    expect(request('a.py', 'def fit(x):\n    ret|').content).not.to.include(
      'Begin your reply'
    )
  })

  it('cleans Markdown, BibTeX and text without any LaTeX logic', function () {
    const markdown = {
      format: 'markdown',
      kind: 'prose',
      before: 'We show the',
      after: '',
    } as const
    expect(
      cleanPlain('show the effect. It holds.\nNext', true, markdown).text
    ).to.equal(' effect. It holds.')
    expect(cleanPlain(' *main* result', true, markdown).text).to.equal(
      ' *main* result'
    )
    const block = { ...markdown, kind: 'block', before: 'Code:\n' } as const
    expect(cleanPlain('```python\nx = 1\n```', true, block).text).to.equal(
      '```python\nx = 1\n```'
    )
    expect(
      cleanPlain('x <- 1\n```\nmore', true, {
        ...markdown,
        kind: 'code',
        part: 'fence',
        before: '```{r}\n',
      }).text
    ).to.equal('x <- 1')
    expect(
      cleanPlain('2020},\n}\n\n@book{other,', true, {
        format: 'bib',
        kind: 'code',
        before: '  year = {',
        after: '',
      }).text
    ).to.equal('2020},\n}')
  })

  it('Space stays a space on an empty line, without a hint', function () {
    for (const name of ['a.py', 'a.md', 'a.bib', 'a.txt', 'a.yaml']) {
      const state = stateOf(name, 'first line\n|\n')
      expect(hintLineAt(state, true), name).to.equal(null)
      const view = new EditorView({ state, parent: document.body })
      expect(openPromptOnSpace(view), name).to.equal(false)
      expect(view.state.field(inlinePopupField), name).to.equal(null)
      view.destroy()
    }
    for (const name of ['a.tex', 'a.typ', 'a.Rnw']) {
      const state = stateOf(name, 'first line\n|\n')
      expect(hintLineAt(state, true), name).to.equal(state.selection.main.head)
    }
  })

  it('Shift+Space sends the prompt of the file format', async function () {
    const settings = {
      type: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'k',
      model: 'claude',
    } as const
    writeSettings(settings)
    writeFastSettings(settings)
    customLocalStorage.setItem('ai-assist:consent', true)
    fetchMock.post(CHAT, {
      body:
        [{ type: 'text', text: 'return x' }, { type: 'done' }]
          .map(c => JSON.stringify(c))
          .join('\n') + '\n',
      headers: { 'Content-Type': 'application/x-ndjson' },
    })
    const view = new EditorView({
      state: stateOf('a.py', 'def identity(x):\n    '),
      parent: document.body,
    })
    expect(completeAtCursor(view)).to.equal(true)
    await waitFor(() =>
      expect(view.state.field(suggestionField)?.status).to.equal('ready')
    )
    expect(view.state.field(suggestionField)?.text).to.equal('return x')
    const body = String(fetchMock.callHistory.calls(CHAT)[0].options.body)
    expect(body).to.include('Python code editor')
    expect(body).not.to.include('LaTeX editor')
    view.destroy()
  })
  it('adds no space after an opening mark or inside a contraction', function () {
    const text = (before: string, reply: string, part = 'prose') =>
      cleanPlain(reply, true, {
        format: 'markdown',
        kind: part === 'prose' ? 'prose' : 'code',
        part: part as 'prose' | 'fence',
        before,
        after: '',
      }).text
    expect(text('See the `', 'code` here')).to.equal('code` here')
    expect(text('He said "', 'no"')).to.equal('no"')
    expect(text("the author'", 's view')).to.equal('s view')
    expect(text('He said "no"', 'twice')).to.equal(' twice')
    expect(text('```python\nx = 1\n', '```\n\nText', 'fence')).to.equal('')
  })


  describe('in code, after a finished statement', function () {
    const code = (before: string, reply: string, done = true, after = '') =>
      cleanPlain(reply, done, {
        format: 'code',
        kind: 'code',
        before,
        after,
      }).text

    it('starts a new line at the same indentation', function () {
      expect(code('total = sum(values)', 'return total')).to.equal(
        '\nreturn total'
      )
      expect(
        code('def f(v):\n    total = sum(v)', '    return total')
      ).to.equal('\n    return total')
      expect(code('def f(v):\n    total = 0', 'return total')).to.equal(
        '\n    return total'
      )
      expect(code('x <- c(1, 2)', 'mean(x)')).to.equal('\nmean(x)')
      expect(code('name = "a"', 'other = 2')).to.equal('\nother = 2')
    })

    it('goes one level deeper after a colon', function () {
      expect(code('def f(a):', 'return a')).to.equal('\n    return a')
      expect(code('for v in vs:\n  if v:', 'n += 1')).to.equal('\n    n += 1')
      expect(code('def f(a):', '\nreturn a')).to.equal('\n    return a')
      expect(code('def f(a):', '\n    return a')).to.equal('\n    return a')
    })

    it('completes a half-written or open line where it is', function () {
      expect(code('total = su', 'm(values)')).to.equal('m(values)')
      expect(code('pri', 'nt(total)')).to.equal('nt(total)')
      expect(code('total = a +', ' b')).to.equal(' b')
      expect(code('total = sum(', 'values)')).to.equal('values)')
      expect(code('name = "a', 'b"')).to.equal('b"')
      expect(code('x = f(a)', ' if a else 0')).to.equal(' if a else 0')
      expect(code('x = f(a)', '.strip()')).to.equal('.strip()')
      expect(code('values = x[1:', 'return')).to.equal('return')
      expect(code('# Sum the', ' values')).to.equal(' values')
      expect(code('total = sum(v)', 'return', true, ' # x')).to.equal('return')
    })

    it('holds a first word until it can be told apart', function () {
      expect(code('total = sum(values)', 'retu', false)).to.equal('')
      expect(code('total = sum(values)', 'return ', false)).to.equal(
        '\nreturn '
      )
    })

    it('tells the model when to start a new line', function () {
      expect(
        request('a.py', 'total = sum(values)|').content
      ).to.include('start your reply with a line break')
      expect(request('a.py', 'def f():|').content).to.include(
        'one level deeper'
      )
      expect(request('a.py', 'total = sum(|').content).not.to.include(
        'line break'
      )
    })
  })

  it('writes no second comma in BibTeX', function () {
    const bib = (before: string, reply: string, after = '') =>
      cleanPlain(reply, true, { format: 'bib', kind: 'code', before, after })
        .text
    const entry = '@book{k,\n  title = {A},'
    // The comma is before the cursor
    expect(bib(entry, ',\n  year = {}', '\n}')).to.equal('\n  year = {}')
    expect(bib(`${entry}\n  `, ', year = {}', '\n}')).to.equal('year = {}')
    // The comma is after the cursor
    const open = '@book{k,\n  title = {A'
    expect(bib(open, ' B},', '},\n}')).to.equal(' B')
    expect(bib(open, ' B},\n', '},\n}')).to.equal(' B')
    expect(bib(open, ' B},', '}\n}')).to.equal(' B')
    expect(bib(open, ' B},\n  year = {2020},', '},\n}')).to.equal(' B')
    expect(bib('@book{k,\n  title = {A}', ',\n', ',\n}')).to.equal('')
    expect(bib(open, ' {B}},', '},\n}')).to.equal(' {B}')
    // Nothing follows: the reply brings its own
    expect(bib(open, ' B},', '\n}')).to.equal(' B},')
  })
})
