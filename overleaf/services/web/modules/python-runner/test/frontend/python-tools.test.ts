import { expect } from 'chai'
import sinon from 'sinon'
import { Text, EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { python } from '@codemirror/lang-python'
import { ensureSyntaxTree } from '@codemirror/language'
import { WorkerClient } from '../../frontend/js/python-tools/worker-client'
import { toDiagnostics } from '../../frontend/js/python-tools/ruff-results'
import { lineChanges } from '../../frontend/js/python-tools/line-changes'
import { completionSource } from '../../frontend/js/python-tools/jedi'

class FakeWorker extends EventTarget {
  static last: FakeWorker
  messages: any[] = []
  terminate = sinon.spy()

  constructor() {
    super()
    FakeWorker.last = this
  }

  postMessage(message: any) {
    this.messages.push(message)
  }

  answer(answer: any) {
    const { id } = this.messages.at(-1)
    this.dispatchEvent(new MessageEvent('message', { data: { id, answer } }))
  }
}

describe('Python code tools', function () {
  describe('WorkerClient', function () {
    it('keeps only the newest waiting question of each kind', async function () {
      const worker = new FakeWorker()
      const client = new WorkerClient<{ check: string }>(() => worker as any)
      const first = client.ask('check', { code: '1' })
      const second = client.ask('check', { code: '2' })
      const third = client.ask('check', { code: '3' })
      expect(await second).to.equal(null)
      worker.answer('one')
      expect(await first).to.equal('one')
      worker.answer('three')
      expect(await third).to.equal('three')
      expect(worker.messages.map(message => message.code)).to.deep.equal([
        '1',
        '3',
      ])
    })

    it('rejects every question when the worker cannot load', async function () {
      const client = new WorkerClient<{ check: string }>(
        () => new FakeWorker() as any
      )
      const project = { files: [], code: '' }
      client.send(project)
      const worker = FakeWorker.last
      const results = Promise.allSettled([
        client.ask('check', {}),
        client.ask('check', {}),
      ])
      worker.dispatchEvent(new Event('error'))
      expect((await results).map(result => result.status)).to.deep.equal([
        'rejected',
        'rejected',
      ])
      expect(worker.terminate).to.have.been.calledOnce
      const retry = client.ask('check', {})
      expect(FakeWorker.last).not.to.equal(worker)
      expect(FakeWorker.last.messages[0]).to.equal(project)
      worker.answer('stale')
      FakeWorker.last.answer('fresh')
      expect(await retry).to.equal('fresh')
    })

    it('retries after a failed runtime import or stalled startup', async function () {
      const clock = sinon.useFakeTimers()
      try {
        const client = new WorkerClient<{ check: string }>(
          () => new FakeWorker() as any
        )
        const request = client.ask('check', {})
        FakeWorker.last.dispatchEvent(
          new MessageEvent('message', { data: { failed: 'load failed' } })
        )
        await expect(request).to.be.rejectedWith('load failed')
        const retry = client.ask('check', {})
        clock.tick(30_001)
        await expect(retry).to.be.rejectedWith('worker load timeout')
        const final = client.ask('check', {})
        FakeWorker.last.answer('ready')
        expect(await final).to.equal('ready')
      } finally {
        clock.restore()
      }
    })
  })

  describe('Ruff', function () {
    it('places diagnostics and marks only breaking ones as errors', function () {
      const doc = Text.of(['import os', 'x = y'])
      const item = (code: string, row: number, start: number, end: number) =>
        ({
          code,
          message: code,
          start_location: { row, column: start },
          end_location: { row, column: end },
        }) as any
      const result = toDiagnostics(doc, [
        item('F401', 1, 8, 10),
        item('F821', 2, 5, 6),
        item('invalid-syntax', 9, 1, 2),
      ])
      expect(
        result.map(({ from, to, severity }) => [from, to, severity])
      ).to.deep.equal([
        [7, 9, 'warning'],
        [14, 15, 'error'],
        [15, 15, 'error'],
      ])
    })

    it('keeps the cursor and a comment range on reindented lines', function () {
      const before = 'def f(a):\n  x = 1  # note here\n  y = 2\n'
      const after = 'def f(a):\n    x = 1  # note here\n    y = 2\n'
      const start = before.indexOf('note')
      const state = EditorState.create({
        doc: before,
        selection: { anchor: start + 2 },
      })
      const tr = state.update({ changes: lineChanges(before, after) })
      expect(tr.state.selection.main.head).to.equal(after.indexOf('note') + 2)
      expect(
        tr.state.doc.sliceString(
          tr.changes.mapPos(start),
          tr.changes.mapPos(start + 4)
        )
      ).to.equal('note')
    })

    it('formats many changed lines, including new blank lines', function () {
      const before = 'x=1\ny=2\n'.repeat(5000)
      const after = 'x = 1\ny = 2\n\n'.repeat(5000)
      const state = EditorState.create({ doc: before })
      const changes = lineChanges(before, after)
      expect(state.update({ changes }).state.doc.toString()).to.equal(after)
    })

    it('changes only the lines that differ', function () {
      const before = 'a=1\nb = 2\nc=3'
      const after = 'a = 1\nb = 2\nc = 3\n'
      const changes = lineChanges(before, after)
      expect(changes).to.deep.equal([
        { from: 1, to: 2, insert: ' = ' },
        { from: 11, to: 12, insert: ' = ' },
        { from: 13, to: 13, insert: '\n' },
      ])
      const state = EditorState.create({ doc: before })
      expect(state.update({ changes }).state.doc.toString()).to.equal(after)
      expect(lineChanges(after, after)).to.deep.equal([])
    })
  })

  describe('completion', function () {
    const originalWorker = window.Worker
    before(function () {
      globalThis.Worker = window.Worker = FakeWorker as any
    })
    after(function () {
      globalThis.Worker = window.Worker = originalWorker
    })

    const source = completionSource({
      getPath: () => 'main.py',
      openDefinition: () => {},
      t: ((key: string) => key) as any,
    })
    const complete = (doc: string) => {
      const state = EditorState.create({ doc, extensions: [python()] })
      ensureSyntaxTree(state, doc.length, 5000)
      return source(new CompletionContext(state, doc.length, false))
    }

    it('offers members on a continuation line in a from import', async function () {
      const result = complete('from os import (\n    pa')
      FakeWorker.last.answer(['path'])
      expect((await result)!.options.map(option => option.label)).to.deep.equal(
        ['path']
      )
    })

    it('offers members', async function () {
      const result = complete('import numpy as np\nnp.ar')
      const worker = FakeWorker.last
      expect(worker.messages.at(-1)).to.include({
        kind: 'complete',
        path: 'main.py',
        line: 2,
        column: 5,
      })
      worker.answer(['array', '_private'])
      expect((await result)!.from).to.equal(22)
      expect((await result)!.options).to.deep.equal([
        { label: 'array', boost: 0 },
        { label: '_private', boost: -1 },
      ])
    })

    it('offers only keyword arguments inside a call', async function () {
      const result = complete('plot(x, la')
      FakeWorker.last.answer(['label=', 'lambda'])
      expect((await result)!.options.map(({ label }) => label)).to.deep.equal([
        'label=',
      ])
    })

    for (const doc of ['x', '1.', '# np.', '"np.', 'x = ']) {
      it(`leaves ${JSON.stringify(doc)} to the language`, async function () {
        expect(await complete(doc)).to.equal(null)
      })
    }
  })
})
