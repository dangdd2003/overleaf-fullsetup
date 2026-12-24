// Download a file once its URL is known, after the click that asked for it
export function downloadUrl(url?: string) {
  if (!url) return
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.appendChild(link)
  link.click()
  link.remove()
}
