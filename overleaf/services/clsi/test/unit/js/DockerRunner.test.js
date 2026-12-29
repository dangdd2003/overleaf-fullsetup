import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import chai from 'chai'
chai.should()
import sinon from 'sinon'
import Path from 'node:path'
import Errors from '../../../app/js/Errors.js'

const modulePath = Path.join(
  import.meta.dirname,
  '../../../app/js/DockerRunner'
)

describe('DockerRunner', () => {
  beforeEach(async ctx => {
    let container
    ctx.container = container = {}

    ctx.Settings = {
      clsi: { docker: {} },
      path: {},
    }
    const Docker = (function () {
      const Docker = class Docker {
        static initClass() {
          this.prototype.getContainer = sinon.stub().returns(container)
          this.prototype.createContainer = sinon.stub().yields(null, container)
          this.prototype.listContainers = sinon.stub()
        }
      }
      Docker.initClass()
      return Docker
    })()

    vi.doMock('@overleaf/settings', () => ({
      default: ctx.Settings,
    }))

    vi.doMock('dockerode', () => ({
      default: Docker,
    }))

    vi.doMock('fs', () => ({
      default: (ctx.fs = {
        stat: sinon.stub().yields(null, {
          isDirectory() {
            return true
          },
        }),
        existsSync: sinon.stub().returns(false),
      }),
    }))

    ctx.makeWritable = sinon.stub().resolves()
    vi.doMock('../../../app/js/UntrustedFiles', () => ({
      makeWritable: ctx.makeWritable,
    }))

    const Timer = class Timer {
      done() {}
    }

    vi.doMock('@overleaf/metrics', () => ({
      default: {
        Timer,
      },
    }))

    ctx.LastProjectAccess = {
      getLastProjectAccessTime: sinon
        .stub()
        .returns(Date.now() - 24 * 60 * 60 * 1000),
    }

    vi.doMock('../../../app/js/LastProjectAccess', () => ctx.LastProjectAccess)

    vi.doMock('../../../app/js/LockManager', () => ({
      default: {
        runWithLock(key, runner, callback) {
          return runner(callback)
        },
      },
    }))

    ctx.DockerRunner = (await import(modulePath)).default
    ctx.Docker = Docker
    ctx.getContainer = Docker.prototype.getContainer
    ctx.createContainer = Docker.prototype.createContainer
    ctx.listContainers = Docker.prototype.listContainers

    ctx.directory = '/local/compile/directory'
    ctx.mainFile = 'main-file.tex'
    ctx.compiler = 'pdflatex'
    ctx.image = 'example.com/overleaf/image:2016.2'
    ctx.env = {}
    ctx.callback = sinon.stub()
    ctx.project_id = 'project-id-123'
    ctx.volumes = { '/some/host/dir/compiles/directory': '/compile' }
    ctx.Settings.clsi.docker.image = ctx.defaultImage = 'default-image'
    ctx.Settings.path.sandboxedCompilesHostDirCompiles =
      '/some/host/dir/compiles'
    ctx.Settings.path.sandboxedCompilesHostDirOutput = '/some/host/dir/output'
    ctx.compileGroup = 'compile-group'
    return (ctx.Settings.clsi.docker.env = { PATH: 'mock-path' })
  })

  afterEach(ctx => {
    ctx.DockerRunner.stopContainerMonitor()
  })

  describe('run', () => {
    beforeEach(async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner._getContainerOptions = sinon
          .stub()
          .returns((ctx.options = { mockoptions: 'foo' }))
        ctx.DockerRunner._fingerprintContainer = sinon
          .stub()
          .returns((ctx.fingerprint = 'fingerprint'))

        ctx.containerName = `latex-compiler-${ctx.project_id}-${ctx.fingerprint}`

        ctx.command = ['mock', 'command', '--outdir=$COMPILE_DIR']
        ctx.command_with_dir = ['mock', 'command', '--outdir=/compile']
        ctx.timeout = 42000
        return resolve()
      })
    })

    describe('successfully', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.DockerRunner._runAndWaitForContainer = sinon
            .stub()
            .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
          return ctx.DockerRunner.run(
            ctx.project_id,
            ctx.command,
            ctx.directory,
            ctx.image,
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            null,
            (err, output) => {
              ctx.callback(err, output)
              return resolve()
            }
          )
        })
      })

      it('should generate the options for the container', ctx => {
        return ctx.DockerRunner._getContainerOptions
          .calledWith(ctx.command_with_dir, ctx.image, ctx.volumes, ctx.timeout)
          .should.equal(true)
      })

      it('should generate the fingerprint from the returned options', ctx => {
        return ctx.DockerRunner._fingerprintContainer
          .calledWith(ctx.options)
          .should.equal(true)
      })

      it('should do the run', ctx => {
        return ctx.DockerRunner._runAndWaitForContainer
          .calledWith(ctx.options, ctx.volumes, ctx.timeout)
          .should.equal(true)
      })

      return it('should call the callback', ctx => {
        return ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('unlimited compile', () => {
      it('caps the CPU limit and wall clock at 60 minutes', async ctx => {
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, { stdout: '' })
        await new Promise(resolve =>
          ctx.DockerRunner.run(ctx.project_id, ctx.command, ctx.directory, ctx.image, -1, ctx.env, ctx.compileGroup, null, resolve)
        )
        expect(ctx.DockerRunner._getContainerOptions.firstCall.args[3]).to.equal(3600000)
        expect(ctx.DockerRunner._runAndWaitForContainer.firstCall.args[2]).to.equal(3600000)
      })
    })

    describe('standard compile', () => {
      beforeEach(ctx => {
        ctx.directory = '/var/lib/overleaf/data/compiles/xyz'
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        return ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          ctx.callback
        )
      })

      it('should re-write the bind directory', ctx => {
        const volumes =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[1]
        return expect(volumes).to.deep.equal({
          '/some/host/dir/compiles/xyz': '/compile',
        })
      })

      return it('should call the callback', ctx => {
        return ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('synctex-output', () => {
      beforeEach(ctx => {
        ctx.directory = '/var/lib/overleaf/data/output/xyz/generated-files/id'
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          'synctex-output',
          null,
          ctx.callback
        )
      })

      it('should re-write the bind directory and set ro flag', ctx => {
        const volumes =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[1]
        expect(volumes).to.deep.equal({
          '/some/host/dir/output/xyz/generated-files/id': '/compile:ro',
        })
      })

      it('should call the callback', ctx => {
        ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('synctex', () => {
      beforeEach(ctx => {
        ctx.directory = '/var/lib/overleaf/data/compile/xyz'
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          'synctex',
          null,
          ctx.callback
        )
      })

      it('should re-write the bind directory', ctx => {
        const volumes =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[1]
        expect(volumes).to.deep.equal({
          '/some/host/dir/compiles/xyz': '/compile:ro',
        })
      })

      it('should call the callback', ctx => {
        ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('wordcount', () => {
      beforeEach(ctx => {
        ctx.directory = '/var/lib/overleaf/data/compile/xyz'
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          'wordcount',
          null,
          ctx.callback
        )
      })

      it('should re-write the bind directory', ctx => {
        const volumes =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[1]
        expect(volumes).to.deep.equal({
          '/some/host/dir/compiles/xyz': '/compile:ro',
        })
      })

      it('should call the callback', ctx => {
        ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('with a cwd', () => {
      beforeEach(ctx => {
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          'subdir',
          ctx.callback
        )
      })

      it('should pass the cwd through to _getContainerOptions', ctx => {
        ctx.DockerRunner._getContainerOptions
          .calledWith(
            ctx.command_with_dir,
            ctx.image,
            ctx.volumes,
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            'subdir'
          )
          .should.equal(true)
      })
    })

    describe('when the run throws an error', () => {
      beforeEach(ctx => {
        let firstTime = true
        ctx.output = { stdout: 'mock-output' }
        ctx.DockerRunner._runAndWaitForContainer = (
          options,
          volumes,
          timeout,
          callback
        ) => {
          if (callback == null) {
            callback = function () {}
          }
          if (firstTime) {
            firstTime = false
            const error = new Error('(HTTP code 500) server error - ...')
            error.statusCode = 500
            callback(error)
          } else {
            callback(null, ctx.output)
          }
        }
        sinon.spy(ctx.DockerRunner, '_runAndWaitForContainer')
        ctx.DockerRunner.destroyContainer = sinon.stub().callsArg(3)
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          ctx.callback
        )
      })

      it('should do the run twice', ctx => {
        ctx.DockerRunner._runAndWaitForContainer.calledTwice.should.equal(true)
      })

      it('should destroy the container in between', ctx => {
        ctx.DockerRunner.destroyContainer
          .calledWith(ctx.containerName, null)
          .should.equal(true)
      })

      it('should call the callback', ctx => {
        ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('with no image', () => {
      beforeEach(ctx => {
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          null,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          ctx.callback
        )
      })

      it('should use the default image', ctx => {
        ctx.DockerRunner._getContainerOptions
          .calledWith(
            ctx.command_with_dir,
            ctx.defaultImage,
            ctx.volumes,
            ctx.timeout
          )
          .should.equal(true)
      })
    })

    describe('with image override', () => {
      beforeEach(ctx => {
        ctx.Settings.texliveImageNameOveride = 'overrideimage.com/something'
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          ctx.callback
        )
      })

      it('should use the override and keep the tag', ctx => {
        const image = ctx.DockerRunner._getContainerOptions.args[0][1]
        image.should.equal('overrideimage.com/something/image:2016.2')
      })
    })

    describe('with image restriction', () => {
      beforeEach(ctx => {
        ctx.Settings.clsi.docker.allowedImages = [
          'repo/image:tag1',
          'repo/image:tag2',
        ]
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
      })

      describe('with a valid image', () => {
        beforeEach(ctx => {
          ctx.DockerRunner.run(
            ctx.project_id,
            ctx.command,
            ctx.directory,
            'repo/image:tag1',
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            null,
            ctx.callback
          )
        })

        it('should setup the container', ctx => {
          ctx.DockerRunner._getContainerOptions.called.should.equal(true)
        })
      })

      describe('with a invalid image', () => {
        beforeEach(ctx => {
          ctx.DockerRunner.run(
            ctx.project_id,
            ctx.command,
            ctx.directory,
            'something/different:evil',
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            null,
            ctx.callback
          )
        })

        it('should call the callback with an InvalidParameter error', ctx => {
          const err = new Error('image not allowed')
          ctx.callback.called.should.equal(true)
          ctx.callback.args[0][0].message.should.equal(err.message)
          // compared by name: the module under test may be a fresh instance
          // of Errors.js, so instanceof is not reliable here
          expect(ctx.callback.args[0][0].name).to.equal(
            new Errors.InvalidParameter().name
          )
        })

        it('should not setup the container', ctx => {
          ctx.DockerRunner._getContainerOptions.called.should.equal(false)
        })
      })
    })
  })

  describe('run with _getOptions', () => {
    beforeEach(async ctx => {
      await new Promise((resolve, reject) => {
        // this.DockerRunner._getContainerOptions = sinon
        //   .stub()
        //   .returns((this.options = { mockoptions: 'foo' }))
        ctx.DockerRunner._fingerprintContainer = sinon
          .stub()
          .returns((ctx.fingerprint = 'fingerprint'))

        ctx.containerName = `latex-compiler-${ctx.project_id}-${ctx.fingerprint}`

        ctx.command = ['mock', 'command', '--outdir=$COMPILE_DIR']
        ctx.command_with_dir = ['mock', 'command', '--outdir=/compile']
        ctx.timeout = 42000
        resolve()
      })
    })

    describe('when a compile group config is set', () => {
      beforeEach(ctx => {
        ctx.Settings.clsi.docker.compileGroupConfig = {
          'compile-group': {
            'HostConfig.newProperty': 'new-property',
          },
          'other-group': { otherProperty: 'other-property' },
        }
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
        ctx.DockerRunner.run(
          ctx.project_id,
          ctx.command,
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          ctx.callback
        )
      })

      it('should set the docker options for the compile group', ctx => {
        const options =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[0]
        expect(options.HostConfig).to.deep.include({
          Binds: ['/some/host/dir/compiles/directory:/compile:rw'],
          LogConfig: { Type: 'none', Config: {} },
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          newProperty: 'new-property',
        })
      })

      it('should call the callback', ctx => {
        ctx.callback.calledWith(null, ctx.output).should.equal(true)
      })
    })

    describe('WorkingDir with cwd', () => {
      beforeEach(ctx => {
        ctx.DockerRunner._runAndWaitForContainer = sinon
          .stub()
          .callsArgWith(3, null, (ctx.output = { stdout: 'mock-output' }))
      })

      it('should default WorkingDir to /compile when cwd is null', async ctx => {
        await new Promise(resolve => {
          ctx.DockerRunner.run(
            ctx.project_id,
            ctx.command,
            ctx.directory,
            ctx.image,
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            null,
            (...args) => {
              ctx.callback(...args)
              resolve()
            }
          )
        })
        const options =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[0]
        expect(options.WorkingDir).to.equal('/compile')
      })

      it('should join cwd onto /compile when provided', async ctx => {
        await new Promise(resolve => {
          ctx.DockerRunner.run(
            ctx.project_id,
            ctx.command,
            ctx.directory,
            ctx.image,
            ctx.timeout,
            ctx.env,
            ctx.compileGroup,
            'subdir/nested',
            (...args) => {
              ctx.callback(...args)
              resolve()
            }
          )
        })
        const options =
          ctx.DockerRunner._runAndWaitForContainer.lastCall.args[0]
        expect(options.WorkingDir).to.equal('/compile/subdir/nested')
      })
    })
  })

  describe('seccomp profile', () => {
    const profile = '{"defaultAction":"SCMP_ACT_ERRNO","syscalls":[]}'
    const securityOpt = ctx =>
      ctx.DockerRunner._getContainerOptions(['cmd'], 'img', {}, 1000).HostConfig
        .SecurityOpt

    it('should send the profile JSON once, from seccomp_profile', ctx => {
      ctx.Settings.clsi.docker.seccomp_profile = profile
      expect(securityOpt(ctx)).to.deep.equal([
        'no-new-privileges',
        `seccomp=${profile}`,
      ])
    })

    it('should still read the seccompProfile key', ctx => {
      ctx.Settings.clsi.docker.seccompProfile = profile
      expect(securityOpt(ctx)).to.deep.equal([
        'no-new-privileges',
        `seccomp=${profile}`,
      ])
    })

    it('should omit seccomp when no profile is configured', ctx => {
      expect(securityOpt(ctx)).to.deep.equal(['no-new-privileges'])
    })

    it('should apply the AppArmor profile', ctx => {
      ctx.Settings.clsi.docker.apparmor_profile = 'docker-default'
      expect(securityOpt(ctx)).to.deep.equal([
        'no-new-privileges',
        'apparmor=docker-default',
      ])
    })
  })

  describe('sandbox host config', () => {
    const hostConfig = (ctx, compileGroup = 'standard') =>
      ctx.DockerRunner._getContainerOptions(
        ['cmd'],
        'img',
        {},
        1000,
        {},
        compileGroup
      ).HostConfig

    it('should not give compiles network access', ctx => {
      expect(hostConfig(ctx).NetworkMode).to.equal('none')
    })

    it('should let a compile group change the network mode', ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: { 'HostConfig.NetworkMode': 'bridge' },
      }
      expect(hostConfig(ctx).NetworkMode).to.equal('bridge')
    })

    it('should keep the enforced security options when a group adds one', ctx => {
      ctx.Settings.clsi.docker.seccomp_profile = '{"syscalls":[]}'
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: { 'HostConfig.SecurityOpt': ['label=disable'] },
      }
      expect(hostConfig(ctx).SecurityOpt).to.deep.equal([
        'no-new-privileges',
        'seccomp={"syscalls":[]}',
        'label=disable',
      ])
    })

    it('should keep CapDrop ALL when a group sets CapDrop', ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: { 'HostConfig.CapDrop': ['NET_RAW'] },
      }
      expect(hostConfig(ctx).CapDrop).to.deep.equal(['ALL', 'NET_RAW'])
    })
  })

  describe('docker runtime', () => {
    const runtime = ctx =>
      ctx.DockerRunner._getContainerOptions(['cmd'], 'img', {}, 1000).HostConfig
        .Runtime

    it('should use the configured runtime', ctx => {
      ctx.Settings.clsi.docker.runtime = 'runsc'
      expect(runtime(ctx)).to.equal('runsc')
    })

    it("should use docker's default runtime when none is configured", ctx => {
      expect(runtime(ctx)).to.equal(undefined)
    })
  })

  describe('resource limits', () => {
    const GB = 1024 ** 3
    const hostConfig = (ctx, compileGroup, timeout = 1000) =>
      ctx.DockerRunner._getContainerOptions(
        ['cmd'],
        'img',
        {},
        timeout,
        {},
        compileGroup
      ).HostConfig

    it('should not limit runs without a compile group config', ctx => {
      expect(hostConfig(ctx, 'standard')).to.not.have.any.keys(
        'NanoCpus',
        'Memory',
        'MemorySwap',
        'PidsLimit'
      )
    })

    it('should cap swap at the memory limit', ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: { 'HostConfig.Memory': GB },
      }
      expect(hostConfig(ctx, 'standard').MemorySwap).to.equal(GB)
    })

    it('should keep an explicit swap limit from a compile group', ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: { 'HostConfig.Memory': GB, 'HostConfig.MemorySwap': 3 * GB },
      }
      expect(hostConfig(ctx, 'standard').MemorySwap).to.equal(3 * GB)
    })

    it('should limit the CPU time to just above the timeout', ctx => {
      expect(hostConfig(ctx, 'standard', 60_500).Ulimits).to.deep.equal([
        { Name: 'cpu', Soft: 66, Hard: 71 },
      ])
    })

    it('should not limit the CPU time of runs without a timeout', ctx => {
      expect(hostConfig(ctx, 'standard', 0).Ulimits).to.equal(undefined)
    })
  })

  describe('compile group resource limits', () => {
    it('applies CPU, memory, and PID limits per compile group and isolates container fingerprints', ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        standard: {
          'HostConfig.NanoCpus': 1_000_000_000,
          'HostConfig.CpuShares': 512,
          'HostConfig.Memory': 1024 * 1024 * 1024,
          'HostConfig.PidsLimit': 256,
        },
        priority: {
          'HostConfig.NanoCpus': 4_000_000_000,
          'HostConfig.CpuShares': 2048,
          'HostConfig.Memory': 4 * 1024 * 1024 * 1024,
          'HostConfig.PidsLimit': 512,
        },
      }

      const stdOpts = ctx.DockerRunner._getContainerOptions(
        ['cmd'],
        'img',
        {},
        1000,
        {},
        'standard'
      )
      const priOpts = ctx.DockerRunner._getContainerOptions(
        ['cmd'],
        'img',
        {},
        1000,
        {},
        'priority'
      )

      expect(stdOpts.HostConfig.NanoCpus).to.equal(1_000_000_000)
      expect(stdOpts.HostConfig.CpuShares).to.equal(512)
      expect(stdOpts.HostConfig.Memory).to.equal(1024 * 1024 * 1024)
      expect(stdOpts.HostConfig.PidsLimit).to.equal(256)

      expect(priOpts.HostConfig.NanoCpus).to.equal(4_000_000_000)
      expect(priOpts.HostConfig.CpuShares).to.equal(2048)
      expect(priOpts.HostConfig.Memory).to.equal(4 * 1024 * 1024 * 1024)
      expect(priOpts.HostConfig.PidsLimit).to.equal(512)

      expect(ctx.DockerRunner._fingerprintContainer(stdOpts)).to.not.equal(
        ctx.DockerRunner._fingerprintContainer(priOpts)
      )
    })
  })

  describe('the proxy for Typst packages', () => {
    const hostConfigOf = (ctx, image) => {
      ctx.DockerRunner._runAndWaitForContainer = sinon.stub().yields(null, {})
      return new Promise((resolve, reject) =>
        ctx.DockerRunner.run(
          ctx.project_id,
          ['command'],
          ctx.directory,
          image,
          1000,
          {},
          'standard',
          null,
          err => {
            if (err) return reject(err)
            const [options] = ctx.DockerRunner._runAndWaitForContainer.args[0]
            expect(options.HostConfig.NetworkMode).to.equal('none')
            resolve(options.HostConfig)
          }
        )
      )
    }

    beforeEach(ctx => {
      ctx.Settings.clsi.docker.typstImage = 'repo/typst:latest'
      ctx.Settings.path.clsiCacheDir = '/cache'
      ctx.Settings.path.sandboxedCompilesHostDirCache = '/host/cache'
    })

    it('is mounted, read-only, in containers of Typst', async ctx => {
      const { Binds, ExtraHosts } = await hostConfigOf(ctx, 'repo/typst:latest')
      expect(Binds).to.include('/host/cache/typst-proxy:/typst-proxy:ro')
      expect(ExtraHosts).to.deep.equal(['packages.typst.org:127.0.0.1'])
    })

    it('is not there for LaTeX', async ctx => {
      const { Binds, ExtraHosts } = await hostConfigOf(ctx, 'repo/texlive:2026')
      expect(Binds.join()).to.not.include('typst-proxy')
      expect(ExtraHosts).to.equal(undefined)
    })

    it('comes with the shared packages, read-only, once their volume is there', async ctx => {
      const bind = 'my-volume:/tmp/.local/share/typst/packages:ro'
      ctx.Settings.clsi.docker.typstPackagesVolume = 'my-volume'
      const before = await hostConfigOf(ctx, 'repo/typst:latest')
      expect(before.Binds.join()).to.not.include('my-volume')

      const { default: TypstVolume } = await import(
        '../../../app/js/TypstVolume.js'
      )
      await TypstVolume.start({
        getVolume: () => ({ inspect: sinon.stub().resolves() }),
      })
      const typst = await hostConfigOf(ctx, 'repo/typst:latest')
      expect(typst.Binds).to.include(bind)
      const latex = await hostConfigOf(ctx, 'repo/texlive:2026')
      expect(latex.Binds.join()).to.not.include('my-volume')
    })
  })

  describe('png2pdf with image restriction', () => {
    beforeEach(ctx => {
      ctx.Settings.png2pdfImage = 'example.com/png2pdf:1'
      ctx.Settings.clsi.docker.allowedImages = ['repo/image:tag1']
      ctx.DockerRunner._runAndWaitForContainer = sinon
        .stub()
        .callsArgWith(3, null, { stdout: '' })
      ctx.runWith = (image, compileGroup) =>
        new Promise(resolve =>
          ctx.DockerRunner.run(
            ctx.project_id,
            ['--in-place'],
            ctx.directory,
            image,
            ctx.timeout,
            ctx.env,
            compileGroup,
            null,
            err => resolve(err)
          )
        )
    })

    it('should allow the configured png2pdf image for png2pdf', async ctx => {
      expect(await ctx.runWith('example.com/png2pdf:1', 'png2pdf')).not.to.exist
    })

    it('should still reject it for other groups', async ctx => {
      const err = await ctx.runWith('example.com/png2pdf:1', 'standard')
      expect(err.message).to.equal('image not allowed')
    })

    it('should not apply the TeX Live image override to it', async ctx => {
      ctx.Settings.texliveImageNameOveride = 'overrideimage.com/something'
      expect(await ctx.runWith('example.com/png2pdf:1', 'png2pdf')).not.to.exist
      const options = ctx.DockerRunner._runAndWaitForContainer.args[0][0]
      expect(options.Image).to.equal('example.com/png2pdf:1')
    })
  })

  describe('pandoc conversions with image restriction', () => {
    beforeEach(ctx => {
      ctx.Settings.pandocImage = 'example.com/pandoc:1'
      ctx.Settings.clsi.docker.allowedImages = ['repo/image:tag1']
      ctx.DockerRunner._runAndWaitForContainer = sinon
        .stub()
        .callsArgWith(3, null, { stdout: '' })
      ctx.runWith = (image, compileGroup) =>
        new Promise(resolve =>
          ctx.DockerRunner.run(
            ctx.project_id,
            ['pandoc', 'input.md'],
            ctx.directory,
            image,
            ctx.timeout,
            ctx.env,
            compileGroup,
            null,
            err => resolve(err)
          )
        )
    })

    it('should allow the configured pandoc image for conversions', async ctx => {
      expect(await ctx.runWith('example.com/pandoc:1', 'conversions')).not.to
        .exist
    })

    it('should still reject it for compiles', async ctx => {
      const err = await ctx.runWith('example.com/pandoc:1', 'standard')
      expect(err.message).to.equal('image not allowed')
    })

    it('should still reject any other image for conversions', async ctx => {
      const err = await ctx.runWith('example.com/other:1', 'conversions')
      expect(err.message).to.equal('image not allowed')
    })

    it('should not apply the TeX Live image override to it', async ctx => {
      ctx.Settings.texliveImageNameOveride = 'overrideimage.com/something'
      expect(await ctx.runWith('example.com/pandoc:1', 'conversions')).not.to
        .exist
      const options = ctx.DockerRunner._runAndWaitForContainer.args[0][0]
      expect(options.Image).to.equal('example.com/pandoc:1')
    })
  })

  describe('_fingerprintContainer', () => {
    it('should change when the command changes', ctx => {
      const options = cmd =>
        ctx.DockerRunner._getContainerOptions(cmd, ctx.image, ctx.volumes, 1)
      expect(
        ctx.DockerRunner._fingerprintContainer(options(['latexmk', 'a.tex']))
      ).not.to.equal(
        ctx.DockerRunner._fingerprintContainer(options(['latexmk', 'b.tex']))
      )
    })
  })

  describe('host path detection', () => {
    beforeEach(ctx => {
      delete ctx.Settings.path.sandboxedCompilesHostDirCompiles
      ctx.directory = '/var/lib/overleaf/data/compiles/abc'
      ctx.DockerRunner._runAndWaitForContainer = sinon
        .stub()
        .callsArgWith(3, null, { stdout: 'mock-output' })
      ctx.runOnce = () =>
        new Promise(resolve => {
          ctx.DockerRunner.run(
            ctx.project_id,
            ['latexmk'],
            ctx.directory,
            ctx.image,
            ctx.timeout,
            ctx.env,
            'standard',
            null,
            (err, output) => resolve({ err, output })
          )
        })
    })

    it('should retry the lookup after a failed inspect', async ctx => {
      const daemonError = new Error('server error')
      daemonError.statusCode = 500
      // running inside a container: an untranslated compile dir must be refused
      ctx.fs.existsSync.returns(true)
      ctx.container.inspect = sinon.stub()
      ctx.container.inspect.onFirstCall().yields(daemonError)
      ctx.container.inspect.onSecondCall().yields(null, {
        Mounts: [{ Destination: '/var/lib/overleaf', Source: '/host/vol' }],
      })

      const first = await ctx.runOnce()
      expect(first.err).to.exist
      ctx.DockerRunner._runAndWaitForContainer.called.should.equal(false)

      const second = await ctx.runOnce()
      expect(second.err).not.to.exist
      expect(
        ctx.DockerRunner._runAndWaitForContainer.lastCall.args[1]
      ).to.deep.equal({ '/host/vol/data/compiles/abc': '/compile' })
    })

    it('should refuse a legacy /local/compile/directory path when the own inspect failed', async ctx => {
      const daemonError = new Error('server error')
      daemonError.statusCode = 500
      ctx.fs.existsSync.returns(true)
      ctx.container.inspect = sinon.stub().yields(daemonError)
      ctx.directory = '/local/compile/directory/abc'

      const result = await ctx.runOnce()
      expect(result.err).to.exist
      expect(result.err.message).to.match(/could not map compile directory/)
      ctx.DockerRunner._runAndWaitForContainer.called.should.equal(false)
    })

    it('should inspect the container id from mountinfo, not the hostname', async ctx => {
      const id = 'a'.repeat(64)
      ctx.fs.existsSync.returns(true)
      ctx.fs.readFileSync = sinon
        .stub()
        .returns(
          `1 2 0:1 /var/lib/docker/containers/${'b'.repeat(64)}/mounts/shm /dev/shm rw - tmpfs shm rw\n` +
            `3 2 0:1 /var/lib/docker/containers/${id}/hostname /etc/hostname rw - ext4 /dev/sda1 rw\n`
        )
      ctx.container.inspect = sinon.stub().yields(null, {
        Mounts: [{ Destination: '/var/lib/overleaf', Source: '/host/vol' }],
      })

      const { err } = await ctx.runOnce()
      expect(err).not.to.exist
      ctx.getContainer.calledWith(id).should.equal(true)
    })
  })

  describe('concurrent runs', () => {
    beforeEach(ctx => {
      ctx.DockerRunner._fingerprintContainer = sinon.stub().returns('same')
      ctx.pending = []
      ctx.DockerRunner._runAndWaitForContainer = sinon.spy(
        (options, volumes, timeout, callback) => ctx.pending.push(callback)
      )
      ctx.runInBackground = callback =>
        ctx.DockerRunner.run(
          ctx.project_id,
          ['latexmk'],
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          callback || (() => {})
        )
    })

    it('should not drive the same container twice at once', async ctx => {
      ctx.runInBackground()
      ctx.runInBackground()
      await new Promise(resolve => setImmediate(resolve))
      ctx.DockerRunner._runAndWaitForContainer.callCount.should.equal(1)
      ctx.pending[0](null, { stdout: '' })
      await new Promise(resolve => process.nextTick(resolve))
      ctx.DockerRunner._runAndWaitForContainer.callCount.should.equal(2)
    })

    it('should kill the containers of in-flight runs', async ctx => {
      ctx.container.kill = sinon.stub().yields()
      ctx.runInBackground()
      await new Promise(resolve => setImmediate(resolve))
      await new Promise(resolve =>
        ctx.DockerRunner.kill(ctx.project_id, resolve)
      )
      ctx.getContainer
        .calledWith(`latex-compiler-${ctx.project_id}-same`)
        .should.equal(true)
      ctx.container.kill.called.should.equal(true)
    })
  })

  describe('container names', () => {
    beforeEach(ctx => {
      ctx.Settings.clsi.docker.compileGroupConfig = {
        'synctex-output': { 'HostConfig.AutoRemove': true },
      }
      ctx.DockerRunner._runAndWaitForContainer = sinon
        .stub()
        .callsArgWith(3, null, { stdout: '' })
      ctx.DockerRunner._pruneSiblingContainers = sinon.stub()
      ctx.runTwice = async compileGroup => {
        for (let i = 0; i < 2; i++) {
          await new Promise(resolve =>
            ctx.DockerRunner.run(
              ctx.project_id,
              ['mock-command'],
              ctx.directory,
              ctx.image,
              ctx.timeout,
              ctx.env,
              compileGroup,
              null,
              resolve
            )
          )
        }
        return ctx.DockerRunner._runAndWaitForContainer.args.map(
          ([options]) => options.name
        )
      }
    })

    it('should not use the name of an auto-removed container again', async ctx => {
      const [first, second] = await ctx.runTwice('synctex-output')
      // the format that destroyOldContainers looks for
      expect(first).to.match(/^latex-compiler-project-id-123-[a-f0-9]{32}$/)
      expect(second).to.match(/^latex-compiler-project-id-123-[a-f0-9]{32}$/)
      expect(second).to.not.equal(first)
    })

    it('should reuse the container of a compile', async ctx => {
      const [first, second] = await ctx.runTwice('standard')
      expect(second).to.equal(first)
    })

    for (const [image, kind] of [
      ['texlive:2026', 'latex-compiler'],
      ['typst:latest', 'typst-compiler'],
      ['pandoc:3.14', 'pandoc-converter'],
    ]) {
      it(`should say that ${image} is a ${kind}`, async ctx => {
        ctx.Settings.clsi.docker.typstImage = 'typst:latest'
        ctx.Settings.pandocImage = 'pandoc:3.14'
        ctx.Settings.path.clsiCacheDir = '/cache'
        ctx.image = image
        const [name] = await ctx.runTwice('conversions')
        expect(name).to.match(
          new RegExp(`^${kind}-project-id-123-[a-f0-9]{32}$`)
        )
      })
    }
  })

  describe('pruning the other containers of a project', () => {
    it('should remove stopped ones of all compilers, and nothing else', ctx => {
      const hash = 'a'.repeat(32)
      const keep = `typst-compiler-${ctx.project_id}-${hash}`
      const old = [
        `latex-compiler-${ctx.project_id}-${hash}`,
        `typst-compiler-${ctx.project_id}-${'b'.repeat(32)}`,
        `pandoc-converter-${ctx.project_id}-${hash}`,
      ]
      const list = (names, State) =>
        names.map(name => ({ Names: [`/${name}`], State }))
      ctx.listContainers.yields(null, [
        ...list([...old, keep], 'exited'),
        ...list([`latex-compiler-${ctx.project_id}-${'c'.repeat(32)}`], 'running'),
        ...list([`latex-compiler-${ctx.project_id}-user-${hash}`], 'exited'),
      ])
      ctx.DockerRunner._destroyContainer = sinon.stub().yields()
      ctx.DockerRunner._pruneSiblingContainers(ctx.project_id, keep)
      expect(ctx.listContainers.firstCall.args[0].filters.name).to.deep.equal([
        `latex-compiler-${ctx.project_id}-`,
        `typst-compiler-${ctx.project_id}-`,
        `pandoc-converter-${ctx.project_id}-`,
      ])
      expect(
        ctx.DockerRunner._destroyContainer.args.map(([name]) => name)
      ).to.deep.equal(old)
    })
  })

  describe('when the docker daemon does not respond', () => {
    beforeEach(ctx => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('should fail the start instead of hanging', ctx => {
      ctx.container.inspect = sinon.stub()
      const callback = sinon.stub()
      ctx.DockerRunner.startContainer(
        { name: 'mock-name' },
        ctx.volumes,
        () => {},
        callback
      )
      callback.called.should.equal(false)
      vi.advanceTimersByTime(60 * 1000)
      callback.calledOnce.should.equal(true)
      expect(callback.args[0][0].dockerTimeout).to.equal(true)
    })
  })

  describe('waitForContainer', () => {
    beforeEach(ctx => {
      ctx.container.wait = sinon.stub()
      ctx.container.inspect = sinon.stub()
      ctx.callback = sinon.stub()
    })

    it('should report an out of memory kill as oomKilled', ctx => {
      ctx.container.wait.yields(null, { StatusCode: 137 })
      ctx.container.inspect.yields(null, { State: { OOMKilled: true } })
      ctx.DockerRunner.waitForContainer('container-id', 1000, {}, ctx.callback)
      const [err] = ctx.callback.firstCall.args
      expect(err.oomKilled).to.equal(true)
    })

    it('should return the exit code for a 137 that was not an out of memory kill', ctx => {
      ctx.container.wait.yields(null, { StatusCode: 137 })
      ctx.container.inspect.yields(null, { State: { OOMKilled: false } })
      ctx.DockerRunner.waitForContainer('container-id', 1000, {}, ctx.callback)
      ctx.callback.calledWith(null, 137).should.equal(true)
    })

    it('should not inspect the container for other exit codes', ctx => {
      ctx.container.wait.yields(null, { StatusCode: 1 })
      ctx.DockerRunner.waitForContainer('container-id', 1000, {}, ctx.callback)
      ctx.container.inspect.called.should.equal(false)
      ctx.callback.calledWith(null, 1).should.equal(true)
    })

    it('should not inspect auto-removed containers', ctx => {
      ctx.container.wait.yields(null, { StatusCode: 137 })
      ctx.DockerRunner.waitForContainer(
        'container-id',
        1000,
        { HostConfig: { AutoRemove: true } },
        ctx.callback
      )
      ctx.container.inspect.called.should.equal(false)
      ctx.callback.calledWith(null, 137).should.equal(true)
    })
  })

  describe('_runAndWaitForContainer', () => {
    beforeEach(ctx => {
      ctx.options = {
        mockoptions: 'foo',
        name: (ctx.containerName = 'mock-name'),
      }
      ctx.DockerRunner.startContainer = (
        options,
        volumes,
        attachStreamHandler,
        callback
      ) => {
        attachStreamHandler(null, (ctx.output = { stdout: 'mock-output' }))
        callback(null, (ctx.containerId = 'container-id'))
      }
      sinon.spy(ctx.DockerRunner, 'startContainer')
      ctx.DockerRunner.waitForContainer = sinon
        .stub()
        .callsArgWith(3, null, (ctx.exitCode = 42))
      ctx.DockerRunner._runAndWaitForContainer(
        ctx.options,
        ctx.volumes,
        ctx.timeout,
        ctx.callback
      )
    })

    it('should create/start the container', ctx => {
      ctx.DockerRunner.startContainer
        .calledWith(ctx.options, ctx.volumes)
        .should.equal(true)
    })

    it('should wait for the container to finish', ctx => {
      ctx.DockerRunner.waitForContainer
        .calledWith(ctx.containerName, ctx.timeout)
        .should.equal(true)
    })

    it('should call the callback with the output', ctx => {
      ctx.callback.calledWith(null, ctx.output).should.equal(true)
    })
  })

  describe('startContainer', () => {
    beforeEach(ctx => {
      ctx.attachStreamHandler = sinon.stub()
      ctx.attachStreamHandler.cock = true
      ctx.options = { mockoptions: 'foo', name: 'mock-name' }
      ctx.container.inspect = sinon.stub().callsArgWith(0)
      ctx.DockerRunner.attachToContainer = (
        containerId,
        attachStreamHandler,
        cb
      ) => {
        attachStreamHandler()
        cb()
      }
      sinon.spy(ctx.DockerRunner, 'attachToContainer')
    })

    describe('when the container exists', () => {
      beforeEach(ctx => {
        ctx.container.inspect = sinon.stub().callsArgWith(0)
        ctx.container.start = sinon.stub().yields()

        ctx.DockerRunner.startContainer(
          ctx.options,
          ctx.volumes,
          () => {},
          ctx.callback
        )
      })

      it('should start the container with the given name', ctx => {
        ctx.getContainer.calledWith(ctx.options.name).should.equal(true)
        ctx.container.start.called.should.equal(true)
      })

      it('should not try to create the container', ctx => {
        ctx.createContainer.called.should.equal(false)
      })

      it('should attach to the container', ctx => {
        ctx.DockerRunner.attachToContainer.called.should.equal(true)
      })

      it('should call the callback', ctx => {
        ctx.callback.called.should.equal(true)
      })

      it('should attach before the container starts', ctx => {
        sinon.assert.callOrder(
          ctx.DockerRunner.attachToContainer,
          ctx.container.start
        )
      })
    })

    describe('when the container does not exist', () => {
      beforeEach(ctx => {
        ctx.container.start = sinon.stub().yields()
        ctx.container.inspect = sinon
          .stub()
          .callsArgWith(0, { statusCode: 404 })
        ctx.DockerRunner.startContainer(
          ctx.options,
          ctx.volumes,
          ctx.attachStreamHandler,
          ctx.callback
        )
      })

      it('should create the container', ctx => {
        ctx.createContainer.calledWith(ctx.options).should.equal(true)
      })

      it('should call the callback and stream handler', ctx => {
        ctx.attachStreamHandler.called.should.equal(true)
        ctx.callback.called.should.equal(true)
      })

      it('should attach to the container', ctx => {
        ctx.DockerRunner.attachToContainer.called.should.equal(true)
      })

      it('should attach before the container starts', ctx => {
        sinon.assert.callOrder(
          ctx.DockerRunner.attachToContainer,
          ctx.container.start
        )
      })
    })

    describe('when the container is already running', () => {
      beforeEach(ctx => {
        const error = new Error(
          `HTTP code is 304 which indicates error: server error - start: Cannot start container ${ctx.containerName}: The container MOCKID is already running.`
        )
        error.statusCode = 304
        ctx.container.start = sinon.stub().yields(error)
        ctx.container.inspect = sinon.stub().callsArgWith(0)
        ctx.DockerRunner.startContainer(
          ctx.options,
          ctx.volumes,
          ctx.attachStreamHandler,
          ctx.callback
        )
      })

      it('should not try to create the container', ctx => {
        ctx.createContainer.called.should.equal(false)
      })

      it('should call the callback  and stream handler without an error', ctx => {
        ctx.attachStreamHandler.called.should.equal(true)
        ctx.callback.called.should.equal(true)
      })
    })

    describe.todo(
      'when the container tries to be created, but already has been (race condition)',
      () => {}
    )
  })

  describe('waitForContainer', () => {
    beforeEach(ctx => {
      ctx.containerId = 'container-id'
      ctx.timeout = 5000
      ctx.container.wait = sinon
        .stub()
        .yields(null, { StatusCode: (ctx.statusCode = 42) })
      ctx.container.kill = sinon.stub().yields()
    })

    it('waits without a timer for the unlimited sentinel', ctx => {
      const clock = sinon.useFakeTimers()
      try {
        ctx.container.wait = sinon.stub()
        ctx.DockerRunner.waitForContainer(ctx.containerId, -1, {}, ctx.callback)
        clock.tick(1_000_000)
        expect(ctx.container.kill).not.to.have.been.called
        expect(ctx.callback).not.to.have.been.called
        ctx.container.wait.firstCall.args[0](null, { StatusCode: 0 })
        expect(ctx.callback).to.have.been.calledWith(null, 0)
      } finally {
        clock.restore()
      }
    })

    describe('when the container returns in time', () => {
      beforeEach(ctx => {
        ctx.DockerRunner.waitForContainer(
          ctx.containerId,
          ctx.timeout,
          {},
          ctx.callback
        )
      })

      it('should wait for the container', ctx => {
        ctx.getContainer.calledWith(ctx.containerId).should.equal(true)
        ctx.container.wait.called.should.equal(true)
      })

      it('should call the callback with the exit', ctx => {
        ctx.callback.calledWith(null, ctx.statusCode).should.equal(true)
      })
    })

    describe('when the container is removed before waiting', () => {
      const err = new Error('not found')
      err.statusCode = 404
      beforeEach(ctx => {
        ctx.container.wait = sinon.stub().yields(err)
      })

      describe('AutoRemove not set', () => {
        beforeEach(ctx => {
          ctx.DockerRunner.waitForContainer(
            ctx.containerId,
            ctx.timeout,
            { HostConfig: {} },
            ctx.callback
          )
        })
        it('should wait for the container', ctx => {
          ctx.getContainer.calledWith(ctx.containerId).should.equal(true)
          ctx.container.wait.called.should.equal(true)
        })
        it('should call the callback with the error', ctx => {
          ctx.callback.calledWith(err).should.equal(true)
        })
      })
      describe('AutoRemove=true', () => {
        beforeEach(ctx => {
          ctx.DockerRunner.waitForContainer(
            ctx.containerId,
            ctx.timeout,
            { HostConfig: { AutoRemove: true } },
            ctx.callback
          )
        })
        it('should wait for the container', ctx => {
          ctx.getContainer.calledWith(ctx.containerId).should.equal(true)
          ctx.container.wait.called.should.equal(true)
        })
        it('should call the callback with exit code 0', ctx => {
          ctx.callback.calledWith(null, 0).should.equal(true)
        })
      })
    })

    describe('when the container does not return before the timeout', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.container.wait = function (callback) {
            if (callback == null) {
              callback = function () {}
            }
            setTimeout(() => callback(null, { StatusCode: 42 }), 100)
          }
          ctx.timeout = 5
          ctx.DockerRunner.waitForContainer(
            ctx.containerId,
            ctx.timeout,
            {},
            (...args) => {
              ctx.callback(...Array.from(args || []))
              resolve()
            }
          )
        })
      })

      it('should call kill on the container', ctx => {
        ctx.getContainer.calledWith(ctx.containerId).should.equal(true)
        ctx.container.kill.called.should.equal(true)
      })

      it('should call the callback with an error', ctx => {
        ctx.callback.calledWith(sinon.match(Error)).should.equal(true)

        const errorObj = ctx.callback.args[0][0]
        expect(errorObj.message).to.include('container timed out')
        expect(errorObj.timedout).equal(true)
      })
    })
  })

  describe('destroyOldContainers', () => {
    beforeEach(async ctx => {
      await new Promise((resolve, reject) => {
        const oneHourInSeconds = 60 * 60
        const oneHourInMilliseconds = oneHourInSeconds * 1000
        const nowInSeconds = Date.now() / 1000
        ctx.recentlyAccessProjectId = '68494e7daa5c3680ee7182b1'
        ctx.LastProjectAccess.getLastProjectAccessTime
          .withArgs(ctx.recentlyAccessProjectId)
          .returns(Date.now() - 1)
        ctx.containers = [
          {
            Name: '/project-69b72c66b1a8c2f5846b24a8-container-name',
            Id: 'old-container-id',
            Created: nowInSeconds - oneHourInSeconds - 100,
          },
          {
            Name: '/project-69b72c66b1a8c2f5846b24a9-container-name',
            Id: 'new-container-id',
            Created: nowInSeconds - oneHourInSeconds + 100,
          },
          {
            Name: `/project-${ctx.recentlyAccessProjectId}-container-name`,
            Id: 'recent-access-container-id',
            Created: nowInSeconds - 2 * oneHourInSeconds,
          },
          {
            Name: '/totally-not-a-project-container',
            Id: 'some-random-id',
            Created: nowInSeconds - 2 * oneHourInSeconds,
          },
          ...['running', 'exited'].map(State => ({
            Name: `/latex-compiler-${'9'.repeat(24)}-${'8'.repeat(24)}-${'a'.repeat(32)}`,
            Id: `idle-${State}`,
            State,
            Created: nowInSeconds - 2 * oneHourInSeconds,
          })),
          ...['sandbox-compiler', 'typst-compiler', 'pandoc-converter'].map(
            kind => ({
              Name: `/${kind}-${'9'.repeat(24)}-${'8'.repeat(24)}-${'a'.repeat(32)}`,
              Id: `idle-${kind}`,
              State: 'exited',
              Created: nowInSeconds - 2 * oneHourInSeconds,
            })
          ),
          {
            Name: `/latex-compiler-${ctx.recentlyAccessProjectId}-${'8'.repeat(24)}-${'a'.repeat(32)}`,
            Id: 'used-exited',
            State: 'exited',
            Created: nowInSeconds - 2 * oneHourInSeconds,
          },
        ]
        ctx.DockerRunner.MAX_CONTAINER_AGE = oneHourInMilliseconds
        ctx.listContainers.callsArgWith(1, null, ctx.containers)
        ctx.DockerRunner._destroyContainer = sinon.stub().callsArg(2)
        ctx.DockerRunner.destroyOldContainers(error => {
          ctx.callback(error)
          resolve()
        })
      })
    })

    it('should list all containers', ctx => {
      ctx.listContainers.calledWith({ all: true }).should.equal(true)
    })

    it('should destroy old containers', ctx => {
      ctx.DockerRunner._destroyContainer.callCount.should.equal(5)
      ctx.DockerRunner._destroyContainer
        .calledWith('old-container-id', false)
        .should.equal(true)
    })

    it('should leave containers that run or whose project is in use', ctx => {
      const ids = ctx.DockerRunner._destroyContainer.args.map(([id]) => id)
      expect(ids).to.include('idle-exited')
      expect(ids).to.include('idle-typst-compiler')
      expect(ids).to.include('idle-pandoc-converter')
      // from before the names said what runs in the container
      expect(ids).to.include('idle-sandbox-compiler')
      expect(ids).not.to.include('idle-running')
      expect(ids).not.to.include('used-exited')
    })

    it('should not destroy new containers', ctx => {
      ctx.DockerRunner._destroyContainer
        .calledWith('new-container-id', false)
        .should.equal(false)
    })

    it('should not destroy old containers that were recently used', ctx => {
      ctx.DockerRunner._destroyContainer
        .calledWith('recent-access-container-id', false)
        .should.equal(false)
    })

    it('should not destroy non-project containers', ctx => {
      ctx.DockerRunner._destroyContainer
        .calledWith('some-random-id', false)
        .should.equal(false)
    })

    it('should callback the callback', ctx => {
      ctx.callback.called.should.equal(true)
    })
  })

  describe('_destroyContainer', () => {
    beforeEach(ctx => {
      ctx.containerId = 'some_id'
      ctx.fakeContainer = { remove: sinon.stub().callsArgWith(1, null) }
      ctx.Docker.prototype.getContainer = sinon
        .stub()
        .returns(ctx.fakeContainer)
    })

    it('should get the container', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner._destroyContainer(ctx.containerId, false, err => {
          if (err) return reject(err)
          ctx.Docker.prototype.getContainer.callCount.should.equal(1)
          ctx.Docker.prototype.getContainer
            .calledWith(ctx.containerId)
            .should.equal(true)
          resolve()
        })
      })
    })

    it('should try to force-destroy the container when shouldForce=true', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner._destroyContainer(ctx.containerId, true, err => {
          if (err) return reject(err)
          ctx.fakeContainer.remove.callCount.should.equal(1)
          ctx.fakeContainer.remove
            .calledWith({ force: true, v: true })
            .should.equal(true)
          resolve()
        })
      })
    })

    it('should not try to force-destroy the container when shouldForce=false', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner._destroyContainer(ctx.containerId, false, err => {
          if (err) return reject(err)
          ctx.fakeContainer.remove.callCount.should.equal(1)
          ctx.fakeContainer.remove
            .calledWith({ force: false, v: true })
            .should.equal(true)
          resolve()
        })
      })
    })

    it('should not produce an error', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner._destroyContainer(ctx.containerId, false, err => {
          expect(err).to.equal(null)
          resolve()
        })
      })
    })

    describe('when the container is already gone', () => {
      beforeEach(ctx => {
        ctx.fakeError = new Error('woops')
        ctx.fakeError.statusCode = 404
        ctx.fakeContainer = {
          remove: sinon.stub().callsArgWith(1, ctx.fakeError),
        }
        ctx.Docker.prototype.getContainer = sinon
          .stub()
          .returns(ctx.fakeContainer)
      })

      it('should not produce an error', async ctx => {
        await new Promise((resolve, reject) => {
          ctx.DockerRunner._destroyContainer(ctx.containerId, false, err => {
            expect(err).to.equal(null)
            resolve()
          })
        })
      })
    })

    describe('when container.destroy produces an error', () => {
      beforeEach(ctx => {
        ctx.fakeError = new Error('woops')
        ctx.fakeError.statusCode = 500
        ctx.fakeContainer = {
          remove: sinon.stub().callsArgWith(1, ctx.fakeError),
        }
        ctx.Docker.prototype.getContainer = sinon
          .stub()
          .returns(ctx.fakeContainer)
      })

      it('should produce an error', async ctx => {
        await new Promise((resolve, reject) => {
          ctx.DockerRunner._destroyContainer(ctx.containerId, false, err => {
            expect(err).to.not.equal(null)
            expect(err).to.equal(ctx.fakeError)
            resolve()
          })
        })
      })
    })
  })

  describe('kill', () => {
    beforeEach(ctx => {
      ctx.containerId = 'some_id'
      ctx.fakeContainer = { kill: sinon.stub().callsArgWith(0, null) }
      ctx.Docker.prototype.getContainer = sinon
        .stub()
        .returns(ctx.fakeContainer)
    })

    it('should get the container', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner.kill(ctx.containerId, err => {
          if (err) return reject(err)
          ctx.Docker.prototype.getContainer.callCount.should.equal(1)
          ctx.Docker.prototype.getContainer
            .calledWith(ctx.containerId)
            .should.equal(true)
          resolve()
        })
      })
    })

    it('should try to force-destroy the container', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner.kill(ctx.containerId, err => {
          if (err) return reject(err)
          ctx.fakeContainer.kill.callCount.should.equal(1)
          resolve()
        })
      })
    })

    it('should not produce an error', async ctx => {
      await new Promise((resolve, reject) => {
        ctx.DockerRunner.kill(ctx.containerId, err => {
          expect(err).to.equal(undefined)
          resolve()
        })
      })
    })

    describe('when the container is not actually running', () => {
      beforeEach(ctx => {
        ctx.fakeError = new Error('woops')
        ctx.fakeError.statusCode = 500
        ctx.fakeError.message =
          'Cannot kill container <whatever> is not running'
        ctx.fakeContainer = {
          kill: sinon.stub().callsArgWith(0, ctx.fakeError),
        }
        ctx.Docker.prototype.getContainer = sinon
          .stub()
          .returns(ctx.fakeContainer)
      })

      it('should not produce an error', async ctx => {
        await new Promise((resolve, reject) => {
          ctx.DockerRunner.kill(ctx.containerId, err => {
            expect(err).to.equal(undefined)
            resolve()
          })
        })
      })
    })

    describe('when container.kill produces a legitimate error', () => {
      beforeEach(ctx => {
        ctx.fakeError = new Error('woops')
        ctx.fakeError.statusCode = 500
        ctx.fakeError.message = 'Totally legitimate reason to throw an error'
        ctx.fakeContainer = {
          kill: sinon.stub().callsArgWith(0, ctx.fakeError),
        }
        ctx.Docker.prototype.getContainer = sinon
          .stub()
          .returns(ctx.fakeContainer)
      })

      it('should produce an error', async ctx => {
        await new Promise((resolve, reject) => {
          ctx.DockerRunner.kill(ctx.containerId, err => {
            expect(err).to.not.equal(undefined)
            expect(err).to.equal(ctx.fakeError)
            resolve()
          })
        })
      })
    })
  })

  describe('compiling optimizations', () => {
    it('should make compile directories writable', async ctx => {
      ctx.DockerRunner._runAndWaitForContainer = sinon
        .stub()
        .callsArgWith(3, null, { stdout: 'ok' })

      await new Promise((resolve, reject) => {
        ctx.DockerRunner.run(
          ctx.project_id,
          ['latexmk'],
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup,
          null,
          err => (err ? reject(err) : resolve())
        )
      })

      expect(ctx.makeWritable).to.have.been.calledOnceWith(ctx.directory)
    })

    it('should timeout stalled listContainers calls in destroyOldContainers', ctx => {
      vi.useFakeTimers()
      try {
        ctx.listContainers = sinon.stub()
        ctx.Docker.prototype.listContainers = ctx.listContainers
        const cb = sinon.stub()
        ctx.DockerRunner.destroyOldContainers(cb)
        expect(cb.called).to.equal(false)
        vi.advanceTimersByTime(60 * 1000)
        expect(cb.calledOnce).to.equal(true)
        expect(cb.args[0][0].dockerTimeout).to.equal(true)
      } finally {
        vi.useRealTimers()
      }
    })

    it('should apply deadline to listContainers in _pruneSiblingContainers', ctx => {
      vi.useFakeTimers()
      try {
        let capturedCb
        ctx.listContainers = sinon.stub().callsFake((_opts, cb) => {
          capturedCb = cb
        })
        ctx.Docker.prototype.listContainers = ctx.listContainers
        ctx.DockerRunner._destroyContainer = sinon.stub()
        ctx.DockerRunner._pruneSiblingContainers(ctx.project_id, 'keep')
        expect(ctx.listContainers.calledOnce).to.equal(true)
        vi.advanceTimersByTime(60 * 1000)
        // Late response after deadline must be ignored
        capturedCb(null, [
          {
            Names: [`/latex-compiler-${ctx.project_id}-${'a'.repeat(32)}`],
            State: 'exited',
          },
        ])
        expect(ctx.DockerRunner._destroyContainer.called).to.equal(false)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('toHostDirectory for the files of current page compiles', () => {
    const directory =
      '/var/lib/overleaf/data/compiles/.compiler-init/0123456789abcdef'
    const inspect = (ctx, err, Mounts) => {
      ctx.container.inspect = sinon.stub().yields(err, { Mounts })
    }

    it('uses the explicit host directory', async ctx => {
      inspect(ctx, new Error('podman'))
      expect(
        await ctx.DockerRunner.promises.toHostDirectory(directory)
      ).to.equal('/some/host/dir/compiles/.compiler-init/0123456789abcdef')
    })

    it('uses the mounts of the clsi container', async ctx => {
      ctx.Settings.path = {}
      ctx.fs.existsSync.returns(true)
      inspect(ctx, null, [
        { Destination: '/var/lib/overleaf', Source: '/volumes/data' },
      ])
      expect(
        await ctx.DockerRunner.promises.toHostDirectory(directory)
      ).to.equal('/volumes/data/data/compiles/.compiler-init/0123456789abcdef')
    })

    it('keeps the path when clsi runs on the host', async ctx => {
      ctx.Settings.path = { compilesDir: '/srv/compiles' }
      inspect(ctx, { statusCode: 404 })
      expect(
        await ctx.DockerRunner.promises.toHostDirectory(
          '/srv/compiles/.compiler-init/x'
        )
      ).to.equal('/srv/compiles/.compiler-init/x')
    })

    it('fails when a container path has no host path', async ctx => {
      ctx.Settings.path = {}
      ctx.fs.existsSync.returns(true)
      inspect(ctx, null, [])
      let error
      try {
        await ctx.DockerRunner.promises.toHostDirectory(directory)
      } catch (err) {
        error = err
      }
      expect(error?.message).to.contain('could not map compile directory')
    })
  })
})
