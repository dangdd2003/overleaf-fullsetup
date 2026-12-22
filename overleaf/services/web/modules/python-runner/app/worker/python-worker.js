/* eslint-env worker */
// Runs Python scripts for pyodide-worker-client.ts, one after the other, until
// it is terminated. Served by PythonRunnerController with a policy that blocks
// all network access except the Pyodide files, so it is a plain module outside
// the webpack bundle.

// CSP does not restrict same-origin channels or storage. Remove the actual
// descriptors (including inherited getters) before Python gets a JS bridge.
function removeApi(target, key) {
  for (let obj = target; obj; obj = Object.getPrototypeOf(obj)) {
    if (Object.hasOwn(obj, key) && !Reflect.deleteProperty(obj, key)) {
      throw new Error(`Cannot disable ${key} in the Python worker`)
    }
  }
}
for (const key of ['BroadcastChannel', 'indexedDB', 'caches']) {
  removeApi(self, key)
}
for (const key of ['locks', 'storage', 'storageBuckets']) {
  removeApi(self.navigator, key)
}

// A browser that ignores the worker's own policy would let Python call the API
// as the user. Refuse to start unless a request outside the Pyodide files fails.
async function checkPolicy() {
  try {
    await fetch(new URL('/', self.location.origin), {
      method: 'HEAD',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
    })
  } catch {
    return
  }
  throw new Error('this browser does not isolate the Python worker')
}

const PYODIDE_URL = new URL('/js/libs/pyodide/', self.location.origin).href
const PROJECT_ROOT = '/project/'
const MAX_LINE_LENGTH = 10_000

// Batch bursts, keeping only the lines that still fit in the output pane.
// Also check elapsed time in print: synchronous Python can block the timer.
const WINDOW_MS = 100
const MAX_LINES_PER_WINDOW = 100

function createOutput() {
  const { setTimeout, clearTimeout } = globalThis
  let held = []
  let timer
  let nextFlush = 0

  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    if (held.length) {
      self.postMessage({
        type: 'output-lines',
        lines: held.slice(-MAX_LINES_PER_WINDOW),
      })
      held = []
    }
    nextFlush = performance.now() + WINDOW_MS
  }

  const print = (stream, text) => {
    held.push({ stream, text: text.slice(0, MAX_LINE_LENGTH) })
    if (held.length >= 2 * MAX_LINES_PER_WINDOW) {
      held = held.slice(-MAX_LINES_PER_WINDOW)
    }
    const remaining = nextFlush - performance.now()
    if (remaining <= 0) flush()
    else timer ??= setTimeout(flush, remaining)
  }

  return { print, flush }
}

// Load the packages the script imports, also through the project's own modules.
async function loadPackages(script, files) {
  const { pyodide, helpers } = interpreter
  const decoder = new TextDecoder()
  const folder = script.slice(0, script.lastIndexOf('/') + 1)
  const queue = [script]
  const seen = new Set(queue)
  const external = new Set()
  const local = new Set()
  const readers = new Set()
  while (queue.length > 0) {
    const code = decoder.decode(files.get(queue.pop()))
    const imports = helpers.find_imports(code)
    const [names, calls] = imports.toJs()
    imports.destroy()
    for (const call of calls) readers.add(call)
    for (const name of names) {
      const top = name.split('.')[0]
      const module = `${folder}${top}`
      for (const path of files.keys()) {
        if (
          path.endsWith('.py') &&
          (path === `${module}.py` || path.startsWith(`${module}/`))
        ) {
          if (path === `${module}.py` || path === `${module}/__init__.py`) {
            local.add(top)
          }
          if (!seen.has(path)) {
            seen.add(path)
            queue.push(path)
          }
        }
      }
      if (!local.has(top)) external.add(name)
    }
  }
  const options = { messageCallback: () => {} }
  await pyodide.loadPackagesFromImports(
    Array.from(external, name => `import ${name}`).join('\n'),
    options
  )
  if (Array.from(external).some(name => name.split('.')[0] === 'pandas')) {
    const optional = ['jinja2'] // DataFrame.to_latex()
    if (readers.has('read_html')) {
      optional.push('lxml', 'beautifulsoup4', 'html5lib')
    }
    if (readers.has('read_excel')) optional.push('python-calamine')
    await pyodide.loadPackage(optional, options)
    if (readers.has('read_excel')) helpers.configure_excel()
  }
  return { local: [...local], external: [...external] }
}

