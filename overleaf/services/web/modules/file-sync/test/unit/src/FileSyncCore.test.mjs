import { describe, it, expect, vi } from 'vitest'
import {
  ACTIONS,
  LOCK_LOST,
  canRemoveFolder,
  checkPath,
  conflictPathFor,
  createProjectQueue,
  decideEntry,
  hasDeletionProof,
  runAccounts,
  runDelta,
  runListing,
  withProjectLock,
} from '../../../app/src/FileSyncCore.mjs'

const LABEL = 'Test Provider'

function coded(code) {
  const err = new Error(code)
  err.code = code
  return err
}

async function errorOf(promise) {
  try {
    await promise
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

const versionOf = e => (e.kind === 'folder' ? 'folder' : `v:${e.text}`)

/**
 * In-memory world: one Overleaf project and one remote folder. The remote side
 * records a feed entry for every change it makes (as a provider change feed
 * does, including the echo of our own writes) so the delta source can be tested.
 */
function createWorld({ complete = true, containerOk = true } = {}) {
  let seq = 0
  const world = {
    local: new Map(),
    remote: new Map(),
    feed: [],
    calls: [],
    lost: new Set(),
    complete,
    containerOk,
    hooks: {},
    addLocal(path, text = '', kind = 'file') {
      const id = `L${++seq}`
      world.local.set(id, { id, path, kind, text })
      return id
    },
    addRemote(path, text = '', kind = 'file') {
      const id = `R${++seq}`
      world.remote.set(id, { id, path, kind, text, trashed: false })
      return id
    },
    change(id) {
      const e = world.remote.get(id)
      world.feed.push({ id, path: e.path, kind: e.kind, version: versionOf(e), removed: false })
    },
    touchRemote(id, text) {
      world.remote.get(id).text = text
      world.change(id)
    },
    trashRemote(id) {
      world.remote.get(id).trashed = true
      world.feed.push({ id, removed: true })
    },
    vanishRemote(id) {
      world.remote.delete(id)
      world.feed.push({ id, removed: true })
    },
    localAt(path) {
      return [...world.local.values()].find(e => e.path === path)
    },
    remoteAt(path) {
      return [...world.remote.values()].find(e => e.path === path && !e.trashed)
    },
  }
  return world
}

function makeAdapter(world, { failListing = false } = {}) {
  const liveRemote = () => [...world.remote.values()].filter(e => !e.trashed)
  const liveById = id => {
    const e = world.remote.get(id)
    return e && !e.trashed ? e : undefined
  }
  return {
    listLocal: async () =>
      [...world.local.values()].map(e => [e.path, { id: e.id, version: versionOf(e), kind: e.kind }]),
    listRemote: async () => {
      if (failListing) throw new Error('listing failed')
      return {
        complete: world.complete,
        entries: liveRemote().map(e => [e.path, { id: e.id, version: versionOf(e), kind: e.kind }]),
      }
    },
    readLocal: async id => Buffer.from(world.local.get(id).text),
    readRemote: async id => Buffer.from(world.remote.get(id).text),
    writeLocal: async (path, content, { localId = null, expectedVersion } = {}) => {
      world.hooks.beforeWriteLocal?.(path)
      const current = localId
        ? world.local.get(localId)
        : [...world.local.values()].find(e => e.path === path)
      if (expectedVersion !== undefined) {
        const now = current ? versionOf(current) : null
        if (now !== expectedVersion) throw coded('local_changed')
      }
      world.calls.push(['writeLocal', path])
      if (current) {
        current.text = content.toString()
        return { id: current.id, version: versionOf(current) }
      }
      const id = world.addLocal(path, content.toString())
      return { id, version: versionOf(world.local.get(id)) }
    },
    writeRemote: async (path, content, { remoteId = null, expectedVersion } = {}) => {
      world.hooks.beforeWriteRemote?.(path)
      const current = remoteId
        ? liveById(remoteId)
        : liveRemote().find(e => e.path === path)
      if (expectedVersion !== undefined) {
        const now = current ? versionOf(current) : null
        if (now !== expectedVersion) throw coded('remote_changed')
      }
      world.calls.push(['writeRemote', path])
      let entry = current
      if (entry) entry.text = content.toString()
      else entry = world.remote.get(world.addRemote(path, content.toString()))
      world.change(entry.id)
      return { id: entry.id, version: versionOf(entry) }
    },
    deleteLocal: async (id, path, { expectedVersion } = {}) => {
      world.hooks.beforeDeleteLocal?.(path)
      const current = world.local.get(id)
      if (current && versionOf(current) !== expectedVersion) throw coded('local_changed')
      if (current?.kind === 'folder' && [...world.local.values()].some(e => e.path.startsWith(`${path}/`))) throw coded('not_empty')
      world.local.delete(id)
      world.calls.push(['deleteLocal', path])
    },
    deleteRemote: async (id, { expectedVersion } = {}) => {
      world.hooks.beforeDeleteRemote?.(id)
      const current = world.remote.get(id)
      if (current && versionOf(current) !== expectedVersion) throw coded('remote_changed')
      if (current?.kind === 'folder' && liveRemote().some(e => e.path.startsWith(`${current.path}/`))) throw coded('not_empty')
      world.remote.delete(id)
      world.calls.push(['deleteRemote', id])
    },
    moveLocal: async (id, path) => {
      const e = world.local.get(id)
      e.path = path
      world.calls.push(['moveLocal', path])
      return { id, version: versionOf(e) }
    },
    moveRemote: async (id, path) => {
      const e = world.remote.get(id)
      e.path = path
      world.calls.push(['moveRemote', path])
      world.change(id)
      return { id, version: versionOf(e) }
    },
    probeRemote: async id => {
      const e = world.remote.get(id)
      if (!e || world.lost.has(id)) return { state: 'gone', reason: 'not_found' }
      if (e.trashed) return { state: 'gone', reason: 'trashed' }
      return { state: 'present' }
    },
    containerAccessible: async () => world.containerOk,
    sameContent: async (local, remote) =>
      world.local.get(local.id).text === world.remote.get(remote.id).text,
    changes: async cursor => {
      if (cursor === 'stale') throw coded('cursor_reset')
      const changes = world.feed.splice(0)
      return { changes, cursor: 'c-next' }
    },
    latestCursor: async () => 'c-latest',
    statLocal: async path => {
      const e = [...world.local.values()].find(x => x.path === path)
      return e ? { id: e.id, version: versionOf(e), kind: e.kind } : null
    },
  }
}

/**
 * One sync pass with the chosen source. The delta source gets every local path
 * and mapped path as a local change, which is what a caller's pending-change
 * queue would give it.
 */
async function sync(world, mode, files, opts = {}) {
  const adapter = makeAdapter(world, opts)
  const common = {
    adapter,
    files,
    label: LABEL,
    save: opts.save ?? null,
    assertHeld: opts.assertHeld,
  }
  if (mode === 'listing') {
    return runListing({ ...common, folders: opts.folders ?? {} })
  }
  const localChanged = [...new Set([...world.local.values()].map(e => e.path).concat(Object.keys(files)))]
  return runDelta({
    ...common,
    cursor: opts.cursor ?? 'c0',
    localChanged: [...new Set([...localChanged, ...Object.keys(opts.folders ?? {})])],
    folders: opts.folders ?? {},
    localMoves: opts.localMoves ?? [],
  })
}

/** Brings both sides into step with a listing pass and clears the feed. */
async function establish(world, files = {}) {
  const res = await sync(world, 'listing', files)
  world.feed.length = 0
  return { files: res.files, folders: res.folders }
}

describe('decision table', function () {
  const mapped = { localId: 'L1', localVersion: 'a', remoteId: 'R1', remoteVersion: 'a' }
  const local = v => ({ id: 'L1', version: v })
  const remote = v => ({ id: 'R1', version: v })

  it.each([
    ['no change', mapped, local('a'), remote('a'), {}, ACTIONS.NOOP],
    ['local only changed', mapped, local('b'), remote('a'), {}, ACTIONS.PUSH],
    ['remote only changed', mapped, local('a'), remote('b'), {}, ACTIONS.PULL],
    ['both changed', mapped, local('b'), remote('b'), {}, ACTIONS.CONFLICT],
    ['no base, both present', null, local('a'), remote('a'), {}, ACTIONS.CONFLICT],
    ['no base, only local', null, local('a'), null, {}, ACTIONS.PUSH],
    ['no base, only remote', null, null, remote('a'), {}, ACTIONS.PULL],
    ['removed on both sides', mapped, null, null, {}, ACTIONS.FORGET],
    ['local removed, remote unchanged', mapped, null, remote('a'), {}, ACTIONS.DELETE_REMOTE],
    ['local removed, remote changed', mapped, null, remote('b'), {}, ACTIONS.PULL],
    ['remote gone with proof, local unchanged', mapped, local('a'), null, { remoteGone: true }, ACTIONS.DELETE_LOCAL],
    ['remote gone with proof, local edited', mapped, local('b'), null, { remoteGone: true }, ACTIONS.PUSH],
    ['another doc with the same revision', mapped, { id: 'L2', version: 'a', kind: 'doc' }, remote('a'), {}, ACTIONS.PUSH],
    ['another doc, remote changed', mapped, { id: 'L2', version: 'a', kind: 'doc' }, remote('b'), {}, ACTIONS.CONFLICT],
    ['another file with the same hash', mapped, { id: 'L2', version: 'a', kind: 'file' }, remote('a'), {}, ACTIONS.NOOP],
    ['remote gone without proof', mapped, local('a'), null, { remoteGone: false }, ACTIONS.PUSH],
  ])('%s', (_name, m, l, r, extra, expected) => {
    expect(decideEntry({ mapped: m, local: l, remote: r, ...extra })).toBe(expected)
  })
})

describe('deletion proof', function () {
  it('a trashed file is proof on its own', function () {
    expect(hasDeletionProof({ state: 'gone', reason: 'trashed' }, false)).toBe(true)
  })
  it('a 404 is proof only when the container is accessible', function () {
    expect(hasDeletionProof({ state: 'gone', reason: 'not_found' }, true)).toBe(true)
    expect(hasDeletionProof({ state: 'gone', reason: 'not_found' }, false)).toBe(false)
  })
  it('a present, errored or unknown probe is never proof', function () {
    expect(hasDeletionProof({ state: 'present' }, true)).toBe(false)
    expect(hasDeletionProof({ state: 'error' }, true)).toBe(false)
    expect(hasDeletionProof(undefined, true)).toBe(false)
  })
})

describe('folders, names and conflict copies', function () {
  it('a folder is removable only when every child is in step or deleted with proof', function () {
    expect(canRemoveFolder([])).toBe(true)
    expect(canRemoveFolder([ACTIONS.DELETE_REMOTE, ACTIONS.NOOP])).toBe(false)
    expect(canRemoveFolder([ACTIONS.DELETE_REMOTE, ACTIONS.PULL])).toBe(false)
    expect(canRemoveFolder([ACTIONS.PUSH])).toBe(false)
  })
  it('a bad name is a skip reason and a good name is not', function () {
    expect(checkPath('good.tex')).toBeNull()
    expect(checkPath('bad*.tex')).toBe('invalid_name')
    expect(checkPath('ok.tex', p => p === 'ok.tex')).toBe('ignored')
  })
  it('names the conflict copy with the provider label, the UTC time and the extension', function () {
    const at = new Date('2026-12-17T09:05:00Z')
    expect(conflictPathFor('chapters/a.tex', LABEL, at)).toBe(
      'chapters/a (Test Provider Conflict 2026-12-17-0905).tex'
    )
    expect(conflictPathFor('Makefile', LABEL, at)).toBe('Makefile (Test Provider Conflict 2026-12-17-0905)')
  })
})

describe('queue, lock and accounts', function () {
  it('runs jobs for one project in order and keeps other projects independent', async function () {
    const queue = createProjectQueue()
    const order = []
    const first = queue.run('p', async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      order.push('p1')
    })
    const second = queue.run('p', async () => {
      order.push('p2')
    })
    const other = queue.run('q', async () => {
      order.push('q')
    })
    await Promise.all([first, second, other])
    expect(order).toEqual(['q', 'p1', 'p2'])
  })

  it('a failed job does not block the jobs queued after it', async function () {
    const queue = createProjectQueue()
    const failed = await errorOf(queue.run('p', async () => { throw new Error('boom') }))
    expect(failed.message).toBe('boom')
    expect(await queue.run('p', async () => 'ok')).toBe('ok')
  })

  it('a lost lease stops the job before its next write', async function () {
    const store = {
      acquire: vi.fn(async () => 'tok'),
      renew: vi.fn(async () => false),
      release: vi.fn(async () => true),
    }
    const job = vi.fn(async ctx => {
      await new Promise(resolve => setTimeout(resolve, 30))
      ctx.assertHeld()
    })
    const lost = await errorOf(withProjectLock(store, 'p', job, { heartbeatMs: 5 }))
    expect(lost.code).toBe(LOCK_LOST)
    expect(store.release).toHaveBeenCalledWith('p', 'tok')
  })

  it('reports busy and runs nothing when another holder has the lease', async function () {
    const store = { acquire: async () => null, renew: vi.fn(), release: vi.fn() }
    const job = vi.fn()
    expect(await withProjectLock(store, 'p', job)).toEqual({ busy: true })
    expect(job).not.toHaveBeenCalled()
    expect(store.release).not.toHaveBeenCalled()
  })

  it('one account that hangs does not hold up the others, and is aborted at its deadline', async function () {
    const signals = {}
    const results = await runAccounts(
      ['a', 'hang', 'c'],
      (account, signal) => {
        signals[account] = signal
        if (account === 'hang') return new Promise(() => {})
        return Promise.resolve(account.toUpperCase())
      },
      { deadlineMs: 20 }
    )
    const byName = Object.fromEntries(results.map(r => [r.account, r]))
    expect(byName.a).toMatchObject({ ok: true, value: 'A' })
    expect(byName.c).toMatchObject({ ok: true, value: 'C' })
    expect(byName.hang.ok).toBe(false)
    expect(byName.hang.error.code).toBe('deadline_exceeded')
    expect(signals.hang.aborted).toBe(true)
  })
})

describe.each(['listing', 'delta'])('sync core, %s source', function (mode) {
  it('pulls an edit made on the remote side', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    expect(Object.keys(files)).toEqual(['main.tex'])
    world.touchRemote(rid, 'b')
    const res = await sync(world, mode, files)
    expect(world.local.get(lid).text).toBe('b')
    expect(res.conflicts).toEqual([])
  })

  it('pushes an edit made in the project', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.local.get(lid).text = 'b'
    await sync(world, mode, files)
    expect(world.remote.get(rid).text).toBe('b')
  })

  it('keeps both versions when both sides edited: a conflict copy holds the remote text', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'base')
    const rid = world.addRemote('main.tex', 'base')
    const files = (await establish(world)).files
    world.local.get(lid).text = 'overleaf edit'
    world.touchRemote(rid, 'drive edit')
    const res = await sync(world, mode, files)
    expect(res.conflicts).toHaveLength(1)
    expect(world.localAt('main.tex').text).toBe('overleaf edit')
    expect(world.remote.get(rid).text).toBe('overleaf edit')
    const copy = world.localAt(res.conflicts[0].conflictPath)
    expect(copy.text).toBe('drive edit')
    expect(res.conflicts[0].conflictPath).toMatch(/^main \(Test Provider Conflict \d{4}-\d{2}-\d{2}-\d{4}\)\.tex$/)
  })

  it('deletes the project copy when the remote file is trashed (proof)', async function () {
    const world = createWorld()
    world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.trashRemote(rid)
    await sync(world, mode, files)
    expect(world.localAt('main.tex')).toBeUndefined()
  })

  it('deletes the project copy on a 404 when the container is accessible (proof)', async function () {
    const world = createWorld()
    world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.vanishRemote(rid)
    await sync(world, mode, files)
    expect(world.localAt('main.tex')).toBeUndefined()
  })

  it('keeps the project copy and mapping on a 404 without container access', async function () {
    const world = createWorld({ containerOk: false })
    world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.vanishRemote(rid)
    await sync(world, mode, files)
    expect(world.localAt('main.tex').text).toBe('a')
    expect(world.calls.some(([op]) => op === 'deleteLocal')).toBe(false)
    expect(world.remoteAt('main.tex')).toBeUndefined()
    expect(files['main.tex'].remoteId).toBe(rid)
    expect(world.calls.some(([op]) => op === 'writeRemote')).toBe(false)
  })

  it('keeps an edited project copy when the remote file is gone, and recreates it', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.vanishRemote(rid)
    world.local.get(lid).text = 'edited'
    await sync(world, mode, files)
    expect(world.localAt('main.tex').text).toBe('edited')
    expect(world.remoteAt('main.tex').text).toBe('edited')
  })

  it('deletes the remote copy when the project copy was deleted and the remote is unchanged', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.local.delete(lid)
    await sync(world, mode, files)
    expect(world.remote.has(rid)).toBe(false)
  })

  it('imports a remote edit instead of deleting when the project copy was deleted', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.local.delete(lid)
    world.touchRemote(rid, 'remote edit')
    await sync(world, mode, files)
    expect(world.localAt('main.tex').text).toBe('remote edit')
    expect(world.remote.has(rid)).toBe(true)
  })

  it('skips a bad name and still syncs the rest', async function () {
    const world = createWorld()
    const lid = world.addLocal('good.tex', 'g1')
    const rid = world.addRemote('good.tex', 'g1')
    const files = (await establish(world)).files
    world.touchRemote(rid, 'g2')
    const badId = world.addRemote('bad*.tex', 'x')
    world.change(badId)
    const res = await sync(world, mode, files)
    expect(res.skipped).toContainEqual({ path: 'bad*.tex', reason: 'invalid_name' })
    expect(world.localAt('good.tex').text).toBe('g2')
    expect(world.localAt('bad*.tex')).toBeUndefined()
  })

  it('a crash after the remote write but before the state save is recovered by the next run', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    world.addRemote('main.tex', 'a')
    let persisted = structuredClone((await establish(world)).files)
    world.local.get(lid).text = 'b'
    let crashed = false
    const save = (path, entry) => {
      if (!crashed) {
        crashed = true
        throw new Error('crash before state save')
      }
      persisted = { ...persisted, [path]: entry ?? undefined }
    }
    const first = await sync(world, mode, structuredClone(persisted), { save })
    expect(first.errors).toHaveLength(1)
    expect(world.remoteAt('main.tex').text).toBe('b')

    const retry = await sync(world, mode, structuredClone(persisted))
    expect(retry.conflicts).toEqual([])
    expect(world.localAt('main.tex').text).toBe('b')
    expect(world.remoteAt('main.tex').text).toBe('b')
    expect([...world.local.values()]).toHaveLength(1)
  })

  it('an edit made in the project during a push is not lost; the next run pushes it', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.local.get(lid).text = 'A'
    world.hooks.beforeWriteRemote = () => {
      world.local.get(lid).text = 'B'
      delete world.hooks.beforeWriteRemote
    }
    await sync(world, mode, files)
    expect(world.localAt('main.tex').text).toBe('B')
    await sync(world, mode, files)
    expect(world.remote.get(rid).text).toBe('B')
  })

  it('an edit made in the project during a pull is kept, and nothing is overwritten', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.touchRemote(rid, 'R')
    world.hooks.beforeWriteLocal = () => {
      world.local.get(lid).text = 'B'
      delete world.hooks.beforeWriteLocal
    }
    const first = await sync(world, mode, files)
    expect(first.skipped).toContainEqual({ path: 'main.tex', reason: 'changed_during_sync' })
    expect(world.localAt('main.tex').text).toBe('B')
    expect(world.remote.get(rid).text).toBe('R')
    if (mode === 'delta') {
      // The cursor was held, so the feed delivers the change again.
      expect(first.cursor).toBe('c0')
      world.feed.push({ id: rid, path: 'main.tex', version: 'v:R', removed: false })
    }
    const second = await sync(world, mode, files)
    expect(second.conflicts).toHaveLength(1)
    expect(world.localAt('main.tex').text).toBe('B')
    expect(world.localAt(second.conflicts[0].conflictPath).text).toBe('R')
  })

  it('a remote rename is applied to the project as a move, with no delete and no re-upload', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.remote.get(rid).path = 'renamed.tex'
    world.change(rid)
    await sync(world, mode, files)
    expect(world.localAt('renamed.tex').id).toBe(lid)
    expect(world.localAt('main.tex')).toBeUndefined()
    expect(world.calls.map(([op]) => op)).not.toContain('deleteLocal')
    expect(world.calls.map(([op]) => op)).not.toContain('writeLocal')
  })

  it('a project rename is sent to the remote as a move, with no delete and no re-upload', async function () {
    const world = createWorld()
    const lid = world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.local.get(lid).path = 'renamed.tex'
    const localMoves = mode === 'delta' ? [{ id: lid, from: 'main.tex', to: 'renamed.tex' }] : []
    await sync(world, mode, files, { localMoves })
    expect(world.remote.get(rid).path).toBe('renamed.tex')
    expect(world.calls.map(([op]) => op)).toContain('moveRemote')
    expect(world.calls.map(([op]) => op)).not.toContain('deleteRemote')
    expect(world.calls.map(([op]) => op)).not.toContain('writeRemote')
  })

  it('a folder that is still in step on both sides is never removed', async function () {
    const world = createWorld()
    world.addLocal('chapters', '', 'folder')
    world.addRemote('chapters', '', 'folder')
    const first = await establish(world)
    const res = await sync(world, mode, first.files, { folders: first.folders })
    expect(res.skipped).toEqual([])
  })

  it('a removed folder is removed on the other side when nothing under it is unsynced', async function () {
    const world = createWorld()
    const folderL = world.addLocal('chapters', '', 'folder')
    const folderR = world.addRemote('chapters', '', 'folder')
    const childL = world.addLocal('chapters/a.tex', 'a')
    const childR = world.addRemote('chapters/a.tex', 'a')
    const first = await establish(world)
    world.local.delete(childL)
    world.local.delete(folderL)
    await sync(world, mode, first.files, { folders: first.folders })
    expect(world.remote.has(childR)).toBe(false)
    expect(world.remote.has(folderR)).toBe(false)
  })

  it('a folder with a child changed on the other side is kept', async function () {
    const world = createWorld()
    const folderL = world.addLocal('chapters', '', 'folder')
    const folderR = world.addRemote('chapters', '', 'folder')
    const childL = world.addLocal('chapters/a.tex', 'a')
    const childR = world.addRemote('chapters/a.tex', 'a')
    const first = await establish(world)
    world.local.delete(childL)
    world.local.delete(folderL)
    world.touchRemote(childR, 'remote edit')
    const res = await sync(world, mode, first.files, { folders: first.folders })
    expect(world.remote.has(folderR)).toBe(true)
    expect(res.skipped).toContainEqual({ path: 'chapters', reason: 'folder_has_unsynced_content' })
    expect(world.localAt('chapters/a.tex').text).toBe('remote edit')
  })

  it('a trashed remote folder is removed locally with its children, on proof', async function () {
    const world = createWorld()
    const folderL = world.addLocal('chapters', '', 'folder')
    const folderR = world.addRemote('chapters', '', 'folder')
    const childL = world.addLocal('chapters/a.tex', 'a')
    const childR = world.addRemote('chapters/a.tex', 'a')
    const first = await establish(world)
    world.trashRemote(childR)
    world.trashRemote(folderR)
    await sync(world, mode, first.files, { folders: first.folders })
    expect(world.local.has(childL)).toBe(false)
    expect(world.local.has(folderL)).toBe(false)
  })

  it('a trashed remote folder with a child edited in the project is kept', async function () {
    const world = createWorld()
    const folderL = world.addLocal('chapters', '', 'folder')
    const folderR = world.addRemote('chapters', '', 'folder')
    const childL = world.addLocal('chapters/a.tex', 'a')
    const childR = world.addRemote('chapters/a.tex', 'a')
    const first = await establish(world)
    world.trashRemote(childR)
    world.trashRemote(folderR)
    world.local.get(childL).text = 'edited here'
    await sync(world, mode, first.files, { folders: first.folders })
    expect(world.local.has(folderL)).toBe(true)
    expect(world.localAt('chapters/a.tex').text).toBe('edited here')
  })

  it('a lost lease stops the run before its next write', async function () {
    const world = createWorld()
    world.addLocal('one.tex', 'a')
    world.addRemote('one.tex', 'a')
    world.addLocal('two.tex', 'a')
    world.addRemote('two.tex', 'a')
    const files = (await establish(world)).files
    for (const e of world.remote.values()) world.touchRemote(e.id, `${e.path}-new`)
    const assertHeld = () => {
      if (world.calls.some(([op]) => op === 'writeLocal')) throw coded(LOCK_LOST)
    }
    const lost = await errorOf(sync(world, mode, files, { assertHeld }))
    expect(lost.code).toBe(LOCK_LOST)
    expect(world.calls.filter(([op]) => op === 'writeLocal')).toHaveLength(1)
  })
})

