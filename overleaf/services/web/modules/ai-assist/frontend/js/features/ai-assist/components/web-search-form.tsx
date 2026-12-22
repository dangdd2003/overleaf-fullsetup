import HoverHint from '@/shared/components/hover-hint'
import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import ResearchCacheFields from "./admin/research-cache-fields";
import OLButton from "@/shared/components/ol/ol-button";
import OLFormCheckbox from "@/shared/components/ol/ol-form-checkbox";
import OLFormGroup from "@/shared/components/ol/ol-form-group";
import OLFormLabel from "@/shared/components/ol/ol-form-label";
import OLFormSelect from "@/shared/components/ol/ol-form-select";
import DropdownSetting from "@/features/ide-settings/components/dropdown-setting";
import MaterialIcon from "@/shared/components/material-icon";
import Notification from "@/shared/components/notification";
import { SiteIcon } from "./agent/site-icon";
import {
  getWebSearchLabel,
  getWebSearchLinkLabel,
  getWebSearchNote,
  ListSetting,
  ProviderCard,
  SettingsGroup,
  TextSetting,
  WEB_SEARCH_LABELS,
  WEB_SEARCH_LINKS,
} from "./web-search-settings";
import WebsearchapiOptions, {
  draftFromWebsearchapi,
  websearchapiOptionsFromDraft,
} from "./websearchapi-options";
import TavilyOptions, {
  draftFromTavily,
  tavilyOptionsFromDraft,
} from "./tavily-options";
import FirecrawlOptions, {
  draftFromFirecrawl,
  firecrawlOptionsFromDraft,
} from "./firecrawl-options";
import JinaOptions, {
  draftFromJina,
  jinaOptionsFromDraft,
} from "./jina-options";
import LangsearchOptions, {
  draftFromLangsearch,
  langsearchOptionsFromDraft,
} from "./langsearch-options";
import ExaOptions, { draftFromExa, exaOptionsFromDraft } from "./exa-options";
import TinyfishOptions, {
  draftFromTinyfish,
  tinyfishOptionsFromDraft,
} from "./tinyfish-options";
import ParallelOptions, {
  draftFromParallel,
  parallelOptionsFromDraft,
} from "./parallel-options";
import McpOptions, { draftFromMcp, mcpOptionsFromDraft } from "./mcp-options";
import {
  testWebSearch,
  WebSearchTestOutcome,
} from "../providers/server-client";
import {
  ExaProviderConfig,
  FirecrawlProviderConfig,
  FirecrawlSelfHostedProviderConfig,
  JinaProviderConfig,
  LangsearchProviderConfig,
  McpProviderConfig,
  MultiWebSearchSettings,
  ParallelProviderConfig,
  ProviderError,
  SearxngProviderConfig,
  TavilyProviderConfig,
  TinyfishProviderConfig,
  WebSearchPrimaryProvider,
  WebSearchProviderType,
  WebSearchRotationStrategy,
  WebSearchSettings,
  WebSearchSourceMode,
  WEB_SEARCH_DEFAULTS,
  WebsearchapiProviderConfig,
} from "../providers/types";
import { isServerWebSearchAvailable } from "../provider-store";
import { ACTION_NOTICE_MS, useAutoDismiss } from "@/shared/hooks/use-auto-dismiss";

const KEY_STATUS_STYLE = {
  works: { icon: "check_circle", bg: "success" },
  alive: { icon: "check", bg: "info" },
  dead: { icon: "error", bg: "danger" },
} as const;

