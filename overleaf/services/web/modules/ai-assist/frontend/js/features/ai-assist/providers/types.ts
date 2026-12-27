import { FALLBACK_MODEL_LIMITS, resolveModelLimits } from '../../../../../shared/model-limits.mjs'
import { REASONING_EFFORTS } from '../../../../../shared/reasoning-effort.mjs'

export { REASONING_EFFORTS }

export type ProviderType = "openai" | "anthropic" | "google" | "ollama";

export type ProviderSettings = {
  supportsImages?: boolean;
  type: ProviderType;
  baseUrl: string;
  apiKey: string;
  hasApiKey?: boolean;
  slot?: "provider" | "fastProvider";
  model: string;
  modelName?: string;
  /**
   * User-supplied on purpose: the window of an arbitrary Ollama model or an
   * OpenAI-compatible endpoint cannot be detected, and guessing silently fails
   * worse than asking.
   */
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Unset leaves the choice to the provider's own default. */
  reasoningEffort?: ReasoningEffort;
  /** Editor tools can disable thinking independently of chat preferences. */
  thinking?: boolean;
};

export type ReasoningEffort = (typeof REASONING_EFFORTS)[ProviderType][number];

export type WebSearchRotationStrategy =
  | "round-robin"
  | "provider-priority"
  | "sticky";

export type WebSearchPrimaryProvider = WebSearchProviderType;

export interface McpHeader {
  key: string;
  value: string;
}

export interface McpProviderConfig {
  enabled: boolean;
  serverUrls: string[];
  bearerToken?: string;
  headers?: McpHeader[];
  /** The tools to call; unset lets the server pick the ones that fit. */
  searchTool?: string;
  readTool?: string;
  /** 1 to 50; unset keeps 10. */
  maxResults?: number;
  /** 1 to 120. */
  timeoutSeconds?: number;
}

export interface OllamaProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  /** 1 to 10; unset asks for 10. */
  maxResults?: number;
}

export type WebsearchapiLength = "short" | "medium" | "long";

/** Defaults for WebSearchAPI.ai's Search API; a missing one is the API's. */
export interface WebsearchapiSearchOptions {
  /** 1 to 100; unset asks for 100. */
  maxResults?: number;
  country?: string;
  language?: string;
  sortBy?: "relevance" | "date";
  safeSearch?: boolean;
  includeDomains?: string[];
  excludeDomains?: string[];
  includeContent?: boolean;
  contentLength?: WebsearchapiLength;
  includeAnswer?: boolean;
  answerLength?: WebsearchapiLength;
  timeframe?: "hour" | "day" | "week" | "month" | "year";
  siteSearch?: string;
  exactTerms?: string;
  excludeTerms?: string;
  fileType?: string;
}

/** How WebSearchAPI.ai's Scraper API reads pages for web_fetch. */
export interface WebsearchapiScrapeOptions {
  engine?: "direct" | "browser" | "cf-browser-rendering";
  timeout?: number;
  /** 100 to 1000000. */
  tokenBudget?: number;
  retainImages?: "all" | "none";
  targetSelector?: string;
  removeSelector?: string;
  respondWith?: "default" | "readerlm-v2";
  /** Two-letter country code. */
  proxy?: string;
  locale?: string;
  withGeneratedAlt?: boolean;
  withIframe?: boolean;
  withShadowDom?: boolean;
  noCache?: boolean;
  dnt?: boolean;
  method?: "auto" | "no-browser" | "browser";
  waitForSelector?: string;
  waitUntil?: "domcontentloaded" | "load" | "networkidle0" | "networkidle2";
  /** Milliseconds, 0 to 35000. */
  waitMs?: number;
  blockResources?: boolean;
  device?: "desktop" | "mobile" | "tablet";
  premiumProxy?: boolean;
  /** Needs premiumProxy. */
  proxyRegion?:
    | "europe"
    | "asia"
    | "africa"
    | "oceania"
    | "northamerica"
    | "southamerica";
}

export interface WebsearchapiProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: WebsearchapiSearchOptions;
  scrape?: WebsearchapiScrapeOptions;
}

