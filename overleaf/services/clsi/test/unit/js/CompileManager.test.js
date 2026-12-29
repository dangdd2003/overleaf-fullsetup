import { vi, expect, describe, beforeEach, it } from 'vitest'
import Path from 'node:path'
import { gzipSync } from 'node:zlib'
import sinon from 'sinon'
import Metrics from '../../../app/js/Metrics.js'

const MODULE_PATH = Path.join(
  import.meta.dirname,
  '../../../app/js/CompileManager'
)

describe('CompileManager', () => {
  beforeEach(async ctx => {
    ctx.projectId = 'project-id-123'
    ctx.userId = '1234'
    ctx.resources = 'mock-resources'
    ctx.outputFiles = [
      {
        path: 'output.log',
        type: 'log',
      },
      {
        path: 'output.pdf',
        type: 'pdf',
      },
    ]
    ctx.buildFiles = [
      {
        path: 'output.log',
        type: 'log',
        build: '1234-5678',
      },
      {
        path: 'output.pdf',
        type: 'pdf',
        build: '1234-5678',
      },
    ]
    ctx.buildId = '00000000000-0000000000000000'
    ctx.commandOutput = 'Dummy output'
    ctx.compileBaseDir = '/compile/dir'
    ctx.outputBaseDir = '/output/dir'
    ctx.compileDir = `${ctx.compileBaseDir}/${ctx.projectId}-${ctx.userId}`
    ctx.outputDir = `${ctx.outputBaseDir}/${ctx.projectId}-${ctx.userId}`

    ctx.LatexRunner = {
      promises: {
        runLatex: sinon.stub().resolves({}),
      },
    }
    ctx.ResourceWriter = {
      promises: {
        syncResourcesToDisk: sinon.stub().resolves(ctx.resources),
      },
    }
    ctx.OutputFileFinder = {
      promises: {
        findOutputFiles: sinon.stub().resolves({
          outputFiles: ctx.outputFiles,
          allEntries: ctx.outputFiles.map(f => f.path).concat(['main.tex']),
        }),
      },
    }
    ctx.OutputCacheManager = {
      BUILD_REGEX: /^[0-9a-f]+-[0-9a-f]+$/,
      PAGE_FILE_REGEX: /^page-[0-9a-f]{16}\.pdf$/,
      CACHE_SUBDIR: 'generated-files',
      pageSynctexFile: file => file.replace('.pdf', '.synctex.gz'),
      promises: {
        queueDirOperation: sinon.stub().callsArg(1),
        saveOutputFiles: sinon
          .stub()
          .resolves({ outputFiles: ctx.buildFiles, buildId: ctx.buildId }),
      },
    }
    ctx.Settings = {
      path: {
        compilesDir: ctx.compileBaseDir,
        outputDir: ctx.outputBaseDir,
        synctexBaseDir: sinon.stub(),
      },
      clsi: {
        docker: {
          image: 'SOMEIMAGE',
        },
      },
    }
    ctx.Settings.path.synctexBaseDir
      .withArgs(`${ctx.projectId}-${ctx.userId}`)
      .returns(ctx.compileDir)
    ctx.child_process = {
      exec: sinon.stub(),
      execFile: sinon.stub().yields(),
    }
    ctx.CommandRunner = {
      canRunSyncTeXInOutputDir: sinon.stub().returns(false),
      promises: {
        run: sinon.stub().callsFake((_1, _2, _3, _4, _5, _6, compileGroup) => {
          if (compileGroup === 'synctex' || compileGroup === 'synctex-output') {
            return Promise.resolve({ stdout: ctx.commandOutput })
          } else {
            return Promise.resolve({
              stdout: 'Encoding: ascii\nWords in text: 2',
            })
          }
        }),
      },
    }
    ctx.DraftModeManager = {
      promises: {
        injectDraftMode: sinon.stub().resolves(),
      },
    }
    ctx.TikzManager = {
      promises: {
        checkMainFile: sinon.stub().resolves(false),
      },
    }
    ctx.lock = {
      release: sinon.stub(),
      extend: sinon.stub(),
      resumeExpiry: sinon.stub(),
    }
    ctx.LockManager = {
      acquire: sinon.stub().returns(ctx.lock),
    }
    ctx.SynctexOutputParser = {
      parseViewOutput: sinon.stub(),
      parseEditOutput: sinon.stub(),
    }

    ctx.dirStats = {
      isDirectory: sinon.stub().returns(true),
    }
    ctx.fileStats = {
      isFile: sinon.stub().returns(true),
    }
    ctx.fsPromises = {
      lstat: sinon.stub(),
      stat: sinon.stub(),
      readFile: sinon.stub(),
      mkdir: sinon.stub().resolves(),
      rm: sinon.stub().resolves(),
      unlink: sinon.stub().resolves(),
      rmdir: sinon.stub().resolves(),
    }
    ctx.fsPromises.lstat.withArgs(ctx.compileDir).resolves(ctx.dirStats)
    ctx.fsPromises.lstat
      .withArgs(Path.join(ctx.compileDir, 'output.synctex.gz'))
      .resolves(ctx.fileStats)

    ctx.CLSICacheHandler = {
      notifyCLSICacheAboutBuild: sinon.stub(),
      downloadLatestCompileCache: sinon.stub().resolves(),
      downloadOutputDotSynctexFromCompileCache: sinon.stub().resolves(),
    }

    ctx.HistoryResourceWriter = {
      syncResourcesToDisk: sinon.stub().resolves({
        resourceList: ctx.resources,
        baseHistoryVersion: undefined,
      }),
      saveSlowPngList: sinon.stub().resolves(),
    }

    ctx.Png2Pdf = {
      isEnabled: sinon.stub().returns(true),
    }

    ctx.LatexMetrics = { enableLatexMkMetrics: sinon.stub() }

    ctx.StatsManager = { sampleRequest: sinon.stub().returns(false) }

    vi.doMock('../../../app/js/LatexRunner', () => ({
      default: ctx.LatexRunner,
    }))

    vi.doMock('../../../app/js/ResourceWriter', () => ({
      default: ctx.ResourceWriter,
    }))

    vi.doMock('../../../app/js/OutputFileFinder', () => ({
      default: ctx.OutputFileFinder,
    }))

    vi.doMock('../../../app/js/OutputCacheManager', () => ({
      default: ctx.OutputCacheManager,
    }))

    vi.doMock('@overleaf/settings', () => ({
      default: ctx.Settings,
    }))

    ctx.logger = {
      debug: sinon.stub(),
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
    }
    vi.doMock('@overleaf/logger', () => ({
      default: ctx.logger,
    }))

    vi.doMock('@overleaf/metrics', () => ({
      default: {
        inc: sinon.stub(),
        timing: sinon.stub(),
        gauge: sinon.stub(),
        Timer: sinon.stub().returns({ done: sinon.stub() }),
      },
    }))

    vi.doMock('child_process', () => ({
      default: ctx.child_process,
    }))

    vi.doMock('../../../app/js/CommandRunner', () => ({
      default: ctx.CommandRunner,
    }))

    ctx.TexLiveContainer = {
      log: sinon.stub(),
      getRefusal: sinon.stub(),
      isPlainImage: sinon.stub().returns(false),
      yearOf: image => image && 2024,
      isFinishing: sinon.stub(),
      setBuild: sinon.stub(),
      supersede: sinon.stub(),
      FILES_DIR: '.compiler-init',
      OUTPUT_DIR: '/output',
      promises: {
        prepareSync: sinon.stub().resolves(false),
        getContainer: sinon.stub().resolves({}),
        run: sinon.stub().resolves({ stdout: '' }),
        stop: sinon.stub().resolves(),
        release: sinon.stub().resolves(),
        destroy: sinon.stub().resolves(),
      },
    }
    vi.doMock('../../../app/js/TexLiveContainer', () => ({
      default: ctx.TexLiveContainer,
    }))

    ctx.TypstSync = {
      remember: sinon.stub(),
      has: sinon.stub().returns(false),
      fromCode: sinon.stub(),
      fromPdf: sinon.stub(),
    }
    vi.doMock('../../../app/js/TypstSync', () => ({
      default: ctx.TypstSync,
    }))

    ctx.TypstPackages = {
      findImports: sinon.stub().resolves(['cetz:0.3.4']),
      add: sinon.stub().returns(new Promise(() => {})), // never waited for
    }
    vi.doMock('../../../app/js/TypstPackages', () => ({
      default: ctx.TypstPackages,
    }))

    vi.doMock('../../../app/js/DraftModeManager', () => ({
      default: ctx.DraftModeManager,
    }))

    vi.doMock('../../../app/js/TikzManager', () => ({
      default: ctx.TikzManager,
    }))

    vi.doMock('../../../app/js/LockManager', () => ({
      default: ctx.LockManager,
    }))

    vi.doMock('../../../app/js/SynctexOutputParser', () => ({
      default: ctx.SynctexOutputParser,
    }))

    vi.doMock('fs/promises', () => ({
      default: ctx.fsPromises,
    }))

    vi.doMock('../../../app/js/CLSICacheHandler', () => ({
      default: ctx.CLSICacheHandler,
    }))

    vi.doMock(
      '../../../app/js/HistoryResourceWriter',
      () => ctx.HistoryResourceWriter
    )

    vi.doMock('../../../app/js/UntrustedFiles', () => ({
      within: (folder, path, fn) => fn(Path.join(folder, path)),
    }))

    vi.doMock('../../../app/js/Png2Pdf', () => ({
      default: ctx.Png2Pdf,
    }))

    vi.doMock('../../../app/js/LatexMetrics', () => ({
      default: ctx.LatexMetrics,
    }))

    vi.doMock('../../../app/js/StatsManager', () => ({
      default: ctx.StatsManager,
    }))

    vi.doMock('../../../app/js/Metrics', () => ({
      default: Metrics,
    }))

    ctx.CompileManager = (await import(MODULE_PATH)).default
  })

  describe('doCompileWithLock', () => {
    beforeEach(ctx => {
      ctx.request = {
        resources: ctx.resources,
        rootResourcePath: (ctx.rootResourcePath = 'main.tex'),
        project_id: ctx.projectId,
        user_id: ctx.userId,
        compiler: (ctx.compiler = 'pdflatex'),
        timeout: (ctx.timeout = 42000),
        imageName: (ctx.image = 'example.com/image'),
        flags: (ctx.flags = ['-file-line-error']),
        compileGroup: (ctx.compileGroup = 'compile-group'),
        stopOnFirstError: false,
        metricsOpts: {
          path: 'clsi-perf',
          method: 'minimal',
          compile: 'initial',
        },
      }
      ctx.env = {
        OVERLEAF_PROJECT_ID: ctx.projectId,
      }
    })

    describe('packages of Typst', () => {
      const compile = ctx =>
        ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})

      it('are looked for at the start, and downloaded after the compile', async ctx => {
        ctx.request.compiler = 'typst'
        await compile(ctx)
        expect(ctx.TypstPackages.findImports).to.have.been.calledOnceWithExactly(
          ctx.compileDir
        )
        const imports = ctx.TypstPackages.findImports.firstCall.returnValue
        expect(ctx.TypstPackages.add).to.have.been.calledOnceWithExactly(
          imports
        )
        expect(ctx.TypstPackages.add).to.have.been.calledAfter(
          ctx.LatexRunner.promises.runLatex
        )
      })

      it('are downloaded after a compile that failed, too', async ctx => {
        ctx.request.compiler = 'typst'
        ctx.LatexRunner.promises.runLatex.rejects(new Error('failed'))
        await expect(compile(ctx)).to.be.rejectedWith('failed')
        expect(ctx.TypstPackages.add).to.have.been.calledOnce
      })

      it('do not matter for LaTeX', async ctx => {
        await compile(ctx)
        expect(ctx.TypstPackages.findImports).not.to.have.been.called
        expect(ctx.TypstPackages.add).not.to.have.been.called
      })
    })

    it('immediately propagates worker capacity rejection without starting latex', async ctx => {
      const error = new Error('worker full')
      ctx.LockManager.acquire.throws(error)
      await expect(
        ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      ).to.be.rejectedWith(error)
      expect(ctx.LockManager.acquire).to.have.been.calledOnce
      expect(ctx.LatexRunner.promises.runLatex).not.to.have.been.called
    })

    it('restores the cache on retry after a first compile is rejected at capacity', async ctx => {
      ctx.request.compileFromClsiCache = true
      // Recursive mkdir returns a path only on the call that creates the directory.
      ctx.fsPromises.mkdir.onFirstCall().resolves(ctx.compileDir)
      ctx.LockManager.acquire.onFirstCall().throws(new Error('worker full'))
      const compile = () => ctx.CompileManager.promises.doCompileWithLock({ ...ctx.request }, {}, {})
      const restore = ctx.CLSICacheHandler.downloadLatestCompileCache

      await expect(compile()).to.be.rejectedWith('worker full')
      expect(restore).not.to.have.been.called
      await compile()
      expect(restore).to.have.been.calledOnceWithExactly(ctx.projectId, ctx.userId, ctx.compileDir)
      expect(restore).to.have.been.calledBefore(ctx.ResourceWriter.promises.syncResourcesToDisk)
      await compile()
      expect(restore).to.have.been.calledOnce
    })

    for (const created of [true, false]) {
      it(`releases the lock on disconnect during directory setup (new dir: ${created})`, async ctx => {
        const abort = new AbortController()
        ctx.request.admissionSignal = abort.signal
        const setup = Promise.withResolvers()
        ctx.fsPromises.mkdir.returns(setup.promise)
        const result = ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        abort.abort()
        setup.resolve(created ? ctx.compileDir : undefined)
        await expect(result).to.be.rejectedWith('compile cancelled')
        if (created) {
          expect(ctx.fsPromises.rmdir).to.have.been.calledOnceWithExactly(ctx.compileDir)
        } else {
          expect(ctx.fsPromises.rmdir).not.to.have.been.called
        }
        expect(ctx.ResourceWriter.promises.syncResourcesToDisk).not.to.have.been.called
        expect(ctx.lock.release).to.have.been.calledOnce
      })
    }

    it('releases the lock when creating the compile directory fails', async ctx => {
      ctx.fsPromises.mkdir.rejects(new Error('disk full'))
      await expect(ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {}))
        .to.be.rejectedWith('disk full')
      expect(ctx.lock.release).to.have.been.calledOnce
    })

    it('does not start latex when stopped during resource sync', async ctx => {
      const syncing = Promise.withResolvers()
      const resources = Promise.withResolvers()
      const released = Promise.withResolvers()
      ctx.request.timeout = -1
      ctx.ResourceWriter.promises.syncResourcesToDisk.callsFake(() => {
        syncing.resolve()
        return resources.promise
      })
      ctx.LockManager.getExistingLock = sinon.stub().withArgs(ctx.compileDir).returns(ctx.lock)
      ctx.lock.waitForRelease = () => released.promise
      ctx.lock.release.callsFake(released.resolve)
      ctx.LatexRunner.promises.killLatex = sinon.stub().resolves()

      const { doCompileWithLock, stopCompile } = ctx.CompileManager.promises
      const result = doCompileWithLock(ctx.request, {}, {})
      await syncing.promise
      const stopped = stopCompile(ctx.projectId, ctx.userId)
      expect(ctx.lock.release).not.to.have.been.called
      resources.resolve(ctx.resources)

      const [outcome] = await Promise.allSettled([result])
      await stopped
      expect(ctx.LatexRunner.promises.runLatex).not.to.have.been.called
      expect(outcome.status).to.equal('rejected')
      expect(outcome.reason).to.have.property('terminated', true)
      expect(ctx.lock.release).to.have.been.calledOnce
    })

    it('does not start latex after disconnect during resource sync', async ctx => {
      const abort = new AbortController()
      const syncing = Promise.withResolvers()
      const resources = Promise.withResolvers()
      ctx.request.admissionSignal = abort.signal
      ctx.ResourceWriter.promises.syncResourcesToDisk.callsFake(() => {
        syncing.resolve()
        return resources.promise
      })
      const result = ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      await syncing.promise
      abort.abort()
      resources.resolve(ctx.resources)
      await expect(result).to.be.rejectedWith('compile cancelled')
      expect(ctx.LatexRunner.promises.runLatex).not.to.have.been.called
      expect(ctx.lock.release).to.have.been.calledOnce
    })

    it('does not kill later work after an unlimited compile completes', async ctx => {
      const abort = new AbortController()
      ctx.request.timeout = -1
      ctx.request.admissionSignal = abort.signal
      ctx.LatexRunner.promises.killLatex = sinon.stub().resolves()
      await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      abort.abort()
      expect(ctx.LatexRunner.promises.killLatex).not.to.have.been.called
      expect(ctx.lock.release).to.have.been.calledOnce
    })

    for (const docker of [true, false]) {
      it(`waits for disconnect kill before releasing unlimited compile lock (docker=${docker})`, async ctx => {
        ctx.Settings.clsi.dockerRunner = docker
        ctx.request.timeout = -1
        const abort = new AbortController()
        ctx.request.admissionSignal = abort.signal
        const started = Promise.withResolvers()
        const latex = Promise.withResolvers()
        const kill = Promise.withResolvers()
        ctx.LatexRunner.promises.runLatex.callsFake(() => {
          started.resolve()
          return latex.promise
        })
        ctx.LatexRunner.promises.killLatex = sinon.stub().returns(kill.promise)
        const result = ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        await started.promise
        abort.abort()
        expect(ctx.LatexRunner.promises.killLatex).to.have.been.calledOnce
        latex.resolve({})
        await new Promise(resolve => setImmediate(resolve))
        expect(ctx.lock.release).not.to.have.been.called
        kill.resolve()
        await result
        expect(ctx.lock.release).to.have.been.calledOnce
        abort.abort()
        expect(ctx.LatexRunner.promises.killLatex).to.have.been.calledOnce
      })

      it(`keeps unlimited latex locked (docker=${docker})`, async ctx => {
        ctx.Settings.clsi.dockerRunner = docker
        ctx.request.timeout = -1
        let finish
        let started
        const running = new Promise(resolve => {
          started = resolve
        })
        ctx.LatexRunner.promises.runLatex.callsFake(() => {
          started()
          return new Promise(resolve => {
            finish = resolve
          })
        })
        const result = ctx.CompileManager.promises.doCompileWithLock(
          ctx.request,
          {},
          {}
        )
        await running
        expect(ctx.lock.extend).to.have.been.calledWith(Infinity)
        expect(ctx.lock.release).not.to.have.been.called
        finish({})
        await result
        expect(ctx.lock.resumeExpiry).to.have.been.calledOnce
        expect(ctx.lock.release).to.have.been.calledOnce
      })
    }

    describe('when the project is locked', () => {
      beforeEach(async ctx => {
        const error = new Error('locked')
        ctx.LockManager.acquire.throws(error)
        await expect(
          ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        ).to.be.rejectedWith(error)
      })

      it('should not touch the compile directory', ctx => {
        expect(ctx.fsPromises.mkdir).not.to.have.been.called
      })

      it('should not run LaTeX', ctx => {
        expect(ctx.LatexRunner.promises.runLatex).not.to.have.been.called
      })
    })

    describe('normally', () => {
      beforeEach(async ctx => {
        ctx.result = await ctx.CompileManager.promises.doCompileWithLock(
          ctx.request,
          {},
          {}
        )
      })

      it('should ensure that the compile directory exists', ctx => {
        expect(ctx.fsPromises.mkdir).to.have.been.calledWith(ctx.compileDir, {
          recursive: true,
        })
      })

      it('should write the resources to disk', ctx => {
        expect(
          ctx.ResourceWriter.promises.syncResourcesToDisk
        ).to.have.been.calledWith(ctx.request, ctx.compileDir)
      })

      it('should run LaTeX', ctx => {
        expect(ctx.LatexRunner.promises.runLatex).to.have.been.calledWith(
          `${ctx.projectId}-${ctx.userId}`,
          {
            directory: ctx.compileDir,
            mainFile: ctx.rootResourcePath,
            compiler: ctx.compiler,
            timeout: ctx.timeout,
            image: ctx.image,
            flags: ctx.flags,
            environment: ctx.env,
            compileGroup: ctx.compileGroup,
            stopOnFirstError: ctx.request.stopOnFirstError,
            stats: sinon.match.object,
            timings: sinon.match.object,
          }
        )
      })

      it('should find the output files', ctx => {
        expect(
          ctx.OutputFileFinder.promises.findOutputFiles
        ).to.have.been.calledWith(ctx.resources, ctx.compileDir)
      })

      it('should return the output files', ctx => {
        expect(ctx.result.outputFiles).to.equal(ctx.buildFiles)
      })

      it('should not inject draft mode by default', ctx => {
        expect(ctx.DraftModeManager.promises.injectDraftMode).not.to.have.been
          .called
      })
    })

    describe('with performance metric collection', () => {
      it('should enable latexmk metrics when sampleRequest returns true', async ctx => {
        ctx.StatsManager.sampleRequest.returns(true)
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        expect(ctx.LatexMetrics.enableLatexMkMetrics).to.have.been.calledWith(
          sinon.match.object
        )
      })

      it('should enable latexmk metrics when sampleRequest returns false', async ctx => {
        ctx.StatsManager.sampleRequest.returns(false)
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        expect(ctx.LatexMetrics.enableLatexMkMetrics).to.have.been.calledWith(
          sinon.match.object
        )
      })

      it('should enable latexmk metrics when sampleRequest returns undefined', async ctx => {
        ctx.StatsManager.sampleRequest.returns(undefined)
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        expect(ctx.LatexMetrics.enableLatexMkMetrics).to.have.been.calledWith(
          sinon.match.object
        )
      })
    })

    describe('with draft mode', () => {
      beforeEach(async ctx => {
        ctx.request.draft = true
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      })

      it('should inject the draft mode header', ctx => {
        expect(
          ctx.DraftModeManager.promises.injectDraftMode
        ).to.have.been.calledWith(ctx.compileDir, ctx.rootResourcePath)
      })
    })

    describe('with the enableCheckpoint option', () => {
      beforeEach(ctx => {
        ctx.baseImage = 'example.com/texlive-full:2025.1'
        ctx.checkpointingImage = `${ctx.baseImage}.checkpointing`
        ctx.request.imageName = ctx.baseImage
        ctx.request.enableCheckpoint = true
        ctx.Settings.clsi.docker.allowedImages = [
          ctx.baseImage,
          ctx.checkpointingImage,
        ]
      })

      it('should compile on the checkpointing variant of the image', async ctx => {
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        const { image, environment } =
          ctx.LatexRunner.promises.runLatex.args[0][1]
        expect(image).to.equal(ctx.checkpointingImage)
        expect(environment).to.have.property('ENABLE_CHECKPOINT', '1')
      })

      it('should log an error and compile on the base image when there is no checkpointing variant', async ctx => {
        ctx.Settings.clsi.docker.allowedImages = [ctx.baseImage]
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        const { image, environment } =
          ctx.LatexRunner.promises.runLatex.args[0][1]
        expect(image).to.equal(ctx.baseImage)
        expect(environment).to.not.have.property('ENABLE_CHECKPOINT')
        expect(ctx.logger.error).to.have.been.calledWith(
          sinon.match({ imageName: ctx.baseImage })
        )
      })

      it('should log an error and compile on the base image when there is no allow list', async ctx => {
        delete ctx.Settings.clsi.docker.allowedImages
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        const { image, environment } =
          ctx.LatexRunner.promises.runLatex.args[0][1]
        expect(image).to.equal(ctx.baseImage)
        expect(environment).to.not.have.property('ENABLE_CHECKPOINT')
        expect(ctx.logger.error).to.have.been.called
      })

      it('should log an error and compile without an image when none is requested', async ctx => {
        delete ctx.request.imageName
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        const { image, environment } =
          ctx.LatexRunner.promises.runLatex.args[0][1]
        expect(image).to.be.undefined
        expect(environment).to.not.have.property('ENABLE_CHECKPOINT')
        expect(ctx.logger.error).to.have.been.called
      })
    })

    describe('with Typst', () => {
      const compile = async ctx => {
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        return ctx.LatexRunner.promises.runLatex.args[0][1]
      }

      beforeEach(ctx => {
        ctx.request.compiler = 'typst'
        ctx.request.imageName = 'example.com/texlive-full:2024.1'
        ctx.Settings.clsi.docker.typstImage = 'example.com/typst:latest'
      })

      it('should compile in the Typst image, with the version of the project', async ctx => {
        ctx.request.typstVersion = '0.12.0'
        const { image, environment } = await compile(ctx)
        expect(image).to.equal('example.com/typst:latest')
        expect(environment).to.have.property('TYPST_VERSION', '0.12.0')
      })

      it('should compile with the newest version when the project names none', async ctx => {
        const { image, environment } = await compile(ctx)
        expect(image).to.equal('example.com/typst:latest')
        expect(environment).to.not.have.property('TYPST_VERSION')
      })

      it('should pass on the version without an image for Typst', async ctx => {
        delete ctx.Settings.clsi.docker.typstImage
        ctx.request.typstVersion = '0.12.0'
        const { image, environment } = await compile(ctx)
        expect(image).to.equal('example.com/texlive-full:2024.1')
        expect(environment).to.have.property('TYPST_VERSION', '0.12.0')
      })

      it('should leave the main file as it is in draft mode', async ctx => {
        ctx.request.draft = true
        expect(await compile(ctx)).to.have.property('draft', true)
        expect(ctx.DraftModeManager.promises.injectDraftMode).not.to.have.been
          .called
      })

      it('should compile LaTeX in the TeX Live image', async ctx => {
        ctx.request.compiler = 'pdflatex'
        const { image, environment } = await compile(ctx)
        expect(image).to.equal('example.com/texlive-full:2024.1')
        expect(environment).to.not.have.property('TYPST_VERSION')
      })
    })

    describe('without the enableCheckpoint option', () => {
      beforeEach(async ctx => {
        ctx.request.imageName = 'example.com/texlive-full:2025.1'
        ctx.Settings.clsi.docker.allowedImages = [
          'example.com/texlive-full:2025.1',
          'example.com/texlive-full:2025.1.checkpointing',
        ]
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      })

      it('should not enable checkpointing or change the image', ctx => {
        const { image, environment } =
          ctx.LatexRunner.promises.runLatex.args[0][1]
        expect(image).to.equal('example.com/texlive-full:2025.1')
        expect(environment).to.not.have.property('ENABLE_CHECKPOINT')
      })
    })

    describe('with a check option', () => {
      beforeEach(async ctx => {
        ctx.request.check = 'error'
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      })

      it('should run chktex', ctx => {
        expect(ctx.LatexRunner.promises.runLatex).to.have.been.calledWith(
          `${ctx.projectId}-${ctx.userId}`,
          {
            directory: ctx.compileDir,
            mainFile: ctx.rootResourcePath,
            compiler: ctx.compiler,
            timeout: ctx.timeout,
            image: ctx.image,
            flags: ctx.flags,
            environment: {
              CHKTEX_OPTIONS: '-nall -e9 -e10 -w15 -w16',
              CHKTEX_EXIT_ON_ERROR: 1,
              CHKTEX_ULIMIT_OPTIONS: '-t 5 -v 64000',
              OVERLEAF_PROJECT_ID: ctx.projectId,
            },
            compileGroup: ctx.compileGroup,
            stopOnFirstError: ctx.request.stopOnFirstError,
            stats: sinon.match.object,
            timings: sinon.match.object,
          }
        )
      })
    })

    describe('with a knitr file and check options', () => {
      beforeEach(async ctx => {
        ctx.request.rootResourcePath = 'main.Rtex'
        ctx.request.check = 'error'
        await ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
      })

      it('should not run chktex', ctx => {
        expect(ctx.LatexRunner.promises.runLatex).to.have.been.calledWith(
          `${ctx.projectId}-${ctx.userId}`,
          {
            directory: ctx.compileDir,
            mainFile: 'main.Rtex',
            compiler: ctx.compiler,
            timeout: ctx.timeout,
            image: ctx.image,
            flags: ctx.flags,
            environment: ctx.env,
            compileGroup: ctx.compileGroup,
            stopOnFirstError: ctx.request.stopOnFirstError,
            stats: sinon.match.object,
            timings: sinon.match.object,
          }
        )
      })
    })

    describe('when the compile times out', () => {
      beforeEach(async ctx => {
        const error = new Error('timed out!')
        error.timedout = true
        ctx.LatexRunner.promises.runLatex.rejects(error)
        await expect(
          ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        ).to.be.rejected
      })

      it('should clear the compile directory', ctx => {
        for (const { path } of ctx.buildFiles) {
          expect(ctx.fsPromises.unlink).to.have.been.calledWith(
            ctx.compileDir + '/' + path
          )
        }
        expect(ctx.fsPromises.unlink).to.have.been.calledWith(
          ctx.compileDir + '/main.tex'
        )
        expect(ctx.fsPromises.rmdir).to.have.been.calledWith(ctx.compileDir)
      })
    })

    describe('when the compile is manually stopped', () => {
      beforeEach(async ctx => {
        const error = new Error('terminated!')
        error.terminated = true
        ctx.LatexRunner.promises.runLatex.rejects(error)
        await expect(
          ctx.CompileManager.promises.doCompileWithLock(ctx.request, {}, {})
        ).to.be.rejected
      })

      it('should clear the compile directory', ctx => {
        for (const { path } of ctx.buildFiles) {
          expect(ctx.fsPromises.unlink).to.have.been.calledWith(
            ctx.compileDir + '/' + path
          )
        }
        expect(ctx.fsPromises.unlink).to.have.been.calledWith(
          ctx.compileDir + '/main.tex'
        )
        expect(ctx.fsPromises.rmdir).to.have.been.calledWith(ctx.compileDir)
      })
    })

    describe('with slow pngs from latexmk metrics', () => {
      beforeEach(ctx => {
        ctx.request.isCompileFromHistory = true
        ctx.request.png2pdf = true
      })

      it('should save the slow png list for the next compile', async ctx => {
        const stats = {
          latexmk: {
            'latexmk-png-slow': ['images/alpha.png', 'images/palette.png'],
          },
        }

        await ctx.CompileManager.promises.doCompileWithLock(
          ctx.request,
          stats,
          {}
        )

        expect(
          ctx.HistoryResourceWriter.saveSlowPngList
        ).to.have.been.calledWith(`${ctx.projectId}-${ctx.userId}`, [
          'images/alpha.png',
          'images/palette.png',
        ])
      })

      it('should not fail compile when saving the slow png list fails', async ctx => {
        ctx.HistoryResourceWriter.saveSlowPngList.rejects(
          new Error('save failed')
        )

        await expect(
          ctx.CompileManager.promises.doCompileWithLock(
            ctx.request,
            { latexmk: { 'latexmk-png-slow': ['images/alpha.png'] } },
            {}
          )
        ).to.be.fulfilled
      })
    })
  })

  describe('clearProject', () => {
    it('should clear the compile directory', async ctx => {
      await ctx.CompileManager.promises.clearProject(ctx.projectId, ctx.userId)

      expect(ctx.fsPromises.rm).to.have.been.calledWith(ctx.compileDir, {
        force: true,
        recursive: true,
      })
      expect(ctx.lock.release).to.have.been.calledOnce
    })

    it('should refuse while a compile holds the lock', async ctx => {
      const error = new Error('compile in progress')
      ctx.LockManager.acquire.throws(error)
      await expect(
        ctx.CompileManager.promises.clearProject(ctx.projectId, ctx.userId)
      ).to.be.rejectedWith(error)
      expect(ctx.fsPromises.rm).not.to.have.been.called
    })
  })

  describe('syncing', () => {
    beforeEach(ctx => {
      ctx.page = 1
      ctx.h = 42.23
      ctx.v = 87.56
      ctx.width = 100.01
      ctx.height = 234.56
      ctx.line = 5
      ctx.column = 3
      ctx.filename = 'main.tex'
    })

    describe('sync of a Typst project', () => {
      beforeEach(ctx => {
        ctx.compileName = `${ctx.projectId}-${ctx.userId}`
        ctx.TypstSync.has.withArgs(ctx.compileName).returns(true)
        ctx.Settings.clsi.docker.typstImage = 'typst:latest'
      })

      it('should go from the code to the PDF', async ctx => {
        const positions = [{ page: 1, h: 2, v: 3, width: 4, height: 5 }]
        ctx.TypstSync.fromCode.resolves(positions)
        const result = await ctx.CompileManager.promises.syncFromCode(
          ctx.projectId,
          ctx.userId,
          'main.typ',
          7,
          0,
          {}
        )
        expect(result).to.deep.equal({
          codePositions: positions,
          downloadedFromCache: false,
        })
        const [name, dir, run, ...place] = ctx.TypstSync.fromCode.firstCall.args
        expect([name, dir, ...place]).to.deep.equal([
          ctx.compileName,
          ctx.compileDir,
          'main.typ',
          7,
        ])
        await run(['typst'])
        expect(ctx.TypstPackages.findImports).to.have.been.calledOnceWithExactly(
          ctx.compileDir
        )
        expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
          ctx.compileName,
          ['typst'],
          ctx.compileDir,
          'typst:latest',
          60000,
          {},
          'synctex'
        )
      })

      it('should go from the PDF to the code', async ctx => {
        const lines = [{ file: 'main.typ', line: 7, column: 0 }]
        ctx.TypstSync.fromPdf.resolves(lines)
        const result = await ctx.CompileManager.promises.syncFromPdf(
          ctx.projectId,
          ctx.userId,
          1,
          20,
          30,
          {}
        )
        expect(result).to.deep.equal({
          pdfPositions: lines,
          downloadedFromCache: false,
        })
        expect(ctx.TypstSync.fromPdf.firstCall.args.slice(3)).to.deep.equal([
          1, 20, 30,
        ])
      })
    })

    describe('syncFromCode', () => {
      beforeEach(ctx => {
        ctx.records = [{ page: 1, h: 2, v: 3, width: 4, height: 5 }]
        ctx.SynctexOutputParser.parseViewOutput
          .withArgs(ctx.commandOutput)
          .returns(ctx.records)
      })

      describe('normal case', () => {
        beforeEach(async ctx => {
          ctx.result = await ctx.CompileManager.promises.syncFromCode(
            ctx.projectId,
            ctx.userId,
            ctx.filename,
            ctx.line,
            ctx.column,
            ''
          )
        })

        it('should execute the synctex binary', ctx => {
          const outputFilePath = `${ctx.compileDir}/output.pdf`
          const inputFilePath = `${ctx.compileDir}/${ctx.filename}`
          expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
            `${ctx.projectId}-${ctx.userId}`,
            [
              'synctex',
              'view',
              '-i',
              `${ctx.line}:${ctx.column}:${inputFilePath}`,
              '-o',
              outputFilePath,
            ],
            ctx.compileDir,
            ctx.Settings.clsi.docker.image,
            60000,
            {},
            'synctex'
          )
        })

        it('should return the parsed output', ctx => {
          expect(ctx.result).to.deep.equal({
            codePositions: ctx.records,
            downloadedFromCache: false,
          })
        })
      })

      describe('from cache in docker', () => {
        beforeEach(async ctx => {
          ctx.CommandRunner.canRunSyncTeXInOutputDir.returns(true)
          ctx.Settings.path.synctexBaseDir
            .withArgs(`${ctx.projectId}-${ctx.userId}`)
            .returns('/compile')

          const errNotFound = new Error()
          errNotFound.code = 'ENOENT'
          ctx.outputDir = `${ctx.outputBaseDir}/${ctx.projectId}-${ctx.userId}/${ctx.OutputCacheManager.CACHE_SUBDIR}/${ctx.buildId}`
          const filename = Path.join(ctx.outputDir, 'output.synctex.gz')
          ctx.fsPromises.stat
            .withArgs(ctx.outputDir)
            .onFirstCall()
            .rejects(errNotFound)
          ctx.fsPromises.stat
            .withArgs(ctx.outputDir)
            .onSecondCall()
            .resolves(ctx.dirStats)
          ctx.fsPromises.lstat.withArgs(filename).resolves(ctx.fileStats)
          ctx.CLSICacheHandler.downloadOutputDotSynctexFromCompileCache.resolves(
            true
          )
          ctx.result = await ctx.CompileManager.promises.syncFromCode(
            ctx.projectId,
            ctx.userId,
            ctx.filename,
            ctx.line,
            ctx.column,
            {
              imageName: 'image',
              editorId: '00000000-0000-0000-0000-000000000000',
              buildId: ctx.buildId,
              compileFromClsiCache: true,
            }
          )
        })

        it('should run in output dir', ctx => {
          const outputFilePath = '/compile/output.pdf'
          const inputFilePath = `/compile/${ctx.filename}`
          expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
            `${ctx.projectId}-${ctx.userId}`,
            [
              'synctex',
              'view',
              '-i',
              `${ctx.line}:${ctx.column}:${inputFilePath}`,
              '-o',
              outputFilePath,
            ],
            ctx.outputDir,
            'image',
            60000,
            {},
            'synctex-output'
          )
        })

        it('should return the parsed output', ctx => {
          expect(ctx.result).to.deep.equal({
            codePositions: ctx.records,
            downloadedFromCache: true,
          })
        })
      })

      describe('with a custom imageName', () => {
        const customImageName = 'foo/bar:tag-0'
        beforeEach(async ctx => {
          await ctx.CompileManager.promises.syncFromCode(
            ctx.projectId,
            ctx.userId,
            ctx.filename,
            ctx.line,
            ctx.column,
            { imageName: customImageName }
          )
        })

        it('should execute the synctex binary in a custom docker image', ctx => {
          const outputFilePath = `${ctx.compileDir}/output.pdf`
          const inputFilePath = `${ctx.compileDir}/${ctx.filename}`
          expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
            `${ctx.projectId}-${ctx.userId}`,
            [
              'synctex',
              'view',
              '-i',
              `${ctx.line}:${ctx.column}:${inputFilePath}`,
              '-o',
              outputFilePath,
            ],
            ctx.compileDir,
            customImageName,
            60000,
            {},
            'synctex'
          )
        })
      })
    })

    describe('with a page of Current page mode', () => {
      const pageFile = 'page-0123456789abcdef.pdf'
      const MAP = [
        'SyncTeX Version:1',
        'Input:1:/compile/./main.tex',
        'Input:2:/compile/./other.tex',
        '{50',
        '[1,40:0,0:0,0,0',
        'h1,42:0,0:0,0,0',
        'h2,900:0,0:0,0,0',
        '}50',
      ].join('\n')

      beforeEach(ctx => {
        const name = `${ctx.projectId}-${ctx.userId}`
        ctx.CommandRunner.canRunSyncTeXInOutputDir.returns(true)
        ctx.Settings.path.synctexBaseDir.withArgs(name).returns('/compile')
        ctx.buildDir = Path.join(
          ctx.outputBaseDir,
          name,
          ctx.OutputCacheManager.CACHE_SUBDIR,
          ctx.buildId
        )
        ctx.mapPath = Path.join(ctx.buildDir, 'page-0123456789abcdef.synctex.gz')
        ctx.fsPromises.stat.withArgs(ctx.buildDir).resolves(ctx.dirStats)
        ctx.fsPromises.lstat
          .withArgs(Path.join(ctx.buildDir, 'output.synctex.gz'))
          .resolves(ctx.fileStats)
        ctx.fsPromises.lstat.withArgs(ctx.mapPath).resolves(ctx.fileStats)
        ctx.fsPromises.readFile = sinon.stub()
        ctx.fsPromises.readFile.withArgs(ctx.mapPath).resolves(gzipSync(MAP))
        ctx.opts = { buildId: ctx.buildId, pageFile }
        ctx.target = () =>
          ctx.CommandRunner.promises.run.lastCall.args[1].at(-1)
        ctx.fromCode = (line, file = 'main.tex') =>
          ctx.CompileManager.promises.syncFromCode(
            ctx.projectId,
            ctx.userId,
            file,
            line,
            0,
            ctx.opts
          )
        ctx.fromPdf = () =>
          ctx.CompileManager.promises.syncFromPdf(
            ctx.projectId,
            ctx.userId,
            50,
            1,
            2,
            ctx.opts
          )
      })

      it('looks up a position in the SyncTeX file of the page', async ctx => {
        await ctx.fromPdf()
        expect(ctx.target()).to.equal(`50:1:2:/compile/${pageFile}`)
      })

      it('looks up code that is on the pages up to this one there too', async ctx => {
        await ctx.fromCode(42)
        expect(ctx.target()).to.equal(`/compile/${pageFile}`)
      })

      it('looks up code behind the page in the whole document', async ctx => {
        await ctx.fromCode(43)
        expect(ctx.target()).to.equal('/compile/output.pdf')
        await ctx.fromCode(1, 'unknown.tex')
        expect(ctx.target()).to.equal('/compile/output.pdf')
      })

      it('uses the whole document when the file is broken', async ctx => {
        ctx.fsPromises.readFile.withArgs(ctx.mapPath).resolves(Buffer.from('x'))
        await ctx.fromCode(42)
        expect(ctx.target()).to.equal('/compile/output.pdf')
      })

      it('uses the whole document when the file is gone', async ctx => {
        const gone = Object.assign(new Error(), { code: 'ENOENT' })
        ctx.fsPromises.lstat.withArgs(ctx.mapPath).rejects(gone)
        await ctx.fromPdf()
        expect(ctx.target()).to.equal('50:1:2:/compile/output.pdf')
      })

      it('leaves requests without a page file as they were', async ctx => {
        delete ctx.opts.pageFile
        await ctx.fromPdf()
        expect(ctx.target()).to.equal('50:1:2:/compile/output.pdf')
        await ctx.fromCode(42)
        expect(ctx.target()).to.equal('/compile/output.pdf')
        expect(ctx.fsPromises.readFile).not.to.have.been.called
        expect(ctx.fsPromises.lstat).not.to.have.been.calledWith(ctx.mapPath)
      })

      it('rejects other file names', async ctx => {
        ctx.opts.pageFile = '../output.pdf'
        await expect(ctx.fromPdf()).to.be.rejectedWith('invalid pageFile')
      })
    })

    describe('syncFromPdf', () => {
      beforeEach(ctx => {
        ctx.records = [{ file: 'main.tex', line: 1, column: 1 }]
        ctx.SynctexOutputParser.parseEditOutput
          .withArgs(ctx.commandOutput, ctx.compileDir)
          .returns(ctx.records)
      })

      describe('normal case', () => {
        beforeEach(async ctx => {
          ctx.result = await ctx.CompileManager.promises.syncFromPdf(
            ctx.projectId,
            ctx.userId,
            ctx.page,
            ctx.h,
            ctx.v,
            { imageName: '' }
          )
        })

        it('should execute the synctex binary', ctx => {
          const outputFilePath = `${ctx.compileDir}/output.pdf`
          expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
            `${ctx.projectId}-${ctx.userId}`,
            [
              'synctex',
              'edit',
              '-o',
              `${ctx.page}:${ctx.h}:${ctx.v}:${outputFilePath}`,
            ],
            ctx.compileDir,
            ctx.Settings.clsi.docker.image,
            60000,
            {}
          )
        })

        it('should return the parsed output', ctx => {
          expect(ctx.result).to.deep.equal({
            pdfPositions: ctx.records,
            downloadedFromCache: false,
          })
        })
      })

      describe('with a custom imageName', () => {
        const customImageName = 'foo/bar:tag-1'
        beforeEach(async ctx => {
          await ctx.CompileManager.promises.syncFromPdf(
            ctx.projectId,
            ctx.userId,
            ctx.page,
            ctx.h,
            ctx.v,
            { imageName: customImageName }
          )
        })

        it('should execute the synctex binary in a custom docker image', ctx => {
          const outputFilePath = `${ctx.compileDir}/output.pdf`
          expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
            `${ctx.projectId}-${ctx.userId}`,
            [
              'synctex',
              'edit',
              '-o',
              `${ctx.page}:${ctx.h}:${ctx.v}:${outputFilePath}`,
            ],
            ctx.compileDir,
            customImageName,
            60000,
            {}
          )
        })
      })
    })
  })

  describe('wordcount', () => {
    beforeEach(async ctx => {
      ctx.timeout = 60 * 1000
      ctx.filename = 'main.tex'
      ctx.image = 'example.com/image'

      ctx.result = await ctx.CompileManager.promises.wordcount(
        ctx.projectId,
        ctx.userId,
        ctx.filename,
        ctx.image
      )
    })

    it('should run the texcount command', ctx => {
      ctx.filePath = `$COMPILE_DIR/${ctx.filename}`
      ctx.command = ['texcount', '-nocol', '-inc', ctx.filePath]

      expect(ctx.CommandRunner.promises.run).to.have.been.calledWith(
        `${ctx.projectId}-${ctx.userId}`,
        ctx.command,
        ctx.compileDir,
        ctx.image,
        ctx.timeout,
        {}
      )
    })

    it('should return the parsed output', ctx => {
      expect(ctx.result).to.deep.equal({
        encode: 'ascii',
        textWords: 2,
        headWords: 0,
        outside: 0,
        headers: 0,
        elements: 0,
        mathInline: 0,
        mathDisplay: 0,
        errors: 0,
        messages: '',
      })
    })

    it('should not sync resources without a request', async ctx => {
      expect(ctx.ResourceWriter.promises.syncResourcesToDisk).not.to.have.been
        .called
      expect(ctx.LockManager.acquire).not.to.have.been.called
    })
  })

  describe('wordcount with a request', () => {
    beforeEach(ctx => {
      ctx.filename = 'main.tex'
      ctx.image = 'example.com/image'
      ctx.filePath = Path.join(ctx.compileDir, ctx.filename)
      ctx.request = { project_id: ctx.projectId, resources: ctx.resources }
    })

    describe('normally', () => {
      beforeEach(async ctx => {
        await ctx.CompileManager.promises.wordcount(
          ctx.projectId,
          ctx.userId,
          ctx.filename,
          ctx.image,
          ctx.request
        )
      })

      it('should sync the resources to the compile dir', ctx => {
        expect(
          ctx.ResourceWriter.promises.syncResourcesToDisk
        ).to.have.been.calledWith(ctx.request, ctx.compileDir)
      })

      it('should hold the compile dir lock while syncing', ctx => {
        expect(ctx.LockManager.acquire).to.have.been.calledWith(ctx.compileDir)
        expect(ctx.lock.release).to.have.been.called
      })

      it('should run the texcount command afterwards', ctx => {
        expect(ctx.CommandRunner.promises.run).to.have.been.called
      })

      it('should not restore the clsi cache for an existing compile dir', ctx => {
        expect(ctx.CLSICacheHandler.downloadLatestCompileCache).not.to.have.been
          .called
      })
    })

    describe('when this request creates the compile dir', () => {
      beforeEach(async ctx => {
        // fsPromises.mkdir resolves the path only when it created the directory
        ctx.fsPromises.mkdir.withArgs(ctx.compileDir).resolves(ctx.compileDir)
        ctx.request.compileFromClsiCache = true

        await ctx.CompileManager.promises.wordcount(
          ctx.projectId,
          ctx.userId,
          ctx.filename,
          ctx.image,
          ctx.request
        )
      })

      it('should restore the cached outputs before syncing', ctx => {
        expect(
          ctx.CLSICacheHandler.downloadLatestCompileCache
        ).to.have.been.calledWith(ctx.projectId, ctx.userId, ctx.compileDir)
        expect(
          ctx.CLSICacheHandler.downloadLatestCompileCache
        ).to.have.been.calledBefore(
          ctx.ResourceWriter.promises.syncResourcesToDisk
        )
      })

      it('should still count when the cache restore fails', async ctx => {
        ctx.CLSICacheHandler.downloadLatestCompileCache.rejects(
          new Error('clsi-cache is down')
        )
        await ctx.CompileManager.promises.wordcount(
          ctx.projectId,
          ctx.userId,
          ctx.filename,
          ctx.image,
          ctx.request
        )
        expect(ctx.CommandRunner.promises.run).to.have.been.called
      })
    })

    describe('when the request is a compile from history', () => {
      beforeEach(async ctx => {
        ctx.request.isCompileFromHistory = true

        await ctx.CompileManager.promises.wordcount(
          ctx.projectId,
          ctx.userId,
          ctx.filename,
          ctx.image,
          ctx.request
        )
      })

      it('should sync via the history resource writer', ctx => {
        expect(
          ctx.HistoryResourceWriter.syncResourcesToDisk
        ).to.have.been.calledWith(
          ctx.projectId,
          ctx.userId,
          ctx.request,
          ctx.compileDir
        )
        expect(ctx.ResourceWriter.promises.syncResourcesToDisk).not.to.have.been
          .called
      })
    })

    describe('when a compile is in progress', () => {
      beforeEach(ctx => {
        ctx.LockManager.acquire.throws(new Error('compile in progress'))
      })

      it('should not run the texcount command', async ctx => {
        await expect(
          ctx.CompileManager.promises.wordcount(
            ctx.projectId,
            ctx.userId,
            ctx.filename,
            ctx.image,
            ctx.request
          )
        ).to.be.rejectedWith('compile in progress')
        expect(ctx.CommandRunner.promises.run).not.to.have.been.called
      })
    })
  })
})
