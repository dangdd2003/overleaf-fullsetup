import { ObjectId, db } from '../../../../app/src/infrastructure/mongodb.mjs'
import { BIBTEX_CITATION_KEY_REGEX } from '../../../../shared/bibtex/bibtex-identifier.mts'
import { BibtexNameList } from '../../../../shared/bibtex/bibtex-name.mts'
import { latexToUnicode } from '../../../../shared/bibtex/latex-to-unicode.mts'
import { foldLetters, foldedPattern } from '../../shared/fold-letters.mts'
import { generateCitationKey } from '../../shared/generated-key.mts'
import { parseBibtex, toBibtex } from './BibtexCodec.mjs'
import { getUsedBytes } from './LibraryModels.mjs'
import { matchTokensOf } from './MatchTokens.mjs'

export { pickAvailableKey } from '../../shared/generated-key.mts'

// BibTeX counts every brace, escaped or not, to find where a value ends
function hasBalancedBraces(value) {
  let depth = 0
  for (const char of value) {
    if (char === '{') depth++
    else if (char === '}' && --depth < 0) return false
  }
  return depth === 0
}

export const MAX_DOIS_PER_REQUEST = 20
const MAX_DOI_RESPONSE_BYTES = 64 * 1024
const DOI_TIMEOUT_MS = 10_000
// doi.org redirects a BibTeX request to the DOI's registration agency. Any
// other target is a landing page or an arbitrary host, and is not fetched.
const DOI_AGENCY_HOSTS = [
  'api.crossref.org',
  'data.crossref.org',
  'data.crosscite.org',
  'data.datacite.org',
  'data.medra.org',
]
const DOI_PATTERN = /^10\.\d{4,9}\/[^\s]+$/
const ENTRY_TYPE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/i

// What only the searches in Mongo use, and no reader shows
const WITHOUT_INDEXES = { projection: { searchText: 0, matchTokens: 0 } }

export class LibraryError extends Error {
  constructor(code, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}

function objectIds(ids) {
  if (!ids.every(id => ObjectId.isValid(id))) {
    throw new LibraryError('not_found', 404)
  }
  return ids.map(id => new ObjectId(String(id)))
}

/** The year, from biblatex's date when there is no year field. */
export function yearOf(fields) {
  return (
    String(fields.year ?? '').trim() ||
    (/^\d{4}/.exec(String(fields.date ?? '').trim())?.[0] ?? '')
  )
}

function ownerOf(userId) {
  return { userId: new ObjectId(String(userId)) }
}

export function fieldsToRecord(fields) {
  return Object.fromEntries(fields.map(({ name, value }) => [name, value]))
}

function serialize(doc) {
  return {
    id: String(doc._id),
    source: doc.sources?.zotero ? 'zotero' : doc.sources?.mendeley ? 'mendeley' : 'manual',
    type: doc.type,
    key: doc.key,
    fields: fieldsToRecord(doc.fields),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.trashedAt && { trashedAt: doc.trashedAt }),
  }
}

/** Accents, case and LaTeX markup do not count when matching a search. */
export function normalizeForSearch(text) {
  return foldLetters(latexToUnicode(String(text ?? '')))
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[{}\\]/g, '')
    .toLowerCase()
}

/** What a search matches: key, author, title, journal and year. */
export function searchTextOf(key, fields) {
  return normalizeForSearch(
    [
      key,
      fields.author ?? fields.editor,
      fields.title,
      fields.journal ?? fields.journaltitle,
      yearOf(fields),
    ].join(' ')
  ).slice(0, 2000)
}

/** A key from elsewhere, without the characters BibTeX does not allow. */
export const cleanKey = key =>
  [...String(key ?? '')]
    .filter(char => BIBTEX_CITATION_KEY_REGEX.test(char))
    .join('')
    .slice(0, 200)

function validateEntry({ type, key, fields }) {
  if (typeof type !== 'string' || !ENTRY_TYPE_PATTERN.test(type)) {
    throw new LibraryError('invalid_entry')
  }
  if (typeof key !== 'string' || (key !== '' && !BIBTEX_CITATION_KEY_REGEX.test(key))) {
    throw new LibraryError('invalid_key')
  }
  const list = Array.isArray(fields)
    ? fields
    : Object.entries(fields ?? {}).map(([name, value]) => ({ name, value }))
  for (const { name, value } of list) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(name)) {
      throw new LibraryError('invalid_entry')
    }
    if (typeof value !== 'string' || !hasBalancedBraces(value)) {
      throw new LibraryError('invalid_entry')
    }
  }
  return {
    type: type.toLowerCase(),
    key,
    fields: list
      .filter(({ value }) => value.trim() !== '')
      .map(({ name, value }) => ({ name: name.toLowerCase(), value })),
  }
}

