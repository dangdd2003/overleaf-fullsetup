import customLocalStorage from "@/infrastructure/local-storage";
import { getJSON, putJSON } from "@/infrastructure/fetch-json";
import getMeta from "@/utils/meta";
import { normalizeReasoningEfforts } from "../../../../shared/reasoning-effort.mjs";
import {
  DEFAULT_BASE_URLS,
  MultiWebSearchSettings,
  ProviderSettings,
  ProviderType,
  ReasoningEffort,
  WEB_SEARCH_DEFAULTS,
  WebSearchPreferences,
  normalizeProviderBaseUrl,
} from "./providers/types";

export const SETTINGS_KEY = "ai-assist:provider";
export const FAST_SETTINGS_KEY = "ai-assist:fast-provider";
const WEB_SEARCH_KEY = "ai-assist:web-search";
const CONSENT_KEY = "ai-assist:consent";
const AI_ENABLED_KEY = "ai-assist:enabled";
const REASONING_EFFORT_KEY = "ai-assist:reasoning-effort";
const LEGACY_THINKING_KEY = "ai-assist:thinking";
/** The writing tools' remembered choices (see writing-tools/preferences.ts). */
export const WRITING_TOOLS_KEY = "ai-assist:writing-tools";
/** Language suggestions' settings and blocked list (see language-suggestions/preferences.ts). */
export const LANGUAGE_SUGGESTIONS_KEY = "ai-assist:language-suggestions";
/** Fired on `window` whenever those settings change in this tab. */
export const LANGUAGE_SUGGESTIONS_CHANGED_EVENT =
  "ai-assist:language-suggestions-changed";

/** Fired on `window` whenever reasoning effort changes. */
export const COMPOSER_PREFERENCES_CHANGED_EVENT =
  "ai-assist:preferencesChanged";

/** The editor's AI shortcut switches (see inline-suggestion/preferences.ts). */
export const INLINE_SUGGESTIONS_KEY = "ai-assist:inline-suggestions";
/** Fired on `window` whenever those switches change in this tab. */
export const INLINE_SUGGESTIONS_CHANGED_EVENT =
  "ai-assist:inline-suggestions-changed";

// Cached server settings in memory for the current session
type EditorProviderSettings = Omit<ProviderSettings, "slot"> & {
  slot: "main" | "fast";
};
let cachedProvider: ProviderSettings | null = null;
let cachedFastProvider: ProviderSettings | null = null;
let cachedEditorProvider: EditorProviderSettings | null | undefined;
let cachedWebSearch: MultiWebSearchSettings | null = null;
let isInitialized = false;
let syncPromise: Promise<void> | null = null;

export function _resetCachedSettings() {
  cachedProvider = null;
  cachedFastProvider = null;
  cachedEditorProvider = undefined;
  cachedWebSearch = null;
  isInitialized = false;
  syncPromise = null;
}

function normalizeProviderSettings(parsed: any): ProviderSettings | null {
  if (!parsed?.type) return null;

  let type = parsed.type as ProviderType;
  if ((type as string) === "openai-compatible") type = "openai";
  if ((type as string) === "anthropic-compatible") type = "anthropic";

  if (!Object.prototype.hasOwnProperty.call(DEFAULT_BASE_URLS, type)) {
    return null;
  }

  const baseUrl = normalizeProviderBaseUrl(type, parsed.baseUrl);

  const result: ProviderSettings = {
    type,
    baseUrl,
    apiKey: (parsed.apiKey ?? "").trim(),
    model: (parsed.model ?? "").trim(),
  };
  if (parsed.modelName) {
    result.modelName = parsed.modelName;
  }
  if (parsed.supportsImages === true) result.supportsImages = true;
  const contextWindow = positiveNumber(parsed.contextWindow);
  if (contextWindow) result.contextWindow = contextWindow;
  const maxOutputTokens = positiveNumber(parsed.maxOutputTokens);
  if (maxOutputTokens) result.maxOutputTokens = maxOutputTokens;
  return result;
}

// Hook into customLocalStorage so tests that mock or clear localStorage synchronize the in-memory cache
const origRemoveItem = customLocalStorage.removeItem;
customLocalStorage.removeItem = (key: string) => {
  if (key === SETTINGS_KEY) cachedProvider = null;
  if (key === FAST_SETTINGS_KEY) cachedFastProvider = null;
  if (key === WEB_SEARCH_KEY) cachedWebSearch = null;
  return origRemoveItem(key);
};

