import React from 'react'
import { Trans, useTranslation } from 'react-i18next'

interface ConsentPromptMessageBodyProps {
  className?: string
  listClassName?: string
}

interface ConsentPromptMessageHeaderProps {
  className?: string
}

export const AiConsentPromptMessageHeader = ({
  className,
}: ConsentPromptMessageHeaderProps) => {
  const { t } = useTranslation()
  return (
    <div className={className}>
      {t(
        'ai_consent_title',
        'Supporting your writing and protecting your privacy'
      )}
    </div>
  )
}

export const AiConsentPromptMessageBody = ({
  className,
  listClassName,
}: ConsentPromptMessageBodyProps) => {
  const { t } = useTranslation()
  return (
    <div className={className}>
      <ul className={listClassName}>
        <li>
          {t(
            'ai_consent_bullet_features',
            'AI features in Overleaf—such as the AI assistant, inline suggestions, writing tools, and error fixes—help you draft, refine, and troubleshoot your LaTeX documents.'
          )}
        </li>
        <li>
          <Trans
            i18nKey="ai_consent_bullet_data"
            defaults="These features send relevant project content and prompts to the configured third-party AI provider (and any enabled web search or connector) to generate responses. Your data is only sent when you use or enable an AI feature, and is handled in accordance with our <0>privacy notice and terms</0>."
            components={[
              <a
                key="legal"
                href="https://docs.overleaf.com/integrations-and-add-ons/ai-features#data-privacy-and-responsible-use"
                target="_blank"
                rel="noopener noreferrer"
              />,
            ]}
          />
        </li>
        <li>
          {t(
            'ai_consent_bullet_accuracy',
            'Like any AI, Overleaf AI can make mistakes, generate inaccurate citations, or produce invalid LaTeX, so please review all suggestions and edits carefully before accepting them.'
          )}
        </li>
      </ul>
      <p>
        {t(
          'ai_consent_approval',
          'By accepting and using these features, you approve the use and sharing of your project data in this way.'
        )}
      </p>
    </div>
  )
}
