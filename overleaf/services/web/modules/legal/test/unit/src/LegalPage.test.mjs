import fs from 'node:fs'
import path from 'node:path'
import pug from 'pug'
import { describe, it, expect } from 'vitest'

const viewPath = path.resolve(
  import.meta.dirname,
  '../../../app/views/legal.pug'
)

// The page body without the site layout, which needs a running app
function renderPage(locals = {}) {
  const source = fs.readFileSync(viewPath, 'utf8').replace(/^extends .*$/m, '')
  return pug.render(source, {
    lastModified: '23 December 2026',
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
})
