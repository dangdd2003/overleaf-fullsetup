import { SearchReceiptError } from './web-fetch/search-receipt.mjs';
import { searchBilling, isSearchBillingFailure } from "./web-fetch/search-billing.mjs";
import Settings from "@overleaf/settings";
import { searchAcademic, ACADEMIC_SOURCES } from './web-fetch/academic-search.mjs';
import { isAiEnabled as defaultIsAiEnabled } from "./AiAssistPreference.mjs";

import {
  resolveDockerHostUrl,
  validateSafeProviderBaseUrl,
} from "./AiAssistProviders.mjs";
import { cancelledError, ProviderError } from "./AiAssistErrors.mjs";
import { providerFetch } from "./connectors/ConnectorFetch.mjs";
import {
  isUpstreamAiSearchSupported,
  searchViaUpstreamAi,
  upstreamAiSearchCacheIdentity,
} from "./web-fetch/upstream-ai-search.mjs";
import {
  HOUR_MS,
  clampInt,
  clip,
  collapse,
  isoDay,
  scrubSecrets,
  webError,
} from "./web-fetch/util.mjs";
import { apiJson, apiRequest } from "./web-fetch/api.mjs";
import {
  isNotMcpError,
  mcpTarget,
  mcpTimeoutMs,
  probeMcpSearch,
  searchViaMcp,
} from "./web-fetch/mcp.mjs";
import { connectorFetch } from "./connectors/ConnectorFetch.mjs";
import { pageCharsFor, pageText } from "./web-fetch/document.mjs";
import { documentIndex } from "./web-fetch/doc-index.mjs";
import { findPassages } from "./web-fetch/find.mjs";
import { REQUEST_TIMEOUT_MS, fetchPublicUrl } from "./web-fetch/transport.mjs";
import { WebFetcher } from "./web-fetch/WebFetcher.mjs";
import { readLimiter, serverSearchQuota } from "./web-fetch/limits.mjs";
import { sharedBrowserRoute } from "./web-fetch/routes/browser.mjs";
import {
  EXA_API_BASE,
  FIRECRAWL_API_BASE,
  JINA_SEARCH_BASE,
  OLLAMA_API_BASE,
  PARALLEL_API_BASE,
  TAVILY_API_BASE,
  WEBSEARCHAPI_BASE,
  exaContents,
  exaTimeoutMs,
  firecrawlRequest,
  firecrawlScrapeOptions,
  firecrawlTimeoutMs,
  jinaTimeoutMs,
  tavilyHeaders,
} from "./web-fetch/routes/readers.mjs";
import { normalizeInstanceBaseUrl } from "./web-fetch/base-url.mjs";
import { WebRouter } from "./web-fetch/routing.mjs";
import { ownerWebCaches } from "./web-fetch/cache-store.mjs";
import { JINA_COUNTRIES, JINA_LANGUAGES } from "../../shared/jina-codes.mjs";
import {
  checkOption,
  normalizeDomain,
  WEB_SEARCH_FORMATS,
} from "../../shared/web-search-formats.mjs";
import { cacheKeyFor } from "./web-fetch/urls.mjs";
import { redactSystemDetail } from "./AiAssistRedact.mjs";
import { keepSearchPage, workingDocument } from "./web-fetch/working-set.mjs";

/**
 * Web research for the agent: `web_search` and `web_fetch`.
 *
 * Ollama's, WebSearchAPI.ai's, Tavily's, Firecrawl's and Jina's hosted APIs
 * each answer both tools, as does a self-hosted Firecrawl instance. A self-hosted
 * SearXNG instance answers searches, and this server then reads pages itself.
 *
 * Every request leaves from the Overleaf server, like the provider calls, so a
 * SearXNG instance on the internal network works behind a public domain. The
 * pages web_fetch reads are the opposite case: the model picks the URL, and a
 * page it read earlier can steer that pick, so a direct fetch may only connect
 * to public addresses. The check runs at connect time on the address actually
 * dialled, so a DNS answer that changes between check and connect cannot slip
 * through.
 */

// Every provider, in the order a fallback picks the first enabled one
const WEB_SEARCH_PROVIDERS = [
  "searxng",
  "ollama",
  "websearchapi",
  "tavily",
  "firecrawl",
  "firecrawlSelfHosted",
  "jina",
  "langsearch",
  "exa",
  "tinyfish",
  "parallel",
  "mcp",
];
export const WEB_TOOL_NAMES = new Set(["web_search", "web_fetch"]);
const WEB_SEARCH_ROTATION_STRATEGIES = [
  "round-robin",
  "provider-priority",
  "sticky",
];
const WEB_SEARCH_PRIMARY_PROVIDERS = WEB_SEARCH_PROVIDERS;
/** Providers that answer web_search. */
const SEARCH_PROVIDERS = new Set(WEB_SEARCH_PROVIDERS);

export const WEB_SEARCH_DEFAULTS = {
  cacheHours: 24,
  maxCachedSearches: 256,
  maxCachedPages: 64,
};

const LANGSEARCH_API_BASE = "https://api.langsearch.com";
const TINYFISH_API_BASE = "https://api.search.tinyfish.ai";
const PARALLEL_MAX_RESULTS = 20;
const PARALLEL_MODES = ["turbo", "fast", "basic", "advanced"];

/** Settings for a run with no search backend: web_fetch only, default caching. */
export function fetchOnlyWebSettings(trustedCacheOverrides) {
  const { cacheHours, maxCachedSearches, maxCachedPages } =
    Settings.aiAssist || {};
  const preferences = {
    cacheHours: cacheHours ?? WEB_SEARCH_DEFAULTS.cacheHours,
    maxCachedSearches:
      maxCachedSearches ?? WEB_SEARCH_DEFAULTS.maxCachedSearches,
    maxCachedPages: maxCachedPages ?? WEB_SEARCH_DEFAULTS.maxCachedPages,
  };
  applyTrustedCacheOverrides(preferences, trustedCacheOverrides);
  return { providers: {}, ...preferences };
}

function applyTrustedCacheOverrides(preferences, overrides) {
  for (const [name, max] of Object.entries({
    cacheHours: 168,
    maxCachedSearches: 1000,
    maxCachedPages: 200,
  })) {
    const value = overrides?.[name];
    if (Number.isInteger(value) && value >= 0 && value <= max) {
      preferences[name] = value;
    }
  }
}

/** Ollama's web search returns at most 10 results. */
const OLLAMA_MAX_RESULTS = 10;
/**
 * How many results a provider that takes a count is asked for when the user
 * has not set one. SearXNG takes no count and keeps all it finds.
 */
const DEFAULT_RESULTS = 10;
/** /ai-search is the unversioned alias of /v1/ai-search (api.websearchapi.ai/openapi.json). */
const WEBSEARCHAPI_MAX_RESULTS = 100;
/**
 * Custom search endpoints follow Claude Desktop's 3P custom web search
 * contract: answered within 15 seconds, at most 10 results used.
 */
const MCP_SEARCH_TIMEOUT_MS = 15_000;
const MCP_MAX_RESULTS = 10;
const MCP_MAX_RESULTS_LIMIT = 50;
// An endpoint that is neither an MCP server nor this contract fails both, so
// the errors say what the URL must answer
const MCP_CONTRACT_HINT =
  " An MCP search server must answer the MCP handshake at this URL, or a plain JSON endpoint must answer this contract.";

/** Whether a custom search response body follows the 3P contract. */
function isMcpSearchBody(body) {
  return Array.isArray(body?.results);
}
const WEBSEARCHAPI_LENGTHS = ["short", "medium", "long"];
const WEBSEARCHAPI_ENGINES = ["direct", "browser", "cf-browser-rendering"];
const WEBSEARCHAPI_METHODS = ["auto", "no-browser", "browser"];
const WEBSEARCHAPI_REGIONS = [
  "europe",
  "asia",
  "africa",
  "oceania",
  "northamerica",
  "southamerica",
];
const WEBSEARCHAPI_WAIT_UNTIL = [
  "domcontentloaded",
  "load",
  "networkidle0",
  "networkidle2",
];
/** Tavily's Search API answers 0 to 20 results per request. */
const TAVILY_MAX_RESULTS = 20;
const TAVILY_DEPTHS = ["basic", "advanced", "fast", "ultra-fast"];
const TAVILY_TOPICS = ["general", "news", "finance"];
/** Firecrawl's Search API answers 1 to 100 results per request. */
const FIRECRAWL_MAX_RESULTS = 100;
const FIRECRAWL_CATEGORIES = ["developer", "gov", "research", "pdf"];
/** Firecrawl refuses these next to any other category. */
const FIRECRAWL_LONE_CATEGORIES = ["developer", "gov"];
const FIRECRAWL_RETENTION = ["anon", "zdr"];
/** Each one's initial is its `qdr:` code in Firecrawl's tbs parameter. */
const FIRECRAWL_TIME_RANGES = ["hour", "day", "week", "month", "year"];
const FIRECRAWL_PROXIES = ["basic", "enhanced", "auto"];
const FIRECRAWL_SOURCES = ["web", "news"];
const FIRECRAWL_PDF_MODES = ["fast", "auto", "ocr"];
/** Jina's Search API answers 0 to 20 results per request. */
const JINA_MAX_RESULTS = 20;
const JINA_ENGINES = ["browser", "direct", "cf-browser-rendering"];
const JINA_PROVIDERS = ["google", "bing", "reader"];
const JINA_PRESETS = ["reader", "index", "research", "agent", "spider"];
const JINA_TIMINGS = [
  "html",
  "visible-content",
  "mutation-idle",
  "resource-idle",
];
/** LangSearch's Search API answers 1 to 50 results per request. */
const LANGSEARCH_MAX_RESULTS = 50;
const LANGSEARCH_FRESHNESS = [
  "noLimit",
  "oneDay",
  "oneWeek",
  "oneMonth",
  "oneYear",
];
/** Exa's Search API answers 1 to 100 results per request. */
const EXA_MAX_RESULTS = 100;
const EXA_SEARCH_TYPES = [
  "auto",
  "instant",
  "fast",
  "lite",
  "deep-lite",
  "deep",
  "deep-reasoning",
];
const EXA_SEARCH_CATEGORIES = [
  "company",
  "publication",
  "news",
  "personal site",
  "financial report",
  "people",
];
/** What settings saved before Exa renamed its categories mean now. */
const EXA_RENAMED_CATEGORIES = {
  "research paper": "publication",
  "linkedin profile": "people",
};
/** Exa's livecrawl modes, replaced by maxAgeHours, with their equivalent. */
const EXA_LIVECRAWL_MAX_AGE = { always: 0, never: -1 };
/** Exa counts a highlight sentence, now deprecated, as this many characters. */
const EXA_CHARS_PER_SENTENCE = 1333;
const EXA_VERBOSITY = ["compact", "standard", "full"];
const EXA_LINK_STYLES = ["full", "citation"];
const EXA_SECTIONS = [
  "header",
  "navigation",
  "banner",
  "body",
  "sidebar",
  "footer",
  "metadata",
];
/** TinyFish Search answers one GET on its root; limit is applied client-side. */
const TINYFISH_MAX_RESULTS = 20;
const TINYFISH_DOMAIN_TYPES = ["web", "news", "research_paper"];
/** TinyFish refuses longer domain filters, both lists together. */
const TINYFISH_MAX_DOMAIN_CHARS = 1000;
const MAX_SNIPPET_CHARS = 600;

/** Highlights come as a list of passages. */
function joinedText(passages) {
  return Array.isArray(passages) ? passages.join("\n\n") : "";
}

/** LangSearch takes only a closed range, so an open one ends today. */
function langsearchRange(start, end) {
  const today = new Date().toISOString().slice(0, 10);
  return `${start}..${end ?? (start > today ? start : today)}`;
}

/** One search call, over all the providers it tries. */
const SEARCH_DEADLINE_MS = 45_000;
/** Told to the model with every failed search, so it does not fill the gap. */
const NO_LIVE_RESULTS_ADVICE =
  "No live results came back. Do not name or cite any paper, page or fact as found by this search; tell the user the search failed.";
const LIVE_SEARCH_FAILED_NOTICE =
  "The live web search failed. The results listed are only pages read earlier. Tell the user, and do not present anything else as found by this search.";

/**
 * Runs one provider call under a time limit, joined to the caller's signal. The
 * caller's abort stays an abort; running out of time is a provider failure.
 */
