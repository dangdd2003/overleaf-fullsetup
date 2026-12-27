import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'

type LinkResult = { code: string }

// The link callback returns here with ?<provider>=<result>
function readResult(providerId: string): LinkResult | null {
  const code = new URLSearchParams(window.location.search).get(providerId)
  return code ? { code } : null
}

export default function CloudSyncLinkResult({
  providerId,
  label,
}: {
  providerId: string
  label: string
}) {
  const { t } = useTranslation()
  const [result] = useState<LinkResult | null>(() => readResult(providerId))

  // Read once, then keep the address bar clean
  useEffect(() => {
    if (!result) return
    const url = new URL(window.location.href)
    url.searchParams.delete(providerId)
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }, [result, providerId])

  if (!result) return null
  const { code } = result

  // The callbacks send connected, denied, invalid_state, not_configured or error
  if (code === 'connected') {
    return (
      <Notification
        type="success"
        content={t('cloud_sync_link_success', 'Linked to __provider__.', { provider: label })}
      />
    )
  }
  if (code === 'not_configured') {
    return (
      <Notification
        type="error"
        content={t('account_linking_not_configured', 'Linking __provider__ is not set up on this site. Please contact the administrator.', { provider: label })}
      />
    )
  }
  if (code === 'denied') {
    return (
      <Notification
        type="info"
        content={t('cloud_sync_link_cancelled', 'Linking __provider__ was cancelled.', { provider: label })}
      />
    )
  }
  return (
    <Notification
      type="error"
      content={t('cloud_sync_link_failed', 'Linking __provider__ failed. Try again.', { provider: label })}
    />
  )
}
