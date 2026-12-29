import { useCodeMirrorStateContext } from './codemirror-context'
import React, { useEffect, useMemo } from 'react'
import { language } from '@codemirror/language'
import { documentOutline } from '../languages/latex/document-outline'
import { typstOutline } from '../languages/typst/document-outline'
import { ProjectionStatus } from '../utils/tree-operations/projection'
import useDebounce from '../../../shared/hooks/use-debounce'
import { useOutlineContext } from '@/features/ide-react/context/outline-context'

export const CodemirrorOutline = React.memo(function CodemirrorOutline() {
  const { setFlatOutline } = useOutlineContext()

  const state = useCodeMirrorStateContext()
  const debouncedState = useDebounce(state, 100)
  const outlineResult = debouncedState.field(documentOutline, false)

  const isTypst = debouncedState.facet(language)?.name === 'typst'
  const typstItems = useMemo(
    () => (isTypst ? typstOutline(debouncedState.doc.toString()) : undefined),
    [isTypst, debouncedState.doc]
  )

  // when the outline projection changes, calculate the flat outline
  useEffect(() => {
    if (typstItems) {
      setFlatOutline({ items: typstItems, partial: false })
    } else if (
      outlineResult &&
      outlineResult.status !== ProjectionStatus.Pending
    ) {
      // We have a (potentially partial) outline.
      setFlatOutline({
        items: outlineResult.items.map(element => ({
          level: element.level,
          title: element.title,
          line: element.line,
        })),
        partial: outlineResult?.status === ProjectionStatus.Partial,
      })
    } else {
      setFlatOutline(undefined)
    }
  }, [outlineResult, typstItems, setFlatOutline])

  return null
})
