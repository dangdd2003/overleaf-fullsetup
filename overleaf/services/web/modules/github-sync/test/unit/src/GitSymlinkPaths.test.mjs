import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { PassThrough } from 'node:stream'

// A finished git process that printed `stdout`
function gitPrinting(stdout) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
  child.stdout.on('end', () => {
    child.emit('exit', 0)
    child.emit('close', 0)
  })
  child.stdout.end(stdout)
  child.stderr.end()
  return child
}

describe('Git symlink index modes', function () {
  let repoDir
  let spawn
  let SyncEngine

  beforeEach(async function () {
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghsync-index-'))
    vi.resetModules()
    spawn = vi.fn()
    vi.doMock('node:child_process', () => ({ spawn }))
    vi.doMock('@overleaf/logger', () => ({ default: { warn: vi.fn() } }))
    ;({ default: SyncEngine } = await import('../../../../git-sync/app/src/SyncEngine.mjs'))
  })

  afterEach(async function () {
    vi.doUnmock('node:child_process')
    vi.doUnmock('@overleaf/logger')
    await fs.rm(repoDir, { recursive: true, force: true })
  })

  it('reads mode 120000 using NUL-delimited paths without interpreting link contents', async function () {
    await fs.mkdir(path.join(repoDir, '.git'))
    const names = ['link.tex', 'nested/café\tchapter\n.tex']
    const oid = 'a'.repeat(40)
    spawn.mockImplementation(() =>
      gitPrinting([
        `100644 ${oid} 0\tmain.tex`,
        ...names.map(name => `120000 ${oid} 0\t${name}`),
        `160000 ${oid} 0\tsubmodule`,
        '',
      ].join('\0'))
    )

    expect(await SyncEngine.promises.getSymlinkPaths(repoDir)).to.deep.equal(new Set(names))
    // On Linux the git command follows the one that limits its memory
    expect(spawn.mock.calls[0][1].slice(-3)).to.deep.equal(['ls-files', '--stage', '-z'])
  })

  it('supports a worktree Git metadata file', async function () {
    await fs.writeFile(path.join(repoDir, '.git'), 'gitdir: /unused/test-metadata')
    spawn.mockImplementation(() => gitPrinting(`120000 ${'b'.repeat(40)} 0\tlink.tex\0`))
    expect(await SyncEngine.promises.getSymlinkPaths(repoDir)).to.deep.equal(new Set(['link.tex']))
  })

  it('returns no Git symlinks for a directory without Git metadata', async function () {
    expect(await SyncEngine.promises.getSymlinkPaths(repoDir)).to.deep.equal(new Set())
    expect(spawn).not.toHaveBeenCalled()
  })
})
