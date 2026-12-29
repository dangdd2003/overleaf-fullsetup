import { describe, beforeEach, afterEach, it, expect } from 'vitest'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const modulePath = path.join(import.meta.dirname, '../../../app/js/TikzManager')

describe('TikzManager', () => {
  beforeEach(async ctx => {
    ctx.TikzManager = (await import(modulePath)).default
    ctx.compileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tikz-manager-'))
    ctx.mainFile = 'main.tex'
    ctx.write = content =>
      fs.writeFileSync(path.join(ctx.compileDir, ctx.mainFile), content)
  })

  afterEach(ctx => {
    fs.rmSync(ctx.compileDir, { recursive: true })
  })

  describe('checkMainFile', () => {
    beforeEach(ctx => {
      ctx.check = (resources = [{ path: 'main.tex' }]) =>
        ctx.TikzManager.promises.checkMainFile(
          ctx.compileDir,
          ctx.mainFile,
          resources
        )
    })

    it('is false if there is already an output.tex file in the resources', async ctx => {
      ctx.write('hello \\tikzexternalize')
      const resources = [{ path: 'main.tex' }, { path: 'output.tex' }]
      expect(await ctx.check(resources)).to.equal(false)
    })

    it.for([
      ['hello \\tikzexternalize', true],
      ['hello', false],
      ['hello \\usepackage[random-options]{pstool}', true],
      ['hello \\usepackage[random-options]{auto-pst-pdf}', true],
    ])('looks at the main file: %j', async ([content, expected], ctx) => {
      ctx.write(content)
      expect(await ctx.check()).to.equal(expected)
    })

    it('does not look at a file outside of the project', async ctx => {
      const target = `${ctx.compileDir}.other`
      fs.writeFileSync(target, 'hello \\tikzexternalize')
      try {
        fs.symlinkSync(target, path.join(ctx.compileDir, ctx.mainFile))
        expect(await ctx.check()).to.equal(false)
      } finally {
        fs.rmSync(target)
      }
    })

    it('is false without a main file', async ctx => {
      ctx.mainFile = 'folder/main.tex'
      expect(await ctx.check()).to.equal(false)
    })
  })

  describe('injectOutputFile', () => {
    beforeEach(ctx => {
      ctx.content = `\
\\documentclass{article}
\\usepackage{tikz}
\\tikzexternalize
\\begin{document}
Hello world
\\end{document}\
`
      ctx.write(ctx.content)
      ctx.output = path.join(ctx.compileDir, 'output.tex')
      ctx.inject = () =>
        ctx.TikzManager.promises.injectOutputFile(ctx.compileDir, ctx.mainFile)
    })

    it('writes out the same file as output.tex', async ctx => {
      await ctx.inject()
      expect(fs.readFileSync(ctx.output, 'utf8')).to.equal(ctx.content)
    })

    it('replaces a symlink that a compile left', async ctx => {
      const target = `${ctx.compileDir}.other`
      fs.symlinkSync(target, ctx.output)
      await ctx.inject()
      expect(fs.lstatSync(ctx.output).isFile()).to.equal(true)
      expect(fs.existsSync(target)).to.equal(false)
    })

    it('refuses a main file outside of the project', async ctx => {
      ctx.mainFile = '../main.tex'
      await expect(ctx.inject()).to.be.rejectedWith('outside of the folder')
    })
  })
})