function sizeOf(entry) {
  return Buffer.byteLength(toBibtex(entry), 'utf8')
}

/**
 * The key of an entry with no key, as Overleaf makes it: the first author's
 * surname without accents or punctuation, then the year ("LeCun2015").
 * "unknown2015" with no author, the surname alone with no year.
 */
export function baseCitationKey(fields) {
  const first = new BibtexNameList(fields.author ?? '').names[0]
  const surname = first
    ? foldLetters(first.toLast()).replace(/[^A-Za-z0-9]/g, '')
    : ''
  const year =
    /\b\d{4}\b/.exec(String(fields.year ?? '').trim())?.[0] ??
    /\b\d{4}\b/.exec(String(fields.date ?? '').trim())?.[0] ??
    ''
  if (!year) return surname
  return (surname || 'unknown') + year
}

async function takenKeys(userId, { exceptId } = {}) {
  const docs = await db.libraryReferences
    .find(
      {
        ...ownerOf(userId),
        trashedAt: { $exists: false },
        ...(exceptId && { _id: { $ne: new ObjectId(String(exceptId)) } }),
      },
      { projection: { key: 1 } }
    )
    .toArray()
  return new Set(docs.map(doc => doc.key))
}

export async function getTakenKeys(userId) {
  return [...(await takenKeys(userId))]
}

/**
 * A key that was given is kept, even when another entry has it: duplicates
 * are only warned about, as in the .bib editor. A blank key is generated.
 */
function resolveKey(entry, taken) {
  if (entry.key) return entry.key
  const fields = fieldsToRecord(entry.fields)
  return generateCitationKey(baseCitationKey(fields), entry.type, fields, taken)
}

// One write at a time per user, in all web processes, so that two at once
// cannot both be let in under the Library size or be given the same key
async function withUserWriteLock(userId, fn) {
  // Loaded here, not at import: importing it opens a Redis client
  const { default: LockManager } = await import(
    '../../../../app/src/infrastructure/LockManager.mjs'
  )
  return await LockManager.promises.runWithLock('library-write', String(userId), fn)
}

/** Only a write that adds data is checked, so a full Library can still shrink. */
async function assertRoom(userId, limitBytes, extraBytes) {
  if (extraBytes <= 0) return
  const used = await getUsedBytes(userId)
  if (used + extraBytes > limitBytes) {
    throw new LibraryError('library_size_limit_reached', 409)
  }
}

/** The entries, with the bytes used outside the trash. */
export async function listEntries(userId, { trashed = false } = {}) {
  const filter = trashed
    ? { ...ownerOf(userId), trashedAt: { $exists: true } }
    : { ...ownerOf(userId), trashedAt: { $exists: false } }
  const sort = trashed ? { trashedAt: -1, _id: -1 } : { updatedAt: -1, _id: -1 }
  const docs = await db.libraryReferences
    .find(filter, WITHOUT_INDEXES)
    .sort(sort)
    .toArray()
  return {
    entries: docs.map(serialize),
    usedBytes: trashed
      ? await getUsedBytes(userId)
      : docs.reduce((sum, doc) => sum + (doc.size ?? 0), 0),
  }
}

export async function countTrashed(userId) {
  return await db.libraryReferences.countDocuments({
    ...ownerOf(userId),
    trashedAt: { $exists: true },
  })
}