/** Defaults for Tavily's Search API; a missing one is the API's. */
export interface TavilySearchOptions {
  /** 1 to 20; unset asks for 20. */
  maxResults?: number;
  searchDepth?: "basic" | "advanced" | "fast" | "ultra-fast";
  chunksPerSource?: number;
  topic?: "general" | "news" | "finance";
  timeRange?: "day" | "week" | "month" | "year";
  startDate?: string;
  endDate?: string;
  includePublishedDate?: boolean;
  filterByPublishedDate?: boolean;
  includeAnswer?: "basic" | "advanced";
  includeRawContent?: "markdown" | "text";
  includeDomains?: string[];
  excludeDomains?: string[];
  includeDomainsMode?: "restrict" | "prefer";
  country?: string;
  language?: string;
  filterByLanguage?: boolean;
  autoParameters?: boolean;
  exactMatch?: boolean;
  safeSearch?: boolean;
  /** Hours a cached copy may be old, -1 to 720; 0 reads pages live. */
  maxAgeHours?: number;
}

/** How Tavily's Extract API reads pages for web_fetch. */
export interface TavilyExtractOptions {
  extractDepth?: "basic" | "advanced";
  format?: "markdown" | "text";
  timeout?: number;
  includePublishedDate?: boolean;
}

export interface TavilyProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  projectId?: string;
  search?: TavilySearchOptions;
  extract?: TavilyExtractOptions;
}

/** Defaults for Firecrawl's Search API; a missing one is the API's. */
export interface FirecrawlSearchOptions {
  /** 1 to 100; unset asks for 100. */
  maxResults?: number;
  /** developer and gov cannot be combined with another one. */
  categories?: ("developer" | "gov" | "research" | "pdf")[];
  /** A date range takes the place of timeRange and sortByDate. */
  startDate?: string;
  endDate?: string;
  timeRange?: "hour" | "day" | "week" | "month" | "year";
  sortByDate?: boolean;
  includeDomains?: string[];
  excludeDomains?: string[];
  country?: string;
  location?: string;
  safeSearch?: boolean;
  scrapeResults?: boolean;
  /** Milliseconds, 1000 to 300000. */
  timeout?: number;
  sources?: ("web" | "news")[];
  highlights?: boolean;
  /** 100 to 20000. Firecrawl Cloud only. */
  highlightCharacters?: number;
  /** Firecrawl Cloud only. */
  ignoreInvalidUrls?: boolean;
  /** Firecrawl Cloud only. */
  retention?: "anon" | "zdr";
}

/** How Firecrawl's Scrape API reads pages for web_fetch. */
export interface FirecrawlScrapeOptions {
  onlyMainContent?: boolean;
  onlyCleanContent?: boolean;
  /** Milliseconds a cached copy may be old. */
  maxAge?: number;
  pdfMode?: "fast" | "auto" | "ocr";
  country?: string;
  languages?: string[];
  includeTags?: string[];
  excludeTags?: string[];
  /** Milliseconds to wait before reading the page. */
  waitFor?: number;
  /** Milliseconds, 1000 to 300000. */
  timeout?: number;
  mobile?: boolean;
  blockAds?: boolean;
  /** Firecrawl Cloud only. */
  proxy?: "basic" | "enhanced" | "auto";
  /** 1 to 10000. */
  pdfMaxPages?: number;
  // The rest is Firecrawl Cloud only
  zeroDataRetention?: boolean;
  includeLinks?: boolean;
  includeImages?: boolean;
  includeFrames?: "auto" | "all";
  dismissCookies?: boolean;
  dismissPopups?: boolean;
  storeInCache?: boolean;
  lockdown?: boolean;
  checkPromptInjection?: boolean;
  redactPII?: boolean;
}

export interface FirecrawlProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: FirecrawlSearchOptions;
  scrape?: FirecrawlScrapeOptions;
}

export interface FirecrawlSelfHostedProviderConfig {
  enabled: boolean;
  baseUrls: string[];
  search?: FirecrawlSearchOptions;
  scrape?: FirecrawlScrapeOptions;
}

/** Defaults for Jina's Search API; a missing one is the API's. */
export interface JinaSearchOptions {
  /** 1 to 20; unset asks for 20. */
  maxResults?: number;
  includeContent?: boolean;
  type?: "news";
  country?: string;
  language?: string;
  location?: string;
  includeDomains?: string[];
  provider?: "google" | "bing" | "reader";
  fallback?: boolean;
  fileType?: string;
}