describe('listing source only', function () {
  it('does not delete anything when the listing is incomplete', async function () {
    const world = createWorld({ complete: true })
    world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.complete = false
    world.remote.delete(rid)
    const res = await sync(world, 'listing', files)
    expect(res.skipped).toContainEqual({ path: 'main.tex', reason: 'listing_incomplete' })
    expect(world.localAt('main.tex').text).toBe('a')
    expect(world.calls).toEqual([])
  })

  it('does not delete anything when the listing fails', async function () {
    const world = createWorld()
    world.addLocal('main.tex', 'a')
    world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.remote.clear()
    const failed = await errorOf(sync(world, 'listing', files, { failListing: true }))
    expect(failed.message).toBe('listing failed')
    expect(world.localAt('main.tex').text).toBe('a')
    expect(world.calls).toEqual([])
  })
})

describe('delta source only', function () {
  it('on a cursor reset, falls back to a full listing and returns the new cursor', async function () {
    const world = createWorld()
    world.addLocal('main.tex', 'a')
    const rid = world.addRemote('main.tex', 'a')
    const files = (await establish(world)).files
    world.remote.get(rid).text = 'changed while the cursor was stale'
    const res = await sync(world, 'delta', files, { cursor: 'stale' })
    expect(res.reset).toBe(true)
    expect(res.cursor).toBe('c-latest')
    expect(world.localAt('main.tex').text).toBe('changed while the cursor was stale')
  })
})


