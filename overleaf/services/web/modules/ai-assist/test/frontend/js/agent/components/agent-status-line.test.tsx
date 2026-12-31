import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { loadFrontendLocale } from '../../../../../../../test/frontend/helpers/load-frontend-locale'
import i18next from 'i18next'
import { expect } from 'chai'
import sinon from 'sinon'
import { act, fireEvent, render, screen } from '@testing-library/react'
import {
  STATUS_WORDS,
  liveStatusLabel,
  formatElapsed,
  formatDuration,
  toPastTense,
  formatCompletedStatus,
  nextStatusWord,
  deriveStatusMode,
  formatTokenCount,
  thinkingPhrase,
} from '../../../../../frontend/js/features/ai-assist/components/agent/status-words'
import { AgentStatusLine } from '../../../../../frontend/js/features/ai-assist/components/agent/agent-status-line'
import { SubresultGroup } from '../../../../../frontend/js/features/ai-assist/components/agent/subresult-group'
import {
  PopupStatusLine,
  formatCompletedStatus as formatPopupCompletedStatus,
} from '../../../../../frontend/js/features/ai-assist/components/generator/streaming-text'

describe('popup status labels', function () {
  it('ships every completion verb in every frontend bundle', async function () {
    const directory = path.resolve(__dirname, '../../../../../../../locales')
    for (const file of readdirSync(directory).filter(f => f.endsWith('.json'))) {
      const catalog = await loadFrontendLocale(path.basename(file, '.json'))
      for (const verb of ['written', 'generated', 'found', 'translated', 'rephrased', 'answered']) {
        expect(catalog[`ai_assist_popup_past_${verb}`], `${file}: ${verb}`).to.be.a('string').and.not.empty
      }
    }
  })

  it('provides a readable running default', function () {
    const { container } = render(<PopupStatusLine />)
    expect(container.querySelector('.ai-assist-status-verb')?.textContent).to.equal('Writing…')
  })

  it('does not invent an elapsed time when none is available', function () {
    const { container } = render(<PopupStatusLine completed />)
    expect(container.querySelector('.ai-assist-status-text')?.textContent).to.equal('Written')
  })

  it('localizes completion verbs and never inflects an unknown translated label', async function () {
    const previous = i18next.language
    const catalog = await loadFrontendLocale('vi')
    const loaded = i18next.hasResourceBundle('vi', 'translation')
    if (!loaded) i18next.addResourceBundle('vi', 'translation', catalog)
    try {
      await i18next.changeLanguage('vi')
      expect(formatPopupCompletedStatus('Written', 23000)).to.equal('Đã viết trong 23 giây')
      expect(formatPopupCompletedStatus('Typeset', 23000)).to.equal(`${catalog.ai_assist_status_past_typesetting} trong 23 giây`)
      expect(formatPopupCompletedStatus('Rédaction', 23000)).to.equal(`${catalog.ai_assist_status_past_working} trong 23 giây`)
    } finally {
      await i18next.changeLanguage(previous)
      if (!loaded) i18next.removeResourceBundle('vi', 'translation')
    }
  })
})

describe('formatElapsed', function () {
  it('says nothing for a run that has barely started', function () {
    expect(formatElapsed(0)).to.equal('')
    expect(formatElapsed(400)).to.equal('')
  })

  it('counts in whole seconds under a minute', function () {
    expect(formatElapsed(1000)).to.equal('1s')
    expect(formatElapsed(12400)).to.equal('12s')
    expect(formatElapsed(59000)).to.equal('59s')
  })

  it('switches to minutes and seconds past a minute', function () {
    expect(formatElapsed(67000)).to.equal('1m 7s')
    expect(formatElapsed(600000)).to.equal('10m 0s')
  })
})

