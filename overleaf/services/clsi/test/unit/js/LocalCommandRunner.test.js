import { describe, it, expect, vi } from 'vitest'
import LocalCommandRunner from '../../../app/js/LocalCommandRunner.js'

function run(command, timeout, callback) {
  return LocalCommandRunner.run(
    'project',
    command,
    process.cwd(),
    null,
    timeout,
    {},
    null,
    null,
    callback,
  )
}

describe('LocalCommandRunner', () => {
  it('enforces the requested timeout and reports timedout', async () => {
    const result = await new Promise(resolve => {
      run([process.execPath, '-e', 'setInterval(() => {}, 1000)'], 100, err =>
        resolve(err),
      )
    })
    expect(result.timedout).toBe(true)
  })

  it('preserves successful command output and exit code', async () => {
    const result = await new Promise((resolve, reject) => {
      run(
        [process.execPath, '-e', "process.stdout.write('ok')"],
        5000,
        (err, value) => (err ? reject(err) : resolve(value)),
      )
    })
    expect(result).toEqual({ stdout: 'ok', exitCode: 0 })
  })

  it('returns exit code 1 and stderr of conversions, as DockerRunner does', async () => {
    const result = await new Promise((resolve, reject) => {
      LocalCommandRunner.run(
        'conversion',
        [process.execPath, '-e', "process.stderr.write('bad input'); process.exit(1)"],
        process.cwd(),
        null,
        5000,
        {},
        'conversions',
        null,
        (err, value) => (err ? reject(err) : resolve(value)),
      )
    })
    expect(result).toEqual({ stdout: '', stderr: 'bad input', exitCode: 1 })
  })

  it('still reports exit code 1 of other commands as an error', async () => {
    const err = await new Promise(resolve => {
      run([process.execPath, '-e', 'process.exit(1)'], 5000, err => resolve(err))
    })
    expect(err.code).toBe(1)
  })

  it('clears the timeout when spawning fails', async () => {
    const callback = vi.fn()
    await new Promise(resolve => {
      run(['/nonexistent-clsi-command'], 50, err => {
        callback(err)
        resolve()
      })
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback.mock.calls[0][0].code).toBe('ENOENT')
  })

  it('kills the group when an exited leader leaves stdout open', async () => {
    const killSpy = vi.spyOn(process, 'kill')
    try {
      const script = `
        const { spawn } = require('node:child_process')
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'],
          { stdio: ['ignore', 'inherit', 'ignore'] })
        child.unref()
      `
      let pid
      const result = await new Promise(resolve => {
        pid = run([process.execPath, '-e', script], 400, resolve)
      })
      expect(result.timedout).toBe(true)
      expect(killSpy).toHaveBeenCalledWith(-pid, 'SIGKILL')
    } finally {
      killSpy.mockRestore()
    }
  })

  it('escalates explicit termination when the process ignores SIGTERM', async () => {
    const killSpy = vi.spyOn(process, 'kill')
    try {
      let pid
      const result = await new Promise((resolve, reject) => {
        pid = run(
          [
            process.execPath,
            '-e',
            "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)",
          ],
          1000,
          resolve,
        )
        setTimeout(
          () =>
            LocalCommandRunner.kill(pid, err => {
              if (err) reject(err)
            }),
          300,
        )
      })
      expect(result.timedout).toBe(true)
      expect(killSpy).toHaveBeenCalledWith(-pid, 'SIGKILL')
    } finally {
      killSpy.mockRestore()
    }
  })

  it('preserves explicit termination', async () => {
    const result = await new Promise((resolve, reject) => {
      const pid = run(
        [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
        5000,
        resolve,
      )
      LocalCommandRunner.kill(pid, err => {
        if (err) reject(err)
      })
    })
    expect(result.terminated).toBe(true)
  })
})
