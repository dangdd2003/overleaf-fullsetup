import { expect } from 'chai'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { typst } from '@/features/source-editor/languages/typst'
import {
  ChatChunk,
  ChatRequest,
} from '../../../../frontend/js/features/ai-assist/providers/types'
import {
  cursorWhere,
  findPassage,
} from '../../../../frontend/js/features/ai-assist/equation/context'
import {
  buildResult,
  EquationFacts,
  generateEquation,
} from '../../../../frontend/js/features/ai-assist/equation/generate'
import generator from '../../../../frontend/js/features/ai-assist/equation/math-generator'
import { parseEquationReply } from '../../../../frontend/js/features/ai-assist/equation/parse-output'
import {
  equationExtension,
  equationField,
} from '../../../../frontend/js/features/ai-assist/equation/session'

import {
  numbersEquations,
  typstNames,
} from '../../../../frontend/js/features/ai-assist/equation/typst'

// | marks the cursor
function at(text: string) {
  const pos = text.indexOf('|')
  const doc = text.slice(0, pos) + text.slice(pos + 1)
  const state = EditorState.create({ doc, extensions: typst() })
  return { state, doc, pos, where: cursorWhere(state, pos) }
}

const facts: EquationFacts = {
  where: { kind: 'text', container: 'text', from: 0, to: 999 },
  before: 'Energy is',
  selection: '',
  after: ' where m is mass.',
  indent: '',
  labels: new Set(['eq:energy']),
  parenInline: false,
  loaded: new Set(),
  docClass: null,
  typst: true,
  numbering: true,
}

const reply = (
  body: string,
  form = 'display',
  passage = 'Energy is<equation/> where $m$ is mass.'
) =>
  `<equation form="${form}" label="eq:energy">${body}</equation>\n<passage>${passage}</passage>`

function result(raw: string, extra: Partial<EquationFacts> = {}) {
  const parsed = parseEquationReply(raw, true)
  if (parsed.kind !== 'equation') throw new Error('expected an equation')
  const built = buildResult(parsed, raw, { ...facts, ...extra })
  if (built.kind !== 'equation') throw new Error('expected a result')
  return built
}

describe('equation: Typst', function () {
  it('opens in a .typ file', function () {
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Text',
        extensions: [typst(), equationExtension()],
      }),
    })
    generator.open(view)
    expect(view.state.field(equationField)).not.to.equal(null)
    view.destroy()
  })

  it('tells where the cursor is', function () {
    expect(at('Some |text').where).to.include({ container: 'text' })
    expect(at('= A |title').where).to.include({ container: 'heading' })
    expect(at('#figure(x, caption: [A |b])').where).to.include({
      container: 'caption',
    })
    expect(at('#table(columns: 2, [a|], [])').where).to.include({
      container: 'cell',
    })
    expect(at('a $x + |$ b').where).to.include({ math: 'inline' })
    expect(at('$ x + | $').where).to.include({ math: 'display' })
    for (const text of ['// a |', '`a |`', '#let x = |', '"in |text"']) {
      const { where } = at(text)
      expect(where.kind, text).to.equal(
        text.startsWith('"') ? 'text' : 'refused'
      )
    }
  })

  it('takes the sentence around the cursor, inside its block', function () {
    const passageOf = (text: string) => {
      const { doc, pos, where } = at(text)
      const parts = findPassage(doc, { from: pos, to: pos }, where, true)
      return doc.slice(parts.from, parts.to)
    }
    expect(
      passageOf('= Title\nOne. The energy of it| is large. Two.\n\nNext.')
    ).to.include('The energy of it is large.')
    expect(passageOf('= Title\nThe energy|\n')).to.equal('The energy')
    expect(passageOf('- first item\n- the sum| of it\n- last')).to.equal(
      'the sum of it'
    )
    expect(passageOf('#block[the sum| here] after')).to.equal('the sum here')
    expect(passageOf('#let a = (\n  1,\n)\nThe sum| // note')).to.equal(
      'The sum'
    )
  })

  it('writes display math with a label where equations are numbered', function () {
    const built = result(reply('$E = m c^2$'))
    expect(built.wrapped).to.equal('$ E = m c^2 $ <eq:energy-2>')
    expect(built.withEdits).to.equal(
      `Energy is\n${built.wrapped}\nwhere $m$ is mass.`
    )
    expect(built.packages).to.deep.equal([])
    expect(result(reply('E = m c^2'), { numbering: false }).wrapped).to.equal(
      '$ E = m c^2 $'
    )
  })

  it('knows whether equations are numbered', function () {
    expect(numbersEquations('#set math.equation(numbering: "(1)")')).to.be.true
    for (const doc of [
      '',
      '#set math.equation(numbering: none)',
      '#set math.equation(numbering:none)',
      '// #set math.equation(numbering: "(1)")',
    ]) {
      expect(numbersEquations(doc), doc).to.be.false
    }
  })

  it('writes inline, multi-line and bare math', function () {
    expect(result(reply('x_i', 'inline')).wrapped).to.equal('$x_i$')
    expect(result(reply('a &= b \\\n&= c', 'align')).wrapped).to.equal(
      '$\n  a &= b \\\n  &= c\n$ <eq:energy-2>'
    )
    expect(
      result(reply('y^2', 'body'), {
        where: { kind: 'math', math: 'inline', from: 0, to: 9 },
      }).wrapped
    ).to.equal('y^2')
  })

  it('refuses edits that drop a reference', function () {
    const built = result(reply('x', 'inline', 'Energy<equation/>'), {
      before: 'Energy @einstein',
      after: '',
    })
    expect(built.editsSkipped).to.equal(true)
  })

  it('asks for Typst and repairs LaTeX', async function () {
    const requests: ChatRequest[] = []
    const replies = [reply('\\frac{a}{b}'), reply('frac(a, b)')]
    const outcome = await generateEquation({
      messages: [{ role: 'user', content: 'a over b' }],
      facts,
      settings: { type: 'anthropic', baseUrl: '', apiKey: 'k', model: 'm' },
      onProgress: () => {},
      client: {
        async *streamChat(request: ChatRequest): AsyncGenerator<ChatChunk> {
          requests.push(request)
          yield { type: 'text', text: replies[requests.length - 1] }
        },
      },
      checkMath: async () => {
        throw new Error('MathJax does not read Typst')
      },
    })
    expect(requests[0].system).to.include('You write the Typst')
    expect(requests).to.have.length(2)
    expect(outcome).to.include({ body: 'frac(a, b)' })
  })
})

