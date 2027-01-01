import getMeta from '@/utils/meta'

export type SyncSwitchKey =
  | 'githubSync'
  | 'gitlabSync'
  | 'giteaSync'
  | 'dropboxSync'
  | 'nextcloudSync'
  | 'googleDrive'

// What the editor page already knows about a sync integration, so its card
// shows at once instead of after the status request.
export function getSyncAccess(key: SyncSwitchKey) {
  return { turnedOff: getMeta('ol-syncSwitches')?.[key] === false }
}
