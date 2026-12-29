import {
  ComponentType,
  CSSProperties,
  FC,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import ReactDOM from 'react-dom'
import importOverleafModules from '../../../../macros/import-overleaf-module.macro'
import MaterialIcon from '@/shared/components/material-icon'
import { useTranslation } from 'react-i18next'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { reviewTooltipField } from '@/features/source-editor/extensions/review-tooltip'
import { buildAddNewCommentRangeEffect } from '@/features/source-editor/extensions/add-comment'
import { selectHighlightedOrNearestToken } from '@/features/source-editor/utils/select-highlighted-or-nearest-token'
import { EditorSelection, type EditorState } from '@codemirror/state'
import { EditorView, getTooltip } from '@codemirror/view'
import usePreviousValue from '@/shared/hooks/use-previous-value'
import { useLayoutContext } from '@/shared/context/layout-context'
import { ReviewPanelViewActionsContext } from '../context/review-panel-view-context'
import { RangesActionsContext, useRangesContext } from '../context/ranges-context'
import { isInsertOperation } from '@/utils/operations'
import { isCursorNearViewportEdge } from '@/features/source-editor/utils/is-cursor-near-edge'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import { useModalsContext } from '@/features/ide-react/context/modals-context'
import { numberOfChangesInSelection } from '../utils/changes-in-selection'
import { useEditorPropertiesContext } from '@/features/ide-react/context/editor-properties-context'
import classNames from 'classnames'
import useEventListener from '@/shared/hooks/use-event-listener'
import useReviewPanelLayout from '../hooks/use-review-panel-layout'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { sendMB } from '@/infrastructure/event-tracking'

const EDIT_MODE_SWITCH_WIDGET_HEIGHT = 40
const CM_LINE_RIGHT_PADDING = 8
const TOOLTIP_SHOW_DELAY = 120

type ReviewTooltipMenuAction = {
  import: {
    default: ComponentType
    isAvailable?: (state?: EditorState) => boolean
  }
  path: string
}

// Extra rows from modules, shown under "Add comment". Each module decides at
// runtime whether its row exists via its `isAvailable` export, which gets the
// editor state when the menu is shown.
const reviewTooltipMenuActions = importOverleafModules(
  'reviewTooltipMenuActions'
) as ReviewTooltipMenuAction[]

function availableReviewTooltipMenuActions(state: EditorState) {
  return reviewTooltipMenuActions.filter(
    ({ import: { isAvailable } }) => isAvailable?.(state) ?? true
  )
}

/** Whether the menu has anything to show even when review features are off. */
export function hasReviewTooltipMenuActions() {
  return reviewTooltipMenuActions.some(
    ({ import: { isAvailable } }) => isAvailable?.() ?? true
  )
}

// TODO remove when `writefull-toolbar-migration` fully rolled out
const ReviewTooltipMenu: FC<{ reviewFeaturesVisible?: boolean }> = ({
  reviewFeaturesVisible = true,
}) => {
  const state = useCodeMirrorStateContext()
  const view = useCodeMirrorViewContext()
  const permissions = usePermissionsContext()
  const [show, setShow] = useState(true)
  const reviewActions = useContext(ReviewPanelViewActionsContext)
  if (reviewFeaturesVisible && !reviewActions) {
    throw new Error('Review tooltip requires ReviewPanelViewProvider')
  }
  const { openReviewPanel } = useReviewPanelLayout()
  const tooltipState = state.field(reviewTooltipField, false)
  const previousTooltipState = usePreviousValue(tooltipState)
  const actions = useMemo(
    () => availableReviewTooltipMenuActions(state),
    [state]
  )
  const canComment = reviewFeaturesVisible && permissions.comment
  const hasContent = canComment || actions.length > 0

  useEffect(() => {
    if (tooltipState !== null && previousTooltipState === null) {
      setShow(true)
    }
  }, [tooltipState, previousTooltipState])

  useEffect(() => {
    if (!show || !tooltipState || !hasContent) {
      return
    }
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Element | null
      if (
        !view.contentDOM.contains(target) &&
        !target?.closest?.('.review-tooltip-menu-container') &&
        !target?.closest?.('.modal') &&
        !target?.closest?.('.modal-backdrop')
      ) {
        setShow(false)
      }
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
    }
  }, [show, tooltipState, hasContent, view])

  const addComment = useCallback(() => {
    if (!canComment) {
      return
    }

    let { main } = view.state.selection

    if (main.empty) {
      const tokenRange = selectHighlightedOrNearestToken(view.state)
      if (!tokenRange) {
        return
      }
      main = EditorSelection.range(tokenRange.from, tokenRange.to)
    }

    openReviewPanel()
    reviewActions?.setView('cur_file')

    const effects = isCursorNearViewportEdge(view, main.anchor)
      ? [
          buildAddNewCommentRangeEffect(main),
          EditorView.scrollIntoView(main.anchor, { y: 'center' }),
        ]
      : [buildAddNewCommentRangeEffect(main)]

    view.dispatch({
      selection: { anchor: main.anchor, head: main.head },
      effects,
    })
    setShow(false)
  }, [view, canComment, openReviewPanel, reviewActions])

  useEventListener('add-new-review-comment', addComment)

  if (!hasContent || !show || !tooltipState) {
    return null
  }

  const tooltipView = getTooltip(view, tooltipState)

  if (!tooltipView) {
    return null
  }

  return ReactDOM.createPortal(
    <ReviewTooltipMenuContent
      onAddComment={addComment}
      canComment={canComment}
      actions={actions}
    />,
    tooltipView.dom
  )
}

