import Settings from '@overleaf/settings'
import { DEFAULTS } from './TemplateGalleryDefaults.mjs'
import * as Indexes from './persistence/Indexes.mjs'
import * as StorageHealth from './storage/StorageHealth.mjs'
import { remoteFiles } from './storage/RemoteFiles.mjs'
import * as CatalogSnapshot from './storage/CatalogSnapshot.mjs'
import * as CatalogSync from './storage/CatalogSync.mjs'
import Runner from './jobs/Runner.mjs'
import Scheduler from './jobs/Scheduler.mjs'
import { warnIfFallbackSecret } from './crypto/SessionCredentialStore.mjs'
import { logInfo, logWarn, logError } from './observability/Log.mjs'
import { taggedHref } from './util/GalleryUrls.mjs'

const LEFTOVER_SWEEP_MS = 24 * 60 * 60 * 1000
let leftoverSweep = null
const REMOTE_RETRY_MS = 60 * 1000
let remoteRetry = null

let ready = false
let readinessState = {
  ready: false,
  indexesOk: false,
  uploadIndexesOk: false,
  storageOk: false,
  error: null,
  lastCheckedAt: null,
  snapshot: null,
}

/**
 * Returns whether template gallery is fully initialized and ready.
 */
export function isReady() {
  return ready
}

/**
 * Returns detailed readiness diagnostics.
 */
export function getReadinessState() {
  return { ...readinessState }
}

/**
 * Allows test suites to explicitly force the readiness state.
 */
export function setReadyForTests(bool) {
  ready = Boolean(bool)
  readinessState.ready = ready
}

// The "More templates" entries of the New project menu, in overleaf.com's
// order. nameKey is translated per request (TemplateGalleryRouter).
export const TEMPLATE_LINKS = Object.freeze(
  [
    ['academic-journal', 'journal_articles', 'Journal articles'],
    ['book', 'books', 'Books'],
    ['formal-letter', 'formal_letters', 'Formal letters'],
    ['homework', 'assignments', 'Assignments'],
    ['poster', 'posters', 'Posters'],
    ['presentation', 'presentations', 'Presentations'],
    ['report', 'reports', 'Reports'],
    ['cv', 'cvs_and_resumes', 'CVs and résumés'],
    ['thesis', 'theses', 'Theses'],
  ]
    .map(([tag, nameKey, name]) => ({
      name,
      nameKey,
      url: taggedHref('gallery', tag),
      trackingKey: tag,
    }))
    .concat({
      name: 'view_all',
      url: '/latex/templates',
      trackingKey: 'template-gallery-view-all',
    })
    .map(link => Object.freeze(link))
)

/**
 * Idempotently appends the template gallery category links to
 * Settings.templateLinks, dropping any entry with the same name or URL.
 */
export function installNavigation() {
  const ours = link =>
    link.url === '/templates' ||
    TEMPLATE_LINKS.some(def => def.name === link.name || def.url === link.url)

  Settings.templateLinks = [
    ...(Array.isArray(Settings.templateLinks) ? Settings.templateLinks : [])
      .filter(link => !ours(link)),
    ...TEMPLATE_LINKS.map(link => ({ ...link })),
  ]
}

// Removes the temporary projects that crashed uploads left behind
async function sweepLeftoverImports() {
  try {
    const { removeLeftoverImports } = await import('./publish/TemplateUploads.mjs')
    await removeLeftoverImports()
  } catch (err) {
    logError('lifecycle_leftover_import_sweep_failed', err)
  }
}

/**
 * Starts lifecycle initialization. Never throws. When the files are in S3, a failed start is tried
 * again: S3 is in another region, and one lost connection must not turn the gallery off in this
 * process until the next restart.
 */
export async function start(cfg = DEFAULTS) {
  clearTimeout(remoteRetry)
  const state = await startOnce(cfg)
  if (!ready && remoteFiles()) {
    remoteRetry = setTimeout(() => start(cfg), REMOTE_RETRY_MS)
    remoteRetry.unref()
  }
  return state
}

