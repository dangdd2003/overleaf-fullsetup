import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormControl from '@/shared/components/ol/ol-form-control'
import { copyTextToClipboard } from '../../utils/clipboard'

// A link in a read-only field, with a button that copies it
export default function CopyLink({
  value,
  label,
}: {
  value: string
  label: string
}) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)

  return (
    <div className="d-flex gap-2 align-items-center">
      <OLFormControl
        readOnly
        size="sm"
        aria-label={label}
        value={value}
        onFocus={e => e.currentTarget.select()}
      />
      <OLButton
        variant="secondary"
        size="sm"
        leadingIcon={copied ? 'check' : 'content_copy'}
        onClick={() => setCopied(copyTextToClipboard(value))}
      >
        {copied ? t('copied', 'Copied') : t('copy', 'Copy')}
      </OLButton>
    </div>
  )
}