const ReviewTooltipMenuContent = memo<{
  onAddComment: () => void
  canComment: boolean
  actions: ReviewTooltipMenuAction[]
}>(
  function ReviewTooltipMenuContent({ onAddComment, canComment, actions }) {
    const { t } = useTranslation()
    const view = useCodeMirrorViewContext()
    const state = useCodeMirrorStateContext()
    const { reviewPanelOpen } = useLayoutContext()
    const permissions = usePermissionsContext()
    const ranges = useRangesContext()
    const rangesActions = useContext(RangesActionsContext)
    if (canComment && !rangesActions) {
      throw new Error('Review tooltip requires RangesProvider')
    }
    const { showGenericConfirmModal } = useModalsContext()
    const { wantTrackChanges } = useEditorPropertiesContext()
    const [tooltipStyle, setTooltipStyle] = useState<
      CSSProperties | undefined
    >()
    const [visible, setVisible] = useState(false)

    const handleAddCommentClick = useCallback(() => {
      sendMB('add-comment', {
        location: 'tooltip',
      })
      onAddComment()
    }, [onAddComment])

    const changesInSelection = useMemo(() => {
      return (ranges?.changes ?? []).filter(({ op }) => {
        const opFrom = op.p
        const opLength = isInsertOperation(op) ? op.i.length : 0
        const opTo = opFrom + opLength
        const selection = state.selection.main
        return opFrom >= selection.from && opTo <= selection.to
      })
    }, [ranges, state.selection.main])

    const acceptChangesHandler = useCallback(() => {
      const nChanges = numberOfChangesInSelection(
        ranges,
        view.state.selection.main
      )
      showGenericConfirmModal({
        message: t('confirm_accept_selected_changes', { count: nChanges }),
        title: t('accept_selected_changes'),
        onConfirm: async () => {
          await rangesActions?.acceptChanges(...changesInSelection)
        },
        primaryVariant: 'danger',
      })
    }, [
      rangesActions,
      changesInSelection,
      ranges,
      showGenericConfirmModal,
      view,
      t,
    ])

    const rejectChangesHandler = useCallback(() => {
      const nChanges = numberOfChangesInSelection(
        ranges,
        view.state.selection.main
      )
      showGenericConfirmModal({
        message: t('confirm_reject_selected_changes', { count: nChanges }),
        title: t('reject_selected_changes'),
        onConfirm: async () => {
          await rangesActions?.rejectChanges(...changesInSelection)
        },
        primaryVariant: 'danger',
      })
    }, [
      showGenericConfirmModal,
      t,
      ranges,
      view,
      rangesActions,
      changesInSelection,
    ])

    const showChangesButtons =
      canComment && permissions.write && changesInSelection.length > 0

    useEffect(() => {
      view.requestMeasure({
        key: 'review-tooltip-outside-viewport',
        read(view) {
          const cursorCoords = view.coordsAtPos(view.state.selection.main.head)

          if (!cursorCoords) {
            return
          }

          const scrollDomRect = view.scrollDOM.getBoundingClientRect()
          const contentDomRect = view.contentDOM.getBoundingClientRect()
          const editorRightPos = contentDomRect.right - CM_LINE_RIGHT_PADDING

          if (
            cursorCoords.top > scrollDomRect.top &&
            cursorCoords.top < scrollDomRect.bottom
          ) {
            return
          }

          return {
            position: 'fixed' as const,
            top: scrollDomRect.top + EDIT_MODE_SWITCH_WIDGET_HEIGHT,
            right: window.innerWidth - editorRightPos,
          }
        },
        write(res) {
          setTooltipStyle(res)
        },
      })
    }, [view, reviewPanelOpen, wantTrackChanges])

    useEffect(() => {
      setVisible(false)
      const timeout = setTimeout(() => {
        setVisible(true)
      }, TOOLTIP_SHOW_DELAY)

      return () => {
        clearTimeout(timeout)
      }
    }, [])

    const reviewRow = canComment ? (
      <>
        <button
          className="review-tooltip-menu-button review-tooltip-add-comment-button"
          onClick={handleAddCommentClick}
          aria-label={t('add_comment')}
        >
          <MaterialIcon type="chat" />
          {t('add_comment')}
        </button>
        {showChangesButtons && (
          <>
            <div className="review-tooltip-menu-divider" />
            <OLTooltip
              id="accept-all-changes"
              description={t('accept_selected_changes')}
            >
              <button
                className="review-tooltip-menu-button"
                onClick={acceptChangesHandler}
                aria-label={t('accept_selected_changes')}
              >
                <MaterialIcon type="check" />
              </button>
            </OLTooltip>

            <OLTooltip
              id="reject-all-changes"
              description={t('reject_selected_changes')}
            >
              <button
                className="review-tooltip-menu-button"
                onClick={rejectChangesHandler}
                aria-label={t('reject_selected_changes')}
              >
                <MaterialIcon type="clear" />
              </button>
            </OLTooltip>
          </>
        )}
      </>
    ) : null

    return (
      <div
        className={classNames('review-tooltip-menu', {
          'review-tooltip-menu-visible': visible,
          'review-tooltip-menu-stacked': actions.length > 0,
        })}
        style={tooltipStyle}
      >
        {actions.length === 0 ? (
          reviewRow
        ) : (
          <>
            {reviewRow && (
              <div className="review-tooltip-menu-row">{reviewRow}</div>
            )}
            {actions.map(({ import: { default: Action }, path }) => (
              <Action key={path} />
            ))}
          </>
        )}
      </div>
    )
  }
)

export default ReviewTooltipMenu
