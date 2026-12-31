import { useCallback, useEffect, useRef, useState } from 'react'
import { language } from '@codemirror/language'
import { useCommandProvider } from '@/features/ide-react/hooks/use-command-provider'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { useLayoutContext } from '@/shared/context/layout-context'
import sparkle from '@/shared/svgs/ai-sparkle-text.svg'
import getMeta from '@/utils/meta'
import type { GeneratorId } from '../../texgpt/generators'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import MaterialIcon from '@/shared/components/material-icon'
import OLTooltip from '@/shared/components/ol/ol-tooltip'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { isWritingToolsAvailable } from '../../writing-tools/availability'
import { closeTexGpt, openTexGpt, texGptField } from '../../texgpt/target'
import { TexGptPopup } from './texgpt-popup'
import { isPlainFormat } from '../../completion/plain'
import { formatOfState } from '../../inline-context/editor-format'
import '../../../../../stylesheets/ai-assist.scss'

/**
 * Registered in `sourceEditorToolbarStartButtons`, which upstream renders at
 * the far left of the toolbar, before undo/redo, for editable documents only.
 */
export default function TexGptButton() {
  if (!isWritingToolsAvailable()) return null
  return <TexGptToolbarButton />
}

function TexGptToolbarButton() {
  const { t } = useTranslation()
  const view = useCodeMirrorViewContext()
  const state = useCodeMirrorStateContext()
  const field = state.field(texGptField, false)
  const open = Boolean(field)
  const { view: layoutView } = useLayoutContext()
  const { trackedWrite } = usePermissionsContext()
  const canGenerate =
    layoutView === 'editor' &&
    trackedWrite &&
    !state.readOnly &&
    /^(latex|typst)$/.test(state.facet(language)?.name ?? '') &&
    field !== undefined &&
    !getMeta('ol-showAiFeaturesDisabled')
  const [launch, setLaunch] = useState<{ id: GeneratorId; key: number } | null>(null)
  useEffect(() => {
    if (!open) setLaunch(null)
  }, [open])

  useCommandProvider(() => {
    if (!canGenerate) return
    const command = (id: GeneratorId, label: string) => ({
      id: `generate-${id}`,
      label,
      leadingIcon: <img src={sparkle} alt="" />,
      handler: () => {
        // Document generators use the cursor, never the selected text's history.
        const pos = view.state.selection.main.head
        setLaunch(previous => ({ id, key: (previous?.key ?? 0) + 1 }))
        view.dispatch({ effects: openTexGpt.of({ from: pos, to: pos }) })
      },
    })
    return [
      command('abstract', t('abstract')),
      command('keywords', t('keywords')),
      command('title', t('title')),
    ]
  }, [canGenerate, t, view])

  const groupRef = useRef<HTMLDivElement>(null)

  const toggle = useCallback(() => {
    if (view.state.field(texGptField, false)) {
      view.dispatch({ effects: closeTexGpt.of(null) })
      return
    }
    const { from, to } = view.state.selection.main
    view.dispatch({ effects: openTexGpt.of({ from, to }) })
  }, [view])

  const label = t('ai_assist_texgpt', 'TeXGPT')
  const tooltipText = t(
    'ai_assist_texgpt_tooltip',
    'AI writing assistant for LaTeX and Typst'
  )
  // TeXGPT writes LaTeX and Typst
  if (isPlainFormat(formatOfState(state))) return null
  return (
    <div ref={groupRef} className="ol-editor-toolbar-button-group">
      <OLTooltip
        id="toolbar-texgpt"
        // Not over the box it opens, as the toolbar's own menus do
        hidden={open}
        description={tooltipText}
        overlayProps={{ placement: 'bottom' }}
      >
        <button
          type="button"
          className={classNames('ol-cm-toolbar-button', 'ai-texgpt-toolbar-button', {
            active: open,
          })}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          // Keep the editor's selection: it is what TeXGPT works on
          onMouseDown={event => event.preventDefault()}
          onClick={toggle}
        >
          <MaterialIcon type="smart_toy" unfilled />
        </button>
      </OLTooltip>
      {open && (
        <TexGptPopup
          key={launch?.key}
          anchorRef={groupRef}
          initialGenerator={launch?.id}
        />
      )}
    </div>
  )
}
