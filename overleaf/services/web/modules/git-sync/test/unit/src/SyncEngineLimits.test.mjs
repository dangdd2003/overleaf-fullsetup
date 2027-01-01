import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

const execFileP = promisify(execFile)
const LOCAL = { gitConfig: ['protocol.file.allow=always'] }
const LOCAL_HTTP = { gitConfig: ['protocol.http.allow=always', 'http.proxy='] }
const IS_LINUX = process.platform === 'linux'
const MODULES = '../../../../../app/src/Features'

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() }
const editor = { deleteEntityWithPath: vi.fn(), upsertDocWithPath: vi.fn() }
const entities = { folders: [] }

describe('git sync limits', function () {
  let SyncEngine
  let SyncFileOps
  let Exclusions
  let workDir
  let upstream
  let counter = 0

  beforeAll(async function () {
    vi.resetModules()
    vi.doMock('@overleaf/logger', () => ({ default: logger }))
    vi.doMock(`${MODULES}/Editor/EditorController.mjs`, () => ({ default: { promises: editor } }))
    vi.doMock(`${MODULES}/Uploads/FileTypeManager.mjs`, () => ({
      default: { detectEncoding: () => 'utf8' },
    }))
    vi.doMock(`${MODULES}/Project/ProjectEntityHandler.mjs`, () => ({
      default: { promises: { getAllEntities: async () => entities } },
    }))
    vi.doMock(`${MODULES}/Docstore/DocstoreManager.mjs`, () => ({ default: { promises: {} } }))
    vi.doMock(`${MODULES}/History/HistoryManager.mjs`, () => ({ default: { promises: {} } }))
    ;({ default: SyncEngine } = await import('../../../app/src/SyncEngine.mjs'))
    ;({ default: SyncFileOps } = await import('../../../app/src/SyncFileOps.mjs'))
    Exclusions = await import('../../../app/src/Exclusions.mjs')
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'git-limits-'))
    upstream = path.join(workDir, 'upstream')
    await git(workDir, 'init', '-b', 'main', upstream)
    await git(upstream, 'config', 'uploadpack.allowFilter', 'true')
    for (let i = 0; i < 6; i++) await fs.writeFile(path.join(upstream, `f${i}.tex`), `${i}\n`)
    await commit('six files')
  })

  beforeEach(function () {
    vi.clearAllMocks()
  })

  afterAll(async function () {
    await fs.rm(workDir, { recursive: true, force: true })
  })

  async function git(cwd, ...args) {
    const identity = ['-c', 'user.name=a', '-c', 'user.email=a@b.c', '-c', 'commit.gpgsign=false']
    return (await execFileP('git', [...identity, ...args], { cwd })).stdout.trim()
  }

  async function commit(message) {
    await git(upstream, 'add', '-A')
    await git(upstream, 'commit', '-m', message)
  }

  const newDir = () => path.join(workDir, `clone-${counter++}`)
  const clone = (dir, opts) =>
    SyncEngine.promises.cloneRepo(dir, `file://${upstream}`, 'main', 'unused', { ...LOCAL, ...opts })

  async function listen(server) {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${server.address().port}/a/b.git`
  }

  // Processes that hold `text` in their environment
  async function processesWith(text) {
    const found = []
    for (const pid of (await fs.readdir('/proc')).filter(name => /^\d+$/.test(name))) {
      const env = await fs.readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')
      if (env.includes(text)) found.push(pid)
    }
    return found
  }

  describe('memory', function () {
    it.runIf(IS_LINUX && existsSync('/usr/bin/prlimit'))(
      'reports a refs list that unpacks past the memory limit as too large',
      async function () {
        const pkt = text => (text.length + 4).toString(16).padStart(4, '0') + text
        const sha = 'a'.repeat(40)
        const refs = pkt(`${sha} refs/heads/${'a'.repeat(65000)}\n`).repeat(3000)
        const body = zlib.gzipSync(
          `${pkt('# service=git-upload-pack\n')}0000${pkt(`${sha} refs/heads/main\0 agent=x\n`)}${refs}0000`,
          { level: 1 }
        )
        const server = http.createServer((req, res) => {
          res.writeHead(200, {
            'content-type': 'application/x-git-upload-pack-advertisement',
            'content-encoding': 'gzip',
          })
          res.end(body)
        })
        const url = await listen(server)
        const err = await SyncEngine.promises
          .runGit(workDir, ['ls-remote', url], { ...LOCAL_HTTP, memoryBytes: 128 * 1024 * 1024 })
          .catch(e => e)
        server.closeAllConnections()
        server.close()
        expect(err.code).to.equal('project_too_large')
        expect(err.status).to.equal(413)
      }
    )

    it('does not take "out of memory" from the server as its own', async function () {
      const err = await SyncEngine.promises
        .runGit(workDir, ['-c', 'alias.x=!echo "remote: fatal: Out of memory" >&2; exit 1', 'x'])
        .catch(e => e)
      expect(err.code).to.equal(undefined)
      expect(err.exitCode).to.equal(1)
    })
  })

  describe('time', function () {
    it.runIf(IS_LINUX)('stops git and its helpers, which hold the token', async function () {
      const sockets = []
      const server = net.createServer(socket => sockets.push(socket.on('error', () => {})))
      const url = await listen(server)
      const token = `token-${process.pid}-${Date.now()}`
      const running = SyncEngine.promises
        .runGit(workDir, ['ls-remote', url], {
          ...LOCAL_HTTP,
          timeoutMs: 1000,
          env: { GH_SYNC_TOKEN: token },
        })
        .catch(e => e)
      await vi.waitFor(async () => expect((await processesWith(token)).length).to.be.above(1))
      const err = await running
      expect(err.message).to.equal('the git operation failed')
      expect(err.code).to.equal('timeout')
      await vi.waitFor(async () => expect(await processesWith(token)).to.deep.equal([]))
      sockets.forEach(socket => socket.destroy())
      server.close()
    })

    it.runIf(IS_LINUX)('stops the helpers when git prints too much', async function () {
      const token = `token-${process.pid}-${Date.now()}`
      const err = await SyncEngine.promises
        .runGit(workDir, ['-c', 'alias.x=!sleep 30 >/dev/null 2>&1 & yes', 'x'], {
          maxOutput: 1000,
          env: { GH_SYNC_TOKEN: token },
        })
        .catch(e => e)
      expect(err.code).to.equal('project_too_large')
      await vi.waitFor(async () => expect(await processesWith(token)).to.deep.equal([]))
    })
  })

  describe('number of files', function () {
    it('uses the same limit as the rest of the sync', async function () {
      const { MAX_SYNC_ENTRIES } = await import('../../../app/src/ProjectContentIO.mjs')
      const { MAX_TREE_FILES } = await import('../../../app/src/SyncEngine.mjs')
      expect(MAX_TREE_FILES).to.equal(MAX_SYNC_ENTRIES)
    })

    it.each([true, false])('clones at the limit, blobless: %s', async function (blobless) {
      const dir = newDir()
      await clone(dir, { maxFiles: 6, blobless })
      expect(await fs.readFile(path.join(dir, 'f5.tex'), 'utf8')).to.equal('5\n')
      expect(await git(dir, 'status', '--porcelain')).to.equal('')
      expect(await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).to.equal('main')
    })

    it('removes a clone over the limit before any file is checked out', async function () {
      const dir = newDir()
      const err = await clone(dir, { maxFiles: 5 }).catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(err.message).to.contain('5 files')
      expect(existsSync(dir)).to.equal(false)
    })

    it('stops counting nested folders that hold no file', async function () {
      const bare = newDir()
      await git(workDir, 'init', '--bare', '-b', 'main', bare)
      const mktree = async input => {
        const list = path.join(workDir, 'tree.txt')
        await fs.writeFile(list, input)
        return (await execFileP('sh', ['-c', 'git mktree < "$0"', list], { cwd: bare })).stdout.trim()
      }
      // 100^5 folders in five small trees
      let tree = await mktree('')
      for (let depth = 0; depth < 5; depth++) {
        tree = await mktree(Array.from({ length: 100 }, (_, i) => `040000 tree ${tree}\td${i}\n`).join(''))
      }
      const err = await SyncEngine.promises.checkTreeSize(bare, tree).catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(existsSync(bare)).to.equal(false)
    })

    it('checks a fetched branch, and removes the clone when it is over', async function () {
      const dir = newDir()
      await clone(dir)
      await fs.writeFile(path.join(upstream, 'f6.tex'), '6\n')
      await commit('seven files')
      await SyncEngine.promises.fetchOrigin(dir, 'unused', LOCAL)
      const { checkTreeSize } = SyncEngine.promises
      await checkTreeSize(dir, 'HEAD', { maxFiles: 6 })
      await checkTreeSize(dir, 'origin/main', { maxFiles: 7 })
      const err = await checkTreeSize(dir, 'origin/main', { maxFiles: 6 }).catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(existsSync(dir)).to.equal(false)
    })

    it('tells whether a clone is larger than a size', async function () {
      const dir = newDir()
      await clone(dir)
      expect(await SyncEngine.promises.isOverCap(dir, 1024)).to.equal(true)
      expect(await SyncEngine.promises.isOverCap(dir, 1024 ** 3)).to.equal(false)
      expect(await SyncEngine.promises.isOverCap(newDir(), 1024)).to.equal(false)
    })

    it('caps the files on disk, not only their size', async function () {
      const dir = newDir()
      await clone(dir)
      const err = await SyncEngine.promises
        .runGit(dir, ['status'], { watch: { dir, maxBytes: 1024 ** 3, maxFiles: 5 } })
        .catch(e => e)
      expect(err.code).to.equal('project_too_large')
      expect(existsSync(dir)).to.equal(false)
    })
  })

  describe('output', function () {
    it('logs about 2 KB and still sees the reason at the end', async function () {
      const script = 'yes "remote: noise" | head -c 300000 >&2; echo "fatal: Authentication failed for x" >&2; exit 1'
      const err = await SyncEngine.promises
        .runGit(workDir, ['-c', `alias.x=!${script}`, 'x'])
        .catch(e => e)
      expect(err.code).to.equal('reconnect_required')
      expect(err.stderr.length).to.be.below(9000)
      const logged = logger.warn.mock.calls.at(-1)[0].stderr
      expect(logged.length).to.be.below(2100)
      expect(logged).to.contain('Authentication failed')
    })
  })

  describe('replaced folders', function () {
    it('removes a folder whose name, or parent, a new file takes', async function () {
      entities.folders = ['', 'a', 'a/b', 'ab', 'c/a'].map((name, i) => ({
        path: `/${name}`,
        folder: { _id: i },
      }))
      const repoDir = newDir()
      await fs.mkdir(repoDir)
      await fs.writeFile(path.join(repoDir, 'a'), 'x')
      const changes = [{ type: 'D', path: 'a/b/old.tex' }, { type: 'A', path: 'a' }]
      await SyncFileOps.promises.applyChangeSet('p', 'u', repoDir, changes, {
        source: 's',
        codePrefix: 'github',
      })
      const deleted = editor.deleteEntityWithPath.mock.calls.map(call => call[1])
      expect(deleted).to.deep.equal(['a/b/old.tex', 'a/b', 'a'])
    })
  })

  describe('CI files', function () {
    it.each([
      '.github/workflows/ci.yml',
      '.gitea/workflows/ci.yml',
      '.forgejo/workflows/sub/ci.yaml',
      '.gitlab-ci.yml',
    ])('never syncs %s', function (name) {
      expect(Exclusions.isExcludedSyncPath(name)).to.equal(true)
      expect(Exclusions.classifySyncEntry(name, { codePrefix: 'gitea' })).to.deep.equal({
        verdict: 'skip',
        code: 'gitea_workflow_files_error',
      })
    })

    it.each(['chapters/.gitlab-ci.yml', '.gitea/template.md', 'workflows/ci.yml'])(
      'syncs %s',
      function (name) {
        expect(Exclusions.isExcludedSyncPath(name)).to.equal(false)
      }
    )

    it('keeps project content away from them on the way to the repository', async function () {
      const { resolveSafeWritePath } = await import('../../../app/src/ProjectContentIO.mjs')
      for (const name of ['.gitlab-ci.yml', './.gitea/workflows/x.yml', '/.forgejo/workflows/x.yml']) {
        expect(await resolveSafeWritePath(workDir, name, new Set())).to.equal(null)
      }
    })
  })
})
