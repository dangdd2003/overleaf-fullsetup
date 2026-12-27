import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { expect } from 'chai'
import fetchMock from 'fetch-mock'
import sinon from 'sinon'
import AdminStats from '../../frontend/js/components/overview/stats/admin-stats'

const STATS = '/admin/users/api/stats'

const ready = (value: unknown, at = '2026-01-05T00:00:00Z') => ({
  status: 'ready',
  at,
  value,
})
const section = (parts: Record<string, unknown>, more = {}) => ({
  updatedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
  updating: false,
  nextRefreshAt: null,
  parts,
  ...more,
})
const labels = { total: 3, projects: 2, contacts: 1 }
const user = (n: number) => ({
  userId: `u${n}`,
  email: `user${n}@example.com`,
  count: n,
})
const busiest = (total: number) => ({
  rows: Array.from({ length: Math.min(total, 10) }, (_, i) => user(total - i)),
  total,
  page: 1,
})

function mockSections(sections: Record<string, any>) {
  fetchMock.get(STATS, { sections: Object.keys(sections) })
  for (const [key, response] of Object.entries(sections)) {
    fetchMock.get(
      key === 'server' ? `${STATS}/live` : `${STATS}?section=${key}`,
      response
    )
  }
}

const calls = (url: string) => fetchMock.callHistory.calls(url).length
const tableCalls = () =>
  fetchMock.callHistory
    .calls()
    .map(call => new URL(call.url, 'http://localhost'))
    .filter(url => url.pathname.includes('/table/'))

function card(label: string) {
  return screen.getByText(label).parentElement!
}

const tab = (name: string) => screen.getByRole('tab', { name })
const openTab = (name: string) => fireEvent.click(tab(name))
const choice = (name: string) =>
  screen.getByRole<HTMLInputElement>('radio', { name })
const pageButtons = () => screen.queryAllByRole('button', { name: /page \d/i })

