import {
  type ComponentType,
  type KeyboardEvent,
  useEffect,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { getJSON } from '@/infrastructure/fetch-json'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import { type Section, STATS_URL, useStatsSection } from './use-admin-stats'
import { LoadError, sectionTitles } from './stats-blocks'
import { UserCountSection } from './overview-sections'
import {
  ProjectSection,
  TemplateSection,
  UserSection,
} from './user-project-sections'
import {
  AiSection,
  CollaborationSection,
  CompileSection,
  FeatureSection,
  IntegrationSection,
  StorageSection,
} from './usage-sections'
import { ServerSection } from './server-section'

type SectionComponent = ComponentType<{ section: Section }>

const SECTIONS: Array<[string, SectionComponent]> = [
  ['userCounts', UserCountSection],
  ['users', UserSection],
  ['projects', ProjectSection],
  ['templates', TemplateSection],
  ['compiles', CompileSection],
  ['storage', StorageSection],
  ['ai', AiSection],
  ['integrations', IntegrationSection],
  ['collaboration', CollaborationSection],
  ['features', FeatureSection],
  ['server', ServerSection],
]

function Loading() {
  return (
    <div className="text-center py-3">
      <OLSpinner />
    </div>
  )
}

function LoadedSection({
  name,
  component: Component,
}: {
  name: string
  component: SectionComponent
}) {
  const { section, failed, reload } = useStatsSection(name)
  if (section) return <Component section={section} />
  return failed ? <LoadError onRetry={reload} /> : <Loading />
}

const tabId = (name: string) => `admin-stats-tab-${name}`
const panelId = (name: string) => `admin-stats-panel-${name}`

/** A tab for each section; only the section of the open tab is loaded */
function SectionTabs({ sections }: { sections: typeof SECTIONS }) {
  const { t } = useTranslation()
  const titles = sectionTitles(t)
  const [selected, setSelected] = useState(() =>
    window.location.hash.replace('#', '')
  )
  const current = Math.max(
    sections.findIndex(([name]) => name === selected),
    0
  )
  const [open, component] = sections[current]

  // The tabs wrap onto more lines; this only matters if the row still overflows
  useEffect(() => {
    document
      .getElementById(tabId(open))
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [open])

  function selectTab(name: string) {
    setSelected(name)
    window.history.replaceState(window.history.state, '', `#${name}`)
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    let next: number
    switch (event.key) {
      case 'ArrowRight':
        next = (current + 1) % sections.length
        break
      case 'ArrowLeft':
        next = (current - 1 + sections.length) % sections.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = sections.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    const [name] = sections[next]
    selectTab(name)
    document.getElementById(tabId(name))?.focus()
  }

  return (
    <div className="ol-tabs">
      <div className="nav-tabs-container">
        <ul
          className="nav nav-tabs align-left admin-stats-tabs"
          role="tablist"
          aria-label={t('overview', 'Overview')}
          onKeyDown={handleTabKeyDown}
        >
          {sections.map(([name]) => (
            <li key={name} role="presentation">
              <button
                type="button"
                role="tab"
                id={tabId(name)}
                aria-controls={panelId(name)}
                aria-selected={name === open}
                tabIndex={name === open ? 0 : -1}
                className={`nav-link ${name === open ? 'active' : ''}`}
                onClick={() => selectTab(name)}
              >
                {titles[name]}
              </button>
            </li>
          ))}
        </ul>
      </div>

      <div className="tab-content">
        <div
          className="tab-pane active"
          role="tabpanel"
          id={panelId(open)}
          aria-labelledby={tabId(open)}
          tabIndex={0}
        >
          <LoadedSection key={open} name={open} component={component} />
        </div>
      </div>
    </div>
  )
}

export default function AdminStats() {
  // The sections whose feature is on
  const [names, setNames] = useState<string[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setFailed(false)
    getJSON<{ sections: string[] }>(STATS_URL, { signal: controller.signal })
      .then(response => setNames(response.sections))
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [attempt])

  if (failed) return <LoadError onRetry={() => setAttempt(n => n + 1)} />
  if (!names) return <Loading />
  const sections = SECTIONS.filter(([name]) => names.includes(name))
  return sections.length > 0 ? <SectionTabs sections={sections} /> : null
}
