import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'

export type ConfirmActionModalProps = {
  show: boolean
  title: string
  body: ReactNode
  confirmLabel: string
  variant?: 'primary' | 'danger'
  busy?: boolean
  error?: string | null
  onConfirm(): void
  onHide(): void
}

/** Native OLModal confirmation dialog for destructive or high-impact admin actions. */
export default function ConfirmActionModal({
  show,
  title,
  body,
  confirmLabel,
  variant = 'danger',
  busy = false,
  error = null,
  onConfirm,
  onHide,
}: ConfirmActionModalProps) {
  const { t } = useTranslation()
  const isDanger = variant === 'danger'

  return (
    <OLModal show={show} onHide={onHide} size="sm" themed>
      <OLModalHeader>
        <OLModalTitle className="d-flex align-items-center gap-2">
          {isDanger && <MaterialIcon type="warning" className="text-danger" />}
          {title}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {error ? (
          <Notification type="error" content={error} className="mb-3" />
        ) : null}
        {body}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide} disabled={busy}>
          {t('cancel', 'Cancel')}
        </OLButton>
        <OLButton
          variant={variant}
          onClick={onConfirm}
          disabled={busy}
          isLoading={busy}
        >
          {confirmLabel}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
