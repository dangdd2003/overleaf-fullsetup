import { FetchError, getJSON } from '@/infrastructure/fetch-json'
import { debugConsole } from '@/utils/debugging'
import { useProjectContext } from '@/shared/context/project-context'
import { useCallback } from 'react'
import {
  hideExportDocumentError,
  hidePreparingExportToast,
  showConverterMissingError,
  showExportDocumentError,
  showPreparingExportToast,
} from '../components/toolbar/export-document-toasts'
import { RootDocInfo } from '@/shared/hooks/use-root-doc'
import { OpenDocuments } from '../editor/open-documents'
import { downloadUrl as startDownload } from '@/features/pdf-preview/util/download-url'

const SLOW_CONVERSION_THRESHOLD = 2000

export default function useConvertProject(
  type: 'docx' | 'markdown' | 'html' | 'html5' | 'epub',
  openDocs: OpenDocuments,
  getRootDocInfo: () => RootDocInfo
) {
  const { projectId } = useProjectContext()
  return useCallback(async () => {
    let handle: string | undefined
    const toastTimer = setTimeout(() => {
      handle = showPreparingExportToast()
    }, SLOW_CONVERSION_THRESHOLD)
    const hidePreparingToast = () => {
      clearTimeout(toastTimer)
      if (handle) hidePreparingExportToast(handle)
    }
    const url = new URL(window.location.origin)
    url.pathname = `/project/${projectId}/download/conversion/${type}`
    url.searchParams.set('responseFormat', 'json')
    const { rootResourcePath } = getRootDocInfo()
    url.searchParams.set('rootResourcePath', rootResourcePath)
    hideExportDocumentError()
    try {
      await openDocs.awaitBufferedOps(AbortSignal.timeout(10_000))
      const response = await getJSON(url.href)
      hidePreparingToast()
      const { downloadUrl } = response
      if (downloadUrl) {
        const url = new URL(downloadUrl, window.location.origin)
        // A page navigation would fire beforeunload, which closes the socket
        startDownload(url.toString())
      } else {
        showExportDocumentError()
      }
    } catch (error) {
      hidePreparingToast()
      // Refusals from the pandoc-conversions module have their own toast
      if (
        error instanceof FetchError &&
        error.data?.code === 'conversion_unavailable'
      ) {
        window.dispatchEvent(
          new CustomEvent('ide:show-toast', {
            // Same handle as the error toast, so a new export replaces it
            detail: {
              key: 'pandoc-conversions:unavailable',
              handle: 'export-document-error',
            },
          })
        )
        return
      }
      if (
        error instanceof FetchError &&
        error.data?.code === 'converter_missing'
      ) {
        showConverterMissingError()
        return
      }
      let errorMessage
      if (
        error instanceof FetchError &&
        error.response?.status === 422 &&
        error.data?.error
      ) {
        errorMessage = error.data.error
      }
      showExportDocumentError(errorMessage)
      debugConsole.error(error)
    }
  }, [projectId, type, getRootDocInfo, openDocs])
}
