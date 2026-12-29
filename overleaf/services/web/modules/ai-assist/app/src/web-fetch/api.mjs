import { noteSearchResponse } from './search-response.mjs'
import { fetchWithRetry } from "../AiAssistProviders.mjs";
import { ProviderError } from "../AiAssistErrors.mjs";
import { connectorFetch } from "../connectors/ConnectorFetch.mjs";
import { REQUEST_TIMEOUT_MS } from "./transport.mjs";
import {
  KEY_REFUSED_STATUSES,
  TAVILY_KEY_STATUSES,
  scrubSecrets,
  webError,
} from "./util.mjs";

/**
 * Requests to the search and page-reader APIs the user configured. Unlike a
 * page fetch, the address is configured, not chosen by the model, so it is
 * not limited to public addresses (a SearXNG instance may be on the LAN).
 */

/** Most of an upstream's own error text the model is shown. */
const MAX_UPSTREAM_DETAIL_CHARS = 300;

/**
 * An upstream's error text as one short line of plain text: control characters
 * (which could fake a line break or a tag in the model's context) are turned
 * into spaces, and the text is cut at MAX_UPSTREAM_DETAIL_CHARS.
 */
export function cleanUpstreamDetail(text) {
  const plain = String(text ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > MAX_UPSTREAM_DETAIL_CHARS
    ? `${plain.slice(0, MAX_UPSTREAM_DETAIL_CHARS - 1).trimEnd()}…`
    : plain;
}

export async function upstreamError(res, label, type, secrets = []) {
  // Before anything is cut: an upstream can echo the key it was sent
  const raw = scrubSecrets(await res.text().catch(() => ""), secrets);
  let detail = /<html|<!doctype/i.test(raw) ? "" : cleanUpstreamDetail(raw);
  try {
    const parsed = JSON.parse(raw);
    let candidate =
      parsed?.error?.message ??
      (typeof parsed?.error === "string" ? parsed.error : null) ??
      parsed?.detail?.error ??
      parsed?.readableMessage ??
      parsed?.message;
    if (Array.isArray(parsed?.detail)) {
      const fieldDetails = parsed.detail
        .map((d) =>
          typeof d === "string"
            ? d
            : `${d?.loc?.filter((x) => x !== "body")?.join(".") || "param"}: ${d?.msg || "invalid"}`,
        )
        .filter(Boolean)
        .join("; ");
      if (fieldDetails) {
        candidate = candidate ? `${candidate} (${fieldDetails})` : fieldDetails;
      }
    } else if (typeof parsed?.detail === "string") {
      candidate = parsed.detail;
    } else if (Array.isArray(parsed?.errors)) {
      const errorList = parsed.errors
        .map((e) => e?.message || e?.msg || (typeof e === "string" ? e : ""))
        .filter(Boolean)
        .join("; ");
      if (errorList) {
        candidate = candidate ? `${candidate} (${errorList})` : errorList;
      }
    }
    if (typeof candidate === "string") detail = cleanUpstreamDetail(candidate);
  } catch {
    // keep the raw text
  }
  let hint = "";
  if (type === "searxng" && res.status === 401) {
    hint =
      "The SearXNG instance refused the request or requires authentication. Check your SearXNG URL or credentials.";
  } else if (type === "searxng" && res.status === 403) {
    hint =
      'SearXNG refuses JSON requests until "json" is added to search.formats in its settings.yml.';
  } else if (type === "searxng" && res.status === 429) {
    hint =
      "SearXNG's bot limiter blocked the request; allow this server's address or turn the limiter off for it.";
  } else if (
    type === "websearchapi" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The WebSearchAPI.ai API key was rejected or is out of credits. Create one at https://websearchapi.ai and update it in the AI admin panel (Web tools).";
  } else if (
    type === "tavily" &&
    TAVILY_KEY_STATUSES.includes(res.status)
  ) {
    hint =
      "The Tavily API key was rejected or reached its usage limit. Create one at https://app.tavily.com and update it in the AI admin panel (Web tools).";
  } else if (type === "tavily" && res.status === 429) {
    hint =
      "Tavily's rate limit was reached. Wait a moment before trying again.";
  } else if (
    type === "firecrawl" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The Firecrawl API key was rejected or is out of credits. Create one at https://www.firecrawl.dev/app/api-keys and update it in the AI admin panel (Web tools).";
  } else if (
    type === "firecrawlSelfHosted" &&
    (res.status === 401 || res.status === 403)
  ) {
    hint =
      "The self-hosted Firecrawl instance refused the request. Overleaf supports instances run with USE_DB_AUTHENTICATION=false.";
  } else if (type === "firecrawlSelfHosted" && res.status === 429) {
    hint =
      "The self-hosted Firecrawl instance's rate limit was reached. Wait a moment before trying again.";
  } else if (type === "firecrawl" && res.status === 429) {
    hint =
      "Firecrawl's rate or concurrency limit was reached. Wait a moment before trying again.";
  } else if (
    type === "jina" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The Jina API key was rejected or is out of tokens. Create one at https://jina.ai/api-dashboard/key-manager and update it in the AI admin panel (Web tools).";
  } else if (type === "jina" && res.status === 429) {
    hint = "Jina's rate limit was reached. Wait a moment before trying again.";
  } else if (
    type === "langsearch" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The LangSearch API key was rejected or is out of credits. Create one at https://langsearch.com and update it in the AI admin panel (Web tools).";
  } else if (type === "langsearch" && res.status === 429) {
    hint =
      "LangSearch's rate limit was reached. Wait a moment before trying again.";
  } else if (
    type === "exa" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The Exa API key was rejected or is out of credits. Create one at https://dashboard.exa.ai/api-keys and update it in the AI admin panel (Web tools).";
  } else if (type === "exa" && res.status === 429) {
    hint = "Exa's rate limit was reached. Wait a moment before trying again.";
  } else if (
    type === "parallel" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The Parallel API key was rejected or is out of credits. Create one at https://parallel.ai and update it in the AI admin panel (Web tools).";
  } else if (type === "parallel" && res.status === 429) {
    hint =
      "Parallel's rate limit was reached. Wait a moment before trying again.";
  } else if (
    type === "tinyfish" &&
    KEY_REFUSED_STATUSES.includes(res.status)
  ) {
    hint =
      "The TinyFish API key was rejected or is out of credits. Create one at https://agent.tinyfish.ai/api-keys and update it in the AI admin panel (Web tools).";
  } else if (type === "tinyfish" && res.status === 429) {
    hint =
      "TinyFish's rate limit was reached. Wait a moment before trying again.";
  } else if (type === "mcp" && (res.status === 401 || res.status === 403)) {
    hint =
      "The custom search server rejected the request. Check its Bearer token or custom headers in the AI admin panel (Web tools) or environment configuration.";
  } else if (type === "mcp" && res.status === 429) {
    hint =
      "The custom search server's rate limit was reached. Wait a moment before searching again.";
  } else if (type === "ollama" && (res.status === 401 || res.status === 403)) {
    hint =
      "The Ollama API key was rejected. Create one at https://ollama.com/settings/keys and update it in the AI admin panel (Web tools).";
  } else if (res.status === 401 || res.status === 403) {
    hint =
      "The credentials or API key were rejected. Check your provider settings in the AI admin panel (Web tools).";
  } else if (res.status === 429) {
    hint =
      "The web search rate limit was reached. Wait a moment before searching again.";
  }
  const cleanDetail = detail ? detail.replace(/\.+$/, "") : "";
  const message = `${label} returned HTTP ${res.status}${cleanDetail ? `: ${cleanDetail}` : ""}.${hint ? ` ${hint}` : ""}`;
  return webError(message, { status: res.status, hint });
}

/** The credentials a request's headers carry. */
function headerSecrets(headers) {
  return Object.entries(headers || {})
    .filter(([name]) => /auth|key|token|cookie|secret/i.test(name))
    .flatMap(([, value]) => [String(value), String(value).replace(/^\w+\s+/, "")]);
}

/** A provider API request, bounded in time, with its failure explained for the model. */
export async function apiRequest(
  url,
  init,
  {
    signal,
    label,
    providerType,
    timeoutMs = REQUEST_TIMEOUT_MS,
    fetchFn = connectorFetch,
  } = {},
) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = AbortSignal.any([signal, timeout].filter(Boolean));
  const secrets = headerSecrets(init?.headers);
  let res;
  try {
    res = await fetchWithRetry(
      url,
      { ...init, signal: combined },
      { maxRetries: 0, fetchFn },
    );
  } catch (err) {
    if (signal?.aborted)
      throw new ProviderError("Request was cancelled", { code: "aborted" });
    if (timeout.aborted) {
      throw webError(`${label} did not answer within ${timeoutMs / 1000}s.`, {
        kind: "network",
      });
    }
    throw webError(
      `Could not reach ${label}: ${scrubSecrets(err?.cause?.code || err?.message || "network error", secrets)}.`,
      { kind: "network" },
    );
  }
  noteSearchResponse(res.status);
  if (!res.ok) throw await upstreamError(res, label, providerType, secrets);
  return res;
}

/** apiRequest, with the answer parsed as JSON. */
export async function apiJson(url, init, options) {
  const res = await apiRequest(url, init, options);
  try {
    return await res.json();
  } catch {
    throw webError(`${options.label} returned a response that is not JSON.`);
  }
}
