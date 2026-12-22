import type { MultiWebSearchSettings, WebSearchPrimaryProvider } from "../providers/types";

type TranslateFn = (
  key: string,
  defaultValue: string,
  options?: Record<string, unknown>,
) => string;

const fallbackT: TranslateFn = (_key, defaultValue, options) => {
  if (!options) return defaultValue;
  return defaultValue.replace(/__(\w+)__/g, (_m, k) =>
    options[k] != null ? String(options[k]) : "",
  );
};

type UnitType = "instance" | "apiKey" | "endpoint";

function formatUnitCount(count: number, unit: UnitType, t: TranslateFn): string {
  const isOne = count === 1;
  switch (unit) {
    case "instance":
      return isOne
        ? t("ai_assist_web_search_count_instance_one", "1 instance")
        : t("ai_assist_web_search_count_instance_other", "__count__ instances", {
            count,
          });
    case "apiKey":
      return isOne
        ? t("ai_assist_web_search_count_api_key_one", "1 API key")
        : t("ai_assist_web_search_count_api_key_other", "__count__ API keys", {
            count,
          });
    case "endpoint":
      return isOne
        ? t("ai_assist_web_search_count_endpoint_one", "1 endpoint")
        : t("ai_assist_web_search_count_endpoint_other", "__count__ endpoints", {
            count,
          });
  }
}

type ProviderList = "apiKeys" | "baseUrls" | "serverUrls";
type ProviderConfig = { enabled?: boolean } & Partial<
  Record<ProviderList, string[]>
>;

/** Every provider, in the order its summary line appears. */
const PROVIDER_SPECS: readonly {
  key: WebSearchPrimaryProvider;
  nameKey?: string;
  name: string;
  unit: UnitType;
  list: ProviderList;
}[] = [
  { key: "searxng", name: "SearXNG", unit: "instance", list: "baseUrls" },
  { key: "ollama", name: "Ollama", unit: "apiKey", list: "apiKeys" },
  {
    key: "websearchapi",
    name: "WebSearchAPI.ai",
    unit: "apiKey",
    list: "apiKeys",
  },
  { key: "tavily", name: "Tavily", unit: "apiKey", list: "apiKeys" },
  { key: "firecrawl", name: "Firecrawl", unit: "apiKey", list: "apiKeys" },
  {
    key: "firecrawlSelfHosted",
    nameKey: "ai_assist_web_search_provider_firecrawl_self_hosted",
    name: "Firecrawl self-hosted",
    unit: "instance",
    list: "baseUrls",
  },
  { key: "jina", name: "Jina AI", unit: "apiKey", list: "apiKeys" },
  { key: "langsearch", name: "LangSearch", unit: "apiKey", list: "apiKeys" },
  { key: "exa", name: "Exa", unit: "apiKey", list: "apiKeys" },
  { key: "tinyfish", name: "TinyFish", unit: "apiKey", list: "apiKeys" },
  { key: "parallel", name: "Parallel", unit: "apiKey", list: "apiKeys" },
  {
    key: "mcp",
    nameKey: "ai_assist_web_search_provider_mcp",
    name: "MCP WebSearch",
    unit: "endpoint",
    list: "serverUrls",
  },
];

/**
 * What web search is using: a lead-in line, one bullet per enabled provider,
 * and plain lines for how searches are spread and cached. `configured` is
 * whether at least one provider is set up to answer.
 */
export function webSearchStatusSummary(
  settings: MultiWebSearchSettings,
  t: TranslateFn = fallbackT,
) {
  if (settings.sourceMode === "server") {
    return {
      lead: t(
        "ai_assist_web_search_status_server",
        "Using this server's pre-configured web search.",
      ),
      providers: [],
      notes: [],
      configured: true,
    };
  }

  const getName = (spec: (typeof PROVIDER_SPECS)[number]) =>
    spec.nameKey ? t(spec.nameKey, spec.name) : spec.name;

  const providers = PROVIDER_SPECS.flatMap((spec) => {
    const config = settings.providers?.[spec.key] as
      | ProviderConfig
      | undefined;
    const count = config?.enabled ? (config[spec.list]?.length ?? 0) : 0;
    return count ? [`${getName(spec)} (${formatUnitCount(count, spec.unit, t)})`] : [];
  });
  const primarySpec = PROVIDER_SPECS.find(
    (spec) => spec.key === (settings.primaryProvider ?? "searxng"),
  );
  const primary = primarySpec ? getName(primarySpec) : "SearXNG";
  const rotation =
    settings.rotationStrategy === "provider-priority"
      ? t(
          "ai_assist_web_search_rotation_priority",
          "Provider priority: __primary__ first, then the other available providers.",
          { primary },
        )
      : settings.rotationStrategy === "sticky"
        ? t(
            "ai_assist_web_search_rotation_sticky",
            "Sticky: prefer the last successful provider.",
          )
        : t(
            "ai_assist_web_search_rotation_round_robin",
            "Round-robin: take turns across active providers.",
          );
  return {
    lead: t("ai_assist_web_search_status_custom", "Using your own web search:"),
    providers,
    notes: [rotation],
    configured: providers.length > 0,
  };
}
