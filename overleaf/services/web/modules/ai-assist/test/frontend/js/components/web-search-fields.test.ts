import { expect } from 'chai'
import i18n from 'i18next'
import {
  configFromDraft,
  draftErrors,
  draftFromConfig,
  webSearchSections,
} from '../../../../frontend/js/features/ai-assist/components/web-search-fields'
import { WEB_SEARCH_CREDENTIALS } from '../../../../frontend/js/features/ai-assist/components/web-search-settings'
import type { WebSearchProviderType } from '../../../../frontend/js/features/ai-assist/providers/types'

const types = Object.keys(WEB_SEARCH_CREDENTIALS) as WebSearchProviderType[]

function saved(type: WebSearchProviderType, config: object, edit = {}) {
  const sections = webSearchSections(i18n.t, type)
  const draft = draftFromConfig(type, sections, config)
  for (const [section, values] of Object.entries(edit)) {
    Object.assign(draft[section], values)
  }
  return configFromDraft(sections, draft)
}

describe('web search fields', function () {
  it('offers options for every provider, and saves none that were not changed', function () {
    for (const type of types) {
      expect(webSearchSections(i18n.t, type), type).to.not.be.empty
      expect(saved(type, {}), type).to.deep.equal({})
    }
  })

  it('keeps saved options, including ones switched off and lists', function () {
    const firecrawl = {
      search: { maxResults: 7, sources: ['web', 'news'] },
      scrape: { onlyMainContent: false, includeTags: ['main', 'article'] },
    }
    expect(saved('firecrawl', firecrawl)).to.deep.equal(firecrawl)

    const mcp = { searchTool: 'find', readTool: 'open', timeoutSeconds: 20 }
    expect(saved('mcp', mcp)).to.deep.equal(mcp)
  })

  it('limits numbers to what the API takes, and leaves blank ones to it', function () {
    expect(
      saved('ollama', { maxResults: 5 }, { '': { maxResults: '99' } })
    ).to.deep.equal({ maxResults: 10 })
    expect(
      saved('ollama', { maxResults: 5 }, { '': { maxResults: ' ' } })
    ).to.deep.equal({})
  })

  it('finds numbers out of range and ranges that end before they start', function () {
    const errors = (type: WebSearchProviderType, config: object) => {
      const sections = webSearchSections(i18n.t, type)
      return Object.keys(
        draftErrors(i18n.t, sections, draftFromConfig(type, sections, config))
      )
    }
    const search = { startDate: '2026-02-01', endDate: '2026-01-01' }
    expect(errors('tavily', { search })).to.deep.equal(['search.endDate'])
    expect(
      errors('tavily', {
        search: { ...search, endDate: '2026-02-01', maxResults: 21 },
        extract: { timeout: 1.5 },
      })
    ).to.deep.equal(['search.maxResults'])
    expect(errors('mcp', { timeoutSeconds: 1.5 })).to.deep.equal([
      '.timeoutSeconds',
    ])
    expect(errors('parallel', { read: { timeoutSeconds: 2.5 } })).to.deep.equal([
      'read.timeoutSeconds',
    ])
    expect(errors('jina', { read: { maxTokens: 0 } })).to.deep.equal([
      'read.maxTokens',
    ])
    expect(
      errors('tinyfish', {
        search: {
          domainType: 'research_paper',
          pubYearMin: 2025,
          pubYearMax: 2020,
        },
      })
    ).to.deep.equal(['search.pubYearMax'])
  })

  it('does not save an option that another choice hides', function () {
    const search = { summary: false, summaryQuery: 'method' }
    expect(saved('exa', { search })).to.deep.equal({})
    expect(
      saved('exa', { search }, { search: { summary: true } })
    ).to.deep.equal({ search: { summary: true, summaryQuery: 'method' } })
  })

  it("shows Exa's old options as what they are now", function () {
    expect(
      saved('exa', {
        search: { category: 'research paper', livecrawl: 'always' },
      })
    ).to.deep.equal({ search: { category: 'publication', maxAgeHours: 0 } })
  })
})