describe('admin statistics', function () {
  let clock: sinon.SinonFakeTimers | undefined

  afterEach(function () {
    clock?.restore()
    clock = undefined
    cleanup()
    window.history.replaceState(null, '', window.location.pathname)
    window.metaAttributesCache.delete('ol-navbar')
    fetchMock.removeRoutes().clearHistory()
  })

  it('shows the numbers and when they were updated', async function () {
    mockSections({ collaboration: section({ labels: ready(labels) }) })
    render(<AdminStats />)
    await screen.findByRole('heading', { name: 'Collaboration' })
    screen.getByText('Last updated 3 hours ago.')
    within(card('Labels in the history')).getByText('3')
  })

  it('hides features that are off', async function () {
    mockSections({ collaboration: section({ labels: ready(labels) }) })
    render(<AdminStats />)
    await screen.findByText('Labels in the history')
    expect(screen.queryByRole('tab', { name: 'AI' })).to.equal(null)
    expect(screen.queryByText('Chat messages')).to.equal(null)
  })

  it('loads a section when its tab is opened', async function () {
    mockSections({
      userCounts: section({ statuses: ready({ all: 12, suspended: 2 }) }),
      collaboration: section({ labels: ready(labels) }),
    })
    render(<AdminStats />)
    await screen.findByText('12')
    expect(tab('User counts').getAttribute('aria-selected')).to.equal('true')
    expect(calls(`${STATS}?section=collaboration`)).to.equal(0)

    openTab('Collaboration')
    await screen.findByText('Labels in the history')
    expect(tab('Collaboration').getAttribute('aria-selected')).to.equal('true')
    expect(screen.queryByText('12')).to.equal(null)
    expect(window.location.hash).to.equal('#collaboration')
    expect(calls(`${STATS}?section=userCounts`)).to.equal(1)
    expect(calls(`${STATS}?section=collaboration`)).to.equal(1)
  })

  it('opens the tab of the address', async function () {
    window.history.replaceState(null, '', '#collaboration')
    mockSections({
      userCounts: section({ statuses: ready({ all: 12 }) }),
      collaboration: section({ labels: ready(labels) }),
    })
    render(<AdminStats />)
    await screen.findByText('Labels in the history')
    expect(calls(`${STATS}?section=userCounts`)).to.equal(0)
  })

  it('moves between the tabs by keyboard', async function () {
    mockSections({
      userCounts: section({ statuses: ready({ all: 12 }) }),
      collaboration: section({ labels: ready(labels) }),
      server: section({}),
    })
    render(<AdminStats />)
    await screen.findByText('12')
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key })
    tab('User counts').focus()
    press('ArrowRight')
    await screen.findByText('Labels in the history')
    expect(document.activeElement).to.equal(tab('Collaboration'))
    press('End')
    expect(document.activeElement).to.equal(tab('Server'))
    press('ArrowRight')
    expect(document.activeElement).to.equal(tab('User counts'))
    press('ArrowLeft')
    expect(document.activeElement).to.equal(tab('Server'))
    press('Home')
    expect(document.activeElement).to.equal(tab('User counts'))
    await screen.findByText('12')
  })

  it('refreshes one section and leaves the others alone', async function () {
    clock = sinon.useFakeTimers({ now: Date.now(), shouldAdvanceTime: true })
    mockSections({
      userCounts: section({ statuses: ready({ all: 12 }) }),
      collaboration: section({ labels: ready(labels) }),
    })
    const nextRefreshAt = new Date(Date.now() + 5 * 60 * 1000).toISOString()
    fetchMock.post(
      `${STATS}/collaboration/refresh`,
      section(
        { labels: ready({ ...labels, total: 8 }) },
        { updatedAt: new Date().toISOString(), nextRefreshAt }
      )
    )
    render(<AdminStats />)
    await screen.findByText('12')
    openTab('Collaboration')
    await screen.findByText('Labels in the history')
    const button = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' })
    fireEvent.click(button())
    await within(card('Labels in the history')).findByText('8')
    screen.getByText(/Can be refreshed again in 5 minutes\./)
    expect(button().disabled).to.equal(true)
    expect(calls(`${STATS}?section=userCounts`)).to.equal(1)
    expect(calls(`${STATS}?section=collaboration`)).to.equal(1)

    // let the effect that starts the cooldown timer run before the clock passes it
    await act(async () => {})
    clock.tick(5 * 60 * 1000 + 1)
    await waitFor(() => expect(button().disabled).to.equal(false))
  })

  it('keeps the numbers when a refresh fails', async function () {
    mockSections({ collaboration: section({ labels: ready(labels) }) })
    fetchMock.post(`${STATS}/collaboration/refresh`, 500)
    render(<AdminStats />)
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }))
    await screen.findByText('These statistics could not be loaded.')
    within(card('Labels in the history')).getByText('3')
    screen.getByRole('button', { name: 'Refresh' })
  })

  it('shows the other sections when one does not load', async function () {
    let broken = true
    mockSections({
      userCounts: () =>
        broken ? 500 : section({ statuses: ready({ all: 12 }) }),
      collaboration: section({ labels: ready(labels) }),
    })
    render(<AdminStats />)
    await screen.findByText('These statistics could not be loaded.')
    openTab('Collaboration')
    await screen.findByText('Labels in the history')
    openTab('User counts')
    await screen.findByText('These statistics could not be loaded.')
    broken = false
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('12')
    expect(calls(`${STATS}?section=collaboration`)).to.equal(1)
  })

  it('shows the other numbers when one can not be read', async function () {
    mockSections({
      collaboration: section({
        labels: ready(labels),
        pendingInvites: { status: 'error' },
        sharing: { status: 'error' },
      }),
    })
    render(<AdminStats />)
    await screen.findByText('Labels in the history')
    within(card('Open project invites')).getByText('Can’t be read')
    within(screen.getByRole('table', { name: 'Sharing per day' })).getByText(
      'Can’t be read'
    )
  })

  it('links to a project only when project pages are on', async function () {
    const none = { rows: [], total: 0, page: 1 }
    const projects = { rows: [{ projectId: 'p1', bytes: 1 }], total: 1, page: 1 }
    mockSections({
      storage: section({ files: ready({ projects, users: none }) }),
    })
    const { unmount } = render(<AdminStats />)
    await screen.findByText('p1')
    expect(screen.queryByRole('link', { name: 'p1' })).to.equal(null)
    unmount()

    window.metaAttributesCache.set('ol-navbar', {
      canDisplayProjectUrlLookup: true,
    } as any)
    render(<AdminStats />)
    const link = await screen.findByRole('link', { name: 'p1' })
    expect(link.getAttribute('href')).to.equal('/admin/project/p1')
  })

  it('loads again until every number is worked out', async function () {
    clock = sinon.useFakeTimers({ shouldAdvanceTime: true })
    let requests = 0
    mockSections({
      collaboration: () => {
        requests++
        return requests === 1
          ? section({ labels: { status: 'working' } }, { updating: true })
          : section({ labels: ready(labels) })
      },
    })
    render(<AdminStats />)
    await screen.findByText(/Updating now\./)
    within(card('Labels in the history')).getByText('Working it out…')
    clock.tick(3000)
    await screen.findByText('3')
    expect(screen.queryByText(/Updating now\./)).to.equal(null)
    clock.tick(10000)
    expect(requests).to.equal(2)
  })

  it('shows compiles by period and links to the users', async function () {
    const totals = { success: 3, failure: 1, total: 4, averageMs: 2500 }
    mockSections({
      compiles: section({
        summary: ready({
          since: '2026-01-05',
          periods: {
            rows: ['today', 'week', 'month', 'all'].map(key => ({
              key,
              ...totals,
            })),
            total: 4,
            page: 1,
          },
        }),
        busiestUsers: ready({
          rows: [user(1), { userId: 'u2', email: null, count: 1 }],
          total: 2,
          page: 1,
        }),
      }),
    })
    render(<AdminStats />)
    await screen.findByText(/Counted since Jan 5, 2026\./)
    screen.getByText('Last 7 days')
    expect(screen.getAllByText('2.5 sec')).to.have.length(4)
    fireEvent.click(choice('Most compiles in the last 30 days'))
    const link = screen.getByRole('link', { name: 'user1@example.com' })
    expect(link.getAttribute('href')).to.equal('/admin/users/u1')
    screen.getByText('Deleted user')
    // short lists need no search or paging
    expect(screen.queryByRole('textbox')).to.equal(null)
    expect(screen.queryByText(/Showing page/)).to.equal(null)
    expect(pageButtons()).to.have.length(0)
    expect(tableCalls()).to.have.length(0)
  })

  it('reads the server section from the live endpoint', async function () {
    mockSections({
      server: section({
        versions: ready({
          rows: [{ key: 'node', version: 'v24' }],
          total: 1,
          page: 1,
        }),
      }),
    })
    render(<AdminStats />)
    await screen.findByText('Node.js')
    screen.getByText('v24')
  })

  it('shows one table at a time, from its first page', async function () {
    mockSections({
      compiles: section({
        perDay: ready({
          rows: [{ day: '2026-01-05', total: 77 }],
          total: 1,
          page: 1,
        }),
        busiestUsers: ready(busiest(25)),
      }),
      collaboration: section({ labels: ready(labels) }),
    })
    fetchMock.get(`path:${STATS}/compiles/table/busiestUsers`, {
      ...busiest(5),
      total: 25,
      page: 2,
    })
    const busiestName = 'Most compiles in the last 30 days'
    const showSecondPage = async () => {
      fireEvent.click(choice(busiestName))
      await screen.findByRole('link', { name: 'user25@example.com' })
      fireEvent.click(screen.getByRole('button', { name: /page 2/i }))
      await screen.findByRole('link', { name: 'user5@example.com' })
    }
    render(<AdminStats />)
    await screen.findByText('77')
    expect(choice('Compiles per day').checked).to.equal(true)
    // one stop for the keyboard, not one more for each label
    expect(choice('Compiles per day').labels![0].tabIndex).to.equal(-1)
    expect(screen.getAllByRole('table')).to.have.length(1)

    await showSecondPage()
    expect(screen.getAllByRole('table')).to.have.length(1)
    expect(screen.queryByText('77')).to.equal(null)

    // another table and back
    fireEvent.click(choice('Compiles per day'))
    await screen.findByText('77')
    await showSecondPage()

    // another tab and back
    openTab('Collaboration')
    await screen.findByText('Labels in the history')
    openTab('Compiles')
    await screen.findByText('77')
    await showSecondPage()
  })

  it('shows a row for each provider that is on', async function () {
    mockSections({
      integrations: section({
        github: ready({ users: 41 }),
        dropbox: { status: 'error' },
      }),
    })
    render(<AdminStats />)
    const table = await screen.findByRole('table', { name: 'Provider' })
    expect(within(table).getAllByRole('row')).to.have.length(3)
    within(table).getByText('41')
    within(table).getByText('Can’t be read')
    expect(screen.queryByRole('radio')).to.equal(null)
  })

  describe('a long table', function () {
    const TABLE = `path:${STATS}/compiles/table/busiestUsers`

    async function renderTable(response: any) {
      mockSections({
        compiles: section({ busiestUsers: ready(busiest(25)) }),
      })
      fetchMock.get(TABLE, response)
      render(<AdminStats />)
      await screen.findByRole('link', { name: 'user25@example.com' })
      expect(tableCalls()).to.have.length(0)
    }

    it('sorts and turns pages on the server', async function () {
      await renderTable({ ...busiest(1), total: 25 })
      const [, count] = screen.getAllByRole('columnheader')
      fireEvent.click(within(count).getByRole('button'))
      await screen.findByRole('link', { name: 'user1@example.com' })
      let params = tableCalls().at(-1)!.searchParams
      expect(params.get('sortBy')).to.equal('count')
      expect(params.get('sortOrder')).to.equal('desc')

      fireEvent.click(within(count).getByRole('button'))
      await waitFor(() => expect(tableCalls()).to.have.length(2))
      expect(tableCalls()[1].searchParams.get('sortOrder')).to.equal('asc')

      fireEvent.click(screen.getByRole('button', { name: /page 2/i }))
      await waitFor(() => expect(tableCalls()).to.have.length(3))
      params = tableCalls()[2].searchParams
      expect(params.get('page')).to.equal('2')
      expect(params.get('sortBy')).to.equal('count')
      expect(calls(`${STATS}?section=compiles`)).to.equal(1)
    })

    it('searches on the server and says when nothing matches', async function () {
      await renderTable({ rows: [], total: 0, page: 1 })
      fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), {
        target: { value: 'nobody' },
      })
      await screen.findByText(/No results found/)
      expect(tableCalls()).to.have.length(1)
      expect(tableCalls()[0].searchParams.get('search')).to.equal('nobody')

      fireEvent.change(screen.getByRole('textbox', { name: 'Search' }), { target: { value: '' } })
      await screen.findByRole('link', { name: 'user25@example.com' })
      expect(tableCalls()).to.have.length(1)
    })

    it('says when a page does not load', async function () {
      await renderTable(500)
      const [, count] = screen.getAllByRole('columnheader')
      fireEvent.click(within(count).getByRole('button'))
      await screen.findByText('These statistics could not be loaded.')
    })
  })
})