// Only resolve names from the installed distribution. Never pass a script's
// exception text to loadPackage, which also accepts arbitrary wheel URLs.
async function loadMissingPackage(pyodide, name) {
  // loadedPackages uses distribution names (e.g. Pillow), not lockfile keys.
  const pkg = Object.values(pyodide.lockfile.packages).find(entry =>
    entry.imports?.includes(name)
  )?.name
  if (!pkg || Object.hasOwn(pyodide.loadedPackages, pkg)) return false
  try {
    await pyodide.loadPackage(pkg, { messageCallback: () => {} })
    return Object.hasOwn(pyodide.loadedPackages, pkg)
  } catch {
    return false // report the original Python import error
  }
}

// Track timers for this attempt only. Keep the worker's own output flush
// independent of the script's timers.
function trackTimers() {
  const { setTimeout, setInterval, clearTimeout, clearInterval } = self
  const pending = new Set()
  self.setTimeout = (callback, delay, ...args) => {
    const id = setTimeout(() => {
      pending.delete(id)
      callback(...args)
    }, delay)
    pending.add(id)
    return id
  }
  self.setInterval = (...args) => {
    const id = setInterval(...args)
    pending.add(id)
    return id
  }
  self.clearTimeout = self.clearInterval = id => {
    pending.delete(id)
    clearTimeout(id) // timeouts and intervals share an ID pool
  }
  return () => {
    Object.assign(self, {
      setTimeout,
      setInterval,
      clearTimeout,
      clearInterval,
    })
    for (const id of pending) clearTimeout(id)
    pending.clear()
  }
}

function listFiles(FS, folder = PROJECT_ROOT) {
  return FS.readdir(folder)
    .filter(name => name !== '.' && name !== '..')
    .flatMap(name => {
      const path = folder + name
      const { mode, size } = FS.lstat(path)
      if (FS.isDir(mode)) return listFiles(FS, `${path}/`)
      return FS.isFile(mode)
        ? [{ path: path.slice(PROJECT_ROOT.length), size }]
        : []
    })
}

function sameBytes(a, b) {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}

function changedFiles(FS, inputs) {
  return listFiles(FS).filter(({ path, size }) => {
    const before = inputs.get(path)
    return (
      before?.length !== size ||
      !sameBytes(before, FS.readFile(PROJECT_ROOT + path))
    )
  })
}

