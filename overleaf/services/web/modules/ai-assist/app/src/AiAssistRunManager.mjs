import { normalizeProjectPath } from "./AiAssistProjectPath.mjs";
import { redactSystemDetail } from "./AiAssistRedact.mjs";
import { getAdminFeatureOverrides } from '../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs';
import { FIX_TOOLS, resolveRunCapabilities } from './AiAssistCapabilities.mjs';

import crypto from "node:crypto";
import logger from "@overleaf/logger";
import Settings from "@overleaf/settings";
import "./ModuleSettings.mjs";
import registry from "./AiAssistRequestRegistry.mjs";
import defaultStore, {
  OWNER_ID,
  OWNER_LEASE_RENEW_MS,
} from "./AiAssistRunStore.mjs";
import { assertProjectAccess, runInProjectScope } from "./AgentProjectGateway.mjs";
import defaultTools, { compiledBuild } from "./AiAssistTools.mjs";
import defaultChatHistoryStore, {
  compactEntryProblem,
  hydrateTranscript,
} from "./AiAssistChatHistoryStore.mjs";
import defaultCheckpointStore from "./AiAssistCheckpointStore.mjs";
import { listEntities, missingFolders } from "./AiAssistFileTools.mjs";
import { labelBeforeChange as defaultLabelBeforeChange } from "./AiAssistVersionLabels.mjs";
import { generateChatTitle } from "./AiAssistChatTitler.mjs";
import { createRequestClientFactory } from "./AiAssistRequestClient.mjs";
import { resolveModelLimits } from "../../shared/model-limits.mjs";
import {
  compactConversation,
  modelSteps,
  renderCompactionMessage,
  viewEntries,
} from "./AiAssistCompaction.mjs";
import {
  abortableSleep,
  classifyRetry,
  planRetry,
  resolveRetryPolicy,
  retryingEvent,
} from "./AiAssistRetry.mjs";
import { ProviderError } from "./AiAssistErrors.mjs";
import {
  connectorOutcome,
  renderToolResult,
  withNotice,
} from "./AiAssistToolRender.mjs";
import {
  detachToolImages,
  hasImages,
  isImageRejection,
  limitContextImages,
  limitUserImages,
  MAX_HISTORY_IMAGES,
  stripToolImages,
} from "./AiAssistImages.mjs";
import { systemBlocksFor, joinSystemBlocks, withAccessNote } from "./AiAssistSystemPrompt.mjs";
import { coerceToolArgs } from "./AiAssistToolSchema.mjs";
import {
  contextBreakdownFor,
  breakdownInputTokens,
  contextState,
  contextThresholds,
  countRequestTokens,
  createExactCounter,
  estimateMessageTokens,
  estimateRequestTokens,
  estimateTokens,
  messageFramingTokens,
  withExactFixed,
} from "./AiAssistContextUsage.mjs";
import {
  AiAssistWebTools,
  PREFETCH_RESULTS,
  WEB_TOOL_NAMES,
} from "./AiAssistWebTools.mjs";
import {
  isUpstreamAiSearchSupported,
  upstreamAiSearchCacheIdentity,
} from "./web-fetch/upstream-ai-search.mjs";
import { cacheKeyFor, requestAddress } from "./web-fetch/urls.mjs";
import { ownerLinks } from "./web-fetch/cache-store.mjs";
import {
  decide,
  toolSpecsFor,
  isConnectorCallName,
  normalizeMode,
  modeLabel,
  COLLABORATOR_TOOLS,
  COMMENT_TOOLS,
  FILE_CHANGE_TOOLS,
  FILE_EDIT_TOOLS,
  HISTORY_TOOLS,
  LIBRARY_TOOL,
  READ_ONLY_TOOLS,
  REVIEW_TOOL,
  REVIEWING_TOOLS,
  SETTINGS_TOOLS,
  PLAN_TOOL,
  CONNECTOR_SEARCH_TOOL,
  isConnectorTool,
} from "./AiAssistModePolicy.mjs";
import {
  SLASH_COMMAND_SCOPES,
  activeCommandFrom,
  combineDecisions,
  normalizeCommandInvocation,
  scopeDecision,
  scopeRefusal,
} from "./AiAssistSlashCommands.mjs";

/**
 * Follows a message the user sent while a run was going, so the model deals
 * with it and then finishes what it was doing rather than dropping it. Claude
 * Code frames a queued message the same way. It belongs to the stored turn
 * (see userTurnContent), so a rebuilt transcript gives the same bytes.
 */
export const SENT_DURING_RUN_NOTE =
  "[Sent while you were working. Address this, then carry on with the rest of the task unless it says otherwise.]";

/** The index of the newest user turn of a transcript, or -1. */
function findLatestUserIndex(transcript) {
  if (!Array.isArray(transcript)) return -1;
  for (let i = transcript.length - 1; i >= 0; i--) {
    if (transcript[i]?.role === "user") return i;
  }
  return -1;
}

/** The newest user turn of a transcript, or null. */
function findLatestUserEntry(transcript) {
  const index = findLatestUserIndex(transcript);
  return index === -1 ? null : transcript[index];
}

/** The id of the newest user turn of a transcript, or null. */
function findLatestUserMessageId(transcript) {
  const index = findLatestUserIndex(transcript);
  if (index === -1) return null;
  return transcript[index].id || `user_${index}`;
}

/**
 * The text of a user turn, as the provider is sent it. The live run and a
 * transcript rebuilt for the next run both use this, so the same turn gives
 * the same bytes and the provider's cached prefix survives.
 */
export function userTurnContent(entry) {
  const text = entry?.text || entry?.content || "";
  const body = entry?.sentDuringRun
    ? `${text}\n\n${SENT_DURING_RUN_NOTE}`
    : text;
  // A turn sent with a slash command carries its frozen <command> block
  // between the project context and the words. Turns without one keep the
  // exact bytes they always had, including an empty body after the context.
  if (typeof entry?.commandText === "string" && entry.commandText) {
    return [entry.contextText, entry.commandText, body]
      .filter((part) => part)
      .join("\n\n");
  }
  return entry?.contextText ? `${entry.contextText}\n\n${body}` : body;
}

function maxStepInTranscript(transcript) {
  let max = 0;
  if (!Array.isArray(transcript)) return max;
  for (const entry of transcript) {
    if (entry?.role !== "assistant" || !Array.isArray(entry.toolCalls)) continue;
    for (const call of entry.toolCalls) {
      if (Number.isInteger(call?.step) && call.step > max) max = call.step;
    }
  }
  return max;
}

/**
 * The messages a transcript stands for, byte for byte what its runs sent:
 * user turns through userTurnContent and assistant entries split back into
 * their requests by modelSteps. The chat's history is the only record of a
 * conversation, as Claude Code's session log is, so every run rebuilds from
 * it and its first request reads the whole conversation from the cache.
 */
export function toAgentMessages(transcript, contextWindow) {
  if (!Array.isArray(transcript)) return [];
  const boundary = compactBoundary(transcript);
  if (boundary === -1) return messagesFor(transcript, contextWindow);

  // A compacted chat: the summary stands for everything before the kept
  // tail, the tail is sent verbatim, and what came after the compaction
  // follows. Entries before the tail are not sent again.
  const compact = transcript[boundary];
  const tailIndex = compact.tailFromId
    ? transcript.findIndex(
        (entry, index) => index < boundary && entry?.id === compact.tailFromId,
      )
    : -1;
  const tailEntries =
    tailIndex === -1
      ? []
      : transcript.slice(tailIndex, boundary).map((entry, idx) =>
          idx === 0 && compact.contextDropped && entry?.contextText
            ? { ...entry, contextText: entry.prompt ?? "" }
            : entry,
        );
  return [
    { role: "user", content: renderCompactionMessage(compact) },
    ...messagesFor(viewEntries(tailEntries, compact.dropSteps), contextWindow),
    ...messagesFor(transcript.slice(boundary + 1), contextWindow),
  ];
}

/**
 * The rebuilt messages with the thinking state of the requests they keep. A
 * stored transcript does not hold provider state, so a step that stays
 * verbatim after a mid-run compaction gets it back from the messages sent
 * before it. Dropped steps keep none: the summary stands for them.
 */
function keepProviderState(rebuilt, sent) {
  const state = new Map();
  for (const msg of sent) {
    if (msg.role === "assistant" && msg.providerState && msg.toolCalls?.length) {
      state.set(msg.toolCalls[0].id, msg.providerState);
    }
  }
  return rebuilt.map((msg) => {
    const providerState = msg.role === "assistant" && msg.toolCalls?.length
      ? state.get(msg.toolCalls[0].id)
      : undefined;
    return providerState ? { ...msg, providerState } : msg;
  });
}

/** The index of the newest compact entry of a transcript, or -1. */
function compactBoundary(transcript) {
  if (!Array.isArray(transcript)) return -1;
  for (let i = transcript.length - 1; i >= 0; i--) {
    if (transcript[i]?.role === "compact") return i;
  }
  return -1;
}

/**
 * The messages of plain transcript entries. A compact entry met here (an
 * older boundary inside a kept tail) adds nothing: the newest summary already
 * stands for what it summarized.
 */
function messagesFor(transcript, contextWindow) {
  const messages = [];
  transcript.forEach((entry) => {
    if (!entry || entry.role === "compact") return;
    if (entry.role === "user") {
      const msg = { role: "user", content: userTurnContent(entry) };
      if (Array.isArray(entry.images) && entry.images.length > 0) {
        msg.images = entry.images;
      }
      messages.push(msg);
      return;
    }

    // Where the run asked for a reply it did not get (FINAL_REPLY_NUDGE):
    // after the results of this call, or at the start of the entry
    const nudgeAfter = entry.nudge ? (entry.nudge.after ?? null) : undefined;
    if (nudgeAfter === null) {
      messages.push({ role: "user", content: FINAL_REPLY_NUDGE });
    }

    if (!entry.toolCalls || entry.toolCalls.length === 0) {
      // A request that produced no text added nothing to the run's messages,
      // so it adds nothing here either
      const content = entry.text || entry.content || "";
      if (content) messages.push({ role: "assistant", content });
      return;
    }

    for (const step of modelSteps(entry)) {
      if (step.calls.length === 0) {
        messages.push({ role: "assistant", content: step.text });
        continue;
      }

      messages.push({
        role: "assistant",
        content: step.text,
        toolCalls: step.calls.map((call) => ({
          id: call.id,
          name: call.name,
          args: call.args,
          ...thoughtSignatureOf(call),
        })),
      });

      for (const call of step.calls) {
        const finished = "result" in call;
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          // Rendered as the run rendered it, strings included
          content: finished
            ? renderToolResult(call.name, call.result, { contextWindow })
            : "This tool call did not complete.",
          isError: finished
            ? toolMessageIsError(call.result, call.isError)
            : true,
        });
      }
      if (nudgeAfter && step.calls.some((call) => call.id === nudgeAfter)) {
        messages.push({ role: "user", content: FINAL_REPLY_NUDGE });
      }
    }
  });

  return messages;
}

/** Identifies a message, to check a recorded trim still fits the messages. */
function messageFingerprint(message) {
  return crypto
    .createHash("sha1")
    .update(
      [
        message?.role ?? "",
        message?.toolCallId ?? "",
        (message?.toolCalls ?? []).map((call) => call.id).join(","),
        typeof message?.content === "string"
          ? message.content
          : JSON.stringify(message?.content ?? ""),
      ].join("\u0000"),
    )
    .digest("base64");
}

/** The trim the chat's runs last recorded (see applyContextTrim). */
export function latestContextTrim(transcript) {
  if (!Array.isArray(transcript)) return null;
  // Positions are on the conversation as rebuilt, which starts at the newest
  // compaction: a trim recorded before it describes other messages
  const boundary = compactBoundary(transcript);
  for (let i = transcript.length - 1; i > boundary; i--) {
    const trim = transcript[i]?.contextTrim;
    if (trim && typeof trim === "object") return trim;
  }
  return null;
}

/**
 * Cuts a rebuilt conversation the way the context budget had cut it when the
 * last run sent it.
 *
 * A run that trims keeps the trimmed messages and only appends to them, but a
 * new run rebuilds the whole chat and would trim it afresh, further than
 * before, rewriting messages the provider has cached. Claude Code keeps its
 * compacted history in the session log for the same reason. A trim is
 * recorded in positions on the whole conversation: how many messages were
 * dropped from the front, which were elided, and the last message at the
 * time, which has to match for the positions to be trusted.
 *
 * Returns { messages, trim }, trim being null when it was not applied.
 */
export function applyContextTrim(messages, trim) {
  const none = { messages, trim: null };
  if (!trim || typeof trim !== "object") return none;
  const total = Number(trim.total);
  if (
    !Number.isInteger(total) ||
    total < 1 ||
    total > messages.length ||
    messageFingerprint(messages[total - 1]) !== trim.anchor
  ) {
    return none;
  }
  const dropped = Number.isInteger(trim.dropped) ? trim.dropped : 0;
  // Only ever at the start of a turn, as the budget drops them
  if (dropped < 0 || dropped >= total || messages[dropped]?.role !== "user") {
    return none;
  }
  const elided = new Set(
    (Array.isArray(trim.elided) ? trim.elided : []).filter(
      (index) => Number.isInteger(index) && index >= dropped && index < total,
    ),
  );
  const cut = messages.slice(dropped).map((message, offset) => {
    if (!elided.has(dropped + offset)) return message;
    if (message.role === "tool") {
      return isElided(message) ? message : stubToolMessage(message);
    }
    if (message.role === "assistant" && message.content) {
      return { ...message, content: ASSISTANT_ELISION_MARKER };
    }
    return message;
  });
  return {
    messages: cut,
    trim: { total, anchor: trim.anchor, dropped, elided: [...elided] },
  };
}

/**
 * Adds what one applyContextBudget call cut to the trim recorded so far.
 * `before` is the list it was given, `after` what it returned; both start at
 * position `trim.dropped` on the whole conversation.
 */
export function recordContextTrim(trim, before, after) {
  const base = trim?.dropped ?? 0;
  const cut = before.length - after.length;
  const elided = new Set(trim?.elided ?? []);
  let changed = cut > 0;
  after.forEach((message, index) => {
    if (message !== before[index + cut]) {
      elided.add(base + cut + index);
      changed = true;
    }
  });
  if (!changed || before.length === 0) return trim;
  const dropped = base + cut;
  return {
    total: base + before.length,
    anchor: messageFingerprint(before[before.length - 1]),
    dropped,
    elided: [...elided]
      .filter((index) => index >= dropped)
      .sort((a, b) => a - b),
  };
}

const MAX_COMPILE_ENTRIES = 200;
const MAX_COMPILE_LOG_CHARS = 2_000_000;
// One error or warning as the model reads it; a log line never needs more
const MAX_COMPILE_FILE_CHARS = 500;
const MAX_COMPILE_TEXT_CHARS = 2_000;
/** The model requests one run may make before it stops to ask the user. */
const MAX_MODEL_STEPS = 200;
/** Messages the user may send into a run that has not read them yet. */
const MAX_QUEUED_MESSAGES = 10;
// A Gemini thought signature is sent back with its call so the model keeps its
// reasoning. Stored with the run, so it is capped; a larger one is not kept.
const MAX_THOUGHT_SIGNATURE_CHARS = 16_384;

/** The thought signature of a call, when it is one worth keeping. */
function thoughtSignatureOf(call) {
  const sig = call?.thoughtSignature;
  return typeof sig === "string" && sig.length > 0 && sig.length <= MAX_THOUGHT_SIGNATURE_CHARS
    ? { thoughtSignature: sig }
    : {};
}

/** Keeps only the fields a compile outcome has; it arrives from the browser. */
function sanitizeCompileOutcome(outcome) {
  const entries = (list) =>
    (Array.isArray(list) ? list : []).slice(0, MAX_COMPILE_ENTRIES).map((e) => {
      const entry = {
        file:
          typeof e?.file === "string"
            ? e.file.slice(0, MAX_COMPILE_FILE_CHARS)
            : null,
        line: Number.isInteger(e?.line) ? e.line : null,
        message:
          typeof e?.message === "string"
            ? e.message.slice(0, MAX_COMPILE_TEXT_CHARS)
            : "",
      };
      if (typeof e?.excerpt === "string") {
        entry.excerpt = e.excerpt.slice(0, MAX_COMPILE_TEXT_CHARS);
      }
      return entry;
    });
  return {
    status: typeof outcome?.status === "string" ? outcome.status : "failure",
    errors: entries(outcome?.errors),
    warnings: entries(outcome?.warnings),
    rawLog:
      typeof outcome?.rawLog === "string"
        ? outcome.rawLog.slice(-MAX_COMPILE_LOG_CHARS)
        : "",
    // The build the editor's compile wrote a PDF to, for view_compiled_pdf_page
    ...compiledBuild(outcome),
  };
}

const KEEP_RECENT_TOOL_RESULTS = 3;
const KEEP_RECENT_ASSISTANT_TURNS = 3;
const ASSISTANT_ELISION_MARKER = "[earlier reply elided]";
// Once trimming is needed, trim to this fraction of the budget instead of to
// just under it. See applyContextBudget.
export const TRIM_TARGET_FRACTION = 0.7;

/**
 * Sent once, as a user turn, when the model runs tools and then closes the run
 * with an empty reply. Without it the panel shows a row of tool cards and
 * nothing else, which reads as the assistant having ignored the request.
 * Mirrors FINAL_REPLY_NUDGE in run-agent.ts.
 */
export const FINAL_REPLY_NUDGE =
  "You ended the turn without replying, so nothing was shown to the user except the tool calls. Write the reply now, in one to three sentences: what you did or found, in which files, and anything they need to know. Do not call any more tools.";

/**
 * Normalises a message the user sent while the run was already going.
 *
 * `content` is assembled by userTurnContent, as toAgentMessages assembles the
 * stored turn the panel keeps for it, so the next run rebuilds the bytes this
 * run sent. Nothing is cut here for the same reason; the controller refuses a
 * message that is too large instead.
 */
export function toQueuedMessage(message, index = 0) {
  const text = typeof message?.text === "string" ? message.text : "";
  const contextText =
    typeof message?.contextText === "string" ? message.contextText : "";
  const commandText =
    typeof message?.commandText === "string" ? message.commandText : "";
  // A plain message carries no command, so it ends the one before it
  const command = normalizeCommandInvocation(message?.command);
  const images =
    Array.isArray(message?.images) && message.images.length > 0
      ? message.images
      : undefined;
  return {
    id:
      typeof message?.id === "string" && message.id
        ? message.id
        : `queued_${Date.now()}_${index}`,
    text,
    contextText,
    ...(typeof message?.webSearchEnabled === "boolean" ? { webSearchEnabled: message.webSearchEnabled } : {}),
    ...(commandText && command ? { commandText, command } : {}),
    ...(images ? { images } : {}),
    content: userTurnContent({
      text,
      contextText,
      commandText: commandText && command ? commandText : "",
      sentDuringRun: true,
    }),
  };
}

// The same failing call, arguments and all: the second failure carries a
// warning in its result, the third ends the run.
// Doom loops: the same call with the same arguments, whether it worked or not.
// The model is nudged at the first limit and the run ends at the second.
const DOOM_NUDGE_LIMIT = 5;
const DOOM_STOP_LIMIT = 8;
// The same call with the same result, in different steps and with no edit in
// between, brings nothing new: the second time the model is told so, and after
// the third the next step may only write the reply. Not for connector tools:
// asking again is how a job on another server is waited for (see DOOM_*).
const SAME_RESULT_NUDGE = 2;
const SAME_RESULT_LIMIT = 3;
// A read the model asked for in a batch that does not return in this long is
// an error for that call alone, not a hung batch
const READ_CALL_DEADLINE_MS = 120_000;
// Mid-run compaction: an overall deadline, at most this many per user turn,
// and a summary must shrink the context by this share to count as progress
const MID_RUN_COMPACT_DEADLINE_MS = 120_000;
const MID_RUN_COMPACTS_PER_TURN = 2;
const MID_RUN_MIN_REDUCTION = 0.15;
// How often a wait (approval, compile) looks for a stop saved in Redis
const DURABLE_STOP_POLL_MS = 2_000;
// A phase that lasts this long is logged as a warning, once a minute
const PHASE_WATCHDOG_MS = 60_000;
const IDENTICAL_FAILURE_LIMIT = 3;
// Model turns in a row in which every tool call failed. Counted per turn, not
// per call: one reply with three parallel guesses that all miss is one wrong
// decision, not three.
const FAILED_TURN_LIMIT = 4;
// Web calls for one instruction after which the model is told, once, to answer
// with what it has. Nothing is blocked: a hard question may need more.
export const WEB_CALL_NUDGE = 8;

