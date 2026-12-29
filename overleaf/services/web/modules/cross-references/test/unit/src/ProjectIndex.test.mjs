import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addDoc,
  addFile,
  mockProject,
  PROJECT_ID,
  project,
  reset,
  spies,
} from './helpers.mjs'

mockProject()
const { cachedProjectIds, clearCache, findDefinitions, getIndex } =
  await import('../../../app/src/ProjectIndex.mjs')

describe('ProjectIndex', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    reset()
    clearCache()
    addDoc('/main.tex', '\\label{a}')
    addDoc('/other.tex', '\\label{b}')
    addDoc('/image.txt', '\\label{no}')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads all documents once, then only the changed ones', async () => {
    let index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'label', 'b'))[0].path).to.equal(
      '/other.tex'
    )
    expect((await findDefinitions(index, 'label', 'no'))[0]).to.equal(undefined)
    expect(spies.getAllDocs).toHaveBeenCalledTimes(1)
    expect(spies.getDoc).not.toHaveBeenCalled()

    Object.assign(project.docs[1], { lines: ['\\label{c}'], version: 2 })
    addDoc('/new.tex', '\\label{d}')
    vi.advanceTimersByTime(2000)
    index = await getIndex(PROJECT_ID)
    expect(spies.getDoc.mock.calls.map(call => call[1])).to.have.members([
      project.docs[1].docId,
      project.docs[3].docId,
    ])
    expect((await findDefinitions(index, 'label', 'c'))[0]).to.not.equal(
      undefined
    )
    expect((await findDefinitions(index, 'label', 'd'))[0]).to.not.equal(
      undefined
    )
    expect((await findDefinitions(index, 'label', 'b'))[0]).to.equal(undefined)
    expect(spies.getAllDocs).toHaveBeenCalledTimes(1)
  })

  it('reads all documents again when a macro starts to pass labels', async () => {
    project.docs[1].lines = ['\\mk{z}']
    let index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'label', 'z'))[0]).to.equal(undefined)
    Object.assign(project.docs[0], {
      lines: ['\\newcommand{\\mk}[1]{\\label{#1}}'],
      version: 2,
    })
    vi.advanceTimersByTime(2000)
    index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'label', 'z'))[0].path).to.equal(
      '/other.tex'
    )
    expect(spies.getAllDocs).toHaveBeenCalledTimes(2)

    project.docs[0].version++
    vi.advanceTimersByTime(2000)
    await getIndex(PROJECT_ID)
    expect(spies.getAllDocs).toHaveBeenCalledTimes(2)
  })

  it('refreshes at most every 2 seconds, and shares a refresh', async () => {
    await Promise.all([getIndex(PROJECT_ID), getIndex(PROJECT_ID)])
    vi.advanceTimersByTime(1999)
    await getIndex(PROJECT_ID)
    expect(spies.flush).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await getIndex(PROJECT_ID)
    expect(spies.flush).toHaveBeenCalledTimes(2)
    await getIndex(PROJECT_ID, { force: true })
    expect(spies.flush).toHaveBeenCalledTimes(3)
  })

  it('reads a bib file once per hash, and skips one that fails', async () => {
    addFile('/refs.bib', '@book{key, title={T}}')
    addFile('/bad.bib', 'broken')
    const index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'citation', 'key'))[0].path).to.equal(
      '/refs.bib'
    )
    vi.advanceTimersByTime(2000)
    await getIndex(PROJECT_ID)
    expect(spies.blob.mock.calls.map(call => call[1]).sort()).to.deep.equal([
      'hash-/bad.bib',
      'hash-/bad.bib',
      'hash-/refs.bib',
    ])
  })

  it('leaves out a bib file over 5 MB', async () => {
    addFile('/big.bib', '@book{big,}' + ' '.repeat(5 * 1024 * 1024))
    const index = await getIndex(PROJECT_ID)
    expect((await findDefinitions(index, 'citation', 'big'))[0]).to.equal(
      undefined
    )
  })

  it('drops the least recently used project beyond 32 MB', async () => {
    reset()
    const labels = Array.from(
      { length: 30_000 },
      (_, i) => `\\label{${'x'.repeat(150)}${i}}`
    )
    addDoc('/main.tex', labels.join('\n'))
    await getIndex('one')
    await getIndex('two')
    await getIndex('one')
    await getIndex('three')
    expect(cachedProjectIds()).to.deep.equal(['one', 'three'])
  })

  it('drops a project that was not used for 10 minutes', async () => {
    await getIndex(PROJECT_ID)
    vi.advanceTimersByTime(9 * 60 * 1000)
    expect(cachedProjectIds()).to.have.length(1)
    vi.advanceTimersByTime(60 * 1000)
    expect(cachedProjectIds()).to.have.length(0)
  })
})
