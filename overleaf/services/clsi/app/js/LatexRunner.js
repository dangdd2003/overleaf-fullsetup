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

function runLatex(projectId, options, callback) {
  const {
    directory,
    mainFile,
    image,
    environment,
    flags,
    compileGroup,
    stopOnFirstError,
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

  let command
  try {
    command = _buildLatexCommand(mainFile, {
      compiler,
      stopOnFirstError,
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
  isRunning,
  runLatex,
  killLatex,
  promises: {
    runLatex: promisify(runLatex),
    killLatex: promisify(killLatex),
  },
}
