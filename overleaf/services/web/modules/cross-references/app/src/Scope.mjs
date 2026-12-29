// What a name in a document means, and which other files can mean the same.
import { occurrencesOf } from '../../shared/latex-scanner.mjs'
import { languageOf } from '../../shared/scanner.mjs'
import { resolvePath, sharesNames, toPath } from './ProjectIndex.mjs'

/**
 * Follows the imports of Typst files. A name is defined in one file, and other
 * files only get it by importing it. `leftBehind` is a rename that skipped some
 * files: what they still import by the old name has the new one already.
 */
export function createResolver(index, leftBehind) {
  const byPath = new Map()
  for (const entry of index.docs.values()) {
    if (entry.language === 'typst') byPath.set(toPath(entry.path), entry)
  }
  const files = new Map()
  const fileAt = (from, path) => {
    if (!files.has(from)) files.set(from, new Map())
    const known = files.get(from)
    if (!known.has(path)) {
      known.set(path, byPath.get(resolvePath(from.path, path)))
    }
    return known.get(path)
  }

  const known = new Map()
  /**
   * What importing `name` from a file gives: where it is defined, the file that
   * it stands for, or null when it belongs to Typst or a package.
   */
  const nameIn = (entry, name) => {
    const key = `${entry.docId}:${name}`
    if (!known.has(key)) {
      // For files that import each other
      known.set(key, null)
      known.set(key, find(entry, name))
    }
    return known.get(key)
  }
  const find = (entry, name) => {
    const item = entry.importedNames.get(name)
    const file = item && fileAt(entry, item.path)
    if (entry.names.macro.has(name)) return { docId: entry.docId, name, file }
    if (item?.isFile) return file ? { file } : null
    if (item) return file ? nameIn(file, name) : null
    for (const path of entry.stars.toReversed()) {
      const from = fileAt(entry, path)
      const found = from && nameIn(from, name)
      if (found) return found
    }
    return leftBehind?.from === name && entry.names.macro.has(leftBehind.to)
      ? { docId: entry.docId, name }
      : null
  }

  /** The same for a use in a document; undefined when it can't be told. */
  const meaningOf = (entry, use) => {
    const { name, binding, stars } = use
    const isSame =
      !use.of &&
      last?.entry === entry &&
      last.name === name &&
      last.binding === binding &&
      last.stars === stars
    if (isSame) return last.meaning
    const meaning = findMeaning(entry, use)
    // A name is mostly used many times in a row
    if (!use.of) last = { entry, name, binding, stars, meaning }
    return meaning
  }
  let last
  const findMeaning = (entry, { name, binding, stars, of }) => {
    if (of) {
      const file = meaningOf(entry, of)?.file
      return file && (nameIn(file, name) ?? undefined)
    }
    for (let star = stars; star; star = star.next) {
      if (binding && star.at < binding.at) break
      const from = fileAt(entry, star.path)
      const found = from && nameIn(from, name)
      if (found) return found
    }
    const file = binding?.path && fileAt(entry, binding.path)
    switch (binding?.kind) {
      case 'own':
        return { docId: entry.docId, name, file }
      case 'import':
        return file ? (nameIn(file, name) ?? undefined) : undefined
      case 'field':
        return meaningOf(entry, binding.use)
      case 'module':
        return file && { file }
      case 'local':
        return undefined
      default:
        return null
    }
  }

  return { fileAt, meaningOf, nameIn }
}

/**
 * The places of a name that is written in the document `docId`. `module` is
 * the file that a Typst name is imported from there. Gives the `type` of the
 * name, whether a file `includes` it, and how to `find` it in a scanned file.
 */
export function scopeOf(
  index,
  { type, name, docId, module },
  leftBehind = undefined
) {
  const language = index.docs.get(docId)?.language ?? 'latex'
  const all = [...index.docs.values(), ...index.files]
  const typst = [...index.docs.values()].filter(
    entry => entry.language === 'typst'
  )
  const isLabel = typst.some(
    entry => entry.names.label.has(name) || entry.hiddenLabels.has(name)
  )
  const isKeyOf = entry => entry.names.citation.has(name)

  if (language === 'typst' && type === 'macro') {
    const resolver = createResolver(index, leftBehind)
    const entry = index.docs.get(docId)
    const from = module === undefined ? entry : resolver.fileAt(entry, module)
    const target = from ? resolver.nameIn(from, name) : null
    return {
      type,
      language,
      target,
      includes: path => languageOf(path) === 'typst',
      /** Whether a file is given to something, such as `let lib = utils`. */
      hasModuleValue(result, docId) {
        const entry = index.docs.get(docId)
        return [...result.moduleValues.values()].some(
          use => entry && resolver.meaningOf(entry, use)?.file
        )
      },
      find(result, docId) {
        const entry = index.docs.get(docId)
        if (!entry) return []
        return result.macroUses.filter(use => {
          if (use.name !== name) return false
          const meaning = resolver.meaningOf(entry, use)
          if (!target || !meaning) return meaning === target
          return meaning.docId !== undefined && meaning.docId === target.docId
        })
      },
    }
  }

  if (language === 'typst' && type === 'label' && !isLabel) {
    // An @name can be either
    const isKey = all.some(
      entry => sharesNames(entry, 'citation', language) && isKeyOf(entry)
    )
    if (isKey) type = 'citation'
  }
  const isShared =
    type === 'citation' &&
    all.some(entry => entry.language === 'bib' && isKeyOf(entry))
  return {
    type,
    language,
    includes(path) {
      const file = { language: languageOf(path) }
      // LaTeX has nothing to do with a YAML file, whatever keys it holds
      if (file.language === 'hayagriva' && language !== 'typst') return false
      return isShared || sharesNames(file, type, language)
    },
    find(result) {
      const found = occurrencesOf(result, type, name)
      return type === 'citation' && isLabel
        ? found.filter(({ either }) => !either)
        : found
    },
  }
}
