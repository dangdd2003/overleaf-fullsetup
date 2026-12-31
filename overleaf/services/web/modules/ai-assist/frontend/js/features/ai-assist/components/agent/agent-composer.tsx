import { readSettings, resolveChatModel } from "../../provider-store";
import HoverHint from '@/shared/components/hover-hint'
import {
  ChangeEvent,
  KeyboardEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Plus,
  FileText,
  HandPalm,
  PencilSimple,
  ListChecks,
  CaretUp,
  Wrench,
  PencilSimpleLine,
  CheckCircle,
  Translate,
  Quotes,
  Table,
  Image,
  Function,
  MagnifyingGlass,
  Scales,
  Article,
  Package,
  Books,
  Ruler,
  ChatCircleText,
  ClockCounterClockwise,
  ArrowUp,
  ArrowDown,
  ArrowBendDownLeft,
  Lightning,
  ChartDonut,
  Archive,
} from "@phosphor-icons/react";
import {
  OLDropdown,
  OLDropdownMenu,
  OLDropdownToggle,
  OLDropdownItem,
} from "@/shared/components/ol/ol-dropdown-menu";
import useEventListener from "@/shared/hooks/use-event-listener";
import { AttachmentRef } from "../../agent/context/types";
import { parseAttachmentRef } from "../../agent/context/attachments";
import { AgentMode, nextMode } from "../../agent/agent-mode";
import { ChatModelPicker } from "./chat-model-picker";
import { ContextUsageMeter } from "./context-usage-meter";
import { ContextUsagePopover } from "./context-usage-popover";
import useCreditBalance from "@/features/subscription/hooks/use-credit-balance";
import type { ContextUsageSnapshot } from "../../agent/context/context-usage-types";
import {
  LocalSlashCommand,
  LocalSlashCommandId,
  filterLocalSlashCommands,
  parseLocalSlashInput,
} from "../../agent/slash-commands/local";
import { ChatSendButton } from "./chat-send-button";
import { SelectionScope } from "../../agent/starters/selection-types";
import { SelectionQuickActions } from "./selection-quick-actions";
import { useChatConnectors } from "../../connectors/use-chat-connectors";
import {
  SLASH_COMMANDS,
  filterSlashCommands,
  findSlashCommand,
  parseSlashInput,
} from "../../agent/slash-commands/catalog";
import { formatOf } from "../../../../../../shared/file-format.mjs";
import {
  SlashCommandDefinition,
  SlashCommandId,
  SlashCommandInvocation,
} from "../../agent/slash-commands/types";
import { missingSlashParams } from "../../agent/slash-commands/params";
import {
  getTopUsedCommandIds,
  recordSlashCommandUsage,
} from "../../agent/slash-commands/usage-store";
import {
  normalizeImage,
  imageFromClipboard,
  formatBytes,
  GeneratorImage,
} from "../../generator/image";
import { ChatImage } from "../../providers/types";
import { ComposerPlusMenu } from "./composer-plus-menu";
import { CodeIcon, ContextChip } from "./context-chip";
import getMeta from "@/utils/meta";
import {
  cancelPdfBoxSelect,
  startPdfBoxSelect,
  usePdfTurnContext,
} from "../../pdf/turn-context";
import { ProjectContext } from "@/shared/context/project-context";
import { FileTreeDataContext } from "@/shared/context/file-tree-data-context";
import { findEntityByPath } from "@/features/file-tree/util/path";
import { usePdfViewerAvailable } from "../../pdf/use-pdf-context";
import { PdfContextChips } from "../../pdf/pdf-context-chips";

export interface SelectionRangeItem {
  from: number;
  to: number;
  text: string;
  scope?: SelectionScope;
}

export interface AttachedSelection {
  path: string;
  from: number;
  to: number;
  text: string;
  /** What the selection is, classified in the editor; absent from older senders. */
  scope?: SelectionScope;
  ranges?: SelectionRangeItem[];
}

export function isSameSelection(
  a: AttachedSelection | null | undefined,
  b: AttachedSelection | null | undefined,
): boolean {
  if (!a || !b) return false;
  if (
    a.path !== b.path ||
    a.from !== b.from ||
    a.to !== b.to ||
    a.text !== b.text
  ) {
    return false;
  }
  const aRanges = a.ranges || [];
  const bRanges = b.ranges || [];
  if (aRanges.length !== bRanges.length) return false;
  for (let i = 0; i < aRanges.length; i++) {
    if (
      aRanges[i].from !== bRanges[i].from ||
      aRanges[i].to !== bRanges[i].to ||
      aRanges[i].text !== bRanges[i].text
    ) {
      return false;
    }
  }
  return true;
}

const MENTION_RE = /@([^\s@]*)$/;

/**
 * The `@` token being typed immediately before the caret, or null.
 *
 * Stops at whitespace so a completed mention does not reopen the menu on every
 * later keystroke.
 */
export function mentionQueryAt(value: string, caret: number): string | null {
  const match = value.slice(0, caret).match(MENTION_RE);
  return match ? match[1] : null;
}

/** Picture types the model can be sent, by file extension. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const MAX_IMAGES = 2;

const imageTypeOf = (path: string): string | undefined =>
  IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];

/** What is typed and attached in a chat's box but not sent yet. */
type ChatDraft = {
  value: string;
  images: GeneratorImage[];
  attachments: AttachmentRef[];
};

const SLASH_TOKEN_RE = /^\/([a-z-]*)$/i;

/**
 * The command name typed at the start of the input, or null.
 *
 * Only a lone `/word` counts, with the caret inside it. As soon as a space is
 * typed the command is chosen and the rest is its arguments, so the menu closes.
 * A `/` anywhere else is just text, which keeps paths and `/` in prose safe.
 */
export function slashQueryAt(value: string, caret: number): string | null {
  const beforeCaret = value.slice(0, caret);
  const lastNewline = beforeCaret.lastIndexOf("\n");
  const lineStart = lastNewline === -1 ? 0 : lastNewline + 1;
  const lineToCaret = beforeCaret.slice(lineStart);

  const afterCaret = value.slice(caret);
  const tokenRestMatch = afterCaret.match(/^[a-z-]*/i);
  const tokenRest = tokenRestMatch ? tokenRestMatch[0] : "";

  const fullLineToken = (lineToCaret + tokenRest).trimStart();
  const match = fullLineToken.match(SLASH_TOKEN_RE);
  if (!match) return null;
  return match[1];
}

function slashOptionId(command: { id: string }): string {
  return `ai-assist-slash-option-${command.id}`;
}

/** A row of the slash menu: a model command, or one the composer runs itself. */
type SlashMenuItem =
  | { kind: "model"; command: SlashCommandDefinition }
  | { kind: "local"; command: LocalSlashCommand };

function getSlashCommandIcon(id: SlashCommandId) {
  switch (id) {
    case "fix":
      return Wrench;
    case "layout":
      return Ruler;
    case "explain":
      return ChatCircleText;
    case "rewrite":
      return PencilSimpleLine;
    case "proofread":
      return CheckCircle;
    case "translate":
      return Translate;
    case "cite":
      return Quotes;
    case "bib":
      return Books;
    case "table":
      return Table;
    case "figure":
      return Image;
    case "equation":
      return Function;
    case "review":
      return MagnifyingGlass;
    case "check":
      return Scales;
    case "summarize":
      return Article;
    case "preamble":
      return Package;
    default:
      return ChatCircleText;
  }
}