/** The document a web_fetch call reads, however the model spelled its URL. */
function fetchedPageKey(args) {
  const raw = typeof args?.url === "string" ? args.url.trim() : "";
  if (!raw) return "";
  return cacheKeyFor(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
}

/** Canonical batch dedup key for concurrent identical web_fetch calls. */
function webFetchBatchKey(args) {
  const pageKey = fetchedPageKey(args);
  if (!pageKey) return "";
  const find = typeof args?.find === "string" ? args.find.trim() : "";
  const query = typeof args?.query === "string" ? args.query.trim() : "";
  const section = typeof args?.section === "string" ? args.section.trim() : "";
  const page = find || query ? "" : (args?.page ?? 1);
  return JSON.stringify([pageKey, find, query, page, section]);
}

/**
 * Whether a tool message tells the provider the call failed. The live run and
 * a transcript rebuilt on the next run both use this, so the same call gives
 * the same bytes and the cached prefix survives.
 */
export function toolMessageIsError(result, isError) {
  return Boolean(
    (isError && result?.status !== "denied") ||
    result?.error ||
    result?.mcpError === true ||
    result?.status === "noMatch" ||
    result?.status === "ambiguous",
  );
}

/**
 * Whether a deferred connector tool has not had its schema loaded yet, so the
 * session would refuse the call. Read from the session's own state.
 */
function connectorNotLoaded(session, name) {
  return Boolean(
    session?.deferred === true &&
      session.loadedTools instanceof Set &&
      !session.loadedTools.has(name),
  );
}

// The connector runtime's two meta tools. They are counted as helpers, not as
// connector tools (ConnectorRuntime READ_RESULT_TOOL, CONNECTOR_SEARCH_TOOL).
const CONNECTOR_HELPER_TOOLS = ["search_connector_tools", "read_connector_result"];

/** Every connector tool the session offers, sent or deferred (ConnectorSession.catalog). */
function connectorCatalogOf(session) {
  return typeof session?.catalog === "function" ? session.catalog() : [];
}

/** The breakdown of a request, with the provider's counts of its fixed parts when there are some. */
function contextBreakdownWith(input, counts) {
  const breakdown = contextBreakdownFor(input);
  return counts ? withExactFixed(breakdown, counts) : breakdown;
}

/** The connector session's tool specs as they are now (see ConnectorSession). */
function connectorToolSpecs(session) {
  if (!session) return [];
  if (typeof session.specs === "function") return session.specs();
  return typeof session.getToolSpecs === "function"
    ? session.getToolSpecs()
    : [];
}

/** Automatic compactions in one run: at least this many steps apart... */
const AUTO_COMPACT_MIN_STEPS = 2;
/** ...and none once this many have failed in a row. */
const AUTO_COMPACT_FAILURE_LIMIT = 3;

/** The tokens a usage report counts for one request: input, cache and output. */
export function usageTokens(usage) {
  return [
    "inputTokens",
    "cacheReadTokens",
    "cacheCreationTokens",
    "outputTokens",
  ].reduce(
    (sum, key) => sum + (Number.isFinite(usage?.[key]) ? usage[key] : 0),
    0,
  );
}

/**
 * The anchor a response leaves: its usage, and the index of the first message
 * after it. Null when the provider reported no usage, or only part of it
 * (Ollama's partial prompt counts).
 */
export function anchorAt(usage, index) {
  if (!usage || usage.partialInput) return null;
  return { tokens: usageTokens(usage), index };
}

/**
 * The share added to the part of a count that is a local estimate, so the
 * compaction and overflow checks err early rather than late: a request the
 * estimate undercounted is refused by the provider, one it overcounted is
 * only compacted a little sooner.
 */
const LOCAL_COUNT_MARGIN = 0.1;

/**
 * The count of the request about to be sent. With an anchor, the response's
 * own usage (or the provider's count) plus the estimate of the messages
 * appended after it; without one, the full local estimate. `estimatedTokens`
 * is the estimated part alone, and `marginTokens` the LOCAL_COUNT_MARGIN
 * added to it, which `tokens` includes.
 */
export function anchoredRequestCount({
  system,
  tools = [],
  messages,
  provider,
  model,
  anchor = null,
}) {
  if (!anchor) {
    const estimatedTokens = estimateRequestTokens({
      system,
      tools,
      messages,
      provider,
      model,
    });
    const marginTokens = Math.ceil(estimatedTokens * LOCAL_COUNT_MARGIN);
    return {
      tokens: estimatedTokens + marginTokens,
      anchoredTokens: 0,
      estimatedTokens,
      marginTokens,
      exact: false,
    };
  }
  const pricing = { provider, model };
  const framing = messageFramingTokens(provider);
  let estimatedTokens = 0;
  for (const message of messages.slice(anchor.index)) {
    estimatedTokens += estimateMessageTokens(message, pricing) + framing;
  }
  const marginTokens = Math.ceil(estimatedTokens * LOCAL_COUNT_MARGIN);
  return {
    tokens: anchor.tokens + estimatedTokens + marginTokens,
    anchoredTokens: anchor.tokens,
    estimatedTokens,
    marginTokens,
    exact: true,
  };
}

/** Whether an automatic compaction may run at this step (see the constants above). */
export function autoCompactionAllowed(state, step) {
  if (state.disabled) return false;
  return (
    state.lastStep === null || step - state.lastStep >= AUTO_COMPACT_MIN_STEPS
  );
}

/** The stored entry of a turn sent during a run, as the panel records its userMessage event. */
export function queuedEntry(queued) {
  return {
    id: queued.id,
    role: "user",
    text: queued.text,
    ...(typeof queued.webSearchEnabled === "boolean" ? { webSearchEnabled: queued.webSearchEnabled } : {}),
    ...(queued.contextText ? { contextText: queued.contextText } : {}),
    ...(queued.commandText
      ? { commandText: queued.commandText, command: queued.command }
      : {}),
    ...(Array.isArray(queued.images) && queued.images.length > 0
      ? { images: queued.images }
      : {}),
  };
}

/**
 * Records one request's reply in the run's stored-shape transcript, as the
 * panel keeps a turn: text and calls in order in one assistant entry, with each
 * call's step and its result once it has one (see modelSteps). A reply that
 * follows an assistant entry of this run extends it; otherwise it is a new entry.
 */
export function recordRunStep(
  entries,
  { runId, step, text = "", calls = [], results = new Map() },
) {
  if (!text && calls.length === 0) return entries;
  const toolCalls = calls.map((call) => {
    const done = results.get(call);
    return {
      id: call.id,
      name: call.name,
      args: call.args,
      step,
      ...thoughtSignatureOf(call),
      ...(done ? { result: done.result, isError: done.isError } : {}),
    };
  });
  const blocks = [];
  if (text) blocks.push({ type: "text", text });
  for (const call of toolCalls) blocks.push({ type: "tool_call", call });
  const last = entries.at(-1);
  if (last?.role === "assistant" && Array.isArray(last.blocks)) {
    entries[entries.length - 1] = {
      ...last,
      text: `${last.text || ""}${text}`,
      toolCalls: [...(last.toolCalls ?? []), ...toolCalls],
      blocks: [...last.blocks, ...blocks],
    };
  } else {
    entries.push({
      id: `${runId}-${step}`,
      role: "assistant",
      text,
      toolCalls,
      blocks,
    });
  }
  return entries;
}

function isElided(message) {
  if (message.role !== "tool") return false;
  // The stub is written by JSON.stringify, which never escapes plain letters,
  // so "elided" only needs a parse when its text, or a \u escape, is present
  const { content } = message;
  if (
    typeof content === "string" &&
    !content.includes("elided") &&
    !content.includes("\\u")
  ) {
    return false;
  }
  try {
    return JSON.parse(message.content)?.elided === true;
  } catch {
    return false;
  }
}

const KNOWN_TOOLS = new Set([
  ...FILE_EDIT_TOOLS,
  LIBRARY_TOOL,
  "read_file",
  "search_text",
  "compile_project",
  "get_compile_result",
  "view_compiled_pdf_page",
  "view_compiled_pdf_overview",
  "search_compiled_pdf",
  "resolve_pdf_block",
  "diff_compiled_pdf",
  "inspect_compiled_style",
  "highlight_in_pdf",
  "list_files",
  "get_outline",
  "get_packages",
  "get_references",
  "get_project_settings",
  "configure_compiler_settings",
  "configure_appearance_settings",
  "configure_editor_settings",
  "list_available_settings",
  ...COLLABORATOR_TOOLS,
]);

export function extractTextToolCall(text, toolSpecs = []) {
  if (!text || typeof text !== "string") return null;
  const validTools = toolSpecs?.length
    ? new Set(toolSpecs.map((t) => t.name))
    : KNOWN_TOOLS;

  // 1. Fenced JSON block: ```json\n{ "name": "...", "arguments": { ... } }\n```
  const fenceMatch = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      const name = parsed.name || parsed.tool;
      let args = parsed.arguments ?? parsed.parameters ?? parsed.args;
      if (!args && parsed.name) {
        const copy = { ...parsed };
        delete copy.name;
        delete copy.tool;
        args = copy;
      }
      if (
        name &&
        validTools.has(name) &&
        typeof args === "object" &&
        args !== null
      ) {
        return {
          call: { id: `call_txt_${Date.now()}`, name, args },
          prose: text.slice(0, fenceMatch.index).trim(),
        };
      }
    } catch {}
  }

  // 2. <tool_call> or <function=name> XML tags used by open-source models
  const openTagMatch = /<(tool_call|function)(?:=([^>]+))?>/i.exec(text);
  if (openTagMatch) {
    const tagName = openTagMatch[1].toLowerCase();
    const closeTag = `</${tagName}>`;
    const openEnd = openTagMatch.index + openTagMatch[0].length;
    const closeIndex = text.toLowerCase().indexOf(closeTag, openEnd);
    if (closeIndex !== -1) {
      try {
        const explicitName = openTagMatch[2]?.trim();
        const content = text.slice(openEnd, closeIndex);
        const body = JSON.parse(content.trim());
        const name = explicitName || body.name || body.tool;
        let args = body.arguments ?? body.parameters ?? body.args;
        if (!args && (body.name || body.tool)) {
          const copy = { ...body };
          delete copy.name;
          delete copy.tool;
          args = copy;
        }
        if (
          name &&
          validTools.has(name) &&
          typeof args === "object" &&
          args !== null
        ) {
          return {
            call: { id: `call_txt_${Date.now()}`, name, args },
            prose: text.slice(0, openTagMatch.index).trim(),
          };
        }
      } catch {}
    }
  }

  // 3. Whole message is bare JSON
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      const name = parsed.name || parsed.tool;
      let args = parsed.arguments ?? parsed.parameters ?? parsed.args;
      if (!args && (parsed.name || parsed.tool)) {
        const copy = { ...parsed };
        delete copy.name;
        delete copy.tool;
        args = copy;
      }
      if (
        name &&
        validTools.has(name) &&
        typeof args === "object" &&
        args !== null
      ) {
        return {
          call: { id: `call_txt_${Date.now()}`, name, args },
          prose: "",
        };
      }
    } catch {}
  }

  return null;
}

function stubToolMessage(message) {
  const rest = { ...message };
  delete rest.images;
  return {
    ...rest,
    content: JSON.stringify({
      elided: true,
      summary: `${message.name || "tool"} result — content elided to fit the context window. Call ${message.name || "the tool"} again if you need it.`,
    }),
  };
}

// Token estimates of messages already sized, by message object. Messages are
// never changed after they are sized: the run only appends, and a trim or an
// image elision builds a new object. So each model step reuses the estimate of
// every older message instead of counting the whole conversation again. The
// estimate depends on the provider and model that price it, so they are kept too.
const messageTokenEstimates = new WeakMap();

function cachedMessageTokens(message, pricing) {
  const key = `${pricing.provider}|${pricing.model}`;
  const cached = messageTokenEstimates.get(message);
  if (cached?.key === key) return cached.tokens;
  const tokens = estimateMessageTokens(message, pricing);
  messageTokenEstimates.set(message, { key, tokens });
  return tokens;
}

export function applyContextBudget({
  system,
  messages,
  limits,
  tools = [],
  provider,
  model,
}) {
  const rawBudget = contextThresholds(resolveModelLimits(limits)).blockAt;

  if (rawBudget <= 0) {
    return { messages: [...messages], exhausted: true };
  }

  const working = [...messages];
  // Per-message sizes, framing included, kept in step with `working`, so a
  // trim updates the total instead of re-serialising the whole conversation.
  // The same estimate the context breakdown uses (estimateRequestTokens).
  const pricing = { provider, model };
  const framing = messageFramingTokens(provider);
  const sizeOf = (message) => cachedMessageTokens(message, pricing) + framing;
  const sizes = working.map(sizeOf);
  let total =
    estimateRequestTokens({ system, tools, provider, model }) +
    sizes.reduce((sum, size) => sum + size, 0);

  if (total <= rawBudget) {
    return { messages: working, exhausted: false };
  }

  // Trimming rewrites the prompt prefix, which throws away the provider's
  // prompt cache from that point on. Trim well below the limit in one go, so
  // the next several steps append to a stable prefix instead of each step
  // eliding one more result and missing the cache every time.
  const target = Math.floor(rawBudget * TRIM_TARGET_FRACTION);

  const replace = (index, message) => {
    const size = sizeOf(message);
    total += size - sizes[index];
    sizes[index] = size;
    working[index] = message;
  };

  // Pass 1: Elide older tool results (keep latest KEEP_RECENT_TOOL_RESULTS)
  const toolIndices = working
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.role === "tool")
    .map(({ idx }) => idx);

  const elidableTools = toolIndices.slice(
    0,
    Math.max(0, toolIndices.length - KEEP_RECENT_TOOL_RESULTS),
  );

  for (const idx of elidableTools) {
    const msg = working[idx];
    if (isElided(msg)) continue;
    const stub = stubToolMessage(msg);
    if (sizeOf(stub) >= sizes[idx]) continue;
    replace(idx, stub);
    if (total <= target) return { messages: working, exhausted: false };
  }

  // Pass 2: Elide older assistant prose (keep latest KEEP_RECENT_ASSISTANT_TURNS)
  const assistantIndices = working
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.role === "assistant" && m.content)
    .map(({ idx }) => idx);

  const elidableAssistants = assistantIndices.slice(
    0,
    Math.max(0, assistantIndices.length - KEEP_RECENT_ASSISTANT_TURNS),
  );

  const markerTokens = estimateTokens(ASSISTANT_ELISION_MARKER);
  for (const idx of elidableAssistants) {
    const msg = working[idx];
    if (markerTokens >= estimateTokens(msg.content)) continue;
    replace(idx, { ...msg, content: ASSISTANT_ELISION_MARKER });
    if (total <= target) return { messages: working, exhausted: false };
  }

  // Pass 3: drop whole turns from the front, only when eliding could not get
  // under the budget, and then down to the target. A turn runs from a user
  // message up to the next one. Cutting inside a turn leaves an assistant
  // message or a tool result without the message it answers, which providers
  // reject with a 400. If only one turn is left and it still does not fit,
  // report exhaustion.
  if (total > rawBudget) {
    // Walks the turn starts once: each user message after the first is a
    // possible cut, and everything before the last cut taken is dropped
    let cutAt = 0;
    for (let index = 1; index < working.length && total > target; index++) {
      if (working[index].role !== "user") continue;
      for (let i = cutAt; i < index; i++) total -= sizes[i];
      cutAt = index;
    }
    working.splice(0, cutAt);
  }

  return {
    messages: working,
    exhausted: total > rawBudget,
  };
}

/**
 * Finds the tool calls that must not run, and strips the provider parser's
 * markers from every call's arguments.
 *
 * A call is incomplete when the reply was cut off at the output limit inside
 * it (always the last call of a cut-off reply), when its arguments were not
 * valid JSON, or when a file change's arguments only parsed after repair.
 * Running it would act on half an argument, e.g. write a cut-off newText into
 * the document. Its arguments are reduced to the path, so a long cut-off text
 * is not re-sent on every later request.
 *
 * Complete calls also have their arguments coerced to the types the tool
 * declares, so a model that emits `"True"` for a boolean is not failed over a
 * call that was otherwise correct.
 *
 * Returns a Map from each incomplete call to 'cutOff' or 'invalid'.
 */
function classifyIncompleteCalls(calls, truncated, toolSpecs = []) {
  const specsByName = new Map(
    (toolSpecs ?? [])
      .filter((spec) => spec?.name)
      .map((spec) => [spec.name, spec]),
  );
  const incomplete = new Map();
  calls.forEach((call, index) => {
    const args =
      call.args && typeof call.args === "object" && !Array.isArray(call.args)
        ? { ...call.args }
        : {};
    const parseError = Boolean(args._parseError);
    const repaired = Boolean(args._repaired);
    delete args._parseError;
    delete args._raw;
    delete args._repaired;
    const cutOff = truncated && index === calls.length - 1;
    if (cutOff || parseError || (repaired && FILE_EDIT_TOOLS.has(call.name))) {
      incomplete.set(call, cutOff || repaired ? "cutOff" : "invalid");
      call.args = typeof args.path === "string" ? { path: args.path } : {};
    } else {
      call.args = coerceToolArgs(args, specsByName.get(call.name)?.parameters);
    }
  });
  return incomplete;
}

function incompleteCallError(call, reason, maxTokens) {
  return reason === "cutOff" && !FILE_CHANGE_TOOLS.has(call.name)
    ? `This ${call.name} call was cut off at the ${maxTokens}-token output limit, so its arguments are incomplete and it was not run. Make the change in smaller pieces: replace a smaller line range per edit_file call, or create the file with part of its content and add the rest with edit_file.`
    : `The arguments of this ${call.name} call were not ${reason === "cutOff" ? "complete" : "valid JSON"}, so it was not run. Send the call again with complete arguments.`;
}

/** The result a tool call that threw is reported with. */
function toolFailure(err, signal) {
  // Stop cancelled the call. Recorded as a result, so the transcript and the
  // next run know the call ended, and what it may have changed is not known
  // from here (a write that started is awaited; see raceAbort)
  if (err?.code === "aborted" || (err?.name === "AbortError" && signal?.aborted)) {
    return {
      status: "cancelled",
      error: "The run was stopped while this tool call was running, so it was cancelled before it finished. A change it had not yet committed was not made; a request already sent to an external service may or may not have taken effect.",
    };
  }
  // The message may name server detail: the model gets it redacted, and the
  // full error stays in the server log
  logger.warn({ err }, "[AiAssist] tool call failed");
  // Another service of the site refused the request: its message is only
  // "request failed", and a write may have been made before the failure
  const httpStatus = err?.response?.status;
  if (httpStatus) {
    return {
      error: `The server could not complete this call (HTTP ${httpStatus}). If this call changes a file or a comment, look at it again before you retry, as the change may have been made.`,
    };
  }
  // The time limit of a request to another service, not a Stop
  if (err?.name === "AbortError") {
    return {
      error: "The server did not answer in time. If this call changes a file or a comment, look at it again before you retry, as the change may have been made.",
    };
  }
  return { error: redactSystemDetail(err?.message) || "Tool execution failed" };
}