describe('sync safety regressions', function () {
  it('blocks remote deletion during an incomplete listing', async function () {
    const world = createWorld()
    const lid = world.addLocal('a.tex', 'a')
    const rid = world.addRemote('a.tex', 'a')
    const files = (await establish(world)).files
    world.local.delete(lid)
    world.complete = false
    const result = await sync(world, 'listing', files)
    expect(world.remote.has(rid)).toBe(true)
    expect(result.skipped).toContainEqual({ path: 'a.tex', reason: 'listing_incomplete' })
  })

  it.each(['listing', 'delta'])('protects a concurrent local edit during deletion (%s)', async function (mode) {
    const world = createWorld()
    const lid = world.addLocal('a.tex', 'a')
    const rid = world.addRemote('a.tex', 'a')
    const files = (await establish(world)).files
    world.trashRemote(rid)
    world.hooks.beforeDeleteLocal = () => { world.local.get(lid).text = 'new' }
    const result = await sync(world, mode, files)
    expect(world.local.get(lid).text).toBe('new')
    expect(result.skipped).toContainEqual({ path: 'a.tex', reason: 'changed_during_sync' })
  })

  it('protects a concurrent remote edit during deletion', async function () {
    const world = createWorld()
    const lid = world.addLocal('a.tex', 'a')
    const rid = world.addRemote('a.tex', 'a')
    const files = (await establish(world)).files
    world.local.delete(lid)
    world.hooks.beforeDeleteRemote = () => { world.remote.get(rid).text = 'new' }
    const result = await sync(world, 'listing', files)
    expect(world.remote.get(rid).text).toBe('new')
    expect(result.skipped).toContainEqual({ path: 'a.tex', reason: 'changed_during_sync' })
  })

  it('does not overwrite a conflict copy when its generated name is occupied', async function () {
    const world = createWorld()
    const lid = world.addLocal('a.tex', 'base')
    const rid = world.addRemote('a.tex', 'base')
    const files = (await establish(world)).files
    world.local.get(lid).text = 'local'
    world.touchRemote(rid, 'remote')
    const occupied = conflictPathFor('a.tex', LABEL)
    world.addLocal(occupied, 'keep')
    const result = await sync(world, 'listing', files)
    expect(world.localAt(occupied).text).toBe('keep')
    expect(result.conflicts[0].conflictPath).not.toBe(occupied)
    expect(world.localAt(result.conflicts[0].conflictPath).text).toBe('remote')
  })

  it.each(['listing', 'delta'])('preserves local edits across a remote move (%s)', async function (mode) {
    const world = createWorld()
    const lid = world.addLocal('a.tex', 'base')
    const rid = world.addRemote('a.tex', 'base')
    const files = (await establish(world)).files
    world.local.get(lid).text = 'edited'
    world.remote.get(rid).path = 'b.tex'
    world.change(rid)
    await sync(world, mode, files)
    expect(world.remote.get(rid).text).toBe('edited')
  })

  it('deletes nested folders deepest first after their children', async function () {
    const world = createWorld()
    const parentL = world.addLocal('dir', '', 'folder')
    const parentR = world.addRemote('dir', '', 'folder')
    const childL = world.addLocal('dir/sub', '', 'folder')
    const childR = world.addRemote('dir/sub', '', 'folder')
    const first = await establish(world)
    world.local.delete(parentL)
    world.local.delete(childL)
    await sync(world, 'listing', first.files, { folders: first.folders })
    expect(world.calls.filter(([op]) => op === 'deleteRemote')).toEqual([
      ['deleteRemote', childR], ['deleteRemote', parentR],
    ])
  })

  it('forgets a folder that the provider cannot delete safely', async function () {
    const world = createWorld()
    const folderL = world.addLocal('dir', '', 'folder')
    const folderR = world.addRemote('dir', '', 'folder')
    const first = await establish(world)
    world.local.delete(folderL)
    const adapter = { ...makeAdapter(world), keepsRemoteFolders: true }
    const result = await runListing({ adapter, files: first.files, folders: first.folders, label: LABEL })
    expect(result).toMatchObject({ errors: [], skipped: [], folders: {} })
    expect(world.remote.has(folderR)).toBe(true)
  })

  it('syncs a file renamed over a deleted one in the project', async function () {
    const world = createWorld()
    const oldA = world.addLocal('a.tex', 'old')
    const draft = world.addLocal('draft.tex', 'draft')
    const { files } = await establish(world)
    world.local.delete(oldA)
    world.local.get(draft).path = 'a.tex'
    const result = await sync(world, 'listing', files)
    expect(result).toMatchObject({ errors: [], skipped: [], conflicts: [] })
    expect(world.remoteAt('a.tex').text).toBe('draft')
    expect(world.remoteAt('draft.tex')).toBeUndefined()
    expect(Object.keys(files)).toEqual(['a.tex'])
  })

  it.each([false, true])('syncs a file renamed over a deleted one remotely (edited here: %s)', async function (edited) {
    const world = createWorld()
    world.addLocal('a.tex', 'old')
    const draft = world.addLocal('draft.tex', 'draft')
    const { files } = await establish(world)
    const renamed = world.remoteAt('draft.tex')
    world.remote.delete(world.remoteAt('a.tex').id)
    renamed.path = 'a.tex'
    if (edited) world.local.get(draft).text = 'edited'
    const result = await sync(world, 'listing', files)
    expect(result).toMatchObject({ errors: [], skipped: [], conflicts: [] })
    expect(world.localAt('a.tex').text).toBe('draft')
    expect(world.localAt('draft.tex')?.text).toBe(edited ? 'edited' : undefined)
    expect(world.remoteAt('draft.tex')?.text).toBe(edited ? 'edited' : undefined)
  })

  it('skips paths the remote side cannot tell apart, and files that are too large', async function () {
    const world = createWorld()
    world.addLocal('Main.tex', '1')
    world.addLocal('main.tex', '2')
    world.addLocal('big.tex', '3')
    const adapter = {
      ...makeAdapter(world),
      findCollisions: () => ['Main.tex', 'main.tex'],
      writeRemote: async () => { throw coded('too_large') },
    }
    const result = await runListing({ adapter, label: LABEL })
    expect(result.errors).toEqual([])
    expect(result.skipped).toEqual([
      { path: 'Main.tex', reason: 'name_collision' },
      { path: 'main.tex', reason: 'name_collision' },
      { path: 'big.tex', reason: 'too_large' },
    ])
  })

  it('keeps a parent when a child was skipped', async function () {
    const world = createWorld()
    const folderL = world.addLocal('dir', '', 'folder')
    const folderR = world.addRemote('dir', '', 'folder')
    const first = await establish(world)
    world.local.delete(folderL)
    world.addRemote('dir/bad*.tex', 'keep')
    const result = await sync(world, 'listing', first.files, { folders: first.folders })
    expect(world.remote.has(folderR)).toBe(true)
    expect(result.skipped).toContainEqual({ path: 'dir', reason: 'folder_has_unsynced_content' })
  })

  it('does not mutate after an abort during a read', async function () {
    const world = createWorld()
    world.addLocal('a.tex', 'a')
    const controller = new AbortController()
    const adapter = makeAdapter(world)
    adapter.readLocal = async () => { controller.abort(); return Buffer.from('a') }
    const error = await errorOf(runListing({ adapter, label: LABEL, signal: controller.signal }))
    expect(error.name).toBe('AbortError')
    expect(world.calls).toEqual([])
  })

  it('acquires reset cursor before listing', async function () {
    const world = createWorld()
    const adapter = makeAdapter(world)
    const order = []
    adapter.latestCursor = async () => { order.push('cursor'); return 'next' }
    adapter.listRemote = async () => { order.push('list'); return { complete: true, entries: [] } }
    await runDelta({ adapter, cursor: 'stale', label: LABEL })
    expect(order).toEqual(['cursor', 'list'])
  })

  it('awaits asynchronous state saves', async function () {
    const world = createWorld()
    world.addLocal('a.tex', 'a')
    let saved = false
    await sync(world, 'listing', {}, { save: async () => { await new Promise(resolve => setTimeout(resolve, 5)); saved = true } })
    expect(saved).toBe(true)
  })

  it('limits account concurrency', async function () {
    let active = 0
    let peak = 0
    const result = await runAccounts([1, 2, 3, 4, 5], async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active--
    }, { deadlineMs: 1000, concurrency: 2 })
    expect(peak).toBe(2)
    expect(result.every(r => r.ok)).toBe(true)
  })
})
