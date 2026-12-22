import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import pLimit from 'p-limit'
import { postJSON } from '@/infrastructure/fetch-json'
import sinon from 'sinon'
import { PyodideWorkerClient } from '../../frontend/js/components/editor/python/pyodide-worker-client'
import { PythonRunner } from '../../frontend/js/components/editor/python/python-runner'

class FakeWorker extends EventTarget {
  postMessage = sinon.spy()
  terminate = sinon.spy()

  send(data: object) {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }

  get requests() {
    return this.postMessage.args.map(
      ([message]) => `${message.type} ${message.script}`
    )
  }
}

const file = (path: string) => ({ path, data: new Uint8Array([1]) })
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

describe('PythonRunner', function () {
  let workers: FakeWorker[]
  let client: PyodideWorkerClient
  let a: PythonRunner
  let b: PythonRunner
  let canSave: boolean
  let uploadFiles: sinon.SinonStub
  let toasts: string[][]
  const t: any = (key: string, vars: any = {}) =>
    [key, vars.files, vars.seconds, vars.fileName].filter(Boolean).join(' ')
  const onToast = (event: any) => toasts.push(event.detail.paths)

  const status = (runner: PythonRunner) => runner.getState().status
  const texts = (runner: PythonRunner) =>
    runner.getState().output.map(line => line.text)
  const worker = () => workers.at(-1)!

  const setAccess = (allowed: boolean) => {
    fetchMock.removeRoutes().clearHistory()
    fetchMock.get('/python-runner/access', { allowed })
  }

  async function start(runner: PythonRunner) {
    runner.run()
    await settle()
    worker().send({ type: 'started' })
  }

  async function finish(result = {}) {
    worker().send({ type: 'run-code-result', outputFiles: [], ...result })
    await settle()
  }

  const print = (...lines: string[]) =>
    worker().send({
      type: 'output-lines',
      lines: lines.map(text => ({ stream: 'stdout', text })),
    })

  beforeEach(function () {
    workers = []
    toasts = []
    canSave = true
    setAccess(true)
    window.addEventListener('ide:show-toast', onToast)
    uploadFiles = sinon
      .stub()
      .callsFake(async items =>
        items.map((item: any) => ({ status: 'success', ...item }))
      )
    client = new PyodideWorkerClient(() => {
      workers.push(new FakeWorker())
      return worker() as any
    })
    const enqueue = pLimit(1)
    const create = (script: string) =>
      new PythonRunner({
        client,
        enqueue,
        getExecutionContext: async () => ({
          script,
          files: [file(script)],
          skipped: [],
          getExpectedHash: path => (path === script ? 'doc:original' : 'new'),
        }),
        uploadFiles,
        canSave: () => canSave,
        t,
      })
    a = create('a.py')
    b = create('b.py')
  })

  afterEach(function () {
    client.destroy()
    a.destroy()
    b.destroy()
    window.removeEventListener('ide:show-toast', onToast)
    fetchMock.removeRoutes().clearHistory()
  })

  describe('project refresh limit', function () {
    const path = '/project/project-id/flush'

    it('reports the plain upstream 429 instead of a generic run error', async function () {
      fetchMock.post(path, { status: 429, body: 'Rate limit reached' })
      const runner = new PythonRunner({
        client,
        enqueue: run => run(),
        getExecutionContext: () => postJSON(path),
        uploadFiles,
        canSave: () => true,
        t,
      })
      await runner.run()
      expect(texts(runner)).to.deep.equal(['python_project_refresh_limit'])
      expect(status(runner)).to.equal('idle')
      expect(workers).to.be.empty
    })

    it('reports the retry delay on open and clears it on the next run', async function () {
      fetchMock.post(path, { status: 429, headers: { 'Retry-After': '17' } })
      await postJSON(path).catch(error => a.reportOpenError(error))
      expect(texts(a)).to.deep.equal(['python_project_refresh_limit_retry 17'])
      await start(a)
      expect(texts(a)).to.be.empty
      await finish()
    })

    it('converts an HTTP date to the remaining whole seconds', async function () {
      const now = Date.UTC(2026, 0, 1, 12, 0, 0, 200)
      const clock = sinon.stub(Date, 'now').returns(now)
      try {
        fetchMock.post(path, {
          status: 429,
          headers: { 'Retry-After': new Date(now + 9000).toUTCString() },
        })
        await postJSON(path).catch(error => a.reportOpenError(error))
        expect(texts(a)).to.deep.equal(['python_project_refresh_limit_retry 9'])
      } finally {
        clock.restore()
      }
    })

    it('uses a JSON retry delay if no header was sent', async function () {
      fetchMock.post(path, { status: 429, body: { retryAfterSeconds: 4 } })
      await postJSON(path).catch(error => a.reportOpenError(error))
      expect(texts(a)).to.deep.equal(['python_project_refresh_limit_retry 4'])
    })

    it('falls back to trying shortly for an invalid retry time', async function () {
      fetchMock.post(path, { status: 429, headers: { 'Retry-After': 'bad' } })
      await postJSON(path).catch(error => a.reportOpenError(error))
      expect(texts(a)).to.deep.equal(['python_project_refresh_limit'])
    })

    it('ignores unrelated rate limits and non-429 errors on open', async function () {
      fetchMock.post(path, 500)
      fetchMock.post('/project/project-id/changes', 429)
      for (const url of [path, '/project/project-id/changes']) {
        await postJSON(url).catch(error => a.reportOpenError(error))
      }
      expect(texts(a)).to.be.empty
    })
  })

  it('preloads, then uses one worker for every file', async function () {
    client.preload('a.py', [file('a.py')])
    expect(status(a)).to.equal('idle')
    a.run()
    await settle()
    expect(status(a)).to.equal('loading')
    worker().send({ type: 'started' })
    expect(status(a)).to.equal('running')
    print('one')
    await finish()
    expect(status(a)).to.equal('idle')

    await start(b)
    print('two')
    await finish()
    expect(texts(a)).to.deep.equal(['one'])
    expect(texts(b)).to.deep.equal(['two'])
    expect(workers).to.have.length(1)
    expect(worker().requests).to.deep.equal([
      'preload a.py',
      'run-code a.py',
      'run-code b.py',
    ])
    expect(worker().postMessage.lastCall.args[0].limits).to.deep.equal({
      maxFiles: 50,
      maxFileBytes: 50 * 1024 * 1024,
      maxTotalBytes: 100 * 1024 * 1024,
    })
  })

  it('runs a second file only when the first is saved', async function () {
    let uploaded: any
    uploadFiles.callsFake(() => new Promise(resolve => (uploaded = resolve)))
    await start(a)
    b.run()
    await settle()
    expect(status(b)).to.equal('waiting')
    await finish({ outputFiles: [file('x')] })
    expect(status(b)).to.equal('waiting')
    uploaded([{ status: 'success', name: 'x', relativePath: 'x' }])
    await settle()
    expect(status(a)).to.equal('idle')
    expect(status(b)).to.equal('loading')
    expect(worker().requests).to.deep.equal(['run-code a.py', 'run-code b.py'])
  })

  it('replaces the worker on Stop and starts the next run', async function () {
    client.preload('a.py', [file('a.py')])
    await start(a)
    b.run()
    await settle()
    const [first] = workers
    a.interrupt()
    expect(first.terminate.calledOnce).to.be.true
    expect(status(a)).to.equal('idle')
    expect(texts(a)).to.deep.equal(['python_run_interrupted'])
    first.send({ type: 'run-code-result', outputFiles: [file('x')] })
    await settle()
    expect(uploadFiles.called).to.be.false
    expect(workers).to.have.length(2)
    expect(worker().requests).to.deep.equal(['preload a.py', 'run-code b.py'])
    await finish()

    await start(a)
    await finish()
    expect(status(a)).to.equal('idle')
    expect(workers).to.have.length(2)
  })

  it('stops a waiting run without touching the running one', async function () {
    await start(a)
    b.run()
    await settle()
    b.interrupt()
    expect(status(b)).to.equal('idle')
    expect(status(a)).to.equal('running')
    await finish()
    expect(workers).to.have.length(1)
    expect(worker().terminate.called).to.be.false
    expect(worker().requests).to.deep.equal(['run-code a.py'])
  })

  it('can run again after Stop during the access check', async function () {
    a.run()
    a.interrupt()
    await settle()
    expect(workers).to.be.empty
    expect(texts(a)).to.deep.equal(['python_run_interrupted'])
    await start(a)
    expect(status(a)).to.equal('running')
  })

  it('restarts the worker when Python crashes', async function () {
    client.preload('a.py', [file('a.py')])
    await start(a)
    print('before')
    const [first] = workers
    first.send({ type: 'crashed' })
    await settle()
    expect(first.terminate.calledOnce).to.be.true
    expect(status(a)).to.equal('idle')
    expect(texts(a)).to.deep.equal(['before', 'python_crashed'])
    expect(worker().requests).to.deep.equal(['preload a.py'])

    // This time without a run, so the preload may be the cause
    worker().send({ type: 'crashed' })
    expect(workers).to.have.length(2)
    await start(a)
    expect(worker().requests).to.deep.equal(['run-code a.py'])
  })

  it('tries a new worker on the next run when one fails', async function () {
    await start(a)
    worker().send({ type: 'loading-failed', error: 'offline' })
    await settle()
    expect(texts(a)).to.deep.equal(['generic_something_went_wrong'])
    await start(a)
    expect(status(a)).to.equal('running')
    expect(workers).to.have.length(2)
  })

  it('saves files and names the ones that failed', async function () {
    uploadFiles.callsFake(async items =>
      items.map((item: any, i: number) =>
        i === 0
          ? { status: 'success', ...item }
          : { status: 'error', error: 'invalid_filename', ...item }
      )
    )
    await start(a)
    await finish({ outputFiles: [file('figures/a.png'), file('b')] })
    const [item] = uploadFiles.args[0][0]
    expect(item.name).to.equal('a.png')
    expect(item.relativePath).to.equal('figures/a.png')
    expect(toasts).to.deep.equal([['figures/a.png']])
    expect(texts(a)).to.deep.equal(['upload_failed: b (invalid_filename)'])
  })

  it('lists only confirmed uploads on Stop and ignores late acknowledgments', async function () {
    uploadFiles.callsFake(() => new Promise(() => {}))
    await start(a)
    await finish({ outputFiles: [file('one'), file('dir/two'), file('late')] })
    const [items, , onUploaded] = uploadFiles.firstCall.args
    onUploaded(items[0])
    onUploaded(items[1])
    a.interrupt()
    expect(texts(a)).to.deep.equal([
      'python_run_interrupted',
      'x_saved_to_your_project one',
      'x_saved_to_your_project dir/two',
    ])
    await start(a)
    onUploaded(items[2])
    a.interrupt()
    expect(texts(a)).to.deep.equal(['python_run_interrupted'])
    expect(toasts).to.be.empty
  })

  it('discards success and failure notifications after Stop during upload', async function () {
    let uploaded: (results: object[]) => void
    uploadFiles.callsFake(() => new Promise(resolve => (uploaded = resolve)))
    await start(a)
    await finish({ outputFiles: [file('a.py'), file('new')] })
    const [items, signal] = uploadFiles.firstCall.args
    expect(items.map((item: any) => item.expectedHash)).to.deep.equal([
      'doc:original',
      'new',
    ])
    a.interrupt()
    expect(signal.aborted).to.be.true
    await start(a)
    expect(status(a)).to.equal('running')
    uploaded!([
      { status: 'success', relativePath: 'a.py' },
      { status: 'error', relativePath: 'new', error: 'stale' },
    ])
    await settle()
    await finish()
    expect(texts(a)).to.be.empty
    expect(toasts).to.be.empty
  })

  it('reports changed files instead of claiming to have saved them', async function () {
    uploadFiles.resolves([
      { status: 'error', relativePath: 'a.py', error: 'upload_conflict' },
    ])
    await start(a)
    await finish({ outputFiles: [file('a.py')] })
    expect(texts(a)).to.deep.equal([
      'a.py: python_save_conflict',
    ])
    expect(toasts).to.be.empty
  })

  it('checks the worker output count and sizes again before uploading', async function () {
    const large = new Uint8Array(50 * 1024 * 1024 + 1)
    const half = large.subarray(1)
    for (const outputFiles of [
      Array.from({ length: 51 }, (_, i) => file(String(i))),
      [{ path: 'too-big', data: large }],
      [{ path: 'a', data: half }, { path: 'b', data: half }, file('c')],
    ]) {
      await start(a)
      await finish({ outputFiles })
      expect(texts(a)).to.deep.equal(['python_output_over_limit'])
      expect(uploadFiles.called).to.be.false
    }
  })

  it('does not upload without edit access', async function () {
    canSave = false
    await start(a)
    await finish({ outputFiles: [file('a')] })
    expect(uploadFiles.called).to.be.false
    expect(texts(a)).to.deep.equal(['python_files_not_saved'])
  })

  it('explains output limits and missing packages', async function () {
    await start(a)
    await finish({ errorType: 'OutputLimitExceeded' })
    expect(texts(a)).to.deep.equal(['python_output_over_limit'])
    await start(a)
    await finish({ errorType: 'ModuleNotFoundError' })
    expect(texts(a)).to.deep.equal(['python_packages_help'])
  })

  it('keeps only the latest 100 lines', async function () {
    await start(a)
    print(...Array.from({ length: 150 }, (_, i) => String(i)))
    await finish()
    expect(texts(a)).to.have.length(100)
    expect(texts(a)[0]).to.equal('50')
    expect(texts(a).at(-1)).to.equal('149')
  })

  it('reports denied access', async function () {
    setAccess(false)
    await a.run()
    expect(a.getState()).to.deep.equal({
      status: 'idle',
      output: [],
      accessDenied: true,
    })
    expect(workers).to.be.empty
  })
})
