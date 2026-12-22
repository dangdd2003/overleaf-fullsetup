import { lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'

const LazySymbolDrawer = lazy(
  () => import(/* webpackChunkName: "symbol-palette-drawer" */ './SymbolDrawer')
)

export default function SymbolPalette() {
  const { t } = useTranslation()

  return (
    <Suspense
      fallback={
        <div className="symbol-palette-container">
          <div className="symbol-palette">
            <div className="symbol-palette-empty">
              {t('symbol_palette_loading')}
            </div>
          </div>
        </div>
      }
    >
      <LazySymbolDrawer />
    </Suspense>
  )
}
