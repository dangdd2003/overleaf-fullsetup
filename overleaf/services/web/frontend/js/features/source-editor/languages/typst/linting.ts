import { lintSourceConfig } from '../../extensions/annotations'
import { createLinter } from '../../extensions/linting'
import { createTypstLinter } from './linter/typst-linter'

const typstLinter = createTypstLinter(async () => {
  const { createLintWorker } = await import('./linter/lint-worker')
  return createLintWorker()
})

export const linting = () => createLinter(typstLinter, lintSourceConfig)
