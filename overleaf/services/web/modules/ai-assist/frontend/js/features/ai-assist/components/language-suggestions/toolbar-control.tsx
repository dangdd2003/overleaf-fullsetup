import { MouseEvent, ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import { EditorView } from '@codemirror/view'
import { CaretLeft, CaretRight, Check, Warning } from '@phosphor-icons/react'
import MaterialIcon from '@/shared/components/material-icon'
import RequestCreditsButton from '@/features/subscription/components/shared/request-credits-button'
import OLSpinner from '@/shared/components/ol/ol-spinner'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { hasConsented } from '../../provider-store'
import { isLanguageSuggestionsAvailable } from '../../language-suggestions/availability'
import { effectiveSlot } from '../../language-suggestions/model-choice'
import { writesProse } from '../../writing-tools/availability'
import { formatIn } from '../../writing-tools/typst'
import {
  languageSuggestionsField,
  nextSuggestion,
  openCard,
  suggestionCount,
} from '../../language-suggestions/state'
import { useLanguageSuggestionsPreferences } from './use-language-suggestions-preferences'
import '../../../../../stylesheets/ai-assist.scss'

/** Registered in `sourceEditorToolbarEndButtons`: count, state and navigation. */
export default function LanguageSuggestionsToolbarControl() {
  if (!isLanguageSuggestionsAvailable()) return null
  return <ToolbarControl />
}

function openSettings() {
  window.dispatchEvent(new CustomEvent('ui.toggle-settings', { detail: true }))
  window.dispatchEvent(
    new CustomEvent('ui.focus-setting', { detail: 'aiLanguageSuggestions' })
  )
}

/** Keeps the editor's selection when a toolbar button is pressed. */
const keepSelection = (event: MouseEvent) => event.preventDefault()

const OVERFLOW_BUTTON_WIDTH = 40

/** What is left in the toolbar once its own groups are in the overflow menu. */
function fixedToolbarWidth(toolbar: Element) {
  return [
    ...toolbar.querySelectorAll<HTMLElement>(
      '.ol-toolbar-layout-left > :not([data-overflow]), .ol-toolbar-layout-right'
    ),
  ].reduce((total, item) => total + item.offsetWidth, OVERFLOW_BUTTON_WIDTH)
}

/** Leaves the toolbar when it would push the editor's own buttons out of it. */
function ToolbarGroup({ children }: { children: ReactNode }) {
  const groupRef = useRef<HTMLDivElement>(null)
  const [fits, setFits] = useState(true)

  useEffect(() => {
    const group = groupRef.current
    const toolbar = group?.closest('.ol-cm-toolbar')
    if (!group || !toolbar || !('ResizeObserver' in window)) return
    let fullWidth = 0
    const observer = new ResizeObserver(() => {
      const width = group.offsetWidth
      // empty while it does not fit
      if (width > 0) fullWidth = width
      setFits(
        fixedToolbarWidth(toolbar) - width + fullWidth <= toolbar.clientWidth
      )
    })
    observer.observe(toolbar)
    observer.observe(group)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={groupRef}
      className="ol-editor-toolbar-button-group ai-language-suggestions-toolbar"
    >
      {fits ? children : null}
    </div>
  )
}

function ToolbarControl() {
  const view = useCodeMirrorViewContext()
  const state = useCodeMirrorStateContext()
  const [preferences] = useLanguageSuggestionsPreferences()
  const { t } = useTranslation()
  const value = state.field(languageSuggestionsField, false)
  if (
    !value ||
    !preferences.enabled ||
    state.readOnly ||
    !writesProse(formatIn(state)) ||
    !hasConsented() ||
    !effectiveSlot(preferences.model)
  ) {
    return null
  }

  const count = suggestionCount(value)
  const { status } = value
  // No tooltip over the card these buttons open
  const cardOpen = Boolean(value.card)

  const go = (direction: 1 | -1) => {
    const target = nextSuggestion(
      view.state.field(languageSuggestionsField),
      view.state.selection.main.head,
      direction
    )
    if (!target) return
    view.dispatch({
      selection: { anchor: target.from },
      effects: [
        EditorView.scrollIntoView(target.from, { y: 'center' }),
        openCard.of({ hash: target.hash, from: target.unitFrom, edit: target.index }),
      ],
    })
    view.focus()
  }

  let label: string
  let icon: ReactNode
  let onClick: (() => void) | undefined
  const isChecking = status.kind === 'checking'

  if (status.kind === 'error' || status.kind === 'stopped') {
    label =
      status.kind === 'stopped' && status.credits
        ? t('ai_assist_credits_exhausted_title', 'AI credits exhausted')
        : status.message
    icon = <Warning size={15} weight="bold" aria-hidden="true" />
    onClick = openSettings
  } else if (isChecking) {
    const progress = status.progress
    if (progress) {
      const { checked, total } = progress
      label =
        count > 0
          ? t(
              'ai_language_suggestions_checking_progress_found',
              'Checking __checked__ / __total__ sentences… (__found__ found so far)',
              { checked, total, found: count }
            )
          : t(
              'ai_language_suggestions_checking_progress',
              'Checking __checked__ / __total__ sentences…',
              { checked, total }
            )
    } else {
      label =
        count > 0
          ? t(
              'ai_language_suggestions_checking_found',
              'Checking… (__found__ found so far)',
              { found: count }
            )
          : t(
              'ai_language_suggestions_checking',
              'Checking for language suggestions…'
            )
    }
    icon = <OLSpinner size="sm" />
    onClick = count > 0 ? () => go(1) : undefined
  } else if (count === 0 && status.kind === 'waiting') {
    label = t('pending', 'Pending')
    icon = <MaterialIcon type="schedule" />
  } else if (count === 0) {
    label = t('ai_language_suggestions_none', 'No language suggestions')
    icon = <Check size={15} weight="bold" aria-hidden="true" />
  } else {
    label = t('ai_language_suggestions_count', {
      count,
      defaultValue: '__count__ language suggestion',
      defaultValue_plural: '__count__ language suggestions',
    })
    icon = <MaterialIcon type="spellcheck" />
    onClick = () => go(1)
  }
  const showCount =
    count > 0 && status.kind !== 'error' && status.kind !== 'stopped'

  return (
    <ToolbarGroup>
      <OLTooltip
        id="toolbar-language-suggestions"
        description={label}
        overlayProps={{ placement: 'bottom' }}
        hidden={cardOpen}
      >
        <button
          type="button"
          className="ol-cm-toolbar-button ai-language-suggestions-toolbar-main"
          aria-label={label}
          aria-disabled={!onClick}
          onMouseDown={keepSelection}
          onClick={onClick}
        >
          <span className="ai-language-suggestions-toolbar-icon">{icon}</span>
          {showCount ? (
            <span
              className={classNames('ai-language-suggestions-toolbar-count', {
                checking: isChecking,
              })}
            >
              {count}
            </span>
          ) : null}
        </button>
      </OLTooltip>
      <OLTooltip
        id="toolbar-language-suggestions-previous"
        description={t(
          'ai_assist_previous_suggestion',
          'Previous suggestion'
        )}
        overlayProps={{ placement: 'bottom' }}
        hidden={cardOpen}
      >
        <button
          type="button"
          className="ol-cm-toolbar-button ai-language-suggestions-toolbar-nav"
          aria-label={t(
            'ai_assist_previous_suggestion',
            'Previous suggestion'
          )}
          disabled={count === 0}
          onMouseDown={keepSelection}
          onClick={() => go(-1)}
        >
          <CaretLeft size={14} weight="bold" aria-hidden="true" />
        </button>
      </OLTooltip>
      <OLTooltip
        id="toolbar-language-suggestions-next"
        description={t('ai_assist_next_suggestion', 'Next suggestion')}
        overlayProps={{ placement: 'bottom' }}
        hidden={cardOpen}
      >
        <button
          type="button"
          className="ol-cm-toolbar-button ai-language-suggestions-toolbar-nav"
          aria-label={t('ai_assist_next_suggestion', 'Next suggestion')}
          disabled={count === 0}
          onMouseDown={keepSelection}
          onClick={() => go(1)}
        >
          <CaretRight size={14} weight="bold" aria-hidden="true" />
        </button>
      </OLTooltip>
      {status.kind === 'stopped' && status.credits ? <RequestCreditsButton /> : null}
    </ToolbarGroup>
  )
}
