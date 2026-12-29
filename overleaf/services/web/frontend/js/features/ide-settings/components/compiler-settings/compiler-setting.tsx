import { useMemo } from 'react'
import { useProjectSettingsContext } from '@/features/ide-settings/context/project-settings-context'
import DropdownSetting from '../dropdown-setting'
import type { Option } from '../dropdown-setting'
import { useTranslation } from 'react-i18next'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { ProjectCompiler } from '@ol-types/project-settings'
import { useSetCompilationSettingWithEvent } from '@/features/ide-settings/hooks/use-set-compilation-setting'
import getMeta from '@/utils/meta'
import _ from 'lodash'

const canUsePhitex = () =>
  Boolean(getMeta('ol-safeCompilers')?.includes('phitex'))
const canUseTypst = () =>
  Boolean(getMeta('ol-safeCompilers')?.includes('typst'))

function getCompilerOptions(): Option<ProjectCompiler>[] {
  const compilerOptions = ['pdfLaTeX', 'LaTeX', 'XeLaTeX', 'LuaLaTeX']
  if (canUsePhitex()) {
    compilerOptions.push('PhiTeX')
  }
  if (canUseTypst()) {
    compilerOptions.push('Typst')
  }
  const defaultCompiler = getMeta('ol-defaultLatexCompiler') as ProjectCompiler
  const sortedOptions = _.sortBy(
    compilerOptions,
    option => option.toLowerCase() !== defaultCompiler.toLowerCase()
  )
  return sortedOptions.map(option => ({
    value: option.toLowerCase() as ProjectCompiler,
    label: option,
  }))
}

export default function CompilerSetting() {
  const { compiler, setCompiler } = useProjectSettingsContext()
  const compilerOptions = useMemo(() => getCompilerOptions(), [])
  const { t } = useTranslation()
  const { write } = usePermissionsContext()
  // what the server compiles with when PhiTeX or Typst is off for the project
  const usedCompiler =
    (compiler === 'phitex' && !canUsePhitex()) ||
    (compiler === 'typst' && !canUseTypst())
      ? (getMeta('ol-defaultLatexCompiler') as ProjectCompiler)
      : compiler
  const changeCompiler = useSetCompilationSettingWithEvent(
    'compiler',
    setCompiler
  )

  return (
    <DropdownSetting
      id="compiler"
      label={t('compiler')}
      description={
        usedCompiler === 'typst'
          ? undefined
          : t('the_latex_engine_used_for_compiling')
      }
      disabled={!write}
      options={compilerOptions}
      onChange={changeCompiler}
      value={usedCompiler}
      translateOptions="no"
    />
  )
}
