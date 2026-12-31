import HoverHint from "@/shared/components/hover-hint";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useProjectContext } from "@/shared/context/project-context";
import AgentPanelHeader from "./agent-panel-header";
import AiConsentNotice from "../ai-consent-notice";
import "../../../../../stylesheets/ai-assist.scss";
import OLButton from "@/shared/components/ol/ol-button";
import OLTooltip from "@/shared/components/ol/ol-tooltip";
import useEventListener from "@/shared/hooks/use-event-listener";
import { ArrowDown, NotePencil, SidebarSimple } from "@phosphor-icons/react";
import { TranscriptEntry, prepareTranscriptForRetry } from "../../agent/agent-messages";
import { ChatImage } from "../../providers/types";
import { canOfferTryWithFast } from "../../providers/model-fallback";
import { describeRequestFailure } from "../../providers/request-failure";
import { RequestFailureActions } from "../retry-status";
import { hasConsented, resolveChatModel } from "../../provider-store";
import { AgentMode, MODE_LABELS } from "../../agent/agent-mode";
import { gatherSlashContext } from "../../agent/slash-commands/gather";
import { renderCommandBlock } from "../../agent/slash-commands/render";
import { slashCommandById } from "../../agent/slash-commands/catalog";
import { SlashCommandInvocation } from "../../agent/slash-commands/types";
import { SelectionScope } from "../../agent/starters/selection-types";
import { ProjectFile, ProjectHandle } from "../../agent/project-handle";
import { PdfSelectionAction } from "../../pdf/pdf-selection-action";
import { usePdfContext } from "../../pdf/use-pdf-context";
import { suggestCaptureTitle } from "../../pdf/crop";
import {
  PdfTurnContextSnapshot,
  takePdfTurnContext,
  usePdfTurnContext,
} from "../../pdf/turn-context";
import {
  formatToday,
  renderEnvelope,
} from "../../agent/context/project-context";
import {
  Attachment,
  AttachmentRef,
  ContextSnapshot,
} from "../../agent/context/types";
import { resolveAttachments } from "../../agent/context/attachments";
import {
  clearConversation,
  loadConversation,
  storedFailure,
  withoutFailure,
  mergeStoredTranscript,
  saveConversation,
} from "../../agent/conversation-store";
import {
  ChatSummary,
  deleteChat,
  fetchChat,
  getActiveChatId,
  getStoredChatMode,
  getStoredChatModel,
  getStoredChatSearch,
  setStoredChatSearch,
  setStoredChatModel,
  newChatId,
  renameChat,
  saveChat,
  setActiveChatId,
  setStoredChatMode,
} from "../../agent/chat-history-client";
import { usePermissionsContext } from "@/features/ide-react/context/permissions-context";
import { removeUnscopedChatStorage } from "../../agent/user-storage";
import { ChatHistoryMenu } from "./chat-history-menu";
import { AgentMessageView } from "./agent-message";
import { RewindDialog, RewindChoice } from "./rewind-dialog";
import { executeRewind, forkCheckpoints } from "../../agent/rewind-client";
import { collectWebSources, WebSources } from "../../agent/web-sources";
import { AgentEmptyState, PickedStarter } from "./agent-empty-state";
import {
  AgentComposer,
  AttachedSelection,
  isSameSelection,
} from "./agent-composer";
import { AgentStatusLine } from "./agent-status-line";
import {
  takePendingHandoff,
  CHAT_HANDOFF_EVENT,
} from "../../agent/chat-handoff";
import { setChatBusy } from "../../agent/chat-activity";
import { useStickToBottom } from "../../hooks/use-stick-to-bottom";
import { useAgentRun } from "../../hooks/use-agent-run";
import {
  AgentState,
  countTrailingPendingUserEntries,
  emptyAgentState,
} from "../../agent/agent-state";
import withErrorBoundary from "@/infrastructure/error-boundary";
import type { FallbackProps } from "react-error-boundary";
import {
  getDetachedRuns,
  getStoredActiveRunId,
  getStoredActiveRunStartedAt,
  setDetachedRun,
  setStoredActiveRunId,
  stopBackgroundRun,
  takeDetachedRun,
} from "../../agent/background/background-run-client";
import {
  followDetachedRun,
  stopFollowingRun,
  takeFollowedRun,
} from "../../agent/background/detached-run-follower";
import { useAiDock, DockPosition } from "../../hooks/use-ai-dock";
import { useEditorThemeStyles } from "../../hooks/use-editor-theme-styles";
import { StreamCatchUpContext } from "../../hooks/use-stream-reveal";
import { useContextUsage } from "../../hooks/use-context-usage";
import { LocalSlashCommandId } from "../../agent/slash-commands/local";
import { compactStatusLabel } from "./compact-boundary";
import {
  AUTO_COMPACT_SETTINGS,
  type CompactOutcome,
  countUserTurns,
  isCompactError,
  shouldAutoCompact,
  userTurnsSinceAutoCompact,
  userTurnsSinceBoundary,
} from "../../agent/context/compaction";
import { latestCompactIndex } from "../../agent/agent-messages";
import AiCreditsExhaustedNotice from "../ai-credits-exhausted-notice";

/** The PDF fields of the envelope: what the viewer shows and what the user picked in it. */

function pdfEnvelopeFields(
  handle: ProjectHandle,
  pdfContext: PdfTurnContextSnapshot | null | undefined,
): Partial<ContextSnapshot> {
  const fields: Partial<ContextSnapshot> = {
    pdfViewer: handle.pdfViewer?.() ?? null,
  };
  if (pdfContext?.selections.length) {
    fields.pdfSelections = pdfContext.selections;
  }
  if (pdfContext?.areas.length) fields.pdfAreas = pdfContext.areas;
  return fields;
}

type UserEntry = Extract<TranscriptEntry, { role: "user" }>;

function usableChatTitle(title?: string | null): title is string {
  return Boolean(title && title !== "New chat" && title !== "Untitled chat");
}

function hasFailedFiles(
  err: unknown,
): err is { data: { failedFiles: { path: string }[] } } {
  const files = (err as { data?: { failedFiles?: unknown } })?.data?.failedFiles;
  return Array.isArray(files) && files.length > 0;
}

export async function buildUserEntry({
  handle,
  transcript,
  text,
  attachments = [],
  attachedSelection,
  extraContext,
  mode,
  command,
  pdfContext,
  images,
}: {
  handle: ProjectHandle;
  transcript: TranscriptEntry[];
  text: string;
  attachments?: Attachment[];
  attachedSelection?: {
    path: string;
    from: number;
    to: number;
    text: string;
    ranges?: Array<{
      from: number;
      to: number;
      text: string;
      scope?: SelectionScope;
    }>;
  } | null;
  /**
   * Context handed over from another panel, appended after the envelope.
   * Kept separate from `attachments` because it is not something the user
   * pinned — the transcript must not render a chip for it.
   */
  extraContext?: string;
  /** The composer's mode, frozen into the envelope. */
  mode?: AgentMode;
  /** The slash command the message was sent with, if any. */
  command?: SlashCommandInvocation;
  /** What the user pointed at in the PDF for this message, taken at send. */
  pdfContext?: PdfTurnContextSnapshot | null;
  /** Attached images (e.g. pasted or uploaded photos). */
  images?: ChatImage[];
}): Promise<Extract<TranscriptEntry, { role: "user" }>> {
  const id = `u${transcript.length}`;
  const lastUser = [...transcript]
    .reverse()
    .find((entry): entry is UserEntry => entry.role === "user");
  // The envelope is a delta on the turn before it, unless a compact boundary
  // lies between: the model no longer sees that turn, so this one is full
  const boundary = latestCompactIndex(transcript);
  const previousUser =
    lastUser && transcript.indexOf(lastUser) > boundary ? lastUser : undefined;
  // Turns keep counting across a boundary, so "unchanged since turn N" stays unique
  const turn = (lastUser?.envelopeState?.turn ?? 0) + 1;

  const activeSel =
    attachedSelection !== undefined
      ? attachedSelection
      : handle.currentSelection();

  // The command block is rendered now and frozen with the envelope, so a
  // rebuilt transcript sends the same bytes. Gathering is best-effort.
  const definition = command ? slashCommandById(command.id) : undefined;
  const commandFields =
    command && definition
      ? {
          command,
          commandText: renderCommandBlock({
            command: definition,
            args: command.args,
            gathered: await gatherSlashContext({
              handle,
              command: definition,
              selection: activeSel,
            }),
          }),
        }
      : {};

  const allAttachments: Attachment[] = [...attachments];
  if (activeSel && activeSel.text) {
    if (activeSel.ranges && activeSel.ranges.length > 1) {
      for (let i = activeSel.ranges.length - 1; i >= 0; i--) {
        const range = activeSel.ranges[i];
        if (
          !allAttachments.some(
            (a) =>
              a.path === activeSel.path &&
              a.from === range.from &&
              a.to === range.to,
          )
        ) {
          allAttachments.unshift({
            path: activeSel.path,
            from: range.from,
            to: range.to,
            text: range.text,
          });
        }
      }
    } else if (
      !allAttachments.some(
        (a) =>
          a.path === activeSel.path &&
          a.from === activeSel.from &&
          a.to === activeSel.to,
      )
    ) {
      allAttachments.unshift({
        path: activeSel.path,
        from: activeSel.from,
        to: activeSel.to,
        text: activeSel.text,
      });
    }
  }

  try {
    const compile = handle.lastCompile();
    const index = await handle.index().catch(() => null);
    const snapshot: ContextSnapshot = {
      rootDocPath: handle.rootDocPath(),
      files: await handle.listFiles().catch(() => []),
      openFile: handle.openFile(),
      selection: activeSel
        ? {
            path: activeSel.path,
            from: activeSel.from,
            to: activeSel.to,
            text: activeSel.text,
            ...(activeSel.ranges && activeSel.ranges.length > 1
              ? {
                  ranges: activeSel.ranges.map((r) => ({
                    from: r.from,
                    to: r.to,
                    text: r.text,
                  })),
                }
              : {}),
          }
        : null,
      outline: index?.outline ?? null,
      today: formatToday(),
      ...(mode ? { mode: MODE_LABELS[mode] } : {}),
      ...pdfEnvelopeFields(handle, pdfContext),
      compile: compile
        ? {
            status: compile.status,
            errorCount: compile.errors.length,
            warningCount: compile.warnings.length,
          }
        : null,
    };

    const envelope = renderEnvelope({
      snapshot,
      attachments: allAttachments,
      turn,
      previous: previousUser?.envelopeState ?? null,
    });

    return {
      id,
      role: "user",
      text,
      contextText: extraContext
        ? `${envelope.text}\n${extraContext}`
        : envelope.text,
      envelopeState: envelope.state,
      attachments: allAttachments,
      ...commandFields,
      ...(images && images.length > 0 ? { images } : {}),
    };
  } catch {
    // A snapshot that will not load must not stop the user talking to the model.
    return {
      id,
      role: "user",
      text,
      ...(extraContext ? { contextText: extraContext } : {}),
      attachments: allAttachments,
      ...commandFields,
      ...(activeSel ? { selection: activeSel } : {}),
      ...(images && images.length > 0 ? { images } : {}),
    };
  }
}

