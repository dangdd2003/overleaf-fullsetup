import { describe, it } from 'vitest'
import { expect } from 'chai'
import {
  assertWebSearchOptions,
  normalizeWebSearchSettings,
  testWebSearch,
} from '../../../app/src/AiAssistWebTools.mjs'
import { WEB_SEARCH_FORMATS } from '../../../shared/web-search-formats.mjs'
import {
  checkCredentials,
  configFromDraft,
  draftErrors,
  draftFromConfig,
  webSearchSections,
} from '../../../frontend/js/features/ai-assist/components/web-search-fields'

const PROVIDERS = [
  'searxng',
  'ollama',
  'websearchapi',
  'tavily',
  'firecrawl',
  'firecrawlSelfHosted',
  'jina',
  'langsearch',
  'exa',
  'tinyfish',
  'parallel',
  'mcp',
]

const t = (_key, fallback) => fallback

// What a text or list field is typed with, where not every text will do
const TYPED = {
  country: ' US ',
  language: ' EN ',
  userLocation: 'us',
  location: 'us',
  fileType: ' PDF ',
  proxy: 'DE',
  locale: 'en-US',
  languages: 'en de-CH',
  siteSearch: 'https://ArXiv.org/abs',
  includeSections: 'Body, header',
  excludeSections: 'footer',
  includeDomains: 'https://ArXiv.org/abs, ctan.org ctan.org',
  excludeDomains: ' Pinterest.com ',
}

/** The values that make a hidden field show. */
const SHOWN_WITH = {
  includeSections: { includeContent: true },
  excludeSections: { includeContent: true },
  contentLength: { includeContent: true },
  answerLength: { includeAnswer: true },
  proxyRegion: { premiumProxy: true },
  filterByLanguage: { language: 'english' },
  includeDomainsMode: { includeDomains: 'arxiv.org' },
  maxCharacters: { includeContent: true },
  endDate: { startDate: '2026-01-01' },
  systemPrompt: { type: 'deep' },
  highlightsQuery: { highlights: true, fullText: false },
  summaryQuery: { summary: true },
  subpageTarget: { subpages: '2' },
  pubYearMin: { domainType: 'research_paper' },
  pubYearMax: { domainType: 'research_paper' },
}

function typedValues(field) {
  switch (field.kind) {
    case 'toggle':
      return [true, false]
    case 'select':
      return field.options.map(option => option.value).filter(Boolean)
    case 'number':
      return [String(field.min), String(field.max ?? 1000)]
    case 'date':
      return ['2026-02-03']
    default:
      return [TYPED[field.key] ?? 'main']
  }
}

/** What a run uses of one provider's saved options. */
function used(type, config) {
  const credentials = ['searxng', 'firecrawlSelfHosted'].includes(type)
    ? { baseUrls: ['https://search.example.com'] }
    : type === 'mcp'
      ? { serverUrls: ['https://mcp.example.com'] }
      : { apiKeys: ['key'] }
  return normalizeWebSearchSettings({
    providers: { [type]: { enabled: true, ...credentials, ...config } },
  }).providers[type]
}

