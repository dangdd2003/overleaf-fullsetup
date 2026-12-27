/**
 * What the typed web search options may hold. The settings dialog and the
 * server both check against this, so nothing that can be typed is silently
 * dropped later. Imports nothing but data: the browser loads it too.
 */
import { JINA_COUNTRIES, JINA_LANGUAGES } from './jina-codes.mjs'

const LOCALE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i
const COUNTRY = /^[a-z]{2}$/i
const FILE_TYPE = /^[a-z0-9]{1,10}$/i
const DOMAIN = /^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/

const lower = value => value.toLowerCase()
const upper = value => value.toUpperCase()
const code = normalize => ({ pattern: COUNTRY, normalize })
const short = { maxLength: 200 }
const selector = { maxLength: 500 }
const headerSelector = { maxLength: 500, pattern: /^[\x20-\x7e]+$/ }
const domains = max => ({ domains: true, maxItems: max })
const bothDomains = (max = 50) => ({
  'search.includeDomains': domains(max),
  'search.excludeDomains': domains(max),
})
const firecrawl = {
  ...bothDomains(),
  'search.country': code(upper),
  'search.location': short,
  'scrape.country': code(upper),
  'scrape.languages': { pattern: LOCALE, maxItems: 10 },
  'scrape.includeTags': { maxLength: 200, maxItems: 50 },
  'scrape.excludeTags': { maxLength: 200, maxItems: 50 },
}
// The page parts Exa knows
const sections = {
  pattern: /^(header|navigation|banner|body|sidebar|footer|metadata)$/i,
  normalize: lower,
}
const exaContent = section => ({
  [`${section}.includeSections`]: sections,
  [`${section}.excludeSections`]: sections,
  [`${section}.highlightsQuery`]: short,
  [`${section}.summaryQuery`]: short,
})

/** By provider, then by `section.field` ('' is the provider itself). */
export const WEB_SEARCH_FORMATS = {
  searxng: { '.engines': selector },
  websearchapi: {
    ...bothDomains(),
    'search.country': code(lower),
    'search.language': code(lower),
    'search.siteSearch': { domains: true },
    'search.exactTerms': short,
    'search.excludeTerms': short,
    'search.fileType': { pattern: FILE_TYPE, normalize: lower },
    'scrape.waitForSelector': selector,
    'scrape.targetSelector': selector,
    'scrape.removeSelector': selector,
    'scrape.proxy': code(lower),
    'scrape.locale': { pattern: LOCALE },
  },
  tavily: {
    '.projectId': { maxLength: 200, pattern: /^[\x21-\x7e]+$/ },
    'search.language': { pattern: /^[a-z][a-z -]{1,30}$/i, normalize: lower },
    'search.includeDomains': domains(300),
    'search.excludeDomains': domains(150),
  },
  firecrawl,
  firecrawlSelfHosted: firecrawl,
  jina: {
    'search.includeDomains': domains(50),
    'search.fileType': { pattern: FILE_TYPE, normalize: lower },
    'search.location': short,
    'search.country': {
      normalize: value =>
        JINA_COUNTRIES.has(lower(value)) ? lower(value) : null,
    },
    'search.language': {
      normalize: value => JINA_LANGUAGES.get(lower(value)) ?? null,
    },
    'read.waitForSelector': headerSelector,
    'read.targetSelector': headerSelector,
    'read.removeSelector': headerSelector,
    'read.proxy': { pattern: /^(auto|none|[a-z]{2})$/i, normalize: lower },
    'read.locale': { pattern: LOCALE },
  },
  langsearch: bothDomains(),
  exa: {
    ...bothDomains(),
    'search.userLocation': code(upper),
    'search.systemPrompt': { maxLength: 2000 },
    ...exaContent('search'),
    ...exaContent('read'),
    'read.subpageTarget': short,
  },
  tinyfish: {
    // TinyFish limits both lists together
    'search.includeDomains': { domains: true, maxItems: 50, maxChars: 1000 },
    'search.excludeDomains': { domains: true, maxItems: 50, maxChars: 1000 },
    'search.location': { pattern: COUNTRY },
    'search.language': { pattern: /^[a-z]{2,5}$/i },
  },
  parallel: { ...bothDomains(), 'search.location': code(lower) },
  mcp: { '.searchTool': short, '.readTool': short },
}

/**
 * The providers set up by addresses. `bare`: the server reads an address
 * without a scheme as http://.
 */
export const WEB_SEARCH_URLS = {
  searxng: { bare: true },
  firecrawlSelfHosted: { bare: true },
  mcp: { bare: false },
}

/**
 * The address as it is kept, `{ value }`, or `{ error: 'invalid' | 'extras' }`:
 * not an http(s) URL, or one with a sign-in, a query or a fragment. Which hosts
 * may be reached is for the server alone to say.
 */
export function checkUrl({ bare }, input) {
  const text = input.trim()
  const value = bare && !text.includes('://') ? `http://${text}` : text
  let url
  try {
    url = new URL(value)
  } catch {
    return { error: 'invalid' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: 'invalid' }
  }
  return url.username || url.password || url.search || url.hash
    ? { error: 'extras' }
    : { value }
}

/** "https://www.arxiv.org/abs" names the domain www.arxiv.org. */
export function normalizeDomain(entry) {
  const domain = entry
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
  return DOMAIN.test(domain) ? domain : null
}

function checkEntry(rule, entry) {
  if (typeof entry !== 'string') return { error: 'format', value: entry }
  const text = entry.trim()
  if (rule.maxLength && text.length > rule.maxLength) {
    return { error: 'too_long', max: rule.maxLength }
  }
  if (rule.pattern && !rule.pattern.test(text)) {
    return { error: 'format', value: text }
  }
  const normalize = rule.domains ? normalizeDomain : rule.normalize
  const value = normalize ? normalize(text) : text
  return value === null ? { error: 'format', value: text } : { value }
}

/**
 * The value as it is kept, `{ value }`, or why it cannot be:
 * `{ error: 'format' | 'too_long' | 'too_many', value?, max? }`.
 */
export function checkOption(rule, input) {
  if (!Array.isArray(input)) return checkEntry(rule, input)
  const kept = new Set()
  for (const entry of input) {
    if (typeof entry === 'string' && !entry.trim()) continue
    const checked = checkEntry(rule, entry)
    if (checked.error) return checked
    kept.add(checked.value)
  }
  const value = [...kept]
  if (rule.maxItems && value.length > rule.maxItems) {
    return { error: 'too_many', max: rule.maxItems }
  }
  return { value }
}