// All runs share one interpreter: Pyodide can't free one, so a new one for each
// run would use up the tab's memory. Each run has a new __main__, but packages
// stay imported.
const SETUP = `
import ast, asyncio, gc, importlib, io, keyword, logging, os, shutil, sys
import traceback, types, warnings, weakref
from pathlib import Path
from pyodide.code import eval_code_async

root = "${PROJECT_ROOT}"
original_main = sys.modules["__main__"]
tmp = Path('/tmp')

def loggers():
    yield logging.root
    # getChildren() misses dotted names whose parent is only a placeholder.
    for logger in logging.root.manager.loggerDict.values():
        if isinstance(logger, logging.Logger):
            yield logger

def restore_logging(before):
    keep = {handler for handlers, _ in before.values() for handler in handlers}
    for logger in list(loggers()):
        handlers, level = before.get(logger, ([], logging.NOTSET))
        for handler in logger.handlers[:]:
            if handler not in handlers:
                logger.removeHandler(handler)
                if handler not in keep:
                    handler.close()
        logger.handlers[:] = handlers
        logger.setLevel(level)

original_path = list(sys.path)
original_env = dict(os.environ)
original_filters = list(warnings.filters)
original_limit = sys.getrecursionlimit()
shadowed = {}

def in_project(module):
    paths = [getattr(module, "__file__", None), *getattr(module, "__path__", [])]
    return any(str(path).startswith(root) for path in paths)

def find_imports(code):
    names, readers = set(), set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return [], []  # the script itself reports its syntax error
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            names.add(node.module)
            if node.module == "pandas":
                readers.update(alias.name for alias in node.names)
        elif isinstance(node, ast.Call):
            func = node.func
            name = getattr(func, "attr", None) or getattr(func, "id", None)
            if name in ("read_excel", "read_html"):
                readers.add(name)
            if name in ("__import__", "import_module") and node.args:
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    if all(p.isidentifier() and not keyword.iskeyword(p) for p in arg.value.split(".")):
                        names.add(arg.value)
    return list(names), list(readers)

# Pyodide ships calamine but not pandas' default XLSX engine, openpyxl.
def configure_excel():
    import pandas
    for ext in ("xls", "xlsm", "xlsx", "xlsb", "ods"):
        pandas.set_option(f"io.excel.{ext}.reader", "calamine")

# Importing a package takes much longer the first time
def import_packages(names):
    for name in names:
        if name.split(".")[0] not in sys.stdlib_module_names:
            try:
                importlib.import_module(name)
            except Exception:
                pass  # the script will show the error

def clear_project():
    for task in asyncio.all_tasks(asyncio.get_event_loop()):
        task.cancel()
    os.chdir("/")
    shutil.rmtree(root, ignore_errors=True)
    if "matplotlib.pyplot" in sys.modules:
        sys.modules["matplotlib.pyplot"].close("all")
    if "matplotlib" in sys.modules:
        sys.modules["matplotlib"].rc_file_defaults()

def start(filename, local, context, code):
    global original_logging, original_tmp, loop, call_later, handles
    original_logging = {log: (log.handlers[:], log.level) for log in loggers()}
    original_tmp = set(tmp.rglob('*'))
    loop = asyncio.get_event_loop()
    call_later = loop.call_later
    handles = weakref.WeakSet()
    def schedule(*args, **kwargs):
        handle = call_later(*args, **kwargs)
        handles.add(handle)
        return handle
    loop.call_later = schedule
    sys.stdin, sys.stdout, sys.stderr = sys.__stdin__, sys.__stdout__, sys.__stderr__
    # A warm interpreter may already have imported e.g. json or random.
    for name in local:
        if name in sys.modules and name not in sys.builtin_module_names:
            shadowed[name] = sys.modules.pop(name)
    # LaTeX paths are relative to the project root, so scripts run there too
    os.chdir(root)
    sys.path[:] = [os.path.dirname(filename), *original_path]
    importlib.invalidate_caches()
    main = sys.modules["__main__"] = types.ModuleType("__main__")
    main.__file__ = filename
    # Keep driver bindings out of the script's own fresh module dictionary.
    context["script"] = execute(code, filename, main.__dict__)
    return main.__dict__

async def execute(code, filename, namespace):
    value = await eval_code_async(code, globals=namespace, filename=filename)
    if value is not None:
        return repr(value)  # before JS converts True, 1.0, nan, etc.

def finish(namespace):
    loop.call_later = call_later
    for handle in handles:
        handle.cancel()
    sys.last_exc = None
    sys.setrecursionlimit(original_limit)
    sys.stdin, sys.stdout, sys.stderr = sys.__stdin__, sys.__stdout__, sys.__stderr__
    sys.path[:] = original_path
    for name, module in list(sys.modules.items()):
        if in_project(module):
            del sys.modules[name]
    sys.modules.update(shadowed)
    shadowed.clear()
    sys.modules["__main__"] = original_main
    restore_logging(original_logging)
    # Release buffered files, including those held indirectly by csv.writer
    # or by reference cycles, before JS takes the file snapshot.
    namespace.clear()
    gc.collect()
    # Files referenced from other modules (e.g. a logger) can outlive main.
    # Close text wrappers before their underlying binary buffers.
    buffers = []
    for stream in gc.get_objects():
        if type(stream) not in (io.TextIOWrapper, io.BufferedWriter, io.BufferedRandom):
            continue
        try:
            if stream.closed or not stream.writable():
                continue
            if not os.readlink(f"/proc/self/fd/{stream.fileno()}").startswith(root):
                continue
        except (OSError, ValueError):
            continue  # detached buffer or an in-memory stream
        if type(stream) is io.TextIOWrapper:
            stream.close()
        else:
            buffers.append(stream)
    for stream in buffers:
        if not stream.closed:
            stream.close()
    # fsync makes Pyodide hand over a last line that has no newline.
    for stream in (sys.__stdout__, sys.__stderr__):
        if not stream.closed:
            stream.flush()
            os.fsync(stream.fileno())
    warnings.filters[:] = original_filters
    os.environ.clear()
    os.environ.update(original_env)
    os.chdir("/")
    # Keep files the interpreter or installed packages had before this run.
    if tmp.is_symlink() or tmp.is_file():
        tmp.unlink()
    tmp.mkdir(exist_ok=True)
    for path in sorted(set(tmp.rglob('*')) - original_tmp, reverse=True):
        if not path.is_symlink() and path.is_dir():
            path.rmdir()
        else:
            path.unlink(missing_ok=True)

# The traceback from the script's own first line on, without Pyodide's frames
def format_error(filename, jspi):
    error = sys.last_exc
    if isinstance(error, SystemExit) and error.code in (None, 0):
        return None
    if not jspi and isinstance(error, RuntimeError) and "stack switching" in str(error):
        error.add_note("asyncio.run() requires WebAssembly JSPI in this browser. "
                       "Use top-level await instead, for example: await main()")
    tb = error.__traceback__
    while tb and tb.tb_frame.f_code.co_filename != filename:
        tb = tb.tb_next
    return "".join(traceback.format_exception(type(error), error, tb))

types.SimpleNamespace(
    find_imports=find_imports,
    configure_excel=configure_excel,
    finish=finish,
    import_packages=import_packages,
    clear_project=clear_project,
    start=start,
    format_error=format_error,
    missing_module=lambda: sys.last_exc.name,
)
`

