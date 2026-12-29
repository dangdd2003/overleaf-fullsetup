// Finds every place where a label, citation key or macro is written.
import { definitionsOf, lineCounter } from '../../shared/latex-scanner.mjs'
import { scan } from '../../shared/scanner.mjs'
import {
  getIndex,
  makePause,
  readDocs,
  readFile,
  toPath,
} from './ProjectIndex.mjs'
import { clip, clipStart } from './Rename.mjs'
import { scopeOf } from './Scope.mjs'

const MAX_USAGES = 1000

/** How often a name is in a text, and the first `room` places. */
function usagesIn({ text, path, docId }, scope, name, wrappers, room) {
  const macros = scope.type === 'macro' ? new Set([name]) : undefined
  const result = scan(text, path, { macros, wrappers })
  const found = scope.find(result, docId)
  if (found.length === 0) return { count: 0, usages: [] }
  const definitions = new Set(
    definitionsOf(result, scope.type)
      .filter(def => def.name === name)
      .map(def => def.start)
  )
  const at = lineCounter(text)
  // Many can be on one long line, which is read once
  let current = 0
  let whole = ''
  const usages = found.slice(0, room).map(({ start }) => {
    const { line, column } = at(start)
    if (line !== current) {
      const from = start - column
      const end = text.indexOf('\n', from)
      whole = text.slice(from, end < 0 ? text.length : end)
      current = line
    }
    return {
      line,
      column,
      text: clip(whole, column),
      // Where the name is in the text that is shown
      offset: column - clipStart(whole, column),
      isDefinition: definitions.has(start),
    }
  })
  return { count: found.length, usages }
}

/** `docId` and `module` tell what the name is, see `findTarget`. */
export async function findUsages(projectId, type, name, docId, module) {
  const index = await getIndex(projectId, { force: true })
  const scope = scopeOf(index, { type, name, docId, module })
  const files = []
  // Long lists are cut, but counted
  let total = 0
  let fileCount = 0
  let room = MAX_USAGES
  const pause = makePause()
  const add = doc => {
    const { wrappers } = index
    const { count, usages } = usagesIn(doc, scope, name, wrappers, room)
    if (!count) return
    total += count
    fileCount++
    room -= usages.length
    if (usages.length) files.push({ path: toPath(doc.path), usages })
  }
  for (const { docId, path, lines } of await readDocs(projectId)) {
    if (!scope.includes(path)) continue
    add({ docId, path, text: lines.join('\n') })
    await pause()
  }
  for (const { path, hash, names } of index.files) {
    if (scope.includes(path) && names[scope.type].has(name)) {
      add({ path, text: (await readFile(projectId, hash)) ?? '' })
    }
  }
  return { files, total, fileCount }
}
