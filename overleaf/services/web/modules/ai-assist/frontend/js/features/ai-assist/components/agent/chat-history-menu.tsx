import HoverHint from '@/shared/components/hover-hint'
import React, { useCallback, useState, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  ClockCounterClockwise,
  Trash,
  PencilSimple,
  Check,
  X,
} from "@phosphor-icons/react";
import OLTooltip from "@/shared/components/ol/ol-tooltip";
import MaterialIcon from "@/shared/components/material-icon";
import ConfirmActionModal from "../admin/confirm-action-modal";
import { useFloatingBox } from "../../floating/use-floating-box";
import { ChatSummary, listChats } from "../../agent/chat-history-client";

/** In the interface's language, not the browser's. */
function formatWhen(timestamp: number, locale?: string) {
  const date = new Date(timestamp);
  const today = date.toDateString() === new Date().toDateString();
  const options: Intl.DateTimeFormatOptions = today
    ? { hour: "2-digit", minute: "2-digit" }
    : { month: "short", day: "numeric" };
  return date.toLocaleString(locale || undefined, options);
}

/**
 * The chat history menu in the panel header. The menu floats under its
 * toggle through the panel-tracking engine, so it follows the toggle,
 * and the header around it, while the panel is resized.
 */
export function ChatHistoryMenu({
  projectId,
  activeChatId,
  onOpen,
  onDelete,
  onRename,
}: {
  projectId: string;
  activeChatId: string;
  onOpen: (chatId: string, summary: ChatSummary) => void;
  onDelete: (chatId: string) => Promise<void>;
  onRename?: (chatId: string, newTitle: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [chatToDelete, setChatToDelete] = useState<ChatSummary | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement | null>(null);

  const { refs, floatingStyles } = useFloatingBox({
    open,
    placement: "bottom-end",
    gap: 8,
  });

  useEffect(() => {
    if (editingChatId) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editingChatId]);

  const searchable = open && !failed && Boolean(chats?.length);
  useEffect(() => {
    if (searchable) searchRef.current?.focus({ preventScroll: true });
  }, [searchable]);

  const needle = query.trim().toLocaleLowerCase();
  const shown = (chats ?? []).filter((chat) =>
    (chat.title || t("ai_assist_untitled_chat", "Untitled chat"))
      .toLocaleLowerCase()
      .includes(needle),
  );

  const onToggle = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (!nextOpen) {
        setEditingChatId(null);
        return;
      }
      setFailed(false);
      setQuery("");
      listChats(projectId)
        .then(setChats)
        .catch(() => setFailed(true));
    },
    [projectId],
  );

  // The toggle is rendered in the header, above this menu; hand its
  // element to the engine as the anchor.
  useEffect(() => {
    if (open && toggleRef.current) {
      refs.setReference(toggleRef.current);
    }
  }, [open, refs]);

  const setMenu = useCallback(
    (node: HTMLUListElement | null) => {
      menuRef.current = node;
      refs.setFloating(node);
    },
    [refs],
  );

  // Closing on everything but this menu and the toggle: clicks inside it,
  // such as the rename input, must not be eaten by root-close.
  useEffect(() => {
    // The confirmation is outside the menu, which stays open behind it
    if (!open || chatToDelete) return;
    const onMouseDown = (event: MouseEvent) => {
      const node = event.target as Node;
      if (
        menuRef.current?.contains(node) ||
        toggleRef.current?.contains(node)
      ) {
        return;
      }
      setOpen(false);
      setEditingChatId(null);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [open, chatToDelete]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setEditingChatId(null);
    toggleRef.current?.focus();
  }, []);

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    // The search box, then each chat: the arrows move along them
    const stops = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>(
        ".ai-texgpt-search input, .ai-assist-history-item-btn",
      ) ?? [],
    );
    const at = stops.indexOf(event.target as HTMLElement);
    if (at === -1) return;
    event.preventDefault();
    stops[at + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  const commitRename = useCallback(
    (id: string) => {
      const trimmed = editTitle.trim();
      setEditingChatId(null);
      const previous = chats?.find((c) => c.id === id)?.title;
      if (!onRename || previous === undefined) return;
      if (!trimmed || trimmed === previous) return;
      const retitle = (from: string, to: string) =>
        setChats((current) =>
          current
            ? current.map((c) =>
                c.id === id && c.title === from ? { ...c, title: to } : c,
              )
            : current,
        );
      // Shown at once; put back if the server does not save it
      retitle(previous, trimmed);
      onRename(id, trimmed).catch(() => retitle(trimmed, previous));
    },
    [chats, editTitle, onRename],
  );

  const confirmDelete = () => {
    if (!chatToDelete) return;
    const { id } = chatToDelete;
    setChatToDelete(null);
    onDelete(id)
      .then(() =>
        setChats((current) =>
          current ? current.filter((c) => c.id !== id) : current,
        ),
      )
      .catch(() => {
        // Delete failed: the chat stays in the list
      });
  };

  const label = t("ai_assist_chat_history", "Chat history");

  return (
    <>
      <OLTooltip
        id="ai-assist-history-tooltip"
        description={label}
        // No delay: a delayed show still pending when the menu opens would bring
        // the tooltip back, stuck, once the menu closes
        overlayProps={{ placement: "bottom", delay: 0 }}
        hidden={open}
      >
        <span>
          <button
            id="ai-assist-history-toggle"
            ref={toggleRef}
            type="button"
            className="btn icon-button-small rail-panel-header-button-subdued d-inline-flex align-items-center justify-content-center ai-assist-history-toggle"
            aria-haspopup="true"
            aria-expanded={open}
            aria-label={label}
            onClick={() => onToggle(!open)}
          >
            <ClockCounterClockwise size={18} />
          </button>
        </span>
      </OLTooltip>
      {open && (
        <ul
          ref={setMenu}
          style={floatingStyles}
          className="ai-assist-history-menu"
          role="menu"
          aria-labelledby="ai-assist-history-toggle"
          onKeyDown={onMenuKeyDown}
        >
          {failed ? (
            <li className="ai-assist-history-empty">
              {t(
                "ai_assist_chat_history_failed",
                "Could not load chat history",
              )}
            </li>
          ) : chats === null ? (
            <li className="ai-assist-history-empty">
              {t("loading", "Loading")}…
            </li>
          ) : chats.length === 0 ? (
            <li className="ai-assist-history-empty">
              {t("ai_assist_chat_history_empty", "No saved chats yet")}
            </li>
          ) : (
            <>
            <li role="none">
              <label className="ai-texgpt-search">
                <MaterialIcon type="search" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  placeholder={t("search", "Search")}
                  aria-label={t("search", "Search")}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </li>
            {shown.length === 0 && (
              <li className="ai-assist-history-empty">
                {t("no_results_found", "No results found")}
              </li>
            )}
            {shown.map((chat) => {
              const isActive = chat.id === activeChatId;
              const isEditingThis = editingChatId === chat.id;
              return (
                <li
                  key={chat.id}
                  className={`ai-assist-history-row ${isActive ? "is-active" : ""}`}
                >
                  {isEditingThis ? (
                    <div className="ai-assist-history-edit-row">
                      <input
                        ref={inputRef}
                        type="text"
                        className="ai-assist-history-edit-input"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename(chat.id);
                          if (e.key === "Escape") setEditingChatId(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        maxLength={60}
                      />
                      <button
                        type="button"
                        className="ai-assist-history-edit-btn ai-assist-history-edit-confirm"
                        aria-label={t("save", "Save")}
                        onClick={(e) => {
                          e.stopPropagation();
                          commitRename(chat.id);
                        }}
                      >
                        <Check size={14} weight="bold" />
                      </button>
                      <button
                        type="button"
                        className="ai-assist-history-edit-btn ai-assist-history-edit-cancel"
                        aria-label={t("cancel", "Cancel")}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingChatId(null);
                        }}
                      >
                        <X size={14} weight="bold" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <HoverHint description={chat.title || t("ai_assist_untitled_chat", "Untitled chat")}>
                        <button
                          type="button"
                          className="ai-assist-history-item-btn"
                          onClick={() => {
                            setOpen(false);
                            onOpen(chat.id, chat);
                          }}
                        >
                          <span className="ai-assist-history-title">
                            {chat.title ||
                              t("ai_assist_untitled_chat", "Untitled chat")}
                          </span>
                          <span className="ai-assist-history-when">
                            {formatWhen(chat.updatedAt, i18n.language)}
                          </span>
                        </button>
                      </HoverHint>
                      <div className="ai-assist-history-actions">
                        {onRename && (
                          <HoverHint description={t("rename", "Rename")}>
                            <button
                              type="button"
                              className="ai-assist-history-rename"
                              aria-label={t("rename", "Rename")}
                              onClick={(event) => {
                                event.stopPropagation();
                                setEditingChatId(chat.id);
                                setEditTitle(chat.title || "");
                              }}
                            >
                              <PencilSimple size={14} weight="bold" />
                            </button>
                          </HoverHint>
                        )}
                        <HoverHint description={t("delete", "Delete")}>
                          <button
                            type="button"
                            className="ai-assist-history-delete"
                            aria-label={t("delete", "Delete")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setChatToDelete(chat);
                            }}
                          >
                            <Trash size={15} weight="bold" />
                          </button>
                        </HoverHint>
                      </div>
                    </>
                  )}
                </li>
              );
            })}
            </>
          )}
        </ul>
      )}
      {chatToDelete && (
        <ConfirmActionModal
          show
          title={t("ai_assist_delete_chat_title", "Delete chat?")}
          body={t(
            "ai_assist_delete_chat_confirm",
            'Delete "__title__"? You cannot undo this action.',
            {
              title:
                chatToDelete.title ||
                t("ai_assist_untitled_chat", "Untitled chat"),
            },
          )}
          confirmLabel={t("delete", "Delete")}
          onConfirm={confirmDelete}
          onHide={() => setChatToDelete(null)}
        />
      )}
    </>
  );
}
