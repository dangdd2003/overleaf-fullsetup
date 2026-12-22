import { expect } from 'chai'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import fetchMock from 'fetch-mock'
import customLocalStorage from '@/infrastructure/local-storage'
import {
  _resetCachedSettings,
  initServerSettings,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import useLanguageSuggestionsSection, {
  NO_PROVIDER_TEXT,
} from '../../../../frontend/js/features/ai-assist/components/language-suggestions/language-suggestions-section'
import {
  forgetLanguageSuggestionsPreferences,
  readLanguageSuggestionsPreferences,
} from '../../../../frontend/js/features/ai-assist/language-suggestions/preferences'

function setMeta({ enabled = true } = {}) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = enabled
    ? '<meta name="ol-aiAssistEnabled" data-type="boolean" content=""><meta name="ol-showAiFeatures" data-type="boolean" content="">'
    : ''
}

async function loadSettings({ configured = true, main = false } = {}) {
  fetchMock.get('/ai-assist/settings', {
    status: 200,
    body: {
      provider: main ? { type: 'anthropic', model: 'claude-opus-5-5' } : null,
      editorProvider: configured
        ? { type: 'ollama', model: 'qwen3:4b', slot: 'fast' }
        : null,
    },
  })
  await initServerSettings()
}

/** The dropdown's trigger, by the id its row's label points at. */
function trigger(id: string) {
  return document.getElementById(id) as HTMLInputElement
}

function Section() {
  const section = useLanguageSuggestionsSection()
  if (!section) return null
  return (
    <div>
      <h2>{section.title}</h2>
      {section.settings.map(setting => (
        <div key={setting.key}>{setting.component}</div>
      ))}
    </div>
  )
}