describe('equation: Typst names', function () {
  const run = async (body: string, doc = '') => {
    const calls: ChatRequest[] = []
    const client = async function* (request: ChatRequest) {
      calls.push(request)
      yield { type: 'text', text: reply(body) } as ChatChunk
    }
    const outcome = await generateEquation({
      messages: [{ role: 'user', content: 'x' }],
      facts: { ...facts, names: typstNames(doc) },
      settings: {
        type: 'anthropic',
        baseUrl: '',
        apiKey: 'k',
        model: 'm',
        maxOutputTokens: 16384,
      },
      client: { streamChat: client },
      onProgress: () => {},
    })
    if (outcome.kind !== 'equation') throw new Error('expected a result')
    return { calls: calls.length, warnings: outcome.warnings }
  }

  it('repairs, then warns about, letters written together', async function () {
    const { calls, warnings } = await run('x = sqrt(b^2 - 4ac) / (2a)')
    expect(calls).to.equal(2)
    const warning = warnings.find(warning => warning.kind === 'problem')
    expect(warning?.message).to.include('ac')
  })

  it('accepts what Typst knows', async function () {
    const body = [
      'sum_(i=1)^n alpha_i arrow.r.long sin x thin dif t quad "if ac"',
      'mat(delim: "[", row-gap: #1em, 1; 2) #text(fill: red)[ab]',
      'cases(reverse: #true, bb(R), sym.pi, math.abs(x), op("ab"))',
    ].join(' ')
    expect((await run(body)).calls).to.equal(1)
  })

  it('accepts names the document defines or imports', async function () {
    const doc = [
      '#let Re = math.op("Re")',
      '#let (ab, cd) = (1, 2)',
      '#import "lib.typ": ef, gh as ij',
      '#import "@preview/physica:0.9.3"',
    ].join('\n')
    expect((await run('Re ab cd ef ij physica.dv', doc)).calls).to.equal(1)
    expect((await run('gh', doc)).calls).to.equal(2)
  })

  it('only warns when the document imports everything', async function () {
    const { calls, warnings } = await run(
      'va(x) + ab',
      '#import "@preview/physica:0.9.3": *'
    )
    expect(calls).to.equal(1)
    const kinds = warnings.map(warning => warning.kind)
    expect(kinds).to.include('math').and.not.include('problem')
  })
})
