import Path from 'node:path'
import SafePath from '../../../../app/src/Features/Project/SafePath.mjs'
import { parseReq, z } from '../../../../app/src/infrastructure/Validation.mjs'
import OpenInOverleafError from './OpenInOverleafError.mjs'

const list = z
  .union([z.string(), z.array(z.string())])
  .transform(value => (Array.isArray(value) ? value : [value]))
const fields = z.object({
  snip: z.string().min(1).optional(),
  encoded_snip: z.string().min(1).optional(),
  snip_uri: list.optional(),
  snip_name: list.optional(),
  zip_uri: z.string().trim().min(1).optional(),
  engine: z
    .enum(['latex_dvipdf', 'pdflatex', 'xelatex', 'lualatex'])
    .optional(),
  main_document: z.string().trim().min(1).max(1024).optional(),
  name: z.string().trim().min(1).max(150).optional(),
  project_name: z.string().trim().min(1).max(150).optional(),
  resume: z.uuid().optional(),
  _csrf: z.string().optional(),
})
const schema = z.object({ query: fields, body: fields.optional() })
const MAX_FILES = 50

function invalid() {
  throw new OpenInOverleafError('invalid_input')
}

// URL parsing is local: only a confirmed import may resolve a hostname.
export function parseUrl(value) {
  if (!value.trim()) invalid()
  let url
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`
    )
  } catch {
    throw new OpenInOverleafError('invalid_url', { url: '—' })
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new OpenInOverleafError('invalid_url', { url: url.hostname || '—' })
  }
  return url
}

function fileInfo(raw, name, index) {
  const url = raw.trim()
  const parsed = /^data:/i.test(url) ? null : parseUrl(url)
  if (name == null && parsed && !parsed.pathname.endsWith('/')) {
    try {
      name = decodeURIComponent(Path.posix.basename(parsed.pathname))
    } catch {
      invalid()
    }
  }
  name = name?.trim() ?? (index === 0 ? 'main.tex' : `snippet-${index + 1}.tex`)
  if (
    !name ||
    name.length > 150 ||
    !SafePath.isCleanFilename(name) ||
    SafePath.isBlockedFilename(name)
  )
    invalid()
  return { name, url, host: parsed?.hostname ?? null }
}

export function parseParams(req) {
  const { query, body = {} } = parseReq(req, schema)
  if (Object.keys(body).some(key => Object.hasOwn(query, key))) invalid()
  const src = { ...query, ...body }
  if (src.resume) {
    if (req.method !== 'GET' || Object.keys(src).length !== 1) invalid()
    return { resume: src.resume }
  }
  const inputs = [src.snip, src.encoded_snip, src.snip_uri, src.zip_uri].filter(
    v => v != null
  )
  if (!inputs.length) throw new OpenInOverleafError('no_content')
  if (inputs.length !== 1 || (src.name && src.project_name)) invalid()
  if (src.main_document && !SafePath.isCleanPath(src.main_document)) invalid()
  let snippet = src.snip
  if (src.encoded_snip) {
    try {
      snippet = decodeURIComponent(src.encoded_snip.replace(/\+/g, ' '))
    } catch {
      invalid()
    }
  }
  const urls = src.zip_uri ? [src.zip_uri] : (src.snip_uri ?? [])
  if (urls.length > MAX_FILES)
    throw new OpenInOverleafError('too_many_files', { max: MAX_FILES })
  if (!snippet && urls.length === 0) invalid()
  if (src.snip_name && (!src.snip_uri || src.snip_name.length !== urls.length))
    invalid()
  const files = urls.map((url, i) => fileInfo(url, src.snip_name?.[i], i))
  if (new Set(files.map(file => file.name.toLowerCase())).size !== files.length)
    invalid()
  return {
    snippet,
    files,
    source: src.zip_uri ? 'zip_uri' : files.length ? 'snip_uri' : 'snip',
    engine: src.engine,
    mainDocument: src.main_document,
    projectName: src.name || src.project_name,
    csrf: body._csrf,
  }
}
