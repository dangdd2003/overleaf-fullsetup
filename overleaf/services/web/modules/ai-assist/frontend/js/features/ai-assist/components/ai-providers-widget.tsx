import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { postJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import OLButton from '@/shared/components/ol/ol-button'
import Notification from '@/shared/components/notification'
import ConnectorsWidget from './connectors/connectors-widget'
import '../../../../stylesheets/ai-assist.scss'

export default function AiProvidersWidget({
  onReady,
}: {
  onReady?: () => void
}) {
  const { t } = useTranslation()
  const enabled = Boolean(getMeta('ol-aiAssistEnabled'))
  const [aiEnabled, setAiEnabled] = useState(
    () => getMeta('ol-showAiFeatures') === true
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => onReady?.(), [onReady])

  const toggleAiEnabled = async () => {
    const next = !aiEnabled
    setSaving(true)
    setError(false)
    try {
      await postJSON('/user/settings', {
        body: { aiFeatures: { enabled: next } },
      })
      setAiEnabled(next)
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  // A site admin turned AI off for this account: nothing to opt into
  if (!enabled || getMeta('ol-aiTurnedOffByAdmin')) return null

  return (
    <div className="linking-ai-assist">
      <div className="unboxed-setting-row">
        <div className="unboxed-setting-description">
          <h3 id="language-feedback">{t('ai_features', 'AI features')}</h3>
          <p>
            {t(
              'ai_assist_toggle_description',
              'This setting controls Overleaf AI, including AI assistant and Error Assist.'
            )}{' '}
            <a
              href="https://docs.overleaf.com/integrations-and-add-ons/ai-features"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('ai_assist_learn_more', 'Learn more about AI')}
            </a>
          </p>
        </div>
        <div className="ai-features-switch">
          {/* Keeps the width of the other label, so switching moves nothing */}
          <span className="btn invisible" aria-hidden="true">
            {aiEnabled
              ? t('enable_ai_features', 'Enable AI features')
              : t('disable_ai_features', 'Disable AI features')}
          </span>
          {aiEnabled ? (
            <OLButton
              variant="danger-ghost"
              type="button"
              disabled={saving}
              onClick={toggleAiEnabled}
            >
              {t('disable_ai_features', 'Disable AI features')}
            </OLButton>
          ) : (
            <OLButton
              variant="secondary"
              type="button"
              disabled={saving}
              onClick={toggleAiEnabled}
            >
              {t('enable_ai_features', 'Enable AI features')}
            </OLButton>
          )}
        </div>
      </div>
      {error && (
        <Notification
          type="error"
          content={t(
            'ai_assist_toggle_error',
            'AI features couldn’t be toggled. Please try again.'
          )}
        />
      )}

      <div className="settings-widgets-container linking-ai-assist-connectors">
        <ConnectorsWidget />
      </div>
    </div>
  )
}
