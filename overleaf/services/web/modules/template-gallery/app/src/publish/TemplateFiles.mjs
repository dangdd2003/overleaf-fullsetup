// Files of published templates (source zip and compiled PDF), stored in
// filestore's template_files bucket at template/<id>/v/<version>/<format>.
// The mirror of overleaf.com keeps its files in the gallery volume instead;
// nothing here reads or writes that volume.
import fs from 'node:fs'
import { pipeline } from 'node:stream/promises'
import Settings from '@overleaf/settings'
import {
  fetchNothing,
  fetchStreamWithResponse,
} from '@overleaf/fetch-utils'
import { logWarn } from '../observability/Log.mjs'

export const FORMATS = Object.freeze(['zip', 'pdf'])
// filestore converts the PDF's first page to an image for these styles
export const IMAGE_STYLES = Object.freeze(['thumbnail', 'preview'])

const UPLOAD_TIMEOUT_MS = 5 * 60 * 1000
const READ_TIMEOUT_MS = 60 * 1000

function fileUrl(templateId, version, format) {
  if (!FORMATS.includes(format)) throw new Error(`invalid format: ${format}`)
  const v = Number(version)
  if (!Number.isInteger(v) || v < 1) throw new Error(`invalid version: ${version}`)
  return `${Settings.apis.filestore.url}/template/${String(templateId)}/v/${v}/${format}`
}

/**
 * Uploads a local file as one format of a template version.
 */
export async function upload(templateId, version, format, path) {
  const { size } = await fs.promises.stat(path)
  await fetchNothing(fileUrl(templateId, version, format), {
    method: 'POST',
    body: fs.createReadStream(path),
    headers: { 'Content-Length': String(size) },
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  })
}

/**
 * Streams one format of a template version, or an image of its PDF's first
 * page when `style` is 'thumbnail' or 'preview'.
 *
 * @returns {Promise<{ stream: NodeJS.ReadableStream, contentType: string | null }>}
 */
export async function getStream(templateId, version, format, { style } = {}) {
  let url = fileUrl(templateId, version, format)
  if (style) {
    if (!IMAGE_STYLES.includes(style)) throw new Error(`invalid style: ${style}`)
    url += `?style=${style}`
  }
  const { stream, response } = await fetchStreamWithResponse(url, {
    signal: AbortSignal.timeout(READ_TIMEOUT_MS),
  })
  return { stream, contentType: response.headers.get('content-type') }
}

/**
 * Copies one format of a template version to a local file.
 */
export async function downloadTo(templateId, version, format, path) {
  const { stream } = await getStream(templateId, version, format)
  await pipeline(stream, fs.createWriteStream(path, { mode: 0o600 }))
}

/**
 * Removes every format of a template version. Never throws: a file left
 * behind only costs space, so failures are logged.
 */
export async function removeVersion(templateId, version) {
  if (!version) return
  await Promise.all(
    FORMATS.map(async format => {
      try {
        await fetchNothing(fileUrl(templateId, version, format), {
          method: 'DELETE',
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        })
      } catch (err) {
        logWarn('tg.publish.file_delete_failed', {
          templateId: String(templateId),
          version,
          format,
          message: err?.message,
        })
      }
    })
  )
}

export default {
  FORMATS,
  IMAGE_STYLES,
  upload,
  getStream,
  downloadTo,
  removeVersion,
}
