import logger from '@overleaf/logger'

/**
 * Module hook that removes a provider's project link when the project changes
 * owner. The link uses the previous owner's account, so keeping it would go on
 * copying the new owner's work there. The new owner links their own account.
 *
 * Hooks run one after another and stop at the first error, so an error is only
 * logged: the other providers must still be unlinked.
 *
 * @param {object} args
 * @param {string} args.source
 * @param {() => boolean} args.isEnabled
 * @param {(projectId: string) => Promise<void>} args.unlink
 */
export function createOwnerChangeHook({ source, isEnabled, unlink }) {
  return {
    async projectOwnershipTransferred(projectId) {
      if (!isEnabled()) return
      try {
        await unlink(projectId)
      } catch (err) {
        logger.error({ err, projectId, source }, 'failed to unlink sync after an owner change')
      }
    },
  }
}
