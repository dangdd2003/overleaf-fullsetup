import { fileURLToPath } from 'node:url'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import { hasAccess } from './PythonRunnerAccess.mjs'

const workerPath = name =>
  fileURLToPath(new URL(`../worker/${name}`, import.meta.url))

/**
 * The workers run on this site's origin, so without limits a script written by
 * one collaborator could call the API as whoever presses Run. This policy lets
 * a worker load the Pyodide files and nothing else: no API, no internet.
 */
export function workerPolicy(host) {
  const pyodide = `${host}/js/libs/pyodide/`
  return [
    "default-src 'none'",
    "worker-src 'none'",
    `script-src 'unsafe-eval' 'wasm-unsafe-eval' ${pyodide}`,
    `connect-src ${pyodide}`,
  ].join('; ')
}

async function getAccess(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  res.json({ allowed: await hasAccess(userId) })
}

async function sendWorker(name, req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  if (!(await hasAccess(userId))) {
    return res.status(403).json({
      code: 'python_runner_unavailable',
      message: 'the Python runner is not available for this account',
    })
  }
  // The page sends its own host: nginx drops the port from the Host header
  const { host } = req.query
  if (typeof host !== 'string' || !/^[a-z0-9.-]+(:\d+)?$/i.test(host)) {
    return res.status(400).json({ message: 'invalid host' })
  }
  res.set('Content-Security-Policy', workerPolicy(host))
  res.set('Cache-Control', 'private, no-cache')
  res.sendFile(workerPath(name), { cacheControl: false })
}

const getWorker = (req, res) => sendWorker('python-worker.js', req, res)
const getJediWorker = (req, res) => sendWorker('jedi-worker.js', req, res)

export default { getAccess, getWorker, getJediWorker }
