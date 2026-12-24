import { useTranslation } from 'react-i18next'
import Notification from '@/shared/components/notification'
import type { GitSyncWarning } from '../types/git-sync-types'

type Props = { warnings?: GitSyncWarning[] }

// The files a sync left out, by path. Files edited while it ran are listed
// apart, as another sync picks those up.
export default function GitSyncWarnings({ warnings = [] }: Props) {
  const { t } = useTranslation()
  const edited = warnings.filter(w => w.code === 'edited_during_sync')
  const skipped = warnings.filter(w => w.code !== 'edited_during_sync')

  return (
    <>
      {skipped.length > 0 ? (
        <Notification
          type="warning"
          content={
            <PathList
              title={t(
                'github_file_sync_error',
                'We are unable to sync the following files:'
              )}
              warnings={skipped}
            />
          }
        />
      ) : null}
      {edited.length > 0 ? (
        <Notification
          type="warning"
          content={
            <PathList
              title={t(
                'git_sync_edited_during_sync',
                'These files were edited during the sync and kept as they are in the editor. Sync again:'
              )}
              warnings={edited}
            />
          }
        />
      ) : null}
    </>
  )
}

function PathList({
  title,
  warnings,
}: {
  title: string
  warnings: GitSyncWarning[]
}) {
  return (
    <>
      {title}
      <ul className="mb-0" translate="no">
        {warnings.map(({ path }) => (
          <li key={path}>{path}</li>
        ))}
      </ul>
    </>
  )
}
