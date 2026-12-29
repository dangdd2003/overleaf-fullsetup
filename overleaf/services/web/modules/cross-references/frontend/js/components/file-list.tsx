import { CSSProperties, ReactNode, useState } from 'react'
import { CollapsibleFileHeader } from '@/shared/components/collapsible-file-header'
import { useUserSettingsContext } from '@/shared/context/user-settings-context'
import { useActiveOverallTheme } from '@/shared/hooks/use-active-overall-theme'
import { userStyles } from '@/shared/utils/styles'
import '../../../../full-project-search/frontend/stylesheets/full-project-search.scss'
import '../../stylesheets/cross-references.scss'

/** The results list of the project search, in a dialog. */
export default function FileList({
  files,
}: {
  files: { path: string; count: number; content: ReactNode }[]
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const theme = useActiveOverallTheme('themed-modals')
  const { userSettings } = useUserSettingsContext()
  const { fontFamily, fontSize, lineHeight } = userStyles(userSettings)

  return (
    <div
      className="full-project-search cross-references-files"
      data-bs-theme={theme}
      style={
        {
          '--font-family': fontFamily,
          '--font-size': fontSize,
          '--line-height': lineHeight,
        } as CSSProperties
      }
    >
      <div className="matched-files">
        {files.map(({ path, count, content }) => (
          <div className="matched-file" key={path}>
            <CollapsibleFileHeader
              name={path}
              count={count}
              collapsed={Boolean(collapsed[path])}
              toggleCollapsed={() =>
                setCollapsed(previous => ({
                  ...previous,
                  [path]: !previous[path],
                }))
              }
            />
            {!collapsed[path] && (
              <div className="list-group matched-file-hits">{content}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
