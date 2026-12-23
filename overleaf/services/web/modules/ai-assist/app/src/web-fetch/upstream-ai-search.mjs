import { noteSearchResponse } from './search-response.mjs'
import { cancelledError } from "../AiAssistErrors.mjs";
import {
  normalizeProviderBaseUrl,
  parseSseLines,
  providerErrorText,
  readJsonReply,
  resolveDockerHostUrl,
  validateSafeProviderBaseUrl,
} from "../AiAssistProviders.mjs";
import { providerFetch } from "../connectors/ConnectorFetch.mjs";
import { clip, collapse, webError } from "./util.mjs";

export const UPSTREAM_AI_SEARCH_TYPES = new Set([
  "openai",
  "anthropic",
  "google",
]);

export const UPSTREAM_AI_SEARCH_TIMEOUT_MS = 60_000;

const SEARCH_INSTRUCTIONS =
  "Search the web for the user's query using the web_search tool and give a concise factual summary with citations.";

const GOOGLE_SEARCH_INSTRUCTIONS =
  "Search the web using Google Search for the user's query and give a concise factual summary.";

const UNSUPPORTED_STATUSES = new Set([400, 404, 405, 422, 501]);
const MAX_ANSWER_CHARS = 1000;
const MAX_CONTEXT_SNIPPET_CHARS = 500;

/**
 * Whether `provider` can be queried as an upstream AI search backend.
 * Model names are kept verbatim (only outer whitespace trimmed).
 */
export function isUpstreamAiSearchSupported(provider) {
  if (!provider || typeof provider !== "object") return false;
  if (!UPSTREAM_AI_SEARCH_TYPES.has(provider.type)) return false;
  if (typeof provider.model !== "string" || !provider.model.trim()) return false;
  const hasKey =
    typeof provider.apiKey === "string" && provider.apiKey.trim().length > 0;
  const rawBaseUrl = provider.baseUrl || provider.baseURL;
  const hasBaseUrl =
    typeof rawBaseUrl === "string" && rawBaseUrl.trim().length > 0;
  return hasKey || hasBaseUrl;
}

/**
 * Cache identity for upstream AI search: provider type, normalized base URL,
 * and verbatim trimmed model id. Never includes `apiKey`.
 */
export function upstreamAiSearchCacheIdentity(provider) {
  if (!isUpstreamAiSearchSupported(provider)) return null;
  const rawBaseUrl = provider.baseUrl || provider.baseURL || "";
  const normalizedBaseUrl = normalizeProviderBaseUrl(provider.type, rawBaseUrl);
  return [provider.type, normalizedBaseUrl, provider.model.trim()];
}

function cleanSearchUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.searchParams.get("utm_source") === "openai") {
      parsed.searchParams.delete("utm_source");
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function snippetAround(text, startIndex, endIndex) {
  if (typeof text !== "string" || !text) return "";
  if (
    !Number.isInteger(startIndex) ||
    !Number.isInteger(endIndex) ||
    startIndex < 0 ||
    endIndex <= startIndex ||
    startIndex >= text.length
  ) {
    return "";
  }
  const safeEnd = Math.min(text.length, endIndex);
  const lo = Math.max(0, startIndex - 160);
  const hi = Math.min(text.length, safeEnd + 200);
  return clip(collapse(text.slice(lo, hi)), MAX_CONTEXT_SNIPPET_CHARS);
}

function mergeEntry(map, entry) {
  const url = cleanSearchUrl(entry?.url);
  if (!url) return;
  const existing = map.get(url);
  const title = typeof entry.title === "string" ? entry.title.trim() : "";
  const content = typeof entry.content === "string" ? entry.content.trim() : "";
  const publishedDate =
    typeof entry.publishedDate === "string" ? entry.publishedDate.trim() : "";
  if (!existing) {
    map.set(url, {
      url,
      title,
      content,
      ...(publishedDate ? { publishedDate } : {}),
    });
    return;
  }
  if (!existing.title && title) existing.title = title;
  if (!existing.content && content) existing.content = content;
  if (!existing.publishedDate && publishedDate) {
    existing.publishedDate = publishedDate;
  }
}

function buildResultPayload(orderedEntries, answerParts) {
  const results = orderedEntries.map((entry) => ({
    url: entry.url,
    title: entry.title || entry.url,
    content: entry.content || "",
    ...(entry.publishedDate ? { publishedDate: entry.publishedDate } : {}),
  }));
  if (results.length === 0) {
    return { results: [], answers: [] };
  }
  const answer = collapse(answerParts.join("\n"));
  return {
    results,
    answers: answer ? [clip(answer, MAX_ANSWER_CHARS)] : [],
  };
}

function collectUrlCitations(annotations, fullText, citedMap) {
  if (!Array.isArray(annotations)) return;
  for (const ann of annotations) {
    if (!ann || typeof ann !== "object") continue;
    const isCitation =
      ann.type === "url_citation" ||
      (ann.url_citation && typeof ann.url_citation === "object");
    if (!isCitation) continue;
    const cit =
      ann.url_citation && typeof ann.url_citation === "object"
        ? ann.url_citation
        : ann;
    const url = cleanSearchUrl(cit.url);
    if (!url) continue;
    mergeEntry(citedMap, {
      url,
      title: cit.title,
      content: snippetAround(fullText, cit.start_index, cit.end_index),
    });
  }
}

/**
 * Extracts structured web search results and synthesized answer from an OpenAI
 * Responses API payload (`output` array with `web_search_call` and `message`).
 */
export function parseOpenAiResponsesBody(body) {
  const cited = new Map();
  const opened = new Map();
  const sources = new Map();
  const answerParts = [];

  for (const item of Array.isArray(body?.output) ? body.output : []) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (!part || typeof part !== "object") continue;
        const text =
          typeof part.text === "string"
            ? part.text
            : typeof part.output_text === "string"
              ? part.output_text
              : "";
        if (text) answerParts.push(text);
        collectUrlCitations(part.annotations, text, cited);
      }
      continue;
    }

    if (item.type === "web_search_call") {
      const action = item.action && typeof item.action === "object" ? item.action : null;
      if (action?.url) {
        mergeEntry(opened, { url: action.url });
      }
      const actionSources = Array.isArray(action?.sources) ? action.sources : [];
      for (const src of actionSources) {
        mergeEntry(sources, {
          url: src?.url,
          title: src?.title,
          content: src?.snippet || src?.description || src?.content,
          publishedDate: src?.published_date || src?.publishedDate || src?.date,
        });
      }
      const rawResults = Array.isArray(item.results)
        ? item.results
        : Array.isArray(action?.results)
          ? action.results
          : [];
      for (const src of rawResults) {
        mergeEntry(sources, {
          url: src?.url,
          title: src?.title,
          content: src?.snippet || src?.description || src?.content,
          publishedDate: src?.published_date || src?.publishedDate || src?.date,
        });
      }
    }
  }

  const merged = new Map();
  for (const map of [cited, opened, sources]) {
    for (const entry of map.values()) {
      mergeEntry(merged, entry);
    }
  }
  return buildResultPayload([...merged.values()], answerParts);
}

/**
 * Extracts structured web search results from an OpenAI Chat Completions
 * payload (`choices[0].message.annotations`). Never scrapes markdown links from
 * plain text without structured annotations.
 */
export function parseOpenAiChatCompletionsBody(body) {
  const message = body?.choices?.[0]?.message;
  if (!message || typeof message !== "object") {
    return { results: [], answers: [] };
  }
  const text = typeof message.content === "string" ? message.content : "";
  const cited = new Map();
  collectUrlCitations(message.annotations, text, cited);
  return buildResultPayload([...cited.values()], text ? [text] : []);
}

/**
 * Extracts structured web search results from an Anthropic Messages API
 * payload (`web_search_tool_result` + `citations` on `text` blocks).
 */
