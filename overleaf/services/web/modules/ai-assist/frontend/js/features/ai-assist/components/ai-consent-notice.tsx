import React from 'react'
import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import {
  AiConsentPromptMessageBody,
  AiConsentPromptMessageHeader,
} from '@/shared/components/ai-consent-prompt-message'
import OLButton from '@/shared/components/ol/ol-button'
import MaterialIcon from '@/shared/components/material-icon'

export interface AiConsentNoticeProps {
  /**
   * 'info' renders the blue Overleaf-style info notification banner (used in
   * Settings and docked panels).
   * 'warning' renders the warm warning Terms of Service container (used inside
   * floating AI context menus and generator cards).
   */
  variant?: 'info' | 'warning'
  onConsent?: () => void
  onDismiss?: () => void
}

export default function AiConsentNotice({
  variant = 'info',
  onConsent,
  onDismiss,
}: AiConsentNoticeProps) {
  const { t } = useTranslation()

  if (variant === 'warning') {
    return (
      <div className="ai-context-menu-rebrand__error">
        <div
          className="ai-context-menu-rebrand__error__panel error-container error-container--warning"
          role="alert"
        >
          <div className="error-container__icon">
            <MaterialIcon type="warning" />
          </div>
          <div className="error-container__content-wrapper">
            <div className="error-container__title">
              {t('ai_consent_terms_of_service', 'Terms of Service')}
            </div>
            <div className="error-container__content">
              <div className="clickable-error-content">
                <div className="clickable-error-content__body">
                  <div className="ai-consent-warning-body">
                    <AiConsentPromptMessageHeader className="ai-consent-warning-subtitle" />
                    <AiConsentPromptMessageBody listClassName="ai-consent-warning-list" />
                  </div>
                </div>
                <div className="clickable-error-content__footer">
                  <OLButton type="button" variant="ghost" onClick={onConsent}>
                    {t('ok', 'OK')}
                  </OLButton>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <Notification
      type="info"
      isActionBelowContent
      isDismissible={Boolean(onDismiss)}
      onDismiss={onDismiss}
      className="ai-consent"
      title={<AiConsentPromptMessageHeader className="ai-consent-title" />}
      content={<AiConsentPromptMessageBody />}
      action={
        <OLButton
          type="button"
          variant="secondary"
          size="sm"
          onClick={onConsent}
        >
          {t('ai_assist_accept_and_continue', 'Accept and continue')}
        </OLButton>
      }
    />
  )
}
