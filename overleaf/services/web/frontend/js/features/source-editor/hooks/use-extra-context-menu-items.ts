import { useEffect, useRef, useState } from 'react'
import { useCodeMirrorStateContext } from '../components/codemirror-context'
import {
  commandDefinitionFilter,
  contextMenuItems,
  contextMenuStateField,
} from '../extensions/context-menu'
import type { ContextMenuItemSegmentation } from '../utils/context-menu-analytics'

/** What modules add to the context menu, and hide in it. */
export function useExtraContextMenuItems() {
  const state = useCodeMirrorStateContext()
  // The tooltip is a new object each time that the menu opens
  const tooltip = state.field(contextMenuStateField, false)?.tooltip
  const items = tooltip
    ? state.facet(contextMenuItems).flatMap(get => get(state, tooltip.pos))
    : []
  const allowsCommandDefinition =
    !tooltip ||
    state
      .facet(commandDefinitionFilter)
      .every(allows => allows(state, tooltip.pos))

  const latestItems = useRef(items)
  latestItems.current = items
  const [confirmed, setConfirmed] = useState<ContextMenuItemSegmentation[]>([])
  useEffect(() => {
    let cancelled = false
    setConfirmed([])
    for (const { item, check } of latestItems.current) {
      check?.().then(isAllowed => {
        if (isAllowed && !cancelled) setConfirmed(known => [...known, item])
      })
    }
    return () => {
      cancelled = true
    }
  }, [tooltip])

  return {
    allowsCommandDefinition,
    extraItems: items.map(({ check, ...item }) => ({
      ...item,
      disabled: Boolean(check) && !confirmed.includes(item.item),
    })),
  }
}