describe('the status vocabulary', function () {
  it('never reuses a word a tool action already owns', function () {
    // "Reading main.tex…" is a fact about a live tool call. If the idle
    // spinner could also say "Reading…", the two lines would contradict each
    // other — one reporting a real action, one just passing the time.
    const toolVerbs = [
      'Reading',
      'Editing',
      'Searching',
      'Compiling',
      'Creating',
      'Listing',
      'Mapping',
    ]
    for (const word of STATUS_WORDS) {
      expect(toolVerbs).to.not.include(word)
    }
  })

  it('names no outside action or tool, which would read as done', function () {
    for (const word of STATUS_WORDS) {
      expect(word).to.not.match(
        /arxiv|dropbox|git-|cit(ing|ation)|bibtex|biblatex|natbib|review|proofread|galley|rebut|check|latexmk|^(pdflatex|xelatex|luatex)ing|^texing|synctex|chktex|ctan|collaborat|track-|word-count|camera|beamer|tikz|pgfplot|tcolorbox|fontspec|metafont|booktab/i
      )
    }
  })

  it('retains the full TeX, publishing, academic, and editorial vocabulary', function () {
    expect(new Set(STATUS_WORDS).size).to.equal(131)
    expect(STATUS_WORDS).to.include.members([
      'Kerning', 'Fleuron-sprinkling', 'Frolicking',
      'Overleafing', 'Refining',
    ])
  })

  it('renders both forms of every verb from each shipped locale without fallback', async function () {
    const directory = path.resolve(__dirname, '../../../../../../../locales')
    const english = JSON.parse(readFileSync(path.join(directory, 'en.json'), 'utf8'))
    const activityKeys = Object.keys(english).filter(key =>
      /^ai_assist_(status_|recap_|inflight_|activity_|popup_past_|edited_code|thought_|thinking|completed_status|view_edited_code|connector_generic_name)/.test(key)
    )
    for (const file of readdirSync(directory).filter(f => f.endsWith('.json'))) {
      const language = path.basename(file, '.json')
      const source = JSON.parse(readFileSync(path.join(directory, file), 'utf8'))
      const catalog = await loadFrontendLocale(language)
      for (const key of activityKeys) {
        expect(source[key], `${language}: ${key}`).to.be.a('string').and.not.empty
        expect(catalog[key], `${language}: ${key} missing or changed in frontend bundle`).to.equal(source[key])
      }
      const previous = i18next.language
      const loaded = i18next.hasResourceBundle(language, 'translation')
      if (!loaded) i18next.addResourceBundle(language, 'translation', catalog)
      try {
        await i18next.changeLanguage(language)
        expect(new Set(STATUS_WORDS.map(liveStatusLabel)).size, language).to.equal(131)
        for (const key of ['waiting_approval', 'running_tools', 'token_tally']) {
          expect(catalog[`ai_assist_status_${key}`], language).to.be.a('string').and.not.empty
        }
        expect(catalog.ai_assist_status_token_tally, language).to.include('__amount__')
        if (language === 'vi') {
          const ix = STATUS_WORDS.indexOf('Kerning')
          const pick = sinon.stub(Math, 'random').returns((ix + 0.5) / STATUS_WORDS.length)
          try {
            const { container, unmount } = render(<AgentStatusLine startedAt={Date.now()} />)
            try {
              expect(container.querySelector('.ai-assist-status-verb')?.textContent)
                .to.equal('Đang căn chỉnh khoảng cách chữ…')
            } finally {
              unmount()
            }
          } finally {
            pick.restore()
          }
          expect(formatCompletedStatus('Composing', 23000)).to.equal('Đã soạn thảo trong 23 giây')
          expect(formatCompletedStatus(catalog.ai_assist_status_word_composing, 23000))
            .to.equal(formatCompletedStatus('Composing', 23000))
        }
        for (const word of STATUS_WORDS) {
          const id = word === 'Overleafing' ? 'overleafing' : word.toLowerCase().replace(/-/g, '_')
          for (const [form, label] of [['word', liveStatusLabel(word)], ['past', toPastTense(word)]]) {
            const key = `ai_assist_status_${form}_${id}`
            expect(catalog[key], `${language}: ${key}`).to.be.a('string').and.not.empty
            expect(label, `${language}: ${key}`).to.equal(catalog[key])
          }
        }
      } finally {
        await i18next.changeLanguage(previous)
        if (!loaded) i18next.removeResourceBundle(language, 'translation')
      }
    }
  })

  it('includes some Overleaf and LaTeX flavour', function () {
    expect(STATUS_WORDS).to.include('Overleafing')
    expect(STATUS_WORDS).to.include('Typesetting')
    expect(STATUS_WORDS).to.include('Kerning')
  })

  it('never hands back the word it just showed', function () {
    for (const current of STATUS_WORDS) {
      expect(nextStatusWord(current)).to.not.equal(current)
    }
  })

  it('picks a real word when there is no previous one', function () {
    expect(STATUS_WORDS).to.include(nextStatusWord(null))
  })
})

