import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MODULE_PATH = path.join(
  import.meta.dirname,
  '../../../app/js/OutputCacheManager'
)

describe('OutputCacheManager', () => {
  describe('savePageFiles', () => {
    beforeEach(async ctx => {
      ctx.root = await fs.mkdtemp(path.join(os.tmpdir(), 'output-cache-'))
      ctx.outputDir = path.join(ctx.root, 'output')
      ctx.buildId = `${Date.now().toString(16)}-0123456789abcdef`
      ctx.buildDir = path.join(ctx.outputDir, 'generated-files', ctx.buildId)
      await fs.mkdir(ctx.buildDir, { recursive: true })
      await fs.writeFile(path.join(ctx.buildDir, 'output.pdf'), 'full')

      vi.doMock('@overleaf/settings', () => ({
        default: { path: { outputDir: ctx.root } },
      }))
      ctx.OutputCacheManager = (await import(MODULE_PATH)).default
      ctx.save = (...pages) =>
        ctx.OutputCacheManager.promises.savePageFiles(
          ctx.outputDir,
          ctx.buildId,
          pages.map(page => Buffer.from(page))
        )
      ctx.list = async () => (await fs.readdir(ctx.buildDir)).sort()
    })

    afterEach(async ctx => {
      vi.restoreAllMocks()
      await fs.rm(ctx.root, { recursive: true, force: true })
    })

    it('writes the pages in order next to the full build', async ctx => {
      const files = await ctx.save('one', 'three')
      expect(files).to.have.length(2)
      for (const [i, content] of ['one', 'three'].entries()) {
        const { path: name, ...rest } = files[i]
        expect(name).to.match(/^page-[0-9a-f]{16}\.pdf$/)
        expect(rest).to.deep.equal({
          type: 'pdf',
          build: ctx.buildId,
          size: content.length,
        })
        expect(
          await fs.readFile(path.join(ctx.buildDir, name), 'utf8')
        ).to.equal(content)
      }
      expect(await ctx.list()).to.include('output.pdf')
    })

    it('keeps only the files of the newest two answers', async ctx => {
      const userFile = 'page-0123456789abcdef.pdf'
      await fs.writeFile(path.join(ctx.buildDir, userFile), 'from the user')
      await ctx.save('a', 'b')
      const second = await ctx.save('c', 'd')
      const third = await ctx.save('e')
      expect(await ctx.list()).to.deep.equal(
        [
          'output.pdf',
          userFile,
          ...[...second, ...third].map(file => file.path),
        ].sort()
      )
    })

    it('keeps the SyncTeX file next to the last page, as long as the page', async ctx => {
      const save = (pages, synctex) =>
        ctx.OutputCacheManager.promises.savePageFiles(
          ctx.outputDir,
          ctx.buildId,
          pages.map(page => Buffer.from(page)),
          synctex && Buffer.from(synctex)
        )
      const files = await save(['a', 'b'], 'map')
      expect(files).to.have.length(2)
      const name = ctx.OutputCacheManager.pageSynctexFile(files[1].path)
      expect(name).to.match(/^page-[0-9a-f]{16}\.synctex\.gz$/)
      const file = path.join(ctx.buildDir, name)
      expect(await fs.readFile(file, 'utf8')).to.equal('map')
      await save(['c'])
      expect(await ctx.list()).to.include(name)
      await save(['d'])
      expect(await ctx.list()).not.to.include(name)
    })

    it('rejects and creates nothing when the build is gone', async ctx => {
      await fs.rm(ctx.outputDir, { recursive: true })
      await expect(ctx.save('a')).to.be.rejectedWith('ENOENT')
      expect(await fs.readdir(ctx.root)).to.deep.equal([])
    })

    it('rejects an invalid build id', async ctx => {
      ctx.buildId = '../x'
      await expect(ctx.save('a')).to.be.rejectedWith('invalid build id')
    })

    it('creates files exclusively and removes them when a later one fails', async ctx => {
      const writeFile = fs.writeFile
      const spy = vi
        .spyOn(fs, 'writeFile')
        .mockImplementationOnce(writeFile)
        .mockRejectedValueOnce(new Error('disk full'))
      await expect(ctx.save('a', 'b')).to.be.rejectedWith('disk full')
      expect(spy.mock.calls[0][2]).to.deep.equal({ flag: 'wx' })
      expect(await ctx.list()).to.deep.equal(['output.pdf'])
    })

    it('waits for other operations on the output dir', async ctx => {
      const order = []
      const { promise, resolve } = Promise.withResolvers()
      const first = ctx.OutputCacheManager.promises
        .queueDirOperation(ctx.outputDir, () => promise)
        .then(() => order.push('first'))
      const save = ctx.save('a').then(() => order.push('save'))
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(await ctx.list()).to.deep.equal(['output.pdf'])
      resolve()
      await Promise.all([first, save])
      expect(order).to.deep.equal(['first', 'save'])
    })

    it('does not change when the build expires', async ctx => {
      const { expireOutputFiles } = ctx.OutputCacheManager.promises
      await ctx.save('a')
      await expireOutputFiles(ctx.outputDir, {})
      expect(await ctx.list()).to.have.length(2)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 91 * 60 * 1000)
      await expireOutputFiles(ctx.outputDir, {})
      expect(await fs.readdir(ctx.root)).to.deep.equal([])
      await expect(ctx.save('a')).to.be.rejectedWith('ENOENT')
    })
  })
})