/**
 * Resolves or rejects with `promise`, but rejects as soon as `signal` aborts,
 * so Stop does not wait for a tool that ignores its signal. A `timeoutMs`
 * rejects with 'toolTimeout' instead.
 *
 * `gate` ({ committed }) is set by the tool once its write has started. From
 * then on Stop does not reject: the write runs to its real outcome, which is
 * recorded as the call's result. Before that, the tool checks the signal at
 * its commit point, so a stopped call never starts the write.
 */
function raceAbort(promise, signal, timeoutMs = 0, gate = null) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const finish = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (gate?.committed) return;
      finish();
      reject(abortedError());
    };
    // A tool may return a plain value rather than a promise
    Promise.resolve(promise).then(
      (value) => {
        finish();
        resolve(value);
      },
      (err) => {
        finish();
        reject(err);
      },
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        finish();
        reject(
          Object.assign(new Error("The tool did not finish in time"), {
            code: "toolTimeout",
          }),
        );
      }, timeoutMs);
      timer.unref?.();
    }
  });
}

/**
 * A terminal write (event, status) is retried a little, and never fails the
 * run: a Redis blip must not leave the status at 'running'.
 */
async function bestEffort(write) {
  let delayMs = 100;
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt >= 3) {
        logger.warn({ err }, "[AiAssist] terminal write failed");
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs *= 3;
    }
  }
}

/**
 * A decision answers the approval that is pending, and no other: an id that
 * is missing or different is refused (a replayed or stale answer).
 */
function isValidDecision(decision) {
  return typeof decision?.id === "string" && decision.id.length > 0 &&
    typeof decision.accepted === "boolean" &&
    (decision.always === undefined || typeof decision.always === "boolean") &&
    (decision.revise === undefined || typeof decision.revise === "boolean") &&
    (!decision.revise || (decision.accepted === false && typeof decision.note === "string" && decision.note.trim().length > 0));
}

function isDecisionForPending(resolver, decision) {
  const pending = resolver.pendingId;
  return isValidDecision(decision) && typeof pending === "string" && pending.length > 0 && decision.id === pending && (!decision.revise || ["edit", "file", "comment", "settings", "connector"].includes(resolver.pendingKind));
}

/**
 * A tool failure that ends the run is thrown on, not shown to the model as a
 * result. A Stop is not one: the call is recorded as cancelled (toolFailure),
 * so the loop still stores the call's result before the run ends.
 */
function rethrowEnded(err, controller) {
  if (err?.code === "accessRevoked") throw err;
}

// Feedback on a proposal is the user's reply, returned as the tool result
// (the renderer puts the note after the message), the same for every tool
// kind. The model reads it as it reads any message: it may ask for another
// version, ask a question, or ask to stop, so no new proposal is demanded.
function revisionResult(note) {
  return {
    status: "rejected",
    revise: true,
    note: note.trim(),
    message: "The user doesn't want to proceed with this tool use. The tool use was rejected, so nothing was changed. To tell you how to proceed, the user said:",
  };
}

/** JSON with sorted keys, so the same arguments always give the same text. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]}\\]+/g;
// In a page's Markdown, where an address may hold pairs of parentheses
const URL_IN_PAGE =
  /https?:\/\/(?:[^\s<>"'`()[\]{}\\]|\([^\s<>"'`()[\]{}\\]*\))+/g;
// Tried only where a run of signs starts: a page can have a very long one
const SIGNS_AFTER_URL = /(?<![.,;:!?*_])[.,;:!?*_]+$/;

/**
 * Saves `url` as one web_fetch may open without asking (see isKnownUrl). Only
 * a URL the user typed, or a site they always allow, vouches for its whole
 * origin. A search result, a link on a page or an approved fetch vouches for
 * that one URL, or a prompt could search for a host it controls and then fetch
 * it with project text in the address.
 */
export function rememberUrl(known, url, { host = false } = {}) {
  const address = requestAddress(url);
  if (!address) return;
  // The full address, so that a site's front page is not its whole origin
  known.add(address.href);
  if (host) known.add(address.origin);
}

/** Saves the http(s) URLs in `text`, which the user typed, and their sites. */
export function rememberTypedUrls(known, text) {
  if (typeof text !== "string" || !text) return;
  for (const url of text.match(URL_IN_TEXT) ?? []) {
    rememberUrl(known, url, { host: true });
  }
}

/**
 * Whether an address is part of `asked`, which the model wrote. A result or a
 * page that repeats such an address does not make it a found one.
 */
function repeats(asked) {
  const plain = (text) =>
    text
      .replace(/(?:%[0-9a-f]{2})+/gi, (bytes) => {
        try {
          return decodeURIComponent(bytes);
        } catch {
          return bytes;
        }
      })
      .replace(/[\s+]/g, "")
      .toLowerCase();
  const written = plain(String(asked ?? ""));
  return (url) =>
    written.includes(plain(url).replace(/^https?:\/\/(?:www\.)?|\/$/g, ""));
}

/**
 * Saves the pages a search returned. The query, which the result repeats, and
 * the snippets do not count: the model writes the one and any page the other.
 * A result that is an address from the query is the model's own too.
 */
export function rememberSearchResults(known, result) {
  const isRepeat = repeats(result?.query);
  for (const { url } of Array.isArray(result?.results) ? result.results : []) {
    if (typeof url === "string" && !isRepeat(url)) rememberUrl(known, url);
  }
}

/**
 * Saves the links in the part of a page web_fetch returned, and the address
 * the page was read from. `asked` is the URL the model gave: an address inside
 * its path or query came from the model, not from the page.
 */
export function rememberPageLinks(known, result, asked) {
  if (typeof result?.url === "string") rememberUrl(known, result.url);
  const address = requestAddress(asked);
  const isRepeat = repeats(address && address.pathname + address.search);
  const texts = [
    result?.content,
    ...(Array.isArray(result?.matches) ? result.matches : []).map(
      (match) => match?.text,
    ),
  ];
  for (const text of texts) {
    if (typeof text !== "string") continue;
    for (const raw of new Set(text.match(URL_IN_PAGE))) {
      const url = raw.replace(SIGNS_AFTER_URL, "");
      if (!isRepeat(url)) rememberUrl(known, url);
    }
  }
}

/** Project access is checked before each model step (AgentProjectGateway). */
async function defaultAssertProjectAccess(projectId, userId, level) {
  return assertProjectAccess(projectId, userId, level);
}

/** The error an aborted compaction is reported with. */
function abortedError() {
  return Object.assign(new Error("Compaction stopped"), { code: "aborted" });
}

// Cycle detection compares the last four calls, so no more are kept
const CYCLE_WINDOW = 4;

export class AiAssistRunManager {
  constructor({
    store = defaultStore,
    tools = defaultTools,
    clientFactory,
    chatHistoryStore = defaultChatHistoryStore,
    checkpointStore = defaultCheckpointStore,
    labelBeforeChange = defaultLabelBeforeChange,
    approvalTimeoutMs = null,
    compileTimeoutMs = null,
    assertProjectAccess = defaultAssertProjectAccess,
    webToolsFactory = (
      settings,
      { userId, contextWindow, upstreamProvider, upstreamProviders } = {},
    ) =>
      new AiAssistWebTools(settings, {
        cacheOwner: userId,
        userId: userId ?? "",
        contextWindow,
        upstreamProvider,
        upstreamProviders,
        prefetch: PREFETCH_RESULTS,
      }),
    // Summarizes a chat for /compact (AiAssistCompaction.mjs); injected in tests
    compactor = compactConversation,
    // The site admin's switches for a user; injected in the eval, which has no database
    loadAdminSwitches = getAdminFeatureOverrides,
    connectorSessionFactory = async ({
      userId,
      connectorIds,
      signal,
      contextWindow,
    } = {}) => {
      if (!Settings.aiAssist?.enabled || !userId) {
        return null;
      }
      const { createConnectorSession } = await import(
        "./connectors/ConnectorRuntime.mjs"
      );
      return createConnectorSession({
        userId,
        connectorIds,
        signal,
        contextWindow,
      });
    },
  } = {}) {
    this.store = store;
    this.tools = tools;
    this.webToolsFactory = webToolsFactory;
    this.connectorSessionFactory = connectorSessionFactory;
    this.createRequestClient = createRequestClientFactory(clientFactory);
    this.compactor = compactor;
    this.loadAdminSwitches = loadAdminSwitches;
    this.chatHistoryStore = chatHistoryStore;
    this.checkpointStore = checkpointStore;
    this.labelBeforeChange = labelBeforeChange;
    this.activeRuns = new Map();
    this.control = null;
    this.approvalTimeoutMs =
      approvalTimeoutMs ??
      (Settings.aiAssist?.approvalTimeoutSeconds ?? 600) * 1000;
    // Longer than the editor's own budget (wait for a running build, then the
    // compile, then the log), so the editor reports its timeout first.
    this.compileTimeoutMs = compileTimeoutMs ?? 660_000;
    this.assertProjectAccess = assertProjectAccess;
    // Runs of this process hold a lease in Redis (see RunStore.renewOwnerLease)
    this._leaseTimer = null;
    this._pendingStarts = 0;
    // Each run's background work, so a caller or a test can wait for it
    this._background = new Map();
  }

  /**
   * Keeps this process's owner lease alive while it has runs, or final statuses
   * that Redis did not take yet. The timer is unref'd and stops by itself once
   * none is left; shutdown() stops it now.
   */
  _ensureLeaseTimer() {
    if (this._leaseTimer) return;
    this._leaseTimer = setInterval(() => {
      if (
        this.activeRuns.size === 0 &&
        this._background.size === 0 &&
        this._pendingStarts === 0 &&
        !this.store.hasUnfinished?.()
      ) {
        this._stopLeaseTimer();
        return;
      }
      this.store.renewOwnerLease?.(OWNER_ID)?.catch?.(() => {});
    }, OWNER_LEASE_RENEW_MS);
    this._leaseTimer.unref?.();
  }

  _stopLeaseTimer() {
    if (this._leaseTimer) clearInterval(this._leaseTimer);
    this._leaseTimer = null;
  }

