import { useTranslation } from 'react-i18next'
import { GlobalToastGeneratorEntry } from '@/features/ide-react/components/global-toasts'

// The line that server-ce/texlive/phitex/compile.sh adds at the end of the log
// when latexmk compiles a document that PhiTeX does not support
const FALLBACK_LINE =
  /^PhiTeX fell back to (\w+)\.(?: Unsupported packages: (.+))?$/m

const COMPILER_NAMES: Record<string, string> = {
  pdflatex: 'pdfLaTeX',
  xelatex: 'XeLaTeX',
  lualatex: 'LuaLaTeX',
}

const PhitexFallbackToast = ({
  compiler,
  packages,
}: {
  compiler: string
  packages?: string
}) => {
  const { t } = useTranslation()

  return (
    <span>
      {packages
        ? t('phitex_fell_back_unsupported_packages', { compiler, packages })
        : t('phitex_fell_back_unsupported_features', { compiler })}
    </span>
  )
}

const generators: GlobalToastGeneratorEntry[] = [
  {
    key: 'phitex:fallback',
    generator: ({ compiler, packages }) => ({
      content: <PhitexFallbackToast compiler={compiler} packages={packages} />,
      type: 'info',
      autoHide: true,
      delay: 10000,
      isDismissible: true,
    }),
  },
]

export default generators

// Once for each message: PhiTeX compiles after each edit
let shownLine: string | undefined

export const showPhitexFallbackToast = (log: string) => {
  const match = log.match(FALLBACK_LINE)
  if (!match || match[0] === shownLine) {
    return
  }
  shownLine = match[0]
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: {
        key: 'phitex:fallback',
        compiler: COMPILER_NAMES[match[1]] ?? match[1],
        packages: match[2],
      },
    })
  )
}
