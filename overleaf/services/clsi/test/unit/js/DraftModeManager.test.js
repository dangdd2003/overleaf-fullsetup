import { expect, describe, beforeEach, afterEach, it } from 'vitest'
import Path from 'node:path'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'

const MODULE_PATH = Path.join(
  import.meta.dirname,
  '../../../app/js/DraftModeManager'
)

describe('DraftModeManager', () => {
  beforeEach(async ctx => {
    ctx.DraftModeManager = (await import(MODULE_PATH)).default
    ctx.tmpDir = fs.mkdtempSync(Path.join(os.tmpdir(), 'draft-mode-test-'))
    ctx.filename = Path.join(ctx.tmpDir, 'filename.tex')
    ctx.contents = `\
\\documentclass{article}
\\begin{document}
Hello world
\\end{document}\
`
    fs.writeFileSync(ctx.filename, ctx.contents)
  })

  afterEach(ctx => {
    fs.rmSync(ctx.tmpDir, { recursive: true })
  })

  describe('injectDraftMode', () => {
    it('prepends a special command to the beginning of the file', async ctx => {
      await ctx.DraftModeManager.promises.injectDraftMode(
        ctx.tmpDir,
        'filename.tex'
      )
      const contents = await fsPromises.readFile(ctx.filename, {
        encoding: 'utf8',
      })
      expect(contents).to.equal(
        '\\PassOptionsToPackage{draft}{graphicx}\\PassOptionsToPackage{draft}{graphics}' +
          ctx.contents
      )
    })

    it('does not read or change a file that a symlink leads to', async ctx => {
      const link = Path.join(ctx.tmpDir, 'link.tex')
      fs.symlinkSync('filename.tex', link)
      await expect(
        ctx.DraftModeManager.promises.injectDraftMode(ctx.tmpDir, 'link.tex')
      ).to.be.rejectedWith('ELOOP')
      expect(fs.readFileSync(ctx.filename, 'utf8')).to.equal(ctx.contents)
    })
  })
})