/**
 * Probes storage, ensures the store identity, restores the catalog from the volume snapshot when
 * Items is empty, ensures indexes, then installs navigation and starts runner and snapshot sync.
 */
async function startOnce(cfg) {
  readinessState.lastCheckedAt = new Date()
  readinessState.snapshot = null
  readinessState.indexesOk = false
  readinessState.uploadIndexesOk = false
  warnIfFallbackSecret()

  try {
    readinessState.uploadIndexesOk = (await Indexes.ensureUploads()).essentialOk

    // 1. Storage health check. Creates the storage tree (including catalog/) in its own storage directory.
    const storageRes = await StorageHealth.probe(cfg)
    readinessState.storageOk = Boolean(storageRes?.ok)

    // 2. Store identity, then 3. restore from the volume snapshot, only when storage is usable.
    //    The restore runs before indexes so restored documents are indexed with the rest.
    //    A transient restore failure fails closed: no runner, no snapshot sync, not ready.
    let restoreFailed = false
    if (readinessState.storageOk) {
      await CatalogSnapshot.ensureStoreIdentity(cfg.storageDir)
      try {
        readinessState.snapshot = await CatalogSync.restoreIfNeeded(cfg)
      } catch (err) {
        restoreFailed = true
        readinessState.snapshot = { action: 'error', error: err.message }
        logError('lifecycle_snapshot_restore_failed', err)
      }
    }

    // An interrupted restore must remain untouched until its exact snapshot
    // can be resumed.
    if (restoreFailed) {
      ready = false
      readinessState.ready = false
      readinessState.error = 'snapshot_restore_failed'
      return readinessState
    }

    // 4. Index mirror data only after a successful restore check.
    readinessState.indexesOk = (await Indexes.ensureMirror()).essentialOk

    if (
      readinessState.indexesOk &&
      readinessState.uploadIndexesOk &&
      readinessState.storageOk
    ) {
      ready = true
      readinessState.ready = true
      readinessState.error = null

      // 5. Install navigation link idempotently
      installNavigation()

      // 6. Start background runner (which drives Scheduler), then snapshot sync
      Runner.start(cfg)
      CatalogSync.start(cfg)
      // Never awaited: a failed sweep is logged and does not affect startup
      sweepLeftoverImports()
      leftoverSweep = setInterval(sweepLeftoverImports, LEFTOVER_SWEEP_MS)
      logInfo('lifecycle_started', {
        ready: true,
        snapshot: readinessState.snapshot,
      })
    } else {
      ready = false
      readinessState.ready = false
      if (!readinessState.storageOk) {
        readinessState.error = storageRes?.code || 'storage-check-failed'
      } else {
        readinessState.error = 'readiness-checks-failed'
      }
      logWarn('lifecycle_storage_or_indexes_failed', {
        readinessState,
        storageRes,
      })
    }
  } catch (err) {
    ready = false
    readinessState.ready = false
    readinessState.error = err.message
    logError('lifecycle_start_error', err)
  }

  return readinessState
}

/**
 * Stops the runner and scheduler first, so the leader lease is released before
 * a shutdown can be cut short, then snapshot sync (final export, bounded), and
 * resets lifecycle state.
 */
export async function stop() {
  clearTimeout(remoteRetry)
  clearInterval(leftoverSweep)
  leftoverSweep = null
  await Runner.stop()
  try {
    await CatalogSync.stop()
  } catch (err) {
    logError('lifecycle_snapshot_stop_failed', err)
  }
  ready = false
  readinessState.ready = false
}

export { Scheduler, Runner, Indexes }

export default {
  isReady,
  getReadinessState,
  setReadyForTests,
  installNavigation,
  start,
  stop,
  Scheduler,
  Runner,
  Indexes,
}
