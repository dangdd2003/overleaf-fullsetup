import { SplitTestProvider } from '@/shared/context/split-test-context'
import { UserSettingsProvider } from '@/shared/context/user-settings-context'
import { TutorialProvider } from '@/shared/context/tutorial-context'
import { ProjectListProvider } from '@/features/project-list/context/project-list-context'
import { ColorPickerProvider } from '@/features/project-list/context/color-picker-context'
import useThemedPage from '@/shared/hooks/use-themed-page'
import LibraryPage from './library-page'

// The sidebar and navigation read the project list context, so the page runs
// inside the same providers as the dashboard. Its project filters and tags
// open the dashboard, as there is no project list on this page.
export default function LibraryRoot({ trashed }: { trashed: boolean }) {
  return (
    <ProjectListProvider navigationMode="redirect-to-filtered-projects">
      <ColorPickerProvider>
        <SplitTestProvider>
          <TutorialProvider>
            <UserSettingsProvider>
              <LibraryThemed trashed={trashed} />
            </UserSettingsProvider>
          </TutorialProvider>
        </SplitTestProvider>
      </ColorPickerProvider>
    </ProjectListProvider>
  )
}

function LibraryThemed({ trashed }: { trashed: boolean }) {
  useThemedPage()
  return <LibraryPage trashed={trashed} />
}
