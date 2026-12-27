import { Fragment, ReactNode, useEffect, useMemo, useState } from "react";
import { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import classNames from "classnames";
import OLFormControl from "@/shared/components/ol/ol-form-control";
import OLFormSelect from "@/shared/components/ol/ol-form-select";
import Setting from "@/features/ide-settings/components/setting";
import ToggleSetting from "@/features/ide-settings/components/toggle-setting";
import OLFormFeedback from "@/shared/components/ol/ol-form-feedback";
import DropdownSetting from "@/features/ide-settings/components/dropdown-setting";
import {
  MultiWebSearchSettings,
  WebSearchProviderType,
} from "../providers/types";
import {
  FieldValue,
  SectionValues,
  WebSearchField,
  WebSearchSection,
} from "./web-search-fields";
import { LinesSetting } from "./lines-setting";

/**
 * Building blocks for the web search provider settings. Each option is one row
 * in the layout of Overleaf's own editor settings: its name and what it does
 * on the left, a compact control on the right.
 */

export const WEB_SEARCH_LABELS: Record<WebSearchProviderType, string> = {
  ollama: "Ollama web search",
  searxng: "SearXNG",
  websearchapi: "WebSearchAPI.ai",
  tavily: "Tavily",
  firecrawl: "Firecrawl",
  firecrawlSelfHosted: "Firecrawl (self-hosted)",
  jina: "Jina AI",
  langsearch: "LangSearch",
  exa: "Exa",
  tinyfish: "TinyFish",
  parallel: "Parallel",
  mcp: "MCP WebSearch",
};

export const WEB_SEARCH_NOTES: Record<WebSearchProviderType, string> = {
  searxng:
    "Your own SearXNG instances, no key needed. This server searches through them and reads pages itself.",
  ollama:
    "Ollama's hosted web search. Searches and page reads both go through ollama.com.",
  websearchapi:
    "Hosted search and page reading through api.websearchapi.ai. Every search and page read uses provider credits.",
  tavily:
    "Hosted search and page reading through api.tavily.com. Every search and page read uses provider credits.",
  firecrawl:
    "Hosted search and page reading through api.firecrawl.dev. Every search and page read uses provider credits.",
  firecrawlSelfHosted:
    "Your own Firecrawl instances for search and page reading. Search needs SEARXNG_ENDPOINT set on the instance.",
  jina: "Hosted search and page reading through s.jina.ai and r.jina.ai. Every search and page read uses tokens.",
  langsearch:
    "Hosted search through api.langsearch.com. Search uses provider credits; pages are read by this server.",
  exa: "Hosted neural and keyword search and page reading through api.exa.ai. Every search and page read uses provider credits.",
  tinyfish:
    "Hosted search through api.search.tinyfish.ai with X-API-Key. Free up to daily allowance; pages are read by this server.",
  parallel:
    "Hosted search and page extraction through api.parallel.ai. Every search and page read uses provider credits.",
  mcp: "Your own MCP servers or search endpoints. Pages are read through them when they have a tool for it, otherwise by this server.",
};

/**
 * Where to learn about each provider and get what it needs to be set up. The
 * icon is the favicon of `icon`: SearXNG's docs site has none, so its icon
 * comes from the project's public instance list.
 */
export const WEB_SEARCH_LINKS: Record<
  WebSearchProviderType,
  { icon: string; links: { label: string; href: string }[] }
> = {
  searxng: {
    icon: "https://searx.space",
    links: [
      { label: "Website", href: "https://docs.searxng.org" },
      {
        label: "Installation guide",
        href: "https://docs.searxng.org/admin/installation.html",
      },
      {
        label: "Enable JSON output",
        href: "https://docs.searxng.org/admin/settings/settings_search.html",
      },
    ],
  },
  ollama: {
    icon: "https://ollama.com",
    links: [
      { label: "Website", href: "https://ollama.com" },
      {
        label: "Web search docs",
        href: "https://docs.ollama.com/capabilities/web-search",
      },
      { label: "Get API keys", href: "https://ollama.com/settings/keys" },
    ],
  },
  websearchapi: {
    icon: "https://websearchapi.ai",
    links: [
      { label: "Website", href: "https://websearchapi.ai" },
      {
        label: "API docs",
        href: "https://websearchapi.ai/docs/search-api",
      },
      { label: "Get API keys", href: "https://websearchapi.ai/dashboard" },
    ],
  },
  tavily: {
    icon: "https://tavily.com",
    links: [
      { label: "Website", href: "https://tavily.com" },
      {
        label: "API docs",
        href: "https://docs.tavily.com/documentation/api-reference/introduction",
      },
      { label: "Get API keys", href: "https://app.tavily.com" },
    ],
  },
  firecrawl: {
    icon: "https://www.firecrawl.dev",
    links: [
      { label: "Website", href: "https://www.firecrawl.dev" },
      {
        label: "API docs",
        href: "https://docs.firecrawl.dev/api-reference/v2-introduction",
      },
      { label: "Get API keys", href: "https://www.firecrawl.dev/app/api-keys" },
    ],
  },
  firecrawlSelfHosted: {
    icon: "https://www.firecrawl.dev",
    links: [
      { label: "Website", href: "https://github.com/firecrawl/firecrawl" },
      {
        label: "Self-hosting guide",
        href: "https://docs.firecrawl.dev/contributing/self-host",
      },
      {
        label: "API docs",
        href: "https://docs.firecrawl.dev/api-reference/v2-introduction",
      },
    ],
  },
  jina: {
    icon: "https://jina.ai",
    links: [
      { label: "Website", href: "https://jina.ai" },
      { label: "API docs", href: "https://jina.ai/reader" },
      {
        label: "Get API keys",
        href: "https://jina.ai/api-dashboard/key-manager",
      },
    ],
  },
  langsearch: {
    icon: "https://langsearch.com",
    links: [
      { label: "Website", href: "https://langsearch.com" },
      { label: "API docs", href: "https://docs.langsearch.com" },
      { label: "Get API keys", href: "https://langsearch.com/dashboard" },
    ],
  },
  exa: {
    icon: "https://exa.ai",
    links: [
      { label: "Website", href: "https://exa.ai" },
      { label: "API docs", href: "https://docs.exa.ai" },
      { label: "Get API keys", href: "https://dashboard.exa.ai/api-keys" },
    ],
  },
  tinyfish: {
    icon: "https://tinyfish.ai",
    links: [
      { label: "Website", href: "https://tinyfish.ai" },
      {
        label: "API docs",
        href: "https://docs.tinyfish.ai/tinysearch/api/search",
      },
      { label: "Get API keys", href: "https://agent.tinyfish.ai/api-keys" },
    ],
  },
  parallel: {
    icon: "https://parallel.ai",
    links: [
      { label: "Website", href: "https://parallel.ai" },
      { label: "API docs", href: "https://docs.parallel.ai" },
      { label: "Get API keys", href: "https://platform.parallel.ai" },
    ],
  },
  mcp: {
    icon: "https://modelcontextprotocol.io",
    links: [
      { label: "Website", href: "https://modelcontextprotocol.io" },
      {
        label: "Documentation",
        href: "https://modelcontextprotocol.io/introduction",
      },
    ],
  },
};

const WEB_SEARCH_LABEL_KEYS: Partial<Record<WebSearchProviderType, string>> = {
  ollama: "ai_assist_web_search_label_ollama",
  firecrawlSelfHosted: "ai_assist_web_search_label_firecrawl_self_hosted",
  mcp: "ai_assist_web_search_label_mcp",
};

export function getWebSearchLabel(
  t: TFunction,
  type: WebSearchProviderType,
): string {
  const fallback = WEB_SEARCH_LABELS[type];
  const key = WEB_SEARCH_LABEL_KEYS[type];
  return key ? t(key, fallback) : fallback;
}

const WEB_SEARCH_NOTE_KEYS: Record<WebSearchProviderType, string> = {
  searxng: "ai_assist_web_search_note_searxng",
  ollama: "ai_assist_web_search_note_ollama",
  websearchapi: "ai_assist_web_search_note_websearchapi",
  tavily: "ai_assist_web_search_note_tavily",
  firecrawl: "ai_assist_web_search_note_firecrawl",
  firecrawlSelfHosted: "ai_assist_web_search_note_firecrawl_self_hosted",
  jina: "ai_assist_web_search_note_jina",
  langsearch: "ai_assist_web_search_note_langsearch",
  exa: "ai_assist_web_search_note_exa",
  tinyfish: "ai_assist_web_search_note_tinyfish",
  parallel: "ai_assist_web_search_note_parallel",
  mcp: "ai_assist_web_search_note_mcp",
};

export function getWebSearchNote(
  t: TFunction,
  type: WebSearchProviderType,
): string {
  return t(WEB_SEARCH_NOTE_KEYS[type], WEB_SEARCH_NOTES[type]);
}

const WEB_SEARCH_LINK_LABEL_KEYS: Record<string, string> = {
  Website: "ai_assist_web_search_link_website",
  "Installation guide": "ai_assist_web_search_link_installation_guide",
  "Enable JSON output": "ai_assist_web_search_link_enable_json_output",
  "Web search docs": "ai_assist_web_search_link_web_search_docs",
  "Get API keys": "ai_assist_web_search_link_get_api_keys",
  "API docs": "ai_assist_web_search_link_api_docs",
  "Self-hosting guide": "ai_assist_web_search_link_self_hosting_guide",
  Documentation: "ai_assist_web_search_link_documentation",
};

export function getWebSearchLinkLabel(t: TFunction, label: string): string {
  const key = WEB_SEARCH_LINK_LABEL_KEYS[label];
  return key ? t(key, label) : label;
}

type ProviderConfigs = MultiWebSearchSettings["providers"];
type Credential = "apiKeys" | "baseUrls" | "serverUrls";

/** Every provider, in the order they are offered, with what it is set up by. */
export const WEB_SEARCH_CREDENTIALS: Record<
  WebSearchProviderType,
  { list: Credential; placeholder: string }
> = {
  searxng: { list: "baseUrls", placeholder: "http://searxng:8080" },
  ollama: { list: "apiKeys", placeholder: "" },
  websearchapi: { list: "apiKeys", placeholder: "" },
  tavily: { list: "apiKeys", placeholder: "tvly-..." },
  firecrawl: { list: "apiKeys", placeholder: "fc-..." },
  firecrawlSelfHosted: {
    list: "baseUrls",
    placeholder: "http://firecrawl:3002",
  },
  jina: { list: "apiKeys", placeholder: "jina_..." },
  langsearch: { list: "apiKeys", placeholder: "sk-..." },
  exa: { list: "apiKeys", placeholder: "" },
  tinyfish: { list: "apiKeys", placeholder: "sk-tinyfish-..." },
  parallel: { list: "apiKeys", placeholder: "" },
  mcp: { list: "serverUrls", placeholder: "http://localhost:8000/search" },
};

/** The API keys or addresses a provider is set up with. */
export function webSearchCredentials(
  type: WebSearchProviderType,
  config?: ProviderConfigs[WebSearchProviderType],
): string[] {
  const list = WEB_SEARCH_CREDENTIALS[type].list;
  return (config as Partial<Record<Credential, string[]>>)?.[list] ?? [];
}

export function webSearchCredentialCount(
  t: TFunction,
  type: WebSearchProviderType,
  count: number,
): string {
  switch (WEB_SEARCH_CREDENTIALS[type].list) {
    case "apiKeys":
      if (count === 0) return t("ai_assist_ws_no_api_keys", "No API keys");
      return count === 1
        ? t("ai_assist_web_search_count_api_key_one", "1 API key")
        : t("ai_assist_web_search_count_api_key_other", "__count__ API keys", {
            count,
          });
    case "baseUrls":
      if (count === 0) return t("ai_assist_ws_no_instances", "No instances");
      return count === 1
        ? t("ai_assist_web_search_count_instance_one", "1 instance")
        : t("ai_assist_web_search_count_instance_other", "__count__ instances", {
            count,
          });
    case "serverUrls":
      if (count === 0) return t("ai_assist_ws_no_endpoints", "No endpoints");
      return count === 1
        ? t("ai_assist_web_search_count_endpoint_one", "1 endpoint")
        : t("ai_assist_web_search_count_endpoint_other", "__count__ endpoints", {
            count,
          });
  }
}

export function webSearchCredentialNote(
  t: TFunction,
  type: WebSearchProviderType,
): string {
  switch (type) {
    case "searxng":
      return t(
        "ai_assist_ws_searxng_urls_desc",
        "Each instance must allow JSON output. Searches rotate across them.",
      );
    case "firecrawlSelfHosted":
      return t(
        "ai_assist_ws_firecrawl_self_hosted_urls_desc",
        "The address of each Firecrawl API. Requests rotate across them.",
      );
    case "mcp":
      return t(
        "ai_assist_ws_mcp_urls_desc",
        "The address of each search endpoint. Requests rotate across them.",
      );
    default:
      return t(
        "ai_assist_ws_api_keys_desc",
        "Requests rotate across the keys. Saved keys are encrypted and never shown again.",
      );
  }
}

/** A group of rows under a divider title, as in the editor's settings. */
export function SettingsGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="web-search-settings-group">
      <div className="ide-settings-section-title">{title}</div>
      {children}
    </div>
  );
}