let interpreter
let output

async function loadInterpreter() {
  await checkPolicy()
  const version = new URL(self.location.href).searchParams.get('version')
  const indexURL = `${PYODIDE_URL}core/${version}/`
  const { loadPyodide } = await import(`${indexURL}pyodide.mjs`)
  const pyodide = await loadPyodide({
    indexURL,
    lockFileURL: `${indexURL}pyodide-lock-extra.json`,
    packageBaseUrl: `${PYODIDE_URL}${version}/`,
    env: {
      HOME: '/home/pyodide',
      MPLBACKEND: 'Agg',
      SOURCE_DATE_EPOCH: '0', // stable PDF creation dates for identical plots
      PYTHONDONTWRITEBYTECODE: '1',
    },
  })
  pyodide.setStdin({ error: true })
  const helpers = pyodide.runPython(SETUP, { globals: pyodide.toPy({}) })
  return { pyodide, helpers }
}

// After a crash, such as os.abort(), every call to Pyodide throws
function hasCrashed() {
  try {
    interpreter?.pyodide.runPython('')
    return false
  } catch {
    return true
  }
}

function reportCrash() {
  output?.flush()
  self.postMessage({ type: 'crashed' })
}

// A crash leaves the run's promise pending, and only shows up here
self.addEventListener('unhandledrejection', () => {
  if (hasCrashed()) reportCrash()
})

