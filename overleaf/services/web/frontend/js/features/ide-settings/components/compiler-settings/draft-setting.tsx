import { useTranslation } from 'react-i18next'
import { useDetachCompileContext as useCompileContext } from '@/shared/context/detach-compile-context'
import { useCallback, useMemo } from 'react'
import DropdownSetting from '../dropdown-setting'
import type { Option } from '../dropdown-setting'
import { useEditorAnalytics } from '@/shared/hooks/use-editor-analytics'

type CompileMode = 'normal' | 'current_page' | 'fast_draft'

export default function DraftSetting() {
  const {
    draft,
    setDraft,
    currentPageCompileAvailable,
    currentPageMode,
    setCurrentPageMode,
  } = useCompileContext()
  const { t } = useTranslation()
  const { sendEvent } = useEditorAnalytics()

  let mode: CompileMode = 'normal'
  if (draft) mode = 'fast_draft'
  else if (currentPageMode) mode = 'current_page'

  const changeMode = useCallback(
    (value: CompileMode) => {
      sendEvent('recompile-setting-changed', {
        setting: 'compile-mode',
        settingVal: value,
      })
      setDraft(value === 'fast_draft')
      setCurrentPageMode(value === 'current_page')
    },
    [sendEvent, setCurrentPageMode, setDraft]
  )

  const options = useMemo(() => {
    const list: Option<CompileMode>[] = [
      { label: t('normal'), value: 'normal' },
      { label: t('fast_draft'), value: 'fast_draft' },
    ]
    if (currentPageCompileAvailable) {
      list.splice(1, 0, { label: t('current_page'), value: 'current_page' })
    }
    return list
  }, [currentPageCompileAvailable, t])

  return (
    <DropdownSetting
      id="draft"
      label={t('compile_mode')}
      options={options}
      description={
        mode === 'current_page'
          ? t('current_page_mode_description')
          : t('switch_compile_mode_for_faster_draft_compilation')
      }
      value={mode}
      onChange={changeMode}
      width="wide"
    />
  )
}
