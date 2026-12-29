// The Typst templates of this module (starter-templates/typst), added to the
// gallery as published templates of an admin, the way an uploaded ZIP is.
// Run by scripts/add-starter-templates.mjs, never at startup.
import fs from 'node:fs'
import os from 'node:os'
import Path from 'node:path'
import Settings from '@overleaf/settings'
import UserGetter from '../../../../../app/src/Features/User/UserGetter.mjs'
import { canUseTypst } from '../../../../../app/src/Features/Compile/TypstAccess.mjs'
import { uploadsCol } from '../persistence/Collections.mjs'
import PublishService, { writeProjectZip } from './PublishService.mjs'
import TemplateUploads from './TemplateUploads.mjs'

export const STARTER_DIR = Path.resolve(
  import.meta.dirname,
  '../../../starter-templates/typst'
)

// template.json describes the template and is not part of its project
async function zipStarter(dir, zipPath) {
  const docs = {}
  for (const name of await fs.promises.readdir(dir, { recursive: true })) {
    if (!/\.(typ|bib)$/.test(name)) continue
    const text = await fs.promises.readFile(Path.join(dir, name), 'utf8')
    docs[`/${name}`] = { lines: text.split('\n') }
  }
  await writeProjectZip({ docs, files: {} }, zipPath)
}

async function addOne(name, adminId) {
  const col = await uploadsCol()
  const existing = await col.findOne({ starter: name })
  // `uploaded` is left by a run that stopped before publishing. Any other
  // state was reached before, or set by an admin since
  if (existing && existing.state !== 'uploaded') return 'skipped'

  const dir = Path.join(STARTER_DIR, name)
  const fields = JSON.parse(
    await fs.promises.readFile(Path.join(dir, 'template.json'), 'utf8')
  )
  const userId = existing ? String(existing.owner) : adminId
  let token = existing?.token
  if (!token) {
    const tmp = await fs.promises.mkdtemp(Path.join(os.tmpdir(), 'tg-starter-'))
    try {
      const zipPath = Path.join(tmp, `${name}.zip`)
      await zipStarter(dir, zipPath)
      ;({ token } = await TemplateUploads.createFromZip({
        userId,
        isAdmin: true,
        name: fields.title,
        path: zipPath,
      }))
      await col.updateOne({ token }, { $set: { starter: name } })
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true })
    }
  }
  await PublishService.publishUpload({
    token,
    userId,
    isAdmin: true,
    fields: { ...fields, author: Settings.appName },
    expectedVersion: existing?.version ?? 1,
  })
  return 'added'
}

/**
 * Adds the starter templates that the gallery does not have yet. One that fails
 * does not stop the others.
 *
 * @param {{ email: string }} options - the admin who will own them
 * @returns {Promise<Array<{ name: string, status: 'added'|'skipped'|'failed', error?: Error }>>}
 */
export async function addStarterTemplates({ email }) {
  if (!Settings.enableTemplateGallery) {
    throw new Error('The template gallery is off (TEMPLATE_GALLERY_ENABLED)')
  }
  const user = await UserGetter.promises.getUserByAnyEmail(email, {
    _id: 1,
    isAdmin: 1,
  })
  if (!user?.isAdmin) throw new Error(`No admin user has the email ${email}`)
  const adminId = String(user._id)
  if (!(await canUseTypst(adminId))) {
    throw new Error('Typst is off for this site (TYPST_ENABLED) or this user')
  }

  const results = []
  for (const name of (await fs.promises.readdir(STARTER_DIR)).sort()) {
    try {
      results.push({ name, status: await addOne(name, adminId) })
    } catch (error) {
      results.push({ name, status: 'failed', error })
    }
  }
  return results
}

export default { addStarterTemplates }
