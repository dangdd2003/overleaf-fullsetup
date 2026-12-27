import path from 'node:path'
import pug from 'pug'
import { describe, expect, it } from 'vitest'

const viewsDir = path.resolve(import.meta.dirname, '../../../../app/views')

const locals = {
  settings: { i18n: {}, devToolbar: {}, appName: 'Overleaf' },
  nav: {},
  ExposedSettings: {},
  translate: key => key,
  buildCssPath: () => '',
  buildJsPath: () => '',
  buildBaseAssetPath: () => '/',
  buildImgPath: () => '',
  entrypointStyles: () => [],
  entrypointScripts: () => [],
  getUserEmail: () => '',
  getLoggedInUserId: () => null,
  getSessionUser: () => null,
  hasFeature: () => false,
  hasAdminAccess: () => false,
  moduleIncludes: () => '',
}

describe('layout-base', function () {
  it('keeps Cloudflare from obfuscating email addresses in the page body', function () {
    const html = pug.render(
      'extends ./layout-base\nblock body\n  p support@example.com',
      { ...locals, filename: path.join(viewsDir, 'email-page.pug') }
    )

    expect(html).to.include(
      '<!--email_off--><p>support@example.com</p><!--/email_off-->'
    )
  })
})
