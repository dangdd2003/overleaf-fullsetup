import { callbackify } from 'node:util'
import logger from '@overleaf/logger'
import { readUntrusted, within, writeFile } from './UntrustedFiles.js'

// far above what a main file can have
const MAX_SIZE = 100 * 1024 * 1024

const PREFIX =
  '\\PassOptionsToPackage{draft}{graphicx}\\PassOptionsToPackage{draft}{graphics}'

async function injectDraftMode(compileDir, filename) {
  const buffer = await within(compileDir, filename, file =>
    readUntrusted(file, MAX_SIZE)
  )
  const content = buffer.toString('utf8')
  const modifiedContent = PREFIX + content
  logger.debug(
    {
      content: content.slice(0, 1024), // \documentclass is normally v near the top
      modifiedContent: modifiedContent.slice(0, 1024),
      filename,
    },
    'injected draft class'
  )
  await writeFile(compileDir, filename, modifiedContent)
}

export default {
  PREFIX,
  injectDraftMode: callbackify(injectDraftMode),
  promises: { injectDraftMode },
}
