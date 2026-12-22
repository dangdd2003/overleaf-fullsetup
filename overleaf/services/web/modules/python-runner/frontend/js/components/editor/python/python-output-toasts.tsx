import { useTranslation } from 'react-i18next'
import type { GlobalToastGeneratorEntry } from '@/features/ide-react/components/global-toasts'

const PythonFilesSavedToast = ({ paths }: { paths: string[] }) => {
  const { t } = useTranslation()
  return (
    <span>
      {paths.length === 1
        ? t('x_saved_to_your_project', { fileName: paths[0] })
        : t('x_files_saved_to_your_project', { count: paths.length })}
    </span>
  )
}

const generators: GlobalToastGeneratorEntry[] = [
  {
    key: 'python:files-saved',
    generator: ({ paths }) => ({
      content: <PythonFilesSavedToast paths={paths} />,
      type: 'success',
      autoHide: true,
      delay: 5000,
      isDismissible: true,
    }),
  },
]

export default generators

export const showPythonFilesSavedToast = (paths: string[]) => {
  window.dispatchEvent(
    new CustomEvent('ide:show-toast', {
      detail: { key: 'python:files-saved', paths },
    })
  )
}