/** How Jina's Reader API reads pages for web_fetch. */
export interface JinaReadOptions {
  engine?: "browser" | "direct" | "cf-browser-rendering";
  /** Seconds, 1 to 180. */
  timeout?: number;
  targetSelector?: string;
  removeSelector?: string;
  retainImages?: "none" | "alt";
  withGeneratedAlt?: boolean;
  withIframe?: boolean;
  withShadowDom?: boolean;
  respondWith?: "readerlm-v2";
  proxy?: string;
  locale?: string;
  noCache?: boolean;
  dnt?: boolean;
  tokenBudget?: number;
  waitForSelector?: string;
  /** Seconds a cached copy may be old. */
  cacheTolerance?: number;
  maxTokens?: number;
  preset?: "reader" | "index" | "research" | "agent" | "spider";
  respondTiming?:
    | "html"
    | "visible-content"
    | "mutation-idle"
    | "resource-idle";
  retainLinks?: "none" | "text";
  retainMedia?: "none" | "text";
  removeOverlay?: boolean;
  robotsTxt?: boolean;
}

export interface JinaProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: JinaSearchOptions;
  read?: JinaReadOptions;
}

export type LangsearchFreshness =
  | "noLimit"
  | "oneDay"
  | "oneWeek"
  | "oneMonth"
  | "oneYear";

/** Defaults for LangSearch's Search API; a missing one is the API's. */
export interface LangsearchSearchOptions {
  /** 1 to 50; unset asks for 50. */
  maxResults?: number;
  /** A date range takes the place of freshness. */
  startDate?: string;
  endDate?: string;
  highlights?: boolean;
  freshness?: LangsearchFreshness;
  includeDomains?: string[];
  excludeDomains?: string[];
  includeContent?: boolean;
  /** Max characters of page content to extract when includeContent is on. */
  maxCharacters?: number;
}

export interface LangsearchProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: LangsearchSearchOptions;
}

export type ExaSearchType =
  | "auto"
  | "instant"
  | "fast"
  | "lite"
  | "deep-lite"
  | "deep"
  | "deep-reasoning";
export type ExaSearchCategory =
  | "company"
  | "publication"
  | "news"
  | "personal site"
  | "financial report"
  | "people";
export type ExaSection =
  | "header"
  | "navigation"
  | "banner"
  | "body"
  | "sidebar"
  | "footer"
  | "metadata";

/** What a page returns, for Exa's Search and Contents APIs alike. */
interface ExaContentsOptions {
  /** 100 to 1000000. */
  maxCharacters?: number;
  includeHtmlTags?: boolean;
  verbosity?: "compact" | "standard" | "full";
  linkStyle?: "full" | "citation";
  includeSections?: ExaSection[];
  excludeSections?: ExaSection[];
  highlights?: boolean;
  /** 100 to 1000000. */
  highlightCharacters?: number;
  highlightsQuery?: string;
  summary?: boolean;
  summaryQuery?: string;
  /** Hours a cached copy may be old, -1 to 720; 0 always reads live. */
  maxAgeHours?: number;
  /** Milliseconds, 1000 to 90000. */
  livecrawlTimeout?: number;
}

/** Defaults for Exa's Search API; a missing one is the API's. */
export interface ExaSearchOptions extends ExaContentsOptions {
  /** 1 to 100; unset asks for 100. */
  maxResults?: number;
  type?: ExaSearchType;
  category?: ExaSearchCategory;
  /** Two-letter country code. */
  userLocation?: string;
  /** Deep search types only. */
  systemPrompt?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  startPublishedDate?: string;
  endPublishedDate?: string;
  includeText?: string[];
  excludeText?: string[];
  moderation?: boolean;
  includeContent?: boolean;
}

/** How Exa's Contents API reads pages for web_fetch. */
export interface ExaReadOptions extends ExaContentsOptions {
  /** On unless false. */
  fullText?: boolean;
  /** 1 to 100. */
  subpages?: number;
  subpageTarget?: string;
}

export interface ExaProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: ExaSearchOptions;
  read?: ExaReadOptions;
}

export type TinyfishDomainType = "web" | "news" | "research_paper";