const origClear = customLocalStorage.clear;
customLocalStorage.clear = () => {
  cachedProvider = null;
  cachedFastProvider = null;
  cachedEditorProvider = undefined;
  cachedWebSearch = null;
  return origClear();
};

export async function initServerSettings({ refresh = false } = {}): Promise<void> {
  if (syncPromise) return syncPromise;
  if (isInitialized && !refresh) return;
  syncPromise = (async () => {
    try {
      // Models are managed by the server. Do not upload or use old per-browser
      // provider credentials when initializing an account.
      if (!isInitialized) {
        customLocalStorage.removeItem(SETTINGS_KEY);
        customLocalStorage.removeItem(FAST_SETTINGS_KEY);
        customLocalStorage.removeItem(WEB_SEARCH_KEY);
      }

      // Fetch the managed model metadata from the server.
      const res = await getJSON<{
        provider: ProviderSettings | null;
        fastProvider?: ProviderSettings | null;
        editorProvider?: Omit<EditorProviderSettings, "apiKey" | "baseUrl"> | null;
        webSearch: MultiWebSearchSettings | null;
      }>("/ai-assist/settings", { cache: 'no-store' }).catch(() => null);

      if (res) {
        cachedProvider = normalizeProviderSettings(res.provider);
        cachedFastProvider = normalizeProviderSettings(res.fastProvider ?? null);
        cachedEditorProvider = undefined;
        if (res.editorProvider !== undefined) {
          // The resolved slot is authoritative (also for a legacy fastModel).
          // An editor fallback to Main is not a configured Fast chat model.
          cachedEditorProvider = null;
          if (res.fastProvider === undefined) cachedFastProvider = null;
          const slot = res.editorProvider?.slot;
          const settings = normalizeProviderSettings(res.editorProvider);
          if (settings?.model && (slot === "main" || slot === "fast")) {
            cachedEditorProvider = { ...settings, slot };
            if (slot === "fast" && res.fastProvider === undefined) cachedFastProvider = settings;
          }
        }
        if (res.webSearch) cachedWebSearch = res.webSearch;
      }
    } catch {
      // Ignore network errors on init
    } finally {
      syncPromise = null;
      isInitialized = true;
      notify("aiAssist:providerChanged");
      notify("aiAssist:fastProviderChanged");
      notify("aiAssist:webSearchChanged");
    }
  })();
  return syncPromise;
}

if (
  typeof window !== "undefined" &&
  process.env.NODE_ENV !== "test" &&
  Boolean(getMeta("ol-aiAssistEnabled"))
) {
  void initServerSettings();
}

/**
 * Where the provider configuration lives.
 *
 * Configuration is stored securely on the Overleaf server. On each request,
 * the backend loads and decrypts keys from the database.
 */
export function readSettings(): ProviderSettings | null {
  return cachedProvider;
}

/** Undefined until the server reports its editor routing; null if no model is configured. */
export function readEditorSettings(): EditorProviderSettings | null | undefined {
  return cachedEditorProvider;
}

/**
 * The model slot chat runs on. The chosen slot wins when it is configured;
 * otherwise Advanced, or Fast when only Fast is set up.
 */
export function resolveChatModel(
  chatModel?: "fast" | "advanced",
): "fast" | "advanced" {
  if (chatModel === "fast" && readFastSettings()?.model) return "fast";
  if (chatModel === "advanced" && readSettings()?.model) return "advanced";
  return !readSettings()?.model && readFastSettings()?.model ? "fast" : "advanced";
}

/** Provider metadata for the chat's model slot. */
export function readChatProviderSettings(
  chatModel?: "fast" | "advanced",
): ProviderSettings | null {
  return resolveChatModel(chatModel) === "fast" ? readFastSettings() : readSettings();
}

/** Whether the Fast chat model is configured. */
export function isFastChatModelAvailable(): boolean {
  return Boolean(readFastSettings()?.model);
}

function notify(eventName: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(eventName));
  }
}

/** Fire-and-forget save of part of the server settings. */
function saveServerSettings(body: Record<string, unknown>) {
  putJSON("/ai-assist/settings", { body }).catch(() => {});
}