async function withinTime(ms, signal, run) {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), ms);
  try {
    return await run(AbortSignal.any([signal, limit.signal].filter(Boolean)));
  } catch (err) {
    if (isSearchBillingFailure(err)) throw err;
    if (signal?.aborted) throw cancelledError();
    if (limit.signal.aborted) {
      throw webError(`No answer within ${Math.round(ms / 1000)}s.`, {
        kind: "network",
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Longer search queries are refused: no real query is this long. */
const MAX_SEARCH_QUERY_CHARS = 1000;
/** Unread page ranges a web_fetch result lists; the count covers the rest. */
const MAX_UNREAD_RANGES = 8;
const RECENCY_VALUES = ["day", "week", "month", "year"];

/**
 * The default for every request a search provider makes. A SearXNG, custom
 * search or self-hosted Firecrawl address is typed in by the user, so it is
 * dialled like a connector: pinned to the address it was checked at, and
 * refused when that address is this server, its metadata service or one of
 * Overleaf's own services. The body is capped too. Hosted providers pass as
 * the public addresses they are.
 */
const endpointFetch = (url, init = {}) => connectorFetch(url, init);
const serverEndpointFetch = (url, init = {}) =>
  connectorFetch(url, { ...init, allowAdminEndpoint: true });

const MASKED_WEB_KEY = "••••••••";

function normalizedWebUrlsForBinding(providerName, provider) {
  if (!provider || typeof provider !== "object") return [];
  const raw = [];
  if (Array.isArray(provider.serverUrls)) raw.push(...provider.serverUrls);
  if (Array.isArray(provider.baseUrls)) raw.push(...provider.baseUrls);
  if (typeof provider.baseUrl === "string" && provider.baseUrl.trim()) {
    raw.push(provider.baseUrl);
  }
  const normalize =
    providerName === "searxng"
      ? normalizeSearxngBaseUrl
      : providerName === "firecrawlSelfHosted"
        ? normalizeFirecrawlBaseUrl
        : (u) => (typeof u === "string" ? u.trim().replace(/\/+$/, "") : "");
  return raw
    .map((u) => {
      try {
        return normalize(u);
      } catch {
        return typeof u === "string" ? u.trim().replace(/\/+$/, "") : "";
      }
    })
    .filter(Boolean);
}

/**
 * Replaces masked ('••••••••') web search secrets with the user's stored ones,
 * binding URL-configured providers (MCP, etc.) to their stored server URLs so
 * a request cannot redirect a stored Bearer token or API key to an attacker URL.
 */
export function bindStoredWebSearchCredentials(
  clientSettings,
  storedWebSearch,
) {
  if (!clientSettings || typeof clientSettings !== "object") return clientSettings;
  if (clientSettings.sourceMode !== "custom") return clientSettings;
  const reqProviders = clientSettings.providers;
  if (!reqProviders || Object.keys(reqProviders).length === 0) {
    return storedWebSearch || clientSettings;
  }
  if (!storedWebSearch?.providers) return clientSettings;

  const nextProviders = { ...reqProviders };
  for (const [name, rawP] of Object.entries(reqProviders)) {
    if (!rawP || typeof rawP !== "object") continue;
    const storedP = Object.hasOwn(storedWebSearch.providers, name)
      ? storedWebSearch.providers[name]
      : null;
    if (!storedP) continue;

    const p = { ...rawP };
    const hasMaskedBearer = p.bearerToken === MASKED_WEB_KEY;
    const hasMaskedApiKey =
      Array.isArray(p.apiKeys) && p.apiKeys.includes(MASKED_WEB_KEY);
    const emptyApiKeys =
      Array.isArray(p.apiKeys) &&
      p.apiKeys.length === 0 &&
      Array.isArray(storedP.apiKeys) &&
      storedP.apiKeys.length > 0;

    if (hasMaskedBearer || hasMaskedApiKey || emptyApiKeys) {
      const reqUrls = normalizedWebUrlsForBinding(name, p);
      const storedUrls = new Set(normalizedWebUrlsForBinding(name, storedP));
      if (
        reqUrls.length > 0 &&
        storedUrls.size > 0 &&
        reqUrls.some((u) => !storedUrls.has(u))
      ) {
        throw new ProviderError(
          "The saved web search credentials belong to another server URL. Enter them again.",
          { code: "providerKeyMismatch", status: 400 },
        );
      }
    }

    if (Array.isArray(p.apiKeys)) {
      p.apiKeys = p.apiKeys
        .map((k, idx) =>
          k === MASKED_WEB_KEY ? (storedP.apiKeys?.[idx] ?? "") : k,
        )
        .filter((k) => typeof k === "string" && k.trim());
      if (p.apiKeys.length === 0 && storedP.apiKeys?.length) {
        p.apiKeys = storedP.apiKeys;
      }
    }
    if (p.bearerToken === MASKED_WEB_KEY) {
      p.bearerToken = storedP.bearerToken || "";
    }
    nextProviders[name] = p;
  }

  return { ...clientSettings, providers: nextProviders };
}

function settingsError(message) {
  return new ProviderError(message, {
    code: "invalidWebSearchSettings",
    status: 400,
  });
}

const EXA_CONTENT_LIMITS = {
  maxCharacters: [100, 1_000_000],
  highlightCharacters: [100, 1_000_000],
  maxAgeHours: [-1, 720],
  livecrawlTimeout: [1000, 90_000],
};
const FIRECRAWL_LIMITS = {
  search: {
    maxResults: [1, FIRECRAWL_MAX_RESULTS],
    timeout: [1000, 300_000],
    highlightCharacters: [100, 20_000],
  },
  scrape: {
    waitFor: [0, 60_000],
    timeout: [1000, 300_000],
    maxAge: [0, Infinity],
    pdfMaxPages: [1, 10_000],
  },
};
const PARALLEL_LIMITS = {
  maxAgeSeconds: [600, 31_536_000],
  timeoutSeconds: [1, 120],
};

/**
 * The numbers each provider's settings dialog accepts, as [min, max], by the
 * section they are saved in ('' for the provider itself). Whole numbers,
 * except Tavily's extract timeout.
 */
const WEB_SEARCH_LIMITS = {
  ollama: { "": { maxResults: [1, OLLAMA_MAX_RESULTS] } },
  mcp: {
    "": {
      maxResults: [1, MCP_MAX_RESULTS_LIMIT],
      timeoutSeconds: [1, 120],
    },
  },
  websearchapi: {
    search: { maxResults: [1, WEBSEARCHAPI_MAX_RESULTS] },
    scrape: {
      tokenBudget: [100, 1_000_000],
      timeout: [5, 120],
      waitMs: [0, 35_000],
    },
  },
  tavily: {
    search: { maxResults: [1, TAVILY_MAX_RESULTS], maxAgeHours: [-1, 720] },
    extract: { timeout: [1, 60] },
  },
  firecrawl: FIRECRAWL_LIMITS,
  firecrawlSelfHosted: FIRECRAWL_LIMITS,
  jina: {
    search: { maxResults: [1, JINA_MAX_RESULTS] },
    read: {
      maxTokens: [1, Infinity],
      tokenBudget: [1, Infinity],
      timeout: [1, 180],
      cacheTolerance: [0, Infinity],
    },
  },
  langsearch: {
    search: {
      maxResults: [1, LANGSEARCH_MAX_RESULTS],
      maxCharacters: [100, 100_000],
    },
  },
  exa: {
    search: { maxResults: [1, EXA_MAX_RESULTS], ...EXA_CONTENT_LIMITS },
    read: { ...EXA_CONTENT_LIMITS, subpages: [1, 100] },
  },
  tinyfish: {
    search: {
      maxResults: [1, TINYFISH_MAX_RESULTS],
      recencyMinutes: [1, 5_256_000],
      pubYearMin: [0, 9999],
      pubYearMax: [0, 9999],
    },
  },
  parallel: {
    search: {
      maxResults: [1, PARALLEL_MAX_RESULTS],
      maxCharsTotal: [1, 10_000_000],
      ...PARALLEL_LIMITS,
    },
    read: { maxCharsPerResult: [1, 1_000_000], ...PARALLEL_LIMITS },
  },
};
const CACHE_LIMITS = {
  cacheHours: [0, 168],
  maxCachedSearches: [0, 1000],
  maxCachedPages: [0, 200],
};
/** Options that are the two ends of a range. */
const WEB_SEARCH_RANGES = [
  ["startDate", "endDate"],
  ["startPublishedDate", "endPublishedDate"],
  ["afterDate", "beforeDate"],
  ["pubYearMin", "pubYearMax"],
];

function assertNumber(value, [min, max], decimals = false) {
  if (value === undefined || value === null) return;
  const valid = decimals ? Number.isFinite(value) : Number.isInteger(value);
  if (valid && value >= min && value <= max) return;
  const unbounded = max === Infinity;
  const error = settingsError(
    unbounded
      ? `Enter a whole number of at least ${min}.`
      : `Enter a number from ${min} to ${max}.`,
  );
  error.i18nKey = unbounded
    ? "ai_assist_ws_error_whole_min"
    : decimals
      ? "ai_assist_ws_error_number_range"
      : "ai_assist_ws_error_whole_range";
  error.i18nValues = { min, max };
  throw error;
}

const FORMAT_ERRORS = {
  format: ({ value }) => `"${value}" is not in the expected format.`,
  too_long: ({ max }) => `Use at most ${max} characters.`,
  too_many: ({ max }) => `Use at most ${max} entries.`,
};

function assertFormat(input, rule) {
  if (input === undefined || input === null || input === "") return;
  let checked = checkOption(rule, input);
  if (
    rule.maxChars &&
    checked.value?.join(",").length >= rule.maxChars
  ) {
    checked = { error: "too_long", max: rule.maxChars };
  }
  if (!checked.error) return;
  const error = settingsError(FORMAT_ERRORS[checked.error](checked));
  error.i18nKey = `ai_assist_ws_error_${checked.error}`;
  error.i18nValues = {
    value: String(checked.value),
    max: checked.max,
    interpolation: { escapeValue: false },
  };
  throw error;
}

/**
 * Refuses saved or tested settings that a run would silently clamp or drop: a
 * number out of range, a range that ends before it starts, or text it cannot
 * use.
 */
export function assertWebSearchOptions({ providers, ...preferences } = {}) {
  for (const [name, limits] of Object.entries(CACHE_LIMITS)) {
    assertNumber(preferences[name], limits);
  }
  for (const [name, config] of Object.entries(providers ?? {})) {
    for (const [section, fields] of Object.entries(
      WEB_SEARCH_LIMITS[name] ?? {},
    )) {
      const values = section ? config?.[section] : config;
      for (const [field, limits] of Object.entries(fields)) {
        assertNumber(
          values?.[field],
          limits,
          name === "tavily" && section === "extract",
        );
      }
    }
    for (const [path, rule] of Object.entries(WEB_SEARCH_FORMATS[name] ?? {})) {
      const [section, field] = path.split(".");
      assertFormat((section ? config?.[section] : config)?.[field], rule);
    }
    for (const [from, to] of WEB_SEARCH_RANGES) {
      const first = config?.search?.[from];
      const last = config?.search?.[to];
      if (first && last && first > last) {
        const years = typeof first === "number";
        const error = settingsError(
          years
            ? "The last year is before the first year."
            : "The end date is before the start date.",
        );
        error.i18nKey = years
          ? "ai_assist_ws_error_year_range"
          : "ai_assist_ws_error_date_range";
        throw error;
      }
    }
  }
}

/** The same page under the spellings search engines and links give it. */
function sourceKey(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.replace(/^www\./, "");
    return `${parsed.hostname}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
  } catch {
    return String(url);
  }
}

/**
 * A query as the search cache keys it. Case, spacing, the hyphen or
 * underscore joining two words and trailing punctuation do not change what an
 * engine returns; quotes, a leading minus, site: and symbols like C++ do, so
 * they stay.
 */
export function searchCacheText(query) {
  return collapse(
    String(query ?? "")
      .toLowerCase()
      .replace(/(?<=[\p{L}\p{N}])[-_]+(?=[\p{L}\p{N}])/gu, " ")
      // A dot run is matched from its first dot only, so a long run is scanned once.
      .replace(/[,;!?]+|(?<!\.)\.+(?=\s|$)/gu, " "),
  );
}

const SNIPPET_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "about",
  "how",
  "news",
  "latest",
  "today",
  "current",
  "recent",
]);

function queryTerms(query) {
  return [
    ...new Set(
      collapse(query)
        .toLowerCase()
        .split(/[^\p{L}\p{N}\\]+/u)
        .filter((term) => term.length >= 3 && !SNIPPET_STOPWORDS.has(term)),
    ),
  ];
}

/**
 * A search backend that returns the whole page as the "snippet" (Ollama does)
 * starts it with the site's boilerplate. Show the passage that actually
 * mentions what was searched for instead.
 */
function bestSnippet(text, queryOrTerms, max = MAX_SNIPPET_CHARS) {
  const plain = collapse(
    String(text ?? "")
      .replace(/\{%[^%]*%\}/g, " ")
      .replace(/!?\[([^[\]]*)\]\((?:[^()[\]]|\([^()[\]]*\))*\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, ""),
  );
  if (plain.length <= max) return plain;
  const terms = Array.isArray(queryOrTerms)
    ? queryOrTerms
    : queryTerms(queryOrTerms);
  const sentences = plain.split(/(?<=[.!?])\s+/);
  let best = 0;
  let bestScore = 0;
  sentences.forEach((sentence, index) => {
    const lower = sentence.toLowerCase();
    const score = terms.filter((term) => lower.includes(term)).length;
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  });
  return clip(sentences.slice(best).join(" "), max);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/**
 * The SearXNG API lives at `<instance>/search`. People paste the address of a
 * results page as often as the instance root, so both are accepted.
 */
function normalizeSearxngBaseUrl(raw) {
  const norm = normalizeInstanceBaseUrl(raw, /\/search\/?$/);
  if (!norm && typeof raw === "string" && raw.trim()) {
    throw settingsError("The SearXNG URL is not a valid URL.");
  }
  return norm;
}

/**
 * A self-hosted Firecrawl's API lives at `<instance>/v2`. The address is
 * accepted with or without the version path.
 */
function normalizeFirecrawlBaseUrl(raw) {
  const norm = normalizeInstanceBaseUrl(raw, /\/v[12](\/.*)?$/);
  if (!norm && typeof raw === "string" && raw.trim()) {
    throw settingsError("The Firecrawl URL is not a valid URL.");
  }
  return norm;
}

function normalizeMcpOptions(raw = {}) {
  const rawHeaders = Array.isArray(raw?.headers) ? raw.headers : [];
  const headers = rawHeaders
    .filter(
      (h) =>
        h &&
        typeof h === "object" &&
        typeof h.key === "string" &&
        h.key.trim() &&
        typeof h.value === "string",
    )
    .map((h) => ({
      key: h.key.trim().replace(/[\r\n]+/g, ""),
      value: h.value.trim().replace(/[\r\n]+/g, ""),
    }))
    .filter((h) => h.key.length > 0);
  const bearerToken =
    typeof raw?.bearerToken === "string" && raw.bearerToken.trim()
      ? raw.bearerToken.trim()
      : typeof raw?.apiKey === "string" && raw.apiKey.trim()
        ? raw.apiKey.trim()
        : undefined;
  return withoutUndefined({
    bearerToken,
    headers: headers.length > 0 ? headers : undefined,
    searchTool: optionalText(raw?.searchTool),
    readTool: optionalText(raw?.readTool),
    maxResults: clampedInt(raw?.maxResults, 1, MCP_MAX_RESULTS_LIMIT),
    timeoutSeconds: clampedInt(raw?.timeoutSeconds, 1, 120),
  });
}

// A cache limit from the client: at least min, or the default when not a number
function clampCacheParam(value, min, defaultValue) {
  const num =
    typeof value === "string"
      ? parseInt(value, 10)
      : typeof value === "number"
        ? value
        : null;
  if (num === null || Number.isNaN(num)) return defaultValue;
  return Math.max(min, num);
}

function optionalChoice(value, choices) {
  return choices.includes(value) ? value : undefined;
}

function optionalFlag(value) {
  return typeof value === "boolean" ? value : undefined;
}

function optionalText(value, pattern, max = 200) {
  const text = typeof value === "string" ? value.trim() : "";
  return text && text.length <= max && (!pattern || pattern.test(text))
    ? text
    : undefined;
}

/** "https://www.arxiv.org/abs" and "arxiv.org" both name the domain arxiv.org. */
function domainList(value, max = 50) {
  if (!Array.isArray(value)) return undefined;
  const domains = new Set();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const domain = normalizeDomain(entry);
    if (domain) domains.add(domain);
    if (domains.size >= max) break;
  }
  return domains.size > 0 ? [...domains] : undefined;
}

function optionalDay(value) {
  return optionalText(value, /^\d{4}-\d{2}-\d{2}$/);
}

/** A from and to date. A range that ends before it starts is dropped. */
function dayRange(from, to) {
  const start = optionalDay(from);
  const end = optionalDay(to);
  return start && end && start > end ? [undefined, undefined] : [start, end];
}

/** The entries of a list that are one of the choices, without duplicates. */
function choiceList(value, choices) {
  const chosen = Array.isArray(value)
    ? [...new Set(value)].filter((entry) => choices.includes(entry))
    : [];
  return chosen.length > 0 ? chosen : undefined;
}

function withoutUndefined(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined),
  );
}

function objectOrEmpty(value) {
  return value && typeof value === "object" ? value : {};
}

function clampedInt(value, min, max) {
  return Number.isInteger(value)
    ? Math.min(max, Math.max(min, value))
    : undefined;
}

/**
 * The WebSearchAPI.ai request options a user chose, keeping only valid values.
 * An option left out is left to the API's own default.
 */
function normalizeWebsearchapiOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawScrape = objectOrEmpty(raw?.scrape);
  const timeout = clampedInt(rawScrape.timeout, 5, 120);
  const premiumProxy = optionalFlag(rawScrape.premiumProxy);
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, WEBSEARCHAPI_MAX_RESULTS),
    country: optionalText(rawSearch.country, /^[a-z]{2}$/i)?.toLowerCase(),
    language: optionalText(rawSearch.language, /^[a-z]{2}$/i)?.toLowerCase(),
    sortBy: optionalChoice(rawSearch.sortBy, ["relevance", "date"]),
    safeSearch: optionalFlag(rawSearch.safeSearch),
    includeDomains: domainList(rawSearch.includeDomains),
    excludeDomains: domainList(rawSearch.excludeDomains),
    includeContent: optionalFlag(rawSearch.includeContent),
    contentLength: optionalChoice(
      rawSearch.contentLength,
      WEBSEARCHAPI_LENGTHS,
    ),
    includeAnswer: optionalFlag(rawSearch.includeAnswer),
    answerLength: optionalChoice(rawSearch.answerLength, WEBSEARCHAPI_LENGTHS),
    timeframe: optionalChoice(rawSearch.timeframe, [
      "hour",
      ...RECENCY_VALUES,
    ]),
    siteSearch: domainList([rawSearch.siteSearch], 1)?.[0],
    exactTerms: optionalText(rawSearch.exactTerms),
    excludeTerms: optionalText(rawSearch.excludeTerms),
    fileType: optionalText(
      rawSearch.fileType,
      /^[a-z0-9]{1,10}$/i,
    )?.toLowerCase(),
  });
  const scrape = withoutUndefined({
    method: optionalChoice(rawScrape.method, WEBSEARCHAPI_METHODS),
    engine: optionalChoice(rawScrape.engine, WEBSEARCHAPI_ENGINES),
    timeout,
    waitForSelector: optionalText(rawScrape.waitForSelector, null, 500),
    waitUntil: optionalChoice(rawScrape.waitUntil, WEBSEARCHAPI_WAIT_UNTIL),
    waitMs: clampedInt(rawScrape.waitMs, 0, 35_000),
    blockResources: optionalFlag(rawScrape.blockResources),
    device: optionalChoice(rawScrape.device, ["desktop", "mobile", "tablet"]),
    premiumProxy,
    // Refused without the premium proxy
    proxyRegion: premiumProxy
      ? optionalChoice(rawScrape.proxyRegion, WEBSEARCHAPI_REGIONS)
      : undefined,
    tokenBudget: clampedInt(rawScrape.tokenBudget, 100, 1_000_000),
    retainImages: optionalChoice(rawScrape.retainImages, ["all", "none"]),
    targetSelector: optionalText(rawScrape.targetSelector, null, 500),
    removeSelector: optionalText(rawScrape.removeSelector, null, 500),
    respondWith: optionalChoice(rawScrape.respondWith, [
      "default",
      "readerlm-v2",
    ]),
    proxy: optionalText(rawScrape.proxy, /^[a-z]{2}$/i)?.toLowerCase(),
    locale: optionalText(rawScrape.locale, /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i),
    withGeneratedAlt: optionalFlag(rawScrape.withGeneratedAlt),
    withIframe: optionalFlag(rawScrape.withIframe),
    withShadowDom: optionalFlag(rawScrape.withShadowDom),
    noCache: optionalFlag(rawScrape.noCache),
    dnt: optionalFlag(rawScrape.dnt),
  });
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(scrape).length > 0 ? { scrape } : {}),
  };
}

/**
 * The Tavily request options a user chose, keeping only valid values and
 * dropping combinations the API refuses. An option left out is left to the
 * API's own default.
 */
function normalizeTavilyOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawExtract = objectOrEmpty(raw?.extract);
  const depth = optionalChoice(rawSearch.searchDepth, TAVILY_DEPTHS);
  const quick = depth === "fast" || depth === "ultra-fast";
  const topic = optionalChoice(rawSearch.topic, TAVILY_TOPICS);
  const includeDomains = domainList(rawSearch.includeDomains, 300);
  const language = optionalText(
    rawSearch.language,
    /^[a-z][a-z -]{1,30}$/i,
  )?.toLowerCase();
  const [startDate, endDate] = dayRange(
    rawSearch.startDate,
    rawSearch.endDate,
  );
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, TAVILY_MAX_RESULTS),
    searchDepth: depth,
    // Snippets come as one summary per page at ultra-fast
    chunksPerSource:
      depth !== "ultra-fast"
        ? clampedInt(rawSearch.chunksPerSource, 1, 3)
        : undefined,
    topic,
    timeRange: optionalChoice(rawSearch.timeRange, RECENCY_VALUES),
    startDate,
    endDate,
    maxAgeHours: clampedInt(rawSearch.maxAgeHours, -1, 720),
    includePublishedDate: optionalFlag(rawSearch.includePublishedDate),
    filterByPublishedDate: optionalFlag(rawSearch.filterByPublishedDate),
    includeAnswer: optionalChoice(rawSearch.includeAnswer, [
      "basic",
      "advanced",
    ]),
    includeRawContent: optionalChoice(rawSearch.includeRawContent, [
      "markdown",
      "text",
    ]),
    includeDomains,
    excludeDomains: domainList(rawSearch.excludeDomains, 150),
    includeDomainsMode: includeDomains
      ? optionalChoice(rawSearch.includeDomainsMode, ["restrict", "prefer"])
      : undefined,
    // Tavily boosts a country only for general searches
    country:
      !topic || topic === "general"
        ? optionalText(rawSearch.country, /^[a-z][a-z ]{1,40}$/i)?.toLowerCase()
        : undefined,
    language,
    filterByLanguage: language
      ? optionalFlag(rawSearch.filterByLanguage)
      : undefined,
    autoParameters: optionalFlag(rawSearch.autoParameters),
    exactMatch: optionalFlag(rawSearch.exactMatch),
    safeSearch: quick ? undefined : optionalFlag(rawSearch.safeSearch),
  });
  const extract = withoutUndefined({
    extractDepth: optionalChoice(rawExtract.extractDepth, [
      "basic",
      "advanced",
    ]),
    format: optionalChoice(rawExtract.format, ["markdown", "text"]),
    includePublishedDate: optionalFlag(rawExtract.includePublishedDate),
    timeout:
      typeof rawExtract.timeout === "number" &&
      Number.isFinite(rawExtract.timeout)
        ? Math.min(60, Math.max(1, rawExtract.timeout))
        : undefined,
  });
  const projectId = optionalText(raw?.projectId, /^[\x21-\x7e]+$/);
  return {
    ...(projectId ? { projectId } : {}),
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(extract).length > 0 ? { extract } : {}),
  };
}

/** HTML tags or selectors, such as "article" or ".sidebar". */
function selectorList(value, max = 50) {
  if (!Array.isArray(value)) return undefined;
  const selectors = [
    ...new Set(
      value
        .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
        .filter((entry) => entry && entry.length <= 200),
    ),
  ].slice(0, max);
  return selectors.length > 0 ? selectors : undefined;
}

/**
 * The Firecrawl request options a user chose, keeping only valid values and
 * dropping combinations the API refuses. An option left out is left to the
 * API's own default. Proxies are a Firecrawl Cloud service, so a self-hosted
 * instance is never asked for one.
 */
function normalizeFirecrawlOptions(raw = {}, { cloud = true } = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawScrape = objectOrEmpty(raw?.scrape);
  const timeout = (value) => clampedInt(value, 1000, 300_000);
  const cloudFlag = (value) => (cloud ? optionalFlag(value) : undefined);
  const allCategories = choiceList(rawSearch.categories, FIRECRAWL_CATEGORIES);
  const loneCategory = allCategories?.find((category) =>
    FIRECRAWL_LONE_CATEGORIES.includes(category),
  );
  const [startDate, endDate] = dayRange(
    rawSearch.startDate,
    rawSearch.endDate,
  );
  // Firecrawl refuses a date range next to its time range parameter, which
  // also carries the sort order
  const hasRange = Boolean(startDate || endDate);
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, FIRECRAWL_MAX_RESULTS),
    categories: loneCategory ? [loneCategory] : allCategories,
    startDate,
    endDate,
    timeRange: hasRange
      ? undefined
      : optionalChoice(rawSearch.timeRange, FIRECRAWL_TIME_RANGES),
    sortByDate: hasRange ? undefined : optionalFlag(rawSearch.sortByDate),
    includeDomains: domainList(rawSearch.includeDomains),
    excludeDomains: domainList(rawSearch.excludeDomains),
    country: optionalText(rawSearch.country, /^[a-z]{2}$/i)?.toUpperCase(),
    location: optionalText(rawSearch.location),
    safeSearch: optionalFlag(rawSearch.safeSearch),
    scrapeResults: optionalFlag(rawSearch.scrapeResults),
    timeout: timeout(rawSearch.timeout),
    sources: choiceList(rawSearch.sources, FIRECRAWL_SOURCES),
    highlights: optionalFlag(rawSearch.highlights),
    // Newer than what a self-hosted release may accept
    highlightCharacters:
      cloud && rawSearch.highlights !== false
        ? clampedInt(rawSearch.highlightCharacters, 100, 20_000)
        : undefined,
    ignoreInvalidUrls: cloudFlag(rawSearch.ignoreInvalidUrls),
    retention: cloud
      ? optionalChoice(rawSearch.retention, FIRECRAWL_RETENTION)
      : undefined,
  });
  const languages = Array.isArray(rawScrape.languages)
    ? [
        ...new Set(
          rawScrape.languages
            .map((language) =>
              optionalText(language, /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i),
            )
            .filter(Boolean),
        ),
      ].slice(0, 10)
    : [];
  const scrape = withoutUndefined({
    onlyMainContent: optionalFlag(rawScrape.onlyMainContent),
    onlyCleanContent: optionalFlag(rawScrape.onlyCleanContent),
    maxAge: Number.isInteger(rawScrape.maxAge)
      ? Math.max(0, rawScrape.maxAge)
      : undefined,
    pdfMode: optionalChoice(rawScrape.pdfMode, FIRECRAWL_PDF_MODES),
    pdfMaxPages: clampedInt(rawScrape.pdfMaxPages, 1, 10_000),
    country: optionalText(rawScrape.country, /^[a-z]{2}$/i)?.toUpperCase(),
    languages: languages.length > 0 ? languages : undefined,
    includeTags: selectorList(rawScrape.includeTags),
    excludeTags: selectorList(rawScrape.excludeTags),
    waitFor: clampedInt(rawScrape.waitFor, 0, 60_000),
    timeout: timeout(rawScrape.timeout),
    mobile: optionalFlag(rawScrape.mobile),
    blockAds: optionalFlag(rawScrape.blockAds),
    proxy: cloud
      ? optionalChoice(rawScrape.proxy, FIRECRAWL_PROXIES)
      : undefined,
    zeroDataRetention: cloudFlag(rawScrape.zeroDataRetention),
    includeLinks: cloudFlag(rawScrape.includeLinks),
    includeImages: cloudFlag(rawScrape.includeImages),
    includeFrames: cloud
      ? optionalChoice(rawScrape.includeFrames, ["auto", "all"])
      : undefined,
    dismissCookies: cloudFlag(rawScrape.dismissCookies),
    dismissPopups: cloudFlag(rawScrape.dismissPopups),
    storeInCache: cloudFlag(rawScrape.storeInCache),
    lockdown: cloudFlag(rawScrape.lockdown),
    checkPromptInjection: cloudFlag(rawScrape.checkPromptInjection),
    redactPII: cloudFlag(rawScrape.redactPII),
  });
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(scrape).length > 0 ? { scrape } : {}),
  };
}

/**
 * The Jina request options a user chose, keeping only valid values. An option
 * left out is left to the API's own default. Reader options travel as HTTP
 * headers, so their text must be printable ASCII.
 */
function normalizeJinaOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawRead = objectOrEmpty(raw?.read);
  const headerText = (value) => optionalText(value, /^[\x20-\x7e]+$/, 500);
  const country = optionalText(rawSearch.country)?.toLowerCase();
  const language = optionalText(rawSearch.language)?.toLowerCase();
  const respondWith = optionalChoice(rawRead.respondWith, ["readerlm-v2"]);
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, JINA_MAX_RESULTS),
    includeContent: optionalFlag(rawSearch.includeContent),
    type: optionalChoice(rawSearch.type, ["news"]),
    country: JINA_COUNTRIES.has(country) ? country : undefined,
    language: JINA_LANGUAGES.get(language),
    location: optionalText(rawSearch.location),
    includeDomains: domainList(rawSearch.includeDomains),
    provider: optionalChoice(rawSearch.provider, JINA_PROVIDERS),
    fallback: optionalFlag(rawSearch.fallback),
    fileType: optionalText(
      rawSearch.fileType,
      /^[a-z0-9]{1,10}$/i,
    )?.toLowerCase(),
  });
  const read = withoutUndefined({
    engine: optionalChoice(rawRead.engine, JINA_ENGINES),
    timeout: clampedInt(rawRead.timeout, 1, 180),
    targetSelector: headerText(rawRead.targetSelector),
    removeSelector: headerText(rawRead.removeSelector),
    retainImages: optionalChoice(rawRead.retainImages, ["none", "alt"]),
    // Jina ignores it once X-Respond-With is set
    withGeneratedAlt: respondWith
      ? undefined
      : optionalFlag(rawRead.withGeneratedAlt),
    withIframe: optionalFlag(rawRead.withIframe),
    withShadowDom: optionalFlag(rawRead.withShadowDom),
    respondWith,
    proxy: optionalText(
      rawRead.proxy,
      /^(auto|none|[a-z]{2})$/i,
    )?.toLowerCase(),
    locale: optionalText(rawRead.locale, /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i),
    noCache: optionalFlag(rawRead.noCache),
    dnt: optionalFlag(rawRead.dnt),
    tokenBudget: Number.isInteger(rawRead.tokenBudget)
      ? Math.max(1, rawRead.tokenBudget)
      : undefined,
    maxTokens: Number.isInteger(rawRead.maxTokens)
      ? Math.max(1, rawRead.maxTokens)
      : undefined,
    preset: optionalChoice(rawRead.preset, JINA_PRESETS),
    respondTiming: optionalChoice(rawRead.respondTiming, JINA_TIMINGS),
    retainLinks: optionalChoice(rawRead.retainLinks, ["none", "text"]),
    retainMedia: optionalChoice(rawRead.retainMedia, ["none", "text"]),
    removeOverlay: optionalFlag(rawRead.removeOverlay),
    robotsTxt: optionalFlag(rawRead.robotsTxt),
    waitForSelector: headerText(rawRead.waitForSelector),
    cacheTolerance: Number.isInteger(rawRead.cacheTolerance)
      ? Math.max(0, rawRead.cacheTolerance)
      : undefined,
  });
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  };
}

/**
 * The LangSearch request options a user chose, keeping only valid values.
 * An option left out is left to the API's own default.
 */
function normalizeLangsearchOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search ?? raw);
  const [startDate, endDate] = dayRange(
    rawSearch.startDate,
    rawSearch.endDate,
  );
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, LANGSEARCH_MAX_RESULTS),
    // A date range takes the place of the freshness window
    freshness: startDate
      ? undefined
      : optionalChoice(rawSearch.freshness, LANGSEARCH_FRESHNESS),
    startDate,
    endDate: startDate ? endDate : undefined,
    includeDomains: domainList(rawSearch.includeDomains),
    excludeDomains: domainList(rawSearch.excludeDomains),
    highlights: optionalFlag(rawSearch.highlights),
    includeContent: optionalFlag(rawSearch.includeContent),
    maxCharacters: clampedInt(rawSearch.maxCharacters, 100, 100_000),
  });
  return Object.keys(search).length > 0 ? { search } : {};
}

/**
 * The Exa request options a user chose, keeping only valid values. Values Exa
 * has since renamed or deprecated are read as what replaced them.
 * An option left out is left to the API's own default.
 */
function normalizeExaOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawRead = objectOrEmpty(raw?.read ?? raw?.contents);

  const stringArray = (val) => {
    if (Array.isArray(val)) {
      const filtered = val
        .map((t) => (typeof t === "string" ? t.trim() : ""))
        .filter(Boolean);
      return filtered.length > 0 ? filtered : undefined;
    }
    if (typeof val === "string" && val.trim()) {
      const filtered = val
        .split(/[\n,]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      return filtered.length > 0 ? filtered : undefined;
    }
    return undefined;
  };

  /** What a page returns, for the Search and the Contents API alike. */
  const contents = (options) => {
    const legacyAge = Object.hasOwn(EXA_LIVECRAWL_MAX_AGE, options.livecrawl)
      ? EXA_LIVECRAWL_MAX_AGE[options.livecrawl]
      : undefined;
    const legacySentences = clampedInt(options.numSentences, 1, 10);
    return {
      maxCharacters: clampedInt(options.maxCharacters, 100, 1_000_000),
      includeHtmlTags: optionalFlag(options.includeHtmlTags),
      verbosity: optionalChoice(options.verbosity, EXA_VERBOSITY),
      linkStyle: optionalChoice(options.linkStyle, EXA_LINK_STYLES),
      includeSections: choiceList(options.includeSections, EXA_SECTIONS),
      excludeSections: choiceList(options.excludeSections, EXA_SECTIONS),
      highlights: optionalFlag(options.highlights),
      highlightCharacters:
        clampedInt(options.highlightCharacters, 100, 1_000_000) ??
        (legacySentences && legacySentences * EXA_CHARS_PER_SENTENCE),
      highlightsQuery: optionalText(options.highlightsQuery),
      summary: optionalFlag(options.summary),
      summaryQuery: optionalText(options.summaryQuery),
      maxAgeHours: clampedInt(options.maxAgeHours, -1, 720) ?? legacyAge,
      livecrawlTimeout: clampedInt(options.livecrawlTimeout, 1000, 90_000),
    };
  };

  const category = optionalChoice(
    EXA_RENAMED_CATEGORIES[rawSearch.category] ?? rawSearch.category,
    EXA_SEARCH_CATEGORIES,
  );
  // Exa refuses date filters for company and people pages
  const dated = category !== "company" && category !== "people";
  const type = optionalChoice(rawSearch.type, EXA_SEARCH_TYPES);
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, EXA_MAX_RESULTS),
    type,
    category,
    userLocation: optionalText(
      rawSearch.userLocation,
      /^[a-z]{2}$/i,
    )?.toUpperCase(),
    systemPrompt: type?.startsWith("deep")
      ? optionalText(rawSearch.systemPrompt, null, 2000)
      : undefined,
    includeDomains: domainList(rawSearch.includeDomains),
    excludeDomains:
      category === "people" ? undefined : domainList(rawSearch.excludeDomains),
    startPublishedDate: dated
      ? optionalText(rawSearch.startPublishedDate)
      : undefined,
    endPublishedDate: dated
      ? optionalText(rawSearch.endPublishedDate)
      : undefined,
    includeText: stringArray(rawSearch.includeText),
    excludeText: stringArray(rawSearch.excludeText),
    moderation: optionalFlag(rawSearch.moderation),
    includeContent: optionalFlag(rawSearch.includeContent),
    ...contents(rawSearch),
  });

  const read = withoutUndefined({
    fullText: optionalFlag(rawRead.fullText),
    ...contents(rawRead),
    subpages: clampedInt(rawRead.subpages, 1, 100),
    subpageTarget: optionalText(rawRead.subpageTarget),
  });

  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  };
}

/**
 * The TinyFish request options a user chose, keeping only valid values.
 * An option left out is left to the API's own default (US/en, web, page 0).
 * Date filters are mutually exclusive with recency and unsupported for
 * research_paper; invalid combos are dropped here so the API never sees a 400.
 */
function normalizeTinyfishOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const domainType = optionalChoice(
    rawSearch.domainType ?? rawSearch.domain_type,
    TINYFISH_DOMAIN_TYPES,
  );
  const isPaper = domainType === "research_paper";
  const recencyMinutes = clampedInt(rawSearch.recencyMinutes, 1, 5256000);
  const [afterDate, beforeDate] =
    !isPaper && recencyMinutes === undefined
      ? dayRange(rawSearch.afterDate, rawSearch.beforeDate)
      : [];
  let domainChars = 0;
  const fittingDomains = (list) => {
    const fitting = domainList(list)?.filter((domain) => {
      domainChars += domain.length + 1;
      return domainChars <= TINYFISH_MAX_DOMAIN_CHARS;
    });
    return fitting?.length ? fitting : undefined;
  };
  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, TINYFISH_MAX_RESULTS),
    domainType,
    location: optionalText(
      rawSearch.location ?? rawSearch.country,
      /^[A-Za-z]{2}$/,
      2,
    ),
    language: optionalText(rawSearch.language, /^[A-Za-z]{2,5}$/, 5),
    includeDomains: fittingDomains(rawSearch.includeDomains),
    excludeDomains: fittingDomains(rawSearch.excludeDomains),
    includeContent: optionalFlag(rawSearch.includeContent),
    ...(isPaper
      ? {
          pubYearMin: clampedInt(rawSearch.pubYearMin, 0, 9999),
          pubYearMax: clampedInt(rawSearch.pubYearMax, 0, 9999),
        }
      : {
          recencyMinutes,
          afterDate,
          beforeDate,
        }),
  });
  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
  };
}

/**
 * The Parallel request options a user chose, keeping only valid values.
 * An option left out is left to the API's own default.
 */
function normalizeParallelOptions(raw = {}) {
  const rawSearch = objectOrEmpty(raw?.search);
  const rawRead = objectOrEmpty(raw?.read ?? raw?.extract);

  const search = withoutUndefined({
    maxResults: clampedInt(rawSearch.maxResults, 1, PARALLEL_MAX_RESULTS),
    mode: optionalChoice(rawSearch.mode, PARALLEL_MODES),
    location: optionalText(rawSearch.location, /^[a-z]{2}$/i)?.toLowerCase(),
    includeDomains: domainList(rawSearch.includeDomains),
    excludeDomains: domainList(rawSearch.excludeDomains),
    afterDate: optionalText(rawSearch.afterDate, /^\d{4}-\d{2}-\d{2}$/),
    maxCharsTotal: Number.isInteger(rawSearch.maxCharsTotal)
      ? Math.max(1, rawSearch.maxCharsTotal)
      : undefined,
    maxAgeSeconds: Number.isInteger(rawSearch.maxAgeSeconds)
      ? Math.max(600, rawSearch.maxAgeSeconds)
      : undefined,
    timeoutSeconds: clampedInt(rawSearch.timeoutSeconds, 1, 120),
    disableCacheFallback: optionalFlag(rawSearch.disableCacheFallback),
  });

  const read = withoutUndefined({
    mode: optionalChoice(rawRead.mode, ["fast", "advanced"]),
    fullContent: optionalFlag(rawRead.fullContent),
    maxCharsPerResult: Number.isInteger(rawRead.maxCharsPerResult)
      ? Math.max(1, rawRead.maxCharsPerResult)
      : undefined,
    maxAgeSeconds: Number.isInteger(rawRead.maxAgeSeconds)
      ? Math.max(600, rawRead.maxAgeSeconds)
      : undefined,
    timeoutSeconds: clampedInt(rawRead.timeoutSeconds, 1, 120),
    disableCacheFallback: optionalFlag(rawRead.disableCacheFallback),
  });

  return {
    ...(Object.keys(search).length > 0 ? { search } : {}),
    ...(Object.keys(read).length > 0 ? { read } : {}),
  };
}

// Trimmed, non-empty keys from a provider's apiKeys list or single apiKey
function readerKeys(raw) {
  return Array.isArray(raw?.apiKeys)
    ? raw.apiKeys
        .map((k) => (typeof k === "string" ? k.trim() : ""))
        .filter(Boolean)
    : typeof raw?.apiKey === "string" && raw.apiKey.trim()
      ? [raw.apiKey.trim()]
      : [];
}

/**
 * Validates the web search settings a client sent with a run. Returns null
 * when none were sent, which leaves the web tools out of the run.
 */
export function normalizeWebSearchSettings(
  raw,
  { allowConfiguredOnly = false, trustedCacheOverrides } = {},
) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object")
    throw settingsError("Invalid web search settings.");

  // Always enforce server cache configuration (no upper caps for server owner)
  const serverCfg = Settings.aiAssist || {};
  const preferences = {
    cacheHours: clampCacheParam(
      serverCfg.cacheHours,
      0,
      WEB_SEARCH_DEFAULTS.cacheHours,
    ),
    maxCachedSearches: clampCacheParam(
      serverCfg.maxCachedSearches,
      0,
      WEB_SEARCH_DEFAULTS.maxCachedSearches,
    ),
    maxCachedPages: clampCacheParam(
      serverCfg.maxCachedPages,
      0,
      WEB_SEARCH_DEFAULTS.maxCachedPages,
    ),
  };

  // Only the resolver may supply persisted admin overrides. Client settings
  // never control these limits; malformed or out-of-range values are ignored.
  applyTrustedCacheOverrides(preferences, trustedCacheOverrides);

  if (raw.academicSearch === true) preferences.academicSearch = true;

  // Legacy single-provider format
  if (typeof raw.type === "string" && !(raw.type === "academic" && raw.providers)) {
    const type = raw.type.trim();
    if (!WEB_SEARCH_PROVIDERS.includes(type)) {
      throw settingsError(`Unknown web search provider '${type}'.`);
    }

    if (type === "searxng") {
      const baseUrl = normalizeSearxngBaseUrl(raw.baseUrl);
      if (!baseUrl)
        throw settingsError(
          "SearXNG web search needs the URL of your instance.",
        );
      validateSafeProviderBaseUrl(baseUrl);
      return {
        type: "searxng",
        baseUrl,
        ...preferences,
      };
    }

    if (type === "firecrawlSelfHosted") {
      const baseUrl = normalizeFirecrawlBaseUrl(raw.baseUrl);
      if (!baseUrl)
        throw settingsError(
          "Firecrawl web search needs the URL of your instance.",
        );
      validateSafeProviderBaseUrl(baseUrl);
      return {
        type: "firecrawlSelfHosted",
        baseUrl,
        ...normalizeFirecrawlOptions(raw, { cloud: false }),
        ...preferences,
      };
    }

    if (type === "mcp") {
      const rawUrls = Array.isArray(raw.serverUrls)
        ? raw.serverUrls
        : raw.baseUrl
          ? [raw.baseUrl]
          : [];
      const serverUrls = rawUrls
        .map((u) => (typeof u === "string" ? u.trim() : ""))
        .filter(Boolean);
      if (serverUrls.length === 0) {
        throw settingsError("MCP web search needs the URL of your endpoint.");
      }
      for (const url of serverUrls) {
        validateSafeProviderBaseUrl(url);
      }
      return {
        type: "mcp",
        serverUrls,
        ...normalizeMcpOptions(raw),
        ...preferences,
      };
    }

    const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
    if (!apiKey) {
      const label =
        type === "ollama"
          ? "Ollama"
          : type === "websearchapi"
            ? "WebSearchAPI.ai"
            : type === "tavily"
              ? "Tavily"
              : type === "firecrawl"
                ? "Firecrawl"
                : type === "jina"
                  ? "Jina AI"
                  : type === "langsearch"
                    ? "LangSearch"
                    : type === "exa"
                      ? "Exa"
                      : type === "tinyfish"
                        ? "TinyFish"
                        : type === "parallel"
                          ? "Parallel"
                          : type;
      const help =
        type === "ollama"
          ? " from https://ollama.com/settings/keys."
          : type === "parallel"
            ? " from https://parallel.ai."
            : ".";
      throw settingsError(`${label} web search needs an API key${help}`);
    }
    if (type === "parallel") {
      return {
        type: "parallel",
        apiKey,
        ...normalizeParallelOptions(raw),
        ...preferences,
      };
    }
    if (type === "tinyfish") {
      return {
        type: "tinyfish",
        apiKey,
        ...normalizeTinyfishOptions(raw),
        ...preferences,
      };
    }
    const normalizers = {
      websearchapi: normalizeWebsearchapiOptions,
      tavily: normalizeTavilyOptions,
      firecrawl: normalizeFirecrawlOptions,
      jina: normalizeJinaOptions,
      langsearch: normalizeLangsearchOptions,
      exa: normalizeExaOptions,
    };
    return {
      type,
      apiKey,
      ...(normalizers[type]?.(raw) ?? {}),
      ...(type === "ollama" && Number.isInteger(raw.maxResults)
        ? { maxResults: Math.min(OLLAMA_MAX_RESULTS, Math.max(1, raw.maxResults)) }
        : {}),
      ...preferences,
    };
  }

  // Multi-provider format
  if (raw.providers && typeof raw.providers === "object") {
    const rawOllama = raw.providers.ollama;
    const rawSearxng = raw.providers.searxng;
    const rawWebsearchapi = raw.providers.websearchapi;
    const rawTavily = raw.providers.tavily;
    const rawJina = raw.providers.jina;
    const rawFirecrawl = raw.providers.firecrawl;
    const rawFirecrawlSelfHosted = raw.providers.firecrawlSelfHosted;
    const rawLangsearch = raw.providers.langsearch;
    const rawExa = raw.providers.exa;
    const rawTinyfish = raw.providers.tinyfish;
    const rawParallel = raw.providers.parallel;
    const rawMcp = raw.providers.mcp;
    const jinaKeys = readerKeys(rawJina);
    const firecrawlKeys = readerKeys(rawFirecrawl);
    const langsearchKeys = readerKeys(rawLangsearch);
    const exaKeys = readerKeys(rawExa);
    const tinyfishKeys = readerKeys(rawTinyfish);
    const parallelKeys = readerKeys(rawParallel);

    const ollamaKeys = readerKeys(rawOllama);
    const websearchapiKeys = readerKeys(rawWebsearchapi);

    const tavilyKeys = readerKeys(rawTavily);

    const rawUrls = Array.isArray(rawSearxng?.baseUrls)
      ? rawSearxng.baseUrls
      : typeof rawSearxng?.baseUrl === "string" && rawSearxng.baseUrl.trim()
        ? [rawSearxng.baseUrl.trim()]
        : [];

    const searxngUrls = rawUrls
      .map((u) => normalizeSearxngBaseUrl(u))
      .filter(Boolean);

    // Validate safe URL for every SearXNG baseUrl
    for (const url of searxngUrls) {
      validateSafeProviderBaseUrl(url);
    }

    const firecrawlSelfHostedUrls = (
      Array.isArray(rawFirecrawlSelfHosted?.baseUrls)
        ? rawFirecrawlSelfHosted.baseUrls
        : typeof rawFirecrawlSelfHosted?.baseUrl === "string" &&
            rawFirecrawlSelfHosted.baseUrl.trim()
          ? [rawFirecrawlSelfHosted.baseUrl.trim()]
          : []
    )
      .map((u) => normalizeFirecrawlBaseUrl(u))
      .filter(Boolean);
    for (const url of firecrawlSelfHostedUrls) {
      validateSafeProviderBaseUrl(url);
    }

    const rawMcpServerUrls = Array.isArray(rawMcp?.serverUrls)
      ? rawMcp.serverUrls
      : typeof rawMcp?.baseUrl === "string" && rawMcp.baseUrl.trim()
        ? [rawMcp.baseUrl.trim()]
        : [];
    const mcpServerUrls = rawMcpServerUrls
      .map((u) => (typeof u === "string" ? u.trim() : ""))
      .filter(Boolean);
    for (const url of mcpServerUrls) {
      validateSafeProviderBaseUrl(url);
    }

    let ollamaEnabled = Boolean(rawOllama?.enabled && ollamaKeys.length > 0);
    const ollamaMaxResults = Number.isInteger(rawOllama?.maxResults)
      ? Math.min(OLLAMA_MAX_RESULTS, Math.max(1, rawOllama.maxResults))
      : undefined;
    let searxngEnabled = Boolean(rawSearxng?.enabled && searxngUrls.length > 0);
    let websearchapiEnabled = Boolean(
      rawWebsearchapi?.enabled && websearchapiKeys.length > 0,
    );

    let tavilyEnabled = Boolean(rawTavily?.enabled && tavilyKeys.length > 0);
    let firecrawlEnabled = Boolean(
      rawFirecrawl?.enabled && firecrawlKeys.length > 0,
    );
    let firecrawlSelfHostedEnabled = Boolean(
      rawFirecrawlSelfHosted?.enabled && firecrawlSelfHostedUrls.length > 0,
    );
    let jinaEnabled = Boolean(rawJina?.enabled && jinaKeys.length > 0);
    let langsearchEnabled = Boolean(
      rawLangsearch?.enabled && langsearchKeys.length > 0,
    );
    let exaEnabled = Boolean(rawExa?.enabled && exaKeys.length > 0);
    let tinyfishEnabled = Boolean(
      rawTinyfish?.enabled && tinyfishKeys.length > 0,
    );
    let parallelEnabled = Boolean(
      rawParallel?.enabled && parallelKeys.length > 0,
    );
    let mcpEnabled = Boolean(rawMcp?.enabled && mcpServerUrls.length > 0);

    const enabledFlags = () => ({
      searxng: searxngEnabled,
      ollama: ollamaEnabled,
      websearchapi: websearchapiEnabled,
      tavily: tavilyEnabled,
      firecrawl: firecrawlEnabled,
      firecrawlSelfHosted: firecrawlSelfHostedEnabled,
      jina: jinaEnabled,
      langsearch: langsearchEnabled,
      exa: exaEnabled,
      tinyfish: tinyfishEnabled,
      parallel: parallelEnabled,
      mcp: mcpEnabled,
    });
    const anyEnabled = () => Object.values(enabledFlags()).some(Boolean);

    if (!anyEnabled()) {
      if (allowConfiguredOnly) {
        ollamaEnabled = ollamaKeys.length > 0;
        searxngEnabled = searxngUrls.length > 0;
        websearchapiEnabled = websearchapiKeys.length > 0;
        tavilyEnabled = tavilyKeys.length > 0;
        firecrawlEnabled = firecrawlKeys.length > 0;
        firecrawlSelfHostedEnabled = firecrawlSelfHostedUrls.length > 0;
        jinaEnabled = jinaKeys.length > 0;
        langsearchEnabled = langsearchKeys.length > 0;
        exaEnabled = exaKeys.length > 0;
        tinyfishEnabled = tinyfishKeys.length > 0;
        parallelEnabled = parallelKeys.length > 0;
        mcpEnabled = mcpServerUrls.length > 0;
      }
    }

    if (!anyEnabled() && !preferences.academicSearch) {
      return null;
    }

    const rotationStrategy = WEB_SEARCH_ROTATION_STRATEGIES.includes(
      raw.rotationStrategy,
    )
      ? raw.rotationStrategy
      : "round-robin";

    const primaryProvider = WEB_SEARCH_PRIMARY_PROVIDERS.includes(
      raw.primaryProvider,
    )
      ? raw.primaryProvider
      : "searxng";

    const flags = enabledFlags();
    return {
      type: WEB_SEARCH_PROVIDERS.find((name) => flags[name]) ?? "academic",
      providers: {
        ollama: {
          enabled: ollamaEnabled,
          apiKeys: ollamaKeys,
          ...(ollamaMaxResults ? { maxResults: ollamaMaxResults } : {}),
        },
        websearchapi: {
          enabled: websearchapiEnabled,
          apiKeys: websearchapiKeys,
          ...normalizeWebsearchapiOptions(rawWebsearchapi),
        },
        tavily: {
          enabled: tavilyEnabled,
          apiKeys: tavilyKeys,
          ...normalizeTavilyOptions(rawTavily),
        },
        firecrawl: {
          enabled: firecrawlEnabled,
          apiKeys: firecrawlKeys,
          ...normalizeFirecrawlOptions(rawFirecrawl),
        },
        firecrawlSelfHosted: {
          enabled: firecrawlSelfHostedEnabled,
          baseUrls: firecrawlSelfHostedUrls,
          ...normalizeFirecrawlOptions(rawFirecrawlSelfHosted, {
            cloud: false,
          }),
        },
        jina: {
          enabled: jinaEnabled,
          apiKeys: jinaKeys,
          ...normalizeJinaOptions(rawJina),
        },
        langsearch: {
          enabled: langsearchEnabled,
          apiKeys: langsearchKeys,
          ...normalizeLangsearchOptions(rawLangsearch),
        },
        exa: {
          enabled: exaEnabled,
          apiKeys: exaKeys,
          ...normalizeExaOptions(rawExa),
        },
        tinyfish: {
          enabled: tinyfishEnabled,
          apiKeys: tinyfishKeys,
          ...normalizeTinyfishOptions(rawTinyfish),
        },
        parallel: {
          enabled: parallelEnabled,
          apiKeys: parallelKeys,
          ...normalizeParallelOptions(rawParallel),
        },
        mcp: {
          enabled: mcpEnabled,
          serverUrls: mcpServerUrls,
          ...normalizeMcpOptions(rawMcp),
        },
        searxng: {
          enabled: searxngEnabled,
          baseUrls: searxngUrls,
          ...(typeof rawSearxng?.defaultCategories === "string" &&
          rawSearxng.defaultCategories.trim()
            ? { defaultCategories: rawSearxng.defaultCategories.trim() }
            : {}),
          ...(typeof rawSearxng?.defaultLanguage === "string" &&
          rawSearxng.defaultLanguage.trim()
            ? { defaultLanguage: rawSearxng.defaultLanguage.trim() }
            : {}),
          ...withoutUndefined({
            engines: optionalText(rawSearxng?.engines, null, 500),
            timeRange: optionalChoice(rawSearxng?.timeRange, RECENCY_VALUES),
            safeSearch: optionalChoice(rawSearxng?.safeSearch, [0, 1, 2]),
          }),
        },
      },
      rotationStrategy,
      primaryProvider,
      ...preferences,
    };
  }

  throw settingsError("Invalid web search settings.");
}

export function buildEndpointPool(settings) {
  const pool = [];
  if (settings?.providers?.searxng?.enabled) {
    const urls = settings.providers.searxng.baseUrls || [];
    urls.forEach((baseUrl, index) => {
      pool.push({
        id: `searxng:${index}`,
        provider: "searxng",
        baseUrl,
        defaultCategories: settings.providers.searxng.defaultCategories,
        defaultLanguage: settings.providers.searxng.defaultLanguage,
        engines: settings.providers.searxng.engines,
        timeRange: settings.providers.searxng.timeRange,
        safeSearch: settings.providers.searxng.safeSearch,
      });
    });
  }
  if (settings?.providers?.ollama?.enabled) {
    const keys = settings.providers.ollama.apiKeys || [];
    keys.forEach((apiKey, index) => {
      pool.push({
        id: `ollama:${index}`,
        provider: "ollama",
        apiKey,
        maxResults: settings.providers.ollama.maxResults,
      });
    });
  }
  if (settings?.providers?.websearchapi?.enabled) {
    const keys = settings.providers.websearchapi.apiKeys || [];
    keys.forEach((apiKey, index) => {
      pool.push({
        id: `websearchapi:${index}`,
        provider: "websearchapi",
        apiKey,
        search: settings.providers.websearchapi.search,
        scrape: settings.providers.websearchapi.scrape,
      });
    });
  }
  if (settings?.providers?.tavily?.enabled) {
    const {
      apiKeys = [],
      projectId,
      search,
      extract,
    } = settings.providers.tavily;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `tavily:${index}`,
        provider: "tavily",
        apiKey,
        projectId,
        search,
        extract,
      });
    });
  }
  if (settings?.providers?.firecrawl?.enabled) {
    const { apiKeys = [], search, scrape } = settings.providers.firecrawl;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `firecrawl:${index}`,
        provider: "firecrawl",
        apiKey,
        search,
        scrape,
      });
    });
  }
  if (settings?.providers?.firecrawlSelfHosted?.enabled) {
    const {
      baseUrls = [],
      search,
      scrape,
    } = settings.providers.firecrawlSelfHosted;
    baseUrls.forEach((baseUrl, index) => {
      pool.push({
        id: `firecrawlSelfHosted:${index}`,
        provider: "firecrawlSelfHosted",
        baseUrl,
        search,
        scrape,
      });
    });
  }
  if (settings?.providers?.jina?.enabled) {
    const { apiKeys = [], search, read } = settings.providers.jina;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `jina:${index}`,
        provider: "jina",
        apiKey,
        search,
        read,
      });
    });
  }
  if (settings?.providers?.langsearch?.enabled) {
    const { apiKeys = [], search } = settings.providers.langsearch;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `langsearch:${index}`,
        provider: "langsearch",
        apiKey,
        search,
      });
    });
  }
  if (settings?.providers?.exa?.enabled) {
    const { apiKeys = [], search, read } = settings.providers.exa;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `exa:${index}`,
        provider: "exa",
        apiKey,
        search,
        read,
      });
    });
  }
  if (settings?.providers?.tinyfish?.enabled) {
    const { apiKeys = [], search } = settings.providers.tinyfish;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `tinyfish:${index}`,
        provider: "tinyfish",
        apiKey,
        search,
      });
    });
  }
  if (settings?.providers?.parallel?.enabled) {
    const { apiKeys = [], search, read } = settings.providers.parallel;
    apiKeys.forEach((apiKey, index) => {
      pool.push({
        id: `parallel:${index}`,
        provider: "parallel",
        apiKey,
        search,
        read,
      });
    });
  }
  if (settings?.providers?.mcp?.enabled) {
    const {
      serverUrls = [],
      bearerToken,
      headers,
      searchTool,
      readTool,
      maxResults,
      timeoutSeconds,
    } = settings.providers.mcp;
    serverUrls.forEach((baseUrl, index) => {
      pool.push({
        id: `mcp:${index}`,
        provider: "mcp",
        baseUrl,
        ...withoutUndefined({
          searchTool,
          readTool,
          maxResults,
          timeoutSeconds,
        }),
        ...(bearerToken ? { bearerToken } : {}),
        ...(headers ? { headers } : {}),
      });
    });
  }
  if (pool.length === 0) {
    if (settings?.type === "searxng" && settings.baseUrl) {
      pool.push({
        id: "searxng:0",
        provider: "searxng",
        baseUrl: settings.baseUrl,
      });
    } else if (settings?.type === "firecrawlSelfHosted" && settings.baseUrl) {
      pool.push({
        id: "firecrawlSelfHosted:0",
        provider: "firecrawlSelfHosted",
        baseUrl: settings.baseUrl,
        ...(settings.search ? { search: settings.search } : {}),
        ...(settings.scrape ? { scrape: settings.scrape } : {}),
      });
    } else if (
      settings?.type === "mcp" &&
      (settings.baseUrl ||
        (Array.isArray(settings.serverUrls) && settings.serverUrls.length > 0))
    ) {
      const urls = settings.baseUrl ? [settings.baseUrl] : settings.serverUrls;
      urls.forEach((baseUrl, index) => {
        pool.push({
          id: `mcp:${index}`,
          provider: "mcp",
          baseUrl,
          ...(settings.bearerToken
            ? { bearerToken: settings.bearerToken }
            : {}),
          ...(settings.headers ? { headers: settings.headers } : {}),
        });
      });
    } else if (
      settings?.type &&
      settings.apiKey &&
      SEARCH_PROVIDERS.has(settings.type)
    ) {
      pool.push({
        id: `${settings.type}:0`,
        provider: settings.type,
        apiKey: settings.apiKey,
        ...(settings.baseUrl ? { baseUrl: settings.baseUrl } : {}),
        ...(settings.search ? { search: settings.search } : {}),
        ...(settings.read ? { read: settings.read } : {}),
        ...(settings.scrape ? { scrape: settings.scrape } : {}),
        ...(settings.extract ? { extract: settings.extract } : {}),
        ...(settings.projectId ? { projectId: settings.projectId } : {}),
        ...(settings.maxResults ? { maxResults: settings.maxResults } : {}),
      });
    }
  }
  return pool;
}

// ---------------------------------------------------------------------------
// Tool specs
// ---------------------------------------------------------------------------

/**
 * The model says what it wants and nothing else. How to get it (categories,
 * language, safe search, result counts, caching) is the user's backend
 * settings, so every provider is offered the same small schema.
 */
const WEB_SEARCH_SPEC = {
  name: "web_search",
  description:
    "Search the web for facts that may have changed, or for sources you cannot name, such as a package's current options, a recent change to LaTeX, or a paper to cite. Skip it for general knowledge, explanations, brainstorming and writing that needs no sources: answer those directly. Returns the top results, each numbered as a source [n] to cite by that number, with title, URL, publication date when known and a snippet. A snippet is a pointer: read the page with web_fetch before relying on a detail. Write one focused query; a URL the user gave is read with web_fetch directly.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          'What to search for, in the words a page answering it would use. One topic per query, a few words long. Include the year for time-sensitive questions, e.g. "Vietnam president 2026" or "siunitx range-phrase option".',
      },
    },
    required: ["query"],
  },
};

/**
 * A model reads on only when the result makes reading on look necessary and
 * cheap, so the description says plainly that one page is not the document,
 * and how page and find get to the rest.
 */
const WEB_FETCH_SPEC = {
  name: "web_fetch",
  description: [
    "Read a web page, PDF or text file as Markdown.",
    'Long documents are split into pages of a few thousand tokens and you get ONE page per call. Each result starts with a status line: "Page 1 of 4", how many tokens the other pages hold, and which pages are still unread. Page 1 of a long document also lists its sections with the page each starts on.',
    "One page is not the whole document. If the answer is not on the page you got, never conclude the document lacks it while pages are unread: fetch the page the section list points to (page), search the whole document (find), or read the next page.",
    "Use find to jump straight to a command, option, error message or phrase anywhere in the document; it returns the most relevant passages with their page and section, and how many passages match in total. Use page to read a section in full.",
    "Further calls on a URL you already read are usually served from cache, so they are cheap: call several pages or finds of one document in parallel when you need them.",
    "A page that blocks automated readers is retried through other routes automatically. The result keeps its source number [n] for citing.",
  ].join(" "),
  parameters: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description:
          "The http or https URL to read: one from a search result, the user or the project. Use the same URL to read further pages of a document.",
      },
      page: {
        type: "integer",
        minimum: 1,
        description:
          "Which page to return, from 1 (the default) to the page count the status line gives. Pages need not be read in order: jump to the page the section list or a find match points to. Ignored when find is given.",
      },
      find: {
        type: "string",
        description:
          'Search the whole document instead of returning one page: a command, option, error text, or a few distinctive words, e.g. "\\qty" or "range-phrase". Case, Markdown formatting and hyphens versus spaces do not matter. When no passage has the exact phrase, passages with all or most of its words come back, marked as such. Separate alternatives or synonyms with " | ", e.g. "range-phrase | range-units". No match does not prove absence: try other words or read the pages.',
      },
    },
    required: ["url"],
  },
};

export const WEB_TOOL_SPECS = [WEB_SEARCH_SPEC, WEB_FETCH_SPEC];

/** Added to a search this conversation already ran, to push a new angle. */
export const REPEATED_SEARCH_NOTICE =
  "You already ran this search. Use these results or try a different angle.";

/**
 * The most one user's cached pages take on the data volume, least recently
 * used out first. A page counts two bytes a character, so this holds sixteen
 * of the longest documents or thousands of ordinary pages.
 */
const MAX_DOCUMENT_CACHE_BYTES = 1024 * 1024 * 1024;

/**
 * A user's search and page caches, at the limits the user set. They live in
 * SQLite on the data volume (see web-fetch/cache-store.mjs).
 */
export function getOwnerCaches(
  owner = "default",
  {
    maxCachedSearches = WEB_SEARCH_DEFAULTS.maxCachedSearches,
    maxCachedPages = WEB_SEARCH_DEFAULTS.maxCachedPages,
  } = {},
) {
  return ownerWebCaches(owner, {
    searches: maxCachedSearches,
    pages: maxCachedPages,
    pageBytes: MAX_DOCUMENT_CACHE_BYTES,
  });
}

// ---------------------------------------------------------------------------
// Search results
// ---------------------------------------------------------------------------

/** Shorter page text is a summary, not the page, and is not kept. */
const MIN_SEARCH_PAGE_CHARS = 500;

/**
 * The whole page a search result carries, for web_fetch to read it from
 * instead of a second request. Text that reaches the provider's character
 * limit was cut there, so it is not the whole page and is left out.
 */
function searchPage(text, format, limit) {
  if (typeof text !== "string" || text.length < MIN_SEARCH_PAGE_CHARS) {
    return undefined;
  }
  if (Number(limit) > 0 && text.length >= Number(limit) * 0.95) {
    return undefined;
  }
  return { text, format };
}

function normalizeResults(list, max, query) {
  const seen = new Set();
  const results = [];
  const terms = queryTerms(query);
  for (const entry of Array.isArray(list) ? list : []) {
    const url = typeof entry?.url === "string" ? entry.url.trim() : "";
    if (!/^https?:\/\//i.test(url)) continue;
    // Engines behind one SearXNG query list the same page with and without
    // www or a trailing slash
    const key = sourceKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const published = isoDay(
      entry.publishedDate ?? entry.published_date ?? entry.pubdate,
    );
    const rawSnippet =
      entry.content ||
      entry.snippet ||
      (Array.isArray(entry.excerpts)
        ? entry.excerpts.join("\n\n")
        : entry.excerpts) ||
      "";
    results.push({
      title: clip(collapse(entry.title || url), 200),
      url,
      ...(published ? { published } : {}),
      snippet: bestSnippet(rawSnippet, terms),
      // Taken off before the results are cached or shown (see keepPages)
      ...(entry.page ? { page: entry.page } : {}),
    });
    if (results.length >= max) break;
  }
  return results;
}

/** Top search results read in the background for the next web_fetch. */
export const PREFETCH_RESULTS = 3;

/**
 * The validated web search settings from normalizeWebSearchSettings: the
 * `type` of the first enabled provider, each provider's `enabled` flag and
 * options, the rotation and primary provider, and the cache limits.
 *
 * @typedef {object} WebSearchSettings
 * @property {string} type
 * @property {Record<string, { enabled: boolean }>} providers
 * @property {string} rotationStrategy
 * @property {string} primaryProvider
 * @property {number} cacheHours
 * @property {number} maxCachedSearches
 * @property {number} maxCachedPages
 */

// Only adapters that serialize a result count into the upstream request are
// listed. New adapters must explicitly opt in.
const SEARCH_RESULT_DEFAULTS = Object.freeze({
  ollama: OLLAMA_MAX_RESULTS,
  websearchapi: WEBSEARCHAPI_MAX_RESULTS,
  tavily: TAVILY_MAX_RESULTS,
  firecrawl: FIRECRAWL_MAX_RESULTS,
  firecrawlSelfHosted: FIRECRAWL_MAX_RESULTS,
  jina: JINA_MAX_RESULTS,
  langsearch: LANGSEARCH_MAX_RESULTS,
  exa: EXA_MAX_RESULTS,
  parallel: PARALLEL_MAX_RESULTS,
});

function searchEndpointWithCount(endpoint) {
  // Exa publishes 100 as its public ceiling, not a guarantee for every mode.
  const fallback = endpoint.provider === 'exa' && endpoint.search?.type && endpoint.search.type !== 'auto'
    ? DEFAULT_RESULTS : SEARCH_RESULT_DEFAULTS[endpoint.provider];
  if (fallback === undefined) return endpoint; // No upstream count parameter.
  if (endpoint.provider === 'ollama') {
    return { ...endpoint, maxResults: endpoint.maxResults ?? fallback };
  }
  return { ...endpoint, search: { ...endpoint.search, maxResults: endpoint.search?.maxResults ?? fallback } };
}

function queryKey(query, source) {
  return source === undefined ? searchCacheText(query) : JSON.stringify([source, query.trim()]);
}

export class AiAssistWebTools {
  /**
   * @param {WebSearchSettings | null} settings
   *   Already validated by `normalizeWebSearchSettings`.
   */
  constructor(
    settings,
    {
      fetchFn = endpointFetch,
      fetchPage = fetchPublicUrl,
      cacheOwner = "default",
      browser,
      contextWindow,
      runJob,
      prefetch = 0,
      userId,
      billing = searchBilling,
      isAiEnabled = defaultIsAiEnabled,
      allowAdminEndpoint = settings === Settings.aiAssist?.serverWebSearch,
      upstreamProvider = null,
      upstreamProviders = null,
      upstreamFetchFn,
    } = {},
  ) {
    this.settings = settings;
    // Top search results read in the background, while the model reads the
    // results, so its web_fetch of one is answered at once
    this.userId = userId;
    this.billing = billing;
    this.isAiEnabled = isAiEnabled;
    const rawUpstreams = [
      ...(Array.isArray(upstreamProviders) ? upstreamProviders : []),
      ...(upstreamProvider ? [upstreamProvider] : []),
    ];
    const seenUpstreams = new Set();
    this.upstreamProviders = [];
    for (const candidate of rawUpstreams) {
      if (!isUpstreamAiSearchSupported(candidate)) continue;
      const idKey = JSON.stringify(upstreamAiSearchCacheIdentity(candidate));
      if (seenUpstreams.has(idKey)) continue;
      seenUpstreams.add(idKey);
      this.upstreamProviders.push(candidate);
    }
    this.upstreamProvider = this.upstreamProviders[0] ?? null;
    this.upstreamFetchFn =
      upstreamFetchFn ?? (fetchFn !== endpointFetch ? fetchFn : providerFetch);
    this._unsupportedUpstreams = new Set();
    // Do not start speculative outbound reads on behalf of personal accounts.
    this.prefetch = userId !== undefined ? 0 : Math.max(0, Math.floor(Number(prefetch) || 0));
    // Extraction-worker jobs, such as indexing a long document
    this.runJob = runJob;
    this.fetchFn =
      fetchFn === endpointFetch && allowAdminEndpoint
        ? serverEndpointFetch
        : fetchFn;
    this.fetchPage = fetchPage;
    this.cacheOwner = cacheOwner;
    // Pages are cut per run, for the model it serves
    this.pageChars = pageCharsFor(contextWindow);
    this.rotator = new WebRouter(settings, { cacheOwner });

    this.caches = getOwnerCaches(cacheOwner, settings);

    const effectiveBrowser =
      browser !== undefined
        ? browser
        : fetchPage !== fetchPublicUrl
          ? null
          : sharedBrowserRoute();

    this.fetcher = new WebFetcher({
      fetchPage,
      fetchFn,
      rotator: this.rotator,
      browser: effectiveBrowser,
      cache: this.caches.documents,
      cacheHours: settings.cacheHours ?? WEB_SEARCH_DEFAULTS.cacheHours,
      owner: cacheOwner,
    });

    // Every page the conversation has seen gets a number, [n], that the model
    // cites it by and the chat turns into a link. Numbers carry over from
    // earlier turns (see rememberSources), so [2] names one page throughout.
    this.sources = new Map();
    this.nextSource = 1;
    // searchCacheText(query) -> the search in flight for it
    this.pending = new Map();
    // Queries this conversation already searched, as the search cache keys them
    this.searchedQueries = new Set();
  }

  /** Whether upstream AI gateway web search is configured. */
  hasUpstreamAiSearch() {
    return this.upstreamProviders.length > 0;
  }

  /** Whether a search backend is configured; page readers alone only read pages. */
  hasWebBackend() {
    return (
      this.hasUpstreamAiSearch() ||
      this.rotator.pool.some((e) => SEARCH_PROVIDERS.has(e.provider))
    );
  }

  canSearch() {
    return this.hasWebBackend() || this.settings.academicSearch === true;
  }

  getToolSpecs() {
    if (this.settings.academicSearch) {
      return [{ ...WEB_SEARCH_SPEC, parameters: { ...WEB_SEARCH_SPEC.parameters,
        properties: { ...WEB_SEARCH_SPEC.parameters.properties, source: { type: 'string', enum: ACADEMIC_SOURCES } },
        required: this.hasWebBackend() ? ['query'] : ['query', 'source'],
      } }, WEB_FETCH_SPEC];
    }
    return this.canSearch() ? WEB_TOOL_SPECS : [WEB_FETCH_SPEC];
  }

  /** Picks up the source numbers earlier turns of the conversation handed out. */
  rememberSources(transcript) {
    for (const entry of Array.isArray(transcript) ? transcript : []) {
      for (const call of Array.isArray(entry?.toolCalls)
        ? entry.toolCalls
        : []) {
        if (
          call?.name === "web_search" &&
          typeof call.args?.query === "string" &&
          call.result &&
          typeof call.result === "object" &&
          !call.result.error &&
          !call.result.liveSearchFailed
        ) {
          const key = queryKey(call.args.query, call.args.source);
          if (key) this.searchedQueries.add(key);
        }
        const result = call?.result;
        if (!result || typeof result !== "object") continue;
        const items =
          call.name === "web_search" && Array.isArray(result.results)
            ? result.results
            : call.name === "web_fetch"
              ? [result]
              : [];
        for (const item of items) {
          if (Number.isInteger(item?.source) && typeof item.url === "string") {
            const source = this._source(item.url, item, item.source);
            if (call.name === "web_fetch") this._markRead(source, item);
          }
        }
      }
    }
  }

  _source(url, info = {}, number) {
    const key = sourceKey(url);
    let source = this.sources.get(key);
    if (!source) {
      const n =
        Number.isInteger(number) && number > 0 ? number : this.nextSource;
      source = { n, url };
      this.sources.set(key, source);
      this.nextSource = Math.max(this.nextSource, n + 1);
    }
    for (const field of ["title", "snippet", "published"]) {
      if (info[field] && !source[field]) source[field] = info[field];
    }
    return source;
  }

  /**
   * Records the page a web_fetch result showed. Pages are numbered for the
   * page size they were cut at, so a read is kept with its document's page
   * count and only counts against a document paged the same way.
   */
  _markRead(source, result) {
    if (
      !Number.isInteger(result?.page) ||
      !Number.isInteger(result?.totalPages)
    ) {
      return;
    }
    source.read ??= new Map();
    let pages = source.read.get(result.totalPages);
    if (!pages) {
      pages = new Set();
      source.read.set(result.totalPages, pages);
    }
    pages.add(result.page);
  }

  /**
   * The pages of a document paged into `totalPages` that no result has shown
   * yet: how many, and the first of them as [from, to] ranges.
   */
  _unreadPages(source, totalPages) {
    const read = source.read?.get(totalPages) ?? new Set();
    const ranges = [];
    for (let page = 1; page <= totalPages; page++) {
      if (read.has(page)) continue;
      const last = ranges[ranges.length - 1];
      if (last && last[1] === page - 1) last[1] = page;
      else if (ranges.length < MAX_UNREAD_RANGES) ranges.push([page, page]);
      else break;
    }
    return { count: totalPages - read.size, ranges };
  }

  /** Tool failures come back as `{ error }` for the model, like project tools. */
  async execute(name, args = {}, { signal, replay, source = "chat" } = {}) {
    try {
      if (name === "web_search") {
        await this._assertWebAccess();
        if (!this.canSearch()) {
          return {
            error:
              "Web search is not set up. Read pages with web_fetch instead.",
          };
        }
        const rawQuery = typeof args?.query === "string" ? args.query : "";
        if (rawQuery.length > MAX_SEARCH_QUERY_CHARS) {
          return { error: "Search query is too long. Shorten it and try again." };
        }
        const run = async () => {
          const key = queryKey(rawQuery, args.source);
          const repeated = Boolean(key) && this.searchedQueries.has(key);
          const result = await this._shared(JSON.stringify([key, source]), () =>
            this.search(args, { signal, cacheTextKey: key, source }),
          );
          if (result?.error) return result;
          if (result.liveSearchFailed) return result;
          if (key) this.searchedQueries.add(key);
          return repeated
            ? { ...result, notice: REPEATED_SEARCH_NOTICE }
            : result;
        };
        return replay ? await replay(run) : await run();
      }
      if (name === "web_fetch") return await this.fetch(args, { signal });
      return { error: `Unknown tool: ${name}` };
    } catch (err) {
      if (err instanceof SearchReceiptError) throw err;
      let error = err?.message || "The web request failed.";
      if (
        name === "web_search" &&
        !isSearchBillingFailure(err) &&
        !["aborted", "aiFeaturesDisabled"].includes(err?.code)
      ) {
        error = `${error.replace(/\.*$/, "")}. ${NO_LIVE_RESULTS_ADVICE}`;
      }
      if (name !== "web_fetch" || ["aborted", "aiFeaturesDisabled"].includes(err?.code)) {
        return { error };
      }
      return this._fetchFailure(args, error);
    }
  }

  /**
   * A page that cannot be read is not a dead end when a search already
   * returned it: hand back what the search said about it, so the model can
   * answer from that or move on to the next result.
   */
  _fetchFailure(args, error) {
    const url = typeof args?.url === "string" ? args.url.trim() : "";
    const known = url
      ? this.sources.get(
          sourceKey(/^https?:/i.test(url) ? url : `https://${url}`),
        )
      : null;
    if (!known) return { error, ...(url ? { url } : {}) };
    return {
      error: `${error} ${known.snippet ? "Its search snippet is included; rely on it only for what it states, or read another result." : "Read another result instead."}`,
      source: known.n,
      url: known.url,
      ...(known.title ? { title: known.title } : {}),
      ...(known.published ? { published: known.published } : {}),
      ...(known.snippet ? { snippet: known.snippet } : {}),
    };
  }

  /**
   * Calls that ask the same thing at the same time, as a model's parallel
   * tool calls can, share one request. Each gets its own copy of the result.
   */
  async _shared(key, run) {
    let pending = this.pending.get(key);
    if (!pending) {
      pending = run().finally(() => this.pending.delete(key));
      this.pending.set(key, pending);
    }
    return structuredClone(await pending);
  }

  /** True when the searches run on the instance's own keys (server mode). */
  _usesServerKeys() {
    return this.userId !== undefined || (Boolean(this.settings) && this.settings === Settings.aiAssist?.serverWebSearch);
  }

  async _assertAiEnabled() {
    if (!(await this.isAiEnabled(this.userId))) {
      const err = new Error("AI features are disabled for this account.");
      err.code = "aiFeaturesDisabled";
      throw err;
    }
  }

  async _assertWebAccess() {
    if (this.userId !== undefined) await this._assertAiEnabled();
  }

  _freshSearch(operation, source, model) {
    return this.userId === undefined ? operation() : this.billing.fresh(this.userId, operation, { source, model });
  }

  async _chargeCachedSearch(source) {
    if (this.userId !== undefined) await this.billing.cached(this.userId, source);
  }

  async search(args, { signal, useCache = true, cacheTextKey, source = "chat" } = {}) {
    const query = collapse(typeof args?.query === "string" ? args.query : "");
    if (!query) return { error: "web_search needs a query." };
    if (args.source !== undefined) {
      if (!this.settings.academicSearch) return { error: 'Academic search is not enabled.' };
      if (!ACADEMIC_SOURCES.includes(args.source)) return { error: 'Unknown academic source.' };
      const key = JSON.stringify(['academic', args.source, 20, query]);
      const age = (this.settings.cacheHours ?? WEB_SEARCH_DEFAULTS.cacheHours) * HOUR_MS;
      let hits = useCache && age > 0 && this.caches.searches.get(key, age);
      if (hits) await this._chargeCachedSearch(source);
      else {
        hits = await this._freshSearch(() => withinTime(SEARCH_DEADLINE_MS, signal, limited =>
          searchAcademic({ source: args.source, query, limit: 20, ...this.fetcher.adapterContext({ signal: limited }) })), source);
        if (useCache && age > 0 && hits.results.length) this.caches.searches.set(key, hits);
      }
      return { provider: args.source, query, results: hits.results.map(hit => ({ ...hit, source: this._source(hit.url, hit).n })) };
    }
    if (!this.hasWebBackend()) return { error: this.settings.academicSearch
      ? 'Choose an academic source.' : 'No eligible web search provider.' };

    const cacheKey = JSON.stringify([
      "provider-defaults-v2",
      this.hasUpstreamAiSearch()
        ? this.upstreamProviders.map(upstreamAiSearchCacheIdentity)
        : null,
      this.settings.type ?? this.settings.rotationStrategy ?? "round-robin",
      this.settings.primaryProvider ?? null,
      this.settings.baseUrl ?? "",
      this.settings.providers?.websearchapi?.search ?? null,
      this.settings.providers?.tavily?.search ?? null,
      this.settings.providers?.firecrawl?.search ?? null,
      this.settings.providers?.firecrawlSelfHosted?.search ?? null,
      this.settings.providers?.jina?.search ?? null,
      this.settings.providers?.langsearch?.search ?? null,
      this.settings.providers?.exa?.search ?? null,
      this.settings.providers?.tinyfish?.search ?? null,
      this.settings.providers?.parallel?.search ?? null,
      this.settings.providers?.ollama?.maxResults ?? null,
      this.settings.providers?.searxng?.timeRange ?? null,
      this.settings.providers?.searxng?.safeSearch ?? null,
      this.settings.providers?.searxng?.defaultCategories ?? null,
      this.settings.providers?.searxng?.defaultLanguage ?? null,
      this.settings.providers?.searxng?.engines ?? null,
      this.settings.providers?.mcp?.searchTool ?? null,
      this.settings.providers?.mcp?.maxResults ?? null,
      cacheTextKey ?? searchCacheText(query),
    ]);

    const cacheHours =
      this.settings.cacheHours ?? WEB_SEARCH_DEFAULTS.cacheHours;
    const shouldUseCache = useCache && cacheHours > 0;

    let found = shouldUseCache
      ? this.caches.searches.get(cacheKey, cacheHours * HOUR_MS)
      : null;
    // Pages this user already read that contain every word of the query
    const readPages = shouldUseCache
      ? this.caches.documents.search(query, { maxAgeMs: cacheHours * HOUR_MS })
      : [];

    let providerUsed = this.settings.type || "searxng";
    if (found) await this._chargeCachedSearch(source);
    if (found?.provider) providerUsed = found.provider;

    if (!found) {
      // The instance's own search keys are spent by whoever searches, so a
      // user who runs many searches is stopped before the keys are used
      if (this._usesServerKeys() && !serverSearchQuota.take(this.cacheOwner)) {
        throw webError(
          "The instance's web search quota for your account is used up for now. Read pages with web_fetch, or try web_search again later.",
          { kind: "network" },
        );
      }
      const errors = [];
      let zeroResultAnswer = null;
      // One limit for the whole call. A provider with another to fall back on
      // gets half of what is left, so a slow one leaves the next some time.
      const endsAt = Date.now() + SEARCH_DEADLINE_MS;
      const timeLeft = () => endsAt - Date.now();
      const timeFor = (hasNext) =>
        hasNext ? Math.ceil(timeLeft() / 2) : timeLeft();
      const searchable = (endpoint) =>
        SEARCH_PROVIDERS.has(endpoint.provider);

      if (this.hasUpstreamAiSearch()) {
        for (const [index, candidate] of this.upstreamProviders.entries()) {
          if (timeLeft() <= 0) break;
          const idKey = JSON.stringify(upstreamAiSearchCacheIdentity(candidate));
          if (this._unsupportedUpstreams.has(idKey)) continue;
          if (this.userId !== undefined) await this._assertAiEnabled();
          try {
            const hasNext =
              index < this.upstreamProviders.length - 1 ||
              this.rotator.pool.some(searchable);
            const upstream = await this._freshSearch(() => withinTime(timeFor(hasNext), signal, (limited) =>
              searchViaUpstreamAi(candidate, query, {
                signal: limited,
                fetchFn: this.upstreamFetchFn,
              })), source, candidate.model);
            const normalized = normalizeResults(
              upstream?.results,
              Infinity,
              query,
            );
            if (normalized.length > 0) {
              providerUsed = `ai:${candidate.type}`;
              found = {
                provider: providerUsed,
                results: normalized,
                ...(upstream?.answers?.length
                  ? { answers: upstream.answers }
                  : {}),
              };
              break;
            }
            zeroResultAnswer = { results: [] };
            providerUsed = `ai:${candidate.type}`;
          } catch (err) {
            if (signal?.aborted || err?.code === "aborted") throw err;
            if (isSearchBillingFailure(err)) throw err;
            if (err?.unsupported) this._unsupportedUpstreams.add(idKey);
            errors.push({
              endpoint: `ai:${candidate.type}`,
              message: scrubSecrets(err?.message || String(err), [candidate.apiKey]),
            });
          }
        }
      }

      if (!found) {
        const plan = this.rotator.plan("search");
        outer: for (const [planIndex, { provider, endpoints }] of plan.entries()) {
          for (const [keyIndex, endpoint] of endpoints.entries()) {
            if (timeLeft() <= 0) break outer;
            if (this.userId !== undefined) await this._assertAiEnabled();
            try {
              const request = searchEndpointWithCount(endpoint);
              // A hosted API's other keys are skipped when it times out
              const hasNext =
                plan.slice(planIndex + 1).some((later) => later.endpoints.some(searchable)) ||
                Boolean(endpoint.baseUrl && endpoints.slice(keyIndex + 1).some(searchable));
              let res = await this._freshSearch(() => withinTime(timeFor(hasNext), signal, (limited) =>
                this.searchEndpoint(request, query, limited)), source);

              if (res && res.results && res.results.length > 0) {
                this.rotator.success(endpoint, "search");
                providerUsed = provider;
                found = res;
                break outer;
              }

              // Provider returned zero results: record it and fall through to NEXT PROVIDER (without pausing endpoint)
              zeroResultAnswer = res || { results: [] };
              providerUsed = provider;
              break; // move to next provider in outer loop
            } catch (err) {
              if (isSearchBillingFailure(err)) throw err;
              const failure = this.rotator.failure(endpoint, err);
              errors.push({
                endpoint: endpoint.id,
                message: err?.message || String(err),
              });
              if (failure.class === "aborted") throw err;
              if (failure.skipProvider && !endpoint.baseUrl) {
                // A hosted API's outage: skip remaining keys of this provider.
                // A self-hosted instance's leaves the user's other instances.
                break;
              }
              // Key/rate error: try next key of this provider
            }
          }
        }
      }

      if (!found) {
        if (zeroResultAnswer) {
          found = zeroResultAnswer;
        } else if (readPages.length > 0) {
          // Every endpoint failed, but pages already read still answer it
          await this._chargeCachedSearch(source);
          found = { results: [], liveSearchFailed: true };
        } else {
          const tried = errors.map((e) => `[${e.endpoint}]: ${e.message}`).join("; ");
          if (timeLeft() <= 0) {
            throw webError(
              `Web search timed out after ${SEARCH_DEADLINE_MS / 1000}s: ${tried}`,
              { kind: "network" },
            );
          }
          throw webError(
            errors.length > 0
              ? `All web search endpoints failed: ${tried}`
              : "No web search endpoints available.",
          );
        }
      }

      found = {
        ...found,
        provider: providerUsed,
        results: this._keepPages(found.results, providerUsed),
      };
      if (found.results.length > 0 && shouldUseCache) {
        this.caches.searches.set(cacheKey, found);
      }
    }

    // Results this user already read: web_fetch returns them from the cache
    const held = shouldUseCache
      ? this.caches.documents.held(
          found.results.map((result) => cacheKeyFor(result.url)),
          cacheHours * HOUR_MS,
        )
      : new Set();
    // A page is listed once, even when the cache holds it under two addresses
    const listed = new Set(
      found.results.map((result) => sourceKey(result.url)),
    );
    const results = [
      ...found.results.map((result) =>
        held.has(cacheKeyFor(result.url))
          ? { ...result, cached: true }
          : result,
      ),
      ...readPages
        .filter((page) => {
          const key = sourceKey(page.url);
          if (listed.has(key)) return false;
          listed.add(key);
          return true;
        })
        .map((page) => ({
          title: clip(collapse(page.title || page.url), 200),
          url: page.url,
          ...(page.published ? { published: page.published } : {}),
          snippet: bestSnippet(page.snippet, query),
          cached: true,
        })),
    ];

    this._prefetchResults(results, signal);

    return {
      provider: providerUsed,
      query,
      results: results.map((result) => ({
        source: this._source(result.url, result).n,
        ...result,
      })),
      ...(found.answers?.length ? { answers: found.answers } : {}),
      ...(found.liveSearchFailed
        ? { liveSearchFailed: true, notice: LIVE_SEARCH_FAILED_NOTICE }
        : {}),
    };
  }

  /**
   * Keeps the whole page text a provider returned with its results, for
   * web_fetch to read a result from, and returns the results without it: the
   * search cache and the model get snippets only.
   */
  _keepPages(results, provider) {
    return results.map(({ page, ...result }) => {
      if (page) {
        keepSearchPage(this.cacheOwner, cacheKeyFor(result.url), {
          url: result.url,
          title: result.title,
          text: page.text,
          format: page.format,
          via: provider,
          ...(result.published ? { published: result.published } : {}),
        });
      }
      return result;
    });
  }

  /**
   * Starts reading the top results the cache does not hold yet. A web_fetch
   * of one joins the read in flight, or finds it done. Failures are left for
   * that web_fetch to report; the run's cancel stops them.
   */
  _prefetchResults(results, signal) {
    if (this.prefetch <= 0 || signal?.aborted) return;
    for (const result of results
      .filter((result) => !result.cached)
      .slice(0, this.prefetch)) {
      if (!readLimiter._canStart?.(this.cacheOwner, 0)) break;
      readLimiter
        .acquire(this.cacheOwner, { signal })
        .then((lease) =>
          this.fetcher
            .read(result.url, { signal })
            .finally(() => lease.release()),
        )
        .catch(() => {});
    }
  }

  async fetch(args, { signal } = {}) {
    const rawUrl = typeof args?.url === "string" ? args.url.trim() : "";
    if (!rawUrl) return { error: "web_fetch needs a url." };
    let url;
    try {
      // "ctan.org/pkg/siunitx" is a URL to anyone reading it; accept it.
      url = new URL(
        /^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`,
      );
    } catch {
      return { error: `Not a valid URL: ${rawUrl}` };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return {
        error: `Only http and https URLs can be fetched, not ${url.protocol}`,
      };
    }
    url.hash = "";

    await this._assertWebAccess();
    // Acquire first so a working-set hit cannot expire while waiting in the queue.
    const lease = await readLimiter.acquire(this.cacheOwner, { signal });
    let doc;
    let index;
    try {
      const cached = workingDocument(this.cacheOwner, cacheKeyFor(url.toString()));
      if (!cached && this.userId !== undefined) await this._assertAiEnabled();
      doc = cached || await this.fetcher.read(url.toString(), { signal });
      // A cached document serves any model: its pages are cut for this one.
      // A long document is indexed once, so paging and find stay fast at any size.
      index = await documentIndex(doc, this.pageChars, {
        runJob: this.runJob,
      });
    } finally {
      lease.release();
    }
    const source = this._source(url.toString(), doc);
    // A redirect lands on another address for the same page
    if (!this.sources.has(sourceKey(doc.url)))
      this.sources.set(sourceKey(doc.url), source);
    const pages = index.map.starts;
    const totalPages = pages.length;
    const base = {
      source: source.n,
      url: doc.url,
      ...(doc.title ? { title: doc.title } : {}),
      ...(doc.published ? { published: doc.published } : {}),
      ...(doc.modified ? { modified: doc.modified } : {}),
      ...(doc.archiveUrl
        ? {
            ...(doc.archived ? { archived: doc.archived } : {}),
            archiveUrl: doc.archiveUrl,
          }
        : {}),
      totalPages,
      // The document's length, so the model can see what reading on costs
      totalChars: doc.text.length,
      ...(doc.truncated ? { truncated: true } : {}),
      ...(doc.via ? { via: doc.via } : {}),
      ...(doc.fetchedAt ? { fetchedAt: doc.fetchedAt } : {}),
      ...(doc.partial ? { partial: true } : {}),
    };
    const outline =
      totalPages > 1 && index.map.outline.length > 0
        ? { outline: index.map.outline }
        : {};

    const find = typeof args?.find === "string" ? args.find.trim() : "";
    if (find) {
      // Passages fill at most a page, the size this model reads at once
      const found = findPassages(doc, find, {
        budget: this.pageChars,
        source: index.source,
        pages,
      });
      // Without a passage that has the exact phrase, the contents are the
      // next best way into the document
      const weak =
        found.matches.length === 0 ||
        found.matches.every((match) => match.match);
      return {
        ...base,
        find: found.term || collapse(find),
        matches: found.matches,
        totalMatches: found.total,
        ...(found.pages.length > 0 ? { matchPages: found.pages } : {}),
        ...(weak ? outline : {}),
        ...this._unreadFields(source, totalPages),
      };
    }

    const page = clampInt(args?.page, 1, Number.MAX_SAFE_INTEGER, 1);
    if (page > totalPages) {
      return {
        error: `${doc.url} has ${totalPages} page${totalPages === 1 ? "" : "s"}; there is no page ${page}. Pages run from 1 to ${totalPages}.`,
      };
    }
    const result = {
      ...base,
      page,
      content: pageText({ text: doc.text, pages, open: index.map.open }, page),
      ...(page === 1 ? outline : {}),
    };
    this._markRead(source, result);
    return { ...result, ...this._unreadFields(source, totalPages) };
  }

  /** What is still unread of a multi-page document, for the result. */
  _unreadFields(source, totalPages) {
    if (totalPages <= 1) return {};
    const unread = this._unreadPages(source, totalPages);
    return {
      unreadCount: unread.count,
      ...(unread.count > 0 ? { unreadPages: unread.ranges } : {}),
    };
  }

  async _request(
    url,
    init,
    signal,
    label,
    providerType = this.settings.type,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    return apiRequest(url, init, {
      signal,
      label,
      providerType,
      timeoutMs,
      fetchFn: this.fetchFn,
    });
  }

  async _postOllama(endpoint, payload, signal, apiKey = null) {
    const key = apiKey || this.settings.apiKey;
    return apiJson(
      `${OLLAMA_API_BASE}/${endpoint}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(payload),
      },
      {
        signal,
        label: "Ollama web search",
        providerType: "ollama",
        fetchFn: this.fetchFn,
      },
    );
  }

  async _ollamaSearch(query, signal, endpoint = null) {
    const apiKey = endpoint?.apiKey || this.settings.apiKey;
    const limit = endpoint?.maxResults ?? DEFAULT_RESULTS;
    const body = await this._postOllama(
      "web_search",
      { query, max_results: limit },
      signal,
      apiKey,
    );
    return { results: normalizeResults(body?.results, limit, query) };
  }

  async _postWebsearchapi(
    path,
    payload,
    signal,
    apiKey,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    return apiJson(
      `${WEBSEARCHAPI_BASE}/${path}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      },
      {
        signal,
        label: "WebSearchAPI.ai",
        providerType: "websearchapi",
        timeoutMs,
        fetchFn: this.fetchFn,
      },
    );
  }

  /**
   * WebSearchAPI.ai's Search API with the user's chosen options. Page content
   * is fetched only when the user turned it on (two credits a search); snippets
   * are then chosen from the page text instead of the result description.
   */
  async _websearchapiSearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;
    const body = await this._postWebsearchapi(
      "ai-search",
      {
        query,
        ...options,
        maxResults: limit,
        ...(options.includeContent ? { contentFormat: "text" } : {}),
      },
      signal,
      endpoint.apiKey,
    );
    const organic = (Array.isArray(body?.organic) ? body.organic : []).map(
      (entry) => ({
        ...entry,
        content: entry?.content || entry?.description,
        page: options.includeContent
          ? searchPage(entry?.content, "text")
          : undefined,
      }),
    );
    const answer =
      typeof body?.answer === "string" && body.answer.trim()
        ? [clip(collapse(body.answer), 500)]
        : [];
    return {
      results: normalizeResults(organic, limit, query),
      answers: answer,
    };
  }

  /**
   * Tavily's Search API with the user's chosen options. With raw content on,
   * snippets are chosen from the page text.
   */
  async _tavilySearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;
    const body = await apiJson(
      `${TAVILY_API_BASE}/search`,
      {
        method: "POST",
        headers: tavilyHeaders(endpoint),
        body: JSON.stringify(
          withoutUndefined({
            query,
            max_results: limit,
            search_depth: options.searchDepth,
            chunks_per_source: options.chunksPerSource,
            topic: options.topic,
            time_range: options.timeRange,
            start_date: options.startDate,
            end_date: options.endDate,
            max_age_hours: options.maxAgeHours,
            include_published_date: options.includePublishedDate,
            filter_by_published_date: options.filterByPublishedDate,
            include_answer: options.includeAnswer,
            include_raw_content: options.includeRawContent,
            include_domains: options.includeDomains,
            exclude_domains: options.excludeDomains,
            include_domains_mode: options.includeDomainsMode,
            country: options.country,
            language: options.language,
            filter_by_language: options.filterByLanguage,
            auto_parameters: options.autoParameters,
            exact_match: options.exactMatch,
            safe_search: options.safeSearch,
          }),
        ),
      },
      {
        signal,
        label: "Tavily",
        providerType: "tavily",
        fetchFn: this.fetchFn,
      },
    );
    const results = (Array.isArray(body?.results) ? body.results : []).map(
      (entry) => ({
        ...entry,
        content: entry?.raw_content || entry?.content,
        page: searchPage(
          entry?.raw_content,
          options.includeRawContent === "text" ? "text" : "markdown",
        ),
      }),
    );
    const answer =
      typeof body?.answer === "string" && body.answer.trim()
        ? [clip(collapse(body.answer), 500)]
        : [];
    return {
      results: normalizeResults(results, limit, query),
      answers: answer,
    };
  }

  /**
   * Firecrawl's Search API, on Firecrawl Cloud or a self-hosted instance, with
   * the user's chosen options. With page content on, snippets are chosen from
   * each result's Markdown.
   */
  async _firecrawlSearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;
    const selfHosted = endpoint.provider === "firecrawlSelfHosted";
    const label = selfHosted ? "Firecrawl (self-hosted)" : "Firecrawl";
    const tbs = [
      options.sortByDate ? "sbd:1" : null,
      options.timeRange ? `qdr:${options.timeRange[0]}` : null,
    ]
      .filter(Boolean)
      .join(",");
    // Search refuses zeroDataRetention inside its scrape options
    const scrape = { ...endpoint.scrape };
    delete scrape.zeroDataRetention;
    const request = firecrawlRequest(endpoint, "search");
    let body;
    try {
      body = await apiJson(
        request.url,
        {
          method: "POST",
          headers: request.headers,
          body: JSON.stringify(
            withoutUndefined({
              query,
              limit,
              categories: options.categories?.map((type) => ({ type })),
              tbs: tbs || undefined,
              date:
                options.startDate || options.endDate
                  ? withoutUndefined({
                      from: options.startDate,
                      to: options.endDate,
                    })
                  : undefined,
              includeDomains: options.includeDomains,
              excludeDomains: options.excludeDomains,
              country: options.country,
              location: options.location,
              safe: options.safeSearch,
              timeout: options.timeout,
              sources: options.sources,
              highlights: options.highlightCharacters
                ? { maxCharacters: options.highlightCharacters }
                : options.highlights,
              ignoreInvalidURLs: options.ignoreInvalidUrls,
              enterprise: options.retention ? [options.retention] : undefined,
              scrapeOptions: options.scrapeResults
                ? firecrawlScrapeOptions(scrape)
                : undefined,
            }),
          ),
        },
        {
          signal,
          label,
          providerType: endpoint.provider,
          timeoutMs: firecrawlTimeoutMs(options.timeout),
          fetchFn: this.fetchFn,
        },
      );
    } catch (err) {
      // A self-hosted instance with no search engine behind it fails searches
      if (selfHosted && err?.status >= 500) {
        throw webError(
          `${redactSystemDetail(err.message)} Search backend not configured on this instance.`,
          { status: err.status, hint: err.hint, kind: err.kind },
        );
      }
      throw err;
    }
    // v2 answers { data: { web: [...], news: [...] } }; older instances a plain list
    const list = Array.isArray(body?.data)
      ? body.data
      : ["web", "news"].flatMap((source) =>
          Array.isArray(body?.data?.[source]) ? body.data[source] : [],
        );
    const results = list.map((entry) => ({
      ...entry,
      title: entry?.title || entry?.metadata?.title,
      content: entry?.markdown || entry?.description || entry?.snippet,
      page: searchPage(entry?.markdown, "markdown"),
      publishedDate: entry?.date,
    }));
    // The limit applies to each source
    const max = limit * Math.max(1, options.sources?.length ?? 1);
    return { results: normalizeResults(results, max, query) };
  }

  /**
   * Jina's Search API with the user's chosen options. Without page content it
   * returns only each result's title, URL, description and date; with it, Jina
   * reads every result and snippets are chosen from the page text.
   */
  async _jinaSearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;
    const body = await apiJson(
      `${JINA_SEARCH_BASE}/`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${endpoint.apiKey}`,
          ...(options.includeContent ? {} : { "X-Respond-With": "no-content" }),
        },
        body: JSON.stringify(
          withoutUndefined({
            q: query,
            num: limit,
            type: options.type,
            gl: options.country,
            hl: options.language,
            location: options.location,
            site: options.includeDomains,
            provider: options.provider,
            fallback: options.fallback,
            filetype: options.fileType ? [options.fileType] : undefined,
          }),
        ),
      },
      {
        signal,
        label: "Jina Search",
        providerType: "jina",
        timeoutMs: options.includeContent ? jinaTimeoutMs() : REQUEST_TIMEOUT_MS,
        fetchFn: this.fetchFn,
      },
    );
    // `date` is the search engine's; publishedTime can be a Last-Modified header
    const results = (Array.isArray(body?.data) ? body.data : []).map(
      (entry) => ({
        ...entry,
        content: entry?.content || entry?.description,
        page: options.includeContent
          ? searchPage(entry?.content, "markdown")
          : undefined,
        publishedDate: entry?.date,
      }),
    );
    return { results: normalizeResults(results, limit, query) };
  }

  /**
   * LangSearch's Search API with the user's chosen options. With page content
   * on, LangSearch extracts full webpage text and snippets are chosen from it.
   */
  async _langsearchSearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;
    const payload = withoutUndefined({
      query,
      count: limit,
      freshness: options.startDate
        ? langsearchRange(options.startDate, options.endDate)
        : options.freshness,
      includeDomains: options.includeDomains,
      excludeDomains: options.excludeDomains,
      contents:
        options.includeContent || options.highlights
          ? withoutUndefined({
              text: options.includeContent
                ? options.maxCharacters
                  ? { maxCharacters: options.maxCharacters }
                  : true
                : undefined,
              highlights: options.highlights || undefined,
            })
          : undefined,
    });
    const body = await apiJson(
      `${LANGSEARCH_API_BASE}/v1/web-search`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${endpoint.apiKey}`,
        },
        body: JSON.stringify(payload),
      },
      {
        signal,
        label: "LangSearch",
        providerType: "langsearch",
        fetchFn: this.fetchFn,
      },
    );
    const rawResults =
      body?.data?.webPages?.value || body?.data?.results || body?.results || [];
    const results = rawResults.map((entry) => ({
      title: entry?.name || entry?.title,
      url: entry?.url,
      content:
        joinedText(entry?.highlights) ||
        entry?.text ||
        entry?.summary ||
        entry?.snippet ||
        entry?.description,
      page: options.includeContent
        ? searchPage(entry?.text, "text", options.maxCharacters)
        : undefined,
      publishedDate:
        entry?.datePublished || entry?.dateLastCrawled || entry?.publishedDate,
    }));
    return { results: normalizeResults(results, limit, query) };
  }

  /**
   * Exa's Search API with the user's chosen options. Snippets come from the
   * highlights or summary of a result when those are on, else its page text.
   */
  async _exaSearch(query, signal, endpoint) {
    const options = endpoint.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;

    const contents = exaContents(options, {
      text: options.includeContent === true,
    });

    const payload = withoutUndefined({
      query,
      numResults: limit,
      type: options.type,
      category: options.category,
      userLocation: options.userLocation,
      systemPrompt: options.systemPrompt,
      includeDomains: options.includeDomains,
      excludeDomains: options.excludeDomains,
      startPublishedDate: options.startPublishedDate,
      endPublishedDate: options.endPublishedDate,
      includeText: options.includeText,
      excludeText: options.excludeText,
      moderation: options.moderation,
      contents: Object.keys(contents).length > 0 ? contents : undefined,
    });

    const body = await apiJson(
      `${EXA_API_BASE}/search`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": endpoint.apiKey,
        },
        body: JSON.stringify(payload),
      },
      {
        signal,
        label: "Exa",
        providerType: "exa",
        timeoutMs: exaTimeoutMs(options.livecrawlTimeout),
        fetchFn: this.fetchFn,
      },
    );

    const rawResults = Array.isArray(body?.results) ? body.results : [];
    const results = rawResults.map((entry) => ({
      title: entry?.title,
      url: entry?.url,
      content:
        joinedText(entry?.highlights) ||
        entry?.summary ||
        entry?.text ||
        entry?.snippet ||
        entry?.description,
      // Text with HTML tags in it is not Markdown, so it is read again
      page: options.includeHtmlTags
        ? undefined
        : searchPage(entry?.text, "text", options.maxCharacters),
      publishedDate: entry?.publishedDate,
    }));
    return { results: normalizeResults(results, limit, query) };
  }

  /**
   * TinyFish Search API with the user's chosen options. Single GET on the
   * search root with X-API-Key. With page content on, each result's page comes
   * back with it; web_fetch still reads pages from this server.
   * See https://docs.tinyfish.ai/tinysearch/api/search
   */
  async _tinyfishSearch(query, signal, endpoint) {
    const options = endpoint?.search ?? {};
    const limit = options.maxResults ?? TINYFISH_MAX_RESULTS;
    const params = new URLSearchParams();
    params.set("query", query);
    if (options.domainType) params.set("domain_type", options.domainType);
    if (options.location) params.set("location", options.location);
    if (options.language) params.set("language", options.language);
    if (
      Array.isArray(options.includeDomains) &&
      options.includeDomains.length > 0
    ) {
      params.set("include_domains", options.includeDomains.join(","));
    }
    if (
      Array.isArray(options.excludeDomains) &&
      options.excludeDomains.length > 0
    ) {
      params.set("exclude_domains", options.excludeDomains.join(","));
    }
    if (options.domainType === "research_paper") {
      if (Number.isInteger(options.pubYearMin)) {
        params.set("pub_year_min", String(options.pubYearMin));
      }
      if (Number.isInteger(options.pubYearMax)) {
        params.set("pub_year_max", String(options.pubYearMax));
      }
    } else {
      if (Number.isInteger(options.recencyMinutes)) {
        params.set("recency_minutes", String(options.recencyMinutes));
      } else {
        if (options.afterDate) params.set("after_date", options.afterDate);
        if (options.beforeDate) params.set("before_date", options.beforeDate);
      }
    }
    if (options.includeContent) params.set("fetch", "{}");
    const url = `${TINYFISH_API_BASE}/?${params.toString()}`;
    const body = await apiJson(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-API-Key": endpoint.apiKey,
        },
      },
      {
        signal,
        label: "TinyFish",
        providerType: "tinyfish",
        // Reading the result pages takes longer than the search itself
        ...(options.includeContent ? { timeoutMs: jinaTimeoutMs() } : {}),
        fetchFn: this.fetchFn,
      },
    );
    const rawResults = Array.isArray(body?.results) ? body.results : [];
    const results = rawResults.map((entry) => ({
      title: entry?.title,
      url: entry?.url,
      content:
        entry?.fetch?.text ||
        entry?.snippet ||
        entry?.description ||
        entry?.text,
      page: options.includeContent
        ? searchPage(entry?.fetch?.text, "markdown")
        : undefined,
      publishedDate:
        entry?.date ||
        entry?.publishedDate ||
        entry?.published_date ||
        (Number.isInteger(entry?.year) ? String(entry.year) : undefined),
    }));
    return { results: normalizeResults(results, limit, query) };
  }

  /**
   * Parallel Search API with the user's chosen options.
   * See https://parallel.ai/products/search
   */
  async _parallelSearch(query, signal, endpoint) {
    const options = endpoint?.search ?? {};
    const limit = options.maxResults ?? DEFAULT_RESULTS;

    const advanced_settings = {
      max_results: Math.min(PARALLEL_MAX_RESULTS, Math.max(1, limit)),
    };
    if (options.location) {
      advanced_settings.location = options.location;
    }

    const source_policy = {};
    if (
      Array.isArray(options.includeDomains) &&
      options.includeDomains.length > 0
    ) {
      source_policy.include_domains = options.includeDomains;
    }
    if (
      Array.isArray(options.excludeDomains) &&
      options.excludeDomains.length > 0
    ) {
      source_policy.exclude_domains = options.excludeDomains;
    }
    if (options.afterDate) {
      source_policy.after_date = options.afterDate;
    }
    if (Object.keys(source_policy).length > 0) {
      advanced_settings.source_policy = source_policy;
    }

    const fetch_policy = {};
    if (Number.isInteger(options.maxAgeSeconds)) {
      fetch_policy.max_age_seconds = Math.max(600, options.maxAgeSeconds);
    }
    if (Number.isInteger(options.timeoutSeconds)) {
      fetch_policy.timeout_seconds = options.timeoutSeconds;
    }
    if (typeof options.disableCacheFallback === "boolean") {
      fetch_policy.disable_cache_fallback = options.disableCacheFallback;
    }
    if (Object.keys(fetch_policy).length > 0) {
      advanced_settings.fetch_policy = fetch_policy;
    }

    const q = (typeof query === "string" ? query.trim() : "") || "search";
    const payload = {
      search_queries: [q.slice(0, 200)],
      objective: q.slice(0, 5000),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(Number.isInteger(options.maxCharsTotal)
        ? { max_chars_total: options.maxCharsTotal }
        : {}),
      advanced_settings,
    };

    const timeoutMs = Number.isInteger(options.timeoutSeconds)
      ? Math.max(REQUEST_TIMEOUT_MS, (options.timeoutSeconds + 10) * 1000)
      : undefined;

    const body = await apiJson(
      `${PARALLEL_API_BASE}/v1/search`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": endpoint.apiKey,
        },
        body: JSON.stringify(payload),
      },
      {
        signal,
        label: "Parallel",
        providerType: "parallel",
        timeoutMs,
        fetchFn: this.fetchFn,
      },
    );

    const rawResults = Array.isArray(body?.results) ? body.results : [];
    const results = rawResults.map((entry) => ({
      title: entry?.title,
      url: entry?.url,
      content: Array.isArray(entry?.excerpts)
        ? entry.excerpts.join("\n\n")
        : entry?.content || entry?.snippet || "",
      publishedDate:
        entry?.publish_date || entry?.published_date || entry?.publishedDate,
    }));
    return { results: normalizeResults(results, limit, query) };
  }

  /**
   * An MCP search server, called over MCP (Streamable HTTP, or legacy SSE)
   * through its search tool. An endpoint that does not speak MCP falls back
   * to Claude Desktop 3P custom web search: POST {"q": query} as JSON,
   * expecting {"results": [{title, url, snippet}]} back.
   */
  async _mcpSearch(query, signal, endpoint) {
    try {
      const entries = await searchViaMcp(
        mcpTarget(endpoint, {
          fetchFn: this.fetchFn,
          signal,
          timeoutMs: mcpTimeoutMs(endpoint, MCP_SEARCH_TIMEOUT_MS),
        }),
        query,
      );
      return {
        results: normalizeResults(
          entries,
          endpoint?.maxResults ?? MCP_MAX_RESULTS,
          query,
        ),
      };
    } catch (err) {
      if (!isNotMcpError(err)) throw err;
    }
    return this._mcpContractSearch(query, signal, endpoint);
  }

  /** The Claude Desktop 3P custom web search contract, POST {"q": query}. */
  async _mcpContractSearch(query, signal, endpoint) {
    const res = await this._request(
      resolveDockerHostUrl(endpoint?.baseUrl),
      {
        method: "POST",
        headers: buildMcpHeaders(endpoint),
        body: JSON.stringify({ q: query }),
      },
      signal,
      "Custom web search",
      "mcp",
      mcpTimeoutMs(endpoint, MCP_SEARCH_TIMEOUT_MS),
    );
    let body;
    try {
      body = await res.json();
    } catch {
      throw webError(
        `Custom web search returned a response that is not JSON.${MCP_CONTRACT_HINT}`,
      );
    }
    if (!isMcpSearchBody(body)) {
      throw webError(
        `Custom web search response must be {"results": [{"title", "url", "snippet"}]}.${MCP_CONTRACT_HINT}`,
      );
    }
    return {
      results: normalizeResults(
        body.results,
        endpoint?.maxResults ?? MCP_MAX_RESULTS,
        query,
      ),
    };
  }

  /** Let SearXNG determine the result count. */
  async _searxngSearch(query, signal, endpoint = null) {
    const baseUrl = endpoint?.baseUrl || this.settings.baseUrl;
    const url = new URL(`${resolveDockerHostUrl(baseUrl)}/search`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    if (endpoint?.defaultCategories)
      url.searchParams.set("categories", endpoint.defaultCategories);
    if (endpoint?.engines) url.searchParams.set("engines", endpoint.engines);
    if (endpoint?.defaultLanguage)
      url.searchParams.set("language", endpoint.defaultLanguage);
    if (endpoint?.timeRange)
      url.searchParams.set("time_range", endpoint.timeRange);
    if (endpoint?.safeSearch !== undefined)
      url.searchParams.set("safesearch", String(endpoint.safeSearch));

    const res = await this._request(
      url.toString(),
      { headers: { Accept: "application/json" } },
      signal,
      "SearXNG",
      "searxng",
    );
    let body;
    try {
      body = await res.json();
    } catch {
      throw webError(
        'SearXNG did not return JSON. Add "json" to search.formats in its settings.yml.',
      );
    }
    const results = normalizeResults(body?.results, Infinity, query);
    const answers = (Array.isArray(body?.answers) ? body.answers : [])
      .map((answer) => (typeof answer === "string" ? answer : answer?.answer))
      .filter((answer) => typeof answer === "string" && answer.trim())
      .slice(0, 3)
      .map((answer) => clip(collapse(answer), 500));
    return { results, answers };
  }

  /**
   * Runs search query through a specific endpoint.
   */
  async searchEndpoint(endpoint, query = "LaTeX", signal) {
    const provider = endpoint?.provider;
    const method = SEARCH_METHODS[provider];
    if (!method) throw webError(`Unsupported search provider '${provider}'`);
    return this[method](query, signal, endpoint);
  }
}

const SEARCH_METHODS = {
  searxng: "_searxngSearch",
  websearchapi: "_websearchapiSearch",
  tavily: "_tavilySearch",
  firecrawl: "_firecrawlSearch",
  firecrawlSelfHosted: "_firecrawlSearch",
  jina: "_jinaSearch",
  langsearch: "_langsearchSearch",
  exa: "_exaSearch",
  tinyfish: "_tinyfishSearch",
  parallel: "_parallelSearch",
  mcp: "_mcpSearch",
  ollama: "_ollamaSearch",
};

/**
 * Request headers for a custom search endpoint: its own custom headers (array
 * of { key, value } or a plain object), plus its own Bearer token when none
 * of them already sets Authorization. No server-wide secret is ever added, so
 * a user-supplied URL only receives what that user configured.
 */
function buildMcpHeaders(endpoint) {
  // Keyed by lower-case name, so a custom header replaces a default one
  // rather than being sent next to it
  const headers = new Map([
    ["content-type", ["Content-Type", "application/json"]],
    ["accept", ["Accept", "application/json"]],
  ]);
  const entries = Array.isArray(endpoint?.headers)
    ? endpoint.headers.map((h) => [h?.key, h?.value])
    : Object.entries(endpoint?.headers || {});
  for (const [key, value] of entries) {
    if (typeof key === "string" && key && typeof value === "string") {
      headers.set(key.toLowerCase(), [key, value]);
    }
  }
  const token = (endpoint?.bearerToken || endpoint?.apiKey || "").trim();
  if (token && !headers.has("authorization")) {
    headers.set("authorization", [
      "Authorization",
      /^bearer\s/i.test(token) ? token : `Bearer ${token}`,
    ]);
  }
  return Object.fromEntries(headers.values());
}

/** Masks an API key or instance URL for display in diagnostic reports. */
export function maskKey(str) {
  if (!str || typeof str !== "string") return "";
  const trimmed = str.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return `${u.protocol}//${u.host}${u.pathname !== "/" ? u.pathname : ""}`;
    } catch {
      return trimmed;
    }
  }
  if (trimmed.length <= 4) {
    return "****";
  }
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

