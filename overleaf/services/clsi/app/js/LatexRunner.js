import Path from 'node:path'
import { promisify } from 'node:util'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import CommandRunner from './CommandRunner.js'
import LatexMetrics from './LatexMetrics.js'
import fs from 'node:fs'

const { addLatexMkMetrics } = LatexMetrics

const ProcessTable = {} // table of currently running jobs (pids or docker container names)

const TIME_V_METRICS = [
  ['cpu-percent', /Percent of CPU this job got: (\d+)/m],
  ['cpu-time', /User time.*: (\d+.\d+)/m],
  ['sys-time', /System time.*: (\d+.\d+)/m],
]

const COMPILER_FLAGS = {
  latex: '-pdfdvi',
  lualatex: '-lualatex',
  pdflatex: '-pdf',
  xelatex: '-xelatex',
}

// The steps of the `dvipdf` script, with a filter between dvips and Ghostscript.
// dvips copies a JPEG, PNG or PDF image into the PostScript as it is, where
// Ghostscript stops: that page and all after it would be missing. The filter
// leaves the data out. A latexmkrc with a command of its own keeps that command.
// latexmk reads a percent sign as a placeholder, so the filter has "." for it.
const DVIPDF_CODE =
  '$dvipdf = "dvips -Ppdf -q -f %S | perl -ne \'" . q~' +
  'if ($skip) { next unless s/^.*(?=..EndDocument$)//s; $skip = 0 } ' +
  'elsif ($begin && /^(?:\\xff\\xd8\\xff|\\x89PNG|.PDF-)/) { $skip = 1; next } ' +
  '$begin = /^..BeginDocument: /; print' +
  '~ . "\' | gs -q -P- -dSAFER -dNOPAUSE -dBATCH -sDEVICE=pdfwrite -sOutputFile=%D$1 %O -" ' +
  'if $dvipdf =~ /^dvipdf((?: -[\\w=]+)*) %O %S %D$/;'

// Runs PhiTeX with the arguments of latexmk, see server-ce/texlive/phitex. An
// image that does not have it yet uses pdfLaTeX.
const PHITEX_COMMAND = [
  'sh',
  '-c',
  '[ ! -x "$0" ] || exec "$0" "$@"; exec "$@" -pdf',
  '/opt/phitex/compile.sh',
]

const TYPST_NAME = 'typst=typst${TYPST_VERSION:+-$TYPST_VERSION}; '
const TYPST_PROXY =
  'if [ -S /typst-proxy/proxy.sock ]; then ' +
  'socat TCP-LISTEN:443,bind=127.0.0.1,fork,reuseaddr UNIX-CONNECT:/typst-proxy/proxy.sock >/dev/null 2>&1 & ' +
  'while kill -0 $! && ! grep -q :01BB /proc/net/tcp; do sleep 0.01; done; fi; '

// Typst, for <folder> <main file> [draft source]. It has no log file, so what it
// says goes to output.log, with paths from the folder of the project. An error in
// the document (exit code 1) is a compile without a PDF, as with latexmk. The
// Typst image has each version as typst-<version>, and the newest as typst. Its
// container has no network: packages come through the socket of TypstProxy.
// A draft source is compiled in place of the main file, which it includes.
const TYPST_COMMAND = [
  'sh',
  '-c',
  'cd "$0" || exit; ' +
    'case $1 in *.[tT][yY][pP]) ;; ' +
    '*) echo "error: Typst needs a .typ file as the main document" >output.log; exit ;; esac; ' +
    TYPST_NAME +
    'command -v "$typst" >/dev/null || ' +
    '{ echo "error: this version of Typst is not on the server, choose another one" >output.log; exit; }; ' +
    TYPST_PROXY +
    'main=$1; [ -z "$2" ] || { main=output.draft.typ; printf %s "$2" >$main; }; ' +
    '"$typst" compile --root . --font-path . -- "$main" output.pdf 2>output.log; ' +
    'code=$?; [ -z "$2" ] || rm -f $main; [ $code = 1 ] || exit $code',
]

