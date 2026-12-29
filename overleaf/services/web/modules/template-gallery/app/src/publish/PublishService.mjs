// Templates published from projects on this instance.
//
// Each project has at most one gallery template (keyed by sourceProjectId),
// like the upstream "Manage template" flow. A template can also come from an
// uploaded ZIP (see TemplateUploads.mjs): it has no sourceProjectId, and
// `size` counts toward its owner's storage. Publishing archives the inputs
// and PDF of one fresh compile, stores both in filestore (see
// TemplateFiles.mjs) and keeps the gallery fields in templateGalleryUploads,
// in the same shape as a mirrored item so the public pages can show both.
//
// Admins publish directly. Other users submit for review (when the admin
// setting allows it): a new template stays `pending` until an admin approves
// it, and an update of a listed template is kept as a `draft` while the
// listed version stays live.
//
// An owner who unpublishes keeps the template; publishing it again is a new
// submission, which an admin approves again.
import archiver from 'archiver'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import os from 'node:os'
import Path from 'node:path'
import { randomInt } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import Settings from '@overleaf/settings'
import { db, ObjectId } from '../../../../../app/src/infrastructure/mongodb.mjs'
import ProjectGetter from '../../../../../app/src/Features/Project/ProjectGetter.mjs'
import CompileManager from '../../../../../app/src/Features/Compile/CompileManager.mjs'
import HistoryManager from '../../../../../app/src/Features/History/HistoryManager.mjs'
import ClsiManager from '../../../../../app/src/Features/Compile/ClsiManager.mjs'
import UserGetter from '../../../../../app/src/Features/User/UserGetter.mjs'
import { getTypstVersion } from '../../../../../app/src/Features/Compile/TypstAccess.mjs'
import { isTurnedOff } from '../../../../admin-user-management/app/src/AdminUserFeatures.mjs'
import { itemsCol, tagsCol, uploadsCol } from '../persistence/Collections.mjs'
import { CATEGORIES } from '../util/GalleryCopy.mjs'
import { itemHref } from '../util/GalleryUrls.mjs'
import TemplateFiles from './TemplateFiles.mjs'
import PublishSettings from './PublishSettings.mjs'
import { LICENSES } from './Licenses.mjs'
import { logInfo } from '../observability/Log.mjs'

// `uploaded`: an uploaded ZIP its owner has not submitted yet
export const STATES = Object.freeze([
  'uploaded',
  'pending',
  'published',
  'rejected',
  'unpublished',
])

// review.state of a template that its owner took out of the gallery. Only the
// owner can submit it again.
const WITHDRAWN = 'withdrawn'

export { LICENSES }

export const LIMITS = Object.freeze({
  title: 150,
  author: 150,
  description: 5000,
  reason: 1000,
  mainText: 200_000,
})

// The gallery home page has no tile for reports, the New project menu does
const CATEGORY_SLUGS = new Set([
  ...CATEGORIES.map(category => category.slug),
  'report',
])
const TOKEN_LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const PDF_MAGIC = '%PDF'

// The fields a template shows in the gallery (live or as a draft)
const CONTENT_FIELDS = Object.freeze([
  'version',
  'title',
  'slug',
  'author',
  'description',
  'license',
  'tags',
  'mainFile',
  'compiler',
  'imageName',
  'typstVersion',
  'mainText',
])

export function codedError(code, message = code, status = 400) {
  const err = new Error(message)
  err.code = code
  err.status = status
  return err
}

export function toObjectId(value) {
  if (value instanceof ObjectId) return value
  if (typeof value === 'string' && ObjectId.isValid(value)) return new ObjectId(value)
  return null
}

function sameId(a, b) {
  return a != null && b != null && String(a) === String(b)
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, max)
}

/**
 * Validates the publish form. Throws code 'invalid_title', 'invalid_license'
 * or 'invalid_category'.
 */
export function parseFields(body = {}) {
  const title = cleanText(body.title, LIMITS.title).replace(/\s+/g, ' ')
  if (!title) throw codedError('invalid_title')
  const license = String(body.license ?? '')
  if (!Object.hasOwn(LICENSES, license)) throw codedError('invalid_license')
  const category = String(body.category ?? '')
  if (category && !CATEGORY_SLUGS.has(category)) {
    throw codedError('invalid_category')
  }
  return {
    title,
    author: cleanText(body.author, LIMITS.author).replace(/\s+/g, ' '),
    description: cleanText(body.description, LIMITS.description),
    license,
    category,
  }
}

