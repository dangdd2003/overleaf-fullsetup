import fs from 'node:fs'
import path from 'node:path'
import pug from 'pug'
import { describe, it, expect } from 'vitest'
import SafeHTMLSubstitution from '../../../../../app/src/Features/Helpers/SafeHTMLSubstitution.mjs'

const viewPath = path.resolve(
  import.meta.dirname,
  '../../../app/views/legal.pug'
)

const localesPath = path.resolve(import.meta.dirname, '../../../../../locales')
const locales = Object.fromEntries(
  fs
    .readdirSync(localesPath)
    .filter(file => file.endsWith('.json'))
    .map(file => [
      path.basename(file, '.json'),
      JSON.parse(fs.readFileSync(path.join(localesPath, file), 'utf8')),
    ])
)

function translator(language) {
  return (key, vars = {}, components) => {
    const text = locales[language][key].replace(
      /__(\w+?)__/g,
      (placeholder, name) => vars[name] ?? placeholder
    )
    return components ? SafeHTMLSubstitution.render(text, components) : text
  }
}

// The page body without the site layout, which needs a running app
function renderPage(locals = {}, language = 'en') {
  const source = fs.readFileSync(viewPath, 'utf8').replace(/^extends .*$/m, '')
  return pug.render(source, {
    translate: translator(language),
    lastModified: '2026-12-23',
    appName: 'Acme',
    contactEmail: 'admin@acme.test',
    sourceUrl: 'https://example.test/src',
    cookieName: 'acme.sid',
    driveFolderName: 'Acme Drive',
    usesHttps: true,
    ...locals,
  })
}

describe('legal page', function () {
  it('shows the overview, then the tabs in order', function () {
    const html = renderPage()
    const positions = [
      'Privacy and Terms Overview',
      'id="Terms-tab"',
      'id="Privacy-tab"',
      'id="Cookies-tab"',
      'id="Security-tab"',
      'id="Use-tab"',
      'id="Terms-pane"',
    ].map(text => html.indexOf(text))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it('keeps the overview to the date, a thank you and where to ask', function () {
    const overview = renderPage().split('</section>')[0]
    expect(overview.match(/<p>/g)).toHaveLength(3)
    expect(overview).toContain('Thank you for using Acme!')
    expect(overview).toContain('mailto:admin@acme.test')
  })

  it('states the Google API commitments', function () {
    const html = renderPage()
    expect(html).toContain('including the Limited Use requirements')
    expect(html).toContain(
      'Acme does not use data obtained through Google Workspace APIs, including the Google Drive API, to develop, improve, or train generalized or non-personalized AI or machine-learning models.'
    )
  })

  it('uses the configured cookie and Drive folder names', function () {
    const html = renderPage()
    expect(html).toContain('<code>acme.sid</code>')
    expect(html).toContain('“Acme Drive” folder')
  })

  it('mentions HTTPS delivery only when the site uses it', function () {
    const claim = 'The Service is served over HTTPS.'
    expect(renderPage()).toContain(claim)
    expect(renderPage({ usesHttps: false })).not.toContain(claim)
  })

  it('links to the contact page when it is on, otherwise to the admin email', function () {
    expect(renderPage()).toContain(
      '<a href="mailto:admin@acme.test">admin@acme.test</a>'
    )
    const withPage = renderPage({ contactPageEnabled: true })
    expect(withPage).toContain('<a href="/contact">')
    expect(withPage).not.toContain('admin@acme.test')
    expect(renderPage({ contactEmail: '' })).toContain(
      '<span>the administrator of this instance</span>'
    )
  })

  it.each(Object.keys(locales))(
    'is fully translated in %s',
    function (language) {
      const source = fs.readFileSync(viewPath, 'utf8')
      const keys = [...source.matchAll(/translate\('(\w+)'/g)].map(m => m[1])
      const placeholders = text => text.match(/__\w+?__|<\/?\d+>/g)?.sort()
      for (const key of keys) {
        expect(locales[language], key).toHaveProperty(key)
        expect(placeholders(locales[language][key]), key).toEqual(
          placeholders(locales.en[key])
        )
      }
      expect(renderPage({}, language)).not.toMatch(/__\w+?__|&lt;\/?\d+&gt;/)
    }
  )
})
