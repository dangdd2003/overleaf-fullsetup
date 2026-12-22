import init, { PositionEncoding, Workspace } from '@astral-sh/ruff-wasm-web'
import { lineChanges } from './line-changes'

// Ruff's default rules, without the import order rule (I001): formatting
// doesn't sort imports, so its warning could not be cleared from the editor
const settings = { lint: { ignore: ['I001'] } }

const workspace = init().then(
  () => new Workspace(settings, PositionEncoding.Utf16)
)

workspace.then(
  () => self.postMessage({ ready: true }),
  error => self.postMessage({ failed: String(error) })
)

self.addEventListener('message', async ({ data: { id, kind, code } }) => {
  try {
    const ruff = await workspace
    const answer =
      kind === 'format'
        ? lineChanges(code, ruff.format(code))
        : ruff.check(code)
    self.postMessage({ id, answer })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
})