/** Adds manual entries. The caller passes the Library size. */
export async function addEntries(userId, rawEntries, { limitBytes }) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new LibraryError('invalid_entry')
  }
  const prepared = rawEntries.map(raw => {
    const entry = validateEntry({ ...raw, key: cleanKey(raw?.key) })
    return { entry, size: sizeOf(entry) }
  })
  const incoming = prepared.reduce((sum, { size }) => sum + size, 0)
  return await withUserWriteLock(userId, async () => {
    await assertRoom(userId, limitBytes, incoming)

    const taken = await takenKeys(userId)
    const now = new Date()
    const docs = prepared.map(({ entry, size }) => {
      const key = resolveKey(entry, taken)
      taken.add(key)
      return {
        userId: new ObjectId(String(userId)),
        type: entry.type,
        key,
        fields: entry.fields,
        searchText: searchTextOf(key, fieldsToRecord(entry.fields)),
        matchTokens: matchTokensOf(fieldsToRecord(entry.fields)),
        sources: {},
        size,
        createdAt: now,
        updatedAt: now,
      }
    })
    const { insertedIds } = await db.libraryReferences.insertMany(docs)
    const idList = Object.values(insertedIds)
    if ((await getUsedBytes(userId)) > limitBytes) {
      await db.libraryReferences.deleteMany({ _id: { $in: idList } })
      throw new LibraryError('library_size_limit_reached', 409)
    }
    return idList.map((id, i) => serialize({ ...docs[i], _id: id }))
  })
}

async function loadOwned(userId, ids) {
  const docs = await db.libraryReferences
    .find({
      ...ownerOf(userId),
      _id: { $in: objectIds(ids) },
    })
    .toArray()
  if (docs.length !== new Set(ids.map(String)).size) {
    throw new LibraryError('not_found', 404)
  }
  return docs
}

/** Edits a manual entry. Synced entries are read-only. */
export async function updateEntry(userId, id, raw, { limitBytes }) {
  const entry = validateEntry(raw)
  const size = sizeOf(entry)
  return await withUserWriteLock(userId, async () => {
    const [doc] = await loadOwned(userId, [id])
    if (doc.sources && Object.keys(doc.sources).length > 0) {
      throw new LibraryError('read_only', 403)
    }
    const delta = size - (doc.size ?? 0)
    await assertRoom(userId, limitBytes, Math.max(0, delta))
    const key = entry.key || resolveKey(entry, await takenKeys(userId, { exceptId: id }))
    const updatedAt = new Date()
    await db.libraryReferences.updateOne(
      { _id: doc._id },
      {
        $set: {
          type: entry.type,
          key,
          fields: entry.fields,
          searchText: searchTextOf(key, fieldsToRecord(entry.fields)),
          matchTokens: matchTokensOf(fieldsToRecord(entry.fields)),
          size,
          updatedAt,
        },
      }
    )
    if (delta > 0 && (await getUsedBytes(userId)) > limitBytes) {
      await db.libraryReferences.updateOne(
        { _id: doc._id },
        {
          $set: {
            type: doc.type,
            key: doc.key,
            fields: doc.fields,
            searchText: doc.searchText,
            matchTokens: doc.matchTokens,
            size: doc.size,
            updatedAt: doc.updatedAt,
          },
        }
      )
      throw new LibraryError('library_size_limit_reached', 409)
    }
    return serialize({ ...doc, type: entry.type, key, fields: entry.fields, updatedAt })
  })
}

function writable(docs) {
  if (docs.some(doc => doc.sources && Object.keys(doc.sources).length > 0)) {
    throw new LibraryError('read_only', 403)
  }
}

export async function trashEntries(userId, ids) {
  const docs = await loadOwned(userId, ids)
  writable(docs)
  const { modifiedCount } = await db.libraryReferences.updateMany(
    { _id: { $in: docs.map(doc => doc._id) } },
    { $set: { trashedAt: new Date() } }
  )
  return { trashed: modifiedCount }
}

export async function restoreEntries(userId, ids, { limitBytes }) {
  return await withUserWriteLock(userId, async () => {
    const docs = await loadOwned(userId, ids)
    const bytes = docs.reduce((sum, doc) => sum + (doc.size ?? 0), 0)
    await assertRoom(userId, limitBytes, bytes)
    const previousTrashedAt = docs.filter(doc => doc.trashedAt)
    // Keys stay as they were, even when another entry has one since
    await db.libraryReferences.updateMany(
      { _id: { $in: docs.map(doc => doc._id) } },
      { $unset: { trashedAt: '' } }
    )
    if (previousTrashedAt.length > 0 && (await getUsedBytes(userId)) > limitBytes) {
      await Promise.all(
        previousTrashedAt.map(doc =>
          db.libraryReferences.updateOne(
            { _id: doc._id },
            { $set: { trashedAt: doc.trashedAt } }
          )
        )
      )
      throw new LibraryError('library_size_limit_reached', 409)
    }
    return { restored: docs.length }
  })
}

