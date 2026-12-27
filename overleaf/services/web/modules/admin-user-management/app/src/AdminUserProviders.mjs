import Settings from '@overleaf/settings'

// The credentials of one integration, as an admin links and unlinks them.
// Unlink goes through the same function as the user's own unlink, so
// credentials, server-side clones and the module's account cleanup all run.
export async function providerCredentials(provider) {
  // Unlink as the user's own button does: credentials and server-side clones go
  if (provider === 'googleDrive' && Settings.enableGoogleDriveSync) {
    const { default: GoogleDriveOAuthManager } = await import(
      '../../../google-drive-sync/app/src/GoogleDriveOAuthManager.mjs'
    )
    return {
      getCredentials: async userId =>
        (await GoogleDriveOAuthManager.isLinked(userId)).isLinked,
      deleteCredentials: GoogleDriveOAuthManager.unlinkAccount,
    }
  }
  if (provider === 'gitlab' && Settings.enableGitlabSync) {
    const credentials = (await import('../../../gitlab-sync/app/src/GitLabCredentialsManager.mjs')).default.promises
    const { manager } = await import('../../../gitlab-sync/app/src/GitLabSyncProvider.mjs')
    return { getCredentials: credentials.getCredentials, deleteCredentials: manager.promises.unlinkAccount }
  }
  if (provider === 'gitea' && Settings.enableGiteaSync) {
    const credentials = (await import('../../../gitea-sync/app/src/GiteaCredentialsManager.mjs')).default.createGiteaCredentialsManager({}).promises
    const { manager } = await import('../../../gitea-sync/app/src/GiteaSyncProvider.mjs')
    return { getCredentials: credentials.getCredentials, deleteCredentials: manager.promises.unlinkAccount }
  }
  if (provider === 'nextcloud' && Settings.enableNextcloudSync) {
    const { NextcloudCredentials } = await import('../../../nextcloud-sync/app/src/models/NextcloudSyncModels.mjs')
    const account = (await import('../../../nextcloud-sync/app/src/NextcloudAccount.mjs')).default
    return { getCredentials: userId => NextcloudCredentials.findOne({ user_id: userId }), deleteCredentials: account.unlink }
  }
  if (provider === 'dropbox' && Settings.enableDropboxSync) {
    return (await import('../../../dropbox-sync/app/src/DropboxCredentialsManager.mjs')).default
  }
  if (['zotero', 'mendeley'].includes(provider) && Settings.enableReferences) {
    const { isProviderConfigured } = await import('../../../references/app/src/ReferencesAccess.mjs')
    if (!isProviderConfigured(provider)) return
    // Linked status comes from getReferenceLinks; only unlink uses this
    const { unlinkAccount } = await import('../../../references/app/src/ProvidersController.mjs')
    return { deleteCredentials: userId => unlinkAccount(userId, provider) }
  }
}