describe('deriveStatusMode', function () {
  it('reads the live stream the way Claude Code does', function () {
    expect(deriveStatusMode([])).to.equal('requesting')
    expect(
      deriveStatusMode([{ type: 'thinking', thinking: 'hm', startedAt: 1 }])
    ).to.equal('thinking')
    expect(deriveStatusMode([{ type: 'text', text: 'Hi' }])).to.equal(
      'responding'
    )
    expect(
      deriveStatusMode([
        { type: 'tool_call', call: { id: 'a', name: 'read_file', args: {} } },
      ])
    ).to.equal('tool')
    // A finished tool call leaves the run waiting on the provider again.
    expect(
      deriveStatusMode([
        {
          type: 'tool_call',
          call: { id: 'a', name: 'read_file', args: {}, result: 'ok' },
        },
      ])
    ).to.equal('requesting')
  })
})

describe('formatTokenCount', function () {
  it('abbreviates thousands', function () {
    expect(formatTokenCount(840)).to.equal('840')
    expect(formatTokenCount(1234)).to.equal('1.2k')
    expect(formatTokenCount(12400)).to.equal('12.4k')
  })
})

describe('thinkingPhrase', function () {
  it("climbs Claude Code's ladder with the length of the thought", function () {
    expect(thinkingPhrase(0)).to.equal('Thinking')
    expect(thinkingPhrase(10000)).to.equal('Still thinking')
    expect(thinkingPhrase(20000)).to.equal('Thinking more')
    expect(thinkingPhrase(30000)).to.equal('Thinking some more')
    expect(thinkingPhrase(45000)).to.equal('Deep in thought')
    expect(thinkingPhrase(600000)).to.equal('Deep in thought')
  })
})

