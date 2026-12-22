import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { GlobalToastGeneratorEntry } from '@/features/ide-react/components/global-toasts'
import OLButton from '@/shared/components/ol/ol-button'

const PackageAddedToast = ({
  pkg,
  docName,
  handle,
  onUndo,
}: {
  pkg: string
  docName: string
  handle?: string
  onUndo?: () => void
}) => {
  const { t } = useTranslation()
  const used = useRef(false)

  return (
    <div className="symbol-palette-toast-content">
      <span>{t('symbol_palette_pkg_added', { pkg, docName })}</span>
      {onUndo && (
        <OLButton
          size="sm"
          variant="secondary"
          onClick={() => {
            if (used.current) return
            used.current = true
            onUndo()
            if (handle) {
              window.dispatchEvent(
                new CustomEvent('ide:dismiss-toast', { detail: { handle } })
              )
            }
          }}
        >
          {t('symbol_palette_undo')}
        </OLButton>
      )}
    </div>
  )
}

const PackageReminderToast = ({ pkg }: { pkg: string }) => {
  const { t } = useTranslation()
  return <span>{t('symbol_palette_pkg_reminder', { pkg })}</span>
}

const PackageErrorToast = () => {
  const { t } = useTranslation()
  return <span>{t('something_went_wrong')}</span>
}

const generators: GlobalToastGeneratorEntry[] = [
  {
    key: 'symbol-palette:package-error',
    generator: () => ({
      content: <PackageErrorToast />,
      type: 'error',
      autoHide: true,
      delay: 5000,
      isDismissible: true,
    }),
  },
  {
    key: 'symbol-palette:package-added',
    generator: (args: Record<string, any>) => ({
      content: (
        <PackageAddedToast
          pkg={String(args.pkg ?? '')}
          docName={String(args.docName ?? 'main.tex')}
          handle={args.toastHandle ? String(args.toastHandle) : undefined}
          onUndo={typeof args.onUndo === 'function' ? args.onUndo : undefined}
        />
      ),
      type: 'success',
      autoHide: true,
      delay: 5000,
      isDismissible: true,
    }),
  },
  {
    key: 'symbol-palette:package-reminder',
    generator: (args: Record<string, any>) => ({
      content: <PackageReminderToast pkg={String(args.pkg ?? '')} />,
      type: 'info',
      autoHide: true,
      delay: 5000,
      isDismissible: true,
    }),
  },
]

export default generators

let toastId = 0

export function showPackageErrorToast() {
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: { key: 'symbol-palette:package-error' },
    })
  )
}

export function showPackageAddedToast(
  pkg: string,
  docName: string,
  onUndo?: () => void
) {
  const handle = `symbol-pkg-added:${++toastId}`
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: {
        key: 'symbol-palette:package-added',
        handle,
        toastHandle: handle,
        pkg,
        docName,
        onUndo,
      },
    })
  )
}

export function showPackageReminderToast(pkg: string) {
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: {
        key: 'symbol-palette:package-reminder',
        handle: `symbol-pkg-reminder:${pkg}`,
        pkg,
      },
    })
  )
}
