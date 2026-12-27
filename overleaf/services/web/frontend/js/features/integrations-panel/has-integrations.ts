import getMeta from '@/utils/meta'

// Every integration that adds a card to the panel. Without any, the editor
// shows no Integrations button.
export function hasIntegrations(): boolean {
  const { isOverleaf, references } = getMeta('ol-ExposedSettings')
  return Boolean(
    isOverleaf ||
      getMeta('ol-gitBridgeEnabled') ||
      getMeta('ol-githubSyncEnabled') ||
      getMeta('ol-gitlabSyncEnabled') ||
      getMeta('ol-giteaSyncEnabled') ||
      getMeta('ol-dropboxSyncEnabled') ||
      getMeta('ol-nextcloudSyncEnabled') ||
      getMeta('ol-googleDriveSyncEnabled') ||
      references?.providers.zotero ||
      references?.providers.mendeley
  )
}
