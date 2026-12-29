import { expect } from 'chai'
import sinon from 'sinon'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { AiAssistant } from '../../../../frontend/js/features/ai-assist/assistant'
import { startBackgroundRun } from '../../../../frontend/js/features/ai-assist/agent/background/background-run-client'
import { AgentComposer } from '../../../../frontend/js/features/ai-assist/components/agent/agent-composer'
import {
  _resetCachedSettings,
  initServerSettings,
  readReasoningEffort,
} from '../../../../frontend/js/features/ai-assist/provider-store'
import customLocalStorage from '@/infrastructure/local-storage'

const limited = { allowance: 100, bonus: 0, used: 10, monthlyRemaining: 90, topUpRemaining: 0, remaining: 90, request: null }
const unlimited = { ...limited, allowance: null, monthlyRemaining: null, remaining: null }
let balance: typeof limited | typeof unlimited = limited

describe('chat model picker', function () {
  let fetchStub: sinon.SinonStub
  let settingsPayload: {
    provider: any
    editorProvider?: any
    webSearch?: any
  }

  beforeEach(function () {
    balance = limited
    window.metaAttributesCache = new Map()
    _resetCachedSettings()
    customLocalStorage.removeItem('ai-assist:reasoning-effort')
    customLocalStorage.removeItem('ai-assist:thinking')
    settingsPayload = {
      provider: { type: 'anthropic', model: 'claude-sonnet-4-6', modelName: 'Sonnet 4.6' },
      editorProvider: { slot: 'fast', type: 'google', model: 'gemini-2.5-flash', modelName: 'Gemini Flash' },
      webSearch: null,
    }
    fetchStub = sinon.stub(globalThis, 'fetch').callsFake(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/ai-assist/settings')) {
        return {
          ok: true,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => settingsPayload,
        } as Response
      }
      if (url.includes('/ai-assist/preferences')) {
        return {
          ok: true,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => ({ preferences: null }),
        } as Response
      }
      return {
        ok: true,
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => balance,
      } as Response
    })
  })

  afterEach(function () {
    fetchStub.restore()
    _resetCachedSettings()
    customLocalStorage.removeItem('ai-assist:reasoning-effort')
    customLocalStorage.removeItem('ai-assist:thinking')
    window.metaAttributesCache = new Map()
  })

  async function setup(
    model: 'fast' | 'advanced' = 'advanced',
    onChatModelChange?: (m: 'fast' | 'advanced') => void,
    disabled = false,
  ) {
    await initServerSettings()
    return render(
      <AgentComposer
        running={false}
        paths={[]}
        onSend={() => {}}
        onStop={() => {}}
        chatModel={model}
        onChatModelChange={onChatModelChange}
        disabled={disabled}
      />,
    )
  }

  it('locks unconfigured Advanced and selects Fast', async function () {
    settingsPayload.provider = null
    await setup('advanced')
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    const advanced = screen.getByRole('menuitemradio', { name: 'Advanced' }) as HTMLButtonElement
    expect(advanced.getAttribute('aria-disabled')).to.equal('true')
    expect(advanced.title).to.equal('')
    expect(document.getElementById('ai-assist-model-disabled-reason')?.textContent).to.equal('Advanced model is not available now.')
    fireEvent.mouseOver(advanced)
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).to.equal('Advanced model is not available now.')
    expect(screen.getByRole('menuitemradio', { name: 'Fast' }).getAttribute('aria-checked')).to.equal('true')
  })

  it('does not open the model menu while the composer is disabled', async function () {
    settingsPayload.provider = null
    settingsPayload.editorProvider = null
    await setup('fast', undefined, true)
    const toggle = document.getElementById('ai-assist-model-toggle') as HTMLButtonElement
    expect(toggle.disabled).to.equal(true)
    fireEvent.click(toggle)
    expect(screen.queryByRole('menu', { name: 'Model' })).to.equal(null)
  })

  it('keeps credit details interactive and resets them when the menu closes', async function () {
    await setup('fast')
    const toggle = document.getElementById('ai-assist-model-toggle')!
    fireEvent.click(toggle)
    const meter = await screen.findByRole('button', { name: /AI credits left/i })
    fireEvent.click(meter)
    expect(screen.getByRole('dialog', { name: 'AI Credits' })).to.exist
    fireEvent.keyDown(meter, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'AI Credits' })).to.equal(null)
    expect(document.activeElement).to.equal(meter)
    fireEvent.click(meter)
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByRole('dialog', { name: 'AI Credits' })).to.equal(null)
  })

  it('ends the menu with the credits without a monthly limit too', async function () {
    balance = unlimited
    await setup()
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    const meter = await screen.findByRole('button', { name: 'AI Credits: Unlimited' })
    fireEvent.click(meter)
    expect(screen.getByRole('dialog', { name: 'AI Credits' })).to.exist
    expect(screen.queryByRole('button', { name: 'Request more credits' })).to.equal(null)
  })

  it('opens the credit request outside the menu, which closes', async function () {
    await setup()
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    fireEvent.click(await screen.findByRole('button', { name: /AI credits left/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Request more credits' }))
    expect(await screen.findByRole('dialog', { name: 'Request more credits' })).to.exist
    expect(screen.queryByRole('menuitemradio', { name: 'Advanced' })).to.equal(null)
  })

  it('closes the popover on model selection and updates active state', async function () {
    const onSelect = sinon.spy()
    await setup('advanced', onSelect)
    const toggle = document.getElementById('ai-assist-model-toggle')!
    fireEvent.click(toggle)
    const fastRow = screen.getByRole('menuitemradio', { name: 'Fast' })
    fireEvent.click(fastRow)
    expect(onSelect.calledOnceWith('fast')).to.equal(true)
    expect(screen.queryByRole('menu', { name: 'Model' })).to.equal(null)
  })

  it('keeps the described effort rows with None between Auto and Low instead of a switch', async function () {
    await setup('advanced')
    const toggle = document.getElementById('ai-assist-model-toggle')!
    fireEvent.click(toggle)

    const modelMenu = screen.getByRole('menu', { name: 'Model' })
    expect(modelMenu.querySelector('.ai-assist-model-menu-header')?.textContent).to.equal('Model')
    expect(screen.queryByRole('checkbox', { name: /Thinking/i })).to.equal(null)

    const effortRow = screen.getByRole('menuitem', { name: /Effort/i })
    fireEvent.click(effortRow)
    const effortMenu = screen.getByRole('menu', { name: 'Reasoning effort' })
    expect(effortMenu).to.exist
    expect(effortMenu.querySelector('.ai-assist-model-menu-header')?.textContent).to.equal('Effort')

    const rows = within(effortMenu).getAllByRole('menuitemradio')
    expect(rows.map(row => row.querySelector('.ai-assist-model-option-title')?.textContent))
      .to.deep.equal(['Auto', 'None', 'Low', 'Medium', 'High', 'Extra', 'Max'])
    expect(rows[1].textContent).to.include('No extra reasoning')
    expect(within(effortMenu).queryByRole('checkbox')).to.equal(null)
    fireEvent.keyDown(effortMenu, { key: '5' })
    expect(readReasoningEffort('anthropic')).to.equal('high')
    // Effort submenu closes, main model menu remains open, trigger shows active effort
    expect(screen.queryByRole('menu', { name: 'Reasoning effort' })).to.equal(null)
    expect(screen.getByRole('menu', { name: 'Model' })).to.exist
    expect(toggle.textContent).to.include('High')
  })

  it('sends only the selected effort, not a saved Thinking switch, and clears it on Auto', async function () {
    customLocalStorage.setItem('ai-assist:thinking', { anthropic: false })
    await setup('advanced')
    const toggle = document.getElementById('ai-assist-model-toggle')!
    fireEvent.click(toggle)
    for (const label of ['High', 'None', 'Auto']) {
      fireEvent.click(screen.getByRole('menuitem', { name: /Effort/i }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: new RegExp(`^${label}`) }))
      const assistant = AiAssistant.fromStoredSettings('advanced')!
      await startBackgroundRun({
        projectId: 'p', transcript: [], trackActive: false,
        providerSettings: assistant.settings,
      })
      const run = fetchStub.withArgs('/ai-assist/projects/p/runs').lastCall
      const { providerSettings } = JSON.parse(run.args[1].body)
      expect(providerSettings).not.to.have.property('thinking')
      if (label === 'Auto') {
        expect(providerSettings).not.to.have.property('reasoningEffort')
      } else {
        expect(providerSettings.reasoningEffort).to.equal(label.toLowerCase())
        expect(toggle.textContent).to.include(label)
      }
    }
  })

  it('hides Thinking for OpenAI and adapts effort options to the active slot provider type', async function () {
    settingsPayload = {
      provider: { type: 'openai', model: 'gpt-5', modelName: 'GPT-5' },
      editorProvider: { slot: 'fast', type: 'google', model: 'gemini-2.5-flash', modelName: 'Gemini Flash' },
      webSearch: null,
    }
    const { rerender } = await setup('advanced')
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    fireEvent.click(screen.getByRole('menuitem', { name: /Effort/i }))
    expect(screen.queryByRole('checkbox', { name: /Thinking/i })).to.equal(null)
    expect(screen.getByRole('menuitemradio', { name: /None/i })).to.exist
    expect(screen.getByRole('menuitemradio', { name: /Max/i })).to.exist

    // Switch to Fast (Google): reopen Effort submenu, None stays and Max is absent
    rerender(
      <AgentComposer
        running={false}
        paths={[]}
        onSend={() => {}}
        onStop={() => {}}
        chatModel="fast"
      />,
    )
    fireEvent.click(screen.getByRole('menuitem', { name: /Effort/i }))
    expect(screen.queryByRole('checkbox', { name: /Thinking/i })).to.equal(null)
    expect(screen.queryByRole('menuitemradio', { name: /Max/i })).to.equal(null)
    expect(screen.queryByRole('menuitemradio', { name: /Minimal/i })).to.equal(null)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /None/i }))
    expect(AiAssistant.fromStoredSettings('fast')!.settings)
      .to.include({ type: 'google', reasoningEffort: 'none' })
    expect(readReasoningEffort('openai')).to.equal(undefined)
  })

  it('closes Effort submenu first on Escape, then closes the model popover on second Escape', async function () {
    await setup('advanced')
    const toggle = document.getElementById('ai-assist-model-toggle')!
    fireEvent.click(toggle)
    const effortRow = screen.getByRole('menuitem', { name: /Effort/i })
    fireEvent.click(effortRow)
    expect(screen.getByRole('menu', { name: 'Reasoning effort' })).to.exist

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Reasoning effort' })).to.equal(null)
    expect(screen.getByRole('menu', { name: 'Model' })).to.exist
    expect(document.activeElement).to.equal(effortRow)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Model' })).to.equal(null)
    expect(document.activeElement).to.equal(toggle)
  })

  it('disables Fast when editorProvider is explicitly null', async function () {
    settingsPayload = {
      provider: { type: 'anthropic', model: 'claude-sonnet-4-6', modelName: 'Sonnet 4.6' },
      editorProvider: null,
      webSearch: null,
    }
    await setup('advanced')
    fireEvent.click(document.getElementById('ai-assist-model-toggle')!)
    const fastRow = screen.getByRole('menuitemradio', { name: 'Fast' })
    expect(fastRow.classList.contains('disabled')).to.equal(true)
    expect((fastRow as HTMLButtonElement).disabled).to.equal(true)
  })
})
