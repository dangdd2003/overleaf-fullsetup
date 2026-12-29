import Path from 'node:path'
import sinon from 'sinon'
import { vi, describe, beforeEach, afterEach, it, expect } from 'vitest'
const MODULE_PATH = Path.join(
  import.meta.dirname,
  '../../../app/js/ConversionManager'
)

const CONVERT_TO_LATEX_CASES = [
  {
    type: 'docx',
    inputFilename: 'input.docx',
    pandocArgs: [
      'pandoc',
      'input.docx',
      '--output',
      'main.tex',
      '--to',
      'latex',
      '--standalone',
      '--extract-media=.',
      '--from',
      'docx+citations',
      '--citeproc',
    ],
  },
  {
    type: 'markdown',
    inputFilename: 'input.md',
    pandocArgs: [
      'pandoc',
      'input.md',
      '--output',
      'main.tex',
      '--to',
      'latex',
      '--standalone',
      '--from',
      'markdown',
    ],
  },
]

const LATEX_TO_DOCUMENT_CASES = [
  {
    type: 'docx',
    extension: 'docx',
    compressOutput: false,
    pandocArgs: outputId => [
      'pandoc',
      './main.tex',
      '--output',
      `${outputId}.docx`,
      '--from',
      'latex',
      '--to',
      'docx',
      '--citeproc',
      '--number-sections',
      '--resource-path=.',
    ],
  },
  {
    type: 'markdown',
    extension: 'md',
    compressOutput: true,
    pandocArgs: outputId => [
      'pandoc',
      './main.tex',
      '--output',
      `${outputId}/main.md`,
      '--from',
      'latex',
      '--to',
      'markdown',
      '--resource-path=.',
      `--extract-media=${outputId}`,
    ],
  },
  {
    type: 'html',
    extension: 'html',
    compressOutput: true,
    pandocArgs: outputId => [
      'pandoc',
      './main.tex',
      '--output',
      `${outputId}/main.html`,
      '--from',
      'latex',
      '--to',
      'html',
      '--standalone',
      '--mathml',
      '--citeproc',
      '--number-sections',
      '--resource-path=.',
      `--extract-media=${outputId}`,
    ],
  },
]