/** Defaults for TinyFish Search API; a missing one is the API's (US/en, web, page 0). */
export interface TinyfishSearchOptions {
  /** 1 to 20; unset keeps 20 (applied client-side, API paginates via page). */
  maxResults?: number;
  domainType?: TinyfishDomainType;
  /** ISO country code, e.g. US, BR. Blank uses API default/auto-resolve. */
  location?: string;
  /** Language code, e.g. en, fr. Blank uses API default/auto-resolve. */
  language?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** 1 to 5256000 minutes; mutually exclusive with after/before dates. */
  recencyMinutes?: number;
  /** YYYY-MM-DD; ignored for research_paper and when recencyMinutes is set. */
  afterDate?: string;
  /** YYYY-MM-DD; ignored for research_paper and when recencyMinutes is set. */
  beforeDate?: string;
  /** 0 to 9999; research_paper only. */
  pubYearMin?: number;
  /** 0 to 9999; research_paper only. */
  pubYearMax?: number;
  /** Return each result's page along with it. */
  includeContent?: boolean;
}

export interface TinyfishProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: TinyfishSearchOptions;
}

export type ParallelSearchMode = "turbo" | "fast" | "basic" | "advanced";

/** Defaults for Parallel's Search API; a missing one is the API's. */
export interface ParallelSearchOptions {
  /** 1 to 20; unset asks for 20. */
  maxResults?: number;
  mode?: ParallelSearchMode;
  /** ISO 3166-1 alpha-2 country code, e.g. 'us', 'gb', 'de', 'jp'. */
  location?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  /** YYYY-MM-DD RFC 3339 date string. */
  afterDate?: string;
  maxCharsTotal?: number;
  maxAgeSeconds?: number;
  timeoutSeconds?: number;
  disableCacheFallback?: boolean;
}

/** How Parallel's Extract API reads pages for web_fetch. */
export type ParallelExtractOptions = Pick<
  ParallelSearchOptions,
  "maxAgeSeconds" | "timeoutSeconds" | "disableCacheFallback"
> & {
  fullContent?: boolean;
  maxCharsPerResult?: number;
  mode?: "fast" | "advanced";
};

export interface ParallelProviderConfig {
  enabled: boolean;
  apiKeys: string[];
  search?: ParallelSearchOptions;
  read?: ParallelExtractOptions;
}

export interface SearxngProviderConfig {
  enabled: boolean;
  baseUrls: string[];
  defaultCategories?: string;
  /** Engines to search, separated by commas. */
  engines?: string;
  defaultLanguage?: string;
  timeRange?: "day" | "week" | "month" | "year";
  /** 0 off, 1 moderate, 2 strict. */
  safeSearch?: 0 | 1 | 2;
}

/**
 * How the server caches and sizes web research for this user. Every field is
 * optional: a missing one means the recommended value in WEB_SEARCH_DEFAULTS.
 */
export type WebSearchPreferences = {
  /** How long searches and pages are reused; 0 turns caching off. */
  academicSearch?: boolean;
  cacheHours?: number;
  maxCachedSearches?: number;
  maxCachedPages?: number;
};

export type WebSearchSourceMode = "server" | "custom" | "disabled";

export interface MultiWebSearchSettings extends WebSearchPreferences {
  sourceMode?: WebSearchSourceMode;
  /** What to use again when web search is turned back on. */
  resumeMode?: Exclude<WebSearchSourceMode, "disabled">;
  providers: {
    ollama?: OllamaProviderConfig;
    searxng?: SearxngProviderConfig;
    websearchapi?: WebsearchapiProviderConfig;
    tavily?: TavilyProviderConfig;
    firecrawl?: FirecrawlProviderConfig;
    firecrawlSelfHosted?: FirecrawlSelfHostedProviderConfig;
    jina?: JinaProviderConfig;
    langsearch?: LangsearchProviderConfig;
    exa?: ExaProviderConfig;
    tinyfish?: TinyfishProviderConfig;
    parallel?: ParallelProviderConfig;
    mcp?: McpProviderConfig;
  };
  rotationStrategy?: WebSearchRotationStrategy;
  primaryProvider?: WebSearchPrimaryProvider;
}

export type LegacyWebSearchSettings = (
  | { type: "ollama"; apiKey: string }
  | { type: "searxng"; baseUrl: string }
  | { type: "websearchapi"; apiKey: string }
  | { type: "tavily"; apiKey: string }
  | { type: "firecrawl"; apiKey: string }
  | { type: "firecrawlSelfHosted"; baseUrl: string }
  | { type: "jina"; apiKey: string }
  | { type: "langsearch"; apiKey: string }
  | { type: "exa"; apiKey: string }
  | { type: "tinyfish"; apiKey: string }
  | { type: "parallel"; apiKey: string }
  | {
      type: "mcp";
      baseUrl: string;
      bearerToken?: string;
      headers?: McpHeader[];
    }
) &
  WebSearchPreferences;

