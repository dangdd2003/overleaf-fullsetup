import { useTranslation } from 'react-i18next'
import DropdownSetting from '@/features/ide-settings/components/dropdown-setting'
import ToggleSetting from '@/features/ide-settings/components/toggle-setting'
import type { SettingsSection } from '@/features/ide-settings/context/types'
import useSaveUserSettings from '@/features/ide-settings/hooks/use-save-user-settings'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import getMeta from '@/utils/meta'

export default function useSymbolPaletteSection(): SettingsSection | null {
  const { t } = useTranslation()
  const { userSettings } = useUserSettingsContext()
  const save = useSaveUserSettings()
  if (!getMeta('ol-symbolPaletteAvailable')) return null

  return {
    key: 'symbol-palette',
    title: t('symbol_palette'),
    settings: [
      {
        key: 'symbolPaletteAutoImport',
        component: (
          <ToggleSetting
            id="symbolPaletteAutoImport"
            label={t('symbol_palette_auto_import')}
            description={t('symbol_palette_auto_import_description')}
            checked={userSettings.symbolPaletteAutoImport ?? false}
            onChange={value => save('symbolPaletteAutoImport', value)}
          />
        ),
      },
      {
        key: 'symbolPaletteMathDelimiters',
        component: (
          <DropdownSetting
            id="symbolPaletteMathDelimiters"
            label={t('symbol_palette_math_delimiters')}
            description={t('symbol_palette_math_delimiters_description')}
            value={userSettings.symbolPaletteMathDelimiters ?? 'none'}
            options={[
              { value: 'none', label: t('symbol_palette_math_none') },
              { value: 'auto', label: t('symbol_palette_math_match_file') },
              { value: 'dollar', label: '$…$' },
              { value: 'paren', label: '\\(…\\)' },
            ]}
            onChange={value => save('symbolPaletteMathDelimiters', value)}
          />
        ),
      },
    ],
  }
}
