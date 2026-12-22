/** One reference is saved under its key, several together in one file. */
export const bibFileName = (keys: string[]) =>
  keys.length === 1 && keys[0]
    ? `${keys[0].replace(/[\\/:*?"<>|]/g, '-')}.bib`
    : 'references.bib'

/** Saves .bib text as a file. */
export function downloadBib(text: string, keys: string[]) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/x-bibtex' })
  )
  const link = document.createElement('a')
  link.href = url
  link.download = bibFileName(keys)
  link.click()
  URL.revokeObjectURL(url)
}
