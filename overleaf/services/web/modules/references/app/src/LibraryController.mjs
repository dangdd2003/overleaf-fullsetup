import Path from 'node:path'
import { expressify } from '@overleaf/promise-utils'
import { BibtexItemTooLargeError } from '../../../../shared/bibtex/parser/bibtex-stream-parser.mts'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserGetter from '../../../../app/src/Features/User/UserGetter.mjs'
import TagsHandler from '../../../../app/src/Features/Tags/TagsHandler.mjs'
import UserSettingsHelper from '../../../../app/src/Features/Project/UserSettingsHelper.mjs'
import * as LibraryManager from './LibraryManager.mjs'
import { LibraryError } from './LibraryManager.mjs'

const VIEW = Path.resolve(import.meta.dirname, '../views/library')

function userIdOf(req) {
  return SessionManager.getLoggedInUserId(req.session)
}

function idsFrom(value) {
  if (!value) return []
  const list = Array.isArray(value) ? value : String(value).split(',')
  return list.map(id => String(id).trim()).filter(Boolean)
}

/** Maps LibraryError to a JSON error; anything else is a server error. */
function answer(handler) {
  return expressify(async (req, res) => {
    try {
      await handler(req, res)
    } catch (err) {
      if (err instanceof LibraryError) {
        return res.status(err.status).json({ error: err.code })
      }
      throw err
    }
  })
}

function bodyEntries(req) {
  return Array.isArray(req.body?.entries) ? req.body.entries : []
}

// The shell reads the same metas as the dashboard: user, settings and tags
async function renderPage(req, res, trashed) {
  const userId = userIdOf(req)
  const { ace, signUpDate, ...user } = await UserGetter.promises.getUser(
    userId,
    {
      email: 1,
      first_name: 1,
      last_name: 1,
      features: 1,
      signUpDate: 1,
      ace: 1,
    }
  )
  const [tags, userSettings] = await Promise.all([
    TagsHandler.promises.getAllTags(userId),
    UserSettingsHelper.buildUserSettings(req, res, { ace, signUpDate }),
  ])
  res.render(VIEW, { trashed, user, userSettings, tags })
}

const LibraryController = {
  renderLibrary: expressify(async (req, res) => {
    await renderPage(req, res, false)
  }),

  renderTrashed: expressify(async (req, res) => {
    await renderPage(req, res, true)
  }),

  list: answer(async (req, res) => {
    const userId = userIdOf(req)
    const access = req.referencesAccess
    const { entries, usedBytes } = await LibraryManager.listEntries(userId, {
      trashed: req.query.trashed === 'true',
    })
    res.json({
      entries,
      usedBytes,
      // null without a limit: JSON has no Infinity
      limitBytes: Number.isFinite(access.librarySizeBytes)
        ? access.librarySizeBytes
        : null,
    })
  }),

  trashedCount: answer(async (req, res) => {
    res.json({ count: await LibraryManager.countTrashed(userIdOf(req)) })
  }),

  add: answer(async (req, res) => {
    const userId = userIdOf(req)
    const access = req.referencesAccess
    const entries = await LibraryManager.addEntries(userId, bodyEntries(req), {
      limitBytes: access.librarySizeBytes,
    })
    res.json({ entries })
  }),

  parse: answer(async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text : ''
    if (!text.trim()) throw new LibraryError('invalid_entry')
    let parsed
    try {
      parsed = await LibraryManager.parseInput(text)
    } catch (err) {
      if (!(err instanceof BibtexItemTooLargeError)) throw err
      // The parser gives up on one huge entry before the size is checked
      const { librarySizeBytes } = req.referencesAccess
      throw Buffer.byteLength(text) > librarySizeBytes
        ? new LibraryError('library_size_limit_reached', 409)
        : new LibraryError('invalid_entry')
    }
    const { entries, errors } = parsed
    res.json({
      entries: entries.map(entry => ({
        ...entry,
        fields: LibraryManager.fieldsToRecord(entry.fields),
      })),
      errors,
    })
  }),

  match: answer(async (req, res) => {
    const matches = await LibraryManager.findMatchingReferences(
      userIdOf(req),
      bodyEntries(req)
    )
    res.json({ matches })
  }),

  update: answer(async (req, res) => {
    const userId = userIdOf(req)
    const access = req.referencesAccess
    const entry = await LibraryManager.updateEntry(userId, req.params.id, req.body, {
      limitBytes: access.librarySizeBytes,
    })
    res.json({ entry })
  }),

  trash: answer(async (req, res) => {
    res.json(await LibraryManager.trashEntries(userIdOf(req), idsFrom(req.body?.ids)))
  }),

  restore: answer(async (req, res) => {
    const userId = userIdOf(req)
    const access = req.referencesAccess
    res.json(
      await LibraryManager.restoreEntries(userId, idsFrom(req.body?.ids), {
        limitBytes: access.librarySizeBytes,
      })
    )
  }),

  delete: answer(async (req, res) => {
    res.json(await LibraryManager.deleteEntries(userIdOf(req), idsFrom(req.body?.ids)))
  }),

  export: answer(async (req, res) => {
    const { fileName, text } = await LibraryManager.exportBibtex(userIdOf(req), idsFrom(req.body?.ids ?? req.query.ids))
    res.setHeader('Content-Type', 'application/x-bibtex; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
    res.send(text)
  }),

  search: answer(async (req, res) => {
    const hits = await LibraryManager.searchLibrary(userIdOf(req), String(req.query.q ?? ''))
    res.json({ hits })
  }),
}

export default LibraryController