describe('ConversionManager', function () {
  beforeEach(async function (ctx) {
    ctx.CommandRunner = {
      promises: {
        run: sinon.stub().resolves({ stdout: '', stderr: '', exitCode: 0 }),
      },
    }

    ctx.lock = {
      release: sinon.stub(),
    }

    ctx.LockManager = {
      acquire: sinon.stub().returns(ctx.lock),
    }

    ctx.Settings = {
      clsi: { docker: { typstImage: 'mock-typst-image' } },
      pandocImage: 'mock-pandoc-image',
      conversionTimeoutSeconds: 60,
      path: { compilesDir: '/compiles' },
    }

    ctx.fs = {
      mkdir: sinon.stub().resolves(),
      copyFile: sinon.stub().resolves(),
      rm: sinon.stub().resolves(),
      unlink: sinon.stub().resolves(),
      readFile: sinon.stub().resolves(''),
      writeFile: sinon.stub().resolves(),
      realpath: sinon.stub().resolvesArg(0),
    }

    ctx.conversionId = 'test-conversion-id'
    ctx.conversionDir = '/compiles/test-conversion-id'
    ctx.outputPath = '/compiles/test-conversion-id/output-uuid.zip'

    ctx.uuidStub = sinon
      .stub(globalThis.crypto, 'randomUUID')
      .returns('output-uuid')

    vi.doMock('../../../app/js/LockManager', () => ({
      default: ctx.LockManager,
    }))

    vi.doMock('@overleaf/settings', () => ({
      default: ctx.Settings,
    }))

    vi.doMock('../../../app/js/CommandRunner', () => ({
      default: ctx.CommandRunner,
    }))

    vi.doMock('node:fs/promises', () => ({ default: ctx.fs }))

    ctx.ConversionManager = (await import(MODULE_PATH)).default
  })

  afterEach(function (ctx) {
    ctx.uuidStub.restore()
  })

  describe('convertToLaTeXWithLock', function () {
    describe('per conversion type', function () {
      CONVERT_TO_LATEX_CASES.forEach(({ type, inputFilename, pandocArgs }) => {
        describe(`type=${type}`, function () {
          beforeEach(async function (ctx) {
            ctx.inputPath = `/path/to/${inputFilename}`
            await ctx.ConversionManager.promises.convertToLaTeXWithLock(
              ctx.conversionId,
              ctx.inputPath,
              type
            )
          })

          it('should copy the input file to the conversion directory under the type-specific filename', function (ctx) {
            sinon.assert.calledWith(
              ctx.fs.copyFile,
              ctx.inputPath,
              Path.join(ctx.conversionDir, inputFilename)
            )
          })

          it('should run pandoc with the type-specific args', function (ctx) {
            expect(ctx.CommandRunner.promises.run.firstCall.args[1]).toEqual(
              pandocArgs
            )
          })
        })
      })
    })

    describe('with conversionType=docx (representative)', function () {
      beforeEach(function (ctx) {
        ctx.inputPath = '/path/to/input.docx'
      })

      describe('successful conversion', function () {
        beforeEach(async function (ctx) {
          ctx.result =
            await ctx.ConversionManager.promises.convertToLaTeXWithLock(
              ctx.conversionId,
              ctx.inputPath,
              'docx'
            )
        })

        it('should acquire a lock on the conversion directory', function (ctx) {
          sinon.assert.calledWith(ctx.LockManager.acquire, ctx.conversionDir)
        })

        it('should create the conversion directory', function (ctx) {
          sinon.assert.calledWith(ctx.fs.mkdir, ctx.conversionDir, {
            recursive: true,
          })
        })

        it('should run pandoc then zip with the conversion timeout in milliseconds', function (ctx) {
          expect(ctx.CommandRunner.promises.run.callCount).toBe(2)
          expect(ctx.CommandRunner.promises.run.secondCall.args[1]).toEqual([
            'zip',
            '-r',
            'output-uuid.zip',
            '.',
          ])
          expect(ctx.CommandRunner.promises.run.firstCall.args[4]).toBe(60_000)
          expect(ctx.CommandRunner.promises.run.secondCall.args[4]).toBe(60_000)
        })

        it('should remove the source document after conversion', function (ctx) {
          sinon.assert.calledWith(
            ctx.fs.unlink,
            Path.join(ctx.conversionDir, 'input.docx')
          )
        })

        it('should return the output zip path', function (ctx) {
          expect(ctx.result).toBe(ctx.outputPath)
        })

        it('should release the lock', function (ctx) {
          sinon.assert.called(ctx.lock.release)
        })
      })

      describe('unsuccessful conversion (pandoc exit code)', function () {
        beforeEach(async function (ctx) {
          ctx.CommandRunner.promises.run.resolves({
            stdout: '',
            stderr: '',
            exitCode: 63,
          })
          await expect(
            ctx.ConversionManager.promises.convertToLaTeXWithLock(
              ctx.conversionId,
              ctx.inputPath,
              'docx'
            )
          ).to.be.rejectedWith('Non-zero exit code from pandoc')
        })

        it('should remove the entire conversion directory', function (ctx) {
          sinon.assert.calledWith(ctx.fs.rm, ctx.conversionDir, {
            force: true,
            recursive: true,
          })
        })

        it('should release the lock', function (ctx) {
          sinon.assert.called(ctx.lock.release)
        })
      })

      describe('unsuccessful compression (zip exit code)', function () {
        beforeEach(async function (ctx) {
          ctx.CommandRunner.promises.run
            .onFirstCall()
            .resolves({ stdout: '', stderr: '', exitCode: 0 })
            .onSecondCall()
            .resolves({ stdout: '', stderr: '', exitCode: 12 })
          await expect(
            ctx.ConversionManager.promises.convertToLaTeXWithLock(
              ctx.conversionId,
              ctx.inputPath,
              'docx'
            )
          ).to.be.rejectedWith('pandoc conversion failed')
        })

        it('should remove the entire conversion directory', function (ctx) {
          sinon.assert.calledWith(ctx.fs.rm, ctx.conversionDir, {
            force: true,
            recursive: true,
          })
        })

        it('should release the lock', function (ctx) {
          sinon.assert.called(ctx.lock.release)
        })
      })

      describe('unsuccessful conversion (throws)', function () {
        beforeEach(async function (ctx) {
          ctx.CommandRunner.promises.run.rejects(
            new Error('mock conversion error')
          )
          await expect(
            ctx.ConversionManager.promises.convertToLaTeXWithLock(
              ctx.conversionId,
              ctx.inputPath,
              'docx'
            )
          ).to.be.rejectedWith('pandoc conversion failed')
        })

        it('should remove the entire conversion directory', function (ctx) {
          sinon.assert.calledWith(ctx.fs.rm, ctx.conversionDir, {
            force: true,
            recursive: true,
          })
        })

        it('should release the lock', function (ctx) {
          sinon.assert.called(ctx.lock.release)
        })
      })
    })

    describe('with an unsupported conversion type', function () {
      it('should reject with an unsupported conversion type error', async function (ctx) {
        await expect(
          ctx.ConversionManager.promises.convertToLaTeXWithLock(
            ctx.conversionId,
            '/path/to/input.txt',
            'not-a-real-type'
          )
        ).to.be.rejectedWith('unsupported conversion type')
      })
    })
  })

  describe('convertLaTeXToDocumentInDirWithLock', function () {
    beforeEach(function (ctx) {
      ctx.compileDir = '/compiles/test-compile-dir'
      ctx.rootDocPath = 'main.tex'
    })

    describe('pandoc args per conversion type', function () {
      LATEX_TO_DOCUMENT_CASES.forEach(({ type, pandocArgs }) => {
        it(`should run pandoc with the type-specific args for type=${type}`, async function (ctx) {
          await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
            ctx.conversionId,
            ctx.compileDir,
            ctx.rootDocPath,
            type
          )
          expect(ctx.CommandRunner.promises.run.firstCall.args[1]).toEqual(
            pandocArgs('output-uuid')
          )
        })
      })
    })

    describe('with the root doc in a folder', function () {
      it('should run pandoc in that folder and write the docx to the compile dir', async function (ctx) {
        const result =
          await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
            ctx.conversionId,
            ctx.compileDir,
            'thesis/src/main.tex',
            'docx'
          )
        const { args } = ctx.CommandRunner.promises.run.firstCall
        expect(args[1].slice(0, 4)).toEqual([
          'pandoc',
          './main.tex',
          '--output',
          '../../output-uuid.docx',
        ])
        expect(args[7]).toBe('thesis/src')
        expect(result).toBe(Path.join(ctx.compileDir, 'output-uuid.docx'))
      })

      it('should run pandoc in that folder and remove the staging path from image links', async function (ctx) {
        ctx.fs.readFile.resolves(
          '![](../output-uuid/a.png) ![](../output-uuid/img/b.png)'
        )
        await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
          ctx.conversionId,
          ctx.compileDir,
          'thesis/main.tex',
          'markdown'
        )
        const { args } = ctx.CommandRunner.promises.run.firstCall
        expect(args[1]).toContain('../output-uuid/main.md')
        expect(args[1]).toContain('--extract-media=../output-uuid')
        expect(args[7]).toBe('thesis')
        sinon.assert.calledOnceWithExactly(
          ctx.fs.writeFile,
          Path.join(ctx.compileDir, 'output-uuid/main.md'),
          '![](a.png) ![](img/b.png)'
        )
      })
    })

    it('should not let the name of the root doc become a pandoc option', async function (ctx) {
      for (const type of ['docx', 'markdown', 'html']) {
        ctx.CommandRunner.promises.run.resetHistory()
        await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
          ctx.conversionId,
          ctx.compileDir,
          '--lua-filter=x.tex',
          type
        )
        expect(ctx.CommandRunner.promises.run.firstCall.args[1][1]).toBe(
          './--lua-filter=x.tex'
        )
      }
    })

    describe('with type=docx (representative non-compressing type)', function () {
      describe('successful conversion', function () {
        beforeEach(async function (ctx) {
          ctx.result =
            await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
              ctx.conversionId,
              ctx.compileDir,
              ctx.rootDocPath,
              'docx'
            )
        })

        it('should acquire a lock on the compile dir', function (ctx) {
          sinon.assert.calledWith(ctx.LockManager.acquire, ctx.compileDir)
        })

        it('should release the lock', function (ctx) {
          sinon.assert.called(ctx.lock.release)
        })

        it('should pass the conversion timeout in milliseconds', function (ctx) {
          expect(ctx.CommandRunner.promises.run.firstCall.args[4]).toBe(60_000)
        })

        it('should not create a subdirectory or run zip and should return the document path directly', function (ctx) {
          sinon.assert.notCalled(ctx.fs.mkdir)
          expect(ctx.CommandRunner.promises.run.callCount).toBe(1)
          expect(ctx.result).toBe(Path.join(ctx.compileDir, 'output-uuid.docx'))
        })
      })

      describe('when pandoc fails (non-zero exit code)', function () {
        it('should reject with an error and release the lock', async function (ctx) {
          ctx.CommandRunner.promises.run.resolves({
            stdout: '',
            stderr: '',
            exitCode: 1,
          })
          await expect(
            ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
              ctx.conversionId,
              ctx.compileDir,
              ctx.rootDocPath,
              'docx'
            )
          ).to.be.rejectedWith('pandoc latex-to-document conversion failed')
          sinon.assert.called(ctx.lock.release)
        })
      })
    })

    describe('with type=markdown (representative compressing type)', function () {
      describe('successful conversion', function () {
        beforeEach(async function (ctx) {
          ctx.result =
            await ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
              ctx.conversionId,
              ctx.compileDir,
              ctx.rootDocPath,
              'markdown'
            )
        })

        it('should create a UUID-named subdirectory for the output', function (ctx) {
          sinon.assert.calledWith(
            ctx.fs.mkdir,
            Path.join(ctx.compileDir, 'output-uuid'),
            { recursive: true }
          )
        })

        it('should run the conversion in the compile dir', function (ctx) {
          expect(ctx.CommandRunner.promises.run.firstCall.args[7]).toBe(null)
        })

        it('should run pandoc then zip the subdirectory and return the zip path', function (ctx) {
          expect(ctx.CommandRunner.promises.run.callCount).toBe(2)
          expect(ctx.CommandRunner.promises.run.secondCall.args[1]).toEqual([
            'zip',
            '-r',
            Path.join('..', 'output-uuid.zip'),
            '.',
          ])
          expect(ctx.CommandRunner.promises.run.secondCall.args[7]).toBe(
            'output-uuid'
          )
          expect(ctx.result).toBe(Path.join(ctx.compileDir, 'output-uuid.zip'))
        })
      })

      describe('when zip fails (non-zero exit code)', function () {
        it('should reject with an error and release the lock', async function (ctx) {
          ctx.CommandRunner.promises.run
            .onFirstCall()
            .resolves({ stdout: '', stderr: '', exitCode: 0 })
            .onSecondCall()
            .resolves({ stdout: '', stderr: 'zip error', exitCode: 1 })
          await expect(
            ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
              ctx.conversionId,
              ctx.compileDir,
              ctx.rootDocPath,
              'markdown'
            )
          ).to.be.rejectedWith('zip compression of export failed')
          sinon.assert.called(ctx.lock.release)
        })
      })
    })

    describe('with a Typst root doc', function () {
      const FORMATS = {
        docx: 'docx',
        markdown: 'markdown',
        html: 'html',
        html5: 'html',
        epub: 'epub3',
      }
      beforeEach(function (ctx) {
        ctx.convert = (type, rootDocPath = 'main.typ') =>
          ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
            ctx.conversionId,
            ctx.compileDir,
            rootDocPath,
            type
          )
      })

      for (const [type, format] of Object.entries(FORMATS)) {
        it(`should make HTML with Typst, then run pandoc on it for type=${type}`, async function (ctx) {
          await ctx.convert(type)
          const typst = ctx.CommandRunner.promises.run.firstCall.args
          expect(typst[1].slice(4)).toEqual(['.', 'output-uuid'])
          expect(typst[3]).toBe('mock-typst-image')
          expect(typst[6]).toBe('conversions')

          const pandoc = ctx.CommandRunner.promises.run.secondCall.args
          expect(pandoc[1].slice(0, 2)).toEqual([
            'pandoc',
            './output-uuid.html',
          ])
          expect(pandoc[1][pandoc[1].indexOf('--from') + 1]).toMatch(/^html/)
          expect(pandoc[1][pandoc[1].indexOf('--to') + 1]).toBe(format)
          expect(pandoc[3]).toBe('mock-pandoc-image')
          // PNG copies of drawings and the layout are only for Word
          expect(pandoc[1].includes('--lua-filter=output-uuid.lua')).toBe(
            type === 'docx'
          )
        })
      }

      it('should work in the folder of the root doc, with the extension in upper case', async function (ctx) {
        await ctx.convert('docx', 'a/b/MAIN.TYP')
        const { args } = ctx.CommandRunner.promises.run.firstCall
        expect(args[1].slice(4)).toEqual(['../..', 'output-uuid'])
        expect(args[7]).toBe('a/b')
        sinon.assert.calledWith(
          ctx.fs.writeFile,
          Path.join(ctx.compileDir, 'a/b/output-uuid.html')
        )
      })

      it('should add the rules before the text and the first heading', async function (ctx) {
        ctx.fs.readFile.resolves('\uFEFF#show: ieee\n```\n= x\n```\n= One\n')
        await ctx.convert('docx')
        const [path, source] = ctx.fs.writeFile.firstCall.args
        expect(path).toBe(Path.join(ctx.compileDir, 'output-uuid.typ'))
        expect(source).toMatch(
          /^#let .+\n#show: ieee\n```\n= x\n```\n#show heading: .+\n= One\n$/
        )
      })

      it('should read the layout after the text without a heading', async function (ctx) {
        ctx.fs.readFile.resolves('#show: cv\nText // end')
        await ctx.convert('docx')
        const [, source] = ctx.fs.writeFile.firstCall.args
        expect(source).toMatch(
          /^#let .+\n#show: cv\nText \/\/ end\n#context .+\n$/
        )
      })

      describe('the layout of a Word file', function () {
        const LAYOUT = {
          font: 'a "b" <c>',
          size: 9,
          leading: 9,
          justify: true,
          columns: 1,
          numbering: '1 / i',
          'number-align': 'right',
          width: 400,
          height: 600,
          top: 40,
          right: 50,
          bottom: 60,
          left: 50,
        }
        const toHTML = layout =>
          `<div data-layout="${JSON.stringify(layout).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></div><h2>One</h2>`

        beforeEach(function (ctx) {
          ctx.getLayout = async html => {
            ctx.fs.readFile.resolves(html)
            await ctx.convert('docx')
            const [, command] = ctx.CommandRunner.promises.run.secondCall.args
            const start = '--metadata=layout='
            return JSON.parse(
              command.find(arg => arg.startsWith(start)).slice(start.length)
            )
          }
        })

        it('should have the page, font and page numbers', async function (ctx) {
          const layout = await ctx.getLayout(toHTML(LAYOUT))
          expect(layout).toEqual({
            font: 'a &quot;b&quot; &lt;c>',
            scale: 0.75,
            line: 'w:line="304" w:lineRule="auto"',
            justify: true,
            section:
              '<w:pgSz w:w="8000" w:h="12000"/><w:pgMar w:top="800" w:right="1000" w:bottom="1200" w:left="1000" w:header="400" w:footer="600" w:gutter="0"/>',
            footer: expect.stringMatching(
              /<w:jc w:val="right"\/>.* PAGE \\\* Arabic .*> \/ <.* NUMPAGES \\\* roman /
            ),
          })
          const [, command] = ctx.CommandRunner.promises.run.secondCall.args
          expect(command).toContain(
            '--reference-doc=output-uuid.reference.docx'
          )
          expect(ctx.fs.writeFile.secondCall.args[1]).toBe('<h2>One</h2>')
        })

        it('should have columns', async function (ctx) {
          const layout = await ctx.getLayout(
            toHTML({ ...LAYOUT, columns: 2, numbering: null })
          )
          expect(layout.section).toContain('<w:cols w:num="2" w:space="240"/>')
          expect(layout.columns).toBe(2)
          expect(layout.columnWidth).toBe(144)
          expect(layout.footer).toBe(undefined)
        })

        it.for([
          ['a page as high as its text', { width: undefined }],
          ['margins larger than the page', { left: 500 }],
          ['a poster', { width: 2000, height: 3000 }],
          ['a value that is no number', { top: '0"/><x a="' }],
        ])('should leave out %s', async function ([, change], ctx) {
          const layout = await ctx.getLayout(toHTML({ ...LAYOUT, ...change }))
          expect(layout.section).toBe(undefined)
          expect(layout.font).toBeDefined()
        })

        it.for([
          '',
          '<div data-layout="{"></div>',
          '<div data-layout="null"></div>',
        ])('should be the default one for %s', async function (html, ctx) {
          expect(await ctx.getLayout(html)).toEqual({ justify: false })
        })
      })

      it('should keep the style of text once', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<h2><strong>One</strong> <em>two</em></h2>' +
            '<p><strong>a</strong> <strong>b <strong>c</strong></strong> ' +
            '<strong id="t">d</strong></p>' +
            '<p><span style="text-decoration: underline">u</span> ' +
            '<span style="font-variant-caps: small-caps">s</span> ' +
            '<span style="color: red">r</span></p>' +
            '<pre><code><strong><span style="color: red">x</span></strong></code></pre>'
        )
        await ctx.convert('html')
        expect(ctx.fs.writeFile.secondCall.args[1]).toBe(
          '<h2>One <em>two</em></h2>' +
            '<p><strong>a b c <a id="t"></a>d</strong></p>' +
            '<p><u>u</u> <span class="smallcaps">s</span> r</p>' +
            '<pre><code>x</code></pre>'
        )
      })

      it('should only take a heading at the top of the document', async function (ctx) {
        const before =
          '#show: ieee.with(\n  title: [\n= A\n  ],\n)\n' +
          'a) text :(\n$ a\n= b $\n/*\n= C\n*/\n'
        ctx.fs.readFile.resolves(`${before}= One\n`)
        await ctx.convert('docx')
        const [, source] = ctx.fs.writeFile.firstCall.args
        const [, ...lines] = source.split('\n')
        expect(lines.join('\n')).toMatch(/\*\/\n#show heading: .+\n= One\n$/)
        expect(lines.join('\n').startsWith(before)).toBe(true)
      })

      it('should turn drawings into images, and drop files of the server', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<p title="a > b"><svg style="width: 1em" viewBox="0 0 10 5" width="10pt" height="5pt"><path/></svg></p>' +
            '<svg viewBox="0 0 1 1"><g/></svg><img src="/etc/passwd"><IMG SRC="/etc/passwd">' +
            '<iframe src="data:text/html,&lt;img src=/etc/passwd&gt;"></iframe>'
        )
        await ctx.convert('html')
        const html = ctx.fs.writeFile.secondCall.args[1]
        const [, svg] = html.match(/base64,([^"]*)/)
        expect(Buffer.from(svg, 'base64').toString()).toBe(
          '<svg viewBox="-4 -4 18 13" width="18pt" height="13pt"><path/></svg>'
        )
        expect(html).toBe(
          `<p title="a &gt; b"><img src="data:image/svg+xml;base64,${svg}"></p><img><IMG><iframe></iframe>`
        )
      })

      // Pandoc would put these files of the server into the export
      it.for([
        '<img a<="1" src="/etc/passwd">',
        '<img a\u00a0="1" src="/etc/passwd">',
        '<style title="></style><img src=\'/etc/passwd\'>">x</style>',
        '<SCRIPT title="></script><img src=/etc/passwd>">x</SCRIPT>',
      ])('should drop files of the server from %s', async function (tag, ctx) {
        ctx.fs.readFile.resolves(`<p>${tag}</p>`)
        await ctx.convert('html')
        expect(ctx.fs.writeFile.secondCall.args[1]).not.toContain('/etc/passwd')
      })

      it('should take the title from title()', async function (ctx) {
        ctx.fs.readFile.resolves('<title>T</title><h1>T</h1><h2>One</h2>')
        await ctx.convert('html')
        const [, command] = ctx.CommandRunner.promises.run.secondCall.args
        expect(command).toContain('--shift-heading-level-by=-1')
        expect(command.join(' ')).not.toContain('title=')
      })

      it('should keep title() as a heading in Markdown', async function (ctx) {
        ctx.fs.readFile.resolves('<title>T</title><h1>T</h1><h2>One</h2>')
        await ctx.convert('markdown')
        const [, command] = ctx.CommandRunner.promises.run.secondCall.args
        expect(command).not.toContain('--shift-heading-level-by=-1')
      })

      it('should name a document without a title after its file', async function (ctx) {
        ctx.fs.readFile.resolves('<h2>One</h2>')
        await ctx.convert('html', 'paper.typ')
        const [, command] = ctx.CommandRunner.promises.run.secondCall.args
        expect(command).toContain('--metadata=title=paper')
        expect(command).toContain('--variable=title=')
      })

      it('should give pandoc footnotes it can read, and the title first', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<html lang="ar"><body><p>Logo</p><h1>T</h1>' +
            '<p>a<sup id="b" role="doc-noteref"><a href="#n">1</a></sup></p>' +
            '<li id="n"><sup role="doc-backlink"><a href="#b">1</a></sup>Note</li></body>'
        )
        await ctx.convert('html')
        sinon.assert.calledWith(
          ctx.fs.writeFile,
          Path.join(ctx.compileDir, 'output-uuid.html'),
          '<html lang="ar"><body><h1>T</h1><p>Logo</p>' +
            '<p>a<a id="b" role="doc-noteref" href="#n">1</a></p>' +
            '<li id="n">Note</li></body>'
        )
        const [, command] = ctx.CommandRunner.promises.run.secondCall.args
        expect(command).toContain('--metadata=dir=rtl')
      })

      it('should find the link of a footnote with something around it', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<p>a<sup id="b" role="doc-noteref"><span style="text-decoration: underline"><a href="#n"><sup>1</sup></a></span></sup> ' +
            'b<sup>2</sup> <a href="#c">c</a></p>'
        )
        await ctx.convert('html')
        expect(ctx.fs.writeFile.secondCall.args[1]).toBe(
          '<p>a<a id="b" role="doc-noteref" href="#n"><sup>1</sup></a> ' +
            'b<sup>2</sup> <a href="#c">c</a></p>'
        )
      })

      it('should leave only MathML in formulas', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<math id="e"><mfrac><span id="x"><math><mi>x</mi></math></span><mn>2</mn></mfrac>' +
            '<svg viewBox="0 0 1 1"><path/></svg><mo>+</mo><strong>a<br>b</strong><mark>c</mark><mtext><em>f</em></mtext></math>' +
            '<p><strong>d</strong></p>'
        )
        await ctx.convert('html')
        expect(ctx.fs.writeFile.secondCall.args[1]).toBe(
          '<a id="e"></a><math><mfrac><mrow><mrow><mi>x</mi></mrow></mrow><mn>2</mn></mfrac>' +
            '<mrow></mrow><mo>+</mo><mrow><mtext>a</mtext><mrow></mrow><mtext>b</mtext></mrow>' +
            '<mrow><mtext>c</mtext></mrow><mrow><mrow><mtext>f</mtext></mrow></mrow></math>' +
            '<p><strong>d</strong></p>'
        )
      })

      it('should keep the size of images, the language of code and the targets of links', async function (ctx) {
        ctx.fs.readFile.resolves(
          '<img src="data:image/png;base64,AA" alt="A" width="600" height="300" style="width: 50%">' +
            '<pre><code data-lang="py">x</code></pre>' +
            '<div class="t" id="a">T</div><math id="b" display="block"></math>'
        )
        await ctx.convert('html')
        sinon.assert.calledWith(
          ctx.fs.writeFile,
          Path.join(ctx.compileDir, 'output-uuid.html'),
          '<img src="data:image/png;base64,AA" alt="A" width="50%">' +
            '<pre class="py"><code>x</code></pre>' +
            '<div class="t"><a id="a"></a>T</div><a id="b"></a><math display="block"></math>'
        )
      })

      it('should show the errors of Typst with the name and line of the user', async function (ctx) {
        ctx.fs.readFile.resolves('#set page()\n= One\n#panic()')
        ctx.CommandRunner.promises.run.onFirstCall().resolves({
          stdout: '',
          stderr:
            'warning: html export is under active development\n' +
            'output-uuid.typ:5:1: error: panicked with: "a\nb"\n' +
            `a.typ:1:1: error: file not found (searched at ${ctx.compileDir}/x.png)`,
          exitCode: 1,
        })
        const error = await ctx.convert('docx').catch(err => err)
        expect(error.stderr).toBe(
          'main.typ:3:1: error: panicked with: "a\nb"\n' +
            'a.typ:1:1: error: file not found (searched at x.png)'
        )
        expect(error.isUserFacing).toBe(true)
        sinon.assert.calledOnce(ctx.CommandRunner.promises.run)
        sinon.assert.called(ctx.lock.release)
      })
    })

    describe('HTML5 and EPUB of a LaTeX project', function () {
      beforeEach(function (ctx) {
        ctx.convert = (type, rootDocPath = 'main.tex', options = {}) =>
          ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
            ctx.conversionId,
            ctx.compileDir,
            rootDocPath,
            type,
            { imageName: 'texlive:2026', timeout: 240_000, ...options }
          )
      })

      it('should run make4ht in the TeX Live image, then zip its output', async function (ctx) {
        const result = await ctx.convert('html5')
        const [first, second] = ctx.CommandRunner.promises.run.args
        expect(first[1].slice(0, 2)).toEqual(['sh', '-c'])
        expect(first[1].slice(4)).toEqual([
          '240',
          'make4ht',
          'html5+latexmk_build',
          'mathml,fn-in',
          '.',
          'main.tex',
          'output-uuid',
          'index',
          'output-uuid',
        ])
        expect(first[3]).toBe('texlive:2026')
        expect(first[4]).toBe(270_000)
        expect(first[6]).toBe('conversions')
        expect(first[7]).toBe(null)
        expect(second[1]).toEqual(['zip', '-r', '../output-uuid.zip', '.'])
        expect(second[3]).toBe('mock-pandoc-image')
        expect(result).toBe(Path.join(ctx.compileDir, 'output-uuid.zip'))
      })

      it('should run tex4ebook and return the book', async function (ctx) {
        const result = await ctx.convert('epub')
        sinon.assert.calledOnce(ctx.CommandRunner.promises.run)
        const command = ctx.CommandRunner.promises.run.firstCall.args[1]
        expect(command.slice(4)).toEqual([
          '240',
          'tex4ebook',
          'epub3+latexmk_build',
          'mathml',
          '.',
          'main.tex',
          'output-uuid',
          'output-uuid',
          'output-uuid',
        ])
        expect(result).toBe(
          Path.join(ctx.compileDir, 'output-uuid/output-uuid.epub')
        )
      })

      it('should keep the folder of the root doc in the archive', async function (ctx) {
        await ctx.convert('html5', 'thesis/src/my file.tex')
        const { args } = ctx.CommandRunner.promises.run.firstCall
        expect(args[1].slice(8)).toEqual([
          '../..',
          'my file.tex',
          'output-uuid',
          'index',
          '../../output-uuid/thesis/src',
        ])
        expect(args[7]).toBe('thesis/src')
        sinon.assert.calledWith(
          ctx.fs.mkdir,
          Path.join(ctx.compileDir, 'output-uuid/thesis/src'),
          { recursive: true }
        )
      })

      it('should use the compiler of the project', async function (ctx) {
        for (const [compiler, flags] of [
          ['pdflatex', []],
          ['xelatex', ['-x']],
          ['lualatex', ['-l']],
        ]) {
          ctx.CommandRunner.promises.run.resetHistory()
          await ctx.convert('epub', 'main.tex', { compiler })
          const command = ctx.CommandRunner.promises.run.firstCall.args[1]
          expect(command.slice(13)).toEqual(flags)
        }
      })

      it('should end before web gives up', async function (ctx) {
        for (const timeout of [-1, 600_000]) {
          ctx.CommandRunner.promises.run.resetHistory()
          await ctx.convert('epub', 'main.tex', { timeout })
          const { args } = ctx.CommandRunner.promises.run.firstCall
          expect(args[1][4]).toBe('540')
        }
      })

      it('should return a result despite LaTeX errors', async function (ctx) {
        ctx.CommandRunner.promises.run.resolves({ stdout: '', exitCode: 1 })
        expect(await ctx.convert('epub')).toContain('output-uuid.epub')
      })

      it('should show the errors when there is no result', async function (ctx) {
        ctx.fs.realpath
          .withArgs(sinon.match('.epub'))
          .rejects(Object.assign(new Error('missing'), { code: 'ENOENT' }))
        ctx.CommandRunner.promises.run.resolves({
          stdout:
            '[STATUS]  make4ht: started\n' +
            '\u001b[31m[ERROR]   \u001b[0mhtlatex: ./output-uuid.tex 3 Oops\n',
          exitCode: 1,
        })
        const err = await ctx.convert('epub').catch(err => err)
        expect(err).toMatchObject({
          isUserFacing: true,
          stderr: 'htlatex: ./main.tex 3 Oops',
        })
        sinon.assert.called(ctx.lock.release)
      })

      it('should tell a missing converter from an error in the document', async function (ctx) {
        ctx.fs.realpath
          .withArgs(sinon.match('.html'))
          .rejects(Object.assign(new Error('missing'), { code: 'ENOENT' }))
        ctx.CommandRunner.promises.run.resolves({
          stdout:
            '[ERROR] The TeX Live version of this project has no make4ht.',
          exitCode: 127,
        })
        const err = await ctx.convert('html5').catch(err => err)
        expect(err).toMatchObject({ isUserFacing: true, exitCode: 127 })
      })

      it('should say that the conversion timed out', async function (ctx) {
        for (const exitCode of [124, 137]) {
          ctx.CommandRunner.promises.run.resolves({ stdout: '', exitCode })
          const err = await ctx.convert('html5').catch(err => err)
          expect(err).toMatchObject({
            isUserFacing: true,
            stderr: 'The conversion took longer than 240 seconds.',
          })
        }
      })

      it('should not follow links that the project left', async function (ctx) {
        ctx.fs.realpath
          .withArgs(sinon.match(/\.(epub|zip)$/))
          .resolves('/etc/overleaf/secret')
        await expect(ctx.convert('epub')).to.be.rejectedWith(
          'tex4ht conversion failed'
        )
        await expect(ctx.convert('html5')).to.be.rejectedWith(
          'export archive is not a regular file'
        )
      })
    })

    describe('with an unsupported conversion type', function () {
      it('should reject with an unsupported conversion type error', async function (ctx) {
        await expect(
          ctx.ConversionManager.promises.convertLaTeXToDocumentInDirWithLock(
            ctx.conversionId,
            ctx.compileDir,
            ctx.rootDocPath,
            'not-a-real-type'
          )
        ).to.be.rejectedWith('unsupported conversion type')
      })
    })
  })
})
