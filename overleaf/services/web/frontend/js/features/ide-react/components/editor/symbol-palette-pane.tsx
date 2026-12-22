import { ElementType } from 'react'
import importOverleafModules from '../../../../../macros/import-overleaf-module.macro'

const symbolPaletteComponents = importOverleafModules(
  'sourceEditorSymbolPalette'
) as { import: { default: ElementType }; path: string }[]

export default function SymbolPalettePane() {
  return (
    <div className="ide-react-symbol-palette">
      {symbolPaletteComponents.map(
        ({ import: { default: Component }, path }) => (
          <Component key={path} />
        )
      )}
    </div>
  )
}
