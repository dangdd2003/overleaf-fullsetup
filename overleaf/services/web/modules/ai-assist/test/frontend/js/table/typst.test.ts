import { expect } from 'chai'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { typst } from '@/features/source-editor/languages/typst'
import {
  selectionKind,
  tableWhere,
} from '../../../../frontend/js/features/ai-assist/table/context'
import {
  previewLatex,
  tableOutcomeOf,
  TableFacts,
  tableProblems,
} from '../../../../frontend/js/features/ai-assist/table/generate'
import { tableHabits } from '../../../../frontend/js/features/ai-assist/table/hints'
import { parseTableReply } from '../../../../frontend/js/features/ai-assist/table/parse-output'
import generator from '../../../../frontend/js/features/ai-assist/table/table-generator'
import {
  tableExtension,
  tableField,
} from '../../../../frontend/js/features/ai-assist/table/session'
import { givenValues } from '../../../../frontend/js/features/ai-assist/table/values'
import { typstTableProblems } from '../../../../frontend/js/features/ai-assist/table/typst'

// | marks the cursor
function where(text: string) {
  const pos = text.indexOf('|')
  const doc = text.slice(0, pos) + text.slice(pos + 1)
  const state = EditorState.create({ doc, extensions: typst() })
  return tableWhere(state, { from: pos, to: pos })
}

const facts: TableFacts = {
  where: { kind: 'float' },
  habits: tableHabits('', new Set(), new Set()),
  labels: new Set(['tab:a']),
  keepLabel: null,
  loaded: new Set(),
  docClass: null,
  colorReady: false,
  around: { lineBefore: '', lineAfter: '', indent: '' },
  values: [],
  typst: true,
}

const BODY = 'table(\n  columns: 2,\n  [A], [91.20],\n)'
const reply = (body = BODY, float = 'true') =>
  `<table label="tab:a" float="${float}">\n<caption>Accuracy.</caption>\n<body>\n${body}\n</body>\n</table>`

function result(raw: string, extra: Partial<TableFacts> = {}) {
  const outcome = tableOutcomeOf(raw, { ...facts, ...extra })
  if (outcome.kind !== 'table') throw new Error('expected a table')
  return outcome
}

const FIGURE =
  '#figure(\n  table(\n    columns: 2,\n    [A], [91.20],\n  ),\n  caption: [Accuracy.],\n) <tab:a-2>'

