import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import getMeta from '@/utils/meta'
import LinkingStatus from '@/features/settings/components/linking/status'
import NextcloudLogo from './nextcloud-logo'

type NextcloudStatus = {
  linked: boolean
  username: string | null
  serverUrl: string | null
  turnedOff: boolean
  reconnectRequired: boolean
}

export default function NextcloudSettingsWidget() {
  if (!getMeta('ol-nextcloudSyncEnabled')) return null
  return <NextcloudSettingsWidgetInner />
}

function NextcloudSettingsWidgetInner() {
  const { t } = useTranslation()
  const csrfToken = getMeta('ol-csrfToken')
  const [status, setStatus] = useState<NextcloudStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [serverUrl, setServerUrl] = useState('')
  const [showUnlinkModal, setShowUnlinkModal] = useState(false)
  const [working, setWorking] = useState(false)
  const [polling, setPolling] = useState(false)
  const [error, setError] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/auth/nextcloud/status', { credentials: 'same-origin' })
      const data: NextcloudStatus | null = res.ok ? await res.json() : null
      setStatus(data)
      if (data?.serverUrl) setServerUrl(data.serverUrl)
    } catch {
      setStatus(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    if (!polling) return
    let active = true
    let inFlight = false
    const timer = window.setInterval(async () => {
      if (inFlight) return
      inFlight = true
      try {
        const res = await fetch('/auth/nextcloud/poll', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-Csrf-Token': csrfToken ?? '' },
        })
        if (!res.ok) throw new Error('Polling failed')
        const data = await res.json()
        if (active && data.linked) {
          setPolling(false)
          void refresh()
        }
      } catch {
        if (active) {
          setPolling(false)
          setError(true)
        }
      } finally {
        inFlight = false
      }
    }, 3000)
    return () => { active = false; window.clearInterval(timer) }
  }, [polling, csrfToken, refresh])

  const handleLink = useCallback(async () => {
    setWorking(true)
    setError(false)
    try {
      const res = await fetch('/auth/nextcloud/link', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Csrf-Token': csrfToken ?? '' },
        body: JSON.stringify({ serverUrl }),
      })
      if (!res.ok) throw new Error('Link failed')
      const data = await res.json()
      const loginUrl = new URL(data.loginUrl)
      if (loginUrl.protocol !== 'https:' && loginUrl.protocol !== 'http:') throw new Error('Invalid login URL')
      window.open(loginUrl.href, '_blank', 'noopener,noreferrer')
      setPolling(true)
    } catch {
      setError(true)
    } finally {
      setWorking(false)
    }
  }, [csrfToken, serverUrl])

  const handleUnlink = useCallback(async () => {
    setWorking(true)
    try {
      const res = await fetch('/auth/nextcloud/unlink', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Csrf-Token': csrfToken ?? '' },
      })
      if (res.ok) window.location.reload()
    } finally {
      setWorking(false)
    }
  }, [csrfToken])

  if (loading || !status) return null
  // Nothing to link or unlink when an admin turned Nextcloud off
  if (status.turnedOff && !status.linked) return null

  return (
    <div className="settings-widget-container">
      <div>
        <NextcloudLogo size={40} />
      </div>
      <div className="description-container">
        <div className="title-row"><h4>Nextcloud</h4></div>
        <p className="small">{t('nextcloud_sync_link_description', 'Keep your projects in sync with a folder in your Nextcloud.')}</p>
        {status.linked && status.username ? <LinkingStatus status="success" description={status.username} /> : null}
      </div>
      <div className="gap-2">
        {error ? <Notification type="error" content={t('nextcloud_sync_link_failed', 'Nextcloud could not be linked. Try again.')} /> : null}
        {status.reconnectRequired ? <Notification type="warning" content={t('nextcloud_sync_reconnect_required', 'Your Nextcloud connection has expired. Reconnect to resume syncing.')} /> : null}
        {!status.turnedOff && (!status.linked || status.reconnectRequired) ? (
          <>
            <label htmlFor="nextcloud-server-url">{t('nextcloud_sync_server_url', 'Nextcloud server URL')}</label>
            <input id="nextcloud-server-url" className="form-control" type="url" value={serverUrl} onChange={event => setServerUrl(event.target.value)} />
            <OLButton variant="secondary" disabled={working || polling || !serverUrl} onClick={() => void handleLink()}>
              {status.reconnectRequired ? t('nextcloud_sync_reconnect', 'Reconnect Nextcloud') : t('nextcloud_sync_link', 'Link to Nextcloud')}
            </OLButton>
            {polling ? <p>{t('nextcloud_sync_waiting', 'Waiting for Nextcloud authorization...')}</p> : null}
          </>
        ) : null}
        {status.linked ? <OLButton variant="danger-ghost" onClick={() => setShowUnlinkModal(true)}>{t('nextcloud_sync_unlink', 'Unlink Nextcloud')}</OLButton> : null}
      </div>
      <OLModal show={showUnlinkModal} onHide={() => setShowUnlinkModal(false)} aria-labelledby="unlink-nextcloud-modal-title">
        <OLModalHeader><OLModalTitle id="unlink-nextcloud-modal-title">{t('nextcloud_sync_unlink', 'Unlink Nextcloud')}</OLModalTitle></OLModalHeader>
        <OLModalBody><p>{t('nextcloud_sync_unlink_warning', 'Unlinking removes Overleaf access to your Nextcloud. Linked projects stop syncing until you link again.')}</p></OLModalBody>
        <OLModalFooter>
          <OLButton variant="secondary" onClick={() => setShowUnlinkModal(false)}>{t('cancel', 'Cancel')}</OLButton>
          <OLButton variant="danger-ghost" onClick={handleUnlink} disabled={working}>{t('nextcloud_sync_unlink', 'Unlink Nextcloud')}</OLButton>
        </OLModalFooter>
      </OLModal>
    </div>
  )
}
