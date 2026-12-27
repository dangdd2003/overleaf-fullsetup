import i18next from "i18next";
import {
  ChatChunk,
  ChatRequest,
  ModelRole,
  ProviderClient,
  ProviderError,
  ProviderErrorCode,
  ProviderModel,
  ProviderSettings,
  RequestMeta,
  RetryPolicy,
  WebSearchProviderType,
  WebSearchSettings,
} from "./types";
import { csrfHeaders } from "../utils/csrf";

type WireChunk = ChatChunk | { type: "error"; error?: ErrorBody };

type ErrorBody = { code?: string; message?: string; hint?: string; status?: number };

function toError(body: ErrorBody | undefined, status?: number): ProviderError {
  return new ProviderError(
    (body?.code as ProviderErrorCode) || "providerError",
    body?.message || i18next.t("ai_assist_error_provider_request", "The provider request failed."),
    status,
    body?.hint ? { hint: body.hint } : undefined,
  );
}

async function post(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...csrfHeaders() },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || (error as { name?: string })?.name === "AbortError") {
      throw new ProviderError("aborted", i18next.t("ai_assist_error_cancelled", "The request was cancelled."));
    }
    throw new ProviderError("network", i18next.t("ai_assist_error_server_unreachable", "Could not reach the Overleaf server."));
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw toError(
      payload?.error ?? {
        // Refused by this server, e.g. for its rate limit or an ended session
        ...(response.status === 429 ? { code: "providerBusy" } : response.status < 500 ? { code: "requestRefused" } : {}),
        message: i18next.t("ai_assist_error_request_status", "Request failed (__status__)", { status: response.status }),
      },
      response.status,
    );
  }
  return response;
}

export type KeyHealthStatus = "works" | "alive" | "dead";

export interface KeyHealthCheck {
  index: number;
  label?: string;
  target: string;
  status: KeyHealthStatus;
  message: string;
  latencyMs?: number;
  resultCount?: number;
  /** What the provider answered, when that is why the check failed. */
  httpStatus?: number;
  /** The provider could not be reached or did not answer in time. */
  noAnswer?: boolean;
  /** An MCP server without the tool: the name asked for, or '' for any. */
  missingTool?: string;
  /** The server refuses to connect to the address. */
  blocked?: boolean;
}

export interface ProviderHealthReport {
  provider: WebSearchProviderType;
  searchable: boolean;
  latencyMs: number;
  keys: KeyHealthCheck[];
  error?: string;
}

export interface WebSearchTestOutcome {
  latencyMs: number;
  anySuccess: boolean;
  providers?: ProviderHealthReport[];
  activeEndpoints?: number;
  provider?: string;
  resultCount?: number;
}

/** Runs parallel health checks across configured search providers, or one. */
export async function testWebSearch(
  webSearchSettings: WebSearchSettings,
  provider?: WebSearchProviderType,
): Promise<WebSearchTestOutcome> {
  const response = await post("/ai-assist/web-search/test", {
    webSearchSettings,
    provider,
  });
  return await response.json();
}

/**
 * A browser hands back a WHATWG ReadableStream; node-fetch, which the frontend
 * test runner installs as global fetch, hands back an async-iterable stream or
 * an already-buffered body.
 */
