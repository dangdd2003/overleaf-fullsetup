import Path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import archiver from 'archiver'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'
import { expressify } from '@overleaf/promise-utils'
import Csrf from '../../../../app/src/infrastructure/Csrf.mjs'
import {
  InvalidRequestError,
  parseReq,
  z,
} from '../../../../app/src/infrastructure/Validation.mjs'
import { parseParams } from './ImportParams.mjs'
import SessionManager from '../../../../app/src/Features/Authentication/SessionManager.mjs'
import UserAuditLogHandler from '../../../../app/src/Features/User/UserAuditLogHandler.mjs'
import {
  InvalidZipFileError,
  ZipContentsTooLargeError,
} from '../../../../app/src/Features/Uploads/ArchiveErrors.mjs'
import RedisWrapper from '../../../../app/src/infrastructure/RedisWrapper.mjs'
import OpenInOverleafManager from './OpenInOverleafManager.mjs'
import OpenInOverleafError from './OpenInOverleafError.mjs'

const __dirname = Path.dirname(fileURLToPath(import.meta.url))

const rclient = RedisWrapper.client('open_in_overleaf')
const RESUME_TTL_SECONDS = 10 * 60
const confirmation = z.object({
  body: z.strictObject({
    token: z.uuid(),
    action: z.enum(['import', 'cancel']),
  }),
})

async function stash(scope, params) {
  const token = crypto.randomUUID()
  await rclient.setex(
    `open-in-overleaf:${scope}:${token}`,
    RESUME_TTL_SECONDS,
    JSON.stringify(params)
  )
  return token
}

async function consume(scope, token) {
  const key = `open-in-overleaf:${scope}:${token}`
  const [json] = await rclient.multi().get(key).del(key).exec()
  if (!json) throw new OpenInOverleafError('expired')
  return JSON.parse(json)
}

function renderError(req, res, err) {
  if (res.destroyed) return
  let key = 'generic'
  if (err instanceof OpenInOverleafError) key = err.key
  else if (err instanceof InvalidRequestError) key = 'invalid_input'
  else if (err instanceof ZipContentsTooLargeError) key = 'too_large'
  else if (err instanceof InvalidZipFileError) key = 'invalid_zip'
  else logger.warn({ errorType: err.name }, 'open-in-overleaf: import failed')
  const status = key === 'busy' ? 429 : 422
  return res.status(status).render(Path.resolve(__dirname, '../views/error'), {
    title: 'open_in_app',
    message: req.i18n.translate(`open_in_app_error_${key}`, {
      size: Math.round(Settings.maxUploadSize / 1024 / 1024),
      ...err.vars,
    }),
  })
}

// The resume handle is not permission to create a project. Exchange it for
// a separate user-bound confirmation after the login redirect.
async function stashForLogin(req, res, next) {
  if (SessionManager.isUserLoggedIn(req.session)) return next()
  try {
    const params = parseParams(req)
    delete params.csrf
    const token = await stash('resume', params)
    return res.redirect(303, `/docs?resume=${token}`)
  } catch (err) {
    return renderError(req, res, err)
  }
}

function sourceHosts(params) {
  return [...new Set(params.files.map(file => file.host).filter(Boolean))]
}

async function importProject(req, res, userId, params) {
  const client = new AbortController()
  const disconnect = () => client.abort()
  res.once?.('close', disconnect)
  try {
    const { project, bytes } = await OpenInOverleafManager.createProject(
      params,
      userId,
      req.i18n.translate('open_in_app_default_project_name'),
      client.signal
    )
    UserAuditLogHandler.addEntryInBackground(
      userId,
      'open-in-overleaf-import',
      userId,
      req.ip,
      {
        projectId: project._id,
        source: params.source,
        importHosts: sourceHosts(params),
        importFiles: params.files.length || 1,
        importBytes: bytes,
        importCompiler: project.compiler || Settings.defaultLatexCompiler,
      }
    )
    if (!res.destroyed) return res.redirect(303, `/project/${project._id}`)
  } finally {
    res.off?.('close', disconnect)
  }
}

async function openProject(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    const { csrf, resume, ...input } = parseParams(req)
    const params = resume ? await consume('resume', resume) : input
    const token = csrf || req.headers['x-csrf-token']
    if (
      req.method === 'POST' &&
      token &&
      req.headers.origin === new URL(Settings.siteUrl).origin
    ) {
      try {
        await Csrf.promises.validateToken(token, req.session)
      } catch {
        return res.sendStatus(403)
      }
      return await importProject(req, res, userId, params)
    }
    res.set('Cache-Control', 'private, no-store')
    res.set('Referrer-Policy', 'origin')
    return res.render(Path.resolve(__dirname, '../views/confirm'), {
      title: 'open_in_app_confirm_title',
      token: await stash(`confirm:${userId}`, params),
      projectName: params.projectName,
      hosts: sourceHosts(params),
      fileCount: params.files.length || 1,
      engine: params.engine,
      mainDocument: params.mainDocument,
    })
  } catch (err) {
    return renderError(req, res, err)
  }
}

async function confirmProject(req, res) {
  const userId = SessionManager.getLoggedInUserId(req.session)
  try {
    const { body } = parseReq(req, confirmation)
    const params = await consume(`confirm:${userId}`, body.token)
    if (body.action === 'cancel') return res.redirect(303, '/project')
    return await importProject(req, res, userId, params)
  } catch (err) {
    return renderError(req, res, err)
  }
}

function buildZip(files) {
  return new Promise((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 9 } })
    const chunks = []
    archive.on('data', chunk => chunks.push(chunk))
    archive.on('error', reject)
    archive.on('end', () => resolve(Buffer.concat(chunks)))
    for (const [name, content] of Object.entries(files)) {
      archive.append(content, { name })
    }
    archive.finalize()
  })
}

// A small multi-file project for the "zipped project" example on /devs
let demoZipB64
function getDemoZipB64() {
  demoZipB64 ??= buildZip({
    'main.tex': [
      '\\documentclass{article}',
      '\\title{I am a Zip file}',
      '\\author{Overleaf}',
      '\\date{June 2023}',
      '\\begin{document}',
      '\\maketitle',
      '\\section{Introduction}',
      '\\input{main2}',
      '\\subsection{How to add Citations and a References List}',
      'Citation example: \\cite{greenwade93}',
      '\\bibliographystyle{alpha}',
      '\\bibliography{sample}',
      '\\end{document}',
      '',
    ].join('\n'),
    'sample.bib': [
      '@article{greenwade93,',
      '    author  = "George D. Greenwade",',
      '    title   = "The {C}omprehensive {T}ex {A}rchive {N}etwork ({CTAN})",',
      '    year    = "1993",',
      '    journal = "TUGBoat",',
      '    volume  = "14",',
      '    number  = "3",',
      '    pages   = "342--351"',
      '}',
      '',
    ].join('\n'),
    'main2.tex': '\\textbf{Hello from another file!}\n',
  })
    .then(buffer => buffer.toString('base64'))
    .catch(err => {
      demoZipB64 = undefined // let the next request retry
      throw err
    })
  return demoZipB64
}

async function devsPage(req, res) {
  res.render(Path.resolve(__dirname, '../views/devs'), {
    title: 'open_in_app_devs_title',
    docsUrl: `${Settings.siteUrl}/docs`,
    demoZipB64: await getDemoZipB64(),
  })
}

export default {
  stashForLogin: expressify(stashForLogin),
  openProject: expressify(openProject),
  confirmProject: expressify(confirmProject),
  devsPage: expressify(devsPage),
  parseParams,
}
