/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect } from 'chai'

const pug = require('pug')

// Render the admin content without the marketing layout.
const filename = resolve('app/views/admin/index.pug')
const render = pug.compile(
  readFileSync(filename, 'utf8').replace(/^extends .*\n/, ''),
  { filename }
)

function renderControls(available: boolean, closed: boolean, saas = false, liveSocketMonitor = false) {
  document.body.innerHTML = render({
    openSockets: {},
    systemMessages: [],
    debugProjects: [],
    aiRequestsAvailable: available,
    liveSocketMonitor,
    aiRequestsClosed: closed,
    csrfToken: 'test-token',
    hasFeature: () => saas,
    translate: (key: string) => key,
  })
}

describe('Admin AI request controls', function () {
  afterEach(function () {
    document.body.innerHTML = ''
  })

  it('hides the controls when AI requests are unavailable or on SaaS', function () {
    for (const [available, saas] of [
      [false, false],
      [true, true],
    ]) {
      renderControls(available, false, saas)
      expect(document.querySelector('form[action="/admin/close-ai"]')).to.be
        .null
      expect(document.querySelector('form[action="/admin/open-ai"]')).to.be.null
    }
  })

  it('uses the static socket view by default and mounts the live socket view only when enabled', function () {
    renderControls(false, false)
    expect(document.getElementById('admin-socket-monitor')).to.be.null
    expect(document.querySelector('#open-sockets .row-spaced > ul')).not.to.be.null
    renderControls(true, false)
    expect(document.getElementById('admin-ai-monitor')).not.to.be.null
    expect(document.getElementById('admin-socket-monitor')).to.be.null
    renderControls(true, false, false, true)
    expect(document.getElementById('admin-socket-monitor')?.dataset.socketAvailable).to.equal('true')
    expect(document.getElementById('admin-ai-monitor')).to.be.null
  })

  for (const closed of [false, true]) {
    it(`renders CSRF-protected forms with the correct controls when closed=${closed}`, function () {
      renderControls(true, closed)
      expect(
        document.getElementById('admin-ai-monitor')?.dataset.aiAvailable
      ).to.equal('true')
      for (const [action, disabled] of [
        ['close-ai', closed],
        ['open-ai', !closed],
      ] as const) {
        const form = document.querySelector<HTMLFormElement>(
          `form[action="/admin/${action}"]`
        )!
        expect(form.method).to.equal('post')
        expect(
          form.querySelector<HTMLInputElement>('input[name="_csrf"]')!.value
        ).to.equal('test-token')
        expect(
          form.querySelector<HTMLButtonElement>('button')!.disabled
        ).to.equal(disabled)
      }
    })
  }
})