export function parseAnthropicMessagesBody(body) {
  const cited = new Map();
  const toolResults = new Map();
  const answerParts = [];

  for (const block of Array.isArray(body?.content) ? body.content : []) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text") {
      if (typeof block.text === "string" && block.text) {
        answerParts.push(block.text);
      }
      if (Array.isArray(block.citations)) {
        for (const cit of block.citations) {
          if (!cit || typeof cit !== "object") continue;
          if (
            cit.type === "web_search_result_location" ||
            typeof cit.url === "string"
          ) {
            mergeEntry(cited, {
              url: cit.url,
              title: cit.title,
              content: cit.cited_text || cit.content || "",
            });
          }
        }
      }
      continue;
    }

    if (
      block.type === "web_search_tool_result" &&
      Array.isArray(block.content)
    ) {
      for (const item of block.content) {
        if (!item || typeof item !== "object") continue;
        if (item.type === "web_search_tool_result_error") continue;
        if (
          item.type === "web_search_result" ||
          typeof item.url === "string"
        ) {
          mergeEntry(toolResults, {
            url: item.url,
            title: item.title,
            content: item.snippet || item.description || item.content || "",
            publishedDate:
              typeof item.page_age === "string" ? item.page_age : undefined,
          });
        }
      }
    }
  }

  const merged = new Map();
  for (const map of [cited, toolResults]) {
    for (const entry of map.values()) {
      mergeEntry(merged, entry);
    }
  }
  return buildResultPayload([...merged.values()], answerParts);
}

/**
 * Extracts structured web search results from a Google Gemini `generateContent`
 * payload (`groundingMetadata.groundingChunks` + `groundingSupports`).
 */
export function parseGoogleGenerateContentBody(body) {
  const candidate = body?.candidates?.[0];
  if (!candidate || typeof candidate !== "object") {
    return { results: [], answers: [] };
  }
  const parts = Array.isArray(candidate?.content?.parts)
    ? candidate.content.parts
    : [];
  const answerText = parts
    .filter((p) => p && !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("");

  const meta = candidate.groundingMetadata ?? candidate.grounding_metadata;
  const chunks = Array.isArray(meta?.groundingChunks)
    ? meta.groundingChunks
    : Array.isArray(meta?.grounding_chunks)
      ? meta.grounding_chunks
      : [];
  const supports = Array.isArray(meta?.groundingSupports)
    ? meta.groundingSupports
    : Array.isArray(meta?.grounding_supports)
      ? meta.grounding_supports
      : [];

  const chunkSnippets = new Map();
  for (const support of supports) {
    if (!support || typeof support !== "object") continue;
    const segment = support.segment || {};
    let snippet = typeof segment.text === "string" ? segment.text.trim() : "";
    if (!snippet && answerText) {
      const start = segment.startIndex ?? segment.start_index ?? 0;
      const end = segment.endIndex ?? segment.end_index;
      if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
        snippet = answerText.slice(start, end).trim();
      }
    }
    if (!snippet) continue;
    const indices = Array.isArray(support.groundingChunkIndices)
      ? support.groundingChunkIndices
      : Array.isArray(support.grounding_chunk_indices)
        ? support.grounding_chunk_indices
        : [];
    for (const idx of indices) {
      if (!Number.isInteger(idx)) continue;
      if (!chunkSnippets.has(idx)) {
        chunkSnippets.set(idx, clip(collapse(snippet), MAX_CONTEXT_SNIPPET_CHARS));
      }
    }
  }

  const merged = new Map();
  chunks.forEach((chunk, idx) => {
    const web = chunk?.web;
    if (!web || typeof web !== "object") return;
    mergeEntry(merged, {
      url: web.uri,
      title: web.title || web.domain || web.uri,
      content: chunkSnippets.get(idx) || "",
    });
  });

  return buildResultPayload(
    [...merged.values()],
    answerText ? [answerText] : [],
  );
}