const KNOWN_SLASH_COMMAND_IDS = new Set<string>(
  SLASH_COMMANDS.map((c) => c.id),
);

export function AgentComposer({
  projectId,
  webSearchEnabled = false,
  onWebSearchEnabledChange,
  running,
  disabled = false,
  paths = [],
  getOpenPath,
  onSend,
  onStop,
  mode = "manual",
  modeUpdating = false,
  onModeChange,
  attachments: externalAttachments,
  setAttachments: externalSetAttachments,
  attachedSelection: externalAttachedSelection,
  setAttachedSelection: externalSetAttachedSelection,
  history = [],
  restoredDraft = null,
  showSelectionActions = false,
  chatId = null,
  contextUsage = null,
  contextOpen = false,
  onContextOpenChange,
  onLocalCommand,
  compacting = false,
  chatModel,
  onChatModelChange,
}: {
  projectId?: string;
  webSearchEnabled?: boolean;
  onWebSearchEnabledChange?: (enabled: boolean) => void;
  running: boolean;
  chatModel?: "fast" | "advanced";
  onChatModelChange?: (model: "fast" | "advanced") => void;
  disabled?: boolean;
  paths?: string[];
  /** The open file, asked for when the slash menu is built. */
  getOpenPath?: () => string | null;
  chatId?: string | null;
  /**
   * `text` is the words after a recognised slash command, or the whole input
   * when none is. `command` is set only for a recognised command.
   */
  onSend: (
    text: string,
    attachments: AttachmentRef[],
    attachedSelection?: AttachedSelection | null,
    command?: SlashCommandInvocation,
    images?: ChatImage[],
  ) => void;
  onStop: () => void;
  mode?: AgentMode;
  modeUpdating?: boolean;
  onModeChange?: (mode: AgentMode) => void;
  attachments?: AttachmentRef[];
  setAttachments?: React.Dispatch<React.SetStateAction<AttachmentRef[]>>;
  attachedSelection?: AttachedSelection | null;
  setAttachedSelection?: React.Dispatch<
    React.SetStateAction<AttachedSelection | null>
  >;
  history?: string[];
  /** A queued message taken back to be edited; a new object each time. */
  restoredDraft?: { text: string; command?: SlashCommandInvocation } | null;
  showSelectionActions?: boolean;
  /** The chat's context window usage; null until a provider is set up. */
  contextUsage?: ContextUsageSnapshot | null;
  /** Whether the context usage popover is open; it is anchored to the meter. */
  contextOpen?: boolean;
  onContextOpenChange?: (open: boolean) => void;
  /** Runs a local slash command (e.g. `/context`) instead of sending it. */
  onLocalCommand?: (id: LocalSlashCommandId, args?: string) => void;
  /** A compaction is going: nothing can be sent or queued until it ends. */
  compacting?: boolean;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const draftRef = useRef<string>("");
  const [internalAttachments, setInternalAttachments] = useState<
    AttachmentRef[]
  >([]);
  const [internalAttachedSelection, setInternalAttachedSelection] =
    useState<AttachedSelection | null>(null);
  const dismissedSelectionRef = useRef<AttachedSelection | null>(null);

  const handleSetAttachedSelection = useCallback(
    (action: React.SetStateAction<AttachedSelection | null>) => {
      setInternalAttachedSelection((prev) => {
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

  const attachments = externalAttachments ?? internalAttachments;
  const setAttachments = externalSetAttachments ?? setInternalAttachments;
  const attachedSelection =
    externalAttachedSelection !== undefined
      ? externalAttachedSelection
      : internalAttachedSelection;
  const setAttachedSelection =
    externalSetAttachedSelection ?? handleSetAttachedSelection;

  const removeSelectionRange = useCallback(
    (index: number) => {
      if (!attachedSelection) return;
      const ranges = attachedSelection.ranges;
      if (!ranges || ranges.length <= 1) {
        setAttachedSelection(null);
        return;
      }
      const remaining = ranges.filter((_, i) => i !== index);
      if (remaining.length === 1) {
        const single = remaining[0];
        setAttachedSelection({
          path: attachedSelection.path,
          from: single.from,
          to: single.to,
          text: single.text,
          scope: single.scope,
        });
      } else {
        setAttachedSelection({
          path: attachedSelection.path,
          from: remaining[0].from,
          to: remaining[remaining.length - 1].to,
          text: remaining.map((r) => r.text).join("\n\n"),
          ranges: remaining,
        });
      }
    },
    [attachedSelection, setAttachedSelection],
  );

  const [query, setQuery] = useState<string | null>(null);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  // Records the connected connectors that runs in this chat may use, so it
  // stays mounted whether or not the Connectors submenu is ever opened
  useChatConnectors(chatId);
  const [images, setImages] = useState<GeneratorImage[]>([]);
  // Pictures picked with @ and still being read, each as the chat it is for:
  // nothing is sent there without them
  const [loadingChats, setLoadingChats] = useState<Array<string | null>>([]);
  const loadingImages = loadingChats.filter((id) => id === chatId).length;
  // Both are absent outside the editor, where a mention stays a file reference
  const fileTree = useContext(FileTreeDataContext);
  const project = useContext(ProjectContext);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const pdfTurn = usePdfTurnContext();
  // Keep the action discoverable even before the PDF viewer mounts.
  const pdfViewerAvailable = usePdfViewerAvailable();
  const showPdfAreaButton = Boolean(getMeta("ol-aiAssistEnabled"));
  // Esc cancels a box being drawn wherever the focus is, not just in the input
  useEventListener(
    "keydown",
    useCallback(
      (event: Event) => {
        if (
          pdfTurn.boxSelecting &&
          (event as globalThis.KeyboardEvent).key === "Escape"
        ) {
          cancelPdfBoxSelect();
        }
      },
      [pdfTurn.boxSelecting],
    ),
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const contextMeterRef = useRef<HTMLButtonElement>(null);
  const creditMeterRef = useRef<HTMLButtonElement>(null);
  const { balance: creditBalance } = useCreditBalance(running);
  const [creditPopoverOpen, setCreditPopoverOpen] = useState(false);
  const [, refreshModels] = useState(0);
  useEffect(() => {
    const refresh = () => refreshModels(value => value + 1);
    window.addEventListener("aiAssist:providerChanged", refresh);
    window.addEventListener("aiAssist:fastProviderChanged", refresh);
    return () => {
      window.removeEventListener("aiAssist:providerChanged", refresh);
      window.removeEventListener("aiAssist:fastProviderChanged", refresh);
    };
  }, []);
  const selectedModel = resolveChatModel(chatModel);

  const menuRef = useRef<HTMLUListElement>(null);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  // Set when a send was held for a missing required input, until the next edit
  const [slashMissing, setSlashMissing] = useState(false);
  // Why the last send was held back, shown above the input until it changes
  const [heldNotice, setHeldNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!running) setHeldNotice(null);
  }, [running]);

  const autoResize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;

    const originalValue = el.value;
    if (!originalValue && el.placeholder) {
      el.value = el.placeholder;
    }

    el.style.height = "auto";
    const scrollHeight = el.scrollHeight;

    if (!originalValue) {
      el.value = "";
    }

    const panelEl = el.closest(".ai-assist-panel");
    const panelHeight = panelEl?.clientHeight || window.innerHeight;
    const maxAllowedHeight = Math.max(80, Math.floor(panelHeight / 3));
    const nextHeight = Math.max(24, Math.min(scrollHeight, maxAllowedHeight));
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = scrollHeight > maxAllowedHeight ? "auto" : "hidden";
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;

    let rafId: number | null = null;
    const handleResize = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        autoResize();
      });
    };

    window.addEventListener("resize", handleResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && el.parentElement) {
      ro = new ResizeObserver(handleResize);
      ro.observe(el.parentElement);
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      if (ro) ro.disconnect();
    };
  }, [autoResize]);

  useEffect(() => {
    autoResize();
  }, [value, disabled, autoResize]);

  const modeConfig: Record<
    AgentMode,
    { label: string; desc: string; num: string; icon: React.ReactNode }
  > = {
    manual: {
      label: t("ai_assist_mode_manual", "Manual"),
      desc: t("ai_assist_mode_manual_desc", "Always ask before making changes"),
      num: "1",
      icon: <HandPalm size={15} weight="bold" />,
    },
    acceptEdits: {
      label: t("ai_assist_mode_accept_edits", "Accept edits"),
      desc: t(
        "ai_assist_mode_accept_edits_desc",
        "Automatically accept all file edits",
      ),
      num: "2",
      icon: <PencilSimple size={15} weight="bold" />,
    },
    plan: {
      label: t("ai_assist_mode_plan", "Plan"),
      desc: t(
        "ai_assist_mode_plan_desc",
        "Create a plan before making changes",
      ),
      num: "3",
      icon: <ListChecks size={15} weight="bold" />,
    },
  };

  const effectiveMode = mode || "manual";
  const currentModeConfig = modeConfig[effectiveMode] || modeConfig.manual;

  /**
   * Pick a mode by typing the number shown against it, like Claude Code.
   *
   * Only while the menu is open: the composer textarea has focus otherwise, and
   * there a digit is just text. The accepted keys come from the same `num` the
   * menu renders, so the badge and the shortcut cannot drift apart.
   */
  const onModeMenuKeyDown = (event: KeyboardEvent) => {
    // Closes the menu only, not the run as well
    if (event.key === "Escape" && modeMenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      setModeMenuOpen(false);
      document.getElementById("ai-assist-mode-toggle")?.focus();
      return;
    }
    const picked = (Object.keys(modeConfig) as AgentMode[]).find(
      (candidate) => modeConfig[candidate].num === event.key,
    );
    if (modeUpdating || !picked) return;
    event.preventDefault();
    onModeChange?.(picked);
    setModeMenuOpen(false);
  };

  const addFiles = useCallback(
    // Resolves to how many of the files could be read as pictures
    async (files: File[], startedIn = shownChatRef.current) => {
      if (disabled || files.length === 0) return 0;
      const imageFiles = files.filter(
        (f) =>
          f.type.startsWith("image/") ||
          /\.(png|jpe?g|webp|gif)$/i.test(f.name),
      );
      if (imageFiles.length === 0) return 0;

      const normalizedList: GeneratorImage[] = [];
      for (const file of imageFiles) {
        try {
          const normalized = await normalizeImage(file);
          normalizedList.push(normalized);
        } catch {
          // Ignore unreadable images
        }
      }

      if (normalizedList.length > 0) {
        const add = (prev: GeneratorImage[]) => [
          ...prev,
          ...normalizedList.slice(0, Math.max(0, MAX_IMAGES - prev.length)),
        ];
        // Read after its chat was left: it goes into that chat's draft
        const left = draftsRef.current.get(startedIn);
        if (shownChatRef.current === startedIn) setImages(add);
        else if (left) left.images = add(left.images);
      }
      return normalizedList.length;
    },
    [disabled],
  );

  const handleFilesSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) {
      void addFiles(Array.from(files));
    }
    event.target.value = "";
  };

  const removeImage = (index: number) => {
    setImages((prev) => prev.filter((_, i) => i !== index));
  };

  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    const imageFile = imageFromClipboard(event.clipboardData);
    if (imageFile) {
      event.preventDefault();
      void addFiles([imageFile]);
    }
  };

  const onDragOver = (event: React.DragEvent) => {
    if (disabled) return;
    event.preventDefault();
    setIsDragOver(true);
  };

  const onDragLeave = (event: React.DragEvent) => {
    event.preventDefault();
    setIsDragOver(false);
  };

  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setIsDragOver(false);
    if (disabled) return;
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      void addFiles(Array.from(files));
    }
  };

  const handleSlashCommandsClick = () => {
    setValue((current) => (current.startsWith("/") ? current : `/${current}`));
    setSlashQuery("");
    setSlashIndex(0);
    const nextLen = value.startsWith("/") ? value.length : value.length + 1;
    setCaretToEnd(nextLen);
    textareaRef.current?.focus();
  };

  useEffect(() => {
    if (query === null) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current && !menuRef.current.contains(target)) {
        setQuery(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [query]);

  // Model commands first, then the local ones (run by the composer) in their own group
  const topUsedIds = useMemo(
    () =>
      slashQuery === null
        ? []
        : getTopUsedCommandIds(3, KNOWN_SLASH_COMMAND_IDS),
    [slashQuery === null],
  );
  // With a name typed, commands it starts come first; with none, the frequent
  // ones stay together so each heading shows once
  const slashRank = ({ command }: SlashMenuItem): number => {
    const q = slashQuery?.toLowerCase();
    if (!q) return topUsedIds.includes(command.id as SlashCommandId) ? 0 : 1;
    if (command.id.startsWith(q)) return 0;
    return command.aliases?.some((alias) => alias.startsWith(q)) ? 1 : 2;
  };
  const openPath = slashQuery === null ? null : getOpenPath?.();
  const slashItems: SlashMenuItem[] =
    slashQuery === null
      ? []
      : [
          ...filterSlashCommands(
            slashQuery,
            openPath ? formatOf(openPath) : null,
          ).map(
            (command): SlashMenuItem => ({ kind: "model", command }),
          ),
          ...filterLocalSlashCommands(slashQuery).map(
            (command): SlashMenuItem => ({ kind: "local", command }),
          ),
        ].sort((a, b) =>
          // Unfiltered, the local ones keep their own group at the end
          !slashQuery && (a.kind === "local" || b.kind === "local")
            ? 0
            : slashRank(a) - slashRank(b),
        );
  const slashOpen = slashItems.length > 0;
  const activeSlash = Math.min(slashIndex, slashItems.length - 1);
  useEffect(() => {
    if (!slashOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        slashMenuRef.current?.contains(target) ||
        target === textareaRef.current
      ) {
        return;
      }
      setSlashQuery(null);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [slashOpen]);

  // Keep the highlighted row in view while arrowing through a long list
  useEffect(() => {
    if (!slashOpen) return;
    const option = document.getElementById(
      slashOptionId(slashItems[activeSlash].command),
    );
    option?.scrollIntoView?.({ block: "nearest" });
  }, [slashOpen, activeSlash, slashQuery]);

  useEffect(() => {
    setHistoryIndex(-1);
  }, [history]);

  // A draft belongs to its chat. Runs before the restored draft below, so a
  // fork's text lands in the new chat's box rather than on the old one's words
  const draftsRef = useRef(new Map<string | null, ChatDraft>());
  const shownChatRef = useRef(chatId);
  useEffect(() => {
    const previous = shownChatRef.current;
    if (previous === chatId) return;
    shownChatRef.current = chatId;
    draftsRef.current.set(previous, {
      // Browsing the history, the draft is what was typed before it
      value: historyIndex === -1 ? value : draftRef.current,
      images,
      attachments,
    });
    const next = draftsRef.current.get(chatId);
    setValue(next?.value ?? "");
    setImages(next?.images ?? []);
    setAttachments(next?.attachments ?? []);
    setQuery(null);
    setSlashQuery(null);
    setSlashMissing(false);
    setHeldNotice(null);
    setHistoryIndex(-1);
    draftRef.current = "";
  }, [chatId]);

  // Ahead of anything already typed, one message per line, as Claude Code
  // hands back what you queued
  useEffect(() => {
    if (!restoredDraft) return;
    const restoredText = restoredDraft.command
      ? `/${restoredDraft.command.id}${restoredDraft.text ? ` ${restoredDraft.text}` : ''}`
      : restoredDraft.text;
    setValue((current) =>
      current.trim() ? `${restoredText}\n${current}` : restoredText,
    );
    setSlashQuery(null);
    setHistoryIndex(-1);
    textareaRef.current?.focus();
  }, [restoredDraft]);

  // "Custom prompt" in TeXGPT and Writing tools opens the chat here
  useEventListener("aiAssist:focusComposer", () => {
    textareaRef.current?.focus();
  });

  useEventListener("aiAssist:selectionChanged", (event: Event) => {
    if (externalSetAttachedSelection) return;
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
  });

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    const next = event.target.value;
    const caret = event.target.selectionStart ?? next.length;

    if (historyIndex !== -1) {
      setHistoryIndex(-1);
    }

    // The context panel floats over the box and its menus
    if (contextOpen) onContextOpenChange?.(false);

    const completed = next.match(/@([^\s@]+)\s$/);
    if (completed) {
      const ref = parseAttachmentRef(completed[1]);
      if (ref && paths.includes(ref.path)) {
        mention(ref);
        setValue(
          next.slice(0, completed.index) +
            next.slice(completed.index! + completed[0].length),
        );
        setQuery(null);
        return;
      }
    }

    setValue(next);
    setQuery(mentionQueryAt(next, caret));
    setMentionIndex(0);
    setSlashQuery(slashQueryAt(next, caret));
    setSlashMissing(false);
    setHeldNotice(null);
    setSlashIndex(0);
  };

  /**
   * A mentioned picture goes as a picture, the same as an uploaded one: a file
   * reference only carries text. Anything else, or one that cannot be read,
   * stays a reference.
   */
  const mention = (ref: AttachmentRef) => {
    const type = ref.from === undefined ? imageTypeOf(ref.path) : undefined;
    const tree = fileTree?.fileTreeData;
    const found = type && tree ? findEntityByPath(tree, ref.path) : null;
    const id = projectId ?? project?.projectId;
    if (
      !id ||
      found?.type !== "fileRef" ||
      !("hash" in found.entity) ||
      images.length + loadingImages >= MAX_IMAGES
    ) {
      setAttachments((current) => [...current, ref]);
      return;
    }
    const url = `/project/${id}/blob/${found.entity.hash}`;
    // The chat may be left while the picture loads: it stays with this one
    const chat = shownChatRef.current;
    setLoadingChats((current) => [...current, chat]);
    void (async () => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(response.statusText);
        const name = ref.path.slice(ref.path.lastIndexOf("/") + 1);
        const file = new File([await response.blob()], name, { type });
        if (!(await addFiles([file], chat))) throw new Error("unreadable");
      } catch {
        const left = draftsRef.current.get(chat);
        if (shownChatRef.current === chat) {
          setAttachments((current) => [...current, ref]);
        } else if (left) left.attachments = [...left.attachments, ref];
      } finally {
        setLoadingChats((current) => {
          const done = current.indexOf(chat);
          return current.filter((_, i) => i !== done);
        });
      }
    })();
  };

  const choose = (path: string) => {
    mention({ path });
    setValue((current) => current.replace(MENTION_RE, ""));
    setQuery(null);
    textareaRef.current?.focus();
  };

  // A PDF selection or box is content to send, like an attached selection. A
  // box still being captured is not: it would miss this message.
  const hasPdfContent =
    pdfTurn.selections.length > 0 || pdfTurn.areas.length > 0;
  const hasPdfChips = hasPdfContent || pdfTurn.pendingAreas > 0;

  const hasSendableContent = (text: string) =>
    Boolean(text) ||
    attachments.length > 0 ||
    attachedSelection !== null ||
    images.length > 0 ||
    hasPdfContent;
  const hasContent = hasSendableContent(value.trim()) || loadingImages > 0;

  /**
   * A local command is run here and never sent: the input is cleared, the
   * menu closes, and the chat gets the id. It works mid-run too.
   */
  const runLocalCommand = (id: LocalSlashCommandId, args?: string) => {
    // A compaction needs the chat to itself: refused while a reply, an
    // approval or a queued message is live, and the text stays to retry.
    // /context reads the chat and works mid-run.
    if (id === "compact" && running) {
      const typed = args ? `/compact ${args}` : "/compact";
      setValue(typed);
      setCaretToEnd(typed.length);
      setSlashQuery(null);
      setHeldNotice(
        compacting
          ? t(
              "ai_assist_compact_wait_compacting",
              "Wait for the compaction to finish",
            )
          : t(
              "ai_assist_compact_wait_reply",
              "Wait for the current reply to finish",
            ),
      );
      return;
    }
    setHeldNotice(null);
    setValue("");
    setSlashQuery(null);
    setQuery(null);
    setSlashMissing(false);
    setHistoryIndex(-1);
    draftRef.current = "";
    if (args) onLocalCommand?.(id, args);
    else onLocalCommand?.(id);
  };

  const sendText = (text: string) => {
    if (disabled) return;
    const trimmed = text.trim();
    // Nothing can be queued into a compaction: the text stays in the box
    if (compacting && !parseLocalSlashInput(trimmed)) {
      setHeldNotice(
        t(
          "ai_assist_compact_wait_compacting",
          "Wait for the compaction to finish",
        ),
      );
      return;
    }
    // A local command typed in full, with or without words, runs here
    const localInput = parseLocalSlashInput(trimmed);
    if (localInput) {
      runLocalCommand(
        localInput.command.id,
        localInput.args || undefined,
      );
      return;
    }
    if (loadingImages > 0 || !hasSendableContent(trimmed)) return;
    const chatImages: ChatImage[] = images.map((img) => ({
      mediaType: img.mediaType,
      data: img.data,
    }));
    const imagesToSend = chatImages.length > 0 ? chatImages : undefined;

    // A known command goes out as its arguments plus the command; anything
    // else, including an unknown `/word`, goes out as typed
    const parsed = parseSlashInput(trimmed);
    // A command missing a required input stays in the box with its hint
    // flagged, completed to `/name ` so the input can be typed straight away
    if (parsed && missingSlashParams(parsed.command, parsed.args).length > 0) {
      if (!/\s$/.test(value)) {
        const completed = `${value.trimEnd()} `;
        setValue(completed);
        setCaretToEnd(completed.length);
      }
      setSlashQuery(null);
      setSlashMissing(true);
      textareaRef.current?.focus();
      return;
    }
    if (parsed) {
      recordSlashCommandUsage(parsed.command.id);
      const commandInvocation: SlashCommandInvocation = {
        id: parsed.command.id,
        args: parsed.args,
      };
      if (imagesToSend) {
        onSend(
          parsed.args,
          attachments,
          attachedSelection,
          commandInvocation,
          imagesToSend,
        );
      } else {
        onSend(parsed.args, attachments, attachedSelection, commandInvocation);
      }
    } else if (imagesToSend) {
      onSend(
        trimmed,
        attachments,
        attachedSelection,
        undefined,
        imagesToSend,
      );
    } else {
      onSend(trimmed, attachments, attachedSelection);
    }
    setValue("");
    setAttachments([]);
    setImages([]);
    setQuery(null);
    setSlashQuery(null);
    setAttachedSelection(null);
    setHistoryIndex(-1);
    draftRef.current = "";
  };

  const send = () => {
    sendText(value);
  };

  const setCaretToEnd = (len: number) => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.selectionStart = len;
      textarea.selectionEnd = len;
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.setSelectionRange(len, len);
        }
      });
    }
  };

  /**
   * Picking a command replaces the lone `/word` with `/id ` and keeps focus, so
   * the user can type the arguments straight away.
   */
  const pickCommand = (command: SlashCommandDefinition) => {
    const text = `/${command.id} `;
    setValue(text);
    setSlashQuery(null);
    setCaretToEnd(text.length);
    textareaRef.current?.focus();
  };

  // Each `t()` takes a literal key so the static extraction sees it, the same
  // rule as agent-empty-state.tsx. The catalog's English is the fallback.
  const localLabelFor = (command: LocalSlashCommand): string => {
    switch (command.id) {
      case "context":
        return t("ai_assist_slash_context", command.label);
      case "compact":
        return t("ai_assist_slash_compact", command.label);
    }
  };

  const localDescriptionFor = (command: LocalSlashCommand): string => {
    switch (command.id) {
      case "context":
        return t("ai_assist_slash_context_desc", command.description);
      case "compact":
        return t("ai_assist_slash_compact_desc", command.description);
    }
  };

  const slashLabelFor = (command: SlashCommandDefinition): string => {
    switch (command.id) {
      case "fix":
        return t("ai_assist_slash_fix", command.label);
      case "layout":
        return t("ai_assist_slash_layout", command.label);
      case "bib":
        return t("ai_assist_slash_bib", command.label);
      case "explain":
        return t("ai_assist_slash_explain", command.label);
      case "rewrite":
        return t("ai_assist_slash_rewrite", command.label);
      case "proofread":
        return t("ai_assist_slash_proofread", command.label);
      case "translate":
        return t("ai_assist_slash_translate", command.label);
      case "cite":
        return t("ai_assist_slash_cite", command.label);
      case "table":
        return t("ai_assist_slash_table", command.label);
      case "figure":
        return t("ai_assist_slash_figure", command.label);
      case "equation":
        return t("ai_assist_slash_equation", command.label);
      case "review":
        return t("ai_assist_slash_review", command.label);
      case "check":
        return t("ai_assist_slash_check", command.label);
      case "summarize":
        return t("ai_assist_slash_summarize", command.label);
      case "preamble":
        return t("ai_assist_slash_preamble", command.label);
    }
  };

  const slashDescriptionFor = (command: SlashCommandDefinition): string => {
    switch (command.id) {
      case "fix":
        return t("ai_assist_slash_fix_desc", command.description);
      case "layout":
        return t("ai_assist_slash_layout_desc", command.description);
      case "bib":
        return t("ai_assist_slash_bib_desc", command.description);
      case "explain":
        return t("ai_assist_slash_explain_desc", command.description);
      case "rewrite":
        return t("ai_assist_slash_rewrite_desc", command.description);
      case "proofread":
        return t("ai_assist_slash_proofread_desc", command.description);
      case "translate":
        return t("ai_assist_slash_translate_desc", command.description);
      case "cite":
        return t("ai_assist_slash_cite_desc", command.description);
      case "table":
        return t("ai_assist_slash_table_desc", command.description);
      case "figure":
        return t("ai_assist_slash_figure_desc", command.description);
      case "equation":
        return t("ai_assist_slash_equation_desc", command.description);
      case "review":
        return t("ai_assist_slash_review_desc", command.description);
      case "check":
        return t("ai_assist_slash_check_desc", command.description);
      case "summarize":
        return t("ai_assist_slash_summarize_desc", command.description);
      case "preamble":
        return t("ai_assist_slash_preamble_desc", command.description);
    }
  };

  const slashArgsFor = (command: SlashCommandDefinition): string => {
    const hint = command.argumentHint ?? "";
    switch (command.id) {
      case "fix":
        return t("ai_assist_slash_fix_args", hint);
      case "layout":
        return t("ai_assist_slash_layout_args", hint);
      case "bib":
        return t("ai_assist_slash_bib_args", hint);
      case "explain":
        return t("ai_assist_slash_explain_args", hint);
      case "rewrite":
        return t("ai_assist_slash_rewrite_args", hint);
      case "proofread":
        return t("ai_assist_slash_proofread_args", hint);
      case "translate":
        return t("ai_assist_slash_translate_args", hint);
      case "cite":
        return t("ai_assist_slash_cite_args", hint);
      case "table":
        return t("ai_assist_slash_table_args", hint);
      case "figure":
        return t("ai_assist_slash_figure_args", hint);
      case "equation":
        return t("ai_assist_slash_equation_args", hint);
      case "review":
        return t("ai_assist_slash_review_args", hint);
      case "check":
        return t("ai_assist_slash_check_args", hint);
      case "summarize":
        return t("ai_assist_slash_summarize_args", hint);
      case "preamble":
        return t("ai_assist_slash_preamble_args", hint);
    }
  };

  const matches =
    query === null
      ? []
      : paths
          .filter((path) => path.toLowerCase().includes(query.toLowerCase()))
          .slice(0, 8);
  const mentionOpen = matches.length > 0;
  const activeMention = Math.min(mentionIndex, matches.length - 1);
  useEffect(() => {
    if (!mentionOpen) return;
    document
      .getElementById(`ai-assist-mention-option-${activeMention}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [mentionOpen, activeMention, query]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (disabled) return;
    // An input method is still writing the word: its keys are not ours
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "u") {
      event.preventDefault();
      fileInputRef.current?.click();
      return;
    }
    if (event.key === "Tab" && event.shiftKey) {
      event.preventDefault();
      if (!modeUpdating) {
        const next = nextMode(effectiveMode);
        onModeChange?.(next);
      }
      return;
    }
    if (slashOpen && !event.shiftKey) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashIndex((activeSlash + 1) % slashItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashIndex(
          (activeSlash - 1 + slashItems.length) % slashItems.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        // A name the open file hides still runs when typed out in full,
        // not whatever else the word happens to match
        const hidden =
          slashQuery === null ? null : findSlashCommand(slashQuery);
        if (
          event.key === "Enter" &&
          hidden &&
          !slashItems.some((item) => item.command === hidden)
        ) {
          sendText(`/${slashQuery}`);
          return;
        }
        const picked = slashItems[activeSlash];
        // A local command runs on pick. Tab on one that takes words
        // completes it, so the words can be typed (`/compact keep the math`)
        if (picked.kind === "local") {
          if (event.key === "Tab" && picked.command.argumentHint) {
            const completed = `/${picked.command.id} `;
            setValue(completed);
            setCaretToEnd(completed.length);
            setSlashQuery(null);
            return;
          }
          runLocalCommand(picked.command.id);
          return;
        }
        // A name typed out in full is a command to run, as in Claude Code:
        // Enter sends it with no arguments. Tab, or a partial name, completes.
        const typedInFull =
          event.key === "Enter" &&
          slashQuery !== null &&
          findSlashCommand(slashQuery) === picked.command;
        if (typedInFull) {
          sendText(`/${slashQuery}`);
        } else {
          pickCommand(picked.command);
        }
        return;
      }
    }
    if (mentionOpen && !event.shiftKey) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setMentionIndex(
          (activeMention + step + matches.length) % matches.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        choose(matches[activeMention]);
        return;
      }
    }
    if (event.key === "Escape") {
      // One Esc closes one thing. Kept from the panel's own listener, which
      // would stop the run on the same key press
      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      // Cancelling a box is the first Esc; it must not also clear the input
      if (pdfTurn.boxSelecting) {
        consume();
        cancelPdfBoxSelect();
        return;
      }
      if (plusMenuOpen) {
        consume();
        setPlusMenuOpen(false);
        return;
      }
      if (mentionOpen) {
        consume();
        setQuery(null);
        return;
      }
      if (slashOpen) {
        consume();
        setSlashQuery(null);
        return;
      }
      if (hasContent) {
        // Esc is the way out of whatever you just typed. Stopping the run as
        // well would throw away the model's work to clear a textarea.
        consume();
        setValue("");
        setImages([]);
        setHistoryIndex(-1);
        draftRef.current = "";
        return;
      }
      if (running) {
        consume();
        onStop();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // While a run is going this queues the message rather than starting a
      // second run; the panel decides which, so the composer just sends.
      send();
      return;
    }

    if (query === null && history.length > 0) {
      if (event.key === "ArrowUp") {
        const textarea = textareaRef.current;
        const caret = textarea?.selectionStart ?? 0;
        const isAtTopLine = !value.slice(0, caret).includes("\n");

        if (isAtTopLine || historyIndex >= 0 || value === "") {
          event.preventDefault();
          if (historyIndex === -1) {
            draftRef.current = value;
          }
          const nextIndex =
            historyIndex === -1
              ? 0
              : Math.min(historyIndex + 1, history.length - 1);
          const targetText = history[history.length - 1 - nextIndex];
          setValue(targetText);
          setHistoryIndex(nextIndex);
          setCaretToEnd(targetText.length);
        }
      } else if (event.key === "ArrowDown" && historyIndex >= 0) {
        event.preventDefault();
        if (historyIndex > 0) {
          const nextIndex = historyIndex - 1;
          const targetText = history[history.length - 1 - nextIndex];
          setValue(targetText);
          setHistoryIndex(nextIndex);
          setCaretToEnd(targetText.length);
        } else {
          const draft = draftRef.current;
          setValue(draft);
          setHistoryIndex(-1);
          setCaretToEnd(draft.length);
        }
      }
    }
  };

  const sendLabel = running
    ? t("ai_assist_send_to_running_agent", "Send to the running agent")
    : t("send", "Send");

  // The command the input starts with, once it is recognised
  const slashCommand = parseSlashInput(value);
  // A command chosen with no arguments yet: its argument hint shows in the
  // input, after the command, where the arguments will go
  const slashGhost =
    slashCommand !== null &&
    slashCommand.args === "" &&
    /\s$/.test(value) &&
    slashCommand.command.argumentHint
      ? slashArgsFor(slashCommand.command)
      : null;

  // A local command being typed with its words, e.g. `/compact keep the math`
  const typedLocal = parseLocalSlashInput(value);

  /** A local command row: no model command behind it, so it only runs. */
  const renderLocalSlashOption = (command: LocalSlashCommand, index: number) => {
    const startsGroup =
      !slashQuery && index > 0 && slashItems[index - 1].kind === "model";
    return (
      <li key={command.id}>
        {startsGroup && (
          <div className="ai-assist-slash-section-header">
            <span>{t("ai_assist_slash_session_header", "This chat")}</span>
          </div>
        )}
        <button
          type="button"
          role="option"
          id={slashOptionId(command)}
          className={`ai-assist-slash-option ${index === activeSlash ? "is-active" : ""}`}
          aria-selected={index === activeSlash}
          onMouseEnter={() => setSlashIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => runLocalCommand(command.id)}
        >
          <span className="ai-assist-slash-option-icon">
            {command.id === "compact" ? (
              <Archive size={16} aria-hidden="true" />
            ) : (
              <ChartDonut size={16} aria-hidden="true" />
            )}
          </span>
          <div className="ai-assist-slash-option-content">
            <div className="ai-assist-slash-option-top">
              <span className="ai-assist-slash-menu-id">/{command.id}</span>
              <span className="ai-assist-slash-menu-label">
                {localLabelFor(command)}
              </span>
            </div>
            {command.argumentHint && (
              <span className="ai-assist-slash-menu-args">
                {t("ai_assist_slash_compact_args", command.argumentHint)}
              </span>
            )}
            <span className="ai-assist-slash-menu-desc">
              {localDescriptionFor(command)}
            </span>
          </div>
        </button>
      </li>
    );
  };
  return (
    <div className="ai-assist-composer">
      {showSelectionActions &&
        attachedSelection &&
        !running &&
        !disabled &&
        value.trim() === "" &&
        query === null && (
          <SelectionQuickActions
            variant="chips"
            selection={attachedSelection}
            disabled={disabled}
            onPick={(action) => sendText(action.prompt)}
          />
        )}
      <div
        className={`ai-assist-composer-box ${disabled ? "is-disabled" : ""} ${isDragOver ? "is-drag-over" : ""}`}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {mentionOpen && (
          <ul
            ref={menuRef}
            id="ai-assist-mention-menu"
            className="ai-assist-mention-menu"
            role="listbox"
          >
            {matches.map((path, index) => {
              const slash = path.lastIndexOf("/");
              const name = slash === -1 ? path : path.slice(slash + 1);
              const dir = slash === -1 ? null : path.slice(0, slash);
              return (
                <li key={path}>
                  <button
                    type="button"
                    role="option"
                    id={`ai-assist-mention-option-${index}`}
                    className={index === activeMention ? "is-active" : ""}
                    aria-selected={index === activeMention}
                    aria-label={path}
                    onMouseMove={() => setMentionIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => choose(path)}
                  >
                    <FileText
                      size={15}
                      className="ai-assist-mention-menu-icon"
                      aria-hidden="true"
                    />
                    <span className="ai-assist-mention-menu-name">{name}</span>
                    {dir && (
                      <span className="ai-assist-mention-menu-dir">{dir}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {slashOpen && (
          <div
            ref={slashMenuRef}
            className="ai-assist-slash-menu-container"
          >
            <ul
              id="ai-assist-slash-menu"
              className="ai-assist-slash-menu"
              role="listbox"
              aria-label={t("ai_assist_slash_menu_label", "Commands")}
            >
              {slashItems.map((item, index) => {
                if (item.kind === "local") {
                  return renderLocalSlashOption(item.command, index);
                }
                const command = item.command;
                const IconComponent = getSlashCommandIcon(command.id);
                const selectionUsed =
                  command.selection !== "none" && attachedSelection !== null;
                const isFrequent = topUsedIds.includes(command.id);
                const showFrequentHeader =
                  !slashQuery && index === 0 && isFrequent;
                const prev = slashItems[index - 1];
                const showAllHeader =
                  !slashQuery &&
                  topUsedIds.length > 0 &&
                  index > 0 &&
                  !isFrequent &&
                  prev.kind !== "local" &&
                  topUsedIds.includes(prev.command.id);

                return (
                  <li key={command.id}>
                    {showFrequentHeader && (
                      <div className="ai-assist-slash-section-header">
                        <ClockCounterClockwise size={12} aria-hidden="true" />
                        <span>
                          {t(
                            "ai_assist_slash_recent_header",
                            "Frequently Used",
                          )}
                        </span>
                      </div>
                    )}
                    {showAllHeader && (
                      <div className="ai-assist-slash-section-header">
                        <span>
                          {t("ai_assist_slash_all_header", "All Commands")}
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      id={slashOptionId(command)}
                      className={`ai-assist-slash-option ${index === activeSlash ? "is-active" : ""}`}
                      aria-selected={index === activeSlash}
                      onMouseEnter={() => setSlashIndex(index)}
                      onMouseMove={() => {
                        if (slashIndex !== index) {
                          setSlashIndex(index);
                        }
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pickCommand(command)}
                    >
                      <span className="ai-assist-slash-option-icon">
                        <IconComponent size={16} aria-hidden="true" />
                      </span>
                      <div className="ai-assist-slash-option-content">
                        <div className="ai-assist-slash-option-top">
                          <span className="ai-assist-slash-menu-id">
                            /{command.id}
                          </span>
                          <span className="ai-assist-slash-menu-label">
                            {slashLabelFor(command)}
                          </span>
                          {command.argumentHint && (
                            <span className="ai-assist-slash-menu-args">
                              {slashArgsFor(command)}
                            </span>
                          )}
                          <div className="ai-assist-slash-badges-wrapper">
                            {isFrequent && !slashQuery && (
                              <HoverHint description={t("ai_assist_frequently_used", "Frequently used")}>
                                <span
                                  className="ai-assist-slash-badge ai-assist-slash-badge-frequent"
                                >
                                  <Lightning
                                    size={10}
                                    weight="fill"
                                    aria-hidden="true"
                                  />
                                </span>
                              </HoverHint>
                            )}
                            {command.scope === "read" ? (
                              <span className="ai-assist-slash-badge ai-assist-slash-badge-readonly">
                                {t(
                                  "ai_assist_slash_badge_read_only",
                                  "read-only",
                                )}
                              </span>
                            ) : (
                              <span className="ai-assist-slash-badge ai-assist-slash-badge-edit">
                                {t(
                                  "ai_assist_slash_badge_edits",
                                  "edits files",
                                )}
                              </span>
                            )}
                            {selectionUsed && (
                              <span className="ai-assist-slash-badge ai-assist-slash-badge-selection">
                                {t(
                                  "ai_assist_slash_badge_uses_selection",
                                  "uses selection",
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                        <span className="ai-assist-slash-menu-desc">
                          {slashDescriptionFor(command)}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="ai-assist-slash-footer" aria-hidden="true">
              <span className="ai-assist-slash-footer-item">
                <kbd>
                  <ArrowUp size={9} />
                  <ArrowDown size={9} />
                </kbd>{" "}
                {t("ai_assist_slash_nav_hint", "Navigate")}
              </span>
              <span className="ai-assist-slash-footer-item">
                <kbd>
                  <ArrowBendDownLeft size={9} />
                </kbd>{" "}
                {t("ai_assist_slash_select_hint", "Select")}
              </span>
              <span className="ai-assist-slash-footer-item">
                <kbd>Tab</kbd>{" "}
                {t("ai_assist_slash_complete_hint", "Complete")}
              </span>
              <span className="ai-assist-slash-footer-item">
                <kbd>Esc</kbd>{" "}
                {t("ai_assist_slash_dismiss_hint", "Dismiss")}
              </span>
            </div>
          </div>
        )}

        {slashCommand && (
          <div className="ai-assist-slash-hint">
            <span className="ai-assist-slash-hint-label">
              {slashLabelFor(slashCommand.command)}
            </span>
            {slashCommand.command.argumentHint && (
              <span
                className={`ai-assist-slash-hint-args ${slashMissing ? "is-missing" : ""}`}
              >
                {slashArgsFor(slashCommand.command)}
              </span>
            )}
          </div>
        )}

        {typedLocal?.command.argumentHint && !slashOpen && (
          <div className="ai-assist-slash-hint">
            <span className="ai-assist-slash-hint-label">
              {localLabelFor(typedLocal.command)}
            </span>
            <span className="ai-assist-slash-hint-args">
              {typedLocal.command.argumentHint}
            </span>
          </div>
        )}

        {heldNotice && (
          <div className="ai-assist-composer-notice" role="status">
            {heldNotice}
          </div>
        )}

        {pdfTurn.boxSelecting && (
          <div className="ai-assist-pdf-box-hint" role="status">
            {t("ai_assist_pdf_area_drawing", "Drag a box on the PDF · Esc to cancel")}
          </div>
        )}

        {(attachedSelection ||
          attachments.length > 0 ||
          images.length > 0 ||
          hasPdfChips) && (
          <div className="ai-assist-selection-chip-wrapper">
            {attachedSelection &&
              (attachedSelection.ranges && attachedSelection.ranges.length > 1
                ? attachedSelection.ranges.map((range, index) => (
                    <ContextChip
                      key={`attached-range-${index}-${range.from}-${range.to}`}
                      icon={<CodeIcon />}
                      source={attachedSelection.path}
                      detail={`${range.from}-${range.to}`}
                      removeLabel={t("remove_selection", "Remove selection")}
                      onRemove={() => removeSelectionRange(index)}
                    />
                  ))
                : (
                    <ContextChip
                      icon={<CodeIcon />}
                      source={attachedSelection.path}
                      detail={`${attachedSelection.from}-${attachedSelection.to}`}
                      removeLabel={t("remove_selection", "Remove selection")}
                      onRemove={() => setAttachedSelection(null)}
                    />
                  ))}
            {attachments.map((attachment, index) => (
              <ContextChip
                key={`${attachment.path}-${index}`}
                icon={<FileText size={12} />}
                source={attachment.path}
                detail={
                  attachment.from != null && attachment.to != null
                    ? `${attachment.from}-${attachment.to}`
                    : undefined
                }
                removeLabel={t("remove_attachment", "Remove attachment")}
                onRemove={() =>
                  setAttachments((current) =>
                    current.filter((_unused, at) => at !== index),
                  )
                }
              />
            ))}
            {images.map((img, index) => (
              <ContextChip
                key={`img-${index}-${img.name}`}
                className="ai-assist-image-chip"
                thumbnail={`data:${img.mediaType};base64,${img.data}`}
                source={t("ai_assist_image_chip_source", "Image")}
                detail={`${img.name} · ${formatBytes(img.size)}`}
                removeLabel={t("remove_image", "Remove image")}
                onRemove={() => removeImage(index)}
              />
            ))}
            <PdfContextChips />
          </div>
        )}

        <label
          htmlFor="ai-assist-composer-textarea"
          className="visually-hidden"
        >
          {t("ai_assist_composer_placeholder", "What would you like to do?")}
        </label>
        <div className="ai-assist-composer-input">
          {slashGhost && (
            // Mirrors the typed command so the hint sits right after it; the
            // placeholder cannot do this, as it only shows in an empty input
            <div className="ai-assist-slash-ghost" aria-hidden="true">
              <span>{value}</span>
              <span className="ai-assist-slash-ghost-hint">{slashGhost}</span>
            </div>
          )}
          <textarea
            ref={textareaRef}
            id="ai-assist-composer-textarea"
            value={value}
            disabled={disabled}
            onChange={onChange}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            aria-controls={
              slashOpen
                ? "ai-assist-slash-menu"
                : mentionOpen
                  ? "ai-assist-mention-menu"
                  : undefined
            }
            aria-activedescendant={
              slashOpen
                ? slashOptionId(slashItems[activeSlash].command)
                : mentionOpen
                  ? `ai-assist-mention-option-${activeMention}`
                  : undefined
            }
            placeholder={
              disabled
                ? t(
                    "ai_assist_composer_no_provider_placeholder",
                    "AI is currently unavailable. Please contact your administrator.",
                  )
                : t(
                    "ai_assist_composer_placeholder",
                    "What would you like to do?",
                  )
            }
            rows={1}
          />
        </div>

        <div className="ai-assist-composer-actions">
          <div className="ai-assist-composer-left-actions">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,image/*"
              onChange={handleFilesSelected}
              style={{ display: "none" }}
              tabIndex={-1}
              aria-hidden="true"
            />

            <div style={{ position: "relative", display: "inline-flex" }}>
              <HoverHint description={t("add_files_or_actions", "Add files or actions")} disabled={disabled}>
                <button
                  ref={plusBtnRef}
                  type="button"
                  className={`ai-assist-composer-plus-btn ${plusMenuOpen ? "is-active" : ""}`}
                  aria-label={t("add_files_or_actions", "Add files or actions")}
                  aria-expanded={plusMenuOpen}
                  disabled={disabled}
                  onMouseDown={(event) => {
                    if (plusMenuOpen) {
                      event.stopPropagation();
                    }
                  }}
                  onClick={() => setPlusMenuOpen((prev) => !prev)}
                >
                  <Plus size={16} weight="bold" />
                </button>
              </HoverHint>

              <ComposerPlusMenu
                projectId={projectId}
                webSearchEnabled={webSearchEnabled}
                onWebSearchEnabledChange={onWebSearchEnabledChange}
                isOpen={plusMenuOpen}
                onClose={() => setPlusMenuOpen(false)}
                onAddFiles={() => fileInputRef.current?.click()}
                onSlashCommands={handleSlashCommandsClick}
                chatId={chatId}
                onTogglePdfArea={
                  showPdfAreaButton
                    ? () =>
                        pdfTurn.boxSelecting
                          ? cancelPdfBoxSelect()
                          : startPdfBoxSelect()
                    : undefined
                }
                pdfViewerAvailable={pdfViewerAvailable}
                pdfAreaDisabled={disabled}
                pdfAreaSelecting={pdfTurn.boxSelecting}
              />
            </div>

            <OLDropdown
              drop="up"
              className="d-inline-flex"
              show={modeMenuOpen}
              onToggle={setModeMenuOpen}
              onKeyDown={onModeMenuKeyDown}
            >
              <OLDropdownToggle
                id="ai-assist-mode-toggle"
                as="button"
                className="ai-assist-mode-selector-btn"
                disabled={disabled || modeUpdating}
                aria-label={t(
                  "ai_assist_select_mode",
                  "Select mode (Shift+Tab to cycle)",
                )}
              >
                <span className="ai-assist-mode-icon">
                  {currentModeConfig.icon}
                </span>
                <span className="ai-assist-mode-label">
                  {modeUpdating ? t('ai_assist_connector_approve_submitting', 'Submitting decision…') : currentModeConfig.label}
                </span>
                <CaretUp
                  size={10}
                  weight="bold"
                  className="ai-assist-mode-caret"
                />
              </OLDropdownToggle>
              <OLDropdownMenu
                className="ai-assist-mode-menu"
                popperConfig={{
                  modifiers: [
                    {
                      name: "offset",
                      options: {
                        offset: [0, 6],
                      },
                    },
                    {
                      // Slide left rather than past the panel's edge
                      name: "preventOverflow",
                      options: { padding: 8 },
                    },
                  ],
                }}
              >
                <div className="ai-assist-mode-menu-header">{t("ai_assist_mode", "Mode")}</div>
                {(["manual", "acceptEdits", "plan"] as AgentMode[]).map((m) => (
                  <OLDropdownItem
                    key={m}
                    as="button"
                    type="button"
                    className={`ai-assist-mode-menu-row ${m === effectiveMode ? "is-selected" : ""}`}
                    onClick={() => {
                      onModeChange?.(m);
                    }}
                  >
                    <span className="ai-assist-mode-item-icon">
                      {modeConfig[m].icon}
                    </span>
                    <div className="ai-assist-mode-item-content">
                      <span className="ai-assist-mode-item-title">
                        {modeConfig[m].label}
                      </span>
                      <span className="ai-assist-mode-item-desc">
                        {modeConfig[m].desc}
                      </span>
                    </div>
                    <span className="ai-assist-mode-item-num">
                      {modeConfig[m].num}
                    </span>
                  </OLDropdownItem>
                ))}
              </OLDropdownMenu>
            </OLDropdown>

          </div>

          <div className="ai-assist-composer-right-actions">
            <ContextUsageMeter
              ref={contextMeterRef}
              snapshot={contextUsage}
              open={contextOpen}
              onToggle={() => onContextOpenChange?.(!contextOpen)}
            />
            {contextUsage && (
              <ContextUsagePopover
                show={contextOpen}
                onHide={() => onContextOpenChange?.(false)}
                targetRef={contextMeterRef}
                snapshot={contextUsage}
              />
            )}
            <ChatModelPicker
              selectedModel={selectedModel}
              advancedConfigured={Boolean(readSettings()?.model)}
              disabled={disabled}
              onSelectModel={(model) => onChatModelChange?.(model)}
              creditBalance={creditBalance}
              creditPopoverOpen={creditPopoverOpen}
              onCreditPopoverOpenChange={setCreditPopoverOpen}
              creditMeterRef={creditMeterRef}
            />
            <ChatSendButton
              running={running && !hasContent}
              canSend={hasContent && !disabled && loadingImages === 0}
              sendLabel={sendLabel}
              onSend={send}
              onStop={onStop}
            />
          </div>
        </div>
      </div>
      <p className="ai-assist-disclaimer">
        {t(
          "ai_assist_disclaimer",
          "AI can make mistakes. Always check responses.",
        )}
      </p>
    </div>
  );
}