export function TextSetting({
  id,
  label,
  description,
  value,
  placeholder,
  onChange,
  wide = false,
  inputMode,
  error,
}: {
  id: string;
  label: string;
  description: ReactNode;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  wide?: boolean;
  inputMode?: "numeric" | "decimal";
  error?: string;
}) {
  return (
    <Setting controlId={id} label={label} description={description}>
      <div
        className={classNames("web-search-setting-input", {
          "is-wide": wide,
        })}
      >
        <OLFormControl
          id={id}
          size="sm"
          inputMode={inputMode}
          isInvalid={Boolean(error)}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        {error && <OLFormFeedback type="invalid">{error}</OLFormFeedback>}
      </div>
    </Setting>
  );
}

type DatePart = "day" | "month" | "year";
type DateParts = Record<DatePart, string>;

/** The order this browser's locale writes a date in, such as day/month/year. */
function localeDateOrder(): DatePart[] {
  const order = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "numeric",
    year: "numeric",
  })
    .formatToParts(new Date(2000, 11, 31))
    .map((part) => part.type)
    .filter(
      (type): type is DatePart =>
        type === "day" || type === "month" || type === "year",
    );
  return order.length === 3 ? order : ["year", "month", "day"];
}

function dateParts(value: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match
    ? {
        year: match[1],
        month: String(Number(match[2])),
        day: String(Number(match[3])),
      }
    : { year: "", month: "", day: "" };
}

