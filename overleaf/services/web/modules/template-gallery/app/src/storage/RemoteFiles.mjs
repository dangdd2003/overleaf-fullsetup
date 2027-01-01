// @ts-check
// overleaf/services/web/modules/template-gallery/app/src/storage/RemoteFiles.mjs
//
// With OVERLEAF_FILESTORE_PREFETCH_TEMPLATE_FILES_BUCKET_NAME the files
// the gallery keeps (blobs/, quarantine/, catalog/ and store.json) are in that S3
// bucket, and storageDir only holds scratch files. The names in S3 are the paths
// that Paths.mjs gives below storageDir.
import path from 'node:path'
import Settings from '@overleaf/settings'
import { openDataFiles } from '../../../../../app/src/infrastructure/DataFiles.mjs'

/** The files in S3, or null when everything is in storageDir. */
export function remoteFiles() {
  return openDataFiles(Settings.prefetchTemplateFiles)
}

/**
 * Name in S3 of a file that has this path in storageDir.
 *
 * @param {string} storageDir
 * @param {string} file
 */
export function nameOf(storageDir, file) {
  return path.relative(storageDir, file)
}
