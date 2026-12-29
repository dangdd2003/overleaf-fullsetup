import Settings from '@overleaf/settings'

// The Typst packages that all projects share. They are in a volume that only
// containers of the Typst image mount: this app never does, and they are not in
// /var/lib/overleaf, which goes into backups.

// Where Typst looks before it downloads: $HOME/.local/share/typst/packages in
// every version. TYPST_PACKAGE_PATH is only known from 0.12 on. What is not here
// goes to /tmp/.cache/typst/packages, which is private to the container.
const DIR = '/tmp/.local/share/typst/packages'

let isReady = false

const getName = () => Settings.clsi.docker.typstPackagesVolume

/** Makes the volume, unless it is there. */
async function start(docker) {
  try {
    await docker.getVolume(getName()).inspect()
  } catch (err) {
    if (err.statusCode !== 404) throw err
    await docker.createVolume({ Name: getName() })
  }
  isReady = true
}

/** For the volumes of a container. Nothing when docker has no such volume. */
function getVolumes(mode = 'ro') {
  return isReady ? { [getName()]: `${DIR}:${mode}` } : {}
}

export default { DIR, start, getVolumes }
