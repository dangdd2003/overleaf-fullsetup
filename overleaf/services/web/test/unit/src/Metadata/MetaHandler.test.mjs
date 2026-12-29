import { beforeEach, describe, expect, it, vi } from 'vitest'
import sinon from 'sinon'

const modulePath = '../../../../app/src/Features/Metadata/MetaHandler.mjs'

describe('MetaHandler', function () {
  beforeEach(async function (ctx) {
    ctx.projectId = 'someprojectid'
    ctx.docId = 'somedocid'

    ctx.lines = [
      '\\usepackage{ foo, bar }',
      '\\usepackage{baz}',
      'one',
      '\\label{aaa}',
      'two',
      'commented label % \\label{bbb}', // bbb should not be in the returned labels
      '\\label{ccc}%bar', // ccc should be in the returned labels
      '\\label{ddd} % bar', // ddd should be in the returned labels
      '\\label{ e,f,g }', // e,f,g should be in the returned labels
      '\\begin{lstlisting}[label=foo, caption={Test}]', // foo should be in the returned labels
      '\\begin{lstlisting}[label={lst:foo},caption={Test}]', // lst:foo should be in the returned labels
    ]

    ctx.docs = {
      [ctx.docId]: {
        _id: ctx.docId,
        lines: ctx.lines,
      },
    }

    ctx.ProjectEntityHandler = {
      promises: {
        getAllDocs: sinon.stub().resolves(ctx.docs),
        getDoc: sinon.stub().resolves(ctx.docs[ctx.docId]),
        getDocPathByProjectIdAndDocId: sinon.stub().resolves('/main.tex'),
      },
    }

    ctx.DocumentUpdaterHandler = {
      promises: {
        flushDocToMongo: sinon.stub().resolves(),
        flushProjectToMongo: sinon.stub().resolves(),
      },
    }

    ctx.packageMapping = {
      foo: [
        {
          caption: '\\bar',
          snippet: '\\bar',
          meta: 'foo-cmd',
          score: 12,
        },
        {
          caption: '\\bat[]{}',
          snippet: '\\bar[$1]{$2}',
          meta: 'foo-cmd',
          score: 10,
        },
      ],
      baz: [
        {
          caption: '\\longercommandtest{}',
          snippet: '\\longercommandtest{$1}',
          meta: 'baz-cmd',
          score: 50,
        },
      ],
    }

    vi.doMock(
      '../../../../app/src/Features/Project/ProjectEntityHandler',
      () => ({
        default: ctx.ProjectEntityHandler,
      })
    )

    vi.doMock(
      '../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler',
      () => ({
        default: ctx.DocumentUpdaterHandler,
      })
    )

    vi.doMock('../../../../app/src/Features/Metadata/packageMapping', () => ({
      default: ctx.packageMapping,
    }))

    ctx.MetaHandler = (await import(modulePath)).default
  })

  describe('getMetaForDoc', function () {
    it('should extract all the labels and packages', async function (ctx) {
      const result = await ctx.MetaHandler.promises.getMetaForDoc(
        ctx.projectId,
        ctx.docId
      )

      expect(result).to.deep.equal({
        labels: ['aaa', 'ccc', 'ddd', 'e,f,g', 'foo', 'lst:foo'],
        packages: {
          foo: ctx.packageMapping.foo,
          baz: ctx.packageMapping.baz,
        },
        packageNames: ['foo', 'bar', 'baz'],
        documentClass: null,
      })

      ctx.DocumentUpdaterHandler.promises.flushDocToMongo.should.be.calledWith(
        ctx.projectId,
        ctx.docId
      )

      ctx.ProjectEntityHandler.promises.getDoc.should.be.calledWith(
        ctx.projectId,
        ctx.docId
      )
    })
  })

  it('should find the labels of a Typst file', async function (ctx) {
    ctx.ProjectEntityHandler.promises.getDocPathByProjectIdAndDocId.resolves(
      '/main.typ'
    )
    ctx.ProjectEntityHandler.promises.getDoc.resolves({
      lines: [
        '= Intro <sec:intro>',
        '#image("a.png", width: 80%) <fig-a>',
        '// <old>',
        '/* <a>',
        '<b> */ Text `<c>` and `` <sec:d>',
        '```html',
        '<e>',
        '```',
        '#let tag = "<f>"',
        '5" <i> 6" wide, https://a.org/<g> \\<h>',
        '\\label{latex}',
      ],
    })
    const { labels } = await ctx.MetaHandler.promises.getMetaForDoc(
      ctx.projectId,
      ctx.docId
    )
    expect(labels).to.deep.equal(['sec:intro', 'fig-a', 'sec:d', 'i', 'g'])
  })

  it('should find what a Typst file defines', async function (ctx) {
    ctx.ProjectEntityHandler.promises.getDocPathByProjectIdAndDocId.resolves(
      '/lib/template.typ'
    )
    const definitionsOf = async lines => {
      ctx.ProjectEntityHandler.promises.getDoc.resolves({ lines })
      const { definitions } = await ctx.MetaHandler.promises.getMetaForDoc(
        ctx.projectId,
        ctx.docId
      )
      return definitions
    }
    expect(
      await definitionsOf([
        '#import "other.typ": *',
        '#let accent = rgb("#fff")',
        '#let note(body, title: "a, b)", ..rest) = {',
        '  let inner = 1',
        '}',
        '// #let old = 1',
        '/*',
        '#let gone = 1',
        '*/',
        '```typ',
        '#let shown = 1',
        '```',
        '#let template(',
        '  title: none, // a (comment',
        '  authors: (a: 1, b: (2, 3)),',
        '  (x, y),',
        '  body,',
        ') = body',
        '#let (left-side, key: value, ..others, _) = (1, 2)',
        '#let empty() = []',
        '  #let indented = 1',
        '#letter',
        '#let ünï_1-b = 1',
      ])
    ).to.deep.equal([
      'accent',
      'note(body,title:,rest)',
      'template(title:,authors:,body)',
      'left-side',
      'value',
      'others',
      'empty()',
      'ünï_1-b',
    ])
    expect(
      await definitionsOf(['#let open(a, b', '#let next = 1'])
    ).to.deep.equal(['open(a)', 'next'])
  })

  it('should limit what a Typst file defines', async function (ctx) {
    ctx.ProjectEntityHandler.promises.getDocPathByProjectIdAndDocId.resolves(
      '/a.typ'
    )
    for (const line of ['#let a', '#let a(', '#let (', '#let a(((,']) {
      ctx.ProjectEntityHandler.promises.getDoc.resolves({
        lines: Array(200000).fill(line),
      })
      const start = performance.now()
      const { definitions } = await ctx.MetaHandler.promises.getMetaForDoc(
        ctx.projectId,
        ctx.docId
      )
      expect(definitions.join('').length).to.be.at.most(20100)
      expect(performance.now() - start).to.be.below(2000)
    }
  })

  describe('getAllMetaForProject', function () {
    it('should extract all metadata', async function (ctx) {
      ctx.ProjectEntityHandler.promises.getAllDocs = sinon.stub().resolves({
        doc_one: {
          _id: 'id_one',
          lines: ['one', '\\label{aaa} two', 'three'],
        },
        doc_two: {
          _id: 'id_two',
          lines: ['four'],
        },
        doc_three: {
          _id: 'id_three',
          lines: ['\\label{bbb}', 'five six', 'seven eight \\label{ccc} nine'],
        },
        doc_four: {
          _id: 'id_four',
          lines: [
            '\\usepackage[width=\\textwidth]{baz}',
            '\\usepackage{amsmath}',
          ],
        },
        doc_five: {
          _id: 'id_five',
          lines: [
            '\\usepackage{foo,baz}',
            '\\usepackage[options=foo]{hello}',
            'some text',
            '\\section{this}\\label{sec:intro}',
            'In Section \\ref{sec:intro} we saw',
            'nothing',
          ],
        },
      })

      const result = await ctx.MetaHandler.promises.getAllMetaForProject(
        ctx.projectId
      )

      expect(result).to.deep.equal({
        id_one: {
          labels: ['aaa'],
          packages: {},
          packageNames: [],
          documentClass: null,
        },
        id_two: {
          labels: [],
          packages: {},
          packageNames: [],
          documentClass: null,
        },
        id_three: {
          labels: ['bbb', 'ccc'],
          packages: {},
          packageNames: [],
          documentClass: null,
        },
        id_four: {
          labels: [],
          packages: {
            baz: [
              {
                caption: '\\longercommandtest{}',
                snippet: '\\longercommandtest{$1}',
                meta: 'baz-cmd',
                score: 50,
              },
            ],
          },
          packageNames: ['baz', 'amsmath'],
          documentClass: null,
        },
        id_five: {
          labels: ['sec:intro'],
          packages: {
            foo: [
              {
                caption: '\\bar',
                snippet: '\\bar',
                meta: 'foo-cmd',
                score: 12,
              },
              {
                caption: '\\bat[]{}',
                snippet: '\\bar[$1]{$2}',
                meta: 'foo-cmd',
                score: 10,
              },
            ],
            baz: [
              {
                caption: '\\longercommandtest{}',
                snippet: '\\longercommandtest{$1}',
                meta: 'baz-cmd',
                score: 50,
              },
            ],
          },
          packageNames: ['foo', 'baz', 'hello'],
          documentClass: null,
        },
      })

      ctx.DocumentUpdaterHandler.promises.flushProjectToMongo.should.be.calledWith(
        ctx.projectId
      )

      ctx.ProjectEntityHandler.promises.getAllDocs.should.be.calledWith(
        ctx.projectId
      )
    })
  })
})