describe('AgentStatusLine', function () {
  let clock: sinon.SinonFakeTimers

  afterEach(function () {
    clock?.restore()
    sinon.restore()
  })

  it('shows a whimsical status word while the run is live', function () {
    render(<AgentStatusLine startedAt={Date.now()} />)

    const line = screen.getByRole('status')
    expect(
      STATUS_WORDS.some(word => line.textContent?.includes(word))
    ).to.equal(true)
  })

  it('shows only the word while the reply streams, never the counters beside it', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started + 67000,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        blocks={[{ type: 'text', text: 'a'.repeat(4000) }]}
      />
    )

    expect(container.querySelector('.ai-assist-status-meta')).to.equal(null)
    expect(screen.getByRole('status').textContent).to.match(/^\S+…$/)
  })

  it('switches to time, tokens and "Running tools…" while a tool runs', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started + 161000,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    render(
      <AgentStatusLine
        startedAt={started}
        blocks={[
          {
            type: 'tool_call',
            call: { id: 'c', name: 'read_file', args: { path: 'main.tex' } },
          },
        ]}
      />
    )

    const text = screen.getByRole('status').textContent ?? ''
    expect(text).to.match(/^2m 41s · ↓ \d+ tokens · Running tools…$/)
    expect(STATUS_WORDS.some(word => text.includes(word))).to.equal(false)
  })

  it('turns red once the stream goes quiet', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        blocks={[{ type: 'text', text: 'a'.repeat(4000) }]}
      />
    )
    const line = container.querySelector('.ai-assist-status-line')!
    expect(line.classList.contains('is-responding')).to.equal(true)
    expect(line.classList.contains('is-stalled')).to.equal(false)

    act(() => {
      clock.tick(3000)
    })
    expect(line.classList.contains('is-stalled')).to.equal(true)
  })

  it('never calls a running tool a stall', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        blocks={[
          { type: 'tool_call', call: { id: 'c', name: 'compile', args: {} } },
        ]}
      />
    )
    act(() => {
      clock.tick(10000)
    })
    const line = container.querySelector('.ai-assist-status-line')!
    expect(line.classList.contains('is-tool')).to.equal(true)
    expect(line.classList.contains('is-stalled')).to.equal(false)
  })

  it('renders a spinner alongside the text', function () {
    const { container } = render(<AgentStatusLine startedAt={Date.now()} />)

    expect(container.querySelector('.ai-assist-status-spinner')).to.exist
  })

  it('stands on its own line, outside any activity group', function () {
    const { container } = render(<AgentStatusLine startedAt={Date.now()} />)

    const line = container.querySelector('.ai-assist-status-line')
    expect(line).to.exist
    expect(line!.closest('.ai-assist-subresult-group')).to.equal(null)
  })

  it('rolls only the digit that changes when the timer ticks', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started + 12000,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        blocks={[
          { type: 'tool_call', call: { id: 'c', name: 'compile', args: {} } },
        ]}
      />
    )
    expect(container.querySelector('.ai-assist-roll-in')).to.equal(null)

    act(() => {
      clock.tick(1000)
    })
    const rolling = container.querySelectorAll('.ai-assist-roll-in')
    expect(rolling).to.have.length(1)
    expect(rolling[0].textContent).to.equal('3')
    expect(
      container.querySelector('.ai-assist-roll-out')?.textContent
    ).to.equal('2')
  })

  it('climbs the thinking ladder in place of the word while thinking streams', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started + 49000,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })

    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        blocks={[
          {
            type: 'thinking',
            thinking: 'planning...',
            startedAt: started + 15000,
          },
        ]}
      />
    )
    expect(
      container.querySelector('.ai-assist-status-verb')?.textContent
    ).to.equal('Thinking some more…')
    expect(screen.getByRole('status').textContent).to.match(
      /^49s · ↓ \d+ tokens · Thinking some more…$/
    )
  })

  it('says "Running tools…" while a tool call is in flight, never flickering transient verbs', function () {
    render(
      <AgentStatusLine
        startedAt={Date.now()}
        blocks={[
          {
            type: 'tool_call',
            call: { id: 'c1', name: 'read_file', args: { path: 'main.tex' } },
          },
        ]}
      />
    )
    const text = screen.getByRole('status').textContent || ''
    expect(text).to.not.contain('Reading main.tex…')
    expect(text).to.contain('Running tools…')
  })

  it('says "Running tools…" for search_project too, never flickering search queries', function () {
    render(
      <AgentStatusLine
        startedAt={Date.now()}
        blocks={[
          {
            type: 'tool_call',
            call: {
              id: 'c2',
              name: 'search_project',
              args: { query: '\\label' },
            },
          },
        ]}
      />
    )
    const text = screen.getByRole('status').textContent || ''
    expect(text).to.not.contain('Searching for')
    expect(text).to.contain('Running tools…')
  })

  it('shows paused status line when isPaused is true', function () {
    const { container } = render(
      <AgentStatusLine
        startedAt={Date.now()}
        isPaused={true}
      />
    )
    expect(container.querySelector('.ai-assist-status-line.is-paused')).to.not.be.null
    const text = screen.getByRole('status').textContent || ''
    expect(text).to.contain('Waiting for approval')
  })

  it('shows fancy rotating text when generating text', function () {
    render(
      <AgentStatusLine
        startedAt={Date.now()}
        blocks={[
          {
            type: 'text',
            text: 'Here is the answer...',
          },
        ]}
      />
    )
    const line = screen.getByRole('status')
    expect(
      STATUS_WORDS.some(word => line.textContent?.includes(word))
    ).to.equal(true)
  })

  it('renders completed status line with static icon and total time when isRunning is false', function () {
    const { container } = render(
      <AgentStatusLine
        startedAt={Date.now() - 14000}
        isRunning={false}
        durationMs={14000}
        completedWord="Brewing"
      />
    )

    const line = container.querySelector('.ai-assist-status-line')
    expect(line).to.exist
    expect(line?.classList.contains('is-completed')).to.be.true

    // Must render the static Overleaf icon, NOT the blooming spinner
    expect(container.querySelector('.ai-assist-status-icon-static')).to.exist
    expect(container.querySelector('.ai-assist-status-mark-static')).to.exist
    expect(container.querySelector('.ai-assist-status-spinner')).to.not.exist

    expect(line?.textContent).to.equal('Brewed for 14s')
  })

  it('formats custom completed words and durations accurately', function () {
    const { rerender } = render(
      <AgentStatusLine
        startedAt={Date.now() - 67000}
        isRunning={false}
        durationMs={67000}
        completedWord="Typesetting"
      />
    )
    expect(screen.getByRole('status').textContent).to.equal('Typeset for 1m 7s')

    rerender(
      <AgentStatusLine
        startedAt={Date.now() - 400}
        isRunning={false}
        durationMs={400}
        completedWord="Working"
      />
    )
    expect(screen.getByRole('status').textContent).to.equal('Worked for 1s')
  })

  it('notifies onWordChange when status word is chosen or rotates', function () {
    const wordSpy = sinon.spy()
    render(
      <AgentStatusLine
        startedAt={Date.now()}
        isRunning={true}
        onWordChange={wordSpy}
      />
    )
    expect(wordSpy.calledOnce).to.be.true
    expect(STATUS_WORDS).to.include(wordSpy.firstCall.args[0])
  })

  it('keeps the same status word across token updates rather than blinking on every token', function () {
    const started = Date.now()
    const { container, rerender } = render(
      <AgentStatusLine
        startedAt={started}
        isRunning={true}
        blocks={[{ type: 'text', text: 'Hello' }]}
        onWordChange={() => {}}
      />
    )
    const verb = () =>
      container.querySelector('.ai-assist-status-verb')?.textContent
    const initialText = verb()

    // Simulate 5 successive token arrivals with new callback references
    for (let i = 1; i <= 5; i++) {
      rerender(
        <AgentStatusLine
          startedAt={started}
          isRunning={true}
          blocks={[{ type: 'text', text: `Hello world ${i}` }]}
          onWordChange={() => {}}
        />
      )
      // The status word should be identical, never changing per token
      expect(verb()).to.equal(initialText)
    }
  })
})