  async shutdown() {
    this._stopLeaseTimer();
    const runIds = [...this.activeRuns.keys()];
    await Promise.allSettled(runIds.map((id) => this.stopLocalRun(id)));
    if (this._background.size > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled([...this._background.values()]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 5000);
          timer.unref?.();
        }),
      ]);
      clearTimeout(timer);
    }
  }

  /** Resolves once the run's background work has finished (tests, shutdown). */
  async waitForRun(runId) {
    await this._background.get(runId);
  }

  attachControl(control) {
    this.control = control;
  }

  /**
   * The panel's transcript, with what its local copy lost restored from the
   * chat's history on disk (see hydrateTranscript). Never fails a run.
   */
  async _withStoredHistory(projectId, userId, chatId, transcript) {
    if (!chatId || !userId || !this.chatHistoryStore?.getChat) {
      return transcript;
    }
    try {
      const chat = await this.chatHistoryStore.getChat(
        projectId,
        userId,
        chatId,
      );
      return hydrateTranscript(transcript, chat?.transcript);
    } catch (err) {
      logger.warn(
        { err, projectId, chatId },
        "[AiAssist] chat history not read",
      );
      return transcript;
    }
  }

  /**
   * Writes the chat as the run received it, before anything can go wrong
   * with the provider: a chat exists in the history from its first message,
   * whether or not the model is ever reached. Never fails a run.
   */
  async _persistChat(projectId, userId, chatId, transcript, mode) {
    if (!chatId || !userId || !this.chatHistoryStore?.saveChat) return;
    if (!Array.isArray(transcript) || transcript.length === 0) return;
    try {
      await this.chatHistoryStore.saveChat(
        projectId,
        userId,
        chatId,
        transcript,
        mode,
      );
    } catch (err) {
      logger.warn({ err, projectId, chatId }, "[AiAssist] chat not saved");
    }
  }

  /** The project's AGENTS.md, or null. Never fails a run. */
  async _projectInstructions(projectId, userId) {
    if (typeof this.tools?.getProjectInstructions !== "function") return null;
    try {
      // Read as the user who started the run; the tools refuse without one
      return await this.tools.getProjectInstructions(projectId, userId);
    } catch (err) {
      logger.warn({ err, projectId }, "[AiAssist] AGENTS.md not loaded");
      return null;
    }
  }

  async _recordCheckpointBeforeFileChange({
    projectId,
    userId,
    chatId,
    activeUserMessageId,
    toolName,
    args,
  }) {
    const filePath = args?.path;
    const normalizedPath = typeof filePath === "string" && normalizeProjectPath(filePath);
    if (!this.checkpointStore?.saveCheckpoint || !chatId || !activeUserMessageId || !normalizedPath) {
      throw new Error("Cannot save a restorable checkpoint. No file was changed; start a new chat or check checkpoint storage and try again.");
    }

    try {
      if (toolName === "create_file") {
        let folders = [];
        if (this.tools?.entityHandler?.getAllEntities) {
          const entities = await runInProjectScope({ projectId, userId }, () =>
            this.tools.entityHandler.getAllEntities(projectId),
          );
          folders = missingFolders(listEntities(entities), normalizedPath);
        }
        // It never replaces a file, so what is at the path now is not changed
        const saved = await this.checkpointStore.saveCheckpoint(
          projectId,
          userId,
          chatId,
          activeUserMessageId,
          {
            files: {
              [normalizedPath]: {
                originalContent: "",
                docId: null,
                isNew: true,
                isPlanned: true,
              },
            },
          },
        );
        return { ...saved, folders };
      }

      let doc = null;
      let originalContent = null;
      if (typeof this.tools?.readLiveDocument === "function") {
        const live = await this.tools.readLiveDocument(
          projectId,
          userId,
          filePath,
        );
        if (live) {
          doc = { _id: live.docId, path: live.path };
          originalContent = live.content;
        }
      } else {
        const resolveScoped = async () => {
          if (typeof this.tools?._resolveDoc === "function") {
            return this.tools._resolveDoc(projectId, filePath);
          }
          if (this.tools?.entityHandler?.getAllDocs) {
            const all = await this.tools.entityHandler.getAllDocs(projectId);
            if (Array.isArray(all)) {
              return (
                all.find(
                  (d) =>
                    normalizeProjectPath(d?.path || d?.name || "") ===
                    normalizedPath,
                ) || null
              );
            }
            if (all && typeof all === "object") {
              const match = Object.entries(all).find(
                ([docPath, d]) =>
                  normalizeProjectPath(docPath || d?.path || d?.name || "") ===
                  normalizedPath,
              );
              return match ? match[1] : null;
            }
          }
          throw new Error("Document lookup unavailable");
        };
        const readScoped = async () => {
          const found = await resolveScoped();
          if (!found) return null;
          let lines = found.lines;
          if (this.tools?.docUpdater?.getDocument && found._id) {
            const fetched = await this.tools.docUpdater.getDocument(
              projectId,
              found._id,
              -1,
            );
            if (fetched?.lines) lines = fetched.lines;
          }
          if (!Array.isArray(lines)) throw new Error("Document content unavailable");
          return { doc: found, content: lines.join("\n") };
        };
        const live =
          projectId && userId
            ? await runInProjectScope({ projectId, userId }, readScoped)
            : await readScoped();
        if (live) {
          doc = live.doc;
          originalContent = live.content;
        }
      }

      if (!doc) {
        // Do not persist an empty-string checkpoint for an existing file
        // whose content could not be resolved.
        throw new Error("Original document unavailable");
      }

      const docId = doc?._id || null;
      if (!docId || typeof originalContent !== "string") {
        throw new Error("Original document content or id unavailable");
      }
      const saved = await this.checkpointStore.saveCheckpoint(
        projectId,
        userId,
        chatId,
        activeUserMessageId,
        {
          files: {
            [normalizedPath]: {
              originalContent: originalContent ?? "",
              docId: docId ? String(docId) : null,
              isNew: false,
            },
          },
        },
      );
      return { ...saved, docs: [{ docId: String(docId), path: normalizedPath }] };
    } catch (err) {
      logger.warn(
        {
          err,
          projectId,
          chatId,
          userMessageId: activeUserMessageId,
          toolName,
          path: filePath,
        },
        "[AiAssist] failed to record checkpoint before file change"
      );
      throw new Error("Cannot save a restorable checkpoint. No file was changed; check checkpoint storage and document access, then try again.");
    }
  }

  /** Saves what a rename, move or deletion is about to change, by path. */
  async _saveFileChangeCheckpoint({ projectId, userId, chatId, activeUserMessageId, files }) {
    try {
      if (!this.checkpointStore?.saveCheckpoint || !chatId || !activeUserMessageId) {
        throw new Error("no chat or checkpoint storage");
      }
      return await this.checkpointStore.saveCheckpoint(projectId, userId, chatId, activeUserMessageId, { files });
    } catch (err) {
      logger.warn(
        { err, projectId, chatId, userMessageId: activeUserMessageId, paths: Object.keys(files) },
        "[AiAssist] failed to record checkpoint before file change",
      );
      throw new Error("Cannot save a restorable checkpoint. No file was changed; check checkpoint storage and try again.");
    }
  }

  /**
   * Starts a run. Its loop reports its own failures; a failure before the loop
   * starts (the store, the provider settings, the web tools) would otherwise
   * leave the run registered here and its stream waiting for an event that
   * never comes. So it is ended here: the run is released and its stream told.
   */
  async startRun(args) {
    const { runId, projectId, userId, mode, source } = args;
    // Resolves only once the run record exists in the store: the caller can
    // answer with the runId, and a stop, stream or approval that follows
    // finds the run. Nothing else is awaited here. The chat is saved and the
    // loop runs in the background (_runInBackground), its failures written to
    // the run's events. A run is created once, here, never in _startRun.
    this._pendingStarts++;
    try {
      this._ensureLeaseTimer();
      await this.store.renewOwnerLease?.(OWNER_ID)?.catch?.(() => {});
      await this.store.createRun({
        runId,
        projectId,
        userId,
        mode: source === "suggest-fix" ? "manual" : normalizeMode(mode),
        metadata: source === "suggest-fix" ? { source } : {},
        ownerId: OWNER_ID,
      });
      const background = registry.followRun(
        this._runInBackground(args),
        () => this.stopLocalRun(runId),
      ).finally(() => this._background.delete(runId));
      this._background.set(runId, background);
    } finally {
      this._pendingStarts--;
    }
  }

  /** The run loop, detached from the request that started it. Never rejects. */
  async _runInBackground(args) {
    try {
      await this._startRun(args);
    } catch (err) {
      logger.error({ err, runId: args.runId }, "[AiAssist] Run background failed");
      this.activeRuns.delete(args.runId);
      await bestEffort(() =>
        this.store.appendEvent(args.runId, {
          type: "error",
          code: err.code || "providerError",
          message: redactSystemDetail(err.message),
          ...(args.modelRole ? { modelRole: args.modelRole } : {}),
          ...(args.fallbackFrom ? { fallbackFrom: args.fallbackFrom } : {}),
        }),
      );
      await bestEffort(() =>
        this.store.updateStatus(args.runId, "error", {
          message: redactSystemDetail(err.message),
        }),
      );
      // The loop releases it itself, unless it failed before it began
      await this.store
        .releaseChatRunLock?.(args.projectId, args.userId, args.chatId, args.runId)
        ?.catch?.(() => {});
    }
  }

  /** True while a run of this process is going for the chat. */
  hasActiveRunForChat(projectId, userId, chatId) {
    for (const run of this.activeRuns.values()) {
      if (
        run.chatId === chatId &&
        run.projectId === projectId &&
        run.userId === userId
      ) {
        return true;
      }
    }
    return false;
  }

  /** Count of active runs for a given user across all chats in this process. */
  countActiveRunsForUser(userId) {
    if (!userId) return 0;
    let count = 0;
    for (const run of this.activeRuns.values()) {
      if (run.userId === userId) {
        count++;
      }
    }
    return count;
  }

  async _startRun({
    requestSignal,
    runId,
    projectId,
    userId,
    transcript,
    providerSettings,
    fallbackUpstreamProvider = null,
    modelRole = null,
    fallbackFrom = null,
    fastAvailable = false,
    fastSupportsImages = false,
    fastContextWindow = undefined,
    mode = "manual",
    chatId = null,
    webSearchSettings = null,
    webSearchEnabled = true,
    connectorIds = null,
    kind = "chat",
    source = null,
    compaction = null,
    timeZone = null,
    reviewOnly = false,
    viewOnly = false,
  }) {
    const origin = source === "suggest-fix" ? "suggest-fix" : "chat";
    const controller = new AbortController();
    const approvalPromiseResolvers = { resolve: null };
    const compileResolvers = new Map();
    const initialMode = source === "suggest-fix" ? "manual" : normalizeMode(mode);
    // Messages the user sent while this run was already going. Drained at the
    // top of the loop, which is the only point at which the model is between
    // requests and a new user turn can be added without splitting a turn.
    const queuedMessages = [];

    let activeUserMessageId = findLatestUserMessageId(transcript);

    const activeRun = {
      controller,
      projectId,
      userId,
      chatId,
      activeUserMessageId,
      mode: initialMode,
      source,
      approvalResolver: approvalPromiseResolvers,
      compileResolvers,
      queuedMessages,
      acceptsMessages: true,
      // Set only while a reply is streaming: cuts it short for a queued
      // message the user wants answered now (see sendQueuedNow)
      interruptStep: null,
    };
    // Called, with no await before it, once the loop has looked at the queue
    // for the last time. A message arriving after that would never be read,
    // so it is refused instead and the panel starts a run of its own for it.
    // From then on the run is finishing: a late title is not sent (chatTitle).
    let runFinishing = false;
    const closeQueue = () => {
      activeRun.acceptsMessages = false;
      runFinishing = true;
    };

    // Telemetry: the phase the run is in, logged when it changes
    const phaseState = { name: null, since: Date.now(), step: 0 };
    const setPhase = (phase, attempt) => {
      registry.phase(phase, attempt);
      if (phaseState.name === phase) return;
      const now = Date.now();
      if (phaseState.name !== null) {
        logger.debug(
          {
            runId,
            step: phaseState.step,
            phase,
            prevPhase: phaseState.name,
            elapsedMs: now - phaseState.since,
          },
          "[AiAssist] run phase changed",
        );
      }
      phaseState.name = phase;
      phaseState.since = now;
      this.store.setPhase?.(runId, phase)?.catch?.(() => {});
    };

    let watchdog = null;
    let connectorSession = null;
    // Streamed text and thinking are buffered and written in batches: every
    // appendEvent is a Redis round trip, and the provider stream is not
    // read again until the write resolves. Only one kind is buffered at a
    // time, so a switch between thinking and text flushes first and order
    // is preserved.
    let pendingType = null;
    let pendingText = "";
    let flushTimer = null;
    let flushChain = Promise.resolve();
    const FLUSH_MS = 40;
    const FLUSH_CHARS = 256;

    // A failed append must not poison the chain: every later write would
    // then be skipped, the terminal ones included
    const write = (event) => {
      const next = flushChain
        .catch(() => {})
        .then(() => this.store.appendEvent(runId, event));
      flushChain = next.catch(() => {});
      return next;
    };

    const flushText = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!pendingText) return Promise.resolve();
      const chunk = pendingText;
      const type = pendingType;
      pendingText = "";
      pendingType = null;
      return write({ type, text: chunk });
    };

    const armTimer = () => {
      if (flushTimer) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushText().catch(() => {});
      }, FLUSH_MS);
      flushTimer.unref?.();
    };

    const emitChunk = async (type, text) => {
      if (!text) return;
      if (pendingType && pendingType !== type) {
        await flushText();
      }
      pendingType = type;
      pendingText += text;
      if (pendingText.length >= FLUSH_CHARS) {
        await flushText();
        return;
      }
      armTimer();
    };

    const emitEvent = async (event) => {
      // Before the event: a page following the run saves over this afterwards
      if (event.type === "error" && chatId && userId) {
        await this.chatHistoryStore
          ?.markChatFailed?.(projectId, userId, chatId, event)
          ?.catch?.((err) =>
            logger.warn({ err, projectId, chatId }, "[AiAssist] failure not saved"),
          );
      }
      await flushText();
      await write(event);
    };

    // Set once the loop is over: an exact count that lands later has no
    // breakdown left to correct. currentBreakdown is the last one emitted.
    let breakdownLive = true;
    let currentBreakdown = null;
    let lastInputTokens = null;
    let requestHasImages = hasImages(transcript);
    const fastIneligibleCodes = new Set([
      "aiCreditsExhausted",
      "runStepCeiling",
      "contextExhausted",
      "imageUnsupported",
      "compactFailed",
      "compactNothing",
      "aborted",
    ]);
    const fastSupportsRequest = (code) => {
      if (modelRole !== "advanced" || !fastAvailable) return false;
      if (fastIneligibleCodes.has(code) || (requestHasImages && !fastSupportsImages)) return false;
      if (
        fastContextWindow != null &&
        lastInputTokens != null &&
        lastInputTokens >= fastContextWindow
      ) {
        return false;
      }
      return true;
    };

    try {
      this.activeRuns.set(runId, activeRun);
      // A close broadcast may have arrived while the run record was created.
      if (requestSignal?.aborted) controller.abort();
      this._ensureLeaseTimer();
      watchdog = setInterval(() => {
        const elapsedMs = Date.now() - phaseState.since;
        if (phaseState.name && elapsedMs >= PHASE_WATCHDOG_MS) {
          logger.warn(
            { runId, step: phaseState.step, phase: phaseState.name, elapsedMs },
            `[AiAssist] still in ${phaseState.name}`,
          );
        }
      }, PHASE_WATCHDOG_MS);
      watchdog.unref?.();

      // A stop saved in Redis (by any instance) ends this run as a local stop does
      const honourDurableStop = async () => {
        if (controller.signal.aborted) return true;
        const requested = await Promise.resolve(
          this.store.isStopRequested?.(runId),
        ).catch(() => false);
        if (requested) controller.abort();
        return controller.signal.aborted;
      };

      await this._persistChat(projectId, userId, chatId, transcript, initialMode);

      const client = this.createRequestClient(providerSettings, userId, "chat", origin);
      // Snapshot the selected server-side slot once for the entire run, including
      // compactions, connector tools, retries, and all usage events.
      const resolvedLimits = resolveModelLimits(providerSettings);
      const modelScope = {
        provider: providerSettings.type,
        model: providerSettings.model,
        ...(modelRole ? { modelRole } : {}),
        ...(fallbackFrom ? { fallbackFrom } : {}),
        ...resolvedLimits,
      };
      // Only runs whose user configured web search get the web tools, and the
      // prompt section describing them. Fetched pages are cut to fit the model.
      // A live re-check happens only after a wait for approval (see
      // awaitUserApproval). The site admin's switches are also read before
      // every step, so a tool group turned off stops in a run already going.
      let switches;
      let capabilities;
      const setCapabilities = adminSwitches => {
        switches = adminSwitches;
        capabilities = resolveRunCapabilities({ source, reviewOnly, viewOnly, switches });
      };
      const refreshSwitches = async () => {
        try {
          setCapabilities(await this.loadAdminSwitches(userId));
        } catch (err) {
          logger.warn({ err, userId }, "[AiAssist] could not re-read the admin switches");
        }
      };
      setCapabilities(await this.loadAdminSwitches(userId));
      const webToolsAllowed = Boolean(webSearchSettings) && kind !== "compact"
        && capabilities.permitsTool("web_search");
      const maxUpstreams = [];
      if (webToolsAllowed) {
        const seenUpstreams = new Set();
        for (const candidate of [providerSettings, fallbackUpstreamProvider]) {
          if (!isUpstreamAiSearchSupported(candidate)) continue;
          const idKey = JSON.stringify(upstreamAiSearchCacheIdentity(candidate));
          if (seenUpstreams.has(idKey)) continue;
          seenUpstreams.add(idKey);
          maxUpstreams.push(candidate);
        }
      }
      const webTools = webToolsAllowed
        ? this.webToolsFactory(
            webSearchSettings,
            {
              userId,
              contextWindow: resolvedLimits.contextWindow,
              ...(maxUpstreams.length > 0 ? { upstreamProvider: maxUpstreams[0] } : {}),
              ...(maxUpstreams.length > 1 ? { upstreamProviders: maxUpstreams } : {}),
            },
          )
        : null;

      // Told to the model in the system prompt: a user who connected tools
      // should not get an answer that silently ignores them
      let connectorsFailed = false;
      if (Settings.aiAssist?.enabled && userId && kind !== "compact" && source !== "suggest-fix" && capabilities.permitsTool(CONNECTOR_SEARCH_TOOL)) {
        try {
          connectorSession = await this.connectorSessionFactory({
            userId,
            connectorIds,
            signal: controller.signal,
            contextWindow: resolvedLimits.contextWindow,
          });
        } catch (err) {
          connectorsFailed = true;
          logger.warn(
            { err, userId },
            "[AiAssist] connector session initialization failed",
          );
        }
      }
      transcript = await this._withStoredHistory(
        projectId,
        userId,
        chatId,
        transcript,
      );
      // Sources cited in earlier turns keep their numbers in this one
      webTools?.rememberSources?.(transcript);

      // The command the run starts under: the newest user turn's, or none. A
      // queued message later takes over (see the queue below).
      let activeEntry = findLatestUserEntry(transcript);
      let activeCommandId = activeCommandFrom(activeEntry);
      const permitsToolForTurn = (name) => capabilities.permitsTool(name);

      // Rebuilt byte for byte from the chat's history, cut where the last run
      // had cut it, so this run's first request reads the whole conversation
      // from the cache. From here on the run only appends to `messages`,
      // keeping every earlier request a prefix of the next.
      // Old user images go first: a long chat keeps its words, not every
      // picture it was ever shown
      const messagesOf = (entries) =>
        limitUserImages(
          toAgentMessages(entries, resolvedLimits.contextWindow),
          Settings.aiAssist?.maxHistoryImages ?? MAX_HISTORY_IMAGES,
        );
      const rebuilt = applyContextTrim(
        messagesOf(transcript),
        latestContextTrim(transcript),
      );
      let messages = rebuilt.messages;
      let contextTrim = rebuilt.trim;

    // Asynchronously auto-generate the chat title directly from the first prompt (like Claude AI).
    // The first prompt shows the full scheme of the chat; this reorganizes it into a concise title
    // and emits it immediately so the session name updates right away.
    if (kind !== "compact" && chatId && userId && projectId) {
      const firstUser = transcript.find(
        (e) =>
          e?.role === "user" && typeof e.text === "string" && e.text.trim(),
      );
      if (firstUser) {
        void (async () => {
          try {
            const existing = await this.chatHistoryStore.getChat(
              projectId,
              userId,
              chatId,
            );
            if (existing?.titleGenerated) return;

            const generatedTitle = generateChatTitle(firstUser.text);

            if (generatedTitle && !controller.signal.aborted) {
              const saved = await this.chatHistoryStore.saveChatTitle(
                projectId,
                userId,
                chatId,
                generatedTitle,
                true,
              );
              // A title that lands after the run's terminal event is saved
              // but not sent: the stream has already ended for the turn
              if (saved && !runFinishing) {
                await emitEvent({
                  type: "chatTitle",
                  chatId,
                  title: generatedTitle,
                });
              }
            }
          } catch (err) {
            logger.warn({ err, chatId }, "[AiAssist] Title generation error");
          }
        })();
      }
    }

    // Asks the editor watching this run to compile, through the same compiler
    // as its Recompile button, and waits for the outcome. Resolves null when no
    // editor is watching, so the tool can compile on the server instead.
    const compileInEditor = async ({ id, clean }) => {
      if (!this.store.getWatcherCount) return null;
      if ((await this.store.getWatcherCount(runId)) === 0) return null;
      const requestId =
        id || `compile_${Date.now()}_${Math.random().toString(36).slice(2)}`;

      setPhase("compileWait");
      let cancelWait;
      const outcomePromise = new Promise((resolve) => {
        let settled = false;
        let timer = null;
        let onAbort = null;
        let stopPoll = null;
        const settle = (value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (stopPoll) clearInterval(stopPoll);
          controller.signal.removeEventListener("abort", onAbort);
          compileResolvers.delete(requestId);
          resolve(value);
        };
        cancelWait = settle;
        compileResolvers.set(requestId, settle);
        stopPoll = setInterval(
          () => void honourDurableStop(),
          DURABLE_STOP_POLL_MS,
        );
        stopPoll.unref?.();
        timer = setTimeout(
          () => settle({ status: "still-building", errors: [], warnings: [] }),
          this.compileTimeoutMs,
        );
        timer.unref?.();
        onAbort = () =>
          settle({ status: "still-building", errors: [], warnings: [] });
        if (controller.signal.aborted) onAbort();
        else controller.signal.addEventListener("abort", onAbort);
      });
      try {
        await this.store.touchHeartbeat?.(runId, 0);
        await emitEvent({
          type: "awaitingCompile",
          id: requestId,
          clean: Boolean(clean),
        });
        const outcome = await outcomePromise;
        await this.store.touchHeartbeat?.(runId, 0);
        return outcome;
      } finally {
        cancelWait({ status: "still-building", errors: [], warnings: [] });
      }
    };
    // Set when the provider refused an image: the run carries on text-only,
    // and view_compiled_pdf_page stops rendering pages nobody can see.
    let imagesUnsupported = false;
    // The provider and model the run talks to: image size and detail follow
    // from them (AiAssistImagePolicy).
    const imageProvider = {
      provider: providerSettings?.type,
      model: providerSettings?.model,
    };
    // The signal lets a tool stop its own work (the compile deadline, reads)
    const toolContext = (call, extra = {}) => ({
      projectId,
      userId,
      chatId,
      activeUserMessageId,
      callId: call.id,
      compileInEditor,
      images: !imagesUnsupported,
      imageProvider,
      timeZone,
      signal: controller.signal,
      ...extra,
    });
    // Every tool call is raced against the run's signal, so Stop takes effect
    // at once. A timeout (read batch) gives an error for that call only.
    // A tool that writes calls gate.onCommit() right before its write starts
    const newGate = () => {
      const gate = { committed: false };
      gate.onCommit = () => {
        gate.committed = true;
      };
      return gate;
    };
    const runTool = (call, timeoutMs = 0) => {
      setPhase(`tool:${call.name}`);
      const gate = newGate();
      return raceAbort(dispatchTool(call, gate), controller.signal, timeoutMs, gate);
    };
    // What was saved for the write that runs now. The files that it did not
    // change are taken out again, or a rewind would undo what the user typed.
    let savedCheckpoint = null;
    const dropUnchanged = async (isChanged, skipped = []) => {
      const { chatId: savedChatId, userMessageId, added = [] } = savedCheckpoint ?? {};
      savedCheckpoint = null;
      const dropped = isChanged
        ? added.filter(({ path }) => skipped.some((file) => file.path === path))
        : added;
      if (dropped.length === 0) return;
      await this.checkpointStore
        .dropEntries(projectId, userId, savedChatId, userMessageId, dropped)
        .catch((err) => logger.warn({ err, projectId, chatId, dropped }, "[AiAssist] unchanged files stay in the checkpoint"));
    };
    // The documents' live text and version; one that cannot be read is left out
    const readDocs = async (docs = []) => {
      const read = new Map();
      if (!this.tools?.docUpdater?.getDocument) return read;
      for (const { docId } of docs) {
        try {
          const doc = await runInProjectScope({ projectId, userId }, () =>
            this.tools.docUpdater.getDocument(projectId, docId, -1),
          );
          if (Array.isArray(doc?.lines)) read.set(docId, { text: doc.lines.join("\n"), version: doc.version });
        } catch (err) {
          logger.debug({ err, projectId, docId }, "[AiAssist] document not read for the checkpoint");
        }
      }
      return read;
    };
    // What the write left behind, so that a rewind can tell the user's later
    // text from the agent's. Without a record it leaves the file alone.
    const recordWrite = async (saved, name, args, result) => {
      if (!saved || !this.checkpointStore.recordWrites) return;
      try {
        const writes = [];
        if (name === "create_file") {
          if (result?.status === "applied" && result.docId) {
            writes.push({ docId: String(result.docId), before: null, after: args.content || "" });
          }
        } else {
          const skipped = new Set((result?.skipped ?? []).map((file) => file.path));
          const docs = (saved.docs ?? []).filter((doc) => !skipped.has(doc.path));
          // A deletion writes no text: what was deleted is what is recorded
          const after = name === "delete_file" ? saved.before : await readDocs(docs);
          for (const { docId } of docs) {
            const was = saved.before?.get(docId);
            const now = after?.get(docId);
            // One write moves the version by one: more means someone typed too
            if (was && now) {
              writes.push({
                docId,
                before: was.text,
                after: now.text,
                concurrent: now.version > was.version + 1,
                isTracked: Boolean(result?.isTracked || result?.status === "suggested"),
              });
            }
          }
        }
        let folders = [];
        if (saved.folders?.length && this.tools?.entityHandler?.getAllEntities) {
          const entities = await runInProjectScope({ projectId, userId }, () =>
            this.tools.entityHandler.getAllEntities(projectId),
          );
          folders = listEntities(entities)
            .filter(({ kind, path }) => kind === "folder" && saved.folders.includes(path))
            .map(({ id }) => id);
        }
        if (writes.length === 0 && folders.length === 0) return;
        await this.checkpointStore.recordWrites(
          projectId,
          userId,
          saved.chatId ?? chatId,
          saved.userMessageId ?? activeUserMessageId,
          { writes, folders },
        );
      } catch (err) {
        logger.warn({ err, projectId, chatId }, "[AiAssist] write not recorded in the checkpoint");
      }
    };
    // A write that is not run through runTool (the approved edit and settings
    // paths) is raced the same way, with its own gate
    const runWrite = async (name, args, call, extra = {}) => {
      const gate = newGate();
      let result;
      if (savedCheckpoint) savedCheckpoint.before = await readDocs(savedCheckpoint.docs);
      try {
        result = await raceAbort(
          this.tools.execute(name, args, toolContext(call, { ...extra, onCommit: gate.onCommit })),
          controller.signal,
          0,
          gate,
        );
      } finally {
        const saved = savedCheckpoint;
        const isChanged = gate.committed && !["drifted", "error"].includes(result?.status);
        await dropUnchanged(isChanged, result?.skipped);
        if (isChanged) await recordWrite(saved, name, args, result);
      }
      if (name === "create_file" && result?.status === "applied" && result.docId && chatId && activeUserMessageId) {
        // Until its id is saved, rewind does not take the file for one that
        // the agent made, and leaves it when this fails.
        await this._saveFileChangeCheckpoint({
          projectId, userId, chatId, activeUserMessageId,
          files: { [result.path]: { docId: result.docId, isNew: true } },
        }).catch(() => {});
      }
      return result;
    };
    // The plan is made again when the call runs: the tool refuses when it is not
    // the one that was reviewed, and saves the checkpoint only when it is
    const runFileChange = (call, plan) =>
      runWrite(call.name, call.args, call, {
        reviewAnchor: plan.reviewAnchor,
        beforeChange: async (files, folders) => {
          const saved = await this._saveFileChangeCheckpoint({
            projectId, userId, chatId, activeUserMessageId, files,
          });
          const docs = Object.entries(files)
            .filter(([, info]) => info.docId && info.kind !== "file")
            .map(([path, info]) => ({ docId: info.docId, path }));
          savedCheckpoint = { ...saved, docs, folders };
          await labelBeforeFileChange();
          savedCheckpoint.before = await readDocs(docs);
        },
      });
    // One history label per user message, on the version before its first file
    // change. Marked as tried first, so a failed label is not tried again.
    let labelTriedFor = null;
    const labelBeforeFileChange = async () => {
      const messageId = source === "suggest-fix" ? runId : activeUserMessageId;
      if (labelTriedFor === messageId) return;
      labelTriedFor = messageId;
      await raceAbort(
        this.labelBeforeChange({
          projectId,
          userId,
          kind: "ai-edit",
          signal: controller.signal,
        }),
        controller.signal,
      );
    };
    // The tool list is fixed for the run, so a search the message does not
    // allow is refused here with a plain result. It
    // is not an error, so it does not count toward the failing-call guards.
    const searchRefusal = (reason) =>
      `Web search is not available for this message: ${reason}. Continue with the sources already read.`;
    const dispatchTool = async (call, gate) => {
      if (call.name === "web_search" && !webSearchEnabled) {
        return { status: "denied", message: searchRefusal("web search is turned off for it") };
      }
      if (!permitsToolForTurn(call.name)) {
        return capabilities.toolRefusal(call.name);
      }
      if (!webTools && WEB_TOOL_NAMES.has(call.name)) {
        return { status: "denied", error: "Web tools are not available for this run." };
      }
      if (webTools && WEB_TOOL_NAMES.has(call.name)) {
        return webTools.execute(call.name, call.args, {
          source: origin,
          signal: controller.signal,
        });
      }
      if (connectorSession && isConnectorCallName(call.name)) {
        return Promise.resolve(
          connectorSession.execute(call.name, call.args, {
            signal: controller.signal,
          }),
        ).then(connectorOutcome);
      }
      const result = await this.tools.execute(call.name, call.args, toolContext(call, { onCommit: gate.onCommit }));
      // A clean compile's hint names the PDF tools; drop it where they are refused
      if (result?.visualCheck && !permitsToolForTurn("view_compiled_pdf_page")) {
        const { visualCheck: _hint, ...rest } = result;
        return rest;
      }
      return result;
    };

    const awaitUserApproval = async (approvalData) => {
      // Install the local resolver before publishing the pending approval to
      // Redis: another instance can observe and answer it before the write's
      // response reaches this process.
      const pendingWrite = Promise.resolve().then(() =>
        this.store.setPendingApproval(runId, approvalData),
      );
      setPhase("approval");

      let timer = null;
      let onAbort = null;
      let stopPoll = null;
      let settled = false;
      let cleanupPromise;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (stopPoll) {
          clearInterval(stopPoll);
          stopPoll = null;
        }
        if (onAbort) {
          controller.signal.removeEventListener("abort", onAbort);
          onAbort = null;
        }
        approvalPromiseResolvers.resolve = null;
        approvalPromiseResolvers.pendingId = null;
        approvalPromiseResolvers.pendingKind = null;
        // However the wait ended (decision, timeout, stop), the approval is
        // no longer pending in Redis
        cleanupPromise ||= pendingWrite.catch(() => {}).then(() =>
          this.store.clearPendingApproval(runId, "running"),
        ).catch(() => {});
      };

      approvalPromiseResolvers.pendingId = approvalData.id;
      approvalPromiseResolvers.pendingKind = approvalData.kind;
      const decisionPromise = new Promise((resolve) => {
        const settle = (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        };
        approvalPromiseResolvers.resolve = settle;
        timer = setTimeout(
          () => settle({ accepted: false, note: "Approval timed out" }),
          this.approvalTimeoutMs,
        );
        timer.unref?.();
        stopPoll = setInterval(
          () => void honourDurableStop(),
          DURABLE_STOP_POLL_MS,
        );
        stopPoll.unref?.();
        onAbort = () => settle({ accepted: false, note: "Run stopped" });
        if (controller.signal.aborted) onAbort();
        else controller.signal.addEventListener("abort", onAbort);
      });
      try {
        await pendingWrite;
        await this.store.touchHeartbeat?.(runId, 0);
        await emitEvent({ type: "awaitingApproval", ...approvalData });
        const decision = await decisionPromise;
        await cleanupPromise;
        if (controller.signal.aborted) throw abortedError();
        setCapabilities(await this.loadAdminSwitches(userId));
        await this.store.touchHeartbeat?.(runId, 0);
        return decision;
      } catch (err) {
        cleanup();
        await cleanupPromise;
        throw err;
      }
    };

    // Run loop begins inside the try block already opened above.
      if (kind === "compact") {
        // A compaction reads the chat and writes one entry: no tools, no
        // checkpoints, no title. Its own terminal events (see _runCompaction).
        await this._runCompaction({
          runId,
          projectId,
          userId,
          chatId,
          mode: initialMode,
          transcript,
          providerSettings,
          modelRole,
          limits: resolvedLimits,
          controller,
          closeQueue,
          emitEvent,
          instructions: compaction?.instructions || "",
          trigger: compaction?.trigger === "auto" ? "auto" : "manual",
        });
        return;
      }
      let steps = 0;
      let failedTurns = 0;
      const failedCallSignatures = new Map();
      const usedCallIds = new Set();
      const recentCallSignatures = [];
      let webCalls = 0;
      // Documents web_fetch has read this run: more pages or a find of one
      // come from the cache, so they do not count towards WEB_CALL_NUDGE
      const fetchedPages = new Set();
      let shouldStop = false;
      let userDeclinedEdit = false;
      let revisionRequiresApproval = false;
      // The user reads the reply, not the tool cards. A model that spends the
      // turn on tools and then returns an empty final turn has told them
      // nothing, so ask once for the reply before ending the run.
      let toolsRanThisRun = false;
      let fixProposed = false;
      let fixNudged = false;
      let finalReplyNudged = false;
      // Identical name and arguments, counted whatever the result (see DOOM_*),
      // since the last applied edit and within one user turn
      const doomCalls = new Map();
      // Per call: the result it gave last and the steps in a row that gave it
      const sameResults = new Map();
      let replyOnly = false;
      // Addresses web_fetch may use without asking, saved per user next to the
      // web cache: see rememberUrl. A run without web tools has none.
      const knownUrls = webTools ? ownerLinks(userId) : new Set();
      for (const entry of transcript) {
        if (entry?.role === "user") rememberTypedUrls(knownUrls, entry.text);
      }
      // The tools and the system prompt start every request, ahead of the
      // conversation, so they are settled once for the run and sent the same
      // way at every step: the same in every mode (see toolSpecsFor), and
      // AGENTS.md read once, as Claude Code reads CLAUDE.md once a session.
      // An edit to it, or a search backend dropping out, applies from the
      // next run instead of throwing away the cached conversation mid-run.
      // Web search is offered whenever the run has it. A message that turns it
      // off, or has used its searches, is refused at dispatch (see searchRefusal).
      const builtInToolSpecs = [
        ...(this.tools?.getToolSpecs ? this.tools.getToolSpecs() : []),
        ...(webTools ? webTools.getToolSpecs() : []),
      ];
      // Connector specs change within a run: a deferred tool the model loads
      // with search_connector_tools is offered from the next step on. The
      // built-in tools stay first, the connector tools follow as the session
      // lists them, and the mode policy is applied to the whole list.
      // The plan tool is left out of a run that could not carry a plan out.
      const currentToolSpecs = () => {
        const specs = [
          ...builtInToolSpecs,
          ...connectorToolSpecs(connectorSession),
        ].filter(spec => permitsToolForTurn(spec.name));
        return capabilities.canCarryOutPlan ? toolSpecsFor(initialMode, specs) : specs;
      };
      let modeToolSpecs = currentToolSpecs();
      // Named once: the web tools do not change within a run
      const webToolNames = (webTools ? webTools.getToolSpecs() : []).map(
        (spec) => spec.name,
      );
      // Never advertise a disabled tool: the prompt names only what is offered
      const systemBlocks = systemBlocksFor(initialMode, {
        suggestFix: source === "suggest-fix",
        limits: capabilities.promptLimits,
        // Named in the prompt only when the tool is actually offered
        pdfTools: modeToolSpecs.some(
          (spec) => spec.name === "view_compiled_pdf_page",
        ),
        pdfHighlight: modeToolSpecs.some(
          (spec) => spec.name === "highlight_in_pdf",
        ),
        reviewing: modeToolSpecs.some((spec) => REVIEWING_TOOLS.has(spec.name)),
        history: modeToolSpecs.some((spec) => HISTORY_TOOLS.has(spec.name)),
        webTools: source === "suggest-fix" ? modeToolSpecs.some(spec => spec.name === "web_fetch" || spec.name === "web_search") : Boolean(webTools),
        webSearch: source === "suggest-fix" ? modeToolSpecs.some(spec => spec.name === "web_search") : webTools?.canSearch
          ? webTools.canSearch()
          : Boolean(webTools),
        connectors: connectorSession ? connectorSession.connectors : null,
        connectorState: {
          deferred: connectorSession?.deferred === true,
          // Mentioned in the prompt only when the session actually offers it
          searchTool: Boolean(
            connectorSession?.has?.(CONNECTOR_SEARCH_TOOL),
          ),
          unavailable: connectorSession?.unavailable || [],
          failed: connectorsFailed,
        },
        projectInstructions: await this._projectInstructions(projectId, userId),
        // Settled once a run, like the rest: a change of compiler applies next run
        typst: await this.tools?.isTypstProject?.(projectId, userId),
      });
      const baseSystemPrompt = joinSystemBlocks(systemBlocks);

      // Which provider request a tool call came from, so the stored
      // transcript can be split back into the messages sent (modelSteps)
      const initialModelStep = maxStepInTranscript(transcript);
      let modelStep = initialModelStep;
      // The run's stored-shape transcript (see recordRunStep): what an automatic
      // compaction summarizes, and what the messages are rebuilt from after one
      let runEntries = [...transcript];
      // The usage the last response reported, and where its messages end (see anchoredRequestCount)
      let anchor = null;
      // With nothing reported to go on (the run's first step, or after a
      // compaction or a trim), the provider counts the whole request and its
      // count becomes the anchor. Where it has no count API (Ollama) or the
      // count fails, the local count stands (see countRequestTokens).
      // The messages as they are sent: with the access note, which is not stored
      const messagesToSend = () =>
        source === "suggest-fix"
          ? messages
          : withAccessNote(messages, capabilities.promptLimits);
      const anchorFromProviderCount = async (system, tools) => {
        if (anchor) return;
        const tokens = await countRequestTokens(client, {
          type: providerSettings?.type,
          system,
          messages: messagesToSend(),
          tools,
          signal: controller.signal,
        });
        if (tokens !== null && !anchor) anchor = { tokens, index: messages.length };
      };
      // turns: mid-run compactions this user turn (at most MID_RUN_COMPACTS_PER_TURN)
      const autoCompaction = {
        lastStep: null,
        failures: 0,
        disabled: false,
        turns: 0,
      };
      // The provider's own counts of the fixed parts, where its count API
      // answers. They arrive in the background: when they land, the breakdown
      // of the request they were asked for is emitted again with them.
      const exactCounter = createExactCounter({
        client,
        type: providerSettings?.type,
        onReady: (counts, key) => {
          const current = currentBreakdown;
          if (!breakdownLive || current?.key !== key) return;
          void emitEvent({
            type: "contextBreakdown",
            breakdown: contextBreakdownWith(current.input, counts),
            step: current.step,
          }).catch(() => {});
        },
        onError: (err) =>
          logger.debug({ err }, "[AiAssist] exact token count unavailable"),
      });

      const finishWithError = async (code, message, details = {}) => {
        closeQueue();
        await bestEffort(() =>
          emitEvent({
            type: "error",
            code,
            message,
            ...(modelRole ? { modelRole } : {}),
            ...(fallbackFrom ? { fallbackFrom } : {}),
            ...(modelRole === "advanced"
              ? { fastSupportsRequest: fastSupportsRequest(code) }
              : {}),
            ...details,
          }),
        );
        await bestEffort(() => emitEvent({ type: "turnFinished", reason: "stop" }));
        await bestEffort(() => this.store.updateStatus(runId, "done"));
        shouldStop = true;
      };

      while (true) {
        if (controller.signal.aborted || shouldStop) break;
        // A stop saved by any instance, and access revoked since the last step
        if (await honourDurableStop()) break;
        await this.assertProjectAccess(projectId, userId, "read");

        // A run that keeps calling tools successfully has no other end: a
        // prompt that loops the model would spend tokens until someone stops it
        if (modelStep - initialModelStep >= MAX_MODEL_STEPS) {
          await finishWithError(
            "runStepCeiling",
            `This run stopped after ${MAX_MODEL_STEPS} model requests. Send a message to carry on from here.`,
            { limit: MAX_MODEL_STEPS },
          );
          break;
        }

        await refreshSwitches();

        // Anything the user typed while the model was busy goes in here, before
        // the next request is built. A new instruction also resets the run's
        // guard rails: the decline block, the repeat-failure counters and the
        // reply nudge were all reasoning about the previous instruction.
        if (queuedMessages.length > 0) {
          await flushText().catch(() => {});
          const injected = queuedMessages.splice(0, queuedMessages.length);
          for (const queued of injected) {
            // Appended after the tool results, never inserted earlier: the
            // prefix the provider cached is untouched.
            rememberTypedUrls(knownUrls, queued.text);
            const msg = { role: "user", content: queued.content };
            if (Array.isArray(queued.images) && queued.images.length > 0) {
              msg.images = queued.images;
            }
            messages.push(msg);
            runEntries.push(queuedEntry(queued));
            activeUserMessageId = queued.id;
            activeRun.activeUserMessageId = queued.id;
            // The scope of the turn that is now being answered
            activeEntry = queued;
            webSearchEnabled = queued.webSearchEnabled ?? true;
            activeCommandId = activeCommandFrom(queued);
            // Everything a tab needs to store the turn byte for byte, even
            // one that never saw it sent
            await emitEvent({
              type: "userMessage",
              id: queued.id,
              text: queued.text,
              ...(typeof queued.webSearchEnabled === "boolean" ? { webSearchEnabled: queued.webSearchEnabled } : {}),
              ...(queued.contextText
                ? { contextText: queued.contextText }
                : {}),
              ...(queued.commandText
                ? {
                    commandText: queued.commandText,
                    command: queued.command,
                  }
                : {}),
              ...(Array.isArray(queued.images) && queued.images.length > 0
                ? { images: queued.images }
                : {}),
            });
          }
          if (shouldStop) break;
          userDeclinedEdit = false;
          revisionRequiresApproval = false;
          finalReplyNudged = false;
          failedTurns = 0;
          failedCallSignatures.clear();
          doomCalls.clear();
          sameResults.clear();
          replyOnly = false;
          // The next turn gets its own budget of mid-run compactions
          autoCompaction.turns = 0;
          recentCallSignatures.length = 0;
          webCalls = 0;
        }

        const calls = [];
        let text = "";
        let truncated = false;
        // The provider's reasoning state for this request (Anthropic thinking
        // blocks). Kept in memory for this run only, so the tool round trip
        // can send it back; it is not stored with the chat.
        let providerState = null;
        // The provider's usage for this request, and each call's result by call
        let stepUsage = null;
        const stepResults = new Map();

        // The tools offered this step: connector tools loaded since the last
        // step are callable now
        // No call may be made in this step: only the reply is left
        const noCalls = replyOnly;
        // The same tools on every step, so the cached prefix holds. A step for
        // the reply only forbids calls instead (toolChoice below).
        modeToolSpecs = currentToolSpecs();
        const currentSystemPrompt = baseSystemPrompt;

        // Automatic compaction: once the anchored count reaches autoCompactAt,
        // the chat is compacted and the run goes on with the compacted
        // messages (see _compactMidRun). It runs before the budget, so the
        // budget trims only what the compaction did not remove.
        const compactAt = contextThresholds(resolvedLimits).autoCompactAt;
        await anchorFromProviderCount(currentSystemPrompt, modeToolSpecs);
        const countedBefore = anchoredRequestCount({
          system: currentSystemPrompt,
          tools: modeToolSpecs,
          messages: messagesToSend(),
          provider: providerSettings?.type,
          model: providerSettings?.model,
          anchor,
        });
        const attemptStep = modelStep + 1;
        if (
          countedBefore.tokens >= compactAt &&
          autoCompactionAllowed(autoCompaction, attemptStep) &&
          autoCompaction.turns < MID_RUN_COMPACTS_PER_TURN
        ) {
          autoCompaction.lastStep = attemptStep;
          autoCompaction.turns += 1;
          setPhase("compaction");
          const sizeBefore = estimateRequestTokens({
            system: currentSystemPrompt,
            tools: modeToolSpecs,
            messages,
            provider: providerSettings?.type,
            model: providerSettings?.model,
          });
          try {
            runEntries = await this._compactMidRun({
              origin,
              runId,
              projectId,
              userId,
              chatId,
              mode: initialMode,
              transcript: runEntries,
              providerSettings,
              modelRole,
              limits: resolvedLimits,
              controller,
              emitEvent,
              fits: (entries) =>
                estimateRequestTokens({
                  system: currentSystemPrompt,
                  tools: modeToolSpecs,
                  messages: messagesOf(entries),
                  provider: providerSettings?.type,
                  model: providerSettings?.model,
                }) <= sizeBefore * (1 - MID_RUN_MIN_REDUCTION),
            });
            messages = keepProviderState(messagesOf(runEntries), messages);
            contextTrim = null;
            anchor = null;
            autoCompaction.failures = 0;
          } catch (err) {
            // Only the run's own stop ends the run; a deadline or a summary
            // that did not shrink the context is a failure like any other
            if (controller.signal.aborted) throw err;
            autoCompaction.failures += 1;
            if (autoCompaction.failures >= AUTO_COMPACT_FAILURE_LIMIT) {
              autoCompaction.disabled = true;
            }
            logger.warn(
              { err, runId, projectId, chatId },
              "[AiAssist] automatic compaction failed; the run continues",
            );
            await emitEvent({
              type: "compactFailed",
              trigger: "auto",
              code: err.code || "compactFailed",
              message:
                err.code === "compactNothing"
                  ? "Nothing to compact yet, so the run continues with the full conversation."
                  : "The conversation could not be compacted, so the run continues with the full conversation.",
            });
          }
        }

        // Before the budget, so a dropped image never reads as an elided
        // message in the recorded trim
        messages = limitContextImages(messages);
        const budgeted = applyContextBudget({
          system: currentSystemPrompt,
          messages,
          limits: resolvedLimits,
          tools: modeToolSpecs,
          provider: providerSettings?.type,
          model: providerSettings?.model,
        });

        if (budgeted.exhausted) {
          await finishWithError(
            "contextExhausted",
            "This conversation no longer fits in the model context window. Start a new chat to continue.",
          );
          break;
        }

        // Recorded with the transcript, so the next run cuts the rebuilt
        // conversation the same way instead of trimming it afresh
        const trimmed = recordContextTrim(
          contextTrim,
          messages,
          budgeted.messages,
        );
        if (trimmed !== contextTrim) {
          contextTrim = trimmed;
          // The trim moved positions, so the anchor's index no longer holds
          anchor = null;
          await emitEvent({ type: "contextTrimmed", trim: contextTrim });
        }
        messages = budgeted.messages;

        // What this request holds, for the context meter. The request's step
        // is counted up here, and the usage the provider reports for it
        // carries the same number.
        const requestStep = ++modelStep;
        phaseState.step = requestStep;
        const catalog = connectorCatalogOf(connectorSession);
        const breakdownInput = {
          system: systemBlocks,
          messages,
          tools: modeToolSpecs,
          webToolNames,
          connectorToolNames: catalog.map((row) => row.name),
          helperToolNames: CONNECTOR_HELPER_TOOLS,
          connectorCatalog: catalog,
          autoCompactEnabled: !autoCompaction.disabled,
          trim: contextTrim,
          limits: resolvedLimits,
          model: modelScope.model,
          provider: modelScope.provider,
          modelRole,
          step: requestStep,
        };
        const exact =
          exactCounter?.lookup({
            system: currentSystemPrompt,
            tools: modeToolSpecs,
          }) ?? null;
        currentBreakdown = {
          input: breakdownInput,
          key: exact?.key ?? null,
          step: requestStep,
        };
        const breakdown = contextBreakdownWith(breakdownInput, exact?.counts);
        await emitEvent({
          type: "contextBreakdown",
          breakdown,
          step: requestStep,
        });

        // The context meter's count for this request, before it is sent
        await anchorFromProviderCount(currentSystemPrompt, modeToolSpecs);
        const counted = anchoredRequestCount({
          system: currentSystemPrompt,
          tools: modeToolSpecs,
          messages: messagesToSend(),
          provider: providerSettings?.type,
          model: providerSettings?.model,
          anchor,
        });
        const thresholds = contextThresholds(resolvedLimits);
        // The capped reserve used for compaction thresholds isn't necessarily the
        // output limit. A 128k model with 64k output cannot accept 100k+64k.
        // Include actual fixed counts when cached, plus all messages/tool framing;
        // unlike the previous step's anchor, the breakdown includes newly loaded tools.
        const inputTokens = Math.max(counted.tokens, breakdownInputTokens(breakdown));
        lastInputTokens = inputTokens;
        requestHasImages = hasImages(messages);
        const maxTokens = Math.min(resolvedLimits.maxOutputTokens,
          resolvedLimits.contextWindow - inputTokens - (thresholds.effective - thresholds.blockAt));
        const state = maxTokens < 1 ? "blocked" : contextState(counted.tokens, thresholds);
        await emitEvent({
          type: "contextUsage",
          step: requestStep,
          tokens: counted.tokens,
          anchoredTokens: counted.anchoredTokens,
          estimatedTokens: counted.estimatedTokens,
          exact: counted.exact,
          ...modelScope,
          thresholds,
          state,
        });
        if (state === "blocked") {
          await finishWithError(
            "contextExhausted",
            "This conversation no longer fits in the model context window. Start a new chat to continue.",
          );
          break;
        }

        const cacheHints = {
          cacheSystem: true,
          cacheTools: true,
          // Everything but the last message was sent in an earlier request, so it is
          // exactly the prefix worth caching. Same reasoning as build-request.ts.
          lastStableMessage: messages.length >= 2 ? messages.length - 2 : null,
          cacheKey: String(projectId),
          // The shared block, cached on its own where the provider allows it
          systemPrefix: systemBlocks.shared,
        };

        // Interactive: the user is watching the run, so a transient failure is
        // retried with a visible countdown (see AiAssistRetry.mjs)
        const retryPolicy = resolveRetryPolicy("interactive");
        let streamSucceeded = false;
        let streamAttempts = 0;
        // The most any failed attempt of this step had streamed
        let cutText = "";

        // "Send now" on a queued message ends this request where it is, not
        // the run: the request has a signal of its own, aborted with the run's
        let interrupted = false;
        const stepController = new AbortController();
        const abortStep = () => stepController.abort();
        controller.signal.addEventListener("abort", abortStep, { once: true });
        activeRun.interruptStep = () => {
          if (queuedMessages.length === 0) return;
          interrupted = true;
          stepController.abort();
        };

        while (!streamSucceeded) {
          if (controller.signal.aborted || shouldStop || interrupted) break;
          streamAttempts++;
          text = "";
          calls.length = 0;
          providerState = null;
          stepUsage = null;
          truncated = false;

          setPhase("provider", streamAttempts);
          const streamStarted = Date.now();
          let firstChunkMs = null;
          try {
            for await (const chunk of client.streamChat({
              system: currentSystemPrompt,
              messages: messagesToSend(),
              maxTokens,
              contextWindow: resolvedLimits.contextWindow,
              tools: modeToolSpecs,
              // Reply-only step: the tools are still sent, but no call may be made
              toolChoice: noCalls ? "none" : undefined,
              cacheHints,
              signal: stepController.signal,
            })) {
              if (controller.signal.aborted || interrupted) break;
              if (firstChunkMs === null) firstChunkMs = Date.now() - streamStarted;
              if (chunk.type === "thinking") {
                await emitChunk("thinking", chunk.text);
              } else if (chunk.type === "text") {
                text += chunk.text;
                if (source !== "suggest-fix" || fixProposed) await emitChunk("text", chunk.text);
              } else if (chunk.type === "tool_call") {
                calls.push(chunk);
              } else if (chunk.type === "providerState") {
                providerState = {
                  provider: chunk.provider,
                  ...(chunk.provider === "openai"
                    ? { openAiReasoning: chunk.openAiReasoning }
                    : { anthropicThinking: chunk.anthropicThinking }),
                };
              } else if (chunk.type === "usage") {
                stepUsage = chunk.usage;
                await emitEvent({
                  type: "usage",
                  usage: { ...chunk.usage, ...modelScope, step: requestStep },
                  step: requestStep,
                });
              } else if (
                chunk.type === "stop" &&
                chunk.reason === "max_tokens"
              ) {
                truncated = true;
              }
            }
            streamSucceeded = true;
            logger.debug(
              {
                runId,
                step: requestStep,
                firstChunkMs,
                streamMs: Date.now() - streamStarted,
              },
              "[AiAssist] provider stream finished",
            );
          } catch (err) {
            let streamErr = err;
            if (interrupted && !controller.signal.aborted) break;
            // A text-only model refusing a page image is not a failed run:
            // send the step again without images, and render no more of them.
            // It does not use up a retry.
            if (
              !controller.signal.aborted &&
              !imagesUnsupported &&
              isImageRejection(streamErr) &&
              hasImages(messages)
            ) {
              logger.info(
                { runId, status: streamErr.status },
                "[AiAssist] Provider refused tool images; continuing without them",
              );
              imagesUnsupported = true;
              messages = stripToolImages(messages);
              anchor = null;
              if (text) {
                await emitEvent({ type: "stepText", text: "" }).catch(() => {});
              }
              streamAttempts--;
              continue;
            }
            if (
              controller.signal.aborted ||
              streamErr.code === "aborted" ||
              streamErr.name === "AbortError"
            ) {
              throw streamErr;
            }

            // The connection dropped mid-reply: the answer was cut off, which is
            // not the same as a provider that could not be reached
            if (
              text &&
              streamErr.status == null &&
              streamErr.code !== "providerStalled" &&
              classifyRetry(streamErr).retryable
            ) {
              streamErr = new ProviderError(
                "The connection to the provider closed before the reply was finished",
                { code: "providerStream" },
              );
            }
            if (text.length > cutText.length) cutText = text;

            // Retries so far: the attempts made before this one
            const plan = planRetry(streamErr, {
              attempt: streamAttempts - 1,
              policy: retryPolicy,
            });
            if (!plan.retry) {
              // The run ends here: leave the user the longest part of the reply
              if (
                cutText.length > text.length &&
                (source !== "suggest-fix" || fixProposed)
              ) {
                await emitEvent({ type: "stepText", text: cutText }).catch(() => {});
              }
              throw plan.error;
            }

            logger.warn(
              {
                runId,
                attempt: plan.attempt,
                status: streamErr.status,
                message: streamErr.message,
              },
              "[AiAssist] Transient error from provider during tool run, auto-retrying",
            );
            // The retry streams the reply afresh; what the failed attempt
            // streamed is dropped from the panel too, so its stored text is
            // the text this run sends
            if (text) {
              await emitEvent({ type: "stepText", text: "" }).catch(() => {});
            }
            await emitEvent(retryingEvent(plan, retryPolicy));
            setPhase(`retry:${plan.attempt}`);
            await abortableSleep(plan.retryInMs, stepController.signal).catch(
              () => {},
            );
          }
        }

        activeRun.interruptStep = null;
        controller.signal.removeEventListener("abort", abortStep);

        if (controller.signal.aborted) break;

        // Cut short for a message the user wants answered now: what the reply
        // said so far stays, as Claude Code keeps it, and the calls it was
        // still writing are dropped unrun. The top of the loop then reads the
        // message in, straight after it.
        if (interrupted) {
          await flushText().catch(() => {});
          if (text) {
            messages.push({ role: "assistant", content: text });
            anchor = anchorAt(stepUsage, messages.length);
            recordRunStep(runEntries, { runId, step: requestStep, text });
          }
          continue;
        }

        if (noCalls) {
          // A provider may emit a call even with no tools offered. Never dispatch it.
          calls.length = 0;
          if (!text.trim() && !queuedMessages.length) {
            await finishWithError("toolLoop", "Stopped after the same call gave the same result several times. Send a message to carry on from here.");
            break;
          }
        }
        if (!noCalls && calls.length === 0 && text) {
          const rescued = extractTextToolCall(text, modeToolSpecs);
          if (rescued) {
            calls.push(rescued.call);
            text = rescued.prose;
            // The call is sent as a call, not as the text it came in
            if (source !== "suggest-fix" || fixProposed) await emitEvent({ type: "stepText", text });
          }
        }

        if (calls.length === 0) {
          if (source === "suggest-fix" && !fixProposed && !fixNudged && !noCalls && !truncated) {
            fixNudged = true;
            if (text) messages.push({ role: "assistant", content: text });
            messages.push({ role: "user", content: "If a safe fix is possible, call edit_file to propose it for approval. Otherwise say clearly why no safe fix can be proposed; do not claim an edit was made." });
            continue;
          }
          // A message waiting in the queue gets the reply instead; nudging
          // first would only add a turn the user never wrote
          if (
            !text.trim() &&
            toolsRanThisRun &&
            !truncated &&
            !finalReplyNudged &&
            queuedMessages.length === 0
          ) {
            finalReplyNudged = true;
            messages.push({ role: "user", content: FINAL_REPLY_NUDGE });
            // Stored with the turn, so the next run rebuilds it (toAgentMessages)
            await emitEvent({ type: "nudge" });
            continue;
          }
          // The user may have sent something while this reply was streaming.
          // Answer it in this run rather than ending and making them resend.
          if (queuedMessages.length > 0) {
            await flushText().catch(() => {});
            if (text) {
              messages.push({ role: "assistant", content: text });
              anchor = anchorAt(stepUsage, messages.length);
              recordRunStep(runEntries, { runId, step: requestStep, text });
            }
            continue;
          }
          if (text) {
            if (source === "suggest-fix" && !fixProposed) await emitChunk("text", text);
            messages.push({ role: "assistant", content: text });
            recordRunStep(runEntries, { runId, step: requestStep, text });
          }
          // Only here does the run end, so only here is the error shown: an
          // error event ends the stream on the client
          if (truncated) {
            await emitEvent({
              type: "error",
              code: "outputTruncated",
              message: `The reply was cut off at the ${maxTokens}-token output limit. Raise "Max output tokens" in the AI provider settings, or ask for a shorter answer.`,
            });
          }
          // The nudges above got no answer either
          if (source === "suggest-fix" && !fixProposed && !text.trim() && !truncated) {
            await emitEvent({
              type: "error",
              code: "emptyReply",
              message: "The model returned an empty answer.",
            });
          }
          closeQueue();
          await emitEvent({ type: "turnFinished", reason: "stop" });
          await this.store.updateStatus(runId, "done");
          shouldStop = true;
          break;
        }

        // Provider IDs can repeat across steps. Never let an old approval
        // answer a later call, and use the same ID in messages and results.
        for (const call of calls) {
          if (typeof call.id !== "string" || !call.id || usedCallIds.has(call.id)) {
            do {
              call.id = `call_${crypto.randomUUID()}`;
            } while (usedCallIds.has(call.id));
          }
          usedCallIds.add(call.id);
        }

        const incomplete = classifyIncompleteCalls(
          calls,
          truncated,
          modeToolSpecs,
        );

        toolsRanThisRun = true;
        messages.push({
          role: "assistant",
          content: text,
          toolCalls: calls,
          ...(providerState ? { providerState } : {}),
        });
        anchor = anchorAt(stepUsage, messages.length);

        // The reads a model asks for together are independent, so run the ones
        // at the start of the turn at the same time. Stop at the first call
        // that is not read-only: a read listed after an edit expects to see it.
        const prefetched = new Map();
        // Entitlements are checked at dispatch, including for prefetched reads;
        // don't look them up again while building the candidate batch.
        const leadingReads = [];
        for (const call of calls) {
          if (
            (!READ_ONLY_TOOLS.has(call.name) && call.name !== "web_fetch") ||
            (revisionRequiresApproval && call.name === "web_fetch") ||
            incomplete.has(call)
          ) break;
          // Apply the same gates as the sequential path before any tool runs.
          const connectorDesc =
            connectorSession && isConnectorTool(call.name)
              ? connectorSession.describe(call.name)
              : null;
          const modeVerdict = decide(
            activeRun.mode || "manual",
            call.name,
            { ...(connectorDesc || {}), path: call.args?.path },
            { args: call.args, knownUrls },
          );
          if (source === "suggest-fix" && !FIX_TOOLS.has(call.name)) break;
          const scopeVerdict = scopeDecision(
            activeCommandId ? SLASH_COMMAND_SCOPES[activeCommandId] : null,
            call.name,
            connectorDesc || {},
          );
          if (combineDecisions(modeVerdict, scopeVerdict) !== "allow") break;
          leadingReads.push(call);
        }
        // Calls whose toolCallStarted went out before they ran
        const announced = new Set();
        if (leadingReads.length > 1) {
          // Announce the whole batch before it runs, so each call shows as
          // running while it does, not as started and finished at once. Ids
          // are given as the loop below would give them.
          for (const [index, call] of leadingReads.entries()) {
            call.id = call.id || `call_${steps + index + 1}_${runId}`;
            await emitEvent({
              type: "toolCallStarted",
              id: call.id,
              name: call.name,
              args: call.args,
              step: modelStep,
            });
            announced.add(call);
          }
          const inflightWebFetch = new Map();
          await Promise.all(
            leadingReads.map(async (call) => {
              const fetchKey =
                call.name === "web_fetch" ? webFetchBatchKey(call.args) : "";
              let promise = fetchKey ? inflightWebFetch.get(fetchKey) : null;
              if (!promise) {
                promise = (async () => {
                  try {
                    const value = await runTool(call, READ_CALL_DEADLINE_MS);
                    return { result: value, isError: false };
                  } catch (err) {
                    rethrowEnded(err, controller);
                    return { result: toolFailure(err, controller.signal), isError: true };
                  }
                })();
                if (fetchKey) inflightWebFetch.set(fetchKey, promise);
              }
              const settled = await promise;
              prefetched.set(call, {
                result:
                  settled.result && typeof settled.result === "object"
                    ? { ...settled.result }
                    : settled.result,
                isError: settled.isError,
              });
            }),
          );
        }

        let turnSucceeded = false;
        let turnFailed = false;
        // A connector call declined without a note ends the turn, as Claude
        // Code does: the rest of the step is not run and the user says next
        let declinedWithoutNote = false;
        let revisionInStep = false;

        for (const call of calls) {
          if (controller.signal.aborted || shouldStop) break;
          steps++;
          const callId = call.id || `call_${steps}_${runId}`;
          call.id = callId;

          // Plan the edit before anything is shown to the user: an edit that
          // cannot apply goes straight back to the model, and one that applies
          // to a different file than named is shown under its real path.
          let editPlan = null;
          const planEdit =
            call.name === "edit_file"
              ? "checkEdit"
              : call.name === "create_file"
                ? "checkCreate"
                : call.name === REVIEW_TOOL
                  ? "checkReview"
                  : FILE_CHANGE_TOOLS.has(call.name)
                    ? "checkFileChange"
                    : null;
          if (
            planEdit &&
            this.tools?.[planEdit] &&
            !incomplete.has(call) &&
            !userDeclinedEdit && !revisionInStep
          ) {
            try {
              editPlan = await raceAbort(
                this.tools[planEdit](
                  ...(planEdit === "checkFileChange" ? [call.name] : []),
                  call.args,
                  { projectId, userId, signal: controller.signal },
                ),
                controller.signal,
                READ_CALL_DEADLINE_MS,
              );
              if (
                editPlan?.status === "ok" &&
                editPlan.path &&
                editPlan.path !== call.args.path
              ) {
                call.args.path = editPlan.path;
              }
            } catch (err) {
              rethrowEnded(err, controller);
              editPlan = { status: "error", error: `Edit preflight failed: ${err.message || "unknown error"}` };
            }
          }

          if (!announced.has(call)) {
            await emitEvent({
              type: "toolCallStarted",
              id: callId,
              name: call.name,
              args: call.args,
              step: modelStep,
            });
          }

          let result = null;
          let isError = false;

          const liveMode = activeRun.mode || "manual";
          const connectorDesc =
            connectorSession && isConnectorTool(call.name)
              ? connectorSession.describe(call.name)
              : null;
          // The mode and the command's scope both gate the call; the stricter
          // answer wins, so a scope can refuse but never approve.
          const modeVerdict = decide(
            liveMode,
            call.name,
            {
              ...(connectorDesc || {}),
              path: call.args?.path,
              runsCode: editPlan?.runsCode,
            },
            { args: call.args, knownUrls },
          );
          const scopeVerdict = scopeDecision(
            activeCommandId ? SLASH_COMMAND_SCOPES[activeCommandId] : null,
            call.name,
            connectorDesc || {},
          );
          let verdict = combineDecisions(modeVerdict, scopeVerdict);
          if (revisionRequiresApproval && verdict === "allow" &&
              (SETTINGS_TOOLS.has(call.name) || COMMENT_TOOLS.has(call.name) || connectorDesc || call.name === "web_fetch")) {
            verdict = "ask";
          }

          if (revisionInStep) {
            result = { status: "rejected", error: "Not run: the user replied to an earlier proposal in this step, and this call was made before that reply." };
            isError = true;
          } else if (declinedWithoutNote) {
            result = {
              status: "rejected",
              error:
                "Not run: the user declined an earlier tool call in this step.",
            };
            isError = true;
          } else if (incomplete.has(call)) {
            result = {
              status: "error",
              error: incompleteCallError(call, incomplete.get(call), maxTokens),
            };
            isError = true;
          } else if (source === "suggest-fix" && !FIX_TOOLS.has(call.name)) {
            result = { status: "denied", error: "This tool is not available for suggest-fix runs." };
            isError = true;
          } else if (!permitsToolForTurn(call.name)) {
            result = capabilities.toolRefusal(call.name);
            isError = true;
          } else if (call.name === "web_fetch" && !webTools) {
            result = { status: "denied", error: "Web tools are not available for this run." };
            isError = true;
          } else if (verdict === "deny") {
            // The mode's refusal first, as it always was; the scope's only
            // when the mode would have let the call through
            result = {
              status: "denied",
              error:
                modeVerdict === "deny"
                  ? `${call.name} is not available in ${modeLabel(liveMode)} mode.${liveMode === "plan" ? " Research with the read-only tools, then call present_plan with what you would change." : ""}`
                  : scopeRefusal(activeCommandId, call.name),
            };
            isError = true;
          } else if (call.name === "edit_file" || call.name === "create_file") {
            if (userDeclinedEdit) {
              result = {
                status: "rejected",
                error:
                  "The user declined an edit earlier in this turn, so file changes are blocked until they send a new message. Do not retry the edit. Say what you would change and why, or ask how they want to proceed.",
              };
            } else if (editPlan && editPlan.status !== "ok") {
              result = editPlan;
            } else {
              const isCreate = call.name === "create_file";
              const resolvedOldText =
                editPlan?.oldText !== undefined
                  ? editPlan.oldText
                  : isCreate
                    ? ""
                    : call.args.oldText || "";
              const resolvedNewText =
                editPlan?.newText !== undefined
                  ? editPlan.newText
                  : isCreate
                    ? call.args.content || ""
                    : call.args.newText || "";
              const action = isCreate
                ? "create"
                : !resolvedOldText
                  ? "append"
                  : !resolvedNewText
                    ? "delete"
                    : "edit";
              const approvalEdit = {
                ...call.args,
                path: editPlan?.path || call.args.path,
                oldText: resolvedOldText,
                newText: resolvedNewText,
                startLine: editPlan?.startLine,
                action,
                toolName: call.name,
              };

              const execArgs = {
                ...call.args,
                path: editPlan?.path || call.args.path,
                ...(editPlan?.oldText !== undefined
                  ? { oldText: editPlan.oldText }
                  : {}),
                ...(editPlan?.newText !== undefined
                  ? { newText: editPlan.newText }
                  : {}),
              };

              // acceptEdits applies an edit without asking only when the named
              // file holds exactly the text the edit replaces. A fuzzy match, or
              // a match in another file, is shown for approval as in manual mode
              const exactEdit =
                call.name !== "edit_file" ||
                ((editPlan?.matchKind === "exact" ||
                  editPlan?.matchKind === "cleaned") &&
                  !editPlan?.crossFile);
              if (verdict === "allow" && exactEdit && !revisionRequiresApproval) {
                // acceptEdits mode: auto-apply directly
                try {
                  if (!permitsToolForTurn(call.name)) throw new Error(capabilities.toolRefusal(call.name).error);
                  savedCheckpoint = await raceAbort(this._recordCheckpointBeforeFileChange({
                    projectId,
                    userId,
                    chatId,
                    activeUserMessageId,
                    toolName: call.name,
                    args: execArgs,
                  }), controller.signal, READ_CALL_DEADLINE_MS);
                  await labelBeforeFileChange();
                  if (controller.signal.aborted) throw abortedError();
                  // Still refused if the target moved since it was planned
                  result = await runWrite(
                    call.name,
                    execArgs,
                    call,
                    editPlan?.reviewAnchor
                      ? { reviewAnchor: editPlan.reviewAnchor }
                      : {},
                  );
                } catch (err) {
                  rethrowEnded(err, controller);
                  result = toolFailure(err, controller.signal);
                  isError = true;
                }
              } else {
                // manual mode: ask for approval
                if (source === "suggest-fix" && call.name === "edit_file") fixProposed = true;
                const decision = await awaitUserApproval({
                  id: call.id,
                  kind: "edit",
                  edit: approvalEdit,
                });

                if (decision?.revise) {
                  revisionInStep = true;
                  revisionRequiresApproval = true;
                  result = revisionResult(decision.note);
                } else if (!decision?.accepted) {
                  userDeclinedEdit = true;
                  const userNote = decision?.note
                    ? ` with note: "${decision.note}"`
                    : "";
                  result = {
                    status: "rejected",
                    message: `The user declined this change${userNote}. Do not attempt any further file modifications or repeat this edit in this turn. Acknowledge to the user that the edit was rejected, address their feedback, and explain alternatives or ask how they would like to proceed.`,
                    note: decision?.note,
                    ...(editPlan?.startLine ? { startLine: editPlan.startLine } : {}),
                  };
                } else {
                  try {
                    if (!permitsToolForTurn(call.name)) throw new Error(capabilities.toolRefusal(call.name).error);
                    savedCheckpoint = await raceAbort(this._recordCheckpointBeforeFileChange({
                      projectId,
                      userId,
                      // A fix has no chat. Group its checkpoints so the normal
                      // per-project/user retention limit prunes old fix runs.
                      chatId: source === "suggest-fix" ? "compile-log-fixes" : chatId,
                      activeUserMessageId: source === "suggest-fix" ? runId : activeUserMessageId,
                      toolName: call.name,
                      args: execArgs,
                    }), controller.signal, READ_CALL_DEADLINE_MS);
                    await labelBeforeFileChange();
                    if (controller.signal.aborted) throw abortedError();
                    // The anchor the user was shown: the tool refuses to write
                    // if the target has moved since (status 'drifted')
                    result = await runWrite(
                      call.name,
                      execArgs,
                      call,
                      editPlan?.reviewAnchor
                        ? { reviewAnchor: editPlan.reviewAnchor }
                        : {},
                    );
                  } catch (err) {
                    rethrowEnded(err, controller);
                    result = toolFailure(err, controller.signal);
                    isError = true;
                  }
                }
              }
            }
          } else if (FILE_CHANGE_TOOLS.has(call.name)) {
            if (userDeclinedEdit) {
              result = {
                status: "rejected",
                error:
                  "The user declined an edit earlier in this turn, so file changes are blocked until they send a new message. Say what you would change and why, or ask how they want to proceed.",
              };
            } else if (editPlan?.status !== "ok") {
              // Never run without a plan
              result = editPlan ?? { status: "error", error: "This change could not be checked, so it was not made." };
            } else {
              const decision =
                verdict === "allow" && !revisionRequiresApproval
                  ? { accepted: true }
                  : await awaitUserApproval({
                      id: call.id,
                      kind: "file",
                      file: editPlan.file,
                    });

              if (decision?.revise) {
                revisionInStep = true;
                revisionRequiresApproval = true;
                result = revisionResult(decision.note);
              } else if (!decision?.accepted) {
                userDeclinedEdit = true;
                const userNote = decision?.note
                  ? ` with note: "${decision.note}"`
                  : "";
                result = {
                  status: "rejected",
                  message: `The user declined this change${userNote}. Do not attempt any further file modifications in this turn. Address their feedback, or ask how they would like to proceed.`,
                  note: decision?.note,
                };
              } else {
                try {
                  if (!permitsToolForTurn(call.name)) throw new Error(capabilities.toolRefusal(call.name).error);
                  result = await runFileChange(call, editPlan);
                } catch (err) {
                  rethrowEnded(err, controller);
                  result = toolFailure(err, controller.signal);
                  isError = true;
                }
              }
            }
          } else if (call.name === REVIEW_TOOL) {
            // No approval: a tracked change is itself put to people to accept
            // or reject. It still changes the file's text, so it is
            // checkpointed as an edit is.
            if (userDeclinedEdit) {
              result = {
                status: "rejected",
                error:
                  "The user declined an edit earlier in this turn, so file changes are blocked until they send a new message, tracked ones too. Say what you would change and why, or ask how they want to proceed.",
              };
            } else if (editPlan && editPlan.status !== "ok") {
              result = editPlan;
            } else {
              const execArgs = editPlan
                ? {
                    ...call.args,
                    path: editPlan.path,
                    oldText: editPlan.oldText,
                    newText: editPlan.newText,
                  }
                : call.args;
              try {
                savedCheckpoint = await raceAbort(this._recordCheckpointBeforeFileChange({
                  projectId,
                  userId,
                  chatId,
                  activeUserMessageId,
                  toolName: call.name,
                  args: execArgs,
                }), controller.signal, READ_CALL_DEADLINE_MS);
                await labelBeforeFileChange();
                if (controller.signal.aborted) throw abortedError();
                result = await runWrite(
                  call.name,
                  execArgs,
                  call,
                  editPlan ? { reviewAnchor: editPlan.reviewAnchor } : {},
                );
              } catch (err) {
                rethrowEnded(err, controller);
                result = toolFailure(err, controller.signal);
                isError = true;
              }
            }
          } else if (COMMENT_TOOLS.has(call.name) && verdict === "ask") {
            // Checked first, so nobody approves a comment that cannot be made
            let preview;
            try {
              preview = await raceAbort(
                this.tools.checkComment(call.name, call.args, toolContext(call)),
                controller.signal,
                READ_CALL_DEADLINE_MS,
              );
            } catch (err) {
              rethrowEnded(err, controller);
              preview = toolFailure(err, controller.signal);
              isError = true;
            }
            if (preview.status !== "ok") {
              result = preview;
            } else {
              const { status: _status, ...target } = preview;
              const decision = await awaitUserApproval({
                id: call.id,
                kind: "comment",
                comment: {
                  toolName: call.name,
                  ...target,
                  ...(call.args.comment ? { comment: call.args.comment } : {}),
                  ...(call.args.reopen ? { reopen: true } : {}),
                },
              });

              if (decision?.revise) {
                revisionInStep = true;
                revisionRequiresApproval = true;
                result = revisionResult(decision.note);
              } else if (!decision?.accepted) {
                const userNote = decision?.note
                  ? ` with note: "${decision.note}"`
                  : "";
                result = {
                  status: "rejected",
                  message: `The user declined this comment action${userNote}. Do not retry it in this turn.`,
                  note: decision?.note,
                };
              } else {
                try {
                  if (!permitsToolForTurn(call.name)) throw new Error(capabilities.toolRefusal(call.name).error);
                  result = await runWrite(call.name, call.args, call);
                } catch (err) {
                  rethrowEnded(err, controller);
                  result = toolFailure(err, controller.signal);
                  isError = true;
                }
              }
            }
          } else if (SETTINGS_TOOLS.has(call.name) && verdict === "ask") {
            const decision = await awaitUserApproval({
              id: call.id,
              kind: "settings",
              settings: { toolName: call.name, args: call.args },
            });

            if (decision?.revise) {
              revisionInStep = true;
              revisionRequiresApproval = true;
              result = revisionResult(decision.note);
            } else if (!decision?.accepted) {
              const userNote = decision?.note
                ? ` with note: "${decision.note}"`
                : "";
              result = {
                status: "rejected",
                message: `The user declined this settings change${userNote}. Do not retry it in this turn.`,
                note: decision?.note,
              };
            } else {
              try {
                if (!permitsToolForTurn(call.name)) throw new Error(capabilities.toolRefusal(call.name).error);
                result = await runWrite(call.name, call.args, call);
              } catch (err) {
                rethrowEnded(err, controller);
                result = toolFailure(err, controller.signal);
                isError = true;
              }
            }
          } else if (call.name === PLAN_TOOL && verdict === "ask") {
            const planText =
              typeof call.args?.plan === "string" ? call.args.plan : "";
            const decision = await awaitUserApproval({
              id: call.id,
              kind: "plan",
              plan: planText,
            });

            if (decision?.accepted && !capabilities.canCarryOutPlan) {
              result = { status: 'denied', error: "The user can only view this project. Do not retry; tell the user." };
              isError = true;
            } else if (decision?.accepted) {
              const nextMode = normalizeMode(decision.nextMode || "manual");
              activeRun.mode = nextMode;
              await this.store.setMode(runId, nextMode);
              await emitEvent({
                type: "modeChanged",
                mode: nextMode,
                source: "planApproval",
              });
              result = {
                status: "approved",
                mode: nextMode,
                message: `The user approved the plan. You are now in ${modeLabel(nextMode)} mode: carry the plan out now, in this turn, then say what you changed.`,
              };
            } else {
              // A second plan call generated in the same batch cannot have
              // taken the user's new instructions into account.
              if (typeof decision?.note === "string" && decision.note.trim()) revisionInStep = true;
              const userNote = decision?.note
                ? ` with note: "${decision.note}"`
                : "";
              result = {
                status: "keepPlanning",
                note: decision?.note,
                message: `The user wants you to keep planning${userNote}. Revise the plan using their feedback and call present_plan again.`,
              };
            }
          } else if (
            isConnectorTool(call.name) &&
            verdict === "ask" &&
            (!connectorDesc || connectorNotLoaded(connectorSession, call.name))
          ) {
            // Refused before any approval is asked for: a tool nothing
            // describes has nothing to approve, and a deferred tool that is
            // not loaded yet cannot run at all
            result = {
              error: connectorDesc
                ? `Connector tool ${call.name} is not loaded yet, so its parameters are not known and it was not run. Load it first with ${CONNECTOR_SEARCH_TOOL} and query "select:${call.name}", then call it.`
                : `Unknown connector tool: ${call.name}. Use ${CONNECTOR_SEARCH_TOOL} to find the tools that are available.`,
            };
            isError = true;
          } else if (connectorDesc && verdict === "ask") {
            const desc = connectorDesc;
            const decision = await awaitUserApproval({
              id: call.id,
              kind: "connector",
              connector: {
                connectorId: desc.id,
                connectorName: desc.name,
                toolName: call.name,
                toolTitle: desc.title,
                args: call.args,
                // decide() asks for a destructive tool each time
                allowAlways: desc.destructive === false,
              },
            });

            if (decision?.revise) {
              revisionInStep = true;
              revisionRequiresApproval = true;
              result = revisionResult(decision.note);
            } else if (!decision?.accepted) {
              result = {
                status: "rejected",
                // Claude Code's words, so a model tuned on them reads them alike
                error: decision?.note
                  ? `The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\n${decision.note}`
                  : "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing and wait for the user to tell you how to proceed.",
                note: decision?.note,
              };
              isError = true;
              if (!decision?.note) declinedWithoutNote = true;
            } else {
              try {
                // Approval can remain open while the admin switches change. Do
                // not persist an allow-always grant after access is revoked.
                if (!permitsToolForTurn(call.name)) {
                  throw new Error(capabilities.toolRefusal(call.name).error);
                }
                if (decision.always) {
                  await connectorSession.allowAlways(call.name).catch(() => {});
                }
                result = await runTool(call);
                if (result?.error) isError = true;
              } catch (err) {
                rethrowEnded(err, controller);
                result = toolFailure(err, controller.signal);
                isError = true;
              }
              // What the user said when allowing it follows the result
              if (decision.note && result && typeof result === "object") {
                const said = `The user allowed this tool use and said:\n${decision.note}`;
                result.notice = result.notice
                  ? `${result.notice}\n\n${said}`
                  : said;
              }
            }
          } else if (call.name === "web_fetch" && verdict === "ask") {
            // An address nobody and nothing has given: the user decides first
            const decision = await awaitUserApproval({
              id: call.id,
              kind: "connector",
              connector: {
                connectorId: "web",
                connectorName: "Web",
                toolName: call.name,
                args: call.args,
              },
            });
            if (decision?.revise) {
              revisionInStep = true;
              revisionRequiresApproval = true;
              result = revisionResult(decision.note);
            } else if (!decision?.accepted) {
              result = {
                status: "rejected",
                error: decision?.note
                  ? `The user doesn't want to proceed with this tool use. The tool use was rejected. To tell you how to proceed, the user said:\n${decision.note}`
                  : "The user doesn't want to proceed with this tool use. The tool use was rejected. STOP what you are doing and wait for the user to tell you how to proceed.",
                note: decision?.note,
              };
              isError = true;
            } else {
              // "Always allow" is for the page's whole site
              rememberUrl(knownUrls, call.args?.url, {
                host: decision.always === true,
              });
              try {
                result = await runTool(call);
                if (result?.error) isError = true;
              } catch (err) {
                rethrowEnded(err, controller);
                result = toolFailure(err, controller.signal);
                isError = true;
              }
            }
          } else if (prefetched.has(call)) {
            const done = prefetched.get(call);
            result = done.result;
            isError = done.isError;
          } else if (verdict === "allow") {
            try {
              result = await runTool(call);
            } catch (err) {
              rethrowEnded(err, controller);
              result = toolFailure(err, controller.signal);
              isError = true;
            }
          } else {
            result = {
              status: "denied",
              error: `${call.name} requires approval or is not permitted.`,
            };
            isError = true;
          }

          // Pages a search returned and links on a page may be fetched later
          // without asking
          if (WEB_TOOL_NAMES.has(call.name) && result && !toolMessageIsError(result, isError)) {
            if (call.name === "web_search") rememberSearchResults(knownUrls, result);
            else rememberPageLinks(knownUrls, result, call.args?.url);
          }
          // A page image goes to the provider with this step's message, never
          // into the emitted event or the stored transcript.
          const detached = detachToolImages(result, imageProvider);
          result = detached.result;
          const toolImages = imagesUnsupported ? [] : detached.images;

          // "nothing compiled yet" (status 'none') is an answer, not a failure.
          const isFailed = toolMessageIsError(result, isError);
          const callSig = `${call.name}:${JSON.stringify(call.args ?? {})}`;
          // Doom loops: counted whether the call worked or not (see DOOM_*)
          const doomDigest = crypto
            .createHash("sha1")
            .update(`${call.name}:${canonicalJson(call.args ?? {})}`)
            .digest("base64");
          const doomCount = (doomCalls.get(doomDigest) ?? 0) + 1;
          doomCalls.set(doomDigest, doomCount);
          let repeats = 0;
          if (isFailed) {
            // Only a digest is kept for the run: an edit's arguments can be large
            const digest = crypto
              .createHash("sha1")
              .update(callSig)
              .digest("base64");
            repeats = (failedCallSignatures.get(digest) ?? 0) + 1;
            failedCallSignatures.set(digest, repeats);
            if (
              repeats === IDENTICAL_FAILURE_LIMIT - 1 &&
              result &&
              typeof result === "object"
            ) {
              result = {
                ...result,
                repeated: `This exact ${call.name} call has now failed ${repeats} times with the same arguments; one more identical failure ends the run. Change the arguments (re-read the file and copy its current text) or take a different approach.`,
              };
            }
          }

          // Everything the model is told about this call is in `result` before
          // it is emitted, so the stored transcript rebuilds the same message.
          const notices = [];
          if (doomCount === DOOM_NUDGE_LIMIT) {
            notices.push(
              `This exact ${call.name} call has now been made ${doomCount} times with the same arguments. Use the result you already have, or take a different approach; ${DOOM_STOP_LIMIT - doomCount} more identical calls end the run.`,
            );
          }
          if (!isFailed && !isConnectorCallName(call.name)) {
            const resultDigest = crypto
              .createHash("sha1")
              .update(canonicalJson(result ?? null))
              .digest("base64");
            const last = sameResults.get(doomDigest);
            const same = last?.resultDigest === resultDigest;
            const steps = !same ? 1 : last.step === modelStep ? last.steps : last.steps + 1;
            sameResults.set(doomDigest, { resultDigest, step: modelStep, steps });
            if (same && last.step !== modelStep) {
              if (steps === SAME_RESULT_NUDGE) {
                notices.push(
                  "You already had this: the same call gave the same result. Do not make it again. Take the next step only if one of your tools can do it; otherwise write your reply now.",
                );
              } else if (steps >= SAME_RESULT_LIMIT) {
                replyOnly = true;
                notices.push(
                  "The same call gave the same result again, so no more calls can be made for this message. Write your reply now: answer with what you have, and say plainly what you could not do.",
                );
              }
            }
          }
          if (activeRun.modeNotice) {
            notices.push(
              `The user switched to ${modeLabel(activeRun.modeNotice)} mode.`,
            );
            activeRun.modeNotice = null;
          }
          const fetched =
            call.name === "web_fetch" ? fetchedPageKey(call.args) : "";
          const readingOn = Boolean(fetched) && fetchedPages.has(fetched);
          if (fetched && !isFailed) fetchedPages.add(fetched);
          if (
            webTools &&
            WEB_TOOL_NAMES.has(call.name) &&
            !readingOn &&
            ++webCalls === WEB_CALL_NUDGE
          ) {
            notices.push(
              `That is ${WEB_CALL_NUDGE} web calls for this request. Answer with what you have unless one missing fact is essential.`,
            );
          }
          if (notices.length) result = withNotice(result, notices.join(" "));

          const currentMode = activeRun.mode || liveMode;
          // The same verdict the rebuilt transcript takes (toolMessageIsError),
          // so a result that reports an error reads as failed live too.
          await emitEvent({
            type: "toolCallFinished",
            id: call.id,
            name: call.name,
            result,
            isError: isFailed,
            mode: currentMode,
          });
          stepResults.set(call, { result, isError: isFailed });

          if (doomCount >= DOOM_STOP_LIMIT) {
            await finishWithError(
              "toolLoop",
              `Stopped after ${doomCount} identical ${call.name} calls with the same arguments. Send a message to carry on from here.`,
            );
            break;
          }

          if (isFailed) {
            turnFailed = true;
            if (repeats >= IDENTICAL_FAILURE_LIMIT) {
              await finishWithError(
                "runawayToolLoop",
                `Stopped repeated failing call to ${call.name}. Please check the file contents or provide more specific instructions.`,
              );
              break;
            }
          } else {
            turnSucceeded = true;
            // The project changed, so a call that failed before may succeed
            // now, and repeating a compile or read is no longer a loop.
            if (["applied", "suggested", "renamed", "moved", "deleted"].includes(result?.status)) {
              failedCallSignatures.clear();
              doomCalls.clear();
              sameResults.clear();
              replyOnly = false;
            }
          }

          // Cycle detection: X, Y, X, Y with identical names AND arguments is a
          // loop making no progress (compile -> read result -> compile -> read
          // result). Comparing names alone would also stop edit -> compile ->
          // edit -> compile, which is how compile errors get fixed.
          recentCallSignatures.push({ name: call.name, signature: callSig });
          if (recentCallSignatures.length > CYCLE_WINDOW) {
            recentCallSignatures.shift();
          }
          if (recentCallSignatures.length === CYCLE_WINDOW) {
            const [a, b, c, d] = recentCallSignatures;
            if (
              a.signature === c.signature &&
              b.signature === d.signature &&
              a.signature !== b.signature
            ) {
              await finishWithError(
                "runawayToolLoop",
                `Stopped repeated alternating tool loop between ${a.name} and ${b.name}.`,
              );
              break;
            }
          }

          messages.push({
            role: "tool",
            toolCallId: call.id,
            // Gemini names the functionResponse after this, and Anthropic's
            // is_error comes from isError; without them every result looks like
            // a successful call to a function named "tool".
            name: call.name,
            content: renderToolResult(call.name, result, { contextWindow: resolvedLimits.contextWindow }),
            isError: isFailed,
            ...(toolImages.length > 0 ? { images: toolImages } : {}),
          });
        }

        recordRunStep(runEntries, {
          runId,
          step: requestStep,
          text,
          calls,
          results: stepResults,
        });
        if (shouldStop || controller.signal.aborted) break;

        // A message already queued is the user's next word: read it in
        if (declinedWithoutNote && queuedMessages.length === 0) {
          closeQueue();
          await emitEvent({ type: "turnFinished", reason: "stop" });
          await this.store.updateStatus(runId, "done");
          shouldStop = true;
          break;
        }

        if (turnSucceeded) {
          failedTurns = 0;
        } else if (turnFailed) {
          failedTurns += 1;
          if (failedTurns >= FAILED_TURN_LIMIT) {
            await finishWithError(
              "consecutiveToolFailures",
              `Stopped after ${failedTurns} turns in a row in which every tool call failed. Please check the file contents or provide more specific instructions.`,
            );
            break;
          }
        }
      }

      closeQueue();
      if (controller.signal.aborted) {
        await bestEffort(() =>
          emitEvent({ type: "turnFinished", reason: "aborted" }),
        );
        await bestEffort(() => this.store.updateStatus(runId, "stopped"));
      } else if (!shouldStop) {
        await bestEffort(() =>
          emitEvent({
            type: "turnFinished",
            reason: "stop",
          }),
        );
        await bestEffort(() => this.store.updateStatus(runId, "done"));
      }
    } catch (err) {
      closeQueue();
      if (
        controller.signal.aborted ||
        err.name === "AbortError" ||
        err.code === "aborted" ||
        err.code === "ERR_ABORTED"
      ) {
        await bestEffort(() =>
          emitEvent({ type: "turnFinished", reason: "aborted" }),
        );
        await bestEffort(() => this.store.updateStatus(runId, "stopped"));
        return;
      }
      // An error ends the run: its event and its status are written even when
      // one of the two writes fails (see bestEffort)
      const code =
        err.code ||
        (err.status === 401 || err.status === 403
          ? "providerAuth"
          : "providerError");
      await bestEffort(() =>
        emitEvent({
          type: "error",
          code,
          // Here "network" is a provider that cannot be reached; in the page it
          // is the page's own connection
          status: err.status ?? (code === "network" ? 502 : undefined),
          message: redactSystemDetail(err.message),
          ...(modelRole ? { modelRole } : {}),
          ...(fallbackFrom ? { fallbackFrom } : {}),
          ...(modelRole === "advanced"
            ? { fastSupportsRequest: fastSupportsRequest(code) }
            : {}),
        }),
      );
      await bestEffort(() =>
        this.store.updateStatus(runId, "error", { message: redactSystemDetail(err.message) }),
      );
    } finally {
      // First: the run is over, so a stop, approval or queued message for it
      // is no longer taken locally while its last writes are made
      this.activeRuns.delete(runId);
      clearInterval(watchdog);
      setPhase("idle");
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      await flushText().catch(() => {});
      await flushChain.catch(() => {});
      // Belt and braces: if the loop exits through an unexpected path while an
      // approval is pending, the timer and listener must not outlive the run.
      approvalPromiseResolvers.resolve?.({
        accepted: false,
        note: "Run ended",
      });
      if (connectorSession) {
        await connectorSession.close().catch(() => {});
      }
      if (chatId) {
        await this.store
          .releaseChatRunLock?.(projectId, userId, chatId, runId)
          ?.catch?.(() => {});
      }
      breakdownLive = false;
    }
  }

  /**
   * A compaction run (kind 'compact'): summarizes the chat with the chat's own
   * provider and model, and appends the result to the transcript as a compact
   * entry, which is persisted. Events: compactStarted, compactProgress,
   * compactFinished, then turnFinished; a failure is an error event instead.
   * Errors not raised by the compactor propagate to _startRun's handler.
   */
  async _runCompaction({
    runId,
    projectId,
    userId,
    chatId,
    mode,
    transcript,
    providerSettings,
    modelRole,
    limits,
    controller,
    closeQueue,
    emitEvent,
    instructions,
    trigger,
  }) {
    closeQueue();
    await emitEvent({ type: "compactStarted", trigger });

    try {
      const entry = await this._compactEntry({
        projectId,
        userId,
        transcript,
        providerSettings,
        modelRole,
        limits,
        controller,
        emitEvent,
        instructions,
        trigger,
      });
      const next = [...transcript, entry];
      await this._persistChat(projectId, userId, chatId, next, mode);
      await emitEvent({ type: "compactFinished", entry });
      await emitEvent({ type: "turnFinished", reason: "stop" });
      await this.store.updateStatus(runId, "done");
    } catch (err) {
      if (
        controller.signal.aborted ||
        err.name === "AbortError" ||
        err.code === "aborted"
      ) {
        await emitEvent({ type: "turnFinished", reason: "aborted" });
        await this.store.updateStatus(runId, "stopped");
        return;
      }
      if (err.code !== "compactFailed" && err.code !== "compactNothing") {
        throw err;
      }
      logger.warn({ err, projectId, chatId }, "[AiAssist] compaction failed");
      const message =
        err.code === "compactNothing"
          ? "Nothing to compact yet. Compaction needs at least two of your messages, or new messages since the last compaction."
          : "The conversation could not be compacted. Try again, or start a new chat.";
      await emitEvent({ type: "error", code: err.code, message });
      await this.store.updateStatus(runId, "error", { message });
    }
  }

  /**
   * An automatic compaction inside a run (trigger 'auto'): the compact entry a
   * /compact run would write (see _compactEntry), appended to the run's
   * stored-shape transcript and persisted the same way (_persistChat), so the
   * next run rebuilds the same messages (toAgentMessages). `fits` says whether
   * the compacted transcript is smaller than the one it replaces; a compaction
   * that does not shrink is refused before anything is written. Returns the
   * new transcript. Throws the compactor's errors, or 'compactNoProgress'.
   * Events: compactStarted and compactFinished, or the caller's compactFailed.
   */
  async _compactMidRun({
    origin = "chat",
    runId,
    projectId,
    userId,
    chatId,
    mode,
    transcript,
    providerSettings,
    modelRole,
    limits,
    controller,
    emitEvent,
    fits,
  }) {
    await emitEvent({ type: "compactStarted", trigger: "auto" });
    // A mid-run compaction is not worth more than a minute of the user's
    // wait: it ends at its deadline or with the run, whichever comes first.
    // It is never interactive (no visible retry countdown)
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(MID_RUN_COMPACT_DEADLINE_MS),
    ]);
    const entry = await this._compactEntry({
      origin,
      projectId,
      userId,
      transcript,
      providerSettings,
      modelRole,
      limits,
      controller,
      emitEvent,
      instructions: "",
      trigger: "auto",
      signal,
      retryPolicy: "background",
      midRun: true,
    });
    const next = [...transcript, entry];
    if (!fits(next)) {
      throw Object.assign(new Error("The compaction did not shrink the context"), {
        code: "compactNoProgress",
      });
    }
    // A snapshot: the run appends to the transcript it returns
    await this._persistChat(projectId, userId, chatId, [...next], mode);
    await emitEvent({ type: "compactFinished", entry });
    return next;
  }

  /**
   * The compact entry the compactor writes for a transcript, not yet
   * persisted: the summary and ledger from the compactor, with the id, role
   * and trigger a compact entry carries. Throws the compactor's errors and
   * 'compactFailed' for an entry the history cannot take.
   */
  async _compactEntry({
    origin = "chat",
    projectId,
    userId,
    transcript,
    providerSettings,
    modelRole,
    limits,
    controller,
    emitEvent,
    instructions,
    trigger,
    signal = controller.signal,
    retryPolicy = "interactive",
    midRun = false,
  }) {
    // Compaction uses the chat's configured model at its default effort.
    const compactClient = this.createRequestClient(
      { ...providerSettings, reasoningEffort: undefined, thinking: undefined },
      userId,
      "compaction",
      origin,
    );
    const readExcerpt =
      typeof this.tools?.readLiveDocument === "function" ||
      typeof this.tools?._resolveDoc === "function"
        ? async ({ path, from, to }) => {
            // Read-only: the live text of a file, as read_file gives it
            try {
              if (typeof this.tools?.readLiveDocument === "function") {
                const live = await this.tools.readLiveDocument(
                  projectId,
                  userId,
                  path,
                );
                if (!live) return null;
                return live.lines.slice(Math.max(0, from - 1), to).join("\n");
              }
              const readScoped = async () => {
                const doc = await this.tools._resolveDoc(projectId, path);
                if (!doc) return null;
                let lines = doc.lines || [];
                const fetched = await this.tools.docUpdater
                  ?.getDocument(projectId, doc._id, -1)
                  .catch(() => null);
                if (fetched?.lines) lines = fetched.lines;
                return lines.slice(Math.max(0, from - 1), to).join("\n");
              };
              return projectId && userId
                ? await runInProjectScope({ projectId, userId }, readScoped)
                : await readScoped();
            } catch {
              return null;
            }
          }
        : undefined;

    const result = await this.compactor({
      client: compactClient,
      transcript,
      instructions,
      trigger,
      limits,
      providerType: providerSettings?.type,
      model: providerSettings?.model,
      signal,
      // A background compaction does not hold a visible countdown for retries
      retryPolicy,
      // Mid-run: the compactor keeps its work small, since the user is waiting
      midRun,
      readExcerpt,
      onProgress: async (progress) => {
        await emitEvent({ type: "compactProgress", ...progress });
      },
      onRetry: async (event) => {
        await emitEvent(event);
      },
    });
    if (signal.aborted) throw abortedError();

    const entry = {
      ...result,
      id: `c${transcript.length}`,
      role: "compact",
      createdAt: Date.now(),
      trigger,
      ...(instructions ? { instructions } : {}),
    };
    const problem = compactEntryProblem(entry);
    if (problem) {
      throw Object.assign(new Error(problem), { code: "compactFailed" });
    }
    return entry;
  }

  /** Aborts a run this process owns. Never publishes. Idempotent. */
  async stopLocalRun(runId) {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    // A stopped run reads nothing more; the panel sends what it had queued
    active.acceptsMessages = false;
    active.controller.abort();
    active.approvalResolver?.resolve?.({ accepted: false });
    // The run loop owns the terminal event (see startRun's aborted branch).
    return true;
  }

  /**
   * Entry point for an HTTP stop. Acts locally if we own the run; otherwise
   * broadcasts so the owning instance can act.
   *
   * This deliberately revises Task 3 step 4. Task 3's version is correct for a
   * single process and its tests must pass as written there; once stop is
   * broadcast, writing status/events in the !owned branch would happen once per
   * instance for one stop, so that write moves out.
   */
  async stopRun(runId) {
    // Saved first, so the stop holds even if nobody hears the broadcast
    await Promise.resolve(this.store.requestStop?.(runId)).catch(() => {});
    if (await this.stopLocalRun(runId)) return;

    // No live owner: nothing will read the broadcast, so the run is closed here
    const run = await this.store.getRun?.(runId);
    if (
      run?.ownerId &&
      (await this.store.isOwnerAlive?.(run.ownerId)) === false
    ) {
      await this._closeStoppedRun(runId);
      return;
    }

    if (this.control) {
      await this.control.publish(runId, { action: "stop" }).catch(() => {});
      return;
    }

    // No control channel (single process, or a unit test constructing the
    // manager directly). Fall back to Task 3's behaviour so those tests pass.
    await this._closeStoppedRun(runId);
  }

  async _closeStoppedRun(runId) {
    await this.store.appendEvent(runId, {
      type: "turnFinished",
      reason: "aborted",
    });
    await this.store.updateStatus(runId, "stopped");
  }

  /** Same shape for approval: local first, broadcast only if not ours. */
  async approveEdit(runId, decision) {
    if (!isValidDecision(decision)) return false;
    const active = this.activeRuns.get(runId);
    if (active?.approvalResolver?.resolve) {
      // While an approval is pending, only the decision for it counts
      if (!isDecisionForPending(active.approvalResolver, decision)) return false;
      // Resume the run immediately. Redis cleanup is independent of executing
      // the approved tool, and its conditional update cannot overwrite a
      // terminal status if the run finishes first.
      active.approvalResolver.resolve(decision);
      return true;
    }
    if (active || !this.control || typeof decision?.id !== 'string' || !decision.id) return false;
    const run = await this.store.getRun?.(runId);
    let pending;
    try {
      pending = typeof run?.pendingApproval === 'string' ? JSON.parse(run.pendingApproval) : run?.pendingApproval;
    } catch {
      return false;
    }
    if (run?.status !== 'awaitingApproval' || pending?.id !== decision.id || (decision.revise && !['edit', 'file', 'comment', 'settings', 'connector'].includes(pending.kind))) return false;
    try {
      await this.control.publish(runId, { action: "approve", decision });
      return true; // Published to the owner; execution is confirmed by run events.
    } catch {
      return false;
    }
  }

  /**
   * Adds a message the user sent while the run was already going.
   *
   * Local first, broadcast only if this process does not own the run, which is
   * the same shape as stop, approve and setMode. Returns false when the run
   * has looked at its queue for the last time (it is finishing or stopped), so
   * the caller can turn the message away rather than let it sit unread.
   */
  async queueMessage(runId, message) {
    const active = this.activeRuns.get(runId);
    if (active?.queuedMessages) {
      if (!active.acceptsMessages) return false;
      if (active.queuedMessages.length >= MAX_QUEUED_MESSAGES) return false;
      active.queuedMessages.push(
        toQueuedMessage(message, active.queuedMessages.length),
      );
      return true;
    }
    if (this.control) {
      try {
        await this.control.publish(runId, { action: "message", message });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Takes back a message the run has not read yet, as Claude Code lets you
   * take back what you queued. True when it was removed, false when the run
   * has already read it, null when another instance owns the run and was
   * asked to remove it.
   */
  async unqueueMessage(runId, messageId) {
    const active = this.activeRuns.get(runId);
    if (active?.queuedMessages) {
      const index = active.queuedMessages.findIndex((m) => m.id === messageId);
      if (index === -1) return false;
      active.queuedMessages.splice(index, 1);
      return true;
    }
    if (this.control) {
      await this.control
        .publish(runId, { action: "unqueue", id: messageId })
        .catch(() => {});
      return null;
    }
    return false;
  }

  /**
   * Has the run answer a queued message now, as Claude Code's "send now"
   * does: a reply streaming at this moment is cut short and the message goes
   * in straight after it. A run busy with tools reads it once they finish,
   * the soonest it can without cutting an edit in half. Messages queued ahead
   * of it go in with it, in the order they were sent.
   *
   * True when the run holds the message, false when it has read it already,
   * null when another instance owns the run and was asked.
   */
  async sendQueuedNow(runId, messageId) {
    const active = this.activeRuns.get(runId);
    if (active?.queuedMessages) {
      if (!active.queuedMessages.some((m) => m.id === messageId)) return false;
      active.interruptStep?.();
      return true;
    }
    if (this.control) {
      await this.control
        .publish(runId, { action: "sendNow", id: messageId })
        .catch(() => {});
      return null;
    }
    return false;
  }

  async setMode(runId, mode) {
    const normalized = normalizeMode(mode);
    const active = this.activeRuns.get(runId);
    if (active) {
      if (active.source === "suggest-fix") return;
      active.mode = normalized;
      active.modeNotice = normalized;
      await this.store.setMode(runId, normalized);
      await this.store.appendEvent(runId, {
        type: "modeChanged",
        mode: normalized,
        source: "user",
      });
      return;
    }
    if (this.control) {
      await this.control
        .publish(runId, { action: "setMode", mode: normalized })
        .catch(() => {});
    } else {
      await this.store.setMode(runId, normalized);
    }
  }

  /**
   * Delivers the editor's outcome for a compile the run asked it to do. Local
   * first, broadcast only if not ours. An id that is no longer pending (a
   * replayed request, a second tab) is ignored.
   */
  async submitCompileResult(runId, { id, outcome }) {
    const settle = this.activeRuns.get(runId)?.compileResolvers?.get(id);
    if (settle) {
      settle(sanitizeCompileOutcome(outcome));
      return;
    }
    if (this.control) {
      await this.control
        .publish(runId, { action: "compile", id, outcome })
        .catch(() => {});
    }
  }

  /** Handles a command received from the control channel. NEVER re-broadcasts. */
  onCommand({ runId, action, decision, id, outcome, mode, message }) {
    if (action === "closeRequests") {
      for (const id of this.activeRuns.keys()) void this.stopLocalRun(id);
      return;
    }
    if (action === "stop") {
      void this.stopLocalRun(runId).catch(() => {});
      return;
    }
    if (action === "message") {
      const active = this.activeRuns.get(runId);
      if (
        active?.queuedMessages &&
        active.acceptsMessages &&
        active.queuedMessages.length < MAX_QUEUED_MESSAGES
      ) {
        active.queuedMessages.push(
          toQueuedMessage(message, active.queuedMessages.length),
        );
      }
      return;
    }
    if (action === "sendNow") {
      const active = this.activeRuns.get(runId);
      if (active?.queuedMessages?.some((m) => m.id === id)) {
        active.interruptStep?.();
      }
      return;
    }
    if (action === "unqueue") {
      const queue = this.activeRuns.get(runId)?.queuedMessages;
      const index = queue ? queue.findIndex((m) => m.id === id) : -1;
      if (index !== -1) queue.splice(index, 1);
      return;
    }
    if (action === "compile") {
      this.activeRuns.get(runId)?.compileResolvers?.get(id)?.(
        sanitizeCompileOutcome(outcome),
      );
      return;
    }
    if (action === "setMode") {
      const active = this.activeRuns.get(runId);
      if (active && active.source !== "suggest-fix") {
        // Every mode check reads this value, so it is never taken unchecked
        const normalized = normalizeMode(mode);
        active.mode = normalized;
        active.modeNotice = normalized;
        void this.store.setMode(runId, normalized).catch(() => {});
        void this.store
          .appendEvent(runId, {
            type: "modeChanged",
            mode: normalized,
            source: "user",
          })
          .catch(() => {});
      }
      return;
    }
    if (action === "approve") {
      // Resolve locally only. Do not call approveEdit — it would re-publish
      // when this instance does not own the run, which is the normal case for
      // a broadcast, and loop.
      const active = this.activeRuns.get(runId);
      if (active?.approvalResolver?.resolve) {
        if (!isDecisionForPending(active.approvalResolver, decision)) return;
        active.approvalResolver.resolve(decision);
      }
    }
  }
}

export default new AiAssistRunManager();