async function* bodyChunks(
  body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | Uint8Array,
): AsyncGenerator<Uint8Array> {
  // Checked first: iterating a Uint8Array yields single byte numbers.
  if (body instanceof Uint8Array) {
    yield body;
    return;
  }
  const readable = body as ReadableStream<Uint8Array>;
  if (typeof readable.getReader !== "function") {
    yield* body as AsyncIterable<Uint8Array>;
    return;
  }
  const reader = readable.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Talks to the provider through the Overleaf server. The page never contacts
 * the provider itself: a site served from a public domain cannot reach
 * providers on a private network, and the server can.
 */
export class ServerProviderClient implements ProviderClient {
  private settings: ProviderSettings;
  private retryPolicy?: RetryPolicy;
  private chatModel?: 'fast' | 'advanced';

  /**
   * `retryPolicy` is how the server retries a failed request before it fails.
   * Its `retrying` chunks reach the caller, which shows them.
   */
  constructor(
    settings: ProviderSettings,
    options: { retryPolicy?: RetryPolicy; chatModel?: 'fast' | 'advanced' } = {},
  ) {
    this.settings = settings;
    this.retryPolicy = options.retryPolicy;
    this.chatModel = options.chatModel;
  }

  async listModels({ signal }: { signal?: AbortSignal } = {}): Promise<
    ProviderModel[]
  > {
    const response = await post(
      "/ai-assist/providers/models",
      { providerSettings: this.settings },
      signal,
    );
    const payload = await response.json();
    return Array.isArray(payload?.models) ? payload.models : [];
  }

  async test(): Promise<{ latencyMs: number }> {
    const response = await post("/ai-assist/providers/test", {
      providerSettings: this.settings,
    });
    return await response.json();
  }

  async *streamChat(
    request: ChatRequest & { modelOverride?: ModelRole },
  ): AsyncGenerator<ChatChunk> {
    const { signal, onMeta, modelOverride, ...rest } = request;
    yield* this.streamNdjson(
      "/ai-assist/providers/chat",
      {
        providerSettings: this.settings,
        request: rest,
        ...(this.chatModel ? { chatModel: this.chatModel } : {}),
        ...(modelOverride ? { modelOverride } : {}),
        ...(this.retryPolicy ? { retryPolicy: this.retryPolicy } : {}),
      },
      signal,
      onMeta,
    );
  }

  /** Reads the relay's NDJSON reply; an error line throws, a missing `done` is a cut connection. */
  async *streamNdjson(
    path: string,
    body: unknown,
    signal?: AbortSignal,
    onMeta?: (meta: RequestMeta) => void,
  ): AsyncGenerator<ChatChunk> {
    const response = await post(path, body, signal);
    if (!response.body) {
      throw new ProviderError("providerError", i18next.t("ai_assist_error_no_response", "The server sent no response."));
    }

    const rawSlot = response.headers?.get?.("X-AI-Model-Slot");
    const modelSlot: ModelRole | undefined =
      rawSlot === "fast" || rawSlot === "advanced" ? rawSlot : undefined;
    const rawFallback = response.headers?.get?.("X-AI-Fallback-From");
    const fallbackFrom = rawFallback === "advanced" ? "advanced" : undefined;
    if (modelSlot) {
      onMeta?.({ modelSlot, ...(fallbackFrom ? { fallbackFrom } : {}) });
    }

    const attachMeta = (err: unknown): never => {
      if (err instanceof ProviderError) {
        if (modelSlot && !err.modelRole) err.modelRole = modelSlot;
        if (fallbackFrom && !err.fallbackFrom) err.fallbackFrom = fallbackFrom;
      }
      throw err;
    };

    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;

    const parse = function* (line: string): Generator<ChatChunk> {
      if (!line.trim()) return;
      let chunk: WireChunk;
      try {
        chunk = JSON.parse(line) as WireChunk;
      } catch {
        throw new ProviderError(
          "network",
          i18next.t("ai_assist_error_stream_ended", "The provider stream ended unexpectedly."),
        );
      }
      if (chunk.type === "error") throw toError(chunk.error, chunk.error?.status);
      if (chunk.type === "done") finished = true;
      yield chunk;
    };

    const chunks = bodyChunks(response.body);
    try {
      while (true) {
        let result: IteratorResult<Uint8Array>;
        try {
          result = await chunks.next();
        } catch {
          if (signal?.aborted) {
            throw new ProviderError("aborted", i18next.t("ai_assist_error_cancelled", "The request was cancelled."));
          }
          throw new ProviderError(
            "network",
            i18next.t("ai_assist_error_interrupted", "The connection to the server was interrupted."),
          );
        }
        if (result.done) break;
        buffer += decoder.decode(result.value, { stream: true });
        let start = 0;
        let newline = buffer.indexOf("\n", start);
        while (newline !== -1) {
          yield* parse(buffer.slice(start, newline));
          start = newline + 1;
          newline = buffer.indexOf("\n", start);
        }
        buffer = buffer.slice(start);
      }
      yield* parse(buffer + decoder.decode());
    } catch (err) {
      attachMeta(err);
    } finally {
      // Releases the connection when the caller stops reading early.
      await chunks.return(undefined);
    }

    if (!finished) {
      if (signal?.aborted) {
        throw new ProviderError("aborted", i18next.t("ai_assist_error_cancelled", "The request was cancelled."));
      }
      attachMeta(
        new ProviderError(
          "network",
          i18next.t("ai_assist_error_stream_ended", "The provider stream ended unexpectedly."),
        ),
      );
    }
  }
}

/**
 * A model call from the AI inside the editor: text in, text out, never tools.
 * `retryPolicy` is how the server retries it; the relay defaults to background.
 */
export type EditorFeature = 'completion' | 'language' | 'writing' | 'texgpt' | 'equation' | 'table';

export type EditorTextRequest = Omit<ChatRequest, "tools"> & {
  retryPolicy?: RetryPolicy;
  editorFeature?: EditorFeature;
  modelOverride?: ModelRole;
};

/**
 * The only client the AI inside the editor (completion, language
 * suggestions, writing tools, TeXGPT, the table and equation generators)
 * talks to the model with. Its requests carry no tools and go to the
 * relay's text-only route, which refuses tools and drops any tool call or
 * thinking from the reply: these features see the editor's text and
 * nothing else. The chat panel and Error Assist use `ServerProviderClient`.
 */
export class EditorTextClient {
  private relay: ServerProviderClient;

  constructor(
    private readonly settings: ProviderSettings,
    private readonly fallbackSettings?: ProviderSettings | null,
    private readonly chatModel?: 'advanced',
  ) {
    this.relay = new ServerProviderClient(settings);
  }

  async *streamChat(request: EditorTextRequest): AsyncGenerator<ChatChunk> {
    // Whatever the caller's object holds, no tools leave this client
    const {
      signal,
      tools: _tools,
      retryPolicy,
      editorFeature,
      modelOverride,
      onMeta,
      ...text
    } = request as ChatRequest & EditorTextRequest;
    yield* this.relay.streamNdjson(
      "/ai-assist/providers/editor",
      {
        providerSettings: this.settings,
        ...(this.fallbackSettings
          ? { fallbackProviderSettings: this.fallbackSettings }
          : {}),
        request: text,
        ...(editorFeature ? { editorFeature } : {}),
        ...(this.chatModel ? { chatModel: this.chatModel } : {}),
        ...(modelOverride ? { modelOverride } : {}),
        ...(retryPolicy ? { retryPolicy } : {}),
      },
      signal,
      onMeta,
    );
  }
}
