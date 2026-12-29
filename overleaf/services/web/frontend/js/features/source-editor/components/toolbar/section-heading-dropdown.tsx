import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '../codemirror-context'
import {
  findCurrentSectionHeadingLevel,
  setSectionHeadingLevel,
} from '../../extensions/toolbar/sections'
import { useMemo } from 'react'
import { emitToolbarEvent } from '../../extensions/toolbar/utils/analytics'
import MaterialIcon from '@/shared/components/material-icon'
import { useTranslation } from 'react-i18next'
import { ToolbarButtonMenu } from './button-menu'
import OLListGroupItem from '@/shared/components/ol/ol-list-group-item'

export const SectionHeadingDropdown = () => {
  const state = useCodeMirrorStateContext()
  const view = useCodeMirrorViewContext()
  const { t } = useTranslation()

  const currentLevel = useMemo(
    () => findCurrentSectionHeadingLevel(state),
    [state]
  )

  const levels = [
    ['text', t('normal_text')],
    ['section', t('section_heading_section')],
    ['subsection', t('section_heading_subsection')],
    ['subsubsection', t('section_heading_subsubsection')],
    ['paragraph', t('section_heading_paragraph')],
    ['subparagraph', t('section_heading_subparagraph')],
  ]

  return (
    <ToolbarButtonMenu
      id="section-heading-menu-button"
      label={t('toolbar_section_heading_level')}
      className="ol-cm-toolbar-button-wide"
      icon={
        <>
          <MaterialIcon
            type="text_fields"
            style={{ transform: 'scaleX(-1)' }}
          />
          <MaterialIcon type="expand_more" />
        </>
      }
    >
      {levels.map(([level, label]) => (
        <OLListGroupItem
          role="menuitem"
          key={level}
          active={level === currentLevel?.level}
          onClick={() => {
            emitToolbarEvent(view, 'section-level-change')
            setSectionHeadingLevel(view, level)
            view.focus()
          }}
          className={`ol-cm-section-heading-menu-item section-level-${level}`}
        >
          {label}
        </OLListGroupItem>
      ))}
    </ToolbarButtonMenu>
  )
}
