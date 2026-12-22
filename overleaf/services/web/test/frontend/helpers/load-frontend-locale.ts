import path from 'node:path'
import translationsLoader from '../../../frontend/translations-loader'

/** Use the same filtered JSON as webpack, not the unfiltered source catalog. */
export function loadFrontendLocale(language: string): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    translationsLoader.call({
      resourcePath: path.resolve(__dirname, `../../../locales/${language}.json`),
      addDependency() {},
      async: () => (err: Error | null, result: string) => {
        if (err) reject(err)
        else resolve(JSON.parse(result))
      },
    })
  })
}
