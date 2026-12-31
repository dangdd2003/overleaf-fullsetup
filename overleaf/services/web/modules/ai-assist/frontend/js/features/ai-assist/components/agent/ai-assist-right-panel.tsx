import {
  FC,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ImperativePanelHandle, Panel } from 'react-resizable-panels'
import { HorizontalResizeHandle } from '@/features/ide-react/components/resize/horizontal-resize-handle'
import { HorizontalToggler } from '@/features/ide-react/components/resize/horizontal-toggler'
import { useTranslation } from 'react-i18next'
import getMeta from '@/utils/meta'
import { useAiDock } from '../../hooks/use-ai-dock'
import { AgentPanel } from './agent-panel'
import '../../../../../stylesheets/ai-assist.scss'

const PANEL_ID = 'ide-redesign-ai-assist-right-panel'
// Panel sizes are percentages, so the width that keeps the chat readable is
// worked out from the width of the panel group
const MIN_PANEL_WIDTH = 280

/**
 * The size in percent the panel should have, and what it was enlarged from, to
 * give that back when there is room again.
 */
export function fitPanelSize(
  size: number,
  groupWidth: number,
  enlarged: { from: number; to: number } | null
) {
  const chosen =
    enlarged && Math.abs(size - enlarged.to) < 0.1 ? enlarged.from : size
  // Too narrow for a readable chat and editor side by side: almost all of it
  const minimum =
    groupWidth < 2 * MIN_PANEL_WIDTH
      ? 95
      : (MIN_PANEL_WIDTH / groupWidth) * 100
  const next = Math.max(chosen, minimum)
  return {
    size: next,
    enlarged: next > chosen ? { from: chosen, to: next } : null,
  }
}

export const AiAssistRightPanel: FC<{ order?: number }> = ({ order = 3 }) => {
  const { t } = useTranslation()
  const { dock, isRightOpen, setIsRightOpen } = useAiDock()
  const [, setResizing] = useState(false)
  const panelRef = useRef<ImperativePanelHandle>(null)
  const prevIsOpenRef = useRef(isRightOpen)
  const isFirstMountRef = useRef(true)

  useLayoutEffect(() => {
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false
      prevIsOpenRef.current = isRightOpen
      if (!isRightOpen && panelRef.current) {
        try {
          if (!panelRef.current.isCollapsed()) {
            panelRef.current.collapse()
          }
        } catch {}
      }
      return
    }

    if (prevIsOpenRef.current === isRightOpen) {
      return
    }
    prevIsOpenRef.current = isRightOpen

    const panelHandle = panelRef.current
    if (!panelHandle) return

    try {
      if (isRightOpen) {
        if (panelHandle.isCollapsed()) {
          panelHandle.expand()
        }
      } else {
        if (!panelHandle.isCollapsed()) {
          panelHandle.collapse()
        }
      }
    } catch {}
  }, [isRightOpen])

  const enabled =
    Boolean(getMeta('ol-aiAssistEnabled')) &&
    getMeta('ol-showAiFeatures') === true

  const [groupWidth, setGroupWidth] = useState(0)
  const enlargedRef = useRef<{ from: number; to: number } | null>(null)
  const narrow = groupWidth > 0 && groupWidth < 2 * MIN_PANEL_WIDTH

  useEffect(() => {
    const measure = () => {
      const group = document.getElementById(PANEL_ID)?.parentElement
      setGroupWidth(group?.offsetWidth ?? 0)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [enabled, dock])

  useEffect(() => {
    const panel = panelRef.current
    if (!panel || !isRightOpen || !groupWidth) return
    try {
      if (panel.isCollapsed()) return
      const size = panel.getSize()
      const fit = fitPanelSize(size, groupWidth, enlargedRef.current)
      enlargedRef.current = fit.enlarged
      if (Math.abs(fit.size - size) >= 0.1) {
        panel.resize(fit.size)
      }
    } catch {}
  }, [groupWidth, isRightOpen])

  const handleClose = useCallback(() => {
    setIsRightOpen(false)
  }, [setIsRightOpen])

  const handleExpand = useCallback(() => {
    setIsRightOpen(true)
  }, [setIsRightOpen])

  const toggleRightOpen = useCallback(() => {
    setIsRightOpen(!isRightOpen)
  }, [isRightOpen, setIsRightOpen])

  if (!enabled || dock !== 'right') {
    return null
  }

  return (
    <>
      <HorizontalResizeHandle
        id="ide-redesign-ai-assist-resize-handle"
        resizable
        hitAreaMargins={{ coarse: 0, fine: 0 }}
        onDragging={setResizing}
        onDoubleClick={toggleRightOpen}
      >
        <HorizontalToggler
          id="ide-redesign-ai-assist-panel-toggler"
          togglerType="east"
          isOpen={isRightOpen}
          setIsOpen={setIsRightOpen}
          tooltipWhenOpen={t('tooltip_hide_panel', 'Hide panel')}
          tooltipWhenClosed={t('tooltip_show_panel', 'Show panel')}
        />
      </HorizontalResizeHandle>
      <Panel
        id={PANEL_ID}
        order={order}
        defaultSize={20}
        // Dragged narrower than a readable chat, the panel stops there, and
        // collapses past half of it
        minSize={
          groupWidth && !narrow ? (MIN_PANEL_WIDTH / groupWidth) * 100 : 5
        }
        maxSize={narrow ? 95 : 80}
        collapsible
        ref={panelRef}
        onExpand={handleExpand}
        onCollapse={handleClose}
        tagName="aside"
        aria-label={t('ai_assist_panel_title', 'AI assistant')}
      >
        <div className="ai-assist-right-panel-container">
          <AgentPanel dock="right" onClose={handleClose} />
        </div>
      </Panel>
    </>
  )
}

export default AiAssistRightPanel
