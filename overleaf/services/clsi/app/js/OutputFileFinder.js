import Path from 'node:path'
import { callbackifyMultiResult } from '@overleaf/promise-utils'
import { walk } from './UntrustedFiles.js'

async function findOutputFiles(resources, directory) {
  const files = []
  const allEntries = []
  await walk(directory, (path, dirent) => {
    if (dirent.isFile()) files.push(path)
    allEntries.push(dirent.isDirectory() ? `${path}/` : path)
  })

  const incomingResources = new Set(resources.map(resource => resource.path))

  const outputFiles = []
  for (const path of files) {
    if (incomingResources.has(path)) continue
    if (path === '.project-sync-state') continue
    outputFiles.push({
      path,
      type: Path.extname(path).replace(/^\./, '') || undefined,
    })
  }
  return {
    outputFiles,
    allEntries,
  }
}

export default {
  findOutputFiles: callbackifyMultiResult(findOutputFiles, [
    'outputFiles',
    'allEntries',
  ]),
  promises: {
    findOutputFiles,
  },
}
