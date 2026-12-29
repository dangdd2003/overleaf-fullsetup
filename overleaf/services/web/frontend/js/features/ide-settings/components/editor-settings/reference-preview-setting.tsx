import { useProjectSettingsContext } from '@/features/ide-settings/context/project-settings-context'
import ToggleSetting from '../toggle-setting'
import { useTranslation } from 'react-i18next'

export default function ReferencePreviewSetting() {
  const { referencePreview, setReferencePreview } = useProjectSettingsContext()
  const { t } = useTranslation()

  return (
    <ToggleSetting
      id="referencePreview"
      label={t('reference_preview')}
      description={t('show_reference_preview_on_hover')}
      checked={referencePreview}
      onChange={setReferencePreview}
    />
  )
}
