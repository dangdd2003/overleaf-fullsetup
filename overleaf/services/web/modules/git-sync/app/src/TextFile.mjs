// app/src/TextFile.mjs: reading and writing text files that come from a git repository
import fs from 'node:fs/promises'
import Settings from '@overleaf/settings'
import FileTypeManager from '../../../../app/src/Features/Uploads/FileTypeManager.mjs'

/**
 * The text of a file, decoded the way an upload is, or null when a doc cannot
 * hold it (too long, or not text). Such a file is stored as a binary file.
 */
export async function readText(fsPath) {
  const bytes = await fs.readFile(fsPath)
  const text = bytes.toString(FileTypeManager.detectEncoding(bytes))
  if (text.length >= Settings.max_doc_length || text.includes('\0')) return null
  return text
}

/** The lines of a text file as a doc holds them. */
export function splitLines(text) {
  return text.split(/\r\n|\n|\r/)
}

/**
 * The bytes to write for a doc. A file that is already in the repository and has
 * the same text is left as it is, so a push does not rewrite files nobody edited.
 * An edited one keeps its encoding, when that can hold the text, its CRLFs and
 * its final newline. A doc may lack that newline: earlier versions dropped it.
 */
export async function encodeLike(existingPath, lines) {
  const existing = await fs.readFile(existingPath).catch(err => {
    if (err.code === 'ENOENT') return null
    throw err
  })
  if (!existing) return Buffer.from(lines.join('\n'))
  const encoding = FileTypeManager.detectEncoding(existing)
  const old = existing.toString(encoding)
  const oldText = splitLines(old).join('\n')
  let text = lines.join('\n')
  if (oldText.endsWith('\n') && !text.endsWith('\n')) text += '\n'
  if (text === oldText || `${text}\n` === oldText) return existing
  if (/\r\n/.test(old) && !/(^|[^\r])\n/.test(old)) text = text.replaceAll('\n', '\r\n')
  const bytes = Buffer.from(text, encoding)
  return bytes.toString(encoding) === text ? bytes : Buffer.from(text)
}
