import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import i18next from 'i18next'
import { expect } from 'chai'
import { render, screen } from '@testing-library/react'
import { loadFrontendLocale } from '../../../../../../../test/frontend/helpers/load-frontend-locale'
import {
  SubresultGroup,
  formatSubresultsSummary,
} from '../../../../../frontend/js/features/ai-assist/components/agent/subresult-group'

function live(items: any[]) {
  return formatSubresultsSummary(items, true).title
}

const thinking = (text = 'weighing the preamble') => ({
  type: 'thinking' as const,
  thinking: text,
})

const running = (name: string, args: any = {}) => ({
  type: 'tool_call' as const,
  call: { id: `${name}-live`, name, args },
})

const finished = (name: string, args: any = {}) => ({
  type: 'tool_call' as const,
  call: { id: `${name}-done`, name, args, result: {} },
})

describe('localized activity headers', function () {
  it('renders the mixed-tool count in every shipped language', async function () {
    const directory = path.resolve(__dirname, '../../../../../../../locales')
    const previous = i18next.language
    for (const file of readdirSync(directory).filter(f => f.endsWith('.json'))) {
      const language = path.basename(file, '.json')
      const resourcePath = path.join(directory, file)
      const catalog = JSON.parse(readFileSync(resourcePath, 'utf8'))
      const bundle = await loadFrontendLocale(language)
      const previousBundle = i18next.hasResourceBundle(language, 'translation')
        ? { ...i18next.getResourceBundle(language, 'translation') }
        : null
      i18next.removeResourceBundle(language, 'translation')
      i18next.addResourceBundle(language, 'translation', bundle)
      try {
        await i18next.changeLanguage(language)
        for (const n of [3, 5, 21]) {
          const items = [
            finished('read_file'),
            finished('list_files'),
            ...Array.from({ length: n - 2 }, () => finished('web_search')),
          ]
          const { container, unmount } = render(
            <SubresultGroup items={items} onDecision={() => {}} />
          )
          try {
            const button = container.querySelector('button.ai-assist-subresult-group-header')
            expect(button, language).not.to.equal(null)
            const title = button!.querySelector('.ai-assist-subresult-group-title')!.textContent
            expect(title, `${language}, ${n}`).to.equal(
              catalog.ai_assist_recap_fallback_many.replace('__n__', String(n))
            )
            expect(title, language).not.to.match(/ai_assist_|__\w+__|{{.*}}/)
          } finally {
            unmount()
          }
        }
      } finally {
        await i18next.changeLanguage(previous)
        i18next.removeResourceBundle(language, 'translation')
        if (previousBundle) i18next.addResourceBundle(language, 'translation', previousBundle)
      }
    }
  })

  it('uses readable interpolated recaps while locale keys are missing and restores them when loaded', async function () {
    const language = 'x-activity-test'
    const previous = i18next.language
    const fallbackLng = i18next.options.fallbackLng
    const items = [finished('read_file'), finished('list_files'), finished('web_search')]
    i18next.options.fallbackLng = false
    i18next.addResourceBundle(language, 'translation', {
      ai_assist_recap_list_files: 'listed files',
      ai_assist_recap_search_web: 'searched web__suffix__',
    })
    try {
      await i18next.changeLanguage(language)
      const { container, rerender, unmount } = render(
        <SubresultGroup items={items} onDecision={() => {}} />
      )
      try {
        const title = () => container.querySelector('button.ai-assist-subresult-group-header .ai-assist-subresult-group-title')?.textContent
        expect(title()).to.equal('Used 3 tools')
        rerender(<SubresultGroup items={[finished('read_file')]} onDecision={() => {}} />)
        expect(title()).to.equal('Read 1 file')
        i18next.addResourceBundle(language, 'translation', {
          ai_assist_recap_read_one: 'loaded __n__ file',
          ai_assist_recap_fallback_many: 'Loaded __n__ actions',
        }, true, true)
        rerender(<SubresultGroup items={[finished('read_file')]} onDecision={() => {}} />)
        expect(title()).to.equal('Loaded 1 file')
        rerender(<SubresultGroup items={items} onDecision={() => {}} />)
        expect(title()).to.equal('Loaded 3 actions')
      } finally {
        unmount()
      }
    } finally {
      await i18next.changeLanguage(previous)
      i18next.options.fallbackLng = fallbackLng
      i18next.removeResourceBundle(language, 'translation')
    }
  })

  it('renders the file tally, live target and thinking duration in every shipped language', async function () {
    const directory = path.resolve(__dirname, '../../../../../../../locales')
    const previous = i18next.language
    for (const file of readdirSync(directory).filter(f => f.endsWith('.json'))) {
      const language = path.basename(file, '.json')
      const loaded = i18next.hasResourceBundle(language, 'translation')
      if (!loaded) {
        const catalog = JSON.parse(readFileSync(path.join(directory, file), 'utf8'))
        i18next.addResourceBundle(language, 'translation', catalog)
      }
      try {
        await i18next.changeLanguage(language)
        for (const n of [1, 2, 5, 21]) {
          const items = Array.from({ length: n }, () => finished('read_file'))
          const { title } = formatSubresultsSummary(items, false)
          expect(title, language).to.contain(String(n))
          if (language === 'vi') expect(title).to.equal(`Đã đọc ${n} tệp`)
          if (language !== 'en') expect(title, language).not.to.match(/Read \d+ files?/i)
          expect(title, language).not.to.match(/ai_assist_|__count__/)
        }
        const target = 'Phụ lục & notes.tex'
        const { container, unmount } = render(
          <SubresultGroup items={[running('read_file', { path: target })]} isLive onDecision={() => {}} />
        )
        try {
          const label = container.querySelector('.ai-assist-subresult-group-title')?.textContent
          expect(label, language).to.contain(target)
          if (language !== 'en') expect(label, language).not.to.equal(`Read ${target}…`)
        } finally {
          unmount()
        }
        const { title } = formatSubresultsSummary([
          { ...thinking(), elapsedMs: 2300 }, finished('read_file'),
        ], false)
        expect(title, language).to.contain(i18next.t('ai_assist_thought_duration', { count: 2 }))
      } finally {
        await i18next.changeLanguage(previous)
        if (!loaded) i18next.removeResourceBundle(language, 'translation')
      }
    }
  })
})

