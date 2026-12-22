import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { loadPyodide } from 'pyodide'
import { beforeAll, describe, expect, it, vi } from 'vitest'

describe('Python worker', () => {
  let runCode, pyodide

  beforeAll(async () => {
    // The browser worker is served as a standalone script. Use the local npm
    // runtime instead of downloading one over HTTP, reusing it across runs.
    const source = await readFile(
      new URL('../../../app/worker/python-worker.js', import.meta.url),
      'utf8'
    )
    const self = {
      navigator: {},
      location: { origin: 'https://example.com' },
      addEventListener() {},
      postMessage() {},
      setTimeout,
      setInterval,
      clearTimeout,
      clearInterval,
    }
    pyodide = await loadPyodide({ jsglobals: self })
    runCode = runInNewContext(
      `${source}
      interpreter = { pyodide, helpers: pyodide.runPython(SETUP, { globals: pyodide.toPy({}) }) }
      runCode`,
      {
        pyodide,
        URL,
        TextDecoder,
        self,
      }
    )
  }, 20_000)

  async function run(code, project = {}, expectedError = undefined) {
    const files = Object.entries({ 'main.py': code, ...project }).map(
      ([path, text]) => ({ path, data: new TextEncoder().encode(text) })
    )
    const lines = []
    const result = await runCode(
      { script: 'main.py', files, limits: {} },
      (stream, text) => lines.push(`${stream}: ${text}`)
    )
    expect(result.errorType, lines.join('\n')).toBe(expectedError)
    const outputs = Object.fromEntries(
      result.outputFiles.map(({ path, data }) => [
        path,
        new TextDecoder().decode(data),
      ])
    )
    return { lines, outputs }
  }

  it('flushes buffered project files before collecting changes', async () => {
    const { outputs } = await run(
      `import csv, sys
f = open('out.txt', 'w')
f.write('new')
writer = csv.writer(open('rows.csv', 'w'))
writer.writerow(['a', 'b'])
sys.retained = open('other.txt', 'w')
sys.retained.write('also new')`,
      { 'out.txt': 'original', 'rows.csv': 'old' }
    )
    expect(outputs).toEqual({
      'out.txt': 'new',
      'other.txt': 'also new',
      'rows.csv': 'a,b\r\n',
    })
  })

  it('accepts redirected streams and restores them on the next run', async () => {
    const redirected = await run(`import io, sys
sys.stdout = sys.stderr = io.StringIO()
print('hidden')`)
    expect(redirected.lines).toEqual([])
    const next = await run(`import sys
print('hello')
print('again', file=sys.stderr)`)
    expect(next.lines).toEqual(['stdout: hello', 'stderr: again'])
  })

  it.each([
    ['True', 'True'],
    ['1.0', '1.0'],
    ['float("nan")', 'nan'],
    ['float("inf")', 'inf'],
  ])('displays %s using Python repr', async (expr, expected) => {
    const { lines } = await run(expr)
    expect(lines).toEqual([`stdout: ${expected}`])
  })

  it('resets process settings and root logging between scripts', async () => {
    const check = `import logging, os, sys, warnings
print(logging.root.level, len(logging.root.handlers), os.getenv('EXAMPLE'),
      sys.getrecursionlimit(), len(warnings.filters))`
    const before = await run(check)
    await run(`import logging, os, sys, warnings
logging.basicConfig(level=logging.DEBUG)
os.environ['EXAMPLE'] = 'hello'
sys.setrecursionlimit(500)
warnings.simplefilter('ignore')`)
    expect(await run(check)).toEqual(before)
  })

  it('gives local modules precedence for one run only', async () => {
    await run('import json, random')
    const local = await run(
      `import json, random
print(json.name, random.name)`,
      {
        'json.py': 'name = "local"',
        'random.py': 'name = "also local"',
      }
    )
    expect(local.lines).toEqual(['stdout: local also local'])
    const next = await run(
      'import json, random\njson.dumps(random.randint(1, 1))'
    )
    expect(next.lines).toEqual(["stdout: '1'"])
  })

  it('cleans named handlers, temporary files and timers even on error', async () => {
    pyodide.FS.writeFile('/tmp/keep', 'original')
    await run(
      `import asyncio, logging, os, js
from pyodide.ffi import create_proxy
os.makedirs('/tmp/run/nested')
open('/tmp/run/nested/file', 'w').close()
log = logging.getLogger('script.child')
log.addHandler(logging.FileHandler('/tmp/log'))
log.setLevel(logging.ERROR)
def late():
    open('/tmp/late', 'w').close()
asyncio.get_event_loop().call_later(0.2, late)
js.setTimeout(create_proxy(late), 200)
js.setInterval(create_proxy(late), 200)
raise ValueError('fail')`,
      {},
      'generic'
    )
    const next = await run(`import asyncio, os, logging
await asyncio.sleep(0.3)
assert 'late' not in globals()
assert not any(os.path.exists('/tmp/' + p) for p in ('late', 'run', 'log'))
assert open('/tmp/keep').read() == 'original'
log = logging.getLogger('script.child')
assert not log.handlers and log.level == logging.NOTSET
import __main__
assert __main__.log is log`)
    expect(next.outputs).toEqual({})
  })

  // Simulate a wheel becoming importable without a network request.
  async function withPillow(check) {
    const load = vi
      .spyOn(pyodide, 'loadPackage')
      .mockImplementation(async name => {
        if (name !== 'Pillow') throw new Error('unexpected package')
        pyodide.runPython(
          "import sys, types; sys.modules['PIL'] = types.ModuleType('PIL')"
        )
        pyodide.loadedPackages.Pillow = 'test'
      })
    try {
      await check(load)
    } finally {
      load.mockRestore()
      pyodide.runPython("import sys; sys.modules.pop('PIL', None); None")
      delete pyodide.loadedPackages.Pillow
    }
  }

  it('loads a computed import from the lockfile and retries with clean files', async () => {
    await withPillow(async load => {
      const { outputs } = await run(
        `name = 'P' + 'IL'
with open('result.txt', 'a') as f:
    f.write('once')
__import__(name)
`,
        { 'result.txt': 'input:' }
      )
      expect(outputs).toEqual({ 'result.txt': 'input:once' })
      expect(load).toHaveBeenCalledTimes(1)
      expect(load.mock.calls[0][0]).toBe('Pillow')
    })
  })

  it('retries at most once and leaves unknown modules alone', async () => {
    await withPillow(async load => {
      const missing = await run(
        "name = 'does_not_exist_here'; __import__(name)",
        {},
        'ModuleNotFoundError'
      )
      expect(missing.lines.join(' ')).toContain('does_not_exist_here')
      expect(load).not.toHaveBeenCalled()
      const result = await run(
        "for name in ('PIL', 'yaml'):\n    __import__(name)",
        {},
        'ModuleNotFoundError'
      )
      expect(result.lines.join(' ')).toContain('yaml')
      expect(load).toHaveBeenCalledTimes(1)
    })
  })
})
