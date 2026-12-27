import { expect } from 'chai'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import fetchMock from 'fetch-mock'
import WebToolsTab from '../../../../frontend/js/features/ai-assist/components/admin/web-tools-tab'

const API = '/admin/ai/api/web-tools'
const TEST_API = '/ai-assist/web-search/test'
const MASK = '••••••••'

const stored = {
  sourceMode: 'custom',
  academicSearch: true,
  cacheHours: 12,
  providers: {
    tavily: { enabled: true, apiKeys: [MASK, MASK, MASK] },
    searxng: { enabled: false, baseUrls: ['http://searxng:8080'] },
  },
}

const server = {
  webToolsEnabled: true,
  serverProviders: [
    { type: 'tavily', credentials: 2 },
    { type: 'exa', credentials: 1 },
  ],
  secretsUnreadable: false,
}

function mount(webSearch: object | null, changes: object = {}) {
  fetchMock.get(API, { webSearch, ...server, ...changes })
  fetchMock.put(API, ({ options }) => ({
    webSearch: JSON.parse(options.body as string).webSearch,
    ...server,
    ...changes,
  }))
  render(<WebToolsTab />)
}

const bodyOf = (url: string, method: string) =>
  JSON.parse(
    fetchMock.callHistory.lastCall(url, { method })?.options.body as string
  )

async function savedSettings(count = 1) {
  await waitFor(() => {
    expect(fetchMock.callHistory.calls(API, { method: 'PUT' })).to.have.length(
      count
    )
    // Nothing is locked any more
    expect(
      (screen.getByLabelText('Web search') as HTMLInputElement).disabled
    ).to.equal(false)
  })
  return bodyOf(API, 'PUT').webSearch
}

const toggle = (name: string) => screen.getByLabelText(name) as HTMLInputElement

