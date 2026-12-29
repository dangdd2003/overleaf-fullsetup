import { useCallback, useMemo, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useRailContext } from '@/features/ide-react/context/rail-context'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { useBibliographyDocId } from '@/features/ide-settings/hooks/use-bibliography-doc-id'
import useSaveUserSettings from '@/features/ide-settings/hooks/use-save-user-settings'
import OLButton from '@/shared/components/ol/ol-button'
import OLFormCheckbox from '@/shared/components/ol/ol-form-checkbox'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormText from '@/shared/components/ol/ol-form-text'
import {
  OLModal,
  OLModalBody,
  OLModalFooter,
  OLModalHeader,
  OLModalTitle,
} from '@/shared/components/ol/ol-modal'
import { Select } from '@/shared/components/select'
import { useFileTreeData } from '@/shared/context/file-tree-data-context'
import { useFeatureFlag } from '@/shared/context/split-test-context'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import { PROVIDER_NAMES } from '../library/providers'
import { getReferencesAccess, liveSearchProviders } from './references-access'
import ZoteroLibrariesSelect from './zotero-libraries-select'
import '../../stylesheets/reference-picker.scss'

type SearchStyle = 'advanced' | 'simple'

const SEARCH_STYLES: SearchStyle[] = ['advanced', 'simple']

export default function ReferenceSearchSettingsModal({
  show,
}: {
  show: boolean
}) {
  const { t } = useTranslation()
  const { setActiveModal } = useRailContext()
  const themed = useFeatureFlag('themed-modals')
  const handleHide = useCallback(() => setActiveModal(null), [setActiveModal])

  return (
    <OLModal
      show={show}
      onHide={handleHide}
      themed={themed}
      className="references-search-settings"
    >
      <OLModalHeader>
        <OLModalTitle>{t('reference_search_settings')}</OLModalTitle>
      </OLModalHeader>
      <OLModalBody>
        <ReferenceSearchSettingsForm />
      </OLModalBody>
      <OLModalFooter>
        <OLButton variant="secondary" onClick={handleHide}>
          {t('close')}
        </OLButton>
      </OLModalFooter>
    </OLModal>
  )
}

export function ReferenceSearchSettingsForm() {
  const { t } = useTranslation()
  const { userSettings } = useUserSettingsContext()
  const saveUserSettings = useSaveUserSettings()

  const liveAvailable = Boolean(getReferencesAccess()?.liveReferenceSearch)
  const style: SearchStyle =
    liveAvailable && userSettings.referencesSearchMode === 'advanced'
      ? 'advanced'
      : 'simple'
  const providers = liveSearchProviders()

  return (
    <>
      <OLFormGroup
        className={liveAvailable ? undefined : 'references-search-unavailable'}
      >
        <Select
          label={t('reference_search_style')}
          items={SEARCH_STYLES}
          itemToString={item =>
            item === 'advanced'
              ? t('advanced_reference_search_mode')
              : t('simple_search_mode')
          }
          itemToKey={item => item}
          disabled={!liveAvailable}
          selected={style}
          selectedIcon
          onSelectedItemChanged={item =>
            item && saveUserSettings('referencesSearchMode', item)
          }
        />
        <p className="references-search-style-description">
          {style === 'advanced'
            ? t(
                'allows_to_search_by_author_title_etc_possible_to_pull_results_directly_from_your_reference_manager_if_connected'
              )
            : t('search_bib_files_and_library_by_citekey')}
        </p>
      </OLFormGroup>

      {style === 'advanced' && (
        <>
          {providers.length === 0 && (
            <p>
              <Trans
                i18nKey="to_pull_results_directly_from_your_reference_manager_enable_one_of_the_available_reference_manager_integrations"
                components={[
                  // eslint-disable-next-line jsx-a11y/anchor-has-content, react/jsx-key
                  <a href="/user/settings#references" />,
                ]}
              />
            </p>
          )}
          {providers.length > 0 && (
            <OLFormGroup>
              {providers.map(provider => (
                <OLFormCheckbox
                  key={provider}
                  id={`reference-search-${provider}`}
                  label={t('include_results_from_your_x_account', {
                    provider: PROVIDER_NAMES[provider],
                  })}
                  checked={userSettings[provider].enabled}
                  onChange={event =>
                    saveUserSettings(provider, {
                      ...userSettings[provider],
                      enabled: event.target.checked,
                    })
                  }
                />
              ))}
            </OLFormGroup>
          )}
          {providers.includes('zotero') && userSettings.zotero.enabled && (
            <ZoteroLibrariesSelect />
          )}
          <MainBibliographySelect />
        </>
      )}
    </>
  )
}

/** The same setting as the row in the editor settings. */
function MainBibliographySelect() {
  const { t } = useTranslation()
  const { docs } = useFileTreeData()
  const { write } = usePermissionsContext()
  const { mainBibliographyDocId, setMainBibliographyDocId } =
    useBibliographyDocId()
  const [saving, setSaving] = useState(false)

  const bibFiles = useMemo(
    () =>
      (docs ?? [])
        .filter(({ doc }) => doc.name.toLowerCase().endsWith('.bib'))
        .map(({ doc, path }) => ({ id: doc.id, path })),
    [docs]
  )

  return (
    <OLFormGroup>
      <Select
        label={t('main_bibliography_file_for_this_project')}
        items={bibFiles}
        itemToString={item => item?.path ?? ''}
        itemToKey={item => item.id}
        defaultText={t('select_a_file')}
        // The editor settings show the first file when none is saved
        selected={
          bibFiles.find(({ id }) => id === mainBibliographyDocId) ?? bibFiles[0]
        }
        selectedIcon
        loading={saving}
        disabled={!write || bibFiles.length === 0}
        onSelectedItemChanged={item => {
          if (!item) return
          setSaving(true)
          setMainBibliographyDocId(item.id).finally(() => setSaving(false))
        }}
      />
      <OLFormText>
        {t(
          'this_is_the_file_that_references_pulled_from_your_reference_manager_will_be_added_to'
        )}
      </OLFormText>
    </OLFormGroup>
  )
}
