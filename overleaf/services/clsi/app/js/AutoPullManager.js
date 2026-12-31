import Docker from 'dockerode'
import Settings from '@overleaf/settings'
import logger from '@overleaf/logger'

let dockerClient
const inFlightPulls = new Map()
// TeX Live images are several GB; a pull that makes no progress for this long
// is considered stuck so later compiles are not chained onto it forever.
const PULL_STALL_TIMEOUT_MS = 10 * 60 * 1000
const CHECK_INTERVAL_MS = 60 * 60 * 1000
// image name -> id of the build it stands for. A tag moves to a newer build.
const imageIds = new Map()

// Same mapping DockerRunner applies to the image a compile runs, so startup
// pulls fetch from the registry the compiles actually use.
export function resolveImageName(imageName) {
  const override = Settings.texliveImageNameOveride
  if (!override) return imageName
  const parts = imageName.split('/')
  return `${override}/${parts[parts.length - 1]}`
}

function getDocker() {
  if (!dockerClient) {
    dockerClient = new Docker(Settings.clsi?.docker?.clientConfig || {})
  }
  return dockerClient
}

/**
 * Single image pull helper with deduplication of concurrent pulls.
 */
export function pullImage(imageName) {
  if (inFlightPulls.has(imageName)) {
    return inFlightPulls.get(imageName)
  }

  const docker = getDocker()
  const pullPromise = new Promise((resolve, reject) => {
    let settled = false
    let stallTimer
    let pullStream
    const settle = (err, output) => {
      if (settled) return
      settled = true
      clearTimeout(stallTimer)
      if (err) reject(err)
      else resolve(output)
    }
    const armStallTimer = () => {
      if (settled) return
      clearTimeout(stallTimer)
      stallTimer = setTimeout(() => {
        logger.error({ imageName }, '[AutoPull] Pull stalled, giving up')
        if (pullStream && typeof pullStream.destroy === 'function') {
          pullStream.destroy()
        }
        settle(new Error(`docker pull of ${imageName} stalled`))
      }, PULL_STALL_TIMEOUT_MS)
    }
    armStallTimer()

    logger.info({ imageName }, '[AutoPull] Starting docker pull for image')
    docker.pull(imageName, (err, stream) => {
      if (err) {
        logger.error({ err, imageName }, '[AutoPull] Failed to initiate docker pull')
        return settle(err)
      }
      pullStream = stream

      let lastLog = Date.now()
      docker.modem.followProgress(
        stream,
        (finishErr, output) => {
          if (finishErr) {
            logger.error({ finishErr, imageName }, '[AutoPull] Error during docker pull')
            return settle(finishErr)
          }
          logger.info({ imageName }, '[AutoPull] Successfully pulled image')
          settle(null, output)
        },
        event => {
          armStallTimer()
          if (Date.now() - lastLog > 10000) {
            lastLog = Date.now()
            if (event.status) {
              logger.info({ imageName, status: event.status, progress: event.progress }, '[AutoPull] Pulling progress')
            }
          }
        }
      )
    })
  }).finally(() => {
    inFlightPulls.delete(imageName)
  })

  inFlightPulls.set(imageName, pullPromise)
  return pullPromise
}

/**
 * Checks if an image exists locally on the Docker host.
 */
export async function imageExists(imageName) {
  const docker = getDocker()
  try {
    const img = docker.getImage(imageName)
    await img.inspect()
    return true
  } catch (err) {
    if (err.statusCode === 404) {
      return false
    }
    logger.warn({ err, imageName }, '[AutoPull] Error inspecting image, assuming not found')
    return false
  }
}

/** The build of an image, once a check has seen it. */
export function getImageId(imageName) {
  return imageIds.get(imageName)
}

async function updateImageId(imageName) {
  try {
    const { Id: id } = await getDocker().getImage(imageName).inspect()
    const previous = imageIds.get(imageName)
    imageIds.set(imageName, id)
    if (previous && previous !== id) {
      logger.info({ imageName, previous, id }, '[AutoPull] Image was updated')
    }
  } catch (err) {
    if (err.statusCode !== 404) {
      logger.warn({ err, imageName }, '[AutoPull] Could not inspect image')
    }
  }
}

function repositoryOf(imageName) {
  return imageName
    .replace(/@.*$/, '')
    .replace(/:[^/:]*$/, '')
    .replace(/^docker\.io\//, '')
}

/**
 * Removes the builds that a newer one has replaced: images of the configured
 * repositories that have no tag any more. Docker refuses to remove one that a
 * container still uses, so that one goes after a later check.
 */
async function removeReplacedImages(imageNames) {
  const docker = getDocker()
  const repositories = new Set(imageNames.map(repositoryOf))
  const untagged = await docker.listImages({
    filters: { dangling: ['true'] },
  })
  for (const { Id: id, RepoDigests: digests } of untagged) {
    if (!digests?.length) continue
    if (!digests.every(d => repositories.has(repositoryOf(d)))) continue
    try {
      await docker.getImage(id).remove()
      logger.info({ id, digests }, '[AutoPull] Removed replaced image')
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 409) continue
      logger.warn({ err, id }, '[AutoPull] Could not remove replaced image')
    }
  }
}

/** Keeps the images up to date while clsi runs. */
export function startAutoPull() {
  if (!Settings.clsi?.docker?.autoPullImages) return
  const check = async () => {
    try {
      await checkAndPullImages()
    } catch (err) {
      logger.error({ err }, '[AutoPull] Check failed')
    }
    setTimeout(check, CHECK_INTERVAL_MS).unref()
  }
  check()
}

/**
 * Checks all configured TeX Live images: pulls them when auto-pull is on,
 * otherwise only reports the ones missing from the Docker host.
 */
export async function checkAndPullImages() {
  // the images compiles run, under the registry override
  const images = [
    ...new Set(
      [
        Settings.clsi?.docker?.image,
        ...(Settings.clsi?.docker?.allowedImages || []),
      ]
        .filter(Boolean)
        .map(resolveImageName)
    ),
  ]

  if (images.length === 0) {
    logger.info('[AutoPull] No TeX Live images configured to pull.')
    return
  }

  if (!Settings.clsi?.docker?.autoPullImages) {
    for (const imageName of images) {
      if (!(await imageExists(imageName))) {
        logger.warn(
          { imageName },
          '[AutoPull] TeX Live image is not on the Docker host: compiles with it fail until it is pulled (or set TEX_LIVE_AUTO_PULL_ENABLED=true)'
        )
      }
    }
    return
  }

  logger.info({ count: images.length, images }, '[AutoPull] Checking for newer images')
  // First, so that projects only get a new container when a build is new
  await Promise.all(images.map(updateImageId))

  for (const imageName of images) {
    try {
      logger.info({ imageName }, '[AutoPull] Pulling latest image from remote registry...')
      await pullImage(imageName)
      await updateImageId(imageName)
    } catch (err) {
      const existsLocally = await imageExists(imageName)
      if (existsLocally) {
        logger.warn(
          { err: err.message, imageName },
          '[AutoPull] Pull failed (registry/network issue), falling back to existing local image'
        )
      } else {
        logger.error(
          { err: err.message, imageName },
          '[AutoPull] Failed to pull image from remote registry'
        )
      }
    }
  }

  await removeReplacedImages(images)
  logger.info('[AutoPull] Finished checking and pulling all configured TeX Live images.')
}

export default {
  resolveImageName,
  pullImage,
  imageExists,
  getImageId,
  startAutoPull,
  checkAndPullImages,
}
