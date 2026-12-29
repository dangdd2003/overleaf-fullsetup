import { useCommandProvider } from '@/features/ide-react/hooks/use-command-provider'
import {
  useCodeMirrorStateContext,
  useCodeMirrorViewContext,
} from '@/features/source-editor/components/codemirror-context'
import { FigureModalSource } from '@/features/source-editor/components/figure-modal/figure-modal-context'
import * as commands from '@/features/source-editor/extensions/toolbar/commands'
import { setSectionHeadingLevel } from '@/features/source-editor/extensions/toolbar/sections'
import { useEditorPropertiesContext } from '@/features/ide-react/context/editor-properties-context'
import { findGenerator } from '@/features/source-editor/components/toolbar/ai-generators'
import { useEditorContext } from '@/shared/context/editor-context'
import sparkle from '@/shared/svgs/ai-sparkle-text.svg'
import { useLayoutContext } from '@/shared/context/layout-context'
import getMeta from '@/utils/meta'
import { redo, selectAll, undo } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissionsContext } from '@/features/ide-react/context/permissions-context'
import { language } from '@codemirror/language'
import { isCursorOnEmptyLine } from '@/features/source-editor/utils/is-cursor-on-empty-line'

export const useToolbarMenuBarEditorCommands = () => {
  const view = useCodeMirrorViewContext()
  const state = useCodeMirrorStateContext()
  const { t } = useTranslation()
  const { view: layoutView } = useLayoutContext()
  const editorIsVisible = layoutView === 'editor'
  const { trackedWrite, comment } = usePermissionsContext()
  const languageName = state.facet(language)?.name
  const isTeXFile = languageName === 'latex'
  // the commands below write the markup of either language
  const hasMarkupCommands = isTeXFile || languageName === 'typst'
  const canComment = !isCursorOnEmptyLine(state)

  const openFigureModal = useCallback((source: FigureModalSource) => {
    window.dispatchEvent(
      new CustomEvent('figure-modal:open', {
        detail: { source },
      })
    )
  }, [])

  const {
    hasLinkedProjectFileFeature,
    hasLinkedProjectOutputFileFeature,
    hasLinkUrlFeature,
  } = getMeta('ol-ExposedSettings')
  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }

    return [
      /************************************
       *          Edit menu
       ************************************/
      {
        id: 'undo',
        label: t('undo'),
        handler: () => {
          undo(view)
          view.focus()
        },
        disabled: !trackedWrite,
      },
      {
        id: 'redo',
        label: t('redo'),
        handler: () => {
          redo(view)
          view.focus()
        },
        disabled: !trackedWrite,
      },
      {
        id: 'find',
        label: t('find'),
        handler: () => {
          openSearchPanel(view)
        },
      },
      {
        id: 'select-all',
        label: t('select_all'),
        handler: () => {
          selectAll(view)
          view.focus()
        },
      },
    ]
  }, [editorIsVisible, t, view, trackedWrite])

  const editorContext = useEditorContext()
  // Writefull's generators write LaTeX only
  const writefullInstance = isTeXFile ? editorContext.writefullInstance : null
  const canGenerate =
    editorIsVisible &&
    hasMarkupCommands &&
    trackedWrite &&
    !state.readOnly &&
    !getMeta('ol-showAiFeaturesDisabled')
  const mathGenerator = findGenerator('math')
  const tableGenerator = findGenerator('table')
  const hasTableGenerator =
    canGenerate && Boolean(writefullInstance || tableGenerator)

  useCommandProvider(() => {
    if (!canGenerate) return
    const leadingIcon = <img src={sparkle} alt="" />
    const menuLabel = t('generate_from_text_or_image')
    const generators = []
    if (writefullInstance || mathGenerator) {
      generators.push({
        id: 'generate-math',
        label: t('toolbar_generate_math'),
        menuLabel,
        leadingIcon,
        handler: () =>
          writefullInstance
            ? writefullInstance.openEquationGenerator()
            : mathGenerator?.open(view),
      })
    }
    if (writefullInstance || tableGenerator) {
      generators.push({
        id: 'generate-table',
        label: t('toolbar_generate_table'),
        menuLabel,
        leadingIcon,
        handler: () =>
          writefullInstance
            ? writefullInstance.openTableGenerator()
            : tableGenerator?.open(view),
      })
    }
    if (generators.length) return generators
  }, [canGenerate, writefullInstance, mathGenerator, tableGenerator, t, view])

  // LaTeX and Typst commands
  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }
    if (!hasMarkupCommands || !trackedWrite) {
      return
    }

    return [
      /************************************
       *         Insert menu
       ************************************/
      {
        id: 'insert-inline-math',
        menuLabel: t('inline_math'),
        label: t('inline_math'),
        handler: () => {
          commands.wrapInInlineMath(view)
          view.focus()
        },
      },
      {
        id: 'insert-display-math',
        menuLabel: t('display_math'),
        label: t('display_math'),
        handler: () => {
          commands.wrapInDisplayMath(view)
          view.focus()
        },
      },
      {
        menuLabel: t('upload_from_computer'),
        label: t('figure_from_computer'),
        id: 'insert-figure-from-computer',
        handler: () => {
          openFigureModal(FigureModalSource.FILE_UPLOAD)
        },
      },
      {
        menuLabel: t('from_project_files'),
        label: t('figure_from_project_files'),
        id: 'insert-figure-from-project-files',
        handler: () => {
          openFigureModal(FigureModalSource.FILE_TREE)
        },
      },
    ]
  }, [
    view,
    t,
    editorIsVisible,
    openFigureModal,
    trackedWrite,
    hasMarkupCommands,
  ])

  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }
    if (!hasMarkupCommands || !trackedWrite) {
      return
    }
    if (!hasLinkedProjectFileFeature || !hasLinkedProjectOutputFileFeature) {
      return
    }
    return [
      {
        menuLabel: t('from_another_project'),
        label: t('figure_from_another_project'),
        id: 'insert-figure-from-another-project',
        handler: () => {
          openFigureModal(FigureModalSource.OTHER_PROJECT)
        },
      },
    ]
  }, [
    t,
    editorIsVisible,
    openFigureModal,
    trackedWrite,
    hasMarkupCommands,
    hasLinkedProjectFileFeature,
    hasLinkedProjectOutputFileFeature,
  ])

  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }
    if (!hasMarkupCommands || !trackedWrite) {
      return
    }
    if (!hasLinkUrlFeature) {
      return
    }
    return [
      {
        menuLabel: t('from_url'),
        label: t('figure_from_url'),
        id: 'insert-figure-from-url',
        handler: () => {
          openFigureModal(FigureModalSource.FROM_URL)
        },
      },
    ]
  }, [
    t,
    editorIsVisible,
    openFigureModal,
    trackedWrite,
    hasMarkupCommands,
    hasLinkUrlFeature,
  ])

  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }
    if (!hasMarkupCommands || !trackedWrite) {
      return
    }

    return [
      {
        id: 'insert-table',
        label: t('table'),
        menuLabel: hasTableGenerator
          ? t('toolbar_table_insert_size_table', { size: '3×3' })
          : undefined,
        handler: () => {
          commands.insertTable(view, 3, 3)
          view.focus()
        },
      },
      {
        id: 'insert-citation',
        label: t('citation'),
        handler: () => {
          commands.insertCite(view)
          view.focus()
        },
      },
      {
        id: 'insert-link',
        label: t('link'),
        handler: () => {
          commands.wrapInHref(view)
          view.focus()
        },
      },
      {
        id: 'insert-cross-reference',
        label: t('cross_reference'),
        handler: () => {
          commands.insertRef(view)
          view.focus()
        },
      },
      {
        id: 'comment',
        menuLabel: t('comment'),
        label: t('add_comment'),
        handler: () => {
          commands.addComment('toolbar')
        },
        disabled: !comment || !canComment,
      },
      /************************************
       *         Format menu
       ************************************/
      {
        id: 'format-bold',
        label: t('bold'),
        handler: () => {
          commands.toggleBold(view)
          view.focus()
        },
      },
      {
        id: 'format-italics',
        label: t('italics'),
        handler: () => {
          commands.toggleItalic(view)
          view.focus()
        },
      },
      {
        id: 'format-bullet-list',
        label: t('bullet_list'),
        handler: () => {
          commands.toggleBulletList(view)
          view.focus()
        },
      },
      {
        id: 'format-numbered-list',
        label: t('numbered_list'),
        handler: () => {
          commands.toggleNumberedList(view)
          view.focus()
        },
      },
      {
        id: 'format-increase-indentation',
        label: t('increase_indent'),
        handler: () => {
          commands.indentIncrease(view)
          view.focus()
        },
      },
      {
        id: 'format-decrease-indentation',
        label: t('decrease_indent'),
        handler: () => {
          commands.indentDecrease(view)
          view.focus()
        },
      },
      {
        id: 'format-style-normal',
        label: t('normal'),
        handler: () => {
          setSectionHeadingLevel(view, 'text')
          view.focus()
        },
      },
      {
        id: 'format-style-section',
        label: t('section_heading_section'),
        handler: () => {
          setSectionHeadingLevel(view, 'section')
          view.focus()
        },
      },
      {
        id: 'format-style-subsection',
        label: t('section_heading_subsection'),
        handler: () => {
          setSectionHeadingLevel(view, 'subsection')
          view.focus()
        },
      },
      {
        id: 'format-style-subsubsection',
        label: t('section_heading_subsubsection'),
        handler: () => {
          setSectionHeadingLevel(view, 'subsubsection')
          view.focus()
        },
      },
      {
        id: 'format-style-paragraph',
        label: t('section_heading_paragraph'),
        handler: () => {
          setSectionHeadingLevel(view, 'paragraph')
          view.focus()
        },
      },
      {
        id: 'format-style-subparagraph',
        label: t('section_heading_subparagraph'),
        handler: () => {
          setSectionHeadingLevel(view, 'subparagraph')
          view.focus()
        },
      },
    ]
  }, [
    view,
    t,
    editorIsVisible,
    trackedWrite,
    hasMarkupCommands,
    canComment,
    comment,
    hasTableGenerator,
  ])

  const { toggleSymbolPalette } = useEditorPropertiesContext()
  const symbolPaletteAvailable = getMeta('ol-symbolPaletteAvailable')
  useCommandProvider(() => {
    if (!editorIsVisible) {
      return
    }

    if (!symbolPaletteAvailable) {
      return
    }

    if (!hasMarkupCommands || !trackedWrite) {
      return
    }

    return [
      {
        id: 'insert-symbol',
        label: t('symbol'),
        handler: () => {
          toggleSymbolPalette?.()
        },
      },
    ]
  }, [
    symbolPaletteAvailable,
    t,
    toggleSymbolPalette,
    editorIsVisible,
    hasMarkupCommands,
    trackedWrite,
  ])
}