/**
 * The activity line is a tally, not a status. It accumulates what the run has
 * done — "Read 2 files, checked references" — and never reports what is
 * happening at this instant. Transient verbs ("Reading…", "Editing…") made it
 * flicker on every call, which is noise; the separate status line is where
 * "still going" belongs.
 */
describe('the activity line is a tally, not a live status', function () {
  it('names no verb while a read is in flight and returns empty before completion', function () {
    const title = live([running('read_file', { path: 'chapter3.tex' })])

    expect(title).to.equal('')
  })

  it('names no verb when completed while another is in flight', function () {
    const title = live([finished('edit_file', { path: 'main.tex' }), running('read_file', { path: 'chapter3.tex' })])

    expect(title).to.equal('Edited 1 file')
    expect(title).to.not.contain('main.tex')
    expect(title).to.not.contain('…')
  })

  it('never says Thinking or Working in place of an activity', function () {
    for (const items of [
      [],
      [thinking()],
      [finished('read_file')],
      [running('search_project', { query: 'graphicx' })],
    ]) {
      const title = live(items)
      expect(title).to.not.contain('Thinking')
      expect(title).to.not.contain('Working')
    }
  })

  it('says nothing at all before any tool has run', function () {
    expect(live([])).to.equal('')
    expect(live([thinking()])).to.equal('')
  })

  it('only grows as calls accumulate, so it never flickers', function () {
    const first = live([finished('read_file', { path: 'a.tex' })])
    const second = live([
      finished('read_file', { path: 'a.tex' }),
      running('read_file', { path: 'b.tex' }),
    ])
    const third = live([
      finished('read_file', { path: 'a.tex' }),
      finished('read_file', { path: 'b.tex' }),
      running('edit_file', { path: 'c.tex' }),
    ])

    expect(first).to.equal('Read 1 file')
    expect(second).to.equal('Read 1 file')
    expect(third).to.equal('Read 2 files')
  })

  it('summarizes completed tool calls when finished', function () {
    const { title } = formatSubresultsSummary(
      [
        finished('read_file', { path: 'a.tex' }),
      ] as any,
      false
    )

    expect(title).to.equal('Read 1 file')
    expect(title).to.not.contain('…')
  })
})

describe('SubresultGroup while a run is starting', function () {
  it('renders nothing for an empty group that is not live', function () {
    const { container } = render(
      <SubresultGroup items={[]} onDecision={() => {}} />
    )

    expect(container.querySelector('.ai-assist-subresult-group')).to.equal(null)
  })

  it('renders nothing for a live group with no blocks yet', function () {
    const { container } = render(
      <SubresultGroup items={[]} isLive onDecision={() => {}} />
    )

    expect(container.querySelector('.ai-assist-subresult-group')).to.equal(null)
  })

  it('shows the active call for a live group with only running calls before any complete', function () {
    const { container } = render(
      <SubresultGroup
        items={[running('read_file', { path: 'main.tex' })]}
        isLive
        onDecision={() => {}}
      />
    )

    const group = container.querySelector('.ai-assist-subresult-group')
    expect(group).to.exist
    expect(group!.classList.contains('is-active')).to.be.true
    expect(
      container.querySelector('.ai-assist-subresult-group-title')!.textContent
    ).to.contain('Read main.tex')
  })

  it('shows the accumulating tally of completed calls mid-run, with no verb', function () {
    render(
      <SubresultGroup
        items={[
          finished('read_file', { path: 'main.tex' }),
          running('read_file', { path: 'other.tex' }),
        ]}
        isLive
        onDecision={() => {}}
      />
    )

    const header = screen.getByRole('button')
    expect(header.textContent).to.contain('Read 1 file')
    expect(header.textContent).to.not.contain('Reading')
  })
})
