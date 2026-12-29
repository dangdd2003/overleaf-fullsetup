import { EditorState, Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import {
  commandDefinitionFilter,
  contextMenuItems,
  type ExtraContextMenuItem,
} from '@/features/source-editor/extensions/context-menu'
import { isMac } from '@/shared/utils/os'
import { KERNEL_COMMANDS } from '../../../shared/kernel-commands.mjs'
import { languageOf } from '../../../shared/scanner.mjs'
import type { Name } from '../types'
import { HoverOptions, referenceHover } from './hover'
import { definesMacro, nameAt } from './name-at'

type Options = HoverOptions & {
  hover: boolean
  /** Whether a file of the project defines a macro. */
  isOwnMacro: (name: Name) => Promise<boolean>
  showNotFound: (name: string) => void
}

export function crossReferences(options: Options): Extension {
  const { path, isOwnMacro } = options
  const isTypst = languageOf(path) === 'typst'

  /** Whether a name can be renamed: true, false, or ask the server. */
  const isRenamable = (
    state: EditorState,
    { type, name, module, isFixed }: Name
  ) => {
    if (!options.canRename() || isFixed) return false
    // It is from another file, whatever this one defines
    if (module !== undefined) return 'ask'
    if (type !== 'macro' || definesMacro(state, name, path)) return true
    return !isTypst && KERNEL_COMMANDS.has(name) ? false : 'ask'
  }

  return [
    options.hover ? referenceHover(options) : [],
    // The editor looks for a definition of \ref, and of what is one itself
    commandDefinitionFilter.of((state, pos) => {
      const name = nameAt(state, pos, path)
      return !name || (name.type === 'macro' && !name.isDefinition)
    }),
    contextMenuItems.of((state, pos) => {
      const name = nameAt(state, pos, path)
      if (!name) return []
      const t = options.t()
      const items: ExtraContextMenuItem[] = [
        {
          label: t('find_usages'),
          item: 'find-usages',
          run: () => options.findUsages(name),
        },
      ]
      // The editor has its own item for LaTeX's macros
      const isMacro = name.type === 'macro'
      if (!name.isDefinition && (isMacro ? isTypst && !name.isFixed : true)) {
        items.unshift({
          label: t('open_target'),
          item: 'jump-to-definition',
          check: isMacro ? () => isOwnMacro(name) : undefined,
          run: () => options.goToDefinition(name),
        })
      }
      const renamable = isRenamable(state, name)
      if (renamable) {
        items.push({
          label: t('rename'),
          item: 'rename',
          shortcut: isMac ? '⇧F2' : 'Shift F2',
          check: renamable === 'ask' ? () => isOwnMacro(name) : undefined,
          run: () => options.rename(name),
        })
      }
      return items
    }),
    keymap.of([
      {
        // F2 folds in Overleaf
        key: 'Shift-F2',
        run({ state }) {
          const name = nameAt(state, state.selection.main.head, path)
          const renamable = name && isRenamable(state, name)
          if (!renamable) return false
          if (renamable === 'ask') {
            isOwnMacro(name).then(isOwn =>
              isOwn ? options.rename(name) : options.showNotFound(name.name)
            )
          } else {
            options.rename(name)
          }
          return true
        },
      },
    ]),
  ]
}
