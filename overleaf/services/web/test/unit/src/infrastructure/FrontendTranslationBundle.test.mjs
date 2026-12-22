import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import translationsLoader from '../../../../frontend/translations-loader.js'

const locales = new URL('../../../../locales/', import.meta.url)
const keys = [
  'ai_assist_accept_and_continue',
  'ai_consent_approval',
  'ai_consent_bullet_accuracy',
  'ai_consent_bullet_data',
  'ai_consent_bullet_features',
  'ai_consent_terms_of_service',
  'ai_consent_title',
  'symbol_palette_explanation',
]

it('ships the consent, palette and socket monitor copy in every frontend bundle', async () => {
  const english = JSON.parse(await readFile(new URL('en.json', locales), 'utf8'))
  const monitorKeys = Object.keys(english).filter(
    key => /^admin_(ai|monitor|socket)_/.test(key) && key !== 'admin_socket_total'
  )
  for (const file of (await readdir(locales)).filter(name => name.endsWith('.json'))) {
    const path = fileURLToPath(new URL(file, locales))
    const source = JSON.parse(await readFile(path, 'utf8'))
    const output = await new Promise((resolve, reject) => {
      translationsLoader.call({
        resourcePath: path,
        addDependency() {},
        async: () => (err, result) => err ? reject(err) : resolve(result),
      })
    })
    const bundle = JSON.parse(output)
    for (const key of [...keys, ...monitorKeys]) {
      expect(source[key], `${file}: ${key}`).to.be.a('string').and.not.empty
      expect(bundle[key], `${file}: ${key}`).to.equal(source[key])
    }
  }
})
