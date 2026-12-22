import { useTranslation } from 'react-i18next'
import {
  OLModal,
  OLModalHeader,
  OLModalTitle,
  OLModalBody,
  OLModalFooter,
} from '@/shared/components/ol/ol-modal'
import OLButton from '@/shared/components/ol/ol-button'
import CopyLink from './copy-link'
import { uiLocale } from '../../utils/ui-dates'

export interface ResetLinkModalProps {
  show: boolean
  onHide: () => void
  email: string
  link: string
  expiresAt?: string
  activation?: boolean
}

// The password reset link for one account, to hand over when no email is sent
export default function ResetLinkModal({
  show,
  onHide,
  email,
  link,
  expiresAt,
  activation = false,
}: ResetLinkModalProps) {
  const { t } = useTranslation()
  const title = activation
    ? t('admin_activation_link_title', 'Activation link')
    : t('admin_reset_link_title', 'Password reset link')

  return (
    <OLModal show={show} onHide={onHide}>
      <OLModalHeader closeButton>
        <OLModalTitle>
          {title}
        </OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <p>
          {t(
            'admin_reset_link_help',
            'Share this link with __email__. It can be used once and expires on __date__.',
            {
              email,
              date: expiresAt ? new Date(expiresAt).toLocaleString(uiLocale()) : '—',
            }
          )}
        </p>
        <CopyLink
          value={link}
          label={title}
        />
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={onHide}>
          {t('close', 'Close')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}
