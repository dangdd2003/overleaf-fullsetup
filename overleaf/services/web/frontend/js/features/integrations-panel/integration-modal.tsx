import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import { useFeatureFlag } from '@/shared/context/split-test-context'

type IntegrationModalProps = {
  id: string
  show: boolean
  onHide: () => void
  icon: ReactNode
  title: string
  children: ReactNode
  // Footer buttons shown after Close, e.g. the primary action
  actions?: ReactNode
  // Footer button pinned to the left, e.g. Unlink
  secondaryAction?: ReactNode
  // Replaces the whole footer, e.g. Cancel and Unlink on a confirmation step
  footer?: ReactNode
}

// The modal every Integrations panel row opens: logo and name in the title,
// status and actions in the body, Close and the main action in the footer.
export default function IntegrationModal({
  id,
  show,
  onHide,
  icon,
  title,
  children,
  actions,
  secondaryAction,
  footer,
}: IntegrationModalProps) {
  const { t } = useTranslation()
  const themed = useFeatureFlag('themed-modals')
  const titleId = `${id}-modal-title`

  return (
    <OLModal
      themed={themed}
      show={show}
      onHide={onHide}
      className="integration-modal"
      animation
      data-testid={`${id}-modal`}
      aria-labelledby={titleId}
    >
      <OLModalHeader closeButton>
        <OLModalTitle id={titleId} as="h2" className="integration-modal-title">
          <span className="integration-modal-icon" aria-hidden="true">
            {icon}
          </span>
          {title}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>{children}</OLModalBody>
      <OLModalFooter>
        {footer ?? (
          <>
            {secondaryAction ? (
              <div className="me-auto">{secondaryAction}</div>
            ) : null}
            <OLButton variant="secondary" onClick={onHide}>
              {t('close')}
            </OLButton>
            {actions}
          </>
        )}
      </OLModalFooter>
    </OLModal>
  )
}

// Accounts are linked in Account settings. A new tab keeps the editor open.
export function AccountSettingsButton({
  section,
}: {
  section: 'project-sync' | 'references'
}) {
  const { t } = useTranslation()
  return (
    <OLButton
      variant="primary"
      href={`/user/settings#${section}`}
      target="_blank"
      rel="noopener noreferrer"
      trailingIcon="open_in_new"
    >
      {t('go_to_account_settings')}
    </OLButton>
  )
}