export function writeSettings(settings: ProviderSettings) {
  cachedProvider = settings;
  origRemoveItem(SETTINGS_KEY);
  notify("aiAssist:providerChanged");
  saveServerSettings({ provider: settings });
}

export function clearSettings() {
  cachedProvider = null;
  origRemoveItem(SETTINGS_KEY);
  notify("aiAssist:providerChanged");
  saveServerSettings({ provider: null });
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * The fast model, stored like the main provider on the server.
 */
export function readFastSettings(): ProviderSettings | null {
  return cachedFastProvider;
}

export function writeFastSettings(settings: ProviderSettings) {
  cachedFastProvider = settings;
  origRemoveItem(FAST_SETTINGS_KEY);
  notify("aiAssist:fastProviderChanged");
  saveServerSettings({ fastProvider: settings });
}

export function clearFastSettings() {
  cachedFastProvider = null;
  origRemoveItem(FAST_SETTINGS_KEY);
  notify("aiAssist:fastProviderChanged");
  saveServerSettings({ fastProvider: null });
}

/** Whether this instance offers web_search and web_fetch at all. */
export function isWebToolsAvailable(): boolean {
  return Boolean(getMeta("ol-aiAssistWebToolsEnabled"));
}

/** Whether the server provides a pre-configured base web search service. */
export function isServerWebSearchAvailable(): boolean {
  return Boolean(getMeta("ol-aiAssistServerWebSearchEnabled"));
}

/** Human-readable summary of what the server-configured search provides. */
export function getServerWebSearchSummary(): string {
  return (getMeta("ol-aiAssistServerWebSearchSummary") as string) || "";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function migrateLegacyWebSearchSettings(
  parsed: any,
): MultiWebSearchSettings | null {
  if (!parsed || typeof parsed !== "object") return null;

  if (parsed.sourceMode === "disabled") {
    return { sourceMode: "disabled", providers: {} };
  }

  if (parsed.sourceMode === "server") {
    return { sourceMode: "server", providers: {} };
  }

  const preferences = readWebSearchPreferences(parsed);

  if (parsed.type && typeof parsed.type === "string") {
    const type = parsed.type.trim();
    if (type === "searxng") {
      const baseUrl = String(parsed.baseUrl ?? "").trim();
      if (!baseUrl) return null;
      return {
        sourceMode: "custom",
        providers: {
          searxng: { enabled: true, baseUrls: [baseUrl] },
        },
        rotationStrategy: "round-robin",
        primaryProvider: "searxng",
        ...preferences,
      };
    }

    if (type === "firecrawlSelfHosted") {
      const baseUrl = String(parsed.baseUrl ?? "").trim();
      if (!baseUrl) return null;
      return {
        sourceMode: "custom",
        providers: {
          firecrawlSelfHosted: { enabled: true, baseUrls: [baseUrl] },
        },
        rotationStrategy: "round-robin",
        primaryProvider: "firecrawlSelfHosted",
        ...preferences,
      };
    }

    if (type === "mcp") {
      const baseUrl = String(parsed.baseUrl ?? "").trim();
      if (!baseUrl) return null;
      const bearerToken =
        typeof parsed.bearerToken === "string" && parsed.bearerToken.trim()
          ? parsed.bearerToken.trim()
          : undefined;
      const headers = Array.isArray(parsed.headers)
        ? parsed.headers
            .filter(
              (h: any) =>
                h &&
                typeof h === "object" &&
                typeof h.key === "string" &&
                typeof h.value === "string",
            )
            .map((h: any) => ({
              key: String(h.key).trim(),
              value: String(h.value).trim(),
            }))
            .filter((h: any) => h.key && h.value)
        : undefined;
      return {
        sourceMode: "custom",
        providers: {
          mcp: {
            enabled: true,
            serverUrls: [baseUrl],
            ...(bearerToken ? { bearerToken } : {}),
            ...(headers && headers.length > 0 ? { headers } : {}),
          },
        },
        rotationStrategy: "round-robin",
        primaryProvider: "mcp",
        ...preferences,
      };
    }

    const apiKey = String(parsed.apiKey ?? "").trim();
    if (!apiKey) return null;
    if (
      [
        "ollama",
        "websearchapi",
        "tavily",
        "firecrawl",
        "jina",
        "langsearch",
        "exa",
        "tinyfish",
        "parallel",
      ].includes(type)
    ) {
      return {
        sourceMode: "custom",
        providers: {
          [type]: { enabled: true, apiKeys: [apiKey] },
        },
        rotationStrategy: "round-robin",
        primaryProvider: type as any,
        ...preferences,
      };
    }
  }

  // Already multi-provider structure
  if (parsed.providers && typeof parsed.providers === "object") {
    const ollamaKeys = Array.isArray(parsed.providers.ollama?.apiKeys)
      ? parsed.providers.ollama.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];
    const searxngUrls = Array.isArray(parsed.providers.searxng?.baseUrls)
      ? parsed.providers.searxng.baseUrls
          .map((u: any) => String(u ?? "").trim())
          .filter(Boolean)
      : [];
    const websearchapiKeys = Array.isArray(
      parsed.providers.websearchapi?.apiKeys,
    )
      ? parsed.providers.websearchapi.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const tavilyKeys = Array.isArray(parsed.providers.tavily?.apiKeys)
      ? parsed.providers.tavily.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const firecrawlKeys = Array.isArray(parsed.providers.firecrawl?.apiKeys)
      ? parsed.providers.firecrawl.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const firecrawlSelfHostedUrls = Array.isArray(
      parsed.providers.firecrawlSelfHosted?.baseUrls,
    )
      ? parsed.providers.firecrawlSelfHosted.baseUrls
          .map((u: any) => String(u ?? "").trim())
          .filter(Boolean)
      : [];

    const jinaKeys = Array.isArray(parsed.providers.jina?.apiKeys)
      ? parsed.providers.jina.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const langsearchKeys = Array.isArray(parsed.providers.langsearch?.apiKeys)
      ? parsed.providers.langsearch.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const exaKeys = Array.isArray(parsed.providers.exa?.apiKeys)
      ? parsed.providers.exa.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const tinyfishKeys = Array.isArray(parsed.providers.tinyfish?.apiKeys)
      ? parsed.providers.tinyfish.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const parallelKeys = Array.isArray(parsed.providers.parallel?.apiKeys)
      ? parsed.providers.parallel.apiKeys
          .map((k: any) => String(k ?? "").trim())
          .filter(Boolean)
      : [];

    const mcpUrls = Array.isArray(parsed.providers.mcp?.serverUrls)
      ? parsed.providers.mcp.serverUrls
          .map((u: any) => String(u ?? "").trim())
          .filter(Boolean)
      : [];

    const mcpBearerToken =
      typeof parsed.providers.mcp?.bearerToken === "string" &&
      parsed.providers.mcp.bearerToken.trim()
        ? parsed.providers.mcp.bearerToken.trim()
        : undefined;

    const mcpHeaders = Array.isArray(parsed.providers.mcp?.headers)
      ? parsed.providers.mcp.headers
          .filter(
            (h: any) =>
              h &&
              typeof h === "object" &&
              typeof h.key === "string" &&
              typeof h.value === "string",
          )
          .map((h: any) => ({
            key: String(h.key).trim(),
            value: String(h.value).trim(),
          }))
          .filter((h: any) => h.key && h.value)
      : undefined;

    const ollamaEnabled = Boolean(
      parsed.providers.ollama?.enabled && ollamaKeys.length > 0,
    );
    const searxngEnabled = Boolean(
      parsed.providers.searxng?.enabled && searxngUrls.length > 0,
    );

    const websearchapiEnabled = Boolean(
      parsed.providers.websearchapi?.enabled && websearchapiKeys.length > 0,
    );

    const tavilyEnabled = Boolean(
      parsed.providers.tavily?.enabled && tavilyKeys.length > 0,
    );

    const firecrawlEnabled = Boolean(
      parsed.providers.firecrawl?.enabled && firecrawlKeys.length > 0,
    );

    const firecrawlSelfHostedEnabled = Boolean(
      parsed.providers.firecrawlSelfHosted?.enabled &&
      firecrawlSelfHostedUrls.length > 0,
    );

    const jinaEnabled = Boolean(
      parsed.providers.jina?.enabled && jinaKeys.length > 0,
    );

    const langsearchEnabled = Boolean(
      parsed.providers.langsearch?.enabled && langsearchKeys.length > 0,
    );

    const exaEnabled = Boolean(
      parsed.providers.exa?.enabled && exaKeys.length > 0,
    );

    const tinyfishEnabled = Boolean(
      parsed.providers.tinyfish?.enabled && tinyfishKeys.length > 0,
    );

    const parallelEnabled = Boolean(
      parsed.providers.parallel?.enabled && parallelKeys.length > 0,
    );

    const mcpEnabled = Boolean(
      parsed.providers.mcp?.enabled && mcpUrls.length > 0,
    );

    const hasAnyConfigured =
      ollamaKeys.length > 0 ||
      searxngUrls.length > 0 ||
      websearchapiKeys.length > 0 ||
      tavilyKeys.length > 0 ||
      firecrawlKeys.length > 0 ||
      firecrawlSelfHostedUrls.length > 0 ||
      jinaKeys.length > 0 ||
      langsearchKeys.length > 0 ||
      exaKeys.length > 0 ||
      tinyfishKeys.length > 0 ||
      parallelKeys.length > 0 ||
      mcpUrls.length > 0;

    if (!hasAnyConfigured && !preferences.academicSearch) return null;

    return {
      sourceMode: "custom",
      providers: {
        ollama: {
          enabled: ollamaEnabled,
          apiKeys: ollamaKeys,
          ...(Number.isInteger(parsed.providers.ollama?.maxResults)
            ? { maxResults: parsed.providers.ollama.maxResults }
            : {}),
        },
        websearchapi: {
          enabled: websearchapiEnabled,
          apiKeys: websearchapiKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.websearchapi?.search)
            ? { search: parsed.providers.websearchapi.search }
            : {}),
          ...(isPlainObject(parsed.providers.websearchapi?.scrape)
            ? { scrape: parsed.providers.websearchapi.scrape }
            : {}),
        },
        tavily: {
          enabled: tavilyEnabled,
          apiKeys: tavilyKeys,
          // Validated by the server, which drops anything it does not accept
          ...(typeof parsed.providers.tavily?.projectId === "string"
            ? { projectId: parsed.providers.tavily.projectId }
            : {}),
          ...(isPlainObject(parsed.providers.tavily?.search)
            ? { search: parsed.providers.tavily.search }
            : {}),
          ...(isPlainObject(parsed.providers.tavily?.extract)
            ? { extract: parsed.providers.tavily.extract }
            : {}),
        },
        firecrawl: {
          enabled: firecrawlEnabled,
          apiKeys: firecrawlKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.firecrawl?.search)
            ? { search: parsed.providers.firecrawl.search }
            : {}),
          ...(isPlainObject(parsed.providers.firecrawl?.scrape)
            ? { scrape: parsed.providers.firecrawl.scrape }
            : {}),
        },
        firecrawlSelfHosted: {
          enabled: firecrawlSelfHostedEnabled,
          baseUrls: firecrawlSelfHostedUrls,
          ...(isPlainObject(parsed.providers.firecrawlSelfHosted?.search)
            ? { search: parsed.providers.firecrawlSelfHosted.search }
            : {}),
          ...(isPlainObject(parsed.providers.firecrawlSelfHosted?.scrape)
            ? { scrape: parsed.providers.firecrawlSelfHosted.scrape }
            : {}),
        },
        jina: {
          enabled: jinaEnabled,
          apiKeys: jinaKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.jina?.search)
            ? { search: parsed.providers.jina.search }
            : {}),
          ...(isPlainObject(parsed.providers.jina?.read)
            ? { read: parsed.providers.jina.read }
            : {}),
        },
        langsearch: {
          enabled: langsearchEnabled,
          apiKeys: langsearchKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.langsearch?.search)
            ? { search: parsed.providers.langsearch.search }
            : {}),
        },
        exa: {
          enabled: exaEnabled,
          apiKeys: exaKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.exa?.search)
            ? { search: parsed.providers.exa.search }
            : {}),
          ...(isPlainObject(parsed.providers.exa?.read)
            ? { read: parsed.providers.exa.read }
            : {}),
        },
        tinyfish: {
          enabled: tinyfishEnabled,
          apiKeys: tinyfishKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.tinyfish?.search)
            ? { search: parsed.providers.tinyfish.search }
            : {}),
        },
        parallel: {
          enabled: parallelEnabled,
          apiKeys: parallelKeys,
          // Validated by the server, which drops anything it does not accept
          ...(isPlainObject(parsed.providers.parallel?.search)
            ? { search: parsed.providers.parallel.search }
            : {}),
          ...(isPlainObject(parsed.providers.parallel?.read)
            ? { read: parsed.providers.parallel.read }
            : {}),
        },
        mcp: {
          enabled: mcpEnabled,
          serverUrls: mcpUrls,
          ...(mcpBearerToken ? { bearerToken: mcpBearerToken } : {}),
          ...(mcpHeaders && mcpHeaders.length > 0
            ? { headers: mcpHeaders }
            : {}),
        },
        searxng: {
          enabled: searxngEnabled,
          baseUrls: searxngUrls,
          defaultCategories:
            typeof parsed.providers.searxng?.defaultCategories === "string"
              ? parsed.providers.searxng.defaultCategories.trim()
              : undefined,
          defaultLanguage:
            typeof parsed.providers.searxng?.defaultLanguage === "string"
              ? parsed.providers.searxng.defaultLanguage.trim()
              : undefined,
          // Validated by the server, which drops anything it does not accept
          timeRange: parsed.providers.searxng?.timeRange,
          safeSearch: parsed.providers.searxng?.safeSearch,
        },
      },
      rotationStrategy:
        parsed.rotationStrategy === "provider-priority" ||
        parsed.rotationStrategy === "sticky"
          ? parsed.rotationStrategy
          : "round-robin",
      primaryProvider:
        parsed.primaryProvider === "ollama" ||
        parsed.primaryProvider === "websearchapi" ||
        parsed.primaryProvider === "tavily" ||
        parsed.primaryProvider === "firecrawl" ||
        parsed.primaryProvider === "firecrawlSelfHosted" ||
        parsed.primaryProvider === "jina" ||
        parsed.primaryProvider === "langsearch" ||
        parsed.primaryProvider === "exa" ||
        parsed.primaryProvider === "tinyfish" ||
        parsed.primaryProvider === "parallel" ||
        parsed.primaryProvider === "mcp"
          ? parsed.primaryProvider
          : "searxng",
      ...preferences,
    };
  }

  return null;
}