describe('table: Typst', function () {
  it('opens in a .typ file', function () {
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Text',
        extensions: [typst(), tableExtension()],
      }),
    })
    generator.open(view)
    expect(view.state.field(tableField)).not.to.equal(null)
    view.destroy()
  })

  it('tells where a table can go', function () {
    expect(where('Text\n|')).to.deep.equal({ kind: 'float' })
    expect(where('#figure(\n  |\n)')).to.include({ kind: 'inner', code: true })
    expect(where('#figure([|])')).to.include({ kind: 'inner', code: false })
    expect(where('#table(\n  [|],\n)')).to.include({ reason: 'table' })
    for (const text of ['$ | $', '// |', '#let x = |']) {
      expect(where(text), text).to.include({ reason: 'here' })
    }
  })

  it('goes in a figure only where its body can be', function () {
    for (const [text, comma] of [
      ['#figure(\n  |\n  caption: [a, b],\n)', true],
      ['#figure(caption: [a, b], |)', false],
      ['#figure(kind: "a, b", |, caption: [c])', false],
    ] as const) {
      expect(where(text), text).to.include({ kind: 'inner', code: true, comma })
    }
    for (const text of [
      '#figure(image("a.svg"), |)',
      '#figure(image("a.svg"), |caption: [c])',
      '#figure(|image("a.svg"))',
      '#figure(image(|))',
      '#figure(caption: [c|])',
      '#figure(caption: |)',
    ]) {
      expect(where(text), text).to.include({ reason: 'here' })
    }
  })

  it('knows a selected table and its values', function () {
    expect(selectionKind(FIGURE, true)).to.equal('table')
    expect(selectionKind('Some prose.', true)).to.equal('text')
    expect(givenValues('', { kind: 'table', text: FIGURE }, true)).to.include(
      '91.20'
    )
  })

  it('writes a figure with a free label, and previews it as source', function () {
    const built = result(reply())
    expect(built.latex).to.equal(FIGURE)
    expect(built).to.include({ label: 'tab:a-2', columns: 2, rows: null })
    expect(built.packages).to.deep.equal([])
    expect(previewLatex(parseTableReply(reply(), true, true), facts)).to.equal(
      FIGURE.replace('a-2', 'a')
    )
  })

  it('writes the table alone without a float or inside a figure', function () {
    expect(result(reply(BODY, 'false')).latex).to.equal(`#${BODY}`)
    const inner = (code: boolean) =>
      result(reply(`#${BODY}`), {
        where: { kind: 'inner', hasCaption: true, code },
      })
    expect(inner(true).latex).to.equal(BODY)
    expect(inner(false).latex).to.equal(`#${BODY}`)
    expect(inner(false).label).to.equal(null)
    const before = result(reply(), {
      where: { kind: 'inner', hasCaption: true, code: true, comma: true },
    })
    expect(before.latex).to.equal(`${BODY},`)
  })

  it('reads a reply without the tags', function () {
    const built = result(
      '```typst\n#figure(\n  table(columns: 1, [a (b)]),\n  caption: [C],\n) <tab:x>\n```'
    )
    expect(built.latex).to.equal(
      '#figure(\n  table(columns: 1, [a (b)]),\n  caption: [C],\n) <tab:x>'
    )
  })

  it('takes the table itself from a reply without the tags', function () {
    for (const [raw, latex] of [
      [
        'Here is the table (3 columns):\n\n#table(columns: 1, [a])',
        '#table(columns: 1, [a])',
      ],
      [
        '```typst\n#set table(stroke: none)\n#table(columns: 1, [a])\n```',
        '#table(columns: 1, [a])',
      ],
      [
        '#figure(table(columns: 1, [a]), caption: [Values [ms] of x])',
        '#figure(\n  table(columns: 1, [a]),\n  caption: [Values [ms] of x],\n)',
      ],
    ]) {
      expect(result(raw).latex).to.equal(latex)
    }
  })

  it('finds a caption that would not compile', function () {
    const withCaption = (caption: string) =>
      tableProblems(reply().replace('Accuracy.', caption), facts)
    expect(withCaption('Cost in \\$ of *x* $a$ @b [c]')).to.deep.equal([])
    for (const caption of [
      'Cost in $ per unit',
      'Results] #panic("x") [',
      'a], kind: [b',
    ]) {
      expect(withCaption(caption), caption).not.to.deep.equal([])
    }
  })

  it('finds what would not compile', function () {
    expect(tableProblems(reply(), facts)).to.deep.equal([])
    for (const body of [
      '\\begin{tabular}{l}a\\end{tabular}',
      'table(columns: 1, [a)',
      'table(columns: 1, [$a])',
      'table([a]], [b])',
    ]) {
      expect(tableProblems(reply(body), facts), body).not.to.deep.equal([])
    }
  })
})

describe('table: Typst cell count', function () {
  const problems = (...args: string[]) =>
    typstTableProblems(`table(\n${args.join('\n')}\n)`, null)

  it('reports cells that do not fill the rows', function () {
    expect(
      problems(
        'columns: 2,',
        'table.header([Model], [Accuracy]),',
        '[A, 91], [B, 93], [C, 95],'
      )
    ).to.have.length(1)
  })

  it('reports a header that does not fill its row', function () {
    expect(
      problems('columns: 3,', 'table.header([A], [B]),', '[1], [2], [3], [4],')
    ).to.have.length(1)
  })

  it('reports missing columns when a row has several cells', function () {
    expect(problems('[A], [1],', '[B], [2],')).to.have.length(1)
    expect(problems('table.header([A], [B]),', '[1],')).to.have.length(1)
    expect(problems('[A],', '[B],')).to.deep.equal([])
  })

  it('counts spans, header and footer, and ignores lines', function () {
    expect(
      problems(
        'columns: (auto, 1fr, 1fr),',
        'align: (left, right, right),',
        'table.header([A], table.cell(colspan: 2)[B, C]),',
        'table.hline(),',
        'table.cell(rowspan: 2, [x]), [1], [2],',
        '[3], [4], // two, more',
        'table.vline(x: 1),',
        'table.footer([t], [u], [v]),'
      )
    ).to.deep.equal([])
  })

  it('does not check what it cannot count', function () {
    expect(problems('columns: 2,', '..data,', '[a],')).to.deep.equal([])
    expect(problems('columns: cols,', '[a],')).to.deep.equal([])
    expect(problems('columns: (1fr,) * 3,', '[a],')).to.deep.equal([])
  })
})