export async function deleteEntries(userId, ids) {
  const docs = await loadOwned(userId, ids)
  writable(docs)
  if (docs.some(doc => !doc.trashedAt)) throw new LibraryError('not_in_trash')
  const { deletedCount } = await db.libraryReferences.deleteMany({
    _id: { $in: docs.map(doc => doc._id) },
  })
  return { deleted: deletedCount }
}

export async function exportBibtex(userId, ids) {
  const filter = ids?.length
    ? { ...ownerOf(userId), _id: { $in: objectIds(ids) } }
    : { ...ownerOf(userId), trashedAt: { $exists: false } }
  const docs = await db.libraryReferences
    .find(filter, WITHOUT_INDEXES)
    .sort({ key: 1 })
    .toArray()
  return {
    // One reference is saved under its key, several together in one file
    fileName:
      ids?.length === 1 && docs.length === 1
        ? `${docs[0].key.replace(/[^\w.+-]/g, '-')}.bib`
        : 'references.bib',
    text: docs
      .map(({ type, key, fields }) => toBibtex({ type, key, fields }))
      .join('\n'),
  }
}

/** What a list of search results shows; getEntry has the rest. */
function hitOf(doc) {
  const fields = fieldsToRecord(doc.fields)
  return {
    source: 'library',
    id: String(doc._id),
    key: doc.key,
    fields: {
      title: fields.title ?? '',
      author: fields.author ?? fields.editor ?? '',
      journal: fields.journal ?? fields.journaltitle ?? '',
      year: yearOf(fields),
      doi: fields.doi ?? '',
    },
  }
}

export async function getEntry(userId, id) {
  const [{ type, key, fields }] = await loadOwned(userId, [id])
  return { type, key, fields }
}

/**
 * Every word must match in the key, author, title, journal or year. Without
 * words, the entries changed last.
 */