describe('formatDuration and toPastTense', function () {
  it('formats duration for completed runs', function () {
    expect(formatDuration(0)).to.equal('1s')
    expect(formatDuration(400)).to.equal('1s')
    expect(formatDuration(1000)).to.equal('1s')
    expect(formatDuration(12000)).to.equal('12s')
    expect(formatDuration(59000)).to.equal('59s')
    expect(formatDuration(60000)).to.equal('1m')
    expect(formatDuration(67000)).to.equal('1m 7s')
    expect(formatDuration(120000)).to.equal('2m')
    expect(formatDuration(125000)).to.equal('2m 5s')
  })

  it('converts fancy status words to past tense', function () {
    expect(toPastTense('Brewing')).to.equal('Brewed')
    expect(toPastTense('Brewing…')).to.equal('Brewed')
    expect(toPastTense('Typesetting')).to.equal('Typeset')
    expect(toPastTense('Typesetting…')).to.equal('Typeset')
    expect(toPastTense('Kerning')).to.equal('Kerned')
    expect(toPastTense('Knuthing')).to.equal('Knuthed')
    expect(toPastTense('Working')).to.equal('Worked')
    expect(toPastTense('Thinking')).to.equal('Thought')
    expect(toPastTense('Brewed')).to.equal('Brewed')
    expect(toPastTense('Worked')).to.equal('Worked')
  })

  it('formats full completed status string like Claude Code', function () {
    expect(formatCompletedStatus('Brewing', 12000)).to.equal('Brewed for 12s')
    expect(formatCompletedStatus('Typesetting…', 67000)).to.equal(
      'Typeset for 1m 7s'
    )
    expect(formatCompletedStatus('Working', 500)).to.equal('Worked for 1s')
  })
})

describe("the activity line stays out of the status line's job", function () {
  it('renders no activity group at all for a live run with no blocks', function () {
    const { container } = render(
      <SubresultGroup items={[]} isLive onDecision={() => {}} />
    )

    expect(container.querySelector('.ai-assist-subresult-group')).to.equal(null)
  })

  it('shows only the tally, never a stand-in status word', function () {
    render(
      <SubresultGroup
        items={[
          {
            type: 'tool_call',
            call: { id: '1', name: 'read_file', args: {}, result: {} },
          },
        ]}
        isLive
        onDecision={() => {}}
      />
    )

    const header = screen.getByRole('button')
    expect(header.textContent).to.contain('Read 1 file')
    expect(header.textContent).to.not.contain('Thinking')
    expect(header.textContent).to.not.contain('Working')
  })
})

