import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useCommandRegistry } from '@/features/ide-react/context/command-registry-context'
import importOverleafModules from '../../../../../macros/import-overleaf-module.macro'
import CommandDropdown, {
  MenuSectionStructure,
  MenuStructure,
} from './command-dropdown'

const insertMenuSections = importOverleafModules('insertMenuSections') as {
  import: { default: MenuSectionStructure[] }
}[]

export function InsertMenu() {
  const { t } = useTranslation()
  const { registry } = useCommandRegistry()
  const hasTableGenerator = registry.has('generate-table')
  const insertMenuStructure: MenuStructure = useMemo(
    () => [
      {
        id: 'insert-latex',
        children: [
          {
            id: 'insert-math-group',
            title: t('math'),
            children: [
              'generate-math',
              'insert-inline-math',
              'insert-display-math',
            ],
          },
          'insert-symbol',
          {
            id: 'insert-figure-group',
            title: t('figure'),
            children: [
              'insert-figure-from-computer',
              'insert-figure-from-project-files',
              'insert-figure-from-another-project',
              'insert-figure-from-url',
            ],
          },
          hasTableGenerator
            ? {
                id: 'insert-table-group',
                title: t('table'),
                children: ['generate-table', 'insert-table'],
              }
            : 'insert-table',
          'insert-citation',
          'insert-link',
          'insert-cross-reference',
        ],
      },
      {
        id: 'insert-comment',
        children: ['comment'],
      },
      {
        id: 'insert-document-generators',
        children: ['generate-abstract', 'generate-keywords', 'generate-title'],
      },
      ...insertMenuSections.flatMap(
        ({ import: { default: sections } }) => sections
      ),
    ],
    [t, hasTableGenerator]
  )

  return (
    <CommandDropdown
      menu={insertMenuStructure}
      title={t('insert')}
      id="insert"
    />
  )
}