export async function searchLibrary(userId, query, { limit = 50 } = {}) {
  const words = normalizeForSearch(query)
    .split(/\s+/)
    // As in "Knuth, 1986" or a pasted title
    .map(word => word.replace(/^[,;:."'()]+|[,;:."'()]+$/g, ''))
    .filter(Boolean)
    .slice(0, 10)
  const live = { ...ownerOf(userId), trashedAt: { $exists: false } }
  if (words.length === 0) {
    const latest = await db.libraryReferences
      .find(live, WITHOUT_INDEXES)
      .sort({ updatedAt: -1, _id: -1 })
      .limit(limit)
      .toArray()
    return latest.map(hitOf)
  }
  const docs = await db.libraryReferences
    .find(
      {
        ...live,
        $and: words.map(word => ({
          searchText: { $regex: foldedPattern(word) },
        })),
      },
      WITHOUT_INDEXES
    )
    .limit(limit)
    .toArray()
  return docs.map(hitOf)
}

// DOI handling -------------------------------------------------------------

const DOI_LINK = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i

/**
 * Leaves out each entry, from its "@type{" to the next line that starts with a
 * brace. One pass: a single regex for both ends takes quadratic time.
 */
function withoutEntries(text) {
  const ends = [...text.matchAll(/\n[^\S\n]*\}/g)]
  let outside = ''
  let pos = 0
  let next = 0
  for (const { 0: start, index } of text.matchAll(/@\s*[a-z]+\s*\{/gi)) {
    if (index < pos) continue
    while (next < ends.length && ends[next].index < index + start.length) next++
    if (next === ends.length) break
    outside += text.slice(pos, index) + ' '
    pos = ends[next].index + ends[next][0].length
  }
  return outside + text.slice(pos)
}

function trimPunctuation(text) {
  let end = text.length
  while (end > 0 && '.,;)]'.includes(text[end - 1])) end--
  return text.slice(0, end)
}

/** Finds DOIs written as bare text, a doi: or a doi.org link, outside entries. */
export function extractDois(text) {
  const found = []
  for (const token of withoutEntries(text).split(/\s+/)) {
    const doi = trimPunctuation(token.replace(DOI_LINK, ''))
    if (DOI_PATTERN.test(doi) && /^(?:https?:|doi:|10\.)/i.test(token)) {
      found.push(doi)
    }
  }
  return [...new Set(found)]
}

async function fetchDoi(doi) {
  const options = {
    headers: { Accept: 'application/x-bibtex' },
    redirect: 'manual',
    signal: AbortSignal.timeout(DOI_TIMEOUT_MS),
  }
  let url = `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, options)
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) {
      return response
    }
    await response.body?.cancel()
    const target = new URL(location, url)
    if (
      target.protocol !== 'https:' ||
      !['doi.org', ...DOI_AGENCY_HOSTS].includes(target.host)
    ) {
      break
    }
    url = target.href
  }
  throw new LibraryError('doi_unavailable', 503)
}

/** Resolves one DOI to BibTeX through doi.org content negotiation. */
export async function resolveDoi(doi) {
  let response
  try {
    response = await fetchDoi(doi)
  } catch {
    throw new LibraryError('doi_unavailable', 503)
  }
  if (response.status === 404) throw new LibraryError('doi_not_found', 404)
  if (!response.ok) throw new LibraryError('doi_unavailable', 503)
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > MAX_DOI_RESPONSE_BYTES) throw new LibraryError('doi_unavailable', 503)
  // A chunked reply has no length, so the cap is applied while reading
  const chunks = []
  let size = 0
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > MAX_DOI_RESPONSE_BYTES) {
        throw new LibraryError('doi_unavailable', 503)
      }
      chunks.push(chunk)
    }
  } catch {
    await response.body?.cancel().catch(() => {})
    throw new LibraryError('doi_unavailable', 503)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  const [entry] = parseBibtex(text)
  if (!entry) throw new LibraryError('doi_unavailable', 503)
  // The agency's own key ("LeCun_2015", or a DOI link from DataCite) is
  // dropped; the key is made when the entry is added
  return { ...entry, key: '' }
}

export const MAX_MATCH_ENTRIES = 1000

/**
 * For each entry, whether the Library already has the same paper outside the
 * trash: the same DOI, or the same first author, title and year. Only a
 * warning; nothing is refused because of it.
 */
export async function findMatchingReferences(userId, entries) {
  if (!Array.isArray(entries) || entries.length > MAX_MATCH_ENTRIES) {
    throw new LibraryError('invalid_entry')
  }
  const tokens = entries.map(entry => {
    const fields = entry?.fields
    return matchTokensOf(
      Array.isArray(fields) ? fieldsToRecord(fields) : (fields ?? {})
    )
  })
  const unique = name => [
    ...new Set(tokens.map(token => token[name]).filter(Boolean)),
  ]
  const dois = unique('doi')
  const authorTitleYears = unique('authorTitleYear')
  const owner = new ObjectId(String(userId))
  // One clause per index, each with the user's id
  const clauses = [
    dois.length > 0 && { userId: owner, 'matchTokens.doi': { $in: dois } },
    authorTitleYears.length > 0 && {
      userId: owner,
      'matchTokens.authorTitleYear': { $in: authorTitleYears },
    },
  ].filter(Boolean)
  if (clauses.length === 0) return entries.map(() => false)
  const docs = await db.libraryReferences
    .find(
      { $or: clauses, trashedAt: { $exists: false } },
      { projection: { matchTokens: 1 } }
    )
    .toArray()
  const found = new Set(
    docs.flatMap(({ matchTokens = {} }) => [
      matchTokens.doi && `doi:${matchTokens.doi}`,
      matchTokens.authorTitleYear && `aty:${matchTokens.authorTitleYear}`,
    ])
  )
  return tokens.map(
    ({ doi, authorTitleYear }) =>
      Boolean(doi && found.has(`doi:${doi}`)) ||
      Boolean(authorTitleYear && found.has(`aty:${authorTitleYear}`))
  )
}

/** BibTeX and DOIs pasted together: { entries, errors } for the preview. */
export async function parseInput(text) {
  const entries = []
  const errors = []
  const parsed = parseBibtex(text, { keepKeyless: true })
  entries.push(...parsed)
  const dois = extractDois(text)
  if (dois.length > MAX_DOIS_PER_REQUEST) {
    throw new LibraryError('too_many_dois')
  }
  const results = await Promise.allSettled(dois.map(resolveDoi))
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      entries.push(result.value)
    } else if (result.reason instanceof LibraryError) {
      errors.push({ input: dois[i], error: result.reason.code })
    } else {
      throw result.reason
    }
  })
  return { entries, errors }
}
