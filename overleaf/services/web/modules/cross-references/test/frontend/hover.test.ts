import { expect } from 'chai'
import sinon from 'sinon'
import fetchMock from 'fetch-mock'
import { waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import * as mathJax from '@/features/mathjax/load-mathjax'
import { LaTeXLanguage } from '@/features/source-editor/languages/latex/latex-language'
import { referenceCard } from '../../frontend/js/extension/hover'

const DOC =
  'See \\ref{eq:a} and \\cite{knuth} or \\ref{sec:b}. \\label{eq:a} \\foo'

const ROUTE = 'express:/project/p1/cross-references/target'

describe('cross-references: hover card', function () {
  let view: EditorView
  let rename: sinon.SinonSpy
  let findUsages: sinon.SinonSpy
  let open: sinon.SinonSpy
  let canRename: boolean

  beforeEach(function () {
    canRename = true
    rename = sinon.spy()
    findUsages = sinon.spy()
    open = sinon.spy()
    view = new EditorView({
      doc: DOC,
      extensions: [LaTeXLanguage],
      parent: document.body,
    })
  })

  afterEach(function () {
    view.destroy()
    fetchMock.removeRoutes().clearHistory()
    sinon.restore()
  })

  function hover() {
    const { find, load } = referenceCard({
      projectId: 'p1',
      docId: 'd1',
      path: 'main.tex',
      canRename: () => canRename,
      rename,
      findUsages,
      open,
      t: () => ((key: string) => key) as any,
    })
    return async (text: string) => {
      const name = find(view.state, DOC.indexOf(text) + 1)
      return name && (await load(name))
    }
  }

  async function card(text: string) {
    const content = await hover()(text)
    expect(content).not.to.equal(null)
    const { elements, note = '', actions = [] } = content!()
    const dom = document.createElement('div')
    dom.append(...elements, note)
    for (const { label, run } of actions) {
      const button = document.createElement('button')
      button.ariaLabel = label
      button.addEventListener('click', run)
      dom.append(button)
    }
    return dom
  }

  function answer(target: object | null) {
    fetchMock.get(ROUTE, { target })
  }

  const label = { type: 'label', name: 'sec:b', path: 'a/b.tex', line: 7 }

  for (const kind of ['figure', 'table', 'section', 'other']) {
    it(`shows the title and place of a ${kind}, as text`, async function () {
      answer({ ...label, kind, title: '<img src=x> & <b>bold</b>' })
      const dom = await card('sec:b')
      expect(dom.textContent).to.contain('<img src=x> & <b>bold</b>')
      expect(dom.textContent).to.contain('a/b.tex:7')
      expect(dom.querySelector('img, b')).to.equal(null)
    })
  }

  it('asks for the type and name', async function () {
    answer(null)
    await hover()('knuth')
    const url = new URL(fetchMock.callHistory.calls()[0].url)
    expect(url.search).to.equal('?type=citation&name=knuth&doc_id=d1')
  })

  it('shows author, title and year of a citation, as text', async function () {
    answer({
      type: 'citation',
      name: 'knuth',
      path: 'refs.bib',
      line: 1,
      author: '<i>Knuth</i>',
      title: 'The TeXbook',
      year: '1984',
    })
    const dom = await card('knuth')
    expect(dom.textContent).to.contain('<i>Knuth</i>')
    expect(dom.textContent).to.contain('The TeXbook')
    expect(dom.textContent).to.contain('1984')
    expect(dom.querySelector('i')).to.equal(null)
  })

  const equation = {
    ...label,
    name: 'eq:a',
    kind: 'equation',
    math: '\\begin{equation}\\R\\end{equation}',
    definitions: '\\newcommand{\\R}{x}',
  }

  function stubMathJax(node: HTMLElement) {
    const tex2svgPromise = sinon.stub().resolves(node)
    sinon.stub(mathJax, 'loadMathJax').resolves({
      texReset: () => {},
      getMetricsFor: () => ({}),
      tex2svgPromise,
    } as any)
    return tex2svgPromise
  }

  it('typesets an equation after its definitions', async function () {
    const rendered = document.createElement('mjx-container')
    const tex2svgPromise = stubMathJax(rendered)
    answer(equation)
    const dom = await card('eq:a')
    const math = dom.querySelector<HTMLElement>('.cross-references-equation')!
    expect(math.style.opacity).to.equal('0')
    await waitFor(() => expect(math.style.opacity).to.equal('1'))
    expect(math.contains(rendered)).to.equal(true)
    expect(tex2svgPromise.args.map(([tex]) => tex)).to.deep.equal([
      equation.definitions,
      equation.math,
    ])
    expect(dom.textContent).to.contain('a/b.tex:7')
  })

  it('keeps the source when the equation fails to typeset', async function () {
    const rendered = document.createElement('mjx-container')
    rendered.innerHTML = '<span data-mjx-error="bad"></span>'
    const tex2svgPromise = stubMathJax(rendered)
    answer(equation)
    const dom = await card('eq:a')
    await waitFor(() => expect(tex2svgPromise).to.have.been.calledTwice)
    await waitFor(() => {
      const source = dom.querySelector<HTMLElement>('.cross-references-source')
      expect(source?.style.opacity).to.equal('1')
    })
    expect(dom.textContent).to.contain(equation.math)
    expect(dom.contains(rendered)).to.equal(false)
  })

  it('says so when there is no target', async function () {
    answer(null)
    const dom = await card('sec:b')
    expect(dom.textContent).to.equal('undefined_reference_name')
    expect((await card('knuth')).textContent).to.equal(
      'undefined_citation_name'
    )
    expect(dom.querySelector('button')).to.equal(null)
  })

  it('shows no card when the request fails, and asks again', async function () {
    fetchMock.get(ROUTE, 500)
    const at = hover()
    expect(await at('sec:b')).to.equal(null)
    expect(await at('sec:b')).to.equal(null)
    expect(fetchMock.callHistory.calls()).to.have.length(2)
  })

  it('asks once while the pointer moves over a name', async function () {
    answer({ ...label, kind: 'section' })
    const at = hover()
    await Promise.all([at('sec:b'), at('sec:b')])
    await at('sec:b')
    expect(fetchMock.callHistory.calls()).to.have.length(1)
  })

  it('aborts a request that is no longer needed', async function () {
    answer(null)
    const at = hover()
    const first = at('sec:b')
    const second = at('knuth')
    await Promise.all([first, second])
    const [{ options: one }, { options: two }] = fetchMock.callHistory.calls()
    expect(one.signal!.aborted).to.equal(true)
    expect(two.signal!.aborted).to.equal(false)
  })

  it('asks nothing for labels and macros', async function () {
    const at = hover()
    expect(await at('\\foo')).to.equal(null)
    expect(await at('eq:a} \\foo')).to.equal(null)
    expect(fetchMock.callHistory.calls()).to.have.length(0)
  })

  const buttons = (dom: HTMLElement) =>
    new Map(
      [...dom.querySelectorAll('button')].map(button => [
        button.ariaLabel,
        button,
      ])
    )

  it('opens the target and finds usages', async function () {
    const target = { ...label, column: 3, kind: 'section' }
    answer(target)
    const actions = buttons(await card('sec:b'))
    actions.get('open_target')!.click()
    expect(open).to.have.been.calledWithMatch({
      path: 'a/b.tex',
      line: 7,
      column: 3,
    })
    actions.get('find_usages')!.click()
    expect(findUsages).to.have.been.calledWithMatch({
      type: 'label',
      name: 'sec:b',
    })
  })

  it('shows the text of a target without a title', async function () {
    answer({ ...label, kind: 'other', text: 'Let <b>x</b> be' })
    const dom = await card('sec:b')
    expect(dom.textContent).to.contain('Let <b>x</b> be')
  })

  it('offers to rename to those who can edit', async function () {
    answer({ ...label, kind: 'section' })
    const button = buttons(await card('sec:b')).get('rename')!
    button.click()
    expect(rename).to.have.been.calledWithMatch({
      type: 'label',
      name: 'sec:b',
    })
  })

  it('offers viewers no rename', async function () {
    canRename = false
    answer({ ...label, kind: 'section' })
    const names = [...buttons(await card('sec:b')).keys()]
    expect(names).to.deep.equal(['open_target', 'find_usages'])
  })
})
