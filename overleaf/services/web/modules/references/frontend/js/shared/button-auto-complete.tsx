import {
  CSSProperties,
  ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import OLAutocomplete, {
  OLAutocompleteProps,
} from '@/shared/components/ol/ol-autocomplete'

type ButtonAutoCompleteProps = Omit<
  OLAutocompleteProps,
  'onChange' | 'isOpen' | 'scrollIntoView' | 'showLabel' | 'expandUp'
> & {
  onFieldChange: (value: string) => void
  renderTrigger: (
    toggle: () => void,
    ref: RefObject<HTMLButtonElement>
  ) => ReactNode
  /** Make the list as wide as the button */
  matchWidth?: boolean
  expandUp?: boolean
}

/**
 * A button that opens a filter box with a list under (or over) it. The list is
 * fixed to the viewport, so a modal or a scrolling panel doesn't clip it.
 */
export default function ButtonAutoComplete({
  onFieldChange,
  renderTrigger,
  matchWidth = false,
  expandUp = false,
  ...props
}: ButtonAutoCompleteProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState<CSSProperties>({})
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const opened = useRef(false)

  // Close on a click or scroll outside, or on Escape
  useEffect(() => {
    if (!open) return
    const outside = (target: EventTarget | null) =>
      !containerRef.current?.contains(target as Node) &&
      !triggerRef.current?.contains(target as Node)
    const onMouseDown = (event: MouseEvent) => {
      if (outside(event.target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    const onScroll = (event: Event) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [open])

  // Focus the filter on open and the button again on close
  useEffect(() => {
    if (!opened.current) {
      opened.current = true
      return
    }
    if (open) {
      requestAnimationFrame(() =>
        inputRef.current?.focus({ preventScroll: true })
      )
    } else {
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    const width = matchWidth ? { width: rect.width } : {}
    setStyle(
      expandUp
        ? {
            top: 'auto',
            bottom: window.innerHeight - rect.top,
            left: rect.left,
            ...width,
          }
        : { top: rect.bottom, left: rect.left, ...width }
    )
  }, [open, expandUp, matchWidth])

  const onChange = useCallback(
    (value: string) => {
      if (!value.trim()) return
      onFieldChange(value)
      setOpen(false)
    },
    [onFieldChange]
  )

  return (
    <div className="position-relative">
      {renderTrigger(() => setOpen(value => !value), triggerRef)}
      {open && (
        <div
          ref={containerRef}
          className={classNames(
            'button-autocomplete-container',
            'position-fixed',
            'rounded-1',
            'shadow',
            'p-2',
            { 'expand-up': expandUp }
          )}
          style={style}
        >
          <OLAutocomplete
            ref={inputRef}
            showLabel={false}
            onChange={onChange}
            expandUp={expandUp}
            isOpen
            scrollIntoView={(node, menu) => {
              if (!menu || !node) return
              const menuRect = menu.getBoundingClientRect()
              const nodeRect = node.getBoundingClientRect()
              if (nodeRect.bottom > menuRect.bottom) {
                menu.scrollTop += nodeRect.bottom - menuRect.bottom
              } else if (nodeRect.top < menuRect.top) {
                menu.scrollTop -= menuRect.top - nodeRect.top
              }
            }}
            createOptionPrefix={`+ ${t('create')}`}
            {...props}
          />
        </div>
      )}
    </div>
  )
}
