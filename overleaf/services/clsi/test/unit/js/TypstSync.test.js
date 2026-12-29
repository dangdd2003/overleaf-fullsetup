import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MODULE_PATH = Path.join(
  import.meta.dirname,
  '../../../app/js/TypstSync.js'
)

describe('TypstSync', () => {
  beforeEach(async ctx => {
    vi.doMock('../../../app/js/LatexRunner.js', () => ({
      default: { TYPST_SETUP: 'typst=typst-$TYPST_VERSION' },
    }))
    ctx.TypstSync = (await import(MODULE_PATH)).default
    ctx.dir = fs.mkdtempSync(Path.join(os.tmpdir(), 'typst-sync-'))
    ctx.write = (file, text) => {
      fs.mkdirSync(Path.dirname(Path.join(ctx.dir, file)), { recursive: true })
      fs.writeFileSync(Path.join(ctx.dir, file), text)
    }
    ctx.write('main.typ', '= Title\nOne\nTwo\nThree\nFour')
    ctx.marks = [
      // file, line, page, x, y. Two columns, then a footnote of the first
      [0, 1, 1, 50, 100],
      [0, 2, 1, 200, 120],
      [0, 3, 1, 50, 120],
      [0, 4, 1, 310, 110],
      [0, 5, 2, 50, 80],
    ]
    ctx.run = vi.fn(async () => ({ stdout: JSON.stringify([ctx.marks]) }))
    ctx.compile = (options = {}) =>
      ctx.TypstSync.remember('project', {
        compiler: 'typst',
        rootResourcePath: 'main.typ',
        typstVersion: '0.15.1',
        ...options,
      })
    ctx.fromCode = (file, line) =>
      ctx.TypstSync.fromCode('project', ctx.dir, ctx.run, file, line)
    ctx.fromPdf = async (page, h, v) =>
      (await ctx.TypstSync.fromPdf('project', ctx.dir, ctx.run, page, h, v))[0]
        .line
  })

  afterEach(ctx => {
    fs.rmSync(ctx.dir, { recursive: true })
  })

  describe('findMarks', () => {
    for (const [name, text, marks] of [
      ['text and headings', '= A\n\nb\nc *d\ne*\n\n- f', 'h0111' + '01'],
      ['statements', '#let a = 1\n#set text(red)\n#show: it => it', '000'],
      ['a call over several lines', '#f(\n  1,\n)', '001'],
      ['a code block', '#{\n  [a]\n}', '001'],
      ['math', '$ a\n  b $', '01'],
      ['raw text', '```\n= a\n```', '001'],
      ['comments', '// a\n/* b\n/* c */ [\n*/ d', '0001'],
      ['brackets in raw text and strings', '#f("]")[\n  `]`\n]\na', '0111'],
      ['links', 'https://a.b//c\nd', '11'],
      ['a label after a call', '#f()\n<a>\n\nb', '0101'],
      [
        'the blocks of a statement',
        '#if a [\n  b\n] else [\n  c\n]\nd',
        '010101',
      ],
    ]) {
      it(`marks ${name}`, ctx => {
        expect(ctx.TypstSync.findMarks(text, true)).to.equal(marks)
      })
    }

    it('can leave out content blocks', ctx => {
      expect(ctx.TypstSync.findMarks('#f[\n  a\n]\nb', false)).to.equal('0011')
    })

    it('reads any text in linear time', ctx => {
      const start = performance.now()
      for (const part of [
        '/*',
        '`',
        '$[',
        '#a.b',
        '#if[',
        '= ',
        '"',
        'http:',
      ]) {
        ctx.TypstSync.findMarks(part.repeat(100_000), true)
      }
      expect(performance.now() - start).to.be.below(5000)
    })
  })

  describe('from code', () => {
    beforeEach(ctx => ctx.compile())

    it('gives the lines from the end of the code before it', async ctx => {
      expect(await ctx.fromCode('./main.typ', 2)).to.deep.equal([
        { page: 1, h: 50, v: 100, width: 150, height: 33 },
      ])
    })

    it('gives the heading above its mark', async ctx => {
      const [{ v, height }] = await ctx.fromCode('main.typ', 1)
      expect([v, height]).to.deep.equal([88, 13])
    })

    it('goes to the next line with text, or the last one', async ctx => {
      ctx.marks.splice(1, 1)
      expect((await ctx.fromCode('main.typ', 2))[0].v).to.equal(100)
      expect((await ctx.fromCode('main.typ', 99))[0].page).to.equal(2)
    })

    it('knows nothing about a file that is not in the PDF', async ctx => {
      expect(await ctx.fromCode('other.typ', 1)).to.deep.equal([])
    })
  })

  describe('from the PDF', () => {
    beforeEach(ctx => ctx.compile())

    it('finds the code that ends after the place', async ctx => {
      expect(await ctx.fromPdf(1, 60, 95)).to.equal(1)
      expect(await ctx.fromPdf(1, 60, 118)).to.equal(2)
      // to the right of the mark of line 2, in the same line of the PDF
      expect(await ctx.fromPdf(1, 230, 118)).to.equal(3)
    })

    it('tells columns apart', async ctx => {
      expect(await ctx.fromPdf(1, 320, 105)).to.equal(4)
    })

    it('goes on after the last mark of a page', async ctx => {
      expect(await ctx.fromPdf(1, 60, 700)).to.equal(5)
      expect(await ctx.fromPdf(2, 60, 700)).to.equal(5)
    })
  })

  it('runs Typst once for a compile, also for jumps at the same time', async ctx => {
    ctx.compile()
    await Promise.all([ctx.fromCode('main.typ', 1), ctx.fromPdf(1, 60, 95)])
    await ctx.fromCode('main.typ', 2)
    expect(ctx.run).toHaveBeenCalledTimes(1)
    ctx.compile()
    await ctx.fromCode('main.typ', 2)
    expect(ctx.run).toHaveBeenCalledTimes(2)
  })

  it('tries without marks in blocks when Typst fails, then gives up', async ctx => {
    ctx.compile()
    ctx.run.mockResolvedValueOnce({ stdout: '' })
    await ctx.fromCode('main.typ', 2)
    expect(ctx.run).toHaveBeenCalledTimes(2)
    ctx.compile()
    ctx.run.mockResolvedValue({ stdout: '' })
    await expect(ctx.fromCode('main.typ', 2)).to.be.rejectedWith('no positions')
  })

  it('is only for projects that Typst compiled last', ctx => {
    expect(ctx.TypstSync.has('project')).to.equal(false)
    ctx.compile()
    expect(ctx.TypstSync.has('project')).to.equal(true)
    ctx.compile({ compiler: 'pdflatex' })
    expect(ctx.TypstSync.has('project')).to.equal(false)
  })

  it('has nothing for a project that was cleared', async ctx => {
    ctx.compile()
    const missing = Path.join(ctx.dir, 'missing')
    await expect(
      ctx.TypstSync.fromCode('project', missing, ctx.run, 'main.typ', 1)
    ).to.be.rejectedWith('cleared')
  })

  it('leaves out a file whose marks do not fit in an argument', async ctx => {
    ctx.write('main.typ', 'a')
    ctx.write('long.typ', '\n'.repeat(131072))
    ctx.compile()
    await ctx.TypstSync.fromCode(
      'project',
      ctx.dir,
      ctx.run,
      'main.typ',
      1
    ).catch(() => {})
    expect(ctx.run.mock.calls[0][0]).to.include('main.typ')
    expect(ctx.run.mock.calls[0][0]).not.to.include('long.typ')
  })

  it('marks a copy of the project, and removes it', async ctx => {
    ctx.write('main.typ', '= A\nb \\\nhttps://c.d\n#include "e f/-g.typ"')
    ctx.write('e f/-g.typ', 'h')
    ctx.write('image.svg', '<svg/>')
    const bin = fs.mkdtempSync(Path.join(os.tmpdir(), 'typst-bin-'))
    fs.writeFileSync(
      Path.join(bin, 'typst-0.15.1'),
      '#!/bin/sh\ncd "$3" && pwd >"$OUT/copy" && for f in main.typ "e f/-g.typ" image.svg output.sync.typ; do cat "./$f"; echo; done >"$OUT/text"\n' +
        'echo "[[[0, 1, 1, 0, 0]]]"',
      { mode: 0o755 }
    )
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      OUT: bin,
    }
    ctx.run.mockImplementation(async ([program, ...args]) => ({
      stdout: execFileSync(
        program,
        args.map(arg => arg.replace('$COMPILE_DIR', ctx.dir)),
        { env, encoding: 'utf8' }
      ),
    }))
    ctx.compile()
    await ctx.fromCode('main.typ', 1)

    const text = fs.readFileSync(Path.join(bin, 'text'), 'utf8')
    const number = text.includes('h#metadata((1, 1))') ? 0 : 1
    expect(text).toContain(
      `= A\n#metadata((${number}, 1))<__sync>\n` +
        `b \\ #metadata((${number}, 2))<__sync>\n` +
        `https://c.d #metadata((${number}, 3))<__sync>\n` +
        '#include "e f/-g.typ"\n'
    )
    expect(text).toContain('<svg/>')
    expect(text).toContain('#include "/main.typ"\n#context ')
    expect(fs.readFileSync(Path.join(ctx.dir, 'main.typ'), 'utf8')).toBe(
      '= A\nb \\\nhttps://c.d\n#include "e f/-g.typ"'
    )
    const copy = fs.readFileSync(Path.join(bin, 'copy'), 'utf8').trim()
    expect(fs.existsSync(copy)).toBe(false)
    fs.rmSync(bin, { recursive: true })
  })
})
