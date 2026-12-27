import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { OLDropdownItem } from '@/shared/components/ol/ol-dropdown-menu'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import useCreditBalance from '../../hooks/use-credit-balance'
import RequestCreditsButton from './request-credits-button'
import { CreditUsage, UsagePreview } from './credit-usage'

export default function UsageMenuItem({ menuOpen }: { menuOpen: boolean }) {
  const { t } = useTranslation()
  const [show, setShow] = useState(false)
  const { balance, loading } = useCreditBalance(false, {
    enabled: menuOpen || show,
  })

  return (
    <>
      <OLDropdownItem
        as="button"
        type="button"
        eventKey="usage"
        aria-haspopup="dialog"
        className="d-flex align-items-center justify-content-between"
        onClick={() => setShow(true)}
      >
        <span>{t('usage')}</span> <UsagePreview balance={balance} />
      </OLDropdownItem>
      <OLModal
        show={show}
        onHide={() => setShow(false)}
        aria-label={t('usage')}
        animation
        scrollable
        className="project-list-modal"
        themed
      >
        <OLModalHeader>
          <OLModalTitle>{t('usage')}</OLModalTitle>
        </OLModalHeader>
        <OLModalBody>
          <CreditUsage balance={balance} loading={loading} />
        </OLModalBody>
        {balance?.allowance !== null && (
          <OLModalFooter>
            <RequestCreditsButton />
          </OLModalFooter>
        )}
      </OLModal>
    </>
  )
}
