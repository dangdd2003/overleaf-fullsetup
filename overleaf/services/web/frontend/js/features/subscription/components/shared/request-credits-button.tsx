import { type FormEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FetchError, postJSON } from '@/infrastructure/fetch-json'
import Notification from '@/shared/components/notification'
import OLButton from '@/shared/components/ol/ol-button'
import OLForm from '@/shared/components/ol/ol-form'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import useCreditBalance from '../../hooks/use-credit-balance'
import type { CreditRequest } from '../../util/credit-balance'
import CreditRequestStatus from './credit-request-status'

// The server refuses a longer reason
const MAX_REASON_CHARS = 500

export function RequestCreditsModal({
  show,
  onHide,
}: {
  show: boolean
  onHide: () => void
}) {
  const { t } = useTranslation()
  const { balance, loading } = useCreditBalance(false, { enabled: show })
  const [reason, setReason] = useState('')
  const [sent, setSent] = useState<CreditRequest | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A focus refresh can bring the admin's answer to the request just sent
  const shown =
    balance && sent && balance.request?.id !== sent.id
      ? { ...balance, request: sent }
      : balance
  const pending = shown?.request?.status === 'pending'

  function hide() {
    setError(null)
    onHide()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    // Portals bubble to the React parent, which can be a form too
    event.stopPropagation()
    setSending(true)
    setError(null)
    try {
      const { request } = await postJSON<{ request: CreditRequest }>(
        '/ai-assist/credits/requests',
        { body: { reason: reason.trim() } }
      )
      setSent(request)
      setReason('')
    } catch (err) {
      const fetchError = err instanceof FetchError ? err : null
      if (fetchError?.data?.code === 'creditRequestPending') {
        setError(t('ai_credit_request_pending'))
      } else if (fetchError?.response?.status === 429) {
        setError(t('too_many_attempts'))
      } else {
        setError(t('generic_something_went_wrong'))
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <OLModal
      show={show}
      onHide={hide}
      aria-label={t('ai_request_more_credits')}
      animation
      themed
    >
      <OLModalHeader>
        <OLModalTitle>{t('ai_request_more_credits')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        {loading ? (
          <div role="status" className="text-center">
            <OLSpinner />
            <span className="visually-hidden">{t('loading')}</span>
          </div>
        ) : (
          <>
            {shown && <CreditRequestStatus balance={shown} />}
            {error && (
              <Notification type="error" className="mt-3" content={error} />
            )}
            {!pending && (
              <OLForm
                id="request-credits-form"
                className="mt-3"
                onSubmit={submit}
              >
                <OLFormGroup controlId="request-credits-reason">
                  <OLFormLabel>{t('ai_credit_request_reason')}</OLFormLabel>
                  <OLFormControl
                    as="textarea"
                    rows={4}
                    required
                    maxLength={MAX_REASON_CHARS}
                    value={reason}
                    onChange={event => setReason(event.target.value)}
                  />
                </OLFormGroup>
              </OLForm>
            )}
          </>
        )}
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={hide}>
          {pending ? t('close') : t('cancel')}
        </OLButton>
        {!loading && !pending && (
          <OLButton
            variant="primary"
            type="submit"
            form="request-credits-form"
            disabled={!reason.trim() || sending}
            isLoading={sending}
          >
            {t('send_request')}
          </OLButton>
        )}
      </OLModalFooter>
    </OLModal>
  )
}

// Asks the site admin for more AI credits. A popup that closes on a click
// outside it has to render the modal itself and pass `onClick`, or the modal
// would close with it.
export default function RequestCreditsButton({
  onClick,
}: {
  onClick?: () => void
}) {
  const { t } = useTranslation()
  const [show, setShow] = useState(false)
  return (
    <>
      <OLButton
        variant="primary"
        size="sm"
        onClick={onClick ?? (() => setShow(true))}
      >
        {t('ai_request_more_credits')}
      </OLButton>
      {!onClick && (
        <RequestCreditsModal show={show} onHide={() => setShow(false)} />
      )}
    </>
  )
}
