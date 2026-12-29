import { useCallback, useEffect, useContext, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { useCodeMirrorViewContext } from "@/features/source-editor/components/codemirror-context";
import { useEditorOpenDocContext } from "@/features/ide-react/context/editor-open-doc-context";
import { FileTreeDataContext } from "@/shared/context/file-tree-data-context";
import { ProjectContext } from "@/shared/context/project-context";
import { LocalCompileContext } from "@/shared/context/local-compile-context";
import { pathInFolder } from "@/features/file-tree/util/path";
import useEventListener from "@/shared/hooks/use-event-listener";
import getMeta from "@/utils/meta";
import { AgentMode } from "../agent/agent-mode";
import { setCompileLogEntries } from "../log-entry-levels";
import {
  aiEdit,
  markAiGlow,
  smoothScrollToEdit,
  isRangeOnScreen,
} from "../ai-edit-glow/extension";
import { useOpenFileInEditor } from "../hooks/use-open-file";
import { classifySelectionInDoc } from "../agent/starters/classify-selection";
import { SelectionScope } from "../agent/starters/selection-types";
import "../../../../stylesheets/ai-assist.scss";

type HighlightDetail = {
  path?: string;
  startLine?: number;
  endLine?: number;
  newText?: string;
  oldText?: string;
  mode?: AgentMode;
  detached?: boolean;
};

export function isRangeInViewport(
  view: EditorView,
  from: number,
  to: number,
): boolean {
  if (!view) return false;
  const scroller = view.scrollDOM;
  if (scroller) {
    const rect = scroller.getBoundingClientRect?.();
    if (rect && rect.height > 0) {
      return isRangeOnScreen(view, from, to);
    }
  }
  if (view.viewport) {
    return from <= view.viewport.to && to >= view.viewport.from;
  }
  return false;
}

// How long keyboard selection changes must settle before the chat hears of them
const SELECTION_SETTLE_MS = 250;

const MAX_PENDING_PATHS = 50;
const MAX_HIGHLIGHTS_PER_PATH = 20;
const pendingHighlightsByPath = new Map<string, HighlightDetail[]>();

function queuePendingHighlight(path: string, detail: HighlightDetail) {
  if (
    !pendingHighlightsByPath.has(path) &&
    pendingHighlightsByPath.size >= MAX_PENDING_PATHS
  ) {
    const oldest = pendingHighlightsByPath.keys().next().value;
    if (oldest) pendingHighlightsByPath.delete(oldest);
  }
  const existing = pendingHighlightsByPath.get(path) || [];
  if (existing.length >= MAX_HIGHLIGHTS_PER_PATH) {
    existing.shift();
  }
  existing.push(detail);
  pendingHighlightsByPath.set(path, existing);
}

function lineRangeToOffsets(
  doc: { lines: number; line: (n: number) => { from: number; to: number } },
  from: number,
  to: number,
): { from: number; to: number } | null {
  if (from < 1 || to > doc.lines || from > to) return null;
  return {
    from: doc.line(from).from,
    to: doc.line(to).to,
  };
}

function normalizePath(path: string | null | undefined): string {
  if (!path) return "";
  return path.replace(/^\//, "");
}

function ApplyFixListenerInner() {
  const view = useCodeMirrorViewContext();
  const { openDocName, currentDocumentId, currentDocument } = useEditorOpenDocContext();
  const fileTreeContext = useContext(FileTreeDataContext);
  const fileTreeData = fileTreeContext?.fileTreeData;
  const logEntries = useContext(LocalCompileContext)?.logEntries;
  const openFile = useOpenFileInEditor();
  const highlightTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(
    new Set(),
  );
  const lastScopeRef = useRef<{
    doc: any;
    from: number;
    to: number;
    path: string;
    scope: SelectionScope;
  } | null>(null);

  useEffect(() => {
    const timers = highlightTimersRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  // The inline "Suggest fix" in the editor tooltip only knows a diagnostic's
  // entry id; publish each entry's real level so it can apply the logs pane's
  // rule instead of the flattened diagnostic severity.
  useEffect(() => {
    setCompileLogEntries(logEntries?.all);
  }, [logEntries]);

  // Full repo-relative path (e.g. 'sections/intro.tex') resolved via fileTreeData, falling back to openDocName
  const currentPath = normalizePath(
    fileTreeData
      ? (currentDocumentId && pathInFolder(fileTreeData, currentDocumentId)) || ""
      : openDocName || "",
  );

  const rootDocId = useContext(ProjectContext)?.project?.rootDocId;
  // What the selection belongs to while the open file has no path
  const rootPath = normalizePath(
    fileTreeData && rootDocId ? pathInFolder(fileTreeData, rootDocId) : "",
  );

  useEffect(() => {
    // Selection changes fire on every pointer move while dragging and on every
    // repeated Shift+Arrow; announcing each one re-derives the chat's
    // suggestions and makes the panel lag. Hold announcements while the pointer
    // is down, announce on release, and settle keyboard changes with a debounce.
    let pointerDown = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let lastAnnounced: {
      doc: any;
      rangesKey: string;
      path: string;
    } | null = null;

    const clearSettleTimer = () => {
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    const handleSelectionChange = () => {
      clearSettleTimer();
      const active = document.activeElement;
      // If focus is in an input or textarea outside the CodeMirror editor view, ignore
      if (active && !view.dom.contains(active) && active !== document.body) {
        return;
      }
      announceSelection(false);
    };

    const scheduleSelectionChange = () => {
      if (pointerDown) return;
      clearSettleTimer();
      settleTimer = setTimeout(handleSelectionChange, SELECTION_SETTLE_MS);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerDown = true;
      clearSettleTimer();
    };

    const onPointerUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      handleSelectionChange();
    };

    // Tells the chat what is selected, wherever the focus is: "Custom prompt"
    // asks for it when it opens the chat from a TeXGPT or Writing tools menu,
    // so an explicit request always dispatches, even when nothing changed
    const announceSelection = (force = true) => {
      const activeRanges = view.state.selection.ranges.filter(
        (r) => r.from !== r.to,
      );
      const path = currentPath || rootPath || "main.tex";
      const rangesKey = view.state.selection.ranges
        .map((r) => `${r.from}-${r.to}`)
        .join(",");
      const unchanged =
        lastAnnounced !== null &&
        lastAnnounced.doc === view.state.doc &&
        lastAnnounced.rangesKey === rangesKey &&
        lastAnnounced.path === path;
      lastAnnounced = { doc: view.state.doc, rangesKey, path };
      if (unchanged && !force) {
        return;
      }
      if (activeRanges.length > 0) {
        const mappedRanges = activeRanges.map((r) => {
          const startLine = view.state.doc.lineAt(r.from).number;
          const endLine = view.state.doc.lineAt(r.to).number;
          const text = view.state.sliceDoc(r.from, r.to);

          let scope: SelectionScope;
          const cached = lastScopeRef.current;
          if (
            cached &&
            cached.doc === view.state.doc &&
            cached.from === r.from &&
            cached.to === r.to &&
            cached.path === path
          ) {
            scope = cached.scope;
          } else {
            scope = classifySelectionInDoc(
              view.state.sliceDoc(0, r.to),
              r.from,
              r.to,
              path,
            );
            lastScopeRef.current = {
              doc: view.state.doc,
              from: r.from,
              to: r.to,
              path,
              scope,
            };
          }
          return {
            from: startLine,
            to: endLine,
            text,
            scope,
          };
        });

        if (mappedRanges.length === 1) {
          const single = mappedRanges[0];
          window.dispatchEvent(
            new CustomEvent("aiAssist:selectionChanged", {
              detail: {
                path,
                from: single.from,
                to: single.to,
                text: single.text,
                scope: single.scope,
              },
            }),
          );
        } else {
          const minLine = Math.min(...mappedRanges.map((r) => r.from));
          const maxLine = Math.max(...mappedRanges.map((r) => r.to));
          const combinedText = mappedRanges.map((r) => r.text).join("\n\n");
          window.dispatchEvent(
            new CustomEvent("aiAssist:selectionChanged", {
              detail: {
                path,
                from: minLine,
                to: maxLine,
                text: combinedText,
                scope: mappedRanges[0].scope,
                ranges: mappedRanges,
              },
            }),
          );
        }
      } else {
        window.dispatchEvent(
          new CustomEvent("aiAssist:selectionChanged", {
            detail: null,
          }),
        );
      }
      window.dispatchEvent(
        new CustomEvent("aiAssist:agentCursor", {
          detail: {
            line: view.state.doc.lineAt(view.state.selection.main.head).number,
          },
        }),
      );
    };

    // Seed it once: until the user clicks or types in the editor, the agent's
    // context would carry no cursor line at all, and a first message sent
    // straight from the rail would have nothing to say where the user is.
    handleSelectionChange();

    const dom = view.dom;
    const onAnnounceRequest = () => announceSelection(true);
    window.addEventListener("aiAssist:announceSelection", onAnnounceRequest);
    dom.addEventListener("pointerdown", onPointerDown);
    // On window: a drag can be released outside the editor
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    dom.addEventListener("keyup", scheduleSelectionChange);
    document.addEventListener("selectionchange", scheduleSelectionChange);

    return () => {
      clearSettleTimer();
      window.removeEventListener(
        "aiAssist:announceSelection",
        onAnnounceRequest,
      );
      dom.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      dom.removeEventListener("keyup", scheduleSelectionChange);
      document.removeEventListener("selectionchange", scheduleSelectionChange);
      window.dispatchEvent(
        new CustomEvent("aiAssist:selectionChanged", {
          detail: null,
        }),
      );
    };
  }, [view, currentPath, rootPath]);

  const onAgentReadDoc = useCallback(
    (event: Event) => {
      const detail = (
        event as
          | CustomEvent<{ path?: string; docId?: string; requestId?: string; requireWritable?: boolean }>
          | undefined
      )?.detail;
      const requestedPath = normalizePath(detail?.path);
      const requestedDocId = detail?.docId;
      const requestId = detail?.requestId;

      if (requestedPath && (!currentPath || requestedPath !== currentPath)) {
        return window.dispatchEvent(
          new CustomEvent("aiAssist:agentReadDocResult", {
            detail: {
              requestId,
              text: null,
              path: currentPath,
              docId: currentDocumentId,
              error: "pathMismatch",
            },
          }),
        );
      }

      if (
        (detail?.requireWritable && view.state.readOnly) ||
        !currentDocumentId ||
        currentDocument?.doc_id !== currentDocumentId ||
        currentDocument.cm6?.view !== view ||
        (requestedDocId && requestedDocId !== currentDocumentId)
      ) {
        return window.dispatchEvent(
          new CustomEvent("aiAssist:agentReadDocResult", {
            detail: {
              requestId,
              text: null,
              path: currentPath,
              docId: currentDocumentId,
              error: "docIdMismatch",
            },
          }),
        );
      }

      window.dispatchEvent(
        new CustomEvent("aiAssist:agentReadDocResult", {
          detail: {
            requestId,
            text: view.state.doc.toString(),
            path: currentPath,
            docId: currentDocumentId,
          },
        }),
      );
    },
    [view, currentPath, currentDocumentId, currentDocument],
  );

  const onAgentApplyEdit = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<any>).detail ?? {};
      const {
        requestId,
        path,
        docId,
        from,
        to,
        fromOffset,
        toOffset,
        oldText,
        replacement = "",
        isAppend,
        expectedContent,
        allowRelocation,
      } = detail;

      const respond = (status: string, message?: string) =>
        window.dispatchEvent(
          new CustomEvent("aiAssist:agentApplyEditResult", {
            detail: { requestId, status, message },
          }),
        );

      // An edit names its document. Without a path it must not land in
      // whatever document happens to be open, so a missing path fails too.
      const requestedPath = normalizePath(path);

      if (!requestedPath || !currentPath || requestedPath !== currentPath) {
        return respond(
          "pathMismatch",
          `Active editor document "${currentPath}" does not match target path "${requestedPath}".`,
        );
      }

      if (
        !currentDocumentId ||
        currentDocument?.doc_id !== currentDocumentId ||
        currentDocument.cm6?.view !== view ||
        (docId && docId !== currentDocumentId)
      ) {
        return respond(
          "docIdMismatch",
          `Active editor document ID "${currentDocumentId}" does not match target ID "${docId}".`,
        );
      }

      if (view.state.readOnly) {
        return respond("error", "The editor is read-only.");
      }
      const doc = view.state.doc;
      if (allowRelocation === false && (typeof expectedContent !== "string" || doc.toString() !== expectedContent)) {
        return respond("drifted", "Document content changed before the scoped edit.");
      }
      // Single-character reads keep the common paths O(1); the whole
      // document is only materialised for the fallback search below.
      const charAt = (i: number) =>
        i < 0 || i >= doc.length ? "" : doc.sliceString(i, i + 1);

      const applyAiChange = (from: number, to: number, insert: string) => {
        const before = view.state.doc;
        const changes = view.state.changes({ from, to, insert });
        try {
          view.dispatch({
            changes,
            annotations: [aiEdit.of(true), isolateHistory.of("full")],
          });
        } catch {
          return respond("error", "The editor did not complete the edit.");
        }
        if (!view.state.doc.eq(changes.apply(before))) {
          return respond("error", "The editor did not apply the reviewed change.");
        }
        const end = from + insert.length;
        if (detail.mode !== "acceptEdits") {
          requestAnimationFrame(() => smoothScrollToEdit(view, from, end));
        }
        return respond("applied");
      };

      // 1. Append mode: when oldText is empty or isAppend is true
      if (isAppend || oldText === "") {
        if (typeof expectedContent !== "string" || doc.toString() !== expectedContent) {
          return respond("drifted", "Document content changed before append.");
        }
        const docLen = doc.length;
        let insertText = replacement;
        // If the document is non-empty and does not end with a newline, prepend one
        if (docLen > 0 && charAt(docLen - 1) !== "\n") {
          insertText = "\n" + replacement;
        }
        return applyAiChange(docLen, docLen, insertText);
      }

      // Helper to compute clean line deletion offsets
      const adjustForCleanLineDeletion = (cFrom: number, cTo: number) => {
        if (replacement !== "") return { cFrom, cTo };
        const isFullLineStart = cFrom === 0 || charAt(cFrom - 1) === "\n";
        const isFullLineEnd =
          cTo === doc.length ||
          charAt(cTo - 1) === "\n" ||
          charAt(cTo) === "\n";
        if (isFullLineStart && isFullLineEnd) {
          // If the span already includes its trailing newline, no adjustment is needed
          if (cTo > cFrom && charAt(cTo - 1) === "\n") {
            return { cFrom, cTo };
          }
          if (cTo < doc.length && charAt(cTo) === "\n") {
            return { cFrom, cTo: cTo + 1 };
          } else if (cFrom > 0 && charAt(cFrom - 1) === "\n") {
            return { cFrom: cFrom - 1, cTo };
          }
        }
        return { cFrom, cTo };
      };

      // 2. Character-offset resolution (Primary precision path)
      if (typeof fromOffset === "number" && typeof toOffset === "number") {
        if (
          fromOffset >= 0 &&
          toOffset <= doc.length &&
          fromOffset <= toOffset
        ) {
          const slice = view.state.sliceDoc(fromOffset, toOffset);
          if (slice === oldText) {
            const { cFrom, cTo } = adjustForCleanLineDeletion(
              fromOffset,
              toOffset,
            );
            return applyAiChange(cFrom, cTo, replacement);
          }
        }
      }

      // A scoped duplicate cannot safely be relocated to another occurrence.
      if (allowRelocation === false) {
        return respond("drifted", "The reviewed occurrence moved or changed.");
      }

      // 3. Fallback: Search for oldText in live document (handles cursor/typing drift)
      if (typeof oldText === "string" && oldText.length > 0) {
        const text = doc.toString();
        const index = text.indexOf(oldText);
        if (index !== -1 && text.indexOf(oldText, index + 1) === -1) {
          const cFrom = index;
          const cTo = index + oldText.length;
          const { cFrom: adjFrom, cTo: adjTo } = adjustForCleanLineDeletion(
            cFrom,
            cTo,
          );
          return applyAiChange(adjFrom, adjTo, replacement);
        } else if (index !== -1) {
          return respond("drifted", "Anchor is ambiguous in the document.");
        }
      }

      // 4. Fallback: Line-range resolution (Legacy support)
      if (typeof from === "number" && typeof to === "number") {
        const offsets = lineRangeToOffsets(doc, from, to);
        if (!offsets)
          return respond("drifted", "Line range out of document bounds.");

        const currentSlice = view.state.sliceDoc(offsets.from, offsets.to);
        if (currentSlice === oldText) {
          const { cFrom, cTo } = adjustForCleanLineDeletion(
            offsets.from,
            offsets.to,
          );
          return applyAiChange(cFrom, cTo, replacement);
        }
      }

      respond(
        "drifted",
        "Document content drifted before edit could be applied.",
      );
    },
    [view, currentPath, currentDocumentId, currentDocument],
  );

  const onAgentReadSelection = useCallback(() => {
    const { from, to } = view.state.selection.main;
    window.dispatchEvent(
      new CustomEvent("aiAssist:agentSelection", {
        detail:
          from === to
            ? null
            : {
                path: openDocName || rootPath || "main.tex",
                from: view.state.doc.lineAt(from).number,
                to: view.state.doc.lineAt(to).number,
                text: view.state.sliceDoc(from, to),
              },
      }),
    );
  }, [view, openDocName, rootPath]);

  const onJumpToLine = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ line?: number; column?: number }>)
        .detail;
      if (typeof detail?.line === "number" && view) {
        const lineNo = Math.min(Math.max(1, detail.line), view.state.doc.lines);
        const line = view.state.doc.line(lineNo);
        const col =
          typeof detail.column === "number"
            ? Math.max(0, detail.column - 1)
            : 0;
        const pos = Math.min(line.from + col, line.to);
        view.dispatch({
          selection: { anchor: pos, head: pos },
          scrollIntoView: true,
        });
      }
    },
    [view],
  );

  const onInsertSnippet = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ text?: string; command?: string }>)
        .detail;
      const text = detail?.text ?? detail?.command;
      if (typeof text !== "string" || !view) return;

      view.focus();
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        annotations: aiEdit.of(true),
        selection: { anchor: from + text.length, head: from + text.length },
        scrollIntoView: true,
      });
    },
    [view],
  );

  const applyHighlight = useCallback(
    (detail: HighlightDetail) => {
      if (!view) return;

      let attempts = 0;
      const maxAttempts = 20;

      const scheduleResolve = (fn: () => void, delay: number) => {
        const timer = setTimeout(() => {
          highlightTimersRef.current.delete(timer);
          fn();
        }, delay);
        highlightTimersRef.current.add(timer);
      };

      const tryResolve = () => {
        attempts++;
        const doc = view.state.doc;
        const docLen = doc.length;
        if (docLen === 0) {
          if (attempts < maxAttempts) {
            scheduleResolve(tryResolve, 60);
          }
          return;
        }

        const { startLine, endLine, newText } = detail;
        let from: number | null = null;
        let to: number | null = null;

        const hasNewText = typeof newText === "string" && newText.length > 0;

        if (hasNewText) {
          const sLine =
            typeof startLine === "number" && startLine >= 1
              ? Math.min(doc.lines, startLine)
              : 1;
          const startOffset = doc.line(sLine).from;

          // 1. Fast window search around startLine (avoiding full doc string conversion)
          const windowMargin = 100;
          const winStartLine = Math.max(1, sLine - windowMargin);
          const winEndLine = Math.min(
            doc.lines,
            (typeof endLine === "number" && endLine >= sLine
              ? endLine
              : sLine) + windowMargin,
          );
          const winFrom = doc.line(winStartLine).from;
          const winTo = doc.line(winEndLine).to;
          const winText =
            typeof (doc as any).sliceString === "function"
              ? (doc as any).sliceString(winFrom, winTo)
              : doc.toString().slice(winFrom, winTo);
          let idx = -1;

          const relOffset = Math.max(0, startOffset - winFrom);
          const localIdx = winText.indexOf(newText, relOffset);
          if (localIdx !== -1) {
            idx = winFrom + localIdx;
          } else {
            const fallbackLocalIdx = winText.indexOf(newText);
            if (fallbackLocalIdx !== -1) {
              idx = winFrom + fallbackLocalIdx;
            }
          }

          // 2. If not found in the local window, search the full document preferring nearest occurrence
          if (idx === -1) {
            const docString = doc.toString();
            const forwardIdx = docString.indexOf(newText, startOffset);
            if (forwardIdx !== -1) {
              idx = forwardIdx;
            } else {
              const backwardIdx = docString.lastIndexOf(newText, startOffset);
              if (backwardIdx !== -1) {
                idx = backwardIdx;
              } else {
                idx = docString.indexOf(newText);
              }
            }
          }

          if (idx !== -1) {
            from = idx;
            to = idx + newText.length;
          } else if (attempts < maxAttempts) {
            scheduleResolve(tryResolve, 60);
            return;
          }
        }

        if (from === null && typeof startLine === "number" && startLine >= 1) {
          const sLine = Math.min(doc.lines, startLine);
          const eLine =
            typeof endLine === "number" && endLine >= sLine
              ? Math.min(doc.lines, endLine)
              : sLine;

          from = doc.line(sLine).from;
          to = doc.line(eLine).to;
        }

        if (from !== null && to !== null) {
          if (from === to && docLen > 0) {
            to = from < docLen ? from + 1 : from;
            from = from < docLen ? from : from - 1;
          }

          if (to > from) {
            if (detail.mode === "acceptEdits") {
              if (isRangeInViewport(view, from, to)) {
                markAiGlow(view, [{ from, to }]);
              }
            } else {
              markAiGlow(view, [{ from, to }]);
              requestAnimationFrame(() => {
                smoothScrollToEdit(view, from!, to!);
              });
            }
          }
        }
      };

      tryResolve();
    },
    [view],
  );

  const onHighlightAiEdit = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<HighlightDetail>).detail;
      if (!detail) return;
      const targetPath = normalizePath(detail.path);
      const isAcceptEdits = detail.mode === "acceptEdits";

      if (isAcceptEdits) {
        if (!currentPath || (targetPath && targetPath !== currentPath)) {
          return;
        }
        applyHighlight(detail);
        return;
      }

      if (targetPath && currentPath && targetPath !== currentPath) {
        queuePendingHighlight(targetPath, detail);
        if (!detail.detached) {
          try {
            openFile(targetPath, detail.startLine);
          } catch {}
        }
        return;
      }

      applyHighlight(detail);
    },
    [currentPath, applyHighlight, openFile],
  );

  useEffect(() => {
    if (!currentPath) return;
    const queued = pendingHighlightsByPath.get(currentPath);
    if (queued && queued.length > 0) {
      pendingHighlightsByPath.delete(currentPath);
      const timer = setTimeout(() => {
        for (const item of queued) {
          applyHighlight(item);
        }
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [currentPath, applyHighlight]);

  useEventListener("aiAssist:agentReadDoc", onAgentReadDoc);
  useEventListener("aiAssist:agentApplyEdit", onAgentApplyEdit);
  useEventListener("aiAssist:agentReadSelection", onAgentReadSelection);
  useEventListener("aiAssist:jumpToLine", onJumpToLine);
  useEventListener("aiAssist:insertSnippet", onInsertSnippet);
  useEventListener("aiAssist:highlightAiEdit", onHighlightAiEdit);

  return null;
}

/**
 * Bridges agent edits and editor state to the document.
 *
 * This lives in the `sourceEditorComponents` slot rather than in the log-entry
 * panel because useCodeMirrorViewContext throws outside its provider, and the
 * compile-log pane renders outside the source editor. The panel and agent therefore
 * talk to the editor through window events.
 */
export default function ApplyFixListener() {
  const isEnabled =
    Boolean(getMeta("ol-aiAssistEnabled")) &&
    getMeta("ol-showAiFeatures") === true;

  if (!isEnabled) {
    return null;
  }

  return <ApplyFixListenerInner />;
}