/**
 * The web search backend, stored securely on the server and sent with each run.
 */
export function readWebSearchSettings(): MultiWebSearchSettings | null {
  const parsed = customLocalStorage.getItem(WEB_SEARCH_KEY);
  if (parsed) {
    return migrateLegacyWebSearchSettings(parsed);
  }

  if (cachedWebSearch) return cachedWebSearch;

  if (isServerWebSearchAvailable()) {
    return {
      sourceMode: "server",
      providers: {},
    };
  }

  return null;
}

/** The stored cache and result-count choices that are whole numbers in range. */
function readWebSearchPreferences(parsed: any): WebSearchPreferences {
  const preferences: WebSearchPreferences = {};
  if (parsed?.academicSearch === true) preferences.academicSearch = true;
  for (const key of Object.keys(WEB_SEARCH_DEFAULTS) as Array<
    keyof typeof WEB_SEARCH_DEFAULTS
  >) {
    const value = parsed?.[key];
    const { min, max } = WEB_SEARCH_DEFAULTS[key];
    if (Number.isInteger(value) && value >= min && value <= max) {
      preferences[key] = value;
    }
  }
  return preferences;
}

export function writeWebSearchSettings(settings: MultiWebSearchSettings) {
  cachedWebSearch = settings;
  origRemoveItem(WEB_SEARCH_KEY);
  notify("aiAssist:webSearchChanged");
  saveServerSettings({ webSearch: settings });
}

