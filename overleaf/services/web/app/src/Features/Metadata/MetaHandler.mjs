import ProjectEntityHandler from '../Project/ProjectEntityHandler.mjs'
import DocumentUpdaterHandler from '../DocumentUpdater/DocumentUpdaterHandler.mjs'
import packageMapping from './packageMapping.mjs'
import { callbackify } from '@overleaf/promise-utils'

/** @typedef {{
 *   labels: string[]
 *   packages: Record<string, Record<string, any>>,
 *   packageNames: string[],
 *   documentClass: string | null,
 *   definitions?: string[]
 * }} DocMeta
 */

const LABEL_RE = /\\label{(.{0,80}?)}/g
const LABEL_OPTION_RE = /\blabel={?(.{0,80}?)[\s},\]]/g
const PACKAGE_RE = /^\\usepackage(?:\[.{0,80}?])?{(.{0,80}?)}/g
const REQ_PACKAGE_RE = /^\\RequirePackage(?:\[.{0,80}?])?{(.{0,80}?)}/g
const TYPST_LABEL_RE = /<([\p{L}\p{N}_\-.:]{1,80})>/gu
// Escapes, links, comments, raw text and strings: a label in them is only text.
// In text, a quote is only a quote.
const TYPST_NO_LABELS_RE =
  /\\[^]|https?:\/\/[^\s\])<"]*|\/\/.*|\/\*[^]*?(?:\*\/|$)|(`{3,})[^]*?(?:\1|$)|`[^`]*`?|(?<=[#(,:=+{]\s*)"(?:\\.|[^"\\\n])*"/g
// What other files can import. Lines that are not indented are at the top level.
const TYPST_LET_RE =
  /^#let[ \t]+([\p{L}_][\p{L}\p{N}_-]{0,79}(?![\p{L}\p{N}_-]))?(\()?/gmu
const TYPST_PARAM_RE =
  /^\s*(?:\.\.\s*)?([\p{L}_][\p{L}\p{N}_-]{0,79})\s*(:\s*([\p{L}_][\p{L}\p{N}_-]{0,79})?)?/u
const TYPST_MAX_DEFINITIONS_LENGTH = 20000
const DOCUMENT_CLASS_RE = /^\\documentclass(?:\[.{0,80}?])?{(.{0,80}?)}/

/**
 * @param {string[]} lines
 * @param {string} name
 * @return {Promise<DocMeta>}
 */
async function extractMetaFromDoc(lines, name) {
  /** @type {DocMeta} */
  const docMeta = {
    labels: [],
    packages: {},
    packageNames: [],
    documentClass: null,
  }

  if (/\.typ$/i.test(name)) {
    const text = lines.join('\n').replace(TYPST_NO_LABELS_RE, ' ')
    docMeta.labels.push(...lineMatches(TYPST_LABEL_RE, text))
    docMeta.definitions = extractTypstDefinitions(text)
    return docMeta
  }

  for (const rawLine of lines) {
    const line = getNonCommentedContent(rawLine)

    for (const label of lineMatches(LABEL_RE, line)) {
      docMeta.labels.push(label)
    }

    for (const label of lineMatches(LABEL_OPTION_RE, line)) {
      docMeta.labels.push(label)
    }

    for (const pkg of lineMatches(PACKAGE_RE, line, ',')) {
      docMeta.packageNames.push(pkg)
    }

    for (const pkg of lineMatches(REQ_PACKAGE_RE, line, ',')) {
      docMeta.packageNames.push(pkg)
    }

    if (docMeta.documentClass == null) {
      const match = line.match(DOCUMENT_CLASS_RE)
      if (match != null) {
        docMeta.documentClass = match[1]
      }
    }
  }

  for (const packageName of docMeta.packageNames) {
    if (packageMapping[packageName]) {
      docMeta.packages[packageName] = packageMapping[packageName]
    }
  }

  return docMeta
}

/**
 * The variables and functions of a Typst file, as `title` and
 * `note(body,title:)`, where a colon follows the arguments given by name.
 *
 * @param {string} text
 * @return {string[]}
 */
function extractTypstDefinitions(text) {
  const definitions = []
  let length = 0
  let match
  TYPST_LET_RE.lastIndex = 0
  while (
    length < TYPST_MAX_DEFINITIONS_LENGTH &&
    (match = TYPST_LET_RE.exec(text))
  ) {
    const [, name, bracket] = match
    const parts = bracket ? readTypstList(text, TYPST_LET_RE.lastIndex) : []
    const params = parts.map(part => part.match(TYPST_PARAM_RE)).filter(Boolean)
    const found = !name
      ? params.map(([, key, , variable]) => variable ?? key)
      : bracket
        ? [
            `${name}(${params.map(([, key, colon]) => (colon ? `${key}:` : key))})`,
          ]
        : [name]
    for (const definition of found) {
      if (definition === '_') continue
      definitions.push(definition)
      length += definition.length
    }
  }
  return definitions
}

/**
 * The parts between the commas of a list that is open at `start`.
 *
 * @param {string} text
 * @param {number} start
 * @return {string[]}
 */
function readTypstList(text, start) {
  const parts = []
  let depth = 0
  let from = start
  for (let index = start; index < text.length && parts.length < 50; index++) {
    const char = text[index]
    if ('([{'.includes(char)) {
      depth++
    } else if (')]}'.includes(char) && depth-- === 0) {
      parts.push(text.slice(from, index))
      break
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(from, index))
      from = index + 1
    } else if (char === '\n' && text.startsWith('#let', index + 1)) {
      // the list is not closed yet
      break
    }
  }
  return parts
}

/**
 *
 * @param {RegExp} matchRe
 * @param {string} line
 * @param {string} [separator]
 * @return {Generator<string>}
 */
function* lineMatches(matchRe, line, separator) {
  let match
  while ((match = matchRe.exec(line))) {
    const matched = match[1].trim()

    if (matched) {
      if (separator) {
        const items = matched
          .split(',')
          .map(item => item.trim())
          .filter(Boolean)

        for (const item of items) {
          yield item
        }
      } else {
        yield matched
      }
    }
  }
}

/**
 * @param {Record<{ lines: string[] }, any>} projectDocs
 * @return {Promise<{}>}
 */
async function extractMetaFromProjectDocs(projectDocs) {
  const projectMeta = {}
  for (const doc of Object.values(projectDocs)) {
    projectMeta[doc._id] = await extractMetaFromDoc(doc.lines, doc.name)
  }
  return projectMeta
}

/**
 * Trims comment content from line
 * @param {string} rawLine
 * @returns {string}
 */
function getNonCommentedContent(rawLine) {
  return rawLine.replace(/(^|[^\\])%.*/, '$1')
}

async function getAllMetaForProject(projectId) {
  await DocumentUpdaterHandler.promises.flushProjectToMongo(projectId)

  const docs = await ProjectEntityHandler.promises.getAllDocs(projectId)

  return await extractMetaFromProjectDocs(docs)
}

async function getMetaForDoc(projectId, docId) {
  await DocumentUpdaterHandler.promises.flushDocToMongo(projectId, docId)

  const { lines } = await ProjectEntityHandler.promises.getDoc(projectId, docId)
  const path =
    await ProjectEntityHandler.promises.getDocPathByProjectIdAndDocId(
      projectId,
      docId
    )

  return await extractMetaFromDoc(lines, path)
}

export default {
  promises: {
    getAllMetaForProject,
    getMetaForDoc,
  },
  getAllMetaForProject: callbackify(getAllMetaForProject),
  getMetaForDoc: callbackify(getMetaForDoc),
}
