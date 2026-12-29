import { useProjectSettingsContext } from '@/features/ide-settings/context/project-settings-context'
import DropdownSetting from '../dropdown-setting'
import { useTranslation } from 'react-i18next'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import getMeta from '@/utils/meta'
import { useSetCompilationSettingWithEvent } from '@/features/ide-settings/hooks/use-set-compilation-setting'
import { useDetachCompileContext as useCompileContext } from '@/shared/context/detach-compile-context'

export default function TypstVersionSetting() {
  const { typstVersion, setTypstVersion } = useProjectSettingsContext()
  const { t } = useTranslation()
  const { write } = usePermissionsContext()
  const { isTypstProject } = useCompileContext()
  const changeTypstVersion = useSetCompilationSettingWithEvent(
    'typst-version',
    setTypstVersion
  )

  if (!isTypstProject) {
    return null
  }

  const versions = getMeta('ol-typstVersions')

  return (
    <DropdownSetting
      id="typstVersion"
      label={t('typst_version')}
      description={t('the_version_of_typst_used_for_compiling')}
      disabled={!write}
      options={versions.map(version => ({ value: version, label: version }))}
      onChange={changeTypstVersion}
      value={typstVersion || versions[0]}
      translateOptions="no"
    />
  )
}
