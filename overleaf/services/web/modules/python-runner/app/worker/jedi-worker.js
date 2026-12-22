/* eslint-env worker */
// Answers the editor's questions about Python code with Jedi: completions,
// signatures, documentation and definitions. Served by PythonRunnerController
// with the same policy as python-worker.js, because Jedi may import a module
// to inspect it.

// CSP does not restrict same-origin channels or storage. Remove the actual
// descriptors (including inherited getters) before Python gets a JS bridge.
function removeApi(target, key) {
  for (let obj = target; obj; obj = Object.getPrototypeOf(obj)) {
    if (Object.hasOwn(obj, key) && !Reflect.deleteProperty(obj, key)) {
      throw new Error(`Cannot disable ${key} in the Jedi worker`)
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
  throw new Error('this browser does not isolate the Jedi worker')
}

const PYODIDE_URL = new URL('/js/libs/pyodide/', self.location.origin).href
const PROJECT_ROOT = '/project/'

const JEDI = `
import re
import warnings
from pathlib import Path

import jedi
import parso
from jedi.api.environment import InterpreterEnvironment
from pyodide.ffi import to_js
from js import Object

PROJECT = Path("${PROJECT_ROOT}")

warnings.simplefilter("ignore")
jedi.settings.auto_import_modules = []
# The default environment is a subprocess, which a browser can't start
environment = InterpreterEnvironment()
project = jedi.Project(PROJECT)


# JavaScript counts columns in UTF-16 units, Python in characters
def from_utf16(text, column):
    return len(text.encode("utf-16-le")[: 2 * column].decode("utf-16-le", "ignore"))


def to_utf16(text, column):
    return len(text[:column].encode("utf-16-le")) // 2


# Parso also reads code that has syntax errors, as code being typed does
def imports(code):
    found = set()
    for statement in parso.parse(code).iter_imports():
        if getattr(statement, "level", 0):
            continue
        found.update(path[0].value for path in statement.get_paths() if path)
    return to_js(list(found))


def complete(script, line, column):
    return [c.name_with_symbols for c in script.complete(line, column)]


def signature(script, line, column):
    signatures = script.get_signatures(line, column)
    if not signatures:
        return None
    best = next((s for s in signatures if s.index is not None), signatures[0])
    return {
        "name": best.name,
        "params": [param.to_string() for param in best.params],
        "index": best.index,
    }


def definition(script, line, column, text):
    # A name from a package has no file to open, but its import does.
    # For np.array the import binds np, not array.
    member = re.split(r"[^\\w.]", text[:column])[-1]
    targets = [(column, True), (column, False)]
    if "." in member:
        targets.append((column - len(member), False))
    for position, follow_imports in targets:
        for name in script.goto(line, position, follow_imports=follow_imports):
            if position != column and not name.get_line_code().lstrip().startswith(("import ", "from ")):
                continue
            path = name.module_path
            if path and path.is_relative_to(PROJECT) and name.line:
                return {
                    "path": str(path.relative_to(PROJECT)),
                    "line": name.line,
                    "column": to_utf16(name.get_line_code(), name.column),
                }
    return None


def hover(script, line, column, text):
    docs = (name.docstring() for name in script.help(line, column))
    return {
        "docs": next((text for text in docs if text), ""),
        "definition": definition(script, line, column, text),
    }


KINDS = {
    "complete": complete,
    "signature": signature,
    "definition": definition,
    "hover": hover,
}


def ask(kind, code, path, line, column):
    script = jedi.Script(
        code, path=PROJECT / path, project=project, environment=environment
    )
    text = code.split("\\n")[line - 1]
    column = from_utf16(text, column)
    if kind in ("definition", "hover"):
        answer = KINDS[kind](script, line, column, text)
    else:
        answer = KINDS[kind](script, line, column)
    return to_js(answer, dict_converter=Object.fromEntries)


# Jedi keeps what it has read: the first members of a pandas DataFrame take
# seconds, later ones don't. Only prime a few names on short scripts: each
# completion parses the whole file again.
def warm_up(code):
    line = code.count("\\n") + 2
    for name in jedi.Script(code).get_names()[:10]:
        member = f"{name.name}."
        jedi.Script(
            f"{code}\\n{member}", project=project, environment=environment
        ).complete(line, len(member))
        yield
`

async function start() {
  await checkPolicy()
  const version = new URL(self.location.href).searchParams.get('version')
  const indexURL = `${PYODIDE_URL}core/${version}/`
  const { loadPyodide } = await import(`${indexURL}pyodide.mjs`)
  const pyodide = await loadPyodide({
    indexURL,
    lockFileURL: `${indexURL}pyodide-lock-extra.json`,
    packageBaseUrl: `${PYODIDE_URL}${version}/`,
    env: { HOME: '/home/pyodide', PYTHONDONTWRITEBYTECODE: '1' },
  })
  await pyodide.loadPackage('jedi', { messageCallback: () => {} })
  pyodide.FS.mkdirTree(PROJECT_ROOT)
  const jedi = pyodide.toPy({})
  pyodide.runPython(JEDI, { globals: jedi })
  return { pyodide, jedi }
}

const started = start()
started.then(
  () => self.postMessage({ ready: true }),
  error => self.postMessage({ failed: String(error) })
)
const seenModules = new Set()
const projectFiles = new Map()

// Install the packages the code imports. Returns whether any import is new.
async function loadImports({ pyodide, jedi }, code) {
  const modules = jedi
    .get('imports')(code)
    .filter(name => !seenModules.has(name))
  if (modules.length === 0) return false
  for (const name of modules) seenModules.add(name)
  try {
    await pyodide.loadPackagesFromImports(
      modules.map(name => `import ${name}`).join('\n'),
      { messageCallback: () => {} }
    )
  } catch {
    for (const name of modules) seenModules.delete(name)
    return false
  }
  return true
}

// Where the name of a module goes: after "from", "import" or "import a, "
const MODULE_NAME = /^\s*(from|import(\s.*,)?)\s+\w*$/

// Jedi only knows the packages that are installed. The lock file also lists
// what the others are imported as.
function importableModules({ lockfile }) {
  return Object.values(lockfile.packages)
    .flatMap(({ imports }) => imports)
    .filter(name => /^[a-z_]\w*$/i.test(name))
}

const normalize = code => code.replace(/\r\n?/g, '\n')

function writeProject({ FS }, files) {
  const paths = new Set(files.map(({ path }) => path))
  for (const path of projectFiles.keys()) {
    if (!paths.has(path)) {
      const target = PROJECT_ROOT + path
      FS.unlink(target)
      projectFiles.delete(path)
      // A directory can become a document in the next snapshot.
      let dir = target.slice(0, target.lastIndexOf('/'))
      while (dir.startsWith(PROJECT_ROOT) && FS.readdir(dir).length === 2) {
        FS.rmdir(dir)
        dir = dir.slice(0, dir.lastIndexOf('/'))
      }
    }
  }
  for (const { path, code } of files) {
    if (projectFiles.get(path) === code) continue
    const target = PROJECT_ROOT + path
    FS.mkdirTree(target.slice(0, target.lastIndexOf('/')))
    FS.writeFile(target, normalize(code))
    projectFiles.set(path, code)
  }
}

async function handle({ id, kind, opened, files, code, path, line, column }) {
  const python = await started
  if (files) writeProject(python.pyodide, files)
  code = normalize(code ?? '')
  if (kind) {
    let answer = python.jedi.get('ask')(kind, code, path, line, column)
    const before = code.split('\n')[line - 1].slice(0, column)
    if (kind === 'complete' && MODULE_NAME.test(before)) {
      answer = [...new Set([...answer, ...importableModules(python.pyodide)])]
    }
    self.postMessage({ id, answer })
  }
  // Package downloads must not hold up unrelated questions. The current
  // answer uses packages already present; later ones can use the new imports.
  if (opened) {
    generation++
    stopWarmUp()
  }
  const current = generation
  loadImports(python, code)
    .then(loaded => {
      if (
        current !== generation ||
        (!opened && !loaded) ||
        code.length > 20_000
      )
        return
      stopWarmUp()
      warmUp = python.jedi.get('warm_up')(code)
      timer = setTimeout(warmUpNext)
    })
    .catch(() => {}) // Incomplete code can also fail to parse.
}

let generation = 0
let warmUp = null
let timer

function stopWarmUp() {
  clearTimeout(timer)
  warmUp?.destroy()
  warmUp = null
}

function warmUpNext() {
  try {
    if (warmUp.next().done) stopWarmUp()
    else timer = setTimeout(warmUpNext)
  } catch {
    stopWarmUp()
  }
}

self.addEventListener('message', ({ data }) => {
  handle(data).catch(err => {
    // Jedi fails on some code; that only costs this one answer
    self.postMessage({ id: data.id, error: String(err?.message ?? err) })
  })
})
