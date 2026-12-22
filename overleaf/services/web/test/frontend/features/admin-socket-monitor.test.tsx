import { expect } from 'chai'
import sinon from 'sinon'
import { getI18n } from 'react-i18next'
import vi from '../../../locales/vi.json'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { Monitor } from '../../../frontend/js/features/admin-socket-monitor'

describe('Admin socket monitor', function () {
  let fetchStub: sinon.SinonStub
  beforeEach(function () {
    const tab = document.createElement('a')
    tab.href = '#open-sockets'
    tab.className = 'active'
    document.body.appendChild(tab)
    fetchStub = sinon.stub(globalThis, 'fetch')
  })
  afterEach(function () {
    cleanup()
    sinon.restore()
    document.querySelector('a[href="#open-sockets"]')?.remove()
  })
  function response(data: unknown) {
    return Promise.resolve(
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
  }
  it('keeps AI monitoring available without requesting sockets', async function () {
    fetchStub.callsFake(() => response({ closed: false, connections: 0, requests: [] }))
    render(<Monitor aiAvailable socketAvailable={false} />)
    await waitFor(() => expect(fetchStub.called).to.equal(true))
    expect(fetchStub.called).to.equal(true)
    expect(fetchStub.getCalls().every(call => String(call.args[0]).includes('/admin/ai/'))).to.equal(true)
  })
  it('renders the Vietnamese idle state without untranslated keys or a disabled stop button', async function () {
    const i18n = getI18n()
    const previous = i18n.language
    const hasTranslations = i18n.hasResourceBundle('vi', 'translation')
    if (!hasTranslations) i18n.addResourceBundle('vi', 'translation', vi)
    fetchStub.callsFake((url: string) =>
      response(
        url.includes('/admin/ai/')
          ? { closed: false, connections: 0, requests: [] }
          : { openSockets: {} }
      )
    )
    try {
      await i18n.changeLanguage('vi')
      render(<Monitor aiAvailable />)
      await screen.findByText(vi.admin_socket_empty)
      expect(screen.getByRole('button', { name: 'Làm mới' })).to.exist
      expect(screen.getByText('Hoạt động AI')).to.exist
      expect(screen.getByText('Đang nhận yêu cầu')).to.exist
      expect(screen.getByText(vi.admin_ai_empty)).to.exist
      expect(screen.queryByRole('button', { name: vi.admin_ai_stop_all_current }))
        .to.be.null
      expect(document.body.textContent).not.to.match(/admin_\w+/)
    } finally {
      cleanup()
      await i18n.changeLanguage(previous)
      if (!hasTranslations) i18n.removeResourceBundle('vi', 'translation')
    }
  })
  it('loads socket and AI tables and confirms stopping a call', async function () {
    fetchStub.callsFake((url: string) =>
      response(
        url.includes('/admin/ai/')
          ? {
              closed: false,
              connections: 1,
              requests: [
                {
                  requestId: 'private/id',
                  user: 'person',
                  feature: 'chat',
                  hostname: 'host',
                  model: 'model',
                  startedAt: Date.now(),
                  status: 'streaming',
                  attempt: 1,
                  children: [],
                },
              ],
            }
          : { openSockets: { example: ['/path'] } }
      )
    )
    render(<Monitor aiAvailable />)
    await screen.findByText('example')
    expect(screen.getAllByText('/path')[0]).to.exist
    expect(screen.getByText('person')).to.exist
    fireEvent.click(screen.getByRole('button', { name: 'Stop — person (private/id)' }))
    expect(fetchStub.callCount).to.equal(2)
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() =>
      expect(
        fetchStub.calledWith('/admin/ai/api/requests/private%2Fid/stop')
      ).to.equal(true)
    )
    const options = fetchStub
      .getCalls()
      .find(call => String(call.args[0]).includes('private%2Fid'))!.args[1]
    expect(options.method).to.equal('POST')
    expect(options.headers).to.have.property('X-Csrf-Token')
  })
  it('expands upstream calls and confirms stop-all without closing AI', async function () {
    const call = {
      requestId: 'child',
      user: 'person',
      feature: 'tokens',
      hostname: 'child.example',
      model: 'model',
      startedAt: Date.now(),
      status: 'connecting',
      attempt: 1,
      isCall: true,
      children: [],
    }
    const parent = {
      ...call,
      requestId: 'parent',
      feature: 'chat',
      status: 'waiting',
      hostname: 'parent.example',
      isCall: false,
      children: [call],
    }
    fetchStub.callsFake((url: string) =>
      response(
        url.includes('/admin/ai/')
          ? { closed: false, connections: 1, requests: [parent] }
          : { openSockets: {} }
      )
    )
    render(<Monitor aiAvailable />)
    await screen.findAllByText(/parent.example/)
    expect(screen.queryByText('child.example')).to.be.null
    fireEvent.click(screen.getByRole('button', { name: /Upstream calls/ }))
    expect(screen.getAllByText(/child.example/)[0]).to.exist
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Stop all current operations',
      })
    )
    expect(fetchStub.callCount).to.equal(2)
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(
      () =>
        expect(fetchStub.calledWith('/admin/ai/api/requests/stop-all')).to.be
          .true
    )
    expect(fetchStub.calledWith('/admin/close-ai')).to.be.false
  })
  it('renders responsive socket details without AI requests', async function () {
    fetchStub.callsFake(() => response({ openSockets: { 'example.test': ['/long/path'] } }))
    render(<Monitor aiAvailable={false} />)
    const table = await screen.findByRole('table', { name: 'HTTP/HTTPS' })
    expect(table.className).to.contain('admin-panel-table')
    expect(table.querySelector('.d-md-none')?.textContent).to.contain('/long/path')
    expect(table.querySelector('.d-md-table-cell.admin-panel-cell-break')?.textContent).to.contain('/long/path')
    expect(fetchStub.getCalls().every(call => !String(call.args[0]).includes('/admin/ai/'))).to.be.true
  })
  it('uses localized state badges and disables stopping rows', async function () {
    fetchStub.callsFake(() => response({
      closed: false, connections: 1, requests: [{
        requestId: 'one', user: 'person', feature: 'chat', hostname: 'host',
        model: 'model', startedAt: Date.now(), status: 'stopping', attempt: 2, children: [],
      }],
    }))
    render(<Monitor aiAvailable socketAvailable={false} />)
    const table = await screen.findByRole('table', { name: 'AI operations' })
    expect(table.querySelector('.admin-panel-badge-warning')?.textContent).to.equal('Stopping')
    expect((screen.getByRole('button', { name: 'Stop — person (one)' }) as HTMLButtonElement).disabled).to.be.true
    expect(table.querySelector('.d-md-none')?.textContent).to.contain('host')
  })
  it('asks before submitting the separate close-AI form', async function () {
    const form = document.createElement('form')
    form.action = '/admin/close-ai'
    document.body.appendChild(form)
    const submit = sinon.stub(form, 'submit')
    fetchStub.callsFake(() => response({ openSockets: {} }))
    try {
      render(<Monitor aiAvailable={false} />)
      fireEvent.submit(form)
      expect(submit.called).to.be.false
      fireEvent.click(screen.getByRole('button', { name: 'OK' }))
      expect(submit.calledOnce).to.be.true
    } finally {
      form.remove()
    }
  })
  it('polls at five seconds and pauses when another tab is selected', async function () {
    const timer = sinon.spy(window, 'setInterval')
    fetchStub.callsFake(() => response({ openSockets: {} }))
    render(<Monitor aiAvailable={false} />)
    await screen.findByText('No open connections')
    const poll = timer.getCalls().find(call => call.args[1] === 5000)!
      .args[0] as () => void
    poll()
    expect(fetchStub.callCount).to.equal(2)
    const tab = document.querySelector<HTMLAnchorElement>(
      'a[href="#open-sockets"]'
    )!
    tab.classList.remove('active')
    fireEvent(document, new Event('shown.bs.tab'))
    await new Promise(resolve => setTimeout(resolve, 0))
    poll()
    expect(fetchStub.callCount).to.equal(2)
  })
  it('does not fetch AI data when unavailable and distinguishes failures', async function () {
    fetchStub.rejects(new Error('offline'))
    render(<Monitor aiAvailable={false} />)
    await waitFor(() => expect(screen.getByRole('alert')).to.exist)
    expect(fetchStub.callCount).to.equal(1)
    expect(document.querySelector('section')).to.be.null
  })
  it('waits for the tab to be visible and avoids overlapping refreshes', async function () {
    const tab = document.querySelector<HTMLAnchorElement>(
      'a[href="#open-sockets"]'
    )!
    tab.classList.remove('active')
    fetchStub.returns(new Promise(() => {}))
    render(<Monitor aiAvailable={false} />)
    expect(fetchStub.callCount).to.equal(0)
    tab.classList.add('active')
    fireEvent(tab, new Event('shown.bs.tab', { bubbles: true }))
    await waitFor(() => expect(fetchStub.callCount).to.equal(1))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(fetchStub.callCount).to.equal(1)
  })
})