function geminiModelSegment(model) {
  return encodeURIComponent(model.replace(/^models\//, ""))
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

function isOfficialHost(url, host) {
  try {
    return new URL(url).hostname === host;
  } catch {
    return false;
  }
}

function markUnsupported(err, status) {
  if (UNSUPPORTED_STATUSES.has(status)) {
    err.unsupported = true;
  }
  return err;
}

async function readErrorMessage(res, label) {
  let detail = "";
  try {
    const body = await readJsonReply(res);
    const raw =
      body?.error?.message ||
      (typeof body?.error === "string" ? body.error : "") ||
      body?.message ||
      "";
    if (raw) detail = providerErrorText(raw);
  } catch {}
  return detail
    ? `${label} error (${res.status}): ${detail}`
    : `${label} error (${res.status})`;
}

async function parseResponsesSse(res) {
  let completedResponse = null;
  const outputItems = [];
  for await (const data of parseSseLines(res.body)) {
    if (data === "[DONE]") break;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      continue;
    }
    if (parsed?.error) {
      const msg = providerErrorText(
        typeof parsed.error === "string"
          ? parsed.error
          : parsed.error?.message,
      );
      throw webError(msg || "OpenAI search stream error", {
        status:
          typeof parsed.error?.code === "number" ? parsed.error.code : 502,
        kind: "http",
      });
    }
    if (
      (parsed?.type === "response.completed" ||
        parsed?.type === "response.incomplete") &&
      parsed.response
    ) {
      completedResponse = parsed.response;
    } else if (parsed?.type === "response.output_item.done" && parsed.item) {
      outputItems.push(parsed.item);
    }
  }
  if (completedResponse) return completedResponse;
  return { output: outputItems };
}

async function postJson(
  fetchFn,
  url,
  headers,
  payload,
  { callerSignal, combinedSignal, label },
) {
  let res;
  try {
    res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: combinedSignal,
      redirect: "error",
    });
  } catch (err) {
    if (callerSignal?.aborted || err?.code === "aborted") {
      throw cancelledError();
    }
    if (err?.name === "AbortError" || err?.name === "TimeoutError") {
      throw webError(`${label} search timed out.`, { kind: "network" });
    }
    throw webError(`${label} search request failed: ${err?.message || err}`, {
      kind: "network",
    });
  }
  noteSearchResponse(res.status);
  return res;
}

async function searchOpenAi({
  baseUrl,
  apiKey,
  model,
  query,
  fetchFn,
  callerSignal,
  combinedSignal,
}) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  };

  const responsesPayload = (stream = false) => ({
    model,
    instructions: SEARCH_INSTRUCTIONS,
    input: query,
    tools: [{ type: "web_search" }],
    tool_choice: "auto",
    include: ["web_search_call.action.sources"],
    store: false,
    ...(stream ? { stream: true } : {}),
  });

  const chatPayload = () => ({
    model,
    messages: [
      { role: "system", content: SEARCH_INSTRUCTIONS },
      { role: "user", content: query },
    ],
    web_search_options: {},
  });

  const runResponses = async () => {
    let res = await postJson(
      fetchFn,
      `${baseUrl}/responses`,
      headers,
      responsesPayload(false),
      { callerSignal, combinedSignal, label: "OpenAI" },
    );
    if (res.status === 400) {
      const msg = await readErrorMessage(res, "OpenAI");
      if (/\bstream\b.*(?:true|required|must be)/i.test(msg)) {
        res = await postJson(
          fetchFn,
          `${baseUrl}/responses`,
          headers,
          responsesPayload(true),
          { callerSignal, combinedSignal, label: "OpenAI" },
        );
      } else {
        throw markUnsupported(
          webError(msg, { status: 400, kind: "http" }),
          400,
        );
      }
    }
    if (!res.ok) {
      const msg = await readErrorMessage(res, "OpenAI");
      throw markUnsupported(
        webError(msg, { status: res.status, kind: "http" }),
        res.status,
      );
    }
    const contentType = res.headers?.get?.("content-type") || "";
    const body = contentType.includes("text/event-stream")
      ? await parseResponsesSse(res)
      : await readJsonReply(res);
    return parseOpenAiResponsesBody(body);
  };

  const runChatCompletions = async () => {
    const res = await postJson(
      fetchFn,
      `${baseUrl}/chat/completions`,
      headers,
      chatPayload(),
      { callerSignal, combinedSignal, label: "OpenAI" },
    );
    if (!res.ok) {
      const msg = await readErrorMessage(res, "OpenAI");
      throw markUnsupported(
        webError(msg, { status: res.status, kind: "http" }),
        res.status,
      );
    }
    const body = await readJsonReply(res);
    return parseOpenAiChatCompletionsBody(body);
  };

  if (/search-(?:preview|api)/i.test(model)) {
    try {
      return await runChatCompletions();
    } catch (err) {
      if (!err?.unsupported) throw err;
      return runResponses();
    }
  }

  try {
    return await runResponses();
  } catch (err) {
    if (!err?.unsupported) throw err;
    return runChatCompletions();
  }
}

