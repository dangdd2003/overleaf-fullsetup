import { expect } from 'chai'
import { fonts } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/fonts'
import { library } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/library'
import { mathLibrary } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/math'
import { methods } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/methods'
import { packages } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/packages'
import { rawLanguages } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/raw-languages'
import { TypstName } from '../../../../../../frontend/js/features/source-editor/languages/typst/completions/data/types'

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/

const duplicates = (names: string[]) =>
  names.filter((name, i) => names.indexOf(name) !== i)

// What is wrong in a list of names and in everything below it
function problems(list: TypstName[], prefix: string): string[] {
  return [
    ...duplicates(list.map(entry => entry.name)).map(
      name => `${prefix}${name} twice`
    ),
    ...list.flatMap(({ name, params = [], members }) => {
      const path = prefix + name
      const names = params.map(param => param.name)
      return [
        ...[name, ...names]
          .filter(n => !IDENTIFIER.test(n))
          .map(n => `${path}: ${n} is no identifier`),
        ...duplicates(names).map(n => `${path}: parameter ${n} twice`),
        // math is the list of math itself
        ...(members && members !== mathLibrary
          ? problems(members, `${path}.`)
          : []),
      ]
    }),
  ]
}

describe('Typst completion data', function () {
  it('has well-formed names and parameters', function () {
    const lists = { '': library, 'math.': mathLibrary, ...methods }
    for (const [prefix, list] of Object.entries(lists)) {
      expect(problems(list, prefix)).to.deep.equal([])
    }
  })

  it('lists packages, raw languages and fonts once', function () {
    expect(duplicates(packages.map(p => p.name))).to.deep.equal([])
    expect(duplicates(rawLanguages)).to.deep.equal([])
    expect(duplicates(fonts)).to.deep.equal([])
    for (const { name, version } of packages) {
      expect(name).to.match(IDENTIFIER)
      expect(version).to.match(/^\d+\.\d+\.\d+$/)
    }
  })
})
