import { expect } from 'chai'
import {
  buildLogEntryAnnotations,
  handleLogFiles,
} from '../../../../../frontend/js/features/pdf-preview/util/output-files'

describe('handleLogFiles with Typst', function () {
  const signal = new AbortController().signal
  const data = { status: 'failure' } as any
  const outputFiles = new Map([
    ['output.log', { path: 'output.log', url: '/build/output.log' } as any],
  ])

  // node-fetch, used in these tests, has no web streams
  let originalFetch: typeof fetch
  beforeEach(function () {
    originalFetch = globalThis.fetch
  })
  afterEach(function () {
    globalThis.fetch = originalFetch
  })

  const serveLog = (text: string) => {
    globalThis.fetch = async () =>
      ({
        ok: true,
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(text))
            controller.close()
          },
        }),
      }) as any
  }

  it('reads the errors and finds their files', async function () {
    serveLog('error: unknown variable: a\n  ┌─ my dir/hint.typ:3:1\n  │\n')
    const { logEntries } = await handleLogFiles(outputFiles, data, signal)
    expect(logEntries.all).to.have.length(1)
    expect(logEntries.errors[0]).to.include({
      file: 'my dir/hint.typ',
      line: 3,
      column: 1,
      message: 'unknown variable: a',
    })

    const tree = {
      _id: 'root',
      name: 'rootFolder',
      docs: [{ _id: 'main', name: 'main.typ' }],
      fileRefs: [],
      folders: [
        {
          _id: 'folder',
          name: 'my dir',
          docs: [{ _id: 'hint', name: 'hint.typ' }],
          fileRefs: [],
          folders: [],
        },
      ],
    } as any
    const annotations = buildLogEntryAnnotations(logEntries.all, tree, 'main')
    expect(annotations.hint).to.have.length(1)
    expect(annotations.hint[0].row).to.equal(2)
  })

  it('has no entries for an empty log', async function () {
    serveLog('')
    const { log, logEntries } = await handleLogFiles(outputFiles, data, signal)
    expect(log).to.equal('')
    expect(logEntries.all).to.deep.equal([])
  })

  it('has no entries without a log', async function () {
    const { log, logEntries } = await handleLogFiles(new Map(), data, signal)
    expect(log).to.equal(null)
    expect(logEntries.all).to.deep.equal([])
  })
})
