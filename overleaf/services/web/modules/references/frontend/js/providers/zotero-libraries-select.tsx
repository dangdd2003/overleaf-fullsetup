import { useEffect, useId } from 'react'
import { useTranslation } from 'react-i18next'
import useSaveUserSettings from '@/features/ide-settings/hooks/use-save-user-settings'
import MaterialIcon from '@/shared/components/material-icon'
import {
  OLDropdown,
  OLDropdownItem,
  OLDropdownMenu,
  OLDropdownToggle,
} from '@/shared/components/ol/ol-dropdown-menu'
import OLFormGroup from '@/shared/components/ol/ol-form-group'
import OLFormLabel from '@/shared/components/ol/ol-form-label'
import OLFormText from '@/shared/components/ol/ol-form-text'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import type { UserSettings } from '../../../../../types/user-settings'
import LibraryLoadError from './library-load-error'
import { useProviderLibraries } from './use-provider-libraries'

/** Which of the account's Zotero libraries a live search includes. */
export default function ZoteroLibrariesSelect() {
  const { t } = useTranslation()
  const id = useId()
  const { userSettings } = useUserSettingsContext()
  const saveUserSettings = useSaveUserSettings()
  const { libraries, loading, error } = useProviderLibraries('zotero', true)
  const { zotero } = userSettings
  const noneSelected =
    zotero.disablePersonalLibrary && zotero.groups.length === 0

  // The personal library is searched when none is selected
  const save = (settings: UserSettings['zotero']) =>
    saveUserSettings('zotero', {
      ...settings,
      disablePersonalLibrary:
        settings.disablePersonalLibrary && settings.groups.length > 0,
    })

  useEffect(() => {
    if (noneSelected) save(zotero)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noneSelected])

  const options = [
    {
      id: 'personal',
      name: t('personal_library'),
      checked: !zotero.disablePersonalLibrary || noneSelected,
      toggle: () =>
        save({
          ...zotero,
          disablePersonalLibrary: !zotero.disablePersonalLibrary,
        }),
    },
    ...libraries
      .filter(({ libraryType }) => libraryType === 'group')
      .map(({ libraryId, name }) => {
        const checked = zotero.groups.some(group => group.id === libraryId)
        return {
          id: libraryId,
          name,
          checked,
          toggle: () =>
            save({
              ...zotero,
              groups: checked
                ? zotero.groups.filter(group => group.id !== libraryId)
                : [...zotero.groups, { id: libraryId }],
            }),
        }
      }),
  ]
  const selected = options.filter(({ checked }) => checked)

  return (
    <OLFormGroup>
      <OLFormLabel htmlFor={id}>
        {t('reference_manager_searched_groups', { provider: 'Zotero' })}{' '}
        {loading && <OLSpinner size="sm" />}
      </OLFormLabel>
      <OLDropdown autoClose="outside" className="select-wrapper">
        <OLDropdownToggle
          id={id}
          as="button"
          className="form-control select-trigger"
        >
          <span className="text-truncate">
            {selected.map(({ name }) => name).join(', ')}
          </span>
          <MaterialIcon type="keyboard_arrow_down" />
        </OLDropdownToggle>
        <OLDropdownMenu className="w-100">
          {options.map(({ id, name, checked, toggle }) => (
            <li role="none" key={id}>
              <OLDropdownItem
                as="button"
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                leadingIcon={
                  checked ? 'check' : <OLDropdownItem.EmptyLeadingIcon />
                }
                onClick={toggle}
              >
                {name}
              </OLDropdownItem>
            </li>
          ))}
        </OLDropdownMenu>
      </OLDropdown>
      <OLFormText>
        {t(
          'references_from_these_libraries_will_be_included_in_your_reference_search_results'
        )}
      </OLFormText>
      {error ? <LibraryLoadError provider="zotero" error={error} /> : null}
    </OLFormGroup>
  )
}