// Typst has no draft mode: this leaves an empty frame of the same size for each
// image. Not put before the first line of the main file, as for LaTeX: a heading
// there would be plain text.
function typstDraftSource(mainFile) {
  const path = mainFile.replace(/[\\"]/g, '\\$&')
  return `#show image: it => block(stroke: 0.5pt, hide(it));#include "/${path}"`
}

// LaTeX would only print confusing errors about Typst source
const TYP_WITH_LATEX_LOG =
  'error: the main document is a .typ file and the compiler is not Typst. Choose Typst if it is offered, or a LaTeX file as the main document\n'

function runLatex(projectId, options, callback) {
  const {
    directory,
    mainFile,
    image,
    environment,
    flags,
    compileGroup,
    stopOnFirstError,
    draft,
    stats,
    timings,
  } = options
  const compiler = options.compiler || 'pdflatex'
  const timeout = options.timeout || 60000 // milliseconds

  logger.debug(
    {
      directory,
      compiler,
      timeout,
      mainFile,
      environment,
      flags,
      compileGroup,
      stopOnFirstError,
    },
    'starting compile'
  )

  // Here for all LaTeX runs, also before one in a TeX Live container
  if (compiler !== 'typst' && /\.typ$/i.test(mainFile)) {
    const file = Path.join(directory, 'output.log')
    return fs.unlink(file, () => {
      fs.writeFile(file, TYP_WITH_LATEX_LOG, { flag: 'wx' }, callback)
    })
  }

  let command
  try {
    command = _buildLatexCommand(mainFile, {
      compiler,
      stopOnFirstError,
      draft,
      flags,
      extraOptions: options.container?.latexmkOptions(compiler),
    })
  } catch (err) {
    return callback(err)
  }

  const id = `${projectId}` // record running project under this id

  let finished = false
  const runId = (options.container || CommandRunner).run(
    projectId,
    command,
    directory,
    image,
    timeout,
    environment,
    compileGroup,
    null,
    function (error, output) {
      finished = true
      delete ProcessTable[id]
      if (error) {
        return callback(error)
      }
      if (stats.latexmk) {
        try {
          addLatexMkMetrics(output, stats, timings)
        } catch (err) {
          logger.error({ err, projectId }, 'error adding latexmk metrics')
        }
      }
      // number of latex runs and whether there were errors
      const runs =
        output?.stdout?.match(/^Run number \d+ of .*latex/gm)?.length || // TeXLive 2022 and later
        output?.stderr?.match(/^Run number \d+ of .*latex/gm)?.length || // TeXLive 2021 and earlier
        0
      const failed = output?.stdout?.match(/^Latexmk: Errors/m) != null ? 1 : 0
      // counters from latexmk output
      stats['latexmk-errors'] = failed
      stats['latex-runs'] = runs
      stats['latex-runs-with-errors'] = failed ? runs : 0
      stats[`latex-runs-${runs}`] = 1
      stats[`latex-runs-with-errors-${runs}`] = failed ? 1 : 0
      // timing information from /usr/bin/time
      const stderr = (output && output.stderr) || ''
      if (stderr.includes('Command being timed:')) {
        // Add metrics for runs with `$ time -v ...`
        for (const [timing, matcher] of TIME_V_METRICS) {
          const match = stderr.match(matcher)
          if (match) {
            timings[timing] = parseFloat(match[1])
          }
        }
      }
      // record output files
      _writeLogOutput(projectId, directory, output, () => {
        callback(error, output)
      })
    }
  )
  // the runner may call back synchronously (e.g. image not allowed)
  if (!finished) ProcessTable[id] = runId
}

function _writeLogOutput(projectId, directory, output, callback) {
  if (!output) {
    return callback()
  }
  // internal method for writing non-empty log files
  function _writeFile(file, content, cb) {
    if (content && content.length > 0) {
      fs.unlink(file, () => {
        fs.writeFile(file, content, { flag: 'wx' }, err => {
          if (err) {
            // don't fail on error
            logger.error({ err, projectId, file }, 'error writing log file')
          }
          cb()
        })
      })
    } else {
      cb()
    }
  }
  // write stdout and stderr, ignoring errors
  _writeFile(Path.join(directory, 'output.stdout'), output.stdout, () => {
    _writeFile(Path.join(directory, 'output.stderr'), output.stderr, () => {
      callback()
    })
  })
}

function isRunning(projectId) {
  const id = `${projectId}`
  return ProcessTable[id] != null
}

function killLatex(projectId, callback) {
  const id = `${projectId}`
  logger.debug({ id }, 'killing running compile')
  if (!isRunning(projectId)) {
    logger.warn({ id }, 'no such project to kill')
    callback(null)
  } else {
    // the id is the runner itself for a TeX Live container
    const runner = ProcessTable[id].kill ? ProcessTable[id] : CommandRunner
    runner.kill(ProcessTable[id], callback)
  }
}

function _buildLatexCommand(mainFile, opts = {}) {
  const command = []

  if (Settings.clsi?.strace) {
    command.push('strace', '-o', 'strace', '-ff')
  }

  if (Settings.clsi?.latexmkCommandPrefix) {
    command.push(...Settings.clsi.latexmkCommandPrefix)
  }

  if (opts.compiler === 'typst') {
    command.push(...TYPST_COMMAND, '$COMPILE_DIR', mainFile)
    if (opts.draft) command.push(typstDraftSource(mainFile))
    return command
  }

  if (opts.compiler === 'phitex') {
    command.push(...PHITEX_COMMAND)
  }

  // Basic command and flags
  command.push(
    'latexmk',
    '-cd',
    '-jobname=output',
    '-auxdir=$COMPILE_DIR',
    '-outdir=$COMPILE_DIR',
    '-synctex=1',
    '-interaction=batchmode',
    '-time'
  )

  // Stop on first error option
  if (opts.stopOnFirstError) {
    command.push('-halt-on-error')
  } else {
    // Run all passes despite errors
    command.push('-f')
  }

  // Extra flags
  if (opts.flags) {
    command.push(...opts.flags)
  }

  // TeX Engine selection
  const compilerFlag = COMPILER_FLAGS[opts.compiler]
  if (compilerFlag) {
    command.push(compilerFlag)
  } else if (opts.compiler !== 'phitex') {
    throw new Error(`unknown compiler: ${opts.compiler}`)
  }

  if (opts.compiler === 'latex') {
    command.push('-e', DVIPDF_CODE)
  }

  if (opts.extraOptions) {
    command.push(...opts.extraOptions)
  }

  // We want to run latexmk on the tex file which we will automatically
  // generate from the Rtex/Rmd/md file.
  mainFile = mainFile.replace(/\.(Rtex|md|Rmd|Rnw)$/, '.tex')
  command.push(Path.join('$COMPILE_DIR', mainFile))

  return command
}

export default {
  // the program to run, as $typst, and its way to the packages
  TYPST_SETUP: TYPST_NAME + TYPST_PROXY,
  isRunning,
  runLatex,
  killLatex,
  promises: {
    runLatex: promisify(runLatex),
    killLatex: promisify(killLatex),
  },
}
