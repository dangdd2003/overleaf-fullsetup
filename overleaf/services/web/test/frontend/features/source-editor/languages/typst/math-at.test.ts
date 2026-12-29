import { Text } from '@codemirror/state'
import { expect } from 'chai'
import { typstMathAt } from '../../../../../../frontend/js/features/source-editor/languages/typst/math/math-at'

// `|` is the cursor
const at = (doc: string) => {
  const pos = doc.indexOf('|')
  const text = doc.slice(0, pos) + doc.slice(pos + 1)
  const found = typstMathAt(Text.of(text.split('\n')), pos)
  return found && [found.source, found.display]
}

describe('Typst equation at the cursor', function () {
  it('finds inline and display equations', function () {
    expect(at('a $x|^2$ b')).to.deep.equal(['x^2', false])
    expect(at('a $|x$')).to.deep.equal(['x', false])
    expect(at('a $x|$')).to.deep.equal(['x', false])
    expect(at('$\n  a \\\n\n  b|\n$')).to.deep.equal([
      '\n  a \\\n\n  b\n',
      true,
    ])
  })

  it('takes the innermost of nested ones', function () {
    expect(at('$a #box[$b|$]$')).to.deep.equal(['b', false])
    expect(at('$a| #box[$b$]$')).to.deep.equal(['a #box[$b$]', false])
  })

  it('is not fooled by other dollar signs', function () {
    for (const doc of [
      'a $x$ |b',
      '\\$ a| \\$',
      '`$a|$`',
      '// $a|$',
      '#"$a|$"',
      '$a|',
    ]) {
      expect(at(doc), doc).to.equal(null)
    }
    expect(at('$ "$" + a| $')).to.deep.equal([' "$" + a ', true])
  })

  it('reads on from the unchanged lines of the document before', function () {
    const lines = Array.from({ length: 450 }, (_, i) => `text $a_${i}$`)
    const sourceAt = (list: string[], number: number) => {
      const doc = Text.of(list)
      return typstMathAt(doc, doc.line(number).to - 1)?.source
    }
    expect(sourceAt(lines, 420)).to.equal('a_419')
    expect(sourceAt(lines, 150)).to.equal('a_149')
    const changed = [...lines]
    changed[250] = 'text $b$'
    expect(sourceAt(changed, 251)).to.equal('b')
    expect(sourceAt(changed, 420)).to.equal('a_419')
    // an equation opened far above now takes in what follows
    changed[0] = '$'
    changed[1] = 'x'
    expect(sourceAt(changed, 2)).to.equal('\nx\ntext ')
  })
})