export function clearWebSearchSettings() {
  cachedWebSearch = null;
  origRemoveItem(WEB_SEARCH_KEY);
  notify("aiAssist:webSearchChanged");
  saveServerSettings({ webSearch: null });
}

/**
 * Whether the user has acknowledged that document text leaves this browser.
 *
 * Recorded per browser, since that is where the provider is configured.
 */
export function hasConsented(): boolean {
  return customLocalStorage.getItem(CONSENT_KEY) === true;
}

export function recordConsent() {
  customLocalStorage.setItem(CONSENT_KEY, true);
}

/**
 * Whether AI features are currently enabled by the user.
 *
 * Checks explicit browser storage first, falling back to the server-rendered
 * `ol-showAiFeatures` meta tag, which defaults to true.
 */
export function isAiAssistEnabled(): boolean {
  const stored = customLocalStorage.getItem(AI_ENABLED_KEY);
  if (stored !== null && stored !== undefined) {
    return Boolean(stored);
  }
  const meta = getMeta("ol-showAiFeatures");
  if (meta !== undefined && meta !== null) {
    return Boolean(meta);
  }
  return true;
}

export function setAiAssistEnabled(enabled: boolean) {
  customLocalStorage.setItem(AI_ENABLED_KEY, enabled);
}

// An account load must not undo a selection made while it was in flight.
let effortRevision = 0;

