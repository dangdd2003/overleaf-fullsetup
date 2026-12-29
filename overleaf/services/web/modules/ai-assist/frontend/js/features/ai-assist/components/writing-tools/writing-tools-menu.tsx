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
// The Translate flyout's offset from its row (--spacing-02 + --spacing-03)
const SUBMENU_GAP = 20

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
}: {
  actions: WritingActionId[]
  /** Why there are no actions; "Select some text" when not given. */
  notice?: WritingMenuNotice | null
  onChoose: (action: WritingActionId, targetLanguage?: string) => void
  onClose: () => void
  /** Inside the TeXGPT popup: part of the page, under its prompt bar, which keeps the focus. */
  inline?: boolean
}) {
  const { t } = useTranslation()
  const label = useActionLabel()
  const menuRef = useRef<HTMLDivElement>(null)
  const translateRef = useRef<HTMLDivElement>(null)
  const [translateOpen, setTranslateOpen] = useState(false)
  const [above, setAbove] = useState(false)
  const [submenuLeft, setSubmenuLeft] = useState(false)
  // Set only when the window is too narrow for the default horizontal place
  const [menuShift, setMenuShift] = useState(0)
  const [submenuOver, setSubmenuOver] = useState<number>()
  const closeTimerRef = useRef<number | null>(null)

  const cancelClose = () => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const closeSoon = () => {
    closeTimerRef.current = window.setTimeout(() => {
      setTranslateOpen(false)
    }, 150)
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

  // The Translate flyout opens to the right of its row, or to the left when
  // the window has no room on the right, or over the menu when neither has
  useLayoutEffect(() => {
    const wrapper = translateRef.current
    const submenu = wrapper?.querySelector<HTMLElement>('.ai-texgpt-submenu')
    if (!wrapper || !submenu) return
    const measure = () => {
      const row = wrapper.getBoundingClientRect()
      const width = submenu.offsetWidth
      const needed = SUBMENU_GAP + width + FLOATING_MARGIN
      const fitsRight = window.innerWidth - row.right >= needed
      const fitsLeft = row.left >= needed
      setSubmenuLeft(!fitsRight && fitsLeft)
      setSubmenuOver(
        fitsRight || fitsLeft
          ? undefined
          : Math.max(
              FLOATING_MARGIN,
              window.innerWidth - FLOATING_MARGIN - width
            ) - row.left
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [translateOpen, menuShift])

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
    items[(at + step + items.length) % items.length].focus()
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
      style={menuShift ? { left: menuShift } : undefined}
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
                className={classNames('ai-writing-tools-translate-wrapper', {
                  'ai-writing-tools-submenu-left': submenuLeft,
                })}
                onMouseEnter={() => {
                  cancelClose()
                  setTranslateOpen(true)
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
                  onClick={() => setTranslateOpen(true)}
                  onKeyDown={event => {
                    if (event.key === 'ArrowRight') {
                      event.preventDefault()
                      setTranslateOpen(true)
                    }
                  }}
                />
                {translateOpen && (
                  <TranslateMenu
                    left={submenuOver}
                    onChoose={language => onChoose('translate', language)}
                    onMouseEnter={cancelClose}
                    onMouseLeave={closeSoon}
                    onBack={() => {
                      setTranslateOpen(false)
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
                setTranslateOpen(false)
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
            setTranslateOpen(false)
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