/** The last reply with no prompt after it that has landed, or -1 */
function latestAssistantIndexOf(transcript: TranscriptEntry[]) {
  for (let i = transcript.length - 1; i >= 0; i--) {
    const entry = transcript[i];
    if (entry.role === "user" && !entry.pending) return -1;
    // A reply summarized away by a compaction cannot be redone
    if (entry.role === "compact") return -1;
    if (entry.role === "assistant") return i;
  }
  return -1;
}

function AgentPanelInner({
  dock: dockProp,
  onClose,
}: {
  dock?: DockPosition;
  onClose?: () => void;
} = {}) {
  const { t } = useTranslation();
  const { projectId } = useProjectContext();
  const { dock: storedDock, setDock, setIsRightOpen } = useAiDock();
  const { editorVars } = useEditorThemeStyles();
  const activeDock = dockProp ?? storedDock;

  const handleToggleDock = useCallback(() => {
    if (activeDock === "right") {
      setDock("left");
      setIsRightOpen(false);
      window.dispatchEvent(
        new CustomEvent("ui:select-rail-tab", {
          detail: { tab: "ai-assist", open: true },
        }),
      );
    } else {
      setDock("right");
      setIsRightOpen(true);
      window.dispatchEvent(
        new CustomEvent("ui:select-rail-tab", {
          detail: { tab: "file-tree", open: true },
        }),
      );
    }
  }, [activeDock, setDock, setIsRightOpen]);

  const { write: canEdit } = usePermissionsContext();
  useEffect(removeUnscopedChatStorage, []);
  const [chatId, setChatId] = useState(() => getActiveChatId(projectId));
  const [webSearchEnabled, setWebSearchEnabledState] = useState(() => getStoredChatSearch(projectId, chatId));
  const setWebSearchEnabled = useCallback((enabled: boolean) => {
    setWebSearchEnabledState(enabled);
    setStoredChatSearch(projectId, chatId, enabled);
  }, [projectId, chatId]);
  const [chatModel, setChatModel] = useState(() => getStoredChatModel(projectId, chatId));
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  // Chats started in this panel and not yet sent anything: the server has
  // no copy of them to fetch
  const unsavedChatIdsRef = useRef<Set<string>>(new Set());
  // Read from storage once, on mount: the hook only uses it to seed its state
  const [initialTranscript] = useState(() =>
    loadConversation(projectId, chatId),
  );
  // The last entry of the chat as it was opened, to tell a message left
  // without a reply by an earlier page from one that is only just being sent
  const [openedAtId, setOpenedAtId] = useState(
    () => initialTranscript.at(-1)?.id,
  );
  const [chatTitle, setChatTitle] = useState<string>("");
  const initialMode = useMemo(
    () => getStoredChatMode(projectId, chatId) || "manual",
    [projectId, chatId],
  );

  const {
    state,
    setState,
    setMode,
    modeUpdating,
    modeUpdateFailed,
    chatTitle: eventChatTitle,
    isTitleGenerated,
    handle,
    approvalContext,
    run,
    runDetached,
    catchingUp,
    stop,
    detach,
    attach,
    onDecision,
    queueMessage,
    unqueueMessage,
    sendQueuedNow,
    whenRunEnded,
    needsConsent,
    allowConsent,
  } = useAgentRun({
    cacheKey: projectId,
    initialTranscript,
    initialMode,
    chatId,
    chatModel,
  });

  // The PDF viewer's contributions (selection, double-click, boxes, highlights)
  usePdfContext();

  const liveTranscriptRef = useRef(state.transcript);
  liveTranscriptRef.current = state.transcript;
  // All the panel holds for the chat, handed on with its run when it is left
  const stateRef = useRef(state);
  stateRef.current = state;
  const lastEntry = state.transcript.at(-1);
  const unanswered =
    lastEntry?.role === "user" &&
    !lastEntry.pending &&
    lastEntry.id === openedAtId &&
    !state.running &&
    !state.stoppedByUser &&
    !needsConsent;
  const showConsent = needsConsent || (unanswered && !hasConsented());
  const shownError: AgentState["error"] =
    state.error ??
    (state.running || state.stoppedByUser
      ? null
      : storedFailure(state.transcript)) ??
    (unanswered && hasConsented()
      ? { code: "interrupted", message: "The message was not answered." }
      : null);
  const lastSavedRef = useRef({
    transcript: state.transcript,
    mode: state.mode,
  });

  const persistChat = useCallback(
    (transcript: TranscriptEntry[], mode: AgentMode) => {
      saveChat(
        projectId,
        chatId,
        transcript,
        mode,
        chatTitle || undefined,
      ).catch(() => {});
    },
    [projectId, chatId, chatTitle],
  );

  useEffect(() => {
    if (!chatId || unsavedChatIdsRef.current.has(chatId)) return;
    let active = true;
    fetchChat(projectId, chatId)
      .then((chat) => {
        if (!active || !chat) return;
        if (usableChatTitle(chat.title)) {
          setChatTitle(chat.title);
        }
        if (chat.mode && !stateRef.current.running) {
          void setMode(chat.mode);
          setStoredChatMode(projectId, chatId, chat.mode);
        }
        if (Array.isArray(chat.transcript) && chat.transcript.length > 0) {
          const currentTranscript = liveTranscriptRef.current;
          const merged = mergeStoredTranscript(
            currentTranscript,
            chat.transcript,
            { live: stateRef.current.running },
          );
          if (merged === currentTranscript) return;
          setState((curr) => ({
            ...curr,
            transcript: merged,
            chatTitle: chat.title || curr.chatTitle,
          }));
          lastSavedRef.current = {
            transcript: merged,
            mode: chat.mode || stateRef.current.mode,
          };
          saveConversation(projectId, chatId, merged);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [projectId, chatId, setMode, setState]);

  // Whether the next title change sweeps in over the old one: a freshly
  // generated title, or the title of a chat opened from history
  const [animateTitle, setAnimateTitle] = useState(false);

  useEffect(() => {
    if (eventChatTitle) {
      setChatTitle(eventChatTitle);
      setAnimateTitle(Boolean(isTitleGenerated));
    }
  }, [eventChatTitle, isTitleGenerated]);

  const [files, setFiles] = useState<ProjectFile[]>([]);
  // Stamped when a run begins so the status line can count from it;
  // persists across page reloads via getStoredActiveRunStartedAt.
  const [runStartedAt, setRunStartedAt] = useState<number | null>(() => {
    return getStoredActiveRunStartedAt(projectId);
  });
  // The line under a finished reply, saying how long it took: stamped on the
  // reply when its run ended, whether on screen or off it, so it is there
  // whenever the chat is opened again
  const completedRun = useMemo(() => {
    const last = state.transcript.at(-1);
    return last?.role === "assistant" && last.durationMs
      ? { durationMs: last.durationMs, word: last.statusWord }
      : null;
  }, [state.transcript]);

  const prevRunningRef = useRef(state.running);
  // Ids this session handed to a live run. A `pending` entry restored from
  // storage is not in here, so reopening the project never resends an old
  // message — only one this tab queued and watched fail can be revived.
  const queuedIdsRef = useRef<Set<string>>(new Set());
  // Sends go out one at a time, in the order they were typed. Each is built
  // against the turn before it (its envelope is a delta on that one) and
  // reaches the run in that order, so the transcript stores what the run is
  // sent, in the order it is sent, and the next run's rebuilt prefix reads the
  // provider's cache instead of missing it.
  const sendChainRef = useRef<Promise<void>>(Promise.resolve());
  // Tasks in that line. A message typed behind any of them is queued, and
  // goes to whichever run is live when its turn comes.
  const sendsInFlightRef = useRef(0);
  // Queued sends not yet handed to a run, and those taken back before they were
  const waitingIdsRef = useRef<Set<string>>(new Set());
  const takenBackIdsRef = useRef<Set<string>>(new Set());
  // Asked to be sent now before a run held them: sent now once one does
  const sendNowIdsRef = useRef<Set<string>>(new Set());
  // Moves on with the chat; a send still on its way leaves the new chat alone
  const chatEpochRef = useRef(0);
  // The chat each epoch was spent in, as it was left: a send still on its way
  // when its chat was left goes to that chat, not to the one now shown
  const leftChatsRef = useRef(
    new Map<
      number,
      { chatId: string; transcript: TranscriptEntry[]; mode: AgentMode }
    >(),
  );
  const runningRef = useRef(state.running);
  runningRef.current = state.running;
  const runStartedAtRef = useRef<number | null>(runStartedAt);
  runStartedAtRef.current = runStartedAt;
  // Time the run spent waiting on the user, left out of its duration
  const waitedMsRef = useRef(0);
  const waitStartRef = useRef<number | null>(null);
  const awaitingUser = Boolean(state.pendingApproval);
  useEffect(() => {
    if (awaitingUser) {
      waitStartRef.current ??= Date.now();
    } else if (waitStartRef.current !== null) {
      waitedMsRef.current += Date.now() - waitStartRef.current;
      waitStartRef.current = null;
    }
  }, [awaitingUser]);
  const activeWordRef = useRef<string | null>(null);
  const handleWordChange = useCallback((word: string) => {
    activeWordRef.current = word;
  }, []);

  useEffect(() => {
    if (state.running) {
      if (runStartedAtRef.current === null) waitedMsRef.current = 0;
      setRunStartedAt((current) => current ?? Date.now());
    } else if (prevRunningRef.current && !state.running) {
      if (
        !state.stoppedByUser &&
        !state.error &&
        !state.pendingApproval &&
        runStartedAtRef.current
      ) {
        const duration = Math.max(
          1000,
          Date.now() - runStartedAtRef.current - waitedMsRef.current,
        );
        const word = activeWordRef.current || undefined;
        setState((curr) => {
          const last = curr.transcript.at(-1);
          if (last && last.role === "assistant") {
            return {
              ...curr,
              transcript: [
                ...curr.transcript.slice(0, -1),
                { ...last, durationMs: duration, statusWord: word },
              ],
            };
          }
          return curr;
        });
      }
      setRunStartedAt(null);
    }
    prevRunningRef.current = state.running;
  }, [
    state.running,
    state.stoppedByUser,
    state.error,
    state.pendingApproval,
    setState,
  ]);
  const transcriptRef = useRef<HTMLDivElement>(null);

  const {
    onScroll: onTranscriptScroll,
    isAtBottom,
    scrollToBottom,
  } = useStickToBottom(transcriptRef);

  // The entry the run is streaming into: the last one, or the one above the
  // messages still queued after it
  const liveEntryIndex = state.running
    ? state.transcript.length -
      1 -
      countTrailingPendingUserEntries(state.transcript)
    : -1;

  // A user turn is read once anything but a queued message follows it
  const lastReadIndex =
    state.transcript.length -
    1 -
    countTrailingPendingUserEntries(state.transcript);

  const promptHistory = useMemo(
    () =>
      state.transcript
        .flatMap((entry) =>
          entry.role === "user" && entry.text?.trim() ? [entry.text.trim()] : [],
        ),
    [state.transcript],
  );

  // The transcript changes on every streamed token; the sources rarely do.
  // Keeping the same Map until they change stops every message re-rendering
  // its Markdown for each token.
  const webSourcesRef = useRef<WebSources>(new Map());
  const webSources = useMemo(() => {
    const next = collectWebSources(state.transcript);
    const prev = webSourcesRef.current;
    const unchanged =
      next.size === prev.size &&
      [...next].every(
        ([n, source]) =>
          prev.get(n)?.url === source.url &&
          prev.get(n)?.title === source.title,
      );
    if (!unchanged) webSourcesRef.current = next;
    return webSourcesRef.current;
  }, [state.transcript]);

  // A reply streaming in changes the transcript on every token, and each save
  // serialises the whole chat. The live run keeps its own copy on the server
  // and a chat switch saves the live transcript, so the copy here is written
  // once the run settles.
  useEffect(() => {
    if (state.running) return;
    saveConversation(projectId, chatId, state.transcript);
  }, [projectId, chatId, state.transcript, state.running]);

  // Mirror the conversation to a JSON file on the server once a run settles or mode changes.
  // The ref skips re-saving a chat that was just opened from history, which
  // would otherwise bump its timestamp without any change.
  const lastRunningChat = useRef<string | null>(null);
  useEffect(() => {
    const justFinished = lastRunningChat.current === chatId;
    lastRunningChat.current = state.running ? chatId : null;
    if (state.running || state.transcript.length === 0) return;
    if (
      lastSavedRef.current.transcript === state.transcript &&
      lastSavedRef.current.mode === state.mode
    ) {
      return;
    }
    const transcript = state.transcript;
    const mode = state.mode;
    const save = () => {
      lastSavedRef.current = { transcript, mode };
      persistChat(transcript, mode);
    };
    // A follow-up can cancel a pending debounce. Start saving the finished
    // reply now; keep debouncing ordinary idle edits as before.
    if (justFinished) {
      save();
      return;
    }
    const timer = window.setTimeout(save, 800);
    return () => window.clearTimeout(timer);
  }, [
    persistChat,
    state.running,
    state.transcript,
    state.mode,
  ]);

  useEffect(() => {
    setStoredChatMode(projectId, chatId, state.mode);
  }, [projectId, chatId, state.mode]);

  useEffect(() => {
    let mounted = true;
    handle
      .listFiles()
      .then((loaded) => {
        if (mounted) setFiles(loaded);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [handle, state.running]);

  const [attachments, setAttachments] = useState<AttachmentRef[]>([]);
  const [attachedSelection, setAttachedSelection] =
    useState<AttachedSelection | null>(null);
  const dismissedSelectionRef = useRef<AttachedSelection | null>(null);

  const handleSetAttachedSelection = useCallback(
    (action: React.SetStateAction<AttachedSelection | null>) => {
      setAttachedSelection((prev) => {
        const next = typeof action === "function" ? action(prev) : action;
        if (next === null) {
          if (prev !== null) {
            dismissedSelectionRef.current = prev;
          }
        } else {
          dismissedSelectionRef.current = null;
        }
        return next;
      });
    },
    [],
  );

  const handleSelectionChanged = useCallback((event: Event) => {
    const detail = (event as CustomEvent<AttachedSelection | null>).detail;
    if (detail && detail.text) {
      if (
        dismissedSelectionRef.current &&
        isSameSelection(detail, dismissedSelectionRef.current)
      ) {
        return;
      }
      dismissedSelectionRef.current = null;
      setAttachedSelection(detail);
    } else {
      dismissedSelectionRef.current = null;
      setAttachedSelection(null);
    }
  }, []);

  useEventListener("aiAssist:selectionChanged", handleSelectionChanged);

  // Esc cancels a PDF box being drawn (in the composer) before it stops a run
  const { boxSelecting } = usePdfTurnContext();
  useEventListener(
    "keydown",
    useCallback(
      (event: Event) => {
        const keyboardEvent = event as KeyboardEvent;
        if (
          keyboardEvent.key === "Escape" &&
          // Not the Esc that closed a menu, popover or dialog
          !keyboardEvent.defaultPrevented &&
          state.running &&
          !boxSelecting
        ) {
          keyboardEvent.preventDefault();
          keyboardEvent.stopPropagation();
          void stop();
        }
      },
      [state.running, stop, boxSelecting],
    ),
  );

  const enqueueSend = useCallback((task: () => Promise<void>) => {
    // Each chat has a line of its own, started afresh when the chat is left:
    // a send still on its way in the chat left never holds up, or queues, the
    // first message of the next one
    const epoch = chatEpochRef.current;
    sendsInFlightRef.current += 1;
    const next = sendChainRef.current
      .then(task)
      .catch(() => {})
      .finally(() => {
        if (chatEpochRef.current === epoch) sendsInFlightRef.current -= 1;
      });
    sendChainRef.current = next;
    return next;
  }, []);

  // Applied to the ref at once as well, so the next send in the line builds
  // against it before React has rendered it
  const updateTranscript = useCallback(
    (update: (transcript: TranscriptEntry[]) => TranscriptEntry[]) => {
      liveTranscriptRef.current = update(liveTranscriptRef.current);
      setState((current) => ({
        ...current,
        transcript: update(current.transcript),
      }));
    },
    [setState],
  );

  /**
   * Starts a run on the transcript together with the messages no run has
   * read: `ids`, and any a run took but ended without reading. Sends still
   * waiting their turn stay queued behind it. A `pending` entry that is
   * neither was left by an earlier session and is dropped, as before.
   */
  const startRunWith = useCallback(
    async (
      ids: string[] = [],
      overrides: { modelOverride?: "fast" | "advanced" } = {},
    ) => {
      const epoch = chatEpochRef.current;
      const wasStopped = stateRef.current.stoppedByUser;
      // A run still stopping is followed to its end first: the transcript
      // read below is what the new run is rebuilt from, and has to hold
      // everything the stopped run sent the provider
      await whenRunEnded();
      // The chat was left meanwhile: what it holds was saved as it was left
      if (chatEpochRef.current !== epoch) return;
      const include = new Set([...ids, ...queuedIdsRef.current]);
      queuedIdsRef.current.clear();
      const next = liveTranscriptRef.current.flatMap((entry) => {
        if (entry.role !== "user" || !entry.pending) return [entry];
        if (include.has(entry.id)) {
          const { pending: _pending, ...unqueued } = entry;
          return [unqueued];
        }
        return waitingIdsRef.current.has(entry.id) ? [entry] : [];
      });
      const prepared = overrides.modelOverride ? prepareTranscriptForRetry(next) : next;
      if (
        chatId &&
        prepared.some((e) => e.role === "assistant" || e.role === "compact") &&
        lastSavedRef.current.transcript !== prepared
      ) {
        lastSavedRef.current = { transcript: prepared, mode: stateRef.current.mode };
        await saveChat(
          projectId,
          chatId,
          prepared,
          stateRef.current.mode,
          chatTitle || undefined,
        ).catch(() => {});
        if (chatEpochRef.current !== epoch) return;
      }
      // Stopped before there was a run to stop
      if (!wasStopped && stateRef.current.stoppedByUser) return;
      await run(prepared, overrides);
    },
    [run, whenRunEnded, chatId, projectId, chatTitle],
  );

  // A compaction under way, from the moment it is asked for until its run has
  // ended. The server would take a message sent into it as part of the chat,
  // so sends wait (auto) or are refused (composer) meanwhile.
  const compactingRef = useRef(false);
  const [compactBusy, setCompactBusy] = useState(false);
  const setCompacting = useCallback((on: boolean) => {
    compactingRef.current = on;
    setCompactBusy(on);
  }, []);
  // Settled by the effect below once the compaction's run has ended
  const compactWaiterRef = useRef<{
    before: Set<string>;
    /** The run has been seen going, so its end can be told from its start */
    seenRunning: boolean;
    resolve: (outcome: CompactOutcome) => void;
  } | null>(null);
  // Per chat, this session: automatic compactions failed in a row (circuit
  // breaker) and the user turn count at the last automatic attempt (thrash guard)
  const autoCompactRef = useRef(
    new Map<string, { failures: number; atUserTurns: number | null }>(),
  );
  // "Nothing to compact yet": shown as information, never as an error
  const [compactNotice, setCompactNotice] = useState<string | null>(null);
  const contextUsage = useContextUsage(state.transcript, chatModel);
  const hasProvider = contextUsage !== null;
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;

  useEffect(() => {
    const waiter = compactWaiterRef.current;
    if (!waiter) return;
    if (state.running) {
      waiter.seenRunning = true;
      return;
    }
    if (!waiter.seenRunning) return;
    compactWaiterRef.current = null;
    const added = state.transcript.some(
      (entry) => entry.role === "compact" && !waiter.before.has(entry.id),
    );
    waiter.resolve(
      added
        ? "done"
        : state.error?.code === "compactNothing"
          ? "nothing"
          : state.stoppedByUser
            ? "stopped"
            : "failed",
    );
  }, [state.running, state.transcript, state.error, state.stoppedByUser]);

  /**
   * Compacts the chat on screen through the run machinery and waits for the
   * run to end. Called from inside the send line only, so it never races a
   * send. The server appends and saves the boundary; the reducer mirrors it.
   */
  const runCompaction = useCallback(
    async ({
      trigger,
      instructions,
    }: {
      trigger: "manual" | "auto";
      instructions?: string;
    }): Promise<CompactOutcome> => {
      const epoch = chatEpochRef.current;
      await whenRunEnded();
      if (chatEpochRef.current !== epoch) return "failed";
      const before = liveTranscriptRef.current;
      setCompacting(true);
      setCompactNotice(null);
      try {
        const done = new Promise<CompactOutcome>((resolve) => {
          compactWaiterRef.current = {
            before: new Set(before.map((entry) => entry.id)),
            seenRunning: runningRef.current,
            resolve,
          };
        });
        const started = await run(before, {
          compact: { trigger, ...(instructions ? { instructions } : {}) },
        });
        if (!started) {
          compactWaiterRef.current = null;
          return "failed";
        }
        const outcome = await done;
        if (outcome === "nothing" && chatEpochRef.current === epoch) {
          // Not an error: there is just nothing to gain yet
          setState((current) =>
            current.error?.code === "compactNothing"
              ? { ...current, error: null }
              : current,
          );
          setCompactNotice(
            t(
              "ai_assist_compact_nothing",
              "Nothing to compact yet: the conversation would not get shorter.",
            ),
          );
        }
        return outcome;
      } finally {
        if (chatEpochRef.current === epoch) setCompacting(false);
      }
    },
    [run, whenRunEnded, setCompacting, setState, t],
  );

  /**
   * Records an automatic attempt for the circuit breaker and thrash guard.
   * A server auto compaction (mid-run) is not recorded here; the transcript's
   * boundary is read for it in `wantsAutoCompact`.
   */
  const recordAutoCompact = useCallback(
    (chat: string, outcome: CompactOutcome, userTurns: number) => {
      const current = autoCompactRef.current.get(chat) ?? {
        failures: 0,
        atUserTurns: null,
      };
      autoCompactRef.current.set(chat, {
        failures:
          outcome === "failed"
            ? current.failures + 1
            : outcome === "stopped"
              ? current.failures
              : 0,
        atUserTurns: outcome === "stopped" ? current.atUserTurns : userTurns,
      });
    },
    [],
  );

  /** Whether a send now should compact the chat first (spec: auto-compact). */
  const wantsAutoCompact = useCallback(() => {
    const usage = contextUsageRef.current;
    if (!usage) return false;
    const transcript = liveTranscriptRef.current;
    const memory = autoCompactRef.current.get(chatIdRef.current);
    const userTurns = countUserTurns(transcript);
    // The thrash guard counts this session's attempts and the server's
    // automatic boundaries, whichever came last
    const sinceAttempt =
      memory?.atUserTurns == null ? null : userTurns - memory.atUserTurns;
    const sinceServer = userTurnsSinceAutoCompact(transcript);
    const sinceLast = [sinceAttempt, sinceServer].filter(
      (turns): turns is number => turns !== null,
    );
    return shouldAutoCompact(AUTO_COMPACT_SETTINGS, {
      usedTokens: usage.usedTokens,
      autoCompactAt: usage.thresholds.autoCompactAt,
      userTurnsSinceBoundary: userTurnsSinceBoundary(transcript),
      consecutiveFailures: memory?.failures ?? 0,
      userTurnsSincePreviousAuto:
        sinceLast.length > 0 ? Math.min(...sinceLast) : null,
    }).compact;
  }, []);

  // Builds the user entry from scratch and sends it. Shared by `onSend` and
  // the compile-log handoff, so every prompt takes the same path.
  const sendPrompt = useCallback(
    ({
      text,
      attachments: attachmentRefs = [],
      attachedSelection: selectionRef,
      extraContext,
      prompt,
      command,
      pdfContext,
      images,
    }: {
      text: string;
      attachments?: AttachmentRef[];
      attachedSelection?: AttachedSelection | null;
      extraContext?: string;
      /** The prompt `text` is only the label of (see UserEntry.prompt). */
      prompt?: string;
      command?: SlashCommandInvocation;
      pdfContext?: PdfTurnContextSnapshot | null;
      images?: ChatImage[];
    }) => {
      // Instantly show user entry in transcript so chat feels immediate and never hangs/freezes
      const initialAttachments: Attachment[] = [
        ...attachmentRefs.map((r) => ({ path: r.path, text: null })),
        ...(selectionRef
          ? [
              {
                path: selectionRef.path,
                from: selectionRef.from,
                to: selectionRef.to,
                text: selectionRef.text,
              },
            ]
          : []),
      ];
      // While a run is going, or sends ahead of this one are still on their
      // way, this does not start a second run. It is shown as queued and handed
      // to the run in flight, which reads it as soon as its current tool calls
      // finish, or once its reply ends, as Claude Code does.
      // Nothing goes into a compaction's run: the composer refuses, and a
      // handoff arriving meanwhile is dropped rather than read as chat
      if (compactingRef.current) return Promise.resolve();
      setCompactNotice(null);
      // A chat close to its budget is compacted first; the message waits,
      // shown as queued, and is sent after the boundary with a full envelope
      const autoCompact =
        !state.running && sendsInFlightRef.current === 0 && wantsAutoCompact();
      if (autoCompact) setCompacting(true);
      const queueing =
        state.running || sendsInFlightRef.current > 0 || autoCompact;
      const entryId = queueing
        ? `q${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        : `u${liveTranscriptRef.current.length}`;
      const optimisticEntry: TranscriptEntry = {
        id: entryId,
        role: "user",
        text,
        webSearchEnabled,
        createdAt: Date.now(),
        attachments: initialAttachments,
        ...(prompt ? { prompt } : {}),
        ...(command ? { command } : {}),
        ...(images && images.length > 0 ? { images } : {}),
        // Kept for the chips of the sent message; the model reads them
        // from the envelope
        ...(pdfContext?.selections.length
          ? { pdfSelections: pdfContext.selections }
          : {}),
        ...(queueing ? { pending: true } : {}),
      };
      const epoch = chatEpochRef.current;
      const takenBack = () => takenBackIdsRef.current.has(entryId);
      const chatLeft = () => chatEpochRef.current !== epoch;
      const abandoned = () => takenBack() || chatLeft();
      if (queueing) waitingIdsRef.current.add(entryId);

      // A new message: the failure the chat ended on no longer stands
      updateTranscript((transcript) => [
        ...withoutFailure(transcript),
        optimisticEntry,
      ]);
      setState((current) => ({
        ...current,
        running: true,
        stoppedByUser: false,
        error: null,
      }));
      // Sending from anywhere in the history jumps to the latest point and
      // follows the reply, as the ↓ button does. Instant rather than smooth: a
      // smooth scroll's own scroll events would switch following back off
      // before it reached the new message.
      scrollToBottom({ smooth: false });

      return enqueueSend(async () => {
        try {
          if (autoCompact) {
            if (chatLeft()) return;
            const chat = chatIdRef.current;
            const userTurns = countUserTurns(liveTranscriptRef.current);
            const outcome = await runCompaction({ trigger: "auto" });
            recordAutoCompact(chat, outcome, userTurns);
            if (chatLeft()) return;
            // Stopped: the message is not sent either, as with a stopped run
            if (outcome === "stopped") {
              waitingIdsRef.current.delete(entryId);
              updateTranscript((transcript) =>
                transcript.filter((entry) => entry.id !== entryId),
              );
              setRestoredDraft({ text: prompt ?? text, command });
              setWebSearchEnabled(optimisticEntry.webSearchEnabled ?? true);
              return;
            }
            // A failed automatic compaction leaves the trim to the budget
            if (outcome === "failed") {
              setState((current) => ({ ...current, error: null }));
            }
            if (takenBack()) {
              setState((current) => ({ ...current, running: false }));
              return;
            }
            setState((current) => ({ ...current, running: true }));
          }
          if (takenBack()) return;
          // A message queued behind a run of a chat since left stays saved in
          // that chat; only one that would have started a run still goes
          if (chatLeft() && (queueing || !leftChatsRef.current.has(epoch))) {
            return;
          }
          let attachmentsResolved: Attachment[] = [];
          try {
            attachmentsResolved = await resolveAttachments(
              attachmentRefs,
              handle,
            );
          } catch {
            // Never fail prompt send if attachment resolution fails
            attachmentsResolved = attachmentRefs.map((r) => ({
              path: r.path,
              text: null,
            }));
          }
          // Against the turns before it, the queued ones included, so the
          // envelope is a delta on the one sent just before
          const live = chatLeft()
            ? (leftChatsRef.current.get(epoch)?.transcript ?? [])
            : liveTranscriptRef.current;
          const position = live.findIndex((entry) => entry.id === entryId);
          const built = await buildUserEntry({
            handle,
            transcript: position === -1 ? live : live.slice(0, position),
            text,
            attachments: attachmentsResolved,
            attachedSelection: selectionRef,
            extraContext: extraContext ?? prompt,
            mode: state.mode,
            command,
            pdfContext,
            images,
          });
          if (takenBack()) return;
          const userEntry: TranscriptEntry = {
            ...built,
            ...(prompt ? { prompt } : {}),
            ...(pdfContext?.selections.length
              ? { pdfSelections: pdfContext.selections }
              : {}),
            webSearchEnabled: optimisticEntry.webSearchEnabled,
            id: entryId,
            createdAt: optimisticEntry.createdAt ?? Date.now(),
          };
          if (chatLeft()) {
            // Its chat was left while the message was being prepared. It is
            // sent all the same, to a run of that chat's own going on in
            // parallel with the chat now on screen.
            const left = leftChatsRef.current.get(epoch);
            if (queueing || !left) return;
            const transcript = left.transcript.map((entry) =>
              entry.id === entryId ? userEntry : entry,
            );
            saveConversation(projectId, left.chatId, transcript);
            await runDetached(left.chatId, transcript, left.mode);
            return;
          }
          // The transcript keeps what the run is sent, envelope and all, so a
          // later run rebuilds the same bytes
          updateTranscript((transcript) =>
            transcript.map((entry) =>
              entry.id === entryId
                ? {
                    ...userEntry,
                    ...(entry.role === "user" && entry.pending
                      ? { pending: true }
                      : {}),
                  }
                : entry,
            ),
          );

          if (queueing) {
            if (await queueMessage(userEntry)) {
              // Taken back while it was on its way: ask the run for it back
              if (takenBackIdsRef.current.has(entryId)) {
                void unqueueMessage(entryId);
              } else if (chatEpochRef.current === epoch) {
                // The run's `userMessage` event clears `pending` once it has
                // actually read it
                queuedIdsRef.current.add(entryId);
                if (sendNowIdsRef.current.has(entryId)) {
                  void sendQueuedNow(entryId);
                }
              }
              return;
            }
            // No run took it: the one going was finishing. Let its last
            // events land, so its reply is whole before the next run starts.
            await whenRunEnded();
            if (abandoned()) return;
          }
          // Stopped while the message was being prepared
          if (!queueing && stateRef.current.stoppedByUser) return;
          await startRunWith([entryId]);
        } catch (err: unknown) {
          if (chatEpochRef.current !== epoch) return;
          setState((current) => ({
            ...current,
            running: false,
            error: {
              code: "runFailed",
              message:
                err instanceof Error ? err.message : "Failed to prepare prompt",
            },
          }));
        } finally {
          waitingIdsRef.current.delete(entryId);
          takenBackIdsRef.current.delete(entryId);
          sendNowIdsRef.current.delete(entryId);
        }
      });
    },
    [
      webSearchEnabled,
      setWebSearchEnabled,
      handle,
      state.running,
      state.mode,
      enqueueSend,
      updateTranscript,
      queueMessage,
      unqueueMessage,
      sendQueuedNow,
      whenRunEnded,
      startRunWith,
      setState,
      scrollToBottom,
      projectId,
      runDetached,
      wantsAutoCompact,
      setCompacting,
      runCompaction,
      recordAutoCompact,
    ],
  );

  const onSend = useCallback(
    (
      text: string,
      attachmentRefs?: AttachmentRef[],
      selection?: AttachedSelection | null,
      command?: SlashCommandInvocation,
      images?: ChatImage[],
      prompt?: string,
    ) => {
      if (!hasProvider) {
        return;
      }

      // If attachments/selection not explicitly provided (e.g. clicked from a suggestion),
      // bundle the user's @mention files and highlighted text together!
      const finalAttachments =
        attachmentRefs !== undefined ? attachmentRefs : attachments;
      const finalSelection =
        selection !== undefined ? selection : attachedSelection;

      // What the user pointed at in the PDF goes with this message only. A
      // boxed area is also sent as a picture, so the model sees what was boxed.
      // Each crop follows the message's own images, and its area says which
      // image it is, so the model can tell several boxes apart
      const taken = takePdfTurnContext();
      const allImages = [...(images ?? [])];
      const areas = taken.areas.map((area) => {
        if (!area.image) return area;
        const imgWithName: ChatImage = {
          ...area.image,
          name:
            area.image.name ||
            suggestCaptureTitle({
              page: area.page,
              mediaType: area.image.mediaType,
            }),
        };
        allImages.push(imgWithName);
        return { ...area, image: imgWithName, imageIndex: allImages.length };
      });
      const pdfContext = { ...taken, areas };

      void sendPrompt({
        text,
        attachments: finalAttachments,
        attachedSelection: finalSelection,
        prompt,
        command,
        pdfContext,
        images: allImages.length > 0 ? allImages : undefined,
      });

      // Clear composer attachments and selection after sending
      setAttachments([]);
      setAttachedSelection(null);
    },
    [attachments, attachedSelection, hasProvider, sendPrompt],
  );

  /**
   * Sends on the messages a run took but ended without reading: it was
   * stopped, it failed, or a message slipped past a run on another server
   * instance as it finished. As in Claude Code, stopping a run sends what was
   * queued next. Through the send line, so it cannot race a send on its way.
   */
  useEffect(() => {
    if (state.running) return;
    const unread = () =>
      liveTranscriptRef.current.some(
        (entry) =>
          entry.role === "user" &&
          entry.pending &&
          queuedIdsRef.current.has(entry.id),
      );
    if (!unread()) return;
    void enqueueSend(async () => {
      // A send ahead of this one may have started a run that took them
      if (runningRef.current || !unread()) return;
      await startRunWith();
    });
  }, [state.running, enqueueSend, startRunWith]);

  // The chat's context window usage: the composer's meter and the /context dashboard
  const [contextOpen, setContextOpen] = useState(false);

  /**
   * `/compact [instructions]` and the error card's "Compact and continue".
   * Through the send line, so it cannot race a send; refused while a run,
   * an approval or a queued message is live (the composer says so).
   */
  const compactChat = useCallback(
    ({
      trigger = "manual",
      instructions,
    }: { trigger?: "manual" | "auto"; instructions?: string } = {}) => {
      if (
        runningRef.current ||
        compactingRef.current ||
        sendsInFlightRef.current > 0
      ) {
        return Promise.resolve<CompactOutcome>("failed");
      }
      setCompacting(true);
      let outcome: CompactOutcome = "failed";
      return enqueueSend(async () => {
        outcome = await runCompaction({ trigger, instructions });
      }).then(() => outcome);
    },
    [enqueueSend, runCompaction, setCompacting],
  );

  /** After a contextExhausted error: compact, then send the last prompt again. */
  const compactAndContinue = useCallback(async () => {
    const lastUser = [...liveTranscriptRef.current]
      .reverse()
      .find(
        (entry): entry is UserEntry => entry.role === "user" && !entry.pending
      );
    setState((current) => ({ ...current, error: null }));
    const outcome = await compactChat({ trigger: "manual" });
    if (outcome !== "done" || !lastUser) return;
    void sendPrompt({
      text: lastUser.text,
      ...(lastUser.prompt ? { prompt: lastUser.prompt } : {}),
      ...(lastUser.command ? { command: lastUser.command } : {}),
      ...(lastUser.images?.length ? { images: lastUser.images } : {}),
    });
  }, [compactChat, sendPrompt, setState]);

  const onLocalCommand = useCallback(
    (id: LocalSlashCommandId, args?: string) => {
      // Without a meter (no provider yet) there is nothing to anchor to
      if (id === "context" && contextUsage) setContextOpen(true);
      if (id === "compact") {
        void compactChat({ trigger: "manual", instructions: args });
      }
    },
    [contextUsage, compactChat],
  );

  // A queued message taken back lands in the composer to be edited
  const [restoredDraft, setRestoredDraft] = useState<{
    text: string;
    command?: SlashCommandInvocation;
    webSearchEnabled?: boolean;
  } | null>(null);

  /**
   * Takes a queued message back into the composer, as Claude Code does, as
   * long as no run has read it. One not yet handed to a run just leaves the
   * line; one a run holds is asked back from that run first.
   */
  const takeBack = useCallback(
    (entryId: string) => {
      const queued = () => {
        const entry = liveTranscriptRef.current.find((e) => e.id === entryId);
        return entry?.role === "user" && entry.pending ? entry : null;
      };
      const restore = (text: string, command?: SlashCommandInvocation, searchEnabled?: boolean) => {
        updateTranscript((transcript) =>
          transcript.filter((entry) => entry.id !== entryId),
        );
        setRestoredDraft({ text, command });
        if (searchEnabled !== undefined) setWebSearchEnabled(searchEnabled);
      };

      const entry = queued();
      if (!entry) return;
      if (!queuedIdsRef.current.has(entryId)) {
        if (waitingIdsRef.current.has(entryId)) {
          takenBackIdsRef.current.add(entryId);
        }
        restore(entry.prompt ?? entry.text, entry.command, entry.webSearchEnabled);
        return;
      }
      void enqueueSend(async () => {
        if (!queued() || !(await unqueueMessage(entryId))) return;
        // A run that ended may still have read it just before
        const unread = queued();
        if (!unread) return;
        queuedIdsRef.current.delete(entryId);
        restore(unread.prompt ?? unread.text, unread.command, unread.webSearchEnabled);
      });
    },
    [enqueueSend, unqueueMessage, updateTranscript, setWebSearchEnabled],
  );

  /**
   * Has the run answer a queued message now, as Claude Code's "send now"
   * does, rather than after the reply it is writing. One not yet handed to a
   * run is sent now as soon as a run takes it.
   */
  const sendNow = useCallback(
    (entryId: string) => {
      if (queuedIdsRef.current.has(entryId)) {
        void sendQueuedNow(entryId);
      } else if (waitingIdsRef.current.has(entryId)) {
        sendNowIdsRef.current.add(entryId);
      }
    },
    [sendQueuedNow],
  );

  // The blocked run already committed its transcript, user entry included, so
  // resume it as-is; sending the prompt again would duplicate the message.
  const onAllowConsent = useCallback(() => {
    allowConsent();
    void run(liveTranscriptRef.current);
  }, [allowConsent, run]);

  // Lets the compile-log panel see that a run is in flight, so its "Continue
  // in chat" button can refuse rather than race this one. Cleared on unmount
  // because an aborted run leaves no event behind to clear it.
  useEffect(() => {
    setChatBusy(projectId, state.running);
  }, [projectId, state.running]);

  useEffect(() => {
    return () => {
      setChatBusy(projectId, false);
    };
  }, [projectId]);

  // Collects an issue moved over from the compile-log panel and sends it
  // straight away — the point of the handoff is that the work continues, and
  // firing now reuses the conversation prefix the provider still has cached.
  const collectHandoff = useCallback(() => {
    if (state.running) return;
    const handoff = takePendingHandoff(projectId);
    if (!handoff) return;
    void sendPrompt({ text: handoff.text, extraContext: handoff.contextText });
  }, [projectId, sendPrompt, state.running]);

  // Two arrival paths, one consumer. A handoff parked before this panel was
  // ever mounted (the rail mounts it lazily) is waiting in storage and gets
  // picked up here; one that arrives afterwards comes in on the event below.
  // `takePendingHandoff` clears the slot, so whichever fires first wins and
  // the other finds nothing.
  const handoffCollectedRef = useRef(false);
  useEffect(() => {
    if (handoffCollectedRef.current) return;
    handoffCollectedRef.current = true;
    collectHandoff();
  }, [collectHandoff]);

  useEventListener(
    CHAT_HANDOFF_EVENT,
    useCallback(
      (event: Event) => {
        const detail = (event as CustomEvent<{ projectId?: string }>).detail;
        if (detail?.projectId && detail.projectId !== projectId) return;
        collectHandoff();
      },
      [collectHandoff, projectId],
    ),
  );

  const [newChatSeed, setNewChatSeed] = useState(0);

  const onPickStarter = useCallback(
    (picked: PickedStarter | string) => {
      if (typeof picked === "string" || !picked.label) {
        void onSend(typeof picked === "string" ? picked : picked.prompt);
        return;
      }
      void onSend(
        picked.label,
        undefined,
        undefined,
        undefined,
        undefined,
        picked.prompt,
      );
    },
    [onSend],
  );

  const handleModeChange = useCallback(
    async (newMode: AgentMode) => {
      if (!(await setMode(newMode))) return;
      setStoredChatMode(projectId, chatId, newMode);
      if (state.transcript.length > 0) {
        persistChat(state.transcript, newMode);
      }
    },
    [chatId, persistChat, projectId, setMode, state.transcript],
  );

  /**
   * Leaving a chat does not stop its run. The panel stops following it, so its
   * events cannot land in the next chat, and the chat is saved as it stands —
   * with or without a run, so a message whose reply has not come yet is never
   * lost. Its run goes on in parallel, followed off screen from where the
   * panel was until its reply is saved; reopening the chat picks it up there.
   *
   * `save: false` is for a chat being deleted, which must not be written back
   * and whose run has nowhere to go: it is stopped.
   */
  const leaveChat = useCallback(
    ({ save = true }: { save?: boolean } = {}) => {
      // Sends still on their way belong to the chat being left
      const epoch = chatEpochRef.current;
      chatEpochRef.current += 1;
      queuedIdsRef.current.clear();
      sendChainRef.current = Promise.resolve();
      sendsInFlightRef.current = 0;
      const now = Date.now();
      // Moved forward by the time spent waiting on the user, which the clock
      // leaves out when the chat is reopened
      const waited =
        waitedMsRef.current +
        (waitStartRef.current !== null ? now - waitStartRef.current : 0);
      waitedMsRef.current = 0;
      waitStartRef.current = null;
      // A compaction going on is left to finish off screen, like any run
      compactWaiterRef.current?.resolve("stopped");
      compactWaiterRef.current = null;
      setCompacting(false);
      setCompactNotice(null);
      const live = detach();
      if (!save) {
        if (live) void stopBackgroundRun(live.runId).catch(() => {});
        return;
      }

      const transcript = liveTranscriptRef.current;
      const mode = state.mode;
      leftChatsRef.current.set(epoch, { chatId, transcript, mode });
      // Only a send prepared in the last moments of a chat looks it up
      for (const old of leftChatsRef.current.keys()) {
        if (old < epoch - 4) leftChatsRef.current.delete(old);
      }
      if (transcript.length > 0) {
        unsavedChatIdsRef.current.delete(chatId);
        saveConversation(projectId, chatId, transcript);
        // Skipped for a chat opened and left untouched, which would only move
        // up the history for having been looked at
        if (
          lastSavedRef.current.transcript !== transcript ||
          lastSavedRef.current.mode !== mode
        ) {
          lastSavedRef.current = { transcript, mode };
          persistChat(transcript, mode);
        }
      }
      if (live) {
        const startedAt = (runStartedAtRef.current ?? now) + waited;
        setDetachedRun(projectId, chatId, { runId: live.runId, startedAt });
        followDetachedRun({
          projectId,
          chatId,
          runId: live.runId,
          startedAt,
          transcript,
          mode,
          state: { ...stateRef.current, transcript, mode },
          since: live.seq,
        });
      }
    },
    [chatId, chatTitle, detach, projectId, state.mode, setCompacting],
  );

  /** Shows a chat: a new one, or one opened from the history. */
  const showChat = useCallback(
    (
      id: string,
      {
        transcript = [],
        mode = "manual",
        title = "",
        state: shown,
      }: {
        transcript?: TranscriptEntry[];
        mode?: AgentMode;
        title?: string;
        /** What a run followed off screen holds for the chat. */
        state?: AgentState;
      },
    ) => {
      lastSavedRef.current = { transcript, mode };
      setOpenedAtId(transcript.at(-1)?.id);
      setActiveChatId(projectId, id);
      setChatId(id);
      setChatModel(getStoredChatModel(projectId, id));
      setWebSearchEnabledState(getStoredChatSearch(projectId, id));
      setChatTitle(title);
      setStoredChatMode(projectId, id, mode);
      setState(
        shown
          ? { ...shown, transcript, mode }
          : emptyAgentState(transcript, mode, title),
      );
      setRunStartedAt(null);
    },
    [projectId, setState],
  );

  const startNewChat = useCallback(() => {
    const id = newChatId();
    unsavedChatIdsRef.current.add(id);
    showChat(id, {});
    setAnimateTitle(false);
    setNewChatSeed((s) => s + 1);
  }, [showChat]);

  const onNewChat = useCallback(() => {
    leaveChat();
    startNewChat();
  }, [leaveChat, startNewChat]);

  /**
   * Switches at once. A chat whose run is followed off screen is shown as
   * that run has got it and followed on from there; any other from this
   * browser's copy, while the server's copy is fetched by the effect on
   * `chatId`, in parallel with the save of the chat being left.
   */
  const onOpenChat = useCallback(
    (id: string, summary?: ChatSummary) => {
      if (id === chatId) return;
      leaveChat();
      const title = usableChatTitle(summary?.title) ? summary.title : "";
      const followed = takeFollowedRun(projectId, id);
      // A run left going when this chat was last open carries on from here
      const detached = takeDetachedRun(projectId, id);
      if (followed) {
        showChat(id, {
          transcript: followed.state.transcript,
          mode: followed.state.mode,
          title: followed.state.chatTitle || title,
          state: followed.state,
        });
      } else {
        showChat(id, {
          transcript: loadConversation(projectId, id),
          mode: getStoredChatMode(projectId, id) || "manual",
          title,
        });
      }
      setAnimateTitle(true);
      const run = followed ?? detached;
      if (run) {
        setRunStartedAt(run.startedAt);
        attach(run.runId, {
          startedAt: run.startedAt,
          since: followed?.seq ?? 0,
          chatId: id,
        });
      }
    },
    [attach, chatId, leaveChat, projectId, showChat],
  );

  const onRenameChat = useCallback(
    async (id: string, newTitle: string) => {
      const clean = newTitle.trim();
      if (!clean) return;
      // A failed save rejects, so callers can keep the title the server has
      await renameChat(projectId, id, clean).catch((error) => {
        // The open chat is not on the server before its first message: saved
        // now, with a final title, which that message would otherwise replace
        if (id !== chatId || error?.response?.status !== 404) throw error;
        return saveChat(
          projectId,
          id,
          liveTranscriptRef.current,
          stateRef.current.mode,
          clean,
          undefined,
          true,
        );
      });
      if (id === chatId) {
        setChatTitle(clean);
      }
    },
    [chatId, projectId],
  );

  // A deleted chat's run has nowhere to go, so it is stopped, and the chat
  // is not saved on the way out, which would write it back
  const onDeleteChat = useCallback(
    async (id: string) => {
      if (id === chatId) {
        leaveChat({ save: false });
        startNewChat();
      } else {
        stopFollowingRun(projectId, id);
        const detached = takeDetachedRun(projectId, id);
        if (detached) void stopBackgroundRun(detached.runId).catch(() => {});
      }
      clearConversation(projectId, id);
      await deleteChat(projectId, id);
    },
    [chatId, leaveChat, projectId, startNewChat],
  );

  /** Ids of the user messages from `entryId` onward: what a rewind reaches */
  const userMessageIdsFrom = useCallback((entryId: string) => {
    const transcript = liveTranscriptRef.current;
    const idx = transcript.findIndex((e) => e.id === entryId);
    if (idx === -1) return [];
    return transcript
      .slice(idx)
      .filter((e) => e.role === "user" && !e.pending)
      .map((e) => e.id);
  }, []);

  type RewindDialogState = {
    isOpen: boolean;
    entry: TranscriptEntry | null;
    userMessageIds: string[];
    willFork: boolean;
    initialChoice: RewindChoice;
  };

  const createClosedRewindDialogState = (): RewindDialogState => ({
    isOpen: false,
    entry: null,
    userMessageIds: [],
    willFork: false,
    initialChoice: "code",
  });

  const [rewindDialogState, setRewindDialogState] =
    useState<RewindDialogState>(createClosedRewindDialogState);

  // The ids are taken now, so the check and the rewind agree while it is open
  const onRewindCode = useCallback(
    (entry: TranscriptEntry, willFork?: boolean) => {
      if (runningRef.current) return;
      setRewindDialogState({
        isOpen: true,
        entry,
        userMessageIds: userMessageIdsFrom(entry.id),
        willFork: Boolean(willFork),
        initialChoice: willFork ? "both" : "code",
      });
    },
    [userMessageIdsFrom],
  );

  /**
   * Forks from `entry`: the new chat has what came before it, and the prompt
   * goes back into the composer to be edited, as Claude Code does.
   */
  const forkChat = useCallback(
    (entry: TranscriptEntry) => {
      const transcript = liveTranscriptRef.current;
      const idx = transcript.findIndex((e) => e.id === entry.id);
      if (idx === -1) return;
      const prefix = transcript.slice(0, idx);
      const id = newChatId();
      unsavedChatIdsRef.current.add(id);
      const forkTitle = (base: string) =>
        t("ai_assist_chat_fork_title", "__title__ (Fork)", { title: base });
      // Cut before the suffix: the server cuts a title to its first 60 characters
      const title = chatTitle
        ? forkTitle(chatTitle.slice(0, 60 - forkTitle("").length).trimEnd())
        : t("ai_assist_chat_forked", "Forked chat");
      showChat(id, { transcript: prefix, mode: state.mode, title });
      // Saved now, so the fork is in the history before its first message, and
      // with a final title, which that message would otherwise replace. A fork
      // from the first message holds nothing yet, so it is not listed.
      if (prefix.length > 0) {
        saveChat(projectId, id, prefix, state.mode, title, undefined, true).catch(
          () => {},
        );
      }
      setRestoredDraft({
        text:
          entry.role === "user"
            ? (entry.prompt ?? entry.text)
            : entry.role === "compact"
              ? ""
              : entry.text,
        command: entry.role === "user" ? entry.command : undefined,
      });
      const userMessageIds = prefix
        .filter((e) => e.role === "user" && !e.pending)
        .map((e) => e.id);
      if (userMessageIds.length > 0) {
        forkCheckpoints(projectId, chatId, id, userMessageIds).catch(() => {});
      }
    },
    [chatId, chatTitle, projectId, showChat, state.mode, t],
  );

  const onRewindPrompt = useCallback(
    (entry: TranscriptEntry) => {
      if (runningRef.current || entry.role !== "user") return;
      const idx = liveTranscriptRef.current.findIndex((e) => e.id === entry.id);
      if (idx === -1) return;
      const newTranscript = liveTranscriptRef.current.slice(0, idx);
      updateTranscript(() => newTranscript);
      setRestoredDraft({
        text: entry.prompt ?? entry.text,
        command: entry.command,
      });
    },
    [updateTranscript],
  );

  const onForkFromPrompt = useCallback(
    (entry: TranscriptEntry, andRewindCode?: boolean) => {
      if (runningRef.current) return;
      if (andRewindCode) {
        onRewindCode(entry, true);
        return;
      }
      forkChat(entry);
    },
    [forkChat, onRewindCode],
  );

  useEventListener(
    "aiAssist:rewindCode",
    useCallback(
      (event: Event) => {
        const detail = (
          event as CustomEvent<{
            entry?: TranscriptEntry;
            willFork?: boolean;
          }>
        ).detail;
        if (detail?.entry) {
          onRewindCode(detail.entry, detail.willFork);
        }
      },
      [onRewindCode],
    ),
  );

  // Rejects with a readable reason, which the dialog shows while it stays open.
  // Nothing is forked when the code could not be restored.
  const handleRewindConfirm = useCallback(
    async (choice: RewindChoice) => {
      const entry = rewindDialogState.entry;
      if (!entry) return;
      const restoreCode = choice === "both" || choice === "code";
      const restoreConversation = choice === "both" || choice === "conversation";

      let skippedFiles: string[] = []
      if (restoreCode) {
        const failed = await executeRewind(projectId, chatId, {
          userMessageId: entry.id,
          userMessageIds: rewindDialogState.userMessageIds,
          restoreCode: true,
          restoreConversation: false,
        }).then(
          (result) => {
            skippedFiles = (result.skippedFiles ?? []).map((f) => f.path)
            return result.failedFiles ?? []
          },
          // A 500 when every file failed carries the same list in its body
          (err: unknown) => {
            if (hasFailedFiles(err)) {
              return err.data.failedFiles;
            }
            throw err;
          },
        );
        // Files already restored are shown even when some were not
        handle
          .listFiles()
          .then((loaded) => setFiles(loaded))
          .catch(() => {});
        window.dispatchEvent(new CustomEvent("aiAssist:filesRestored"));
        if (failed.length > 0) {
          throw new Error(
            t("ai_assist_rewind_failed_files", "Could not restore: __files__", {
              files: failed.map((f) => f.path).join(", "),
            }),
          );
        }
      }

      if (restoreConversation) {
        forkChat(entry);
      }
      // After the fork, which clears the notice
      if (skippedFiles.length > 0) {
        setCompactNotice(
          t(
            "ai_assist_rewind_skipped_result",
            "Not rewound, so that no edits are lost: __files__",
            { files: skippedFiles.join(", ") },
          ),
        );
      }
      setRewindDialogState(createClosedRewindDialogState());
    },
    [
      rewindDialogState.entry,
      rewindDialogState.userMessageIds,
      projectId,
      chatId,
      handle,
      forkChat,
      t,
    ],
  );

  const latestAssistantIndex = useMemo(
    () => latestAssistantIndexOf(state.transcript),
    [state.transcript],
  );
  // Entries above it are no longer sent: shown dimmed, Rewind only
  const compactBoundaryIndex = useMemo(
    () => latestCompactIndex(state.transcript),
    [state.transcript],
  );

  const onRegenerate = useCallback(
    (entry: TranscriptEntry) => {
      if (runningRef.current || entry.role !== "assistant") return;
      const transcript = liveTranscriptRef.current;
      const idx = transcript.findIndex((e) => e.id === entry.id);
      // Only the latest reply can be redone
      if (idx === -1 || idx !== latestAssistantIndexOf(transcript)) return;
      const priorTranscript = transcript.slice(0, idx);
      updateTranscript(() => priorTranscript);
      void run(priorTranscript);
    },
    [run, updateTranscript],
  );

  // Runs of other chats left going when the page was last open are followed
  // again, so their replies reach the history without opening each chat
  useEffect(() => {
    for (const [id, detached] of Object.entries(getDetachedRuns(projectId))) {
      if (id === chatIdRef.current) {
        // The open chat's own run, unless it was reconnected already
        if (!getStoredActiveRunId(projectId)) {
          takeDetachedRun(projectId, id);
          setRunStartedAt(detached.startedAt);
          attach(detached.runId, { startedAt: detached.startedAt, chatId: id });
        }
        continue;
      }
      followDetachedRun({
        projectId,
        chatId: id,
        runId: detached.runId,
        startedAt: detached.startedAt,
        transcript: loadConversation(projectId, id),
        mode: getStoredChatMode(projectId, id) || "manual",
      });
    }
    // Once, on mount: later runs are handed over as their chats are left
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return (
    <div className="ai-assist-panel" style={editorVars}>
      <AgentPanelHeader
        title={chatTitle || t("ai_assist_panel_title", "AI assistant")}
        isGeneratingTitle={animateTitle}
        onTitleAnimationEnd={() => setAnimateTitle(false)}
        onRenameTitle={(newTitle) => {
          onRenameChat(chatId, newTitle).catch(() => {});
        }}
        actions={
          <div className="d-flex align-items-center gap-1">
            <OLTooltip
              id="ai-assist-new-chat-tooltip"
              description={t("ai_assist_new_chat", "New chat")}
              overlayProps={{ placement: "bottom" }}
            >
              <button
                type="button"
                className="btn icon-button-small rail-panel-header-button-subdued d-inline-flex align-items-center justify-content-center"
                aria-label={t("ai_assist_new_chat", "New chat")}
                onClick={onNewChat}
              >
                <NotePencil size={18} />
              </button>
            </OLTooltip>
            <ChatHistoryMenu
              projectId={projectId}
              activeChatId={chatId}
              onOpen={onOpenChat}
              onDelete={onDeleteChat}
              onRename={onRenameChat}
            />
            <OLTooltip
              id="ai-assist-dock-tooltip"
              description={
                activeDock === "right"
                  ? t("ai_assist_dock_left", "Move to left panel")
                  : t("ai_assist_dock_right", "Move to right panel")
              }
              overlayProps={{ placement: "bottom" }}
            >
              <button
                type="button"
                className="btn icon-button-small rail-panel-header-button-subdued d-inline-flex align-items-center justify-content-center"
                aria-label={
                  activeDock === "right"
                    ? t("ai_assist_dock_left", "Move to left panel")
                    : t("ai_assist_dock_right", "Move to right panel")
                }
                onClick={handleToggleDock}
              >
                <SidebarSimple
                  size={18}
                  weight="fill"
                  style={{
                    transform:
                      activeDock !== "right" ? "scaleX(-1)" : undefined,
                    transformOrigin: "center",
                  }}
                />
              </button>
            </OLTooltip>
          </div>
        }
        onClose={onClose}
      />

      <div className="ai-assist-transcript-wrapper">
        <div
          className="ai-assist-transcript"
          ref={transcriptRef}
          onScroll={onTranscriptScroll}
        >
          {state.transcript.length === 0 ? (
            <AgentEmptyState
              onPick={onPickStarter}
              handle={handle}
              files={files}
              projectId={projectId}
              refreshSeed={newChatSeed}
              disabled={!hasProvider}
              selection={attachedSelection}
            />
          ) : (
            // A chat opened mid-run shows what the run has written so far at
            // once, and animates only what it writes from there
            <StreamCatchUpContext.Provider value={catchingUp}>
              {state.transcript.map((entry, entryIndex) => (
                <AgentMessageView
                  key={entry.id}
                  entry={entry}
                  compacted={entryIndex < compactBoundaryIndex}
                  read={
                    entry.role === "user" &&
                    (entry.sentDuringRun === true || entryIndex < lastReadIndex)
                  }
                  pendingApprovalId={
                    entry.role === "assistant" && entryIndex === liveEntryIndex
                      ? (state.pendingApproval?.id ?? null)
                      : null
                  }
                  approvalContext={approvalContext}
                  onDecision={onDecision}
                  isRunning={state.running && entryIndex === liveEntryIndex}
                  webSources={webSources}
                  onTakeBack={takeBack}
                  onSendNow={sendNow}
                  onRewindPrompt={onRewindPrompt}
                  onForkFromPrompt={onForkFromPrompt}
                  onRewindCode={onRewindCode}
                  onRegenerate={onRegenerate}
                  actionsDisabled={state.running}
                  isLatestAssistant={
                    entry.role === "assistant" &&
                    entryIndex === latestAssistantIndex
                  }
                />
              ))}
            </StreamCatchUpContext.Provider>
          )}

          {/*
          Below the activity rows, never inside one: the rows report what the
          agent did, this reports that it is still going or completed.
        */}
          {runStartedAt !== null && state.running ? (
            <AgentStatusLine
              startedAt={runStartedAt}
              isRunning={true}
              isPaused={Boolean(state.pendingApproval)}
              onWordChange={handleWordChange}
              fixedLabel={
                state.compacting
                  ? compactStatusLabel(t, state.compacting)
                  : undefined
              }
              retry={state.retrying}
              onCancel={() => void stop()}
              blocks={(() => {
                const live = state.transcript[liveEntryIndex];
                return live?.role === "assistant" ? (live.blocks ?? []) : [];
              })()}
            />
          ) : completedRun &&
            !state.running &&
            !state.pendingApproval &&
            !state.stoppedByUser &&
            !shownError &&
            state.transcript.length > 0 &&
            state.transcript.at(-1)?.role === "assistant" ? (
            <AgentStatusLine
              startedAt={Date.now() - completedRun.durationMs}
              durationMs={completedRun.durationMs}
              completedWord={completedRun.word}
              isRunning={false}
            />
          ) : null}

          {compactNotice && !state.running && (
            <div className="ai-assist-stopped-notice" role="status">
              <span>{compactNotice}</span>
            </div>
          )}

          {state.stoppedByUser && (
            <div className="ai-assist-stopped-notice" role="status">
              <span>
                {t("ai_assist_stopped_by_user", "Generation stopped")}
              </span>
            </div>
          )}

          {showConsent && (
            <AiConsentNotice variant="info" onConsent={onAllowConsent} />
          )}

          {state.error?.code === "aiCreditsExhausted" && (
            <AiCreditsExhaustedNotice />
          )}
          {shownError && shownError.code !== "aiCreditsExhausted" && (
            <div className="ai-assist-error" role="alert">
              {shownError.code === "runStepCeiling" ? (
                <div className="ai-assist-error-body">
                  <p className="ai-assist-error-message">
                    {t("ai_assist_run_step_ceiling_body", {
                      steps: shownError.limit ?? "",
                      defaultValue:
                        "This run reached its safety limit of __steps__ model requests. Send a message to carry on from here.",
                    })}
                  </p>
                </div>
              ) : shownError.code === "contextExhausted" ? (
                <div>
                  <div className="ai-assist-error-body">
                    <p className="ai-assist-error-message">
                      {t(
                        "ai_assist_error_context_exhausted",
                        "This conversation is too long for this model. Compact it or start a new chat to continue.",
                      )}
                    </p>
                  </div>
                  <div className="ai-assist-error-actions">
                    <OLButton
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void compactAndContinue()}
                    >
                      {t(
                        "ai_assist_compact_and_continue",
                        "Compact and continue",
                      )}
                    </OLButton>
                    <OLButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={onNewChat}
                    >
                      {t("ai_assist_start_new_chat", "Start a new chat")}
                    </OLButton>
                  </div>
                </div>
              ) : isCompactError(shownError.code) ? (
                <>
                  <div className="ai-assist-error-body">
                    <p className="ai-assist-error-message">
                      {t(
                        "ai_assist_compact_failed_title",
                        "Could not compact the conversation",
                      )}
                    </p>
                  </div>
                  <div className="ai-assist-error-actions">
                    <OLButton
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void compactChat({ trigger: "manual" })}
                    >
                      {t("ai_assist_retry", "Retry")}
                    </OLButton>
                  </div>
                </>
              ) : shownError.code === "stopFailed" ? (
                <>
                  <div className="ai-assist-error-body">
                    <p className="ai-assist-error-message">
                      {describeRequestFailure(shownError)}
                    </p>
                  </div>
                  <RequestFailureActions
                    isAdvanced={false}
                    canTryWithFast={false}
                    onRetry={() => void stop()}
                  />
                </>
              ) : (() => {
                const failedModelRole =
                  shownError.modelRole ??
                  (resolveChatModel(chatModel) === "fast" ? "fast" : "advanced");
                const isAdvancedFailure = failedModelRole === "advanced";
                const showTryWithFast = canOfferTryWithFast({
                  modelRole: failedModelRole,
                  errorCode: shownError.code,
                  serverFastSupports: shownError.fastSupportsRequest,
                  estimatedTokens: contextUsage?.usedTokens,
                  hasImage: state.transcript.some(
                    (e) => e.role === "user" && Boolean(e.images?.length),
                  ),
                });
                return (
                  <>
                    <div className="ai-assist-error-body">
                      <p className="ai-assist-error-message">
                        {shownError.code === "revisionNotProposed"
                          ? t("ai_assist_revision_not_proposed")
                          : describeRequestFailure(shownError)}
                      </p>
                    </div>
                    <RequestFailureActions
                      isAdvanced={isAdvancedFailure}
                      canTryWithFast={showTryWithFast}
                      onTryWithFast={() =>
                        void enqueueSend(() =>
                          startRunWith([], { modelOverride: "fast" }),
                        )
                      }
                      onRetryAdvanced={() =>
                        void enqueueSend(() =>
                          startRunWith([], { modelOverride: "advanced" }),
                        )
                      }
                      onRetry={() => void enqueueSend(() => startRunWith([], { modelOverride: failedModelRole }))}
                    />
                  </>
                );
              })()}
            </div>
          )}
        </div>

        {/* Hidden while consent is asked for, so it cannot cover the button */}
        {!isAtBottom && !showConsent && (
          <HoverHint
            description={t("ai_assist_scroll_to_bottom", "Jump to latest")}
          >
            <button
              type="button"
              className="ai-assist-scroll-bottom-btn"
              onClick={() => scrollToBottom({ smooth: true })}
              aria-label={t("ai_assist_scroll_to_bottom", "Jump to latest")}
            >
              <ArrowDown size={16} weight="bold" />
            </button>
          </HoverHint>
        )}
      </div>

      {modeUpdateFailed && (
        <div role="alert" className="text-danger">
          {t("ai_assist_connector_approve_error", "Could not submit your decision. Please try again.")}
        </div>
      )}
      <AgentComposer
        projectId={projectId}
        webSearchEnabled={webSearchEnabled}
        onWebSearchEnabledChange={setWebSearchEnabled}
        chatModel={chatModel}
        onChatModelChange={(model) => {
          setStoredChatModel(projectId, chatId, model);
          setChatModel(model);
        }}
        running={state.running}
        disabled={!hasProvider}
        chatId={chatId}
        mode={state.mode}
        modeUpdating={modeUpdating}
        onModeChange={handleModeChange}
        paths={files.map((file) => file.path)}
        getOpenPath={() => handle.openFile?.()?.path ?? null}
        onSend={onSend}
        onStop={stop}
        attachments={attachments}
        setAttachments={setAttachments}
        attachedSelection={attachedSelection}
        setAttachedSelection={handleSetAttachedSelection}
        history={promptHistory}
        restoredDraft={restoredDraft}
        showSelectionActions={state.transcript.length > 0}
        contextUsage={contextUsage}
        contextOpen={contextOpen}
        onContextOpenChange={setContextOpen}
        onLocalCommand={onLocalCommand}
        compacting={compactBusy || Boolean(state.compacting)}
      />
      <PdfSelectionAction />

      {rewindDialogState.isOpen && rewindDialogState.entry && (
        <RewindDialog
          isOpen={rewindDialogState.isOpen}
          projectId={projectId}
          chatId={chatId}
          userMessageId={rewindDialogState.entry.id}
          userMessageIds={rewindDialogState.userMessageIds}
          willFork={rewindDialogState.willFork}
          canEdit={canEdit}
          initialChoice={rewindDialogState.initialChoice}
          onClose={() => setRewindDialogState(createClosedRewindDialogState())}
          onConfirm={handleRewindConfirm}
        />
      )}
    </div>
  );
}

const AgentPanelFallback: React.FC<FallbackProps> = ({
  error,
  resetErrorBoundary,
}) => {
  const { t } = useTranslation();
  const { projectId } = useProjectContext();

  const handleReset = () => {
    const activeRunId = getStoredActiveRunId(projectId);
    if (activeRunId) {
      void stopBackgroundRun(activeRunId).catch(() => {});
    }
    clearConversation(projectId);
    setStoredActiveRunId(projectId, null);
    if (resetErrorBoundary) {
      resetErrorBoundary();
    } else {
      // eslint-disable-next-line no-restricted-syntax
      window.location.reload();
    }
  };

  return (
    <div className="ai-assist-panel d-flex flex-column align-items-center justify-content-center p-4 text-center">
      <h5 className="mb-2 text-danger">
        {t("ai_assist_error_boundary_title", "AI Assistant Error")}
      </h5>
      <p className="text-muted small mb-3">
        {error?.message ||
          t(
            "ai_assist_error_boundary_desc",
            "An unexpected error occurred in the assistant.",
          )}
      </p>
      <OLButton variant="primary" size="sm" onClick={handleReset}>
        {t("ai_assist_reset_chat", "Reset Chat & Reload")}
      </OLButton>
    </div>
  );
};

export const AgentPanel = withErrorBoundary(
  AgentPanelInner,
  AgentPanelFallback,
);

export default AgentPanel;