async function preload({ script, files }) {
  const inputs = new Map(files.map(({ path, data }) => [path, data]))
  const { external } = await loadPackages(script, inputs)
  interpreter.helpers.import_packages(external)
}

async function runCode({ script, files, limits }, print) {
  const { pyodide, helpers } = interpreter
  const { FS } = pyodide
  pyodide.setStdout({ batched: text => print('stdout', text) })
  pyodide.setStderr({ batched: text => print('stderr', text) })

  const inputs = new Map(files.map(({ path, data }) => [path, data]))
  let local
  const filename = PROJECT_ROOT + script
  const code = new TextDecoder().decode(inputs.get(script))

  for (let attempt = 0; attempt < 2; attempt++) {
    // A retry must not append to files written by the failed attempt.
    helpers.clear_project()
    for (const [path, data] of inputs) {
      const target = PROJECT_ROOT + path
      FS.mkdirTree(target.slice(0, target.lastIndexOf('/')))
      FS.writeFile(target, data)
    }
    if (attempt === 0) {
      local = (await loadPackages(script, inputs)).local
      self.postMessage({ type: 'started' })
    }
    const globals = pyodide.globals.get('dict')()
    const clearTimers = trackTimers()
    let namespace, error, missing, errorType, value
    try {
      namespace = helpers.start(filename, local, globals, code)
      value = await pyodide.runPythonAsync('await script', { globals })
    } catch (err) {
      if (!namespace || !(err instanceof pyodide.ffi.PythonError)) throw err
      const jspi = typeof WebAssembly.Suspending === 'function'
      error = helpers.format_error(filename, jspi)
      errorType = err.type === 'ModuleNotFoundError' ? err.type : 'generic'
      if (errorType === 'ModuleNotFoundError')
        missing = helpers.missing_module()
    } finally {
      try {
        if (namespace) helpers.finish(namespace)
      } finally {
        clearTimers()
        namespace?.destroy()
        globals.destroy()
      }
    }
    if (
      attempt === 0 &&
      missing &&
      (await loadMissingPackage(pyodide, missing))
    ) {
      continue
    }
    if (error) {
      print('stderr', error.trimEnd())
      return { outputFiles: [], errorType }
    }
    if (value) print('stdout', value)
    break
  }

  const changed = changedFiles(FS, inputs)
  const bytes = changed.reduce((total, { size }) => total + size, 0)
  if (
    changed.length > limits.maxFiles ||
    changed.some(({ size }) => size > limits.maxFileBytes) ||
    bytes > limits.maxTotalBytes
  ) {
    return { outputFiles: [], errorType: 'OutputLimitExceeded' }
  }
  return {
    outputFiles: changed.map(({ path }) => ({
      path,
      data: FS.readFile(PROJECT_ROOT + path),
    })),
  }
}

async function handleRequest(request) {
  try {
    interpreter ??= await loadInterpreter()
  } catch (err) {
    self.postMessage({ type: 'loading-failed', error: String(err) })
    return
  }
  if (request.type === 'preload') {
    try {
      await preload(request)
    } catch (err) {
      // A run shows the problem if it is still there
      console.warn(err)
      if (hasCrashed()) reportCrash()
    }
    return
  }
  output = createOutput()
  let result
  try {
    result = await runCode(request, output.print)
  } catch (err) {
    if (hasCrashed()) {
      reportCrash()
      return
    }
    output.print('stderr', String(err?.message ?? err))
    result = { outputFiles: [], errorType: 'generic' }
  }
  output.flush()
  self.postMessage(
    { type: 'run-code-result', ...result },
    result.outputFiles.map(({ data }) => data.buffer)
  )
}

let queue = Promise.resolve()
self.addEventListener('message', ({ data }) => {
  queue = queue.then(() => handleRequest(data))
})