describe('web search dialog and server', function () {
  it('a run uses everything that can be chosen in the dialog, as saved', function () {
    const differences = []
    for (const type of PROVIDERS) {
      const sections = webSearchSections(t, type)
      for (const section of sections) {
        const key = section.configKey ?? ''
        for (const field of section.groups.flatMap(group => group.fields)) {
          for (const value of typedValues(field)) {
            const draft = draftFromConfig(type, sections, {})
            Object.assign(draft[key], SHOWN_WITH[field.key], {
              [field.key]: value,
            })
            const label = `${type} ${key}.${field.key} = ${value}`
            const config = configFromDraft(sections, draft)
            if (Object.keys(draftErrors(t, sections, draft)).length > 0) {
              differences.push(`${label}: refused by the dialog`)
              continue
            }
            assertWebSearchOptions({ providers: { [type]: config } })
            const saved = (key ? config[key] : config)?.[field.key]
            if (saved === undefined) continue // the API's default
            const run = used(type, config)
            const got = (key ? run[key] : run)?.[field.key]
            if (JSON.stringify(got) !== JSON.stringify(saved)) {
              differences.push(
                `${label}: saved ${JSON.stringify(saved)}, used ${JSON.stringify(got)}`
              )
            }
          }
        }
      }
    }
    expect(differences).to.deep.equal([])
  })

  it('both refuse text that a run would drop', function () {
    const many = count =>
      Array.from({ length: count }, (_, i) => `d${i}.example.com`)
    for (const [type, rules] of Object.entries(WEB_SEARCH_FORMATS)) {
      const sections = webSearchSections(t, type)
      for (const [path, rule] of Object.entries(rules)) {
        const [key, name] = path.split('.')
        const section = sections.find(
          entry =>
            (entry.configKey ?? '') === key &&
            entry.groups.some(group =>
              group.fields.some(field => field.key === name)
            )
        )
        // Cloud-only options are not offered for a self-hosted instance
        if (!section) continue
        const field = section.groups
          .flatMap(group => group.fields)
          .find(entry => entry.key === name)
        const bad = []
        if (rule.domains) bad.push('not a domain')
        if (rule.pattern || (rule.normalize && !rule.domains)) bad.push('é!')
        if (rule.maxLength) bad.push('x'.repeat(rule.maxLength + 1))
        if (rule.maxItems) {
          bad.push(
            (rule.domains
              ? many(rule.maxItems + 1)
              : many(rule.maxItems + 1).map((_, i) =>
                  name === 'languages'
                    ? `en-x${String(i).padStart(2, '0')}`
                    : `tag${i}`
                )
            ).join(',')
          )
        }
        for (const value of bad) {
          const label = `${type} ${path} ${value.slice(0, 20)}`
          const draft = draftFromConfig(type, sections, {})
          Object.assign(draft[key], SHOWN_WITH[name], { [name]: value })
          expect(draftErrors(t, sections, draft), label).to.have.property(path)
          const typed =
            field.kind === 'list' ? value.split(',').filter(Boolean) : value
          const config = key ? { [key]: { [name]: typed } } : { [name]: typed }
          expect(
            () => assertWebSearchOptions({ providers: { [type]: config } }),
            label
          ).to.throw()
        }
      }
    }
  })

  it('limits the domains of TinyFish by their length together', function () {
    const domains = Array.from(
      { length: 40 },
      (_, i) => `a-rather-long-domain-name-${i}.example.com`
    )
    const sections = webSearchSections(t, 'tinyfish')
    const config = { search: { includeDomains: domains } }
    const draft = draftFromConfig('tinyfish', sections, config)
    expect(draftErrors(t, sections, draft)).to.have.property(
      'search.includeDomains'
    )
    expect(() =>
      assertWebSearchOptions({ providers: { tinyfish: config } })
    ).to.throw('at most 1000 characters')
  })

  it('the dialog refuses the addresses the server cannot use', function () {
    const errorOf = (type, url) => checkCredentials(t, type, [url]).error
    for (const type of ['searxng', 'firecrawlSelfHosted', 'mcp']) {
      for (const url of ['ftp://host', 'http://', 'http://a b', 'https://u:p@host', 'http://host/?q=1', 'http://host/#x']) {
        expect(errorOf(type, url), `${type} ${url}`).to.be.a('string')
      }
      for (const url of ['http://searxng:8080', 'https://search.example.com/path']) {
        expect(errorOf(type, url), `${type} ${url}`).to.equal(undefined)
      }
    }
    // A scheme is added where the server would add it
    expect(checkCredentials(t, 'searxng', ['search.lan', 'searxng:8080']).values).to.deep.equal(['http://search.lan', 'http://searxng:8080'])
    expect(errorOf('mcp', 'localhost:8000/search')).to.be.a('string')
    // Keys are not addresses
    expect(errorOf('tavily', 'tvly-key')).to.equal(undefined)
  })

  it('says a provider may not connect to a refused address', async function () {
    const fetchFn = async () => {
      throw new Error('destination not allowed')
    }
    const settings = normalizeWebSearchSettings({
      providers: { searxng: { enabled: true, baseUrls: ['http://a.example.com', 'http://b.example.com'] } },
    })
    const outcome = await testWebSearch(settings, { fetchFn })
    expect(outcome.providers[0].keys.map(key => key.blocked)).to.deep.equal([true, true])
  })
})
