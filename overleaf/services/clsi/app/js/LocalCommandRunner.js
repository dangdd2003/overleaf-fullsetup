/* eslint-disable
    no-return-assign,
    no-unused-vars,
*/
// TODO: This file was created by bulk-decaffeinate.
// Fix any style issues and re-enable lint.
/*
 * decaffeinate suggestions:
 * DS101: Remove unnecessary use of Array.from
 * DS102: Remove unnecessary code created because of implicit returns
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
import { spawn } from 'node:child_process'
import { promisify } from 'node:util'
import Path from 'node:path'
import _ from 'lodash'
import logger from '@overleaf/logger'
let CommandRunner

logger.debug('using standard command runner')

// Track PIDs that have been intentionally killed so that the close handler
// can detect termination even when the child exits with a numeric code instead
// of being reported as killed by a signal (e.g. exit code 4 from latexmk).
const killedPids = new Set()
const unlimitedPids = new Set()
// Unlimited (-1) commands still stop here: an endless TeX loop must not run forever
const UNLIMITED_COMMAND_CEILING_MS = 60 * 60 * 1000
// The container's settings are in our environment. A document can read the
// environment of its compile (e.g. os.getenv in LuaLaTeX), so leave out those
// that hold a secret. This does not replace sandboxed compiles: the command
// still runs as our own user.
const SECRET_VARIABLE = /PASS|SECRET|TOKEN|KEY|CREDENTIAL|CRYPTO|MONGO|REDIS|URL/i

export default CommandRunner = {
  run(
    projectId,
    command,
    directory,
    image,
    timeout,
    environment,
    compileGroup,
    cwd,
    callback
  ) {
    let key, value
    callback = _.once(callback)
    const spawnCwd = cwd ? Path.join(directory, cwd) : directory
    command = Array.from(command).map(arg =>
      arg.toString().replace('$COMPILE_DIR', directory)
    )
    logger.debug(
      { projectId, command, directory, cwd: spawnCwd },
      'running command'
    )
    logger.warn('sandboxing is not enabled with CommandRunner')

    // merge environment settings
    const env = {}
    for (key in process.env) {
      if (SECRET_VARIABLE.test(key)) continue
      value = process.env[key]
      env[key] = value
    }
    for (key in environment) {
      value = environment[key]
      env[key] = value
    }

    // Pandoc conversions need stderr and exit code 1 back (its I/O error),
    // as DockerRunner gives them, to show the user why a conversion failed
    const isConversion = compileGroup === 'conversions'

    // run command as detached process so it has its own process group (which can be killed if needed)
    const proc = spawn(command[0], command.slice(1), {
      cwd: spawnCwd,
      env,
      stdio: ['pipe', 'pipe', isConversion ? 'pipe' : 'ignore'],
      detached: true,
    })

    if (timeout === -1 && proc.pid) unlimitedPids.add(proc.pid)

    let stdout = ''
    let timedOut = false
    // A descendant can keep stdout open after the leader exits. Always kill
    // the whole group: a PGID cannot be reused while any member is alive.
    const limit = timeout === -1 ? UNLIMITED_COMMAND_CEILING_MS : timeout
    const timer =
      Number.isFinite(limit) && limit > 0
        ? setTimeout(() => {
            timedOut = true
            if (proc.pid) {
              try {
                process.kill(-proc.pid, 'SIGKILL')
              } catch (err) {
                if (err.code !== 'ESRCH') {
                  killedPids.delete(proc.pid)
                  return callback(err)
                }
              }
            }
            killedPids.delete(proc.pid)
            proc.stdout.destroy()
            const err = new Error('command timed out')
            err.timedout = true
            callback(err)
          }, limit)
        : null
    timer?.unref()
    proc.stdout.setEncoding('utf8').on('data', data => (stdout += data))
    let stderr = ''
    proc.stderr?.setEncoding('utf8').on('data', data => (stderr += data))

    proc.on('error', function (err) {
      unlimitedPids.delete(proc.pid)
      clearTimeout(timer)
      killedPids.delete(proc.pid)
      logger.err(
        { err, projectId, command, directory },
        'error running command'
      )
      return callback(err)
    })

    proc.on('close', function (code, signal) {
      let err
      logger.debug({ code, signal, projectId }, 'command exited')
      unlimitedPids.delete(proc.pid)
      clearTimeout(timer)
      const wasKilled = killedPids.delete(proc.pid)
      if (timedOut) {
        err = new Error('command timed out')
        err.timedout = true
        return callback(err)
      } else if (signal === 'SIGTERM' || wasKilled) {
        err = new Error('terminated')
        err.terminated = true
        return callback(err)
      } else if (isConversion) {
        return callback(null, { stdout, stderr, exitCode: code })
      } else if (code === 1) {
        // exit status from chktex
        err = new Error('exited')
        err.code = code
        return callback(err)
      } else {
        return callback(null, { stdout, exitCode: code })
      }
    })

    return proc.pid
  }, // return process id to allow job to be killed if necessary

  kill(pid, callback) {
    if (callback == null) {
      callback = function () {}
    }
    try {
      killedPids.add(pid)
      // An unlimited compile has no deadline to stop a SIGTERM-ignoring child.
      process.kill(-pid, unlimitedPids.has(pid) ? 'SIGKILL' : 'SIGTERM')
    } catch (err) {
      killedPids.delete(pid)
      return callback(err)
    }
    return callback()
  },

  canRunSyncTeXInOutputDir() {
    return true
  },
}

CommandRunner.promises = {
  run: promisify(CommandRunner.run),
  kill: promisify(CommandRunner.kill),
}
