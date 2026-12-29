const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const settingsPath = path.resolve(__dirname, '../config/settings.js')
const ENV_KEYS = [
  'TYPST_ENABLED',
  'SANDBOXED_COMPILES',
  'TEX_LIVE_DOCKER_IMAGE',
  'ALL_TEX_LIVE_DOCKER_IMAGES',
]

function loadSettings(env) {
  for (const key of ENV_KEYS) delete process.env[key]
  Object.assign(process.env, { SANDBOXED_COMPILES: 'true' }, env)
  delete require.cache[settingsPath]
  const settings = require(settingsPath)
  for (const key of ENV_KEYS) delete process.env[key]
  return settings
}

const IMAGES = {
  TEX_LIVE_DOCKER_IMAGE: 'me/texlive-full:2026',
  ALL_TEX_LIVE_DOCKER_IMAGES: 'me/texlive-full:2026,me/texlive-full:2025',
}

test('Typst is off by default', () => {
  const settings = loadSettings(IMAGES)
  assert.equal('typstImage' in settings.clsi.docker, false)
  assert.deepEqual(settings.clsi.docker.allowedImages, [
    'me/texlive-full:2026',
    'me/texlive-full:2025',
  ])
  assert.equal(settings.validRootDocExtensions.includes('typ'), false)
})

test('Typst has an image next to the TeX Live images, which is no version to pick', () => {
  const settings = loadSettings({ ...IMAGES, TYPST_ENABLED: 'true' })
  assert.equal(settings.clsi.docker.typstImage, 'me/typst:latest')
  assert.deepEqual(settings.clsi.docker.allowedImages, [
    'me/texlive-full:2026',
    'me/texlive-full:2025',
    'me/typst:latest',
  ])
  assert.deepEqual(
    settings.allowedImageNames.map(image => image.imageName),
    ['texlive-full:2026', 'texlive-full:2025']
  )
  assert.equal(settings.validRootDocExtensions.includes('typ'), true)
})

test('the versions are those of the image, the newest first', () => {
  const versions = fs
    .readFileSync(path.join(__dirname, '../typst/versions.txt'), 'utf8')
    .trim()
    .split('\n')
    .map(line => line.split(' ')[0])
  // read as text, as its packages are only there in web
  const settings = fs.readFileSync(
    path.join(__dirname, '../../services/web/config/settings.defaults.js'),
    'utf8'
  )
  const [list] = settings.match(/(?<=typstVersions: [^[]*\[)[^\]]*/)
  assert.deepEqual(list.match(/[\d.]+/g), versions.reverse())
})

test('Typst has an image without a registry too', () => {
  const settings = loadSettings({
    TYPST_ENABLED: 'true',
    TEX_LIVE_DOCKER_IMAGE: 'texlive-slim:2026',
  })
  assert.equal(settings.clsi.docker.typstImage, 'typst:latest')
})
