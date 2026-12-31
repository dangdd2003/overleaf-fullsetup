import {
  KeyboardEvent,
  RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import MaterialIcon from '@/shared/components/material-icon'
import { localizeLanguage, orderLanguages } from '../../writing-tools/languages'
import { readWritingToolsPreferences } from '../../writing-tools/preferences'
import { useFloatingBox } from '../../floating/use-floating-box'

// The flyout's offset from its row (--spacing-02 + --spacing-03)
const SUBMENU_GAP = 20

/**
 * The Translate flyout beside the Writing tools menu, in the same card:
 * recent languages first, then A–Z, with the search box at the bottom.
 */
export function TranslateMenu({
  onChoose,
  onMouseEnter,
  onMouseLeave,
  onBack,
  anchor,
  focusSearch = false,
}: {
  onChoose: (language: string) => void
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  /** Left arrow or Escape: back to the Translate row. */
  onBack?: () => void
  /** The Translate row the flyout opens beside. */
  anchor: RefObject<HTMLElement | null>
  /** Opened from the keyboard: typing starts in the search box. */
  focusSearch?: boolean
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [recentLanguages] = useState(
    () => readWritingToolsPreferences().recentLanguages
  )
  const { recent, others } = useMemo(
    () => orderLanguages(recentLanguages, query),
    [recentLanguages, query]
  )

  // To the right of the row, or the left; over the menu when neither has room
  const { refs, floatingStyles, isPositioned } = useFloatingBox({
    placement: 'right-start',
    fallbackPlacements: ['left-start'],
    gap: SUBMENU_GAP,
  })
  useLayoutEffect(() => {
    refs.setReference(anchor.current)
  }, [refs, anchor])

  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // A hidden box cannot take the focus: wait until it is placed
    if (focusSearch && isPositioned) {
      searchRef.current?.focus({ preventScroll: true })
    }
  }, [focusSearch, isPositioned])

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      const first = recent[0] ?? others[0]
      if (first) onChoose(first)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const input = event.target instanceof HTMLInputElement ? event.target : null
    // In the search box Left moves the caret, until it is at the start
    if (
      event.key === 'Escape' ||
      (event.key === 'ArrowLeft' && !input?.selectionEnd)
    ) {
      event.preventDefault()
      event.stopPropagation()
      onBack?.()
    }
  }

  const row = (language: string, isRecent: boolean) => (
    <button
      key={`${isRecent ? 'recent-' : ''}${language}`}
      type="button"
      role="menuitem"
      className="ai-texgpt-menu-item ai-texgpt-language"
      onClick={() => onChoose(language)}
    >
      <span className="ai-texgpt-menu-item-label">
        {localizeLanguage(language, t)}
      </span>
      {isRecent && (
        <MaterialIcon type="history" className="ai-texgpt-menu-item-caret" />
      )}
    </button>
  )

  return (
    <div
      ref={refs.setFloating}
      className="ai-texgpt-menu ai-texgpt-submenu"
      role="menu"
      aria-label={t('ai_assist_writing_tools_translate', 'Translate')}
      style={{
        ...floatingStyles,
        visibility: isPositioned ? undefined : 'hidden',
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onKeyDown={onKeyDown}
    >
      <div className="ai-texgpt-language-list">
        {recent.length > 0 && (
          <>
            <div className="ai-texgpt-menu-group">
              {recent.map(language => row(language, true))}
            </div>
            {others.length > 0 && <hr className="ai-texgpt-menu-divider" />}
          </>
        )}
        <div className="ai-texgpt-menu-group">
          {others.map(language => row(language, false))}
          {recent.length === 0 && others.length === 0 && (
            <div className="ai-texgpt-menu-empty">
              {t('ai_assist_writing_tools_no_languages', 'No languages found')}
            </div>
          )}
        </div>
      </div>
      <hr className="ai-texgpt-menu-divider" />
      <label className="ai-texgpt-search">
        <MaterialIcon type="search" />
        <input
          ref={searchRef}
          type="text"
          value={query}
          placeholder={t('ai_assist_writing_tools_search', 'Search…')}
          aria-label={t(
            'ai_assist_writing_tools_search_languages',
            'Search languages'
          )}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
      </label>
    </div>
  )
}
