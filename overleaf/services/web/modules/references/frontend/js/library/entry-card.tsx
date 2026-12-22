import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import OLIconButton from '@/shared/components/ol/ol-icon-button'
import { CopyToClipboard } from '@/shared/components/copy-to-clipboard'
import { highlightSegments } from '../citations/match'
import { displayTitle, displayYear, formatAuthors } from '../shared/format'
import type { LibraryEntry } from '../../../types'
import LibraryCheckbox from './library-checkbox'
import { PROVIDER_LOGOS, PROVIDER_NAMES } from './providers'

/** The text with each query word marked. */
export function Highlight({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>
  return (
    <>
      {highlightSegments(text, query).map(({ text, highlighted }, index) =>
        highlighted ? <mark key={index}>{text}</mark> : text
      )}
    </>
  )
}

// Same protocols as upstream's openURL for \url and \href
const LINK_PROTOCOLS = ['https:', 'http:']

/** The entry's url field, when it is a web address. */
export function referenceUrl(entry: LibraryEntry): string | null {
  const value = (entry.fields.url ?? '').trim()
  if (!value) return null
  try {
    const url = new URL(value)
    return LINK_PROTOCOLS.includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

/** Opens the entry's url in a new tab, like upstream's \url tooltip. */
function OpenReferenceLink({ entry }: { entry: LibraryEntry }) {
  const { t } = useTranslation()
  const url = referenceUrl(entry)
  if (!url) return null
  return (
    <OLTooltip
      id={`open-reference-link-${entry.id}`}
      description={t('open_link')}
      overlayProps={{ delay: 250 }}
    >
      <OLIconButton
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        variant="link"
        size="sm"
        accessibilityLabel={t('open_link')}
        icon="open_in_new"
      />
    </OLTooltip>
  )
}

/** The citation key in a pill, with copy and open link buttons. */
export function EntryKey({
  entry,
  query = '',
  variant = 'card',
}: {
  entry: LibraryEntry
  query?: string
  variant?: 'card' | 'preview'
}) {
  const prefix =
    variant === 'card' ? 'bibtex-entry-card' : 'bibtex-entry-preview-summary'
  return (
    <div className={`${prefix}-key-group`}>
      <div className={`${prefix}-key`} translate="no">
        <Highlight text={entry.key} query={query} />
      </div>
      <span
        className="copy-citation-key-button"
        onClick={event => event.stopPropagation()}
      >
        <CopyToClipboard
          content={`\\cite{${entry.key}}`}
          tooltipId={`copy-citation-key-${entry.id}`}
          unfilled
        />
        <OpenReferenceLink entry={entry} />
      </span>
    </div>
  )
}

/** The cloud icon of an entry synced from a reference manager. */
export function SyncedIcon({ entry }: { entry: LibraryEntry }) {
  const { t } = useTranslation()
  if (entry.source === 'manual') return null
  const description = t('library_synced_read_only', {
    provider: PROVIDER_NAMES[entry.source],
  })
  return (
    <OLTooltip
      id={`library-synced-${entry.id}`}
      description={description}
      overlayProps={{ placement: 'bottom', delay: 100 }}
    >
      <span className="bibtex-entry-preview-summary-synced" tabIndex={0}>
        <MaterialIcon type="cloud_done" />
        <span className="visually-hidden">{description}</span>
      </span>
    </OLTooltip>
  )
}

/** The logo of the reference manager an entry is synced from. */
function SourceLogo({ entry }: { entry: LibraryEntry }) {
  const { t } = useTranslation()
  if (entry.source === 'manual') return null
  const Logo = PROVIDER_LOGOS[entry.source]
  const description = t('library_synced_from', {
    provider: PROVIDER_NAMES[entry.source],
  })
  return (
    <OLTooltip
      id={`bibtex-entry-source-${entry.id}`}
      description={description}
      overlayProps={{ placement: 'bottom', delay: 100 }}
    >
      <span className="bibtex-entry-card-source">
        <Logo size={20} />
        <span className="visually-hidden">{description}</span>
      </span>
    </OLTooltip>
  )
}

function EntryProblem({ id, problem }: { id: string; problem: string }) {
  return (
    <OLTooltip
      id={`bibtex-entry-problem-${id}`}
      description={problem}
      overlayProps={{ placement: 'right', delay: 100 }}
    >
      <span className="bibtex-entry-card-problem">
        <MaterialIcon type="error" accessibilityLabel={problem} />
      </span>
    </OLTooltip>
  )
}

export default function EntryCard({
  entry,
  query,
  checked,
  previewing,
  problem,
  onCheck,
  onOpen,
}: {
  entry: LibraryEntry
  query: string
  checked: boolean
  previewing: boolean
  /** What is wrong with the entry, shown next to its key */
  problem?: string
  onCheck: () => void
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const title = displayTitle(entry.fields)
  const authors = formatAuthors(entry.fields)
  const year = displayYear(entry.fields)

  return (
    <div
      id={`bibtex-entry-card-${entry.id}`}
      className={classNames('bibtex-entry-card bibtex-entry-card-clickable', {
        'bibtex-entry-card-selected': checked,
        'bibtex-entry-card-previewing': previewing,
      })}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={event => {
        if (
          event.target === event.currentTarget &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <LibraryCheckbox
        checked={checked}
        onChange={onCheck}
        ariaLabel={t('select_entry')}
      />
      <div className="bibtex-entry-card-content">
        <div className="bibtex-entry-card-header">
          <EntryKey entry={entry} query={query} />
          <SourceLogo entry={entry} />
          {problem && <EntryProblem id={entry.id} problem={problem} />}
        </div>
        <div className="bibtex-entry-card-details">
          {title && (
            <div className="bibtex-entry-card-title">
              <Highlight text={title} query={query} />
            </div>
          )}
          {(authors || year) && (
            <div className="bibtex-entry-card-meta">
              {authors && (
                <div className="bibtex-entry-card-author" title={authors}>
                  <Highlight text={authors} query={query} />
                </div>
              )}
              {year && (
                <div className="bibtex-entry-card-year">
                  <Highlight text={year} query={query} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