/**
 * Where the agent's web_search and web_fetch go. Supports both multi-provider
 * pools with endpoint rotation and legacy single-provider configurations.
 */
export type WebSearchSettings =
  | MultiWebSearchSettings
  | LegacyWebSearchSettings;

/** The recommended values, and the range the server accepts for each. */
export const WEB_SEARCH_DEFAULTS = {
  cacheHours: { value: 24, min: 0, max: 168 },
  maxCachedSearches: { value: 256, min: 0, max: 1000 },
  maxCachedPages: { value: 64, min: 0, max: 200 },
} as const satisfies Record<
  Exclude<keyof WebSearchPreferences, "academicSearch">,
  { value: number; min: number; max: number }
>;

export type WebSearchProviderType =
  | "ollama"
  | "searxng"
  | "websearchapi"
  | "tavily"
  | "firecrawl"
  | "firecrawlSelfHosted"
  | "jina"
  | "langsearch"
  | "exa"
  | "tinyfish"
  | "parallel"
  | "mcp";

export type Limits = {
  contextWindow: number;
  maxOutputTokens: number;
  /** The provider and model the window belongs to; the token estimate depends on them. */
  provider?: string;
  model?: string;
};

export const DEFAULT_LIMITS: Record<ProviderType, Limits> = {
  openai: FALLBACK_MODEL_LIMITS,
  anthropic: FALLBACK_MODEL_LIMITS,
  google: FALLBACK_MODEL_LIMITS,
  ollama: FALLBACK_MODEL_LIMITS,
};

export function resolveLimits(settings: ProviderSettings): Limits {
  return {
    ...resolveModelLimits(settings),
    provider: settings.type,
    model: settings.model,
  };
}

export type ToolSpec = {
  name: string;
  description: string;
  parameters: object; // JSON Schema
};

export type ToolCall = {
  id: string;
  name: string;
  args: unknown;
};

/** An image on a user message (base64, no `data:` prefix). Only the equation generator sends one. */
export type ChatImage = {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  data: string;
  name?: string;
};

export type AgentMessage =
  | { role: "user"; content: string; images?: ChatImage[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | {
      role: "tool";
      toolCallId: string;
      name: string;
      content: string;
      isError?: boolean;
    };

export type ChatChunk =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "done"; stopReason?: "stop" | "tool_calls" | "length" }
  /**
   * The reply hit the output token limit. Sent last, and only then. The last
   * tool call of the reply, if any, has incomplete arguments.
   */
  | { type: "stop"; reason: "max_tokens" }
  /** A failed request is about to run again; see `ProviderRetry`. */
  | ({ type: "retrying" } & ProviderRetry);

/**
 * How the server retries a provider request before it fails. `interactive`
 * for a call a user watches, `background` for a job nobody waits on, `inline`
 * for ghost text that must not lag behind the cursor.
 */
export type RetryPolicy = "interactive" | "background" | "inline";

/** One scheduled retry, as the relay reports it. `retryInMs` counts from receipt. */
export type ProviderRetry = {
  /** 1-based number of the retry about to run. */
  attempt: number;
  maxRetries: number;
  retryInMs: number;
  /** Server epoch ms the retry runs at. */
  retryAt: number;
  /** Short reason, e.g. "Rate limited (429)". */
  message: string;
  status?: number;
};

export type CacheHints = {
  cacheSystem: boolean;
  cacheTools: boolean;
  /** Index into `messages` of the last message stable across turns. */
  lastStableMessage: number | null;
  /** Stable per-project key for providers with keyed caches. */
  cacheKey?: string;
};

export type ModelRole = "fast" | "advanced";

export type RequestMeta = {
  modelSlot: ModelRole;
  fallbackFrom?: "advanced";
};

export type ChatRequest = {
  system: string;
  messages: AgentMessage[];
  maxTokens: number;
  /**
   * The context window the caller budgets for. Ollama needs it as num_ctx,
   * otherwise it runs with a small default and silently truncates the prompt.
   */
  contextWindow?: number;
  tools?: ToolSpec[];
  cacheHints?: CacheHints;
  signal?: AbortSignal;
  onMeta?: (meta: RequestMeta) => void;
};

export type ProviderModel = {
  id: string;
  label: string;
  /** Per-model limits, when the endpoint's model listing reports them. */
  contextWindow?: number;
  maxOutputTokens?: number;
};

/**
 * Some gateways (and a few first-party APIs) report each model's own limits
 * on the models-list endpoint — `max_input_tokens`/`max_tokens` is the shape
 * seen across Anthropic-compatible and OpenAI-compatible gateways alike.
 * When present, these are a better default than the hardcoded fallback in
 * `DEFAULT_LIMITS`, which only exists for endpoints that report nothing.
 */
export type ProviderErrorCode =
  | "providerAuth"
  | "providerError"
  | "modelsUnsupported"
  | "network"
  | "aborted"
  | "providerTimeout"
  | "providerStalled"
  | "contextExhausted"
  | "runawayToolLoop"
  | "consecutiveToolFailures"
  | "outputTruncated"
  | "imageUnsupported"
  // This server refused the request, not the provider
  | "providerBusy"
  | "requestRefused"
  | "aiCreditsExhausted";

/**
 * A failure talking to the provider.
 *
 * The server relays the provider's own message: the request used this user's
 * own key, so there is nobody else to leak it to, and "invalid_api_key:
 * incorrect key provided" is far more useful than a generic sentence.
 */
export class ProviderError extends Error {
  code: ProviderErrorCode;
  status?: number;
  hint?: string;
  modelRole?: ModelRole;
  fallbackFrom?: "advanced";
  fastSupportsRequest?: boolean;

  constructor(
    code: ProviderErrorCode,
    message: string,
    status?: number,
    options?: {
      hint?: string;
      modelRole?: ModelRole;
      fallbackFrom?: "advanced";
      fastSupportsRequest?: boolean;
    },
  ) {
    super(message);
    this.name = "ProviderError";
    this.code = code;
    this.status = status;
    this.hint = options?.hint;
    this.modelRole = options?.modelRole;
    this.fallbackFrom = options?.fallbackFrom;
    this.fastSupportsRequest = options?.fastSupportsRequest;
  }
}

export interface ProviderClient {
  streamChat(request: ChatRequest): AsyncGenerator<ChatChunk>;
  listModels(options?: { signal?: AbortSignal }): Promise<ProviderModel[]>;
}

export const DEFAULT_BASE_URLS: Record<ProviderType, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  google: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://localhost:11434",
};

