import Settings from '@overleaf/settings'
import { db } from '../../../app/src/infrastructure/mongodb.mjs'

async function readImagesInUse() {
  const projectCount = await db.projects.countDocuments()
  if (projectCount === 0) {
    return []
  }
  const images = await db.projects.distinct('imageName')

  if (!images || images.length === 0 || images.includes(null)) {
    console.error(`'project.imageName' is not set for some projects`)
    console.error(
      `Set SKIP_TEX_LIVE_CHECK=true in config/variables.env, restart the instance and run 'bin/run-script scripts/backfill_project_image_name.mjs' to initialise TexLive image in existing projects.`
    )
    console.error(
      `After running the script, remove SKIP_TEX_LIVE_CHECK from config/variables.env and restart the instance.`
    )
    process.exit(1)
  }
  return images
}

// Reads what the settings resolved, so the aliases (DOCKER_RUNNER,
// TEXLIVE_IMAGE, ALLOWED_IMAGES) and list spacing count as they do for compiles
function checkSandboxedCompilesAreEnabled() {
  if (Settings.clsi?.dockerRunner !== true) {
    console.log('Sandboxed compiles disabled, skipping TexLive checks')
    process.exit(0)
  }
}

function checkTexLiveEnvVariablesAreProvided() {
  if (!Settings.currentImageName || !Settings.allowedImageNames?.length) {
    console.error(
      'Sandboxed compiles require TEX_LIVE_DOCKER_IMAGE and ALL_TEX_LIVE_DOCKER_IMAGES being set.'
    )
    process.exit(1)
  }
}

// The full names projects store: the editor's bare names under imageRoot
function readAllTexLiveImages() {
  const images = Settings.allowedImageNames.map(({ imageName }) =>
    Settings.imageRoot ? `${Settings.imageRoot}/${imageName}` : imageName
  )
  // compiles only run images clsi allows, which are the names as configured
  const outside = images.filter(
    image => !Settings.clsi.docker?.allowedImages?.includes(image)
  )
  if (outside.length > 0) {
    console.error(
      `All images in ALL_TEX_LIVE_DOCKER_IMAGES must share the registry and namespace of TEX_LIVE_DOCKER_IMAGE (${Settings.imageRoot || 'none'}).`
    )
    process.exit(1)
  }
  return images
}

async function main() {
  if (process.env.SKIP_TEX_LIVE_CHECK === 'true') {
    console.log(`SKIP_TEX_LIVE_CHECK=true, skipping TexLive images check`)
    process.exit(0)
  }

  // Sandboxed compiles do not depend on OVERLEAF_IS_SERVER_PRO here, so
  // neither does this check
  checkSandboxedCompilesAreEnabled()
  checkTexLiveEnvVariablesAreProvided()

  const allTexLiveImages = readAllTexLiveImages()

  if (!allTexLiveImages.includes(Settings.currentImageName)) {
    console.error(
      `TEX_LIVE_DOCKER_IMAGE must be included in ALL_TEX_LIVE_DOCKER_IMAGES`
    )
    process.exit(1)
  }

  const currentImages = await readImagesInUse()

  const danglingImages = []
  for (const image of currentImages) {
    if (!allTexLiveImages.includes(image)) {
      danglingImages.push(image)
    }
  }
  if (danglingImages.length > 0) {
    danglingImages.forEach(image =>
      console.error(
        `${image} is currently in use but it's not included in ALL_TEX_LIVE_DOCKER_IMAGES`
      )
    )
    console.error(
      `Set SKIP_TEX_LIVE_CHECK=true in config/variables.env, restart the instance and run 'bin/run-script scripts/update_project_image_name.js <dangling_image> <new_image>' to update projects to a new image.`
    )
    console.error(
      `After running the script, remove SKIP_TEX_LIVE_CHECK from config/variables.env and restart the instance.`
    )
    process.exit(1)
  }

  console.log('Done.')
}

main()
  .then(() => {
    process.exit(0)
  })
  .catch(err => {
    console.error(err)
    process.exit(1)
  })
