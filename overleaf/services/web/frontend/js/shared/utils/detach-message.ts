// BroadcastChannel is shared by the whole origin. In particular, a PDF URL
// from another context must not become an arbitrary navigation in the viewer.
export function isValidDetachMessage(
  message: { role?: unknown; event?: unknown; data?: any } | null,
  projectId: string,
  origin: string,
  compileDomain?: string
): boolean {
  if (message?.role !== 'detacher' && message?.role !== 'detached') return false
  const { event, data } = message
  if (typeof event !== 'string') return false
  if (event.startsWith('action-')) return Array.isArray(data?.args)
  if (!event.startsWith('state-')) {
    return ['connected', 'closed', 'up', 'reattach'].includes(event)
  }
  if (!data || !Object.hasOwn(data, 'value')) return false
  const { value } = data
  if (event === 'state-pdfViewer') {
    return message.role === 'detacher' && ['native', 'pdfjs'].includes(value)
  }
  if (event !== 'state-pdfFile') return true
  if (message.role !== 'detacher') return false
  if (value == null) return true // clearing the preview

  function isProjectPdf(raw: unknown, download: boolean) {
    if (typeof raw !== 'string') return false
    try {
      const url = new URL(raw, origin)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        return false
      }
      if (url.origin !== origin &&
        (download || !compileDomain || url.origin !== new URL(compileDomain).origin)) {
        return false
      }
      const match = download
        ? /^\/download\/project\/([^/]+)\/build\/[\w-]+\/output\/(?:cached\/)?output\.pdf$/.exec(url.pathname)
        : /^(?:\/zone\/[\w-]+)?\/project\/([^/]+)\/(?:user\/[\w-]+\/)?build\/[\w-]+\/output\/output\.pdf$/.exec(url.pathname)
      return match !== null && match[1] === projectId
    } catch {
      return false
    }
  }

  return (
    isProjectPdf(value.pdfUrl, false) &&
    (value.pdfDownloadUrl == null || isProjectPdf(value.pdfDownloadUrl, true))
  )
}
