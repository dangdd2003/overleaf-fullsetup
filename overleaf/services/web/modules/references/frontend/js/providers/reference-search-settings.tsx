import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import ButtonSetting from '@/features/ide-settings/components/button-setting'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import { useLayoutContext } from '@/shared/context/layout-context'
import { getReferencesAccess } from './references-access'

/** The row in the editor settings. It opens the Reference search settings. */
export default function ReferenceSearchSetting() {
  const { t } = useTranslation()
  const { setActiveModal } = useRailContext()
  const { setSettingsShown } = useLayoutContext()
  const access = getReferencesAccess()

  const onClick = useCallback(() => {
    setActiveModal('reference-search')
    setSettingsShown(false)
  }, [setSettingsShown, setActiveModal])

  if (!access || !(access.referencePicker || access.citeAutocomplete)) {
    return null
  }

  return (
    <ButtonSetting
      id="reference-search-settings"
      label={t('reference_search_setting')}
      description={t('reference_search_info_new')}
      buttonText={t('settings')}
      onClick={onClick}
    />
  )
}