describe('WebToolsTab', function () {
  beforeEach(function () {
    fetchMock.removeRoutes().clearHistory()
    window.metaAttributesCache?.clear()
    document.head.innerHTML =
      '<meta name="ol-csrfToken" content="csrf-token-123">'
  })
  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
  })

  it('lists the providers with what they are set up with', async function () {
    mount(stored)
    const table = await screen.findByRole('table', { name: 'Search providers' })
    const row = within(table).getByText('Tavily').closest('tr')!
    expect(within(row).getByText('3 API keys')).to.exist
    expect(within(row).getByText('Search and page reading')).to.exist
    expect(within(row).getByText('Not tested')).to.exist
    expect(within(table).getByText('1 instance')).to.exist
    expect(
      (screen.getByLabelText('Enable SearXNG') as HTMLInputElement).checked
    ).to.equal(false)
  })

  it('hides the configuration and keeps it saved while the server settings are used', async function () {
    mount(stored)
    await screen.findByRole('table', { name: 'Search providers' })
    fireEvent.click(toggle('Use your own providers'))
    expect(await savedSettings()).to.deep.equal({
      ...stored,
      sourceMode: 'server',
    })
    expect(toggle('Use your own providers').checked).to.equal(false)
    expect(screen.queryByText('Search behavior')).to.equal(null)
    expect(screen.queryByRole('table', { name: 'Search providers' })).to.equal(
      null
    )
    expect(screen.getByRole('table', { name: 'Server search providers' })).to
      .exist
    expect(screen.queryByRole('dialog')).to.equal(null)
    expect(screen.queryByRole('alert')).to.equal(null)

    fireEvent.click(toggle('Use your own providers'))
    expect(await savedSettings(2)).to.deep.equal(stored)
    expect(screen.getByRole('table', { name: 'Search providers' })).to.exist
  })

  it('lists and tests the providers of the server, without changing them', async function () {
    fetchMock.post(TEST_API, ({ options }) => {
      const { provider } = JSON.parse(options.body as string)
      const failed = [
        { index: 2, status: 'dead', message: 'x', httpStatus: 401 },
        { index: 1, status: 'works', message: 'OK' },
      ]
      return {
        latencyMs: 50,
        anySuccess: true,
        providers: ['tavily', 'exa']
          .filter(type => !provider || type === provider)
          .map(type => ({
            provider: type,
            searchable: true,
            latencyMs: 50,
            keys: type === 'tavily' ? failed : [],
          })),
      }
    })
    mount({ ...stored, sourceMode: 'server' })
    const table = await screen.findByRole('table', {
      name: 'Server search providers',
    })
    expect(within(table).getByText('2 API keys')).to.exist
    expect(within(table).getByText('1 API key')).to.exist
    expect(within(table).queryByRole('checkbox')).to.equal(null)
    expect(within(table).queryByRole('button', { name: /Configure/ })).to.equal(
      null
    )

    fireEvent.click(within(table).getByRole('button', { name: 'Test Exa' }))
    expect(await within(table).findByText('Working (50 ms)')).to.exist
    expect(within(table).getByText('Not tested')).to.exist
    expect(bodyOf(TEST_API, 'POST')).to.deep.equal({
      webSearchSettings: { sourceMode: 'server', providers: {} },
      provider: 'exa',
    })

    fireEvent.click(screen.getByRole('button', { name: 'Test all' }))
    expect(await within(table).findByText('Key 2: Access denied (HTTP 401)')).to
      .exist
    expect(bodyOf(TEST_API, 'POST')).to.not.have.property('provider')

    // The saved Tavily is another one, which was not tested
    fireEvent.click(toggle('Use your own providers'))
    await savedSettings()
    expect(screen.queryByText('Working (50 ms)')).to.equal(null)
  })

  it('finds providers by name', async function () {
    mount(stored)
    const table = await screen.findByRole('table')
    const box = screen.getByRole('textbox', { name: 'Search' })
    fireEvent.change(box, { target: { value: ' sear' } })
    expect(within(table).getByText('SearXNG')).to.exist
    expect(within(table).queryByText('Tavily')).to.equal(null)
    fireEvent.change(box, { target: { value: 'nothing' } })
    expect(within(table).getByText('No Search Results')).to.exist
  })

  for (const sourceMode of ['custom', 'server']) {
    it(`turns web search off and back on in the ${sourceMode} mode`, async function () {
      mount({ ...stored, sourceMode })
      await screen.findByLabelText('Web search')
      fireEvent.click(toggle('Web search'))
      expect(await savedSettings()).to.deep.equal({
        ...stored,
        sourceMode: 'disabled',
        resumeMode: sourceMode,
      })
      expect(screen.queryByText('Use your own providers')).to.equal(null)
      expect(screen.queryByRole('table')).to.equal(null)

      fireEvent.click(toggle('Web search'))
      expect(await savedSettings(2)).to.deep.equal({ ...stored, sourceMode })
      expect(toggle('Use your own providers').checked).to.equal(
        sourceMode === 'custom'
      )
    })
  }

  it('keeps the server settings until a first own provider is saved', async function () {
    mount(null, { serverProviders: [] })
    await screen.findByText('No search provider is set up on the server.')
    fireEvent.click(toggle('Use your own providers'))
    expect(screen.getByText(/Until then, the server settings are used/)).to
      .exist
    const save = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    expect(save.disabled).to.equal(true)
    fireEvent.click(toggle('Academic search'))
    expect(save.disabled).to.equal(false)
    fireEvent.click(toggle('Use your own providers'))
    expect(screen.getByRole('table', { name: 'Server search providers' })).to
      .exist
    expect(fetchMock.callHistory.calls(API, { method: 'PUT' })).to.have.length(
      0
    )
  })

  it('shows the switch off when the server turned web tools off', async function () {
    mount(stored, { webToolsEnabled: false })
    expect(await screen.findByText(/AI_ASSIST_WEB_TOOLS_ENABLED/)).to.exist
    expect(toggle('Web search').checked).to.equal(false)
    expect(toggle('Web search').disabled).to.equal(true)
    expect(screen.queryByRole('table')).to.equal(null)
  })

  it('lets unreadable keys be entered again before they are used', async function () {
    mount({ ...stored, sourceMode: 'server' }, { secretsUnreadable: true })
    expect(await screen.findByText(/can no longer be decrypted/)).to.exist
    expect(screen.getAllByRole('table')).to.have.length(2)
    expect(toggle('Use your own providers').checked).to.equal(false)
    fireEvent.click(screen.getByLabelText('Enable SearXNG'))
    const result = await savedSettings()
    expect(result.sourceMode).to.equal('server')
    expect(result.providers.searxng.enabled).to.equal(true)
  })

  it('says why a switch could not be saved, and leaves it as it was', async function () {
    fetchMock.get(API, { webSearch: stored, ...server })
    fetchMock.put(API, { status: 400, body: { error: 'Reason from server' } })
    render(<WebToolsTab />)
    await screen.findByLabelText('Web search')
    fireEvent.click(toggle('Web search'))
    expect(await screen.findByText('Reason from server')).to.exist
    expect(toggle('Web search').checked).to.equal(true)
  })

  it('adds a provider with its options', async function () {
    mount(null)
    await screen.findByLabelText('Web search')
    fireEvent.click(toggle('Use your own providers'))
    fireEvent.click(screen.getByRole('button', { name: /Add search provider/ }))
    const dialog = await screen.findByRole('dialog')
    const save = within(dialog).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    fireEvent.change(within(dialog).getByLabelText('Provider'), {
      target: { value: 'tavily' },
    })
    expect(save.disabled).to.equal(true)
    fireEvent.change(within(dialog).getByLabelText('API keys'), {
      target: { value: ' tvly-1, tvly-2\ntvly-3 ' },
    })
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Search' }))
    fireEvent.change(within(dialog).getByLabelText('Max results'), {
      target: { value: '8' },
    })
    fireEvent.click(save)
    expect(await savedSettings()).to.deep.equal({
      sourceMode: 'custom',
      providers: {
        tavily: {
          enabled: true,
          apiKeys: ['tvly-1', 'tvly-2', 'tvly-3'],
          search: { maxResults: 8 },
        },
      },
    })
    expect(screen.queryByRole('dialog')).to.equal(null)
  })

  it('keeps the other saved keys when one is removed or replaced', async function () {
    mount(stored)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure Tavily' })
    )
    const dialog = await screen.findByRole('dialog')
    const box = within(dialog).getByLabelText('API keys')
    const save = within(dialog).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    expect(within(dialog).getByText('3 API keys')).to.exist
    fireEvent.change(box, { target: { value: `${MASK} (2)\n${MASK} (3` } })
    expect(save.disabled).to.equal(true)
    fireEvent.change(box, { target: { value: `${MASK} (2)\ntvly-new` } })
    expect(save.disabled).to.equal(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    const result = await savedSettings()
    expect(result.providers.tavily.apiKeys).to.deep.equal([
      `${MASK}#1`,
      'tvly-new',
    ])
    // Everything else is sent as it was
    expect(result.providers.searxng).to.deep.equal(stored.providers.searxng)
    expect(result.academicSearch).to.equal(true)
    expect(result.cacheHours).to.equal(12)
  })

  it('shows why a save failed in the dialog and keeps it open', async function () {
    fetchMock.get(API, { webSearch: stored, ...server })
    fetchMock.put(API, { status: 400, body: { error: 'Reason from server' } })
    render(<WebToolsTab />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure SearXNG' })
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('Reason from server')).to.exist
  })

  it('forgets which provider goes first when it is removed', async function () {
    mount({
      ...stored,
      rotationStrategy: 'provider-priority',
      primaryProvider: 'tavily',
    })
    const table = await screen.findByRole('table')
    expect(within(table).getByText('Primary')).to.exist
    fireEvent.click(
      within(table).getByRole('button', { name: 'Remove Tavily' })
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    const result = await savedSettings()
    expect(result.providers).to.have.keys('searxng')
    expect(result).to.not.have.property('primaryProvider')
    expect(within(table).queryByText('Tavily')).to.equal(null)
  })

  it('keeps Save on while the first provider shown is not the saved one', async function () {
    // The saved one is gone, as after it was removed
    mount({ ...stored, rotationStrategy: 'provider-priority' })
    const save = (await screen.findByRole('button', {
      name: 'Save',
    })) as HTMLButtonElement
    expect(save.disabled).to.equal(false)
    fireEvent.click(save)
    expect((await savedSettings()).primaryProvider).to.equal('tavily')
    expect(save.disabled).to.equal(true)
  })

  it('refuses a number out of range and dates in the wrong order in the dialog', async function () {
    mount({
      ...stored,
      providers: {
        tavily: {
          enabled: true,
          apiKeys: [MASK],
          search: { startDate: '2026-02-01', endDate: '2026-01-01' },
        },
      },
    })
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure Tavily' })
    )
    const dialog = await screen.findByRole('dialog')
    const save = within(dialog).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    expect(save.disabled).to.equal(true)
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Search' }))
    expect(within(dialog).getByText('The end date is before the start date.'))
      .to.exist
    fireEvent.change(within(dialog).getByLabelText('Max results'), {
      target: { value: '99' },
    })
    expect(within(dialog).getByText('Enter a whole number from 1 to 20.')).to
      .exist
  })

  it('saves how searches are shared and cached', async function () {
    mount(stored)
    fireEvent.change(await screen.findByLabelText('Rotation strategy'), {
      target: { value: 'sticky' },
    })
    expect(screen.getByLabelText('Initial provider')).to.exist
    fireEvent.change(screen.getByLabelText('Cache duration (hours)'), {
      target: { value: '0' },
    })
    fireEvent.change(screen.getByLabelText('Maximum cached pages'), {
      target: { value: '5000' },
    })
    const save = screen.getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    expect(screen.getByText('Enter a whole number from 0 to 200.')).to.exist
    expect(save.disabled).to.equal(true)
    fireEvent.change(screen.getByLabelText('Maximum cached pages'), {
      target: { value: '200' },
    })
    fireEvent.click(toggle('Academic search'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await savedSettings()).to.deep.equal({
      sourceMode: 'custom',
      providers: stored.providers,
      rotationStrategy: 'sticky',
      primaryProvider: 'tavily',
      cacheHours: 0,
      maxCachedPages: 200,
    })
  })

  it('says that an MCP server lacks the named tool', async function () {
    fetchMock.post(TEST_API, {
      latencyMs: 5,
      anySuccess: false,
      providers: [
        {
          provider: 'tavily',
          searchable: false,
          latencyMs: 0,
          keys: [
            { index: 1, status: 'dead', message: 'x', missingTool: 'gone/x' },
          ],
        },
      ],
    })
    mount(stored)
    fireEvent.click(await screen.findByRole('button', { name: 'Test Tavily' }))
    expect(
      await screen.findByText('The server has no usable tool named “gone/x”')
    ).to.exist
  })

  it('refuses an address that is not one, and translates a refused one', async function () {
    fetchMock.post(TEST_API, {
      latencyMs: 5,
      anySuccess: false,
      providers: [
        {
          provider: 'searxng',
          searchable: false,
          latencyMs: 0,
          keys: [{ index: 1, status: 'dead', message: 'x', blocked: true }],
        },
      ],
    })
    mount(stored)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure SearXNG' })
    )
    const dialog = await screen.findByRole('dialog')
    const box = within(dialog).getByLabelText('Instance URLs')
    const save = within(dialog).getByRole('button', {
      name: 'Save',
    }) as HTMLButtonElement
    fireEvent.change(box, { target: { value: 'ftp://searxng' } })
    expect(within(dialog).getByText('Enter a valid http:// or https:// URL.'))
      .to.exist
    expect(save.disabled).to.equal(true)
    fireEvent.change(box, { target: { value: 'searxng:8080' } })
    expect(save.disabled).to.equal(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test search' }))
    expect(
      await within(dialog).findByText(
        'This server is not allowed to connect to this address.'
      )
    ).to.exist
    expect(
      bodyOf(TEST_API, 'POST').webSearchSettings.providers.searxng.baseUrls
    ).to.deep.equal(['http://searxng:8080'])
  })

  it('tests all providers and explains the keys that failed', async function () {
    fetchMock.post(TEST_API, {
      latencyMs: 321,
      anySuccess: true,
      providers: [
        {
          provider: 'tavily',
          searchable: true,
          latencyMs: 321,
          keys: [
            { index: 1, target: 'tvly…1', status: 'works', message: 'OK' },
            {
              index: 2,
              target: 'tvly…2',
              status: 'dead',
              message: 'Search failed (HTTP 401)',
              httpStatus: 401,
            },
          ],
        },
        { provider: 'searxng', searchable: false, latencyMs: 0, keys: [] },
      ],
    })
    mount(stored)
    fireEvent.click(await screen.findByRole('button', { name: 'Test all' }))
    expect(await screen.findByText('Working (321 ms)')).to.exist
    expect(screen.getByText('Key 2: Access denied (HTTP 401)')).to.exist
    const { webSearchSettings } = bodyOf(TEST_API, 'POST')
    expect(webSearchSettings.providers).to.have.keys('tavily', 'searxng')
    expect(webSearchSettings.forTest).to.equal(true)
  })

  it('shows in the row that a test runs and why it could not', async function () {
    let answer = (_: object) => {}
    fetchMock.post(TEST_API, new Promise(resolve => (answer = resolve)))
    mount(stored)
    fireEvent.click(await screen.findByRole('button', { name: 'Test Tavily' }))
    const row = screen.getByText('Tavily').closest('tr')!
    expect(within(row).getByText('Testing search…')).to.exist
    answer({ status: 400, body: { error: { message: 'Enter the key' } } })
    expect(await within(row).findByText('Failed')).to.exist
    expect(within(row).getByText('Enter the key')).to.exist
    expect(screen.queryByRole('alert')).to.equal(null)
  })

  it('tests a provider in the dialog before it is saved', async function () {
    fetchMock.post(TEST_API, {
      status: 422,
      body: { error: { message: 'No' } },
    })
    mount(stored)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Configure SearXNG' })
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('Instance URLs'), {
      target: { value: 'http://other:8080' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test search' }))
    expect(await within(dialog).findByText('Failed')).to.exist
    expect(bodyOf(TEST_API, 'POST').webSearchSettings.providers).to.deep.equal({
      searxng: { enabled: true, baseUrls: ['http://other:8080'] },
    })
    expect(fetchMock.callHistory.calls(API, { method: 'PUT' })).to.have.length(
      0
    )
  })
})
