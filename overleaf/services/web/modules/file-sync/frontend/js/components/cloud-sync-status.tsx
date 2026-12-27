import MaterialIcon from '@/shared/components/material-icon'
import OLSpinner from '@/shared/components/ol/ol-spinner'

// One status line for the account settings row and the project window.
// Local to the cloud sync screens, so the SSO rows keep their own layout.
export type CloudSyncState = 'checking' | 'syncing' | 'ok' | 'error' | 'idle'

// The icon is as tall as one line of small text, so it sits on the first line
// and wrapped text continues under the text, not under the icon.
export default function CloudSyncStatus({
  state,
  text,
}: {
  state: CloudSyncState
  text: string
}) {
  return (
    <div className="cloud-sync-status small d-flex align-items-start">
      {state === 'idle' ? null : (
        <span
          className="d-flex align-items-center flex-shrink-0 me-2"
          style={{ height: 'var(--line-height-02)' }}
          aria-hidden="true"
        >
          <StatusIcon state={state} />
        </span>
      )}
      <span className="flex-grow-1">{text}</span>
    </div>
  )
}

function StatusIcon({ state }: { state: CloudSyncState }) {
  switch (state) {
    case 'ok':
      return (
        <MaterialIcon
          type="check_circle"
          className="settings-widget-status-icon status-success"
        />
      )
    case 'error':
      return (
        <MaterialIcon
          type="cancel"
          className="settings-widget-status-icon status-error"
        />
      )
    case 'syncing':
    case 'checking':
      return <OLSpinner size="sm" />
    default:
      return null
  }
}