describe('AgentStatusLine: provider retries', function () {
  let clock: sinon.SinonFakeTimers | null = null

  afterEach(function () {
    clock?.restore()
    clock = null
  })

  const retry = (overrides: Record<string, unknown> = {}) => ({
    attempt: 2,
    maxRetries: 10,
    deadline: Date.now() + 7000,
    message: 'API overloaded (529)',
    status: 529,
    ...overrides,
  })

  it('counts the retry down in place of the word and offers Cancel', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })
    const onCancel = sinon.spy()
    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        retry={retry({ deadline: started + 7000 })}
        onCancel={onCancel}
      />
    )
    const line = container.querySelector('.ai-assist-status-line')!
    expect(line.textContent).to.include('Retrying in 7s…')
    const cancelButton = line.querySelector('button.ai-assist-retry-cancel') as HTMLButtonElement
    expect(cancelButton).to.not.be.null
    expect(cancelButton.textContent).to.equal('Cancel')
    fireEvent.click(cancelButton)
    expect(onCancel.calledOnce).to.equal(true)

    act(() => {
      clock!.tick(1000)
    })
    expect(line.textContent).to.include('Retrying in 6s…')

    act(() => {
      clock!.tick(6000)
    })
    expect(line.textContent).to.include('Retrying now…')
  })

  it('does not show raw upstream errors or HTTP statuses during retries', function () {
    const started = Date.now()
    const { container } = render(
      <AgentStatusLine
        startedAt={started}
        retry={retry({ attempt: 3, status: 503, message: 'Server error (503)' })}
      />
    )
    expect(container.querySelector('.ai-assist-retry-error')).to.equal(null)
    expect(container.textContent).to.not.include('503')
  })

  it('does not show raw rate limit details when the provider rate limits', function () {
    const { container } = render(
      <AgentStatusLine
        startedAt={Date.now()}
        retry={retry({ attempt: 1, status: 429, message: 'Rate limited (429)' })}
      />
    )
    expect(container.querySelector('.ai-assist-retry-error')).to.equal(null)
    expect(container.textContent).to.not.include('429')
  })

  it('is amber, and never reads as a stall while the retry waits', function () {
    const started = Date.now()
    clock = sinon.useFakeTimers({
      now: started,
      toFake: ['setInterval', 'clearInterval', 'Date'],
    })
    const { container } = render(
      <AgentStatusLine startedAt={started} blocks={[]} retry={retry({ deadline: started + 60000 })} />
    )
    act(() => {
      clock!.tick(10000)
    })
    const line = container.querySelector('.ai-assist-status-line')!
    expect(line.classList.contains('is-retrying')).to.equal(true)
    expect(line.classList.contains('is-stalled')).to.equal(false)
  })

  it('takes precedence over the compaction label while the retry is active', function () {
    const { container } = render(
      <AgentStatusLine startedAt={Date.now()} fixedLabel="Compacting conversation…" retry={retry()} />
    )
    const text = container.querySelector('.ai-assist-status-verb')?.textContent
    expect(text).to.include('Retrying in')
    expect(text).to.not.include('Compacting')
  })

  it('shows the retry notice and Cancel in an editor loading line too', function () {
    const onCancel = sinon.spy()
    const { container } = render(
      <PopupStatusLine
        text="Writing…"
        retry={retry({ deadline: Date.now() + 3000, attempt: 2 })}
        onCancel={onCancel}
      />
    )
    expect(container.querySelector('.ai-assist-status-verb')?.textContent).to.equal(
      'The AI provider is having a problem right now. Please try again later. Retrying in 3s…'
    )
    expect(container.querySelector('.ai-assist-status-line')!.classList.contains('is-retrying')).to.equal(true)
    const cancelBtn = container.querySelector('button.ai-assist-retry-cancel') as HTMLButtonElement
    expect(cancelBtn).to.not.be.null
    fireEvent.click(cancelBtn)
    expect(onCancel.calledOnce).to.equal(true)
  })
})

describe('AgentStatusLine retry', function () {
  it('says what is wrong while it retries', function () {
    render(
      <AgentStatusLine
        startedAt={Date.now()}
        retry={{
          attempt: 1,
          maxRetries: 5,
          deadline: Date.now() + 8000,
          message: 'raw provider text',
          status: 500,
        }}
      />
    )
    const line = screen.getByRole('status').textContent
    expect(line).to.contain('having a problem')
    expect(line).to.contain('Retrying in')
    expect(line).to.not.contain('raw provider text')
  })
})
