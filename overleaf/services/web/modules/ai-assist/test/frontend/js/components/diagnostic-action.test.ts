import { expect } from 'chai'
import sinon from 'sinon'
import { AiAssistant } from '../../../../frontend/js/features/ai-assist/assistant'
import customLocalStorage from '@/infrastructure/local-storage'
import suggestFixDiagnosticAction from '../../../../frontend/js/features/ai-assist/diagnostic-action'
import { setCompileLogEntries } from '../../../../frontend/js/features/ai-assist/log-entry-levels'

function setEntries(levels: Record<string, string>) {
  setCompileLogEntries(
    Object.entries(levels).map(([key, level]) => ({
      key,
      level,
      raw: '',
    })) as any
  )
}

function setMeta({ enabled = true } = {}) {
  window.metaAttributesCache?.clear()
  document.head.innerHTML = enabled
    ? '<meta name="ol-aiAssistEnabled" data-type="boolean" content=""><meta name="ol-showAiFeatures" data-type="boolean" content="">'
    : ''
}

const DIAGNOSTIC = {
  message: 'Undefined control sequence.',
  severity: 'error' as const,
  compile: true as const,
  id: 'entry-1',
}

describe('suggestFixDiagnosticAction', function () {
  beforeEach(function () {
    sinon.stub(AiAssistant, 'fromStoredSettings').returns({} as AiAssistant)
    customLocalStorage.clear()
    customLocalStorage.setItem('ai-assist:provider', {
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
    })
  })

  afterEach(function () {
    sinon.restore()
    customLocalStorage.clear()
    document.body.innerHTML = ''
    setMeta({ enabled: false })
    setCompileLogEntries(undefined)
  })

  it('renders nothing when AI assist is disabled', function () {
    setMeta({ enabled: false })
    expect(suggestFixDiagnosticAction(DIAGNOSTIC)).to.equal(null)
  })

  it('renders nothing for non-compile diagnostics', function () {
    setMeta()
    setEntries({ 'entry-1': 'error' })
    expect(
      suggestFixDiagnosticAction({ ...DIAGNOSTIC, compile: undefined })
    ).to.equal(null)
  })

  it('follows the log entry level, not the flattened diagnostic severity', function () {
    setMeta()
    // Core reports info/typesetting entries to the editor as 'warning'; the
    // logs pane offers no fix for them, so neither may the editor.
    for (const level of ['info', 'typesetting']) {
      setEntries({ 'entry-1': level })
      expect(
        suggestFixDiagnosticAction({ ...DIAGNOSTIC, severity: 'warning' })
      ).to.equal(null)
    }
    for (const level of ['error', 'warning']) {
      setEntries({ 'entry-1': level })
      expect(suggestFixDiagnosticAction(DIAGNOSTIC)).to.not.equal(null)
    }
  })

  it('renders nothing when the entry is not in the compile log', function () {
    setMeta()
    setEntries({ other: 'error' })
    expect(suggestFixDiagnosticAction(DIAGNOSTIC)).to.equal(null)
  })

  it('opens the log entry and clicks its suggest-fix button', async function () {
    setMeta()
    setEntries({ 'entry-1': 'error' })
    const events: any[] = []
    const onView = (e: Event) => events.push((e as CustomEvent).detail)
    window.addEventListener('editor:view-compile-log-entry', onView)

    const button = suggestFixDiagnosticAction(DIAGNOSTIC)!
    expect(button.textContent).to.equal('Suggest fix')

    let clicked = false
    button.click()
    // The log pane mounts after the event, so the entry appears later.
    const entry = document.createElement('div')
    entry.innerHTML = `<div class="log-entry" data-log-entry-id="entry-1"><button data-action="suggest-fix"></button></div>`
    entry
      .querySelector('button')!
      .addEventListener('click', () => (clicked = true))
    document.body.appendChild(entry)

    await new Promise(resolve => setTimeout(resolve, 150))
    window.removeEventListener('editor:view-compile-log-entry', onView)

    expect(events).to.deep.equal([{ id: 'entry-1' }])
    expect(clicked).to.equal(true)
  })

  it('greys out and disables the button when upstream AI provider is not set', async function () {
    customLocalStorage.clear()
    ;(AiAssistant.fromStoredSettings as sinon.SinonStub).returns(null)
    setMeta()
    setEntries({ 'entry-1': 'error' })

    const wrapper = suggestFixDiagnosticAction(DIAGNOSTIC)!
    const button = wrapper.querySelector('button')!
    expect(button.disabled).to.equal(true)
    expect(button.classList.contains('disabled')).to.equal(true)
    expect(button.hasAttribute('title')).to.equal(false)
    expect(wrapper.tabIndex).to.equal(0)
    document.body.append(wrapper)
    const originalShadowRoot = globalThis.ShadowRoot
    globalThis.ShadowRoot = window.ShadowRoot
    wrapper.focus()
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(document.querySelector('[role="tooltip"]')?.textContent).to.include('AI is currently unavailable')
    wrapper.remove()
    globalThis.ShadowRoot = originalShadowRoot
    expect(document.querySelector('[role="tooltip"]')).to.equal(null)

    let clicked = false
    button.addEventListener('click', () => (clicked = true))
    button.click()
    expect(clicked).to.equal(false)
  })
})