export function normalizeProviderBaseUrl(
  type: ProviderType,
  rawUrl?: string,
  fallbackUrl: string = DEFAULT_BASE_URLS[type] || DEFAULT_BASE_URLS.openai,
): string {
  let url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!url) {
    return fallbackUrl || "";
  }

  // Trim trailing slashes
  url = url.replace(/\/+$/, "");

  if (type === "anthropic") {
    // Anthropic official & compatible endpoints append /v1/messages and /v1/models.
    // The base URL must NOT end in /v1, /messages, or /models.
    url = url
      .replace(/\/v1\/messages$/, "")
      .replace(/\/messages$/, "")
      .replace(/\/v1\/models$/, "")
      .replace(/\/models$/, "")
      .replace(/\/v1$/, "")
      .replace(/\/+$/, "");
    return url || fallbackUrl || DEFAULT_BASE_URLS.anthropic;
  }

  if (type === "google") {
    // Google Gemini REST endpoints are ${baseURL}/models and ${baseURL}/models/{model}:streamGenerateContent
    // Strip /openai or /models suffix if accidentally provided
    url = url
      .replace(/\/openai\/?$/, "")
      .replace(/\/models\/?$/, "")
      .replace(/\/+$/, "");
    if (!url.endsWith("/v1beta") && !url.endsWith("/v1")) {
      url = `${url}/v1beta`;
    }
    return url;
  }

  if (type === "ollama") {
    // Ollama REST endpoints are /api/tags and /api/chat.
    // Strip /v1 or /api or /api/tags or /api/chat if provided
    url = url
      .replace(/\/v1(\/(chat\/completions|models))?$/, "")
      .replace(/\/api(\/(tags|chat))?$/, "")
      .replace(/\/+$/, "");
    return url || fallbackUrl || DEFAULT_BASE_URLS.ollama;
  }

  // OpenAI and compatible servers: the base URL is used as entered (see the
  // server's normalizeProviderBaseUrl). Only a pasted endpoint path is removed.
  url = url
    .replace(/\/(chat\/completions|responses|models)$/, "")
    .replace(/\/+$/, "");
  return url || fallbackUrl || DEFAULT_BASE_URLS.openai;
}

/** How each provider type is named in the UI. */
export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  ollama: "Ollama",
};
