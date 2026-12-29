import { expect } from 'chai'
import { getReferencesTool } from '../../../../frontend/js/features/ai-assist/agent/tools/get-references'
import { createFakeHandle } from './helpers/fake-handle'

describe('get_references', function () {
  it('names its filter after the field it filters', function () {
    const props = (getReferencesTool.spec.parameters as any).properties
    expect(props).to.have.property('unresolvedOnly')
    expect(props).to.not.have.property('undefinedOnly')
  })

  it('documents a closed enum for kind', function () {
    const props = (getReferencesTool.spec.parameters as any).properties
    expect(props.kind.enum).to.deep.equal([
      'labels',
      'refs',
      'citations',
      'all',
    ])
  })

  it('cannot change the project', function () {
    expect(getReferencesTool.mutates).to.equal(false)
  })

  it('reports whether each reference resolves', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.tex': '\\label{a}\n\\ref{a}\n\\ref{missing}\n' },
    })
    const result: any = await getReferencesTool.execute({}, handle)
    const missing = result.refs.find((r: any) => r.key === 'missing')
    expect(missing.resolved).to.equal(false)
  })

  it('lists uncited keys and unused labels, honouring nocite', async function () {
    const run = async (body: string) => {
      const { handle } = createFakeHandle({
        docs: {
          'main.tex': body,
          'refs.bib': '@book{a,\n}\n@book{b,\n}\n@book{c,\n}\n',
        },
      })
      return (await getReferencesTool.execute({}, handle)) as any
    }
    const some = await run('\\label{x}\\label{y}\\ref{x}\\cite{a}\\nocite{b}')
    expect(some.uncitedBibKeys).to.deep.equal(['c'])
    expect(some.unusedLabels).to.deep.equal(['y'])
    expect((await run('\\nocite{*}')).uncitedBibKeys).to.deep.equal([])
  })

  it('returns only unresolved entries when asked', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.tex': '\\label{a}\n\\ref{a}\n\\ref{missing}\n' },
    })
    const result: any = await getReferencesTool.execute(
      { unresolvedOnly: true },
      handle
    )
    expect(result.refs.every((r: any) => !r.resolved)).to.equal(true)
  })

  it('surfaces duplicate labels', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.tex': '\\label{dup}\nx\n\\label{dup}\n' },
    })
    const result: any = await getReferencesTool.execute({}, handle)
    expect(result.duplicateLabels).to.include('dup')
  })

  it('renders human-readable text representations', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.tex': '\\label{a}\n' },
    })
    const result: any = await getReferencesTool.execute({}, handle)
    expect(getReferencesTool.render!(result)).to.include('label a')
  })

  it('prints a Typst reference as @key', async function () {
    const { handle } = createFakeHandle({
      docs: { 'main.typ': '= A <a>\nSee @a and @gone.' },
    })
    const result: any = await getReferencesTool.execute({}, handle)
    const text = getReferencesTool.render!(result)
    expect(text).to.include('@a  main.typ:2  ok')
    expect(text).to.include('@gone  main.typ:2  UNRESOLVED')
  })
})