describe('language suggestions: settings section', function () {
  beforeEach(function () {
    setMeta()
    customLocalStorage.clear()
    _resetCachedSettings()
    forgetLanguageSuggestionsPreferences()
    fetchMock.removeRoutes().clearHistory()
    fetchMock.put('/ai-assist/preferences', { preferences: null })
  })

  afterEach(function () {
    fetchMock.removeRoutes().clearHistory()
    customLocalStorage.clear()
    _resetCachedSettings()
    forgetLanguageSuggestionsPreferences()
  })

  it('adds nothing with AI off', function () {
    setMeta({ enabled: false })
    const { container } = render(<Section />)
    expect(container.textContent).to.equal('')
  })

  it('shows only the toggle, with no description, while it is off', async function () {
    await loadSettings()
    customLocalStorage.setItem('ai-assist:consent', true)
    const { container } = render(<Section />)
    expect(screen.getByRole('heading', { name: 'Language suggestions' })).to.exist
    expect(screen.getByLabelText('AI language suggestions')).to.exist
    expect(container.querySelector('.ide-setting-description')).to.equal(null)
    expect(document.getElementById('aiLanguageSuggestionsTypes')).to.equal(null)
    expect(document.getElementById('aiLanguageSuggestionsModel')).to.equal(null)
    expect(screen.queryByText('Blocked language suggestions')).to.equal(null)
  })

  it('shows the rows in order once it is turned on', async function () {
    await loadSettings()
    customLocalStorage.setItem('ai-assist:consent', true)
    const { container } = render(<Section />)
    fireEvent.click(screen.getByLabelText('AI language suggestions'))
    expect(
      Array.from(container.querySelectorAll('.ide-setting-title')).map(
        label => label.textContent
      )
    ).to.deep.equal([
      'AI language suggestions',
      'Suggestion options',
      'English preference for AI suggestions',
      'Model',
      'Blocked language suggestions',
    ])
    expect(container.querySelector('.ide-setting-description')).to.equal(null)

    fireEvent.click(screen.getByLabelText('AI language suggestions'))
    expect(document.getElementById('aiLanguageSuggestionsTypes')).to.equal(null)
  })

  it('needs a provider before it can be turned on', async function () {
    await loadSettings({ configured: false })
    render(<Section />)
    expect((screen.getByLabelText('AI language suggestions') as HTMLInputElement).disabled).to.equal(true)
    expect(screen.getByText(NO_PROVIDER_TEXT)).to.exist
  })

  it('asks for AI consent the first time it is turned on', async function () {
    await loadSettings()
    render(<Section />)
    fireEvent.click(screen.getByLabelText('AI language suggestions'))
    expect(screen.getByText('Supporting your writing and protecting your privacy')).to.exist
    expect(screen.getByText(/third-party AI provider/)).to.exist
    expect(readLanguageSuggestionsPreferences().enabled).to.equal(false)

    fireEvent.click(screen.getByRole('button', { name: 'Accept and continue' }))
    expect(customLocalStorage.getItem('ai-assist:consent')).to.equal(true)
    expect(readLanguageSuggestionsPreferences().enabled).to.equal(true)
    expect((screen.getByLabelText('AI language suggestions') as HTMLInputElement).checked).to.equal(true)
  })

  it('turns on at once when consent was already given', async function () {
    await loadSettings()
    customLocalStorage.setItem('ai-assist:consent', true)
    render(<Section />)
    fireEvent.click(screen.getByLabelText('AI language suggestions'))
    expect(readLanguageSuggestionsPreferences().enabled).to.equal(true)
  })

  it('offers Advanced and Fast by capability, defaults to Fast, and saves the choice', async function () {
    await loadSettings({ main: true })
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    render(<Section />)
    const select = trigger('aiLanguageSuggestionsModel')
    expect(select.value).to.equal('Fast')
    fireEvent.click(select)
    expect(screen.getAllByRole('option').map(option => option.textContent)).to.deep.equal([
      'AdvancedMore thorough checks for complex writing',
      'FastQuick checks for everyday writingcheck',
    ])
    fireEvent.click(screen.getByRole('option', { name: /Advanced/ }))
    expect(readLanguageSuggestionsPreferences().model).to.equal('main')
    expect(select.value).to.equal('Advanced')
  })

  it('explains why Advanced is unavailable', async function () {
    await loadSettings({ main: false })
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    render(<Section />)
    const select = trigger('aiLanguageSuggestionsModel')
    const reason = 'Advanced model is not available now.'
    fireEvent.focus(select)
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).to.equal(reason))
    fireEvent.click(select)
    const advanced = screen.getByRole('option', { name: /Advanced/ })
    expect(advanced.getAttribute('aria-disabled')).to.equal('true')
    expect(advanced.textContent).to.include(reason)
    fireEvent.mouseOver(advanced.closest('li')!)
    await waitFor(() => expect(screen.getAllByRole('tooltip').filter(tooltip => tooltip.textContent === reason)).to.have.length(2))
  })

  it('refreshes model availability as server settings arrive and change', async function () {
    await loadSettings({ configured: false })
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true, model: 'main' })
    render(<Section />)
    expect((screen.getByLabelText('AI language suggestions') as HTMLInputElement).disabled).to.equal(true)

    fetchMock.removeRoutes().get('/ai-assist/settings', {
      body: {
        provider: { type: 'anthropic', model: 'advanced' },
        fastProvider: { type: 'ollama', model: 'fast' },
      },
    })
    await act(async () => { await initServerSettings({ refresh: true }) })
    const select = trigger('aiLanguageSuggestionsModel')
    expect(select.value).to.equal('Advanced')
    fireEvent.click(select)
    expect(screen.getByRole('option', { name: /Fast/ }).getAttribute('aria-disabled')).to.equal(null)
    fireEvent.click(select)

    fetchMock.removeRoutes().get('/ai-assist/settings', {
      body: { provider: { type: 'anthropic', model: 'advanced' }, fastProvider: null },
    })
    await act(async () => { await initServerSettings({ refresh: true }) })
    fireEvent.click(select)
    expect(screen.getByRole('option', { name: /Fast/ }).getAttribute('aria-disabled')).to.equal('true')
  })

  it('offers All, Grammar and Style as suggestion options, and saves the choice', async function () {
    await loadSettings()
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    render(<Section />)
    const select = trigger('aiLanguageSuggestionsTypes')
    expect(select.value).to.equal('All')
    fireEvent.click(select)
    expect(screen.getAllByRole('option').map(option => option.textContent)).to.deep.equal([
      'AllGrammar corrections and style improvements.check',
      'GrammarSpelling, grammar and punctuation corrections only.',
      'StyleClearer, more concise wording only.',
    ])
    fireEvent.click(screen.getByRole('option', { name: /^Style/ }))
    expect(readLanguageSuggestionsPreferences().types).to.equal('style')
    expect(select.value).to.equal('Style')
  })

  it('saves the English preference', async function () {
    await loadSettings()
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    render(<Section />)
    const select = trigger('aiLanguageSuggestionsEnglish')
    expect(select.value).to.equal('English (American)')
    fireEvent.click(select)
    fireEvent.click(screen.getByRole('option', { name: /English \(British\)/ }))
    expect(readLanguageSuggestionsPreferences().englishVariant).to.equal('en-GB')
  })

  it('closes the settings and opens the blocked list from Edit', async function () {
    await loadSettings()
    const events: string[] = []
    const onToggle = (event: Event) =>
      events.push(`toggle-settings:${(event as CustomEvent).detail}`)
    const onOpen = () => events.push('open-blocked')
    window.addEventListener('ui.toggle-settings', onToggle)
    window.addEventListener('ai-assist:open-blocked-suggestions', onOpen)
    customLocalStorage.setItem('ai-assist:language-suggestions', { enabled: true })
    try {
      render(<Section />)
      fireEvent.click(screen.getByText('Edit'))
    } finally {
      window.removeEventListener('ui.toggle-settings', onToggle)
      window.removeEventListener('ai-assist:open-blocked-suggestions', onOpen)
    }
    expect(events).to.deep.equal(['toggle-settings:false', 'open-blocked'])
  })
})