const ALL_PROVIDERS: WebSearchProviderType[] = [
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

const nonBlank = (values: string[]) =>
  values.map((v) => v.trim()).filter(Boolean);

type Probe =
  | { state: "idle" }
  | { state: "busy" }
  | { state: "tested"; outcome: WebSearchTestOutcome }
  | { state: "failed"; message: string };

export default function WebSearchForm({
  initial,
  onSave,
  onCancel,
  admin = false,
}: {
  initial?: WebSearchSettings;
  onSave: (values: MultiWebSearchSettings) => void;
  onCancel: () => void;
  admin?: boolean;
}) {
  const { t } = useTranslation();
  const isMulti = initial && "providers" in initial;
  const legacy =
    !isMulti && initial && "type" in initial ? initial : undefined;
  const legacyType = legacy ? legacy.type : null;
  const multi = isMulti ? (initial as MultiWebSearchSettings) : undefined;
  const serverAvailable = !admin && isServerWebSearchAvailable();
  const [academicSearch, setAcademicSearch] = useState(initial?.academicSearch === true);
  const [cacheDraft, setCacheDraft] = useState(() => ({
    cacheHours: initial?.cacheHours?.toString() ?? "",
    maxCachedSearches: initial?.maxCachedSearches?.toString() ?? "",
    maxCachedPages: initial?.maxCachedPages?.toString() ?? "",
  }));
  const cachePreferences = () => Object.fromEntries(
    (Object.keys(WEB_SEARCH_DEFAULTS) as Array<keyof typeof WEB_SEARCH_DEFAULTS>)
      .flatMap((key) => {
        const raw = cacheDraft[key].trim();
        const value = Number(raw);
        const { min, max } = WEB_SEARCH_DEFAULTS[key];
        return raw && Number.isFinite(value)
          ? [[key, Math.min(max, Math.max(min, Math.trunc(value)))]]
          : [];
      }),
  );

  const [sourceMode, setSourceMode] = useState<WebSearchSourceMode>(() => {
    if (
      initial &&
      "sourceMode" in initial &&
      (initial.sourceMode === "server" || initial.sourceMode === "custom")
    ) {
      return initial.sourceMode;
    }
    return serverAvailable && !initial ? "server" : "custom";
  });

  const initialOllama = isMulti
    ? multi?.providers?.ollama
    : legacy?.type === "ollama"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialSearxng: SearxngProviderConfig | undefined = isMulti
    ? multi?.providers?.searxng
    : legacy?.type === "searxng"
      ? {
          enabled: true,
          baseUrls: [legacy.baseUrl],
        }
      : undefined;

  const initialWebsearchapi: WebsearchapiProviderConfig | undefined = isMulti
    ? multi?.providers?.websearchapi
    : legacy?.type === "websearchapi"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialTavily: TavilyProviderConfig | undefined = isMulti
    ? multi?.providers?.tavily
    : legacy?.type === "tavily"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialFirecrawl: FirecrawlProviderConfig | undefined = isMulti
    ? multi?.providers?.firecrawl
    : legacy?.type === "firecrawl"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialFirecrawlSelfHosted:
    | FirecrawlSelfHostedProviderConfig
    | undefined = isMulti
    ? multi?.providers?.firecrawlSelfHosted
    : legacy?.type === "firecrawlSelfHosted"
      ? { enabled: true, baseUrls: [legacy.baseUrl] }
      : undefined;

  const initialJina: JinaProviderConfig | undefined = isMulti
    ? multi?.providers?.jina
    : legacy?.type === "jina"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialLangsearch: LangsearchProviderConfig | undefined = isMulti
    ? multi?.providers?.langsearch
    : legacy?.type === "langsearch"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialExa: ExaProviderConfig | undefined = isMulti
    ? multi?.providers?.exa
    : legacy?.type === "exa"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialTinyfish: TinyfishProviderConfig | undefined = isMulti
    ? multi?.providers?.tinyfish
    : legacy?.type === "tinyfish"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialParallel: ParallelProviderConfig | undefined = isMulti
    ? multi?.providers?.parallel
    : legacy?.type === "parallel"
      ? { enabled: true, apiKeys: [legacy.apiKey] }
      : undefined;

  const initialMcp: McpProviderConfig | undefined = isMulti
    ? multi?.providers?.mcp
    : legacy?.type === "mcp"
      ? {
          enabled: true,
          serverUrls: [legacy.baseUrl],
          headers: legacy.headers,
        }
      : undefined;

  const [addedProviders, setAddedProviders] = useState<WebSearchProviderType[]>(
    () => {
      const candidates: readonly {
        type: WebSearchProviderType;
        config?: {
          enabled?: boolean;
          baseUrls?: string[];
          apiKeys?: string[];
          serverUrls?: string[];
        };
      }[] = [
        { type: "searxng", config: initialSearxng },
        { type: "ollama", config: initialOllama },
        { type: "websearchapi", config: initialWebsearchapi },
        { type: "tavily", config: initialTavily },
        { type: "firecrawl", config: initialFirecrawl },
        { type: "firecrawlSelfHosted", config: initialFirecrawlSelfHosted },
        { type: "jina", config: initialJina },
        { type: "langsearch", config: initialLangsearch },
        { type: "exa", config: initialExa },
        { type: "tinyfish", config: initialTinyfish },
        { type: "parallel", config: initialParallel },
        { type: "mcp", config: initialMcp },
      ];
      return candidates
        .filter(({ type, config }) => {
          if (!config) return false;
          const endpoints =
            config.baseUrls ?? config.apiKeys ?? config.serverUrls;
          return (
            config.enabled ||
            (endpoints && endpoints.length > 0) ||
            legacyType === type
          );
        })
        .map(({ type }) => type);
    },
  );

  const [expandedProviders, setExpandedProviders] = useState<
    WebSearchProviderType[]
  >([]);

  const [isAddingProvider, setIsAddingProvider] = useState(false);
  const [selectedNewProvider, setSelectedNewProvider] = useState<
    WebSearchProviderType | ""
  >("");

  const [rotationStrategy, setRotationStrategy] =
    useState<WebSearchRotationStrategy>(
      (isMulti && multi?.rotationStrategy) || "round-robin",
    );
  const [primaryProvider, setPrimaryProvider] =
    useState<WebSearchPrimaryProvider>(
      (isMulti && multi?.primaryProvider) ||
        (legacyType && ALL_PROVIDERS.includes(legacyType)
          ? legacyType
          : "searxng"),
    );

  const [searxngEnabled, setSearxngEnabled] = useState(
    initialSearxng?.enabled ?? (legacyType === "searxng" || false),
  );
  const [searxngUrls, setSearxngUrls] = useState<string[]>(
    initialSearxng?.baseUrls && initialSearxng.baseUrls.length > 0
      ? initialSearxng.baseUrls
      : [""],
  );
  const [defaultCategories, setDefaultCategories] = useState(
    initialSearxng?.defaultCategories ?? "",
  );
  const [defaultLanguage, setDefaultLanguage] = useState(
    initialSearxng?.defaultLanguage ?? "",
  );
  const [searxngTimeRange, setSearxngTimeRange] = useState<string>(
    initialSearxng?.timeRange ?? "",
  );
  const [searxngSafeSearch, setSearxngSafeSearch] = useState<string>(
    initialSearxng?.safeSearch === undefined
      ? ""
      : String(initialSearxng.safeSearch),
  );

  const [ollamaEnabled, setOllamaEnabled] = useState(
    initialOllama?.enabled ?? legacyType === "ollama",
  );
  const [ollamaMaxResults, setOllamaMaxResults] = useState(
    initialOllama && "maxResults" in initialOllama && initialOllama.maxResults
      ? String(initialOllama.maxResults)
      : "",
  );
  const [ollamaKeys, setOllamaKeys] = useState<string[]>(
    initialOllama?.apiKeys && initialOllama.apiKeys.length > 0
      ? initialOllama.apiKeys
      : [""],
  );

  const [websearchapiEnabled, setWebsearchapiEnabled] = useState(
    initialWebsearchapi?.enabled ?? legacyType === "websearchapi",
  );
  const [websearchapiKeys, setWebsearchapiKeys] = useState<string[]>(
    initialWebsearchapi?.apiKeys && initialWebsearchapi.apiKeys.length > 0
      ? initialWebsearchapi.apiKeys
      : [""],
  );

  const [websearchapiDraft, setWebsearchapiDraft] = useState(() =>
    draftFromWebsearchapi(initialWebsearchapi),
  );

  const [tavilyEnabled, setTavilyEnabled] = useState(
    initialTavily?.enabled ?? legacyType === "tavily",
  );
  const [tavilyKeys, setTavilyKeys] = useState<string[]>(
    initialTavily?.apiKeys && initialTavily.apiKeys.length > 0
      ? initialTavily.apiKeys
      : [""],
  );
  const [tavilyDraft, setTavilyDraft] = useState(() =>
    draftFromTavily(initialTavily),
  );

  const [firecrawlEnabled, setFirecrawlEnabled] = useState(
    initialFirecrawl?.enabled ?? legacyType === "firecrawl",
  );
  const [firecrawlKeys, setFirecrawlKeys] = useState<string[]>(
    initialFirecrawl?.apiKeys && initialFirecrawl.apiKeys.length > 0
      ? initialFirecrawl.apiKeys
      : [""],
  );
  const [firecrawlDraft, setFirecrawlDraft] = useState(() =>
    draftFromFirecrawl(initialFirecrawl),
  );

  const [firecrawlSelfHostedEnabled, setFirecrawlSelfHostedEnabled] = useState(
    initialFirecrawlSelfHosted?.enabled ?? legacyType === "firecrawlSelfHosted",
  );
  const [firecrawlSelfHostedUrls, setFirecrawlSelfHostedUrls] = useState<
    string[]
  >(
    initialFirecrawlSelfHosted?.baseUrls &&
      initialFirecrawlSelfHosted.baseUrls.length > 0
      ? initialFirecrawlSelfHosted.baseUrls
      : [""],
  );
  const [firecrawlSelfHostedDraft, setFirecrawlSelfHostedDraft] = useState(() =>
    draftFromFirecrawl(initialFirecrawlSelfHosted),
  );

  const [jinaEnabled, setJinaEnabled] = useState(
    initialJina?.enabled ?? legacyType === "jina",
  );
  const [jinaKeys, setJinaKeys] = useState<string[]>(
    initialJina?.apiKeys && initialJina.apiKeys.length > 0
      ? initialJina.apiKeys
      : [""],
  );
  const [jinaDraft, setJinaDraft] = useState(() => draftFromJina(initialJina));

  const [langsearchEnabled, setLangsearchEnabled] = useState(
    initialLangsearch?.enabled ?? legacyType === "langsearch",
  );
  const [langsearchKeys, setLangsearchKeys] = useState<string[]>(
    initialLangsearch?.apiKeys && initialLangsearch.apiKeys.length > 0
      ? initialLangsearch.apiKeys
      : [""],
  );
  const [langsearchDraft, setLangsearchDraft] = useState(() =>
    draftFromLangsearch(initialLangsearch),
  );

  const [exaEnabled, setExaEnabled] = useState(
    initialExa?.enabled ?? legacyType === "exa",
  );
  const [exaKeys, setExaKeys] = useState<string[]>(
    initialExa?.apiKeys && initialExa.apiKeys.length > 0
      ? initialExa.apiKeys
      : [""],
  );
  const [exaDraft, setExaDraft] = useState(() => draftFromExa(initialExa));

  const [tinyfishEnabled, setTinyfishEnabled] = useState(
    initialTinyfish?.enabled ?? legacyType === "tinyfish",
  );
  const [tinyfishKeys, setTinyfishKeys] = useState<string[]>(
    initialTinyfish?.apiKeys && initialTinyfish.apiKeys.length > 0
      ? initialTinyfish.apiKeys
      : [""],
  );
  const [tinyfishDraft, setTinyfishDraft] = useState(() =>
    draftFromTinyfish(initialTinyfish),
  );

  const [parallelEnabled, setParallelEnabled] = useState(
    initialParallel?.enabled ?? legacyType === "parallel",
  );
  const [parallelKeys, setParallelKeys] = useState<string[]>(
    initialParallel?.apiKeys && initialParallel.apiKeys.length > 0
      ? initialParallel.apiKeys
      : [""],
  );
  const [parallelDraft, setParallelDraft] = useState(() =>
    draftFromParallel(initialParallel),
  );

  const [mcpEnabled, setMcpEnabled] = useState(
    initialMcp?.enabled ?? legacyType === "mcp",
  );
  const [mcpDraft, setMcpDraft] = useState(() => draftFromMcp(initialMcp));

  const [probe, setProbe] = useState<Probe>({ state: "idle" });
  // Keep failed checks visible while an administrator corrects the configuration.
  const [failedProbe, setFailedProbe] = useState<Probe | null>(null);
  useAutoDismiss(!admin && Boolean(failedProbe), () => {
    setFailedProbe(null);
    setProbe(current => current.state === "busy" ? current : { state: "idle" });
  }, ACTION_NOTICE_MS, failedProbe);
  const probePassed = probe.state === "tested" && probe.outcome.anySuccess;
  useAutoDismiss(
    probePassed,
    () => setProbe(current => current.state === "busy" ? current : { state: "idle" }),
    ACTION_NOTICE_MS,
    probe,
  );
  const shownProbe: Probe = probePassed ? probe : failedProbe ?? probe;
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  const validSearxngUrls = nonBlank(searxngUrls);
  const validOllamaKeys = nonBlank(ollamaKeys);
  const validWebsearchapiKeys = nonBlank(websearchapiKeys);

  const validTavilyKeys = nonBlank(tavilyKeys);
  const validFirecrawlKeys = nonBlank(firecrawlKeys);
  const validFirecrawlSelfHostedUrls = nonBlank(firecrawlSelfHostedUrls);
  const validJinaKeys = nonBlank(jinaKeys);
  const validLangsearchKeys = nonBlank(langsearchKeys);
  const validExaKeys = nonBlank(exaKeys);
  const validTinyfishKeys = nonBlank(tinyfishKeys);
  const validParallelKeys = nonBlank(parallelKeys);
  const validMcpUrls = nonBlank(mcpDraft.serverUrls);

  const isProviderValid = useCallback(
    (type: WebSearchProviderType) => {
      switch (type) {
        case "searxng":
          return searxngEnabled && validSearxngUrls.length > 0;
        case "ollama":
          return ollamaEnabled && validOllamaKeys.length > 0;
        case "websearchapi":
          return websearchapiEnabled && validWebsearchapiKeys.length > 0;
        case "tavily":
          return tavilyEnabled && validTavilyKeys.length > 0;
        case "firecrawl":
          return firecrawlEnabled && validFirecrawlKeys.length > 0;
        case "firecrawlSelfHosted":
          return (
            firecrawlSelfHostedEnabled &&
            validFirecrawlSelfHostedUrls.length > 0
          );
        case "jina":
          return jinaEnabled && validJinaKeys.length > 0;
        case "langsearch":
          return langsearchEnabled && validLangsearchKeys.length > 0;
        case "exa":
          return exaEnabled && validExaKeys.length > 0;
        case "tinyfish":
          return tinyfishEnabled && validTinyfishKeys.length > 0;
        case "parallel":
          return parallelEnabled && validParallelKeys.length > 0;
        case "mcp":
          return mcpEnabled && validMcpUrls.length > 0;
        default:
          return false;
      }
    },
    [
      searxngEnabled,
      validSearxngUrls.length,
      ollamaEnabled,
      validOllamaKeys.length,
      websearchapiEnabled,
      validWebsearchapiKeys.length,
      tavilyEnabled,
      validTavilyKeys.length,
      firecrawlEnabled,
      validFirecrawlKeys.length,
      firecrawlSelfHostedEnabled,
      validFirecrawlSelfHostedUrls.length,
      jinaEnabled,
      validJinaKeys.length,
      langsearchEnabled,
      validLangsearchKeys.length,
      exaEnabled,
      validExaKeys.length,
      tinyfishEnabled,
      validTinyfishKeys.length,
      parallelEnabled,
      validParallelKeys.length,
      mcpEnabled,
      validMcpUrls.length,
    ],
  );

  const isProviderConfigured = useCallback(
    (type: WebSearchProviderType) => {
      switch (type) {
        case "searxng":
          return validSearxngUrls.length > 0;
        case "ollama":
          return validOllamaKeys.length > 0;
        case "websearchapi":
          return validWebsearchapiKeys.length > 0;
        case "tavily":
          return validTavilyKeys.length > 0;
        case "firecrawl":
          return validFirecrawlKeys.length > 0;
        case "firecrawlSelfHosted":
          return validFirecrawlSelfHostedUrls.length > 0;
        case "jina":
          return validJinaKeys.length > 0;
        case "langsearch":
          return validLangsearchKeys.length > 0;
        case "exa":
          return validExaKeys.length > 0;
        case "tinyfish":
          return validTinyfishKeys.length > 0;
        case "parallel":
          return validParallelKeys.length > 0;
        case "mcp":
          return validMcpUrls.length > 0;
        default:
          return false;
      }
    },
    [
      validSearxngUrls.length,
      validOllamaKeys.length,
      validWebsearchapiKeys.length,
      validTavilyKeys.length,
      validFirecrawlKeys.length,
      validFirecrawlSelfHostedUrls.length,
      validJinaKeys.length,
      validLangsearchKeys.length,
      validExaKeys.length,
      validTinyfishKeys.length,
      validParallelKeys.length,
      validMcpUrls.length,
    ],
  );

  const effectiveProviders = useMemo(() => {
    if (
      isAddingProvider &&
      selectedNewProvider &&
      isProviderConfigured(selectedNewProvider) &&
      !addedProviders.includes(selectedNewProvider)
    ) {
      return [...addedProviders, selectedNewProvider];
    }
    return addedProviders;
  }, [
    isAddingProvider,
    selectedNewProvider,
    isProviderConfigured,
    addedProviders,
  ]);

  const activeProviders = effectiveProviders.filter(type =>
    addedProviders.includes(type) ? isProviderValid(type) : isProviderConfigured(type),
  );
  const effectivePrimary = activeProviders.includes(primaryProvider)
    ? primaryProvider
    : activeProviders[0] ?? "searxng";

  const complete =
    sourceMode === "server" ||
    (admin && (academicSearch || initial?.academicSearch === true)) ||
    activeProviders.length > 0;

  const current = (): MultiWebSearchSettings => {
    if (sourceMode === "server") {
      return {
        sourceMode: "server",
        providers: {},
        ...cachePreferences(),
      };
    }

    const providers: MultiWebSearchSettings["providers"] = {};

    if (effectiveProviders.includes("searxng")) {
      providers.searxng = {
        enabled: addedProviders.includes("searxng") ? searxngEnabled : true,
        baseUrls: validSearxngUrls,
        ...(defaultCategories.trim()
          ? { defaultCategories: defaultCategories.trim() }
          : {}),
        ...(defaultLanguage.trim()
          ? { defaultLanguage: defaultLanguage.trim() }
          : {}),
        ...(searxngTimeRange
          ? {
              timeRange: searxngTimeRange as SearxngProviderConfig["timeRange"],
            }
          : {}),
        ...(searxngSafeSearch
          ? {
              safeSearch: Number(
                searxngSafeSearch,
              ) as SearxngProviderConfig["safeSearch"],
            }
          : {}),
      };
    }

    if (effectiveProviders.includes("ollama")) {
      providers.ollama = {
        enabled: addedProviders.includes("ollama") ? ollamaEnabled : true,
        apiKeys: validOllamaKeys,
        ...(ollamaMaxResults.trim() &&
        Number.isFinite(Math.trunc(Number(ollamaMaxResults)))
          ? {
              maxResults: Math.min(
                10,
                Math.max(1, Math.trunc(Number(ollamaMaxResults))),
              ),
            }
          : {}),
      };
    }

    if (effectiveProviders.includes("websearchapi")) {
      providers.websearchapi = {
        enabled: addedProviders.includes("websearchapi")
          ? websearchapiEnabled
          : true,
        apiKeys: validWebsearchapiKeys,
        ...websearchapiOptionsFromDraft(websearchapiDraft),
      };
    }

    if (effectiveProviders.includes("tavily")) {
      providers.tavily = {
        enabled: addedProviders.includes("tavily") ? tavilyEnabled : true,
        apiKeys: validTavilyKeys,
        ...tavilyOptionsFromDraft(tavilyDraft),
      };
    }

    if (effectiveProviders.includes("firecrawl")) {
      providers.firecrawl = {
        enabled: addedProviders.includes("firecrawl") ? firecrawlEnabled : true,
        apiKeys: validFirecrawlKeys,
        ...firecrawlOptionsFromDraft(firecrawlDraft, { cloud: true }),
      };
    }

    if (effectiveProviders.includes("firecrawlSelfHosted")) {
      providers.firecrawlSelfHosted = {
        enabled: addedProviders.includes("firecrawlSelfHosted")
          ? firecrawlSelfHostedEnabled
          : true,
        baseUrls: validFirecrawlSelfHostedUrls,
        ...firecrawlOptionsFromDraft(firecrawlSelfHostedDraft, {
          cloud: false,
        }),
      };
    }

    if (effectiveProviders.includes("jina")) {
      providers.jina = {
        enabled: addedProviders.includes("jina") ? jinaEnabled : true,
        apiKeys: validJinaKeys,
        ...jinaOptionsFromDraft(jinaDraft),
      };
    }

    if (effectiveProviders.includes("langsearch")) {
      providers.langsearch = {
        enabled: addedProviders.includes("langsearch")
          ? langsearchEnabled
          : true,
        apiKeys: validLangsearchKeys,
        ...langsearchOptionsFromDraft(langsearchDraft),
      };
    }

    if (effectiveProviders.includes("exa")) {
      providers.exa = {
        enabled: addedProviders.includes("exa") ? exaEnabled : true,
        apiKeys: validExaKeys,
        ...exaOptionsFromDraft(exaDraft),
      };
    }

    if (effectiveProviders.includes("tinyfish")) {
      providers.tinyfish = {
        enabled: addedProviders.includes("tinyfish") ? tinyfishEnabled : true,
        apiKeys: validTinyfishKeys,
        ...tinyfishOptionsFromDraft(tinyfishDraft),
      };
    }

    if (effectiveProviders.includes("parallel")) {
      providers.parallel = {
        enabled: addedProviders.includes("parallel") ? parallelEnabled : true,
        apiKeys: validParallelKeys,
        ...parallelOptionsFromDraft(parallelDraft),
      };
    }

    if (effectiveProviders.includes("mcp")) {
      providers.mcp = {
        enabled: addedProviders.includes("mcp") ? mcpEnabled : true,
        ...mcpOptionsFromDraft(mcpDraft),
      };
    }

    return {
      sourceMode: "custom",
      providers,
      rotationStrategy,
      primaryProvider: effectivePrimary,
      ...(academicSearch ? { academicSearch: true } : {}),
      ...cachePreferences(),
    };
  };

  const hasAnyConfigured =
    validSearxngUrls.length > 0 ||
    validOllamaKeys.length > 0 ||
    validWebsearchapiKeys.length > 0 ||
    validTavilyKeys.length > 0 ||
    validFirecrawlKeys.length > 0 ||
    validFirecrawlSelfHostedUrls.length > 0 ||
    validJinaKeys.length > 0 ||
    validLangsearchKeys.length > 0 ||
    validExaKeys.length > 0 ||
    validTinyfishKeys.length > 0 ||
    validParallelKeys.length > 0 ||
    validMcpUrls.length > 0;

  const buildTestSettings = ():
    | (MultiWebSearchSettings & { forTest: true })
    | null => {
    const providers: MultiWebSearchSettings["providers"] = {};

    const isTarget = (type: WebSearchProviderType) => {
      if (addedProviders.includes(type)) {
        switch (type) {
          case "searxng":
            return searxngEnabled;
          case "ollama":
            return ollamaEnabled;
          case "websearchapi":
            return websearchapiEnabled;
          case "tavily":
            return tavilyEnabled;
          case "firecrawl":
            return firecrawlEnabled;
          case "firecrawlSelfHosted":
            return firecrawlSelfHostedEnabled;
          case "jina":
            return jinaEnabled;
          case "langsearch":
            return langsearchEnabled;
          case "exa":
            return exaEnabled;
          case "tinyfish":
            return tinyfishEnabled;
          case "parallel":
            return parallelEnabled;
          case "mcp":
            return mcpEnabled;
          default:
            return false;
        }
      }
      return isAddingProvider && selectedNewProvider === type;
    };

    if (isTarget("searxng") && validSearxngUrls.length > 0) {
      providers.searxng = {
        enabled: true,
        baseUrls: validSearxngUrls,
        ...(defaultCategories.trim()
          ? { defaultCategories: defaultCategories.trim() }
          : {}),
        ...(defaultLanguage.trim()
          ? { defaultLanguage: defaultLanguage.trim() }
          : {}),
        ...(searxngTimeRange
          ? {
              timeRange: searxngTimeRange as SearxngProviderConfig["timeRange"],
            }
          : {}),
        ...(searxngSafeSearch
          ? {
              safeSearch: Number(
                searxngSafeSearch,
              ) as SearxngProviderConfig["safeSearch"],
            }
          : {}),
      };
    }

    if (isTarget("ollama") && validOllamaKeys.length > 0) {
      providers.ollama = {
        enabled: true,
        apiKeys: validOllamaKeys,
        ...(ollamaMaxResults.trim() &&
        Number.isFinite(Math.trunc(Number(ollamaMaxResults)))
          ? {
              maxResults: Math.min(
                10,
                Math.max(1, Math.trunc(Number(ollamaMaxResults))),
              ),
            }
          : {}),
      };
    }

    if (isTarget("websearchapi") && validWebsearchapiKeys.length > 0) {
      providers.websearchapi = {
        enabled: true,
        apiKeys: validWebsearchapiKeys,
        ...websearchapiOptionsFromDraft(websearchapiDraft),
      };
    }

    if (isTarget("tavily") && validTavilyKeys.length > 0) {
      providers.tavily = {
        enabled: true,
        apiKeys: validTavilyKeys,
        ...tavilyOptionsFromDraft(tavilyDraft),
      };
    }

    if (isTarget("firecrawl") && validFirecrawlKeys.length > 0) {
      providers.firecrawl = {
        enabled: true,
        apiKeys: validFirecrawlKeys,
        ...firecrawlOptionsFromDraft(firecrawlDraft, { cloud: true }),
      };
    }

    if (
      isTarget("firecrawlSelfHosted") &&
      validFirecrawlSelfHostedUrls.length > 0
    ) {
      providers.firecrawlSelfHosted = {
        enabled: true,
        baseUrls: validFirecrawlSelfHostedUrls,
        ...firecrawlOptionsFromDraft(firecrawlSelfHostedDraft, {
          cloud: false,
        }),
      };
    }

    if (isTarget("jina") && validJinaKeys.length > 0) {
      providers.jina = {
        enabled: true,
        apiKeys: validJinaKeys,
        ...jinaOptionsFromDraft(jinaDraft),
      };
    }

    if (isTarget("langsearch") && validLangsearchKeys.length > 0) {
      providers.langsearch = {
        enabled: true,
        apiKeys: validLangsearchKeys,
        ...langsearchOptionsFromDraft(langsearchDraft),
      };
    }

    if (isTarget("exa") && validExaKeys.length > 0) {
      providers.exa = {
        enabled: true,
        apiKeys: validExaKeys,
        ...exaOptionsFromDraft(exaDraft),
      };
    }

    if (isTarget("tinyfish") && validTinyfishKeys.length > 0) {
      providers.tinyfish = {
        enabled: true,
        apiKeys: validTinyfishKeys,
        ...tinyfishOptionsFromDraft(tinyfishDraft),
      };
    }

    if (isTarget("parallel") && validParallelKeys.length > 0) {
      providers.parallel = {
        enabled: true,
        apiKeys: validParallelKeys,
        ...parallelOptionsFromDraft(parallelDraft),
      };
    }

    if (isTarget("mcp") && validMcpUrls.length > 0) {
      providers.mcp = {
        enabled: true,
        ...mcpOptionsFromDraft(mcpDraft),
      };
    }

    if (Object.keys(providers).length === 0) {
      return null;
    }

    const available = Object.keys(providers) as WebSearchProviderType[];
    const effectivePrimary = available.includes(primaryProvider)
      ? primaryProvider
      : available[0] || "searxng";

    return {
      sourceMode: "custom",
      providers,
      rotationStrategy,
      primaryProvider: effectivePrimary,
      forTest: true,
    };
  };

  const onTest = async () => {
    if (!admin) setFailedProbe(null);
    setProbe({ state: "busy" });
    try {
      const payload = buildTestSettings();
      if (!payload) {
        const failed: Probe = {
          state: "failed",
          message: t(
            "ai_assist_ws_test_missing_credentials",
            "Please enter an API key or instance URL first.",
          ),
        };
        setFailedProbe(failed);
        setProbe(failed);
        return;
      }
      const outcome = await testWebSearch(payload);
      const tested: Probe = { state: "tested", outcome };
      setFailedProbe(outcome.anySuccess ? null : tested);
      setProbe(tested);
    } catch (error: unknown) {
      const message =
        error instanceof ProviderError
          ? error.message
          : (error as Partial<ProviderError> | undefined)?.message ||
            t("ai_assist_ws_test_failed", "The search test failed.");
      const failed: Probe = {
        state: "failed",
        message,
      };
      setFailedProbe(failed);
      setProbe(failed);
    }
  };

  const toggleExpand = useCallback((type: WebSearchProviderType) => {
    setExpandedProviders((prev) =>
      prev.includes(type) ? prev.filter((p) => p !== type) : [...prev, type],
    );
  }, []);

  const handleToggleProvider = useCallback(
    (type: WebSearchProviderType, enabled: boolean) => {
      setProbe({ state: "idle" });
      switch (type) {
        case "searxng":
          setSearxngEnabled(enabled);
          break;
        case "ollama":
          setOllamaEnabled(enabled);
          break;
        case "websearchapi":
          setWebsearchapiEnabled(enabled);
          break;
        case "tavily":
          setTavilyEnabled(enabled);
          break;
        case "firecrawl":
          setFirecrawlEnabled(enabled);
          break;
        case "firecrawlSelfHosted":
          setFirecrawlSelfHostedEnabled(enabled);
          break;
        case "jina":
          setJinaEnabled(enabled);
          break;
        case "langsearch":
          setLangsearchEnabled(enabled);
          break;
        case "exa":
          setExaEnabled(enabled);
          break;
        case "tinyfish":
          setTinyfishEnabled(enabled);
          break;
        case "parallel":
          setParallelEnabled(enabled);
          break;
        case "mcp":
          setMcpEnabled(enabled);
          break;
      }
    },
    [],
  );

  const handleAddProvider = useCallback((type: WebSearchProviderType) => {
    setSourceMode("custom");
    setAddedProviders((prev) => (prev.includes(type) ? prev : [...prev, type]));
    setExpandedProviders([]);
    switch (type) {
      case "searxng":
        setSearxngEnabled(true);
        break;
      case "ollama":
        setOllamaEnabled(true);
        break;
      case "websearchapi":
        setWebsearchapiEnabled(true);
        break;
      case "tavily":
        setTavilyEnabled(true);
        break;
      case "firecrawl":
        setFirecrawlEnabled(true);
        break;
      case "firecrawlSelfHosted":
        setFirecrawlSelfHostedEnabled(true);
        break;
      case "jina":
        setJinaEnabled(true);
        break;
      case "langsearch":
        setLangsearchEnabled(true);
        break;
      case "exa":
        setExaEnabled(true);
        break;
      case "tinyfish":
        setTinyfishEnabled(true);
        break;
      case "parallel":
        setParallelEnabled(true);
        break;
      case "mcp":
        setMcpEnabled(true);
        break;
    }
    setIsAddingProvider(false);
    setSelectedNewProvider("");
    setProbe({ state: "idle" });
  }, []);

  const handleRemoveProvider = useCallback(
    (type: WebSearchProviderType) => {
      setAddedProviders((prev) => {
        const next = prev.filter((p) => p !== type);
        if (primaryProvider === type) {
          setPrimaryProvider(next[0] || "searxng");
        }
        return next;
      });
      setExpandedProviders((prev) => prev.filter((p) => p !== type));
      setProbe({ state: "idle" });
      switch (type) {
        case "searxng":
          setSearxngEnabled(false);
          setSearxngUrls([""]);
          setDefaultCategories("");
          setDefaultLanguage("");
          break;
        case "ollama":
          setOllamaEnabled(false);
          setOllamaKeys([""]);
          setOllamaMaxResults("");
          break;
        case "websearchapi":
          setWebsearchapiEnabled(false);
          setWebsearchapiKeys([""]);
          setWebsearchapiDraft(draftFromWebsearchapi(undefined));
          break;
        case "tavily":
          setTavilyEnabled(false);
          setTavilyKeys([""]);
          setTavilyDraft(draftFromTavily(undefined));
          break;
        case "firecrawl":
          setFirecrawlEnabled(false);
          setFirecrawlKeys([""]);
          setFirecrawlDraft(draftFromFirecrawl(undefined));
          break;
        case "firecrawlSelfHosted":
          setFirecrawlSelfHostedEnabled(false);
          setFirecrawlSelfHostedUrls([""]);
          setFirecrawlSelfHostedDraft(draftFromFirecrawl(undefined));
          break;
        case "jina":
          setJinaEnabled(false);
          setJinaKeys([""]);
          setJinaDraft(draftFromJina(undefined));
          break;
        case "langsearch":
          setLangsearchEnabled(false);
          setLangsearchKeys([""]);
          setLangsearchDraft(draftFromLangsearch(undefined));
          break;
        case "exa":
          setExaEnabled(false);
          setExaKeys([""]);
          setExaDraft(draftFromExa(undefined));
          break;
        case "tinyfish":
          setTinyfishEnabled(false);
          setTinyfishKeys([""]);
          setTinyfishDraft(draftFromTinyfish(undefined));
          break;
        case "parallel":
          setParallelEnabled(false);
          setParallelKeys([""]);
          setParallelDraft(draftFromParallel(undefined));
          break;
        case "mcp":
          setMcpEnabled(false);
          setMcpDraft(draftFromMcp(undefined));
          break;
      }
    },
    [primaryProvider],
  );

  const getProviderSummary = useCallback(
    (type: WebSearchProviderType): string => {
      const formatCount = (
        count: number,
        oneKey: string,
        oneDefault: string,
        otherKey: string,
        otherDefault: string,
        noneKey: string,
        noneDefault: string,
      ) => {
        if (count <= 0) return t(noneKey, noneDefault);
        return count === 1
          ? t(oneKey, oneDefault)
          : t(otherKey, otherDefault, { count });
      };
      const apiKeySummary = (count: number) =>
        formatCount(
          count,
          "ai_assist_web_search_count_api_key_one",
          "1 API key",
          "ai_assist_web_search_count_api_key_other",
          "__count__ API keys",
          "ai_assist_ws_no_api_keys",
          "No API keys",
        );
      const instanceSummary = (count: number) =>
        formatCount(
          count,
          "ai_assist_web_search_count_instance_one",
          "1 instance",
          "ai_assist_web_search_count_instance_other",
          "__count__ instances",
          "ai_assist_ws_no_instances",
          "No instances",
        );
      switch (type) {
        case "searxng":
          return instanceSummary(validSearxngUrls.length);
        case "ollama":
          return apiKeySummary(validOllamaKeys.length);
        case "websearchapi":
          return apiKeySummary(validWebsearchapiKeys.length);
        case "tavily":
          return apiKeySummary(validTavilyKeys.length);
        case "firecrawl":
          return apiKeySummary(validFirecrawlKeys.length);
        case "firecrawlSelfHosted":
          return instanceSummary(validFirecrawlSelfHostedUrls.length);
        case "jina":
          return apiKeySummary(validJinaKeys.length);
        case "langsearch":
          return apiKeySummary(validLangsearchKeys.length);
        case "exa":
          return apiKeySummary(validExaKeys.length);
        case "tinyfish":
          return apiKeySummary(validTinyfishKeys.length);
        case "parallel":
          return apiKeySummary(validParallelKeys.length);
        case "mcp":
          return formatCount(
            validMcpUrls.length,
            "ai_assist_web_search_count_endpoint_one",
            "1 endpoint",
            "ai_assist_web_search_count_endpoint_other",
            "__count__ endpoints",
            "ai_assist_ws_no_endpoints",
            "No endpoints",
          );
      }
    },
    [
      t,
      validSearxngUrls.length,
      validOllamaKeys.length,
      validWebsearchapiKeys.length,
      validTavilyKeys.length,
      validFirecrawlKeys.length,
      validFirecrawlSelfHostedUrls.length,
      validJinaKeys.length,
      validLangsearchKeys.length,
      validExaKeys.length,
      validTinyfishKeys.length,
      validParallelKeys.length,
      validMcpUrls.length,
    ],
  );

  const getProviderEnabled = useCallback(
    (type: WebSearchProviderType): boolean => {
      switch (type) {
        case "searxng":
          return searxngEnabled;
        case "ollama":
          return ollamaEnabled;
        case "websearchapi":
          return websearchapiEnabled;
        case "tavily":
          return tavilyEnabled;
        case "firecrawl":
          return firecrawlEnabled;
        case "firecrawlSelfHosted":
          return firecrawlSelfHostedEnabled;
        case "jina":
          return jinaEnabled;
        case "langsearch":
          return langsearchEnabled;
        case "exa":
          return exaEnabled;
        case "tinyfish":
          return tinyfishEnabled;
        case "parallel":
          return parallelEnabled;
        case "mcp":
          return mcpEnabled;
      }
    },
    [
      searxngEnabled,
      ollamaEnabled,
      websearchapiEnabled,
      tavilyEnabled,
      firecrawlEnabled,
      firecrawlSelfHostedEnabled,
      jinaEnabled,
      langsearchEnabled,
      exaEnabled,
      tinyfishEnabled,
      parallelEnabled,
      mcpEnabled,
    ],
  );

  const useServerDefault = useCallback(() => {
    onSave({ sourceMode: "server", providers: {} });
  }, [onSave]);

  const renderProviderFields = (type: WebSearchProviderType) => {
    switch (type) {
      case "searxng":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_instances", "Instances")}
            >
              <ListSetting
                id="ai-web-search-searxng-url"
                label={t("ai_assist_ws_instance_urls", "Instance URLs")}
                description={t(
                  "ai_assist_ws_searxng_urls_desc",
                  "Each instance must allow JSON output. Searches rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_url", "URL")}
                values={searxngUrls}
                placeholder="http://searxng:8080"
                onChange={(next) => {
                  setSearxngUrls(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <SettingsGroup
              title={t(
                "ai_assist_ws_group_search_parameters",
                "Search parameters",
              )}
            >
              <TextSetting
                id="ai-web-search-searxng-categories"
                label={t(
                  "ai_assist_ws_searxng_default_categories",
                  "Default categories",
                )}
                description={t(
                  "ai_assist_ws_searxng_default_categories_desc",
                  "Used when the assistant does not pick any, separated by commas.",
                )}
                placeholder="general, science"
                value={defaultCategories}
                onChange={setDefaultCategories}
                wide
              />
              <TextSetting
                id="ai-web-search-searxng-language"
                label={t(
                  "ai_assist_ws_searxng_default_language",
                  "Default language",
                )}
                description={t(
                  "ai_assist_ws_searxng_default_language_desc",
                  "A language code such as en, or all. Used when the assistant does not pick one.",
                )}
                placeholder="en"
                value={defaultLanguage}
                onChange={setDefaultLanguage}
              />
              <DropdownSetting
                id="ai-web-search-searxng-time-range"
                label={t("ai_assist_ws_time_range", "Time range")}
                description={t(
                  "ai_assist_ws_searxng_time_range_desc",
                  "Only results from this window, on engines that support it.",
                )}
                width="wide"
                options={[
                  {
                    value: "",
                    label: t(
                      "ai_assist_ws_opt_any_time_default",
                      "Any time (default)",
                    ),
                  },
                  {
                    value: "day",
                    label: t("ai_assist_ws_opt_past_day", "Past day"),
                  },
                  {
                    value: "week",
                    label: t("ai_assist_ws_opt_past_week", "Past week"),
                  },
                  {
                    value: "month",
                    label: t("ai_assist_ws_opt_past_month", "Past month"),
                  },
                  {
                    value: "year",
                    label: t("ai_assist_ws_opt_past_year", "Past year"),
                  },
                ]}
                value={searxngTimeRange}
                onChange={setSearxngTimeRange}
              />
              <DropdownSetting
                id="ai-web-search-searxng-safe-search"
                label={t("ai_assist_ws_safe_search", "Safe search")}
                description={t(
                  "ai_assist_ws_searxng_safe_search_desc",
                  "Filter explicit results, on engines that support it.",
                )}
                width="wide"
                options={[
                  {
                    value: "",
                    label: t(
                      "ai_assist_ws_opt_instance_default",
                      "Instance default",
                    ),
                  },
                  { value: "0", label: t("ai_assist_ws_opt_off", "Off") },
                  {
                    value: "1",
                    label: t("ai_assist_ws_opt_moderate", "Moderate"),
                  },
                  { value: "2", label: t("ai_assist_ws_opt_strict", "Strict") },
                ]}
                value={searxngSafeSearch}
                onChange={setSearxngSafeSearch}
              />
            </SettingsGroup>
          </>
        );
      case "ollama":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-ollama-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_ollama_keys_desc",
                  "Free keys from your Ollama account, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={ollamaKeys}
                placeholder={t(
                  "ai_assist_ws_ollama_key_placeholder",
                  "Ollama API key",
                )}
                secret
                onChange={(next) => {
                  setOllamaKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <SettingsGroup
              title={t(
                "ai_assist_ws_group_search_parameters",
                "Search parameters",
              )}
            >
              <TextSetting
                id="ai-web-search-ollama-maxResults"
                label={t("ai_assist_ws_max_results", "Max results")}
                description={t(
                  "ai_assist_ws_ollama_max_results_desc",
                  "Results per search, from 1 to 10. Default 10.",
                )}
                placeholder="10"
                type="number"
                min={1}
                max={10}
                value={ollamaMaxResults}
                onChange={(value) => {
                  setOllamaMaxResults(value);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
          </>
        );
      case "websearchapi":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-websearchapi-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_websearchapi_keys_desc",
                  "Keys from your WebSearchAPI.ai dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={websearchapiKeys}
                placeholder={t(
                  "ai_assist_ws_websearchapi_key_placeholder",
                  "WebSearchAPI.ai API key",
                )}
                secret
                onChange={(next) => {
                  setWebsearchapiKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <WebsearchapiOptions
              draft={websearchapiDraft}
              onChange={(next) => {
                setWebsearchapiDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "tavily":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-tavily-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_tavily_keys_desc",
                  "Keys from your Tavily dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={tavilyKeys}
                placeholder="tvly-..."
                secret
                onChange={(next) => {
                  setTavilyKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
              <TextSetting
                id="ai-web-search-tavily-projectId"
                label={t("ai_assist_ws_tavily_project_id", "Project ID")}
                description={t(
                  "ai_assist_ws_tavily_project_id_desc",
                  "Files usage under this Tavily project.",
                )}
                placeholder={t("ai_assist_ws_optional", "Optional")}
                value={tavilyDraft.projectId}
                onChange={(projectId) => {
                  setTavilyDraft({ ...tavilyDraft, projectId });
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <TavilyOptions
              draft={tavilyDraft}
              onChange={(next) => {
                setTavilyDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "firecrawl":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-firecrawl-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_firecrawl_keys_desc",
                  "Keys from your Firecrawl dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={firecrawlKeys}
                placeholder="fc-..."
                secret
                onChange={(next) => {
                  setFirecrawlKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <FirecrawlOptions
              idPrefix="ai-web-search-firecrawl"
              cloud
              draft={firecrawlDraft}
              onChange={(next) => {
                setFirecrawlDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "firecrawlSelfHosted":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_instances", "Instances")}
            >
              <ListSetting
                id="ai-web-search-firecrawlSelfHosted-url"
                label={t("ai_assist_ws_instance_urls", "Instance URLs")}
                description={t(
                  "ai_assist_ws_firecrawl_self_hosted_urls_desc",
                  "The address of each Firecrawl API. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_url", "URL")}
                values={firecrawlSelfHostedUrls}
                placeholder="http://firecrawl:3002"
                onChange={(next) => {
                  setFirecrawlSelfHostedUrls(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <FirecrawlOptions
              idPrefix="ai-web-search-firecrawlSelfHosted"
              cloud={false}
              draft={firecrawlSelfHostedDraft}
              onChange={(next) => {
                setFirecrawlSelfHostedDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "jina":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-jina-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_jina_keys_desc",
                  "Keys from your Jina API dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={jinaKeys}
                placeholder="jina_..."
                secret
                onChange={(next) => {
                  setJinaKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <JinaOptions
              draft={jinaDraft}
              onChange={(next) => {
                setJinaDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "langsearch":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-langsearch-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_langsearch_keys_desc",
                  "Keys from your LangSearch dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={langsearchKeys}
                placeholder="ls-..."
                secret
                onChange={(next) => {
                  setLangsearchKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <LangsearchOptions
              draft={langsearchDraft}
              onChange={(next) => {
                setLangsearchDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "exa":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-exa-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_exa_keys_desc",
                  "Keys from your Exa dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={exaKeys}
                placeholder={t(
                  "ai_assist_ws_exa_key_placeholder",
                  "Exa API key",
                )}
                secret
                onChange={(next) => {
                  setExaKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <ExaOptions
              draft={exaDraft}
              onChange={(next) => {
                setExaDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "tinyfish":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-tinyfish-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_tinyfish_keys_desc",
                  "Keys from agent.tinyfish.ai/api-keys, configured here. Requests rotate across them. Prefix sk-tinyfish-.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={tinyfishKeys}
                placeholder="sk-tinyfish-..."
                secret
                onChange={(next) => {
                  setTinyfishKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <TinyfishOptions
              draft={tinyfishDraft}
              onChange={(next) => {
                setTinyfishDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "parallel":
        return (
          <>
            <SettingsGroup
              title={t("ai_assist_ws_group_authentication", "Authentication")}
            >
              <ListSetting
                id="ai-web-search-parallel-key"
                label={t("ai_assist_ws_api_keys", "API keys")}
                description={t(
                  "ai_assist_ws_parallel_keys_desc",
                  "Keys from your Parallel dashboard, configured here. Requests rotate across them.",
                )}
                itemLabel={t("ai_assist_ws_item_key", "key")}
                values={parallelKeys}
                placeholder={t(
                  "ai_assist_ws_parallel_key_placeholder",
                  "Parallel API key",
                )}
                secret
                onChange={(next) => {
                  setParallelKeys(next);
                  setProbe({ state: "idle" });
                }}
              />
            </SettingsGroup>
            <ParallelOptions
              draft={parallelDraft}
              onChange={(next) => {
                setParallelDraft(next);
                setProbe({ state: "idle" });
              }}
            />
          </>
        );
      case "mcp":
        return (
          <McpOptions
            value={mcpDraft}
            onChange={(next) => {
              setMcpDraft(next);
              setProbe({ state: "idle" });
            }}
          />
        );
    }
  };

  const availableProviders = ALL_PROVIDERS.filter(
    (p) => !addedProviders.includes(p),
  );

  const renderAddProviderBox = () => {
    if (!isAddingProvider) {
      const startAdding = () => {
        setIsAddingProvider(true);
        setSelectedNewProvider("");
      };
      return admin ? (
        <OLButton type="button" variant="secondary" leadingIcon="add" onClick={startAdding}>
          {t("ai_assist_ws_add_provider", "Add search provider")}
        </OLButton>
      ) : (
        <button type="button" className="web-search-add-box w-100" onClick={startAdding}>
          <span className="d-flex align-items-center justify-content-center gap-1">
            <MaterialIcon type="add" />{" "}
            {t("ai_assist_ws_add_provider", "Add search provider")}
          </span>
        </button>
      );
    }

    return (
      <div className="web-search-add-box is-active">
        <OLFormGroup
          controlId="ai-web-search-select-new-provider"
          className="mb-0"
        >
          <div className="d-flex align-items-center justify-content-between mb-2">
            <OLFormLabel className="small fw-semibold mb-0">
              {t("ai_assist_ws_select_provider_to_add", "Select provider to add")}
            </OLFormLabel>
            <OLButton
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => {
                setIsAddingProvider(false);
                setSelectedNewProvider("");
              }}
            >
              {t("cancel", "Cancel")}
            </OLButton>
          </div>
          <OLFormSelect
            size="sm"
            value={selectedNewProvider}
            onChange={(e) => {
              setSelectedNewProvider(
                e.target.value as WebSearchProviderType | "",
              );
              setProbe({ state: "idle" });
            }}
          >
            <option value="">
              {t(
                "ai_assist_ws_choose_provider_placeholder",
                "Choose a provider to configure...",
              )}
            </option>
            {availableProviders.map((p: WebSearchProviderType) => (
              <option key={p} value={p}>
                {getWebSearchLabel(t, p)}
              </option>
            ))}
          </OLFormSelect>
        </OLFormGroup>

        {selectedNewProvider && (
          <div className="web-search-add-box-config mt-3">
            <div className="mb-3">
              <div className="d-flex align-items-center gap-2 mb-1">
                <SiteIcon url={WEB_SEARCH_LINKS[selectedNewProvider].icon} />
                <strong>{getWebSearchLabel(t, selectedNewProvider)}</strong>
              </div>
              <p className="small text-muted mb-1">
                {getWebSearchNote(t, selectedNewProvider)}
              </p>
              <p className="small mb-0">
                {WEB_SEARCH_LINKS[selectedNewProvider].links.map(
                  ({ label, href }, index) => (
                    <Fragment key={href}>
                      {index > 0 ? " · " : null}
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {getWebSearchLinkLabel(t, label)}
                      </a>
                    </Fragment>
                  ),
                )}
              </p>
            </div>

            {renderProviderFields(selectedNewProvider)}

            <div className="d-flex gap-2 justify-content-end mt-3">
              <OLButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => {
                  setIsAddingProvider(false);
                  setSelectedNewProvider("");
                }}
              >
                {t("cancel", "Cancel")}
              </OLButton>
              <OLButton
                variant="primary"
                size="sm"
                type="button"
                disabled={!isProviderConfigured(selectedNewProvider)}
                onClick={() => handleAddProvider(selectedNewProvider)}
              >
                {t("ai_assist_ws_add_named_provider", "Add __name__", {
                  name: getWebSearchLabel(t, selectedNewProvider),
                })}
              </OLButton>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <form
      className="linking-ai-assist-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(current());
      }}
    >
      {serverAvailable && (
        <div className="d-flex flex-column gap-3 mb-3">
          <div className="form-check">
            <input
              className="form-check-input"
              type="radio"
              name="webSearchSourceMode"
              id="source-mode-server"
              checked={sourceMode === "server"}
              onChange={() => {
                setSourceMode("server");
                setProbe({ state: "idle" });
              }}
            />
            <label className="form-check-label" htmlFor="source-mode-server">
              <span className="fw-semibold">
                {t("ai_assist_ws_server_default_search", "Server default search")}
              </span>
              <span className="d-block small text-muted">
                {t(
                  "ai_assist_ws_server_default_search_desc",
                  "Uses this server's pre-configured web search.",
                )}
              </span>
            </label>
          </div>
          <div className="form-check">
            <input
              className="form-check-input"
              type="radio"
              name="webSearchSourceMode"
              id="source-mode-custom"
              checked={sourceMode === "custom"}
              onChange={() => {
                setSourceMode("custom");
                setProbe({ state: "idle" });
              }}
            />
            <label className="form-check-label" htmlFor="source-mode-custom">
              <span className="fw-semibold">
                {t(
                  "ai_assist_ws_custom_search_providers",
                  "Custom search providers",
                )}
              </span>
              <span className="d-block small text-muted">
                {t(
                  "ai_assist_ws_custom_search_providers_desc",
                  "Configure your own web search providers.",
                )}
              </span>
            </label>
          </div>
        </div>
      )}

      {sourceMode === "custom" && (
        <div className={serverAvailable ? "border-top pt-3 mt-3" : ""}>
          <div className="mb-3">
            <div className="d-flex align-items-center justify-content-between mb-2">
              <span className="small fw-bold">
                {t(
                  "ai_assist_ws_search_providers_count",
                  "Search providers (__count__)",
                  { count: addedProviders.length },
                )}
              </span>
            </div>

            {addedProviders.length === 0 ? (
              <p className="small text-muted mb-2">
                {t(
                  "ai_assist_ws_no_providers_added",
                  "No search providers added yet. Use the button below to add a provider.",
                )}
              </p>
            ) : (
              <div className="web-search-added-providers-list mb-2">
                {addedProviders.map((type: WebSearchProviderType) => (
                  <ProviderCard
                    key={type}
                    type={type}
                    enabled={getProviderEnabled(type)}
                    onToggle={(enabled) => handleToggleProvider(type, enabled)}
                    summary={getProviderSummary(type)}
                    isExpanded={expandedProviders.includes(type)}
                    onToggleExpand={() => toggleExpand(type)}
                    onRemove={() => handleRemoveProvider(type)}
                  >
                    {renderProviderFields(type)}
                  </ProviderCard>
                ))}
              </div>
            )}

            {availableProviders.length > 0 ? (
              renderAddProviderBox()
            ) : (
              <p className="small text-muted mb-2">
                {t(
                  "ai_assist_ws_all_providers_added",
                  "All supported search providers have been added.",
                )}
              </p>
            )}
          </div>

          {(admin || addedProviders.length > 1) && (
            <div className="mb-3">
              <OLFormGroup controlId="ai-web-search-strategy" className="mb-2">
                <OLFormLabel className="small fw-semibold">
                  {t("ai_assist_ws_rotation_strategy", "Rotation strategy")}
                </OLFormLabel>
                <OLFormSelect
                  size="sm"
                  value={rotationStrategy}
                  onChange={(e) => {
                    setRotationStrategy(
                      e.target.value as WebSearchRotationStrategy,
                    );
                    setProbe({ state: "idle" });
                  }}
                >
                  <option value="round-robin">
                    {t(
                      "ai_assist_ws_strategy_round_robin",
                      "Round-robin (Cycle across active providers)",
                    )}
                  </option>
                  <option value="provider-priority">
                    {t(
                      "ai_assist_ws_strategy_provider_priority",
                      "Provider priority (Use primary provider with fallback)",
                    )}
                  </option>
                  <option value="sticky">
                    {t(
                      "ai_assist_ws_strategy_sticky",
                      "Sticky (Prefer the last successful provider)",
                    )}
                  </option>
                </OLFormSelect>
              </OLFormGroup>

              {rotationStrategy !== "round-robin" && activeProviders.length > 0 && (
                <OLFormGroup controlId="ai-web-search-primary" className="mb-2">
                  <OLFormLabel className="small fw-semibold">
                    {rotationStrategy === "sticky"
                      ? t("ai_assist_ws_initial_provider", "Initial provider")
                      : t("ai_assist_ws_primary_provider", "Primary provider")}
                  </OLFormLabel>
                  <OLFormSelect
                    size="sm"
                    value={effectivePrimary}
                    onChange={(e) => {
                      setPrimaryProvider(
                        e.target.value as WebSearchPrimaryProvider,
                      );
                      setProbe({ state: "idle" });
                    }}
                  >
                    {activeProviders.map((p: WebSearchProviderType) => (
                      <option key={p} value={p}>
                        {getWebSearchLabel(t, p)}
                      </option>
                    ))}
                  </OLFormSelect>
                </OLFormGroup>
              )}
            </div>
          )}
        </div>
      )}

      {shownProbe.state === "tested" ? (
        <div className="notification-list mt-3">
          <Notification
            type={shownProbe.outcome.anySuccess ? "success" : "error"}
            content={
              <div>
                {Array.isArray(shownProbe.outcome.providers) &&
                shownProbe.outcome.providers.length > 0 ? (
                  <div>
                    <div className="d-flex align-items-center justify-content-between mb-2">
                      <span className="fw-semibold">
                        {shownProbe.outcome.anySuccess
                          ? t(
                              "ai_assist_ws_health_check_operational",
                              "Web search health check: Operational (__ms__ ms)",
                              { ms: shownProbe.outcome.latencyMs },
                            )
                          : t(
                              "ai_assist_ws_health_check_failed",
                              "Web search health check: Failed (__ms__ ms)",
                              { ms: shownProbe.outcome.latencyMs },
                            )}
                      </span>
                      <span className="text-muted small">
                        {(() => {
                          const count = shownProbe.outcome.providers.filter(
                            (p) => p.searchable,
                          ).length;
                          return count === 1
                            ? t(
                                "ai_assist_ws_providers_searchable_one",
                                "1 provider searchable",
                              )
                            : t(
                                "ai_assist_ws_providers_searchable_other",
                                "__count__ providers searchable",
                                { count },
                              );
                        })()}
                      </span>
                    </div>

                    <div className="d-flex flex-column gap-2 mt-2">
                      {shownProbe.outcome.providers.map((p) => (
                        <div key={p.provider} className="web-search-probe-card">
                          <div className="web-search-probe-header">
                            <div className="web-search-probe-title">
                              <MaterialIcon
                                type={p.searchable ? "check_circle" : "cancel"}
                                className={
                                  p.searchable ? "text-success" : "text-danger"
                                }
                              />
                              <span className="fw-semibold">
                                {WEB_SEARCH_LABELS[p.provider]
                                  ? getWebSearchLabel(t, p.provider)
                                  : p.provider}
                              </span>
                            </div>
                          </div>

                          {Array.isArray(p.keys) && p.keys.length > 0 && (
                            <div className="web-search-probe-keys">
                              {p.keys.map((k) => {
                                const isLong =
                                  k.message.length > 60 ||
                                  k.message.includes("\n");
                                const logKey = `${p.provider}-${k.index}`;
                                const isExpanded = Boolean(
                                  expandedLogs[logKey],
                                );
                                const previewText = isLong
                                  ? k.message.slice(0, 55).trim() + "…"
                                  : k.message;

                                return (
                                  <div
                                    key={k.index}
                                    className="web-search-probe-item"
                                  >
                                    <div className="web-search-probe-row">
                                      <div className="web-search-probe-endpoint">
                                        <MaterialIcon
                                          type={KEY_STATUS_STYLE[k.status].icon}
                                          className={`text-${KEY_STATUS_STYLE[k.status].bg}`}
                                        />
                                        <span className="web-search-probe-label">
                                          {k.label ||
                                            t(
                                              "ai_assist_ws_probe_key_n",
                                              "Key __index__",
                                              { index: k.index },
                                            )}
                                          :
                                        </span>
                                        <span className="web-search-probe-target">
                                          {k.target}
                                        </span>
                                      </div>
                                      <div className="web-search-probe-result">
                                        <HoverHint description={k.message}>
                                          <span className="web-search-probe-message">{previewText}</span>
                                        </HoverHint>
                                        {isLong && (
                                          <HoverHint description={
                                              isExpanded
                                                ? t(
                                                    "ai_assist_ws_hide_error_log",
                                                    "Hide full error log",
                                                  )
                                                : t(
                                                    "ai_assist_ws_show_error_log",
                                                    "Show full error log",
                                                  )
                                            }>
                                            <button
                                              type="button"
                                              className="web-search-log-btn"
                                              onClick={() =>
                                                setExpandedLogs((prev) => ({
                                                  ...prev,
                                                  [logKey]: !prev[logKey],
                                                }))
                                              }
                                              aria-label={
                                                isExpanded
                                                  ? t(
                                                      "ai_assist_ws_hide_error_log",
                                                      "Hide full error log",
                                                    )
                                                  : t(
                                                      "ai_assist_ws_show_error_log",
                                                      "Show full error log",
                                                    )
                                              }
                                            >
                                              <MaterialIcon
                                                type={
                                                  isExpanded
                                                    ? "arrow_drop_up"
                                                    : "arrow_drop_down"
                                                }
                                                style={{
                                                  fontSize: "18px",
                                                  lineHeight: 1,
                                                }}
                                              />
                                            </button>
                                          </HoverHint>
                                        )}
                                      </div>
                                    </div>
                                    {isLong && isExpanded && (
                                      <div className="web-search-log-details">
                                        {k.message}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="small">
                    {shownProbe.outcome.provider
                      ? t(
                          "ai_assist_ws_search_answered_via",
                          "Search answered in __ms__ ms via __provider__",
                          {
                            ms: shownProbe.outcome.latencyMs,
                            provider: shownProbe.outcome.provider,
                          },
                        )
                      : t(
                          "ai_assist_ws_search_answered",
                          "Search answered in __ms__ ms",
                          { ms: shownProbe.outcome.latencyMs },
                        )}
                  </div>
                )}
              </div>
            }
          />
        </div>
      ) : null}
      {shownProbe.state === "failed" ? (
        <div className="notification-list mt-3">
          <Notification type="error" content={shownProbe.message} />
        </div>
      ) : null}

      {admin && (
        <OLFormGroup className="mt-4">
          <OLFormCheckbox
            id="ai-web-academic-search"
            label={t(
              "ai_assist_ws_enable_academic_search",
              "Enable academic search",
            )}
            checked={academicSearch}
            onChange={event => setAcademicSearch(event.target.checked)}
          />
          <p className="text-muted small mb-0">
            {t(
              "ai_assist_ws_enable_academic_search_desc",
              "Academic search works without a general search provider. Queries are sent only to the selected public academic index.",
            )}
          </p>
        </OLFormGroup>
      )}
      {admin && (
        <ResearchCacheFields
          values={cacheDraft}
          onChange={(key, value) =>
            setCacheDraft(previous => ({ ...previous, [key]: value }))
          }
        />
      )}
      <div className="linking-ai-assist-form-actions mt-3 d-flex gap-2 align-items-center">
        <OLButton variant="primary" type="submit" disabled={!complete}>
          {t("save", "Save")}
        </OLButton>
        {sourceMode === "custom" && !(academicSearch && !hasAnyConfigured && !buildTestSettings()) && (
          <OLButton
            variant="secondary"
            type="button"
            onClick={onTest}
            isLoading={probe.state === "busy"}
            loadingLabel={t("ai_assist_ws_testing_search", "Testing search…")}
            disabled={
              probe.state === "busy" || (!complete && !hasAnyConfigured)
            }
          >
            {t("ai_assist_ws_test_search", "Test search")}
          </OLButton>
        )}
        <OLButton variant="secondary" type="button" onClick={onCancel}>
          {t("cancel", "Cancel")}
        </OLButton>
      </div>
    </form>
  );
}