/** Maps a key-check response status to an { alive, message } verdict. */
function classifyKeyStatus(res, { authorized = [200], limits = {} } = {}) {
  if (authorized.includes(res.status)) {
    return { alive: true, message: "Authorized" };
  }
  if ([401, 403].includes(res.status)) {
    return { alive: false, message: `HTTP ${res.status}: Invalid API key` };
  }
  if (limits[res.status]) {
    return {
      alive: false,
      message: `HTTP ${res.status}: ${limits[res.status]}`,
    };
  }
  return {
    alive: res.ok,
    message: res.ok ? "Alive" : `HTTP ${res.status} response`,
  };
}

const OUT_OF_CREDITS = { 402: "Out of credits" };
// A malformed probe request still proves the key was accepted.
const AUTHORIZED_OR_REJECTED_BODY = [200, 400, 422];

/**
 * Checks if an API key / endpoint is alive and authorized without burning search query quota.
 */
export async function checkApiKeyAlive(
  provider,
  endpoint,
  { signal, fetchFn } = {},
) {
  const timeoutMs = 5000;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combinedSignal = AbortSignal.any([signal, timeout].filter(Boolean));
  const instanceProvider = ["searxng", "firecrawlSelfHosted", "mcp"].includes(
    provider,
  );
  if (instanceProvider && !endpoint?.baseUrl) {
    return { alive: false, message: "Missing instance URL" };
  }
  if (!instanceProvider && !endpoint?.apiKey) {
    return { alive: false, message: "Missing API key" };
  }
  const fetcher = fetchFn || endpointFetch;
  // Key checks read only the status, so each body is dropped at once to
  // release its connection.
  const discardBody = (res) => {
    res?.body?.cancel?.().catch(() => {});
    // A Node stream (the guarded dialer's) is drained by resuming it
    res?.body?.resume?.();
    return res;
  };
  const get = (url, headers) =>
    fetcher(url, { method: "GET", headers, signal: combinedSignal }).then(
      discardBody,
    );
  const post = (url, headers, body) =>
    fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: combinedSignal,
    }).then(discardBody);
  const bearer = { Authorization: `Bearer ${endpoint.apiKey}` };
  const baseUrl = (fallback) =>
    resolveDockerHostUrl(endpoint.baseUrl || fallback).replace(/\/+$/, "");
  // Self-hosted instances: try each health path in turn, stopping at the
  // first response that is not a 404.
  const probeInstance = async (paths) => {
    const base = baseUrl("");
    let res = null;
    let failureMessage;
    for (const path of paths) {
      res = await get(`${base}${path}`).catch((err) => {
        failureMessage = err?.message;
        return null;
      });
      if (res && res.status !== 404) break;
    }
    if (res?.ok) return { alive: true, message: "Instance alive" };
    return {
      alive: false,
      message: res
        ? `HTTP ${res.status}`
        : failureMessage || "Could not connect",
    };
  };

  try {
    switch (provider) {
      case "tavily":
        return classifyKeyStatus(
          await get(`${TAVILY_API_BASE}/usage`, bearer),
          {
            limits: {
              429: "Usage limit reached",
              432: "Usage limit reached",
              433: "Usage limit reached",
            },
          },
        );
      case "exa":
        return classifyKeyStatus(
          await get(`${EXA_API_BASE}/monitors`, {
            "x-api-key": endpoint.apiKey,
          }),
          { limits: OUT_OF_CREDITS },
        );
      case "firecrawl":
        return classifyKeyStatus(
          await get(`${FIRECRAWL_API_BASE}/v1/team/credit-usage`, bearer),
          { limits: OUT_OF_CREDITS },
        );
      case "firecrawlSelfHosted":
        return probeInstance(["/v1/health", "/health"]);
      case "searxng":
        return probeInstance(["/healthz", "/config"]);
      case "jina":
        return classifyKeyStatus(
          await post(
            `${JINA_SEARCH_BASE}/`,
            { ...bearer, "X-Respond-With": "no-content" },
            { q: "ping", num: 1 },
          ),
          { limits: OUT_OF_CREDITS },
        );
      case "websearchapi":
        return classifyKeyStatus(
          await post(`${WEBSEARCHAPI_BASE}/ai-search`, bearer, {
            query: "ping",
            maxResults: 1,
          }),
          { authorized: AUTHORIZED_OR_REJECTED_BODY, limits: OUT_OF_CREDITS },
        );
      case "langsearch":
        return classifyKeyStatus(
          await post(`${LANGSEARCH_API_BASE}/v1/web-search`, bearer, {
            count: 1,
          }),
          { authorized: AUTHORIZED_OR_REJECTED_BODY },
        );
      case "tinyfish":
        return classifyKeyStatus(
          await get(`${TINYFISH_API_BASE}/?query=`, {
            "X-API-Key": endpoint.apiKey,
          }),
          { authorized: AUTHORIZED_OR_REJECTED_BODY },
        );
      case "parallel":
        return classifyKeyStatus(
          await post(
            `${PARALLEL_API_BASE}/v1/search`,
            { "x-api-key": endpoint.apiKey },
            {},
          ),
          { authorized: AUTHORIZED_OR_REJECTED_BODY, limits: OUT_OF_CREDITS },
        );
      case "ollama":
        return classifyKeyStatus(
          await post(`${OLLAMA_API_BASE}/web_search`, bearer, {}),
          { authorized: AUTHORIZED_OR_REJECTED_BODY },
        );
      case "mcp": {
        // An MCP server is checked by its handshake and tool list
        try {
          const { hasSearch } = await probeMcpSearch(
            mcpTarget(endpoint, {
              fetchFn: fetcher,
              signal: combinedSignal,
              timeoutMs: 5000,
            }),
          );
          return hasSearch
            ? { alive: true, message: "Instance alive" }
            : {
                alive: false,
                message: "MCP server offers no search tool",
                missingTool: endpoint.searchTool || "",
              };
        } catch (err) {
          if (!isNotMcpError(err)) throw err;
        }
        // Otherwise the plain JSON contract. Its body is read, not dropped:
        // a 2xx that breaks the contract would pass the check and fail every
        // search
        let failureMessage;
        const res = await fetcher(resolveDockerHostUrl(endpoint.baseUrl), {
          method: "POST",
          headers: buildMcpHeaders(endpoint),
          body: JSON.stringify({ q: "ping" }),
          signal: combinedSignal,
        }).catch((err) => {
          failureMessage = err?.message;
          return null;
        });
        if (res?.ok) {
          const body = await res.json().catch(() => null);
          return isMcpSearchBody(body)
            ? { alive: true, message: "Instance alive" }
            : {
                alive: false,
                message: 'Response is not {"results": [...]} JSON',
              };
        }
        discardBody(res);
        if (res && [401, 403].includes(res.status)) {
          return {
            alive: false,
            message: `HTTP ${res.status}: Unauthorized / Invalid API key`,
          };
        }
        return {
          alive: false,
          message: res
            ? `HTTP ${res.status}`
            : failureMessage || "Could not connect",
        };
      }
      default:
        return { alive: false, message: `Unknown provider '${provider}'` };
    }
  } catch (err) {
    return { alive: false, message: err?.message || "Check failed" };
  }
}

