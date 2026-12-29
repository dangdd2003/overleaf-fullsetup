import { vi, expect, describe, beforeEach, afterEach, it } from 'vitest'
import sinon from 'sinon'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MODULE_PATH = path.join(
  import.meta.dirname,
  '../../../app/js/LatexRunner'
)

describe('LatexRunner', () => {
  beforeEach(async ctx => {
    ctx.Settings = {
      docker: {
        socketPath: '/var/run/docker.sock',
      },
    }
    ctx.commandRunnerOutput = {
      stdout: 'this is stdout',
      stderr: 'this is stderr',
    }
    ctx.CommandRunner = {
      run: sinon.stub().yields(null, ctx.commandRunnerOutput),
    }
    ctx.fs = {
      writeFile: sinon.stub().yields(),
      unlink: sinon
        .stub()
        .yields(new Error('ENOENT: no such file or directory, unlink ...')),
    }

    vi.doMock('@overleaf/settings', () => ({
      default: ctx.Settings,
    }))

    vi.doMock('../../../app/js/CommandRunner', () => ({
      default: ctx.CommandRunner,
    }))

    vi.doMock('fs', () => ({
      default: ctx.fs,
    }))

    ctx.LatexRunner = (await import(MODULE_PATH)).default

    ctx.directory = '/local/compile/directory'
    ctx.mainFile = 'main-file.tex'
    ctx.compiler = 'pdflatex'
    ctx.image = 'example.com/image'
    ctx.compileGroup = 'compile-group'
    ctx.callback = sinon.stub()
    ctx.project_id = 'project-id-123'
    ctx.env = { foo: '123' }
    ctx.timeout = 42000
    ctx.flags = []
    ctx.stopOnFirstError = false
    ctx.stats = {}
    ctx.timings = {}

    ctx.call = function (callback) {
      this.LatexRunner.runLatex(
        this.project_id,
        {
          directory: this.directory,
          mainFile: this.mainFile,
          compiler: this.compiler,
          timeout: this.timeout,
          image: this.image,
          environment: this.env,
          compileGroup: this.compileGroup,
          flags: this.flags,
          stopOnFirstError: this.stopOnFirstError,
          timings: this.timings,
          stats: this.stats,
        },
        callback
      )
    }
  })

  describe('runLatex', () => {
    describe('normally', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should run the latex command', ctx => {
        ctx.CommandRunner.run.should.have.been.calledWith(
          ctx.project_id,
          [
            'latexmk',
            '-cd',
            '-jobname=output',
            '-auxdir=$COMPILE_DIR',
            '-outdir=$COMPILE_DIR',
            '-synctex=1',
            '-interaction=batchmode',
            '-time',
            '-f',
            '-pdf',
            '$COMPILE_DIR/main-file.tex',
          ],
          ctx.directory,
          ctx.image,
          ctx.timeout,
          ctx.env,
          ctx.compileGroup
        )
      })

      it('should record the stdout and stderr', ctx => {
        ctx.fs.writeFile.should.have.been.calledWith(
          ctx.directory + '/' + 'output.stdout',
          'this is stdout',
          { flag: 'wx' }
        )
        ctx.fs.writeFile.should.have.been.calledWith(
          ctx.directory + '/' + 'output.stderr',
          'this is stderr',
          { flag: 'wx' }
        )
        ctx.fs.unlink.should.have.been.calledWith(
          ctx.directory + '/' + 'output.stdout'
        )
        ctx.fs.unlink.should.have.been.calledWith(
          ctx.directory + '/' + 'output.stderr'
        )
      })

      it('should not record cpu metrics', ctx => {
        expect(ctx.timings['cpu-percent']).to.not.exist
        expect(ctx.timings['cpu-time']).to.not.exist
        expect(ctx.timings['sys-time']).to.not.exist
      })
    })

    describe('with a different compiler', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.compiler = 'lualatex'
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should set the appropriate latexmk flag', ctx => {
        ctx.CommandRunner.run.should.have.been.calledWith(ctx.project_id, [
          'latexmk',
          '-cd',
          '-jobname=output',
          '-auxdir=$COMPILE_DIR',
          '-outdir=$COMPILE_DIR',
          '-synctex=1',
          '-interaction=batchmode',
          '-time',
          '-f',
          '-lualatex',
          '$COMPILE_DIR/main-file.tex',
        ])
      })
    })

    describe('with LaTeX', () => {
      let code

      beforeEach(async ctx => {
        ctx.compiler = 'latex'
        await new Promise((resolve, reject) =>
          ctx.call(err => (err ? reject(err) : resolve()))
        )
        const command = ctx.CommandRunner.run.firstCall.args[1]
        expect(command.slice(-4, -1)).to.deep.equal([
          '-pdfdvi',
          '-e',
          command.at(-2),
        ])
        code = command.at(-2)
      })

      const dvipdf = current =>
        execFileSync('perl', [
          '-e',
          `our $dvipdf = $ARGV[0]; ${code} print $dvipdf`,
          current,
        ]).toString()

      it('keeps the options of the image and the command of a project', () => {
        expect(dvipdf('dvipdf -dNOSAFER -dA=1 %O %S %D')).to.match(
          /^dvips .* \| perl .* \| gs .* -sOutputFile=%D -dNOSAFER -dA=1 %O -$/
        )
        const custom = 'dvipdfmx %O -o %D %S'
        expect(dvipdf(custom)).to.equal(custom)
      })

      it('leaves images that are not PostScript out of the PostScript', () => {
        const filter = dvipdf('dvipdf %O %S %D').match(/\| (perl .*) \| gs/)[1]
        const document = (name, data) =>
          Buffer.concat([
            Buffer.from(`before\n%%BeginDocument: ${name}\n`),
            Buffer.from(data, 'latin1'),
            Buffer.from('\n%%EndDocument\nafter\n'),
          ])
        const run = input => execFileSync('sh', ['-c', filter], { input })
        const empty = 'before\n%%BeginDocument: a\n%%EndDocument\nafter\n'
        for (const data of [
          '\xff\xd8\xff\xe0 a\n\x00\n%%x',
          '\x89PNG\r\n\x1a\nb',
          '%PDF-1.5\nc',
        ]) {
          expect(run(document('a', data)).toString()).to.equal(empty)
        }
        const eps = document('a.eps', '%!PS-Adobe-3.0 EPSF-3.0\n0 0 moveto\xff')
        expect(run(eps).equals(eps)).to.equal(true)
        const twice = Buffer.concat([document('a', '%PDF-'), eps])
        expect(run(twice).toString('latin1')).to.equal(
          empty + eps.toString('latin1')
        )
      })
    })

    describe('with PhiTeX', () => {
      it('hands the latexmk command to its script, without an engine', async ctx => {
        ctx.compiler = 'phitex'
        await new Promise((resolve, reject) =>
          ctx.call(err => (err ? reject(err) : resolve()))
        )
        const command = ctx.CommandRunner.run.firstCall.args[1]
        expect(command.slice(0, 2)).to.deep.equal(['sh', '-c'])
        expect(command.slice(3, 5)).to.deep.equal([
          '/opt/phitex/compile.sh',
          'latexmk',
        ])
        expect(command.at(-2)).to.equal('-f')
        expect(command.at(-1)).to.equal('$COMPILE_DIR/main-file.tex')
      })
    })

    describe('with Typst', () => {
      beforeEach(async ctx => {
        ctx.compiler = 'typst'
        ctx.mainFile = 'my chapters/-main.typ'
        ctx.stopOnFirstError = true
        await new Promise((resolve, reject) =>
          ctx.call(err => (err ? reject(err) : resolve()))
        )
        ctx.command = ctx.CommandRunner.run.firstCall.args[1]
        ctx.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'typst '))
        fs.mkdirSync(path.join(ctx.dir, 'bin'))
        // runs the command with a `typst` that has this body
        ctx.compile = (body, mainFile = ctx.command.at(-1), env = {}) => {
          if (body) {
            fs.writeFileSync(
              path.join(ctx.dir, 'bin/typst'),
              `#!/bin/sh\n${body}\n`,
              { mode: 0o755 }
            )
          }
          const args = ctx.command.slice(1, -2)
          const { status } = spawnSync(
            '/bin/sh',
            [...args, ctx.dir, mainFile],
            { env: { PATH: path.join(ctx.dir, 'bin'), ...env } }
          )
          const log = path.join(ctx.dir, 'output.log')
          return {
            status,
            log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : null,
          }
        }
      })

      afterEach(ctx => {
        fs.rmSync(ctx.dir, { recursive: true })
      })

      it('runs no latexmk, and gives the folder and the main file as arguments', ctx => {
        expect(ctx.command.slice(0, 2)).to.deep.equal(['sh', '-c'])
        expect(ctx.command.slice(3)).to.deep.equal([
          '$COMPILE_DIR',
          'my chapters/-main.typ',
        ])
        expect(ctx.command.join(' ')).not.to.contain('latexmk')
        // compiler-init takes one line
        expect(ctx.command[2]).not.to.contain('\n')
      })

      it('compiles in the folder of the project and logs what Typst says', ctx => {
        expect(
          ctx.compile('echo "$PWD"; for arg; do echo "[$arg]"; done >&2')
        ).to.deep.equal({
          status: 0,
          log: [
            'compile',
            '--root',
            '.',
            '--font-path',
            '.',
            '--',
            'my chapters/-main.typ',
            'output.pdf',
          ]
            .map(arg => `[${arg}]\n`)
            .join(''),
        })
      })

      it('compiles a source that includes the main file in draft mode', async ctx => {
        ctx.CommandRunner.run.resetHistory()
        await new Promise((resolve, reject) =>
          ctx.LatexRunner.runLatex(
            ctx.project_id,
            {
              directory: ctx.directory,
              mainFile: 'a "b" \\c/main.typ',
              compiler: 'typst',
              draft: true,
              stats: ctx.stats,
              timings: ctx.timings,
            },
            err => (err ? reject(err) : resolve())
          )
        )
        const args = ctx.CommandRunner.run.firstCall.args[1]
        const source = args.at(-1)
        expect(source).to.match(/^#show image: .*hide\(it\)/)
        expect(source).to.contain('#include "/a \\"b\\" \\\\c/main.typ"')

        fs.writeFileSync(
          path.join(ctx.dir, 'bin/typst'),
          '#!/bin/sh\nshift 6\necho "$1"; while read -r line || [ "$line" ]; do echo "$line"; done <"$1"\n',
          { mode: 0o755 }
        )
        fs.symlinkSync('/bin/rm', path.join(ctx.dir, 'bin/rm'))
        const { status } = spawnSync(
          '/bin/sh',
          [...args.slice(1, -3), ctx.dir, 'main.typ', source],
          { env: { PATH: path.join(ctx.dir, 'bin') } }
        )
        expect(status).to.equal(0)
        // nothing is left of it in the project
        expect(fs.readdirSync(ctx.dir).sort()).to.deep.equal([
          'bin',
          'output.log',
        ])
      })

      it('takes an error in the document as a compile that ran', ctx => {
        expect(ctx.compile('echo "error: no" >&2; exit 1')).to.deep.equal({
          status: 0,
          log: 'error: no\n',
        })
      })

      it('passes on that Typst was killed', ctx => {
        expect(ctx.compile('kill -9 $$').status).to.equal(137)
      })

      it('runs the version of the project', ctx => {
        ctx.compile('echo newest >&2')
        fs.copyFileSync(
          path.join(ctx.dir, 'bin/typst'),
          path.join(ctx.dir, 'bin/typst-0.12.0')
        )
        const run = version =>
          ctx.compile('echo other >&2', undefined, { TYPST_VERSION: version })
        expect(run('0.12.0')).to.deep.equal({ status: 0, log: 'newest\n' })
        const { status, log } = run('0.1.0')
        expect(status).to.equal(0)
        expect(log).to.match(/^error: this version of Typst is not on the server/)
      })

      it('says in the log that there is no Typst', ctx => {
        const { status, log } = ctx.compile()
        expect(status).to.equal(0)
        expect(log).to.match(/^error: this version of Typst is not on the server/)
      })

      it('says in the log that the main file is not for Typst', ctx => {
        const { status, log } = ctx.compile('exit 0', 'main.tex')
        expect(status).to.equal(0)
        expect(log).to.match(/^error: Typst needs a \.typ file/)
      })
    })

    describe('with a .typ main file and a LaTeX compiler', () => {
      const run = ctx =>
        new Promise((resolve, reject) =>
          ctx.call(err => (err ? reject(err) : resolve()))
        )

      for (const compiler of [
        undefined,
        'pdflatex',
        'latex',
        'xelatex',
        'lualatex',
        'phitex',
      ]) {
        it(`writes an error to output.log and runs nothing (${compiler})`, async ctx => {
          ctx.compiler = compiler
          ctx.mainFile = 'folder/main.TyP'
          await run(ctx)

          ctx.CommandRunner.run.should.not.have.been.called
          const file = ctx.directory + '/output.log'
          // never write through what an earlier compile left there
          ctx.fs.unlink.should.have.been.calledWith(file)
          ctx.fs.unlink.should.have.been.calledBefore(ctx.fs.writeFile)
          ctx.fs.writeFile.should.have.been.calledOnceWith(
            file,
            sinon.match.string,
            { flag: 'wx' }
          )
          const log = ctx.fs.writeFile.firstCall.args[1]
          // the pattern of the log parsers of web
          expect(log).to.match(/^error: .*Typst.*\.typ|^error: .*\.typ.*Typst/)
          expect(log).to.contain('LaTeX file as the main document')
        })
      }

      it('does not use the TeX Live container', async ctx => {
        const container = { run: sinon.stub(), latexmkOptions: sinon.stub() }
        await new Promise((resolve, reject) =>
          ctx.LatexRunner.runLatex(
            ctx.project_id,
            {
              directory: ctx.directory,
              mainFile: 'main.typ',
              compiler: 'pdflatex',
              stats: ctx.stats,
              timings: ctx.timings,
              container,
            },
            err => (err ? reject(err) : resolve())
          )
        )

        container.run.should.not.have.been.called
        ctx.CommandRunner.run.should.not.have.been.called
        ctx.fs.writeFile.should.have.been.calledOnce
      })

      it('fails when output.log cannot be written', async ctx => {
        ctx.fs.writeFile.yields(new Error('no space'))
        ctx.mainFile = 'main.typ'
        await expect(run(ctx)).to.be.rejectedWith('no space')
      })

      it('runs LaTeX for a file that only has .typ in its name', async ctx => {
        ctx.mainFile = 'main.typ.tex'
        await run(ctx)
        ctx.CommandRunner.run.should.have.been.calledOnce
      })
    })

    describe('with time -v', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.commandRunnerOutput.stderr =
            '\tCommand being timed: "sh -c timeout 1 yes > /dev/null"\n' +
            '\tUser time (seconds): 0.28\n' +
            '\tSystem time (seconds): 0.70\n' +
            '\tPercent of CPU this job got: 98%\n'
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should record cpu metrics', ctx => {
        expect(ctx.timings['cpu-percent']).to.equal(98)
        expect(ctx.timings['cpu-time']).to.equal(0.28)
        expect(ctx.timings['sys-time']).to.equal(0.7)
      })
    })

    describe('with an .Rtex main file', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.mainFile = 'main-file.Rtex'
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should run the latex command on the equivalent .tex file', ctx => {
        const command = ctx.CommandRunner.run.args[0][1]
        const mainFile = command.slice(-1)[0]
        mainFile.should.equal('$COMPILE_DIR/main-file.tex')
      })
    })

    describe('with a flags option', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.flags = ['-shell-restricted', '-halt-on-error']
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should include the flags in the command', ctx => {
        const command = ctx.CommandRunner.run.args[0][1]
        const flags = command.filter(
          arg => arg === '-shell-restricted' || arg === '-halt-on-error'
        )
        flags.length.should.equal(2)
        flags[0].should.equal('-shell-restricted')
        flags[1].should.equal('-halt-on-error')
      })
    })

    describe('with the stopOnFirstError option', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.stopOnFirstError = true
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should set the appropriate flags', ctx => {
        ctx.CommandRunner.run.should.have.been.calledWith(ctx.project_id, [
          'latexmk',
          '-cd',
          '-jobname=output',
          '-auxdir=$COMPILE_DIR',
          '-outdir=$COMPILE_DIR',
          '-synctex=1',
          '-interaction=batchmode',
          '-time',
          '-halt-on-error',
          '-pdf',
          '$COMPILE_DIR/main-file.tex',
        ])
      })
    })

    describe('with old latexmk timing output', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.commandRunnerOutput.stdout = fs.readFileSync(
            path.join(import.meta.dirname, 'fixtures', 'latexmk1.txt'),
            'utf-8'
          )
          // pass in the `latexmk` property to signal that we want to receive parsed stats
          ctx.stats.latexmk = {}
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should parse latexmk 4.52c (2017) timing information', ctx => {
        expect(ctx.stats.latexmk).to.deep.equal({
          'latexmk-rule-times': [
            { rule: 'makeindex', time_ms: 30 },
            { rule: 'bibtex', time_ms: 40 },
            { rule: 'latex', time_ms: 690 },
            { rule: 'makeindex', time_ms: 40 },
            { rule: 'bibtex', time_ms: 39 },
            { rule: 'latex', time_ms: 750 },
            { rule: 'makeindex', time_ms: 39 },
            { rule: 'bibtex', time_ms: 20 },
            { rule: 'latex', time_ms: 770 },
          ],
          'latexmk-rule-signature':
            'makeindex,bibtex,latex,makeindex,bibtex,latex,makeindex,bibtex,latex',
          'latexmk-rules-run': 9,
          'latexmk-time': { total: 2930 },
          'latexmk-img-times': [],
        })
      })
    })

    describe('with modern latexmk timing output', () => {
      beforeEach(async ctx => {
        await new Promise((resolve, reject) => {
          ctx.commandRunnerOutput.stdout = fs.readFileSync(
            path.join(import.meta.dirname, 'fixtures', 'latexmk2.txt'),
            'utf-8'
          )
          // pass in the `latexmk` property to signal that we want to receive parsed stats
          ctx.stats.latexmk = {}
          ctx.call(err => {
            if (err) reject(err)
            resolve()
          })
        })
      })

      it('should parse latexmk 4.83 (2024) timing information', ctx => {
        expect(ctx.stats.latexmk).to.deep.equal({
          'latexmk-rule-times': [
            { rule: 'latex', time_ms: 1880 },
            { rule: 'makeindex', time_ms: 50 },
            { rule: 'bibtex', time_ms: 50 },
            { rule: 'latex', time_ms: 2180 },
          ],
          'latexmk-rule-signature': 'latex,makeindex,bibtex,latex',
          'latexmk-time': {
            total: 4770,
            invoked: 4160,
            other: 610,
          },
          'latexmk-clock-time': 4870,
          'latexmk-rules-run': 4,
          'latexmk-img-times': [],
        })
      })
    })
  })
})
