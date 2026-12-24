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
import DropboxLogoBlack from '@/shared/svgs/dropbox-logo-black'
import LinkingStatus from '@/features/settings/components/linking/status'

type DropboxStatus = {
  linked: boolean
  username: string | null
  turnedOff: boolean
  reconnectRequired: boolean
}

// The OAuth callback redirects back here with ?dropbox=<result>
const RESULT_CODES = ['invalid_state', 'denied', 'error', 'not_configured']

export function DropboxSettingsWidget() {
  if (!getMeta('ol-dropboxSyncEnabled')) return null
  return <DropboxSettingsWidgetInner />
}

function DropboxSettingsWidgetInner() {
  const { t } = useTranslation()
  const csrfToken = getMeta('ol-csrfToken')

  const [status, setStatus] = useState<DropboxStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [showUnlinkModal, setShowUnlinkModal] = useState(false)
  const [working, setWorking] = useState(false)
  const [linkResult] = useState(() => {
    const result = new URLSearchParams(window.location.search).get('dropbox')
    return result && RESULT_CODES.includes(result) ? result : null
  })

  useEffect(() => {
    fetch('/auth/dropbox/status', { credentials: 'same-origin' })
      .then(res => (res.ok ? res.json() : null))
      .then(data => setStatus(data))
      .catch(() => setStatus(null))
      .finally(() => setLoading(false))
  }, [])

  const handleUnlink = useCallback(async () => {
    setWorking(true)
    try {
      const res = await fetch('/auth/dropbox/unlink', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Csrf-Token': csrfToken ?? '' },
      })
      if (res.ok) {
        window.location.reload()
      }
    } finally {
      setWorking(false)
    }
  }, [csrfToken])

  if (loading || !status) return null

  const turnedOff = status.turnedOff
  // Nothing to link or unlink when an admin turned Dropbox off
  if (turnedOff && !status.linked) return null

  const logoAndDescription = (
    <>
      <div>
        <DropboxLogoBlack size={40} />
      </div>
      <div className="description-container">
        <div className="title-row">
          <h4>Dropbox</h4>
        </div>
        <p className="small">
          {t(
            'dropbox_sync_link_description',
            'Keep your projects in sync with a folder in your Dropbox.'
          )}
        </p>
        {status.linked && status.username ? (
          <LinkingStatus status="success" description={status.username} />
        ) : null}
      </div>
    </>
  )

  const resultNotice = linkResult ? (
    <Notification
      type="error"
      content={
        linkResult === 'not_configured'
          ? t(
              'account_linking_not_configured',
              'Linking __provider__ is not set up on this site. Please contact the administrator.',
              { provider: 'Dropbox' }
            )
          : t(
              'dropbox_sync_link_failed',
              'Dropbox could not be linked. Try again.'
            )
      }
    />
  ) : null

  if (!status.linked) {
    return (
      <div className="settings-widget-container">
        {logoAndDescription}
        <div>
          {resultNotice}
          <OLButton variant="secondary" href="/auth/dropbox/oauth">
            {t('dropbox_sync_link', 'Link to Dropbox')}
          </OLButton>
        </div>
      </div>
    )
  }

  return (
    <div className="settings-widget-container">
      {logoAndDescription}
      <div className="gap-2">
        {status.reconnectRequired ? (
          <Notification
            type="warning"
            content={t(
              'dropbox_sync_reconnect_required',
              'Your Dropbox connection has expired. Reconnect to resume syncing.'
            )}
          />
        ) : null}
        {status.reconnectRequired && !turnedOff ? (
          <OLButton variant="secondary" href="/auth/dropbox/oauth">
            {t('dropbox_sync_reconnect', 'Reconnect Dropbox')}
          </OLButton>
        ) : null}
        <OLButton
          variant="danger-ghost"
          onClick={() => setShowUnlinkModal(true)}
        >
          {t('dropbox_sync_unlink', 'Unlink Dropbox')}
        </OLButton>
      </div>
      <OLModal
        show={showUnlinkModal}
        onHide={() => setShowUnlinkModal(false)}
        aria-labelledby="unlink-dropbox-modal-title"
      >
        <OLModalHeader>
          <OLModalTitle id="unlink-dropbox-modal-title">
            {t('dropbox_sync_unlink', 'Unlink Dropbox')}
          </OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <p>
            {t(
              'dropbox_sync_unlink_warning',
              'Unlinking removes Overleaf access to your Dropbox. Linked projects stop syncing until you link again.'
            )}
          </p>
        </OLModalBody>
        <OLModalFooter>
          <OLButton
            variant="secondary"
            onClick={() => setShowUnlinkModal(false)}
          >
            {t('cancel', 'Cancel')}
          </OLButton>
          <OLButton
            variant="danger-ghost"
            onClick={handleUnlink}
            disabled={working}
          >
            {t('dropbox_sync_unlink', 'Unlink Dropbox')}
          </OLButton>
        </OLModalFooter>
      </OLModal>
    </div>
  )
}
