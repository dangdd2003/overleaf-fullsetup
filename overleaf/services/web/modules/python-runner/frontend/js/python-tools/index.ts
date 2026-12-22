import { Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { JediOptions, jediTools } from './jedi'
import { ruffLinter } from './ruff'

export { openProject, warmUp } from './jedi'
export { formatDocument } from './ruff'

type Options = JediOptions & { lint: boolean; format: () => void }

export const pythonTools = ({ lint, format, ...jedi }: Options): Extension => [
  jediTools(jedi),
  lint ? ruffLinter() : [],
  keymap.of([
    {
      key: 'Shift-Alt-f',
      run() {
        format()
        return true
      },
    },
  ]),
]