async function searchAnthropic({
  baseUrl,
  apiKey,
  model,
  query,
  fetchFn,
  callerSignal,
  combinedSignal,
}) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    ...(apiKey && !isOfficialHost(baseUrl, "api.anthropic.com")
      ? { Authorization: `Bearer ${apiKey}` }
      : {}),
  };
  const payload = {
    model,
    max_tokens: 1024,
    system: SEARCH_INSTRUCTIONS,
    messages: [{ role: "user", content: query }],
    tools: [{ type: "web_search_20250305", name: "web_search" }],
  };
  const res = await postJson(
    fetchFn,
    `${baseUrl}/v1/messages`,
    headers,
    payload,
    { callerSignal, combinedSignal, label: "Anthropic" },
  );
  if (!res.ok) {
    const msg = await readErrorMessage(res, "Anthropic");
    throw markUnsupported(
      webError(msg, { status: res.status, kind: "http" }),
      res.status,
    );
  }
  const body = await readJsonReply(res);
  return parseAnthropicMessagesBody(body);
}

async function searchGoogle({
  baseUrl,
  apiKey,
  model,
  query,
  fetchFn,
  callerSignal,
  combinedSignal,
}) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "x-goog-api-key": apiKey,
    ...(apiKey && !isOfficialHost(baseUrl, "generativelanguage.googleapis.com")
      ? { Authorization: `Bearer ${apiKey}` }
      : {}),
  };
  const payload = {
    systemInstruction: { parts: [{ text: GOOGLE_SEARCH_INSTRUCTIONS }] },
    contents: [{ role: "user", parts: [{ text: query }] }],
    tools: [{ google_search: {} }],
  };
  const url = `${baseUrl}/models/${geminiModelSegment(model)}:generateContent`;
  const res = await postJson(fetchFn, url, headers, payload, {
    callerSignal,
    combinedSignal,
    label: "Google Gemini",
  });
  if (!res.ok) {
    const msg = await readErrorMessage(res, "Google Gemini");
    throw markUnsupported(
      webError(msg, { status: res.status, kind: "http" }),
      res.status,
    );
  }
  const body = await readJsonReply(res);
  return parseGoogleGenerateContentBody(body);
}

/**
 * Executes a web search through the configured upstream AI provider
 * (`openai`, `anthropic`, or `google`), returning `{ results, answers }`.
 */
export async function searchViaUpstreamAi(
  provider,
  query,
  {
    signal,
    fetchFn = providerFetch,
    timeoutMs = UPSTREAM_AI_SEARCH_TIMEOUT_MS,
  } = {},
) {
  if (!isUpstreamAiSearchSupported(provider)) {
    throw markUnsupported(
      webError("Upstream AI search is not configured for this provider."),
      400,
    );
  }
  if (signal?.aborted) throw cancelledError();

  const rawBaseUrl = provider.baseUrl || provider.baseURL || "";
  const normalizedBaseUrl = normalizeProviderBaseUrl(provider.type, rawBaseUrl);
  validateSafeProviderBaseUrl(normalizedBaseUrl);
  const baseUrl = resolveDockerHostUrl(normalizedBaseUrl);
  const apiKey = typeof provider.apiKey === "string" ? provider.apiKey.trim() : "";
  const model = provider.model.trim();

  const timeoutSignal =
    timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
  const combinedSignal = AbortSignal.any(
    [signal, timeoutSignal].filter(Boolean),
  );

  const ctx = {
    baseUrl,
    apiKey,
    model,
    query,
    fetchFn: (url, init) => fetchFn(url, { ...init, aiSearch: true, aiModel: model }),
    callerSignal: signal,
    combinedSignal,
  };

  if (provider.type === "openai") return searchOpenAi(ctx);
  if (provider.type === "anthropic") return searchAnthropic(ctx);
  if (provider.type === "google") return searchGoogle(ctx);

  throw markUnsupported(
    webError(`Unsupported upstream AI search provider '${provider.type}'.`),
    400,
  );
}