function localEfforts(): ComposerPreferences["reasoningEffort"] {
  return normalizeReasoningEfforts(
    customLocalStorage.getItem(REASONING_EFFORT_KEY),
    customLocalStorage.getItem(LEGACY_THINKING_KEY),
  );
}

function storeEfforts(efforts: ComposerPreferences["reasoningEffort"]) {
  customLocalStorage.setItem(REASONING_EFFORT_KEY, efforts);
  customLocalStorage.removeItem(LEGACY_THINKING_KEY);
  notify(COMPOSER_PREFERENCES_CHANGED_EVENT);
}

export function readReasoningEffort(type: ProviderType): ReasoningEffort | undefined {
  return localEfforts()[type];
}

export function writeReasoningEffort(
  type: ProviderType,
  effort: ReasoningEffort | undefined,
) {
  const efforts = localEfforts();
  if (effort) {
    efforts[type] = effort;
  } else {
    delete efforts[type];
  }
  effortRevision++;
  storeEfforts(efforts);
  saveComposerPreferences();
}

const PREFERENCES_URL = "/ai-assist/preferences";

type ComposerPreferences = {
  reasoningEffort: Partial<Record<ProviderType, ReasoningEffort>>;
  writingTools?: object;
  languageSuggestions?: object;
  inlineSuggestions?: object;
};

