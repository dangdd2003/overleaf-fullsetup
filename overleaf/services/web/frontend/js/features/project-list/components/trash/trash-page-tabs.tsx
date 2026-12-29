import { useEffect, useMemo, useState } from 'react'
import { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import classnames from 'classnames'
import { debugConsole } from '@/utils/debugging'
import { useProjectListContext } from '../../context/project-list-context'
import { getTrashedProjectsCount } from '../../util/api'
import importOverleafModules from '../../../../../macros/import-overleaf-module.macro'

export type TrashTab = 'projects' | 'references'

export type TrashPageTab = {
  key: TrashTab
  label: string
  href: string
  /** Asked when the tab is not the open one, which knows its own count. */
  getCount?: () => Promise<number>
}

type TrashPageTabModule = {
  import: { default: (t: TFunction) => TrashPageTab | null }
  path: string
}

const trashPageTabModules: TrashPageTabModule[] =
  importOverleafModules('trashPageTabs')

function TrashPageTabLink({
  tab,
  active,
  count,
}: {
  tab: TrashPageTab
  active: boolean
  count?: number
}) {
  const { label, href, getCount } = tab
  const [fetchedCount, setFetchedCount] = useState<number>()

  useEffect(() => {
    if (active || !getCount) return
    let cancelled = false
    getCount()
      .then(next => {
        if (!cancelled) setFetchedCount(next)
      })
      .catch(debugConsole.error)
    return () => {
      cancelled = true
    }
  }, [active, getCount])

  const shownCount = count ?? fetchedCount

  return (
    <a
      href={href}
      className={classnames('trash-page-tab', { active })}
      aria-current={active ? 'page' : undefined}
    >
      {shownCount === undefined ? label : `${label} (${shownCount})`}
    </a>
  )
}

function TrashPageTabs({
  activeTab,
  referencesCount,
}: {
  activeTab: TrashTab
  referencesCount?: number
}) {
  const { t } = useTranslation()
  const { trashedProjectsCount, isLoading, error } = useProjectListContext()
  const counts = {
    projects:
      activeTab === 'projects'
        ? isLoading || error
          ? undefined
          : trashedProjectsCount
        : undefined,
    references: referencesCount,
  }

  const tabs: TrashPageTab[] = useMemo(
    () => [
      {
        key: 'projects',
        label: t('projects'),
        href: '/project/trashed',
        getCount: async () => (await getTrashedProjectsCount()).count,
      },
      ...trashPageTabModules
        .map(({ import: getTab }) => getTab.default(t))
        .filter((tab): tab is TrashPageTab => tab !== null),
    ],
    [t]
  )

  if (tabs.length < 2) {
    return null
  }

  return (
    <nav className="trash-page-tabs" aria-label={t('trash_page_title')}>
      {tabs.map(tab => (
        <TrashPageTabLink
          key={tab.key}
          tab={tab}
          active={tab.key === activeTab}
          count={counts[tab.key]}
        />
      ))}
    </nav>
  )
}

export default TrashPageTabs