function daysIn(parts: DateParts) {
  return parts.year && parts.month
    ? new Date(Number(parts.year), Number(parts.month), 0).getDate()
    : 31;
}

/**
 * A date picked from day, month and year dropdowns, in the order and month
 * names of the browser's locale. The value is YYYY-MM-DD, or '' until all
 * three are chosen.
 */
export function DateSetting({
  id,
  label,
  description,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  description: ReactNode;
  value: string;
  onChange: (value: string) => void;
  error?: string;
}) {
  const { t } = useTranslation();
  const [parts, setParts] = useState(() => dateParts(value));

  // Follow a value set from outside, such as when the form is reset
  useEffect(() => {
    const next = dateParts(value);
    if (value && next.year) setParts(next);
    else if (!value) {
      setParts((current) =>
        current.year && current.month && current.day
          ? { year: "", month: "", day: "" }
          : current,
      );
    }
  }, [value]);

  const choose = (part: DatePart, choice: string) => {
    const next = { ...parts, [part]: choice };
    if (next.day && Number(next.day) > daysIn(next)) {
      next.day = String(daysIn(next));
    }
    setParts(next);
    onChange(
      next.year && next.month && next.day
        ? `${next.year}-${next.month.padStart(2, "0")}-${next.day.padStart(2, "0")}`
        : "",
    );
  };

  const order = useMemo(localeDateOrder, []);
  const monthName = useMemo(
    () => new Intl.DateTimeFormat(undefined, { month: "short" }),
    [],
  );
  const thisYear = new Date().getFullYear();
  const choices: Record<DatePart, { value: string; label: string }[]> = {
    day: Array.from({ length: daysIn(parts) }, (_, i) => ({
      value: String(i + 1),
      label: String(i + 1),
    })),
    month: Array.from({ length: 12 }, (_, i) => ({
      value: String(i + 1),
      label: monthName.format(new Date(2000, i, 1)),
    })),
    year: Array.from({ length: thisYear - 1989 }, (_, i) => ({
      value: String(thisYear - i),
      label: String(thisYear - i),
    })),
  };
  const names: Record<DatePart, string> = {
    day: t("ai_assist_date_day", "Day"),
    month: t("ai_assist_date_month", "Month"),
    year: t("ai_assist_date_year", "Year"),
  };

  return (
    <Setting
      controlId={`${id}-${order[0]}`}
      label={label}
      description={description}
    >
      <div className="web-search-date-setting">
        {order.map((part) => (
          <OLFormSelect
            key={part}
            id={`${id}-${part}`}
            size="sm"
            aria-label={`${label}: ${names[part].toLowerCase()}`}
            isInvalid={Boolean(error)}
            value={parts[part]}
            onChange={(e) => choose(part, e.target.value)}
          >
            <option value="">{names[part]}</option>
            {choices[part].map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </OLFormSelect>
        ))}
        {error && (
          <OLFormFeedback type="invalid" className="d-block w-100">
            {error}
          </OLFormFeedback>
        )}
      </div>
    </Setting>
  );
}

/** The options of one API, each in the control its kind calls for. */
export function WebSearchFields({
  idPrefix,
  section,
  values,
  errors,
  onChange,
}: {
  idPrefix: string;
  section: WebSearchSection;
  values: SectionValues;
  errors: Record<string, string>;
  onChange: (key: string, value: FieldValue) => void;
}) {
  const control = (field: WebSearchField) => {
    const common = {
      id: `${idPrefix}-${field.key}`,
      label: field.label,
      description: field.description,
    };
    const value = values[field.key];
    const error = errors[`${section.configKey ?? ""}.${field.key}`];
    const set = (next: FieldValue) => onChange(field.key, next);
    switch (field.kind) {
      case "toggle":
        return (
          <ToggleSetting {...common} checked={value === true} onChange={set} />
        );
      case "select":
        return (
          <DropdownSetting
            {...common}
            width="wide"
            options={field.options}
            value={String(value)}
            onChange={set}
          />
        );
      case "date":
        return (
          <DateSetting
            {...common}
            value={String(value)}
            error={error}
            onChange={set}
          />
        );
      case "number":
        return (
          <TextSetting
            {...common}
            // A phone's number pad has no minus sign
            inputMode={
              field.min < 0
                ? undefined
                : field.decimals
                  ? "decimal"
                  : "numeric"
            }
            error={error}
            placeholder={field.placeholder}
            value={String(value)}
            onChange={set}
          />
        );
      case "list":
        return (
          <LinesSetting
            {...common}
            error={error}
            placeholder={field.placeholder.replace(/, /g, "\n")}
            text={String(value)}
            onChange={set}
          />
        );
      default:
        return (
          <TextSetting
            {...common}
            error={error}
            wide={field.wide}
            placeholder={field.placeholder}
            value={String(value)}
            onChange={set}
          />
        );
    }
  };

  return (
    <>
      {section.groups.map((group) => {
        const fields = group.fields.filter(
          (field) => field.when?.(values) ?? true,
        );
        return fields.length > 0 ? (
          <SettingsGroup key={group.title} title={group.title}>
            {fields.map((field) => (
              <Fragment key={field.key}>{control(field)}</Fragment>
            ))}
          </SettingsGroup>
        ) : null;
      })}
    </>
  );
}