/** Preferences kept as one object each, with the event that announces a load. */
const OBJECT_PREFERENCES = [
  ["writingTools", WRITING_TOOLS_KEY, null],
  [
    "languageSuggestions",
    LANGUAGE_SUGGESTIONS_KEY,
    LANGUAGE_SUGGESTIONS_CHANGED_EVENT,
  ],
  [
    "inlineSuggestions",
    INLINE_SUGGESTIONS_KEY,
    INLINE_SUGGESTIONS_CHANGED_EVENT,
  ],
] as const;

function localComposerPreferences(): ComposerPreferences {
  const objects: Partial<ComposerPreferences> = {};
  for (const [name, key] of OBJECT_PREFERENCES) {
    const value = customLocalStorage.getItem(key);
    if (value && typeof value === "object") objects[name] = value;
  }
  return {
    reasoningEffort: localEfforts(),
    ...objects,
  };
}

/** Saves the effort levels and writing tools choices to the user's account. */
export function saveComposerPreferences() {
  putJSON(PREFERENCES_URL, {
    body: { preferences: localComposerPreferences() },
  }).catch(() => {});
}

/**
 * Brings this browser in line with the user's account. The account wins; an
 * account with nothing saved yet takes what this browser has.
 */
export async function loadComposerPreferences() {
  const revision = effortRevision;
  try {
    const res = await getJSON<{
      preferences: ComposerPreferences | null;
    }>(PREFERENCES_URL);
    if (!res || !res.preferences) {
      saveComposerPreferences();
      return;
    }
    if (revision === effortRevision && res.preferences.reasoningEffort !== undefined) {
      storeEfforts(res.preferences.reasoningEffort);
    }
    for (const [name, key, event] of OBJECT_PREFERENCES) {
      const value = res.preferences[name];
      if (!value) continue;
      customLocalStorage.setItem(key, value);
      if (event) window.dispatchEvent(new CustomEvent(event));
    }
  } catch {
    // Silently ignore preference sync errors in environments/tests where endpoint isn't available
  }
}