function webSearchTestCancelled() {
  return new ProviderError("Web search test was cancelled", {
    code: "aborted",
    status: 499,
  });
}

/**
 * Runs deep health checks across all configured web search providers.
 * Verifies that each provider is searchable, requestable, and returns real results.
 * Tests credentials in order with a real search until one returns results;
 * the rest then only get a concurrent API key liveness check (authorized) to
 * save search quota.
 */
export async function testWebSearch(settings, { signal, fetchFn, only } = {}) {
  const tools = new AiAssistWebTools(settings, { fetchFn });

  // Group endpoints by provider
  const providerEndpointsMap = new Map();
  for (const endpoint of tools.rotator.pool) {
    if (SEARCH_PROVIDERS.has(endpoint.provider) && (!only || endpoint.provider === only)) {
      if (!providerEndpointsMap.has(endpoint.provider)) {
        providerEndpointsMap.set(endpoint.provider, []);
      }
      providerEndpointsMap.get(endpoint.provider).push(endpoint);
    }
  }

  if (providerEndpointsMap.size === 0) {
    throw new ProviderError(
      "No web search providers are configured or enabled.",
      {
        code: "invalidWebSearchSettings",
        status: 400,
      },
    );
  }

  if (signal?.aborted) throw webSearchTestCancelled();

  const overallStart = Date.now();

  // Upstream errors may echo credentials or full URLs. Preserve an HTTP
  // status when present, but never return the untrusted error text.
  const httpStatusOf = (message) => {
    const match = String(message || "").match(/\b(?:HTTP|status)\s*[:=]?\s*([1-5]\d\d)\b/i);
    return match ? Number(match[1]) : undefined;
  };
  // The dialer's words for an address this server must not connect to
  const isRefused = (message) =>
    String(message || "").includes("destination not allowed");
  // What went wrong, for the page to say in the admin's language
  const failure = (text, message, elapsed, kind, missingTool) => {
    const httpStatus = httpStatusOf(message);
    return {
      status: "dead",
      message: `${text}${httpStatus ? ` (HTTP ${httpStatus})` : ""}`,
      latencyMs: elapsed,
      ...(httpStatus ? { httpStatus } : {}),
      ...(kind === "network" ? { noAnswer: true } : {}),
      // The name is the one typed into the settings, safe to show back
      ...(missingTool === undefined ? {} : { missingTool }),
      ...(isRefused(message) ? { blocked: true } : {}),
    };
  };

  // Runs one key check and turns a thrown error into a 'dead' report;
  // cancellation is rethrown so the whole test stops.
  const runCheck = async (ep, i, check) => {
    const report = {
      index: i + 1,
      label: ep.apiKey ? `Key ${i + 1}` : `Instance ${i + 1}`,
      target: ep.apiKey ? `Key ${i + 1}` : `Instance ${i + 1}`,
    };
    const start = Date.now();
    try {
      const outcome = await check();
      return { ...report, ...outcome(Date.now() - start) };
    } catch (err) {
      if (signal?.aborted || err?.code === "aborted") throw err;
      return {
        ...report,
        ...failure(
          "Search failed",
          err?.message,
          Date.now() - start,
          err?.kind,
          err?.missingTool,
        ),
      };
    }
  };

  const searchCheck = (ep) => async () => {
    const searchRes = await tools.searchEndpoint(ep, "LaTeX", signal);
    const count = Array.isArray(searchRes?.results)
      ? searchRes.results.length
      : 0;
    return (elapsed) =>
      count > 0
        ? {
            status: "works",
            message: `Works (Searchable, ${count} result${count === 1 ? "" : "s"} in ${elapsed} ms)`,
            latencyMs: elapsed,
            resultCount: count,
          }
        : {
            status: "dead",
            message: `Die: Returned 0 search results (${elapsed} ms)`,
            latencyMs: elapsed,
            resultCount: 0,
          };
  };

  const aliveCheck = (provider, ep) => async () => {
    const aliveRes = await checkApiKeyAlive(provider, ep, {
      signal,
      fetchFn: tools.fetchFn,
    });
    return (elapsed) =>
      aliveRes.alive
        ? { status: "alive", message: "Alive", latencyMs: elapsed }
        : failure(
            "Credential check failed",
            aliveRes.message,
            elapsed,
            undefined,
            aliveRes.missingTool,
          );
  };

  // Providers are checked concurrently.
  const providerReports = await Promise.all(
    Array.from(providerEndpointsMap.entries()).map(
      async ([provider, endpoints]) => {
        const keyReports = [];
        let works = null;
        let i = 0;
        // Real searches spend quota, so run them one at a time until one works.
        for (; i < endpoints.length && !works; i++) {
          if (signal?.aborted) throw webSearchTestCancelled();
          const report = await runCheck(
            endpoints[i],
            i,
            searchCheck(endpoints[i]),
          );
          keyReports.push(report);
          if (report.status === "works") works = report;
        }
        // Liveness checks are free and independent: run the rest together.
        if (signal?.aborted) throw webSearchTestCancelled();
        const rest = endpoints.slice(i);
        keyReports.push(
          ...(await Promise.all(
            rest.map((ep, j) => runCheck(ep, i + j, aliveCheck(provider, ep))),
          )),
        );

        return {
          provider,
          searchable: Boolean(works),
          latencyMs: works?.latencyMs ?? 0,
          keys: keyReports,
          error: works
            ? undefined
            : keyReports.find((k) => k.status === "dead")?.message,
        };
      },
    ),
  );

  const firstSearchable = providerReports.find((p) => p.searchable);

  return {
    latencyMs: Date.now() - overallStart,
    anySuccess: Boolean(firstSearchable),
    providers: providerReports,
    activeEndpoints: tools.rotator.pool.length,
    provider: firstSearchable
      ? firstSearchable.provider
      : providerReports[0]?.provider || null,
    resultCount: firstSearchable
      ? (firstSearchable.keys.find((k) => k.status === "works")?.resultCount ??
        0)
      : 0,
  };
}