export function slugify(title) {
  const slug = String(title || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '')
  return slug || 'template'
}

function randomToken() {
  let token = ''
  for (let i = 0; i < 12; i++) token += TOKEN_LETTERS[randomInt(26)]
  return token
}

// A token that no mirrored or published item uses
export async function newToken() {
  const [items, uploads] = await Promise.all([itemsCol(), uploadsCol()])
  for (let attempt = 0; attempt < 10; attempt++) {
    const token = randomToken()
    const [item, upload] = await Promise.all([
      items.findOne({ token }, { projection: { _id: 1 } }),
      uploads.findOne({ token }, { projection: { _id: 1 } }),
    ])
    if (!item && !upload) return token
  }
  throw codedError('token_unavailable', 'no free token', 500)
}

// Published templates take the next "recent" position, above every listed item
async function nextRecentOrder() {
  const [items, uploads] = await Promise.all([itemsCol(), uploadsCol()])
  const opts = { sort: { recentOrder: -1 }, projection: { recentOrder: 1 } }
  const filter = { recentOrder: { $type: 'number' } }
  const [topItem, topUpload] = await Promise.all([
    items.findOne(filter, opts),
    uploads.findOne(filter, opts),
  ])
  return Math.max(topItem?.recentOrder || 0, topUpload?.recentOrder || 0) + 1
}

async function tagsFor(category) {
  if (!category) return []
  const tags = await tagsCol()
  const doc = await tags.findOne(
    { _id: category },
    { projection: { canonicalTitle: 1 } }
  )
  return [{ name: category, title: doc?.canonicalTitle || category }]
}

/** Typst templates carry a tag, by which visitors find them. */
export function withCompilerTag(tags, compiler) {
  return compiler === 'typst' ? [...tags, { name: 'typst', title: 'Typst' }] : tags
}

// ---------------------------------------------------------------------------
// project snapshot: zip, PDF and main file

// Fetch each immutable file by the hash used for the compile, only when
// archiver starts reading its entry. A missing file fails the entire ZIP.
async function* fileContents(historyId, hash) {
  const { stream } = await HistoryManager.promises.requestBlob(historyId, hash)
  yield* stream
}

