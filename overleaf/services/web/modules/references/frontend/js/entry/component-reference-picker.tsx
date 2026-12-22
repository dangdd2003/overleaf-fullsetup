import { useEffect, useMemo, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import getMeta from '@/utils/meta'
import { postJSON } from '@/infrastructure/fetch-json'
import { debugConsole } from '@/utils/debugging'
import { useReferencesContext } from '@/features/ide-react/context/references-context'
import { registerCitationPicker } from '@/features/source-editor/extensions/citation-picker-bus'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import ReferencePickerDialog from '../citations/reference-picker-dialog'
import { setProjectEntries } from '../citations/project-entries'
import { clearSearchCaches } from '../citations/search'
import { searchedProviders } from '../providers/references-access'

let librarySyncRequested = false

const INDEX_RETRY_MS = 2000

export default function ReferencePickerHost() {
  const access = getMeta('ol-ExposedSettings')?.references
  const { referenceKeys, searchLocalReferences } = useReferencesContext()
  const { userSettings } = useUserSettingsContext()
  const [view, setView] = useState<EditorView | null>(null)
  // Counts the times that the project's entries were read
  const [indexed, setIndexed] = useState(0)
  const pickerEnabled = Boolean(access?.referencePicker)
  const librarySync = Boolean(access?.librarySync)
  const providers = useMemo(
    () => searchedProviders(userSettings),
    [userSettings]
  )

  // Opening a project syncs the Library, if the last sync is old enough
  useEffect(() => {
    if (!librarySync || librarySyncRequested) return
    librarySyncRequested = true
    postJSON('/library/sync', { body: { force: false } }).catch(
      debugConsole.error
    )
  }, [librarySync])

  // Other accounts or libraries are searched from now on
  useEffect(clearSearchCaches, [userSettings.zotero, userSettings.mendeley])

  useEffect(() => {
    if (!pickerEnabled) return
    return registerCitationPicker(setView)
  }, [pickerEnabled])

  // Read once for each time the .bib files are indexed, not for each search
  useEffect(() => {
    let current = true
    const read = async () => {
      const { hits } = await searchLocalReferences('')
      if (!current) return
      window.clearInterval(retry)
      setProjectEntries(
        hits.map(({ _source }) => ({
          source: 'project',
          key: _source.EntryKey,
          fields: _source.Fields,
        }))
      )
      setIndexed(count => count + 1)
    }
    // Another search at the same time can take the answer of this one
    const retry = window.setInterval(read, INDEX_RETRY_MS)
    read()
    return () => {
      current = false
      window.clearInterval(retry)
    }
  }, [referenceKeys, searchLocalReferences])

  if (!pickerEnabled || !view) return null

  return (
    <ReferencePickerDialog
      view={view}
      includeLibrary={Boolean(access?.library)}
      providers={providers}
      indexed={indexed}
      isProjectKey={key => referenceKeys.has(key)}
      onClose={() => setView(null)}
    />
  )
}
