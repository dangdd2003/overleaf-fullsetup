import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { postJSON } from '@/infrastructure/fetch-json'
import getMeta from '@/utils/meta'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormSwitch from '@/shared/components/ol/ol-form-switch'
import Notification from '@/shared/components/notification'
import ConnectorsWidget from './connectors/connectors-widget'
import '../../../../stylesheets/ai-assist.scss'

export default function AiProvidersWidget() {
  const { t } = useTranslation()
  const enabled = Boolean(getMeta('ol-aiAssistEnabled'))
  const [aiEnabled, setAiEnabled] = useState(
    () => getMeta('ol-showAiFeatures') === true
  )
  const [reviewTools, setReviewTools] = useState(
    () => getMeta('ol-aiReviewTools') === true
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  const save = async (
    aiFeatures: { enabled: boolean } | { reviewTools: boolean },
    onSaved: () => void
  ) => {
    setSaving(true)
    setError(false)
    try {
      await postJSON('/user/settings', { body: { aiFeatures } })
      onSaved()
    } catch {
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  const toggleAiEnabled = () => {
    const next = !aiEnabled
    return save({ enabled: next }, () => setAiEnabled(next))
  }

  const toggleReviewTools = () => {
    const next = !reviewTools
    return save({ reviewTools: next }, () => setReviewTools(next))
  }

  // A site admin turned AI off for this account: nothing to opt into
  if (!enabled || getMeta('ol-aiTurnedOffByAdmin')) return null

  return (
    <div className="linking-ai-assist">
      <div className="unboxed-setting-row">
        <div className="unboxed-setting-description">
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
        <div>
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
      {getMeta('ol-aiReviewToolsAvailable') && (
        <div className="unboxed-setting-row">
          <div className="unboxed-setting-description">
            <p>
              {t(
                'ai_assist_review_tools_description',
                'Let AI and MCP apps add comments and suggest tracked changes in your projects. Other people in the project see them under your name.'
              )}
            </p>
          </div>
          <div>
            <OLFormSwitch
              id="ai-assist-review-tools"
              label={t(
                'ai_assist_review_tools_label',
                'AI comments and suggestions'
              )}
              checked={reviewTools}
              disabled={saving}
              onChange={toggleReviewTools}
            />
          </div>
        </div>
      )}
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