export async function writeProjectZip({ docs, files, historyId }, path) {
  const archive = archiver('zip')
  for (const [name, doc] of Object.entries(docs)) {
    archive.append(doc.lines.join('\n'), { name: name.replace(/^\//, '') })
  }
  for (const [name, file] of Object.entries(files)) {
    const source = Readable.from(fileContents(historyId, file.hash))
    source.on('error', err => archive.destroy(err))
    archive.append(source, { name: name.replace(/^\//, '') })
  }
  const written = pipeline(archive, fs.createWriteStream(path, { mode: 0o600 }))
  archive.finalize().catch(err => archive.destroy(err))
  await written
}

export async function compileSnapshot(projectId, userId, path) {
  let snapshot
  const compile = () => CompileManager.promises.compile(String(projectId), userId, {
    stopOnFirstError: true,
    onCompileSnapshot: inputs => { snapshot = inputs },
  })
  let result = await compile()
  // A submit immediately after an editor compile can hit the shared cooldown.
  if (result.status === 'too-recently-compiled') {
    await delay(CompileManager.COMPILE_DELAY * 1000)
    result = await compile()
  }
  const build = result.outputFiles?.find(file => file.path === 'output.pdf')?.build
  if (result.status !== 'success' || !snapshot || !build) {
    throw codedError('recompile_required', result.status, 409)
  }
  await writeCompiledPdf({ projectId, userId, build, clsiServerId: result.clsiServerId }, path)
  if (snapshot.compiler === 'typst') {
    const project = await ProjectGetter.promises.getProject(projectId, {
      typstVersion: 1,
    })
    snapshot.typstVersion = getTypstVersion(project)
  }
  return snapshot
}

async function writeCompiledPdf({ projectId, userId, build, clsiServerId }, path) {
  let stream
  try {
    // the compile's output directory is per user unless that is turned off
    stream = await ClsiManager.promises.getOutputFileStream(
      projectId,
      Settings.disablePerUserCompiles ? null : userId,
      clsiServerId,
      build,
      'output.pdf'
    )
  } catch (err) {
    throw codedError('recompile_required', err.message, 409)
  }
  await pipeline(stream, fs.createWriteStream(path, { mode: 0o600 }))
  const handle = await fs.promises.open(path, 'r')
  try {
    const head = Buffer.alloc(PDF_MAGIC.length)
    await handle.read(head, 0, head.length, 0)
    if (head.toString('latin1') !== PDF_MAGIC) {
      throw codedError('recompile_required', 'output is not a PDF', 409)
    }
  } finally {
    await handle.close()
  }
}

export async function assertSize(path) {
  const { size } = await fs.promises.stat(path)
  if (size > Settings.maxUploadSize) {
    throw codedError('template_too_large', `${size} bytes`, 413)
  }
  return size
}

export function snapshotMetadata({
  docs,
  rootResourcePath,
  compiler,
  imageName,
  typstVersion,
}) {
  const doc = docs[`/${rootResourcePath}`] ?? docs[rootResourcePath]
  const text = doc?.lines.join('\n')
  return {
    mainFile: rootResourcePath,
    mainText: text && text.length <= LIMITS.mainText ? text : null,
    compiler,
    imageName: imageName || null,
    typstVersion: typstVersion || null,
  }
}

// ---------------------------------------------------------------------------
// access

async function getProject(projectId) {
  const id = toObjectId(projectId)
  if (!id) throw codedError('project_not_found', 'invalid project id', 404)
  const project = await ProjectGetter.promises.getProject(id, {
    _id: 1,
    name: 1,
    owner_ref: 1,
  })
  if (!project) throw codedError('project_not_found', 'no project', 404)
  return project
}

/**
 * What the given user may do with the project's template: 'direct' for an
 * admin, 'review' for its owner when submissions are on, otherwise null.
 * Null too when an admin switched publishing off for the user.
 */
export async function publishModeFor({ project, userId, isAdmin }) {
  if (!isAdmin && !sameId(project.owner_ref, userId)) return null
  return ownPublishMode({ userId, isAdmin })
}

/** The publish mode for the user's own templates. */
export async function ownPublishMode({ userId, isAdmin }) {
  if (await isTurnedOff(userId, 'templatePublishing')) return null
  if (isAdmin) return 'direct'
  const { allowUserSubmissions } = await PublishSettings.get()
  return allowUserSubmissions ? 'review' : null
}

// ---------------------------------------------------------------------------
// views

// Neither view below shows the main file's text, which can be large
const VIEW_PROJECTION = Object.freeze({ mainText: 0, 'draft.mainText': 0 })

function licenseOf(doc) {
  return Object.hasOwn(LICENSES, doc?.license) ? doc.license : 'other'
}

function contentView(content) {
  if (!content) return null
  return {
    version: content.version,
    title: content.title || '',
    author: content.author || '',
    description: content.description || '',
    license: licenseOf(content),
    category:
      content.tags?.find(tag => CATEGORY_SLUGS.has(tag.name))?.name || '',
  }
}

/**
 * The project's template as its owner (or an admin) sees it in the editor.
 */
export function ownerView(doc) {
  if (!doc) return null
  return {
    token: doc.token,
    state: doc.state,
    href: itemHref(doc),
    ...contentView(doc),
    draft: doc.draft
      ? { ...contentView(doc.draft), submittedAt: doc.draft.submittedAt }
      : null,
    review: doc.review
      ? {
          state: doc.review.state,
          reason: doc.review.reason || '',
          at: doc.review.at,
        }
      : null,
  }
}

/**
 * Publish dialog data for a project: the user's publish mode and the
 * project's template, if any.
 */
export async function getForProject({ projectId, userId, isAdmin }) {
  const project = await getProject(projectId)
  const mode = await publishModeFor({ project, userId, isAdmin })
  const isOwner = sameId(project.owner_ref, userId)
  if (!mode && !isOwner) throw codedError('forbidden', 'not allowed', 403)
  const col = await uploadsCol()
  const doc = await col.findOne(
    { sourceProjectId: project._id },
    { projection: VIEW_PROJECTION }
  )
  return { mode, template: ownerView(doc) }
}

// ---------------------------------------------------------------------------
// publish

/**
 * Publishes (admin) or submits for review (owner) the current state of a
 * project. The editor must still be looking at the same submission.
 */
export async function publishFromProject({
  projectId,
  userId,
  isAdmin,
  fields,
  expectedVersion,
}) {
  const project = await getProject(projectId)
  const mode = await publishModeFor({ project, userId, isAdmin })
  if (!mode) {
    throw codedError(
      sameId(project.owner_ref, userId) ? 'submissions_disabled' : 'forbidden',
      'not allowed',
      403
    )
  }
  const form = parseFields(fields)
  const col = await uploadsCol()
  const existing = await col.findOne({ sourceProjectId: project._id })
  checkVersion(existing, expectedVersion)
  const templateId = existing?._id || new ObjectId()
  const version = existing ? existing.lastVersion + 1 : 1
  const tags = await tagsFor(form.category)
  const token = existing?.token ?? await newToken()
  const dir = await fs.promises.mkdtemp(Path.join(os.tmpdir(), 'tg-publish-'))
  const zipPath = Path.join(dir, 'source.zip')
  const pdfPath = Path.join(dir, 'output.pdf')
  let metadata
  try {
    const snapshot = await compileSnapshot(project._id, userId, pdfPath)
    metadata = snapshotMetadata(snapshot)
    await writeProjectZip(snapshot, zipPath)
    // A long compile can outlive a transfer of project ownership.
    const latest = await getProject(projectId)
    if (!sameId(latest.owner_ref, project.owner_ref)) throw conflict()
    await Promise.all([assertSize(zipPath), assertSize(pdfPath)])
    // Reserve the file namespace before writing either object. A failed
    // upload consumes its version; subsequent attempts never reuse its keys.
    if (existing) {
      await updateCurrent(col, existing, { $set: { lastVersion: version } })
      existing.lastVersion = version
    }
    try {
      await TemplateFiles.upload(templateId, version, 'zip', zipPath)
      await TemplateFiles.upload(templateId, version, 'pdf', pdfPath)
    } catch (err) {
      await TemplateFiles.removeVersion(templateId, version)
      throw err
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }

  const now = new Date()
  const content = {
    version,
    title: form.title,
    slug: slugify(form.title),
    author: form.author,
    description: form.description,
    license: form.license,
    tags: withCompilerTag(tags, metadata.compiler),
    ...metadata,
  }

  // What the write replaces, and so which file versions it leaves unused
  const replaced = []
  const set = { owner: project.owner_ref, lastVersion: version, updatedAt: now }
  const unset = {}

  if (mode === 'direct') {
    Object.assign(set, content, {
      state: 'published',
      lastUpdatedAt: now,
      review: { state: 'approved', by: toObjectId(userId), at: now },
    })
    if (existing?.state !== 'published') {
      set.recentOrder = await nextRecentOrder()
      set.publishedAt = now
    }
    unset.draft = ''
    replaced.push(existing?.version, existing?.draft?.version)
  } else if (existing?.state === 'published') {
    // The listed version stays live until an admin approves the update
    set.draft = { ...content, submittedAt: now, submittedBy: toObjectId(userId) }
    unset.review = ''
    replaced.push(existing.draft?.version)
  } else {
    Object.assign(set, content, {
      state: 'pending',
      lastUpdatedAt: now,
      submittedAt: now,
    })
    unset.draft = ''
    unset.review = ''
    replaced.push(existing?.version, existing?.draft?.version)
  }

  const update = { $set: set }
  if (Object.keys(unset).length > 0) update.$unset = unset
  try {
    if (existing) {
      await updateCurrent(col, existing, update)
    } else {
      await col.insertOne({
        _id: templateId,
        ...set,
        token,
        origin: 'local',
        family: 'template',
        sourceProjectId: project._id,
        createdAt: now,
        stats: { opens: 0, lastOpenedAt: null },
      })
    }
  } catch (err) {
    // Never delete a possibly committed version on an ambiguous network failure.
    if (err.code === 11000 || err.code === 'submission_changed') {
      await TemplateFiles.removeVersion(templateId, version)
      throw conflict()
    }
    throw err
  }

  for (const old of new Set(replaced)) {
    if (old && old !== version) await TemplateFiles.removeVersion(templateId, old)
  }

  const doc = { ...existing, ...set, token, family: 'template' }
  for (const key of Object.keys(unset)) delete doc[key]
  logInfo('tg.publish.published', {
    templateId: String(templateId),
    projectId: String(project._id),
    userId: String(userId),
    mode,
    version,
  })
  return { mode, template: ownerView(doc) }
}

/** The template of a project that changed owner goes to the new owner. */
export async function changeOwner(projectId, newOwnerId) {
  const col = await uploadsCol()
  await col.updateOne(
    { sourceProjectId: toObjectId(projectId) },
    { $set: { owner: toObjectId(newOwnerId) } }
  )
}

/**
 * The project owner withdraws a pending update, or else takes the template out
 * of the gallery or the review queue.
 */
export async function withdrawForProject({ projectId, userId, isAdmin, expectedVersion }) {
  const project = await getProject(projectId)
  if (!isAdmin && !sameId(project.owner_ref, userId)) {
    throw codedError('forbidden', 'not allowed', 403)
  }
  const col = await uploadsCol()
  const doc = await col.findOne({ sourceProjectId: project._id })
  if (!doc) throw codedError('template_not_found', 'no template', 404)
  checkVersion(doc, expectedVersion)
  return withdraw(doc, { userId, updateOnly: Boolean(doc.draft) })
}

// `updateOnly` drops the pending update of a listed template, which stays
// listed. Otherwise the template is unpublished, with any pending update.
async function withdraw(doc, { userId, updateOnly }) {
  const col = await uploadsCol()
  if (updateOnly) {
    if (!doc.draft) throw codedError('invalid_state', 'no pending update', 409)
    await dropDraft(doc)
  } else {
    if (doc.state !== 'published' && doc.state !== 'pending') {
      throw codedError('invalid_state', `cannot unpublish a ${doc.state} template`, 409)
    }
    const now = new Date()
    await updateCurrent(col, doc, {
      $set: {
        state: 'unpublished',
        review: { state: WITHDRAWN, by: toObjectId(userId), at: now },
        updatedAt: now,
      },
      $unset: { draft: '' },
    })
    await TemplateFiles.removeVersion(doc._id, doc.draft?.version)
  }
  return { template: ownerView(await col.findOne({ _id: doc._id })) }
}

// ---------------------------------------------------------------------------
// the user's own templates (template management page)

async function findOwn(token, userId) {
  const doc = await findByToken(token)
  if (!sameId(doc.owner, userId)) {
    throw codedError('template_not_found', 'not the owner', 404)
  }
  return doc
}

const isUpload = doc => !doc.sourceProjectId

// The projects the templates come from, by id. A deleted project is absent.
async function sourceProjectsOf(docs) {
  const ids = docs.map(doc => toObjectId(doc.sourceProjectId)).filter(Boolean)
  if (ids.length === 0) return new Map()
  const projects = await db.projects
    .find({ _id: { $in: ids } }, { projection: { name: 1 } })
    .toArray()
  return new Map(projects.map(project => [String(project._id), project]))
}

// Where a template comes from. The template of an existing project can only be
// unpublished, not deleted.
function sourceView(doc, projects) {
  const project = projects.get(String(doc.sourceProjectId))
  return {
    source: isUpload(doc) ? 'upload' : 'project',
    project: project ? { id: String(project._id), name: project.name } : null,
    size: isUpload(doc) ? doc.size || 0 : null,
    deletable: !project,
  }
}

/** Every template of the user, newest activity first. */
export async function listOwn(userId) {
  const col = await uploadsCol()
  const docs = await col
    .find({ owner: toObjectId(userId) }, { projection: VIEW_PROJECTION })
    .sort({ updatedAt: -1, _id: -1 })
    .toArray()
  const projects = await sourceProjectsOf(docs)
  return docs.map(doc => ({
    id: String(doc._id),
    ...ownerView(doc),
    ...sourceView(doc, projects),
    updatedAt: doc.updatedAt || null,
  }))
}

/**
 * Publishes (admin) or submits for review an uploaded template that is not in
 * the gallery or the review queue.
 */
export async function publishUpload({ token, userId, isAdmin, fields, expectedVersion }) {
  const doc = await findOwn(token, userId)
  if (!isUpload(doc)) throw codedError('invalid_state', 'not an upload', 409)
  const mode = await ownPublishMode({ userId, isAdmin })
  if (!mode) throw codedError('submissions_disabled', 'not allowed', 403)
  const form = parseFields(fields)
  checkVersion(doc, expectedVersion)
  if (doc.state === 'published' || doc.state === 'pending') {
    throw codedError('invalid_state', `the template is ${doc.state}`, 409)
  }
  const col = await uploadsCol()
  // Read before the copy, so that a failure here leaves no copied files
  const tags = withCompilerTag(await tagsFor(form.category), doc.compiler)
  const recentOrder = await nextRecentOrder()
  // An admin reviews one version. Give every submission its own, so that an
  // approval of the previous one cannot list this one.
  const version = doc.state === 'uploaded' ? doc.version : await copyVersion(col, doc)
  const now = new Date()
  const set = {
    version,
    title: form.title,
    slug: slugify(form.title),
    author: form.author,
    description: form.description,
    license: form.license,
    tags,
    lastUpdatedAt: now,
    updatedAt: now,
  }
  const update = { $set: set }
  if (mode === 'direct') {
    Object.assign(set, {
      state: 'published',
      review: { state: 'approved', by: toObjectId(userId), at: now },
      recentOrder,
      publishedAt: now,
    })
  } else {
    Object.assign(set, { state: 'pending', submittedAt: now })
    update.$unset = { review: '' }
  }
  try {
    await updateCurrent(col, doc, update)
  } catch (err) {
    if (err.code === 'submission_changed' && version !== doc.version) {
      await TemplateFiles.removeVersion(doc._id, version)
    }
    throw err
  }
  if (version !== doc.version) await TemplateFiles.removeVersion(doc._id, doc.version)
  logInfo('tg.publish.published', {
    templateId: String(doc._id),
    userId: String(userId),
    mode,
    version,
  })
  return { mode, template: ownerView(await col.findOne({ _id: doc._id })) }
}

// Copies the files of the current version to a new one and returns its number
async function copyVersion(col, doc) {
  const version = doc.lastVersion + 1
  await updateCurrent(col, doc, { $set: { lastVersion: version } })
  doc.lastVersion = version
  const dir = await fs.promises.mkdtemp(Path.join(os.tmpdir(), 'tg-publish-'))
  try {
    for (const format of TemplateFiles.FORMATS) {
      const path = Path.join(dir, format)
      await TemplateFiles.downloadTo(doc._id, doc.version, format, path)
      await TemplateFiles.upload(doc._id, version, format, path)
    }
  } catch (err) {
    await TemplateFiles.removeVersion(doc._id, version)
    throw err
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true })
  }
  return version
}

export async function withdrawOwn({ token, userId, expectedVersion, updateOnly = false }) {
  const doc = await findOwn(token, userId)
  checkVersion(doc, expectedVersion)
  return withdraw(doc, { userId, updateOnly })
}

export async function removeOwn({ token, userId, expectedVersion }) {
  const doc = await findOwn(token, userId)
  checkVersion(doc, expectedVersion)
  await removeDeletable(doc)
}

/** One file of the user's own template: the live version or its update. */
export async function ownFile({ token, userId, version, format }) {
  return versionFile(await findOwn(token, userId), version, format)
}

/**
 * Deletes what a removed account uploaded but did not have in the gallery.
 * Published templates stay, as those from projects do.
 */
export async function removeUnlistedUploads(userId) {
  const col = await uploadsCol()
  const docs = await col
    .find({
      owner: toObjectId(userId),
      sourceProjectId: { $exists: false },
      state: { $ne: 'published' },
    })
    .toArray()
  for (const doc of docs) await remove(doc)
}

// ---------------------------------------------------------------------------
// admin review

function conflict() {
  return codedError('submission_changed', 'submission changed', 409)
}

function checkVersion(doc, expectedVersion) {
  if ((doc?.draft?.version ?? doc?.version ?? 0) !== expectedVersion) throw conflict()
}

// Recheck the observed state in Mongo, not just before awaiting file I/O.
function current(doc) {
  return {
    _id: doc._id,
    lastVersion: doc.lastVersion,
    version: doc.version,
    state: doc.state,
    'draft.version': doc.draft?.version ?? null,
  }
}

async function updateCurrent(col, doc, update) {
  const result = await col.updateOne(current(doc), update)
  if (!result.matchedCount) throw conflict()
}

async function findByToken(token) {
  const col = await uploadsCol()
  const doc = await col.findOne({ token: String(token || '') })
  if (!doc) throw codedError('template_not_found', 'no template', 404)
  return doc
}

async function dropDraft(doc, review = null) {
  const col = await uploadsCol()
  const update = { $unset: { draft: '' }, $set: { updatedAt: new Date() } }
  if (review) update.$set.review = review
  await updateCurrent(col, doc, update)
  await TemplateFiles.removeVersion(doc._id, doc.draft?.version)
}

async function removeDeletable(doc) {
  const projects = await sourceProjectsOf([doc])
  if (!sourceView(doc, projects).deletable) {
    throw codedError('template_of_project', 'its project still exists', 409)
  }
  await remove(doc)
}

async function remove(doc) {
  const col = await uploadsCol()
  const result = await col.deleteOne(current(doc))
  if (!result.deletedCount) throw conflict()
  await TemplateFiles.removeVersion(doc._id, doc.version)
  if (doc.draft) await TemplateFiles.removeVersion(doc._id, doc.draft.version)
}

// Only what its owner submitted can be listed: not an upload that was never
// submitted, nor a template its owner took out of the gallery.
function isApprovable(doc) {
  return Boolean(
    doc.draft ||
      doc.state === 'pending' ||
      doc.state === 'rejected' ||
      (doc.state === 'unpublished' && doc.review?.state !== WITHDRAWN)
  )
}

/**
 * Lists the template, or its pending update, in the gallery.
 */
export async function approve(token, adminId, expectedVersion) {
  const doc = await findByToken(token)
  checkVersion(doc, expectedVersion)
  if (!isApprovable(doc)) {
    throw codedError('invalid_state', `cannot approve a ${doc.state} template`, 409)
  }
  const col = await uploadsCol()
  const now = new Date()
  const set = {
    state: 'published',
    review: { state: 'approved', by: toObjectId(adminId), at: now },
    updatedAt: now,
  }
  if (doc.state !== 'published') {
    set.recentOrder = await nextRecentOrder()
    set.publishedAt = now
  }
  if (doc.draft) {
    set.lastUpdatedAt = now
    for (const field of CONTENT_FIELDS) set[field] = doc.draft[field] ?? null
  }
  await updateCurrent(col, doc, { $set: set, $unset: { draft: '' } })
  if (doc.draft) await TemplateFiles.removeVersion(doc._id, doc.version)
  return adminItem({ ...doc, ...set, draft: null })
}

/**
 * Declines a submission, or the pending update of a listed template (which
 * then stays listed as it was).
 */
export async function reject(token, adminId, expectedVersion, reason) {
  const doc = await findByToken(token)
  checkVersion(doc, expectedVersion)
  const col = await uploadsCol()
  const now = new Date()
  const review = {
    state: 'rejected',
    by: toObjectId(adminId),
    at: now,
    reason: cleanText(reason, LIMITS.reason),
  }
  if (doc.draft) {
    await dropDraft(doc, review)
  } else if (doc.state === 'pending') {
    await updateCurrent(
      col, doc,
      { $set: { state: 'rejected', review, updatedAt: now } }
    )
  } else {
    throw codedError('invalid_state', `cannot reject a ${doc.state} template`, 409)
  }
  return adminItem(await col.findOne({ _id: doc._id }))
}

/**
 * Hides a listed template from the gallery without deleting it.
 */
export async function unpublish(token, adminId, expectedVersion) {
  const doc = await findByToken(token)
  checkVersion(doc, expectedVersion)
  if (doc.state !== 'published') {
    throw codedError('invalid_state', `cannot unpublish a ${doc.state} template`, 409)
  }
  const col = await uploadsCol()
  const now = new Date()
  await updateCurrent(
    col, doc,
    {
      $set: {
        state: 'unpublished',
        review: { state: 'unpublished', by: toObjectId(adminId), at: now },
        updatedAt: now,
      },
    }
  )
  return adminItem(await col.findOne({ _id: doc._id }))
}

export async function removeByToken(token, expectedVersion) {
  const doc = await findByToken(token)
  checkVersion(doc, expectedVersion)
  await removeDeletable(doc)
}

// ---------------------------------------------------------------------------
// admin listing

const ADMIN_FILTERS = Object.freeze({
  review: { $or: [{ state: 'pending' }, { draft: { $type: 'object' } }] },
  published: { state: 'published' },
  rejected: { state: 'rejected' },
  unpublished: { state: 'unpublished' },
  all: {},
})

export const ADMIN_FILTER_NAMES = Object.freeze(Object.keys(ADMIN_FILTERS))

function adminView(doc, owners = new Map(), projects = new Map()) {
  const owner = owners.get(String(doc.owner))
  return {
    id: String(doc._id),
    token: doc.token,
    state: doc.state,
    href: itemHref(doc),
    projectId: doc.sourceProjectId ? String(doc.sourceProjectId) : null,
    ...sourceView(doc, projects),
    approvable: isApprovable(doc),
    owner: {
      id: doc.owner ? String(doc.owner) : null,
      email: owner?.email || null,
      name: owner ? `${owner.first_name || ''} ${owner.last_name || ''}`.trim() : '',
    },
    ...contentView(doc),
    draft: doc.draft
      ? { ...contentView(doc.draft), submittedAt: doc.draft.submittedAt }
      : null,
    review: doc.review
      ? {
          state: doc.review.state,
          reason: doc.review.reason || '',
          at: doc.review.at,
        }
      : null,
    submittedAt: doc.draft?.submittedAt || doc.submittedAt || doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
    opens: doc.stats?.opens || 0,
  }
}

async function adminItem(doc) {
  return adminView(doc, undefined, await sourceProjectsOf([doc]))
}

async function ownersOf(docs) {
  const ids = [...new Set(docs.map(doc => String(doc.owner)).filter(Boolean))]
    .map(toObjectId)
    .filter(Boolean)
  if (ids.length === 0) return new Map()
  const users = await UserGetter.promises.getUsers(
    { _id: { $in: ids } },
    { email: 1, first_name: 1, last_name: 1 }
  )
  return new Map(users.map(user => [String(user._id), user]))
}

/**
 * One page of templates for the admin Submissions tab, newest activity first.
 */
export async function listForAdmin({ filter = 'review', ownerId, page = 1, pageSize = 25 } = {}) {
  const query = { ...(ADMIN_FILTERS[filter] || ADMIN_FILTERS.review) }
  if (ownerId) {
    const owner = toObjectId(ownerId)
    if (!owner) return { items: [], total: 0, page: 1, totalPages: 0 }
    query.owner = owner
  }
  const col = await uploadsCol()
  const total = await col.countDocuments(query)
  const docs = await col
    .find(query, { projection: VIEW_PROJECTION })
    .sort({ updatedAt: -1, _id: -1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .toArray()
  const [owners, projects] = await Promise.all([
    ownersOf(docs),
    sourceProjectsOf(docs),
  ])
  return {
    items: docs.map(doc => adminView(doc, owners, projects)),
    total,
    page,
    totalPages: Math.ceil(total / pageSize),
  }
}

/**
 * Counts for the admin page: templates waiting for review and listed ones.
 */
export async function countsForAdmin() {
  const col = await uploadsCol()
  const [review, published] = await Promise.all([
    col.countDocuments(ADMIN_FILTERS.review),
    col.countDocuments(ADMIN_FILTERS.published),
  ])
  return { review, published }
}

/**
 * One file of a template version for the admin review. Only the live version
 * and the pending update can be read.
 */
export async function adminFile(token, version, format) {
  return versionFile(await findByToken(token), version, format)
}

function versionFile(doc, version, format) {
  const v = Number(version)
  if (v !== doc.version && v !== doc.draft?.version) {
    throw codedError('template_not_found', 'unknown version', 404)
  }
  return TemplateFiles.getStream(doc._id, v, format)
}

export default {
  STATES,
  LICENSES,
  LIMITS,
  ADMIN_FILTER_NAMES,
  toObjectId,
  parseFields,
  slugify,
  publishModeFor,
  ownerView,
  getForProject,
  publishFromProject,
  changeOwner,
  withdrawForProject,
  ownPublishMode,
  listOwn,
  publishUpload,
  withdrawOwn,
  removeOwn,
  ownFile,
  removeUnlistedUploads,
  approve,
  reject,
  unpublish,
  removeByToken,
  listForAdmin,
  countsForAdmin,
  adminFile,
}
