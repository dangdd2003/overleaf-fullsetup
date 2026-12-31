import { KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import MaterialIcon from '@/shared/components/material-icon'
import {
  WritingActionId,
  WritingMenuNotice,
} from '../../writing-tools/actions'
import { ACTION_ICONS, useActionLabel } from './action-labels'
import { TranslateMenu } from './translate-menu'
import { TexGptMenuItem, TexGptSparkleIcon } from '../texgpt/texgpt-menu'
import { openAiChat } from '../../hooks/use-ai-dock'
import { FLOATING_MARGIN } from '../../floating/editor-card'

// The menu's offset from the button (4px in .ai-writing-tools-menu)
const MENU_GAP = 4

/**
 * The action list under the Writing tools button or the TeXGPT prompt bar.
 * Both are the same menu, Custom prompt (opens the AI chat) included; only
 * the placement differs.
 */
export function WritingToolsMenu({
  actions,
  notice = null,
  onChoose,
  onClose,
  inline = false,
  textTop,
}: {
  actions: WritingActionId[]
  /** Why there are no actions; "Select some text" when not given. */
  notice?: WritingMenuNotice | null
  onChoose: (action: WritingActionId, targetLanguage?: string) => void
  onClose: () => void
  /** Inside the TeXGPT popup: part of the page, under its prompt bar, which keeps the focus. */
  inline?: boolean
  /** The top of the selected text, which a menu opening upward stays above. */
  textTop?: () => number | undefined
}) {
  const { t } = useTranslation()
  const label = useActionLabel()
  const menuRef = useRef<HTMLDivElement>(null)
  const translateRef = useRef<HTMLDivElement>(null)
  // Opened from the keyboard, the flyout takes the focus
  const [translate, setTranslate] = useState<'pointer' | 'keys' | null>(null)
  const translateOpen = translate !== null
  const [above, setAbove] = useState(false)
  // How far above the button an upward menu ends, to leave the text readable
  const [lift, setLift] = useState(0)
  const textTopRef = useRef(textTop)
  textTopRef.current = textTop
  // Set only when the window is too narrow for the default horizontal place
  const [menuShift, setMenuShift] = useState(0)
  const closeTimerRef = useRef<number | null>(null)

  const cancelClose = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const closeSoon = () => {
    closeTimerRef.current = window.setTimeout(() => {
      setTranslate(null)
    }, 150)
  }

  const openByPointer = () => setTranslate(open => open ?? 'pointer')

  const openByKeys = () => {
    cancelClose()
    translateRef.current?.querySelector('input')?.focus()
    setTranslate('keys')
  }

  // Open upward when there is no room below the button, and back down when
  // there is room again
  useLayoutEffect(() => {
    const menu = menuRef.current
    const anchor = menu?.parentElement
    if (inline || !menu || !anchor) return
    const measure = () => {
      const box = anchor.getBoundingClientRect()
      const height = menu.offsetHeight + MENU_GAP
      const fitsBelow = box.bottom + height <= window.innerHeight - FLOATING_MARGIN / 2
      const fitsAbove = box.top - height >= FLOATING_MARGIN / 2
      setAbove(!fitsBelow && fitsAbove)
      const top = textTopRef.current?.()
      setLift(
        !fitsBelow && top !== undefined && top - height >= FLOATING_MARGIN / 2
          ? Math.max(0, box.top - top)
          : 0
      )
      // The menu starts at the button's left edge, moved left to stay inside
      const overflow =
        box.left + menu.offsetWidth + FLOATING_MARGIN - window.innerWidth
      setMenuShift(-Math.max(0, Math.min(overflow, box.left - FLOATING_MARGIN)))
    }
    measure()
    // Scroll events fire many times a frame, so measure at most once per frame
    let frame = 0
    const scheduleMeasure = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        measure()
      })
    }
    // The editor scrolls, and the window resizes, under the button
    window.addEventListener('resize', measure)
    document.addEventListener('scroll', scheduleMeasure, true)
    // A menu that opens with its box (back from a result) is measured before
    // the editor has placed the box, so measure again each time it moves
    const tooltip = anchor.closest('.cm-tooltip')
    const moves = new MutationObserver(scheduleMeasure)
    if (tooltip) {
      moves.observe(tooltip, { attributes: true, attributeFilter: ['style'] })
    }
    return () => {
      moves.disconnect()
      window.removeEventListener('resize', measure)
      document.removeEventListener('scroll', scheduleMeasure, true)
      window.cancelAnimationFrame(frame)
    }
  }, [inline])

  useEffect(() => {
    if (inline) return
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
      ?.focus({ preventScroll: true })
  }, [inline])

  useEffect(() => cancelClose, [])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    // Arrow keys walk the list the focus is in: the actions or the languages
    const list = (event.target as HTMLElement).closest('[role="menu"]')
    if (!list) return
    const items = [
      ...list.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].filter(item => item.closest('[role="menu"]') === list)
    if (items.length === 0) return
    event.preventDefault()
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    // From outside the items (the language search box) Up goes to the last
    const from = at === -1 && step < 0 ? 0 : at
    items[(from + step + items.length) % items.length].focus()
  }

  return (
    <div
      ref={menuRef}
      className={classNames('ai-texgpt-menu', 'ai-writing-tools-menu', {
        'ai-writing-tools-menu-inline': inline,
        'ai-writing-tools-menu-above': above,
      })}
      role="menu"
      aria-label={t('ai_assist_writing_tools', 'Writing tools')}
      style={{
        ...(menuShift ? { left: menuShift } : {}),
        ...(lift ? { bottom: `calc(100% + ${MENU_GAP + lift}px)` } : {}),
      }}
      onKeyDown={onKeyDown}
    >
      <div className="ai-texgpt-menu-group" role="group">
        {actions.length === 0 && (
          <div className="ai-texgpt-menu-empty">
            {notice === 'tooLong'
              ? t(
                  'ai_assist_writing_tools_too_long',
                  'Writing tools work on up to 8,000 characters. Select less text, or ask the AI assistant.'
                )
              : notice === 'noProse'
                ? t(
                    'ai_assist_writing_tools_no_prose',
                    'The selection has no text to rewrite, only math, references or commands'
                  )
                : t(
                    'ai_assist_writing_tools_select_text',
                    'Select some text to use writing tools'
                  )}
          </div>
        )}
        {actions.map(action => {
          const ActionIcon = ACTION_ICONS[action]
          if (action === 'translate') {
            return (
              <div
                key={action}
                ref={translateRef}
                className="ai-writing-tools-translate-wrapper"
                onMouseEnter={() => {
                  cancelClose()
                  openByPointer()
                }}
                onMouseLeave={closeSoon}
              >
                <TexGptMenuItem
                  icon={<ActionIcon aria-hidden="true" size={18} />}
                  label={label(action)}
                  aria-haspopup="menu"
                  aria-expanded={translateOpen}
                  className={classNames({ active: translateOpen })}
                  trailing={
                    <MaterialIcon
                      type="chevron_right"
                      className="ai-texgpt-menu-item-caret"
                    />
                  }
                  // Hovering has already opened it, so a click never closes it
                  onClick={openByPointer}
                  onKeyDown={event => {
                    if (['ArrowRight', 'Enter', ' '].includes(event.key)) {
                      event.preventDefault()
                      openByKeys()
                    }
                  }}
                />
                {translateOpen && (
                  <TranslateMenu
                    anchor={translateRef}
                    focusSearch={translate === 'keys'}
                    onChoose={language => onChoose('translate', language)}
                    onMouseEnter={cancelClose}
                    onMouseLeave={closeSoon}
                    onBack={() => {
                      setTranslate(null)
                      menuRef.current
                        ?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
                        ?.focus()
                    }}
                  />
                )}
              </div>
            )
          }
          return (
            <TexGptMenuItem
              key={action}
              icon={<ActionIcon aria-hidden="true" size={18} />}
              label={label(action)}
              onMouseEnter={() => {
                cancelClose()
                setTranslate(null)
              }}
              onClick={() => onChoose(action)}
            />
          )
        })}
      </div>
      <hr className="ai-texgpt-menu-divider" />
      <div className="ai-texgpt-menu-group" role="group">
        <TexGptMenuItem
          icon={<TexGptSparkleIcon />}
          label={t('ai_assist_texgpt_custom_prompt', 'Custom prompt')}
          onMouseEnter={() => {
            cancelClose()
            setTranslate(null)
          }}
          onClick={() => {
            onClose()
            openAiChat()
          }}
        />
      </div>
    </div>
  )
}
