import pyodide from 'pyodide/package.json'

// The backend serves both workers with a restrictive CSP. The bundled version
// selects the matching runtime before the browser requests even the loader.
export function createPythonWorker(name: 'worker' | 'jedi-worker') {
  const query = new URLSearchParams({
    host: window.location.host,
    version: pyodide.version,
  })
  return new Worker(`/python-runner/${name}.js?${query}`, { type: 'module' })
}
