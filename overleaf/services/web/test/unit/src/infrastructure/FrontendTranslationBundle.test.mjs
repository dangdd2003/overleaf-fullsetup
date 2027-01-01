import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import translationsLoader from '../../../../frontend/translations-loader.js'

const locales = new URL('../../../../locales/', import.meta.url)
const keys = [
  'ai_assist_accept_and_continue',
  'ai_assist_texgpt_tooltip',
  'ai_assist_equation_preview_unavailable_typst',
  'ai_assist_equation_repairing_typst',
  'ai_consent_approval',
  'ai_consent_bullet_accuracy',
  'ai_consent_bullet_data',
  'ai_consent_bullet_features',
  'ai_consent_terms_of_service',
  'ai_consent_title',
  'blank_typst_project',
  'collaborator_limit_set_by_admin_plural',
  'credit_monthly_spent_first',
  'example_typst_project',
  'symbol_palette_explanation',
  'synced_references_not_moved_to_trash_plural',
  'trash_page_title',
  'typst_figure_intro',
  'typst_figure_reference',
  'usage',
  'usage_breakdown_hint',
  'usage_by_feature',
  'usage_chatbot',
  'usage_credits',
  'usage_credits_used',
  'usage_texgpt',
  'usage_equation_table',
  'usage_error_assist',
  'usage_inline_completion',
  'usage_language_suggestions',
  'usage_load_error',
  'usage_pending',
  'usage_requests',
  'usage_share',
  'usage_total',
  'usage_writing_tools',
]

it('ships the required static and dynamic translations in every frontend bundle', async () => {
  const english = JSON.parse(await readFile(new URL('en.json', locales), 'utf8'))
  const typstKeys = Object.keys(english).filter(key =>
    key.startsWith('typst_info_')
  )
  expect(typstKeys).to.include('typst_info_bool')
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
    for (const key of [...keys, ...monitorKeys, ...typstKeys]) {
      expect(source[key], `${file}: ${key}`).to.be.a('string').and.not.empty
      expect(bundle[key], `${file}: ${key}`).to.equal(source[key])
    }
  }
})
